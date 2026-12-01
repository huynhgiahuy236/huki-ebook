const OFFICIAL_STORE_ALIASES = [
  '77777777-0000-4000-8000-000000000001',
  '88888888-0000-4000-8000-000000000001',
  '99999999-0000-4000-8000-000000000001',
  '3094e54e-2549-42cc-92fb-14a8f8589277',
  '1079fc76-a467-48a9-8034-b072aaa5afea',
  'nha-sach-huki-official',
  'huki-official',
];

function expandOfficialAliases(ids: string[]): string[] {
  const result = new Set(ids.filter(Boolean));
  if (Array.from(result).some((id) => OFFICIAL_STORE_ALIASES.includes(id))) {
    OFFICIAL_STORE_ALIASES.forEach((alias) => result.add(alias));
  }
  return Array.from(result);
}

import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { randomUUID } from "crypto";
import { Model, Types } from "mongoose";
import { RabbitMqEventBus } from "@huki/shared";
import { CommunityActor } from "../../common/community-auth.guard";
import { SellerScopeResolverService } from "../notifications/seller-scope-resolver.service";
import {
  Conversation,
  ConversationDocument,
  ConversationParticipant,
} from "../../entities/conversation.schema";
import { Message, MessageDocument } from "../../entities/message.schema";
import {
  ChatPaginationDto,
  CreateConversationDto,
  SendMessageDto,
} from "./dto/chat.dto";
import { throwForbidden, throwBadRequest, throwNotFound } from '@huki/shared/errors';
import { ErrorCode } from '@huki/shared/errors';

export interface ChatDelivery {
  data: Record<string, unknown>;
  participantIds: string[];
  recipientIds: string[];
}

export interface ReadReceipt {
  conversationId: string;
  readerId: string;
  messageIds: string[];
  readAt: string;
  participantIds: string[];
}

