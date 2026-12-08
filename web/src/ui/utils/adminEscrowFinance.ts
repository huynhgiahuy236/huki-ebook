export interface AdminEscrowFinanceItem {
  effectiveSubtotal?: number;
  subtotal: number;
  paymentMethod?: string;
  paymentStatus?: string;
  remittanceInfo?: { isRemitted?: boolean } | null;
  isCodRemitted?: boolean;
  sellerNet?: number;
  platformFee?: number;
  affiliateCommission?: number;
  escrowStatus: string;
  refundStatus?: string | null;
  refundAmount?: number | null;
  returnAmount?: number | null;
  cancelledAt?: string | null;
  orderStatus?: string;
}

export interface AdminEscrowFinanceStats {
  actualEscrowHolding: number;
  actualEscrowCount: number;
  codPendingRemittance: number;
  codPendingCount: number;
  totalReleased: number;
  releasedCount: number;
  totalFrozen: number;
  frozenCount: number;
  totalRefunded: number;
  refundedCount: number;
  cancelledOrUnpaidCount: number;
  totalCount: number;
}

export function calculateAdminEscrowFinanceStats(
  items: AdminEscrowFinanceItem[],
): AdminEscrowFinanceStats {
  const stats: AdminEscrowFinanceStats = {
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
    cancelledOrUnpaidCount: 0,
    totalCount: items.length,
  };

  items.forEach((item) => {
    const itemAmount = Number(
      item.effectiveSubtotal !== undefined ? item.effectiveSubtotal : item.subtotal,
    ) || 0;
    const isCodUnremitted =
      item.paymentMethod === 'COD' &&
      !item.remittanceInfo?.isRemitted &&
      !item.isCodRemitted;
    const isUnpaidOnlineOrder =
      item.paymentMethod !== 'COD' &&
      Boolean(item.paymentStatus) &&
      item.paymentStatus !== 'SUCCEEDED' &&
      item.paymentStatus !== 'PARTIAL_REFUND';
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
      stats.cancelledOrUnpaidCount += 1;
      return;
    } else if (item.escrowStatus === 'FROZEN') {
      stats.totalFrozen += itemAmount;
      stats.frozenCount += 1;
    } else if (isCodUnremitted) {
      stats.codPendingRemittance += itemAmount;
      stats.codPendingCount += 1;
    } else if (isUnpaidOnlineOrder) {
      stats.cancelledOrUnpaidCount += 1;
      return;
    } else {
      stats.actualEscrowHolding += itemAmount;
      stats.actualEscrowCount += 1;
    }
  });

  return stats;
}
