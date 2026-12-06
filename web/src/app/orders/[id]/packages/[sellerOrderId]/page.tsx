'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { orderApi, type ReturnRequestData } from '@/ui/api/orderApi';
import CancelOrderItemsModal, {
  type CancelOrderItemsPayload,
} from '@/ui/components/order/CancelOrderItemsModal';
import EscrowCountdown from '@/ui/components/order/EscrowCountdown';
import OrderProgressStepper, {
  type OrderProgressStep,
} from '@/ui/components/order/OrderProgressStepper';
import ReturnRequestModal from '@/ui/components/order/ReturnRequestModal';
import { useAuth } from '@/ui/context/AuthContext';
import { useToast } from '@/ui/context/ToastContext';
import { ESCROW_CONFIG } from '@/ui/constants/escrowConfig';
import { realtimeSyncBus, type SyncMessage } from '@/ui/services/realtimeSyncBus';
import { summarizePackageItems } from '@/ui/utils/orderPackageStatus';

const RETURN_STATUS_LABELS: Record<string, string> = {
  WAITING_FORWARD: 'Chờ sàn chuyển yêu cầu cho Shop',
  PENDING_REVIEW: 'Đang chờ sàn xem xét',
  FORWARDED_TO_SELLER: 'Đã chuyển Shop · chờ phản hồi',
  SELLER_ACCEPTED: 'Shop đã chấp nhận',
  SELLER_DISPUTED: 'Shop đang khiếu nại',
  ARBITRATED_BUYER_WINS: 'Được duyệt · chờ hoàn tiền',
  ARBITRATED_SELLER_WINS: 'Sàn không chấp nhận yêu cầu',
  REFUNDED: 'Đã hoàn tiền',
  REPLACED: 'Đã gửi hàng thay thế',
  REJECTED: 'Yêu cầu bị từ chối',
  COMPLETED: 'Đã hoàn tất',
};

const PACKAGE_STATUS_LABELS: Record<string, string> = {
  PENDING_PAYMENT: 'Chờ thanh toán',
  PENDING_CONFIRMATION: 'Chờ Shop xác nhận',
  CONFIRMED: 'Shop đã xác nhận',
  PREPARING: 'Shop đang chuẩn bị hàng',
  PROCESSING: 'Đang xử lý',
  SHIPPED: 'Đang vận chuyển',
  DELIVERED: 'Đã giao hàng',
  COMPLETED: 'Đã hoàn tất',
};

function getFormatLabel(format?: string) {
  const normalized = String(format || '').toUpperCase();
  if (normalized === 'BOTH') return 'Combo · Sách giấy + Ebook';
  if (normalized === 'DIGITAL' || normalized.includes('EBOOK')) return 'Ebook';
  return 'Sách giấy';
}