@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);
  private readonly creatingConversationLocks = new Map<string, Promise<any>>();

  constructor(
    @InjectModel(Conversation.name)
    private readonly conversations: Model<ConversationDocument>,
    @InjectModel(Message.name)
    private readonly messages: Model<MessageDocument>,
    private readonly eventBus: RabbitMqEventBus,
    @Optional()
    private readonly sellerScopeResolver?: SellerScopeResolverService,
  ) {}

  async listConversations(actor: CommunityActor, storeId?: string) {
    const storeIds = storeId ? storeId.split(',').map((s) => s.trim()).filter(Boolean) : [];
    const filter = storeIds.length > 0
      ? { "participants.id": { $in: storeIds } }
      : { "participants.id": actor.sub };
    const conversations = await this.conversations
      .find(filter)
      .sort({ updatedAt: -1 })
      .limit(100)
      .exec();

    const effectiveId = storeIds[0] || actor.sub;
    const mapped = conversations.map((item) => this.conversationView(item, effectiveId, storeIds));
    await this.enrichStoreAvatars(mapped);
    return { data: mapped };
  }

  private async resolveRemoteStoreMeta(
    id: string,
  ): Promise<{ logo?: string; name?: string } | null> {
    if (!id) return null;
    const businessBase = (
      process.env.BUSINESS_SERVICE_URL ||
      `http://localhost:${process.env.BUSINESS_SERVICE_PORT || 3002}`
    ).replace(/\/$/, '');
    const apiPrefix = businessBase.endsWith('/api/v1') ? businessBase : `${businessBase}/api/v1`;

    const endpoints = [
      `${apiPrefix}/stores/${encodeURIComponent(id)}`,
      `${apiPrefix}/businesses/${encodeURIComponent(id)}`,
      `${apiPrefix}/stores/slug/${encodeURIComponent(id)}`,
    ];

    let fallbackName: string | undefined;
    for (const url of endpoints) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 1500);
        const res = await fetch(url, { signal: controller.signal });
        clearTimeout(timeoutId);
        if (!res.ok) continue;
        const json: any = await res.json();
        const data = json?.data?.data ?? json?.data ?? json;
        if (!data || typeof data !== 'object') continue;
        const primaryStore = Array.isArray(data?.stores) ? data.stores[0] : undefined;
        const resolvedName =
          primaryStore?.name ||
          data?.name ||
          data?.displayName ||
          data?.business?.name;
        if (typeof resolvedName === 'string' && resolvedName.trim() && !fallbackName) {
          fallbackName = resolvedName.trim();
        }
        const logo =
          data?.logo ||
          data?.logoUrl ||
          data?.avatar ||
          data?.avatarUrl ||
          primaryStore?.logo ||
          data?.business?.logo ||
          data?.business?.avatar;
        if (typeof logo === 'string' && logo.trim() && !logo.trim().toLowerCase().startsWith('blob:')) {
          return {
            logo: logo.trim(),
            name: fallbackName,
          };
        }
      } catch {
        // try next endpoint
      }
    }
    return fallbackName ? { name: fallbackName } : null;
  }

  private async enrichStoreAvatars(
    conversations: Array<{ store: { id: string; name: string; logo?: string | null; avatar?: string | null } | null }>,
  ) {
    const missingIds = Array.from(
      new Set(
        conversations
          .map((c) => c.store)
          .filter(
            (s): s is { id: string; name: string; logo?: string | null; avatar?: string | null } =>
              Boolean(s?.id && (!s.logo || s.logo.toLowerCase().startsWith('blob:'))),
          )
          .map((s) => s.id),
      ),
    );
    if (missingIds.length === 0) return;

    const metaMap = new Map<string, { logo?: string; name?: string }>();
    await Promise.all(
      missingIds.slice(0, 20).map(async (id) => {
        const meta = await this.resolveRemoteStoreMeta(id);
        if (meta) {
          metaMap.set(id, meta);
        }
      }),
    );

    const genericNames = new Set(['store', 'gian hàng huki', 'cửa hàng sách huki', 'gian hàng']);
    for (const c of conversations) {
      if (!c.store) continue;
      const meta = metaMap.get(c.store.id);
      if (!meta) continue;
      if ((!c.store.logo || c.store.logo.toLowerCase().startsWith('blob:')) && meta.logo) {
        c.store.logo = meta.logo;
        c.store.avatar = meta.logo;
      }
      if (meta.name && (!c.store.name || genericNames.has(c.store.name.trim().toLowerCase()))) {
        c.store.name = meta.name;
      }
    }
  }

  async getConversation(
    actor: CommunityActor,
    conversationId: string,
    query: ChatPaginationDto,
  ) {
    const effectiveId = query.storeId?.trim() || actor.sub;
    const conversation = await this.requireConversation(
      conversationId,
      actor.sub,
      query.storeId,
    );
    const result = await this.messagePage(conversationId, query);
    const view = this.conversationView(conversation!, effectiveId);
    await this.enrichStoreAvatars([view]);
    return {
      data: {
        ...view,
        messages: result.data,
        pagination: result.pagination,
      },
    };
  }

  async getMessages(
    actor: CommunityActor,
    conversationId: string,
    query: ChatPaginationDto,
  ) {
    await this.requireConversation(conversationId, actor.sub, query.storeId);
    return this.messagePage(conversationId, query);
  }

  async createConversation(actor: CommunityActor, dto: CreateConversationDto) {
    if (!actor || !actor.sub) {
      throwForbidden(ErrorCode.CHAT_BLOCKED);
    }

    const contextType = dto.contextType || "ORDER";
    const contextId = dto.contextId || dto.storeId || "GENERAL";
    const storeIds = expandOfficialAliases(
      dto.storeId ? dto.storeId.split(',').map((s) => s.trim()).filter(Boolean) : [],
    );
    const primaryStoreId = storeIds[0] || dto.storeId;
    const candidateIds = storeIds.length > 0 ? storeIds : [dto.storeId];
    const lockKey = `${actor.sub}::${[...candidateIds].sort().join('|')}`;

    const pending = this.creatingConversationLocks.get(lockKey);
    if (pending) {
      return pending;
    }

    const task = (async () => {
      const existing = await this.conversations.findOne(
        {
          type: "USER_TO_STORE",
          status: { $ne: "CLOSED" },
          participants: {
            $all: [
              { $elemMatch: { type: "USER", id: actor.sub } },
              { $elemMatch: { type: "BUSINESS", id: { $in: candidateIds } } },
            ],
          },
        },
        null,
        { sort: { "lastMessage.createdAt": -1, updatedAt: -1 } },
      );

      if (existing) {
        const existingView = this.conversationView(existing, actor.sub, storeIds);
        await this.enrichStoreAvatars([existingView]);
        return {
          message: "Conversation already exists",
          data: existingView,
        };
      }

      const remoteStoreMeta = await this.resolveRemoteStoreMeta(primaryStoreId);
      const participants: ConversationParticipant[] = [
        {
          type: "USER",
          id: actor.sub,
          name: this.actorName(actor),
          avatar: actor.avatar,
        },
        {
          type: "BUSINESS",
          id: primaryStoreId,
          name: dto.storeName?.trim() || remoteStoreMeta?.name || "Store",
          avatar: remoteStoreMeta?.logo,
        },
      ];
      const conversation = await this.conversations.create({
        participants,
        type: "USER_TO_STORE",
        context: { type: contextType, id: contextId },
        unreadCount: { [actor.sub]: 0, [primaryStoreId]: 0 },
      });

      let delivery: ChatDelivery | undefined;
      if (dto.initialMessage?.trim()) {
        delivery = await this.sendMessage(actor, conversation.id, {
          content: dto.initialMessage.trim(),
          messageType: "TEXT",
        });
      }

      const createdView = this.conversationView(conversation!, actor.sub);
      await this.enrichStoreAvatars([createdView]);
      return {
        message: "Conversation created",
        data: {
          ...createdView,
          messages: delivery ? [delivery.data] : [],
        },
        delivery,
      };
    })().finally(() => {
      this.creatingConversationLocks.delete(lockKey);
    });

    this.creatingConversationLocks.set(lockKey, task);
    return task;
  }

  async sendMessage(
    actor: CommunityActor,
    conversationId: string,
    dto: SendMessageDto,
  ): Promise<ChatDelivery> {
    this.validateAttachments(dto);
    const conversation = await this.ensureWritable(actor, conversationId, dto.storeId);
    const storeId = dto.storeId;
    const effectiveActorId = storeId?.trim() || actor.sub;

    const sender = this.participant(conversation!, actor.sub, dto.storeId);
    const isStoreActing = Boolean(dto.storeId && sender.type === "BUSINESS");

    const recipientIds = conversation!.participants
      .filter((item) => item.id !== effectiveActorId)
      .map((item) => item.id);
    const message = await this.messages.create({
      conversationId: conversation!._id,
      senderType: isStoreActing ? "BUSINESS" : sender!.type,
      senderId: isStoreActing ? dto.storeId! : actor.sub,
      senderName: isStoreActing ? sender!.name : this.actorName(actor, sender!.name),
      senderAvatar: isStoreActing ? (sender!.avatar || actor.avatar) : (actor.avatar ?? sender!.avatar),
      content: dto.content.trim(),
      messageType: dto.messageType ?? "TEXT",
      attachments: dto.attachments ?? [],
      metadata: dto.metadata,
      status: "SENT",
      readBy: [effectiveActorId],
    });

    const unreadIncrement = Object.fromEntries(
      recipientIds.map((id) => [`unreadCount.${this.safeMapKey(id)}`, 1]),
    );
    const update = await this.conversations.updateOne(
      { _id: conversation!._id, status: "ACTIVE" },
      {
        $set: {
          lastMessage: {
            id: message._id,
            content: message.content,
            senderType: message.senderType,
            senderId: message.senderId,
            createdAt: message.createdAt,
          },
        },
        ...(recipientIds.length ? { $inc: unreadIncrement } : {}),
      },
    );
    if (!update.matchedCount) {
      await this.messages.deleteOne({ _id: message._id });
      throwBadRequest(ErrorCode.CHAT_BUSINESS_SUSPENDED);
    }

    const resolvedBusinessIds: string[] = [];
    if (this.sellerScopeResolver) {
      const businessParticipants = conversation!.participants.filter(
        (item) => item.type === "BUSINESS",
      );
      const resolvedScopes = await Promise.all(
        businessParticipants.map((item) =>
          this.sellerScopeResolver!.resolveTarget(item.id),
        ),
      );
      for (const scope of resolvedScopes) {
        resolvedBusinessIds.push(
          ...scope.businessIds,
          ...scope.storeIds,
          ...scope.ownerUserIds,
        );
      }
    }

    const data = this.messageView(message);
    void this.publishMessageEvent(data, conversation!, recipientIds);
    return {
      data,
      participantIds: expandOfficialAliases([
        ...conversation!.participants.map((item) => item.id),
        ...resolvedBusinessIds,
        ...(storeId
          ? storeId.split(',').map((s) => s.trim()).filter(Boolean)
          : []),
      ]),
      recipientIds,
    };
  }

  async closeConversation(actor: CommunityActor, conversationId: string) {
    const conversation = await this.requireConversation(
      conversationId,
      actor.sub,
    );
    if (conversation!.status !== "CLOSED") {
      conversation!.status = "CLOSED";
      await conversation!.save();
    }
    return { message: "Conversation closed" };
  }

  async markRead(
    actor: CommunityActor,
    conversationId: string,
    storeId?: string,
  ): Promise<ReadReceipt> {
    const conversation = await this.requireConversation(
      conversationId,
      actor.sub,
      storeId,
    );
    const storeIds = storeId ? storeId.split(',').map((s) => s.trim()).filter(Boolean) : [];
    const effectiveActorIds = storeIds.length > 0 ? storeIds : [actor.sub];
    const primaryId = effectiveActorIds[0];
    const unread = await this.messages
      .find({
        conversationId: conversation!._id,
        senderId: { $nin: effectiveActorIds },
        status: { $ne: "READ" },
      })
      .select("_id")
      .exec();
    const messageIds = unread.map((message) => message.id);
    const readAt = new Date();

    if (messageIds.length) {
      await this.messages.updateMany(
        { _id: { $in: unread.map((message) => message._id) } },
        {
          $set: { status: "READ", readAt },
          $addToSet: { readBy: primaryId },
        },
      );
    }
    const resetUnread: Record<string, number> = {};
    for (const id of effectiveActorIds) {
      resetUnread[`unreadCount.${this.safeMapKey(id)}`] = 0;
    }
    await this.conversations.updateOne(
      { _id: conversation!._id },
      { $set: resetUnread },
    );

    return {
      conversationId,
      readerId: primaryId,
      messageIds,
      readAt: readAt.toISOString(),
      participantIds: expandOfficialAliases([
        ...conversation!.participants.map((item) => item.id),
        ...(storeId
          ? storeId.split(',').map((s) => s.trim()).filter(Boolean)
          : []),
      ]),
    };
  }

  async markDelivered(messageId: string) {
    if (!Types.ObjectId.isValid(messageId)) return null;
    const deliveredAt = new Date();
    const message = await this.messages.findOneAndUpdate(
      { _id: messageId, status: "SENT" },
      { $set: { status: "DELIVERED", deliveredAt } },
      { new: true },
    );
    return message ? this.messageView(message) : null;
  }

  async markConversationDelivered(
    actor: CommunityActor,
    conversationId: string,
    storeId?: string,
  ) {
    const conversation = await this.requireConversation(
      conversationId,
      actor.sub,
      storeId,
    );
    const storeIds = storeId ? storeId.split(',').map((s) => s.trim()).filter(Boolean) : [];
    const effectiveActorIds = storeIds.length > 0 ? storeIds : [actor.sub];
    const pending = await this.messages
      .find({
        conversationId: conversation!._id,
        senderId: { $nin: effectiveActorIds },
        status: "SENT",
      })
      .select("_id")
      .exec();
    if (!pending.length) return [];
    const deliveredAt = new Date();
    await this.messages.updateMany(
      { _id: { $in: pending.map((message) => message._id) } },
      { $set: { status: "DELIVERED", deliveredAt } },
    );
    return pending.map((message) => message.id);
  }

  async requireParticipantIds(actor: CommunityActor, conversationId: string, storeId?: string) {
    const conversation = await this.requireConversation(
      conversationId,
      actor.sub,
      storeId,
    );
    return conversation!.participants.map((item) => item.id);
  }

  async ensureWritable(actor: CommunityActor, conversationId: string, storeId?: string) {
    const conversation = await this.requireConversation(
      conversationId,
      actor.sub,
      storeId,
    );
    if (conversation!.status !== "ACTIVE") {
      throwBadRequest(ErrorCode.CHAT_BUSINESS_SUSPENDED);
    }
    return conversation;
  }

  private async requireConversation(id: string, actorId: string, storeId?: string) {
    if (!Types.ObjectId.isValid(id)) {
      throwNotFound(ErrorCode.CHAT_CONVERSATION_NOT_FOUND);
    }
    const conversation = await this.conversations.findById(id);
    if (!conversation) throwNotFound(ErrorCode.CHAT_CONVERSATION_NOT_FOUND);
    this.participant(conversation!, actorId, storeId);
    return conversation!;
  }

  private participant(conversation: ConversationDocument, actorId: string, storeId?: string) {
    const storeIds = storeId ? storeId.split(',').map((s) => s.trim()).filter(Boolean) : [];
    const participant = conversation.participants.find(
      (item) => item.id === actorId || (storeIds.length > 0 && storeIds.includes(item.id)) || (storeId && item.id === storeId),
    );
    if (!participant) {
      throwForbidden(ErrorCode.CHAT_BLOCKED);
    }
    return participant;
  }

  private async messagePage(id: string, query: ChatPaginationDto) {
    const filter = { conversationId: new Types.ObjectId(id) };
    const [messages, total] = await Promise.all([
      this.messages
        .find(filter)
        .sort({ createdAt: -1 })
        .skip((query.page - 1) * query.limit)
        .limit(query.limit)
        .exec(),
      this.messages.countDocuments(filter),
    ]);
    return {
      data: messages.reverse().map((message) => this.messageView(message)),
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
        hasNext: query.page * query.limit < total,
      },
    };
  }

  private conversationView(
    conversation: ConversationDocument,
    actorId: string,
    storeIds: string[] = [],
  ) {
    const user = conversation.participants.find((item) => item.type === "USER");
    const store = conversation.participants.find(
      (item) => item.type === "BUSINESS",
    );
    const effectiveIds = storeIds.length > 0 ? storeIds : [actorId];
    return {
      id: conversation.id,
      type: conversation.type,
      user: user
        ? { id: user.id, fullName: user.name, avatar: user.avatar }
        : null,
      store: store
        ? { id: store.id, name: store.name, logo: store.avatar }
        : null,
      lastMessage: conversation.lastMessage
        ? {
            id: String(conversation.lastMessage.id),
            content: conversation.lastMessage.content,
            senderType: conversation.lastMessage.senderType,
            senderId: conversation.lastMessage.senderId,
            createdAt: conversation.lastMessage.createdAt,
          }
        : null,
      unreadCount: this.unreadForMulti(conversation, effectiveIds),
      context: conversation.context,
      status: conversation.status,
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt,
    };
  }

  private messageView(message: MessageDocument): Record<string, unknown> {
    return {
      id: message.id,
      conversationId: String(message.conversationId),
      senderType: message.senderType,
      senderId: message.senderId,
      senderName: message.senderName,
      senderAvatar: message.senderAvatar,
      content: message.content,
      messageType: message.messageType,
      attachments: message.attachments,
      metadata: (message as any).metadata,
      status: message.status,
      readBy: message.readBy,
      deliveredAt: message.deliveredAt,
      readAt: message.readAt,
      createdAt: message.createdAt,
      updatedAt: message.updatedAt,
    };
  }

  private unreadForMulti(conversation: ConversationDocument, ids: string[]) {
    return ids.reduce((total, id) => total + this.unreadFor(conversation, id), 0);
  }

  private unreadFor(conversation: ConversationDocument, actorId: string) {
    if (conversation.unreadCount instanceof Map) {
      return conversation.unreadCount.get(actorId) ?? 0;
    }
    return Number(
      (conversation.unreadCount as unknown as Record<string, number>)?.[
        actorId
      ] ?? 0,
    );
  }

  private validateAttachments(dto: SendMessageDto) {
    const attachments = dto.attachments ?? [];
    if (
      dto.messageType === "IMAGE" &&
      !attachments.some((item) => item.type === "IMAGE")
    ) {
      throwBadRequest(ErrorCode.CHAT_MESSAGE_TOO_LONG);
    }
    if (
      dto.messageType === "FILE" &&
      !attachments.some((item) => item.type === "FILE")
    ) {
      throwBadRequest(ErrorCode.CHAT_MESSAGE_TOO_LONG);
    }
  }

  private actorName(actor: CommunityActor, fallback?: string) {
    return actor.fullName?.trim() || actor.email || fallback || "HUKI user";
  }

  private safeMapKey(id: string) {
    if (id.includes(".") || id.includes("$")) {
      throwBadRequest(ErrorCode.CHAT_MESSAGE_TOO_LONG);
    }
    return id;
  }

  private async publishMessageEvent(
    message: Record<string, unknown>,
    conversation: ConversationDocument,
    recipientIds: string[],
  ) {
    try {
      await this.eventBus.publish({
        eventId: randomUUID(),
        eventType: "chat.message.sent",
        occurredAt: new Date().toISOString(),
        producer: "community-service",
        version: 1,
        aggregateId: conversation.id,
        payload: {
          conversationId: conversation.id,
          recipientIds,
          recipients: conversation.participants
            .filter((participant) => recipientIds.includes(participant.id))
            .map((participant) => ({
              id: participant.id,
              type: participant.type,
            })),
          message,
        },
      });
    } catch (error) {
      this.logger.warn(
        `Could not publish chat.message.sent: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
