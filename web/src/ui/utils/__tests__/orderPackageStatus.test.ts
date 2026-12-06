import { describe, expect, it } from 'vitest';
import { summarizePackageItems } from '../orderPackageStatus';

describe('summarizePackageItems', () => {
  it('keeps a package active while any item remains uncancelled', () => {
    expect(
      summarizePackageItems([
        { cancelledAt: '2026-12-01T10:00:00Z' },
        { cancelledAt: null },
      ]),
    ).toEqual({
      totalCount: 2,
      activeCount: 1,
      cancelledCount: 1,
      isFullyCancelled: false,
    });
  });

  it('marks a package cancelled only when every item is cancelled', () => {
    expect(
      summarizePackageItems([
        { cancelledAt: '2026-12-01T10:00:00Z' },
        { cancelledAt: '2026-12-01T10:05:00Z' },
      ]),
    ).toEqual({
      totalCount: 2,
      activeCount: 0,
      cancelledCount: 2,
      isFullyCancelled: true,
    });
  });
});
