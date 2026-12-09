import { Injectable, OnApplicationBootstrap, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import Redis from "ioredis";
import {
  DomainEvent,
  ORDER_EVENTS,
  PAYMENT_EVENTS,
  RabbitMqEventBus,
  SHIPPING_EVENTS,
} from '@huki/shared';
import {
  NotificationInput,
  NotificationDeliveryService,
} from "./notification-delivery.service";
import { NotificationGateway } from "./notification.gateway";
import { SellerScopeResolverService } from "./seller-scope-resolver.service";

type Target = Omit<NotificationInput, "sourceKey" | "payload">;

@Injectable()
export class NotificationEventConsumer implements OnApplicationBootstrap {
  private readonly patterns = [
    ORDER_EVENTS.CREATED,
    ORDER_EVENTS.PAID,
    ORDER_EVENTS.CANCELLED,
    ORDER_EVENTS.COMPLETED,
    ORDER_EVENTS.SELLER_CONFIRMED,
    ORDER_EVENTS.SELLER_PREPARING,
    ORDER_EVENTS.SELLER_SHIPPED,
    ORDER_EVENTS.SELLER_CANCELLED,
    PAYMENT_EVENTS.FAILED,
    PAYMENT_EVENTS.SUCCEEDED,
    "refund.succeeded",
    "refund.failed",
    SHIPPING_EVENTS.CREATED,
    SHIPPING_EVENTS.OUT_FOR_DELIVERY,
    SHIPPING_EVENTS.DELIVERED,
    SHIPPING_EVENTS.RETURNED,
    SHIPPING_EVENTS.CANCELLED,
    SHIPPING_EVENTS.FAILED,
    SHIPPING_EVENTS.STAFF_ASSIGNED,
    "chat.message.sent",
    "review.created",
    "review.replied",
    "penalty.added",
    "penalty.appeal_reviewed",
    "flash_sale.early_ending_scheduled",
    "flash_sale.cancelled",
    "flash_sale.deleted",
    "flash_sale.registered",
    "flash_sale.item_cancelled",
    "flash_sale.paused",
    "flash_sale.grace_started",
    "flash_sale.resumed",
    "flash_sale.status_changed",
    "voucher.created",
    "voucher.updated",
    "voucher.status_changed",
    "voucher.deleted",
    "BOOK_UPDATED",
    "business.update_requested",
    "business.update_approved",
    "business.update_rejected",
    "business.rejected",
    "business.followed",
    "business.unfollowed",
    "AFFILIATE_COMMISSION_AVAILABLE",
    "AFFILIATE_COMMISSION_CREATED",
    "AFFILIATE_APPLICATION_SUBMITTED",
    "RETURN_FORWARDED",
    "RETURN_REQUESTED",
    "RETURN_SELLER_ACCEPTED",
    "RETURN_SELLER_DISPUTED",
    "RETURN_PICKED_UP",
    "RETURN_DELIVERED_TO_STORE",
    "RETURN_STORE_RECEIVED",
    "RETURN_COMPLETED",
    "DISPUTE_ARBITRATED",
    "ESCROW_STATUS_UPDATED",
    "ORDER_ITEMS_CANCELLED",
    "SELLER_ORDER_PREPARING",
    "banner.updated",
    "SHIPPER_COD_REMITTED",
    "shipper.cod_remitted",
  ];

  private redisClient?: Redis | null;
  private readonly localDedupCache = new Map<string, number>();

  constructor(
    private readonly bus: RabbitMqEventBus,
    private readonly delivery: NotificationDeliveryService,
    @Optional() private readonly sellerScopeResolver?: SellerScopeResolverService,
    @Optional() private readonly gateway?: NotificationGateway,
    @Optional() private readonly config?: ConfigService,
  ) {}

  private getRedisClient(): Redis | null {
    try {
      const host = this.config?.get<string>("REDIS_HOST") || process.env.REDIS_HOST;
      if (!host) return null;
      if (!this.redisClient) {
        const port = Number(this.config?.get<number>("REDIS_PORT") || process.env.REDIS_PORT || 6379);
        const password = this.config?.get<string>("REDIS_PASSWORD") || process.env.REDIS_PASSWORD || undefined;
        this.redisClient = new Redis({
          host,
          port,
          password,
          maxRetriesPerRequest: 1,
          enableOfflineQueue: false,
          lazyConnect: true,
        });
        this.redisClient.on("error", () => {});
      }
      return this.redisClient;
    } catch {
      return null;
    }
  }

  private async invalidateAiCatalogCache(): Promise<void> {
    try {
      const client = this.getRedisClient();
      if (!client) return;
      await client.del("ai:books:catalog:v2").catch(() => {});
    } catch {
      // non-blocking cache invalidation
    }
  }

  private getActionDedupGroup(eventType: string, payload: Record<string, any>): string | null {
    switch (eventType) {
      case "ORDER_CREATED":
      case "order.created":
      case "order.paid":
      case "payment.succeeded":
      case "ORDER_PAYMENT_SUCCEEDED":
        return "ORDER_CREATE_OR_PAID";
      case "ORDER_CANCELLED":
      case "order.cancelled":
      case "ORDER_ITEMS_CANCELLED":
        return "ORDER_CANCEL_OR_REFUND";
      case "refund.succeeded":
        return payload?.returnRequestId ? "RETURN_REFUND_FLOW" : "ORDER_CANCEL_OR_REFUND";
      case "RETURN_SELLER_ACCEPTED":
      case "DISPUTE_ARBITRATED":
        return "RETURN_REFUND_FLOW";
      case "ESCROW_STATUS_UPDATED":
        if (payload?.status === "REFUNDED") return "RETURN_REFUND_FLOW";
        return null;
      case "shipping.delivered":
      case "order.delivered":
      case "SHIPPER_DELIVERED":
      case "ORDER_DELIVERED":
        return "ORDER_DELIVERED_FLOW";
      default:
        return null;
    }
  }

  private async shouldDeliverNotification(target: Target, event: DomainEvent): Promise<boolean> {
    const payload = (event.payload || {}) as Record<string, any>;
    const actionGroup = this.getActionDedupGroup(event.eventType, payload);
    const aggregateKey = String(
      payload.returnRequestId || payload.orderId || payload.orderCode || event.aggregateId || "",
    ).trim();

    if (!actionGroup || !aggregateKey) return true;

    const dedupKey = `notif_dedup:${target.recipientType}:${target.recipientId}:${aggregateKey}:${actionGroup}`;
    const client = this.getRedisClient();
    if (client) {
      try {
        const acquired = await client.set(dedupKey, "1", "EX", 20, "NX");
        if (acquired === "OK") return true;
        if (acquired === null) return false;
      } catch {
        // Fallback to local in-memory dedup if Redis is temporarily unavailable
      }
    }

    const now = Date.now();
    const existingExpiry = this.localDedupCache.get(dedupKey);
    if (existingExpiry && existingExpiry > now) {
      return false;
    }
    this.localDedupCache.set(dedupKey, now + 20_000);
    if (this.localDedupCache.size > 500) {
      for (const [k, exp] of this.localDedupCache.entries()) {
        if (exp <= now) this.localDedupCache.delete(k);
      }
    }
    return true;
  }

  onApplicationBootstrap(): void {
    this.bus.subscribe(
      "community-service.order-confirmations",
      this.patterns,
      (event) => this.handle(event),
    );
  }

  private async handle(event: DomainEvent): Promise<void> {
    if (event.eventType === "BOOK_UPDATED") {
      await this.invalidateAiCatalogCache();
      this.gateway?.emitBookUpdate({
        eventType: event.eventType,
        ...(event.payload || {}),
      });
    }
    if (event.eventType.startsWith("flash_sale.")) {
      this.gateway?.emitFlashSaleUpdate({
        eventType: event.eventType,
        ...(event.payload || {}),
      });
    }
    if (event.eventType.startsWith("voucher.")) {
      this.gateway?.emitVoucherUpdate({
        eventType: event.eventType,
        ...(event.payload || {}),
      });
    }
    const targets = await this.resolveTargets(event);
    if (this.isEscrowRealtimeEvent(event.eventType)) {
      const payload = (event.payload || {}) as Record<string, any>;
      const sellerRecipientIds = targets
        .filter((target) => target.recipientType === "BUSINESS")
        .map((target) => String(target.recipientId));
      const sellerOrders = Array.isArray(payload.sellerOrders)
        ? payload.sellerOrders
        : [];
      for (const sellerOrder of sellerOrders) {
        if (sellerOrder?.storeId) sellerRecipientIds.push(String(sellerOrder.storeId));
        if (sellerOrder?.ownerUserId) sellerRecipientIds.push(String(sellerOrder.ownerUserId));
      }
      if (payload.storeId) sellerRecipientIds.push(String(payload.storeId));
      if (payload.ownerUserId) sellerRecipientIds.push(String(payload.ownerUserId));

      this.gateway?.emitEscrowUpdate(
        {
          eventType: event.eventType,
          orderId: payload.orderId,
          orderCode: payload.orderCode,
          sellerOrderId: payload.sellerOrderId,
          orderItemIds: payload.orderItemIds,
          storeId: payload.storeId,
          ownerUserId: payload.ownerUserId,
          status: payload.status,
        },
        sellerRecipientIds,
      );
    }
    await Promise.all(
      targets.map(async (target) => {
        const allowed = await this.shouldDeliverNotification(target, event);
        if (!allowed) return;
        await this.delivery.deliver({
          ...target,
          sourceKey: `${event.eventId}:${target.recipientId}:${target.type}`,
          payload: {
            ...(event.payload || {}),
            eventType: event.eventType,
          },
        });
      }),
    );
  }

  private isEscrowRealtimeEvent(eventType: string): boolean {
    return (
      eventType.startsWith("ORDER_") ||
      eventType.startsWith("PAYMENT_") ||
      eventType.startsWith("refund.") ||
      eventType.startsWith("SHIPMENT_") ||
      eventType.startsWith("SHIPPER_") ||
      eventType.startsWith("RETURN_") ||
      eventType.startsWith("ESCROW_") ||
      eventType.startsWith("order.") ||
      eventType.startsWith("payment.") ||
      eventType.startsWith("shipping.")
    );
  }

  private async resolveTargets(event: DomainEvent): Promise<Target[]> {
    const baseTargets = this.targets(event);
    if (!this.sellerScopeResolver) {
      return baseTargets;
    }

    const expanded: Target[] = [];
    const seen = new Set<string>();
    const pushUnique = (target: Target) => {
      const key = `${target.recipientType}:${target.recipientId}:${target.type}`;
      if (seen.has(key)) return;
      seen.add(key);
      expanded.push(target);
    };

    for (const target of baseTargets) {
      if (target.recipientType !== "BUSINESS") {
        pushUnique(target);
        continue;
      }

      const resolved = await this.sellerScopeResolver.resolveTarget(target.recipientId);
      if (resolved.ownerUserIds.length > 0) {
        for (const ownerUserId of resolved.ownerUserIds) {
          pushUnique({
            ...target,
            recipientId: ownerUserId,
          });
        }
      } else {
        pushUnique(target);
      }
    }

    return expanded;
  }

  private targets(event: DomainEvent): Target[] {
    const payload = event.payload as Record<string, any>;
    const code = payload.orderCode ?? payload.orderId;
    const orderUrl = payload.orderId ? `/orders/${payload.orderId}` : undefined;
    const targets: Target[] = [];
    const buyer = (
      type: Target["type"],
      title: string,
      message: string,
      actionUrl = orderUrl,
    ) => {
      if (payload.userId)
        targets.push({
          recipientId: payload.userId,
          recipientType: "USER",
          type,
          title,
          message,
          actionUrl,
        });
    };

    switch (event.eventType) {
      case ORDER_EVENTS.CREATED: {
        const isPendingOnline =
          payload.paymentMethod === "ONLINE_PAYMENT" &&
          payload.paymentStatus === "PENDING";
        if (!isPendingOnline) {
          buyer(
            "ORDER_STATUS",
            "Đặt hàng thành công",
            `Đơn hàng ${code} đã được tạo.`,
          );
        }
        for (const seller of payload.sellerOrders ?? []) {
          if (seller.ownerUserId)
            targets.push({
              recipientId: seller.ownerUserId,
              recipientType: "BUSINESS",
              type: "ORDER_STATUS",
              title: "Có đơn hàng mới",
              message: `Bạn vừa nhận đơn hàng ${code}.`,
              actionUrl: `/seller/orders/${seller.sellerOrderId}`,
            });
        }
        break;
      }
      case ORDER_EVENTS.PAID:
        buyer(
          "PAYMENT_SUCCESS",
          "Thanh toán thành công",
          `Đơn hàng ${code} đã được thanh toán.`,
        );
        for (const seller of payload.sellerOrders ?? []) {
          const sellerTargetId = seller.ownerUserId || seller.storeId;
          if (sellerTargetId) {
            targets.push({
              recipientId: String(sellerTargetId),
              recipientType: "BUSINESS",
              type: "ORDER_STATUS",
              title: "Đơn hàng đã thanh toán",
              message: `Đơn hàng ${code} đã được thanh toán thành công qua PayOS.`,
              actionUrl: seller.sellerOrderId ? `/seller/orders/${seller.sellerOrderId}` : "/seller/orders",
            });
          }
        }
        targets.push({
          recipientId: "admin_channel",
          recipientType: "ADMIN",
          type: "PAYMENT_SUCCESS",
          title: "Ký quỹ mới vào Sàn",
          message: `Đơn hàng ${code} vừa thanh toán thành công.`,
          actionUrl: "/admin/escrow",
        });
        break;
      case ORDER_EVENTS.CANCELLED:
        buyer(
          "ORDER_STATUS",
          "Đơn hàng đã hủy",
          `Đơn hàng ${code} đã được hủy.`,
        );
        this.sellers(targets, payload, "Đơn hàng đã hủy");
        targets.push({
          recipientId: "admin_channel",
          recipientType: "ADMIN",
          type: "ORDER_STATUS",
          title: "Đơn hàng đã bị hủy",
          message: `Đơn hàng ${code} vừa bị hủy. Kiểm tra trạng thái hoàn tiền nếu đã thanh toán PayOS.`,
          actionUrl: "/admin/escrow",
        });
        break;
      case ORDER_EVENTS.SELLER_CANCELLED:
        buyer(
          "ORDER_STATUS",
          "Người bán đã hủy đơn",
          `Một phần của đơn hàng ${code} đã bị người bán hủy.`,
        );
        targets.push({
          recipientId: "admin_channel",
          recipientType: "ADMIN",
          type: "ORDER_STATUS",
          title: "Người bán hủy kiện hàng",
          message: `Một phần đơn hàng ${code} vừa bị người bán hủy.`,
          actionUrl: "/admin/escrow",
        });
        break;
      case ORDER_EVENTS.COMPLETED:
        buyer(
          "ORDER_STATUS",
          "Đơn hàng hoàn tất",
          `Đơn hàng ${code} đã giao thành công. Bạn có thể gửi đánh giá.`,
        );
        break;
      case ORDER_EVENTS.SELLER_CONFIRMED:
        buyer(
          "ORDER_STATUS",
          "Người bán đã xác nhận",
          `Đơn hàng ${code} đã được người bán xác nhận và đang đóng gói sách.`,
        );
        break;
      case ORDER_EVENTS.SELLER_PREPARING:
      case "SELLER_ORDER_PREPARING":
        buyer(
          "ORDER_STATUS",
          "Đã đóng gói xong",
          `Đơn hàng ${code} đã đóng gói xong và đang chờ bưu tá đến lấy.`,
        );
        targets.push({
          recipientId: "DELIVERY",
          recipientType: "DELIVERY",
          type: "SHIPPING_UPDATE",
          title: "Đơn hàng mới sẵn sàng giao",
          message: `Shop đã đóng gói xong đơn hàng ${code}. Vào nhận đơn ngay!`,
          actionUrl: `/shipper/available-orders`,
        });
        break;
      case ORDER_EVENTS.SELLER_SHIPPED:
        buyer(
          "ORDER_STATUS",
          "Đơn hàng đã được gửi",
          `Đơn hàng ${code} đang được vận chuyển.`,
        );
        break;
      case PAYMENT_EVENTS.FAILED:
        buyer(
          "PAYMENT_FAILED",
          "Thanh toán thất bại",
          `Thanh toán đơn hàng ${code} không thành công.`,
        );
        break;
      case "refund.succeeded":
        buyer(
          "PAYMENT_SUCCESS",
          "Hoàn tiền thành công",
          `Đơn hàng ${code} đã được hoàn ${Number(payload.amount || 0).toLocaleString("vi-VN")}đ.`,
        );
        targets.push({
          recipientId: "admin_channel",
          recipientType: "ADMIN",
          type: "PAYMENT_SUCCESS",
          title: "Hoàn tiền đã hoàn tất",
          message: `Đơn hàng ${code} đã được hoàn ${Number(payload.amount || 0).toLocaleString("vi-VN")}đ.`,
          actionUrl: "/admin/escrow",
        });
        break;
      case "refund.failed":
        buyer(
          "PAYMENT_FAILED",
          "Hoàn tiền chưa thành công",
          `Yêu cầu hoàn tiền cho đơn hàng ${code} chưa thành công. Vui lòng kiểm tra lại hoặc liên hệ hỗ trợ.`,
        );
        targets.push({
          recipientId: "admin_channel",
          recipientType: "ADMIN",
          type: "PAYMENT_FAILED",
          title: "Hoàn tiền thất bại",
          message: `Yêu cầu hoàn tiền cho đơn hàng ${code} thất bại.`,
          actionUrl: "/admin/escrow",
        });
        break;
      case SHIPPING_EVENTS.CREATED:
      case SHIPPING_EVENTS.OUT_FOR_DELIVERY:
      case SHIPPING_EVENTS.DELIVERED:
      case SHIPPING_EVENTS.FAILED:
        buyer(
          "SHIPPING_UPDATE",
          this.shippingTitle(event.eventType),
          `Vận chuyển đơn hàng ${code} vừa được cập nhật.`,
          payload.orderId ? `/orders/${payload.orderId}/tracking` : undefined,
        );
        break;
      case SHIPPING_EVENTS.STAFF_ASSIGNED:
        if (payload.staffUserId) {
          targets.push({
            recipientId: payload.staffUserId,
            recipientType: "DELIVERY",
            type: "SHIPPING_UPDATE",
            title: "Bạn có đơn giao hàng mới",
            message: "Một đơn hàng mới vừa được phân công cho bạn.",
            actionUrl: `/delivery/shipments/${payload.shipmentId}`,
          });
        }
        break;
      case "chat.message.sent":
        for (const recipient of payload.recipients ??
          (payload.recipientIds ?? []).map((id: string) => ({
            id,
            type: "USER",
          }))) {
          const isBusinessRecipient = recipient.type === "BUSINESS";
          targets.push({
            recipientId: recipient.id,
            recipientType: isBusinessRecipient ? "BUSINESS" : "USER",
            type: "NEW_MESSAGE",
            title: `Tin nhắn mới từ ${payload.message?.senderName ?? "HUKI"}`,
            message: this.preview(payload.message?.content),
            actionUrl: isBusinessRecipient
              ? `/seller/chat?conversationId=${payload.conversationId}`
              : `/account/messages?conversationId=${payload.conversationId}`,
          });
        }
        break;
      case "review.created":
        const sellerRecipientId = payload.storeOwnerId || payload.storeId;
        if (sellerRecipientId) {
          targets.push({
            recipientId: sellerRecipientId,
            recipientType: "BUSINESS",
            type: "NEW_REVIEW",
            title: "Có đánh giá mới",
            message: `Khách hàng vừa gửi đánh giá ${payload.rating} sao.`,
            actionUrl: `/seller/reviews?reviewId=${payload.reviewId}`,
          });
        }
        if (payload.authorId) {
          targets.push({
            recipientId: payload.authorId,
            recipientType: "USER",
            type: "NEW_REVIEW",
            title: "Đánh giá của bạn đã được ghi nhận",
            message: `Cảm ơn bạn đã gửi đánh giá ${payload.rating} sao. Ý kiến của bạn giúp cộng đồng độc giả chọn sách tốt hơn!`,
            actionUrl: payload.targetType === 'BOOK' ? `/book/${payload.targetId}#reviews` : `/orders`,
          });
        }
        break;
      case "review.replied":
        if (payload.userId) {
          targets.push({
            recipientId: payload.userId,
            recipientType: "USER",
            type: "NEW_REVIEW",
            title: `${payload.storeName || 'Người bán'} đã phản hồi đánh giá của bạn`,
            message: this.preview(payload.content),
            actionUrl: payload.bookId ? `/book/${payload.bookId}#reviews` : `/orders`,
          });
        }
        break;
      case "penalty.added":
        if (payload.sellerOwnerUserId || payload.storeOwnerId) {
          targets.push({
            recipientId: payload.sellerOwnerUserId || payload.storeOwnerId,
            recipientType: "BUSINESS",
            type: "STORE_PENALTY" as any,
            title: `Cảnh báo: Bạn bị cộng ${payload.points} điểm phạt`,
            message: `Lý do: ${payload.reason || 'Vi phạm chính sách vận hành sàn'}. Vui lòng kiểm tra mục Sao quả tạ.`,
            actionUrl: `/seller/penalties`,
          });
        }
        break;
      case "penalty.appeal_reviewed":
        if (payload.sellerOwnerUserId || payload.storeOwnerId) {
          const isApproved = payload.decision === 'APPROVED';
          targets.push({
            recipientId: payload.sellerOwnerUserId || payload.storeOwnerId,
            recipientType: "BUSINESS",
            type: "STORE_PENALTY" as any,
            title: isApproved ? "Kháng nghị điểm phạt được chấp thuận" : "Kháng nghị điểm phạt bị từ chối",
            message: payload.adminNote || (isApproved ? "Điểm phạt đã được thu hồi." : "Quyết định xử phạt được giữ nguyên."),
            actionUrl: `/seller/penalties`,
          });
        }
        break;
      case "flash_sale.early_ending_scheduled": {
        const slotName = payload.flashSaleName || payload.name || "Khung Giờ Flash Sale";
        const title = `⚡ Flash Sale "${slotName}" sẽ kết thúc sớm sau 5 phút!`;
        const sellerMsg = `Sàn HUKI đã lên lịch kết thúc sớm khung giờ Flash Sale "${slotName}" sau 5 phút. Quý Shop có sản phẩm tham gia vui lòng theo dõi và xử lý các đơn hàng phát sinh trước khi giá ưu đãi đóng lại.`;
        const buyerMsg = `Khung giờ Flash Sale "${slotName}" sẽ kết thúc trong 5 phút nữa. Hãy nhanh tay hoàn tất thanh toán trước khi giá ưu đãi đóng lại!`;

        // 1. ONLY notify participating stores (do NOT broadcast to unrelated sellers)
        const storeIds: string[] = payload.participatingStoreIds || [];
        for (const storeId of storeIds) {
          targets.push({
            recipientId: storeId,
            recipientType: "BUSINESS",
            type: "PROMOTION" as any,
            title,
            message: sellerMsg,
            actionUrl: "/seller/promotions",
          });
        }

        // 2. Broadcast to Buyer/Public channel so all shoppers see the 5-minute countdown alert
        targets.push({
          recipientId: "public_broadcast",
          recipientType: "USER",
          type: "PROMOTION" as any,
          title,
          message: buyerMsg,
          actionUrl: "/flash-sale",
        });

        // 3. Notify admin channel
        targets.push({
          recipientId: "admin_channel",
          recipientType: "ADMIN",
          type: "PROMOTION" as any,
          title: `🛑 Flash Sale "${slotName}" đã kích hoạt kết thúc sớm (5 phút)`,
          message: `Quản trị viên đã kích hoạt kết thúc sớm khung giờ "${slotName}". Phiên sẽ tự động đóng vào lúc ${new Date(payload.endsAt).toLocaleTimeString("vi-VN")}.`,
          actionUrl: "/admin/flash-sales",
        });
        break;
      }
      case "banner.updated": {
        targets.push({
          recipientId: "public_broadcast",
          recipientType: "USER",
          type: "PROMOTION" as any,
          title: "Cập nhật Banner Trang chủ",
          message: "Hệ thống vừa cập nhật danh sách banner quảng bá.",
          actionUrl: "/",
        });
        break;
      }
      case "flash_sale.deleted":
      case "flash_sale.cancelled": {
        const isDeleted = event.eventType === "flash_sale.deleted";
        const slotName = payload.flashSaleName || payload.name || "Khung Giờ Flash Sale";
        const title = isDeleted
          ? `🗑️ Flash Sale "${slotName}" đã được xóa`
          : `❌ Flash Sale "${slotName}" đã được hủy`;
        const message = isDeleted
          ? `Đợt Flash Sale "${slotName}" đã được gỡ bỏ khỏi lịch phát sóng.`
          : `Khung giờ Flash Sale "${slotName}" đã được hủy bởi Ban quản trị sàn HUKI.`;

        // Notify participating stores
        const storeIds: string[] = payload.participatingStoreIds || [];
        for (const storeId of storeIds) {
          targets.push({
            recipientId: storeId,
            recipientType: "BUSINESS",
            type: "PROMOTION" as any,
            title,
            message,
            actionUrl: "/seller/promotions",
          });
        }

        targets.push({
          recipientId: "admin_channel",
          recipientType: "ADMIN",
          type: "PROMOTION" as any,
          title,
          message,
          actionUrl: "/admin/flash-sales",
        });
        break;
      }
      case "flash_sale.registered": {
        const slotName = payload.flashSaleName || "Khung Giờ Flash Sale";
        const count = payload.registeredCount || 1;
        targets.push({
          recipientId: "admin_channel",
          recipientType: "ADMIN",
          type: "PROMOTION" as any,
          title: `⚡ Gian hàng vừa đăng ký ${count} sách vào Flash Sale`,
          message: `Gian hàng đã đăng ký tham gia thành công ${count} cuốn sách vào đợt Flash Sale "${slotName}".`,
          actionUrl: "/admin/flash-sales",
        });
        break;
      }
      case "flash_sale.item_cancelled": {
        const slotName = payload.flashSaleName || "Khung Giờ Flash Sale";
        targets.push({
          recipientId: "admin_channel",
          recipientType: "ADMIN",
          type: "PROMOTION" as any,
          title: `⚡ Sản phẩm đã được rút khỏi Flash Sale`,
          message: `Một sản phẩm đã được hủy đăng ký khỏi khung giờ "${slotName}".`,
          actionUrl: "/admin/flash-sales",
        });
        if (payload.storeId) {
          targets.push({
            recipientId: payload.storeId,
            recipientType: "BUSINESS",
            type: "PROMOTION" as any,
            title: `Đã hủy sách khỏi Flash Sale`,
            message: `Sách của bạn đã được rút khỏi khung giờ "${slotName}" và trở về trạng thái nguyên bản thành công.`,
            actionUrl: "/seller/promotions/flash-sale",
          });
        }
        break;
      }
      case "flash_sale.paused":
      case "flash_sale.grace_started":
      case "flash_sale.resumed":
      case "flash_sale.status_changed": {
        const slotName = payload.flashSaleName || payload.name || "Khung Giờ Flash Sale";
        const isGrace = event.eventType === "flash_sale.grace_started";
        const isPaused = event.eventType === "flash_sale.paused";
        const isResumed = event.eventType === "flash_sale.resumed";

        const title = isGrace
          ? `⚡ Flash Sale "${slotName}" sắp tạm dừng sau 2 phút`
          : isPaused
          ? `⏸️ Flash Sale "${slotName}" đã tạm dừng`
          : isResumed
          ? `⚡ Flash Sale "${slotName}" đã mở bán lại (Live)`
          : `⚡ Trạng thái Flash Sale "${slotName}" đã thay đổi`;

        const message = isGrace
          ? `Sàn HUKI đã lên lịch tạm dừng khung giờ Flash Sale "${slotName}" sau 2 phút. Khách hàng đang ở giỏ hàng có 2 phút để hoàn tất đơn hàng.`
          : isPaused
          ? `Sàn HUKI đã tạm dừng khung giờ Flash Sale "${slotName}". Các sản phẩm tham gia của Shop tạm thời quay về giá gốc niêm yết.`
          : isResumed
          ? `Sàn HUKI đã kích hoạt mở bán lại khung giờ Flash Sale "${slotName}". Sách tham gia của Shop đã áp dụng lại giá ưu đãi Flash Sale.`
          : `Khung giờ Flash Sale "${slotName}" đã chuyển sang trạng thái ${payload.status}.`;

        const actionUrl = `/seller/promotions`;

        const storeIds: string[] = payload.participatingStoreIds || [];
        if (storeIds.length > 0) {
          for (const storeId of storeIds) {
            targets.push({
              recipientId: storeId,
              recipientType: "BUSINESS",
              type: "PROMOTION" as any,
              title,
              message,
              actionUrl,
            });
          }
        }
        // Broadcast to seller_channel so all online sellers receive the realtime pop-up
        targets.push({
          recipientId: "seller_channel",
          recipientType: "BUSINESS",
          type: "PROMOTION" as any,
          title,
          message,
          actionUrl,
        });

        // Also notify admin_channel
        targets.push({
          recipientId: "admin_channel",
          recipientType: "ADMIN",
          type: "PROMOTION" as any,
          title,
          message,
          actionUrl: "/admin/flash-sales",
        });
        break;
      }
      case "SHIPPER_COD_REMITTED":
      case "shipper.cod_remitted": {
        const shipperName = payload.shipperName || "Bưu tá HuKi";
        const amountStr = Number(payload.amount || 0).toLocaleString("vi-VN");
        targets.push({
          recipientId: "admin_channel",
          recipientType: "ADMIN",
          type: "ORDER" as any,
          priority: "HIGH",
          title: `Bưu tá nộp tiền COD về sàn (+${amountStr} ₫)`,
          message: `${shipperName} vừa hoàn tất nộp ${amountStr} ₫ tiền thu hộ COD (Mã GD: ${payload.txCode || "N/A"}).`,
          actionUrl: "/admin/shippers",
        });
        break;
      }
      case "business.update_requested": {
        const shopName = payload.businessName || "Đối tác Nhà bán hàng";
        const changedList = Array.isArray(payload.changedFields) && payload.changedFields.length > 0
          ? payload.changedFields.slice(0, 3).join(", ")
          : "Thông tin hồ sơ";
        targets.push({
          recipientId: "admin_channel",
          recipientType: "ADMIN",
          type: "SYSTEM",
          priority: "HIGH",
          title: "Yêu cầu cập nhật hồ sơ Shop mới",
          message: `${shopName} vừa gửi yêu cầu cập nhật (${changedList}) đã xác thực OTP 6 số.`,
          actionUrl: "/admin/business-requests",
        });
        break;
      }
      case "business.update_approved": {
        const shopName = payload.businessName || "Gian hàng đối tác";
        const recipientTargets = Array.from(
          new Set(
            [payload.ownerId, payload.requestedBy, payload.businessId]
              .map((v) => (v ? String(v) : ""))
              .filter(Boolean),
          ),
        );
        for (const recId of recipientTargets) {
          targets.push({
            recipientId: recId,
            recipientType: "BUSINESS",
            type: "SYSTEM",
            priority: "HIGH",
            title: "Hồ sơ doanh nghiệp đã được phê duyệt",
            message: `Yêu cầu cập nhật hồ sơ "${shopName}" của bạn đã được Admin phê duyệt và áp dụng.`,
            actionUrl: "/seller/business/notifications",
          });
        }
        break;
      }
      case "business.followed":
      case "business.unfollowed": {
        const bizId = payload.businessId ? String(payload.businessId) : "";
        if (bizId) {
          this.gateway?.emitBusinessFollowerUpdate?.({
            event: "business:follower_updated",
            businessId: bizId,
            userId: payload.userId,
            followed: event.eventType === "business.followed",
            totalFollowers: payload.totalFollowers ?? 0,
            occurredAt: payload.occurredAt,
          });
        }
        break;
      }
      case "business.update_rejected": {
        const shopName = payload.businessName || "Gian hàng đối tác";
        const reason = payload.reason || "Thông tin chưa đạt yêu cầu.";
        const recipientTargets = Array.from(
          new Set(
            [payload.ownerId, payload.requestedBy, payload.businessId]
              .map((v) => (v ? String(v) : ""))
              .filter(Boolean),
          ),
        );
        for (const recId of recipientTargets) {
          targets.push({
            recipientId: recId,
            recipientType: "BUSINESS",
            type: "SYSTEM",
            priority: "HIGH",
            title: "Yêu cầu cập nhật hồ sơ bị từ chối",
            message: `Yêu cầu cập nhật hồ sơ "${shopName}" chưa được duyệt: ${reason}`,
            actionUrl: "/seller/business/notifications",
          });
        }
        break;
      }
      case "business.rejected": {
        const shopName = payload.businessName || "Gian hàng đối tác";
        const reason = payload.rejectionReason || "Hồ sơ chưa đạt tiêu chuẩn thẩm định.";
        if (payload.ownerUserId) {
          targets.push({
            recipientId: String(payload.ownerUserId),
            recipientType: "USER",
            type: "SYSTEM",
            priority: "HIGH",
            title: "Hồ sơ đối tác bị từ chối",
            message: `Hồ sơ "${shopName}" bị từ chối. Lý do: ${reason}. Bấm để xem chi tiết.`,
            actionUrl: "/seller/pending?view=rejected",
          });
        }
        break;
      }
      case "AFFILIATE_COMMISSION_AVAILABLE": {
        if (payload.userId) {
          const amountVal = Number(payload.amount || 0).toLocaleString("vi-VN");
          const bookLabel = payload.bookTitle ? ` (${payload.bookTitle})` : "";
          targets.push({
            recipientId: String(payload.userId),
            recipientType: "USER",
            type: "PAYMENT_SUCCESS",
            priority: "HIGH",
            title: "Hoa hồng đã khả dụng!",
            message: `Khoản hoa hồng +${amountVal}đ${bookLabel} đã hoàn tất đối soát và được cộng vào Số dư khả dụng.`,
            actionUrl: "/account/affiliate/dashboard",
          });
        }
        break;
      }
      case "AFFILIATE_COMMISSION_CREATED": {
        if (payload.userId) {
          const amountVal = Number(payload.totalCommissionAmount || 0).toLocaleString("vi-VN");
          targets.push({
            recipientId: String(payload.userId),
            recipientType: "USER",
            type: "ORDER_STATUS",
            priority: "NORMAL",
            title: "Ghi nhận đơn giới thiệu mới",
            message: `Đơn ${payload.orderCode || ""} đã tạo ${payload.commissionsCount || 1} khoản hoa hồng chờ duyệt (+${amountVal}đ).`,
            actionUrl: "/account/affiliate/dashboard",
          });
        }
        break;
      }
      case "AFFILIATE_APPLICATION_SUBMITTED": {
        const applicantName = payload.displayName || "Đối tác mới";
        const codeLabel = payload.affiliateCode ? ` (${payload.affiliateCode})` : "";
        targets.push({
          recipientId: "admin_channel",
          recipientType: "ADMIN",
          type: "SYSTEM",
          priority: "HIGH",
          title: "Đơn đăng ký Tiếp thị liên kết mới",
          message: `${applicantName}${codeLabel} vừa gửi hồ sơ đăng ký Tiếp thị liên kết cần xét duyệt.`,
          actionUrl: "/admin/affiliates",
        });
        break;
      }
      case "RETURN_FORWARDED": {
        const retId = String(payload.returnRequestId || "");
        const bookLabel = payload.bookTitle ? `"${payload.bookTitle}"` : "sản phẩm";
        const sellerTarget = payload.ownerUserId || payload.storeId;
        if (sellerTarget) {
          targets.push({
            recipientId: String(sellerTarget),
            recipientType: "BUSINESS",
            type: "ORDER_STATUS",
            priority: "HIGH",
            title: "Yêu cầu hoàn hàng / hoàn tiền mới",
            message: `Khách hàng gửi yêu cầu đổi trả cho ${bookLabel} (Đơn #${code}). Vui lòng phản hồi trong 24h.`,
            actionUrl: retId ? `/seller/returns/${retId}` : "/seller/returns",
          });
        }
        targets.push({
          recipientId: "admin_channel",
          recipientType: "ADMIN",
          type: "ORDER_STATUS",
          priority: "NORMAL",
          title: "Phát sinh yêu cầu hoàn trả (Đóng băng Escrow)",
          message: `Đơn #${code} (${bookLabel}) vừa phát sinh yêu cầu hoàn trả. Ký quỹ đã tự động đóng băng.`,
          actionUrl: "/admin/escrow",
        });
        break;
      }
      case "RETURN_SELLER_ACCEPTED": {
        const retId = String(payload.returnRequestId || "");
        const isDigital = payload.format === "DIGITAL" || payload.requiresShipping === false;
        const bookLabel = payload.bookTitle ? `"${payload.bookTitle}"` : "sản phẩm";
        if (payload.userId) {
          targets.push({
            recipientId: String(payload.userId),
            recipientType: "USER",
            type: "ORDER_STATUS",
            priority: "HIGH",
            title: "Shop đã đồng ý hoàn trả",
            message: isDigital
              ? `Shop đã đồng ý hoàn tiền Ebook ${bookLabel}. Sàn HUKI đang xử lý chuyển khoản hoàn tiền về STK của bạn.`
              : `Shop đã đồng ý đổi trả ${bookLabel}. Bưu tá HuKi Express sẽ đến địa chỉ của bạn nhận lại sách hoàn.`,
            actionUrl: `/returns?orderId=${encodeURIComponent(String(payload.orderId || ""))}&returnId=${encodeURIComponent(retId)}`,
          });
        }
        targets.push({
          recipientId: "admin_channel",
          recipientType: "ADMIN",
          type: "ORDER_STATUS",
          priority: "HIGH",
          title: "Shop đồng ý hoàn — Chờ hoàn tiền Buyer",
          message: `Shop đã chấp thuận hoàn ${bookLabel} (Đơn #${code}). Vui lòng kiểm tra và hoàn tiền cho Buyer tại Ký quỹ.`,
          actionUrl: "/admin/escrow",
        });
        break;
      }
      case "RETURN_SELLER_DISPUTED": {
        const retId = String(payload.returnRequestId || "");
        const bookLabel = payload.bookTitle ? `"${payload.bookTitle}"` : "sản phẩm";
        if (payload.userId) {
          targets.push({
            recipientId: String(payload.userId),
            recipientType: "USER",
            type: "ORDER_STATUS",
            priority: "HIGH",
            title: "Shop đã gửi phản biện khiếu nại",
            message: `Shop không đồng ý yêu cầu hoàn ${bookLabel} và đã gửi bằng chứng lên Trọng tài Sàn HUKI.`,
            actionUrl: `/returns?orderId=${encodeURIComponent(String(payload.orderId || ""))}&returnId=${encodeURIComponent(retId)}`,
          });
        }
        targets.push({
          recipientId: "admin_channel",
          recipientType: "ADMIN",
          type: "WATCHDOG_ALERT",
          priority: "CRITICAL",
          title: "Tranh chấp mới cần Trọng tài phân xử",
          message: `Shop vừa phản biện yêu cầu hoàn ${bookLabel} (Đơn #${code}). Cần Admin phân xử.`,
          actionUrl: retId ? `/admin/disputes/${retId}` : "/admin/disputes",
        });
        break;
      }
      case "DISPUTE_ARBITRATED": {
        const retId = String(payload.returnRequestId || payload.disputeId || "");
        const isBuyerWin = payload.ruling === "BUYER_WINS";
        const isPartial = payload.ruling === "PARTIAL_SETTLEMENT";
        const bookLabel = payload.bookTitle ? `"${payload.bookTitle}"` : "sản phẩm";
        const adminNotes = String(payload.notes || payload.reason || "").trim();
        const notesSuffix = adminNotes ? ` Lời nhắn Trọng tài: "${adminNotes}"` : "";

        if (payload.userId) {
          targets.push({
            recipientId: String(payload.userId),
            recipientType: "USER",
            type: "ORDER_STATUS",
            priority: "HIGH",
            title: isBuyerWin
              ? "Phán quyết Sàn: Bạn thắng khiếu nại"
              : isPartial
                ? "Phán quyết Sàn: Hòa giải một phần"
                : "Phán quyết Sàn: Từ chối hoàn trả",
            message: (isBuyerWin
              ? `Trọng tài Sàn HUKI chấp thuận hoàn tiền cho ${bookLabel} (Đơn #${code}). Sàn đang chuyển khoản hoàn tiền về STK của bạn.`
              : isPartial
                ? `Trọng tài Sàn HUKI đã ra phán quyết hòa giải cho ${bookLabel} (Đơn #${code}).`
                : `Trọng tài Sàn HUKI bác bỏ yêu cầu hoàn trả ${bookLabel} (Đơn #${code}). Tiền hàng đã được giải ngân cho Shop.`) + notesSuffix,
            actionUrl: `/returns?orderId=${encodeURIComponent(String(payload.orderId || ""))}&returnId=${encodeURIComponent(retId)}`,
          });
        }
        const sellerTarget = payload.ownerUserId || payload.storeId;
        if (sellerTarget) {
          targets.push({
            recipientId: String(sellerTarget),
            recipientType: "BUSINESS",
            type: "ORDER_STATUS",
            priority: "HIGH",
            title: isBuyerWin
              ? "Phán quyết Sàn: Khách hàng thắng kiện"
              : isPartial
                ? "Phán quyết Sàn: Hòa giải một phần"
                : "Phán quyết Sàn: Shop thắng kiện",
            message: (isBuyerWin
              ? `Trọng tài Sàn HUKI phán quyết hoàn tiền cho khách đối với ${bookLabel} (Đơn #${code}).`
              : isPartial
                ? `Trọng tài Sàn HUKI đã ra phán quyết hòa giải cho ${bookLabel} (Đơn #${code}).`
                : `Trọng tài Sàn HUKI bảo vệ quyền lợi Shop cho ${bookLabel} (Đơn #${code}). Doanh thu ròng đã giải ngân về Ví.`) + notesSuffix,
            actionUrl: retId ? `/seller/returns/${retId}` : "/seller/returns",
          });
        }
        targets.push({
          recipientId: "admin_channel",
          recipientType: "ADMIN",
          type: "ORDER_STATUS",
          priority: "NORMAL",
          title: "Đã ban hành phán quyết trọng tài",
          message: `Đơn #${code}: ${isBuyerWin ? "Khách thắng kiện (Chờ hoàn tiền Buyer)" : isPartial ? "Hòa giải một phần" : "Shop thắng kiện (Đã giải ngân)"}.${notesSuffix}`,
          actionUrl: "/admin/escrow",
        });
        break;
      }
      case "ESCROW_STATUS_UPDATED": {
        const status = String(payload.status || "");
        const amountStr = Number(payload.amount || 0).toLocaleString("vi-VN");
        const bookLabel = payload.bookTitle ? `"${payload.bookTitle}"` : "sản phẩm";
        if (status === "REFUNDED") {
          if (payload.userId) {
            targets.push({
              recipientId: String(payload.userId),
              recipientType: "USER",
              type: "PAYMENT_SUCCESS",
              priority: "HIGH",
              title: "Sàn HUKI đã hoàn tiền thành công",
              message: `Khoản hoàn ${amountStr}đ cho ${bookLabel} (Đơn #${code}) đã được Sàn chuyển khoản hoàn trả thành công.`,
              actionUrl: `/orders/${payload.orderId}`,
            });
          }
          const sellerTarget = payload.ownerUserId || payload.storeId;
          if (sellerTarget) {
            targets.push({
              recipientId: String(sellerTarget),
              recipientType: "BUSINESS",
              type: "ORDER_STATUS",
              priority: "NORMAL",
              title: "Sàn đã hoàn tiền đơn hoàn trả cho khách",
              message: `Sàn HUKI đã hoàn tất chuyển khoản hoàn trả ${amountStr}đ cho khách (Đơn #${code}).`,
              actionUrl: "/seller/returns",
            });
          }
        } else if (status === "RELEASED") {
          const sellerTarget = payload.ownerUserId || payload.storeId;
          if (sellerTarget) {
            targets.push({
              recipientId: String(sellerTarget),
              recipientType: "BUSINESS",
              type: "PAYMENT_SUCCESS",
              priority: "HIGH",
              title: "Sàn đã giải ngân doanh thu về Ví",
              message: `Doanh thu của ${bookLabel} (Đơn #${code}) đã được giải ngân vào Số dư khả dụng.`,
              actionUrl: "/seller/finance",
            });
          }
        }
        targets.push({
          recipientId: "admin_channel",
          recipientType: "ADMIN",
          type: "SYSTEM",
          priority: "LOW",
          title: "Cập nhật đối soát Ký quỹ",
          message: `Đơn #${code} (${bookLabel}) đã chuyển sang ${status}.`,
          actionUrl: "/admin/escrow",
        });
        break;
      }
      case "RETURN_REQUESTED": {
        const retId = String(payload.returnRequestId || "");
        const bookLabel = payload.bookTitle ? `"${payload.bookTitle}"` : "sản phẩm";
        const sellerTarget = payload.ownerUserId || payload.storeId;
        if (sellerTarget) {
          targets.push({
            recipientId: String(sellerTarget),
            recipientType: "BUSINESS",
            type: "ORDER_STATUS",
            priority: "HIGH",
            title: "Yêu cầu hoàn hàng / hoàn tiền mới",
            message: `Khách hàng gửi yêu cầu đổi trả cho ${bookLabel} (Đơn #${code}).`,
            actionUrl: retId ? `/seller/returns/${retId}` : "/seller/returns",
          });
        }
        targets.push({
          recipientId: "admin_channel",
          recipientType: "ADMIN",
          type: "ORDER_STATUS",
          priority: "NORMAL",
          title: "Yêu cầu đổi trả mới",
          message: `Đơn #${code} (${bookLabel}) vừa phát sinh yêu cầu đổi trả.`,
          actionUrl: "/admin/escrow",
        });
        break;
      }
      case "RETURN_PICKED_UP": {
        const bookLabel = payload.bookTitle ? `"${payload.bookTitle}"` : "sản phẩm";
        const sellerTarget = payload.ownerUserId || payload.storeId;
        if (sellerTarget) {
          targets.push({
            recipientId: String(sellerTarget),
            recipientType: "BUSINESS",
            type: "ORDER_STATUS",
            priority: "NORMAL",
            title: "Bưu tá đã lấy hàng hoàn",
            message: `Bưu tá đã lấy ${bookLabel} (Đơn #${code}) từ khách để hoàn về Shop.`,
            actionUrl: "/seller/returns",
          });
        }
        targets.push({
          recipientId: "admin_channel",
          recipientType: "ADMIN",
          type: "ORDER_STATUS",
          priority: "LOW",
          title: "Cập nhật hoàn trả: Đã lấy hàng hoàn",
          message: `Bưu tá đã lấy ${bookLabel} (Đơn #${code}) từ khách hàng.`,
          actionUrl: "/admin/escrow",
        });
        break;
      }
      case "RETURN_DELIVERED_TO_STORE": {
        const bookLabel = payload.bookTitle ? `"${payload.bookTitle}"` : "sản phẩm";
        const sellerTarget = payload.ownerUserId || payload.storeId;
        if (sellerTarget) {
          targets.push({
            recipientId: String(sellerTarget),
            recipientType: "BUSINESS",
            type: "ORDER_STATUS",
            priority: "HIGH",
            title: "Hàng hoàn đã giao về Shop",
            message: `Bưu tá đã giao ${bookLabel} (Đơn #${code}) về Shop. Vui lòng kiểm tra và xác nhận đã nhận hàng.`,
            actionUrl: "/seller/returns",
          });
        }
        targets.push({
          recipientId: "admin_channel",
          recipientType: "ADMIN",
          type: "ORDER_STATUS",
          priority: "NORMAL",
          title: "Hàng hoàn đã về kho Shop",
          message: `Bưu tá đã giao ${bookLabel} (Đơn #${code}) về kho Shop, chờ Shop xác nhận nhận hàng.`,
          actionUrl: "/admin/escrow",
        });
        break;
      }
      case "RETURN_STORE_RECEIVED": {
        const bookLabel = payload.bookTitle ? `"${payload.bookTitle}"` : "sản phẩm";
        if (payload.userId) {
          targets.push({
            recipientId: String(payload.userId),
            recipientType: "USER",
            type: "ORDER_STATUS",
            priority: "NORMAL",
            title: "Shop đã nhận lại hàng hoàn",
            message: `Shop đã xác nhận nhận lại ${bookLabel} (Đơn #${code}). Sàn đang xử lý hoàn tiền cho bạn.`,
            actionUrl: `/orders/${payload.orderId || ""}`,
          });
        }
        targets.push({
          recipientId: "admin_channel",
          recipientType: "ADMIN",
          type: "ORDER_STATUS",
          priority: "HIGH",
          title: "Shop đã nhận hàng hoàn — Chờ hoàn tiền",
          message: `Shop đã xác nhận nhận lại ${bookLabel} (Đơn #${code}). Admin có thể thực hiện hoàn tiền ngay tại Ký quỹ.`,
          actionUrl: "/admin/escrow",
        });
        break;
      }
      case "RETURN_COMPLETED": {
        const bookLabel = payload.bookTitle ? `"${payload.bookTitle}"` : "sản phẩm";
        targets.push({
          recipientId: "admin_channel",
          recipientType: "ADMIN",
          type: "ORDER_STATUS",
          priority: "NORMAL",
          title: "Hoàn tất luồng đổi trả",
          message: `Yêu cầu đổi trả ${bookLabel} (Đơn #${code}) đã hoàn tất.`,
          actionUrl: "/admin/escrow",
        });
        break;
      }
    }
    return targets.filter(
      (target, index, all) =>
        all.findIndex(
          (item) =>
            item.recipientId === target.recipientId &&
            item.type === target.type,
        ) === index,
    );
  }

  private sellers(
    targets: Target[],
    payload: Record<string, any>,
    title: string,
  ) {
    for (const seller of payload.sellerOrders ?? []) {
      if (seller.ownerUserId)
        targets.push({
          recipientId: seller.ownerUserId,
          recipientType: "BUSINESS",
          type: "ORDER_STATUS",
          title,
          message: `Đơn hàng ${payload.orderCode ?? payload.orderId} đã được hủy.`,
          actionUrl: `/seller/orders/${seller.sellerOrderId}`,
        });
    }
  }

  private shippingTitle(eventType: string) {
    if (eventType === SHIPPING_EVENTS.CREATED) return "Đã tạo vận đơn";
    if (eventType === SHIPPING_EVENTS.DELIVERED) return "Giao hàng thành công";
    if (eventType === SHIPPING_EVENTS.FAILED)
      return "Giao hàng chưa thành công";
    return "Đơn hàng đang được giao";
  }

  private preview(content: unknown) {
    const text = typeof content === "string" ? content.trim() : "";
    return text ? text.slice(0, 160) : "Bạn có một tin nhắn mới.";
  }
}
