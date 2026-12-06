'use client';

import Link from 'next/link';
import { summarizePackageItems } from '@/ui/utils/orderPackageStatus';

type OrderPackageOverviewProps = {
  orderId: string;
  sellerOrder: any;
  index: number;
};

const PACKAGE_STATUS_LABELS: Record<string, string> = {
  PENDING_PAYMENT: 'Chờ thanh toán',
  PENDING_CONFIRMATION: 'Chờ Shop xác nhận',
  CONFIRMED: 'Shop đã xác nhận',
  PREPARING: 'Đang chuẩn bị hàng',
  PROCESSING: 'Đang xử lý',
  SHIPPED: 'Đang vận chuyển',
  DELIVERED: 'Đã giao hàng',
  COMPLETED: 'Đã hoàn tất',
};

function getFormatLabel(format?: string) {
  const normalized = String(format || '').toUpperCase();
  if (normalized === 'BOTH') return 'Combo · Giấy + Ebook';
  if (normalized === 'DIGITAL' || normalized.includes('EBOOK')) return 'Ebook';
  return 'Sách giấy';
}

export default function OrderPackageOverview({
  orderId,
  sellerOrder,
  index,
}: OrderPackageOverviewProps) {
  const items = sellerOrder.items || [];
  const packageSummary = summarizePackageItems(items);
  const allItemsCancelled = packageSummary.isFullyCancelled ||
    (items.length === 0 && sellerOrder.status === 'CANCELLED');
  const status = String(sellerOrder.status || '').toUpperCase();
  const statusLabel = allItemsCancelled
    ? 'Đã hủy toàn bộ kiện'
    : PACKAGE_STATUS_LABELS[status] || 'Đang xử lý';
  const itemSubtotal = Number(
    sellerOrder.itemSubtotal ??
      items.reduce((sum: number, item: any) => {
        const quantity = Number(item.quantity || 1);
        const unitPrice = Number(item.unitPrice ?? item.price ?? 0);
        return sum + Number(item.netAmount ?? item.subtotal ?? unitPrice * quantity);
      }, 0),
  );
  const shippingFee = Number(sellerOrder.shippingFee || 0);
  const grandTotal = Number(sellerOrder.grandTotal ?? itemSubtotal + shippingFee);
  const storeName =
    sellerOrder.storeName ||
    sellerOrder.business?.displayName ||
    sellerOrder.business?.name ||
    `Gian hàng ${index + 1}`;

  return (
    <article className="overflow-hidden rounded-2xl border border-theme-border bg-theme-surface">
      <header className="flex flex-col gap-3 border-b border-theme-border px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <h3 className="text-sm font-semibold">Kiện #{sellerOrder.code}</h3>
            <span className="text-xs text-on-surface-variant">{storeName}</span>
          </div>
          <p className="mt-1 text-xs text-on-surface-variant">{statusLabel}</p>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          {sellerOrder.trackingCode && (
            <span className="text-on-surface-variant">
              {sellerOrder.carrier || 'Vận chuyển'} · <span className="font-mono text-on-surface">{sellerOrder.trackingCode}</span>
            </span>
          )}
          <Link
            href={`/orders/${orderId}/packages/${sellerOrder.id}`}
            className="font-medium text-theme-primary hover:underline"
          >
            Chi tiết kiện
          </Link>
        </div>
      </header>

      <div className="divide-y divide-theme-border px-4 sm:px-5">
        {items.map((item: any) => {
          const quantity = Number(item.quantity || 1);
          const unitPrice = Number(item.unitPrice ?? item.price ?? 0);
          const itemTotal = Number(item.netAmount ?? item.subtotal ?? unitPrice * quantity);

          return (
            <div
              key={item.id}
              className="grid grid-cols-[40px_minmax(0,1fr)_auto] items-center gap-3 py-3"
            >
              <div className="h-14 w-10 overflow-hidden rounded border border-theme-border bg-theme-bg">
                {(item.bookCoverUrl || item.coverUrl) && (
                  <img
                    src={item.bookCoverUrl || item.coverUrl}
                    alt={item.bookTitle || item.title || 'Sách'}
                    className="h-full w-full object-cover"
                  />
                )}
              </div>
              <div className="min-w-0">
                <p className="line-clamp-2 text-sm font-medium">
                  {item.bookTitle || item.title || 'Sách'}
                </p>
                <p className="mt-0.5 text-xs text-on-surface-variant">
                  {getFormatLabel(item.format)} · {quantity} × {unitPrice.toLocaleString('vi-VN')}đ
                  {item.cancelledAt && <span className="text-rose-700"> · Đã hủy</span>}
                </p>
              </div>
              <p className="whitespace-nowrap text-right text-sm font-medium">
                {itemTotal.toLocaleString('vi-VN')}đ
              </p>
            </div>
          );
        })}
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1 border-t border-theme-border px-4 py-3 text-xs sm:px-5">
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-on-surface-variant">
          <span>Tiền hàng <b className="text-on-surface">{itemSubtotal.toLocaleString('vi-VN')}đ</b></span>
          <span>Phí ship <b className="text-on-surface">{shippingFee.toLocaleString('vi-VN')}đ</b></span>
        </div>
        <p className="font-semibold">
          Tổng kiện <span className="text-theme-primary">{grandTotal.toLocaleString('vi-VN')}đ</span>
        </p>
      </footer>
    </article>
  );
}
