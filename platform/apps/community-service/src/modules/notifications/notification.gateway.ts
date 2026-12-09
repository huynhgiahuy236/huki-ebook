import { Logger, Optional } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from "@nestjs/websockets";
import { Server, Socket } from "socket.io";
import { CommunityActor } from "../../common/community-auth.guard";
import { SellerScopeResolverService } from "./seller-scope-resolver.service";

type AuthenticatedSocket = Socket & { data: { actor?: CommunityActor } };

@WebSocketGateway({
  namespace: "/notifications",
  cors: { origin: process.env.SOCKET_CORS_ORIGIN ?? "*" },
})
export class NotificationGateway implements OnGatewayConnection {
  private readonly logger = new Logger(NotificationGateway.name);

  @WebSocketServer()
  private server?: Server;

  constructor(
    private readonly jwt: JwtService,
    @Optional() private readonly sellerScopeResolver?: SellerScopeResolverService,
  ) {}

  async handleConnection(client: AuthenticatedSocket) {
    try {
      const authToken = client.handshake.auth?.token;
      const [type, headerToken] =
        client.handshake.headers.authorization?.split(" ") ?? [];
      const token =
        typeof authToken === "string" && authToken
          ? authToken
          : type === "Bearer"
            ? headerToken
            : undefined;
      if (!token) {
        await client.join("broadcast_channel");
        return;
      }
      const secrets = [
        process.env.JWT_SECRET,
        '0521ab048d035a99b2c967bcadd4fb2bea5c6ed05b4dc7fe5cc129fe50051890d79a031d1a8c036b29e5b74dc82ab6b1e67cd5be3fb6a0838cb6bb9080f818c0',
        'your-super-secret-jwt-key',
      ].filter(Boolean) as string[];

      let actor: CommunityActor | null = null;
      for (const secret of secrets) {
        try {
          actor = await this.jwt.verifyAsync<CommunityActor>(token, { secret });
          break;
        } catch {
          // try next secret candidate
        }
      }

      if (!actor || !actor.sub) {
        await client.join("broadcast_channel");
        return;
      }
      client.data.actor = actor;
      await client.join(this.room(actor.sub));
      await client.join("broadcast_channel");

      const role = actor.role?.toUpperCase();
      if (role === "PLATFORM_ADMIN" || role === "ADMIN") {
        await client.join("admin_channel");
      } else if (
        role === "BUSINESS" ||
        role === "SELLER" ||
        role === "BUSINESS_OWNER" ||
        role === "BUSINESS_STAFF"
      ) {
        await client.join("seller_channel");
        await client.join(`business_user:${actor.sub}`);
        const extra = actor as unknown as Record<string, unknown>;
        if (extra.storeId) await client.join(`store:${extra.storeId}`);
        if (extra.businessId) await client.join(`business:${extra.businessId}`);
        if (this.sellerScopeResolver) {
          const scope = await this.sellerScopeResolver.resolveSellerScope(actor.sub);
          for (const storeId of scope.storeIds) {
            await client.join(`store:${storeId}`);
          }
          for (const businessId of scope.businessIds) {
            await client.join(`business:${businessId}`);
          }
          for (const ownerId of scope.ownerUserIds) {
            await client.join(`business_user:${ownerId}`);
          }
        }
      } else if (role === "DELIVERY_STAFF" || role === "DELIVERY" || role === "SHIPPER") {
        await client.join("shipper_channel");
        await client.join(`shipper:${actor.sub}`);
      }

      await client.join(`affiliate:${actor.sub}`);
      if (role === "AFFILIATE" || role === "PLATFORM_ADMIN" || role === "ADMIN") {
        await client.join("affiliate_channel");
      }
    } catch (error) {
      this.logger.warn(
        `Notification socket authentication fallback: ${error instanceof Error ? error.message : String(error)}`,
      );
      try {
        await client.join("broadcast_channel");
      } catch {}
    }
  }

  sendToRoom(room: string, data: Record<string, unknown>) {
    this.server?.to(room).emit("notification", data);
  }

  broadcast(data: Record<string, unknown>) {
    this.server?.to("broadcast_channel").emit("notification", data);
  }

  notification(recipientId: string, data: Record<string, unknown>) {
    this.server?.to(this.room(recipientId)).emit("notification", data);
    this.server?.to(`store:${recipientId}`).emit("notification", data);
    this.server?.to(`business:${recipientId}`).emit("notification", data);
    this.server?.to(`shipper:${recipientId}`).emit("notification", data);
    if (data.recipientType === "BUSINESS" || data.recipientType === "SELLER") {
      this.server?.to(`business_user:${recipientId}`).emit("notification", data);
    }
    if (data.recipientType === "DELIVERY" || recipientId === "DELIVERY") {
      this.server?.to("shipper_channel").emit("notification", data);
    }
  }

  read(recipientId: string, notificationId: string) {
    this.server
      ?.to(this.room(recipientId))
      .emit("notification_read", { notificationId });
  }

  readAll(recipientId: string) {
    this.server
      ?.to(this.room(recipientId))
      .emit("notification_read_all", { unreadCount: 0 });
  }

