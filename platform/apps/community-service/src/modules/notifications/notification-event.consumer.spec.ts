import { ORDER_EVENTS, SHIPPING_EVENTS } from "../../../../../libs/shared/src";
import { NotificationEventConsumer } from "./notification-event.consumer";

describe("NotificationEventConsumer", () => {
  const bus = { subscribe: jest.fn() };
  const delivery = { deliver: jest.fn() };
  const gateway = {
    emitFlashSaleUpdate: jest.fn(),
    emitEscrowUpdate: jest.fn(),
  };
  const consumer = new NotificationEventConsumer(bus as any, delivery as any, undefined, gateway as any);

  beforeEach(() => jest.clearAllMocks());

  it("subscribes the durable notification queue", () => {
    consumer.onApplicationBootstrap();
    expect(bus.subscribe).toHaveBeenCalledWith(
      "community-service.order-confirmations",
      expect.arrayContaining([
        ORDER_EVENTS.CREATED,
        "ORDER_ITEMS_CANCELLED",
        SHIPPING_EVENTS.CREATED,
        SHIPPING_EVENTS.DELIVERED,
        "chat.message.sent",
        "review.created",
      ]),
      expect.any(Function),
    );
  });

  it("creates buyer and seller notifications from order events", () => {
    const targets = (consumer as any).targets({
      eventType: ORDER_EVENTS.CREATED,
      payload: {
        orderId: "order-1",
        orderCode: "HUK-001",
        userId: "user-1",
        sellerOrders: [
          { sellerOrderId: "seller-order-1", ownerUserId: "owner-1" },
        ],
      },
    });
    expect(targets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ recipientId: "user-1" }),
        expect.objectContaining({
          recipientId: "owner-1",
          recipientType: "BUSINESS",
        }),
      ]),
    );
  });

  it.each(["refund.succeeded", "refund.failed"])(
    "notifies the buyer and admin when %s is emitted",
    (eventType) => {
      const targets = (consumer as any).targets({
        eventType,
        payload: {
          orderId: "order-1",
          orderCode: "HUK-001",
          orderItemId: "item-1",
          userId: "user-1",
          amount: 125000,
        },
      });

      expect(targets).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            recipientId: "user-1",
            recipientType: "USER",
            actionUrl: "/orders/order-1",
          }),
          expect.objectContaining({
            recipientId: "admin_channel",
            recipientType: "ADMIN",
          }),
        ]),
      );
    },
  );

  it("preserves participant type for chat recipients", () => {
    const targets = (consumer as any).targets({
      eventType: "chat.message.sent",
      payload: {
        conversationId: "conversation-1",
        recipients: [{ id: "owner-1", type: "BUSINESS" }],
        message: { senderName: "Customer", content: "Hello" },
      },
    });
    expect(targets[0]).toEqual(
      expect.objectContaining({
        recipientId: "owner-1",
        recipientType: "BUSINESS",
        type: "NEW_MESSAGE",
        actionUrl: "/seller/chat?conversationId=conversation-1",
      }),
    );
  });

  it("notifies the store owner about a verified review", () => {
    const targets = (consumer as any).targets({
      eventType: "review.created",
      payload: {
        reviewId: "review-1",
        rating: 5,
        storeOwnerId: "owner-1",
      },
    });
    expect(targets).toEqual([
      expect.objectContaining({
        recipientId: "owner-1",
        type: "NEW_REVIEW",
      }),
    ]);
  });

  it("uses /book/:id#reviews for buyer notification links on review.created and review.replied", () => {
    const createdTargets = (consumer as any).targets({
      eventType: "review.created",
      payload: {
        reviewId: "review-2",
        authorId: "buyer-1",
        targetType: "BOOK",
        targetId: "book-1",
        rating: 5,
        storeId: "store-1",
      },
    });
    expect(createdTargets).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          recipientId: "store-1",
          recipientType: "BUSINESS",
          actionUrl: "/seller/reviews?reviewId=review-2",
        }),
        expect.objectContaining({
          recipientId: "buyer-1",
          recipientType: "USER",
          actionUrl: "/book/book-1#reviews",
        }),
      ]),
    );

    const repliedTargets = (consumer as any).targets({
      eventType: "review.replied",
      payload: {
        reviewId: "review-2",
        userId: "buyer-1",
        storeName: "HuKi Store",
        content: "Cảm ơn bạn",
        bookId: "book-1",
      },
    });
    expect(repliedTargets).toEqual([
      expect.objectContaining({
        recipientId: "buyer-1",
        recipientType: "USER",
        type: "NEW_REVIEW",
        actionUrl: "/book/book-1#reviews",
      }),
    ]);
  });

  it("expands BUSINESS chat recipients to store owner user IDs so bell, badge, and push reach the seller", async () => {
    const resolver = {
      resolveTarget: jest.fn().mockResolvedValue({
        businessIds: ["biz-1"],
        storeIds: ["store-1"],
        ownerUserIds: ["owner-user-1", "staff-user-2"],
      }),
    };
    const resolvedConsumer = new NotificationEventConsumer(
      bus as any,
      delivery as any,
      resolver as any,
    );

    await (resolvedConsumer as any).handle({
      eventId: "evt-chat-1",
      eventType: "chat.message.sent",
      payload: {
        conversationId: "conv-1",
        recipients: [{ id: "store-1", type: "BUSINESS" }],
        message: { id: "msg-1", senderName: "Buyer A", content: "Sách còn không shop?" },
      },
    });

    expect(resolver.resolveTarget).toHaveBeenCalledWith("store-1");
    expect(delivery.deliver).toHaveBeenCalledTimes(2);
    expect(delivery.deliver).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientId: "owner-user-1",
        recipientType: "BUSINESS",
        type: "NEW_MESSAGE",
        sourceKey: "evt-chat-1:owner-user-1:NEW_MESSAGE",
      }),
    );
    expect(delivery.deliver).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientId: "staff-user-2",
        recipientType: "BUSINESS",
        type: "NEW_MESSAGE",
        sourceKey: "evt-chat-1:staff-user-2:NEW_MESSAGE",
      }),
    );
  });

  it("BUG-33: delivers real-time USER notification when AFFILIATE_COMMISSION_AVAILABLE fires", async () => {
    await (consumer as any).handle({
      eventId: "evt-aff-avail-1",
      eventType: "AFFILIATE_COMMISSION_AVAILABLE",
      payload: {
        userId: "user-ctv-99",
        commissionId: "comm-1",
        bookTitle: "Nhà Giả Kim",
        amount: 55300,
      },
    });

    expect(delivery.deliver).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientId: "user-ctv-99",
        recipientType: "USER",
        type: "PAYMENT_SUCCESS",
        priority: "HIGH",
        actionUrl: "/account/affiliate/dashboard",
      }),
    );
  });

  it("emits real-time flash_sale:updated broadcast on flash_sale.* lifecycle events", async () => {
    await (consumer as any).handle({
      eventId: "evt-fs-del-1",
      eventType: "flash_sale.deleted",
      payload: {
        flashSaleId: "fs-1",
        flashSaleName: "Flash Sale Test",
        bookIds: ["book-123"],
        participatingStoreIds: ["store-1"],
      },
    });

    expect(gateway.emitFlashSaleUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "flash_sale.deleted",
        flashSaleId: "fs-1",
        bookIds: ["book-123"],
      }),
    );
    expect(delivery.deliver).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientId: "store-1",
        recipientType: "BUSINESS",
        type: "PROMOTION",
      }),
    );
  });

  it("broadcasts item cancellation updates only to Admin and the affected seller scope", async () => {
    await (consumer as any).handle({
      eventId: "evt-item-cancel-1",
      eventType: "ORDER_ITEMS_CANCELLED",
      payload: {
        orderId: "order-1",
        orderCode: "HUK-001",
        sellerOrderId: "seller-order-1",
        orderItemIds: ["item-1"],
        ownerUserId: "owner-1",
        storeId: "store-1",
      },
    });

    expect(gateway.emitEscrowUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "ORDER_ITEMS_CANCELLED",
        orderId: "order-1",
        orderItemIds: ["item-1"],
      }),
      expect.arrayContaining(["owner-1", "store-1"]),
    );
  });
});
