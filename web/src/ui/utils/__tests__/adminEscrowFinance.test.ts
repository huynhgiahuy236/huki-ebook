import { describe, expect, it } from 'vitest';
import { calculateAdminEscrowFinanceStats } from '../adminEscrowFinance';

describe('admin escrow financial statistics', () => {
  it('excludes cancelled lines and counts only the recorded refund amount', () => {
    const stats = calculateAdminEscrowFinanceStats([
      {
        subtotal: 100000,
        effectiveSubtotal: 90000,
        sellerNet: 85500,
        paymentMethod: 'ONLINE_PAYMENT',
        paymentStatus: 'SUCCEEDED',
        escrowStatus: 'HOLDING',
      },
      {
        subtotal: 50000,
        effectiveSubtotal: 50000,
        sellerNet: 0,
        escrowStatus: 'CANCELLED',
        orderStatus: 'PARTIALLY_CANCELLED',
        cancelledAt: '2026-12-07T00:00:00.000Z',
      },
      {
        subtotal: 40000,
        effectiveSubtotal: 35000,
        escrowStatus: 'REFUNDED',
        refundStatus: 'SUCCEEDED',
        refundAmount: 32000,
      },
      {
        subtotal: 80000,
        effectiveSubtotal: 80000,
        paymentMethod: 'ONLINE_PAYMENT',
        paymentStatus: 'PENDING',
        escrowStatus: 'HOLDING',
      },
    ]);

    expect(stats.actualEscrowHolding).toBe(90000);
    expect(stats.actualEscrowCount).toBe(1);
    expect(stats.totalRefunded).toBe(32000);
    expect(stats.refundedCount).toBe(1);
    expect(stats.totalCount).toBe(4);
  });
});