function formatTime(value?: string | Date | null, fallback = 'Chưa cập nhật') {
  if (!value) return fallback;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return fallback;
  return date.toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function isWithinReturnWindow(startTime?: string | Date | null) {
  if (!startTime) return false;
  const elapsed = (Date.now() - new Date(startTime).getTime()) / 1000;
  return Number.isFinite(elapsed) &&
    elapsed >= 0 &&
    elapsed < ESCROW_CONFIG.HOLD_DURATION_SECONDS;
}

function getReturnShipmentLabel(request: ReturnRequestData) {
  if (request.returnShipmentStatus === 'STORE_RECEIVED' || request.sellerReceivedAt) {
    return 'Shop đã xác nhận nhận hàng';
  }
  switch (request.returnShipmentStatus) {
    case 'NO_SHIPPING_REQUIRED':
      return 'Không cần gửi hàng hoàn';
    case 'PENDING_PICKUP':
      return 'Chờ bưu tá lấy hàng hoàn';
    case 'RETURNING':
      return 'Hàng hoàn đang vận chuyển về Shop';
    case 'RETURNED_TO_STORE':
      return 'Đã giao về Shop · chờ Shop xác nhận';
    default:
      return null;
  }
}

function getReturnStatusLabel(request: ReturnRequestData) {
  if (request.status === 'SELLER_ACCEPTED') {
    if (request.returnShipmentStatus === 'STORE_RECEIVED' || request.sellerReceivedAt) {
      return 'Shop đã nhận hàng · chờ sàn hoàn tiền';
    }
    if (request.requiresShipping === false || request.returnScope === 'DIGITAL') {
      return 'Shop đã chấp nhận · chờ xử lý hoàn tiền';
    }
    return 'Shop đã chấp nhận · chờ gửi hàng hoàn';
  }
  return RETURN_STATUS_LABELS[request.status] || 'Yêu cầu đang được xử lý';
}

function getCancellationLabel(itemId: string, refunds: any[] = []) {
  const itemRefunds = refunds
    .filter((refund) => refund.orderItemId === itemId)
    .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
  const refund = itemRefunds[0];
  if (!refund) return 'Đã hủy trước khi thanh toán';
  const amount = Number(refund.amount || 0).toLocaleString('vi-VN');
  if (refund.status === 'SUCCEEDED') return `Đã hoàn ${amount}đ`;
  if (refund.status === 'FAILED') return `Hoàn ${amount}đ thất bại · cần liên hệ hỗ trợ`;
  return `Chờ hoàn ${amount}đ`;
}

function buildProgress(
  order: any,
  sellerOrder: any,
  isDigital: boolean,
): { steps: OrderProgressStep[]; width: string } {
  const status = String(sellerOrder.status || '').toUpperCase();
  const isConfirmed = ['CONFIRMED', 'PREPARING', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'COMPLETED'].includes(status);
  const isPreparing = status === 'PREPARING' || status === 'PROCESSING';
  const isShipped = status === 'SHIPPED';
  const isDelivered = status === 'DELIVERED' || status === 'COMPLETED';
  const paid = ['PAID', 'SUCCEEDED', 'PARTIAL_REFUND', 'COMPLETED'].includes(String(order.paymentStatus || '').toUpperCase());

  if (isDigital) {
    const paidTime = order.paidAt || sellerOrder.completedAt || sellerOrder.updatedAt || order.createdAt;
    return {
      width: paid ? 'calc(100% - 4rem)' : '0%',
      steps: [
        { id: 1, title: 'Đặt hàng thành công', time: formatTime(order.createdAt), status: 'completed', icon: 'check' },
        { id: 2, title: 'Xác nhận thanh toán', time: paid ? 'Đã thanh toán' : 'Chờ thanh toán', status: paid ? 'completed' : 'current', icon: 'verified' },
        { id: 3, title: 'Kích hoạt bản quyền Ebook', time: paid ? 'Đã kích hoạt DRM' : 'Chờ thanh toán', status: paid ? 'completed' : 'upcoming', icon: 'lock_person' },
        {
          id: 4,
          title: 'Sẵn sàng đọc sách',
          time: paid ? 'Đã thêm vào Tủ Sách' : 'Chờ hoàn tất',
          status: paid ? 'completed' : 'upcoming',
          icon: 'auto_stories',
          returnAlert: paid && isWithinReturnWindow(paidTime),
        },
      ],
    };
  }

  const shippedOrDelivered = isShipped || isDelivered;
  const deliveredAt = sellerOrder.completedAt || sellerOrder.deliveredAt || sellerOrder.updatedAt;
  return {
    width: isDelivered
      ? 'calc(100% - 6rem)'
      : isShipped
        ? '75%'
        : isPreparing
          ? '50%'
          : isConfirmed
            ? '25%'
            : '0%',
    steps: [
      { id: 1, title: 'Đặt hàng thành công', time: formatTime(order.createdAt), status: 'completed', icon: 'check' },
      {
        id: 2,
        title: 'Shop tiếp nhận',
        time: sellerOrder.confirmedAt ? formatTime(sellerOrder.confirmedAt) : isConfirmed ? 'Đã tiếp nhận' : 'Chờ xác nhận',
        status: isConfirmed ? 'completed' : 'current',
        icon: 'receipt_long',
      },
      {
        id: 3,
        title: 'Chuẩn bị hàng',
        time: shippedOrDelivered ? 'Đã chuẩn bị hàng' : isPreparing ? 'Đang đóng gói' : 'Chờ xử lý',
        status: shippedOrDelivered ? 'completed' : isPreparing ? 'current' : 'upcoming',
        icon: 'inventory_2',
      },
      {
        id: 4,
        title: 'Đang vận chuyển',
        time: shippedOrDelivered ? sellerOrder.carrier || 'Đang giao tận nơi' : 'Chờ gửi hàng',
        status: isDelivered ? 'completed' : isShipped ? 'current' : 'upcoming',
        icon: 'local_shipping',
      },
      {
        id: 5,
        title: 'Giao hàng thành công',
        time: isDelivered ? formatTime(deliveredAt, 'Đã giao thành công') : 'Chưa giao',
        status: isDelivered ? 'completed' : 'upcoming',
        icon: 'home_pin',
        returnAlert: isDelivered && isWithinReturnWindow(deliveredAt),
      },
    ],
  };
}

export default function SellerOrderDetailPage() {
  const params = useParams();
  const orderId = typeof params?.id === 'string' ? params.id : '';
  const sellerOrderId = typeof params?.sellerOrderId === 'string' ? params.sellerOrderId : '';
  const router = useRouter();
  const { isLoggedIn, isLoading: isAuthLoading } = useAuth();
  const { showToast } = useToast();
  const [order, setOrder] = useState<any>(null);
  const [returnRequests, setReturnRequests] = useState<ReturnRequestData[]>([]);
  const [replacements, setReplacements] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const [isSubmittingCancel, setIsSubmittingCancel] = useState(false);
  const [returnItem, setReturnItem] = useState<any>(null);
  const [settledEscrowFlows, setSettledEscrowFlows] = useState<Record<string, boolean>>({});

  const fetchDetails = useCallback(async (silent = false) => {
    if (!orderId || !sellerOrderId) return;
    if (!silent) setIsLoading(true);
    setLoadError('');
    try {
      const [orderResponse, returnResponse] = await Promise.all([
        orderApi.getBuyerOrderDetail(orderId),
        orderApi.getBuyerReturnRequests({ orderId }),
      ]);
      if (!orderResponse.success || !orderResponse.data) {
        throw new Error(orderResponse.error?.message || 'Không thể tải chi tiết đơn hàng.');
      }
      if (!returnResponse.success || !Array.isArray(returnResponse.data)) {
        throw new Error(returnResponse.error?.message || 'Không thể tải trạng thái đổi trả của đơn hàng.');
      }
      setOrder(orderResponse.data);
      setReturnRequests(returnResponse.data);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Không thể tải chi tiết kiện hàng.');
    } finally {
      if (!silent) setIsLoading(false);
    }
  }, [orderId, sellerOrderId]);

  useEffect(() => {
    void fetchDetails();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void fetchDetails(true);
    }, 30000);
    const unsubscribe = realtimeSyncBus.subscribe((message: SyncMessage<any>) => {
      const eventType = String(message.type);
      if (![
        'ORDER_STATUS_CHANGED',
        'ORDER_PAYMENT_SUCCEEDED',
        'ORDER_CANCELLED',
        'ORDER_ITEM_CANCELLED',
        'ORDER_DELIVERED',
        'RETURN_REQUESTED',
        'RETURN_SELLER_ACCEPTED',
        'RETURN_SELLER_DISPUTED',
        'RETURN_COMPLETED',
        'RETURN_DELIVERED_TO_STORE',
        'DISPUTE_ARBITRATED',
        'RETURN_RESOLVED',
        'ESCROW_UPDATED',
        'ESCROW_REFUNDED',
        'ESCROW_RELEASED',
      ].includes(eventType)) return;
      const data = (message.payload as any) || (message as any).data || {};
      if (data.orderId && data.orderId !== orderId) return;
      if (data.sellerOrderId && data.sellerOrderId !== sellerOrderId) return;
      void fetchDetails(true);
    }, { role: 'BUYER' });
    return () => {
      window.clearInterval(timer);
      unsubscribe();
    };
  }, [fetchDetails, orderId, sellerOrderId]);

  useEffect(() => {
    if (!isLoggedIn || !orderId) return;
    setReplacements([]);
    let active = true;
    const fetchReplacements = async () => {
      try {
        const response = await orderApi.getBuyerReplacements();
        if (!response.success || !Array.isArray(response.data)) {
          throw new Error(response.error?.message || 'Không thể tải thông tin sách đổi.');
        }
        if (active) setReplacements(response.data);
      } catch (error) {
        if (active) {
          showToast({
            title: 'Không thể tải thông tin sách đổi',
            message: error instanceof Error ? error.message : 'Vui lòng thử tải lại trang.',
          }, 'error');
        }
      }
    };
    void fetchReplacements();
    return () => {
      active = false;
    };
  }, [isLoggedIn, orderId, showToast]);

  const sellerOrder = useMemo(
    () => order?.sellerOrders?.find((candidate: any) => candidate.id === sellerOrderId) || null,
    [order, sellerOrderId],
  );
  const items = sellerOrder?.items || [];
  const ebookItems = items.filter((item: any) => {
    const format = String(item.format || '').toUpperCase();
    return format === 'DIGITAL' || format.includes('EBOOK');
  });
  const physicalItems = items.filter((item: any) => {
    const format = String(item.format || '').toUpperCase();
    return format !== 'DIGITAL' && format !== 'BOTH' && !format.includes('EBOOK');
  });
  const getItemAmount = (item: any) =>
    Number(item.netAmount ?? item.subtotal ?? Number(item.unitPrice ?? item.price ?? 0) * Number(item.quantity || 1));
  const ebookSubtotal = ebookItems.reduce((sum: number, item: any) => sum + getItemAmount(item), 0);
  const physicalSubtotal = physicalItems.reduce((sum: number, item: any) => sum + getItemAmount(item), 0);
  const packageSummary = summarizePackageItems(items);
  const isPackageCancelled = packageSummary.isFullyCancelled ||
    (items.length === 0 && sellerOrder?.status === 'CANCELLED');
  const isDelivered = sellerOrder?.status === 'DELIVERED' || sellerOrder?.status === 'COMPLETED';
  const isPaid = Boolean(order && (
    ['PAID', 'SUCCEEDED', 'PARTIAL_REFUND', 'COMPLETED'].includes(String(order.paymentStatus || '').toUpperCase()) ||
    ['CONFIRMED', 'PROCESSING', 'SHIPPING', 'DELIVERED', 'COMPLETED'].includes(String(order.status || '').toUpperCase())
  ));
  const canCancelItems = Boolean(
    sellerOrder &&
    !isPackageCancelled &&
    String(order?.status || '').toUpperCase() !== 'CANCELLED' &&
    ['PENDING_PAYMENT', 'PENDING_CONFIRMATION'].includes(String(sellerOrder.status || '').toUpperCase()) &&
    items.some((item: any) => {
      const format = String(item.format || '').toUpperCase();
      return !item.cancelledAt && format !== 'DIGITAL' && !format.includes('EBOOK');
    }),
  );
  const isDigitalPackage = Boolean(
    sellerOrder && (!sellerOrder.requiresShipping || items.every((item: any) => String(item.format || '').toUpperCase() === 'DIGITAL')),
  );
  const packageStatusLabel = isPackageCancelled
    ? 'Đã hủy toàn bộ kiện'
    : PACKAGE_STATUS_LABELS[String(sellerOrder?.status || '').toUpperCase()] || 'Đang cập nhật';
  const progress = useMemo(
    () => order && sellerOrder ? buildProgress(order, sellerOrder, isDigitalPackage) : null,
    [isDigitalPackage, order, sellerOrder],
  );

  const handleCancelItems = async (payload: CancelOrderItemsPayload) => {
    if (!order || !sellerOrder) return;
    try {
      setIsSubmittingCancel(true);
      const response = await orderApi.cancelBuyerSubOrder(order.id, sellerOrder.id, payload);
      if (!response.success) {
        throw new Error(response.error?.message || 'Không thể hủy các mặt hàng đã chọn.');
      }
      setCancelModalOpen(false);
      showToast({
        title: 'Đã cập nhật các mặt hàng',
        message: isPaid
          ? `Đã ghi nhận yêu cầu hoàn tiền cho ${payload.itemIds.length} mặt hàng.`
          : `Đã hủy ${payload.itemIds.length} mặt hàng; các mặt hàng còn lại tiếp tục theo tiến trình kiện.`,
      }, 'success');
      if (
        !isPaid &&
        order.paymentMethod === 'ONLINE_PAYMENT' &&
        response.data?.status !== 'CANCELLED' &&
        Number(response.data?.grandTotal) > 0
      ) {
        router.push(`/checkout/payment/${order.id}`);
        return;
      }
      await fetchDetails(true);
    } catch (error) {
      showToast({
        title: 'Hủy mặt hàng thất bại',
        message: error instanceof Error ? error.message : 'Không thể hủy các mặt hàng đã chọn.',
      }, 'error');
    } finally {
      setIsSubmittingCancel(false);
    }
  };

  if (isLoading || (isAuthLoading && !order)) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-theme-bg text-on-surface-variant">
        <span className="material-symbols-outlined animate-spin mr-2">progress_activity</span>
        Đang tải chi tiết kiện hàng...
      </div>
    );
  }

  if (!isLoggedIn) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-3 bg-theme-bg text-on-surface">
        <h1 className="text-xl font-bold">Vui lòng đăng nhập</h1>
        <Link href="/login" className="text-theme-primary underline">Đăng nhập để xem đơn hàng</Link>
      </div>
    );
  }

  if (loadError || !order || !sellerOrder) {
    return (
      <main className="min-h-screen flex flex-col items-center justify-center gap-4 bg-theme-bg p-6 text-center">
        <span className="material-symbols-outlined text-4xl text-rose-500">error</span>
        <p className="text-sm text-on-surface">{loadError || 'Không tìm thấy kiện hàng trong đơn này.'}</p>
        <Link href={`/orders/${orderId}`} className="text-theme-primary underline">Quay lại đơn hàng</Link>
      </main>
    );
  }

  const storeName = sellerOrder.storeName || sellerOrder.business?.displayName || 'Gian hàng';
  const itemRequests = (itemId: string) => returnRequests
    .filter((request) => request.orderItemId === itemId)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  const orderPaidAt = order.paidAt || sellerOrder.completedAt || sellerOrder.updatedAt || order.createdAt;
  const deliveredAt = sellerOrder.completedAt || sellerOrder.deliveredAt || sellerOrder.updatedAt;
  const packageReplacements = replacements.filter(
    (replacement) =>
      replacement.orderId === order.id || replacement.sellerOrderId === sellerOrder.id,
  );
  const formatForReturn = (item: any): 'DIGITAL' | 'PHYSICAL' | 'BOTH' => {
    const format = String(item.format || '').toUpperCase();
    return format === 'BOTH' ? 'BOTH' : format === 'DIGITAL' ? 'DIGITAL' : 'PHYSICAL';
  };
  const canRequestReturn = (item: any, requests: ReturnRequestData[]) => {
    if (item.cancelledAt || !isPaid || requests.some((request) => request.status !== 'REJECTED')) return false;
    const format = formatForReturn(item);
    const escrowFlowId = `${sellerOrder?.id}_${format === 'DIGITAL' ? 'ebook' : 'physical'}`;
    if (settledEscrowFlows[escrowFlowId]) return false;
    if (format === 'DIGITAL') return isWithinReturnWindow(orderPaidAt);
    return isDelivered && isWithinReturnWindow(deliveredAt);
  };
  const returnDisabledReason = (item: any) => {
    const format = formatForReturn(item);
    if (!isPaid) return 'Chỉ có thể gửi yêu cầu sau khi thanh toán thành công.';
    if (format !== 'DIGITAL' && !isDelivered) return 'Chờ sách giấy giao thành công mới mở yêu cầu hoàn.';
    const escrowFlowId = `${sellerOrder.id}_${format === 'DIGITAL' ? 'ebook' : 'physical'}`;
    if (settledEscrowFlows[escrowFlowId]) return 'Thời hạn đổi trả đã kết thúc.';
    const startTime = format === 'DIGITAL' ? orderPaidAt : deliveredAt;
    return isWithinReturnWindow(startTime)
      ? 'Đã có yêu cầu hoàn đang xử lý.'
      : `Đã hết thời hạn đổi trả ${ESCROW_CONFIG.DURATION_LABEL}.`;
  };
  const handleEscrowRelease = async ({ subOrderId, auto }: { subOrderId?: string; auto: boolean }) => {
    if (!order || !subOrderId) return;
    try {
      const response = await orderApi.confirmDelivered(order.id, subOrderId);
      if (!response.success) {
        throw new Error(response.error?.message || 'Không thể xác nhận hoàn tất ký quỹ.');
      }
      setSettledEscrowFlows((current) => ({ ...current, [subOrderId]: true }));
      const isEbookFlow = subOrderId.endsWith('_ebook');
      const amount = isEbookFlow
        ? ebookSubtotal
        : physicalSubtotal + Number(sellerOrder.shippingFee || 0);
      showToast({
        title: auto ? `Hết hạn ký quỹ ${ESCROW_CONFIG.DURATION_LABEL}` : 'Xác nhận thành công!',
        message: `Đã giải ngân phần ${isEbookFlow ? 'Ebook' : 'Sách giấy'} (${amount.toLocaleString('vi-VN')}đ) cho gian hàng #${sellerOrder.code}.`,
      }, 'success');
      await fetchDetails(true);
    } catch (error) {
      showToast({
        title: 'Xác nhận nhận hàng thất bại',
        message: error instanceof Error ? error.message : 'Không thể xác nhận hoàn tất ký quỹ.',
      }, 'error');
    }
  };

  return (
    <main className="min-h-screen bg-theme-bg py-5 md:py-8 text-on-surface">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 space-y-4">
        <nav className="flex items-center gap-2 text-xs text-on-surface-variant">
          <Link href={`/orders/${order.id}`} className="hover:text-theme-primary">Đơn hàng #{order.code}</Link>
          <span>/</span>
          <span className="font-medium text-on-surface">Kiện #{sellerOrder.code}</span>
        </nav>

        <header className="rounded-2xl border border-theme-border bg-theme-surface p-4 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-xs text-on-surface-variant">{storeName}</p>
              <h1 className="mt-1 text-xl font-semibold">Chi tiết kiện hàng</h1>
              <p className="mt-1 text-xs text-on-surface-variant">Đơn hàng #{order.code}</p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <span className="border-l-2 border-theme-border pl-2 text-xs font-medium text-on-surface-variant">
                {isPackageCancelled
                  ? 'Đã hủy toàn bộ kiện'
                  : isDelivered
                    ? 'Đã giao kiện'
                    : packageStatusLabel}
              </span>
              {canCancelItems && (
                <button
                  type="button"
                  onClick={() => setCancelModalOpen(true)}
                  className="rounded-lg border border-theme-border px-3 py-2 text-xs font-medium hover:bg-theme-bg"
                >
                  Chọn mặt hàng để hủy
                </button>
              )}
            </div>
          </div>

          <div className="mt-5 grid grid-cols-2 border-y border-theme-border sm:grid-cols-4">
            <div className="py-3 pr-3">
              <p className="text-[11px] text-on-surface-variant">Mặt hàng</p>
              <p className="mt-1 text-sm font-medium">{items.length} sản phẩm</p>
            </div>
            <div className="border-l border-theme-border px-3 py-3">
              <p className="text-[11px] text-on-surface-variant">Còn hoạt động</p>
              <p className="mt-1 text-sm font-medium">{packageSummary.activeCount} sản phẩm</p>
            </div>
            <div className="border-t border-theme-border py-3 pr-3 sm:border-l sm:border-t-0 sm:pl-3">
              <p className="text-[11px] text-on-surface-variant">Đã hủy riêng</p>
              <p className="mt-1 text-sm font-medium">{packageSummary.cancelledCount} sản phẩm</p>
            </div>
            <div className="border-l border-t border-theme-border px-3 py-3 sm:border-t-0 sm:pl-3">
              <p className="text-[11px] text-on-surface-variant">Phí giao hàng</p>
              <p className="mt-1 text-sm font-medium">{Number(sellerOrder.shippingFee || 0).toLocaleString('vi-VN')}đ</p>
            </div>
          </div>

          {sellerOrder.trackingCode && (
            <div className="mt-3 text-xs">
              <span className="text-on-surface-variant">Vận chuyển · </span>
              <span>{sellerOrder.carrier || 'Đơn vị vận chuyển'}</span>
              <span className="mx-2 text-on-surface-variant">·</span>
              <span className="font-mono">{sellerOrder.trackingCode}</span>
            </div>
          )}
        </header>

        {!isPackageCancelled && progress && (
          <section className="rounded-2xl border border-theme-border bg-theme-surface p-4 sm:p-6">
            <h2 className="mb-5 text-sm font-semibold">
              {isDigitalPackage ? 'Tiến trình Ebook' : 'Tiến trình kiện hàng'}
            </h2>
            <OrderProgressStepper steps={progress.steps} progressLineWidth={progress.width} minimal />
            {packageSummary.cancelledCount > 0 && packageSummary.activeCount > 0 && (
              <p className="mt-4 border-l-2 border-theme-border pl-3 text-xs text-on-surface-variant">
                {packageSummary.cancelledCount} mặt hàng đã hủy riêng; tiến trình kiện tiếp tục theo {packageSummary.activeCount} mặt hàng còn lại.
              </p>
            )}
          </section>
        )}

        {isPackageCancelled && (
          <section className="rounded-2xl border border-theme-border bg-theme-surface p-4 sm:p-5">
            <h2 className="text-sm font-semibold">Kiện hàng đã hủy hết</h2>
            <p className="mt-1 text-xs text-on-surface-variant">Không còn mặt hàng hoạt động trong kiện này nên không hiển thị tiến trình giao hàng.</p>
          </section>
        )}

        <section className="rounded-2xl border border-theme-border bg-theme-surface p-4 sm:p-6">
          <div className="mb-2 flex items-center justify-between gap-3 border-b border-theme-border pb-3">
            <h2 className="text-sm font-semibold">Mặt hàng trong kiện</h2>
            <span className="text-xs font-semibold text-on-surface-variant">{items.length} dòng hàng</span>
          </div>

          {packageReplacements.length > 0 && (
            <div className="mb-2 space-y-1 border-b border-theme-border pb-3 text-xs text-on-surface-variant">
              {packageReplacements.map((replacement) => (
                <p key={replacement.id}>
                  Sách đổi: <b className="text-on-surface">{replacement.orderItem?.title || 'Sách in mới'}</b>
                  {' · '}
                  {replacement.replacementTrackingCode
                    ? `${replacement.replacementCarrier || 'Vận chuyển'}: ${replacement.replacementTrackingCode}`
                    : 'Shop đang chuẩn bị gửi hàng đổi'}
                </p>
              ))}
            </div>
          )}

          <div className="divide-y divide-theme-border">
            {items.map((item: any) => {
              const requests = itemRequests(item.id);
              const canReturn = canRequestReturn(item, requests);
              const format = formatForReturn(item);
              const displayAmount = Number(item.netAmount ?? item.subtotal ?? Number(item.unitPrice || 0) * Number(item.quantity || 1));
              const activeRequest = requests.find((request) => request.status !== 'REJECTED');
              const itemStateLabel = item.cancelledAt
                ? 'Đã hủy'
                : format === 'DIGITAL'
                  ? isPaid ? 'Đã cấp quyền đọc' : 'Chờ thanh toán'
                  : isDelivered
                    ? 'Đã giao'
                    : 'Đang xử lý theo kiện';

              return (
                <article key={item.id} className="py-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:gap-4">
                    <div className="h-16 w-12 shrink-0 overflow-hidden rounded border border-theme-border bg-theme-bg">
                      {item.bookCoverUrl || item.coverUrl
                        ? <img src={item.bookCoverUrl || item.coverUrl} alt={item.bookTitle || item.title || 'Sách'} className="h-full w-full object-cover" />
                        : null}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                        <h3 className="text-sm font-medium">{item.bookTitle || item.title || 'Sách'}</h3>
                        <span className="text-[11px] text-on-surface-variant">
                          {getFormatLabel(item.format)}
                        </span>
                        <span className={`text-[11px] ${item.cancelledAt ? 'text-rose-700' : 'text-on-surface-variant'}`}>
                          · {itemStateLabel}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-on-surface-variant">
                        <span>Số lượng: {item.quantity || 1}</span>
                        {item.bookIsbn && <span>ISBN: {item.bookIsbn}</span>}
                      </div>
                      {item.cancelledAt && (
                        <div className="mt-3 border-l-2 border-theme-border pl-3 text-xs text-on-surface-variant">
                          <p className="font-medium text-on-surface">Thông tin hủy</p>
                          {item.cancelReason && <p className="mt-1">Lý do: {item.cancelReason}</p>}
                          <p className="mt-1">{getCancellationLabel(item.id, order.refunds || [])}</p>
                        </div>
                      )}

                      {requests.map((request) => (
                        <div key={request.id} className="mt-3 border-l-2 border-theme-border pl-3 text-xs text-on-surface-variant">
                          <div className="flex flex-wrap items-center gap-x-1">
                            <p className="font-medium text-on-surface">
                              {request.type === 'REPLACEMENT' ? 'Yêu cầu đổi sách' : 'Yêu cầu hoàn'}
                              {' · '}
                              {getFormatLabel(request.returnScope || request.format || item.format)}
                            </p>
                            <span>{getReturnStatusLabel(request)}</span>
                          </div>
                          {request.type === 'REFUND' && Number(request.amount || 0) > 0 && (
                            <p className="mt-2">
                              Số tiền hoàn: <b>{Number(request.amount).toLocaleString('vi-VN')}đ</b>
                            </p>
                          )}
                          {getReturnShipmentLabel(request) && (
                            <p className="mt-1">{getReturnShipmentLabel(request)}</p>
                          )}
                          {request.returnTrackingCode && (
                            <p className="mt-1">
                              Mã vận đơn hoàn: <b className="font-mono">{request.returnTrackingCode}</b>
                              {request.returnCarrier ? ` · ${request.returnCarrier}` : ''}
                            </p>
                          )}
                          {request.returnDeliveredToStoreAt && (
                            <p className="mt-1">Đã giao về Shop: {formatTime(request.returnDeliveredToStoreAt)}</p>
                          )}
                          {request.sellerReceivedAt && (
                            <p className="mt-1">Shop xác nhận nhận hàng: {formatTime(request.sellerReceivedAt)}</p>
                          )}
                        </div>
                      ))}

                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        {format === 'DIGITAL' && isPaid && !item.cancelledAt && item.bookId && (
                          <Link
                            href={`/reader/${item.bookId}`}
                            className="rounded-lg bg-theme-primary px-3 py-2 text-xs font-medium text-white hover:opacity-90"
                          >
                            Đọc Ebook
                          </Link>
                        )}
                        {!item.cancelledAt && !activeRequest && (
                          canReturn ? (
                            <button
                              type="button"
                              onClick={() => setReturnItem(item)}
                              className="rounded-lg border border-theme-border px-3 py-2 text-xs font-medium hover:bg-theme-bg"
                            >
                              Yêu cầu hoàn {format === 'BOTH' ? 'Combo' : format === 'DIGITAL' ? 'Ebook' : 'sách giấy'}
                            </button>
                          ) : (
                            <p className="text-[11px] text-on-surface-variant">
                              {returnDisabledReason(item)}
                            </p>
                          )
                        )}
                      </div>
                    </div>
                    <div className="shrink-0 text-left sm:min-w-28 sm:text-right">
                      <p className="text-sm font-medium">{displayAmount.toLocaleString('vi-VN')}đ</p>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </section>

        {isPaid && ebookItems.length > 0 && (() => {
          const isItemFrozenOrReturned = (item: any) =>
            returnRequests.some(
              (r) =>
                r.orderItemId === item.id &&
                !['REJECTED', 'ARBITRATED_SELLER_WINS', 'REPLACED'].includes(String(r.status || '').toUpperCase()),
            );
          const frozenEbookItems = ebookItems.filter(isItemFrozenOrReturned);
          const activeEbookItems = ebookItems.filter((it: any) => !it.cancelledAt && !isItemFrozenOrReturned(it));
          const activeEbookAmount = activeEbookItems.reduce((s: number, it: any) => s + Number(it.subtotal || 0), 0);

          return (
            <section className="rounded-2xl border border-theme-border bg-theme-surface p-4 sm:p-6 space-y-3">
              <h2 className="text-sm font-semibold">Ký quỹ Ebook</h2>
              {activeEbookItems.length > 0 && (
                <EscrowCountdown
                  orderId={order.id}
                  subOrderId={`${sellerOrder.id}_ebook`}
                  storeName={`${storeName} (Ebook)`}
                  amount={activeEbookAmount}
                  startTime={order.paidAt || sellerOrder.completedAt || sellerOrder.updatedAt || order.updatedAt || order.createdAt}
                  isEbook
                  hideConfirmButton
                  isFrozen={false}
                  onReleaseEscrow={handleEscrowRelease}
                />
              )}
              {frozenEbookItems.map((it: any) => (
                <EscrowCountdown
                  key={it.id}
                  orderId={order.id}
                  subOrderId={`${sellerOrder.id}_ebook_${it.id}`}
                  storeName={`${it.bookTitle || 'Ebook'}`}
                  amount={Number(it.subtotal || 0)}
                  startTime={order.paidAt || sellerOrder.completedAt || sellerOrder.updatedAt || order.updatedAt || order.createdAt}
                  isEbook
                  hideConfirmButton
                  isFrozen
                />
              ))}
            </section>
          );
        })()}

        {isPaid && physicalItems.length > 0 && (() => {
          const isItemFrozenOrReturned = (item: any) =>
            returnRequests.some(
              (r) =>
                r.orderItemId === item.id &&
                !['REJECTED', 'ARBITRATED_SELLER_WINS', 'REPLACED'].includes(String(r.status || '').toUpperCase()),
            );
          const frozenPhysicalItems = physicalItems.filter(isItemFrozenOrReturned);
          const activePhysicalItems = physicalItems.filter((it: any) => !it.cancelledAt && !isItemFrozenOrReturned(it));
          const activePhysicalAmount = activePhysicalItems.reduce((s: number, it: any) => s + Number(it.subtotal || 0), 0);

          return (
            <section className="rounded-2xl border border-theme-border bg-theme-surface p-4 sm:p-6 space-y-3">
              <h2 className="text-sm font-semibold">Ký quỹ sách giấy &amp; Combo</h2>
              {isDelivered ? (
                <>
                  {activePhysicalItems.length > 0 && (
                    <EscrowCountdown
                      orderId={order.id}
                      subOrderId={`${sellerOrder.id}_physical`}
                      storeName={`${storeName} (Sách giấy)`}
                      amount={activePhysicalAmount + Number(sellerOrder.shippingFee || 0)}
                      startTime={sellerOrder.deliveredAt || sellerOrder.completedAt || order.deliveredAt || sellerOrder.updatedAt || order.updatedAt}
                      isFrozen={false}
                      onReleaseEscrow={handleEscrowRelease}
                    />
                  )}
                  {frozenPhysicalItems.map((it: any) => (
                    <EscrowCountdown
                      key={it.id}
                      orderId={order.id}
                      subOrderId={`${sellerOrder.id}_physical_${it.id}`}
                      storeName={`${it.bookTitle || 'Sách giấy'}`}
                      amount={Number(it.subtotal || 0)}
                      startTime={sellerOrder.deliveredAt || sellerOrder.completedAt || order.deliveredAt || sellerOrder.updatedAt || order.updatedAt}
                      isFrozen
                    />
                  ))}
                </>
              ) : (
                <p className="text-xs text-on-surface-variant">
                  Thời hạn đổi trả bắt đầu sau khi sách giấy được giao.
                </p>
              )}
            </section>
          );
        })()}

        <div>
          <Link href={`/orders/${order.id}`} className="text-xs font-medium text-on-surface-variant hover:text-theme-primary">
            Quay lại đơn hàng
          </Link>
        </div>
      </div>

      {cancelModalOpen && (
        <CancelOrderItemsModal
          isOpen
          orderCode={order.code}
          paymentStatus={order.paymentStatus}
          sellerOrder={sellerOrder}
          isSubmitting={isSubmittingCancel}
          onClose={() => setCancelModalOpen(false)}
          onSubmit={handleCancelItems}
        />
      )}

      {returnItem && (
        <ReturnRequestModal
          isOpen
          onClose={() => setReturnItem(null)}
          orderId={order.id}
          orderCode={order.code}
          orderItem={{
            id: returnItem.id,
            title: returnItem.bookTitle || returnItem.title || 'Sách',
            price: Number(returnItem.unitPrice || returnItem.price || 0),
            quantity: Number(returnItem.quantity || 1),
            netAmount: returnItem.netAmount == null ? undefined : Number(returnItem.netAmount),
            physicalAmount: returnItem.physicalAmount == null ? undefined : Number(returnItem.physicalAmount),
            digitalAmount: returnItem.digitalAmount == null ? undefined : Number(returnItem.digitalAmount),
            coverUrl: returnItem.bookCoverUrl || returnItem.coverUrl,
            format: formatForReturn(returnItem),
          }}
          existingScopes={itemRequests(returnItem.id).some((request) => request.status !== 'REJECTED') ? ['BOTH'] : []}
          physicalReturnAvailable={isDelivered && isWithinReturnWindow(deliveredAt)}
          digitalReturnAvailable={isWithinReturnWindow(orderPaidAt)}
          storeName={storeName}
          onSuccess={() => {
            setReturnItem(null);
            void fetchDetails(true);
          }}
        />
      )}
    </main>
  );
}
