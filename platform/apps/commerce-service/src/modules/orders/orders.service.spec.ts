import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import { OrdersService } from "./orders.service";
import { EscrowService } from "./escrow.service";
import { OrderStatus, PaymentMethod, PaymentStatus, SellerOrderStatus } from "../../../prisma/generated/client";

describe("OrdersService (Prisma)", () => {
  let prisma: any;
  let reservations: any;
  let completion: any;
  let flashSales: any;
  let escrow: EscrowService;
  let service: OrdersService;

  beforeEach(() => {
    prisma = {
      order: { findFirst: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
      sellerOrder: { findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn().mockResolvedValue({ count: 1 }), findMany: jest.fn() },
      orderItem: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      payment: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      refund: {
        aggregate: jest.fn().mockResolvedValue({ _sum: { amount: 0 } }),
        create: jest.fn().mockResolvedValue({ id: "refund-1" }),
        findUnique: jest.fn().mockResolvedValue(null),
      },
      orderStatusHistory: { create: jest.fn(), findMany: jest.fn(), findFirst: jest.fn() },
      returnRequest: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockImplementation(({ data }: any) =>
          Promise.resolve({ id: `return-${data.customerEvidence.returnScope}`, ...data }),
        ),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      outboxEvent: { create: jest.fn() },
      bookAccess: { updateMany: jest.fn().mockResolvedValue({ count: 0 }), findUnique: jest.fn() },
      $transaction: jest.fn().mockImplementation(async (cb: any) => {
        if (typeof cb === "function") {
          return cb(prisma);
        }
        return Promise.all(cb);
      }),
    };
    reservations = {
      release: jest.fn().mockResolvedValue(undefined),
    };
    completion = {
      completeIfReady: jest.fn().mockResolvedValue(undefined),
    };
    flashSales = {
      releaseOrder: jest.fn().mockResolvedValue(undefined),
    };
    const voucherClient = {
      validateAndApplyVouchers: jest.fn().mockResolvedValue({ valid: true }),
      releaseVoucherUsage: jest.fn().mockResolvedValue(undefined),
      rollback: jest.fn().mockResolvedValue(undefined),
      getUsagesByOrderIds: jest.fn().mockResolvedValue([]),
    };
    escrow = new EscrowService(prisma);
    const configService = {
      get: jest.fn((key: string, defaultVal?: any) => defaultVal),
    };
    service = new OrdersService(
      prisma,
      reservations,
      completion,
      flashSales,
      escrow,
      configService as any,
      voucherClient as any,
    );
  });

  it("creates one indivisible Combo return for the net amount paid", async () => {
    const orderId = "00000000-0000-4000-8000-000000000001";
    const itemId = "00000000-0000-4000-8000-000000000002";
    const now = new Date();
    prisma.order.findFirst.mockResolvedValue({
      id: orderId,
      code: "ORD-COMBO-1",
      userId: "buyer-id",
      createdAt: now,
      paymentStatus: "SUCCEEDED",
      paymentMethod: "ONLINE_PAYMENT",
      payments: [{ paidAt: now }],
      shippingAddress: { recipientName: "Buyer", phone: "0900000000" },
      sellerOrders: [{
        id: "00000000-0000-4000-8000-000000000003",
        storeId: "store-1",
        ownerUserId: "seller-id",
        status: "DELIVERED",
        completedAt: now,
        updatedAt: now,
        requiresShipping: true,
        items: [{
          id: itemId,
          bookId: "book-1",
          bookTitle: "Combo Book",
          bookCoverUrl: null,
          format: "BOTH",
          quantity: 2,
          unitPrice: 1000,
          subtotal: 2000,
          netAmount: 1750,
          physicalAmount: 1200,
          digitalAmount: 800,
        }],
      }],
    });

    const result = await service.createReturnRequest("buyer-id", orderId, itemId, {
      type: "REFUND",
      reason: "NOT_AS_DESCRIBED",
      evidenceImages: ["evidence.jpg"],
      returnScope: "BOTH",
      storeName: "HUKI Shop",
    });

    expect(prisma.returnRequest.create).toHaveBeenCalledTimes(1);
    const createdRequest = prisma.returnRequest.create.mock.calls[0][0].data;
    expect(createdRequest.customerEvidence.returnScope).toBe("BOTH");
    expect(createdRequest.customerEvidence.requiresShipping).toBe(true);
    expect(Number(createdRequest.amount)).toBe(1750);
    expect(result.componentRequests).toHaveLength(1);
    expect(result.amount).toBe(1750);
    expect(result.returnGroupId).toBeTruthy();
  });

  it("uses the net amount paid when creating an Ebook return request", async () => {
    const now = new Date();
    prisma.order.findFirst.mockResolvedValue({
      id: "00000000-0000-4000-8000-000000000041",
      userId: "buyer-id",
      createdAt: now,
      paymentStatus: "SUCCEEDED",
      paymentMethod: "ONLINE_PAYMENT",
      payments: [{ paidAt: now }],
      shippingAddress: {},
      sellerOrders: [{
        id: "00000000-0000-4000-8000-000000000042",
        storeId: "store-1",
        ownerUserId: "seller-id",
        status: "COMPLETED",
        completedAt: now,
        updatedAt: now,
        requiresShipping: false,
        grandTotal: 175,
        shippingFee: 0,
        items: [{
          id: "00000000-0000-4000-8000-000000000043",
          bookId: "book-ebook",
          bookTitle: "Ebook",
          format: "DIGITAL",
          quantity: 2,
          unitPrice: 100,
          subtotal: 200,
          netAmount: null,
        }],
      }],
    });

    await service.createReturnRequest(
      "buyer-id",
      "00000000-0000-4000-8000-000000000041",
      "00000000-0000-4000-8000-000000000043",
      {
        reason: "NOT_AS_DESCRIBED",
        evidenceImages: ["evidence.jpg"],
        returnScope: "DIGITAL",
      },
    );

    expect(Number(prisma.returnRequest.create.mock.calls[0][0].data.amount)).toBe(175);
  });

  it("does not allow returning a Combo Ebook before the paper book is delivered", async () => {
    const orderId = "00000000-0000-4000-8000-000000000021";
    const itemId = "00000000-0000-4000-8000-000000000022";
    const now = new Date();
    prisma.order.findFirst.mockResolvedValue({
      id: orderId,
      userId: "buyer-id",
      createdAt: now,
      paymentStatus: "SUCCEEDED",
      payments: [{ paidAt: now }],
      shippingAddress: {},
      sellerOrders: [{
        id: "00000000-0000-4000-8000-000000000023",
        storeId: "store-1",
        ownerUserId: "seller-id",
        status: "SHIPPED",
        updatedAt: now,
        requiresShipping: true,
        items: [{
          id: itemId,
          bookId: "book-1",
          bookTitle: "Combo Book",
          format: "BOTH",
          quantity: 1,
          unitPrice: 1000,
          subtotal: 1000,
          physicalAmount: 600,
          digitalAmount: 400,
        }],
      }],
    });

    await expect(service.createReturnRequest("buyer-id", orderId, itemId, {
      type: "REFUND",
      reason: "NOT_AS_DESCRIBED",
      evidenceImages: ["evidence.jpg"],
      returnScope: "DIGITAL",
    })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.returnRequest.create).not.toHaveBeenCalled();
  });

  it("starts the whole Combo return window from physical delivery", async () => {
    const orderId = "00000000-0000-4000-8000-000000000031";
    const itemId = "00000000-0000-4000-8000-000000000032";
    const now = new Date();
    const previousHoldDuration = process.env.ESCROW_HOLD_DURATION_SECONDS;
    process.env.ESCROW_HOLD_DURATION_SECONDS = "180";
    prisma.order.findFirst.mockResolvedValue({
      id: orderId,
      userId: "buyer-id",
      createdAt: new Date(now.getTime() - 60 * 60 * 1000),
      paymentStatus: "SUCCEEDED",
      payments: [{ paidAt: new Date(now.getTime() - 60 * 60 * 1000) }],
      shippingAddress: {},
      sellerOrders: [{
        id: "00000000-0000-4000-8000-000000000033",
        storeId: "store-1",
        ownerUserId: "seller-id",
        status: "DELIVERED",
        completedAt: now,
        updatedAt: now,
        requiresShipping: true,
        items: [{
          id: itemId,
          bookId: "book-1",
          bookTitle: "Combo Book",
          format: "BOTH",
          quantity: 1,
          unitPrice: 1000,
          subtotal: 1000,
          physicalAmount: 600,
          digitalAmount: 400,
        }],
      }],
    });

    try {
      const result = await service.createReturnRequest("buyer-id", orderId, itemId, {
        type: "REFUND",
        reason: "NOT_AS_DESCRIBED",
        evidenceImages: ["evidence.jpg"],
        returnScope: "DIGITAL",
      });

      expect(result.returnScope).toBe("BOTH");
      expect(Number(result.amount)).toBe(1000);
      expect(prisma.returnRequest.create).toHaveBeenCalledTimes(1);
    } finally {
      if (previousHoldDuration === undefined) {
        delete process.env.ESCROW_HOLD_DURATION_SECONDS;
      } else {
        process.env.ESCROW_HOLD_DURATION_SECONDS = previousHoldDuration;
      }
    }
  });

  it("rejects a Combo paper return before delivery without creating a return request", async () => {
    const orderId = "00000000-0000-4000-8000-000000000011";
    const itemId = "00000000-0000-4000-8000-000000000012";
    const now = new Date();
    prisma.order.findFirst.mockResolvedValue({
      id: orderId,
      code: "ORD-COMBO-2",
      userId: "buyer-id",
      createdAt: now,
      payments: [{ paidAt: now }],
      shippingAddress: {},
      sellerOrders: [{
        id: "00000000-0000-4000-8000-000000000013",
        storeId: "store-1",
        ownerUserId: "seller-id",
        status: "SHIPPED",
        updatedAt: now,
        requiresShipping: true,
        items: [{
          id: itemId,
          bookId: "book-1",
          bookTitle: "Combo Book",
          format: "BOTH",
          quantity: 1,
          unitPrice: 1000,
          subtotal: 1000,
          physicalAmount: 600,
          digitalAmount: 400,
        }],
      }],
    });

    await expect(service.createReturnRequest("buyer-id", orderId, itemId, {
      type: "REFUND",
      reason: "NOT_AS_DESCRIBED",
      evidenceImages: ["evidence.jpg"],
      returnScope: "PHYSICAL",
    })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.returnRequest.create).not.toHaveBeenCalled();
  });

  it("does not allow dispatching an Ebook return to a shipper", async () => {
    prisma.returnRequest.findUnique.mockResolvedValue({
      id: "return-digital",
      customerEvidence: { format: "DIGITAL", returnScope: "DIGITAL", requiresShipping: false },
    });

    await expect(
      service.sellerDispatchShipper(
        { sub: "admin-id", role: "PLATFORM_ADMIN" } as any,
        "return-digital",
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.returnRequest.update).not.toHaveBeenCalled();
  });

  it("does not let the seller confirm receipt before the shipper returns the book", async () => {
    prisma.returnRequest.findUnique.mockResolvedValue({
      id: "return-combo",
      status: "SELLER_ACCEPTED",
      storeId: "store-1",
      customerEvidence: { returnScope: "BOTH", requiresShipping: true },
      returnShipmentStatus: "RETURNING",
    });

    await expect(
      service.sellerConfirmReturnReceipt(
        { sub: "admin-id", role: "PLATFORM_ADMIN" } as any,
        "return-combo",
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.returnRequest.update).not.toHaveBeenCalled();
  });

  it("records seller receipt without marking the return as refunded", async () => {
    const request = {
      id: "return-combo",
      status: "SELLER_ACCEPTED",
      storeId: "store-1",
      customerEvidence: { returnScope: "BOTH", requiresShipping: true },
      returnShipmentStatus: "RETURNED_TO_STORE",
    };
    prisma.returnRequest.findUnique.mockResolvedValue(request);
    prisma.returnRequest.update.mockImplementation(async ({ data }: any) => ({
      ...request,
      ...data,
    }));

    const result = await service.sellerConfirmReturnReceipt(
      { sub: "admin-id", role: "PLATFORM_ADMIN" } as any,
      "return-combo",
    );

    expect(prisma.returnRequest.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          returnShipmentStatus: "STORE_RECEIVED",
          sellerReceivedBy: "admin-id",
        }),
      }),
    );
    expect(result.status).toBe("SELLER_ACCEPTED");
    expect(result.returnShipmentStatus).toBe("STORE_RECEIVED");
  });

  it("keeps a Combo return physical during arbitration even when its title mentions Ebook", async () => {
    const request = {
      id: "return-combo",
      orderId: "order-combo",
      sellerOrderId: "seller-order",
      orderItemId: "item-combo",
      bookId: "book-combo",
      bookTitle: "Ebook + Paper Combo",
      userId: "buyer-id",
      storeId: "store-1",
      status: "SELLER_DISPUTED",
      returnType: "REFUND",
      amount: 1750,
      customerEvidence: { returnScope: "BOTH", requiresShipping: true },
    };
    prisma.returnRequest.findUnique.mockResolvedValue(request);
    prisma.returnRequest.update.mockImplementation(async ({ data }: any) => ({
      ...request,
      ...data,
    }));
    prisma.orderItem.findFirst.mockResolvedValue({
      format: "BOTH",
      sellerOrder: {
        requiresShipping: false,
        order: { id: "order-combo", userId: "buyer-id" },
      },
    });

    await service.adminArbitrateReturnRequest(
      { sub: "admin-id", role: "PLATFORM_ADMIN" } as any,
      request.id,
      { ruling: "BUYER_WINS" },
    );

    expect(prisma.returnRequest.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          returnShipmentStatus: "PENDING_PICKUP",
        }),
      }),
    );
    expect(prisma.bookAccess.updateMany).not.toHaveBeenCalled();
  });

  it("blocks admin refunds until the seller has confirmed the returned Combo", async () => {
    prisma.orderItem.findUnique.mockResolvedValue({
      id: "item-combo",
      bookId: "book-combo",
      bookTitle: "Combo Book",
      subtotal: 2000,
      format: "BOTH",
      sellerOrder: {
        id: "seller-order",
        orderId: "order-combo",
        storeId: "store-1",
        ownerUserId: "seller-id",
        requiresShipping: true,
        order: { code: "ORD-COMBO", userId: "buyer-id" },
      },
    });
    prisma.returnRequest.findMany.mockResolvedValue([{
      id: "return-combo",
      orderItemId: "item-combo",
      orderId: "order-combo",
      returnType: "REFUND",
      returnGroupId: "combo-group",
      status: "SELLER_ACCEPTED",
      amount: 1750,
      customerEvidence: { returnScope: "BOTH", requiresShipping: true },
      returnShipmentStatus: "RETURNED_TO_STORE",
      sellerReceivedAt: null,
    }]);

    await expect(
      service.adminUpdateEscrowItemStatus(
        { sub: "admin-id", role: "PLATFORM_ADMIN" } as any,
        "item-combo",
        { status: "REFUNDED" },
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("records one admin Combo refund for the amount actually paid", async () => {
    const request = {
      id: "return-combo",
      orderItemId: "item-combo",
      orderId: "order-combo",
      returnType: "REFUND",
      returnGroupId: "combo-group",
      status: "SELLER_ACCEPTED",
      amount: 1750,
      customerEvidence: { returnScope: "BOTH", requiresShipping: true },
      returnShipmentStatus: "STORE_RECEIVED",
      sellerReceivedAt: new Date(),
    };
    prisma.orderItem.findUnique.mockResolvedValue({
      id: "item-combo",
      bookId: "book-combo",
      bookTitle: "Combo Book",
      subtotal: 2000,
      netAmount: 1750,
      format: "BOTH",
      sellerOrder: {
        id: "seller-order",
        orderId: "order-combo",
        storeId: "store-1",
        ownerUserId: "seller-id",
        requiresShipping: true,
        order: { code: "ORD-COMBO", userId: "buyer-id" },
      },
    });
    prisma.returnRequest.findMany.mockResolvedValue([request]);
    prisma.payment.findFirst.mockResolvedValue({ id: "payment-1", amount: 3000 });

    await service.adminUpdateEscrowItemStatus(
      { sub: "admin-id", role: "PLATFORM_ADMIN", email: "admin@huki.test" } as any,
      "item-combo",
      { status: "REFUNDED" },
    );

    const refundData = prisma.refund.create.mock.calls[0][0].data;
    expect(Number(refundData.amount)).toBe(1750);
    expect(refundData.returnRequestId).toBe("return-combo");
    expect(refundData.status).toBe("SUCCEEDED");
    expect(prisma.returnRequest.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["return-combo"] },
        status: {
          in: ["SELLER_ACCEPTED", "ARBITRATED_BUYER_WINS"],
        },
      },
      data: { status: "REFUNDED" },
    });
    expect(prisma.payment.update).toHaveBeenCalledWith({
      where: { id: "payment-1" },
      data: { status: PaymentStatus.PARTIAL_REFUND },
    });
  });

  it("prevents another seller from reading an order", async () => {
    prisma.sellerOrder.findUnique.mockResolvedValue({
      ownerUserId: "owner-id",
      items: [],
      order: null,
    });
    await expect(
      service.sellerDetail(
        { sub: "other-id", role: "BUSINESS" } as any,
        "seller-id",
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("rejects an invalid seller state transition in a Prisma transaction", async () => {
    prisma.sellerOrder.findUnique.mockResolvedValue({
      id: "seller-id",
      ownerUserId: "seller-id",
      status: "SHIPPED",
      items: [],
      orderId: "order-id",
    });
    prisma.$transaction.mockImplementation(async (callback: any) =>
      callback({
        sellerOrder: {
          findUnique: jest
            .fn()
            .mockResolvedValue({
              id: "seller-id",
              ownerUserId: "seller-id",
              status: "SHIPPED",
              items: [],
              orderId: "order-id",
            }),
        },
      }),
    );
    await expect(
      service.confirm(
        { sub: "seller-id", role: "BUSINESS" } as any,
        "seller-id",
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  describe("Task 58: Buyer Cancel Before Payment", () => {
    const mockUnpaidOrder = {
      id: "order-1",
      code: "ORD-12345",
      userId: "buyer-1",
      status: OrderStatus.PENDING,
      paymentStatus: PaymentStatus.PENDING,
      sellerOrders: [
        {
          id: "so-1",
          ownerUserId: "seller-1",
          storeId: "store-1",
          status: SellerOrderStatus.PENDING_PAYMENT,
          items: [{ id: "item-1", bookId: "book-1" }],
        },
      ],
    };

    it("successfully cancels unpaid order, releases inventory and invalidates payment links", async () => {
      prisma.order.findFirst.mockResolvedValue(mockUnpaidOrder);

      const res = await service.cancelBuyer("buyer-1", "order-1", {
        reason: "Đổi ý không mua nữa",
      });

      expect(res).toBeDefined();
      expect(reservations.release).toHaveBeenCalledWith(
        expect.anything(),
        "order-1",
        ["item-1"],
      );
      expect(prisma.payment.updateMany).toHaveBeenCalledWith({
        where: {
          orderId: "order-1",
          status: { in: [PaymentStatus.PENDING, PaymentStatus.PROCESSING] },
        },
        data: expect.objectContaining({
          status: PaymentStatus.CANCELLED,
        }),
      });
      expect(prisma.order.update).toHaveBeenCalledWith({
        where: { id: "order-1" },
        data: expect.objectContaining({
          status: OrderStatus.CANCELLED,
          paymentStatus: PaymentStatus.CANCELLED,
          cancelReason: "Đổi ý không mua nữa",
        }),
      });
      expect(flashSales.releaseOrder).toHaveBeenCalledWith("order-1", ["book-1"]);
    });

    it("rejects non-owner cancellation (IDOR protection)", async () => {
      prisma.order.findFirst.mockResolvedValue(null);

      await expect(
        service.cancelBuyer("attacker-id", "order-1", { reason: "hack" }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it("is idempotent when order is already cancelled", async () => {
      prisma.order.findFirst.mockResolvedValue({
        ...mockUnpaidOrder,
        status: OrderStatus.CANCELLED,
      });

      const res = await service.cancelBuyer("buyer-1", "order-1", {
        reason: "Hủy lại",
      });

      expect(res.status).toBe(OrderStatus.CANCELLED);
      expect(reservations.release).not.toHaveBeenCalled();
      expect(prisma.order.update).not.toHaveBeenCalled();
    });

    it("rejects cancellation if order was already shipped", async () => {
      prisma.order.findFirst.mockResolvedValue({
        ...mockUnpaidOrder,
        sellerOrders: [
          {
            ...mockUnpaidOrder.sellerOrders[0],
            status: SellerOrderStatus.SHIPPED,
          },
        ],
      });

      await expect(
        service.cancelBuyer("buyer-1", "order-1", { reason: "hủy" }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it("rejects whole-order cancellation after a seller confirms a package", async () => {
      prisma.order.findFirst.mockResolvedValue({
        ...mockUnpaidOrder,
        sellerOrders: [{
          ...mockUnpaidOrder.sellerOrders[0],
          status: SellerOrderStatus.CONFIRMED,
        }],
      });

      await expect(
        service.cancelBuyer("buyer-1", "order-1", { reason: "hủy" }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(reservations.release).not.toHaveBeenCalled();
    });

    it("rejects cancellation before payment if order was already paid", async () => {
      prisma.order.findFirst.mockResolvedValue({
        ...mockUnpaidOrder,
        paymentStatus: PaymentStatus.SUCCEEDED,
      });

      await expect(
        service.cancelBuyer("buyer-1", "order-1", { reason: "hủy" }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it("does not allow canceling a paid order that includes an Ebook", async () => {
      prisma.order.findFirst.mockResolvedValue({
        ...mockUnpaidOrder,
        paymentStatus: PaymentStatus.SUCCEEDED,
        sellerOrders: [{
          ...mockUnpaidOrder.sellerOrders[0],
          items: [{ id: "ebook-item", bookId: "book-ebook", format: "DIGITAL" }],
        }],
      });

      await expect(
        service.cancelBuyer("buyer-1", "order-1", { reason: "hủy" }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.order.update).not.toHaveBeenCalled();
    });
  });

  describe("Task 59: Cancel During Packing", () => {
    const mockPackingOrder = {
      id: "order-1",
      code: "ORD-12345",
      userId: "buyer-1",
      status: OrderStatus.PROCESSING,
      paymentStatus: PaymentStatus.SUCCEEDED,
      sellerOrders: [
        {
          id: "so-1",
          orderId: "order-1",
          ownerUserId: "seller-1",
          storeId: "store-1",
          status: SellerOrderStatus.PREPARING,
          items: [{ id: "item-1", bookId: "book-1" }],
        },
      ],
    };

    it("rejects buyer cancellation requests after the seller starts preparing the order", async () => {
      prisma.order.findFirst.mockResolvedValue(mockPackingOrder);

      await expect(
        service.requestCancellation(
          "buyer-1",
          "order-1",
          "so-1",
          { reason: "Đặt nhầm địa chỉ giao hàng" },
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.sellerOrder.update).not.toHaveBeenCalled();
      expect(prisma.orderStatusHistory.create).not.toHaveBeenCalled();
    });

    it("rejects direct package cancellation after seller confirmation", async () => {
      prisma.order.findFirst.mockResolvedValue(mockPackingOrder);

      await expect(
        service.cancelBuyerSubOrder("buyer-1", "order-1", "so-1", {
          reason: "Đổi ý",
          itemIds: ["item-1"],
        }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(reservations.release).not.toHaveBeenCalled();
    });

    it("rejects canceling a digital item so the buyer must request a return", async () => {
      prisma.order.findFirst.mockResolvedValue({
        id: "order-1",
        userId: "buyer-1",
        paymentStatus: PaymentStatus.PENDING,
        sellerOrders: [{
          id: "so-1",
          status: SellerOrderStatus.PENDING_CONFIRMATION,
          items: [{
            id: "ebook-item",
            format: "DIGITAL",
            cancelledAt: null,
          }],
        }],
      });

      await expect(
        service.cancelBuyerSubOrder("buyer-1", "order-1", "so-1", {
          reason: "Đổi ý",
          itemIds: ["ebook-item"],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it("cancels only the selected Combo line and records its item-level refund", async () => {
      const comboItem = {
        id: "item-combo",
        bookId: "book-combo",
        bookTitle: "Combo",
        format: "BOTH",
        quantity: 1,
        subtotal: 80,
        netAmount: 70,
        physicalAmount: 42,
        digitalAmount: 28,
        cancelledAt: null,
      };
      const remainingItem = {
        id: "item-paper",
        bookId: "book-paper",
        bookTitle: "Sách giấy khác",
        format: "PHYSICAL",
        quantity: 1,
        subtotal: 50,
        netAmount: 45,
        cancelledAt: null,
      };
      prisma.order.findFirst.mockResolvedValue({
        id: "order-1",
        code: "ORD-12345",
        userId: "buyer-1",
        status: OrderStatus.PROCESSING,
        paymentMethod: PaymentMethod.ONLINE_PAYMENT,
        paymentStatus: PaymentStatus.SUCCEEDED,
        itemSubtotal: 130,
        shippingTotal: 30,
        discountTotal: 10,
        grandTotal: 145,
        payments: [{
          id: "payment-1",
          amount: 145,
          status: PaymentStatus.SUCCEEDED,
          provider: "PAYOS",
        }],
        sellerOrders: [{
          id: "so-1",
          code: "SO-1",
          storeId: "default-store",
          ownerUserId: "seller-1",
          status: SellerOrderStatus.PENDING_CONFIRMATION,
          itemSubtotal: 130,
          shippingFee: 30,
          grandTotal: 145,
          requiresShipping: true,
          items: [comboItem, remainingItem],
        }],
      });

      await service.cancelBuyerSubOrder("buyer-1", "order-1", "so-1", {
        reason: "Đặt nhầm",
        itemIds: ["item-combo"],
        bankAccount: {
          bankName: "VCB",
          accountNumber: "123",
          accountHolderName: "BUYER",
        },
      });

      expect(prisma.orderItem.updateMany).toHaveBeenCalledWith({
        where: {
          id: "item-combo",
          sellerOrderId: "so-1",
          cancelledAt: null,
        },
        data: expect.objectContaining({
          cancelledAt: expect.any(Date),
          cancelReason: "Đặt nhầm",
          netAmount: 70,
        }),
      });
      expect(prisma.refund.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          orderItemId: "item-combo",
          amount: 70,
          paymentId: "payment-1",
          requestedBy: "buyer-1",
        }),
      });
      expect(prisma.sellerOrder.updateMany).toHaveBeenCalledWith({
        where: {
          id: "so-1",
          status: {
            in: [
              SellerOrderStatus.PENDING_PAYMENT,
              SellerOrderStatus.PENDING_CONFIRMATION,
            ],
          },
        },
        data: expect.objectContaining({
          itemSubtotal: 50,
          grandTotal: 75,
        }),
      });
      expect(reservations.release).toHaveBeenCalledWith(
        expect.anything(),
        "order-1",
        ["item-combo"],
      );
      expect(flashSales.releaseOrder).toHaveBeenCalledWith(
        "order-1",
        ["book-combo"],
      );
    });

    it("rejects buyer request if sub-order was already shipped", async () => {
      prisma.order.findFirst.mockResolvedValue({
        ...mockPackingOrder,
        sellerOrders: [
          {
            ...mockPackingOrder.sellerOrders[0],
            status: SellerOrderStatus.SHIPPED,
          },
        ],
      });

      await expect(
        service.requestCancellation("buyer-1", "order-1", "so-1", {
          reason: "hủy",
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it("seller approves cancellation request, releases inventory and updates status", async () => {
      prisma.sellerOrder.findUnique.mockResolvedValue({
        id: "so-1",
        orderId: "order-1",
        ownerUserId: "seller-1",
        storeId: "store-1",
        status: SellerOrderStatus.PREPARING,
        cancelReason: "Khách đổi ý",
        items: [{ id: "item-1", bookId: "book-1" }],
        order: mockPackingOrder,
      });
      prisma.sellerOrder.findMany.mockResolvedValue([
        { id: "so-1", status: SellerOrderStatus.CANCELLED },
      ]);

      const res = await service.approveCancellation(
        { sub: "seller-1", role: "BUSINESS" } as any,
        "so-1",
      );

      expect(res).toBeDefined();
      expect(reservations.release).toHaveBeenCalledWith(
        expect.anything(),
        "order-1",
        ["item-1"],
      );
      expect(prisma.sellerOrder.update).toHaveBeenCalledWith({
        where: { id: "so-1" },
        data: expect.objectContaining({
          status: SellerOrderStatus.CANCELLED,
        }),
      });
      expect(prisma.order.update).toHaveBeenCalledWith({
        where: { id: "order-1" },
        data: expect.objectContaining({
          status: OrderStatus.CANCELLED,
          paymentStatus: PaymentStatus.REFUND_PENDING,
        }),
      });
      expect(prisma.outboxEvent.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            type: "ORDER_CANCEL_APPROVED",
          }),
        }),
      );
    });

    it("seller rejects cancellation request and continues fulfillment", async () => {
      prisma.sellerOrder.findUnique.mockResolvedValue({
        id: "so-1",
        orderId: "order-1",
        ownerUserId: "seller-1",
        storeId: "store-1",
        status: SellerOrderStatus.PREPARING,
        items: [{ id: "item-1", bookId: "book-1" }],
        order: mockPackingOrder,
      });

      const res = await service.rejectCancellation(
        { sub: "seller-1", role: "BUSINESS" } as any,
        "so-1",
        { reason: "Hàng đã in mã vận đơn và đang bọc gói xong" },
      );

      expect(res).toBeDefined();
      expect(reservations.release).not.toHaveBeenCalled();
      expect(prisma.orderStatusHistory.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            title: "Seller rejected cancellation during packing",
            description: "Hàng đã in mã vận đơn và đang bọc gói xong",
          }),
        }),
      );
      expect(prisma.outboxEvent.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            type: "ORDER_CANCEL_REJECTED",
          }),
        }),
      );
    });

    it("prevents unauthorized seller from approving another store's sub-order", async () => {
      prisma.sellerOrder.findUnique.mockResolvedValue({
        id: "so-1",
        orderId: "order-1",
        ownerUserId: "other-seller",
        storeId: "other-store",
        status: SellerOrderStatus.PREPARING,
        items: [],
        order: mockPackingOrder,
      });

      await expect(
        service.approveCancellation(
          { sub: "seller-1", role: "BUSINESS" } as any,
          "so-1",
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe("Task 62: Dispute Submission UI & Backend (POL-12)", () => {
    const mockDeliveredOrder = {
      id: "order-1",
      code: "ORD-99999",
      userId: "buyer-1",
      status: OrderStatus.COMPLETED,
      paymentStatus: PaymentStatus.SUCCEEDED,
      sellerOrders: [
        {
          id: "so-1",
          ownerUserId: "seller-1",
          storeId: "store-1",
          status: SellerOrderStatus.COMPLETED,
          items: [{ id: "item-1", bookId: "book-1" }],
        },
      ],
    };

    it("allows eligible buyer to submit dispute with valid payload", async () => {
      prisma.order.findFirst.mockResolvedValue(mockDeliveredOrder);

      const res = await service.createDispute("buyer-1", "order-1", {
        type: "DAMAGED" as any,
        description: "Sách bị rách bìa trước và ướt các trang đầu. Kiện hàng có dấu hiệu bị cấn móp trong lúc vận chuyển.",
        resolution: "REFUND" as any,
        evidence: ["https://storage.huki.vn/evidence/img1.jpg"],
        sellerOrderId: "so-1",
      });

      expect(res).toBeDefined();
      expect(res.status).toBe("DISPUTE_OPENED");
      expect(res.type).toBe("DAMAGED");
      expect(res.resolution).toBe("REFUND");

      expect(prisma.orderStatusHistory.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            orderId: "order-1",
            sellerOrderId: "so-1",
            toStatus: "DISPUTE_OPENED",
            title: "Yêu cầu mở khiếu nại (Dispute Opened)",
          }),
        }),
      );

      expect(prisma.outboxEvent.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            type: "dispute.created",
            aggregateId: "order-1",
          }),
        }),
      );

      // Boundaries verified: No refund executed, no inventory released in Task 62
      expect(reservations.release).not.toHaveBeenCalled();
    });

    it("rejects dispute submission if order does not belong to buyer (IDOR)", async () => {
      prisma.order.findFirst.mockResolvedValue(null);

      await expect(
        service.createDispute("attacker-id", "order-1", {
          type: "DAMAGED" as any,
          description: "Sách bị rách bìa trước và ướt các trang đầu. Kiện hàng có dấu hiệu bị cấn móp trong lúc vận chuyển.",
          resolution: "REFUND" as any,
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it("rejects dispute submission on CANCELLED orders", async () => {
      prisma.order.findFirst.mockResolvedValue({
        ...mockDeliveredOrder,
        status: OrderStatus.CANCELLED,
      });

      await expect(
        service.createDispute("buyer-1", "order-1", {
          type: "DAMAGED" as any,
          description: "Sách bị rách bìa trước và ướt các trang đầu. Kiện hàng có dấu hiệu bị cấn móp trong lúc vận chuyển.",
          resolution: "REFUND" as any,
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe("Task 63: Evidence Upload System (POL-12 / Deliverables)", () => {
    const mockOrder = {
      id: "order-1",
      userId: "buyer-1",
      status: OrderStatus.COMPLETED,
      sellerOrders: [
        {
          id: "so-1",
          ownerUserId: "seller-1",
          storeId: "store-1",
        },
      ],
    };

    it("uploads valid evidence file for eligible buyer", async () => {
      prisma.order.findFirst.mockResolvedValue(mockOrder);

      const mockFile: Express.Multer.File = {
        fieldname: "file",
        originalname: "damage_evidence.jpg",
        encoding: "7bit",
        mimetype: "image/jpeg",
        size: 1024 * 500, // 500KB
        buffer: Buffer.from("fake-image-bytes"),
        destination: "",
        filename: "",
        path: "",
        stream: null as any,
      };

      const res = await service.uploadDisputeEvidence("buyer-1", "order-1", mockFile);

      expect(res).toBeDefined();
      expect(res.url).toContain("disputes/order-1/");
      expect(res.key).toContain("disputes/order-1/");
      expect(res.key.endsWith(".jpg")).toBe(true);
      expect(res.filename).toBe("damage_evidence.jpg");
      expect(res.mimeType).toBe("image/jpeg");
    });

    it("rejects evidence upload when file is missing or empty", async () => {
      await expect(
        service.uploadDisputeEvidence("buyer-1", "order-1", undefined),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("rejects evidence upload when file exceeds 5MB size limit", async () => {
      const oversizedFile: Express.Multer.File = {
        fieldname: "file",
        originalname: "huge.jpg",
        encoding: "7bit",
        mimetype: "image/jpeg",
        size: 6 * 1024 * 1024, // 6MB
        buffer: Buffer.alloc(6 * 1024 * 1024),
        destination: "",
        filename: "",
        path: "",
        stream: null as any,
      };

      await expect(
        service.uploadDisputeEvidence("buyer-1", "order-1", oversizedFile),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("rejects evidence upload with invalid MIME type", async () => {
      const invalidFile: Express.Multer.File = {
        fieldname: "file",
        originalname: "malicious.exe",
        encoding: "7bit",
        mimetype: "application/x-msdownload",
        size: 1024,
        buffer: Buffer.from("fake-exe"),
        destination: "",
        filename: "",
        path: "",
        stream: null as any,
      };

      await expect(
        service.uploadDisputeEvidence("buyer-1", "order-1", invalidFile),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("rejects evidence upload if order does not belong to buyer (IDOR)", async () => {
      prisma.order.findFirst.mockResolvedValue(null);

      const mockFile: Express.Multer.File = {
        fieldname: "file",
        originalname: "damage.png",
        encoding: "7bit",
        mimetype: "image/png",
        size: 1024,
        buffer: Buffer.from("fake-png"),
        destination: "",
        filename: "",
        path: "",
        stream: null as any,
      };

      await expect(
        service.uploadDisputeEvidence("attacker-id", "order-1", mockFile),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it("authorizes evidence access for buyer, store seller, and admin", async () => {
      prisma.order.findUnique.mockResolvedValue(mockOrder);

      // Buyer access
      const buyerAccess = await service.getDisputeEvidenceAccess(
        { sub: "buyer-1", role: "CUSTOMER" } as any,
        "order-1",
        "disputes/order-1/evidence-1.jpg",
      );
      expect(buyerAccess.accessUrl).toBeDefined();

      // Seller access
      const sellerAccess = await service.getDisputeEvidenceAccess(
        { sub: "seller-1", role: "BUSINESS" } as any,
        "order-1",
        "disputes/order-1/evidence-1.jpg",
      );
      expect(sellerAccess.accessUrl).toBeDefined();

      // Admin access
      const adminAccess = await service.getDisputeEvidenceAccess(
        { sub: "admin-1", role: "PLATFORM_ADMIN" } as any,
        "order-1",
        "disputes/order-1/evidence-1.jpg",
      );
      expect(adminAccess.accessUrl).toBeDefined();

      // Unauthorized third party
      await expect(
        service.getDisputeEvidenceAccess(
          { sub: "unrelated-user", role: "CUSTOMER" } as any,
          "order-1",
          "disputes/order-1/evidence-1.jpg",
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe("Task 64: Admin Arbitration Flow", () => {
    const mockDisputeHistory = [
      {
        id: "hist-1",
        orderId: "order-1",
        sellerOrderId: "so-1",
        fromStatus: "DELIVERED",
        toStatus: "DISPUTE_OPENED",
        title: "Yêu cầu mở khiếu nại (Dispute Opened)",
        description: "Sách bị rách bìa và móp góc nghiêm trọng",
        actorType: "USER",
        actorId: "buyer-1",
        metadata: {
          disputeId: "disp-123",
          disputeType: "DAMAGED",
          resolution: "REFUND",
          evidence: ["disputes/order-1/evidence-1.jpg"],
          sellerOrderId: "so-1",
        },
        createdAt: new Date("2026-06-01T10:00:00Z"),
        order: {
          id: "order-1",
          code: "ORD-9999",
          userId: "buyer-1",
          grandTotal: "250000",
          paymentMethod: "PAYOS",
          paymentStatus: "PAID",
          status: "DELIVERED",
          sellerOrders: [
            {
              id: "so-1",
              code: "SO-9999-1",
              storeId: "store-1",
              ownerUserId: "seller-1",
              grandTotal: "250000",
              status: "DELIVERED",
              carrier: "GHTK",
              trackingCode: "GHTK123456",
              items: [
                {
                  id: "item-1",
                  bookId: "book-1",
                  bookTitle: "Lập Trình TypeScript Nâng Cao",
                  quantity: 1,
                  unitPrice: "250000",
                  subtotal: "250000",
                  format: "PHYSICAL",
                },
              ],
            },
          ],
        },
      },
    ];

    it("allows PLATFORM_ADMIN to list disputes", async () => {
      prisma.orderStatusHistory.findMany = jest.fn().mockResolvedValue(mockDisputeHistory);

      const result = await service.adminListDisputes({
        sub: "admin-1",
        role: "PLATFORM_ADMIN",
      } as any);

      expect(result.data).toHaveLength(1);
      expect(result.data[0].id).toBe("disp-123");
      expect(result.data[0].orderCode).toBe("ORD-9999");
      expect(result.data[0].status).toBe("DISPUTE_OPENED");
    });

    it("rejects non-admin actor from listing disputes", async () => {
      await expect(
        service.adminListDisputes({
          sub: "buyer-1",
          role: "CUSTOMER",
        } as any),
      ).rejects.toBeInstanceOf(ForbiddenException);

      await expect(
        service.adminListDisputes({
          sub: "seller-1",
          role: "BUSINESS",
        } as any),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it("allows PLATFORM_ADMIN to retrieve dispute detail and evidence context", async () => {
      prisma.orderStatusHistory.findMany = jest.fn().mockResolvedValue(mockDisputeHistory);

      const detail = await service.adminGetDisputeDetail(
        { sub: "admin-1", role: "PLATFORM_ADMIN" } as any,
        "disp-123",
      );

      expect(detail.disputeId).toBe("disp-123");
      expect(detail.buyerId).toBe("buyer-1");
      expect(detail.targetSellerOrder?.code).toBe("SO-9999-1");
      expect(detail.evidence).toHaveLength(1);
      expect(detail.isFinalized).toBe(false);
    });

    it("records valid arbitration ruling BUYER_WINS with audit and outbox event", async () => {
      prisma.orderStatusHistory.findMany = jest.fn().mockResolvedValue(mockDisputeHistory);
      prisma.orderStatusHistory.create = jest.fn().mockResolvedValue({ id: "hist-ruling" });
      prisma.outboxEvent.create = jest.fn().mockResolvedValue({ id: "evt-ruling" });

      const rulingResult: any = await service.adminArbitrateDispute(
        { sub: "admin-1", email: "admin@huki.vn", role: "PLATFORM_ADMIN" } as any,
        "disp-123",
        {
          ruling: "BUYER_WINS" as any,
          notes: "Đã thẩm định video mở hộp: kiện hàng nguyên vẹn nhưng sách bị rách nát. Chấp thuận hoàn tiền 100%.",
        },
      );

      expect((rulingResult as any)?.disputeId).toBe("disp-123");
      expect((rulingResult as any)?.ruling).toBe("BUYER_WINS");
      expect((rulingResult as any)?.status).toBe("RULING_BUYER_WINS");

      // Verify audit trail
      expect(prisma.orderStatusHistory.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          orderId: "order-1",
          toStatus: "RULING_BUYER_WINS",
          actorType: "ADMIN",
          actorId: "admin-1",
          description: expect.stringContaining("Đã thẩm định video mở hộp"),
        }),
      });

      // Verify domain event emitted
      expect(prisma.outboxEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          type: "dispute.resolved",
          aggregateId: "order-1",
          payload: expect.objectContaining({
            disputeId: "disp-123",
            ruling: "BUYER_WINS",
            resolvedBy: "admin-1",
          }),
        }),
      });
    });

    it("records PARTIAL_SETTLEMENT ruling and validates refund percentage", async () => {
      prisma.orderStatusHistory.findMany = jest.fn().mockResolvedValue(mockDisputeHistory);
      prisma.orderStatusHistory.create = jest.fn().mockResolvedValue({ id: "hist-ruling-2" });
      prisma.outboxEvent.create = jest.fn().mockResolvedValue({ id: "evt-ruling-2" });

      // Valid partial settlement
      const partialResult: any = await service.adminArbitrateDispute(
        { sub: "admin-1", email: "admin@huki.vn", role: "PLATFORM_ADMIN" } as any,
        "disp-123",
        {
          ruling: "PARTIAL_SETTLEMENT" as any,
          notes: "Thỏa thuận hai bên: hoàn 50% cho khách, 50% cho người bán.",
          refundPercentage: 50,
        },
      );

      expect((partialResult as any)?.ruling).toBe("PARTIAL_SETTLEMENT");
      expect((partialResult as any)?.refundPercentage).toBe(50);

      // Invalid percentage (e.g. 0 or 100)
      await expect(
        service.adminArbitrateDispute(
          { sub: "admin-1", email: "admin@huki.vn", role: "PLATFORM_ADMIN" } as any,
          "disp-123",
          {
            ruling: "PARTIAL_SETTLEMENT" as any,
            notes: "Invalid percentage test",
            refundPercentage: 0,
          },
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("rejects arbitration when dispute is already finalized in a terminal state", async () => {
      const finalizedHistory = [
        ...mockDisputeHistory,
        {
          id: "hist-2",
          orderId: "order-1",
          sellerOrderId: "so-1",
          fromStatus: "DISPUTE_OPENED",
          toStatus: "RULING_BUYER_WINS",
          title: "Phán quyết trọng tài: BUYER_WINS",
          description: "Đã phân xử xong",
          actorType: "ADMIN",
          actorId: "admin-1",
          metadata: {
            disputeId: "disp-123",
            ruling: "BUYER_WINS",
          },
          createdAt: new Date("2026-06-01T12:00:00Z"),
          order: mockDisputeHistory[0].order,
        },
      ];

      prisma.orderStatusHistory.findMany = jest.fn().mockResolvedValue(finalizedHistory);

      await expect(
        service.adminArbitrateDispute(
          { sub: "admin-2", email: "admin2@huki.vn", role: "PLATFORM_ADMIN" } as any,
          "disp-123",
          {
            ruling: "SELLER_WINS" as any,
            notes: "Cố tình phân xử lại hồ sơ đã hoàn tất",
          },
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it("rejects arbitration attempts from non-admin actors (IDOR / RBAC protection)", async () => {
      await expect(
        service.adminArbitrateDispute(
          { sub: "buyer-1", role: "CUSTOMER" } as any,
          "disp-123",
          {
            ruling: "BUYER_WINS" as any,
            notes: "Buyer attempts to self-arbitrate",
          },
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);

      await expect(
        service.adminArbitrateDispute(
          { sub: "seller-1", role: "BUSINESS" } as any,
          "disp-123",
          {
            ruling: "SELLER_WINS" as any,
            notes: "Seller attempts to self-arbitrate",
          },
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe("Task 65: Escrow Fund Freezing (POL-14 / POL-12)", () => {
    it("calculates 85/15 revenue split correctly according to POL-14 (SPLIT-001)", () => {
      const split = escrow.calculateEscrowSplit(200000);
      expect(split.totalAmount).toBe(200000);
      expect(split.platformFee).toBe(30000); // 15%
      expect(split.sellerNet).toBe(170000); // 85%
    });

    it("freezes escrow on dispute creation and records ESCROW_FROZEN audit entry", async () => {
      const mockOrder = {
        id: "order-1",
        code: "ORD-12345",
        userId: "buyer-1",
        grandTotal: "200000",
        paymentMethod: "ONLINE_PAYMENT",
        paymentStatus: PaymentStatus.SUCCEEDED,
        status: OrderStatus.PROCESSING,
        sellerOrders: [
          {
            id: "so-1",
            grandTotal: "200000",
            status: SellerOrderStatus.PREPARING,
            ownerUserId: "seller-1",
          },
        ],
      };
      prisma.order.findFirst = jest.fn().mockResolvedValue(mockOrder);
      prisma.orderStatusHistory.create = jest.fn().mockResolvedValue({ id: "hist-1" });
      prisma.outboxEvent.create = jest.fn().mockResolvedValue({ id: "evt-1" });

      const disputeResult = await service.createDispute("buyer-1", "order-1", {
        type: "DAMAGED" as any,
        description: "Bìa sách bị rách nát hoàn toàn khi mở hộp kiểm tra chất lượng.",
        resolution: "REFUND" as any,
        sellerOrderId: "so-1",
      });

      expect(disputeResult.escrowStatus).toBe("ESCROW_FROZEN");
      expect(disputeResult.frozenAmount).toBe(200000);
      expect(disputeResult.sellerPortion).toBe(170000);
      expect(disputeResult.platformFee).toBe(30000);

      // Verify ESCROW_FROZEN history creation
      expect(prisma.orderStatusHistory.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          orderId: "order-1",
          toStatus: "ESCROW_FROZEN",
          title: expect.stringContaining("Đóng băng ký quỹ Escrow"),
          metadata: expect.objectContaining({
            frozenAmount: 200000,
            sellerPortion: 170000,
            platformFee: 30000,
          }),
        }),
      });

      // Verify escrow.frozen outbox event
      expect(prisma.outboxEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          type: "escrow.frozen",
          aggregateId: "order-1",
          payload: expect.objectContaining({
            frozenAmount: 200000,
            sellerPortion: 170000,
            platformFee: 30000,
          }),
        }),
      });
    });

    it("canReleaseEscrow returns false when escrow is frozen by active dispute", async () => {
      prisma.orderStatusHistory.findMany = jest.fn().mockResolvedValue([
        {
          id: "hist-freeze",
          orderId: "order-1",
          toStatus: "ESCROW_FROZEN",
          createdAt: new Date("2026-06-01T10:00:00Z"),
        },
      ]);

      const check = await escrow.canReleaseEscrow("order-1");
      expect(check.canRelease).toBe(false);
      expect(check.reason).toContain("ESCROW_FROZEN");
    });

    it("canReleaseEscrow returns true when order is valid and has no active dispute", async () => {
      prisma.orderStatusHistory.findMany = jest.fn().mockResolvedValue([]);
      prisma.order.findUnique = jest.fn().mockResolvedValue({
        id: "order-1",
        status: OrderStatus.COMPLETED,
        paymentStatus: PaymentStatus.SUCCEEDED,
      });

      const check = await escrow.canReleaseEscrow("order-1");
      expect(check.canRelease).toBe(true);
    });

    it("unfreezes escrow on BUYER_WINS arbitration ruling and routes to refund", async () => {
      const mockHistory = [
        {
          id: "hist-freeze",
          orderId: "order-1",
          sellerOrderId: "so-1",
          toStatus: "DISPUTE_OPENED",
          description: "Khách khiếu nại sách rách",
          actorType: "USER",
          actorId: "buyer-1",
          metadata: { disputeId: "disp-123", sellerOrderId: "so-1" },
          createdAt: new Date("2026-06-01T10:00:00Z"),
          order: {
            id: "order-1",
            code: "ORD-12345",
            grandTotal: "200000",
            sellerOrders: [{ id: "so-1", grandTotal: "200000" }],
          },
        },
      ];

      prisma.orderStatusHistory.findMany = jest.fn().mockResolvedValue(mockHistory);
      prisma.orderStatusHistory.create = jest.fn().mockResolvedValue({ id: "hist-unfreeze" });
      prisma.outboxEvent.create = jest.fn().mockResolvedValue({ id: "evt-unfreeze" });

      const rulingResult: any = await service.adminArbitrateDispute(
        { sub: "admin-1", email: "admin@huki.vn", role: "PLATFORM_ADMIN" } as any,
        "disp-123",
        {
          ruling: "BUYER_WINS" as any,
          notes: "Video mở hộp hợp lệ, chấp thuận hoàn tiền 100%",
        },
      );

      expect((rulingResult as any)?.escrowStatus).toBe("ESCROW_UNFROZEN");
      expect((rulingResult as any)?.routing).toBe("REFUND_BUYER");
      expect((rulingResult as any)?.refundAmount).toBe(200000);
      expect((rulingResult as any)?.sellerSettlement).toBe(0);

      // Verify escrow.unfrozen outbox event
      expect(prisma.outboxEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          type: "escrow.unfrozen",
          aggregateId: "order-1",
          payload: expect.objectContaining({
            routing: "REFUND_BUYER",
            refundAmount: 200000,
            sellerSettlement: 0,
          }),
        }),
      });
    });

    it("unfreezes escrow on SELLER_WINS arbitration ruling and routes to seller settlement", async () => {
      const mockHistory = [
        {
          id: "hist-freeze",
          orderId: "order-1",
          sellerOrderId: "so-1",
          toStatus: "DISPUTE_OPENED",
          description: "Khách khiếu nại sách rách",
          actorType: "USER",
          actorId: "buyer-1",
          metadata: { disputeId: "disp-123", sellerOrderId: "so-1" },
          createdAt: new Date("2026-06-01T10:00:00Z"),
          order: {
            id: "order-1",
            code: "ORD-12345",
            grandTotal: "200000",
            sellerOrders: [{ id: "so-1", grandTotal: "200000" }],
          },
        },
      ];

      prisma.orderStatusHistory.findMany = jest.fn().mockResolvedValue(mockHistory);
      prisma.orderStatusHistory.create = jest.fn().mockResolvedValue({ id: "hist-unfreeze" });
      prisma.outboxEvent.create = jest.fn().mockResolvedValue({ id: "evt-unfreeze" });

      const rulingResult: any = await service.adminArbitrateDispute(
        { sub: "admin-1", email: "admin@huki.vn", role: "PLATFORM_ADMIN" } as any,
        "disp-123",
        {
          ruling: "SELLER_WINS" as any,
          notes: "Người bán chứng minh hàng nguyên vẹn lúc xuất kho, bác khiếu nại",
        },
      );

      expect((rulingResult as any)?.escrowStatus).toBe("ESCROW_UNFROZEN");
      expect((rulingResult as any)?.routing).toBe("SETTLE_SELLER");
      expect((rulingResult as any)?.refundAmount).toBe(0);
      expect((rulingResult as any)?.sellerSettlement).toBe(170000); // 85% of 200,000
    });

    it("PLATFORM_ADMIN can list all frozen escrows", async () => {
      prisma.orderStatusHistory.findMany = jest.fn().mockResolvedValue([
        {
          id: "hist-freeze-1",
          orderId: "order-1",
          toStatus: "ESCROW_FROZEN",
          description: "Đóng băng ký quỹ do có tranh chấp",
          metadata: { disputeId: "disp-1", sellerOrderId: "so-1" },
          createdAt: new Date("2026-06-01T10:00:00Z"),
          order: {
            id: "order-1",
            code: "ORD-1",
            grandTotal: "300000",
            sellerOrders: [{ id: "so-1", grandTotal: "300000" }],
          },
        },
      ]);

      const list = await escrow.listFrozenEscrows({
        sub: "admin-1",
        role: "PLATFORM_ADMIN",
      } as any);

      expect(list.totalCount).toBe(1);
      expect(list.totalFrozenAmount).toBe(300000);
      expect(list.totalFrozenSellerPortion).toBe(255000); // 85% of 300,000
    });
  });

  describe("BUG-043: Buyer View exposes paidAt SSOT", () => {
    it("returns paidAt from succeeded payment in buyerDetail for digital order return window", async () => {
      const paidTimestamp = new Date("2026-11-25T10:05:00Z");
      prisma.order.findFirst.mockResolvedValue({
        id: "ord-ebook-1",
        code: "ORD-EBK-1",
        userId: "buyer-1",
        itemSubtotal: 99000,
        shippingTotal: 0,
        discountTotal: 0,
        grandTotal: 99000,
        paymentMethod: "ONLINE_PAYMENT",
        paymentProvider: "PAYOS",
        paymentStatus: PaymentStatus.SUCCEEDED,
        status: OrderStatus.COMPLETED,
        shippingAddress: null,
        note: null,
        cancelledAt: null,
        cancelReason: null,
        createdAt: new Date("2026-11-25T10:00:00Z"),
        updatedAt: paidTimestamp,
        payments: [{ paidAt: paidTimestamp }],
        sellerOrders: [
          {
            id: "so-ebk-1",
            orderId: "ord-ebook-1",
            code: "SO-EBK-1",
            storeId: "huki-official",
            ownerUserId: "seller-1",
            requiresShipping: false,
            itemSubtotal: 99000,
            shippingFee: 0,
            grandTotal: 99000,
            status: SellerOrderStatus.COMPLETED,
            completedAt: paidTimestamp,
            createdAt: new Date("2026-11-25T10:00:00Z"),
            updatedAt: paidTimestamp,
            items: [],
          },
        ],
      });

      const detail: any = await service.buyerDetail("buyer-1", "ord-ebook-1");
      expect(detail.paidAt).toEqual(paidTimestamp);
    });

    it("BUG-27: exposes canonical and compatibility fields (bookTitle/title, bookCoverUrl/coverUrl, unitPrice/price, shippingTotal/shippingFee)", async () => {
      prisma.order.findFirst = jest.fn().mockResolvedValue({
        id: "ord-pay-1",
        code: "ORD-PAY-1",
        userId: "buyer-1",
        itemSubtotal: 552000,
        shippingTotal: 30000,
        discountTotal: 15000,
        grandTotal: 567000,
        paymentMethod: "ONLINE_PAYMENT",
        paymentProvider: "PAYOS",
        paymentStatus: "PROCESSING",
        status: "PENDING_PAYMENT",
        shippingAddress: { recipientName: "Huỳnh Gia Huy", phone: "0901234567" },
        note: null,
        createdAt: new Date("2026-11-26T09:00:00Z"),
        updatedAt: new Date("2026-11-26T09:00:00Z"),
        payments: [],
        sellerOrders: [
          {
            id: "so-pay-1",
            orderId: "ord-pay-1",
            code: "ORD-PAY-1-S1",
            storeId: "77777777-0000-4000-8000-000000000001",
            ownerUserId: "99999999-0000-4000-8000-000000000001",
            requiresShipping: true,
            itemSubtotal: 552000,
            shippingFee: 30000,
            grandTotal: 567000,
            status: SellerOrderStatus.PENDING_PAYMENT,
            createdAt: new Date("2026-11-26T09:00:00Z"),
            updatedAt: new Date("2026-11-26T09:00:00Z"),
            items: [
              {
                id: "oi-1",
                bookId: "book-1",
                bookTitle: "Nhà Giả Kim",
                bookCoverUrl: "https://cdn.huki.vn/alchemist.jpg",
                bookIsbn: "978-604-53-7890-1",
                format: "PHYSICAL",
                quantity: 2,
                unitPrice: 98000,
                subtotal: 196000,
              },
            ],
          },
        ],
      });

      const detail: any = await service.buyerDetail("buyer-1", "ord-pay-1");
      expect(detail.shippingTotal).toBe(30000);
      expect(detail.shippingFee).toBe(30000);
      expect(detail.discountTotal).toBe(15000);
      expect(detail.discountAmount).toBe(15000);
      const item = detail.sellerOrders[0].items[0];
      expect(item.bookTitle).toBe("Nhà Giả Kim");
      expect(item.title).toBe("Nhà Giả Kim");
      expect(item.bookCoverUrl).toBe("https://cdn.huki.vn/alchemist.jpg");
      expect(item.coverUrl).toBe("https://cdn.huki.vn/alchemist.jpg");
      expect(item.coverImage).toBe("https://cdn.huki.vn/alchemist.jpg");
      expect(item.unitPrice).toBe(98000);
      expect(item.price).toBe(98000);
      expect(item.subtotal).toBe(196000);
    });
  });

  describe("BUG-045: Admin Escrow SSOT synced with Ledger/Wallet settlements & 3-min rule", () => {
    it("marks item as RELEASED in adminListEscrowItems when settled in Ledger/Wallet even if stale HOLDING history exists", async () => {
      const recentPaidAt = new Date(Date.now() - 30_000); // only 30s ago, yet already settled in wallet
      prisma.order.findMany = jest.fn().mockResolvedValue([
        {
          id: "ord-settled-1",
          code: "ORD-SET-1",
          grandTotal: 150000,
          paymentMethod: "ONLINE_PAYMENT",
          paymentStatus: PaymentStatus.SUCCEEDED,
          status: OrderStatus.COMPLETED,
          shippingAddress: { recipientName: "Huỳnh Gia Huy", phone: "0901234567" },
          createdAt: recentPaidAt,
          updatedAt: recentPaidAt,
          sellerOrders: [
            {
              id: "so-settled-1",
              orderId: "ord-settled-1",
              code: "SO-SET-1",
              storeId: "huki-official",
              requiresShipping: true,
              shippingFee: 0,
              status: SellerOrderStatus.COMPLETED,
              completedAt: recentPaidAt,
              updatedAt: recentPaidAt,
              items: [
                {
                  id: "oi-set-1",
                  bookId: "book-1",
                  bookTitle: "Sách Giấy Demo",
                  format: "PHYSICAL",
                  quantity: 1,
                  unitPrice: 150000,
                  subtotal: 150000,
                },
              ],
            },
          ],
        },
      ]);
      prisma.orderStatusHistory.findMany = jest.fn().mockResolvedValue([
        {
          orderId: "ord-settled-1",
          toStatus: "ESCROW_HOLDING",
          createdAt: recentPaidAt,
          metadata: { orderItemId: "oi-set-1", targetStatus: "HOLDING" },
        },
      ]);
      prisma.ledgerTransaction = {
        findMany: jest.fn().mockResolvedValue([{ referenceId: "so-settled-1" }]),
      };
      prisma.walletTransaction = {
        findMany: jest.fn().mockResolvedValue([]),
      };
      prisma.payment = {
        findMany: jest.fn().mockResolvedValue([{ orderId: "ord-settled-1", paidAt: recentPaidAt }]),
      };

      const rows = await service.adminListEscrowItems({ sub: "admin-1", role: "PLATFORM_ADMIN" } as any);
      expect(rows).toHaveLength(1);
      expect(rows[0].escrowStatus).toBe("RELEASED");
    });

    it("calculates overview totals across all history while returning only the latest 100 orders", async () => {
      const historicalItems = Array.from({ length: 101 }, (_, index) => ({
        id: `item-${index}`,
        orderId: `order-${index}`,
        subtotal: 100,
        effectiveSubtotal: 100,
        sellerNet: 100,
        paymentMethod: "ONLINE_PAYMENT",
        paymentStatus: PaymentStatus.SUCCEEDED,
        escrowStatus: "HOLDING",
      }));
      const listItemsSpy = jest
        .spyOn(service, "adminListEscrowItems")
        .mockResolvedValue(historicalItems as any);

      const overview = await service.adminGetEscrowOverview({
        sub: "admin-1",
        role: "PLATFORM_ADMIN",
      } as any);

      expect(listItemsSpy).toHaveBeenCalledWith(
        expect.objectContaining({ role: "PLATFORM_ADMIN" }),
        { allTime: true },
      );
      expect(overview.items).toHaveLength(100);
      expect(overview.items.some((item) => item.orderId === "order-100")).toBe(false);
      expect(overview.stats.totalCount).toBe(101);
      expect(overview.stats.actualEscrowHolding).toBe(10100);
      expect(overview.stats.actualEscrowCount).toBe(101);
    });

    it("marks refunded digital order as REFUNDED with 0 sellerNet in sellerListEscrowItems and keeps unsettled HOLDING items as HOLDING", async () => {
      const oldPaidAt = new Date(Date.now() - 600_000); // 10 minutes ago
      prisma.order.findMany = jest.fn().mockResolvedValue([
        {
          id: "ord-ref-1",
          code: "ORD-REF-1",
          paymentMethod: "ONLINE_PAYMENT",
          paymentStatus: PaymentStatus.REFUNDED,
          status: OrderStatus.REFUNDED,
          shippingAddress: { recipientName: "Huỳnh Gia Huy", phone: "0372212378" },
          createdAt: oldPaidAt,
          updatedAt: oldPaidAt,
          refunds: [{ orderItemId: "oi-ref-1", amount: 108500, status: "SUCCEEDED" }],
          sellerOrders: [
            {
              id: "so-ref-1",
              orderId: "ord-ref-1",
              code: "ORD-REF-1-S1",
              storeId: "store-1",
              requiresShipping: false,
              shippingFee: 0,
              status: SellerOrderStatus.COMPLETED,
              completedAt: oldPaidAt,
              updatedAt: oldPaidAt,
              items: [
                {
                  id: "oi-ref-1",
                  bookId: "book-1",
                  bookTitle: "Ebook Đã Hoàn",
                  format: "DIGITAL",
                  quantity: 1,
                  unitPrice: 108500,
                  subtotal: 108500,
                  cancelledAt: null,
                },
              ],
            },
          ],
        },
        {
          id: "ord-hold-1",
          code: "ORD-HOLD-1",
          paymentMethod: "ONLINE_PAYMENT",
          paymentStatus: PaymentStatus.SUCCEEDED,
          status: OrderStatus.COMPLETED,
          shippingAddress: { recipientName: "Huỳnh Gia Huy", phone: "0372212378" },
          createdAt: oldPaidAt,
          updatedAt: oldPaidAt,
          refunds: [],
          sellerOrders: [
            {
              id: "so-hold-1",
              orderId: "ord-hold-1",
              code: "ORD-HOLD-1-S1",
              storeId: "store-1",
              requiresShipping: false,
              shippingFee: 0,
              status: SellerOrderStatus.COMPLETED,
              completedAt: oldPaidAt,
              updatedAt: oldPaidAt,
              items: [
                {
                  id: "oi-hold-1",
                  bookId: "book-2",
                  bookTitle: "Ebook Chờ Giải Ngân",
                  format: "DIGITAL",
                  quantity: 1,
                  unitPrice: 100000,
                  subtotal: 100000,
                  cancelledAt: null,
                },
              ],
            },
          ],
        },
      ]);
      prisma.orderStatusHistory.findMany = jest.fn().mockResolvedValue([]);
      prisma.returnRequest = {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ret-1",
            orderId: "ord-ref-1",
            orderItemId: "oi-ref-1",
            bookId: "book-1",
            status: "REFUNDED",
          },
        ]),
      };
      prisma.ledgerTransaction = { findMany: jest.fn().mockResolvedValue([]) };
      prisma.walletTransaction = { findMany: jest.fn().mockResolvedValue([]) };
      prisma.payment = { findMany: jest.fn().mockResolvedValue([]) };
      prisma.affiliateCommission = { findMany: jest.fn().mockResolvedValue([]) };

      const rows = await service.sellerListEscrowItems({ sub: "admin-1", role: "PLATFORM_ADMIN" } as any);
      expect(rows).toHaveLength(2);
      const refundedRow = rows.find((r) => r.id === "oi-ref-1");
      const holdingRow = rows.find((r) => r.id === "oi-hold-1");
      expect(refundedRow?.escrowStatus).toBe("REFUNDED");
      expect(refundedRow?.sellerNet).toBe(0);
      expect(refundedRow?.platformFee).toBe(0);
      expect(holdingRow?.escrowStatus).toBe("HOLDING");
    });
  });
});



