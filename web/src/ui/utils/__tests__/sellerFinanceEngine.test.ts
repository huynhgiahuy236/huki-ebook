import { describe, it, expect } from 'vitest';
import {
  DEFAULT_PLATFORM_COMMISSION_PERCENT,
  DEFAULT_PARTNER_REVENUE_PERCENT,
  DEFAULT_PLATFORM_FEE_RATE,
  formatRevenueSplitLabel,
  calculateSellerFinancials,
} from '../sellerFinanceEngine';

describe('sellerFinanceEngine commission and revenue split defaults (BUG-19)', () => {
  it('uses 95% partner / 5% platform fee as the single source of truth', () => {
    expect(DEFAULT_PLATFORM_COMMISSION_PERCENT).toBe(5);
    expect(DEFAULT_PARTNER_REVENUE_PERCENT).toBe(95);
    expect(DEFAULT_PLATFORM_FEE_RATE).toBe(0.05);
    expect(formatRevenueSplitLabel()).toBe('95% Đối tác • 5% Sàn');
    expect(formatRevenueSplitLabel(5, 'dash')).toBe('95% NXB - 5% Sàn');
    expect(formatRevenueSplitLabel(5, 'slash')).toBe('95% NXB / 5% Sàn');
  });

  it('computes 5% platform fee and 95% net revenue when escrow items lack precomputed fees', () => {
    const metrics = calculateSellerFinancials({
      escrowItems: [
        {
          id: 'order-1',
          subtotal: 100000,
          status: 'COMPLETED',
          orderStatus: 'COMPLETED',
          paymentStatus: 'PAID',
        } as any,
      ],
    });

    expect(metrics.totalGrossGMV).toBe(100000);
    expect(metrics.totalPlatformFee).toBe(5000);
    expect(metrics.totalNetRevenue).toBe(95000);
    expect(metrics.platformFeePercent).toBe(5);
  });

  it('excludes cancelled and refunded items from seller revenue totals', () => {
    const metrics = calculateSellerFinancials({
      escrowItems: [
        {
          id: 'active-item',
          subtotal: 100000,
          sellerNet: 95000,
          orderStatus: 'COMPLETED',
          paymentStatus: 'PAID',
          escrowStatus: 'RELEASED',
        },
        {
          id: 'cancelled-item',
          subtotal: 50000,
          sellerNet: 0,
          orderStatus: 'PARTIALLY_CANCELLED',
          paymentStatus: 'PAID',
          escrowStatus: 'CANCELLED',
        },
        {
          id: 'refunded-item',
          subtotal: 25000,
          sellerNet: 23750,
          orderStatus: 'COMPLETED',
          paymentStatus: 'REFUNDED',
          escrowStatus: 'REFUNDED',
        },
      ] as any,
    });

    expect(metrics.totalGrossGMV).toBe(100000);
    expect(metrics.totalNetRevenue).toBe(95000);
    expect(metrics.totalReleasedCount).toBe(1);
    expect(metrics.totalCount).toBe(1);
  });

  it('keeps HOLDING items in holdingEscrowAmount even after hold window elapses until backend settles to RELEASED', () => {
    const tenMinutesAgo = new Date(Date.now() - 600_000).toISOString();
    const metrics = calculateSellerFinancials({
      escrowItems: [
        {
          id: 'holding-item',
          subtotal: 108500,
          platformFee: 5425,
          sellerNet: 103075,
          orderStatus: 'COMPLETED',
          paymentStatus: 'SUCCEEDED',
          escrowStatus: 'HOLDING',
          deliveredAt: tenMinutesAgo,
          orderCreatedAt: tenMinutesAgo,
        },
        {
          id: 'refunded-by-flag',
          subtotal: 108500,
          platformFee: 5425,
          sellerNet: 103075,
          orderStatus: 'COMPLETED',
          paymentStatus: 'PARTIAL_REFUND',
          escrowStatus: 'HOLDING',
          refundStatus: 'SUCCEEDED',
        },
      ] as any,
    });

    expect(metrics.holdingEscrowAmount).toBe(103075);
    expect(metrics.holdingEscrowCount).toBe(1);
    expect(metrics.totalReleasedAmount).toBe(0);
    expect(metrics.releasedCount).toBe(0);
  });
});
