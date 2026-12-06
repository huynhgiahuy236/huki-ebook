export interface PackageItemStatus {
  cancelledAt?: string | Date | null;
}

export function summarizePackageItems<T extends PackageItemStatus>(items: readonly T[]) {
  const cancelledCount = items.filter((item) => Boolean(item.cancelledAt)).length;
  const activeCount = items.length - cancelledCount;

  return {
    totalCount: items.length,
    activeCount,
    cancelledCount,
    isFullyCancelled: items.length > 0 && activeCount === 0,
  };
}
