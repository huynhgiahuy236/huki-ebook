import { BadRequestException, Injectable, Logger, Optional } from "@nestjs/common";
import { AffiliateLifecycleService } from "../affiliate/services/affiliate-lifecycle.service";
import { ConfigService } from "@nestjs/config";
import { randomBytes, randomUUID } from "crypto";
import { PrismaService } from "../../prisma/prisma.service";
import { BookActor } from "../../common/book-auth.guard";
import { getSellerScope, resolveStoreAndBusinessIds } from "../../common/seller-scope.util";
import { CancelOrderDto, ShipOrderDto, AddOrderNoteDto } from "./dto/checkout.dto";
import {
  CreateDisputeDto,
  ArbitrateDisputeDto,
  AdminDisputeQueryDto,
  ArbitrationRuling,
} from "./dto/dispute.dto";
import { OrderQueryDto, SellerOrderQueryDto } from "./dto/order-query.dto";
import { InventoryReservationService } from "./inventory-reservation.service";
import {
  SellerOrderStatus,
  OrderStatus,
  PaymentStatus,
  PaymentMethod,
  ReturnType,
  ReturnReason,
  ReturnRequestStatus,
  Prisma,
} from "../../../prisma/generated/client";
import { ORDER_EVENTS, policyConfig } from "@huki/shared";
import { OrderCompletionService } from "./order-completion.service";
import {
  throwConflict,
  throwNotFound,
  throwForbidden,
  throwBadRequest,
} from "@huki/shared/errors";
import { ErrorCode } from "@huki/shared/errors";
import { FlashSaleClientService } from "./flash-sale-client.service";
import { EscrowService } from "./escrow.service";
import { SettlementService } from "./settlement.service";
import { VoucherClientService } from "../voucher/voucher-client.service";
import { PayOSService } from "../payments/payos.service";

