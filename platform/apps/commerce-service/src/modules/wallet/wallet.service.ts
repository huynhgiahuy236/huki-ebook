import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { Decimal } from '@prisma/client/runtime/library';
import { WalletTransactionType, Wallet } from '../../../prisma/generated/client';
import { BookActor } from '../../common/book-auth.guard';

import { WalletTransactionQueryDto } from './dto/wallet.dto';
import { getSellerScope, resolveStoreAndBusinessIds } from '../../common/seller-scope.util';

export interface WalletTransactionRef {
  referenceType?: string;
  referenceId?: string;
  description?: string;
  metadata?: Record<string, unknown>;
}

export interface WalletView {
  id: string;
  storeId: string;
  ownerUserId: string;
  availableBalance: number;
  pendingBalance: number;
  frozenBalance: number;
  totalBalance: number;
  currency: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface WalletTransactionView {
  id: string;
  walletId: string;
  type: WalletTransactionType;
  amount: number;
  availableBefore: number;
  availableAfter: number;
  pendingBefore: number;
  pendingAfter: number;
  frozenBefore: number;
  frozenAfter: number;
  referenceType?: string | null;
  referenceId?: string | null;
  description?: string | null;
  metadata?: any;
  createdAt: Date;
}

export interface PaginatedWalletTransactionsView {
  items: WalletTransactionView[];
  total: number;
  page: number;
  limit: number;
}

@Injectable()
export class WalletService {
  private readonly logger = new Logger(WalletService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Idempotent get or create wallet for a store/merchant (WAL-001)
   */
  async getOrCreateWallet(storeId: string, ownerUserId: string): Promise<WalletView> {
    const existing = await this.prisma.wallet.findUnique({
      where: { storeId },
    });
    if (existing) {
      return this.formatWalletView(existing);
    }

    try {
      const created = await this.prisma.wallet.create({
        data: {
          storeId,
          ownerUserId,
          availableBalance: new Decimal(0),
          pendingBalance: new Decimal(0),
          frozenBalance: new Decimal(0),
          currency: 'VND',
          version: 1,
        },
      });
      return this.formatWalletView(created);
    } catch (error) {
      // Handle unique constraint race condition
      const fallback = await this.prisma.wallet.findUnique({
        where: { storeId },
      });
      if (fallback) {
        return this.formatWalletView(fallback);
      }
      throw error;
    }
  }

  /**
   * Get wallet for a store with multi-vendor authorization check and automated sync with DB orders
   */
  async getWallet(storeId: string, actor?: BookActor): Promise<WalletView> {
    let wallet = await this.prisma.wallet.findUnique({
      where: { storeId },
    });
    if (!wallet) {
      // Auto-initialize wallet on first visit
      wallet = await this.prisma.wallet.create({
        data: {
          storeId,
          ownerUserId: actor?.sub || '8d501a4d-d846-45bd-8f15-fda4e30cf826',
          availableBalance: new Decimal(0),
          pendingBalance: new Decimal(0),
          frozenBalance: new Decimal(0),
          currency: 'VND',
          version: 1,
        },
      });
    }

    // Resolve candidate store & business IDs
    const resolvedIds = await resolveStoreAndBusinessIds(storeId, actor);
    const candidateStoreIds = new Set<string>(resolvedIds);
    let scope: any = null;
    try {
      scope = await getSellerScope(actor);
      scope?.storeIds?.forEach((id: string) => candidateStoreIds.add(id));
      scope?.businessIds?.forEach((id: string) => candidateStoreIds.add(id));
    } catch {
      // ignore
    }
    const storeIdList = Array.from(candidateStoreIds);

    const candidateWallets = await this.prisma.wallet.findMany({
      where: { storeId: { in: storeIdList } },
    });
    const walletIds = candidateWallets.map((w) => w.id);
    if (!walletIds.includes(wallet.id)) walletIds.push(wallet.id);

    if (actor && actor.role !== 'ADMIN' && actor.role !== 'PLATFORM_ADMIN') {
      const isOwner = wallet.ownerUserId === actor.sub;
      const isInActorScope =
        Boolean(scope?.isPlatformAdmin) ||
        Boolean(scope?.ownerUserIds?.includes(wallet.ownerUserId)) ||
        Boolean(scope?.storeIds?.includes(wallet.storeId)) ||
        Boolean(scope?.businessIds?.includes(wallet.storeId));

      const isAuthorized = isOwner || isInActorScope;
      if (!isAuthorized) {
        throw new ForbiddenException('Access denied: Unauthorized store wallet');
      }
    }

    // Sync available balance from delivered/completed orders in DB with proper escrow release checks
    if (this.prisma.sellerOrder) {
      let sellerOrders = (await this.prisma.sellerOrder.findMany({
        where: { storeId: { in: storeIdList } },
        include: {
          items: true,
          order: {
            include: {
              statusHistory: { orderBy: { createdAt: 'desc' } },
              refunds: {
                select: { orderItemId: true, status: true, amount: true },
              },
            },
          },
        },
      })) || [];

      const orderIds = Array.from(new Set(sellerOrders.map((so) => so.orderId).filter(Boolean)));
      const sellerOrderIds = sellerOrders.map((so) => so.id);
      const returnRequests =
        orderIds.length > 0
          ? (await (this.prisma as any).returnRequest?.findMany?.({
              where: { orderId: { in: orderIds } },
              select: {
                id: true,
                orderId: true,
                sellerOrderId: true,
                orderItemId: true,
                bookId: true,
                status: true,
              },
            })) || []
          : [];

      const settledSellerOrderIds = new Set<string>();
      if (sellerOrderIds.length > 0) {
        const ledgerRows =
          (await (this.prisma as any).ledgerTransaction?.findMany?.({
            where: {
              referenceType: 'ESCROW_SETTLEMENT',
              referenceId: { in: sellerOrderIds },
            },
            select: { referenceId: true },
          })) || [];
        ledgerRows.forEach((r: any) => {
          if (r?.referenceId) settledSellerOrderIds.add(r.referenceId);
        });

        const walletRows =
          (await (this.prisma as any).walletTransaction?.findMany?.({
            where: {
              referenceType: 'SETTLEMENT',
              referenceId: { in: sellerOrderIds },
            },
            select: { referenceId: true },
          })) || [];
        walletRows.forEach((r: any) => {
          if (r?.referenceId) settledSellerOrderIds.add(r.referenceId);
        });
      }

      let totalDeliveredNet = 0;
      let totalPendingNet = 0;
      let totalFrozenNet = 0;

      sellerOrders.forEach((so) => {
        const order = so.order;
        const histories = order?.statusHistory || [];
        const isCancelled =
          so.status === 'CANCELLED' ||
          order?.status === 'CANCELLED' ||
          order?.status === 'REFUNDED' ||
          order?.paymentStatus === 'REFUNDED' ||
          order?.paymentStatus === 'REFUND_PENDING';

        if (isCancelled) return;

        const orderRefunds = (order as any)?.refunds || [];
        const orderReturns = returnRequests.filter((r: any) => r.orderId === so.orderId);

        const allItems = so.items || [];
        const activeItems = allItems.filter((it: any) => {
          if (it.cancelledAt) return false;
          const itemRefunded = orderRefunds.some(
            (rf: any) => rf.orderItemId === it.id && rf.status === 'SUCCEEDED',
          );
          if (itemRefunded) return false;
          const itemHistoryRefunded = histories.some(
            (h) =>
              h.toStatus === 'ESCROW_REFUNDED' &&
              (h.metadata as any)?.orderItemId === it.id,
          );
          if (itemHistoryRefunded) return false;
          const itemReturn = orderReturns.find(
            (r: any) =>
              r.orderItemId === it.id ||
              (r.sellerOrderId === so.id && r.bookId === it.bookId),
          );
          if (itemReturn && itemReturn.status === 'REFUNDED') return false;
          return true;
        });

        if (allItems.length > 0 && activeItems.length === 0) {
          return;
        }

        const subtotal = Number(so.itemSubtotal) || 0;
        const shippingFee = Number(so.shippingFee) || 0;
        const grandTotal = Number(so.grandTotal) || 0;
        let merchandiseNet = grandTotal > 0 ? Math.max(0, grandTotal - shippingFee) : subtotal;
        if (allItems.length > 0 && activeItems.length < allItems.length) {
          merchandiseNet = activeItems.reduce(
            (sum: number, it: any) => sum + (Number(it.subtotal) || 0),
            0,
          );
        }
        const fee = Math.round(merchandiseNet * 0.05);
        const net = Math.max(0, merchandiseNet - fee);

        const isSettled = settledSellerOrderIds.has(so.id);
        const isEscrowReleased = histories.some(
          (h) =>
            (h.toStatus === 'ESCROW_RELEASED' || h.toStatus === 'SETTLED') &&
            (!h.sellerOrderId || h.sellerOrderId === so.id),
        );
        const isBuyerConfirmed = histories.some(
          (h) =>
            (h.toStatus === 'BUYER_CONFIRMED' ||
              h.toStatus === 'ORDER_CONFIRMED' ||
              (h.toStatus === 'COMPLETED' && h.actorType === 'USER')) &&
            (!h.sellerOrderId || h.sellerOrderId === so.id),
        );

        const isOrderLevelFrozen = (() => {
          const freezeEntry = histories.find(
            (h) =>
              (h.toStatus === 'ESCROW_FROZEN' || h.toStatus === 'DISPUTE_OPENED') &&
              (!h.sellerOrderId || h.sellerOrderId === so.id) &&
              !(h.metadata as any)?.orderItemId,
          );
          const unfreezeEntry = histories.find(
            (h) =>
              (h.toStatus === 'ESCROW_UNFROZEN' || h.toStatus === 'ESCROW_RELEASED' || h.toStatus.startsWith('RULING_')) &&
              (!h.sellerOrderId || h.sellerOrderId === so.id) &&
              !(h.metadata as any)?.orderItemId,
          );
          return !!freezeEntry && (!unfreezeEntry || new Date(freezeEntry.createdAt) > new Date(unfreezeEntry.createdAt));
        })();

        const isItemFrozen = (it: any): boolean => {
          if (isOrderLevelFrozen) return true;
          const itemReturns = orderReturns.filter(
            (r: any) =>
              r.orderItemId === it.id ||
              (!r.orderItemId && r.sellerOrderId === so.id && r.bookId === it.bookId),
          );
          if (
            itemReturns.some(
              (r: any) => !['REJECTED', 'ARBITRATED_SELLER_WINS', 'REPLACED', 'REFUNDED'].includes(r.status),
            )
          ) {
            return true;
          }
          const isSellerWon = itemReturns.some((r: any) => r.status === 'ARBITRATED_SELLER_WINS');
          if (isSellerWon) return false;
          const freezeEntry = histories.find(
            (h) =>
              (h.toStatus === 'ESCROW_FROZEN' || h.toStatus === 'DISPUTE_OPENED') &&
              (!h.sellerOrderId || h.sellerOrderId === so.id) &&
              (h.metadata as any)?.orderItemId === it.id,
          );
          const unfreezeEntry = histories.find(
            (h) =>
              (h.toStatus === 'ESCROW_UNFROZEN' || h.toStatus === 'ESCROW_RELEASED' || h.toStatus.startsWith('RULING_')) &&
              (!h.sellerOrderId || h.sellerOrderId === so.id) &&
              (h.metadata as any)?.orderItemId === it.id,
          );
          return !!freezeEntry && (!unfreezeEntry || new Date(freezeEntry.createdAt) > new Date(unfreezeEntry.createdAt));
        };

        const frozenItems = allItems.length > 0 ? activeItems.filter(isItemFrozen) : [];
        const cleanItems = allItems.length > 0 ? activeItems.filter((it: any) => !isItemFrozen(it)) : [];

        const calcNetForItems = (subset: any[]): number => {
          if (allItems.length === 0) return net;
          if (subset.length === 0) return 0;
          if (subset.length === allItems.length) return net;
          const subMerch = subset.reduce((s: number, it: any) => s + (Number(it.subtotal) || 0), 0);
          return Math.max(0, subMerch - Math.round(subMerch * 0.05));
        };

        const frozenNet = allItems.length > 0 ? calcNetForItems(frozenItems) : (isOrderLevelFrozen ? net : 0);
        const cleanNet = allItems.length > 0 ? calcNetForItems(cleanItems) : (isOrderLevelFrozen ? 0 : net);

        if (frozenNet > 0) {
          totalFrozenNet += frozenNet;
        }
        if (cleanNet <= 0) {
          return;
        }

        const hasPhysical =
          cleanItems.some(
            (it) => it.format === 'PHYSICAL' || it.format === 'BOTH',
          ) || (allItems.length === 0 && so.requiresShipping);

        if (!hasPhysical) {
          const isPaid =
            order?.paymentStatus === 'SUCCEEDED' ||
            order?.paymentStatus === 'PARTIAL_REFUND' ||
            so.status === 'COMPLETED';
          if (isSettled || isEscrowReleased || isBuyerConfirmed) {
            totalDeliveredNet += cleanNet;
          } else if (isPaid) {
            totalPendingNet += cleanNet;
          }
        } else {
          const isPhysicalDelivered = so.status === 'DELIVERED' || so.status === 'COMPLETED' || !!so.completedAt;
          const isCodOrder = order?.paymentMethod === 'COD';
          const isCodRemitted = histories.some((h) => h.orderId === order?.id && h.toStatus === 'COD_REMITTANCE');

          if (!isPhysicalDelivered) {
            totalPendingNet += cleanNet;
          } else if (isCodOrder && !isCodRemitted) {
            // Tiền COD shipper thu nhưng CHƯA nộp về sàn -> Chưa thể giữ ký quỹ hay giải ngân cho seller
          } else if (isSettled || isEscrowReleased || isBuyerConfirmed) {
            totalDeliveredNet += cleanNet;
          } else {
            totalPendingNet += cleanNet;
          }
        }
      });

      // Check actual debited/withdrawn amount from store payouts (POL-15)
      const payouts = await this.prisma.payoutRequest.findMany({
        where: {
          storeId: { in: storeIdList },
          status: { in: ['COMPLETED', 'APPROVED', 'PROCESSING'] },
        },
      });

      const totalWithdrawn = payouts.reduce(
        (sum, p) => sum + (p.amount ? Number(p.amount) : 0),
        0,
      );

      // Include non-payout available debits (e.g. RETURN_SHIPPING_FEE) and non-settlement credits
      // so getWallet reconciliation never overwrites deducted return shipping fees or adjustments.
      const extraWalletTxs = this.prisma.walletTransaction?.findMany
        ? await this.prisma.walletTransaction.findMany({
            where: {
              walletId: { in: walletIds },
              type: {
                in: [WalletTransactionType.DEBIT_AVAILABLE, WalletTransactionType.CREDIT_AVAILABLE],
              },
            },
            select: {
              type: true,
              amount: true,
              referenceType: true,
            },
          })
        : [];

      const PAYOUT_REF_TYPES = new Set(['PAYOUT', 'PAYOUT_REQUEST', 'WITHDRAWAL']);
      const SETTLEMENT_REF_TYPES = new Set(['SETTLEMENT', 'ORDER_ESCROW_RELEASE', 'ESCROW_SETTLEMENT']);
      let extraDebits = 0;
      let extraCredits = 0;
      for (const tx of extraWalletTxs || []) {
        const refType = String(tx.referenceType || '').toUpperCase();
        const amt = tx.amount ? Number(tx.amount) : 0;
        if (tx.type === WalletTransactionType.DEBIT_AVAILABLE && !PAYOUT_REF_TYPES.has(refType)) {
          extraDebits += amt;
        } else if (tx.type === WalletTransactionType.CREDIT_AVAILABLE && !SETTLEMENT_REF_TYPES.has(refType)) {
          extraCredits += amt;
        }
      }

      const calculatedAvailable = Math.max(
        0,
        totalDeliveredNet + extraCredits - totalWithdrawn - extraDebits,
      );
      const calculatedPending = Math.max(0, totalPendingNet);
      const calculatedFrozen = Math.max(0, totalFrozenNet);

      if (
        wallet.availableBalance.toNumber() !== calculatedAvailable ||
        wallet.pendingBalance.toNumber() !== calculatedPending ||
        wallet.frozenBalance.toNumber() !== calculatedFrozen
      ) {
        wallet = await this.prisma.wallet.update({
          where: { id: wallet.id },
          data: {
            availableBalance: new Decimal(calculatedAvailable),
            pendingBalance: new Decimal(calculatedPending),
            frozenBalance: new Decimal(calculatedFrozen),
          },
        });
      }
    }

    return this.formatWalletView(wallet);
  }

  /**
   * Get operational transaction history for a store with multi-vendor authorization check
   */
  async getTransactions(
    storeId: string,
    actor?: BookActor,
    query: WalletTransactionQueryDto = {},
  ): Promise<PaginatedWalletTransactionsView> {
    let wallet = await this.prisma.wallet.findUnique({
      where: { storeId },
    });
    if (!wallet) {
      wallet = await this.prisma.wallet.create({
        data: {
          storeId,
          ownerUserId: actor?.sub || '8d501a4d-d846-45bd-8f15-fda4e30cf826',
          availableBalance: new Decimal(0),
          pendingBalance: new Decimal(0),
          frozenBalance: new Decimal(0),
          currency: 'VND',
          version: 1,
        },
      });
    }

    // Resolve candidate store IDs and wallets
    const resolvedIds = await resolveStoreAndBusinessIds(storeId, actor);
    const candidateStoreIds = new Set<string>(resolvedIds);
    let scope: any = null;
    try {
      scope = await getSellerScope(actor);
      scope?.storeIds?.forEach((id: string) => candidateStoreIds.add(id));
      scope?.businessIds?.forEach((id: string) => candidateStoreIds.add(id));
    } catch {
      // ignore
    }
    const storeIdList = Array.from(candidateStoreIds);

    const candidateWallets = await this.prisma.wallet.findMany({
      where: { storeId: { in: storeIdList } },
    });
    const walletIds = candidateWallets.map((w) => w.id);
    if (!walletIds.includes(wallet.id)) walletIds.push(wallet.id);

    if (actor && actor.role !== 'ADMIN' && actor.role !== 'PLATFORM_ADMIN') {
      const isOwner = wallet.ownerUserId === actor.sub;
      const isInActorScope =
        Boolean(scope?.isPlatformAdmin) ||
        Boolean(scope?.ownerUserIds?.includes(wallet.ownerUserId)) ||
        Boolean(scope?.storeIds?.includes(wallet.storeId)) ||
        Boolean(scope?.businessIds?.includes(wallet.storeId));

      const isAuthorized = isOwner || isInActorScope;
      if (!isAuthorized) {
        throw new ForbiddenException('Access denied: Unauthorized store wallet');
      }
    }

    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    const rawItems = await this.prisma.walletTransaction.findMany({
      where: { walletId: { in: walletIds } },
      orderBy: { createdAt: 'desc' },
    });

    // BUG-101: Sổ cái biến động ví (/seller/finance) chỉ hiển thị biến động thực tế
    // sau khi toàn bộ các kiện hàng của đơn hàng (kể cả đa shop) đã done bên /seller/escrow.
    // Các dòng tạm giữ ký quỹ sớm (CREDIT_PENDING / ORDER_PAYMENT / ORDER_ITEM) được theo dõi bên /seller/escrow.
    const ORDER_BOUND_REF_TYPES = new Set([
      'SETTLEMENT',
      'ORDER_ESCROW_RELEASE',
      'RETURN_SHIPPING_FEE',
      'RETURN_SHIPPING_DEBT',
      'ESCROW_SETTLEMENT',
    ]);

    const candidateSellerOrderIds = Array.from(
      new Set(
        rawItems
          .filter((tx) => tx.referenceId && ORDER_BOUND_REF_TYPES.has(String(tx.referenceType || '')))
          .map((tx) => String(tx.referenceId)),
      ),
    );
    const candidateOrderIds = Array.from(
      new Set(
        rawItems
          .filter((tx) => ORDER_BOUND_REF_TYPES.has(String(tx.referenceType || '')))
          .map((tx) => String((tx.metadata as any)?.orderId || ''))
          .filter(Boolean),
      ),
    );

    const incompleteOrderIds = new Set<string>();
    const sellerOrderToOrderId = new Map<string, string>();
    if ((candidateSellerOrderIds.length > 0 || candidateOrderIds.length > 0) && this.prisma.sellerOrder?.findMany) {
      const refSellerOrders = candidateSellerOrderIds.length > 0
        ? await this.prisma.sellerOrder.findMany({
            where: { id: { in: candidateSellerOrderIds } },
            select: { id: true, orderId: true },
          })
        : [];
      for (const so of refSellerOrders) {
        sellerOrderToOrderId.set(so.id, so.orderId);
        if (so.orderId && !candidateOrderIds.includes(so.orderId)) {
          candidateOrderIds.push(so.orderId);
        }
      }

      if (candidateOrderIds.length > 0) {
        const allSiblings = await this.prisma.sellerOrder.findMany({
          where: { orderId: { in: candidateOrderIds } },
          select: {
            id: true,
            orderId: true,
            status: true,
            items: { select: { id: true, cancelledAt: true } },
            order: {
              select: {
                status: true,
                paymentStatus: true,
                refunds: { select: { orderItemId: true, status: true } },
              },
            },
          },
        });

        const openReturnRequests = this.prisma.returnRequest?.findMany
          ? await this.prisma.returnRequest.findMany({
              where: {
                orderId: { in: candidateOrderIds },
                status: {
                  in: [
                    'PENDING_REVIEW',
                    'FORWARDED_TO_SELLER',
                    'SELLER_ACCEPTED',
                    'SELLER_DISPUTED',
                    'ARBITRATED_BUYER_WINS',
                  ] as any,
                },
              },
              select: { orderId: true },
            })
          : [];
        const ordersWithOpenReturn = new Set(openReturnRequests.map((r: any) => String(r.orderId)));

        const settledSellerOrderIds = new Set(
          rawItems
            .filter(
              (tx) =>
                (tx.referenceType === 'SETTLEMENT' || tx.referenceType === 'ORDER_ESCROW_RELEASE') &&
                tx.referenceId,
            )
            .map((tx) => String(tx.referenceId)),
        );

        for (const so of allSiblings) {
          if (ordersWithOpenReturn.has(so.orderId)) {
            incompleteOrderIds.add(so.orderId);
            continue;
          }
          const order = so.order;
          const allItemsCancelledOrRefunded =
            so.items.length > 0 &&
            so.items.every(
              (it) =>
                Boolean(it.cancelledAt) ||
                (order?.refunds || []).some(
                  (rf) => rf.orderItemId === it.id && rf.status === 'SUCCEEDED',
                ),
            );
          const isPackageCancelledOrRefunded =
            so.status === 'CANCELLED' ||
            order?.status === 'CANCELLED' ||
            order?.status === 'REFUNDED' ||
            order?.paymentStatus === 'REFUNDED' ||
            allItemsCancelledOrRefunded;

          if (isPackageCancelledOrRefunded) continue;

          const isSettledOrCompleted =
            so.status === 'COMPLETED' || settledSellerOrderIds.has(so.id);
          if (!isSettledOrCompleted) {
            incompleteOrderIds.add(so.orderId);
          }
        }
      }
    }

    const filteredItems = rawItems.filter((tx) => {
      const refType = String(tx.referenceType || '');
      if (
        tx.type === WalletTransactionType.CREDIT_PENDING ||
        refType === 'ORDER_PAYMENT' ||
        refType === 'ORDER_ITEM'
      ) {
        return false;
      }
      if (ORDER_BOUND_REF_TYPES.has(refType)) {
        const orderId =
          String((tx.metadata as any)?.orderId || '') ||
          (tx.referenceId ? sellerOrderToOrderId.get(String(tx.referenceId)) || '' : '');
        if (orderId && incompleteOrderIds.has(orderId)) {
          return false;
        }
      }
      return true;
    });

    const total = filteredItems.length;
    const items = filteredItems.slice(skip, skip + limit);

    return {
      items: items.map((tx) => ({
        id: tx.id,
        walletId: tx.walletId,
        type: tx.type,
        amount: tx.amount.toNumber(),
        availableBefore: tx.availableBefore.toNumber(),
        availableAfter: tx.availableAfter.toNumber(),
        pendingBefore: tx.pendingBefore.toNumber(),
        pendingAfter: tx.pendingAfter.toNumber(),
        frozenBefore: tx.frozenBefore.toNumber(),
        frozenAfter: tx.frozenAfter.toNumber(),
        referenceType: tx.referenceType,
        referenceId: tx.referenceId,
        description: this.normalizeTransactionDescription(tx.description, tx.metadata),
        metadata: tx.metadata,
        createdAt: tx.createdAt,
      })),
      total,
      page,
      limit,
    };
  }

  private normalizeTransactionDescription(
    description?: string | null,
    metadata?: any,
  ): string {
    const raw = String(description || '').trim();
    if (!raw) return 'Biến động số dư ví';

    const pendingMatch = raw.match(/^Pending revenue credited from sub-order\s+(.+)$/i);
    if (pendingMatch) {
      return `Tạm giữ doanh thu đơn #${pendingMatch[1].trim()} vào ký quỹ Escrow (Chờ hạn đổi trả 3 phút)`;
    }

    const releasedMatch = raw.match(/^Escrow released net proceeds for sub-order\s+(.+)$/i);
    if (releasedMatch) {
      return `Giải ngân doanh thu thực nhận đơn #${releasedMatch[1].trim()} vào ví khả dụng`;
    }

    if (raw.includes('Chờ hạn đổi trả 2 phút')) {
      return raw.replace('Chờ hạn đổi trả 2 phút', 'Chờ hạn đổi trả 3 phút');
    }

    if (metadata?.orderCode && !raw.includes(String(metadata.orderCode))) {
      return `${raw} (#${metadata.orderCode})`;
    }
    return raw;
  }

  /**
   * Credit available balance (e.g. Escrow settlement release)
   */
  async creditAvailable(
    storeId: string,
    amount: number | Decimal,
    ref: WalletTransactionRef = {},
  ): Promise<WalletView> {
    const decAmount = this.validatePositiveAmount(amount);
    return this.executeTransition(storeId, decAmount, (wallet) => {
      const nextAvailable = wallet.availableBalance.add(decAmount);
      return {
        type: WalletTransactionType.CREDIT_AVAILABLE,
        nextAvailable,
        nextPending: wallet.pendingBalance,
        nextFrozen: wallet.frozenBalance,
      };
    }, ref);
  }

  /**
   * Credit pending balance (e.g. Incoming order payment held in Escrow)
   */
  async creditPending(
    storeId: string,
    amount: number | Decimal,
    ref: WalletTransactionRef = {},
  ): Promise<WalletView> {
    const decAmount = this.validatePositiveAmount(amount);
    return this.executeTransition(storeId, decAmount, (wallet) => {
      const nextPending = wallet.pendingBalance.add(decAmount);
      return {
        type: WalletTransactionType.CREDIT_PENDING,
        nextAvailable: wallet.availableBalance,
        nextPending,
        nextFrozen: wallet.frozenBalance,
      };
    }, ref);
  }

  /**
   * Credit frozen balance (e.g. Direct admin/sanction freeze)
   */
  async creditFrozen(
    storeId: string,
    amount: number | Decimal,
    ref: WalletTransactionRef = {},
  ): Promise<WalletView> {
    const decAmount = this.validatePositiveAmount(amount);
    return this.executeTransition(storeId, decAmount, (wallet) => {
      const nextFrozen = wallet.frozenBalance.add(decAmount);
      return {
        type: WalletTransactionType.CREDIT_FROZEN,
        nextAvailable: wallet.availableBalance,
        nextPending: wallet.pendingBalance,
        nextFrozen,
      };
    }, ref);
  }

  /**
   * Debit available balance (e.g. Withdrawal / Payout request)
   */
  async debitAvailable(
    storeId: string,
    amount: number | Decimal,
    ref: WalletTransactionRef = {},
  ): Promise<WalletView> {
    const decAmount = this.validatePositiveAmount(amount);
    return this.executeTransition(storeId, decAmount, (wallet) => {
      if (wallet.availableBalance.lessThan(decAmount)) {
        throw new BadRequestException(
          `Insufficient available balance: current ${wallet.availableBalance.toNumber()} < requested ${decAmount.toNumber()}`,
        );
      }
      const nextAvailable = wallet.availableBalance.sub(decAmount);
      return {
        type: WalletTransactionType.DEBIT_AVAILABLE,
        nextAvailable,
        nextPending: wallet.pendingBalance,
        nextFrozen: wallet.frozenBalance,
      };
    }, ref);
  }

  /**
   * Debit frozen balance (e.g. Bank payout completion / disbursement)
   */
  async debitFrozen(
    storeId: string,
    amount: number | Decimal,
    ref: WalletTransactionRef = {},
  ): Promise<WalletView> {
    const decAmount = this.validatePositiveAmount(amount);
    return this.executeTransition(storeId, decAmount, (wallet) => {
      if (wallet.frozenBalance.lessThan(decAmount)) {
        throw new BadRequestException(
          `Insufficient frozen balance: current ${wallet.frozenBalance.toNumber()} < requested ${decAmount.toNumber()}`,
        );
      }
      const nextFrozen = wallet.frozenBalance.sub(decAmount);
      return {
        type: WalletTransactionType.DEBIT_FROZEN,
        nextAvailable: wallet.availableBalance,
        nextPending: wallet.pendingBalance,
        nextFrozen,
      };
    }, ref);
  }

  /**
   * Move balance: Pending -> Available (Escrow safety hold period ended)
   */
  async movePendingToAvailable(
    storeId: string,
    amount: number | Decimal,
    ref: WalletTransactionRef = {},
  ): Promise<WalletView> {
    const decAmount = this.validatePositiveAmount(amount);
    return this.executeTransition(storeId, decAmount, (wallet) => {
      if (wallet.pendingBalance.lessThan(decAmount)) {
        throw new BadRequestException(
          `Insufficient pending balance: current ${wallet.pendingBalance.toNumber()} < requested ${decAmount.toNumber()}`,
        );
      }
      const nextPending = wallet.pendingBalance.sub(decAmount);
      const nextAvailable = wallet.availableBalance.add(decAmount);
      return {
        type: WalletTransactionType.MOVE_PENDING_TO_AVAILABLE,
        nextAvailable,
        nextPending,
        nextFrozen: wallet.frozenBalance,
      };
    }, ref);
  }

  /**
   * Move balance: Available -> Frozen (Dispute / Investigation freeze on available funds)
   */
  async moveAvailableToFrozen(
    storeId: string,
    amount: number | Decimal,
    ref: WalletTransactionRef = {},
  ): Promise<WalletView> {
    const decAmount = this.validatePositiveAmount(amount);
    return this.executeTransition(storeId, decAmount, (wallet) => {
      if (wallet.availableBalance.lessThan(decAmount)) {
        throw new BadRequestException(
          `Insufficient available balance: current ${wallet.availableBalance.toNumber()} < requested ${decAmount.toNumber()}`,
        );
      }
      const nextAvailable = wallet.availableBalance.sub(decAmount);
      const nextFrozen = wallet.frozenBalance.add(decAmount);
      return {
        type: WalletTransactionType.MOVE_AVAILABLE_TO_FROZEN,
        nextAvailable,
        nextPending: wallet.pendingBalance,
        nextFrozen,
      };
    }, ref);
  }

  /**
   * Move balance: Frozen -> Available (Dispute resolved in seller favor / unfreezing)
   */
  async moveFrozenToAvailable(
    storeId: string,
    amount: number | Decimal,
    ref: WalletTransactionRef = {},
  ): Promise<WalletView> {
    const decAmount = this.validatePositiveAmount(amount);
    return this.executeTransition(storeId, decAmount, (wallet) => {
      if (wallet.frozenBalance.lessThan(decAmount)) {
        throw new BadRequestException(
          `Insufficient frozen balance: current ${wallet.frozenBalance.toNumber()} < requested ${decAmount.toNumber()}`,
        );
      }
      const nextFrozen = wallet.frozenBalance.sub(decAmount);
      const nextAvailable = wallet.availableBalance.add(decAmount);
      return {
        type: WalletTransactionType.MOVE_FROZEN_TO_AVAILABLE,
        nextAvailable,
        nextPending: wallet.pendingBalance,
        nextFrozen,
      };
    }, ref);
  }

  /**
   * Move balance: Frozen -> Pending (Dispute dismissed back to standard escrow clearance)
   */
  async moveFrozenToPending(
    storeId: string,
    amount: number | Decimal,
    ref: WalletTransactionRef = {},
  ): Promise<WalletView> {
    const decAmount = this.validatePositiveAmount(amount);
    return this.executeTransition(storeId, decAmount, (wallet) => {
      if (wallet.frozenBalance.lessThan(decAmount)) {
        throw new BadRequestException(
          `Insufficient frozen balance: current ${wallet.frozenBalance.toNumber()} < requested ${decAmount.toNumber()}`,
        );
      }
      const nextFrozen = wallet.frozenBalance.sub(decAmount);
      const nextPending = wallet.pendingBalance.add(decAmount);
      return {
        type: WalletTransactionType.MOVE_FROZEN_TO_PENDING,
        nextAvailable: wallet.availableBalance,
        nextPending,
        nextFrozen,
      };
    }, ref);
  }

  /**
   * Move balance: Available -> Frozen within an existing Prisma transaction
   */
  async moveAvailableToFrozenWithTx(
    tx: any,
    storeId: string,
    amount: number | Decimal,
    ref: WalletTransactionRef = {},
  ): Promise<WalletView> {
    const decAmount = this.validatePositiveAmount(amount);
    return this.executeTransitionWithTx(tx, storeId, decAmount, (wallet) => {
      if (wallet.availableBalance.lessThan(decAmount)) {
        throw new BadRequestException(
          `Insufficient available balance: current ${wallet.availableBalance.toNumber()} < requested ${decAmount.toNumber()}`,
        );
      }
      const nextAvailable = wallet.availableBalance.sub(decAmount);
      const nextFrozen = wallet.frozenBalance.add(decAmount);
      return {
        type: WalletTransactionType.MOVE_AVAILABLE_TO_FROZEN,
        nextAvailable,
        nextPending: wallet.pendingBalance,
        nextFrozen,
      };
    }, ref);
  }

  /**
   * Move balance: Frozen -> Available within an existing Prisma transaction
   */
  async moveFrozenToAvailableWithTx(
    tx: any,
    storeId: string,
    amount: number | Decimal,
    ref: WalletTransactionRef = {},
  ): Promise<WalletView> {
    const decAmount = this.validatePositiveAmount(amount);
    return this.executeTransitionWithTx(tx, storeId, decAmount, (wallet) => {
      if (wallet.frozenBalance.lessThan(decAmount)) {
        throw new BadRequestException(
          `Insufficient frozen balance: current ${wallet.frozenBalance.toNumber()} < requested ${decAmount.toNumber()}`,
        );
      }
      const nextFrozen = wallet.frozenBalance.sub(decAmount);
      const nextAvailable = wallet.availableBalance.add(decAmount);
      return {
        type: WalletTransactionType.MOVE_FROZEN_TO_AVAILABLE,
        nextAvailable,
        nextPending: wallet.pendingBalance,
        nextFrozen,
      };
    }, ref);
  }

  /**
   * Debit frozen balance within an existing Prisma transaction (e.g. Bank payout completion)
   */
  async debitFrozenWithTx(
    tx: any,
    storeId: string,
    amount: number | Decimal,
    ref: WalletTransactionRef = {},
  ): Promise<WalletView> {
    const decAmount = this.validatePositiveAmount(amount);
    return this.executeTransitionWithTx(tx, storeId, decAmount, (wallet) => {
      if (wallet.frozenBalance.lessThan(decAmount)) {
        throw new BadRequestException(
          `Insufficient frozen balance: current ${wallet.frozenBalance.toNumber()} < requested ${decAmount.toNumber()}`,
        );
      }
      const nextFrozen = wallet.frozenBalance.sub(decAmount);
      return {
        type: WalletTransactionType.DEBIT_FROZEN,
        nextAvailable: wallet.availableBalance,
        nextPending: wallet.pendingBalance,
        nextFrozen,
      };
    }, ref);
  }

  /**
   * Helper: Atomic mutation execution with WAL-001 invariant checks and transaction audit logging
   */
  /**
   * Helper: Atomic mutation execution within an existing Prisma transaction
   */
  async executeTransitionWithTx(
    tx: any,
    storeId: string,
    amount: Decimal,
    calculate: (wallet: Wallet) => {
      type: WalletTransactionType;
      nextAvailable: Decimal;
      nextPending: Decimal;
      nextFrozen: Decimal;
    },
    ref: WalletTransactionRef,
  ): Promise<WalletView> {
    const wallet = await tx.wallet.findUnique({
      where: { storeId },
    });
    if (!wallet) {
      throw new NotFoundException(`Wallet not found for store ${storeId}`);
    }

    const { type, nextAvailable, nextPending, nextFrozen } = calculate(wallet);

    // Invariant: No negative balances
    if (nextAvailable.isNegative() || nextPending.isNegative() || nextFrozen.isNegative()) {
      throw new BadRequestException('Wallet balance cannot become negative (WAL-001 violation)');
    }

    // Optimistic concurrency / atomic update
    const updated = await tx.wallet.update({
      where: {
        storeId,
        version: wallet.version,
      },
      data: {
        availableBalance: nextAvailable,
        pendingBalance: nextPending,
        frozenBalance: nextFrozen,
        version: { increment: 1 },
      },
    });

    // Record immutable audit transaction
    await tx.walletTransaction.create({
      data: {
        walletId: wallet.id,
        type,
        amount,
        availableBefore: wallet.availableBalance,
        availableAfter: nextAvailable,
        pendingBefore: wallet.pendingBalance,
        pendingAfter: nextPending,
        frozenBefore: wallet.frozenBalance,
        frozenAfter: nextFrozen,
        referenceType: ref.referenceType,
        referenceId: ref.referenceId,
        description: ref.description,
        metadata: ref.metadata as any,
      },
    });

    return this.formatWalletView(updated);
  }

  private async executeTransition(
    storeId: string,
    amount: Decimal,
    calculate: (wallet: Wallet) => {
      type: WalletTransactionType;
      nextAvailable: Decimal;
      nextPending: Decimal;
      nextFrozen: Decimal;
    },
    ref: WalletTransactionRef,
  ): Promise<WalletView> {
    return this.prisma.$transaction(async (tx) => {
      return this.executeTransitionWithTx(tx, storeId, amount, calculate, ref);
    });
  }

  private validatePositiveAmount(amount: number | Decimal): Decimal {
    const dec = new Decimal(amount);
    if (dec.isNaN() || !dec.isFinite() || dec.lessThanOrEqualTo(0)) {
      throw new BadRequestException(`Transaction amount must be a positive number: got ${amount}`);
    }
    return dec;
  }

  private formatWalletView(wallet: Wallet): WalletView {
    const available = wallet.availableBalance.toNumber();
    const pending = wallet.pendingBalance.toNumber();
    const frozen = wallet.frozenBalance.toNumber();
    const total = available + pending + frozen;

    return {
      id: wallet.id,
      storeId: wallet.storeId,
      ownerUserId: wallet.ownerUserId,
      availableBalance: available,
      pendingBalance: pending,
      frozenBalance: frozen,
      totalBalance: total,
      currency: wallet.currency,
      version: wallet.version,
      createdAt: wallet.createdAt,
      updatedAt: wallet.updatedAt,
    };
  }

  /**
   * Get global wallet transaction history for Platform Admin across all stores
   */
  async getAdminTransactions(
    query: {
      page?: number;
      limit?: number;
      storeId?: string;
      type?: any;
      dateFrom?: string;
      dateTo?: string;
    } = {},
  ) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 10));
    const skip = (page - 1) * limit;