  @SubscribeMessage("join_book")
  async handleJoinBook(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() payload: { bookId?: string } | string,
  ) {
    const bookId = typeof payload === "string" ? payload : payload?.bookId;
    if (bookId) {
      await client.join(`book:${bookId}`);
    }
    return { joined: bookId ?? null };
  }

  @SubscribeMessage("leave_book")
  async handleLeaveBook(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() payload: { bookId?: string } | string,
  ) {
    const bookId = typeof payload === "string" ? payload : payload?.bookId;
    if (bookId) {
      await client.leave(`book:${bookId}`);
    }
    return { left: bookId ?? null };
  }

  @SubscribeMessage("join_store")
  async handleJoinStore(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() payload: { storeId?: string } | string,
  ) {
    const storeId = typeof payload === "string" ? payload : payload?.storeId;
    const actor = client.data?.actor;
    if (!storeId || !actor?.sub) {
      return { joined: null, error: "UNAUTHORIZED" };
    }

    const role = (actor.role ?? "").toUpperCase();
    const isAdmin = role === "PLATFORM_ADMIN" || role === "ADMIN" || role === "SUPER_ADMIN";
    if (!isAdmin) {
      const extra = actor as unknown as Record<string, unknown>;
      let allowed = String(extra.storeId ?? "") === storeId;
      if (!allowed && this.sellerScopeResolver) {
        const scope = await this.sellerScopeResolver.resolveSellerScope(actor.sub);
        allowed = scope.storeIds.includes(storeId) || scope.businessIds.includes(storeId);
      }
      if (!allowed) {
        this.logger.warn(`Blocked unauthorized join_store attempt: user=${actor.sub} store=${storeId}`);
        return { joined: null, error: "FORBIDDEN" };
      }
    }

    await client.join(`store:${storeId}`);
    return { joined: storeId };
  }

  emitNotificationRevoked(notificationId: string) {
    this.server?.to("broadcast_channel").emit("notification:revoked", { id: notificationId });
  }

  emitReviewEvent(
    eventName: "review:created" | "review:updated" | "review:replied" | "review:helpful" | "review:removed",
    data: {
      targetType?: string;
      targetId?: string;
      storeId?: string;
      storeOwnerId?: string;
      authorId?: string;
      [key: string]: unknown;
    },
  ) {
    if (!this.server) return;
    const rooms = new Set<string>();
    if (data.targetType === "BOOK" && data.targetId) {
      rooms.add(`book:${data.targetId}`);
    }
    if (data.targetType === "STORE" && data.targetId) {
      rooms.add(`store:${data.targetId}`);
      rooms.add(`business:${data.targetId}`);
    }
    if (data.storeId) {
      rooms.add(`store:${data.storeId}`);
      rooms.add(`business:${data.storeId}`);
    }
    if (data.storeOwnerId) {
      rooms.add(`business_user:${data.storeOwnerId}`);
    }
    if (data.authorId) {
      rooms.add(`user:${data.authorId}`);
    }
    for (const targetRoom of rooms) {
      this.server.to(targetRoom).emit(eventName, data);
    }
  }

  emitAdminModerationEvent(
    eventName: "moderation:created" | "moderation:resolved" | "book:reported" | "book:moderated" | "book:appealed" | string,
    data: Record<string, unknown>,
  ) {
    if (!this.server) return;
    this.server.to("admin_channel").emit(eventName, data);
    if (eventName === "book:moderated") {
      this.server.to("broadcast_channel").emit(eventName, data);
    }
  }

  emitFlashSaleUpdate(data: Record<string, unknown>) {
    if (!this.server) return;
    this.server.to("broadcast_channel").emit("flash_sale:updated", data);
  }

  emitVoucherUpdate(data: Record<string, unknown>) {
    if (!this.server) return;
    this.server.to("broadcast_channel").emit("voucher:updated", data);
  }

  emitEscrowUpdate(data: Record<string, unknown>, sellerRecipientIds: string[] = []) {
    if (!this.server) return;
    this.server.to("admin_channel").emit("escrow:updated", data);

    for (const recipientId of new Set(sellerRecipientIds.filter(Boolean))) {
      this.server.to(`business_user:${recipientId}`).emit("escrow:updated", data);
      this.server.to(`store:${recipientId}`).emit("escrow:updated", data);
      this.server.to(`business:${recipientId}`).emit("escrow:updated", data);
    }
  }

  emitBookUpdate(data: Record<string, unknown>) {
    if (!this.server) return;
    const bookId = String(data.bookId || "");
    if (bookId) {
      this.server.to(`book:${bookId}`).emit("book:updated", data);
    }
    this.server.to("broadcast_channel").emit("book:updated", data);
  }

  emitBusinessFollowerUpdate(data: Record<string, unknown>) {
    if (!this.server) return;
    const businessId = String(data.businessId || "");
    if (businessId) {
      this.server.to(`business:${businessId}`).emit("business:follower_updated", data);
      this.server.to(`store:${businessId}`).emit("business:follower_updated", data);
    }
    this.server.to("seller_channel").emit("business:follower_updated", data);
    this.server.to("broadcast_channel").emit("business:follower_updated", data);
  }

  private room(recipientId: string) {
    return `user:${recipientId}`;
  }
}