const IMMUTABLE = new Set<SellerOrderStatus>([
  SellerOrderStatus.COMPLETED,
  SellerOrderStatus.CANCELLED,
]);
const SHIPPED = new Set<SellerOrderStatus>([
  SellerOrderStatus.SHIPPED,
  SellerOrderStatus.DELIVERED,
  SellerOrderStatus.COMPLETED,
]);

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly reservations: InventoryReservationService,
    private readonly completion: OrderCompletionService,
    private readonly flashSales: FlashSaleClientService,
    private readonly escrow: EscrowService,
    private readonly configService: ConfigService,
    private readonly voucherClient: VoucherClientService,
    @Optional() private readonly affiliateLifecycle?: AffiliateLifecycleService,
    @Optional() private readonly payos?: PayOSService,
    @Optional() private readonly settlementService?: SettlementService,
  ) { }

  private getItemNetAmounts(
    items: Prisma.OrderItemGetPayload<{}>[],
    grandTotal: Prisma.Decimal | number | null,
    shippingFee: Prisma.Decimal | number | null,
  ): Map<string, number> {
    const merchandiseNet = Math.max(
      0,
      Number(grandTotal || 0) - Number(shippingFee || 0),
    );
    const persistedNetTotal = items.reduce((sum, item) => {
      if (item.netAmount != null) return sum + Number(item.netAmount);
      if (item.format === "BOTH" && item.physicalAmount != null && item.digitalAmount != null) {
        return sum + Number(item.physicalAmount) + Number(item.digitalAmount);
      }
      return sum;
    }, 0);
    const legacyItems = items.filter(
      (item) => item.netAmount == null &&
        !(item.format === "BOTH" && item.physicalAmount != null && item.digitalAmount != null),
    );
    const legacyGross = legacyItems.reduce(
      (sum, item) => sum + Number(item.subtotal),
      0,
    );
    const legacyNet = Math.max(0, merchandiseNet - persistedNetTotal);
    const itemNetAmounts = new Map<string, number>();
    let legacyNetAllocated = 0;
    legacyItems.forEach((item, index) => {
      const amount = index === legacyItems.length - 1
        ? Math.max(0, legacyNet - legacyNetAllocated)
        : legacyGross > 0
          ? Math.round((legacyNet * Number(item.subtotal)) / legacyGross)
          : 0;
      itemNetAmounts.set(item.id, amount);
      legacyNetAllocated += amount;
    });
    for (const item of items) {
      if (item.netAmount != null) {
        itemNetAmounts.set(item.id, Number(item.netAmount));
      } else if (item.format === "BOTH" && item.physicalAmount != null && item.digitalAmount != null) {
        itemNetAmounts.set(
          item.id,
          Number(item.physicalAmount) + Number(item.digitalAmount),
        );
      }
    }

    return itemNetAmounts;
  }

  async buyerList(userId: string, query: OrderQueryDto) {
    const where: any = { userId };
    if (query.status) where.status = query.status;

    const [items, total] = await this.prisma.$transaction([
      this.prisma.order.findMany({
        where,
        include: {
          sellerOrders: { include: { items: true } },
          payments: { where: { status: { in: ['SUCCEEDED', 'PARTIAL_REFUND'] } }, orderBy: { paidAt: 'desc' }, take: 1 },
          refunds: {
            select: { id: true, orderItemId: true, amount: true, status: true, reason: true, createdAt: true },
            orderBy: { createdAt: 'desc' },
          },
        },
        orderBy: { createdAt: "desc" },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.order.count({ where }),
    ]);

    const mapped = await Promise.all(items.map((item) => this.buyerView(item)));
    return {
      data: mapped,
      items: mapped,
      pagination: this.pagination(query.page, query.limit, total),
    };
  }

  async buyerDetail(userId: string, id: string) {
    const order = await this.prisma.order.findFirst({
      where: {
        OR: [{ id }, { code: id }],
        userId,
      },
      include: {
        sellerOrders: { include: { items: true } },
        payments: { where: { status: { in: ['SUCCEEDED', 'PARTIAL_REFUND'] } }, orderBy: { paidAt: 'desc' }, take: 1 },
        refunds: {
          select: { id: true, orderItemId: true, amount: true, status: true, reason: true, createdAt: true },
          orderBy: { createdAt: 'desc' },
        },
      },
    });
    if (!order) throwNotFound(ErrorCode.ORDER_NOT_FOUND);
    return await this.buyerView(order);
  }

  async sellerList(actor: BookActor, query: SellerOrderQueryDto) {
    const scope = await getSellerScope(actor);
    const where: any = {};

    if (!scope.isPlatformAdmin) {
      if (scope.storeIds.length === 0 && scope.ownerUserIds.length === 0) {
        return {
          data: [],
          items: [],
          pagination: this.pagination(query.page, query.limit, 0),
        };
      }

      const targetStore = query.store || (query as any).business;
      if (targetStore) {
        const resolvedIds = await resolveStoreAndBusinessIds(targetStore, actor);
        const candidateIds = Array.from(new Set([targetStore, ...resolvedIds]));

        const isAllowed = candidateIds.some(
          (id) => scope.storeIds.includes(id) || scope.businessIds.includes(id)
        );

        if (!isAllowed) {
          return {
            data: [],
            items: [],
            pagination: this.pagination(query.page, query.limit, 0),
          };
        }

        const matchedStoreIds = candidateIds.filter((id) => scope.storeIds.includes(id));

        where.OR = [
          { storeId: { in: matchedStoreIds.length > 0 ? matchedStoreIds : candidateIds } },
          { ownerUserId: { in: scope.ownerUserIds } },
        ];
      } else {
        where.OR = [
          { storeId: { in: scope.storeIds } },
          { ownerUserId: { in: scope.ownerUserIds } },
        ];
      }
    } else if (query.store || (query as any).business) {
      const targetStore = query.store || (query as any).business;
      const resolvedIds = await resolveStoreAndBusinessIds(targetStore, actor);
      const storeIds = Array.from(new Set([targetStore, ...resolvedIds]));
      if (scope.storeIds.length > 0) {
        where.OR = [
          { storeId: { in: storeIds } },
          { storeId: { in: scope.storeIds } },
        ];
      } else {
        where.storeId = { in: storeIds };
      }
    }

    if (query.status) {
      if (query.status === 'COMPLETED') {
        where.status = { in: [SellerOrderStatus.COMPLETED, SellerOrderStatus.DELIVERED] };
      } else {
        where.status = query.status;
      }
    }
    if (query.search?.trim()) {
      const term = query.search.trim();
      where.AND = [
        ...(where.AND || []),
        {
          OR: [
            { code: { contains: term, mode: 'insensitive' } },
            { order: { code: { contains: term, mode: 'insensitive' } } },
          ],
        },
      ];
    }

    if (query.startDate || query.endDate) {
      const createdAtFilter: Record<string, Date> = {};
      if (query.startDate) {
        const d = new Date(query.startDate);
        if (!Number.isNaN(d.getTime())) createdAtFilter.gte = d;
      }
      if (query.endDate) {
        const d = new Date(query.endDate);
        if (!Number.isNaN(d.getTime())) createdAtFilter.lte = d;
      }
      if (Object.keys(createdAtFilter).length > 0) {
        where.createdAt = createdAtFilter;
      }
    }

    const [items, total] = await this.prisma.$transaction([
      this.prisma.sellerOrder.findMany({
        where,
        include: { items: true, order: true },
        orderBy: { createdAt: "desc" },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.sellerOrder.count({ where }),
    ]);

    const buyerIds = Array.from(
      new Set(
        items
          .map((item) => item.order?.userId)
          .filter((id): id is string => Boolean(id)),
      ),
    );
    const buyerMap = await this.getBuyerProfilesMap(buyerIds);
    const mapped = items.map((item) =>
      this.sellerView(item, item.order?.userId ? buyerMap.get(item.order.userId) : undefined),
    );
    return {
      data: mapped,
      items: mapped,
      pagination: this.pagination(query.page, query.limit, total),
    };
  }

  async sellerDetail(actor: BookActor, id: string) {
    const sellerOrder = await this.prisma.sellerOrder.findUnique({
      where: { id },
      include: { items: true, order: true },
    });
    await this.assertSeller(sellerOrder, actor);
    const buyerId = sellerOrder?.order?.userId;
    const buyerMap = buyerId
      ? await this.getBuyerProfilesMap([buyerId])
      : new Map();
    const timeline = await this.prisma.orderStatusHistory.findMany({
      where: {
        orderId: sellerOrder!.orderId,
        OR: [{ sellerOrderId: id }, { sellerOrderId: null }],
      },
      orderBy: { createdAt: "asc" },
    });
    return {
      ...this.sellerView(sellerOrder!, buyerId ? buyerMap.get(buyerId) : undefined),
      timeline,
    };
  }

  async confirm(actor: BookActor, id: string) {
    return this.transition(
      actor,
      id,
      [SellerOrderStatus.PENDING_CONFIRMATION],
      async (tx, sellerOrder) => {
        await tx.sellerOrder.update({
          where: { id },
          data: { confirmedAt: new Date() },
        });
        return sellerOrder.requiresShipping
          ? SellerOrderStatus.CONFIRMED
          : SellerOrderStatus.COMPLETED;
      },
      "Người bán đã xác nhận đơn hàng",
    );
  }

  async prepare(actor: BookActor, id: string) {
    return this.transition(
      actor,
      id,
      [SellerOrderStatus.CONFIRMED],
      async () => {
        return SellerOrderStatus.PREPARING;
      },
      "Người bán đang chuẩn bị & đóng gói kiện hàng",
    );
  }

  async ship(actor: BookActor, id: string, dto: ShipOrderDto) {
    return this.transition(
      actor,
      id,
      [SellerOrderStatus.PREPARING],
      async (tx, sellerOrder) => {
        const itemIds = sellerOrder.items.map(
          (item: { id: string }) => item.id,
        );
        await this.reservations.commit(tx as any, sellerOrder.orderId, itemIds);
        await tx.sellerOrder.update({
          where: { id },
          data: {
            carrier: dto.carrier,
            trackingCode: dto.trackingCode,
            shippedAt: new Date(),
          },
        });
        return SellerOrderStatus.SHIPPED;
      },
      "Đã bàn giao kiện hàng cho đơn vị vận chuyển",
      { carrier: dto.carrier, trackingCode: dto.trackingCode },
    );
  }

  async deliver(actor: BookActor, id: string) {
    return this.transition(
      actor,
      id,
      [SellerOrderStatus.SHIPPED],
      async (tx, sellerOrder) => {
        await tx.sellerOrder.update({
          where: { id },
          data: { completedAt: new Date() },
        });
        return SellerOrderStatus.COMPLETED;
      },
      "Đơn hàng đã được giao thành công",
    );
  }

  async addNoteBuyer(userId: string, id: string, dto: AddOrderNoteDto) {
    const order = await this.prisma.order.findFirst({
      where: {
        OR: [{ id }, { code: id }],
        userId,
      },
      include: {
        sellerOrders: { include: { items: true } },
        payments: { where: { status: 'SUCCEEDED' }, orderBy: { paidAt: 'desc' }, take: 1 },
      },
    });
    if (!order) throwNotFound(ErrorCode.ORDER_NOT_FOUND);

    const cleanNote = (dto.note || "").trim();
    if (!cleanNote) return await this.buyerView(order);

    const timeStr = new Date().toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
    const formattedNote = `[Dặn dò ${timeStr}]: ${cleanNote}`;
    const newNote = order.note ? `${order.note}\n${formattedNote}` : formattedNote;

    const updated = await this.prisma.order.update({
      where: { id: order.id },
      data: { note: newNote },
      include: { sellerOrders: { include: { items: true } } },
    });

    try {
      await this.prisma.orderStatusHistory.create({
        data: {
          orderId: order.id,
          toStatus: order.status,
          title: "Lời dặn dò từ khách hàng",
          description: formattedNote,
          actorType: "BUYER",
          actorId: userId,
        },
      });
    } catch {
      // Ignore history insertion failure
    }

    return await this.buyerView(updated);
  }

  async cancelBuyer(userId: string, id: string, dto: CancelOrderDto) {
    const flashSaleBookIds: string[] = [];
    const result = await this.prisma.$transaction(async (tx) => {
      const order = await tx.order.findFirst({
        where: { id, userId },
        include: { sellerOrders: { include: { items: true } } },
      });
      if (!order) throwNotFound(ErrorCode.ORDER_NOT_FOUND);
      const o = order!;

      // Idempotency: If already cancelled, return existing order smoothly
      if (o.status === OrderStatus.CANCELLED) {
        return o;
      }

      // Cancellation is only available before a seller confirms any package.
      if (o.sellerOrders.some((item) => item.items.some((orderItem) => orderItem.cancelledAt))) {
        throwConflict(
          ErrorCode.ORDER_CANNOT_CANCEL,
          "Đơn có sách đã hủy riêng. Vui lòng tiếp tục hủy từng cuốn để tính đúng tiền hoàn.",
        );
      }
      if (o.sellerOrders.some(
        (item) =>
          item.status !== SellerOrderStatus.CANCELLED &&
          item.status !== SellerOrderStatus.PENDING_PAYMENT &&
          item.status !== SellerOrderStatus.PENDING_CONFIRMATION,
      )) {
        throwConflict(ErrorCode.ORDER_CANNOT_CANCEL);
      }

      // BUG-96: Nếu đơn đã thanh toán (PayOS), cho phép hủy trước khi giao nhưng bắt buộc nhập STK hoàn tiền cho Buyer
      const isPaidOrder =
        o.paymentStatus === PaymentStatus.SUCCEEDED ||
        o.paymentStatus === PaymentStatus.PARTIAL_REFUND;
      if (
        isPaidOrder &&
        o.sellerOrders.some((sellerOrder) =>
          sellerOrder.items.some(
            (item) => {
              const format = String(item.format || "").toUpperCase();
              return !item.cancelledAt && (format === "DIGITAL" || format.includes("EBOOK"));
            },
          ),
        )
      ) {
        throwConflict(
          ErrorCode.ORDER_CANNOT_CANCEL,
          "Ebook không thể hủy sau khi thanh toán. Vui lòng gửi yêu cầu hoàn Ebook.",
        );
      }
      if (isPaidOrder) {
        const bank = dto.bankAccount;
        if (!bank?.bankName?.trim() || !bank?.accountNumber?.trim() || !bank?.accountHolderName?.trim()) {
          throwConflict(
            ErrorCode.ORDER_CANNOT_CANCEL,
            "Đơn hàng đã thanh toán, vui lòng nhập đầy đủ thông tin tài khoản ngân hàng để hoàn tiền.",
          );
        }
      }

      const now = new Date();
      const itemIds: string[] = [];

      for (const sellerOrder of o.sellerOrders) {
        if (!IMMUTABLE.has(sellerOrder.status)) {
          await tx.sellerOrder.update({
            where: { id: sellerOrder.id },
            data: {
              status: SellerOrderStatus.CANCELLED,
              cancelledAt: now,
              cancelReason: dto.reason,
            },
          });
          itemIds.push(...sellerOrder.items.map((item) => item.id));
          flashSaleBookIds.push(
            ...sellerOrder.items.map((item) => item.bookId),
          );
        }
      }

      // Atomically release inventory reservations
      await this.reservations.release(tx as any, o.id, itemIds);

      // Invalidate any active payment links/records
      await tx.payment.updateMany({
        where: {
          orderId: id,
          status: { in: [PaymentStatus.PENDING, PaymentStatus.PROCESSING] },
        },
        data: {
          status: PaymentStatus.CANCELLED,
          failedAt: now,
          failureReason: `Đơn hàng đã bị hủy bởi người mua: ${dto.reason}`,
        },
      });

      // Reverse / cancel affiliate commissions (BUG-MOD05-16)
      if (this.affiliateLifecycle) {
        await this.affiliateLifecycle.handleOrderCancelled(
          id,
          `Đơn hàng bị hủy bởi người mua: ${dto.reason}`,
          tx,
        );
      }

      const newStatus = OrderStatus.CANCELLED;
      let succeededPaymentForCancel: any = null;
      if (isPaidOrder) {
        succeededPaymentForCancel = await (tx as any).payment?.findFirst?.({
          where: { orderId: id, status: { in: [PaymentStatus.SUCCEEDED, PaymentStatus.PARTIAL_REFUND] } },
          orderBy: { paidAt: 'desc' },
        });
      }

      await tx.order.update({
        where: { id },
        data: {
          status: newStatus,
          cancelReason: dto.reason,
          cancelledAt: now,
          paymentStatus: isPaidOrder ? PaymentStatus.REFUNDED : PaymentStatus.CANCELLED,
        },
      });

      if (isPaidOrder) {
        if (succeededPaymentForCancel) {
          await (tx as any).payment?.update?.({
            where: { id: succeededPaymentForCancel.id },
            data: { status: PaymentStatus.REFUNDED },
          });
          await (tx as any).refund?.create?.({
            data: {
              orderId: id,
              paymentId: succeededPaymentForCancel.id,
              amount: Number(o.grandTotal || 0),
              reason: `Tự động hoàn tiền do hủy đơn trước khi Shop xác nhận: ${dto.reason}`,
              status: 'SUCCEEDED',
              provider: succeededPaymentForCancel.provider || 'AUTO_CANCEL_REFUND',
              requestedBy: userId,
              processedAt: now,
              metadata: {
                buyerBankAccount: dto.bankAccount || null,
                autoRefundedOnCancel: true,
              } as any,
            },
          });
        }

        await tx.orderStatusHistory.create({
          data: {
            orderId: id,
            fromStatus: o.status,
            toStatus: 'ESCROW_REFUNDED',
            title: 'Hệ thống tự động hoàn tiền về Buyer do hủy đơn trước khi xác nhận',
            description: dto.reason,
            actorType: 'SYSTEM',
            actorId: userId,
            metadata: {
              buyerBankAccount: dto.bankAccount || null,
              refundAmount: Number(o.grandTotal || 0),
              targetStatus: 'REFUNDED',
              autoRefundedOnCancel: true,
            } as any,
          },
        });

        for (const so of o.sellerOrders) {
          const soWallet = await (tx as any).wallet?.findUnique?.({ where: { storeId: so.storeId } });
          const soNet = Math.max(0, Number(so.itemSubtotal || 0) - Math.round(Number(so.itemSubtotal || 0) * 0.05));
          if (soWallet && Number(soWallet.pendingBalance) > 0 && soNet > 0) {
            const dec = Math.min(Number(soWallet.pendingBalance), soNet);
            if (dec > 0) {
              await (tx as any).wallet?.update?.({
                where: { id: soWallet.id },
                data: { pendingBalance: { decrement: dec } },
              });
            }
          }
        }
      }

      // RF-004: Thu hồi quyền truy cập DRM Ebook nếu đơn hàng bị hủy
      await tx.bookAccess?.updateMany({
        where: { orderId: id },
        data: {
          status: 'REVOKED',
          updatedAt: now,
        },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId: o.id,
          fromStatus: o.status,
          toStatus: newStatus,
          title: "Buyer cancelled order",
          description: dto.reason,
          actorType: "USER",
          actorId: userId,
        },
      });

      await tx.outboxEvent.create({
        data: {
          eventId: randomBytes(16).toString("hex"),
          type: ORDER_EVENTS.CANCELLED,
          aggregateId: o.id,
          payload: {
            orderId: o.id,
            orderCode: o.code,
            userId: o.userId,
            reason: dto.reason,
            sellerOrders: o.sellerOrders.map(
              ({ id: sellerOrderId, ownerUserId, storeId }) => ({
                sellerOrderId,
                ownerUserId,
                storeId,
              }),
            ),
          },
          status: "PENDING",
        },
      });

      return o;
    });
    await this.flashSales
      .releaseOrder(id, flashSaleBookIds)
      .catch(() => undefined);
    await this.voucherClient
      .rollback(id)
      .catch(() => undefined);
    return result;
  }

  async cancelBuyerSubOrder(
    userId: string,
    orderId: string,
    sellerOrderId: string,
    dto: CancelOrderDto,
  ) {
    const selectedItemIds = Array.from(new Set(dto.itemIds || []));
    if (!selectedItemIds.length) {
      throwBadRequest(ErrorCode.VALIDATION_REQUIRED, "Vui lòng chọn ít nhất một cuốn sách cần hủy.");
    }

    const snapshot = await this.prisma.order.findFirst({
      where: { id: orderId, userId },
      include: {
        sellerOrders: { include: { items: true } },
      },
    });
    if (!snapshot) throwNotFound(ErrorCode.ORDER_NOT_FOUND);

    const snapshotSellerOrder = snapshot.sellerOrders.find(
      (so) => so.id === sellerOrderId,
    );
    if (!snapshotSellerOrder) throwNotFound(ErrorCode.SELLER_ORDER_NOT_FOUND);
    if (
      snapshotSellerOrder.status !== SellerOrderStatus.PENDING_PAYMENT &&
      snapshotSellerOrder.status !== SellerOrderStatus.PENDING_CONFIRMATION
    ) {
      throwConflict(
        ErrorCode.ORDER_CANNOT_CANCEL,
        "Chỉ có thể hủy sách trước khi Shop xác nhận đơn hàng.",
      );
    }

    const requestedItems = snapshotSellerOrder.items.filter(
      (item) => selectedItemIds.includes(item.id) && !item.cancelledAt,
    );
    if (
      requestedItems.length !== selectedItemIds.length ||
      requestedItems.length === 0
    ) {
      throwBadRequest(
        ErrorCode.VALIDATION_REQUIRED,
        "Danh sách sách cần hủy không hợp lệ hoặc đã được hủy trước đó.",
      );
    }
    if (requestedItems.some((item) => {
      const format = String(item.format || "").toUpperCase();
      return format === "DIGITAL" || format.includes("EBOOK");
    })) {
      throwBadRequest(
        ErrorCode.ORDER_CANNOT_CANCEL,
        "Ebook không thể hủy. Vui lòng gửi yêu cầu hoàn Ebook.",
      );
    }

    const isSnapshotPaid =
      snapshot.paymentStatus === PaymentStatus.SUCCEEDED ||
      snapshot.paymentStatus === PaymentStatus.PARTIAL_REFUND;
    if (isSnapshotPaid) {
      const bank = dto.bankAccount;
      if (!bank?.bankName?.trim() || !bank?.accountNumber?.trim() || !bank?.accountHolderName?.trim()) {
        throwConflict(
          ErrorCode.ORDER_CANNOT_CANCEL,
          "Đơn hàng đã thanh toán, vui lòng nhập đầy đủ thông tin tài khoản ngân hàng để hoàn tiền.",
        );
      }
    } else if (
      snapshot.paymentMethod === PaymentMethod.ONLINE_PAYMENT &&
      this.payos
    ) {
      const pendingPayments = await this.prisma.payment.findMany({
        where: {
          orderId,
          provider: "PAYOS",
          status: { in: [PaymentStatus.PENDING, PaymentStatus.PROCESSING] },
        },
      });
      for (const payment of pendingPayments) {
        if (!payment.payosOrderId) continue;
        const linkInfo = await this.payos.getPaymentLinkInformation(
          payment.payosOrderId,
        );
        if (!linkInfo) {
          throwConflict(
            ErrorCode.ORDER_CANNOT_CANCEL,
            "Chưa xác minh được trạng thái thanh toán PayOS. Vui lòng thử lại sau.",
          );
        }
        const linkStatus = String(linkInfo.status || "").toUpperCase();
        if (linkStatus === "PAID") {
          throwConflict(
            ErrorCode.ORDER_CANNOT_CANCEL,
            "PayOS đã nhận thanh toán. Vui lòng tải lại đơn hàng để gửi yêu cầu hoàn tiền.",
          );
        }
        if (linkStatus === "PENDING") {
          await this.payos.cancelPaymentLink(
            payment.payosOrderId,
            `Buyer cancelled selected order items: ${dto.reason}`,
          );
        } else if (linkStatus !== "CANCELLED" && linkStatus !== "EXPIRED") {
          throwConflict(
            ErrorCode.ORDER_CANNOT_CANCEL,
            "Thanh toán đang được PayOS xử lý. Vui lòng thử lại sau.",
          );
        }
      }
    }

    const flashSaleBookIds: string[] = [];
    await this.prisma.$transaction(async (tx) => {
      const order = await tx.order.findFirst({
        where: { id: orderId, userId },
        include: {
          sellerOrders: { include: { items: true } },
          payments: { orderBy: { paidAt: "desc" } },
        },
      });
      if (!order) throwNotFound(ErrorCode.ORDER_NOT_FOUND);
      const o = order!;

      const targetSubOrder = o.sellerOrders.find(
        (so) => so.id === sellerOrderId,
      );
      if (!targetSubOrder) throwNotFound(ErrorCode.SELLER_ORDER_NOT_FOUND);
      const sOrder = targetSubOrder!;

      if (
        sOrder.status !== SellerOrderStatus.PENDING_PAYMENT &&
        sOrder.status !== SellerOrderStatus.PENDING_CONFIRMATION
      ) {
        throwConflict(
          ErrorCode.ORDER_CANNOT_CANCEL,
          "Chỉ có thể hủy sách trước khi Shop xác nhận đơn hàng.",
        );
      }

      const isPaid =
        o.paymentStatus === PaymentStatus.SUCCEEDED ||
        o.paymentStatus === PaymentStatus.PARTIAL_REFUND;
      if (isPaid) {
        const bank = dto.bankAccount;
        if (!bank?.bankName?.trim() || !bank?.accountNumber?.trim() || !bank?.accountHolderName?.trim()) {
          throwConflict(
            ErrorCode.ORDER_CANNOT_CANCEL,
            "Đơn hàng đã thanh toán, vui lòng nhập đầy đủ thông tin tài khoản ngân hàng để hoàn tiền.",
          );
        }
      }

      const now = new Date();
      const activeItems = sOrder.items.filter((item) => !item.cancelledAt);
      const selectedItems = activeItems.filter((item) =>
        selectedItemIds.includes(item.id),
      );
      if (selectedItems.length !== selectedItemIds.length) {
        throwConflict(
          ErrorCode.ORDER_CANNOT_CANCEL,
          "Một hoặc nhiều sách đã được xử lý hoặc đã được hủy.",
        );
      }
      if (selectedItems.some((item) => {
        const format = String(item.format || "").toUpperCase();
        return format === "DIGITAL" || format.includes("EBOOK");
      })) {
        throwConflict(
          ErrorCode.ORDER_CANNOT_CANCEL,
          "Ebook không thể hủy. Vui lòng gửi yêu cầu hoàn Ebook.",
        );
      }

      const itemNetAmounts = this.getItemNetAmounts(
        activeItems,
        sOrder.grandTotal,
        sOrder.shippingFee,
      );

      const canceledGross = selectedItems.reduce(
        (sum, item) => sum + Number(item.subtotal),
        0,
      );
      const canceledNet = selectedItems.reduce(
        (sum, item) => sum + (itemNetAmounts.get(item.id) || 0),
        0,
      );
      const remainingItems = activeItems.filter(
        (item) => !selectedItemIds.includes(item.id),
      );
      const packageCancelled = remainingItems.length === 0;
      const remainingGross = remainingItems.reduce(
        (sum, item) => sum + Number(item.subtotal),
        0,
      );
      const remainingNet = remainingItems.reduce(
        (sum, item) => sum + (itemNetAmounts.get(item.id) || 0),
        0,
      );

      const succeededPayment = o.payments.find(
        (payment) =>
          payment.status === PaymentStatus.SUCCEEDED ||
          payment.status === PaymentStatus.PARTIAL_REFUND,
      );
      if (isPaid && !succeededPayment) {
        throwConflict(
          ErrorCode.ORDER_CANNOT_CANCEL,
          "Không tìm thấy giao dịch đã thanh toán để tạo yêu cầu hoàn tiền.",
        );
      }

      if (isPaid && succeededPayment) {
        const requestedRefunds = await tx.refund.aggregate({
          where: {
            paymentId: succeededPayment.id,
            status: { in: ["PENDING", "PROCESSING", "SUCCEEDED"] },
          },
          _sum: { amount: true },
        });
        const alreadyRequested = Number(requestedRefunds._sum.amount || 0);
        if (alreadyRequested + canceledNet > Number(succeededPayment.amount)) {
          throwConflict(
            ErrorCode.REFUND_AMOUNT_INVALID,
            "Số tiền hoàn của các sách đã chọn vượt quá số tiền đã thanh toán.",
          );
        }
      }

      const itemIds = selectedItems.map((item) => item.id);
      flashSaleBookIds.push(...selectedItems.map((item) => item.bookId));

      for (const item of selectedItems) {
        const updatedItem = await tx.orderItem.updateMany({
          where: {
            id: item.id,
            sellerOrderId: sOrder.id,
            cancelledAt: null,
          },
          data: {
            cancelledAt: now,
            cancelReason: dto.reason,
            netAmount: itemNetAmounts.get(item.id) || 0,
          },
        });
        if (updatedItem.count !== 1) {
          throwConflict(
            ErrorCode.ORDER_CANNOT_CANCEL,
            "Một hoặc nhiều sách đã được xử lý hoặc đã được hủy.",
          );
        }
      }

      const updatedSellerOrder = await tx.sellerOrder.updateMany({
        where: {
          id: sOrder.id,
          status: {
            in: [
              SellerOrderStatus.PENDING_PAYMENT,
              SellerOrderStatus.PENDING_CONFIRMATION,
            ],
          },
        },
        data: {
          itemSubtotal: remainingGross,
          grandTotal: remainingNet + Number(sOrder.shippingFee),
          ...(packageCancelled
            ? {
                status: SellerOrderStatus.CANCELLED,
                cancelledAt: now,
                cancelReason: dto.reason,
              }
            : {}),
        },
      });
      if (updatedSellerOrder.count !== 1) {
        throwConflict(
          ErrorCode.ORDER_CANNOT_CANCEL,
          "Shop vừa xác nhận đơn hàng. Vui lòng tải lại trạng thái đơn.",
        );
      }

      await this.reservations.release(tx as any, o.id, itemIds);
      await tx.bookAccess?.updateMany({
        where: {
          orderId: o.id,
          userId: o.userId,
          bookId: { in: selectedItems.map((item) => item.bookId) },
        },
        data: {
          status: 'REVOKED',
          updatedAt: now,
        },
      });

      if (isPaid && succeededPayment && canceledNet > 0) {
        for (const item of selectedItems) {
          const amount = itemNetAmounts.get(item.id) || 0;
          if (amount <= 0) continue;
          const refund = await tx.refund.create({
            data: {
              orderId: o.id,
              paymentId: succeededPayment.id,
              orderItemId: item.id,
              amount,
              reason: `Tự động hoàn tiền do hủy "${item.bookTitle}" trước khi Shop xác nhận: ${dto.reason}`,
              status: "SUCCEEDED",
              provider: succeededPayment.provider || "AUTO_CANCEL_REFUND",
              requestedBy: userId,
              processedAt: now,
              metadata: {
                buyerBankAccount: dto.bankAccount,
                sellerOrderId: sOrder.id,
                orderItemId: item.id,
                bookTitle: item.bookTitle,
                autoRefundedOnCancel: true,
              } as Prisma.InputJsonValue,
            },
          });
          await tx.orderStatusHistory.create({
            data: {
              orderId: o.id,
              sellerOrderId: sOrder.id,
              fromStatus: sOrder.status,
              toStatus: "ESCROW_REFUNDED",
              title: `Tự động hoàn tiền về Buyer cho "${item.bookTitle}" (${amount.toLocaleString('vi-VN')} ₫)`,
              description: dto.reason,
              actorType: "SYSTEM",
              actorId: userId,
              metadata: {
                orderItemId: item.id,
                bookId: item.bookId,
                bookTitle: item.bookTitle,
                refundAmount: amount,
                targetStatus: "REFUNDED",
                buyerBankAccount: dto.bankAccount || null,
                autoRefundedOnCancel: true,
              } as Prisma.InputJsonValue,
            },
          });
          await tx.outboxEvent.create({
            data: {
              eventId: randomBytes(16).toString("hex"),
              type: "refund.succeeded",
              aggregateId: o.id,
              payload: {
                refundId: refund.id,
                orderId: o.id,
                paymentId: succeededPayment.id,
                orderItemId: item.id,
                amount,
                provider: succeededPayment.provider || "AUTO_CANCEL_REFUND",
              },
              status: "PENDING",
            },
          });
        }

        const totalRefundedAgg = await tx.refund.aggregate({
          where: { paymentId: succeededPayment.id, status: "SUCCEEDED" },
          _sum: { amount: true },
        });
        const isFullyRefundedNow =
          Number(totalRefundedAgg?._sum?.amount || 0) >= Number(succeededPayment.amount);
        await tx.payment.update({
          where: { id: succeededPayment.id },
          data: {
            status: isFullyRefundedNow ? PaymentStatus.REFUNDED : PaymentStatus.PARTIAL_REFUND,
          },
        });

        const soWallet = await (tx as any).wallet?.findUnique?.({ where: { storeId: sOrder.storeId } });
        const canceledSellerNet = Math.max(0, canceledNet - Math.round(canceledNet * 0.05));
        if (soWallet && Number(soWallet.pendingBalance) > 0 && canceledSellerNet > 0) {
          const dec = Math.min(Number(soWallet.pendingBalance), canceledSellerNet);
          if (dec > 0) {
            await (tx as any).wallet?.update?.({
              where: { id: soWallet.id },
              data: { pendingBalance: { decrement: dec } },
            });
          }
        }
      }

      await tx.orderStatusHistory.create({
        data: {
          orderId: o.id,
          sellerOrderId: sOrder.id,
          fromStatus: sOrder.status,
          toStatus: isPaid && canceledNet > 0
            ? "ITEM_CANCELLED_REFUND_PENDING"
            : "ORDER_ITEMS_CANCELLED",
          title: "Buyer cancelled selected order items",
          description: dto.reason,
          actorType: "USER",
          actorId: userId,
          metadata: {
            itemIds,
            items: selectedItems.map((item) => ({
              id: item.id,
              title: item.bookTitle,
              refundAmount: itemNetAmounts.get(item.id) || 0,
            })),
            buyerBankAccount: dto.bankAccount || null,
            refundAmount: isPaid ? canceledNet : 0,
          } as Prisma.InputJsonValue,
        },
      });

      const canceledIds = new Set(itemIds);
      const allOrderItemsCancelled = o.sellerOrders.every((sellerOrder) =>
        sellerOrder.items.every(
          (item) => item.cancelledAt || canceledIds.has(item.id),
        ),
      );
      const newStatus = allOrderItemsCancelled
        ? OrderStatus.CANCELLED
        : OrderStatus.PARTIALLY_CANCELLED;

      await tx.order.update({
        where: { id: o.id },
        data: {
          status: newStatus,
          itemSubtotal: Math.max(0, Number(o.itemSubtotal) - canceledGross),
          discountTotal: Math.max(
            0,
            Number(o.discountTotal) - Math.max(0, canceledGross - canceledNet),
          ),
          grandTotal: Math.max(0, Number(o.grandTotal) - canceledNet),
          paymentStatus: isPaid
            ? o.paymentStatus
            : allOrderItemsCancelled
              ? PaymentStatus.CANCELLED
              : PaymentStatus.PENDING,
          cancelReason: dto.reason,
          cancelledAt: allOrderItemsCancelled ? now : null,
        },
      });

      if (this.affiliateLifecycle) {
        for (const item of selectedItems) {
          await this.affiliateLifecycle.handleOrderItemRefunded(
            item.id,
            `Người mua hủy trước khi Shop xác nhận: ${dto.reason}`,
            tx,
          );
        }
      }

      if (!isPaid) {
        await tx.payment.updateMany({
          where: {
            orderId: o.id,
            status: { in: [PaymentStatus.PENDING, PaymentStatus.PROCESSING] },
          },
          data: {
            status: PaymentStatus.CANCELLED,
            failedAt: now,
            failureReason: `Buyer cancelled selected order items: ${dto.reason}`,
          },
        });
      }

      await tx.outboxEvent.create({
        data: {
          eventId: randomBytes(16).toString("hex"),
          type: "ORDER_ITEMS_CANCELLED",
          aggregateId: o.id,
          payload: {
            orderId: o.id,
            orderCode: o.code,
            userId: o.userId,
            sellerOrderId: sOrder.id,
            orderItemIds: itemIds,
            requiresShipping: sOrder.requiresShipping,
            sellerOrderCancelled: packageCancelled,
            ownerUserId: sOrder.ownerUserId,
            storeId: sOrder.storeId,
            reason: dto.reason,
          },
          status: "PENDING",
        },
      });
    });

    await this.flashSales
      .releaseOrder(orderId, flashSaleBookIds)
      .catch(() => undefined);

    return this.buyerDetail(userId, orderId);
  }

  async cancelSeller(actor: BookActor, id: string, dto: CancelOrderDto) {
    const sellerOrder = await this.prisma.sellerOrder.findUnique({
      where: { id },
      include: { items: true, order: true },
    });
    await this.assertSeller(sellerOrder, actor);

    const result = await this.prisma.$transaction(async (tx) => {
      if (
        SHIPPED.has(sellerOrder!.status) ||
        IMMUTABLE.has(sellerOrder!.status)
      ) {
        throwConflict(ErrorCode.SELLER_ORDER_CANNOT_CANCEL);
      }

      const itemIds = sellerOrder!.items.map((item) => item.id);
      await this.reservations.release(tx as any, sellerOrder!.orderId, itemIds);

      const updatedSellerOrder = await tx.sellerOrder.update({
        where: { id },
        data: {
          status: SellerOrderStatus.CANCELLED,
          cancelledAt: new Date(),
          cancelReason: dto.reason,
        },
        include: { items: true, order: true },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId: sellerOrder!.orderId,
          sellerOrderId: sellerOrder!.id,
          fromStatus: sellerOrder!.status,
          toStatus: SellerOrderStatus.CANCELLED,
          title: "Seller cancelled order",
          actorType: "SELLER",
          actorId: actor.sub,
        },
      });

      if (this.affiliateLifecycle) {
        await this.affiliateLifecycle.handleOrderCancelled(
          sellerOrder!.orderId,
          `Người bán hủy kiện hàng: ${dto.reason}`,
          tx,
          sellerOrder!.id,
        );
      }

      await this.completion.completeIfReady(tx, sellerOrder!.orderId);

      await tx.outboxEvent.create({
        data: {
          eventId: randomBytes(16).toString("hex"),
          type: ORDER_EVENTS.SELLER_CANCELLED,
          aggregateId: sellerOrder!.orderId,
          payload: {
            orderId: sellerOrder!.orderId,
            orderCode: sellerOrder!.order.code,
            userId: sellerOrder!.order.userId,
            sellerOrderId: sellerOrder!.id,
            requiresShipping: sellerOrder!.requiresShipping,
            sellerOrders: [
              {
                sellerOrderId: sellerOrder!.id,
                ownerUserId: sellerOrder!.ownerUserId,
                storeId: sellerOrder!.storeId,
              },
            ],
            reason: dto.reason,
          },
          status: "PENDING",
        },
      });

      return updatedSellerOrder;
    });
    await this.flashSales
      .releaseOrder(
        sellerOrder!.orderId,
        sellerOrder!.items.map((item) => item.bookId),
      )
      .catch(() => undefined);
    return result;
  }

  /**
   * Buyer requests cancellation during packing phase (Task 59)
   */
  async requestCancellation(
    userId: string,
    orderId: string,
    sellerOrderId: string,
    dto: CancelOrderDto,
  ) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, userId },
      include: { sellerOrders: { include: { items: true } } },
    });
    if (!order) throwNotFound(ErrorCode.ORDER_NOT_FOUND);

    const sOrder = order.sellerOrders.find((so) => so.id === sellerOrderId);
    if (!sOrder) throwNotFound(ErrorCode.SELLER_ORDER_NOT_FOUND);

    if (
      sOrder.status !== SellerOrderStatus.PENDING_PAYMENT &&
      sOrder.status !== SellerOrderStatus.PENDING_CONFIRMATION
    ) {
      throwConflict(
        ErrorCode.SELLER_ORDER_CANNOT_CANCEL,
        "Chỉ có thể yêu cầu hủy trước khi Shop xác nhận đơn hàng.",
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.sellerOrder.update({
        where: { id: sOrder.id },
        data: {
          cancelReason: dto.reason,
        },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId: order.id,
          sellerOrderId: sOrder.id,
          fromStatus: sOrder.status,
          toStatus: sOrder.status,
          title: "Buyer requested cancellation during packing",
          description: dto.reason,
          actorType: "USER",
          actorId: userId,
        },
      });

      await tx.outboxEvent.create({
        data: {
          eventId: randomBytes(16).toString("hex"),
          type: ORDER_EVENTS.CANCEL_REQUESTED,
          aggregateId: order.id,
          payload: {
            orderId: order.id,
            orderCode: order.code,
            userId: order.userId,
            sellerOrderId: sOrder.id,
            storeId: sOrder.storeId,
            reason: dto.reason,
          },
          status: "PENDING",
        },
      });
    });

    return this.buyerDetail(userId, orderId);
  }

  /**
   * Seller approves cancellation request during packing (Task 59)
   */
  async approveCancellation(actor: BookActor, id: string, dto?: CancelOrderDto) {
    const sellerOrder = await this.prisma.sellerOrder.findUnique({
      where: { id },
      include: { items: true, order: true },
    });
    await this.assertSeller(sellerOrder, actor);

    if (
      SHIPPED.has(sellerOrder!.status) ||
      IMMUTABLE.has(sellerOrder!.status)
    ) {
      throwConflict(ErrorCode.SELLER_ORDER_CANNOT_CANCEL, "Đơn hàng không ở trạng thái có thể chấp thuận hủy");
    }

    const reason = dto?.reason || sellerOrder!.cancelReason || "Người bán đã chấp thuận yêu cầu hủy đơn";

    const result = await this.prisma.$transaction(async (tx) => {
      const itemIds = sellerOrder!.items.map((item) => item.id);
      await this.reservations.release(tx as any, sellerOrder!.orderId, itemIds);

      await tx.sellerOrder.update({
        where: { id },
        data: {
          status: SellerOrderStatus.CANCELLED,
          cancelledAt: new Date(),
          cancelReason: reason,
        },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId: sellerOrder!.orderId,
          sellerOrderId: sellerOrder!.id,
          fromStatus: sellerOrder!.status,
          toStatus: SellerOrderStatus.CANCELLED,
          title: "Seller approved cancellation during packing",
          description: reason,
          actorType: "SELLER",
          actorId: actor.sub,
        },
      });

      if (this.affiliateLifecycle) {
        await this.affiliateLifecycle.handleOrderCancelled(
          sellerOrder!.orderId,
          reason,
          tx,
          sellerOrder!.id,
        );
      }

      // Check if all sub-orders of this order are now cancelled
      const allSubOrders = await tx.sellerOrder.findMany({
        where: { orderId: sellerOrder!.orderId },
      });
      const allCancelled = allSubOrders.every(
        (so) => so.id === id || so.status === SellerOrderStatus.CANCELLED,
      );

      const updatedMasterStatus = allCancelled
        ? OrderStatus.CANCELLED
        : OrderStatus.PARTIALLY_CANCELLED;

      await tx.order.update({
        where: { id: sellerOrder!.orderId },
        data: {
          status: updatedMasterStatus,
          cancelReason: allCancelled ? reason : undefined,
          cancelledAt: allCancelled ? new Date() : undefined,
          paymentStatus:
            sellerOrder!.order.paymentStatus === PaymentStatus.SUCCEEDED
              ? PaymentStatus.REFUND_PENDING
              : sellerOrder!.order.paymentStatus,
        },
      });

      await tx.outboxEvent.create({
        data: {
          eventId: randomBytes(16).toString("hex"),
          type: ORDER_EVENTS.CANCEL_APPROVED,
          aggregateId: sellerOrder!.orderId,
          payload: {
            orderId: sellerOrder!.orderId,
            orderCode: sellerOrder!.order.code,
            userId: sellerOrder!.order.userId,
            sellerOrderId: sellerOrder!.id,
            storeId: sellerOrder!.storeId,
            reason,
          },
          status: "PENDING",
        },
      });

      return sellerOrder;
    });

    await this.flashSales
      .releaseOrder(
        sellerOrder!.orderId,
        sellerOrder!.items.map((item) => item.bookId),
      )
      .catch(() => undefined);

    return result;
  }

  /**
   * Seller rejects cancellation request during packing (Task 59)
   */
  async rejectCancellation(actor: BookActor, id: string, dto: CancelOrderDto) {
    const sellerOrder = await this.prisma.sellerOrder.findUnique({
      where: { id },
      include: { items: true, order: true },
    });
    await this.assertSeller(sellerOrder, actor);

    if (IMMUTABLE.has(sellerOrder!.status)) {
      throwConflict(ErrorCode.SELLER_ORDER_CANNOT_CANCEL, "Đơn hàng đã hoàn tất hoặc đã hủy");
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.orderStatusHistory.create({
        data: {
          orderId: sellerOrder!.orderId,
          sellerOrderId: sellerOrder!.id,
          fromStatus: sellerOrder!.status,
          toStatus: sellerOrder!.status,
          title: "Seller rejected cancellation during packing",
          description: dto.reason,
          actorType: "SELLER",
          actorId: actor.sub,
        },
      });

      await tx.outboxEvent.create({
        data: {
          eventId: randomBytes(16).toString("hex"),
          type: ORDER_EVENTS.CANCEL_REJECTED,
          aggregateId: sellerOrder!.orderId,
          payload: {
            orderId: sellerOrder!.orderId,
            orderCode: sellerOrder!.order.code,
            userId: sellerOrder!.order.userId,
            sellerOrderId: sellerOrder!.id,
            storeId: sellerOrder!.storeId,
            reason: dto.reason,
          },
          status: "PENDING",
        },
      });
    });

    return sellerOrder;
  }

  async tracking(userId: string, id: string, actor?: BookActor) {
    const isAdmin =
      actor?.role === 'PLATFORM_ADMIN' ||
      actor?.role === 'ADMIN' ||
      (actor as any)?.isPlatformAdmin ||
      !userId ||
      userId === 'admin_system';

    const whereClause: any = isAdmin
      ? { OR: [{ id }, { code: id }] }
      : {
        AND: [
          { OR: [{ id }, { code: id }] },
          { userId },
        ],
      };

    const order = await this.prisma.order.findFirst({
      where: whereClause,
      include: { sellerOrders: { include: { items: true } } },
    });
    if (!order) throwNotFound(ErrorCode.ORDER_NOT_FOUND);

    const timeline = await this.prisma.orderStatusHistory.findMany({
      where: { orderId: order.id },
      orderBy: { createdAt: 'asc' },
    });

    return {
      orderId: order.id,
      orderCode: order.code,
      status: order.status,
      sellers: order.sellerOrders.map(
        ({ id, code, status, carrier, trackingCode }) => ({
          id,
          code,
          status,
          carrier,
          trackingCode,
        }),
      ),
      timeline,
    };
  }

  private async transition(
    actor: BookActor,
    id: string,
    allowed: SellerOrderStatus[],
    change: (tx: any, sellerOrder: any) => Promise<SellerOrderStatus>,
    title: string,
    metadata?: Record<string, unknown>,
  ) {
    const initialOrder = await this.prisma.sellerOrder.findUnique({
      where: { id },
      include: { items: true, order: true },
    });
    await this.assertSeller(initialOrder, actor);

    return this.prisma.$transaction(async (tx) => {
      const sellerOrder = await tx.sellerOrder.findUnique({
        where: { id },
        include: { items: true, order: true },
      });

      if (!sellerOrder) throwNotFound(ErrorCode.SELLER_ORDER_NOT_FOUND);
      const sOrder = sellerOrder!;

      if (!allowed.includes(sOrder.status)) {
        throwConflict(ErrorCode.ORDER_STATUS_TRANSITION_INVALID);
      }

      const fromStatus = sOrder.status;
      const newStatus = await change(tx, sOrder);

      const updated = await tx.sellerOrder.update({
        where: { id },
        data: {
          status: newStatus,
          completedAt:
            newStatus === SellerOrderStatus.COMPLETED ? new Date() : undefined,
        },
        include: { items: true, order: true },
      });

      const enrichedMetadata = {
        actorEmail: actor.email,
        actorRole: actor.role,
        ...(metadata || {}),
      };

      await tx.orderStatusHistory.create({
        data: {
          orderId: sOrder.orderId,
          sellerOrderId: sOrder.id,
          fromStatus,
          toStatus: newStatus,
          title,
          actorType: "SELLER",
          actorId: actor.sub,
          metadata: enrichedMetadata as Prisma.InputJsonValue | undefined,
        },
      });

      // Immutable audit log persistence in commerce service database
      try {
        await tx.auditLog.create({
          data: {
            actorId: actor.sub,
            actorRole: actor.role || 'SELLER',
            service: 'commerce-service',
            module: 'orders',
            action:
              newStatus === SellerOrderStatus.CONFIRMED
                ? 'CONFIRM'
                : newStatus === SellerOrderStatus.PREPARING
                  ? 'PREPARE'
                  : newStatus === SellerOrderStatus.SHIPPED
                    ? 'SHIP'
                    : newStatus === SellerOrderStatus.DELIVERED
                      ? 'DELIVER'
                      : newStatus === SellerOrderStatus.CANCELLED
                        ? 'CANCEL'
                        : 'UPDATE_STATUS',
            resource: 'Order',
            resourceId: sOrder.id,
            storeId: sOrder.storeId,
            beforeState: { status: fromStatus },
            afterState: { status: newStatus },
            changedFields: ['status'],
            metadata: {
              orderId: sOrder.orderId,
              orderCode: sOrder.order?.code,
              title,
              ...enrichedMetadata,
            },
          },
        });
      } catch (auditErr) {
        // Safe fallback if audit table differs
      }

      if (newStatus === SellerOrderStatus.COMPLETED) {
        await this.completion.completeIfReady(tx, sOrder.orderId);
      }

      await tx.outboxEvent.create({
        data: {
          eventId: randomBytes(16).toString("hex"),
          type:
            newStatus === SellerOrderStatus.CONFIRMED
              ? ORDER_EVENTS.SELLER_CONFIRMED
              : newStatus === SellerOrderStatus.PREPARING
                ? ORDER_EVENTS.SELLER_PREPARING
                : newStatus === SellerOrderStatus.SHIPPED
                  ? ORDER_EVENTS.SELLER_SHIPPED
                  : newStatus === SellerOrderStatus.COMPLETED
                    ? ORDER_EVENTS.COMPLETED
                    : "SELLER_ORDER_STATUS_CHANGED",
          aggregateId: sOrder.orderId,
          payload: {
            orderId: sOrder.orderId,
            orderCode: sOrder.order.code,
            userId: sOrder.order.userId,
            sellerOrderId: sOrder.id,
            ownerUserId: sOrder.ownerUserId,
            storeId: sOrder.storeId,
            from: fromStatus,
            to: newStatus,
          },
          status: "PENDING",
        },
      });

      return updated;
    });
  }

  private async assertSeller(order: any, actor: BookActor): Promise<void> {
    if (!order) throwNotFound(ErrorCode.SELLER_ORDER_NOT_FOUND);
    if (actor.role === "PLATFORM_ADMIN") return;
    if (order.ownerUserId === actor.sub) return;

    const scope = await getSellerScope(actor);
    const hasAccess =
      scope.ownerUserIds.includes(order.ownerUserId) ||
      scope.storeIds.includes(order.storeId) ||
      scope.businessIds.includes(order.storeId);

    if (!hasAccess) {
      throwForbidden(ErrorCode.AUTHZ_NOT_OWNER);
    }
  }

  private pagination(page: number, limit: number, total: number) {
    return { page, limit, total, totalPages: Math.ceil(total / limit) };
  }

  private readonly storeNameCache = new Map<string, { name: string; expiry: number }>();

  private async resolveStoreName(storeId: string): Promise<string> {
    if (!storeId || storeId === 'huki-official' || storeId === 'default-store') {
      return 'Gian Hàng HUKI';
    }

    const cached = this.storeNameCache.get(storeId);
    if (cached && cached.expiry > Date.now()) {
      return cached.name;
    }

    const businessPort = process.env.BUSINESS_SERVICE_PORT || 3002;
    const businessBaseUrl = process.env.BUSINESS_SERVICE_URL || `http://localhost:${businessPort}`;

    try {
      // 1. Try store by ID
      const resStore = await fetch(`${businessBaseUrl}/api/v1/stores/${storeId}`);
      if (resStore.ok) {
        const json = await resStore.json() as any;
        const data = json.data || json;
        if (data?.name) {
          this.storeNameCache.set(storeId, { name: data.name, expiry: Date.now() + 60000 });
          return data.name;
        }
      }
    } catch {
      // Ignore
    }

    try {
      // 2. Try business by ID
      const resBiz = await fetch(`${businessBaseUrl}/api/v1/businesses/${storeId}`);
      if (resBiz.ok) {
        const json = await resBiz.json() as any;
        const data = json.data || json;
        if (data?.stores && data.stores.length > 0 && data.stores[0]?.name) {
          const storeName = data.stores[0].name;
          this.storeNameCache.set(storeId, { name: storeName, expiry: Date.now() + 60000 });
          return storeName;
        }
        if (data?.name) {
          this.storeNameCache.set(storeId, { name: data.name, expiry: Date.now() + 60000 });
          return data.name;
        }
      }
    } catch {
      // Ignore
    }

    return 'Gian Hàng HUKI';
  }

  private async buyerView(order: any) {
    const sellerOrders = await Promise.all(
      (order.sellerOrders || []).map(async (so: any) => {
        const storeName = await this.resolveStoreName(so.storeId);
        return {
          id: so.id,
          orderId: so.orderId,
          code: so.code,
          storeId: so.storeId,
          storeName,
          ownerUserId: so.ownerUserId,
          requiresShipping: so.requiresShipping,
          itemSubtotal: Number(so.itemSubtotal),
          shippingFee: Number(so.shippingFee),
          grandTotal: Number(so.grandTotal),
          status: so.status,
          carrier: so.carrier,
          trackingCode: so.trackingCode,
          confirmedAt: so.confirmedAt,
          shippedAt: so.shippedAt,
          completedAt: so.completedAt,
          deliveredAt:
            so.completedAt ||
            (so.status === 'DELIVERED' || so.status === 'COMPLETED' ? so.updatedAt : null),
          cancelledAt: so.cancelledAt,
          cancelReason: so.cancelReason,
          createdAt: so.createdAt,
          updatedAt: so.updatedAt,
          items: (so.items || []).map((i: any) => ({
            id: i.id,
            bookId: i.bookId,
            bookTitle: i.bookTitle,
            title: i.bookTitle,
            bookCoverUrl: i.bookCoverUrl,
            coverUrl: i.bookCoverUrl,
            coverImage: i.bookCoverUrl,
            bookIsbn: i.bookIsbn,
            format: i.format,
            quantity: i.quantity,
            unitPrice: Number(i.unitPrice),
            price: Number(i.unitPrice),
            subtotal: Number(i.subtotal),
            netAmount: i.netAmount == null ? null : Number(i.netAmount),
            physicalAmount: i.physicalAmount == null ? null : Number(i.physicalAmount),
            digitalAmount: i.digitalAmount == null ? null : Number(i.digitalAmount),
            cancelledAt: i.cancelledAt,
            cancelReason: i.cancelReason,
          })),
        };
      })
    );

    const succeededPayment = Array.isArray(order.payments)
      ? order.payments.find((p: any) => p.paidAt || p.updatedAt || p.createdAt) || order.payments[0]
      : null;
    const digitalCompletedAt = sellerOrders.find(
      (so: any) => !so.requiresShipping && so.completedAt,
    )?.completedAt;
    const paidAt =
      order.paidAt ||
      succeededPayment?.paidAt ||
      succeededPayment?.updatedAt ||
      succeededPayment?.createdAt ||
      digitalCompletedAt ||
      null;

    return {
      id: order.id,
      code: order.code,
      userId: order.userId,
      itemSubtotal: Number(order.itemSubtotal),
      shippingTotal: Number(order.shippingTotal),
      shippingFee: Number(order.shippingTotal),
      discountTotal: Number(order.discountTotal),
      discountAmount: Number(order.discountTotal),
      grandTotal: Number(order.grandTotal),
      paymentMethod: order.paymentMethod,
      paymentProvider: order.paymentProvider,
      paymentStatus: order.paymentStatus,
      paidAt,
      status: order.status,
      shippingAddress: order.shippingAddress,
      note: order.note,
      cancelledAt: order.cancelledAt,
      cancelReason: order.cancelReason,
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
      refunds: (order.refunds || []).map((refund: any) => ({
        ...refund,
        amount: Number(refund.amount),
      })),
      sellerOrders,
    };
  }

  private async getBuyerProfilesMap(
    userIds: string[],
  ): Promise<Map<string, { id: string; fullName?: string | null; phone?: string | null; email?: string | null }>> {
    const map = new Map<
      string,
      { id: string; fullName?: string | null; phone?: string | null; email?: string | null }
    >();
    const cleanIds = Array.from(new Set(userIds.filter(Boolean)));
    if (!cleanIds.length) return map;

    const identityBase = (
      process.env.IDENTITY_SERVICE_URL ||
      `http://localhost:${process.env.IDENTITY_SERVICE_PORT || 3001}`
    ).replace(/\/$/, '');
    const internalKey = process.env.INTERNAL_SERVICE_KEY || '';

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 1500);
      const res = await fetch(`${identityBase}/api/v1/internal/users/profiles`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-internal-service-key': internalKey,
        },
        body: JSON.stringify({ userIds: cleanIds }),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);
      if (res.ok) {
        const json: any = await res.json();
        const list = Array.isArray(json?.data) ? json.data : Array.isArray(json) ? json : [];
        for (const u of list) {
          if (u?.id) {
            map.set(u.id, {
              id: u.id,
              fullName: u.fullName ?? null,
              phone: u.phone ?? null,
              email: u.email ?? null,
            });
          }
        }
      }
    } catch {
      // Graceful fallback if identity-service is unreachable
    }
    return map;
  }

  private sellerView(
    sellerOrder: any,
    buyerProfile?: { id: string; fullName?: string | null; phone?: string | null; email?: string | null } | null,
  ) {
    return {
      id: sellerOrder.id,
      orderId: sellerOrder.orderId,
      code: sellerOrder.code,
      storeId: sellerOrder.storeId,
      ownerUserId: sellerOrder.ownerUserId,
      requiresShipping: sellerOrder.requiresShipping,
      itemSubtotal: Number(sellerOrder.itemSubtotal),
      shippingFee: Number(sellerOrder.shippingFee),
      grandTotal: Number(sellerOrder.grandTotal),
      status: sellerOrder.status,
      carrier: sellerOrder.carrier,
      trackingCode: sellerOrder.trackingCode,
      confirmedAt: sellerOrder.confirmedAt,
      dispatchDeadline:
        sellerOrder.confirmedAt && sellerOrder.requiresShipping
          ? new Date(
            new Date(sellerOrder.confirmedAt).getTime() +
            policyConfig.merchantDispatchDeadlineHours * 3600 * 1000,
          )
          : null,
      shippedAt: sellerOrder.shippedAt,
      completedAt: sellerOrder.completedAt,
      cancelledAt: sellerOrder.cancelledAt,
      cancelReason: sellerOrder.cancelReason,
      createdAt: sellerOrder.createdAt,
      updatedAt: sellerOrder.updatedAt,
      buyerName: buyerProfile?.fullName ?? null,
      buyerPhone: buyerProfile?.phone ?? null,
      buyerEmail: buyerProfile?.email ?? null,
      isReplacementOrder: Boolean(
        sellerOrder.order?.code?.startsWith('ORD-RPL-') ||
          sellerOrder.items?.some((it: any) => String(it.bookTitle || '').startsWith('[ĐỔI HÀNG 0Đ]')),
      ),
      items: sellerOrder.items,
      order: sellerOrder.order
        ? {
          id: sellerOrder.order.id,
          code: sellerOrder.order.code,
          status: sellerOrder.order.status,
          paymentMethod: sellerOrder.order.paymentMethod,
          paymentStatus: sellerOrder.order.paymentStatus,
          shippingAddress: sellerOrder.order.shippingAddress,
          note: sellerOrder.order.note,
          createdAt: sellerOrder.order.createdAt,
          buyer: buyerProfile
            ? {
              id: buyerProfile.id,
              fullName: buyerProfile.fullName ?? null,
              phone: buyerProfile.phone ?? null,
              email: buyerProfile.email ?? null,
            }
            : null,
        }
        : null,
    };
  }

  /**
   * Buyer creates a dispute / complaint (Task 62 / POL-12)
   */
  async createDispute(userId: string, orderId: string, dto: CreateDisputeDto) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, userId },
      include: {
        sellerOrders: {
          include: { items: true },
        },
      },
    });

    if (!order) throwNotFound(ErrorCode.ORDER_NOT_FOUND);

    // Validate eligible status for dispute: cannot dispute CANCELLED or unpaid orders
    if (
      order.status === OrderStatus.CANCELLED ||
      order.status === OrderStatus.PENDING_PAYMENT
    ) {
      throwConflict(
        ErrorCode.ORDER_CANNOT_CANCEL,
        "Không thể mở khiếu nại đối với đơn hàng đã hủy hoặc chưa thanh toán",
      );
    }

    let targetSellerOrder: (typeof order.sellerOrders)[number] | null = null;
    if (dto.sellerOrderId) {
      targetSellerOrder =
        order.sellerOrders.find((so) => so.id === dto.sellerOrderId) || null;
      if (!targetSellerOrder) {
        throwNotFound(ErrorCode.SELLER_ORDER_NOT_FOUND);
      }
    }

    const disputeId = randomBytes(16).toString("hex");
    const disputedAmount = targetSellerOrder
      ? Number(targetSellerOrder.grandTotal)
      : Number(order.grandTotal);
    const split = this.escrow.calculateEscrowSplit(disputedAmount);

    return this.prisma.$transaction(async (tx) => {
      // 1. Record dispute entry in OrderStatusHistory
      await tx.orderStatusHistory.create({
        data: {
          orderId,
          sellerOrderId: dto.sellerOrderId || null,
          fromStatus: targetSellerOrder
            ? targetSellerOrder.status
            : order.status,
          toStatus: "DISPUTE_OPENED",
          title: "Yêu cầu mở khiếu nại (Dispute Opened)",
          description: dto.description,
          actorType: "USER",
          actorId: userId,
          metadata: {
            disputeId,
            disputeType: dto.type,
            resolution: dto.resolution,
            evidence: dto.evidence || [],
            sellerOrderId: dto.sellerOrderId || null,
            escrowFrozen: true,
            frozenAmount: split.totalAmount,
            sellerPortion: split.sellerNet,
            platformFee: split.platformFee,
          },
        },
      });

      // 2. Record Escrow Frozen in OrderStatusHistory (Task 65 / POL-14 / POL-12)
      await tx.orderStatusHistory.create({
        data: {
          orderId,
          sellerOrderId: dto.sellerOrderId || null,
          fromStatus: "ESCROW_HOLDING",
          toStatus: "ESCROW_FROZEN",
          title: "Đóng băng ký quỹ Escrow (Escrow Frozen)",
          description: `Đóng băng dòng tiền ${split.totalAmount.toLocaleString('vi-VN')}₫ (Gian hàng: ${split.sellerNet.toLocaleString('vi-VN')}₫, Phí sàn: ${split.platformFee.toLocaleString('vi-VN')}₫) do có tranh chấp #${disputeId}`,
          actorType: "SYSTEM",
          metadata: {
            disputeId,
            orderId,
            sellerOrderId: dto.sellerOrderId || null,
            frozenAmount: split.totalAmount,
            sellerPortion: split.sellerNet,
            platformFee: split.platformFee,
            frozenAt: new Date().toISOString(),
          },
        },
      });

      // 3. Emit domain event for downstream arbitration (POL-12)
      await tx.outboxEvent.create({
        data: {
          eventId: randomBytes(16).toString("hex"),
          type: "dispute.created",
          aggregateId: orderId,
          payload: {
            disputeId,
            orderId,
            orderCode: order.code,
            userId,
            sellerOrderId: dto.sellerOrderId || null,
            type: dto.type,
            description: dto.description,
            resolution: dto.resolution,
            evidence: dto.evidence || [],
            createdAt: new Date().toISOString(),
          },
          status: "PENDING",
        },
      });

      // 4. Emit canonical escrow.frozen event (Task 65 / POL-14)
      await tx.outboxEvent.create({
        data: {
          eventId: randomBytes(16).toString("hex"),
          type: "escrow.frozen",
          aggregateId: orderId,
          payload: {
            disputeId,
            orderId,
            orderCode: order.code,
            sellerOrderId: dto.sellerOrderId || null,
            frozenAmount: split.totalAmount,
            sellerPortion: split.sellerNet,
            platformFee: split.platformFee,
            frozenAt: new Date().toISOString(),
          },
          status: "PENDING",
        },
      });

      return {
        id: disputeId,
        orderId,
        sellerOrderId: dto.sellerOrderId || null,
        type: dto.type,
        description: dto.description,
        resolution: dto.resolution,
        evidence: dto.evidence || [],
        status: "DISPUTE_OPENED",
        escrowStatus: "ESCROW_FROZEN",
        frozenAmount: split.totalAmount,
        sellerPortion: split.sellerNet,
        platformFee: split.platformFee,
        createdAt: new Date().toISOString(),
      };
    });
  }

  /**
   * Upload dispute evidence file (Task 63 / POL-12)
   */
  async uploadDisputeEvidence(
    userId: string,
    orderId: string,
    file?: Express.Multer.File,
  ) {
    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new BadRequestException("Tập tin bằng chứng không được để trống");
    }

    const maxSizeBytes = 5 * 1024 * 1024; // 5MB limit
    if (file.size > maxSizeBytes) {
      throw new BadRequestException("Dung lượng tập tin vượt quá giới hạn 5MB");
    }

    const allowedMimeTypes = new Set([
      "image/jpeg",
      "image/png",
      "image/webp",
      "application/pdf",
    ]);

    if (!allowedMimeTypes.has(file.mimetype)) {
      throw new BadRequestException(
        "Định dạng tập tin không hợp lệ. Chỉ chấp nhận JPG, PNG, WEBP, PDF",
      );
    }

    const order = await this.prisma.order.findFirst({
      where: { id: orderId, userId },
    });

    if (!order) {
      throwNotFound(ErrorCode.ORDER_NOT_FOUND);
    }

    if (
      order.status === OrderStatus.CANCELLED ||
      order.status === OrderStatus.PENDING_PAYMENT
    ) {
      throwConflict(
        ErrorCode.ORDER_CANNOT_CANCEL,
        "Không thể tải lên bằng chứng cho đơn hàng đã hủy hoặc chưa thanh toán",
      );
    }

    const rawExt = file.originalname.split(".").pop()?.toLowerCase() || "jpg";
    const safeExt = ["jpg", "jpeg", "png", "webp", "pdf"].includes(rawExt)
      ? rawExt
      : "jpg";
    const key = `disputes/${orderId}/${randomUUID()}.${safeExt}`;

    const publicDomain =
      this.configService.get<string>("storage.r2.publicDomain") ||
      "https://storage.huki.vn";
    const evidenceUrl = `${publicDomain}/${key}`;

    return {
      url: evidenceUrl,
      key,
      filename: file.originalname,
      size: file.size,
      mimeType: file.mimetype,
      uploadedAt: new Date().toISOString(),
    };
  }

  /**
   * Authorize and fetch dispute evidence access (Task 63 Section 10)
   */
  async getDisputeEvidenceAccess(
    actor: BookActor,
    orderId: string,
    evidenceKey: string,
  ) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { sellerOrders: true },
    });

    if (!order) throwNotFound(ErrorCode.ORDER_NOT_FOUND);

    const isBuyer = order.userId === actor.sub;
    const isSeller = order.sellerOrders.some(
      (so) => so.ownerUserId === actor.sub,
    );
    const isAdmin = actor.role === "PLATFORM_ADMIN";

    if (!isBuyer && !isSeller && !isAdmin) {
      throwForbidden(ErrorCode.AUTHZ_NOT_OWNER);
    }

    const publicDomain =
      this.configService.get<string>("storage.r2.publicDomain") ||
      "https://storage.huki.vn";

    return {
      orderId,
      key: evidenceKey,
      accessUrl: `${publicDomain}/${evidenceKey}`,
      authorizedActorId: actor.sub,
      role: actor.role,
    };
  }

  /**
   * List all disputes for Platform Admin (Task 64 / POL-12)
   */
  async adminListDisputes(actor: BookActor, query?: AdminDisputeQueryDto) {
    if (actor.role !== "PLATFORM_ADMIN") {
      throwForbidden(
        ErrorCode.AUTHZ_ROLE_INSUFFICIENT,
        "Chỉ Platform Admin mới có quyền truy cập cổng trọng tài tranh chấp",
      );
    }

    // Find all OrderStatusHistory entries representing disputes
    const histories = await this.prisma.orderStatusHistory.findMany({
      where: {
        OR: [
          { toStatus: { startsWith: "DISPUTE_" } },
          { toStatus: { startsWith: "RULING_" } },
        ],
      },
      orderBy: { createdAt: "desc" },
      include: {
        order: {
          include: {
            sellerOrders: {
              include: { items: true },
            },
          },
        },
      },
    });

    // Group history entries by disputeId
    const disputeMap = new Map<string, any>();

    // 1. Merge disputed return requests from Flow Return v1
    try {
      const disputedReturns = await this.prisma.returnRequest.findMany({
        where: {
          OR: [
            {
              status: {
                in: [
                  ReturnRequestStatus.SELLER_DISPUTED,
                  ReturnRequestStatus.ARBITRATED_BUYER_WINS,
                  ReturnRequestStatus.ARBITRATED_SELLER_WINS,
                ],
              },
            },
            {
              arbitrationRuling: { not: null },
            },
          ],
        },
        orderBy: { createdAt: 'desc' },
      });

      const orderIds = Array.from(new Set(disputedReturns.map((r) => r.orderId)));
      const itemIds = Array.from(new Set(disputedReturns.map((r) => r.orderItemId).filter((id) => /^[0-9a-f-]{36}$/i.test(id || ''))));
      const [orders, orderItems] = await Promise.all([
        this.prisma.order.findMany({ where: { id: { in: orderIds } } }),
        itemIds.length > 0
          ? this.prisma.orderItem.findMany({
            where: { id: { in: itemIds } },
            select: { id: true, format: true },
          })
          : Promise.resolve([]),
      ]);
      const orderMap = new Map(orders.map((o) => [o.id, o]));
      const itemFormatMap = new Map((orderItems as any[]).map((it) => [it.id, it.format]));
      const uniqueDisputeStoreIds = Array.from(new Set(disputedReturns.map((r) => r.storeId).filter(Boolean)));
      const disputeStoreNameMap = new Map<string, string>();
      await Promise.all(
        uniqueDisputeStoreIds.map(async (sid) => {
          disputeStoreNameMap.set(sid, await this.resolveStoreName(sid));
        }),
      );

      for (const r of disputedReturns) {
        const custEv = (r.customerEvidence as any) || {};
        const sellerEv = (r.sellerEvidence as any) || {};
        const order = orderMap.get(r.orderId);

        const images: string[] = [
          ...(Array.isArray(custEv.images) ? custEv.images : []),
          ...(Array.isArray(sellerEv.images) ? sellerEv.images : []),
        ];

        const disputeStatus =
          r.status === ReturnRequestStatus.SELLER_DISPUTED
            ? 'DISPUTE_OPENED'
            : r.arbitrationRuling === 'BUYER_WINS' || r.status === ReturnRequestStatus.ARBITRATED_BUYER_WINS
              ? 'RULING_BUYER_WINS'
              : r.arbitrationRuling === 'SELLER_WINS' || r.status === ReturnRequestStatus.ARBITRATED_SELLER_WINS
                ? 'RULING_SELLER_WINS'
                : r.status;

        const isUuidStr = (val?: string | null) =>
          Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val));
        const resolvedDisputeStoreName =
          r.storeName && !isUuidStr(r.storeName)
            ? r.storeName
            : disputeStoreNameMap.get(r.storeId) || r.storeName || r.storeId;

        disputeMap.set(r.id, {
          id: r.id,
          orderId: r.orderId,
          orderCode: order?.code || 'N/A',
          userId: r.userId,
          customerName: r.customerName,
          storeId: r.storeId,
          storeName: resolvedDisputeStoreName,
          bookTitle: r.bookTitle,
          format:
            custEv.returnScope ||
            custEv.format ||
            itemFormatMap.get(r.orderItemId) ||
            (String(r.bookTitle || '').toLowerCase().includes('ebook') ? 'DIGITAL' : 'PHYSICAL'),
          originalFormat: custEv.originalFormat || itemFormatMap.get(r.orderItemId) || custEv.format || 'PHYSICAL',
          returnScope: custEv.returnScope || custEv.format || itemFormatMap.get(r.orderItemId) || 'PHYSICAL',
          returnGroupId: r.returnGroupId || null,
          amount: Number(r.amount || 0),
          grandTotal: order ? Number(order.grandTotal) : 0,
          paymentMethod: order?.paymentMethod,
          paymentStatus: order?.paymentStatus,
          sellerOrderId: r.sellerOrderId,
          type: r.reason,
          description:
            r.reasonDetail ||
            ((r.reason as string) === 'NOT_AS_DESCRIBED'
              ? 'Hàng không đúng mô tả'
              : (r.reason as string) === 'DAMAGED_TORN' || (r.reason as string) === 'DAMAGED'
                ? 'Hàng bị hỏng rách'
                : 'Khác'),
          resolution: (r.returnType as string) === 'REPLACE' || (r.returnType as string) === 'REPLACEMENT' ? 'REPLACEMENT' : 'REFUND',
          evidence: images,
          customerEvidence: custEv,
          sellerEvidence: sellerEv,
          status: disputeStatus,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
          ruling:
            r.arbitrationRuling ||
            (r.status === ReturnRequestStatus.ARBITRATED_BUYER_WINS
              ? 'BUYER_WINS'
              : r.status === ReturnRequestStatus.ARBITRATED_SELLER_WINS
                ? 'SELLER_WINS'
                : null),
          rulingNotes: r.arbitrationNotes || null,
          refundPercentage: null,
          resolvedAt: r.arbitratedAt || null,
          resolvedBy: r.arbitratedBy || null,
          adminEmail: r.arbitratedBy || null,
          isReturnRequest: true,
          history: [],
        });
      }
    } catch (err) {
      console.warn('Error fetching disputed return requests for adminListDisputes:', err);
    }

    // 2. Merge legacy OrderStatusHistory entries
    for (const h of histories) {
      const meta = (h.metadata as any) || {};
      const disputeId = meta.disputeId || h.id;

      if (!disputeMap.has(disputeId)) {
        disputeMap.set(disputeId, {
          id: disputeId,
          orderId: h.orderId,
          orderCode: h.order?.code || "N/A",
          userId: h.order?.userId || h.actorId,
          grandTotal: h.order ? Number(h.order.grandTotal) : 0,
          paymentMethod: h.order?.paymentMethod,
          paymentStatus: h.order?.paymentStatus,
          sellerOrderId: meta.sellerOrderId || h.sellerOrderId,
          type: meta.disputeType || "OTHER",
          description: h.toStatus === "DISPUTE_OPENED" ? h.description : "",
          resolution: meta.resolution || "REFUND",
          evidence: meta.evidence || [],
          status: h.toStatus,
          createdAt: h.createdAt,
          updatedAt: h.createdAt,
          ruling: meta.ruling || null,
          rulingNotes: meta.ruling ? h.description : null,
          refundPercentage: meta.refundPercentage || null,
          resolvedAt: meta.resolvedAt || null,
          resolvedBy: meta.ruling ? h.actorId : null,
          adminEmail: meta.adminEmail || null,
          history: [],
        });
      }

      const dispute = disputeMap.get(disputeId);
      dispute.history.push({
        id: h.id,
        fromStatus: h.fromStatus,
        toStatus: h.toStatus,
        title: h.title,
        description: h.description,
        actorType: h.actorType,
        actorId: h.actorId,
        metadata: h.metadata,
        createdAt: h.createdAt,
      });

      // If this history entry is the dispute opening, populate initial details
      if (h.toStatus === "DISPUTE_OPENED") {
        dispute.type = meta.disputeType || dispute.type;
        dispute.description = h.description || dispute.description;
        dispute.resolution = meta.resolution || dispute.resolution;
        dispute.evidence = meta.evidence || dispute.evidence;
        dispute.createdAt = h.createdAt;
      }

      // Latest ruling takes precedence for the current dispute state
      if (h.toStatus.startsWith("RULING_") && !dispute.ruling) {
        dispute.ruling = meta.ruling || h.toStatus.replace("RULING_", "");
        dispute.rulingNotes = h.description;
        dispute.refundPercentage = meta.refundPercentage || null;
        dispute.resolvedAt = meta.resolvedAt || h.createdAt;
        dispute.resolvedBy = h.actorId;
        dispute.adminEmail = meta.adminEmail;
      }
    }

    let results = Array.from(disputeMap.values());

    // Apply filtering
    if (query?.status) {
      results = results.filter(
        (d) =>
          d.status.toLowerCase().includes(query.status!.toLowerCase()) ||
          (d.ruling &&
            d.ruling.toLowerCase().includes(query.status!.toLowerCase())),
      );
    }
    if (query?.type) {
      results = results.filter((d) => d.type === query.type);
    }
    if (query?.search) {
      const q = query.search.toLowerCase();
      results = results.filter(
        (d) =>
          d.id.toLowerCase().includes(q) ||
          d.orderCode.toLowerCase().includes(q) ||
          (d.description && d.description.toLowerCase().includes(q)),
      );
    }

    return {
      data: results,
      total: results.length,
    };
  }

  /**
   * Get dispute detail for Platform Admin (Task 64 / POL-12)
   */
  async adminGetDisputeDetail(actor: BookActor, disputeId: string) {
    if (actor.role !== "PLATFORM_ADMIN") {
      throwForbidden(
        ErrorCode.AUTHZ_ROLE_INSUFFICIENT,
        "Chỉ Platform Admin mới có quyền truy cập cổng trọng tài tranh chấp",
      );
    }

    // Check if disputeId is a ReturnRequest record
    const returnReq = await this.prisma.returnRequest.findUnique({
      where: { id: disputeId },
    });

    if (returnReq) {
      const order = await this.prisma.order.findUnique({
        where: { id: returnReq.orderId },
        include: {
          sellerOrders: {
            include: {
              items: {
                include: { book: true },
              },
            },
          },
        },
      });

      const custEv = (returnReq.customerEvidence as any) || {};
      const sellerEv = (returnReq.sellerEvidence as any) || {};
      const targetSellerOrder = order?.sellerOrders.find((so) => so.id === returnReq.sellerOrderId);

      const custImages = Array.isArray(custEv.images) ? custEv.images : [];
      const sellerImages = Array.isArray(sellerEv.images) ? sellerEv.images : [];
      const allEvidence = [...custImages, ...sellerImages];

      const currentStatus =
        returnReq.status === ReturnRequestStatus.SELLER_DISPUTED
          ? 'DISPUTE_OPENED'
          : returnReq.arbitrationRuling === 'BUYER_WINS' || returnReq.status === ReturnRequestStatus.ARBITRATED_BUYER_WINS
            ? 'RULING_BUYER_WINS'
            : returnReq.arbitrationRuling === 'SELLER_WINS' || returnReq.status === ReturnRequestStatus.ARBITRATED_SELLER_WINS
              ? 'RULING_SELLER_WINS'
              : returnReq.status;

      const isFinalized =
        Boolean(returnReq.arbitrationRuling) ||
        returnReq.status === ReturnRequestStatus.ARBITRATED_BUYER_WINS ||
        returnReq.status === ReturnRequestStatus.ARBITRATED_SELLER_WINS ||
        returnReq.status === ReturnRequestStatus.REFUNDED;

      const isUuidVal = (val?: string | null) =>
        Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val));
      const resolvedDetailStoreName =
        returnReq.storeName && !isUuidVal(returnReq.storeName)
          ? returnReq.storeName
          : await this.resolveStoreName(returnReq.storeId);

      return {
        disputeId: returnReq.id,
        orderId: returnReq.orderId,
        orderCode: order?.code || 'N/A',
        buyerId: returnReq.userId,
        customerName: returnReq.customerName,
        orderGrandTotal: order ? Number(order.grandTotal) : 0,
        orderPaymentMethod: order?.paymentMethod,
        orderPaymentStatus: order?.paymentStatus,
        orderStatus: order?.status,
        shippingAddress: order?.shippingAddress,
        sellerOrderId: returnReq.sellerOrderId,
        storeId: returnReq.storeId,
        storeName: resolvedDetailStoreName,
        bookTitle: returnReq.bookTitle,
        bookCoverUrl: returnReq.bookCoverUrl,
        format:
          custEv.returnScope ||
          custEv.format ||
          targetSellerOrder?.items.find((it) => it.id === returnReq.orderItemId)?.format ||
          (String(returnReq.bookTitle || '').toLowerCase().includes('ebook') ? 'DIGITAL' : 'PHYSICAL'),
        originalFormat: custEv.originalFormat ||
          targetSellerOrder?.items.find((it) => it.id === returnReq.orderItemId)?.format ||
          custEv.format ||
          'PHYSICAL',
        returnScope: custEv.returnScope || custEv.format || 'PHYSICAL',
        returnGroupId: returnReq.returnGroupId || null,
        amount: Number(returnReq.amount || 0),
        targetSellerOrder: targetSellerOrder
          ? {
            id: targetSellerOrder.id,
            code: targetSellerOrder.code,
            storeId: targetSellerOrder.storeId,
            ownerUserId: targetSellerOrder.ownerUserId,
            grandTotal: Number(targetSellerOrder.grandTotal),
            status: targetSellerOrder.status,
            carrier: targetSellerOrder.carrier,
            trackingCode: targetSellerOrder.trackingCode,
            items: targetSellerOrder.items.map((it) => ({
              id: it.id,
              bookId: it.bookId,
              bookTitle: it.bookTitle,
              bookCoverUrl: it.bookCoverUrl,
              quantity: it.quantity,
              unitPrice: Number(it.unitPrice),
              subtotal: Number(it.subtotal),
              format: it.format,
            })),
          }
          : null,
        type: returnReq.reason,
        description:
          returnReq.reasonDetail ||
          ((returnReq.reason as string) === 'NOT_AS_DESCRIBED'
            ? 'Hàng không đúng mô tả'
            : (returnReq.reason as string) === 'DAMAGED_TORN' || (returnReq.reason as string) === 'DAMAGED'
              ? 'Hàng bị hỏng rách'
              : 'Khác'),
        resolution: (returnReq.returnType as string) === 'REPLACE' || (returnReq.returnType as string) === 'REPLACEMENT' ? 'REPLACEMENT' : 'REFUND',
        evidence: allEvidence,
        customerEvidence: custEv,
        sellerEvidence: sellerEv,
        currentStatus,
        isFinalized,
        ruling:
          returnReq.arbitrationRuling ||
          (returnReq.status === ReturnRequestStatus.ARBITRATED_BUYER_WINS
            ? 'BUYER_WINS'
            : returnReq.status === ReturnRequestStatus.ARBITRATED_SELLER_WINS
              ? 'SELLER_WINS'
              : null),
        rulingNotes: returnReq.arbitrationNotes || null,
        refundPercentage: null,
        resolvedAt: returnReq.arbitratedAt ? returnReq.arbitratedAt.toISOString() : null,
        resolvedBy: returnReq.arbitratedBy || null,
        adminEmail: returnReq.arbitratedBy || null,
        isReturnRequest: true,
        timeline: [
          {
            id: returnReq.id + '-1',
            toStatus: 'RETURN_REQUESTED',
            title: 'Khách hàng gửi yêu cầu đổi trả',
            description: returnReq.reasonDetail || returnReq.reason,
            actorType: 'BUYER',
            createdAt: returnReq.createdAt.toISOString(),
          },
          ...(returnReq.sellerEvidence
            ? [
              {
                id: returnReq.id + '-2',
                toStatus: 'SELLER_DISPUTED',
                title: 'Cửa hàng gửi phản biện và từ chối đổi trả',
                description: (sellerEv.note as string) || 'Cửa hàng không đồng ý yêu cầu đổi trả',
                actorType: 'SELLER',
                createdAt: returnReq.updatedAt.toISOString(),
              },
            ]
            : []),
          ...(returnReq.arbitratedAt
            ? [
              {
                id: returnReq.id + '-3',
                toStatus: returnReq.status,
                title: `Admin ra phán quyết: ${returnReq.arbitrationRuling === 'BUYER_WINS' ? 'Người mua thắng' : 'Người bán thắng'}`,
                description: returnReq.arbitrationNotes || '',
                actorType: 'ADMIN',
                createdAt: returnReq.arbitratedAt.toISOString(),
              },
            ]
            : []),
        ],
      };
    }

    const histories = await this.prisma.orderStatusHistory.findMany({
      where: {
        OR: [
          { toStatus: { startsWith: "DISPUTE_" } },
          { toStatus: { startsWith: "RULING_" } },
        ],
      },
      orderBy: { createdAt: "asc" },
      include: {
        order: {
          include: {
            sellerOrders: {
              include: {
                items: {
                  include: { book: true },
                },
              },
            },
          },
        },
      },
    });

    const matchingHistories = histories.filter((h) => {
      const meta = (h.metadata as any) || {};
      return meta.disputeId === disputeId || h.id === disputeId;
    });

    if (matchingHistories.length === 0) {
      throwNotFound(ErrorCode.ORDER_NOT_FOUND, "Không tìm thấy hồ sơ tranh chấp này");
    }

    const openingHistory =
      matchingHistories.find((h) => h.toStatus === "DISPUTE_OPENED") ||
      matchingHistories[0];
    const rulingHistory = [...matchingHistories]
      .reverse()
      .find((h) => h.toStatus.startsWith("RULING_"));

    const meta = (openingHistory.metadata as any) || {};
    const rulingMeta = rulingHistory
      ? ((rulingHistory.metadata as any) || {})
      : null;

    const order = openingHistory.order;
    const targetSellerOrder = order?.sellerOrders.find(
      (so) => so.id === (meta.sellerOrderId || openingHistory.sellerOrderId),
    );

    const publicDomain =
      this.configService.get<string>("storage.r2.publicDomain") ||
      "https://storage.huki.vn";

    const rawEvidence: string[] = meta.evidence || [];
    const evidenceGallery = rawEvidence.map((item) => {
      if (item.startsWith("http")) return item;
      return `${publicDomain}/${item}`;
    });

    return {
      disputeId,
      orderId: openingHistory.orderId,
      orderCode: order?.code || "N/A",
      buyerId: order?.userId,
      orderGrandTotal: order ? Number(order.grandTotal) : 0,
      orderPaymentMethod: order?.paymentMethod,
      orderPaymentStatus: order?.paymentStatus,
      orderStatus: order?.status,
      shippingAddress: order?.shippingAddress,
      sellerOrderId: meta.sellerOrderId || openingHistory.sellerOrderId || null,
      targetSellerOrder: targetSellerOrder
        ? {
          id: targetSellerOrder.id,
          code: targetSellerOrder.code,
          storeId: targetSellerOrder.storeId,
          ownerUserId: targetSellerOrder.ownerUserId,
          grandTotal: Number(targetSellerOrder.grandTotal),
          status: targetSellerOrder.status,
          carrier: targetSellerOrder.carrier,
          trackingCode: targetSellerOrder.trackingCode,
          items: targetSellerOrder.items.map((it) => ({
            id: it.id,
            bookId: it.bookId,
            bookTitle: it.bookTitle,
            bookCoverUrl: it.bookCoverUrl,
            quantity: it.quantity,
            unitPrice: Number(it.unitPrice),
            subtotal: Number(it.subtotal),
            format: it.format,
          })),
        }
        : null,
      type: meta.disputeType || "OTHER",
      description: openingHistory.description || "",
      resolution: meta.resolution || "REFUND",
      evidence: evidenceGallery,
      currentStatus: rulingHistory
        ? rulingHistory.toStatus
        : openingHistory.toStatus,
      isFinalized:
        !!rulingHistory &&
        rulingHistory.toStatus !== "RULING_REQUEST_MORE_INFO",
      ruling: rulingMeta?.ruling || null,
      rulingNotes: rulingHistory ? rulingHistory.description : null,
      refundPercentage: rulingMeta?.refundPercentage || null,
      resolvedAt: rulingMeta?.resolvedAt || null,
      resolvedBy: rulingHistory ? rulingHistory.actorId : null,
      adminEmail: rulingMeta?.adminEmail || null,
      timeline: matchingHistories.map((h) => ({
        id: h.id,
        fromStatus: h.fromStatus,
        toStatus: h.toStatus,
        title: h.title,
        description: h.description,
        actorType: h.actorType,
        actorId: h.actorId,
        metadata: h.metadata,
        createdAt: h.createdAt,
      })),
    };
  }

  /**
   * Execute Platform Admin Arbitration Ruling (Task 64 / POL-12)
   */
  async adminArbitrateDispute(
    actor: BookActor,
    disputeId: string,
    dto: ArbitrateDisputeDto,
  ) {
    if (actor.role !== "PLATFORM_ADMIN") {
      throwForbidden(
        ErrorCode.AUTHZ_ROLE_INSUFFICIENT,
        "Chỉ Platform Admin mới có thẩm quyền ra phán quyết trọng tài",
      );
    }

    // Check if disputeId is a ReturnRequest record
    const returnReq = await this.prisma.returnRequest.findUnique({
      where: { id: disputeId },
    });

    if (returnReq) {
      const rulingType =
        dto.ruling === ArbitrationRuling.BUYER_WINS || (dto.ruling as any) === 'BUYER_WINS'
          ? 'BUYER_WINS'
          : 'SELLER_WINS';

      return this.adminArbitrateReturnRequest(actor, disputeId, {
        ruling: rulingType,
        notes: dto.notes,
      });
    }

    if (dto.ruling === ArbitrationRuling.PARTIAL_SETTLEMENT) {
      if (
        dto.refundPercentage === undefined ||
        dto.refundPercentage <= 0 ||
        dto.refundPercentage >= 100
      ) {
        throw new BadRequestException(
          "Phán quyết hoàn tiền một phần yêu cầu tỷ lệ hoàn tiền hợp lệ từ 1% đến 99%",
        );
      }
    }

    const histories = await this.prisma.orderStatusHistory.findMany({
      where: {
        OR: [
          { toStatus: { startsWith: "DISPUTE_" } },
          { toStatus: { startsWith: "RULING_" } },
        ],
      },
      include: {
        order: {
          include: { sellerOrders: true },
        },
      },
    });

    const matchingHistories = histories.filter((h) => {
      const meta = (h.metadata as any) || {};
      return meta.disputeId === disputeId || h.id === disputeId;
    });

    if (matchingHistories.length === 0) {
      throwNotFound(ErrorCode.ORDER_NOT_FOUND, "Không tìm thấy hồ sơ tranh chấp này");
    }

    // Check if already in a terminal ruling state
    const terminalRulings = new Set([
      "RULING_BUYER_WINS",
      "RULING_SELLER_WINS",
      "RULING_PARTIAL_SETTLEMENT",
      "RULING_CARRIER_AT_FAULT",
    ]);

    const isAlreadyTerminal = matchingHistories.some((h) =>
      terminalRulings.has(h.toStatus),
    );

    if (isAlreadyTerminal) {
      throwConflict(
        ErrorCode.ORDER_CANNOT_CANCEL,
        "Tranh chấp đã có phán quyết trọng tài cuối cùng và không thể phân xử lại",
      );
    }

    const openingHistory =
      matchingHistories.find((h) => h.toStatus === "DISPUTE_OPENED") ||
      matchingHistories[0];
    const order = openingHistory.order;
    const meta = (openingHistory.metadata as any) || {};

    const targetSellerOrderId =
      dto.targetSellerOrderId ||
      meta.sellerOrderId ||
      openingHistory.sellerOrderId ||
      null;

    const targetSellerOrder = order?.sellerOrders.find(
      (so) => so.id === targetSellerOrderId,
    );
    const targetAmount = targetSellerOrder
      ? Number(targetSellerOrder.grandTotal)
      : order
        ? Number(order.grandTotal)
        : 0;
    const split = this.escrow.calculateEscrowSplit(targetAmount);

    let routing = "SETTLE_SELLER";
    let refundAmount = 0;
    let sellerSettlement = split.sellerNet;

    if (dto.ruling === "BUYER_WINS") {
      routing = "REFUND_BUYER";
      refundAmount = split.totalAmount;
      sellerSettlement = 0;
    } else if (dto.ruling === "SELLER_WINS") {
      routing = "SETTLE_SELLER";
      refundAmount = 0;
      sellerSettlement = split.sellerNet;
    } else if (dto.ruling === "PARTIAL_SETTLEMENT") {
      routing = "PARTIAL_SPLIT";
      refundAmount = Math.round((split.totalAmount * (dto.refundPercentage || 50)) / 100);
      sellerSettlement = Math.max(0, Math.round((split.totalAmount - refundAmount) * 0.85));
    } else if (dto.ruling === "CARRIER_AT_FAULT") {
      routing = "CARRIER_INSURANCE";
      refundAmount = 0;
      sellerSettlement = split.sellerNet;
    }

    const rulingStatus = `RULING_${dto.ruling}`;
    const rulingTitle = `Phán quyết trọng tài: ${dto.ruling}`;
    const resolvedAt = new Date().toISOString();

    return this.prisma.$transaction(async (tx) => {
      // 1. Record immutable audit in OrderStatusHistory
      await tx.orderStatusHistory.create({
        data: {
          orderId: openingHistory.orderId,
          sellerOrderId: targetSellerOrderId,
          fromStatus: openingHistory.toStatus,
          toStatus: rulingStatus,
          title: rulingTitle,
          description: dto.notes,
          actorType: "ADMIN",
          actorId: actor.sub,
          metadata: {
            disputeId,
            ruling: dto.ruling,
            notes: dto.notes,
            refundPercentage: dto.refundPercentage || null,
            adminEmail: actor.email,
            resolvedAt,
          },
        },
      });

      // 2. Record Escrow Unfrozen in OrderStatusHistory (Task 65 / POL-14 / POL-12)
      await tx.orderStatusHistory.create({
        data: {
          orderId: openingHistory.orderId,
          sellerOrderId: targetSellerOrderId,
          fromStatus: "ESCROW_FROZEN",
          toStatus: "ESCROW_UNFROZEN",
          title: `Mở khóa ký quỹ — ${rulingTitle}`,
          description: `Giải phóng ký quỹ: Điều hướng ${routing} (Hoàn khách: ${refundAmount.toLocaleString('vi-VN')}₫, Giải ngân Shop: ${sellerSettlement.toLocaleString('vi-VN')}₫)`,
          actorType: "ADMIN",
          actorId: actor.sub,
          metadata: {
            disputeId,
            ruling: dto.ruling,
            routing,
            refundAmount,
            sellerSettlement,
            platformFee: split.platformFee,
            resolvedAt,
          },
        },
      });

      // 3. Emit canonical domain event for dispute resolution (POL-12)
      await tx.outboxEvent.create({
        data: {
          eventId: randomBytes(16).toString("hex"),
          type: "dispute.resolved",
          aggregateId: openingHistory.orderId,
          payload: {
            disputeId,
            orderId: openingHistory.orderId,
            orderCode: order?.code,
            sellerOrderId: targetSellerOrderId,
            ruling: dto.ruling,
            notes: dto.notes,
            refundPercentage: dto.refundPercentage || null,
            resolvedBy: actor.sub,
            adminEmail: actor.email,
            resolvedAt,
          },
          status: "PENDING",
        },
      });

      // 4. Emit canonical escrow.unfrozen event (Task 65 / POL-14)
      await tx.outboxEvent.create({
        data: {
          eventId: randomBytes(16).toString("hex"),
          type: "escrow.unfrozen",
          aggregateId: openingHistory.orderId,
          payload: {
            disputeId,
            orderId: openingHistory.orderId,
            sellerOrderId: targetSellerOrderId,
            ruling: dto.ruling,
            routing,
            refundAmount,
            sellerSettlement,
            platformFee: split.platformFee,
            resolvedBy: actor.sub,
            resolvedAt,
          },
          status: "PENDING",
        },
      });

      return {
        disputeId,
        orderId: openingHistory.orderId,
        ruling: dto.ruling,
        status: rulingStatus,
        escrowStatus: "ESCROW_UNFROZEN",
        routing,
        refundAmount,
        sellerSettlement,
        notes: dto.notes,
        refundPercentage: dto.refundPercentage || null,
        resolvedBy: actor.sub,
        resolvedAt,
        message: "Phán quyết trọng tài đã được ban hành và ký quỹ Escrow được điều hướng thành công",
      };
    });
  }

  /**
   * Get runtime Escrow status for an Order or Sub-Order (Task 65 / POL-14)
   */
  async getEscrowStatus(
    actor: BookActor,
    orderId: string,
    sellerOrderId?: string,
  ) {
    return this.escrow.getEscrowStatus(actor, orderId, sellerOrderId);
  }

  /**
   * List all currently frozen escrows for Platform Admin audit (Task 65 / POL-14)
   */
  async listFrozenEscrows(actor: BookActor) {
    return this.escrow.listFrozenEscrows(actor);
  }

  /**
   * Resolves authoritative Wallet/Ledger settlement IDs and succeeded Payment timestamps
   * shared between Admin Escrow and Seller Escrow views (BUG-045 SSOT).
   */
  private async resolveEscrowSSOTContext(orders: Array<{ id: string; sellerOrders: Array<{ id: string }> }>) {
    const orderIds = orders.map((o) => o.id);
    const sellerOrderIds = orders.flatMap((o) => o.sellerOrders.map((so) => so.id));
    const settledSellerOrderIds = new Set<string>();
    const paidAtMap = new Map<string, Date>();

    if (sellerOrderIds.length > 0) {
      try {
        const ledgerRows = await (this.prisma as any).ledgerTransaction?.findMany?.({
          where: {
            referenceType: 'ESCROW_SETTLEMENT',
            referenceId: { in: sellerOrderIds },
          },
          select: { referenceId: true },
        });
        if (Array.isArray(ledgerRows)) {
          for (const row of ledgerRows) {
            if (row?.referenceId) settledSellerOrderIds.add(row.referenceId);
          }
        }
      } catch (err: any) {
        this.logger.warn(`Failed to query ledgerTransaction SSOT: ${err?.message}`);
      }

      try {
        const walletRows = await (this.prisma as any).walletTransaction?.findMany?.({
          where: {
            referenceType: 'SETTLEMENT',
            referenceId: { in: sellerOrderIds },
          },
          select: { referenceId: true },
        });
        if (Array.isArray(walletRows)) {
          for (const row of walletRows) {
            if (row?.referenceId) settledSellerOrderIds.add(row.referenceId);
          }
        }
      } catch (err: any) {
        this.logger.warn(`Failed to query walletTransaction SSOT: ${err?.message}`);
      }
    }

    if (orderIds.length > 0) {
      try {
        const payments = await (this.prisma as any).payment?.findMany?.({
          where: {
            orderId: { in: orderIds },
            status: 'SUCCEEDED',
          },
          orderBy: { paidAt: 'desc' },
          select: { orderId: true, paidAt: true, updatedAt: true, createdAt: true },
        });
        if (Array.isArray(payments)) {
          for (const p of payments) {
            if (p?.orderId && !paidAtMap.has(p.orderId)) {
              const ts = p.paidAt || p.updatedAt || p.createdAt;
              if (ts) paidAtMap.set(p.orderId, ts);
            }
          }
        }
      } catch (err: any) {
        this.logger.warn(`Failed to query payment SSOT: ${err?.message}`);
      }
    }

    return { settledSellerOrderIds, paidAtMap };
  }

  /**
   * List all items currently in platform escrow holding account (Task fix_checkout_v1)
   */
  async adminGetEscrowOverview(actor?: BookActor) {
    const allItems = await this.adminListEscrowItems(actor, { allTime: true });
    const latestOrderIds = new Set<string>();
    for (const item of allItems) {
      if (latestOrderIds.size === 100) break;
      latestOrderIds.add(item.orderId);
    }

    const stats = {
      actualEscrowHolding: 0,
      actualEscrowCount: 0,
      codPendingRemittance: 0,
      codPendingCount: 0,
      totalReleased: 0,
      releasedCount: 0,
      totalFrozen: 0,
      frozenCount: 0,
      totalRefunded: 0,
      refundedCount: 0,
      totalCount: allItems.length,
    };

    for (const item of allItems) {
      const itemAmount = Number(
        item.effectiveSubtotal !== undefined ? item.effectiveSubtotal : item.subtotal,
      ) || 0;
      const isCodUnremitted =
        item.paymentMethod === 'COD' &&
        !item.remittanceInfo?.isRemitted &&
        !item.isCodRemitted;
      const isUnpaidOnlineOrder =
        item.paymentMethod !== 'COD' &&
        item.paymentStatus !== PaymentStatus.SUCCEEDED &&
        item.paymentStatus !== PaymentStatus.PARTIAL_REFUND;
      const netTransferred =
        item.sellerNet !== undefined && !isNaN(Number(item.sellerNet))
          ? Number(item.sellerNet)
          : Math.max(
              0,
              itemAmount -
                (item.platformFee || Math.round(itemAmount * 0.05)) -
                Number(item.affiliateCommission || 0),
            );

      if (item.escrowStatus === 'RELEASED') {
        stats.totalReleased += netTransferred;
        stats.releasedCount += 1;
      } else if (item.escrowStatus === 'REFUNDED' || item.refundStatus === 'SUCCEEDED') {
        stats.totalRefunded += Number(item.refundAmount ?? item.returnAmount ?? itemAmount);
        stats.refundedCount += 1;
      } else if (
        item.escrowStatus === 'CANCELLED' ||
        Boolean(item.cancelledAt) ||
        item.orderStatus === 'CANCELLED'
      ) {
        continue;
      } else if (item.escrowStatus === 'FROZEN') {
        stats.totalFrozen += itemAmount;
        stats.frozenCount += 1;
      } else if (isCodUnremitted) {
        stats.codPendingRemittance += itemAmount;
        stats.codPendingCount += 1;
      } else if (isUnpaidOnlineOrder) {
        continue;
      } else {
        stats.actualEscrowHolding += itemAmount;
        stats.actualEscrowCount += 1;
      }
    }

    return {
      items: allItems.filter((item) => latestOrderIds.has(item.orderId)),
      stats,
    };
  }

  async adminListEscrowItems(
    actor?: BookActor,
    query?: { status?: string; search?: string; allTime?: boolean },
  ) {
    if (actor && actor.role !== 'PLATFORM_ADMIN' && actor.role !== 'ADMIN') {
      throwForbidden(
        ErrorCode.AUTHZ_ROLE_INSUFFICIENT,
        'Chỉ Ban Quản Trị Sàn mới có quyền truy cập tài khoản trung gian',
      );
    }

    const orders = await this.prisma.order.findMany({
      include: {
        sellerOrders: {
          include: {
            items: true,
          },
        },
        refunds: {
          select: { orderItemId: true, amount: true, status: true },
        },
      },
      orderBy: { createdAt: 'desc' },
      ...(query?.allTime ? {} : { take: 100 }),
    });

    const histories = await this.prisma.orderStatusHistory.findMany({
      where: {
        orderId: { in: orders.map((o) => o.id) },
      },
      orderBy: { createdAt: 'desc' },
    });

    const globalRemittances = await this.prisma.orderStatusHistory.findMany({
      where: {
        actorType: 'SHIPPER_COD_REMITTANCE',
      },
      orderBy: { createdAt: 'desc' },
    });

    const orderIds = orders.map((o) => o.id);
    const { settledSellerOrderIds, paidAtMap } = await this.resolveEscrowSSOTContext(orders);
    const returnRequests = await this.prisma.returnRequest.findMany({
      where: {
        orderId: { in: orderIds },
      },
      orderBy: { createdAt: 'desc' },
    });
    const returnMap = new Map<string, any>();
    for (const ret of returnRequests) {
      if (ret.orderItemId && !returnMap.has(ret.orderItemId)) {
        returnMap.set(ret.orderItemId, ret);
      }
      const orderBookKey = `${ret.orderId}_${ret.bookId}`;
      if (!returnMap.has(orderBookKey)) {
        returnMap.set(orderBookKey, ret);
      }
    }

    const voucherUsages = await this.voucherClient.getUsagesByOrderIds(orderIds);
    const voucherMap = new Map<string, any[]>();
    for (const u of voucherUsages) {
      if (!voucherMap.has(u.orderId)) voucherMap.set(u.orderId, []);
      voucherMap.get(u.orderId)!.push(u);
    }

    let affiliateCommissions: any[] = [];
    try {
      affiliateCommissions = await this.prisma.affiliateCommission.findMany({
        where: {
          orderId: { in: orderIds },
          status: { in: ['PENDING', 'HOLDING', 'AVAILABLE'] },
        },
      });
    } catch (err: any) {
      this.logger.warn(`Failed to query affiliate commissions: ${err?.message}`);
    }
    const commissionMap = new Map<string, number>();
    for (const comm of affiliateCommissions) {
      if (comm.orderItemId) {
        commissionMap.set(comm.orderItemId, Number(comm.commissionAmount || 0));
      }
      const orderBookKey = `${comm.orderId}_${comm.bookId}`;
      if (!commissionMap.has(orderBookKey)) {
        commissionMap.set(orderBookKey, Number(comm.commissionAmount || 0));
      }
    }

    const uniqueEscrowStoreIds = Array.from(
      new Set(orders.flatMap((o) => o.sellerOrders.map((so) => so.storeId)).filter(Boolean)),
    );
    const escrowStoreNameMap = new Map<string, string>();
    await Promise.all(
      uniqueEscrowStoreIds.map(async (sid) => {
        escrowStoreNameMap.set(sid, await this.resolveStoreName(sid));
      }),
    );

    const items: any[] = [];

    for (const order of orders) {
      const shipping = (order.shippingAddress as any) || {};
      const customerName = shipping.recipientName || 'Khách Hàng HUKI';
      const customerPhone = shipping.phone || '0901234567';

      // Find order-specific COD remittance record
      const orderRemittance = histories.find((h) => h.orderId === order.id && h.toStatus === 'COD_REMITTANCE');
      const orderVouchers = voucherMap.get(order.id) || [];

      for (const sellerOrder of order.sellerOrders) {
        for (const item of sellerOrder.items) {
          // Check item level history metadata
          const itemHistory = histories.find(
            (h) =>
              h.orderId === order.id &&
              (h.metadata as any)?.orderItemId === item.id,
          );

          const isItemDigital =
            item.format === 'DIGITAL' ||
            (item.format !== 'BOTH' &&
              (!sellerOrder.requiresShipping || item.bookTitle.toLowerCase().includes('ebook')));

          const freezeEntry = histories.find(
            (h) =>
              h.orderId === order.id &&
              (h.toStatus === 'ESCROW_FROZEN' || h.toStatus === 'DISPUTE_OPENED') &&
              (!h.sellerOrderId || h.sellerOrderId === sellerOrder.id) &&
              (!(h.metadata as any)?.orderItemId || (h.metadata as any)?.orderItemId === item.id),
          );

          const unfreezeEntry = histories.find(
            (h) =>
              h.orderId === order.id &&
              (h.toStatus === 'ESCROW_UNFROZEN' || h.toStatus === 'ESCROW_RELEASED' || h.toStatus.startsWith('RULING_')) &&
              (!h.sellerOrderId || h.sellerOrderId === sellerOrder.id) &&
              // Ebook-only release entry does not release physical items
              (!((h.metadata as any)?.format === 'DIGITAL') || isItemDigital) &&
              (!(h.metadata as any)?.orderItemId || (h.metadata as any)?.orderItemId === item.id),
          );

          let escrowStatus: 'HOLDING' | 'FROZEN' | 'RELEASED' | 'REFUNDED' | 'PENDING_PAYMENT' | 'PENDING_CONFIRMATION' | 'CANCELLED' = 'HOLDING';

          const activeReturn = returnMap.get(item.id) || returnMap.get(`${order.id}_${item.bookId}`);
          const itemRefunds = (order.refunds || []).filter(
            (refund: any) => refund.orderItemId === item.id,
          );
          const latestItemRefund = itemRefunds[0] || null;
          const isReturnRefunded = Boolean(
            activeReturn && (activeReturn.status === ReturnRequestStatus.REFUNDED || activeReturn.replacementStatus === 'REFUNDED'),
          );
          const isReturnReplaced = Boolean(
            activeReturn && (activeReturn.status === ReturnRequestStatus.REPLACED || activeReturn.replacementStatus === 'REPLACED'),
          );
          const isSellerWonDispute = Boolean(
            activeReturn && activeReturn.status === ReturnRequestStatus.ARBITRATED_SELLER_WINS,
          );
          const isReturnBlockingFreeze = Boolean(
            activeReturn &&
            activeReturn.status !== ReturnRequestStatus.REJECTED &&
            !isSellerWonDispute &&
            !isReturnRefunded &&
            !isReturnReplaced,
          );

          const isPhysicalDelivered = sellerOrder.status === 'DELIVERED' || sellerOrder.status === 'COMPLETED';
          const isCodOrder = order.paymentMethod === PaymentMethod.COD;
          const isCodRemitted = Boolean(
            (order as any).isCodRemitted === true ||
            histories.some((h) => h.orderId === order.id && h.toStatus === 'COD_REMITTANCE')
          );
          const isCancelled = Boolean(item.cancelledAt) ||
            (order.status as string) === 'CANCELLED' ||
            (sellerOrder.status as string) === 'CANCELLED';
          const isSettledInWallet = settledSellerOrderIds.has(sellerOrder.id);
          const orderPaidAt = paidAtMap.get(order.id) || (!sellerOrder.requiresShipping ? sellerOrder.completedAt : null);
          const itemHistoryTarget = (itemHistory?.metadata as any)?.targetStatus;

          if (
            isReturnRefunded ||
            latestItemRefund?.status === 'SUCCEEDED' ||
            itemHistory?.toStatus === 'ESCROW_REFUNDED' ||
            (!activeReturn && itemHistoryTarget === 'REFUNDED')
          ) {
            escrowStatus = 'REFUNDED';
          } else if (isCancelled) {
            escrowStatus = 'CANCELLED';
          } else if (isReturnBlockingFreeze) {
            escrowStatus = 'FROZEN';
          } else if (!isSellerWonDispute && freezeEntry && (!unfreezeEntry || new Date(freezeEntry.createdAt) > new Date(unfreezeEntry.createdAt))) {
            escrowStatus = 'FROZEN';
          } else if (
            !isCodOrder &&
            order.paymentStatus !== PaymentStatus.SUCCEEDED &&
            order.paymentStatus !== PaymentStatus.PARTIAL_REFUND
          ) {
            // Đơn online chưa thanh toán qua cổng PayOS -> Chưa có tiền vào sàn!
            escrowStatus = 'PENDING_PAYMENT';
          } else if (isReturnReplaced || isSettledInWallet || itemHistory?.toStatus === 'ESCROW_RELEASED') {
            // SSOT: Tiền đã giải ngân vào Ví Seller qua Ledger/Wallet -> Bắt buộc hiển thị Đã bàn giao
            escrowStatus = 'RELEASED';
          } else if (itemHistoryTarget === 'RELEASED' || (!activeReturn && itemHistoryTarget === 'FROZEN')) {
            escrowStatus = itemHistoryTarget;
          } else if (
            unfreezeEntry &&
            (unfreezeEntry.toStatus === 'ESCROW_RELEASED' ||
              unfreezeEntry.toStatus === 'ESCROW_UNFROZEN' ||
              unfreezeEntry.toStatus === 'RULING_SELLER_WINS')
          ) {
            escrowStatus = 'RELEASED';
          } else if (isItemDigital) {
            // Ebook: Giữ ở trạng thái HOLDING cho đến khi Sàn thực sự chốt giải ngân (SETTLEMENT)
            escrowStatus = 'HOLDING';
          } else {
            // For PHYSICAL book:
            if (!isPhysicalDelivered) {
              if (sellerOrder.status === 'PENDING_CONFIRMATION' || sellerOrder.status === 'CONFIRMED' || sellerOrder.status === 'PREPARING') {
                escrowStatus = 'PENDING_CONFIRMATION';
              } else {
                escrowStatus = 'PENDING_PAYMENT';
              }
            } else if (isCodOrder && !isCodRemitted) {
              // Tiền COD shipper thu nhưng CHƯA nộp cho sàn -> Chờ bưu tá nộp COD!
              escrowStatus = 'PENDING_PAYMENT';
            } else {
              // Đã giao hàng và tiền đã vào quỹ sàn -> Giữ HOLDING cho đến khi SETTLEMENT chốt giải ngân vào ví
              escrowStatus = 'HOLDING';
            }
          }

          // Calculate effective revenue considering Store Vouchers vs Platform Vouchers
          const storeVoucherUsages = orderVouchers.filter((v: any) => {
            const isStoreScope = v.voucher?.scope === 'STORE' || v.scope === 'STORE' || Boolean(v.voucher?.storeId || v.storeId);
            if (!isStoreScope) return false;
            const targetStoreId = v.voucher?.storeId || v.storeId;
            if (!targetStoreId) return true;
            return String(targetStoreId).toLowerCase() === String(sellerOrder.storeId).toLowerCase();
          });

          let storeVoucherDiscount = 0;
          if (storeVoucherUsages.length > 0) {
            const totalStoreDiscount = storeVoucherUsages.reduce((sum: number, vu: any) => sum + (Number(vu.discount) || 0), 0);
            const sellerOrderSubtotal = sellerOrder.items.reduce((sum: number, it: any) => sum + (Number(it.subtotal) || 0), 0);
            if (sellerOrderSubtotal > 0) {
              storeVoucherDiscount = Math.round(totalStoreDiscount * (Number(item.subtotal) / sellerOrderSubtotal));
            } else {
              storeVoucherDiscount = totalStoreDiscount;
            }
          }

          const platformVoucherUsages = orderVouchers.filter((v: any) => (v.voucher?.scope === 'PLATFORM' || v.scope === 'PLATFORM') && !v.voucher?.storeId && !v.storeId);
          let platformVoucherDiscount = 0;
          if (platformVoucherUsages.length > 0) {
            const totalPlatformDiscount = platformVoucherUsages.reduce((sum: number, vu: any) => sum + (Number(vu.discount) || 0), 0);
            const totalOrderItemsSubtotal = order.sellerOrders.flatMap((so) => so.items).reduce((sum: number, it: any) => sum + (Number(it.subtotal) || 0), 0);
            if (totalOrderItemsSubtotal > 0) {
              platformVoucherDiscount = Math.round(totalPlatformDiscount * (Number(item.subtotal) / totalOrderItemsSubtotal));
            }
          }

          const subtotal = Number(item.subtotal);
          const effectiveSubtotal = Math.max(0, subtotal - storeVoucherDiscount);
          const platformFee = Math.round(effectiveSubtotal * 0.05); // 5% fee on net revenue
          const affiliateCommission = commissionMap.get(item.id) || commissionMap.get(`${order.id}_${item.bookId}`) || 0;
          const sellerNet = Math.max(0, effectiveSubtotal - platformFee - affiliateCommission); // Shopee standard: Tiền hàng - 5% phí sàn - Hoa hồng CTV

          const shippingAddressText = [
            shipping.address || shipping.street,
            shipping.ward,
            shipping.district,
            shipping.city || shipping.province,
          ]
            .filter(Boolean)
            .join(', ') || 'Giao hàng tận nơi';

          if (!query?.status || query.status === 'ALL' || escrowStatus === query.status) {
            items.push({
              id: item.id,
              orderId: order.id,
              orderCode: order.code,
              orderGrandTotal: Number(order.grandTotal ?? 0),
              shippingFee: (!sellerOrder.requiresShipping || isItemDigital)
                ? 0
                : (sellerOrder.shippingFee != null ? Number(sellerOrder.shippingFee) : 30000),
              orderCreatedAt: order.createdAt.toISOString(),
              orderStatus: sellerOrder.status || order.status,
              paymentMethod: order.paymentMethod,
              paymentStatus: order.paymentStatus,
              shippingAddress: (!sellerOrder.requiresShipping || isItemDigital) ? 'Giao bản quyền số (Ebook DRM)' : shippingAddressText,
              format: item.format,
              cancelledAt: item.cancelledAt,
              cancelReason: item.cancelReason,
              refundStatus: latestItemRefund?.status || null,
              refundAmount: latestItemRefund ? Number(latestItemRefund.amount) : null,
              paidAt: orderPaidAt ? new Date(orderPaidAt).toISOString() : null,
              deliveredAt: (sellerOrder.completedAt || (isPhysicalDelivered ? sellerOrder.updatedAt : null))
                ? new Date(sellerOrder.completedAt || sellerOrder.updatedAt).toISOString()
                : null,
              requiresShipping: sellerOrder.requiresShipping && !isItemDigital,
              ownerUserId: sellerOrder.ownerUserId,
              storeId: sellerOrder.storeId,
              storeName: escrowStoreNameMap.get(sellerOrder.storeId) || sellerOrder.storeId,
              customerName,
              customerPhone,
              bookId: item.bookId,
              bookTitle: item.bookTitle,
              bookCoverImage: item.bookCoverUrl || null,
              bookCoverUrl: item.bookCoverUrl || null,
              quantity: item.quantity,
              unitPrice: Number(item.unitPrice),
              subtotal,
              storeVoucherDiscount,
              platformVoucherDiscount,
              effectiveSubtotal,
              platformFee: (item.cancelledAt || escrowStatus === 'REFUNDED' || escrowStatus === 'CANCELLED') ? 0 : platformFee,
              affiliateCommission: (item.cancelledAt || escrowStatus === 'REFUNDED' || escrowStatus === 'CANCELLED') ? 0 : affiliateCommission,
              sellerNet: (item.cancelledAt || escrowStatus === 'REFUNDED' || escrowStatus === 'CANCELLED') ? 0 : sellerNet,
              voucherInfo: storeVoucherUsages.length > 0 ? {
                code: storeVoucherUsages[0].voucher?.code || storeVoucherUsages[0].code,
                name: storeVoucherUsages[0].voucher?.name,
                discount: storeVoucherDiscount,
                scope: 'STORE',
              } : null,
              escrowStatus,
              isReplacementOrder: Boolean(
                order.code?.startsWith('ORD-RPL-') ||
                  String(item.bookTitle || '').startsWith('[ĐỔI HÀNG 0Đ]'),
              ),
              returnRequestId: activeReturn?.id || null,
              returnRequestStatus: activeReturn?.status || null,
              returnReason: activeReturn?.reasonDetail || activeReturn?.reason || null,
              returnShippingMethod: (!sellerOrder.requiresShipping || isItemDigital)
                ? 'NO_SHIPPING_REQUIRED'
                : ((activeReturn?.customerEvidence as any)?.shippingMethod || 'PICKUP_BY_SHIPPER'),
              returnAmount: activeReturn ? Number(activeReturn.amount || 0) : null,
              sellerReceivedAt: activeReturn?.sellerReceivedAt?.toISOString() || null,
              reverseTrackingCode: (!sellerOrder.requiresShipping || isItemDigital)
                ? null
                : (activeReturn ? (activeReturn.returnTrackingCode || activeReturn.replacementTrackingCode || `HUKI-RET-${activeReturn.id.replace(/-/g, '').slice(0, 8).toUpperCase()}`) : null),
              reverseStatus: (!sellerOrder.requiresShipping || isItemDigital)
                ? 'NO_SHIPPING_REQUIRED'
                : (activeReturn?.returnShipmentStatus || activeReturn?.replacementStatus || null),
              buyerBankAccount:
                (activeReturn?.customerEvidence as any)?.bankAccount ||
                (histories.find(
                  (h) =>
                    h.orderId === order.id &&
                    (!h.sellerOrderId || h.sellerOrderId === sellerOrder.id) &&
                    (h.metadata as any)?.buyerBankAccount,
                )?.metadata as any)?.buyerBankAccount ||
                null,
              frozenReason: activeReturn
                ? `Khách yêu cầu hoàn hàng: ${activeReturn.reasonDetail || activeReturn.reason || 'Sản phẩm lỗi/hư hỏng'}`
                : freezeEntry?.title || null,
              refundedAt: (escrowStatus === 'REFUNDED' && activeReturn?.updatedAt) ? activeReturn.updatedAt.toISOString() : null,
              remittanceInfo: (order.paymentMethod === PaymentMethod.COD && isCodRemitted) ? {
                isRemitted: true,
                remittedAt: orderRemittance ? orderRemittance.createdAt.toISOString() : (sellerOrder.completedAt?.toISOString() || new Date().toISOString()),
                method: (orderRemittance?.metadata as any)?.method || 'VietQR PayOS (Cổng Quỹ Sàn)',
                txCode: (orderRemittance?.metadata as any)?.txCode || `HUKICOD-${order.code}`,
                shipperName: (orderRemittance?.metadata as any)?.shipperName || 'Nguyễn Văn Giao (Shipper HUKI)',
                shipperCode: orderRemittance?.actorId || 'SHIPPER-8899',
              } : null,
              isCodRemitted: Boolean(isCodRemitted),
            });
          }
        }
      }
    }

    return items;
  }

  /**
   * List all escrow holding items for Seller (Task update_proceed_money_flow_v1)
   */
  async sellerListEscrowItems(actor?: BookActor, query?: { status?: string; search?: string }) {
    const scope = await getSellerScope(actor);
    const storeIds = scope.isPlatformAdmin ? [] : scope.storeIds;

    if (!scope.isPlatformAdmin && storeIds.length === 0) {
      return [];
    }

    const whereOrder: any = {};
    if (!scope.isPlatformAdmin && storeIds.length > 0) {
      whereOrder.sellerOrders = {
        some: {
          storeId: { in: storeIds },
        },
      };
    }

    const orders = await this.prisma.order.findMany({
      where: whereOrder,
      include: {
        sellerOrders: {
          where: {
            ...(scope.isPlatformAdmin ? {} : { storeId: { in: storeIds } }),
          },
          include: {
            items: {
              include: {
                book: {
                  select: {
                    id: true,
                    title: true,
                    coverUrl: true,
                  },
                },
              },
            },
          },
        },
        refunds: {
          select: { orderItemId: true, amount: true, status: true },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    const histories = await this.prisma.orderStatusHistory.findMany({
      where: {
        orderId: { in: orders.map((o) => o.id) },
      },
      orderBy: { createdAt: 'desc' },
    });

    const globalRemittances = await this.prisma.orderStatusHistory.findMany({
      where: {
        actorType: 'SHIPPER_COD_REMITTANCE',
      },
      orderBy: { createdAt: 'desc' },
    });

    const orderIds = orders.map((o) => o.id);
    const { settledSellerOrderIds, paidAtMap } = await this.resolveEscrowSSOTContext(orders);
    const returnRequests = await this.prisma.returnRequest.findMany({
      where: {
        orderId: { in: orderIds },
      },
      orderBy: { createdAt: 'desc' },
    });
    const returnMap = new Map<string, any>();
    for (const ret of returnRequests) {
      if (ret.orderItemId && !returnMap.has(ret.orderItemId)) {
        returnMap.set(ret.orderItemId, ret);
      }
      const orderBookKey = `${ret.orderId}_${ret.bookId}`;
      if (!returnMap.has(orderBookKey)) {
        returnMap.set(orderBookKey, ret);
      }
    }
    const voucherUsages = await this.voucherClient.getUsagesByOrderIds(orderIds);
    const voucherMap = new Map<string, any[]>();
    for (const u of voucherUsages) {
      if (!voucherMap.has(u.orderId)) voucherMap.set(u.orderId, []);
      voucherMap.get(u.orderId)!.push(u);
    }

    let affiliateCommissions: any[] = [];
    try {
      affiliateCommissions = await this.prisma.affiliateCommission.findMany({
        where: {
          orderId: { in: orderIds },
          status: { in: ['PENDING', 'HOLDING', 'AVAILABLE'] },
        },
      });
    } catch (err: any) {
      this.logger.warn(`Failed to query affiliate commissions: ${err?.message}`);
    }
    const commissionMap = new Map<string, number>();
    for (const comm of affiliateCommissions) {
      if (comm.orderItemId) {
        commissionMap.set(comm.orderItemId, Number(comm.commissionAmount || 0));
      }
      const orderBookKey = `${comm.orderId}_${comm.bookId}`;
      if (!commissionMap.has(orderBookKey)) {
        commissionMap.set(orderBookKey, Number(comm.commissionAmount || 0));
      }
    }

    const items: any[] = [];

    for (const order of orders) {
      if (order.status === 'CANCELLED') continue;
      const shipping = (order.shippingAddress as any) || {};
      const customerName = shipping.recipientName || 'Khách Hàng HUKI';
      const customerPhone = shipping.phone || '0901234567';
      const orderRemittance = histories.find((h) => h.orderId === order.id && h.toStatus === 'COD_REMITTANCE');
      const orderVouchers = voucherMap.get(order.id) || [];

      for (const sellerOrder of order.sellerOrders) {
        if (sellerOrder.status === 'CANCELLED') continue;
        const isPhysicalDelivered = sellerOrder.status === 'DELIVERED' || sellerOrder.status === 'COMPLETED';

        for (const item of sellerOrder.items) {
          const itemHistory = histories.find(
            (h) =>
              h.orderId === order.id &&
              (h.metadata as any)?.orderItemId === item.id,
          );

          const isItemDigital =
            item.format === 'DIGITAL' ||
            (item.format !== 'BOTH' &&
              (!sellerOrder.requiresShipping || item.bookTitle.toLowerCase().includes('ebook')));

          const freezeEntry = histories.find(
            (h) =>
              h.orderId === order.id &&
              (h.toStatus === 'ESCROW_FROZEN' || h.toStatus === 'DISPUTE_OPENED') &&
              (!h.sellerOrderId || h.sellerOrderId === sellerOrder.id) &&
              (!(h.metadata as any)?.orderItemId || (h.metadata as any)?.orderItemId === item.id),
          );

          const unfreezeEntry = histories.find(
            (h) =>
              h.orderId === order.id &&
              (h.toStatus === 'ESCROW_UNFROZEN' || h.toStatus === 'ESCROW_RELEASED' || h.toStatus.startsWith('RULING_')) &&
              (!h.sellerOrderId || h.sellerOrderId === sellerOrder.id) &&
              (!((h.metadata as any)?.format === 'DIGITAL') || isItemDigital) &&
              (!(h.metadata as any)?.orderItemId || (h.metadata as any)?.orderItemId === item.id),
          );

          let escrowStatus: 'PENDING_PAYMENT' | 'PENDING_CONFIRMATION' | 'HOLDING' | 'FROZEN' | 'RELEASED' | 'REFUNDED' | 'CANCELLED' = 'HOLDING';

          const activeReturn = returnMap.get(item.id) || returnMap.get(`${order.id}_${item.bookId}`);
          const itemRefunds = (order.refunds || []).filter(
            (refund: any) => refund.orderItemId === item.id,
          );
          const latestItemRefund = itemRefunds[0] || null;
          const isReturnRefunded = Boolean(
            activeReturn && (activeReturn.status === ReturnRequestStatus.REFUNDED || activeReturn.replacementStatus === 'REFUNDED'),
          );
          const isReturnReplaced = Boolean(
            activeReturn && (activeReturn.status === ReturnRequestStatus.REPLACED || activeReturn.replacementStatus === 'REPLACED'),
          );
          const isSellerWonDispute = Boolean(
            activeReturn && activeReturn.status === ReturnRequestStatus.ARBITRATED_SELLER_WINS,
          );
          const isReturnBlockingFreeze = Boolean(
            activeReturn &&
            activeReturn.status !== ReturnRequestStatus.REJECTED &&
            !isSellerWonDispute &&
            !isReturnRefunded &&
            !isReturnReplaced,
          );

          const isCodOrder = order.paymentMethod === PaymentMethod.COD;
          const isCodRemitted = Boolean(
            (order as any).isCodRemitted === true ||
            histories.some((h) => h.orderId === order.id && h.toStatus === 'COD_REMITTANCE')
          );

          const isCancelled = Boolean(item.cancelledAt) ||
            (order.status as string) === 'CANCELLED' ||
            (sellerOrder.status as string) === 'CANCELLED';
          const isSettledInWallet = settledSellerOrderIds.has(sellerOrder.id);
          const orderPaidAt = paidAtMap.get(order.id) || (!sellerOrder.requiresShipping ? sellerOrder.completedAt : null);
          const itemHistoryTarget = (itemHistory?.metadata as any)?.targetStatus;

          if (
            isReturnRefunded ||
            latestItemRefund?.status === 'SUCCEEDED' ||
            itemHistory?.toStatus === 'ESCROW_REFUNDED' ||
            (!activeReturn && itemHistoryTarget === 'REFUNDED') ||
            (order.status as string) === 'REFUNDED' ||
            order.paymentStatus === PaymentStatus.REFUNDED
          ) {
            escrowStatus = 'REFUNDED';
          } else if (isCancelled) {
            escrowStatus = 'CANCELLED';
          } else if (isReturnBlockingFreeze) {
            escrowStatus = 'FROZEN';
          } else if (!isSellerWonDispute && freezeEntry && (!unfreezeEntry || new Date(freezeEntry.createdAt) > new Date(unfreezeEntry.createdAt))) {
            escrowStatus = 'FROZEN';
          } else if (
            !isCodOrder &&
            order.paymentStatus !== PaymentStatus.SUCCEEDED &&
            order.paymentStatus !== PaymentStatus.PARTIAL_REFUND
          ) {
            // Đơn online chưa thanh toán qua cổng PayOS -> Chưa có tiền vào sàn!
            escrowStatus = 'PENDING_PAYMENT';
          } else if (isReturnReplaced || isSettledInWallet || itemHistory?.toStatus === 'ESCROW_RELEASED' || itemHistoryTarget === 'RELEASED') {
            // SSOT: Chỉ khi tiền đã thực sự giải ngân (SETTLEMENT / ESCROW_RELEASED) mới hiển thị Đã Vào Ví
            escrowStatus = 'RELEASED';
          } else if (!activeReturn && itemHistoryTarget === 'FROZEN') {
            escrowStatus = 'FROZEN';
          } else if (
            unfreezeEntry &&
            (unfreezeEntry.toStatus === 'ESCROW_RELEASED' ||
              unfreezeEntry.toStatus === 'ESCROW_UNFROZEN' ||
              unfreezeEntry.toStatus === 'RULING_SELLER_WINS')
          ) {
            escrowStatus = 'RELEASED';
          } else if (isItemDigital) {
            // Ebook: Sàn tạm giữ HOLDING cho đến khi Sàn chốt giải ngân thực sự (SETTLEMENT)
            escrowStatus = 'HOLDING';
          } else {
            // For PHYSICAL book:
            if (!isPhysicalDelivered) {
              if (sellerOrder.status === 'PENDING_CONFIRMATION' || sellerOrder.status === 'CONFIRMED' || sellerOrder.status === 'PREPARING') {
                escrowStatus = 'PENDING_CONFIRMATION';
              } else {
                escrowStatus = 'PENDING_PAYMENT';
              }
            } else if (isCodOrder && !isCodRemitted) {
              // Tiền COD shipper thu nhưng CHƯA nộp cho sàn -> Chờ bưu tá nộp COD!
              escrowStatus = 'PENDING_PAYMENT';
            } else {
              // Đã giao hàng và tiền đã vào quỹ sàn -> Giữ HOLDING cho đến khi SETTLEMENT chốt giải ngân vào ví
              escrowStatus = 'HOLDING';
            }
          }

          // Calculate effective revenue considering Store Vouchers vs Platform Vouchers
          const storeVoucherUsages = orderVouchers.filter((v: any) => v.voucher?.scope === 'STORE');
          let storeVoucherDiscount = 0;
          if (storeVoucherUsages.length > 0) {
            const totalStoreDiscount = storeVoucherUsages.reduce((sum: number, vu: any) => sum + (Number(vu.discount) || 0), 0);
            const sellerOrderSubtotal = sellerOrder.items.reduce((sum: number, it: any) => sum + (Number(it.subtotal) || 0), 0);
            if (sellerOrderSubtotal > 0) {
              storeVoucherDiscount = Math.round(totalStoreDiscount * (Number(item.subtotal) / sellerOrderSubtotal));
            } else {
              storeVoucherDiscount = totalStoreDiscount;
            }
          }

          const subtotal = Number(item.subtotal);
          const effectiveSubtotal = Math.max(0, subtotal - storeVoucherDiscount);
          const platformFee = Math.round(effectiveSubtotal * 0.05); // 5% fee on net revenue
          const affiliateCommission = commissionMap.get(item.id) || commissionMap.get(`${order.id}_${item.bookId}`) || 0;
          const sellerNet = Math.max(0, effectiveSubtotal - platformFee - affiliateCommission); // Shopee standard: Tiền hàng - 5% phí sàn - Hoa hồng CTV

          const shippingAddressText = [
            shipping.address || shipping.street,
            shipping.ward,
            shipping.district,
            shipping.city || shipping.province,
          ]
            .filter(Boolean)
            .join(', ') || 'Giao hàng tận nơi';

          if (!query?.status || query.status === 'ALL' || escrowStatus === query.status) {
            items.push({
              id: item.id,
              orderId: order.id,
              orderCode: order.code,
              orderCreatedAt: order.createdAt.toISOString(),
              orderStatus: sellerOrder.status || order.status,
              paymentMethod: order.paymentMethod,
              paymentStatus: order.paymentStatus,
              shippingAddress: shippingAddressText,
              format: item.format,
              cancelledAt: item.cancelledAt,
              cancelReason: item.cancelReason,
              deliveredAt: sellerOrder.completedAt
                ? sellerOrder.completedAt.toISOString()
                : (sellerOrder.status === 'DELIVERED' || sellerOrder.status === 'COMPLETED')
                  ? (sellerOrder.updatedAt || order.updatedAt).toISOString()
                  : null,
              paidAt: orderPaidAt ? new Date(orderPaidAt).toISOString() : null,
              requiresShipping: sellerOrder.requiresShipping,
              storeId: sellerOrder.storeId,
              storeName: sellerOrder.storeId,
              customerName,
              customerPhone,
              bookId: item.bookId,
              bookTitle: item.bookTitle,
              coverUrl: (item as any).book?.coverUrl || null,
              quantity: item.quantity,
              unitPrice: Number(item.unitPrice),
              subtotal,
              storeVoucherDiscount,
              effectiveSubtotal,
              platformFee: (item.cancelledAt || escrowStatus === 'REFUNDED' || escrowStatus === 'CANCELLED') ? 0 : platformFee,
              affiliateCommission: (item.cancelledAt || escrowStatus === 'REFUNDED' || escrowStatus === 'CANCELLED') ? 0 : affiliateCommission,
              sellerNet: (item.cancelledAt || escrowStatus === 'REFUNDED' || escrowStatus === 'CANCELLED') ? 0 : sellerNet,
              voucherInfo: storeVoucherUsages.length > 0 ? {
                code: storeVoucherUsages[0].voucher?.code || storeVoucherUsages[0].code,
                name: storeVoucherUsages[0].voucher?.name,
                discount: storeVoucherDiscount,
                scope: 'STORE',
              } : null,
              escrowStatus,
              remittanceInfo: (order.paymentMethod === PaymentMethod.COD && isCodRemitted) ? {
                isRemitted: true,
                remittedAt: orderRemittance ? orderRemittance.createdAt.toISOString() : (sellerOrder.completedAt?.toISOString() || new Date().toISOString()),
                method: (orderRemittance?.metadata as any)?.method || 'VietQR PayOS (Cổng Quỹ Sàn)',
                txCode: (orderRemittance?.metadata as any)?.txCode || `HUKICOD-${order.code}`,
                shipperName: (orderRemittance?.metadata as any)?.shipperName || 'Nguyễn Văn Giao (Shipper HUKI)',
                shipperCode: orderRemittance?.actorId || 'SHIPPER-8899',
              } : null,
              isCodRemitted: Boolean(isCodRemitted),
            });
          }
        }
      }
    }

    return items;
  }

  /**
   * Update item-level escrow status (Task fix_checkout_v1 & update_proceed_money_flow_v1)
   */
  async adminUpdateEscrowItemStatus(
    actor: BookActor,
    orderItemId: string,
    dto: { status: 'HOLDING' | 'FROZEN' | 'RELEASED' | 'REFUNDED'; reason?: string },
  ) {
    if (actor.role !== 'PLATFORM_ADMIN') {
      throwForbidden(
        ErrorCode.AUTHZ_ROLE_INSUFFICIENT,
        'Chỉ Platform Admin mới có quyền cập nhật trạng thái dòng tiền',
      );
    }

    const item = await this.prisma.orderItem.findUnique({
      where: { id: orderItemId },
      include: {
        sellerOrder: {
          include: {
            order: true,
          },
        },
      },
    });

    if (!item) {
      throwNotFound(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy món hàng');
    }

    const historyStatus =
      dto.status === 'FROZEN'
        ? 'ESCROW_FROZEN'
        : dto.status === 'RELEASED'
          ? 'ESCROW_RELEASED'
          : dto.status === 'REFUNDED'
            ? 'ESCROW_REFUNDED'
            : 'ESCROW_HOLDING';

    const subtotalNum = Number(item.subtotal);
    let buyerBank: any = null;
    let retTracking: string | null = null;
    const isDigitalItem =
      item.format === 'DIGITAL' ||
      (item.format !== 'BOTH' &&
        (!item.sellerOrder.requiresShipping || item.bookTitle.toLowerCase().includes('ebook')));
    const relatedReturns = await this.prisma.returnRequest.findMany({
      where: { orderItemId },
      orderBy: { createdAt: 'desc' },
    });
    const associatedReturn = relatedReturns.find(
      (request: any) => request.status !== ReturnRequestStatus.REJECTED,
    ) || null;
    let returnRequestsToRefund: any[] = [];
    let refundAmount = subtotalNum;
    let refundPayment: any = null;

    if (associatedReturn) {
      buyerBank = (associatedReturn.customerEvidence as any)?.bankAccount || null;
      retTracking = isDigitalItem
        ? null
        : (associatedReturn.returnTrackingCode ||
          associatedReturn.replacementTrackingCode ||
          `HUKI-RET-${associatedReturn.id.replace(/-/g, '').slice(0, 8).toUpperCase()}`);

      if (dto.status === 'REFUNDED') {
        if (
          associatedReturn.returnType !== ReturnType.REFUND ||
          (associatedReturn.status !== ReturnRequestStatus.SELLER_ACCEPTED &&
            associatedReturn.status !== ReturnRequestStatus.ARBITRATED_BUYER_WINS)
        ) {
          throwConflict(ErrorCode.REFUND_NOT_ALLOWED, 'Yêu cầu đổi trả chưa được duyệt hoàn tiền.');
        }

        returnRequestsToRefund = associatedReturn.returnGroupId
          ? await this.prisma.returnRequest.findMany({
              where: { returnGroupId: associatedReturn.returnGroupId },
              orderBy: { createdAt: 'asc' },
            })
          : [associatedReturn];

        if (
          returnRequestsToRefund.length === 0 ||
          returnRequestsToRefund.some(
            (request: any) =>
              ![
                ReturnRequestStatus.SELLER_ACCEPTED,
                ReturnRequestStatus.ARBITRATED_BUYER_WINS,
              ].includes(request.status),
          )
        ) {
          throwConflict(ErrorCode.REFUND_NOT_ALLOWED, 'Toàn bộ yêu cầu trong Combo phải được duyệt trước khi hoàn.');
        }

        const physicalRequests = returnRequestsToRefund.filter((request: any) => {
          const evidence = (request.customerEvidence as any) || {};
          const scope = String(evidence.returnScope || evidence.format || '').toUpperCase();
          return scope !== 'DIGITAL' && evidence.requiresShipping !== false;
        });
        if (
          physicalRequests.some((request: any) => {
            const shipmentStatus = request.returnShipmentStatus || request.replacementStatus;
            return shipmentStatus !== 'STORE_RECEIVED' || !request.sellerReceivedAt;
          })
        ) {
          throwConflict(
            ErrorCode.REFUND_NOT_ALLOWED,
            'Chỉ được hoàn tiền sau khi Shipper giao sách về Shop và Shop xác nhận đã nhận.',
          );
        }

        const groupedRequestAmount = returnRequestsToRefund.reduce(
          (sum: number, request: any) => sum + Number(request.amount || 0),
          0,
        );
        if (item.netAmount != null) {
          refundAmount = Number(item.netAmount);
        } else if (item.format === 'BOTH') {
          const allocatedComboAmount =
            Number(item.physicalAmount || 0) + Number(item.digitalAmount || 0);
          refundAmount = Number(
            allocatedComboAmount > 0 ? allocatedComboAmount : groupedRequestAmount,
          );
        } else {
          refundAmount = groupedRequestAmount;
        }
        if (refundAmount <= 0) {
          throwConflict(ErrorCode.REFUND_NOT_ALLOWED, 'Số tiền hoàn của yêu cầu không hợp lệ.');
        }

        const payment = await this.prisma.payment.findFirst({
          where: {
            orderId: item.sellerOrder.orderId,
            status: { in: [PaymentStatus.SUCCEEDED, PaymentStatus.PARTIAL_REFUND] },
          },
          orderBy: { paidAt: 'desc' },
        });
        if (!payment) {
          throwConflict(ErrorCode.REFUND_NOT_ALLOWED, 'Không tìm thấy giao dịch đã thanh toán để ghi nhận khoản hoàn.');
        }
        refundPayment = payment;

        const linkedRefund = await this.prisma.refund.findUnique({
          where: { returnRequestId: associatedReturn.id },
        });
        if (linkedRefund) {
          throwConflict(ErrorCode.REFUND_ALREADY_PROCESSED, 'Yêu cầu này đã có giao dịch hoàn tiền.');
        }

        const reservedRefunds = await this.prisma.refund.aggregate({
          where: {
            paymentId: payment.id,
            status: { in: ['PENDING', 'PROCESSING', 'SUCCEEDED'] },
          },
          _sum: { amount: true },
        });
        const reservedAmount = Number(reservedRefunds._sum.amount || 0);
        if (reservedAmount + refundAmount > Number(payment.amount)) {
          throwConflict(ErrorCode.REFUND_AMOUNT_INVALID, 'Số tiền hoàn vượt quá số tiền Buyer đã thanh toán còn lại.');
        }
      }
    } else {
      const cancelBankHist = await this.prisma.orderStatusHistory.findFirst({
        where: {
          orderId: item.sellerOrder.orderId,
          toStatus: 'CANCELLED_REFUND_PENDING',
        },
        orderBy: { createdAt: 'desc' },
      });
      buyerBank = (cancelBankHist?.metadata as any)?.buyerBankAccount || null;
    }

    let logTitle = `Cập nhật trạng thái dòng tiền món ${item.bookTitle} sang ${dto.status}`;
    let logDesc = dto.reason || `Admin cập nhật dòng tiền món ${item.bookTitle} sang ${dto.status}`;

    if (dto.status === 'REFUNDED') {
      logTitle = `Sàn HuKi đã hoàn trả tiền cho khách hàng (${refundAmount.toLocaleString('vi-VN')} ₫)`;
      const bankText = buyerBank
        ? ` vào tài khoản ${buyerBank.accountNumber} (${buyerBank.bankName} - ${buyerBank.accountHolderName})`
        : '';
      logDesc = `Sàn HuKi đã đối soát và hoàn trả thành công ${refundAmount.toLocaleString('vi-VN')} ₫${bankText}. Chu trình đổi trả kết thúc an toàn.`;
    } else if (dto.status === 'RELEASED') {
      logTitle = `Sàn HuKi đã bàn giao doanh thu bán sách cho gian hàng`;
      logDesc = `Đã kết thúc thời hạn ký quỹ. Doanh thu ròng 95% của món "${item.bookTitle}" đã được chuyển vào ví người bán.`;
    }

    let sellerNet = 0;
    let storeId = '';
    let ownerUserId = '';
    if (dto.status === 'RELEASED') {
      const orderVouchers = await this.voucherClient.getUsagesByOrderIds([item.sellerOrder.orderId]);
      const storeVoucherUsages = orderVouchers.filter((v: any) => v.voucher?.scope === 'STORE');
      let storeVoucherDiscount = 0;
      if (storeVoucherUsages.length > 0) {
        const totalStoreDiscount = storeVoucherUsages.reduce((sum: number, vu: any) => sum + (Number(vu.discount) || 0), 0);
        const sellerOrderItems = await this.prisma.orderItem.findMany({ where: { sellerOrderId: item.sellerOrder.id } });
        const sellerOrderSubtotal = sellerOrderItems.reduce((sum: number, it: any) => sum + (Number(it.subtotal) || 0), 0);
        if (sellerOrderSubtotal > 0) {
          storeVoucherDiscount = Math.round(totalStoreDiscount * (Number(item.subtotal) / sellerOrderSubtotal));
        } else {
          storeVoucherDiscount = totalStoreDiscount;
        }
      }

      const subtotal = Number(item.subtotal);
      const effectiveSubtotal = Math.max(0, subtotal - storeVoucherDiscount);
      const platformFee = Math.round(effectiveSubtotal * 0.05);
      sellerNet = effectiveSubtotal - platformFee;
      storeId = item.sellerOrder.storeId;
      ownerUserId = item.sellerOrder.ownerUserId;
    }

    // Atomic transaction: guarantees all-or-nothing rollback if seller wallet or status fails (AD-009)
    await this.prisma.$transaction(async (tx) => {
      await tx.orderStatusHistory.create({
        data: {
          orderId: item.sellerOrder.orderId,
          sellerOrderId: item.sellerOrder.id,
          fromStatus: 'ESCROW_STATUS_CHANGE',
          toStatus: historyStatus,
          title: logTitle,
          description: logDesc,
          actorType: 'ADMIN',
          actorId: actor.sub,
          metadata: {
            orderItemId,
            bookId: item.bookId,
            bookTitle: item.bookTitle,
            subtotal: subtotalNum,
            targetStatus: dto.status,
            updatedBy: actor.email,
            buyerBankAccount: buyerBank,
            reverseTrackingCode: retTracking,
            refundAmount: dto.status === 'REFUNDED'
              ? associatedReturn ? refundAmount : subtotalNum
              : undefined,
            returnRequestId: associatedReturn?.id,
            returnGroupId: associatedReturn?.returnGroupId,
          },
        },
      });

      // When Platform Admin clicks "Bàn giao" (RELEASED): automatically credit 95% net revenue into seller wallet
      if (dto.status === 'RELEASED') {
        const wallet = await tx.wallet.upsert({
          where: { storeId },
          create: {
            storeId,
            ownerUserId,
            availableBalance: sellerNet,
            pendingBalance: 0,
            frozenBalance: 0,
            currency: 'VND',
          },
          update: {
            availableBalance: { increment: sellerNet },
          },
        });

        const availableAfter = Number(wallet.availableBalance);
        const availableBefore = availableAfter - sellerNet;

        await tx.walletTransaction.create({
          data: {
            walletId: wallet.id,
            type: 'CREDIT_AVAILABLE',
            amount: sellerNet,
            availableBefore,
            availableAfter,
            pendingBefore: Number(wallet.pendingBalance),
            pendingAfter: Number(wallet.pendingBalance),
            frozenBefore: Number(wallet.frozenBalance),
            frozenAfter: Number(wallet.frozenBalance),
            description: `Sàn bàn giao tiền bán ${item.bookTitle} - Đơn hàng #${item.sellerOrder.order.code} (+${sellerNet.toLocaleString('vi-VN')} ₫)`,
            referenceType: 'ORDER_ESCROW_RELEASE',
            referenceId: item.id,
          },
        });
      }

      // When Platform Admin clicks "Hoàn trả" (REFUNDED): mark associated return request as REFUNDED
      if (dto.status === 'REFUNDED') {
        if (associatedReturn && refundPayment) {
          const previousSucceededRefunds = await tx.refund.aggregate({
            where: {
              paymentId: refundPayment.id,
              status: 'SUCCEEDED',
            },
            _sum: { amount: true },
          });
          const fullyRefunded =
            Number(previousSucceededRefunds._sum.amount || 0) + refundAmount >= Number(refundPayment.amount);
          const processedAt = new Date();
          await tx.refund.create({
            data: {
              orderId: item.sellerOrder.orderId,
              paymentId: refundPayment.id,
              orderItemId: item.id,
              returnRequestId: associatedReturn.id,
              amount: new Prisma.Decimal(refundAmount),
              reason: `Admin xác nhận hoàn Combo/đơn đổi trả: ${dto.reason || associatedReturn.reasonDetail || associatedReturn.reason}`,
              status: 'SUCCEEDED',
              provider: 'MANUAL_BANK_TRANSFER',
              requestedBy: actor.sub,
              processedAt,
              metadata: {
                returnGroupId: associatedReturn.returnGroupId || null,
                manuallyConfirmed: true,
                returnRequestIds: returnRequestsToRefund.map((request: any) => request.id),
              },
            },
          });
          await tx.payment.update({
            where: { id: refundPayment.id },
            data: {
              status: fullyRefunded ? PaymentStatus.REFUNDED : PaymentStatus.PARTIAL_REFUND,
            },
          });
          await tx.order.update({
            where: { id: item.sellerOrder.orderId },
            data: {
              paymentStatus: fullyRefunded ? PaymentStatus.REFUNDED : PaymentStatus.PARTIAL_REFUND,
              ...(fullyRefunded ? { status: OrderStatus.REFUNDED } : {}),
            },
          });
          const transitionedRequests = await tx.returnRequest.updateMany({
            where: {
              id: { in: returnRequestsToRefund.map((request: any) => request.id) },
              status: {
                in: [
                  ReturnRequestStatus.SELLER_ACCEPTED,
                  ReturnRequestStatus.ARBITRATED_BUYER_WINS,
                ],
              },
            },
            data: { status: ReturnRequestStatus.REFUNDED },
          });
          if (transitionedRequests.count !== returnRequestsToRefund.length) {
            throwConflict(ErrorCode.REFUND_NOT_ALLOWED, 'Trạng thái yêu cầu đã thay đổi, vui lòng tải lại trước khi hoàn tiền.');
          }
        }

        // Thu hồi pendingBalance khỏi ví Seller nếu món hàng đã bị hoàn trả (không còn nằm trong ký quỹ)
        const sellerWallet = await (tx as any).wallet?.findUnique?.({ where: { storeId } });
        if (sellerWallet && Number(sellerWallet.pendingBalance) > 0 && sellerNet > 0) {
          const decrementAmount = Math.min(Number(sellerWallet.pendingBalance), sellerNet);
          if (decrementAmount > 0) {
            await (tx as any).wallet?.update?.({
              where: { id: sellerWallet.id },
              data: {
                pendingBalance: { decrement: decrementAmount },
              },
            });
          }
        }

        // RF-004: Thu hồi quyền truy cập DRM Ebook khi món hàng bị hoàn trả
        if (item.bookId && item.sellerOrder?.order?.userId) {
          await tx.bookAccess?.updateMany({
            where: {
              userId: item.sellerOrder.order.userId,
              bookId: item.bookId,
            },
            data: {
              status: 'REVOKED',
              updatedAt: new Date(),
            },
          });
        }

        if (this.affiliateLifecycle) {
          await this.affiliateLifecycle.handleOrderItemRefunded(
            item.id,
            `Trả hàng hoàn tiền món: ${item.bookTitle}`,
            tx,
          );
        }
      }
    });

    try {
      await this.prisma.outboxEvent.create({
        data: {
          eventId: randomBytes(16).toString('hex'),
          type: 'ESCROW_STATUS_UPDATED',
          aggregateId: item.sellerOrder.orderId,
          payload: {
            orderItemId,
            orderId: item.sellerOrder.orderId,
            orderCode: item.sellerOrder.order.code,
            sellerOrderId: item.sellerOrder.id,
            userId: item.sellerOrder.order.userId,
            storeId: item.sellerOrder.storeId,
            ownerUserId: item.sellerOrder.ownerUserId,
            bookId: item.bookId,
            bookTitle: item.bookTitle,
            status: dto.status,
            amount: subtotalNum,
          },
          status: 'PENDING',
        },
      });
    } catch {
      // non-blocking outbox notification
    }

    return {
      orderItemId,
      status: dto.status,
      message: `Đã cập nhật trạng thái dòng tiền món ${item.bookTitle} sang ${dto.status}`,
    };
  }

  // ============================================
  // RETURN & REFUND REQUESTS (Flow Return v1)
  // ============================================

  /**
   * Helper format return request object for frontend compatibility
   */
  private formatReturnRequest(
    req: any,
    order?: any,
    itemMeta?: { format?: string; originalFormat?: string; requiresShipping?: boolean },
    resolvedStoreName?: string,
  ) {
    if (!req) return null;
    const customerEvidence = (req.customerEvidence as any) || {};
    const sellerEvidence = (req.sellerEvidence as any) || {};
    const isUuidVal = (val?: string | null) =>
      Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val));

    const inferredFormat =
      customerEvidence.returnScope ||
      customerEvidence.format ||
      itemMeta?.format ||
      (String(req.sellerOrderId || '').includes('_ebook') ||
        String(req.bookTitle || '').toLowerCase().includes('ebook') ||
        req.replacementStatus === 'NO_SHIPPING_REQUIRED'
        ? 'DIGITAL'
        : 'PHYSICAL');
    const isDigital = inferredFormat === 'DIGITAL';
    const requiresShipping =
      !isDigital &&
      itemMeta?.requiresShipping !== false &&
      customerEvidence.requiresShipping !== false;
    const hasLegacyReturnShipment = [
      'PENDING_PICKUP',
      'RETURNING',
      'RETURNED_TO_STORE',
    ].includes(req.replacementStatus || '');

    const cleanStoreName =
      resolvedStoreName ||
      (req.storeName && !isUuidVal(req.storeName) ? req.storeName : null) ||
      'Gian Hàng Chính Thức';

    return {
      id: req.id,
      orderId: req.orderId,
      sellerOrderId: req.sellerOrderId,
      orderItemId: req.orderItemId,
      bookId: req.bookId,
      userId: req.userId,
      storeId: req.storeId,
      storeName: cleanStoreName,
      format: inferredFormat,
      originalFormat: itemMeta?.originalFormat || customerEvidence.originalFormat || itemMeta?.format || inferredFormat,
      returnScope: customerEvidence.returnScope || inferredFormat,
      returnGroupId: req.returnGroupId || null,
      requiresShipping,
      bankAccount: customerEvidence.bankAccount || null,
      pickupEvidenceImages: Array.isArray(customerEvidence.shipperPickupImages) ? customerEvidence.shipperPickupImages : [],
      shipperPickupNote: customerEvidence.shipperPickupNote || null,
      type: req.returnType === 'REPLACE' || req.returnType === 'REPLACEMENT' ? 'REPLACEMENT' : 'REFUND',
      reason: req.reason === 'DAMAGED' ? 'DAMAGED_TORN' : req.reason,
      reasonDetail: req.reasonDetail,
      evidenceImages: Array.isArray(customerEvidence.images) ? customerEvidence.images : [],
      evidenceVideos: Array.isArray(customerEvidence.videos) ? customerEvidence.videos : [],
      evidenceDocuments: Array.isArray(customerEvidence.documents) ? customerEvidence.documents : Array.isArray(customerEvidence.pdfs) ? customerEvidence.pdfs : [],
      sellerEvidenceImages: Array.isArray(sellerEvidence.images) ? sellerEvidence.images : [],
      sellerEvidenceVideos: Array.isArray(sellerEvidence.videos) ? sellerEvidence.videos : [],
      sellerEvidenceDocuments: Array.isArray(sellerEvidence.documents) ? sellerEvidence.documents : Array.isArray(sellerEvidence.pdfs) ? sellerEvidence.pdfs : [],
      sellerDisputeReason: sellerEvidence.note || req.sellerDisputeReason || null,
      status: req.status === 'PENDING_REVIEW' ? 'WAITING_FORWARD' : req.status,
      replacementCarrier: req.replacementCarrier,
      replacementTrackingCode: req.replacementTrackingCode,
      replacementStatus: req.replacementStatus,
      replacementShippedAt: req.replacementShippedAt,
      replacementDeliveredAt: req.replacementDeliveredAt,
      returnCarrier: req.returnCarrier || (hasLegacyReturnShipment ? req.replacementCarrier : null),
      returnTrackingCode: req.returnTrackingCode || (hasLegacyReturnShipment ? req.replacementTrackingCode : null),
      returnShipmentStatus: req.returnShipmentStatus || (
        ['PENDING_PICKUP', 'RETURNING', 'RETURNED_TO_STORE'].includes(req.replacementStatus || '')
          ? req.replacementStatus
          : null
      ),
      returnPickedUpAt: req.returnPickedUpAt,
      returnDeliveredToStoreAt: req.returnDeliveredToStoreAt,
      sellerReceivedAt: req.sellerReceivedAt,
      sellerReceivedBy: req.sellerReceivedBy,
      adminRuling: req.arbitrationRuling,
      adminRulingReason: req.arbitrationNotes,
      arbitratedAt: req.arbitratedAt,
      createdAt: req.createdAt,
      updatedAt: req.updatedAt,
      amount: Number(req.amount || 0),
      orderItem: {
        id: req.orderItemId,
        title: req.bookTitle || 'Sản phẩm',
        price: Number(req.amount || 0) / (req.quantity || 1),
        quantity: req.quantity || 1,
        coverUrl: req.bookCoverUrl,
        format: inferredFormat,
      },
      order: {
        id: req.orderId,
        code: order?.code || req.orderId,
        paymentMethod: order?.paymentMethod,
        paymentStatus: order?.paymentStatus,
        status: order?.status,
      },
      store: {
        id: req.storeId,
        name: cleanStoreName,
      },
      user: {
        id: req.userId,
        fullName: req.customerName,
        phone: req.customerPhone,
      },
    };
  }

  private async enrichReturnRequests(list: any[]): Promise<any[]> {
    if (!Array.isArray(list) || list.length === 0) return [];
    const isUuid = (val?: string | null) =>
      Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val));

    const validOrderIds = Array.from(new Set(list.map((r) => r.orderId).filter(isUuid)));
    const validItemIds = Array.from(new Set(list.map((r) => r.orderItemId).filter(isUuid)));
    const storeIdsToResolve = Array.from(
      new Set(
        list
          .filter((r) => !r.storeName || isUuid(r.storeName))
          .map((r) => r.storeId)
          .filter(Boolean),
      ),
    );

    const [orders, orderItems] = await Promise.all([
      validOrderIds.length > 0
        ? this.prisma.order.findMany({
          where: { id: { in: validOrderIds } },
          select: { id: true, code: true, paymentMethod: true, paymentStatus: true, status: true },
        })
        : Promise.resolve([]),
      validItemIds.length > 0
        ? this.prisma.orderItem.findMany({
          where: { id: { in: validItemIds } },
          select: {
            id: true,
            format: true,
            sellerOrder: { select: { requiresShipping: true, ownerUserId: true } },
          },
        })
        : Promise.resolve([]),
    ]);

    const storeNameMap = new Map<string, string>();
    await Promise.all(
      storeIdsToResolve.map(async (sid) => {
        storeNameMap.set(sid, await this.resolveStoreName(sid));
      }),
    );

    const orderMap = new Map<string, any>((orders as any[]).map((o) => [o.id, o]));
    const itemMap = new Map<string, { format?: string; requiresShipping?: boolean }>(
      (orderItems as any[]).map((it) => [
        it.id,
        {
          format: it.format,
          requiresShipping: it.sellerOrder?.requiresShipping,
        },
      ]),
    );

    return list.map((r) =>
      this.formatReturnRequest(
        r,
        orderMap.get(r.orderId),
        itemMap.get(r.orderItemId),
        r.storeName && !isUuid(r.storeName) ? r.storeName : storeNameMap.get(r.storeId),
      ),
    );
  }

  /**
   * Buyer creates a Return Request for an Order Item (Flow Đổi Trả V1)
   */
  async createReturnRequest(
    userId: string,
    orderId: string,
    orderItemId: string,
    dto: {
      type?: string;
      returnType?: any;
      reason?: any;
      reasonDetail?: string;
      evidenceImages?: string[];
      evidenceVideos?: string[];
      customerEvidence?: { images?: string[]; videos?: string[] };
      bookTitle?: string;
      bookCoverUrl?: string;
      amount?: number;
      quantity?: number;
      format?: string;
      originalFormat?: string;
      returnScope?: string;
      storeName?: string;
    },
  ) {
    const isUuid = (val?: string): boolean =>
      Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val));

    // 1. Find Order first (safe query by UUID or code)
    let masterOrder: any = null;
    if (isUuid(orderId)) {
      masterOrder = await this.prisma.order.findFirst({
        where: { id: orderId },
        include: {
          sellerOrders: { include: { items: true } },
          payments: { where: { status: 'SUCCEEDED' }, orderBy: { paidAt: 'desc' }, take: 1 },
        },
      });
    }
    if (!masterOrder) {
      masterOrder = await this.prisma.order.findFirst({
        where: { code: orderId },
        include: {
          sellerOrders: { include: { items: true } },
          payments: { where: { status: 'SUCCEEDED' }, orderBy: { paidAt: 'desc' }, take: 1 },
        },
      });
    }
    if (!masterOrder) throwNotFound(ErrorCode.ORDER_NOT_FOUND);
    if (masterOrder.userId !== userId) throwForbidden(ErrorCode.AUTHZ_NOT_OWNER);

    let targetItem: any = null;
    let targetSellerOrder: any = null;

    for (const so of masterOrder.sellerOrders || []) {
      const matchingItems = so.items.filter((it: any) => it.id === orderItemId || it.bookId === orderItemId);
      const found = matchingItems.find((it: any) => it.id === orderItemId) ||
        (matchingItems.length === 1 ? matchingItems[0] : null);
      if (found) {
        targetItem = found;
        targetSellerOrder = so;
        break;
      }
    }
    if (!targetItem) throwNotFound(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy sản phẩm trong đơn hàng');

    const masterOrderId = masterOrder.id;
    const sellerOrderId = targetSellerOrder.id;
    const itemId = targetItem.id;
    const bookId = targetItem.bookId;
    const bookTitle = targetItem.bookTitle || dto.bookTitle || 'Sản phẩm';
    const bookCoverUrl = targetItem.bookCoverUrl || dto.bookCoverUrl || null;
    const storeId = targetSellerOrder.storeId;
    const rawProvidedStoreName = String((dto as any).storeName || '')
      .replace(/\s*\(Ebook\)\s*$/i, '')
      .replace(/\s*\(Sách Giấy\)\s*$/i, '')
      .trim();
    const storeName =
      rawProvidedStoreName && !isUuid(rawProvidedStoreName)
        ? rawProvidedStoreName
        : await this.resolveStoreName(storeId);
    const quantity = targetItem.quantity;

    // Check if there is an existing return request for this item
    const originalFormat =
      targetItem.format ||
      dto.originalFormat ||
      dto.format ||
      (String(bookTitle).toLowerCase().includes('ebook') ||
        targetSellerOrder.requiresShipping === false
        ? 'DIGITAL'
        : 'PHYSICAL');
    const returnScope = originalFormat === 'BOTH' ? 'BOTH' : originalFormat;
    if (!['DIGITAL', 'PHYSICAL', 'BOTH'].includes(returnScope)) {
      throwBadRequest(ErrorCode.VALIDATION_REQUIRED, 'Phạm vi đổi trả không hợp lệ.');
    }
    const requestedScopes = returnScope === 'BOTH' ? ['BOTH'] : [returnScope];
    const evidenceImages = Array.isArray(dto.evidenceImages) ? dto.evidenceImages : dto.customerEvidence?.images || [];
    const evidenceVideos = Array.isArray(dto.evidenceVideos) ? dto.evidenceVideos : dto.customerEvidence?.videos || [];
    const evidenceDocuments = Array.isArray((dto as any).evidenceDocuments)
      ? (dto as any).evidenceDocuments
      : Array.isArray((dto as any).evidencePdfs)
        ? (dto as any).evidencePdfs
        : (dto.customerEvidence as any)?.documents || [];

    if (evidenceImages.length === 0 && evidenceVideos.length === 0 && evidenceDocuments.length === 0) {
      throwBadRequest(
        ErrorCode.VALIDATION_REQUIRED,
        'Vui lòng tải lên ít nhất 1 hình ảnh, video hoặc tệp tài liệu minh chứng trước khi gửi yêu cầu hoàn hàng.',
      );
    }

    // Ebook (DIGITAL) and Combo (BOTH) only support REFUND; only PHYSICAL supports REPLACE.
    const rawType = String(dto.type || dto.returnType || 'REFUND').toUpperCase();
    const returnType =
      originalFormat === 'BOTH' || originalFormat === 'DIGITAL'
        ? ReturnType.REFUND
        : rawType.includes('REPLACE')
          ? ReturnType.REPLACE
          : ReturnType.REFUND;

    // Determine reason
    let reason: ReturnReason = ReturnReason.NOT_AS_DESCRIBED;
    if (dto.reason === 'DAMAGED_TORN' || dto.reason === 'DAMAGED') {
      reason = ReturnReason.DAMAGED;
    } else if (dto.reason === 'OTHER') {
      reason = ReturnReason.OTHER;
    }

    const shipping = (masterOrder.shippingAddress as any) || {};
    const customerName = shipping.recipientName || shipping.fullName || 'Khách Hàng HUKI';
    const customerPhone = shipping.phone || shipping.phoneNumber || '';

    const activeRequests = await this.prisma.returnRequest.findMany({
      where: { orderItemId: itemId, status: { not: ReturnRequestStatus.REJECTED } },
    });
    if (originalFormat === 'BOTH' && activeRequests.length > 0) {
      const returnGroupId = activeRequests.find((request: any) => request.returnGroupId)?.returnGroupId;
      const existingRequests = returnGroupId
        ? await this.prisma.returnRequest.findMany({ where: { returnGroupId }, orderBy: { createdAt: 'asc' } })
        : activeRequests;
      const [firstExisting, ...componentRequests] = await this.enrichReturnRequests(existingRequests);
      return {
        ...firstExisting,
        componentRequests,
        returnGroupId: returnGroupId || firstExisting?.returnGroupId || null,
        amount: existingRequests.reduce((sum: number, request: any) => sum + Number(request.amount || 0), 0),
      };
    }
    const activeScopes = new Set<string>(
      activeRequests.flatMap((request: any) => {
        const evidence = (request.customerEvidence as any) || {};
        const scope = String(evidence.returnScope || evidence.format || originalFormat).toUpperCase();
        return scope === 'BOTH' ? ['DIGITAL', 'PHYSICAL'] : [scope];
      }),
    );
    const scopesToCreate = requestedScopes.filter((scope) => !activeScopes.has(scope));

    if (originalFormat !== 'BOTH' && activeScopes.size > 0) {
      const [existing] = await this.enrichReturnRequests(activeRequests);
      return existing;
    }
    if (scopesToCreate.length === 0) {
      const existing = activeRequests.filter((request: any) =>
        requestedScopes.some((scope) => {
          const currentScope = String(
            (request.customerEvidence as any)?.returnScope ||
            (request.customerEvidence as any)?.format ||
            originalFormat,
          ).toUpperCase();
          return currentScope === scope || currentScope === 'BOTH';
        }),
      );
      const [firstExisting] = await this.enrichReturnRequests(existing);
      return firstExisting;
    }

    const holdSeconds =
      Number(process.env.ESCROW_HOLD_DURATION_SECONDS) > 0
        ? Number(process.env.ESCROW_HOLD_DURATION_SECONDS)
        : 180;
    const successfulPaymentAt = masterOrder.payments?.[0]?.paidAt || null;
    const deliveredAt =
      targetSellerOrder.completedAt ||
      (['DELIVERED', 'COMPLETED'].includes(targetSellerOrder.status)
        ? targetSellerOrder.updatedAt
        : null);
    const isDelivered = ['DELIVERED', 'COMPLETED'].includes(targetSellerOrder.status);

    if (originalFormat === 'BOTH' && !isDelivered) {
      throwBadRequest(
        ErrorCode.REFUND_NOT_ALLOWED,
        'Combo chỉ mở yêu cầu đổi trả sau khi Sách giấy đã được giao thành công.',
      );
    }

    for (const scope of scopesToCreate) {
      if (scope === 'PHYSICAL' && !isDelivered) {
        throwBadRequest(ErrorCode.REFUND_NOT_ALLOWED, 'Chỉ có thể yêu cầu đổi trả Sách giấy sau khi đơn đã giao thành công.');
      }
      const windowStart =
        originalFormat === 'BOTH'
          ? deliveredAt
          : scope === 'DIGITAL'
            ? successfulPaymentAt
            : deliveredAt;
      if (scope === 'DIGITAL' && !windowStart) {
        throwBadRequest(ErrorCode.REFUND_NOT_ALLOWED, 'Chỉ có thể yêu cầu hoàn Ebook sau khi thanh toán thành công.');
      }
      if (!windowStart || Date.now() - new Date(windowStart).getTime() >= holdSeconds * 1000) {
        throwBadRequest(ErrorCode.REFUND_NOT_ALLOWED, 'Đã hết thời hạn yêu cầu đổi trả cho thành phần này.');
      }
    }

    const quantityValue = Number(quantity || 1);
    const returnGroupId =
      originalFormat === 'BOTH'
        ? randomUUID()
        : null;
    const itemNetAmounts = this.getItemNetAmounts(
      targetSellerOrder.items.filter((item: any) => !item.cancelledAt),
      targetSellerOrder.grandTotal,
      targetSellerOrder.shippingFee,
    );
    const components = scopesToCreate.map((scope) => {
      const requiresShipping = scope !== 'DIGITAL';
      const componentAmount = itemNetAmounts.get(targetItem.id) || 0;
      const componentReturnType =
        scope === 'DIGITAL' ? ReturnType.REFUND : returnType;
      return {
        scope,
        requiresShipping,
        amount: new Prisma.Decimal(componentAmount),
        returnType: componentReturnType,
        customerEvidence: {
          images: evidenceImages,
          videos: evidenceVideos,
          documents: evidenceDocuments,
          format: scope,
          originalFormat,
          returnScope: scope,
          requiresShipping,
          shippingMethod: requiresShipping
            ? (dto as any).shippingMethod || 'PICKUP_BY_SHIPPER'
            : 'NO_SHIPPING_REQUIRED',
          bankAccount: (dto as any).bankAccount || null,
        },
      };
    });

    const createdRequests = await this.prisma.$transaction(async (tx) => {
      const requests: Prisma.ReturnRequestGetPayload<{}>[] = [];
      for (const component of components) {
        const request = await tx.returnRequest.create({
          data: {
            orderId: masterOrderId,
            sellerOrderId,
            orderItemId: itemId,
            bookId,
            bookTitle,
            bookCoverUrl,
            storeId,
            storeName,
            userId,
            customerName,
            customerPhone,
            returnType: component.returnType,
            reason,
            reasonDetail: dto.reasonDetail || '',
            customerEvidence: component.customerEvidence,
            returnGroupId,
            returnShipmentStatus: component.scope === 'DIGITAL' ? 'NO_SHIPPING_REQUIRED' : null,
            status: ReturnRequestStatus.FORWARDED_TO_SELLER,
            amount: component.amount,
            quantity,
          },
        });
        requests.push(request);
        await tx.outboxEvent.create({
          data: {
            eventId: randomBytes(16).toString('hex'),
            type: 'RETURN_FORWARDED',
            aggregateId: masterOrderId,
            payload: {
              returnRequestId: request.id,
              returnGroupId,
              orderId: masterOrderId,
              orderCode: masterOrder.code || masterOrderId,
              sellerOrderId,
              orderItemId: itemId,
              storeId,
              storeName,
              ownerUserId: targetSellerOrder.ownerUserId,
              userId,
              bookTitle,
              format: component.scope,
              originalFormat,
              returnScope: component.scope,
              amount: Number(component.amount),
              requiresShipping: component.requiresShipping,
              status: 'FORWARDED_TO_SELLER',
            },
            status: 'PENDING',
          },
        });
        await tx.orderStatusHistory.create({
          data: {
            orderId: masterOrderId,
            sellerOrderId,
            fromStatus: 'ESCROW_HOLDING',
            toStatus: 'ESCROW_FROZEN',
            title: `Đóng băng ký quỹ phần ${component.scope === 'DIGITAL' ? 'Ebook' : 'Sách giấy'} của ${bookTitle}`,
            description: `Khách hàng gửi yêu cầu đổi trả: ${dto.reasonDetail || dto.reason || ''}`,
            actorType: 'BUYER',
            actorId: userId,
            metadata: {
              orderItemId: itemId,
              bookId,
              returnRequestId: request.id,
              returnGroupId,
              targetStatus: 'FROZEN',
              format: component.scope,
              originalFormat,
              returnScope: component.scope,
              amount: Number(component.amount),
              shippingMethod: component.customerEvidence.shippingMethod,
              bankAccount: (dto as any).bankAccount || null,
            },
          },
        });
      }
      return requests;
    });

    const formatted = createdRequests.map((request: any, index: number) =>
      this.formatReturnRequest(
        request,
        masterOrder,
        {
          format: components[index].scope,
          originalFormat,
          requiresShipping: components[index].requiresShipping,
        },
        storeName,
      ),
    );
    return {
      ...formatted[0],
      returnGroupId,
      componentRequests: formatted,
      amount: formatted.reduce((sum: number, request: any) => sum + Number(request.amount || 0), 0),
    };
  }

  /**
   * Admin Platform lists all return requests
   */
  async adminListReturnRequests(actor: BookActor, query?: { status?: string; search?: string }) {
    if (actor.role !== 'PLATFORM_ADMIN') {
      throwForbidden(ErrorCode.AUTHZ_ROLE_INSUFFICIENT, 'Chỉ Platform Admin mới có quyền truy cập');
    }

    const where: any = {};
    if (query?.status && query.status !== 'ALL') {
      const normalized = query.status.trim().toUpperCase();
      const dbStatus =
        normalized === 'WAITING_FORWARD' || normalized === 'PENDING'
          ? ReturnRequestStatus.PENDING_REVIEW
          : (normalized as ReturnRequestStatus);
      if (!Object.values(ReturnRequestStatus).includes(dbStatus)) {
        return [];
      }
      where.status = dbStatus;
    }

    if (query?.search) {
      const q = query.search.trim();
      where.OR = [
        { bookTitle: { contains: q, mode: 'insensitive' } },
        { customerName: { contains: q, mode: 'insensitive' } },
        { storeId: { contains: q, mode: 'insensitive' } },
        { orderId: { contains: q, mode: 'insensitive' } },
      ];
    }

    const list = await this.prisma.returnRequest.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    return this.enrichReturnRequests(list);
  }

  /**
   * Admin Platform forwards return request to Seller
   */
  async adminForwardReturnRequest(actor: BookActor, returnRequestId: string) {
    if (actor.role !== 'PLATFORM_ADMIN') {
      throwForbidden(ErrorCode.AUTHZ_ROLE_INSUFFICIENT, 'Chỉ Platform Admin mới có quyền chuyển tiếp');
    }

    const req = await this.prisma.returnRequest.findUnique({
      where: { id: returnRequestId },
    });

    if (!req) {
      throwNotFound(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy yêu cầu đổi trả');
    }

    const updated = await this.prisma.returnRequest.update({
      where: { id: returnRequestId },
      data: {
        status: ReturnRequestStatus.FORWARDED_TO_SELLER,
      },
    });

    const [enriched] = await this.enrichReturnRequests([updated]);
    return enriched;
  }

  /**
   * Seller lists return requests assigned to their store
   */
  async sellerListReturnRequests(actor: BookActor, query?: { status?: string; search?: string }) {
    const scope = await getSellerScope(actor);
    if (!scope.isPlatformAdmin && scope.storeIds.length === 0 && scope.ownerUserIds.length === 0) {
      throwForbidden(ErrorCode.AUTHZ_ROLE_INSUFFICIENT, 'Chỉ Người bán hoặc Platform Admin mới có quyền truy cập');
    }
    const scopeIds = Array.from(
      new Set([
        ...(scope.storeIds || []),
        ...(scope.businessIds || []),
        ...(scope.ownerUserIds || []),
      ].filter(Boolean)),
    );

    const where: any = {};
    if (!scope.isPlatformAdmin) {
      const ownedSellerOrders = actor?.sub
        ? (await (this.prisma as any).sellerOrder?.findMany?.({
            where: { ownerUserId: actor.sub },
            select: { id: true },
          })) || []
        : [];
      const ownedSellerOrderIds = ownedSellerOrders.map((so: any) => so.id).filter(Boolean);

      const orClauses: any[] = [];
      if (scopeIds.length > 0) {
        orClauses.push({ storeId: { in: scopeIds } });
      }
      if (ownedSellerOrderIds.length > 0) {
        orClauses.push({ sellerOrderId: { in: ownedSellerOrderIds } });
      }
      if (orClauses.length > 0) {
        where.AND = [{ OR: orClauses }];
      }
    }

    if (query?.status && query.status !== 'ALL') {
      const normalized = query.status.trim().toUpperCase();
      const dbStatus =
        normalized === 'PENDING'
          ? ReturnRequestStatus.FORWARDED_TO_SELLER
          : (normalized as ReturnRequestStatus);
      if (!Object.values(ReturnRequestStatus).includes(dbStatus)) {
        return [];
      }
      if (!scope.isPlatformAdmin && dbStatus === ReturnRequestStatus.PENDING_REVIEW) {
        return [];
      }
      where.status = dbStatus;
    } else {
      // Only show requests that have been forwarded to seller or beyond
      if (!scope.isPlatformAdmin) {
        where.status = {
          not: ReturnRequestStatus.PENDING_REVIEW,
        };
      }
    }

    if (query?.search) {
      const q = query.search.trim();
      where.OR = [
        { bookTitle: { contains: q, mode: 'insensitive' } },
        { customerName: { contains: q, mode: 'insensitive' } },
        { orderId: { contains: q, mode: 'insensitive' } },
      ];
    }

    const list = await this.prisma.returnRequest.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    return this.enrichReturnRequests(list);
  }

  /**
   * Seller views detail of a return request
   */
  async sellerGetReturnRequestDetail(actor: BookActor, returnRequestId: string) {
    const scope = await getSellerScope(actor);
    const req = await this.prisma.returnRequest.findUnique({
      where: { id: returnRequestId },
    });

    if (!req) {
      throwNotFound(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy yêu cầu đổi trả');
    }

    let hasPermission = scope.isPlatformAdmin;
    if (!hasPermission) {
      if (
        scope.storeIds.includes(req.storeId) ||
        scope.ownerUserIds.includes(req.storeId) ||
        scope.businessIds.includes(req.storeId) ||
        req.storeId === actor.sub
      ) {
        hasPermission = true;
      } else if (req.sellerOrderId) {
        const isUuid = (v?: string) => Boolean(v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v));
        if (isUuid(req.sellerOrderId)) {
          const so = await this.prisma.sellerOrder.findUnique({ where: { id: req.sellerOrderId } });
          if (so && (scope.storeIds.includes(so.storeId) || so.ownerUserId === actor.sub || scope.ownerUserIds.includes(so.ownerUserId))) {
            hasPermission = true;
          }
        }
      }
    }

    if (!hasPermission) {
      throwForbidden(ErrorCode.AUTHZ_ROLE_INSUFFICIENT, 'Không có quyền xem yêu cầu đổi trả này');
    }

    const [enriched] = await this.enrichReturnRequests([req]);
    return enriched;
  }

  /**
   * Auto-refund Ebook (DIGITAL) return request immediately to Buyer when Seller accepts or Admin rules BUYER_WINS.
   */
  private async completeDigitalReturnAutoRefund(
    req: any,
    linkedOrderItem: any,
    actor: BookActor,
    reasonText: string,
  ) {
    const orderId = req.orderId;
    const itemId = req.orderItemId || linkedOrderItem?.id;
    const refundAmount = Number(req.amount || linkedOrderItem?.subtotal || 0);
    if (!orderId || refundAmount <= 0) return;

    const payment = await (this.prisma as any).payment?.findFirst?.({
      where: {
        orderId,
        status: { in: [PaymentStatus.SUCCEEDED, PaymentStatus.PARTIAL_REFUND] },
      },
      orderBy: { paidAt: 'desc' },
    });

    const processedAt = new Date();
    await this.prisma.$transaction(async (tx) => {
      if (payment) {
        const existingRefund = await (tx as any).refund?.findFirst?.({
          where: {
            returnRequestId: req.id,
            status: 'SUCCEEDED',
          },
        });
        if (!existingRefund) {
          const prevAgg = await tx.refund.aggregate({
            where: { paymentId: payment.id, status: 'SUCCEEDED' },
            _sum: { amount: true },
          });
          const fullyRefunded =
            Number(prevAgg?._sum?.amount || 0) + refundAmount >= Number(payment.amount);

          await tx.refund.create({
            data: {
              orderId,
              paymentId: payment.id,
              orderItemId: itemId || null,
              returnRequestId: req.id,
              amount: new Prisma.Decimal(refundAmount),
              reason: reasonText,
              status: 'SUCCEEDED',
              provider: 'AUTO_EBOOK_RETURN_REFUND',
              requestedBy: actor.sub,
              processedAt,
              metadata: {
                returnRequestId: req.id,
                autoDigitalRefund: true,
              } as any,
            },
          });

          await tx.payment.update({
            where: { id: payment.id },
            data: {
              status: fullyRefunded ? PaymentStatus.REFUNDED : PaymentStatus.PARTIAL_REFUND,
            },
          });

          await tx.order.update({
            where: { id: orderId },
            data: {
              paymentStatus: fullyRefunded ? PaymentStatus.REFUNDED : PaymentStatus.PARTIAL_REFUND,
              ...(fullyRefunded ? { status: OrderStatus.REFUNDED } : {}),
            },
          });
        }
      }

      const sellerOrderId = req.sellerOrderId || linkedOrderItem?.sellerOrderId;
      const storeId = req.storeId || linkedOrderItem?.sellerOrder?.storeId;
      const itemNet = Math.max(0, refundAmount - Math.round(refundAmount * 0.05));
      if (storeId && itemNet > 0) {
        const wallet = await (tx as any).wallet?.findUnique?.({ where: { storeId } });
        if (wallet && Number(wallet.pendingBalance) > 0) {
          const dec = Math.min(Number(wallet.pendingBalance), itemNet);
          if (dec > 0) {
            await (tx as any).wallet?.update?.({
              where: { id: wallet.id },
              data: { pendingBalance: { decrement: dec } },
            });
          }
        }
      }

      await tx.orderStatusHistory.create({
        data: {
          orderId,
          sellerOrderId: sellerOrderId || null,
          fromStatus: 'ESCROW_FROZEN',
          toStatus: 'ESCROW_REFUNDED',
          title: `Tự động hoàn tiền Ebook cho Buyer (${refundAmount.toLocaleString('vi-VN')} ₫)`,
          description: reasonText,
          actorType: 'SYSTEM',
          actorId: actor.sub,
          metadata: {
            orderItemId: itemId,
            bookId: req.bookId,
            bookTitle: req.bookTitle,
            refundAmount,
            targetStatus: 'REFUNDED',
            returnRequestId: req.id,
            autoDigitalRefund: true,
          } as any,
        },
      });
    });

    try {
      await this.prisma.outboxEvent.create({
        data: {
          eventId: randomBytes(16).toString('hex'),
          type: 'ESCROW_STATUS_UPDATED',
          aggregateId: orderId,
          payload: {
            orderItemId: itemId,
            orderId,
            sellerOrderId: req.sellerOrderId,
            userId: req.userId,
            storeId: req.storeId,
            bookId: req.bookId,
            bookTitle: req.bookTitle,
            status: 'REFUNDED',
            amount: refundAmount,
          },
          status: 'PENDING',
        },
      });
    } catch {
      // non-blocking
    }
  }

  /**
   * Seller accepts the return request (Customer is right)
   */
  async sellerAcceptReturnRequest(actor: BookActor, returnRequestId: string) {
    const scope = await getSellerScope(actor);
    const req = await this.prisma.returnRequest.findUnique({
      where: { id: returnRequestId },
    });

    if (!req) {
      throwNotFound(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy yêu cầu đổi trả');
    }

    let hasPermission = scope.isPlatformAdmin;
    if (!hasPermission) {
      if (
        scope.storeIds.includes(req.storeId) ||
        scope.ownerUserIds.includes(req.storeId) ||
        scope.businessIds.includes(req.storeId) ||
        req.storeId === actor.sub
      ) {
        hasPermission = true;
      } else if (req.sellerOrderId) {
        const isUuid = (v?: string) => Boolean(v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v));
        if (isUuid(req.sellerOrderId)) {
          const so = await this.prisma.sellerOrder.findUnique({ where: { id: req.sellerOrderId } });
          if (so && (scope.storeIds.includes(so.storeId) || so.ownerUserId === actor.sub || scope.ownerUserIds.includes(so.ownerUserId))) {
            hasPermission = true;
          }
        }
      }
    }

    if (!hasPermission) {
      throwForbidden(ErrorCode.AUTHZ_ROLE_INSUFFICIENT, 'Không có quyền thao tác trên yêu cầu đổi trả này');
    }

    const isUuidCheck = (v?: string) =>
      Boolean(v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v));
    let linkedOrderItem: any = null;
    if (isUuidCheck(req.orderItemId)) {
      linkedOrderItem = await this.prisma.orderItem.findFirst({
        where: { id: req.orderItemId },
        include: { sellerOrder: { include: { order: true } } },
      });
    }
    const custEv = (req.customerEvidence as any) || {};
    const effectiveFormat = String(
      custEv.returnScope || custEv.format || linkedOrderItem?.format ||
      (String(req.bookTitle || '').toLowerCase().includes('ebook') ? 'DIGITAL' : 'PHYSICAL'),
    ).toUpperCase();
    const isDigitalOnly = effectiveFormat === 'DIGITAL' || (!custEv.returnScope && linkedOrderItem?.sellerOrder?.requiresShipping === false && effectiveFormat !== 'BOTH');
    const hasDigitalPart = effectiveFormat === 'DIGITAL';

    const updated = await this.prisma.returnRequest.update({
      where: { id: returnRequestId },
      data: {
        status: isDigitalOnly ? ReturnRequestStatus.REFUNDED : ReturnRequestStatus.SELLER_ACCEPTED,
        returnShipmentStatus: isDigitalOnly ? 'NO_SHIPPING_REQUIRED' : 'PENDING_PICKUP',
      },
    });

    // If Ebook (or Combo with Ebook) is accepted for return, revoke DRM bookAccess immediately
    if (hasDigitalPart && req.bookId && req.userId) {
      try {
        await this.prisma.bookAccess?.updateMany({
          where: { userId: req.userId, bookId: req.bookId },
          data: { status: 'REVOKED', updatedAt: new Date() },
        });
      } catch {
        // non-blocking
      }
    }

    // Ebook: Shop đồng ý => Tự động hoàn tiền về Buyer ngay (không cần Shipper)
    if (isDigitalOnly) {
      await this.completeDigitalReturnAutoRefund(updated, linkedOrderItem, actor, 'Shop đồng ý hoàn Ebook — hệ thống tự động hoàn tiền về Buyer');
    }

    try {
      await this.prisma.outboxEvent.create({
        data: {
          eventId: randomBytes(16).toString('hex'),
          type: 'RETURN_SELLER_ACCEPTED',
          aggregateId: req.orderId,
          payload: {
            returnRequestId: req.id,
            returnGroupId: req.returnGroupId || null,
            orderId: req.orderId,
            orderCode: linkedOrderItem?.sellerOrder?.order?.code || req.orderId,
            sellerOrderId: req.sellerOrderId,
            storeId: req.storeId,
            ownerUserId: linkedOrderItem?.sellerOrder?.ownerUserId || actor.sub,
            userId: req.userId,
            bookTitle: req.bookTitle,
            format: effectiveFormat,
            originalFormat: custEv.originalFormat || linkedOrderItem?.format || effectiveFormat,
            returnScope: effectiveFormat,
            amount: Number(req.amount || 0),
            requiresShipping: !isDigitalOnly,
            status: 'SELLER_ACCEPTED',
          },
          status: 'PENDING',
        },
      });
      if (!isDigitalOnly) {
        await this.prisma.outboxEvent.create({
          data: {
            eventId: randomBytes(16).toString('hex'),
            type: 'SHIPPER_AVAILABLE_ORDER_BROADCAST',
            aggregateId: req.orderId,
            payload: {
              returnRequestId: req.id,
              returnGroupId: req.returnGroupId || null,
              orderId: req.orderId,
              orderType: 'RETURN',
              format: effectiveFormat,
              originalFormat: custEv.originalFormat || linkedOrderItem?.format || effectiveFormat,
              returnScope: effectiveFormat,
              amount: Number(req.amount || 0),
              requiresShipping: !isDigitalOnly,
              status: 'AVAILABLE',
            },
            status: 'PENDING',
          },
        });
      }
    } catch {
      // safe fallback
    }

    try {
      await this.prisma.orderStatusHistory.create({
        data: {
          orderId: req.orderId,
          sellerOrderId: req.sellerOrderId,
          fromStatus: req.status,
          toStatus: 'RETURN_ACCEPTED',
          title: isDigitalOnly
            ? 'Shop đã đồng ý hoàn tiền Ebook (Chờ Sàn hoàn tiền)'
            : effectiveFormat === 'BOTH'
              ? 'Shop đã đồng ý yêu cầu hoàn toàn bộ Combo'
              : 'Shop đã đồng ý yêu cầu đổi trả / hoàn tiền',
          description: isDigitalOnly
            ? 'Người bán đã chấp thuận hoàn tiền Ebook. Đã chuyển sang trạng thái Chờ hoàn tiền tại Sàn HUKI (không cần bưu tá thu hồi).'
            : effectiveFormat === 'BOTH'
              ? 'Buyer cần gửi trả sách giấy của Combo. Admin chỉ hoàn toàn bộ Combo sau khi Shipper giao về và Shop xác nhận đã nhận.'
              : 'Người bán đã chấp thuận yêu cầu. Đang điều phối Bưu tá HuKi Express đến nhận sách hoàn tại nhà khách hàng.',
          actorType: 'SELLER',
          actorId: actor.sub,
          metadata: {
            returnRequestId: req.id,
            returnGroupId: req.returnGroupId || null,
            orderItemId: req.orderItemId,
            bookId: req.bookId,
            bookTitle: req.bookTitle,
            format: effectiveFormat,
            originalFormat: custEv.originalFormat || linkedOrderItem?.format || effectiveFormat,
            returnScope: effectiveFormat,
            amount: Number(req.amount || 0),
            returnShipmentStatus: isDigitalOnly ? 'NO_SHIPPING_REQUIRED' : 'PENDING_PICKUP',
            status: isDigitalOnly ? 'NO_SHIPPING_REQUIRED' : 'PENDING_PICKUP',
          },
        },
      });
    } catch (histErr) {
      console.warn('Could not record status history for seller accept return:', histErr);
    }

    const [enriched] = await this.enrichReturnRequests([updated]);
    return enriched;
  }

  /**
   * Seller dispatches / pings shipper to pick up return from customer
   */
  async sellerDispatchShipper(
    actor: BookActor,
    returnRequestId: string,
    dto?: { note?: string; scheduledTime?: string },
  ) {
    const scope = await getSellerScope(actor);
    const req = await this.prisma.returnRequest.findUnique({
      where: { id: returnRequestId },
    });

    if (!req) {
      throwNotFound(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy yêu cầu đổi trả');
    }

    let hasPermission = scope.isPlatformAdmin;
    if (!hasPermission) {
      if (
        scope.storeIds.includes(req.storeId) ||
        scope.ownerUserIds.includes(req.storeId) ||
        scope.businessIds.includes(req.storeId) ||
        req.storeId === actor.sub
      ) {
        hasPermission = true;
      } else if (req.sellerOrderId) {
        const isUuid = (v?: string) => Boolean(v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v));
        if (isUuid(req.sellerOrderId)) {
          const so = await this.prisma.sellerOrder.findUnique({ where: { id: req.sellerOrderId } });
          if (so && (scope.storeIds.includes(so.storeId) || so.ownerUserId === actor.sub || scope.ownerUserIds.includes(so.ownerUserId))) {
            hasPermission = true;
          }
        }
      }
    }

    if (!hasPermission) {
      throwForbidden(ErrorCode.AUTHZ_ROLE_INSUFFICIENT, 'Không có quyền thao tác trên yêu cầu đổi trả này');
    }

    const returnEvidence = (req.customerEvidence as any) || {};
    const returnScope = String(returnEvidence.returnScope || returnEvidence.format || '').toUpperCase();
    if (returnScope === 'DIGITAL' || returnEvidence.requiresShipping === false) {
      throwBadRequest(ErrorCode.VALIDATION_REQUIRED, 'Yêu cầu Ebook không thuộc luồng thu hồi bằng Shipper.');
    }
    if (
      req.status !== ReturnRequestStatus.SELLER_ACCEPTED &&
      req.status !== ReturnRequestStatus.ARBITRATED_BUYER_WINS
    ) {
      throwConflict(ErrorCode.REFUND_NOT_ALLOWED, 'Yêu cầu chưa được chấp thuận để điều phối thu hồi.');
    }

    const updated = await this.prisma.returnRequest.update({
      where: { id: returnRequestId },
      data: {
        returnShipmentStatus: 'PENDING_PICKUP',
      },
    });

    try {
      await this.prisma.orderStatusHistory.create({
        data: {
          orderId: req.orderId,
          sellerOrderId: req.sellerOrderId,
          fromStatus: req.status,
          toStatus: 'RETURN_ACCEPTED',
          title: 'Shop đã gửi lệnh điều phối bưu tá thu hồi sách',
          description: dto?.note
            ? `Shop dặn dò bưu tá HuKi Express: "${dto.note}"`
            : 'Shop đã gửi thông báo điều phối bưu tá HuKi Express đến nhận sách hoàn tại nhà khách hàng.',
          actorType: 'SELLER',
          actorId: actor.sub,
          metadata: {
            returnRequestId: req.id,
            returnGroupId: req.returnGroupId || null,
            bookId: req.bookId,
            bookTitle: req.bookTitle,
            format: returnScope || returnEvidence.format,
            originalFormat: returnEvidence.originalFormat,
            returnScope,
            amount: Number(req.amount || 0),
            status: 'PENDING_PICKUP',
            driverNote: dto?.note || '',
          },
        },
      });
    } catch (histErr) {
      console.warn('Could not record status history for dispatch shipper:', histErr);
    }

    try {
      await this.prisma.outboxEvent.create({
        data: {
          eventId: randomBytes(16).toString('hex'),
          type: 'RETURN_SELLER_ACCEPTED',
          aggregateId: req.orderId,
          payload: {
            returnRequestId: req.id,
            returnGroupId: req.returnGroupId || null,
            orderId: req.orderId,
            sellerOrderId: req.sellerOrderId,
            format: returnScope || returnEvidence.format,
            originalFormat: returnEvidence.originalFormat,
            returnScope,
            amount: Number(req.amount || 0),
            requiresShipping: true,
            status: 'SELLER_ACCEPTED',
            note: dto?.note || '',
          },
          status: 'PENDING',
        },
      });
      await this.prisma.outboxEvent.create({
        data: {
          eventId: randomBytes(16).toString('hex'),
          type: 'SHIPPER_AVAILABLE_ORDER_BROADCAST',
          aggregateId: req.orderId,
          payload: {
            returnRequestId: req.id,
            returnGroupId: req.returnGroupId || null,
            orderId: req.orderId,
            orderType: 'RETURN',
            format: returnScope || returnEvidence.format,
            originalFormat: returnEvidence.originalFormat,
            returnScope,
            amount: Number(req.amount || 0),
            note: dto?.note || '',
          },
          status: 'PENDING',
        },
      });
    } catch {
      // safe fallback
    }

    return this.formatReturnRequest(updated);
  }

  /**
   * Seller confirms returned item was received at warehouse (1-click confirmation)
   */
  async sellerConfirmReturnReceipt(actor: BookActor, returnRequestId: string) {
    const scope = await getSellerScope(actor);
    const req = await this.prisma.returnRequest.findUnique({
      where: { id: returnRequestId },
    });

    if (!req) {
      throwNotFound(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy yêu cầu đổi trả');
    }

    let hasPermission = scope.isPlatformAdmin;
    if (!hasPermission) {
      if (
        scope.storeIds.includes(req.storeId) ||
        scope.ownerUserIds.includes(req.storeId) ||
        scope.businessIds.includes(req.storeId) ||
        req.storeId === actor.sub
      ) {
        hasPermission = true;
      } else if (req.sellerOrderId) {
        const isUuid = (v?: string) => Boolean(v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v));
        if (isUuid(req.sellerOrderId)) {
          const so = await this.prisma.sellerOrder.findUnique({ where: { id: req.sellerOrderId } });
          if (so && (scope.storeIds.includes(so.storeId) || so.ownerUserId === actor.sub || scope.ownerUserIds.includes(so.ownerUserId))) {
            hasPermission = true;
          }
        }
      }
    }

    if (!hasPermission) {
      throwForbidden(ErrorCode.AUTHZ_ROLE_INSUFFICIENT, 'Không có quyền thao tác trên yêu cầu đổi trả này');
    }

    if (
      req.status !== ReturnRequestStatus.SELLER_ACCEPTED &&
      req.status !== ReturnRequestStatus.ARBITRATED_BUYER_WINS
    ) {
      throwConflict(ErrorCode.REFUND_NOT_ALLOWED, 'Yêu cầu chưa đủ điều kiện để xác nhận hàng hoàn.');
    }

    const returnEvidence = (req.customerEvidence as any) || {};
    const returnScope = String(returnEvidence.returnScope || returnEvidence.format || '').toUpperCase();
    if (returnScope === 'DIGITAL' || returnEvidence.requiresShipping === false) {
      throwBadRequest(ErrorCode.VALIDATION_REQUIRED, 'Yêu cầu Ebook không cần xác nhận nhận hàng tại Shop.');
    }

    const shipmentStatus = req.returnShipmentStatus || req.replacementStatus;
    if (shipmentStatus !== 'RETURNED_TO_STORE' && shipmentStatus !== 'STORE_RECEIVED') {
      throwConflict(ErrorCode.REFUND_NOT_ALLOWED, 'Shipper chưa xác nhận giao sách hoàn về Shop.');
    }

    if (req.sellerReceivedAt || shipmentStatus === 'STORE_RECEIVED') {
      const [enriched] = await this.enrichReturnRequests([req]);
      return enriched;
    }

    const receivedAt = new Date();

    const isReplacement = req.returnType === ReturnType.REPLACE;
    const updated = await this.prisma.returnRequest.update({
      where: { id: returnRequestId },
      data: {
        returnShipmentStatus: 'STORE_RECEIVED',
        sellerReceivedAt: receivedAt,
        sellerReceivedBy: actor.sub,
        ...(isReplacement
          ? {
              status: ReturnRequestStatus.REPLACED,
              replacementStatus: 'DELIVERED',
              replacementDeliveredAt: receivedAt,
            }
          : {}),
      },
    });

    // Nếu là đơn đổi hàng 0đ: khi Shop đã nhận lại sách cũ, giải phóng tiền đóng băng của đơn gốc về Seller
    if (isReplacement) {
      try {
        await this.prisma.orderStatusHistory.create({
          data: {
            orderId: req.orderId,
            sellerOrderId: req.sellerOrderId,
            fromStatus: 'ESCROW_FROZEN',
            toStatus: 'ESCROW_UNFROZEN',
            title: 'Mở đóng băng ký quỹ đơn gốc (Hoàn tất đổi hàng 1-1)',
            description: `Khách đã nhận sách đổi 0đ và Shop đã nhận lại sách cũ "${req.bookTitle}". Tiền ký quỹ đơn gốc được giải ngân bình thường cho Seller.`,
            actorType: 'SYSTEM',
            actorId: actor?.sub || 'system_replacement',
            metadata: {
              returnRequestId: req.id,
              ruling: 'REPLACEMENT_COMPLETED',
              unfrozenAt: receivedAt.toISOString(),
            },
          },
        });
      } catch {}
    }

    // Sổ cái OrderStatusHistory
    try {
      await this.prisma.orderStatusHistory.create({
        data: {
          orderId: req.orderId,
          sellerOrderId: req.sellerOrderId,
          fromStatus: 'RETURN_DELIVERED_TO_STORE',
          toStatus: 'RETURN_STORE_RECEIVED',
          title: `Chủ Shop đã xác nhận nhận sách hoàn về kho`,
          description: `Chủ Shop đã kiểm tra và xác nhận nhận lại ấn phẩm "${req.bookTitle}" vào kho. Yêu cầu đang chờ Admin xử lý khoản hoàn.`,
          actorType: 'SELLER',
          actorId: actor?.sub || 'seller_system',
          metadata: {
            returnRequestId: req.id,
            bookId: req.bookId,
            bookTitle: req.bookTitle,
            type: req.returnType,
            returnShipmentStatus: 'STORE_RECEIVED',
            sellerReceivedAt: receivedAt.toISOString(),
          },
        },
      });
    } catch (histErr) {
      console.warn('Could not record OrderStatusHistory for return receipt:', histErr);
    }

    try {
      const parentOrder = await this.prisma.order.findUnique({
        where: { id: req.orderId },
        select: { code: true },
      });
      await this.prisma.outboxEvent.create({
        data: {
          eventId: randomBytes(16).toString('hex'),
          type: 'RETURN_STORE_RECEIVED',
          aggregateId: req.orderId,
          payload: {
            returnRequestId: req.id,
            orderId: req.orderId,
            orderCode: parentOrder?.code || req.orderId,
            sellerOrderId: req.sellerOrderId,
            orderItemId: req.orderItemId,
            storeId: req.storeId,
            ownerUserId: actor?.sub || null,
            userId: req.userId,
            bookTitle: req.bookTitle,
            returnShipmentStatus: 'STORE_RECEIVED',
            sellerReceivedAt: receivedAt.toISOString(),
          },
          status: 'PENDING',
        },
      });
    } catch {
      // non-blocking outbox
    }

    return this.formatReturnRequest(updated);
  }

  /**
   * Seller disputes the return request with evidence
   */
  async sellerDisputeReturnRequest(
    actor: BookActor,
    returnRequestId: string,
    dto: {
      reason?: string;
      evidenceImages?: string[];
      evidenceVideos?: string[];
      evidenceDocuments?: string[];
      evidencePdfs?: string[];
      evidence?: { images?: string[]; videos?: string[]; documents?: string[]; note?: string };
    },
  ) {
    const scope = await getSellerScope(actor);
    const req = await this.prisma.returnRequest.findUnique({
      where: { id: returnRequestId },
    });

    if (!req) {
      throwNotFound(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy yêu cầu đổi trả');
    }

    let hasPermission = scope.isPlatformAdmin;
    if (!hasPermission) {
      if (
        scope.storeIds.includes(req.storeId) ||
        scope.ownerUserIds.includes(req.storeId) ||
        scope.businessIds.includes(req.storeId) ||
        req.storeId === actor.sub
      ) {
        hasPermission = true;
      } else if (req.sellerOrderId) {
        const isUuid = (v?: string) => Boolean(v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v));
        if (isUuid(req.sellerOrderId)) {
          const so = await this.prisma.sellerOrder.findUnique({ where: { id: req.sellerOrderId } });
          if (so && (scope.storeIds.includes(so.storeId) || so.ownerUserId === actor.sub || scope.ownerUserIds.includes(so.ownerUserId))) {
            hasPermission = true;
          }
        }
      }
    }

    if (!hasPermission) {
      throwForbidden(ErrorCode.AUTHZ_ROLE_INSUFFICIENT, 'Không có quyền thao tác trên yêu cầu đổi trả này');
    }

    const sellerEvidence = {
      images: Array.isArray(dto.evidenceImages) ? dto.evidenceImages : dto.evidence?.images || [],
      videos: Array.isArray(dto.evidenceVideos) ? dto.evidenceVideos : dto.evidence?.videos || [],
      documents: Array.isArray(dto.evidenceDocuments)
        ? dto.evidenceDocuments
        : Array.isArray(dto.evidencePdfs)
          ? dto.evidencePdfs
          : dto.evidence?.documents || [],
      note: dto.reason || dto.evidence?.note || '',
    };

    const updated = await this.prisma.returnRequest.update({
      where: { id: returnRequestId },
      data: {
        sellerEvidence,
        status: ReturnRequestStatus.SELLER_DISPUTED,
      },
    });

    try {
      const parentOrd = await this.prisma.order.findFirst({
        where: { id: req.orderId },
        select: { code: true },
      }).catch(() => null);
      await this.prisma.outboxEvent.create({
        data: {
          eventId: randomBytes(16).toString('hex'),
          type: 'RETURN_SELLER_DISPUTED',
          aggregateId: req.orderId,
          payload: {
            returnRequestId: req.id,
            orderId: req.orderId,
            orderCode: parentOrd?.code || req.orderId,
            sellerOrderId: req.sellerOrderId,
            storeId: req.storeId,
            ownerUserId: actor.sub,
            userId: req.userId,
            bookTitle: req.bookTitle,
            format: ((req.customerEvidence as any)?.originalFormat || (req.customerEvidence as any)?.format || 'PHYSICAL'),
            originalFormat: (req.customerEvidence as any)?.originalFormat || 'PHYSICAL',
            returnScope: (req.customerEvidence as any)?.returnScope || (req.customerEvidence as any)?.format || 'PHYSICAL',
            amount: Number(req.amount || 0),
            type: req.returnType,
            requiresShipping: (req.customerEvidence as any)?.requiresShipping !== false,
            reason: sellerEvidence.note,
            status: 'SELLER_DISPUTED',
          },
          status: 'PENDING',
        },
      });
    } catch {
      // safe fallback
    }

    const [enriched] = await this.enrichReturnRequests([updated]);
    return enriched;
  }

  /**
   * Admin Platform arbitrates dispute (BUYER_WINS or SELLER_WINS)
   */
  async adminArbitrateReturnRequest(
    actor: BookActor,
    returnRequestId: string,
    dto: { ruling: 'BUYER_WINS' | 'SELLER_WINS'; notes?: string; reason?: string },
  ) {
    if (actor.role !== 'PLATFORM_ADMIN') {
      throwForbidden(ErrorCode.AUTHZ_ROLE_INSUFFICIENT, 'Chỉ Platform Admin mới có quyền phân xử');
    }

    if (dto.ruling !== 'BUYER_WINS' && dto.ruling !== 'SELLER_WINS') {
      throwBadRequest(ErrorCode.VALIDATION_REQUIRED, 'Phán quyết chỉ chấp nhận BUYER_WINS (Khách thắng) hoặc SELLER_WINS (Shop thắng).');
    }

    const req = await this.prisma.returnRequest.findUnique({
      where: { id: returnRequestId },
    });

    if (!req) {
      throwNotFound(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy yêu cầu đổi trả');
    }

    const isUuidCheck = (v?: string) =>
      Boolean(v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v));
    let linkedItem: any = null;
    if (isUuidCheck(req.orderItemId)) {
      linkedItem = await this.prisma.orderItem.findFirst({
        where: { id: req.orderItemId },
        include: { sellerOrder: { include: { order: true } } },
      });
    }
    const parentOrder =
      linkedItem?.sellerOrder?.order ||
      (isUuidCheck(req.orderId)
        ? await this.prisma.order.findUnique({ where: { id: req.orderId } })
        : null);

    const custEv = (req.customerEvidence as any) || {};
    const hasExplicitComboFormat =
      linkedItem?.format === 'BOTH' ||
      String(custEv.returnScope || custEv.format || '').toUpperCase() === 'BOTH';
    const inferredDigitalLegacy =
      linkedItem?.format === 'DIGITAL' ||
      (!hasExplicitComboFormat &&
        (linkedItem?.sellerOrder?.requiresShipping === false ||
          custEv.requiresShipping === false ||
          String(req.bookTitle || '').toLowerCase().includes('ebook')));
    const originalFormat = linkedItem?.format || custEv.originalFormat || (inferredDigitalLegacy ? 'DIGITAL' : 'PHYSICAL');
    const returnScope = String(custEv.returnScope || custEv.format || originalFormat).toUpperCase();
    const isDigital =
      returnScope === 'DIGITAL' ||
      (returnScope !== 'BOTH' &&
        !custEv.returnScope &&
        !custEv.format &&
        inferredDigitalLegacy);

    const newStatus =
      dto.ruling === 'BUYER_WINS'
        ? (isDigital ? ReturnRequestStatus.REFUNDED : ReturnRequestStatus.ARBITRATED_BUYER_WINS)
        : ReturnRequestStatus.ARBITRATED_SELLER_WINS;

    const rulingNotes = dto.notes || dto.reason || '';

    const updated = await this.prisma.returnRequest.update({
      where: { id: returnRequestId },
      data: {
        status: newStatus,
        returnShipmentStatus:
          dto.ruling === 'BUYER_WINS'
            ? (isDigital ? 'NO_SHIPPING_REQUIRED' : 'PENDING_PICKUP')
            : 'REJECTED',
        arbitrationRuling: dto.ruling,
        arbitrationNotes: rulingNotes,
        arbitratedBy: actor.email || actor.sub,
        arbitratedAt: new Date(),
      },
    });

    if (dto.ruling === 'BUYER_WINS') {
      try {
        const targetUserId = parentOrder?.userId || req.userId;
        if (isDigital && targetUserId && req.bookId) {
          await this.prisma.bookAccess?.updateMany({
            where: {
              userId: targetUserId,
              bookId: req.bookId,
            },
            data: {
              status: 'REVOKED',
              updatedAt: new Date(),
            },
          });
        }
      } catch (err) {
        console.warn('Could not revoke book access on buyer dispute win:', err);
      }
      if (isDigital) {
        await this.completeDigitalReturnAutoRefund(
          updated,
          linkedItem,
          actor,
          `Trọng tài phán quyết Buyer thắng cho Ebook — hệ thống tự động hoàn tiền về Buyer`,
        );
      }
      try {
        await this.prisma.orderStatusHistory.create({
          data: {
            orderId: req.orderId,
            sellerOrderId: req.sellerOrderId,
            fromStatus: 'ESCROW_FROZEN',
            toStatus: 'RULING_BUYER_WINS',
            title: `Trọng tài Sàn phán quyết: Người mua thắng kiện (Chờ hoàn tiền Buyer)`,
            description: `Admin phán quyết: ${rulingNotes}`,
            actorType: 'ADMIN',
            actorId: actor.sub,
            metadata: {
              orderItemId: req.orderItemId,
              returnRequestId: req.id,
              ruling: 'BUYER_WINS',
              format: isDigital ? 'DIGITAL' : 'PHYSICAL',
              targetStatus: 'FROZEN',
            },
          },
        });
      } catch (err) {
        console.warn('Could not record status history for buyer win ruling:', err);
      }

      if (!isDigital) {
        try {
          await this.prisma.outboxEvent.create({
            data: {
              eventId: randomBytes(16).toString('hex'),
              type: 'SHIPPER_AVAILABLE_ORDER_BROADCAST',
              aggregateId: req.orderId,
              payload: {
                returnRequestId: req.id,
                orderId: req.orderId,
                orderType: 'RETURN',
                status: 'AVAILABLE',
              },
              status: 'PENDING',
            },
          });
        } catch {
          // non-blocking
        }
      }
    } else if (dto.ruling === 'SELLER_WINS') {
      // Check if funds are in platform escrow and not yet settled to Seller wallet -> disburse immediately!
      let disbursedToSeller = false;
      try {
        if (linkedItem && linkedItem.sellerOrder) {
          const isOnlinePaid =
            parentOrder?.paymentMethod !== PaymentMethod.COD &&
            parentOrder?.paymentStatus === PaymentStatus.SUCCEEDED;
          const codRemitHist =
            parentOrder?.paymentMethod === PaymentMethod.COD
              ? await this.prisma.orderStatusHistory.findFirst({
                where: { orderId: req.orderId, toStatus: 'COD_REMITTANCE' },
              })
              : null;
          const hasEscrowFunds = isOnlinePaid || Boolean((parentOrder as any)?.isCodRemitted || codRemitHist);

          const existingWalletRelease = await this.prisma.walletTransaction.findFirst({
            where: {
              OR: [
                { referenceType: 'ORDER_ESCROW_RELEASE', referenceId: linkedItem.id },
                { referenceId: linkedItem.sellerOrder.id, type: { in: ['CREDIT_AVAILABLE', 'MOVE_PENDING_TO_AVAILABLE'] } },
              ],
            },
          });

          if (hasEscrowFunds && !existingWalletRelease) {
            const subtotal = Number(req.amount || linkedItem.subtotal || 0);
            const platformFee = Math.round(subtotal * 0.05);
            const affComm = await (this.prisma as any).affiliateCommission?.aggregate?.({
              where: {
                orderId: req.orderId,
                storeId: linkedItem.sellerOrder.storeId,
                status: { in: ['PENDING', 'HOLDING', 'AVAILABLE'] },
                OR: [{ orderItemId: linkedItem.id }, { bookId: linkedItem.bookId }],
              },
              _sum: { commissionAmount: true },
            });
            const affiliateFee = Number(affComm?._sum?.commissionAmount || 0);
            const sellerNet = Math.max(0, subtotal - platformFee - affiliateFee);
            const targetStoreId = linkedItem.sellerOrder.storeId;
            const targetOwnerId = linkedItem.sellerOrder.ownerUserId;

            await this.prisma.$transaction(async (tx) => {
              const wallet = await tx.wallet.upsert({
                where: { storeId: targetStoreId },
                create: {
                  storeId: targetStoreId,
                  ownerUserId: targetOwnerId,
                  availableBalance: sellerNet,
                  pendingBalance: 0,
                  frozenBalance: 0,
                  currency: 'VND',
                },
                update: {
                  availableBalance: { increment: sellerNet },
                },
              });
              const availableAfter = Number(wallet.availableBalance);
              const availableBefore = availableAfter - sellerNet;
              await tx.walletTransaction.create({
                data: {
                  walletId: wallet.id,
                  type: 'CREDIT_AVAILABLE',
                  amount: sellerNet,
                  availableBefore,
                  availableAfter,
                  pendingBefore: Number(wallet.pendingBalance),
                  pendingAfter: Number(wallet.pendingBalance),
                  frozenBefore: Number(wallet.frozenBalance),
                  frozenAfter: Number(wallet.frozenBalance),
                  description: `Sàn giải ngân sau phán quyết Shop thắng kiện: ${req.bookTitle} - Đơn #${parentOrder?.code || req.orderId} (+${sellerNet.toLocaleString('vi-VN')} ₫)`,
                  referenceType: 'ORDER_ESCROW_RELEASE',
                  referenceId: linkedItem.id,
                },
              });
              await tx.orderStatusHistory.create({
                data: {
                  orderId: req.orderId,
                  sellerOrderId: req.sellerOrderId,
                  fromStatus: 'ESCROW_FROZEN',
                  toStatus: 'ESCROW_RELEASED',
                  title: `Trọng tài Sàn phán quyết: Shop thắng kiện & Đã giải ngân về Ví Shop`,
                  description: `Admin phán quyết: ${rulingNotes}. Doanh thu ròng 95% (+${sellerNet.toLocaleString('vi-VN')} ₫) đã chuyển vào Ví người bán.`,
                  actorType: 'ADMIN',
                  actorId: actor.sub,
                  metadata: {
                    orderItemId: req.orderItemId,
                    returnRequestId: req.id,
                    ruling: 'SELLER_WINS',
                    targetStatus: 'RELEASED',
                    sellerNet,
                  },
                },
              });
            });
            disbursedToSeller = true;
          }
        }
      } catch (err) {
        console.warn('Could not auto-disburse seller wallet on SELLER_WINS:', err);
      }

      if (!disbursedToSeller) {
        try {
          await this.prisma.orderStatusHistory.create({
            data: {
              orderId: req.orderId,
              sellerOrderId: req.sellerOrderId,
              fromStatus: 'ESCROW_FROZEN',
              toStatus: 'RULING_SELLER_WINS',
              title: `Mở đóng băng dòng tiền do Shop thắng trọng tài`,
              description: `Admin phán quyết: ${rulingNotes}`,
              actorType: 'ADMIN',
              actorId: actor.sub,
              metadata: {
                orderItemId: req.orderItemId,
                returnRequestId: req.id,
                ruling: 'SELLER_WINS',
                targetStatus: 'RELEASED',
              },
            },
          });
        } catch (err) {
          console.warn('Could not record status history for unfreeze:', err);
        }
      }
    }

    try {
      await this.prisma.outboxEvent.create({
        data: {
          eventId: randomBytes(16).toString('hex'),
          type: 'DISPUTE_ARBITRATED',
          aggregateId: req.orderId,
          payload: {
            returnRequestId: req.id,
            returnGroupId: req.returnGroupId || null,
            disputeId: req.id,
            orderId: req.orderId,
            orderCode: parentOrder?.code || req.orderId,
            sellerOrderId: req.sellerOrderId,
            orderItemId: req.orderItemId,
            storeId: req.storeId,
            ownerUserId: linkedItem?.sellerOrder?.ownerUserId || null,
            userId: req.userId,
            bookTitle: req.bookTitle,
            format: originalFormat,
            originalFormat,
            returnScope,
            amount: Number(req.amount || 0),
            type: req.returnType,
            requiresShipping: returnScope !== 'DIGITAL',
            ruling: dto.ruling,
            notes: rulingNotes,
            status: newStatus,
          },
          status: 'PENDING',
        },
      });
    } catch {
      // non-blocking outbox
    }

    const [enriched] = await this.enrichReturnRequests([updated]);
    return enriched;
  }

  /**
   * Seller ships replacement order item
   */
  async sellerShipReplacement(
    actor: BookActor,
    returnRequestId: string,
    dto: { carrier: string; trackingCode: string },
  ) {
    const scope = await getSellerScope(actor);
    const req = await this.prisma.returnRequest.findUnique({
      where: { id: returnRequestId },
    });

    if (!req) {
      throwNotFound(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy yêu cầu đổi trả');
    }

    if (!scope.isPlatformAdmin && !scope.storeIds.includes(req.storeId) && !scope.ownerUserIds.includes(req.storeId)) {
      throwForbidden(ErrorCode.AUTHZ_ROLE_INSUFFICIENT, 'Không có quyền thao tác');
    }

    if (req.returnType !== ReturnType.REPLACE) {
      throwBadRequest(ErrorCode.VALIDATION_REQUIRED, 'Yêu cầu này không thuộc luồng gửi hàng thay thế.');
    }
    if (
      req.status !== ReturnRequestStatus.SELLER_ACCEPTED &&
      req.status !== ReturnRequestStatus.ARBITRATED_BUYER_WINS
    ) {
      throwConflict(ErrorCode.REFUND_NOT_ALLOWED, 'Yêu cầu chưa được chấp thuận gửi hàng thay thế.');
    }

    if (req.replacementTrackingCode?.startsWith('ORD-RPL-')) {
      return this.formatReturnRequest(req);
    }

    const resolvedCarrier = dto.carrier?.trim() || 'HuKi Express';
    const rplOrderCode = `ORD-RPL-${req.id.replace(/-/g, '').slice(0, 8).toUpperCase()}`;

    const [origOrder, origSellerOrder] = await Promise.all([
      this.prisma.order.findUnique({ where: { id: req.orderId } }),
      this.prisma.sellerOrder.findUnique({ where: { id: req.sellerOrderId } }),
    ]);

    const updated = await this.prisma.$transaction(async (tx) => {
      const existingOrder = await tx.order.findUnique({ where: { code: rplOrderCode } });
      if (!existingOrder) {
        const createdOrder = await tx.order.create({
          data: {
            code: rplOrderCode,
            userId: origOrder?.userId || req.userId,
            idempotencyKey: `rpl-${req.id}`,
            itemSubtotal: 0,
            shippingTotal: 0,
            discountTotal: 0,
            grandTotal: 0,
            paymentMethod: PaymentMethod.ONLINE_PAYMENT,
            paymentStatus: PaymentStatus.SUCCEEDED,
            status: OrderStatus.PROCESSING,
            shippingAddress: (origOrder?.shippingAddress as any) ?? {},
            note: `Đơn đổi hàng 0đ từ yêu cầu #${req.id.slice(0, 8)}`,
          },
        });

        const createdSellerOrder = await tx.sellerOrder.create({
          data: {
            orderId: createdOrder.id,
            code: `${rplOrderCode}-S1`,
            storeId: origSellerOrder?.storeId || req.storeId,
            ownerUserId: origSellerOrder?.ownerUserId || actor.sub,
            requiresShipping: true,
            itemSubtotal: 0,
            shippingFee: 0,
            grandTotal: 0,
            status: SellerOrderStatus.PENDING_CONFIRMATION,
            carrier: resolvedCarrier,
          },
        });

        await tx.orderItem.create({
          data: {
            sellerOrderId: createdSellerOrder.id,
            bookId: req.bookId,
            bookTitle: `[ĐỔI HÀNG 0Đ] ${req.bookTitle}`,
            bookCoverUrl: req.bookCoverUrl,
            format: 'PHYSICAL',
            quantity: req.quantity || 1,
            unitPrice: 0,
            subtotal: 0,
            netAmount: 0,
            physicalAmount: 0,
            digitalAmount: 0,
          },
        });

        await tx.orderStatusHistory.create({
          data: {
            orderId: createdOrder.id,
            sellerOrderId: createdSellerOrder.id,
            fromStatus: 'CREATED',
            toStatus: 'PENDING_CONFIRMATION',
            title: 'Khởi tạo đơn đổi hàng 0đ',
            description: `Đơn đổi hàng 0đ thay thế cho đơn gốc #${origOrder?.code || req.orderId}.`,
            actorType: 'SELLER',
            actorId: actor.sub,
            metadata: {
              isReplacementOrder: true,
              sourceReturnRequestId: req.id,
              sourceOrderId: req.orderId,
            },
          },
        });
      }

      return tx.returnRequest.update({
        where: { id: returnRequestId },
        data: {
          replacementCarrier: resolvedCarrier,
          replacementTrackingCode: rplOrderCode,
          replacementStatus: 'ORDER_CREATED',
          replacementShippedAt: new Date(),
        },
      });
    });

    try {
      await this.prisma.outboxEvent.create({
        data: {
          eventId: randomBytes(16).toString('hex'),
          type: 'RETURN_REPLACEMENT_SHIPPED',
          aggregateId: req.orderId,
          payload: {
            returnRequestId: req.id,
            orderId: req.orderId,
            replacementOrderCode: rplOrderCode,
            storeId: req.storeId,
            userId: req.userId,
          },
          status: 'PENDING',
        },
      });
    } catch {}

    return this.formatReturnRequest(updated);
  }

  /**
   * Seller lists replacement orders (HÀNG ĐỔI 0đ)
   */
  async sellerListReplacements(actor: BookActor) {
    const scope = await getSellerScope(actor);
    if (!scope.isPlatformAdmin && scope.storeIds.length === 0 && scope.ownerUserIds.length === 0) {
      throwForbidden(ErrorCode.AUTHZ_ROLE_INSUFFICIENT, 'Chỉ Người bán hoặc Platform Admin mới có quyền truy cập');
    }
    const storeIds = scope.isPlatformAdmin ? [] : scope.storeIds;

    const where: any = {
      returnType: ReturnType.REPLACE,
      status: {
        in: [
          ReturnRequestStatus.SELLER_ACCEPTED,
          ReturnRequestStatus.ARBITRATED_BUYER_WINS,
          ReturnRequestStatus.REPLACED,
        ],
      },
    };

    if (!scope.isPlatformAdmin && storeIds.length > 0) {
      where.storeId = { in: storeIds };
    }

    const list = await this.prisma.returnRequest.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });

    return this.enrichReturnRequests(list);
  }

  /**
   * Buyer lists replacement orders
   */
  async buyerListReplacements(userId: string) {
    const list = await this.prisma.returnRequest.findMany({
      where: {
        userId,
        returnType: ReturnType.REPLACE,
      },
      orderBy: { createdAt: 'desc' },
    });

    return this.enrichReturnRequests(list);
  }

  /**
   * Buyer lists all return and refund requests
   */
  async buyerListReturnRequests(userId: string, query?: { type?: string; status?: string; orderId?: string }) {
    const where: any = { userId };

    if (query?.orderId) {
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(query.orderId)) {
        where.orderId = query.orderId;
      } else {
        const matchedOrder = await this.prisma.order.findFirst({
          where: { code: query.orderId },
          select: { id: true },
        });
        if (matchedOrder) {
          where.orderId = matchedOrder.id;
        } else {
          where.orderId = query.orderId;
        }
      }
    }

    if (query?.type && query.type !== 'ALL') {
      const dbType = query.type === 'REPLACEMENT' ? ReturnType.REPLACE : query.type === 'REFUND' ? ReturnType.REFUND : query.type;
      where.returnType = dbType;
    }

    if (query?.status && query.status !== 'ALL') {
      where.status = query.status as ReturnRequestStatus;
    }

    const list = await this.prisma.returnRequest.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });

    return this.enrichReturnRequests(list);
  }

  /**
   * Buyer confirms receipt of order/items and releases escrow immediately
   */
  async buyerConfirmDelivered(userId: string, orderId: string, subOrderId?: string) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, userId },
      include: {
        sellerOrders: {
          include: { items: true },
        },
      },
    });

    if (!order) {
      throwNotFound(ErrorCode.ORDER_NOT_FOUND, 'Không tìm thấy đơn hàng của bạn');
    }

    const isEbookRelease = Boolean(subOrderId && (subOrderId.endsWith('_ebook') || subOrderId.includes('ebook')));
    const cleanSubOrderId = subOrderId ? subOrderId.replace('_physical', '').replace('_ebook', '') : null;
    const targetSellerOrders = cleanSubOrderId
      ? order.sellerOrders.filter((so) => so.id === cleanSubOrderId)
      : order.sellerOrders;

    for (const so of targetSellerOrders) {
      const ebookItems = so.items.filter(
        (it: any) =>
          it.format === 'DIGITAL' ||
          it.format === 'BOTH' ||
          it.bookTitle?.toLowerCase().includes('ebook'),
      );
      const physicalItems = so.items.filter(
        (it: any) =>
          it.format === 'PHYSICAL' ||
          it.format === 'BOTH' ||
          (it.format !== 'DIGITAL' && !it.bookTitle?.toLowerCase().includes('ebook')),
      );
      const hasPhysical = physicalItems.length > 0;
      const ebookSubtotal = ebookItems.reduce((sum: number, it: any) => sum + Number(it.subtotal), 0);
      const physicalSubtotal = physicalItems.reduce((sum: number, it: any) => sum + Number(it.subtotal), 0);

      if (isEbookRelease) {
        // Ebook escrow release: do NOT complete the sellerOrder if it still has physical goods to ship
        if (!hasPhysical && !so.requiresShipping) {
          await this.prisma.sellerOrder.update({
            where: { id: so.id },
            data: {
              status: OrderStatus.COMPLETED,
              completedAt: new Date(),
            },
          });
          if (this.settlementService) {
            await this.settlementService.settleSellerOrder(so.id);
          } else {
            await this.prisma.orderStatusHistory.create({
              data: {
                orderId: order.id,
                sellerOrderId: so.id,
                fromStatus: 'ESCROW_HOLDING',
                toStatus: 'ESCROW_RELEASED',
                title: 'Giải ngân ký quỹ Ebook (Hết hạn đổi trả 3 phút)',
                description: `Dòng tiền phần Ebook ${ebookSubtotal.toLocaleString('vi-VN')}₫ đã được giải ngân vào Ví của Gian hàng #${so.code}.`,
                actorType: 'USER',
                actorId: userId,
                metadata: {
                  orderId: order.id,
                  sellerOrderId: so.id,
                  format: 'DIGITAL',
                  targetStatus: 'RELEASED',
                  releasedAmount: ebookSubtotal,
                  releasedAt: new Date().toISOString(),
                },
              },
            });
          }
        } else {
          // Mixed order: record digital-portion confirmation without blocking physical settlement
          await this.prisma.orderStatusHistory.create({
            data: {
              orderId: order.id,
              sellerOrderId: so.id,
              fromStatus: 'ESCROW_HOLDING',
              toStatus: 'EBOOK_RECEIPT_CONFIRMED',
              title: 'Đã xác nhận phần Ebook',
              description: `Phần Ebook ${ebookSubtotal.toLocaleString('vi-VN')}₫ đã xác nhận. Phần sách giấy vẫn duy trì tiến độ vận chuyển.`,
              actorType: 'USER',
              actorId: userId,
              metadata: {
                orderId: order.id,
                sellerOrderId: so.id,
                format: 'DIGITAL',
                releasedAmount: ebookSubtotal,
                releasedAt: new Date().toISOString(),
              },
            },
          });
        }
      } else {
        // Physical delivery or full order confirmation
        await this.prisma.sellerOrder.update({
          where: { id: so.id },
          data: {
            status: OrderStatus.COMPLETED,
            completedAt: new Date(),
          },
        });

        await this.prisma.orderStatusHistory.create({
          data: {
            orderId: order.id,
            sellerOrderId: so.id,
            fromStatus: 'ESCROW_HOLDING',
            toStatus: 'BUYER_CONFIRMED',
            title: 'Khách hàng xác nhận đã nhận đủ hàng',
            description: `Người mua đã xác nhận nhận hàng cho đơn #${so.code}.`,
            actorType: 'USER',
            actorId: userId,
            metadata: {
              orderId: order.id,
              sellerOrderId: so.id,
              confirmedAt: new Date().toISOString(),
            },
          },
        });

        if (this.settlementService) {
          await this.settlementService.settleSellerOrder(so.id);
        }
      }
    }

    // If all seller orders are completed, mark master order completed
    const allSo = await this.prisma.sellerOrder.findMany({
      where: { orderId: order.id },
    });
    if (allSo.every((s) => s.status === OrderStatus.COMPLETED)) {
      await this.prisma.order.update({
        where: { id: order.id },
        data: { status: OrderStatus.COMPLETED },
      });
    }

    return {
      success: true,
      message: 'Đã xác nhận đã nhận đủ hàng và giải ngân ký quỹ thành công.',
    };
  }

  /**
   * SHIPPER REAL-DB APIS
   */
  async shipperListOrders(actor?: BookActor) {
    if (!actor || !['DELIVERY_STAFF', 'SHIPPER', 'PLATFORM_ADMIN', 'ADMIN'].includes(actor.role)) {
      throwForbidden(ErrorCode.AUTHZ_ROLE_INSUFFICIENT, 'Chỉ nhân viên giao hàng hoặc admin mới có quyền xem đơn hàng bưu tá.');
    }
    const sellerOrders = await this.prisma.sellerOrder.findMany({
      where: {
        requiresShipping: true,
      },
      include: {
        items: true,
        order: true,
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    const orderIds = sellerOrders.map((so) => so.orderId).filter(Boolean);
    const remittanceHistories = await this.prisma.orderStatusHistory.findMany({
      where: {
        orderId: { in: orderIds },
        toStatus: 'COD_REMITTANCE',
      },
    });
    const remittedOrderSet = new Set(remittanceHistories.map((h) => h.orderId));

    const forwardOrders = sellerOrders.map((so) => {
      const order = so.order;
      const address = (order?.shippingAddress as any) || {};
      const receiverName = address.recipientName || address.fullName || address.name || 'Khách hàng HuKi';
      const receiverPhone = address.phone || '0901234567';
      const fullAddress = address.fullAddress || address.line1 || address.address || 'Đồng Tháp';
      const ward = address.ward || 'Phường Bến Nghé';
      const district = address.district || 'Quận 1';
      const province = address.province || address.city || 'TP. Hồ Chí Minh';
      const paymentMethod = order?.paymentMethod === 'COD' ? 'COD' : 'ONLINE_PAYMENT';
      const codAmount = paymentMethod === 'COD' ? Number(so.grandTotal) : 0;
      const shippingFee = Number(so.shippingFee) || 30000;

      let shipperStatus: 'AVAILABLE' | 'PICKING_UP' | 'IN_TRANSIT' | 'DELIVERED' | 'FAILED' | 'UNAVAILABLE' = 'UNAVAILABLE';
      if (so.status === SellerOrderStatus.SHIPPED) {
        shipperStatus = 'IN_TRANSIT';
      } else if (so.status === SellerOrderStatus.DELIVERED || so.status === SellerOrderStatus.COMPLETED) {
        shipperStatus = 'DELIVERED';
      } else if (so.status === SellerOrderStatus.CANCELLED) {
        shipperStatus = 'FAILED';
      } else if (so.deliveryStaffId && (so.status === SellerOrderStatus.CONFIRMED || so.status === SellerOrderStatus.PREPARING)) {
        // Đã có bưu tá nhận đơn -> Đang chuẩn bị đến lấy hàng tại shop
        shipperStatus = 'PICKING_UP';
      } else if ((so.status === SellerOrderStatus.PREPARING || so.status === SellerOrderStatus.CONFIRMED) && !so.deliveryStaffId) {
        // Shop đã xác nhận/đóng gói đơn hàng vật lý và chưa có bưu tá -> Sẵn sàng trên sàn để Shipper nhận đơn
        shipperStatus = 'AVAILABLE';
      } else {
        // PENDING_CONFIRMATION hoặc PENDING_PAYMENT -> Shipper chưa thể thấy trên sàn
        shipperStatus = 'UNAVAILABLE';
      }

      return {
        id: so.id,
        code: so.code,
        orderType: 'DELIVERY',
        customerName: receiverName,
        customerPhone: receiverPhone,
        deliveryAddress: fullAddress,
        deliveryWard: ward,
        deliveryDistrict: district,
        deliveryProvince: province,
        shopName: 'Công ty TNHH Phát Hành Sách & Nội Dung Số Tri Thức Việt',
        shopPhone: '0912 345 678',
        shopAddress: 'Số 88 Đường Lý Thường Kiệt, TP. Cao Lãnh, Tỉnh Đồng Tháp',
        items: so.items.map((it) => ({
          title: it.bookTitle,
          quantity: it.quantity,
          format: it.format,
          coverUrl: it.bookCoverUrl || '/images/default-book.png',
        })),
        totalWeight: 500 * (so.items.reduce((sum, it) => sum + it.quantity, 0) || 1),
        shippingFee: shippingFee,
        codAmount: codAmount,
        paymentMethod: paymentMethod,
        isCodRemitted: paymentMethod === 'COD'
          ? Boolean((order as any)?.isCodRemitted === true || remittedOrderSet.has(order?.id || ''))
          : true,
        orderId: order?.id,
        orderCode: order?.code,
        paymentStatus: order?.paymentStatus,
        distanceKm: 3.2,
        status: shipperStatus,
        sellerOrderStatus: so.status,
        deliveryStaffId: so.deliveryStaffId,
        carrier: so.carrier,
        trackingCode: so.trackingCode,
        createdAt: so.createdAt.toISOString(),
        shippedAt: so.shippedAt?.toISOString(),
        completedAt: so.completedAt?.toISOString(),
      };
    });

    // Query active return requests to assign to shippers (Reverse Logistics - Physical / Combo only, NEVER Ebook)
    let returnOrders: any[] = [];
    try {
      const returnRequests: any[] = await this.prisma.returnRequest.findMany({
        where: {
          status: {
            in: [
              ReturnRequestStatus.SELLER_ACCEPTED,
              ReturnRequestStatus.ARBITRATED_BUYER_WINS,
            ],
          },
          OR: [
            { returnShipmentStatus: null },
            { returnShipmentStatus: { notIn: ['STORE_RECEIVED', 'NO_SHIPPING_REQUIRED'] } },
            { AND: [{ returnType: ReturnType.REPLACE }, { replacementStatus: 'SHIPPED' }] },
          ],
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
      });

      const orderIds = returnRequests.map((r: any) => r.orderId).filter(Boolean);
      const retItemIds = returnRequests.map((r: any) => r.orderItemId).filter((id: string) => /^[0-9a-f-]{36}$/i.test(id || ''));
      const [masterOrders, retOrderItems] = await Promise.all([
        this.prisma.order.findMany({ where: { id: { in: orderIds } } }),
        retItemIds.length > 0
          ? this.prisma.orderItem.findMany({ where: { id: { in: retItemIds } }, select: { id: true, format: true } })
          : Promise.resolve([]),
      ]);
      const orderMap = new Map<string, any>(masterOrders.map((o: any) => [o.id, o]));
      const itemFmtMap = new Map<string, string>((retOrderItems as any[]).map((it) => [it.id, it.format]));

      const physicalReturns = returnRequests.filter((ret: any) => {
        const custEv = (ret.customerEvidence as any) || {};
        const scope = String(custEv.returnScope || custEv.format || itemFmtMap.get(ret.orderItemId) || '').toUpperCase();
        if (scope === 'DIGITAL') return false;
        if (custEv.requiresShipping === false && scope !== 'BOTH') return false;
        if (!scope && String(ret.bookTitle || '').toLowerCase().includes('ebook')) return false;
        return true;
      });

      returnOrders = physicalReturns.map((ret: any) => {
        const order = orderMap.get(ret.orderId);
        const custEv = (ret.customerEvidence as any) || {};
        const address = (order?.shippingAddress as any) || {};
        const receiverName = ret.customerName || address.recipientName || address.fullName || 'Khách Hàng HuKi';
        const receiverPhone = ret.customerPhone || address.phone || '0901234567';
        const fullAddress = address.fullAddress || address.line1 || address.address || 'Đồng Tháp';
        const ward = address.ward || 'Phường Bến Nghé';
        const district = address.district || 'Quận 1';
        const province = address.province || address.city || 'TP. Hồ Chí Minh';
        const isReplacementShipment = ret.returnType === ReturnType.REPLACE && ret.replacementStatus === 'SHIPPED';
        const returnTrackingCode = isReplacementShipment
          ? (ret.replacementTrackingCode || `HUKI-RPL-${ret.id.replace(/-/g, '').slice(0, 8).toUpperCase()}`)
          : (ret.returnTrackingCode || ret.replacementTrackingCode || `HUKI-RET-${ret.id.replace(/-/g, '').slice(0, 8).toUpperCase()}`);

        const returnShipmentStatus = ret.returnShipmentStatus || ret.replacementStatus;
        const isPickedUp = returnShipmentStatus === 'RETURNING';
        const isReturned = !isReplacementShipment && (returnShipmentStatus === 'RETURNED_TO_STORE' || returnShipmentStatus === 'STORE_RECEIVED');

        return {
          id: ret.id,
          code: returnTrackingCode,
          orderType: 'RETURN',
          isReplacementShipment,
          returnTrackingCode,
          customerName: receiverName,
          customerPhone: receiverPhone,
          deliveryAddress: fullAddress, // Điểm LẤY sách là địa chỉ Buyer
          deliveryWard: ward,
          deliveryDistrict: district,
          deliveryProvince: province,
          shopName: (!ret.storeName || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ret.storeName))
            ? 'Kho Sách HuKi (Đối Tác)'
            : ret.storeName,
          shopPhone: '0912 345 678',
          shopAddress: 'Kho trả hàng: Số 88 Đường Lý Thường Kiệt, TP. Cao Lãnh, Đồng Tháp', // Điểm TRẢ sách là kho Shop
          items: [
            {
              title: isReplacementShipment ? `[ĐỔI HÀNG 0Đ] ${ret.bookTitle}` : `[THU HỒI SÁCH IN] ${ret.bookTitle}`,
              quantity: ret.quantity || 1,
              format: custEv.returnScope || itemFmtMap.get(ret.orderItemId) || 'PHYSICAL',
              coverUrl: ret.bookCoverUrl || '/images/default-book.png',
            },
          ],
          totalWeight: 500,
          shippingFee: isReplacementShipment ? 0 : 30000, // Đơn đổi hàng 0đ
          codAmount: 0,
          paymentMethod: order?.paymentMethod || 'ONLINE_PAYMENT',
          isCodRemitted: true,
          orderId: ret.orderId,
          orderCode: order?.code || 'N/A',
          distanceKm: 2.8,
          status: isReplacementShipment ? 'IN_TRANSIT' : (isReturned ? 'DELIVERED' : isPickedUp ? 'IN_TRANSIT' : 'PICKING_UP'),
          sellerOrderStatus: isReturned ? 'DELIVERED' : isPickedUp ? 'SHIPPED' : 'CONFIRMED',
          returnReason: ret.reasonDetail || ret.reason,
          pickupEvidenceImages: Array.isArray(custEv.shipperPickupImages) ? custEv.shipperPickupImages : [],
          createdAt: ret.createdAt.toISOString(),
        };
      });
    } catch (err) {
      console.warn('Could not query return requests for shipper:', err);
    }

    return [...returnOrders, ...forwardOrders];
  }

  async shipperClaimOrder(actor?: BookActor, id?: string) {
    if (!id) throwNotFound(ErrorCode.SELLER_ORDER_NOT_FOUND);
    const sellerOrder = await this.prisma.sellerOrder.findUnique({
      where: { id },
      include: { items: true, order: true },
    });
    if (!sellerOrder) throwNotFound(ErrorCode.SELLER_ORDER_NOT_FOUND);

    const actorId = actor?.sub || '507b69fc-a379-40cb-8e9f-5398fe67a531';
    const validShipperIds = new Set([
      actorId,
      '507b69fc-a379-40cb-8e9f-5398fe67a531',
      'ship-0000-4000-8000-000000000003',
      '8c0cc4cf-fc30-4a1f-9d56-9b6e1d200d2d',
      'shipper-hung',
      'SHIPPER-8899',
    ]);

    // Atomic Concurrency check: If already claimed by another driver
    if (sellerOrder.deliveryStaffId && !validShipperIds.has(sellerOrder.deliveryStaffId)) {
      throwConflict(ErrorCode.ORDER_ALREADY_CANCELLED, 'Đơn hàng này đã được một bưu tá khác tiếp nhận!');
    }

    const carrier = 'HUKI_EXPRESS';
    const trackingCode = sellerOrder.trackingCode || `HUKI-EXP-${randomBytes(4).toString('hex').toUpperCase()}`;

    const updated = await this.prisma.$transaction(async (tx) => {
      // SH-003: Optimistic concurrency lock when claiming order
      const claimResult = await tx.sellerOrder.updateMany({
        where: {
          id,
          OR: [
            { deliveryStaffId: null },
            { deliveryStaffId: { in: Array.from(validShipperIds) } },
          ],
        },
        data: {
          carrier,
          trackingCode,
          deliveryStaffId: actorId,
        },
      });

      if (claimResult.count === 0) {
        throwConflict(ErrorCode.ORDER_ALREADY_CANCELLED, 'Đơn hàng này đã được một bưu tá khác tiếp nhận!');
      }

      const up = await tx.sellerOrder.findUniqueOrThrow({
        where: { id },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId: sellerOrder.orderId,
          sellerOrderId: sellerOrder.id,
          fromStatus: sellerOrder.status,
          toStatus: sellerOrder.status,
          title: 'Bưu tá tiếp nhận đơn hàng',
          actorType: 'DELIVERY_STAFF',
          actorId: actorId,
          description: `Bưu tá ${actorId} đã tiếp nhận đơn vận chuyển`,
        },
      });

      return up;
    });

    return updated;
  }

  async shipperPickupOrder(
    actor?: BookActor,
    id?: string,
    dto?: { carrier?: string; trackingCode?: string; evidenceImages?: string[]; pickupImageUrl?: string; note?: string },
  ) {
    if (!id) throwNotFound(ErrorCode.SELLER_ORDER_NOT_FOUND);

    // 1. Check if id is a return request
    const returnReq = await this.prisma.returnRequest.findUnique({
      where: { id },
    });
    if (returnReq) {
      const existingCustomerEvidence = (returnReq.customerEvidence as any) || {};
      const scope = String(existingCustomerEvidence.returnScope || existingCustomerEvidence.format || '').toUpperCase();
      if (scope === 'DIGITAL' || (scope !== 'PHYSICAL' && scope !== 'BOTH' && existingCustomerEvidence.requiresShipping === false)) {
        throwBadRequest(
          ErrorCode.VALIDATION_REQUIRED,
          'Yêu cầu Ebook không thuộc luồng thu hồi bằng Shipper.',
        );
      }
      const pickupImages = Array.isArray(dto?.evidenceImages)
        ? dto!.evidenceImages.filter(Boolean)
        : dto?.pickupImageUrl
          ? [dto.pickupImageUrl]
          : [];
      if (pickupImages.length === 0) {
        throwBadRequest(
          ErrorCode.VALIDATION_REQUIRED,
          'Vui lòng chụp/tải lên ít nhất 1 ảnh minh chứng tình trạng sách khi nhận từ người mua.',
        );
      }

      if (
        returnReq.status !== ReturnRequestStatus.SELLER_ACCEPTED &&
        returnReq.status !== ReturnRequestStatus.ARBITRATED_BUYER_WINS
      ) {
        throwConflict(ErrorCode.REFUND_NOT_ALLOWED, 'Yêu cầu chưa được chấp thuận để Shipper nhận hàng hoàn.');
      }
      const currentReturnStatus = returnReq.returnShipmentStatus || returnReq.replacementStatus;
      if (currentReturnStatus === 'RETURNING' || currentReturnStatus === 'RETURNED_TO_STORE' || currentReturnStatus === 'STORE_RECEIVED') {
        throwConflict(ErrorCode.REFUND_NOT_ALLOWED, 'Kiện hàng hoàn đã được Shipper tiếp nhận hoặc giao về Shop.');
      }
      const retTrackingCode = returnReq.returnTrackingCode || returnReq.replacementTrackingCode || `HUKI-RET-${id.replace(/-/g, '').slice(0, 8).toUpperCase()}`;
      const existingCustEv = (returnReq.customerEvidence as any) || {};
      const updatedCustomerEvidence = {
        ...existingCustEv,
        shipperPickupImages: pickupImages,
        shipperPickupNote: dto?.note || '',
        shipperPickedUpAt: new Date().toISOString(),
      };

      const updated = await this.prisma.returnRequest.update({
        where: { id },
        data: {
          customerEvidence: updatedCustomerEvidence,
          returnShipmentStatus: 'RETURNING',
          returnCarrier: 'HUKI_EXPRESS',
          returnTrackingCode: retTrackingCode,
          returnPickedUpAt: new Date(),
        },
      });

      try {
        await this.prisma.orderStatusHistory.create({
          data: {
            orderId: returnReq.orderId,
            sellerOrderId: returnReq.sellerOrderId,
            fromStatus: 'RETURN_ACCEPTED',
            toStatus: 'RETURN_PICKED_UP',
            title: `Bưu tá đã lấy sách hoàn từ người mua (kèm ảnh minh chứng)`,
            description: `Bưu tá HuKi Express đã tiếp nhận sách hoàn "${returnReq.bookTitle}" tại nhà khách. Mã vận đơn hoàn: #${retTrackingCode}.${dto?.note ? ` Ghi chú: ${dto.note}` : ''}`,
            actorType: 'SHIPPER',
            actorId: actor?.sub || 'shipper_system',
            metadata: {
              returnRequestId: returnReq.id,
              bookId: returnReq.bookId,
              bookTitle: returnReq.bookTitle,
              reverseTrackingCode: retTrackingCode,
              pickupEvidenceImages: pickupImages,
              status: 'RETURNING',
              shipperName: 'Bưu tá HuKi Express',
            },
          },
        });
      } catch (histErr) {
        console.warn('Could not record OrderStatusHistory for return pickup:', histErr);
      }

      try {
        await this.prisma.outboxEvent.create({
          data: {
            eventId: randomBytes(16).toString('hex'),
            type: 'RETURN_PICKED_UP',
            aggregateId: returnReq.orderId,
            payload: {
              returnRequestId: returnReq.id,
              returnGroupId: returnReq.returnGroupId || null,
              orderId: returnReq.orderId,
              sellerOrderId: returnReq.sellerOrderId,
              userId: returnReq.userId,
              storeId: returnReq.storeId,
              bookTitle: returnReq.bookTitle,
              format: existingCustomerEvidence.returnScope || existingCustomerEvidence.format,
              originalFormat: existingCustomerEvidence.originalFormat,
              returnScope: existingCustomerEvidence.returnScope || existingCustomerEvidence.format,
              amount: Number(returnReq.amount || 0),
              type: returnReq.returnType,
              trackingCode: retTrackingCode,
              pickupEvidenceImages: pickupImages,
              status: 'RETURNING',
            },
            status: 'PENDING',
          },
        });
      } catch (evtErr) {
        console.warn('Could not emit outbox events for return pickup:', evtErr);
      }

      return updated;
    }

    const sellerOrder = await this.prisma.sellerOrder.findUnique({
      where: { id },
      include: { items: true, order: true },
    });
    if (!sellerOrder) throwNotFound(ErrorCode.SELLER_ORDER_NOT_FOUND);

    const carrier = dto?.carrier || sellerOrder.carrier || 'HUKI_EXPRESS';
    const trackingCode = dto?.trackingCode || sellerOrder.trackingCode || `HUKI-EXP-${randomBytes(4).toString('hex').toUpperCase()}`;

    // SH-003: Check if order already picked up or delivered (Idempotent support)
    if (sellerOrder.status === SellerOrderStatus.SHIPPED || sellerOrder.status === SellerOrderStatus.DELIVERED) {
      if (!sellerOrder.deliveryStaffId || sellerOrder.deliveryStaffId === actor?.sub || sellerOrder.deliveryStaffId === '507b69fc-a379-40cb-8e9f-5398fe67a531') {
        return sellerOrder;
      }
      throwConflict(ErrorCode.ORDER_ALREADY_CANCELLED, 'Đơn hàng này đã được một tài xế khác tiếp nhận trước đó!');
    }

    const result = await this.prisma.$transaction(async (tx) => {
      // Optimistic concurrency lock: only update if still in eligible status (SH-003)
      const count = await tx.sellerOrder.updateMany({
        where: {
          id,
          status: {
            in: [SellerOrderStatus.CONFIRMED, SellerOrderStatus.PREPARING],
          },
        },
        data: {
          carrier,
          trackingCode,
          shippedAt: new Date(),
          status: SellerOrderStatus.SHIPPED,
          deliveryStaffId: sellerOrder.deliveryStaffId || actor?.sub || '507b69fc-a379-40cb-8e9f-5398fe67a531',
        },
      });

      if (count.count === 0) {
        throwConflict(ErrorCode.ORDER_ALREADY_CANCELLED, 'Đơn hàng này đã được một tài xế khác tiếp nhận trước đó!');
      }

      const itemIds = sellerOrder.items.map((item) => item.id);
      await this.reservations.commit(tx as any, sellerOrder.orderId, itemIds);

      const updated = await tx.sellerOrder.findUniqueOrThrow({
        where: { id },
      });

      return updated;
    });

    return result;
  }

  async shipperDeliverOrder(
    actor?: BookActor,
    id?: string,
    dto?: { note?: string; podImageUrl?: string; evidenceImageUrl?: string; oldBookImageUrl?: string },
  ) {
    if (!id) throwNotFound(ErrorCode.SELLER_ORDER_NOT_FOUND);
    const proofImage = dto?.podImageUrl || dto?.evidenceImageUrl;
    if (!proofImage) {
      throwBadRequest(
        ErrorCode.VALIDATION_REQUIRED,
        'Bắt buộc phải tải lên hình ảnh minh chứng trước khi xác nhận giao/bàn giao.',
      );
    }

    // 1. Check if id is a return request
    const returnReq = await this.prisma.returnRequest.findUnique({
      where: { id },
    });
    if (returnReq) {
      if (returnReq.returnType === ReturnType.REPLACE && returnReq.replacementStatus === 'SHIPPED') {
        if (
          !['SELLER_ACCEPTED', 'ARBITRATED_BUYER_WINS'].includes(returnReq.status) ||
          returnReq.replacementStatus !== 'SHIPPED'
        ) {
          throwConflict(ErrorCode.REFUND_NOT_ALLOWED, 'Kiện hàng đổi chưa được Shop gửi đi.');
        }
        const deliveredAt = new Date();
        const updatedReplacement = await this.prisma.returnRequest.update({
          where: { id },
          data: {
            status: ReturnRequestStatus.REPLACED,
            replacementStatus: 'DELIVERED',
            replacementDeliveredAt: deliveredAt,
          },
        });
        await this.prisma.orderStatusHistory.create({
          data: {
            orderId: returnReq.orderId,
            sellerOrderId: returnReq.sellerOrderId,
            fromStatus: 'REPLACEMENT_SHIPPED',
            toStatus: 'REPLACEMENT_DELIVERED',
            title: `Kiện hàng đổi đã giao cho khách`,
            description: `Bưu tá xác nhận giao ấn phẩm thay thế "${returnReq.bookTitle}" thành công.`,
            actorType: 'SHIPPER',
            actorId: actor?.sub || 'shipper_system',
            metadata: {
              returnRequestId: returnReq.id,
              replacementTrackingCode: returnReq.replacementTrackingCode,
              replacementDeliveredAt: deliveredAt.toISOString(),
            },
          },
        });
        return updatedReplacement;
      }

      const returnShipmentStatus = returnReq.returnShipmentStatus || returnReq.replacementStatus;
      if (returnShipmentStatus === 'RETURNED_TO_STORE' || returnShipmentStatus === 'STORE_RECEIVED') {
        return returnReq;
      }
      if (returnShipmentStatus !== 'RETURNING') {
        throwConflict(ErrorCode.REFUND_NOT_ALLOWED, 'Shipper chưa tiếp nhận kiện hàng hoàn.');
      }
      const retTrackingCode = returnReq.returnTrackingCode || returnReq.replacementTrackingCode || `HUKI-RET-${id.replace(/-/g, '').slice(0, 8).toUpperCase()}`;
      const returnEvidence = (returnReq.customerEvidence as any) || {};
      const returnScope = String(returnEvidence.returnScope || returnEvidence.format || '').toUpperCase();
      const REVERSE_SHIPPING_FEE =
        returnScope === 'DIGITAL' || returnEvidence.requiresShipping === false ? 0 : 30000;

      const returnedAt = new Date();
      // Hạch toán phí ship thu hồi 30.000đ về phía Shop (khấu trừ Ví Shop; nếu thiếu ghi Công nợ phí ship hoàn)
      let deducted = 0;
      let debtRemaining = REVERSE_SHIPPING_FEE;
      try {
        if (REVERSE_SHIPPING_FEE === 0) {
          throw new Error('NO_REVERSE_SHIPPING_FEE');
        }
        const feeHistory = await this.prisma.orderStatusHistory.findMany({
          where: {
            orderId: returnReq.orderId,
            toStatus: { in: ['RETURN_SHIPPING_FEE_CHARGED', 'RETURN_SHIPPING_DEBT'] },
          },
        });
        const alreadyCharged = (feeHistory || []).some(
          (history: any) => (history.metadata as any)?.returnRequestId === returnReq.id,
        );
        if (!alreadyCharged) {
          const isUuidCheck = (v?: string) =>
            Boolean(v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v));
          const so = isUuidCheck(returnReq.sellerOrderId)
            ? await this.prisma.sellerOrder.findUnique({ where: { id: returnReq.sellerOrderId } })
            : null;
          const targetStoreId = so?.storeId || returnReq.storeId;
          const targetOwnerId = so?.ownerUserId || returnReq.storeId;

          await this.prisma.$transaction(async (tx) => {
            const wallet = await tx.wallet.findFirst({
              where: {
                OR: [{ storeId: targetStoreId }, { ownerUserId: targetOwnerId }],
              },
            });
            const avail = wallet ? Number(wallet.availableBalance) : 0;
            deducted = Math.max(0, Math.min(avail, REVERSE_SHIPPING_FEE));
            debtRemaining = REVERSE_SHIPPING_FEE - deducted;

            if (wallet && deducted > 0) {
              const availableAfter = avail - deducted;
              await tx.wallet.update({
                where: { id: wallet.id },
                data: { availableBalance: availableAfter },
              });
              await tx.walletTransaction.create({
                data: {
                  walletId: wallet.id,
                  type: 'DEBIT_AVAILABLE',
                  amount: deducted,
                  availableBefore: avail,
                  availableAfter,
                  pendingBefore: Number(wallet.pendingBalance),
                  pendingAfter: Number(wallet.pendingBalance),
                  frozenBefore: Number(wallet.frozenBalance),
                  frozenAfter: Number(wallet.frozenBalance),
                  description: `Khấu trừ phí ship thu hồi sách hoàn #${retTrackingCode} (-${deducted.toLocaleString('vi-VN')} ₫)`,
                  referenceType: 'RETURN_SHIPPING_FEE',
                  referenceId: returnReq.id,
                },
              });
            }

            await tx.orderStatusHistory.create({
              data: {
                orderId: returnReq.orderId,
                sellerOrderId: isUuidCheck(returnReq.sellerOrderId) ? returnReq.sellerOrderId : null,
                fromStatus: 'RETURN_DELIVERED_TO_STORE',
                toStatus: debtRemaining > 0 ? 'RETURN_SHIPPING_DEBT' : 'RETURN_SHIPPING_FEE_CHARGED',
                title: debtRemaining > 0
                  ? `Ghi nhận công nợ phí ship hoàn hàng (${debtRemaining.toLocaleString('vi-VN')} ₫)`
                  : `Đã khấu trừ phí ship hoàn hàng 30.000 ₫ từ Ví Shop`,
                description: debtRemaining > 0
                  ? `Phí thu hồi sách hoàn là 30.000 ₫. Đã trừ ${deducted.toLocaleString('vi-VN')} ₫ từ Ví khả dụng; còn thiếu ${debtRemaining.toLocaleString('vi-VN')} ₫ ghi vào Công nợ phí ship hoàn hàng.`
                  : `Đã khấu trừ đủ 30.000 ₫ phí vận chuyển thu hồi sách hoàn từ Ví Shop cho đơn #${retTrackingCode}.`,
                actorType: 'SYSTEM',
                actorId: actor?.sub || 'shipper_system',
                metadata: {
                  returnRequestId: returnReq.id,
                  storeId: targetStoreId,
                  ownerUserId: targetOwnerId,
                  totalFee: REVERSE_SHIPPING_FEE,
                  deducted,
                  debtAmount: debtRemaining,
                  settled: debtRemaining === 0,
                },
              },
            });
          });
        }
      } catch (feeErr) {
        console.warn('Could not charge return shipping fee to seller wallet:', feeErr);
        if (REVERSE_SHIPPING_FEE > 0) {
          throw feeErr;
        }
      }

      const updated = await this.prisma.returnRequest.update({
        where: { id },
        data: {
          returnShipmentStatus: 'RETURNED_TO_STORE',
          returnDeliveredToStoreAt: returnedAt,
        },
      });

      try {
        await this.prisma.orderStatusHistory.create({
          data: {
            orderId: returnReq.orderId,
            sellerOrderId: returnReq.sellerOrderId,
            fromStatus: 'RETURN_PICKED_UP',
            toStatus: 'RETURN_DELIVERED_TO_STORE',
            title: `Hàng hoàn đã giao về kho Shop thành công`,
            description: `Bưu tá đã bàn giao sách hoàn "${returnReq.bookTitle}" về kho Shop.${dto?.note ? ` Ghi chú: ${dto.note}` : ''} Phí thu hồi 30.000 ₫ do Shop chịu.`,
            actorType: 'SHIPPER',
            actorId: actor?.sub || 'shipper_system',
            metadata: {
              returnRequestId: returnReq.id,
              bookId: returnReq.bookId,
              bookTitle: returnReq.bookTitle,
              reverseTrackingCode: retTrackingCode,
              podImageUrl: dto?.podImageUrl || dto?.evidenceImageUrl || null,
              reverseShippingFee: REVERSE_SHIPPING_FEE,
              deductedFromWallet: deducted,
              debtAmount: debtRemaining,
              status: 'RETURNED_TO_STORE',
              shipperName: 'Bưu tá HuKi Express',
            },
          },
        });
      } catch (histErr) {
        console.warn('Could not record OrderStatusHistory for return delivery:', histErr);
      }

      try {
        await this.prisma.outboxEvent.create({
          data: {
            eventId: randomBytes(16).toString('hex'),
            type: 'RETURN_DELIVERED_TO_STORE',
            aggregateId: returnReq.orderId,
            payload: {
              returnRequestId: returnReq.id,
              returnGroupId: returnReq.returnGroupId || null,
              orderId: returnReq.orderId,
              sellerOrderId: returnReq.sellerOrderId,
              userId: returnReq.userId,
              storeId: returnReq.storeId,
              bookTitle: returnReq.bookTitle,
              format: returnScope || returnEvidence.format,
              originalFormat: returnEvidence.originalFormat,
              returnScope,
              amount: Number(returnReq.amount || 0),
              type: returnReq.returnType,
              trackingCode: retTrackingCode,
              reverseShippingFee: REVERSE_SHIPPING_FEE,
              status: 'RETURNED_TO_STORE',
            },
            status: 'PENDING',
          },
        });
      } catch {
        // non-blocking
      }

      return updated;
    }

    const sellerOrder = await this.prisma.sellerOrder.findUnique({
      where: { id },
      include: { items: true, order: true },
    });
    if (!sellerOrder) throwNotFound(ErrorCode.SELLER_ORDER_NOT_FOUND);

    const isReplacementOrder = Boolean(
      sellerOrder.order?.code?.startsWith('ORD-RPL-') ||
        sellerOrder.items?.some((it: any) => String(it.bookTitle || '').startsWith('[ĐỔI HÀNG 0Đ]')),
    );
    if (isReplacementOrder && !dto?.oldBookImageUrl && !dto?.podImageUrl && !dto?.evidenceImageUrl) {
      throwBadRequest(
        ErrorCode.VALIDATION_REQUIRED,
        'Đơn đổi hàng 0đ bắt buộc phải có ảnh minh chứng đã thu hồi được cuốn sách cũ từ khách.',
      );
    }

    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.sellerOrder.update({
        where: { id },
        data: {
          completedAt: now,
          status: SellerOrderStatus.DELIVERED,
        },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId: sellerOrder.orderId,
          sellerOrderId: sellerOrder.id,
          fromStatus: sellerOrder.status,
          toStatus: SellerOrderStatus.DELIVERED,
          title: isReplacementOrder
            ? 'Bưu tá đã giao sách đổi 0đ & thu hồi sách cũ'
            : 'Bưu tá đã giao hàng thành công cho khách',
          description: isReplacementOrder
            ? 'Đã giao ấn phẩm mới và chụp ảnh thu hồi sách cũ; đang mang sách cũ về nộp lại kho Shop'
            : sellerOrder.order.paymentMethod === PaymentMethod.COD
              ? 'Đã thu tiền COD; đang chờ bưu tá nộp tiền về sàn'
              : 'Đơn đã được giao thành công',
          actorType: 'SHIPPER',
          actorId: actor?.sub,
          metadata: {
            note: dto?.note,
            podImageUrl: dto?.podImageUrl || dto?.evidenceImageUrl,
            oldBookImageUrl: dto?.oldBookImageUrl || dto?.podImageUrl || dto?.evidenceImageUrl,
            isReplacementOrder,
            verifiedAt: now.toISOString(),
          },
        },
      });

      if (isReplacementOrder && sellerOrder.order?.code) {
        const linkedReturn = await tx.returnRequest.findFirst({
          where: { replacementTrackingCode: sellerOrder.order.code },
        });
        if (linkedReturn) {
          const prevEv = ((linkedReturn.customerEvidence as any) || {}) as Record<string, any>;
          const oldBookProof = dto?.oldBookImageUrl || dto?.podImageUrl || dto?.evidenceImageUrl;
          await tx.returnRequest.update({
            where: { id: linkedReturn.id },
            data: {
              returnShipmentStatus: 'RETURNING',
              returnTrackingCode:
                linkedReturn.returnTrackingCode ||
                `HUKI-RET-${linkedReturn.id.replace(/-/g, '').slice(0, 8).toUpperCase()}`,
              replacementStatus: 'DELIVERED',
              replacementDeliveredAt: now,
              customerEvidence: {
                ...prevEv,
                shipperPickupImages: [
                  ...(Array.isArray(prevEv.shipperPickupImages) ? prevEv.shipperPickupImages : []),
                  ...(oldBookProof ? [oldBookProof] : []),
                ],
              },
            },
          });
        }
      }

      await this.completion.completeIfReady(tx, sellerOrder.orderId);

      return updated;
    });

    // DELIVERED is intentionally kept until COD is remitted, but the
    // affiliate return/holding window starts when the buyer receives goods.
    await this.completion.handleAffiliateDelivered(
      sellerOrder.orderId,
      sellerOrder.id,
      now,
    );

    return result;
  }

  async shipperFailOrder(actor?: BookActor, id?: string, dto?: { reason: string }) {
    if (!id) throwNotFound(ErrorCode.SELLER_ORDER_NOT_FOUND);
    if (!dto?.reason?.trim()) {
      throwBadRequest(ErrorCode.VALIDATION_REQUIRED, 'Bắt buộc phải chọn lý do giao hàng không thành công');
    }
    const sellerOrder = await this.prisma.sellerOrder.findUnique({
      where: { id },
      include: { items: true, order: true },
    });
    if (!sellerOrder) throwNotFound(ErrorCode.SELLER_ORDER_NOT_FOUND);

    const actorId = actor?.sub || 'shipper-hung';
    const reason = dto?.reason || 'Giao hàng thất bại';
    const result = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.sellerOrder.update({
        where: { id },
        data: {
          cancelledAt: new Date(),
          cancelReason: reason,
          status: SellerOrderStatus.CANCELLED,
        },
      });

      await tx.orderStatusHistory.create({
        data: {
          orderId: sellerOrder.orderId,
          sellerOrderId: sellerOrder.id,
          fromStatus: sellerOrder.status,
          toStatus: SellerOrderStatus.CANCELLED,
          title: 'Shipper báo giao thất bại / Hoàn hàng',
          actorType: 'SHIPPER',
          actorId,
          metadata: { reason },
        },
      });

      if (this.affiliateLifecycle) {
        await this.affiliateLifecycle.handleOrderCancelled(
          sellerOrder.orderId,
          `Giao hàng thất bại / Hoàn hàng: ${reason}`,
          tx,
          sellerOrder.id,
        );
      }

      return updated;
    });

    return result;
  }

  async shipperRemitCod(actor?: BookActor, dto?: { amount: number; method?: string; txCode?: string; orderIds?: string[] }) {
    if (!actor || !['DELIVERY_STAFF', 'SHIPPER', 'PLATFORM_ADMIN', 'ADMIN'].includes(actor.role)) {
      throwForbidden(ErrorCode.AUTHZ_ROLE_INSUFFICIENT, 'Chỉ nhân viên giao hàng hoặc admin mới có quyền nộp tiền COD.');
    }
    const amount = Number(dto?.amount) || 0;
    if (amount <= 0) return { success: false, message: 'Số tiền không hợp lệ' };

    const txCode = dto?.txCode || `HUKICOD${Date.now()}`;
    const method = dto?.method || 'VietQR PayOS';
    const now = new Date();

    // Find target orders to mark as remitted
    let targetOrders: any[] = [];
    if (dto?.orderIds && dto.orderIds.length > 0) {
      targetOrders = await this.prisma.order.findMany({
        where: { id: { in: dto.orderIds } },
        include: { sellerOrders: true },
      });
    } else {
      // Find delivered COD orders that are still PENDING payment
      targetOrders = await this.prisma.order.findMany({
        where: {
          paymentMethod: PaymentMethod.COD,
          paymentStatus: PaymentStatus.PENDING,
          sellerOrders: { some: { status: { in: ['DELIVERED', 'COMPLETED', 'SHIPPED'] } } },
        },
        include: { sellerOrders: true },
        orderBy: { createdAt: 'desc' },
      });
    }

    if (targetOrders.length === 0) {
      targetOrders = await this.prisma.order.findMany({
        where: {
          paymentMethod: PaymentMethod.COD,
          paymentStatus: PaymentStatus.PENDING,
          status: { notIn: [OrderStatus.CANCELLED, OrderStatus.REFUNDED] },
          sellerOrders: { some: { status: { notIn: [SellerOrderStatus.CANCELLED] } } },
        },
        include: { sellerOrders: true },
        orderBy: { createdAt: 'desc' },
        take: 5,
      });
    }

    for (const order of targetOrders) {
      await this.prisma.$transaction(async (tx) => {
        await tx.order.update({
          where: { id: order.id },
          data: { paymentStatus: PaymentStatus.SUCCEEDED },
        });
        await tx.payment.updateMany({
          where: {
            orderId: order.id,
            method: PaymentMethod.COD,
            status: { in: [PaymentStatus.PENDING, PaymentStatus.PROCESSING] },
          },
          data: {
            status: PaymentStatus.SUCCEEDED,
            paidAt: now,
            transactionId: `COD-${order.code}`,
          },
        });
        await tx.sellerOrder.updateMany({
          where: { orderId: order.id, status: SellerOrderStatus.DELIVERED },
          data: { status: SellerOrderStatus.COMPLETED },
        });
        await this.completion.completeIfReady(tx, order.id);
      });

      const shipperProfile = this.getShipperProfile(actor);
      await this.prisma.orderStatusHistory.create({
        data: {
          orderId: order.id,
          toStatus: 'COD_REMITTANCE',
          title: 'Bưu tá nộp tiền mặt COD về Quỹ Sàn HuKi Express',
          actorType: 'SHIPPER_COD_REMITTANCE',
          actorId: shipperProfile.id || actor?.sub || 'SHIPPER-8899',
          metadata: {
            amount,
            method,
            txCode,
            timestamp: now.toISOString(),
            shipperName: shipperProfile.name || 'Nguyễn Văn Giao (Shipper HUKI)',
            shipperCode: shipperProfile.code || actor?.sub || 'SHIPPER-8899',
          },
        },
      });

      // Check return window (3 mins): if already expired, release directly to seller
      let escrowReleased = false;
      for (const so of order.sellerOrders) {
        const deliveredTime = so.completedAt
          ? new Date(so.completedAt).getTime()
          : (so.status === 'DELIVERED' || so.status === 'COMPLETED')
            ? new Date(so.updatedAt || order.updatedAt).getTime()
            : 0;
        const isReturnWindowPassed = deliveredTime > 0 ? (now.getTime() - deliveredTime) >= 3 * 60 * 1000 : false;

        if (isReturnWindowPassed) {
          if (this.settlementService) {
            await this.settlementService.settleSellerOrder(so.id);
            escrowReleased = true;
          }
        }
      }

      if (escrowReleased) {
        await this.completion.handleAffiliateEscrowReleased(order.id, now);
      }
    }

    // Phát sự kiện realtime Outbox cho Admin khi Shipper nộp tiền COD về sàn
    try {
      const shipperProfile = this.getShipperProfile(actor);
      await this.prisma.outboxEvent.create({
        data: {
          eventId: randomBytes(16).toString('hex'),
          type: 'shipper.cod_remitted',
          aggregateId: targetOrders[0]?.id || txCode,
          payload: {
            amount,
            method,
            txCode,
            shipperId: actor?.sub || shipperProfile.id,
            shipperName: shipperProfile.name,
            shipperCode: shipperProfile.code,
            affectedOrders: targetOrders.map((o) => o.code || o.id),
            timestamp: now.toISOString(),
          },
        },
      });
    } catch {
      // Non-blocking outbox emit
    }

    return {
      success: true,
      amount,
      txCode,
      affectedOrders: targetOrders.map((o) => o.code || o.id),
      message: 'Nộp tiền COD về sàn thành công',
    };
  }

  async getRemittedCodTotal() {
    const histories = await this.prisma.orderStatusHistory.findMany({
      where: {
        actorType: 'SHIPPER_COD_REMITTANCE',
      },
    });

    return histories.reduce((sum, h) => {
      const meta = (h.metadata as any) || {};
      return sum + (Number(meta.amount) || 0);
    }, 0);
  }

  async listRemittances() {
    const histories = await this.prisma.orderStatusHistory.findMany({
      where: {
        actorType: 'SHIPPER_COD_REMITTANCE',
      },
      orderBy: { createdAt: 'desc' },
    });

    return histories.map((h) => {
      const meta = (h.metadata as any) || {};
      return {
        id: h.id,
        shipperName: meta.shipperName || 'Nguyễn Văn Giao (Shipper HUKI)',
        shipperCode: h.actorId || 'SHIPPER-8899',
        licensePlate: meta.licensePlate || '66-F1 987.65',
        phone: meta.phone || '0988 776 655',
        amount: Number(meta.amount) || 0,
        method: meta.method || 'VietQR PayOS',
        txCode: meta.txCode || h.id,
        status: 'SUCCESS',
        createdAt: h.createdAt.toISOString(),
      };
    });
  }

  private shipperProfileOverrides = new Map<string, any>();

  updateShipperProfile(actor?: BookActor, body?: any) {
    const actorId = actor?.sub || 'ship-0000-4000-8000-000000000003';
    const existing = this.shipperProfileOverrides.get(actorId) || {};
    const updated = {
      ...existing,
      ...body,
      updatedAt: new Date().toISOString(),
    };
    this.shipperProfileOverrides.set(actorId, updated);
    this.shipperProfileOverrides.set('SHIPPER-8899', updated);
    this.shipperProfileOverrides.set('shipper-hung', updated);
    return updated;
  }

  getShipperProfile(actor?: BookActor) {
    const actorId = actor?.sub || 'ship-0000-4000-8000-000000000003';
    const override =
      this.shipperProfileOverrides.get(actorId) ||
      this.shipperProfileOverrides.get('SHIPPER-8899') ||
      {};
    return {
      id: 'ship-0000-4000-8000-000000000003',
      code: 'SHIPPER-8899',
      name: override.name || 'Nguyễn Văn Giao (Shipper HUKI)',
      phone: override.phone || '0988 776 655',
      email: override.email || 'shipper@huki.com',
      vehicleType: override.vehicleType || 'Xe máy Honda Wave RSX 110cc',
      licensePlate: override.licensePlate || '66-F1 987.65',
      activeZone: override.activeZone || 'Đồng Tháp (TP. Cao Lãnh & TP. Sa Đéc)',
      identityCard: override.identityCard || '087098001234',
      rating: 5.0,
      joinDate: '15/01/2026',
    };
  }

  async adminListShippers(actor?: BookActor) {
    const sellerOrders = await this.prisma.sellerOrder.findMany({
      where: { requiresShipping: true },
      include: { order: true },
    });

    const activeProfile = this.getShipperProfile(actor);

    let giaoDeliveredCount = 0;
    let giaoCodDebt = 0;
    let giaoWallet = 0;
    let giaoCodOrdersCount = 0;
    let giaoOnlineOrdersCount = 0;
    let giaoCodCollected = 0;
    let giaoOnlineTotal = 0;

    const remittedOrderHistories = await this.prisma.orderStatusHistory.findMany({
      where: { toStatus: 'COD_REMITTANCE' },
      select: { orderId: true },
    });
    const remittedOrderSet = new Set(remittedOrderHistories.map((h) => h.orderId).filter(Boolean));

    sellerOrders.forEach((so) => {
      const isDelivered = so.status === SellerOrderStatus.DELIVERED || so.status === SellerOrderStatus.COMPLETED;
      if (isDelivered) {
        giaoDeliveredCount += 1;
        const shippingFee = Number(so.shippingFee) || 30000;
        giaoWallet += shippingFee;
        const grandTotal = Number(so.grandTotal) || 0;
        if (so.order?.paymentMethod === 'COD') {
          giaoCodOrdersCount += 1;
          giaoCodCollected += grandTotal;
          const isRemitted = (so.order as any)?.isCodRemitted === true || remittedOrderSet.has(so.orderId);
          if (!isRemitted) {
            giaoCodDebt += Math.max(0, grandTotal - shippingFee);
          }
        } else {
          giaoOnlineOrdersCount += 1;
          giaoOnlineTotal += grandTotal;
        }
      }
    });

    // Lấy danh sách bưu tá thật từ identity-service (Zero Mock)
    const identityBase = (
      process.env.IDENTITY_SERVICE_URL ||
      `http://localhost:${process.env.IDENTITY_SERVICE_PORT || 3001}`
    ).replace(/\/$/, '');
    const internalKey = process.env.INTERNAL_SERVICE_KEY || '';
    let realShippers: any[] = [];
    try {
      const res = await fetch(`${identityBase}/api/v1/internal/users/by-role/DELIVERY_STAFF`, {
        headers: {
          'x-internal-service-key': internalKey,
        },
      });
      if (res.ok) {
        const json: any = await res.json();
        realShippers = Array.isArray(json?.data) ? json.data : [];
      }
    } catch {
      realShippers = [];
    }

    if (realShippers.length === 0) {
      return [];
    }

    return realShippers.map((u, idx) => {
      const isPrimary = idx === 0;
      const rawStatus = (u.status || '').toUpperCase();
      const isLocked = rawStatus === 'LOCKED' || rawStatus === 'BLOCKED';
      const joinDate = u.createdAt
        ? new Date(u.createdAt).toLocaleDateString('vi-VN')
        : 'N/A';

      return {
        id: u.id,
        code: `SHIPPER-${String(u.id).slice(0, 6).toUpperCase()}`,
        name: u.fullName || 'Bưu tá HuKi',
        phone: u.phone || 'Chưa cập nhật',
        email: u.email || 'N/A',
        vehicleType: isPrimary ? (activeProfile.vehicleType || 'Xe máy giao hàng') : 'Xe máy giao hàng',
        licensePlate: isPrimary ? (activeProfile.licensePlate || 'Đang cập nhật') : 'Đang cập nhật',
        zone: isPrimary ? (activeProfile.activeZone || 'Toàn khu vực') : 'Toàn khu vực',
        rating: 5.0,
        totalDeliveries: isPrimary ? giaoDeliveredCount : 0,
        codDebt: isPrimary ? giaoCodDebt : 0,
        codOrdersCount: isPrimary ? giaoCodOrdersCount : 0,
        onlineOrdersCount: isPrimary ? giaoOnlineOrdersCount : 0,
        codCollected: isPrimary ? giaoCodCollected : 0,
        onlineTotal: isPrimary ? giaoOnlineTotal : 0,
        walletBalance: isPrimary ? giaoWallet : 0,
        status: isLocked ? 'SUSPENDED' : 'ACTIVE',
        joinDate,
      };
    });
  }
}