    const where: any = {};

    if (query.storeId) {
      const wallet = await this.prisma.wallet.findUnique({
        where: { storeId: query.storeId },
      });
      if (wallet) {
        where.walletId = wallet.id;
      } else {
        return { items: [], total: 0, page, limit };
      }
    }

    if (query.type) {
      where.type = query.type;
    }

    if (query.dateFrom || query.dateTo) {
      where.createdAt = {};
      if (query.dateFrom) {
        where.createdAt.gte = new Date(query.dateFrom);
      }
      if (query.dateTo) {
        where.createdAt.lte = new Date(query.dateTo);
      }
    }

    const [items, total] = await Promise.all([
      this.prisma.walletTransaction.findMany({
        where,
        include: {
          wallet: {
            select: {
              storeId: true,
              ownerUserId: true,
              currency: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.walletTransaction.count({ where }),
    ]);

    return {
      items: items.map((tx) => ({
        id: tx.id,
        walletId: tx.walletId,
        storeId: tx.wallet?.storeId || null,
        ownerUserId: tx.wallet?.ownerUserId || null,
        currency: tx.wallet?.currency || 'VND',
        type: tx.type,
        amount: tx.amount.toNumber(),
        availableBefore: tx.availableBefore.toNumber(),
        availableAfter: tx.availableAfter.toNumber(),
        pendingBefore: tx.pendingBefore.toNumber(),
        pendingAfter: tx.pendingAfter.toNumber(),
        frozenBefore: tx.frozenBefore.toNumber(),
        frozenAfter: tx.frozenAfter.toNumber(),
        referenceType: tx.referenceType,
        referenceId: tx.referenceId,
        description: tx.description,
        metadata: tx.metadata,
        createdAt: tx.createdAt.toISOString(),
      })),
      total,
      page,
      limit,
    };
  }

  async getMyWallet(userId: string): Promise<WalletView> {
    const storeId = `user_${userId}`;
    let myWallet = await this.prisma.wallet.findFirst({
      where: {
        OR: [{ storeId }, { ownerUserId: userId }],
      },
    });
    if (!myWallet) {
      myWallet = await this.prisma.wallet.create({
        data: {
          storeId,
          ownerUserId: userId,
          availableBalance: new Decimal(0),
          pendingBalance: new Decimal(0),
          frozenBalance: new Decimal(0),
          currency: 'VND',
        },
      });
    }
    return this.formatWalletView(myWallet);
  }

  async topupMyWallet(userId: string, amount: number): Promise<WalletView> {
    if (!amount || amount <= 0) {
      throw new BadRequestException('Số tiền nạp phải lớn hơn 0');
    }
    const storeId = `user_${userId}`;
    let myWallet = await this.prisma.wallet.findFirst({
      where: {
        OR: [{ storeId }, { ownerUserId: userId }],
      },
    });
    if (!myWallet) {
      myWallet = await this.prisma.wallet.create({
        data: {
          storeId,
          ownerUserId: userId,
          availableBalance: new Decimal(0),
          pendingBalance: new Decimal(0),
          frozenBalance: new Decimal(0),
          currency: 'VND',
        },
      });
    }

    const availableBefore = myWallet.availableBalance;
    const availableAfter = new Decimal(availableBefore).plus(amount);
    const targetWalletId = myWallet.id;
    const pendingBalance = myWallet.pendingBalance;
    const frozenBalance = myWallet.frozenBalance;

    const updated = await this.prisma.$transaction(async (tx) => {
      const up = await tx.wallet.update({
        where: { id: targetWalletId },
        data: {
          availableBalance: availableAfter,
        },
      });

      await tx.walletTransaction.create({
        data: {
          walletId: targetWalletId,
          type: 'CREDIT_AVAILABLE',
          amount: new Decimal(amount),
          availableBefore,
          availableAfter,
          pendingBefore: pendingBalance,
          pendingAfter: pendingBalance,
          frozenBefore: frozenBalance,
          frozenAfter: frozenBalance,
          referenceType: 'TOPUP',
          description: `Nạp ${amount.toLocaleString('vi-VN')} Xu vào ví`,
        },
      });

      return up;
    });

    return this.formatWalletView(updated);
  }

  async getMyTransactions(userId: string, page = 1, limit = 10) {
    const storeId = `user_${userId}`;
    const myWallet = await this.prisma.wallet.findFirst({
      where: {
        OR: [{ storeId }, { ownerUserId: userId }],
      },
    });
    if (!myWallet) {
      return { data: [], total: 0, page, limit, totalPages: 0 };
    }

    const [items, total] = await Promise.all([
      this.prisma.walletTransaction.findMany({
        where: { walletId: myWallet.id },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.walletTransaction.count({
        where: { walletId: myWallet.id },
      }),
    ]);

    return {
      data: items.map((t) => ({
        id: t.id,
        type: t.type,
        amount: Number(t.amount),
        availableBefore: Number(t.availableBefore),
        availableAfter: Number(t.availableAfter),
        description: t.description,
        createdAt: t.createdAt.toISOString(),
      })),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

}
