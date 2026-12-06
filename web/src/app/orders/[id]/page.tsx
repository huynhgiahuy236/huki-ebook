"use client";

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { orderApi } from '@/ui/api/orderApi';
import { useAuth } from '@/ui/context/AuthContext';
import { useToast } from '@/ui/context/ToastContext';
import OrderItemBadge from '@/ui/components/common/OrderItemBadge';
import EscrowCountdown from '@/ui/components/order/EscrowCountdown';
import DisputeModal from '@/ui/components/order/DisputeModal';
import ReturnRequestModal, { POPULAR_BANKS } from '@/ui/components/order/ReturnRequestModal';
import PaymentCountdownModal from '@/ui/components/checkout/PaymentCountdownModal';
import { paymentApi } from '@/ui/api/paymentApi';
import { realtimeSyncBus, type SyncMessage } from '@/ui/services/realtimeSyncBus';
import { playChatChimeSound } from '@/ui/utils/chatSound';
import QuickDispatchNotificationModal from '@/ui/components/common/QuickDispatchNotificationModal';
import { ESCROW_CONFIG } from '@/ui/constants/escrowConfig';
import { reviewStorage } from '@/ui/lib/reviewStorage';
import { reviewApi } from '@/ui/api/reviewApi';

export default function OrderDetailPage() {
  const params = useParams();
  const id = typeof params?.id === 'string' ? params.id : Array.isArray(params?.id) ? params.id[0] : '';
  const router = useRouter();
  const { user, isLoggedIn, isLoading: isAuthLoading } = useAuth();
  const { showToast } = useToast();

  const [order, setOrder] = useState<any>(null);
  const [trackingInfo, setTrackingInfo] = useState<any>(null);
  const [replacements, setReplacements] = useState<any[]>([]);
  const [returnRequests, setReturnRequests] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [showCodQrModal, setShowCodQrModal] = useState(false);
  const [showPayOsModal, setShowPayOsModal] = useState(false);
  const [payOsData, setPayOsData] = useState<any>(null);
  const [settledEscrowStores, setSettledEscrowStores] = useState<Record<string, boolean>>({});
  const [cancelSubOrderModal, setCancelSubOrderModal] = useState<{ open: boolean; subOrder: any; reason: string; itemIds: string[] }>({ open: false, subOrder: null, reason: '', itemIds: [] });
  const [cancelOrderModal, setCancelOrderModal] = useState<{ open: boolean; reason: string; bankName?: string; accountNumber?: string; accountHolderName?: string }>({ open: false, reason: '', bankName: '', accountNumber: '', accountHolderName: '' });
  const [disputeModal, setDisputeModal] = useState<{ open: boolean; subOrder: any | null }>({ open: false, subOrder: null });
  const [returnModal, setReturnModal] = useState<{
    open: boolean;
    item: any;
    storeName: string;
    subOrderId?: string;
    format?: 'DIGITAL' | 'PHYSICAL' | 'BOTH';
    existingScopes?: string[];
    physicalReturnAvailable?: boolean;
    digitalReturnAvailable?: boolean;
  }>({ open: false, item: null, storeName: '' });
  const [showDispatchModal, setShowDispatchModal] = useState(false);
  const [isSubmittingCancel, setIsSubmittingCancel] = useState(false);
  const [isOrderReviewed, setIsOrderReviewed] = useState(false);

  useEffect(() => {
    if (!cancelOrderModal.open && !cancelSubOrderModal.open) return;
    try {
      const saved = window.localStorage.getItem('huki_buyer_bank_info');
      if (!saved) return;
      const parsed = JSON.parse(saved) as Record<string, unknown>;
      setCancelOrderModal((prev) => ({
        ...prev,
        bankName: typeof parsed.bankName === 'string' ? parsed.bankName : prev.bankName,
        accountNumber: typeof parsed.accountNumber === 'string' ? parsed.accountNumber : prev.accountNumber,
        accountHolderName:
          typeof parsed.accountHolderName === 'string'
            ? parsed.accountHolderName
            : prev.accountHolderName,
      }));
    } catch (error) {
      console.warn('Could not load saved buyer bank information:', error);
    }
  }, [cancelOrderModal.open, cancelSubOrderModal.open]);

  const saveBuyerBankInfo = useCallback(() => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(
        'huki_buyer_bank_info',
        JSON.stringify({
          bankName: cancelOrderModal.bankName?.trim() || '',
          accountNumber: cancelOrderModal.accountNumber?.trim() || '',
          accountHolderName: cancelOrderModal.accountHolderName?.trim().toUpperCase() || '',
        }),
      );
    } catch (error) {
      console.warn('Could not save buyer bank information:', error);
    }
  }, [
    cancelOrderModal.accountHolderName,
    cancelOrderModal.accountNumber,
    cancelOrderModal.bankName,
  ]);

  useEffect(() => {
    if (
      !cancelOrderModal.bankName?.trim() ||
      !cancelOrderModal.accountNumber?.trim() ||
      cancelOrderModal.accountNumber.trim().length < 6 ||
      !cancelOrderModal.accountHolderName?.trim()
    ) {
      return;
    }
    saveBuyerBankInfo();
  }, [
    cancelOrderModal.accountHolderName,
    cancelOrderModal.accountNumber,
    cancelOrderModal.bankName,
    saveBuyerBankInfo,
  ]);

  const fetchOrderDetail = useCallback(async (isSilent?: boolean) => {
    if (!id) return;
    if (!isSilent) setIsLoading(true);
    setNotFound(false);

    try {
      const [detailRes, trackRes, repRes, retRes] = await Promise.all([
        orderApi.getBuyerOrderDetail(id),
        orderApi.getOrderTracking(id).catch(() => ({ success: false, data: null })),
        orderApi.getBuyerReplacements().catch(() => ({ success: false, data: [] })),
        orderApi.getBuyerReturnRequests().catch(() => ({ success: false, data: [] })),
      ]);

      if (repRes.success && Array.isArray(repRes.data)) {
        setReplacements(repRes.data);
      }

      if (retRes.success && Array.isArray(retRes.data)) {
        setReturnRequests(retRes.data);
      }

      if (detailRes.success && detailRes.data) {
        setOrder(detailRes.data);
        if (trackRes.success && trackRes.data) {
          setTrackingInfo(trackRes.data);
        }
      } else {
        // Fallback: fetch all buyer orders and find by id or code
        try {
          const listRes = await orderApi.getBuyerOrders({ page: 1, limit: 50 });
          if (listRes.success && listRes.data) {
            const rawData: any = listRes.data;
            const items = Array.isArray(rawData)
              ? rawData
              : Array.isArray(rawData.data)
              ? rawData.data
              : Array.isArray(rawData.items)
              ? rawData.items
              : [];
            const matched = items.find(
              (o: any) => o.id === id || o.code === id || o.code?.toLowerCase() === id?.toLowerCase()
            );
            if (matched) {
              setOrder(matched);
            } else {
              setNotFound(true);
            }
          } else {
            setNotFound(true);
          }
        } catch {
          setNotFound(true);
        }
      }
    } catch {
      // Fallback: try listing orders when direct fetch fails entirely
      try {
        const listRes = await orderApi.getBuyerOrders({ page: 1, limit: 50 });
        if (listRes.success && listRes.data) {
          const rawData: any = listRes.data;
          const items = Array.isArray(rawData)
            ? rawData
            : Array.isArray(rawData.data)
            ? rawData.data
            : Array.isArray(rawData.items)
            ? rawData.items
            : [];
          const matched = items.find(
            (o: any) => o.id === id || o.code === id || o.code?.toLowerCase() === id?.toLowerCase()
          );
          if (matched) {
            setOrder(matched);
          } else {
            setNotFound(true);
          }
        } else {
          setNotFound(true);
        }
      } catch {
        setNotFound(true);
      }
    } finally {
      if (!isSilent) setIsLoading(false);
    }
  }, [id]);

  useEffect(() => {
    fetchOrderDetail();
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        fetchOrderDetail(true);
      }
    }, 30000);
    return () => clearInterval(timer);
  }, [fetchOrderDetail]);

  // Synchronize and determine if products in this order have been reviewed
  useEffect(() => {
    if (!order) return;
    const allItemBookIds: string[] = (order.sellerOrders || []).flatMap((so: any) =>
      (so.items || []).map((it: any) => it.bookId)
    );

    // Check reviewStorage
    const hasLocal = allItemBookIds.some((bId) => reviewStorage.hasUserReviewed(bId, user?.id));
    if (hasLocal) {
      setIsOrderReviewed(true);
    } else if (user?.id) {
      reviewApi
        .getMyReviews()
        .then((res) => {
          if (res?.success && Array.isArray(res.data)) {
            const reviewedTargetIds = new Set(res.data.map((r: any) => r.targetId || (r as any).bookId));
            const isRev = allItemBookIds.some((bId) => reviewedTargetIds.has(bId));
            if (isRev) setIsOrderReviewed(true);
          }
        })
        .catch(() => {});
    }

    const handleReviewCreated = (e: any) => {
      const createdBookId = e.detail?.bookId;
      const createdOrderId = e.detail?.orderId;
      if (
        createdOrderId === order.id ||
        createdOrderId === order.code ||
        (createdBookId && allItemBookIds.includes(createdBookId))
      ) {
        setIsOrderReviewed(true);
      }
    };

    window.addEventListener('huki_review_created', handleReviewCreated);
    return () => window.removeEventListener('huki_review_created', handleReviewCreated);
  }, [order, user]);

  useEffect(() => {
    const unsubscribe = realtimeSyncBus.subscribe((msg: SyncMessage<any>) => {
      const type = msg.type as string;
      const data = (msg.payload as any) || (msg as any).data || {};

      if (type === 'BOOK_MODERATED') {
        fetchOrderDetail(true);
        return;
      }

      if (type === 'RETURN_PICKED_UP') {
        playChatChimeSound();
        showToast(
          {
            title: 'Bưu tá đã lấy hàng thu hồi',
            message: `Bưu tá đã nhận sách hoàn #${data.reverseTrackingCode || ''} từ bạn và đang chuyển về kho Shop.`,
          },
          'info'
        );
        fetchOrderDetail(true);
      } else if (type === 'RETURN_COMPLETED' || type === 'RETURN_DELIVERED_TO_STORE') {
        playChatChimeSound();
        showToast(
          {
            title: 'Hàng hoàn đã về kho người bán',
            message: 'Sách hoàn đã được giao về kho Shop an toàn. Sàn HuKi chuẩn bị chuyển khoản hoàn tiền cho bạn!',
          },
          'info'
        );
        fetchOrderDetail(true);
      } else if (type === 'ESCROW_REFUNDED') {
        playChatChimeSound();
        showToast(
          {
            title: 'Hoàn tiền thành công!',
            message: 'Sàn HuKi đã hoàn tất chuyển khoản tiền sách về tài khoản ngân hàng của bạn!',
          },
          'success'
        );
        fetchOrderDetail(true);
      } else if (
        type === 'ORDER_STATUS_CHANGED' ||
        type === 'ORDER_PAYMENT_SUCCEEDED' ||
        type === 'ORDER_CANCELLED' ||
        type === 'ORDER_ITEM_CANCELLED' ||
        type === 'SHIPPER_PICKED_UP' ||
        type === 'SHIPPER_DELIVERED' ||
        type === 'ORDER_DELIVERED' ||
        type === 'SHIPPER_ORDER_CLAIMED' ||
        type === 'SHIPPER_AVAILABLE_ORDER_BROADCAST' ||
        type === 'ESCROW_RELEASED' ||
        type === 'ESCROW_FROZEN'
      ) {
        fetchOrderDetail(true);
      }
    }, { role: 'BUYER' });

    return () => {
      unsubscribe();
    };
  }, [fetchOrderDetail, showToast]);

  const handleCancelSubOrder = async () => {
    if (!cancelSubOrderModal.subOrder || !order) return;
    if (!cancelSubOrderModal.itemIds.length) {
      showToast({ title: 'Chưa chọn sách', message: 'Vui lòng chọn ít nhất một cuốn muốn hủy.' }, 'warning');
      return;
    }
    const isPaid = order.paymentStatus === 'SUCCEEDED' || order.paymentStatus === 'PARTIAL_REFUND';
    if (
      isPaid &&
      (!cancelOrderModal.bankName?.trim() ||
        !cancelOrderModal.accountNumber?.trim() ||
        !cancelOrderModal.accountHolderName?.trim())
    ) {
      showToast(
        {
          title: 'Thiếu thông tin hoàn tiền',
          message: 'Vui lòng chọn ngân hàng, nhập số tài khoản và tên chủ tài khoản nhận tiền hoàn.',
        },
        'warning'
      );
      return;
    }
    try {
      setIsSubmittingCancel(true);
      if (isPaid) saveBuyerBankInfo();
      const res: any = await orderApi.cancelBuyerSubOrder(order.id, cancelSubOrderModal.subOrder.id, {
        reason: cancelSubOrderModal.reason || 'Người mua yêu cầu hủy kiện hàng này',
        itemIds: cancelSubOrderModal.itemIds,
        ...(isPaid
          ? {
              bankAccount: {
                bankName: cancelOrderModal.bankName || '',
                accountNumber: cancelOrderModal.accountNumber || '',
                accountHolderName: cancelOrderModal.accountHolderName || '',
              },
            }
          : {}),
      });
      if (res.success) {
        showToast(
          {
            title: 'Đã hủy sách đã chọn',
            message: isPaid
              ? `Đã ghi nhận yêu cầu hoàn tiền cho ${cancelSubOrderModal.itemIds.length} sách.`
              : `Đã hủy ${cancelSubOrderModal.itemIds.length} sách; phí giao hàng của kiện còn lại được giữ nguyên.`,
          },
          'success'
        );
        setCancelSubOrderModal({ open: false, subOrder: null, reason: '', itemIds: [] });
        if (
          !isPaid &&
          order.paymentMethod === 'ONLINE_PAYMENT' &&
          res.data?.status !== 'CANCELLED' &&
          Number(res.data?.grandTotal) > 0
        ) {
          router.push(`/checkout/payment/${order.id}`);
        } else {
          fetchOrderDetail();
        }
      } else {
        showToast(
          {
            title: 'Hủy thất bại',
            message: res.message || res.error || 'Không thể hủy kiện hàng này.',
          },
          'error'
        );
      }
    } catch (err: any) {
      showToast(
        {
          title: 'Lỗi',
          message: err.message || 'Có lỗi xảy ra khi hủy kiện hàng.',
        },
        'error'
      );
    } finally {
      setIsSubmittingCancel(false);
    }
  };

  const getItemCancellationStatus = (itemId: string) => {
    const refund = order?.refunds?.find((entry: any) => entry.orderItemId === itemId);
    if (!refund) return 'Đã hủy trước khi thanh toán';
    if (refund.status === 'SUCCEEDED') return `Đã hoàn ${Number(refund.amount).toLocaleString('vi-VN')}đ`;
    if (refund.status === 'FAILED') return 'Hoàn tiền thất bại · vui lòng liên hệ hỗ trợ';
    return `Đang chờ hoàn ${Number(refund.amount).toLocaleString('vi-VN')}đ`;
  };

  const handleCancelMasterOrder = async () => {
    if (!order) return;
    const isPaid = order.paymentStatus === 'SUCCEEDED' || order.paymentStatus === 'PARTIAL_REFUND';
    if (
      isPaid &&
      (!cancelOrderModal.bankName?.trim() ||
        !cancelOrderModal.accountNumber?.trim() ||
        !cancelOrderModal.accountHolderName?.trim())
    ) {
      showToast(
        {
          title: 'Thiếu thông tin hoàn tiền',
          message: 'Vui lòng chọn ngân hàng, nhập số tài khoản và tên chủ tài khoản nhận tiền hoàn.',
        },
        'warning'
      );
      return;
    }
    try {
      setIsSubmittingCancel(true);
      if (isPaid) saveBuyerBankInfo();
      const res: any = await orderApi.cancelBuyerOrder(order.id, {
        reason: cancelOrderModal.reason || 'Người mua yêu cầu hủy toàn bộ đơn hàng',
        ...(isPaid
          ? {
              bankAccount: {
                bankName: cancelOrderModal.bankName || '',
                accountNumber: cancelOrderModal.accountNumber || '',
                accountHolderName: cancelOrderModal.accountHolderName || '',
              },
            }
          : {}),
      });
      if (res.success) {
        showToast(
          {
            title: 'Hủy đơn hàng thành công',
            message: `Đơn hàng #${order.code} đã được hủy hoàn tất.`,
          },
          'success'
        );
        setCancelOrderModal((prev) => ({ ...prev, open: false, reason: '' }));
        fetchOrderDetail();
      } else {
        showToast(
          {
            title: 'Hủy thất bại',
            message: res.message || res.error || 'Không thể hủy đơn hàng này.',
          },
          'error'
        );
      }
    } catch (err: any) {
      showToast(
        {
          title: 'Lỗi',
          message: err.message || 'Có lỗi xảy ra khi hủy đơn hàng.',
        },
        'error'
      );
    } finally {
      setIsSubmittingCancel(false);
    }
  };

  const handleCopyOrderCode = () => {
    if (!order?.code) return;
    navigator.clipboard.writeText(order.code);
    setCopiedCode(true);
    showToast(
      {
        title: 'Đã sao chép!',
        message: `Mã đơn hàng #${order.code} đã được lưu vào bộ nhớ tạm.`,
      },
      'success'
    );
    setTimeout(() => setCopiedCode(false), 2000);
  };

  const handlePrint = () => {
    window.print();
  };

  // Status Stepper calculation
  const getStepStatus = (stepIndex: number) => {
    const status = order?.status;
    if (status === 'CANCELLED') return 'cancelled';

    // Steps: 0 = Đặt hàng, 1 = Tiếp nhận, 2 = Đóng gói, 3 = Đang giao, 4 = Hoàn tất
    let currentStepIndex = 0;
    if (status === 'PENDING_PAYMENT' || status === 'PENDING_CONFIRMATION') {
      currentStepIndex = 0;
    } else if (status === 'CONFIRMED') {
      currentStepIndex = 1;
    } else if (status === 'PROCESSING' || status === 'PREPARING') {
      currentStepIndex = 2;
    } else if (status === 'SHIPPED') {
      currentStepIndex = 3;
    } else if (status === 'DELIVERED' || status === 'COMPLETED') {
      currentStepIndex = 4;
    }

    // Check if any seller order has higher status
    const sellerStatuses = order?.sellerOrders?.map((s: any) => s.status) || [];
    if (sellerStatuses.includes('COMPLETED') || sellerStatuses.includes('DELIVERED')) {
      currentStepIndex = Math.max(currentStepIndex, 4);
    } else if (sellerStatuses.includes('SHIPPED')) {
      currentStepIndex = Math.max(currentStepIndex, 3);
    } else if (sellerStatuses.includes('PREPARING')) {
      currentStepIndex = Math.max(currentStepIndex, 2);
    } else if (sellerStatuses.includes('CONFIRMED')) {
      currentStepIndex = Math.max(currentStepIndex, 1);
    }

    if (stepIndex < currentStepIndex) return 'completed';
    if (stepIndex === currentStepIndex) return 'current';
    return 'upcoming';
  };

  // Loading Skeleton State
  if (isLoading || (isAuthLoading && !order)) {
    return (
      <div className="w-full min-h-screen flex flex-col font-sans text-on-surface bg-theme-bg py-6 md:py-8">
        <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 animate-pulse space-y-6">
          <div className="h-4 bg-theme-surface-subtle rounded w-48 mb-6"></div>
          <div className="h-28 bg-theme-surface rounded-3xl border border-theme-border p-6"></div>
          <div className="h-32 bg-theme-surface rounded-3xl border border-theme-border p-6"></div>
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
            <div className="lg:col-span-8 h-96 bg-theme-surface rounded-3xl border border-theme-border"></div>
            <div className="lg:col-span-4 h-96 bg-theme-surface rounded-3xl border border-theme-border"></div>
          </div>
        </div>
      </div>
    );
  }

  // Not Found or Unauthorized State
  if (notFound || !order) {
    return (
      <div className="w-full min-h-screen flex flex-col font-sans text-on-surface bg-theme-bg py-12">
        <div className="max-w-xl w-full mx-auto px-4 text-center">
          <div className="bg-theme-surface rounded-3xl border border-theme-border p-8 sm:p-12 shadow-xs">
            <div className="w-16 h-16 rounded-full bg-red-50 text-red-500 flex items-center justify-center mx-auto mb-4 border border-red-100">
              <span className="material-symbols-outlined text-3xl">search_off</span>
            </div>
            <h2 className="font-editorial text-2xl font-bold text-on-surface mb-2">
              {!isLoggedIn ? "Vui Lòng Đăng Nhập" : "Không Tìm Thấy Đơn Hàng"}
            </h2>
            <p className="text-xs sm:text-sm text-on-surface-variant mb-6 leading-relaxed">
              {!isLoggedIn
                ? "Bạn cần đăng nhập vào tài khoản đặt hàng để xem chi tiết đơn và hành trình giao bưu tá."
                : "Mã đơn hàng không tồn tại hoặc bạn không có quyền truy cập đơn hàng này. Vui lòng kiểm tra lại đường dẫn."}
            </p>
            <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
              {!isLoggedIn ? (
                <Link
                  href={`/auth/login?redirect=/orders/${id}`}
                  className="w-full sm:w-auto px-6 py-2.5 rounded-xl bg-theme-primary text-white font-bold text-xs hover:bg-theme-primary-hover transition-all shadow-xs inline-flex items-center justify-center gap-2"
                >
                  <span className="material-symbols-outlined text-base">login</span>
                  <span>Đăng Nhập Ngay</span>
                </Link>
              ) : (
                <Link
                  href="/orders"
                  className="w-full sm:w-auto px-6 py-2.5 rounded-xl bg-theme-primary text-white font-bold text-xs hover:bg-theme-primary-hover transition-all shadow-xs inline-flex items-center justify-center gap-2"
                >
                  <span className="material-symbols-outlined text-base">receipt_long</span>
                  <span>Về Danh Sách Đơn Hàng</span>
                </Link>
              )}
              <Link
                href="/"
                className="w-full sm:w-auto px-6 py-2.5 rounded-xl bg-theme-surface hover:bg-theme-bg border border-theme-border text-on-surface font-semibold text-xs transition-all"
              >
                Trang Chủ
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const isCancelled = order.status === 'CANCELLED';
  const totalItemsCount =
    order.sellerOrders?.reduce((sum: number, so: any) => sum + (so.items?.length || 0), 0) || 0;

  const primarySellerOrder = order.sellerOrders?.[0];
  const sellerStatus = (primarySellerOrder?.status || order.status || 'PENDING_CONFIRMATION').toUpperCase();

  const isPendingConfirmation =
    sellerStatus === 'PENDING_CONFIRMATION' ||
    sellerStatus === 'PENDING_PAYMENT' ||
    sellerStatus === 'PENDING';
  const isConfirmed = sellerStatus === 'CONFIRMED';
  const isPreparing = sellerStatus === 'PREPARING' || sellerStatus === 'PROCESSING';
  const isShipped = sellerStatus === 'SHIPPED';
  const isDelivered = sellerStatus === 'DELIVERED' || sellerStatus === 'COMPLETED';

  const formattedDate = order.createdAt
    ? new Date(order.createdAt).toLocaleString('vi-VN', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : new Date().toLocaleDateString('vi-VN');

  const trackingSteps = [
    {
      id: 1,
      title: 'Đặt Hàng Thành Công',
      time: formattedDate,
      status: 'completed',
      icon: 'check',
    },
    {
      id: 2,
      title: 'Tiếp Nhận Đơn Hàng',
      time: isConfirmed || isPreparing || isShipped || isDelivered
        ? (primarySellerOrder?.confirmedAt
            ? new Date(primarySellerOrder.confirmedAt).toLocaleTimeString('vi-VN', {
                hour: '2-digit',
                minute: '2-digit',
              })
            : 'Đã tiếp nhận')
        : 'Chờ xác nhận',
      status: isConfirmed || isPreparing || isShipped || isDelivered
        ? 'completed'
        : isPendingConfirmation
        ? 'current'
        : 'upcoming',
      icon: 'receipt_long',
    },
    {
      id: 3,
      title: 'NXB Đang Chuẩn Bị',
      time: isPreparing || isShipped || isDelivered ? 'Đang đóng gói' : 'Chưa xử lý',
      status: isShipped || isDelivered ? 'completed' : isPreparing ? 'current' : 'upcoming',
      icon: 'inventory_2',
    },
    {
      id: 4,
      title: 'Đang Vận Chuyển',
      time: isShipped || isDelivered
        ? (primarySellerOrder?.carrier || 'Đang giao tận nơi')
        : 'Dự kiến 2-3 ngày',
      status: isDelivered ? 'completed' : isShipped ? 'current' : 'upcoming',
      icon: 'local_shipping',
    },
    {
      id: 5,
      title: 'Giao Thành Công',
      time: isDelivered
        ? (primarySellerOrder?.completedAt
            ? new Date(primarySellerOrder.completedAt).toLocaleTimeString('vi-VN', {
                hour: '2-digit',
                minute: '2-digit',
              })
            : 'Đã giao thành công')
        : 'Chưa giao',
      status: isDelivered ? 'completed' : 'upcoming',
      icon: 'home_pin',
      returnAlert: isDelivered && (() => {
        const rawTime = primarySellerOrder?.completedAt || (order as any).deliveredAt;
        const elapsed = rawTime ? (Date.now() - new Date(rawTime).getTime()) / 1000 : 999999;
        return elapsed < ESCROW_CONFIG.HOLD_DURATION_SECONDS;
      })(),
    },
  ];

  const progressLineWidth = isDelivered
    ? 'calc(100% - 6rem)'
    : isShipped
    ? '75%'
    : isPreparing
    ? '50%'
    : isConfirmed
    ? '25%'
    : '0%';

  const hasPhysical = order.sellerOrders?.some((so: any) =>
    so.requiresShipping === true ||
    so.items?.some((item: any) =>
      !item.format?.toUpperCase().includes('DIGITAL') &&
      !item.format?.toLowerCase().includes('ebook') &&
      item.type !== 'ebook'
    )
  );
  const isPureDigitalOrder = !hasPhysical;

  const isPaid =
    order.paymentStatus === 'PAID' ||
    order.paymentStatus === 'SUCCEEDED' ||
    order.paymentStatus === 'PARTIAL_REFUND' ||
    order.paymentStatus === 'COMPLETED' ||
    order.status === 'COMPLETED' ||
    order.status === 'PROCESSING' ||
    (order.paymentMethod === 'ONLINE_PAYMENT' &&
      order.status !== 'PENDING_PAYMENT' &&
      order.status !== 'PENDING' &&
      order.status !== 'CANCELLED');

  const isPendingPayment =
    (order.status === 'PENDING_PAYMENT' || order.paymentStatus === 'PENDING') && !isPaid;

  const digitalSellerOrder = order.sellerOrders?.find((so: any) =>
    !so.requiresShipping ||
    so.items?.some((it: any) => it.format?.toUpperCase().includes('DIGITAL') || it.format?.toLowerCase().includes('ebook'))
  );

  const digitalSteps = [
    {
      id: 1,
      title: 'Đặt Hàng Thành Công',
      time: formattedDate,
      status: 'completed',
      icon: 'check',
    },
    {
      id: 2,
      title: 'Xác Nhận Thanh Toán',
      time: isPaid
        ? 'Đã thanh toán trực tuyến'
        : isCancelled
        ? 'Đã hủy đơn'
        : 'Chờ thanh toán',
      status: isPaid ? 'completed' : isPendingPayment ? 'current' : 'upcoming',
      icon: 'verified',
    },
    {
      id: 3,
      title: 'Cấp Phép Bản Quyền DRM',
      time: isDelivered || isPaid
        ? 'Bảo hộ DRM kích hoạt'
        : isCancelled
        ? 'Không cấp phép'
        : 'Chờ thanh toán',
      status: isDelivered || isPaid ? 'completed' : 'upcoming',
      icon: 'lock_person',
    },
    {
      id: 4,
      title: 'Sẵn Sàng Đọc Sách',
      time: isDelivered || isPaid
        ? 'Đã thêm vào Tủ Sách'
        : 'Chờ hoàn tất',
      status: isDelivered || isPaid ? 'completed' : 'upcoming',
      icon: 'auto_stories',
      returnAlert: (isDelivered || isPaid) && !isCancelled && (() => {
        const rawTime =
          (order as any).paidAt ||
          digitalSellerOrder?.completedAt ||
          digitalSellerOrder?.updatedAt ||
          order.updatedAt ||
          order.createdAt;
        if (!rawTime) return false;
        const elapsed = (Date.now() - new Date(rawTime).getTime()) / 1000;
        return elapsed < ESCROW_CONFIG.HOLD_DURATION_SECONDS;
      })(),
    },
  ];

  const digitalProgressLineWidth = (isDelivered || isPaid)
    ? 'calc(100% - 4rem)'
    : isPendingPayment
    ? '33%'
    : '0%';

  return (
    <div className="w-full min-h-screen flex flex-col font-sans text-on-surface bg-theme-bg py-6 md:py-8">
      <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8">
        {/* Breadcrumb Navigation */}
        <div className="flex items-center justify-between mb-6">
          <nav className="flex items-center gap-2 text-xs font-medium text-on-surface-variant">
            <Link href="/" className="hover:text-theme-primary transition-colors flex items-center gap-1">
              <span className="material-symbols-outlined text-sm">home</span>
              <span>Trang chủ</span>
            </Link>
            <span>/</span>
            <Link href="/orders" className="hover:text-theme-primary transition-colors">
              Lịch sử đơn hàng
            </Link>
            <span>/</span>
            <span className="text-on-surface font-bold">#{order.code}</span>
          </nav>

          <Link
            href="/orders"
            className="text-xs font-bold text-theme-primary hover:underline inline-flex items-center gap-1"
          >
            <span className="material-symbols-outlined text-sm">arrow_back</span>
            <span>Tất cả đơn hàng</span>
          </Link>
        </div>

        {/* ORDER HEADER BANNER */}
        <section className="bg-theme-surface rounded-3xl border border-theme-border p-6 sm:p-8 shadow-xs mb-8">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 pb-6 border-b border-theme-border">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-3">
                <span className="font-editorial text-2xl sm:text-3xl font-bold text-on-surface tracking-tight">
                  Đơn Hàng #{order.code}
                </span>
                <button
                  onClick={handleCopyOrderCode}
                  className="px-2.5 py-1 rounded-lg bg-theme-surface-subtle hover:bg-theme-secondary-subtle text-on-surface-variant text-xs font-mono font-medium border border-theme-border inline-flex items-center gap-1 transition-colors cursor-pointer"
                  title="Sao chép mã đơn"
                >
                  <span className="material-symbols-outlined text-sm">
                    {copiedCode ? 'check' : 'content_copy'}
                  </span>
                  <span>{copiedCode ? 'Đã chép' : 'Sao chép'}</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-y-1 gap-x-4 text-xs text-on-surface-variant">
                <span className="inline-flex items-center gap-1">
                  <span className="material-symbols-outlined text-sm text-theme-primary">calendar_today</span>
                  <span>
                    Đặt lúc:{' '}
                    <b className="text-on-surface">
                      {new Date(order.createdAt).toLocaleDateString('vi-VN', {
                        day: '2-digit',
                        month: '2-digit',
                        year: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </b>
                  </span>
                </span>
                <span>•</span>
                <span className="inline-flex items-center gap-1">
                  <span className="material-symbols-outlined text-sm text-theme-primary">payments</span>
                  <span>
                    Phương thức:{' '}
                    <b className="text-on-surface">
                      {order.paymentMethod === 'ONLINE_PAYMENT' || order.paymentMethod === 'PAYOS'
                        ? 'Thanh toán trực tuyến PayOS (VietQR)'
                        : Number(order.grandTotal) === 0 || order.paymentMethod === 'FREE'
                        ? 'Miễn phí (Voucher 100%)'
                        : order.paymentMethod === 'WALLET'
                        ? 'Ví điện tử HuKi'
                        : 'Thanh toán khi nhận hàng (COD)'}
                    </b>
                  </span>
                </span>
              </div>
            </div>

            {/* Action Buttons - Clean Visual Hierarchy & Zero Text Wrap */}
            <div className="flex flex-wrap items-center gap-2 shrink-0 self-start sm:self-center print:hidden mt-3 sm:mt-0">
              {(order.status === 'PENDING_PAYMENT' || order.paymentStatus === 'PENDING') && order.paymentMethod === 'ONLINE_PAYMENT' && (
                <button
                  type="button"
                  onClick={() => {
                    router.push(`/checkout/payment/${order.id}`);
                  }}
                  className="px-3.5 py-1.5 rounded-xl bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 transition-all shadow-xs inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 animate-pulse"
                >
                  <span className="material-symbols-outlined text-[15px]">qr_code_2</span>
                  <span>Thanh Toán VietQR</span>
                </button>
              )}

              {/* Dynamic Lifecycle Shop Messaging: Dặn dò đóng gói khi đơn đang xử lý; Chat sau bán khi đang đổi trả; Ẩn khi đã hết hạn */}
              {(() => {
                const isOrderActive = order.status !== 'CANCELLED' && order.status !== 'COMPLETED' && order.status !== 'DELIVERED';
                const isCompletedOrDelivered = order.status === 'COMPLETED' || order.status === 'DELIVERED';
                const isDisputeOpen = isCompletedOrDelivered && (() => {
                  const rawTime = (order as any).paidAt || primarySellerOrder?.completedAt || (order as any).deliveredAt;
                  if (!rawTime) return false;
                  const elapsed = (Date.now() - new Date(rawTime).getTime()) / 1000;
                  return elapsed < ESCROW_CONFIG.HOLD_DURATION_SECONDS;
                })();

                if (isOrderActive) {
                  return (
                    <button
                      type="button"
                      onClick={() => setShowDispatchModal(true)}
                      className="h-9 px-3.5 py-1.5 rounded-xl bg-white dark:bg-neutral-800 hover:bg-slate-50 border border-slate-200 dark:border-neutral-700 text-slate-700 dark:text-gray-200 text-xs font-medium inline-flex items-center gap-1.5 transition-all shadow-2xs cursor-pointer whitespace-nowrap shrink-0"
                      title="Gửi tin nhắn dặn dò đóng gói, giao sớm tới người bán"
                    >
                      <span className="material-symbols-outlined text-[15px] text-slate-400">edit_note</span>
                      <span>Dặn Dò Shop</span>
                    </button>
                  );
                }

                if (isDisputeOpen) {
                  return (
                    <button
                      type="button"
                      onClick={() => setShowDispatchModal(true)}
                      className="h-9 px-3.5 py-1.5 rounded-xl bg-white dark:bg-neutral-800 hover:bg-slate-50 border border-slate-200 dark:border-neutral-700 text-slate-700 dark:text-gray-200 text-xs font-medium inline-flex items-center gap-1.5 transition-all shadow-2xs cursor-pointer whitespace-nowrap shrink-0"
                      title="Gửi tin nhắn hỗ trợ sau bán tới người bán"
                    >
                      <span className="material-symbols-outlined text-[15px] text-slate-400">support_agent</span>
                      <span>Nhắn Shop</span>
                    </button>
                  );
                }

                return null;
              })()}

              <button
                type="button"
                onClick={handlePrint}
                className="h-9 px-3.5 py-1.5 rounded-xl bg-white dark:bg-neutral-800 hover:bg-slate-50 border border-slate-200 dark:border-neutral-700 text-slate-700 dark:text-gray-200 text-xs font-medium inline-flex items-center gap-1.5 transition-all shadow-2xs cursor-pointer whitespace-nowrap shrink-0"
              >
                <span className="material-symbols-outlined text-[15px] text-slate-400">print</span>
                <span>In Biên Lai</span>
              </button>

              {(order.status === 'COMPLETED' ||
                order.status === 'DELIVERED' ||
                order.sellerOrders?.some((so: any) => so.status === 'COMPLETED' || so.status === 'DELIVERED')) && (
                isOrderReviewed ? (
                  <Link
                    href={`/orders/${order.id}/review`}
                    className="h-9 px-3.5 py-1.5 rounded-xl border border-emerald-300 text-emerald-800 bg-emerald-50 text-xs font-medium hover:bg-emerald-100 transition-all shadow-2xs inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
                    title="Bạn đã gửi đánh giá cho sản phẩm này"
                  >
                    <span className="material-symbols-outlined text-[15px] text-emerald-600">verified</span>
                    <span>Xem Đánh Giá</span>
                  </Link>
                ) : (
                  <Link
                    href={`/orders/${order.id}/review`}
                    className="h-9 px-4 py-1.5 rounded-xl bg-[#003B2B] hover:bg-[#00241A] text-white text-xs font-bold transition-all shadow-xs inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <span className="material-symbols-outlined text-[15px]">rate_review</span>
                    <span>Đánh Giá Sản Phẩm</span>
                  </Link>
                )
              )}

              {order.status !== 'CANCELLED' &&
                order.status !== 'COMPLETED' &&
                order.status !== 'SHIPPED' &&
                order.status !== 'DELIVERED' &&
                !order.sellerOrders?.some((so: any) => so.items?.some((item: any) => item.cancelledAt)) &&
                order.sellerOrders?.every((so: any) =>
                  so.status === 'CANCELLED' ||
                  so.status === 'PENDING_PAYMENT' ||
                  so.status === 'PENDING_CONFIRMATION'
                ) &&
                !(
                  (order.paymentStatus === 'SUCCEEDED' || order.paymentStatus === 'PARTIAL_REFUND') &&
                  order.sellerOrders?.some((so: any) =>
                    so.items?.some((item: any) =>
                      !item.cancelledAt &&
                      (String(item.format || '').toUpperCase() === 'DIGITAL' ||
                        String(item.format || '').toUpperCase().includes('EBOOK')),
                    ),
                  )
                ) && (
                <button
                  type="button"
                  onClick={() => setCancelOrderModal((prev) => ({ ...prev, open: true, reason: '' }))}
                  className="h-9 px-3.5 py-1.5 rounded-xl border border-slate-200 text-slate-500 hover:text-rose-600 hover:border-rose-200 hover:bg-rose-50 text-xs font-medium transition-all inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 shadow-2xs"
                >
                  <span className="material-symbols-outlined text-[15px]">cancel</span>
                  <span>Hủy Đơn</span>
                </button>
              )}
            </div>
          </div>

          {/* VISUAL STATUS PROGRESS STEPPER (Horizontal Connected Progress Line) */}
          {isCancelled ? (
            <div className="mt-6 p-4 rounded-2xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 flex items-center gap-3 text-red-700 dark:text-red-300">
              <span className="material-symbols-outlined text-2xl shrink-0 text-red-500">cancel</span>
              <div className="text-xs">
                <p className="font-bold text-sm">
                  {order.cancelReason?.includes('2 phút') || order.paymentStatus === 'EXPIRED'
                    ? 'Đơn hàng đã tự động bị hủy do hết hạn thanh toán (2 phút)'
                    : 'Đơn hàng này đã bị hủy'}
                </p>
                <p className="mt-0.5 text-red-600 dark:text-red-400">
                  Lý do: {order.cancelReason || 'Quá hạn thanh toán 2m hoặc người mua/bán đã yêu cầu hủy.'} {order.cancelReason?.includes('2 phút') ? '(Số lượng sách đã được tự động hoàn trả về kho)' : ''}
                </p>
              </div>
            </div>
          ) : isPureDigitalOrder ? (
            <div className="mt-8">
              <div className="flex items-center justify-between mb-8 pb-3 border-b border-theme-border">
                <div className="flex items-center gap-2.5">
                  <span className="material-symbols-outlined text-emerald-600 text-2xl">menu_book</span>
                  <div>
                    <h2 className="text-lg sm:text-xl font-bold font-editorial text-on-surface">
                      Tiến Trình Cấp Phép &amp; Kích Hoạt Ebook DRM
                    </h2>
                    <p className="text-[11px] text-on-surface-variant hidden sm:block">
                      Sản phẩm số tự động kích hoạt vào Tủ Sách cá nhân ngay khi thanh toán thành công
                    </p>
                  </div>
                </div>
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
                  Bản quyền số tức thì 24/7
                </span>
              </div>

              {/* Digital Stepper bar */}
              <div className="relative flex flex-col md:flex-row items-center justify-between w-full gap-6 md:gap-0 px-2 sm:px-6">
                <div className="hidden md:block absolute left-12 right-12 top-5 h-1 bg-theme-surface-subtle -z-0"></div>
                <div
                  className="hidden md:block absolute left-12 top-5 h-1 bg-emerald-600 -z-0 transition-all duration-700"
                  style={{ width: digitalProgressLineWidth }}
                ></div>

                {digitalSteps.map((step) => {
                  const isCompleted = step.status === 'completed';
                  const isCurrent = step.status === 'current';
                  return (
                    <div
                      key={step.id}
                      className="relative z-10 flex flex-row md:flex-col items-center text-left md:text-center gap-3 md:gap-1.5 max-w-[170px] w-full md:w-auto"
                    >
                      <div
                        className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 shadow-xs ring-4 ring-white dark:ring-slate-900 transition-all ${
                          isCompleted
                            ? 'bg-emerald-600 text-white'
                            : isCurrent
                            ? 'bg-amber-500 text-white ring-4 ring-amber-100 dark:ring-amber-900/40 animate-pulse'
                            : 'bg-theme-surface-subtle text-on-surface-variant border border-theme-border'
                        }`}
                      >
                        <span className="material-symbols-outlined text-[18px]">
                          {isCompleted ? 'check' : step.icon}
                        </span>
                      </div>
                      <div>
                        <span
                          className={`text-xs font-bold block ${
                            isCurrent
                              ? 'text-amber-600 dark:text-amber-400'
                              : isCompleted
                              ? 'text-on-surface'
                              : 'text-on-surface-variant'
                          }`}
                        >
                          {step.title}
                        </span>
                        <span className="text-[11px] text-on-surface-variant block">{step.time}</span>
                        {(step as any).returnAlert && (
                          <span
                            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 mt-0.5 rounded-md text-[9.5px] font-black bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border border-amber-300 dark:border-amber-700 animate-pulse"
                            title={`Đang trong thời hạn đổi trả ${ESCROW_CONFIG.DURATION_LABEL}`}
                          >
                            <span className="material-symbols-outlined text-[11px]">history</span>
                            <span>Hạn Đổi Trả ({ESCROW_CONFIG.DURATION_LABEL})</span>
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="mt-8">
              <div className="flex items-center justify-between mb-8 pb-3 border-b border-theme-border">
                <div className="flex items-center gap-2.5">
                  <span className="material-symbols-outlined text-theme-primary text-2xl">local_shipping</span>
                  <h2 className="text-lg sm:text-xl font-bold font-editorial text-on-surface">
                    Hành Trình Giao Hàng &amp; Tiến Độ Xử Lý
                  </h2>
                </div>
                <span className="text-xs text-on-surface-variant font-medium hidden sm:inline">
                  Cập nhật trực tiếp từ hệ thống đối tác
                </span>
              </div>

              {/* Stepper bar */}
              <div className="relative flex flex-col md:flex-row items-center justify-between w-full gap-6 md:gap-0 px-2 sm:px-6">
                <div className="hidden md:block absolute left-12 right-12 top-5 h-1 bg-theme-surface-subtle -z-0"></div>
                <div
                  className="hidden md:block absolute left-12 top-5 h-1 bg-emerald-600 -z-0 transition-all duration-700"
                  style={{ width: progressLineWidth }}
                ></div>

                {trackingSteps.map((step) => {
                  const isCompleted = step.status === 'completed';
                  const isCurrent = step.status === 'current';
                  return (
                    <div
                      key={step.id}
                      className="relative z-10 flex flex-row md:flex-col items-center text-left md:text-center gap-3 md:gap-1.5 max-w-[150px] w-full md:w-auto"
                    >
                      <div
                        className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 shadow-xs ring-4 ring-white dark:ring-slate-900 transition-all ${
                          isCompleted
                            ? 'bg-emerald-600 text-white'
                            : isCurrent
                            ? 'bg-amber-500 text-white ring-4 ring-amber-100 dark:ring-amber-900/40 animate-pulse'
                            : 'bg-theme-surface-subtle text-on-surface-variant border border-theme-border'
                        }`}
                      >
                        <span className="material-symbols-outlined text-[18px]">
                          {isCompleted ? 'check' : step.icon}
                        </span>
                      </div>
                      <div>
                        <span
                          className={`text-xs font-bold block ${
                            isCurrent
                              ? 'text-amber-600 dark:text-amber-400'
                              : isCompleted
                              ? 'text-on-surface'
                              : 'text-on-surface-variant'
                          }`}
                        >
                          {step.title}
                        </span>
                        <span className="text-[11px] text-on-surface-variant block">{step.time}</span>
                        {(step as any).returnAlert && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 mt-0.5 rounded-md text-[9.5px] font-black bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border border-amber-300 dark:border-amber-700 animate-pulse" title={`Đang trong thời hạn đổi trả ${ESCROW_CONFIG.DURATION_LABEL}`}>
                            <span className="material-symbols-outlined text-[11px] text-amber-700 font-black">priority_high</span>
                            <span>Hạn Đổi Trả ({ESCROW_CONFIG.DURATION_LABEL})</span>
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>

        {/* MAIN 2-COLUMN LAYOUT */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          {/* LEFT COLUMN: ORDER ITEMS & PACKAGE DETAILS */}
          <div className="lg:col-span-8 space-y-6">
            {/* Lời dặn dò của Người Mua tới Người Bán (PostgreSQL SSOT) */}
            {order.note && (
              <div className="p-4 sm:p-5 rounded-3xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200/80 dark:border-amber-900/40 flex items-start gap-3 shadow-2xs">
                <span className="material-symbols-outlined text-[22px] text-amber-600 dark:text-amber-400 shrink-0 mt-0.5">
                  sticky_note_2
                </span>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <span className="font-bold text-xs uppercase tracking-wider text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                      <span>Lời Dặn Của Bạn Tới Người Bán</span>
                    </span>
                    <span className="text-[10px] px-2.5 py-0.5 rounded-full font-bold bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-200 border border-amber-200 dark:border-amber-800">
                      Đã lưu vào đơn hàng
                    </span>
                  </div>
                  <p className="text-xs text-amber-950 dark:text-amber-100 whitespace-pre-line leading-relaxed font-medium">
                    {order.note}
                  </p>
                </div>
              </div>
            )}

            {order.sellerOrders?.map((so: any, sIdx: number) => {
              const isDigitalPackage = !so.requiresShipping || so.items?.every((item: any) => item.format?.toUpperCase().includes('DIGITAL') || item.format?.toLowerCase().includes('ebook'));
              const isSubOrderCancelled = so.status === 'CANCELLED';
              const isSubOrderShipped = so.status === 'SHIPPED';
              const isSubOrderDelivered = so.status === 'DELIVERED' || so.status === 'COMPLETED';
              const isSubOrderConfirmed = so.status === 'CONFIRMED' || so.status === 'PREPARING';
              const canCancelThisPackage =
                !isSubOrderCancelled &&
                (so.status === 'PENDING_PAYMENT' || so.status === 'PENDING_CONFIRMATION') &&
                order.status !== 'CANCELLED' &&
                so.items?.some((item: any) =>
                  !item.cancelledAt &&
                  String(item.format || '').toUpperCase() !== 'DIGITAL' &&
                  !String(item.format || '').toUpperCase().includes('EBOOK'),
                );

              const storeDisplayName = so.storeName || so.business?.displayName || so.business?.name || `Gian Hàng #${sIdx + 1}`;

              return (
                <div
                  key={so.id}
                  className={`bg-theme-surface rounded-3xl border ${isSubOrderCancelled ? 'border-red-200 dark:border-red-900/40 opacity-75' : 'border-theme-border'} p-6 sm:p-8 shadow-xs overflow-hidden transition-all`}
                >
                  {/* Package Header */}
                  <div className="flex flex-wrap items-center justify-between gap-3 pb-5 border-b border-theme-border mb-6">
                    <div className="flex items-center gap-3">
                      <div className={`w-10 h-10 rounded-2xl ${isDigitalPackage ? 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600' : 'bg-theme-primary/10 text-theme-primary'} flex items-center justify-center shrink-0`}>
                        <span className="material-symbols-outlined text-xl">
                          {isDigitalPackage ? 'menu_book' : 'storefront'}
                        </span>
                      </div>
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3 className="font-editorial text-base font-bold text-on-surface">
                            {isDigitalPackage ? 'Kiện Hàng Số' : `Kiện Hàng ${sIdx + 1}`} · #{so.code}
                          </h3>
                          {/* Status Badge */}
                          <span
                            className={`text-[10.5px] font-bold px-2.5 py-0.5 rounded-full border inline-flex items-center gap-1 ${
                              isSubOrderCancelled
                                ? 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-900'
                                : isSubOrderDelivered
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900'
                                : isSubOrderShipped
                                ? 'bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/40 dark:text-purple-300 dark:border-purple-900'
                                : isSubOrderConfirmed
                                ? 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-900'
                                : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900'
                            }`}
                          >
                            <span className="w-1.5 h-1.5 rounded-full bg-current"></span>
                            <span>
                              {isSubOrderCancelled
                                ? 'Đã hủy kiện này'
                                : isSubOrderDelivered
                                ? 'Đã hoàn tất'
                                : isSubOrderShipped
                                ? 'Đang vận chuyển'
                                : isSubOrderConfirmed
                                ? 'Đang chuẩn bị hàng'
                                : 'Chờ xác nhận'}
                            </span>
                          </span>
                        </div>
                        <p className="text-[12px] font-medium text-on-surface-variant flex items-center gap-1 mt-0.5">
                          <span>Gian hàng:</span>
                          <b className="text-on-surface font-semibold">{storeDisplayName}</b>
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      {so.carrier && so.trackingCode && (
                        <div className="text-right text-xs bg-theme-surface-subtle px-3 py-1.5 rounded-xl border border-theme-border">
                          <span className="text-on-surface-variant">Vận chuyển: </span>
                          <b className="text-on-surface">{so.carrier}</b>
                          <span className="mx-1 text-on-surface-variant">•</span>
                          <span className="font-mono font-bold text-theme-primary">{so.trackingCode}</span>
                        </div>
                      )}

                      {canCancelThisPackage && so.items?.some((item: any) => !item.cancelledAt) && (
                        <button
                          type="button"
                          onClick={() => setCancelSubOrderModal({ open: true, subOrder: so, reason: '', itemIds: [] })}
                          className="h-8 px-3 rounded-xl border border-rose-200 text-rose-600 hover:bg-rose-50 text-xs font-medium inline-flex items-center gap-1.5 transition-all cursor-pointer shadow-2xs"
                        >
                          <span className="material-symbols-outlined text-sm">cancel</span>
                          <span>Chọn sách để hủy</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Pure Digital Banner */}
                  {isDigitalPackage && (
                    <div className="mb-4 px-4 py-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/20 border border-emerald-200/70 dark:border-emerald-900/30 flex items-center justify-between gap-3 flex-wrap">
                      <div className="flex items-center gap-2 text-emerald-900 dark:text-emerald-200 text-xs font-medium">
                        <span className="material-symbols-outlined text-[18px] text-emerald-700 shrink-0">verified</span>
                        <span>Ebook bản quyền đã được kích hoạt trong Tủ sách của bạn.</span>
                      </div>
                      <Link
                        href="/library"
                        className="h-8 px-3 rounded-lg bg-[#003B2B] hover:bg-[#002b1f] text-white text-xs font-medium inline-flex items-center gap-1.5 transition-colors shrink-0"
                      >
                        <span className="material-symbols-outlined text-[15px]">auto_stories</span>
                        <span>Mở Tủ Sách</span>
                      </Link>
                    </div>
                  )}

                  {/* Items in Package Grouped by Format */}
                  {(() => {
                    const ebookItems = (so.items || []).filter((it: any) =>
                      it.format?.toUpperCase() === 'DIGITAL' || it.format?.toLowerCase().includes('ebook')
                    );
                    const physicalItems = (so.items || []).filter((it: any) =>
                      it.format?.toUpperCase() !== 'DIGITAL' &&
                      it.format?.toUpperCase() !== 'BOTH' &&
                      !it.format?.toLowerCase().includes('ebook')
                    );
                    const comboItems = (so.items || []).filter((it: any) => it.format?.toUpperCase() === 'BOTH');
                    const isOrderPaid =
                      order.paymentStatus === 'PAID' ||
                      order.paymentStatus === 'SUCCEEDED' ||
                      order.paymentStatus === 'PARTIAL_REFUND' ||
                      order.paymentStatus === 'COMPLETED' ||
                      order.status === 'CONFIRMED' ||
                      order.status === 'PROCESSING' ||
                      order.status === 'SHIPPING' ||
                      order.status === 'DELIVERED' ||
                      order.status === 'COMPLETED';
                    const isPhysicalDelivered =
                      so.status === 'DELIVERED' ||
                      so.status === 'COMPLETED' ||
                      order.status === 'DELIVERED' ||
                      order.status === 'COMPLETED' ||
                      isDelivered;

                    const ebookSubtotal = ebookItems.reduce(
                      (sum: number, it: any) => sum + Number(it.subtotal || it.unitPrice * it.quantity || 0),
                      0
                    );
                    const physicalSubtotal = physicalItems.reduce(
                      (sum: number, it: any) => sum + Number(it.subtotal || it.unitPrice * it.quantity || 0),
                      0
                    );

                    return (
                      <div className="space-y-6">
                        {comboItems.length > 0 && (
                          <div className="rounded-2xl bg-purple-50/50 dark:bg-purple-950/20 border border-purple-200/80 dark:border-purple-900/40 p-4 space-y-3">
                            <div className="flex items-center justify-between gap-2 pb-3 border-b border-purple-100 dark:border-purple-900/50">
                              <div className="flex items-center gap-2">
                                <span className="material-symbols-outlined text-[19px] text-purple-700 dark:text-purple-300">auto_awesome</span>
                                <span className="text-xs font-black uppercase tracking-wider text-purple-950 dark:text-purple-200">
                                  Combo (Sách giấy + Ebook) · {comboItems.length}
                                </span>
                              </div>
                              <span className="text-xs font-bold text-purple-900 dark:text-purple-200">
                                {comboItems.reduce((sum: number, it: any) => sum + Number(it.subtotal || it.unitPrice * it.quantity || 0), 0).toLocaleString('vi-VN')}đ
                              </span>
                            </div>
                            {comboItems.map((item: any, idx: number) => {
                              const quantity = Number(item.quantity || 1);
                              const itemPrice = Number(item.unitPrice || item.price || 0);
                              const itemSubtotal = Number(item.subtotal || itemPrice * quantity);
                              const physicalAmount = Number(item.physicalAmount ?? Math.round(itemSubtotal / 2));
                              const digitalAmount = Number(item.digitalAmount ?? itemSubtotal - physicalAmount);
                              const paidComboTotal = physicalAmount + digitalAmount;
                              const componentReturns = returnRequests.filter(
                                (request: any) =>
                                  request.orderItemId === item.id &&
                                  (request.orderId === order.id || request.order?.code === order.code) &&
                                  request.status !== 'REJECTED',
                              );
                              const existingScopes = Array.from(new Set(
                                componentReturns.map((request: any) =>
                                  String(request.returnScope || request.format || '').toUpperCase(),
                                ),
                              ));
                              const returnedScopeSet = new Set(
                                existingScopes.flatMap((scope) => scope === 'BOTH' ? ['DIGITAL', 'PHYSICAL'] : [scope]),
                              );
                              const physicalStart =
                                so.completedAt ||
                                so.deliveredAt ||
                                (isPhysicalDelivered ? so.updatedAt : null);
                              const comboReturnExpired = !isPhysicalDelivered || !physicalStart ||
                                Date.now() - new Date(physicalStart).getTime() >= ESCROW_CONFIG.HOLD_DURATION_SECONDS * 1000;
                              const digitalExpired = comboReturnExpired;
                              const physicalExpired = comboReturnExpired;
                              const digitalAvailable =
                                isOrderPaid && isPhysicalDelivered && !digitalExpired && !returnedScopeSet.has('DIGITAL');
                              const physicalAvailable =
                                isPhysicalDelivered && !physicalExpired && !returnedScopeSet.has('PHYSICAL');
                              const canRequestComboReturn =
                                !item.cancelledAt && isPhysicalDelivered && (digitalAvailable || physicalAvailable);

                              return (
                                <div key={item.id || idx} className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                  <div className="flex items-start gap-3.5 min-w-0 flex-1">
                                    <div className="w-14 h-20 rounded-lg bg-white dark:bg-slate-800 border border-purple-200 dark:border-purple-900/50 overflow-hidden shrink-0 flex items-center justify-center">
                                      {item.bookCoverUrl || item.coverUrl ? (
                                        <img src={item.bookCoverUrl || item.coverUrl} alt={item.bookTitle || item.title || 'Combo'} referrerPolicy="no-referrer" className="w-full h-full object-cover" />
                                      ) : (
                                        <span className="material-symbols-outlined text-purple-400">auto_awesome</span>
                                      )}
                                    </div>
                                    <div className="min-w-0 flex-1 space-y-1.5">
                                      <Link
                                        href={`/book/${item.bookId || item.id}`}
                                        className="font-semibold text-sm text-slate-900 dark:text-slate-100 hover:text-[#003B2B] line-clamp-2 leading-snug block"
                                      >
                                        {item.bookTitle || item.title || 'Sách Combo'}
                                      </Link>
                                      <span className="inline-flex px-1.5 py-0.5 rounded bg-purple-100 dark:bg-purple-950/50 text-purple-800 dark:text-purple-200 border border-purple-200 dark:border-purple-900 text-[11px] font-bold">
                                        Combo (Sách giấy + Ebook)
                                      </span>
                                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-600 dark:text-slate-300">
                                        <span>Sách giấy: {physicalAmount.toLocaleString('vi-VN')}đ</span>
                                        <span>Ebook: {digitalAmount.toLocaleString('vi-VN')}đ</span>
                                        <span>Tổng Combo sau giảm giá: {paidComboTotal.toLocaleString('vi-VN')}đ</span>
                                      </div>
                                      {!isPhysicalDelivered && (
                                        <p className="text-[11px] text-amber-700 dark:text-amber-300">
                                          Combo được xem là một sản phẩm; yêu cầu đổi trả mở sau khi Sách giấy giao thành công.
                                        </p>
                                      )}
                                    </div>
                                  </div>
                                  {item.cancelledAt ? (
                                    <span className="shrink-0 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] font-semibold text-rose-700">
                                      Đã hủy Combo · {getItemCancellationStatus(item.id)}
                                    </span>
                                  ) : isOrderPaid && (
                                    <button
                                      type="button"
                                      disabled={!canRequestComboReturn}
                                      onClick={() => setReturnModal({
                                        open: true,
                                        item,
                                        storeName: storeDisplayName,
                                        subOrderId: so.id,
                                        format: 'BOTH',
                                        existingScopes,
                                        physicalReturnAvailable: isPhysicalDelivered && !physicalExpired,
                                        digitalReturnAvailable: !digitalExpired,
                                      })}
                                      title={
                                        !isPhysicalDelivered
                                          ? 'Chỉ mở đổi trả Combo sau khi Sách giấy giao thành công'
                                          : !canRequestComboReturn
                                            ? 'Combo đã hết hạn hoặc các phần của Combo đã được gửi yêu cầu đổi trả'
                                            : 'Chọn phần Ebook, Sách giấy hoặc cả Combo để đổi trả'
                                      }
                                      className={`h-9 px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 ${
                                        canRequestComboReturn
                                          ? 'border-purple-300 bg-white dark:bg-slate-900 text-purple-800 dark:text-purple-200 hover:bg-purple-100 dark:hover:bg-purple-950/50'
                                          : 'border-slate-200 bg-slate-100 text-slate-400 cursor-not-allowed'
                                      }`}
                                    >
                                      <span className="material-symbols-outlined text-[16px]">assignment_return</span>
                                      <span>
                                        {canRequestComboReturn
                                          ? 'Yêu cầu đổi trả'
                                          : !isPhysicalDelivered
                                            ? 'Chờ giao xong'
                                            : 'Hết hạn / đã gửi'}
                                      </span>
                                    </button>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {/* NHÓM 1: EBOOK (NẾU CÓ) */}
                        {ebookItems.length > 0 && (
                          <div className="rounded-2xl bg-white dark:bg-slate-900/40 border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="material-symbols-outlined text-[18px] text-[#003B2B] dark:text-emerald-400">
                                  menu_book
                                </span>
                                <span className="text-xs font-bold text-slate-800 dark:text-slate-200">
                                  Ấn phẩm Ebook ({ebookItems.length})
                                </span>
                                <span className="text-[11px] text-slate-500">
                                  • Giao tức thì{isOrderPaid ? ` • Đổi trả trong ${ESCROW_CONFIG.DURATION_LABEL}` : ''}
                                </span>
                              </div>
                              <span className="text-xs font-bold text-slate-900 dark:text-slate-100 font-mono">
                                {ebookSubtotal.toLocaleString('vi-VN')}đ
                              </span>
                            </div>

                            {/* Danh sách Ebook - Bố cục 2 dòng chuẩn Shopee, luôn hiển thị trọn vẹn tên sách (BUG-053) */}
                            <div className="divide-y divide-slate-100 dark:divide-slate-800">
                              {ebookItems.map((item: any, idx: number) => {
                                const itTitle = item.bookTitle || item.title || 'Sách Ebook';
                                const itPrice = Number(item.unitPrice || item.price || 0);
                                const itSubtotal = Number(item.subtotal || itPrice * (item.quantity || 1));

                                const ebookStartTime =
                                  (order as any).paidAt || so.completedAt || so.updatedAt || order.updatedAt || order.createdAt;
                                const isEbookSettled = !!settledEscrowStores[`${so.id}_ebook`];
                                const isEbookTimeExpired = (() => {
                                  if (so.escrowStatus === 'ESCROW_SETTLED' || so.escrowStatus === 'RELEASED' || (order as any).escrowStatus === 'ESCROW_SETTLED' || (order as any).escrowStatus === 'RELEASED') return true;
                                  if (ebookStartTime) {
                                    const parsed = new Date(ebookStartTime).getTime();
                                    if (!isNaN(parsed) && parsed > 0) {
                                      const elapsed = Math.floor((Date.now() - parsed) / 1000);
                                      if (elapsed >= ESCROW_CONFIG.HOLD_DURATION_SECONDS) return true;
                                    }
                                  }
                                  return false;
                                })();
                                const existingReturn = returnRequests.find(
                                  (r: any) =>
                                    (r.orderItemId === item.id ||
                                      r.bookId === item.bookId ||
                                      (r.bookTitle && item.bookTitle && r.bookTitle.toLowerCase() === item.bookTitle.toLowerCase())) &&
                                    (r.orderId === order.id || r.order?.code === order.code)
                                );
                                const hasSubmittedReturn = Boolean(existingReturn);
                                const isReturnDisabled = isEbookSettled || isEbookTimeExpired;

                                return (
                                  <div
                                    key={item.id || idx}
                                    className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                                  >
                                    <div className="flex items-start gap-3.5 min-w-0 flex-1">
                                      <div className="w-14 h-20 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 overflow-hidden shrink-0 flex items-center justify-center">
                                        {item.bookCoverUrl || item.coverUrl ? (
                                          <img
                                            src={item.bookCoverUrl || item.coverUrl}
                                            alt={itTitle}
                                            referrerPolicy="no-referrer"
                                            className="w-full h-full object-cover"
                                          />
                                        ) : (
                                          <span className="material-symbols-outlined text-slate-400 text-[20px]">
                                            auto_stories
                                          </span>
                                        )}
                                      </div>

                                      <div className="min-w-0 flex-1 space-y-1">
                                        <Link
                                          href={`/book/${item.bookId || item.id}`}
                                          className="font-semibold text-sm text-slate-900 dark:text-slate-100 hover:text-[#003B2B] line-clamp-2 leading-snug block transition-colors"
                                          title={itTitle}
                                        >
                                          {itTitle}
                                        </Link>
                                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                                          <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-[11px] font-medium">
                                            Ebook DRM
                                          </span>
                                          <span>SL: {item.quantity || 1} × {itPrice.toLocaleString('vi-VN')}đ</span>
                                          {isOrderPaid && (
                                            <span className="text-emerald-700 dark:text-emerald-400 font-medium inline-flex items-center gap-0.5">
                                              <span className="material-symbols-outlined text-[13px]">check_circle</span>
                                              Đã nhận sách
                                            </span>
                                          )}
                                        </div>
                                      </div>
                                    </div>

                                    <div className="flex sm:flex-col items-center sm:items-end justify-between gap-2 shrink-0 pt-1 sm:pt-0">
                                      <span className="font-bold text-sm text-slate-900 dark:text-slate-100 font-mono">
                                        {itSubtotal.toLocaleString('vi-VN')}đ
                                      </span>
                                      <div className="flex items-center gap-2 flex-wrap">
                                        {!item.cancelledAt && <Link
                                          href={`/reader/${item.bookId}`}
                                          className="h-8 px-3 rounded-lg bg-[#003B2B] hover:bg-[#002b1f] text-white text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
                                        >
                                          <span className="material-symbols-outlined text-[15px]">chrome_reader_mode</span>
                                          <span>Đọc Ngay</span>
                                        </Link>}
                                        {item.cancelledAt ? (
                                          <span className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] font-semibold text-rose-700">
                                            {getItemCancellationStatus(item.id)}
                                          </span>
                                        ) : isOrderPaid && (
                                          hasSubmittedReturn ? (
                                            <button
                                              type="button"
                                              disabled
                                              className="h-8 px-2.5 rounded-lg border border-amber-200 bg-amber-50 text-amber-800 text-xs font-medium inline-flex items-center gap-1 cursor-not-allowed select-none"
                                              title="Món hàng này đã gửi yêu cầu đổi trả và đang chờ xử lý"
                                            >
                                              <span className="material-symbols-outlined text-[14px]">assignment_turned_in</span>
                                              <span>Đã gửi đổi trả</span>
                                            </button>
                                          ) : isReturnDisabled ? (
                                            <button
                                              type="button"
                                              disabled
                                              className="h-8 px-2.5 rounded-lg border border-slate-200 bg-slate-100 text-slate-400 text-xs font-medium inline-flex items-center gap-1 cursor-not-allowed select-none"
                                              title="Đã hết thời hạn yêu cầu đổi trả cho Ebook này"
                                            >
                                              <span>Hết hạn đổi trả</span>
                                            </button>
                                          ) : (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                setReturnModal({
                                                  open: true,
                                                  item,
                                                  storeName: storeDisplayName,
                                                  subOrderId: so.id,
                                                  format: 'DIGITAL',
                                                })
                                              }
                                              className="h-8 px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium inline-flex items-center gap-1 transition-all cursor-pointer"
                                              title="Yêu cầu đổi trả cho Ebook này"
                                            >
                                              <span className="material-symbols-outlined text-[14px]">assignment_return</span>
                                              <span>Đổi trả</span>
                                            </button>
                                          )
                                        )}
                                      </div>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>

                            {/* Ký quỹ đếm ngược riêng cho Ebook */}
                            {isOrderPaid && (
                              <div className="pt-2 border-t border-indigo-100/80 dark:border-indigo-900/40">
                                <EscrowCountdown
                                  orderId={order.id}
                                  subOrderId={`${so.id}_ebook`}
                                  storeName={`${storeDisplayName} (Ebook)`}
                                  amount={ebookSubtotal}
                                  startTime={(order as any).paidAt || so.completedAt || so.updatedAt || order.updatedAt || order.createdAt}
                                  isEbook={true}
                                  hideConfirmButton={true}
                                  isFrozen={returnRequests.some(
                                    (r: any) =>
                                      (r.orderId === order.id || r.order?.code === order.code) &&
                                      (r.sellerOrderId === so.id ||
                                        so.items.some((it: any) => it.id === r.orderItemId || it.bookId === r.bookId || it.format === 'DIGITAL'))
                                  )}
                                  onDispute={() => setDisputeModal({ open: true, subOrder: so })}
                                  onReleaseEscrow={async ({ auto }: any) => {
                                    setSettledEscrowStores((prev) => ({ ...prev, [`${so.id}_ebook`]: true }));
                                    try {
                                      await orderApi.confirmDelivered(order.id, `${so.id}_ebook`);
                                    } catch (err) {
                                      console.warn('Lỗi gọi API confirmDelivered:', err);
                                    }
                                    showToast(
                                      {
                                        title: auto ? `Hết hạn ký quỹ Ebook ${ESCROW_CONFIG.DURATION_LABEL}` : 'Xác nhận thành công!',
                                        message: `Đã giải ngân phần Ebook (${ebookSubtotal.toLocaleString('vi-VN')}đ) cho gian hàng #${so.code}.`,
                                      },
                                      'success'
                                    );
                                  }}
                                />
                              </div>
                            )}
                          </div>
                        )}

                        {/* NHÓM 2: SÁCH GIẤY (NẾU CÓ) */}
                        {physicalItems.length > 0 && (
                          <div className="p-4 rounded-2xl bg-amber-50/40 dark:bg-amber-950/20 border border-amber-100 dark:border-amber-900/30 space-y-3">
                            <div className="flex items-center justify-between pb-2 border-b border-amber-100/80 dark:border-amber-900/40">
                              <div className="flex items-center gap-2">
                                <span className="material-symbols-outlined text-[20px] text-amber-600 dark:text-amber-400">
                                  local_shipping
                                </span>
                                <span className="text-xs font-black uppercase tracking-wider text-amber-800 dark:text-amber-300">
                                  Kiện Sách Giấy ({physicalItems.length})
                                </span>
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                                  Giao tận tay
                                </span>
                              </div>
                              <span className="text-xs font-bold text-amber-800 dark:text-amber-300">
                                {physicalSubtotal.toLocaleString('vi-VN')}đ
                              </span>
                            </div>

                            {/* Danh sách Sách giấy - 1 hàng ngang duy nhất */}
                            <div className="divide-y divide-amber-100/60 dark:divide-amber-900/30 overflow-x-auto">
                              {physicalItems.map((item: any, idx: number) => {
                                const itTitle = item.bookTitle || item.title || 'Sách Giấy';
                                const itPrice = Number(item.unitPrice || item.price || 0);
                                const itSubtotal = Number(item.subtotal || itPrice * (item.quantity || 1));

                                const physicalStartTime = so.deliveredAt || so.completedAt || (order as any).deliveredAt || so.updatedAt || order.updatedAt;
                                const isPhysicalSettled = !!settledEscrowStores[`${so.id}_physical`];

                                // Synchronized strictly with server delivery timestamp & Admin/Seller Escrow SSOT
                                const isTimeExpired = (() => {
                                  if (so.escrowStatus === 'ESCROW_SETTLED' || so.escrowStatus === 'RELEASED' || (order as any).escrowStatus === 'ESCROW_SETTLED' || (order as any).escrowStatus === 'RELEASED') return true;

                                  if (physicalStartTime) {
                                    const parsed = new Date(physicalStartTime).getTime();
                                    if (!isNaN(parsed) && parsed > 0) {
                                      const elapsed = Math.floor((Date.now() - parsed) / 1000);
                                      if (elapsed >= ESCROW_CONFIG.HOLD_DURATION_SECONDS) return true;
                                    }
                                  }

                                  return false;
                                })();

                                const existingReturn = returnRequests.find(
                                  (r: any) =>
                                    (r.orderItemId === item.id ||
                                      r.bookId === item.bookId ||
                                      (r.bookTitle && item.bookTitle && r.bookTitle.toLowerCase() === item.bookTitle.toLowerCase())) &&
                                    (r.orderId === order.id || r.order?.code === order.code)
                                );
                                const hasSubmittedReturn = Boolean(existingReturn);
                                const isReturnDisabled = isPhysicalSettled || isTimeExpired;

                                return (
                                  <div
                                    key={item.id || idx}
                                    className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                                  >
                                    <div className="flex items-start gap-3.5 min-w-0 flex-1">
                                      <div className="w-14 h-20 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 overflow-hidden shrink-0 flex items-center justify-center">
                                        {item.bookCoverUrl || item.coverUrl ? (
                                          <img
                                            src={item.bookCoverUrl || item.coverUrl}
                                            alt={itTitle}
                                            referrerPolicy="no-referrer"
                                            className="w-full h-full object-cover"
                                          />
                                        ) : (
                                          <span className="material-symbols-outlined text-slate-400 text-[20px]">
                                            menu_book
                                          </span>
                                        )}
                                      </div>

                                      <div className="min-w-0 flex-1 space-y-1">
                                        <Link
                                          href={`/book/${item.bookId || item.id}`}
                                          className="font-semibold text-sm text-slate-900 dark:text-slate-100 hover:text-[#003B2B] line-clamp-2 leading-snug block transition-colors"
                                          title={itTitle}
                                        >
                                          {itTitle}
                                        </Link>
                                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                                          <span className="px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200/70 text-[11px] font-medium">
                                            Sách giấy
                                          </span>
                                          <span>SL: {item.quantity || 1} × {itPrice.toLocaleString('vi-VN')}đ</span>
                                          {item.bookIsbn && <span className="font-mono text-[10px]">ISBN: {item.bookIsbn}</span>}
                                        </div>
                                      </div>
                                    </div>

                                    <div className="flex sm:flex-col items-center sm:items-end justify-between gap-2 shrink-0 pt-1 sm:pt-0">
                                      <span className="font-bold text-sm text-slate-900 dark:text-slate-100 font-mono">
                                        {itSubtotal.toLocaleString('vi-VN')}đ
                                      </span>
                                      {item.cancelledAt ? (
                                        <span className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] font-semibold text-rose-700">
                                          {getItemCancellationStatus(item.id)}
                                        </span>
                                      ) : !isPhysicalDelivered ? (
                                        <button
                                          type="button"
                                          disabled
                                          className="h-8 px-3 rounded-xl border border-slate-200 bg-slate-100 text-slate-400 text-xs font-medium inline-flex items-center gap-1.5 cursor-not-allowed select-none"
                                          title="Chỉ có thể yêu cầu đổi trả Sách giấy sau khi giao thành công"
                                        >
                                          <span className="material-symbols-outlined text-[15px]">local_shipping</span>
                                          <span>Chưa giao hàng</span>
                                        </button>
                                      ) : hasSubmittedReturn ? (
                                          <button
                                            type="button"
                                            disabled
                                            className="h-8 px-3 rounded-xl border border-amber-200 bg-amber-50 text-amber-800 text-xs font-medium inline-flex items-center gap-1.5 opacity-90 cursor-not-allowed select-none"
                                            title="Món hàng này đã gửi yêu cầu đổi trả và đang chờ xử lý"
                                          >
                                            <span className="material-symbols-outlined text-[15px]">assignment_turned_in</span>
                                            <span>Đã Gửi Yêu Cầu</span>
                                          </button>
                                        ) : isReturnDisabled ? (
                                          <button
                                            type="button"
                                            disabled
                                            className="h-8 px-3 rounded-xl border border-slate-200 bg-slate-100 text-slate-400 text-xs font-medium inline-flex items-center gap-1.5 opacity-60 cursor-not-allowed select-none"
                                            title="Đã hết thời hạn yêu cầu đổi trả cho sản phẩm này"
                                          >
                                            <span className="material-symbols-outlined text-[15px]">assignment_return</span>
                                            <span>Hết Hạn Đổi Trả</span>
                                          </button>
                                        ) : (
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setReturnModal({
                                                open: true,
                                                item,
                                                storeName: storeDisplayName,
                                                subOrderId: so.id,
                                                format: 'PHYSICAL',
                                              })
                                            }
                                            className="h-8 px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium inline-flex items-center gap-1.5 transition-all cursor-pointer shadow-2xs"
                                            title="Yêu cầu đổi trả cho sản phẩm này"
                                          >
                                            <span className="material-symbols-outlined text-[15px]">assignment_return</span>
                                            <span>Yêu Cầu Đổi Trả</span>
                                          </button>
                                        )}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>

                            {/* Section Theo dõi hàng đổi (Replacement Tracking nếu có) */}
                            {replacements.filter((r) => r.orderId === order.id || r.sellerOrderId === so.id).length > 0 && (
                              <div className="p-3.5 rounded-2xl bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900/50 space-y-2">
                                <div className="flex items-center gap-2 text-xs font-bold text-blue-900 dark:text-blue-200">
                                  <span className="material-symbols-outlined text-[18px] text-blue-600">sync_alt</span>
                                  <span>Kiện hàng đổi mới (0đ) đang được xử lý</span>
                                </div>
                                {replacements
                                  .filter((r) => r.orderId === order.id || r.sellerOrderId === so.id)
                                  .map((rep) => (
                                    <div key={rep.id} className="text-xs text-blue-800 dark:text-blue-300 flex items-center justify-between gap-2 flex-wrap">
                                      <span>Sách đổi: <b>{rep.orderItem?.title || 'Sách in mới'}</b></span>
                                      {rep.replacementTrackingCode ? (
                                        <span className="px-2 py-0.5 rounded-lg bg-blue-100 dark:bg-blue-900/60 font-mono font-bold">
                                          {rep.replacementCarrier || 'Vận chuyển'}: {rep.replacementTrackingCode}
                                        </span>
                                      ) : (
                                        <span className="text-[11px] italic text-blue-600 dark:text-blue-400">Shop đang chuẩn bị gửi hàng đổi</span>
                                      )}
                                    </div>
                                  ))}
                              </div>
                            )}

                            {/* Ký quỹ đếm ngược hoặc Thông báo chờ giao riêng cho Sách Giấy */}
                            {isPhysicalDelivered ? (
                              (() => {
                                const hasAnyPhysicalReturn = physicalItems.some((pi: any) =>
                                  returnRequests.some(
                                    (r: any) =>
                                      (r.orderItemId === pi.id ||
                                        r.bookId === pi.bookId ||
                                        (r.bookTitle && pi.bookTitle && r.bookTitle.toLowerCase() === pi.bookTitle.toLowerCase())) &&
                                      (r.orderId === order.id || r.order?.code === order.code)
                                  )
                                );
                                const isPhysicalFrozen =
                                  hasAnyPhysicalReturn ||
                                  so.escrowStatus === 'FROZEN' ||
                                  so.escrowStatus === 'DISPUTED' ||
                                  (order as any).escrowStatus === 'FROZEN' ||
                                  (order as any).escrowStatus === 'DISPUTED';

                                return (
                                  <div className="pt-2 border-t border-amber-100/80 dark:border-amber-900/40">
                                    <EscrowCountdown
                                      orderId={order.id}
                                      subOrderId={`${so.id}_physical`}
                                      storeName={`${storeDisplayName} (Sách Giấy)`}
                                      amount={physicalSubtotal + Number(so.shippingFee || 0)}
                                      startTime={so.deliveredAt || so.completedAt || (order as any).deliveredAt || so.updatedAt || order.updatedAt}
                                      isFrozen={isPhysicalFrozen}
                                      onDispute={() => setDisputeModal({ open: true, subOrder: so })}
                                      onReleaseEscrow={async ({ auto }: any) => {
                                        if (isPhysicalFrozen) return;
                                        setSettledEscrowStores((prev) => ({ ...prev, [`${so.id}_physical`]: true }));
                                        try {
                                          await orderApi.confirmDelivered(order.id, `${so.id}_physical`);
                                        } catch (err) {
                                          console.warn('Lỗi gọi API confirmDelivered:', err);
                                        }
                                        showToast(
                                          {
                                            title: auto ? `Hết hạn ký quỹ Sách giấy ${ESCROW_CONFIG.DURATION_LABEL}` : 'Xác nhận thành công!',
                                            message: `Đã giải ngân phần Sách giấy (${(physicalSubtotal + Number(so.shippingFee || 0)).toLocaleString('vi-VN')}đ) cho gian hàng #${so.code}.`,
                                          },
                                          'success'
                                        );
                                      }}
                                    />
                                  </div>
                                );
                              })()
                            ) : isOrderPaid ? (
                              <div className="p-3 rounded-xl bg-amber-100/60 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 flex items-center gap-2 text-xs">
                                <span className="material-symbols-outlined text-[18px] text-amber-600 shrink-0">local_shipping</span>
                                <span>
                                  <strong>Đang giao sách giấy:</strong> Thời hạn đổi trả {ESCROW_CONFIG.DURATION_LABEL} sẽ bắt đầu đếm ngược ngay khi quý khách nhận được sách.
                                </span>
                              </div>
                            ) : null}
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {/* Sub-order Summary Footer */}
                  <div className="mt-4 pt-4 border-t border-theme-border/60 flex items-center justify-between text-xs text-on-surface-variant flex-wrap gap-2">
                    <div className="flex items-center gap-3">
                      <span>Tiền hàng: <b className="text-on-surface">{Number(so.itemSubtotal).toLocaleString('vi-VN')}đ</b></span>
                      <span>•</span>
                      <span>Phí ship: <b className="text-on-surface">{Number(so.shippingFee).toLocaleString('vi-VN')}đ</b></span>
                    </div>
                    <div>
                      Tổng kiện: <b className="text-sm font-bold text-theme-primary">{Number(so.grandTotal).toLocaleString('vi-VN')}đ</b>
                    </div>
                  </div>
                </div>
              );
            })}

            {/* TIMELINE AUDIT TRAIL LOG / SỔ CÁI MINH BẠCH */}
            {trackingInfo?.timeline && trackingInfo.timeline.length > 0 && (
              <div className="bg-theme-surface rounded-3xl border border-theme-border p-6 sm:p-8 shadow-xs">
                <div className="flex items-center justify-between pb-4 mb-6 border-b border-theme-border flex-wrap gap-2">
                  <h3 className="font-editorial text-base font-bold text-on-surface flex items-center gap-2">
                    <span className="material-symbols-outlined text-theme-primary">receipt_long</span>
                    <span>Sổ Cái Minh Bạch &amp; Nhật Ký Trạng Thái Đơn Hàng</span>
                  </h3>
                  <span className="text-[11px] text-theme-text-muted">
                    Ghi log thời gian thực chuẩn kế toán ký quỹ
                  </span>
                </div>

                <div className="relative pl-6 space-y-6 before:absolute before:left-2.5 before:top-2 before:bottom-2 before:w-0.5 before:bg-theme-border">
                  {trackingInfo.timeline.map((item: any, idx: number) => {
                    const isRefund = item.toStatus === 'ESCROW_REFUNDED' || item.title?.includes('hoàn trả tiền') || item.title?.includes('Hoàn trả');
                    const isFrozen = item.toStatus === 'ESCROW_FROZEN' || item.title?.includes('Đóng băng');
                    const isReturnPickup = item.toStatus === 'RETURN_PICKED_UP' || item.title?.includes('lấy hàng');
                    const isReturnDelivered = item.toStatus === 'RETURN_DELIVERED_TO_STORE' || item.title?.includes('kho Shop');
                    const isShipper = item.actorType === 'SHIPPER' || item.actorType === 'SHIPPER_COD_REMITTANCE';
                    const isBuyer = item.actorType === 'BUYER' || item.actorType === 'USER';
                    const isAdmin = item.actorType === 'ADMIN';

                    const dotBg = isRefund
                      ? 'bg-emerald-500 ring-4 ring-emerald-100 dark:ring-emerald-950/60'
                      : isFrozen
                      ? 'bg-rose-500 ring-4 ring-rose-100 dark:ring-rose-950/60'
                      : isReturnPickup
                      ? 'bg-amber-500 ring-4 ring-amber-100 dark:ring-amber-950/60'
                      : isReturnDelivered
                      ? 'bg-indigo-500 ring-4 ring-indigo-100 dark:ring-indigo-950/60'
                      : idx === trackingInfo.timeline.length - 1
                      ? 'bg-theme-primary ring-4 ring-theme-primary/20'
                      : 'bg-emerald-600';

                    const meta = (item.metadata as any) || {};

                    return (
                      <div key={item.id || idx} className="relative">
                        {/* Timeline Dot */}
                        <div
                          className={`absolute -left-6 top-1 w-3.5 h-3.5 rounded-full border-2 border-theme-surface ${dotBg}`}
                        />

                        <div className="bg-theme-surface-subtle/50 p-3.5 rounded-2xl border border-theme-border/60">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <h5 className="font-bold text-xs text-on-surface flex items-center gap-1.5">
                              {isRefund && <span className="material-symbols-outlined text-[15px] text-emerald-600">verified</span>}
                              {isFrozen && <span className="material-symbols-outlined text-[15px] text-rose-600">lock_clock</span>}
                              {isReturnPickup && <span className="material-symbols-outlined text-[15px] text-amber-600">local_shipping</span>}
                              {isReturnDelivered && <span className="material-symbols-outlined text-[15px] text-indigo-600">warehouse</span>}
                              <span>{item.title || item.toStatus}</span>
                            </h5>
                            <span className="text-[11px] font-mono text-on-surface-variant">
                              {new Date(item.createdAt).toLocaleDateString('vi-VN', {
                                day: '2-digit',
                                month: '2-digit',
                                year: 'numeric',
                                hour: '2-digit',
                                minute: '2-digit',
                                second: '2-digit',
                              })}
                            </span>
                          </div>

                          {item.description && (
                            <p className="text-xs text-on-surface-variant mt-1.5 leading-relaxed">
                              {item.description}
                            </p>
                          )}

                          {/* Chi tiết tài khoản ngân hàng & mã vận đơn đối soát */}
                          {(meta.buyerBankAccount || meta.reverseTrackingCode || meta.refundAmount) && (
                            <div className="mt-2.5 p-2 rounded-xl bg-white/80 dark:bg-slate-900/60 border border-theme-border text-[11px] flex flex-col gap-1.5">
                              {meta.reverseTrackingCode && (
                                <div className="flex items-center gap-1.5 font-bold text-amber-800 dark:text-amber-300">
                                  <span className="material-symbols-outlined text-[14px] text-amber-600">assignment_return</span>
                                  <span>Mã vận đơn hoàn: </span>
                                  <span className="font-mono text-amber-900 dark:text-amber-100">#{meta.reverseTrackingCode}</span>
                                </div>
                              )}
                              {meta.buyerBankAccount && (
                                <div className="flex items-center gap-1.5 text-slate-700 dark:text-slate-300 flex-wrap">
                                  <span className="material-symbols-outlined text-[14px] text-blue-600">credit_card</span>
                                  <span>Tài khoản thụ hưởng:</span>
                                  <strong className="font-mono text-emerald-700 dark:text-emerald-400 font-bold">{meta.buyerBankAccount.accountNumber}</strong>
                                  <span>({meta.buyerBankAccount.bankName} - {meta.buyerBankAccount.accountHolderName})</span>
                                </div>
                              )}
                              {meta.refundAmount && (
                                <div className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-bold">
                                  <span className="material-symbols-outlined text-[14px]">payments</span>
                                  <span>Số tiền hoàn trả: {Number(meta.refundAmount).toLocaleString('vi-VN')} đ</span>
                                </div>
                              )}
                            </div>
                          )}

                          {/* Actor Badge */}
                          <div className="mt-2 flex items-center gap-2">
                            <span className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-md border ${
                              isAdmin
                                ? 'bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/40 dark:text-purple-300'
                                : isShipper
                                ? 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300'
                                : isBuyer
                                ? 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300'
                                : 'bg-theme-surface-subtle text-on-surface-variant border-theme-border'
                            }`}>
                              <span className="material-symbols-outlined text-[12px]">
                                {isAdmin ? 'shield_person' : isShipper ? 'two_wheeler' : isBuyer ? 'person' : 'storefront'}
                              </span>
                              <span>
                                {isAdmin ? 'Ban Quản Trị Sàn HuKi' : isShipper ? 'Bưu Tá HuKi Express' : isBuyer ? 'Người Mua Hàng' : 'Gian Hàng Shop'}
                              </span>
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* RIGHT COLUMN: RECIPIENT INFO & FINANCIAL SUMMARY */}
          <div className="lg:col-span-4 space-y-6">
            {/* Shipping Address Card vs Digital DRM License Card */}
            {isPureDigitalOrder ? (
              <div className="bg-theme-surface rounded-3xl border border-theme-border p-6 shadow-xs">
                <h4 className="font-editorial text-base font-bold text-on-surface mb-4 flex items-center gap-2">
                  <span className="material-symbols-outlined text-emerald-600">verified_user</span>
                  <span>Thông Tin Bản Quyền &amp; Thiết Bị</span>
                </h4>

                <div className="space-y-3 text-xs">
                  <div>
                    <span className="text-on-surface-variant block text-[11px]">Tài khoản sở hữu bản quyền:</span>
                    <div className="font-bold text-sm text-on-surface flex items-center gap-1.5 mt-0.5">
                      <span className="material-symbols-outlined text-base text-emerald-600">account_circle</span>
                      <span>{(user as any)?.fullName || order.shippingAddress?.recipientName || 'Độc giả HuKi'}</span>
                    </div>
                    <span className="text-[11px] text-on-surface-variant font-mono block mt-0.5">
                      {(user as any)?.email || 'Tài khoản thành viên HuKi'}
                    </span>
                  </div>

                  <div className="p-3 rounded-2xl bg-emerald-50/80 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-800 text-[11px] space-y-1.5">
                    <div className="flex items-center gap-1.5 font-bold text-emerald-800 dark:text-emerald-300">
                      <span className="material-symbols-outlined text-sm">devices</span>
                      <span>Phạm vi bản quyền số:</span>
                    </div>
                    <p className="text-emerald-700 dark:text-emerald-400 leading-relaxed text-[11.5px]">
                      Bảo hộ mã hóa DRM độc quyền HuKi. Cho phép đọc trực tiếp trên Web Browser và ứng dụng di động (tối đa 5 thiết bị cá nhân).
                    </p>
                  </div>

                  <div className="pt-2 flex items-center justify-between text-[11.5px]">
                    <span className="text-on-surface-variant">Trạng thái Tủ Sách:</span>
                    <span className={`inline-flex items-center gap-1 font-bold ${isDelivered || isPaid ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600'}`}>
                      <span className={`w-1.5 h-1.5 rounded-full ${isDelivered || isPaid ? 'bg-emerald-500' : 'bg-amber-500 animate-pulse'}`}></span>
                      <span>{isDelivered || isPaid ? 'Đã thêm vào Tủ Sách' : 'Đang xử lý cấp phép'}</span>
                    </span>
                  </div>

                  {(isDelivered || isPaid) && (
                    <Link
                      href="/library"
                      className="w-full mt-2 h-9 px-4 rounded-xl bg-[#003B2B] hover:bg-[#002b1f] text-white font-medium text-xs flex items-center justify-center gap-2 transition-all shadow-2xs"
                    >
                      <span className="material-symbols-outlined text-sm">auto_stories</span>
                      <span>Mở Tủ Sách Cá Nhân</span>
                    </Link>
                  )}
                </div>
              </div>
            ) : (
              <div className="bg-theme-surface rounded-3xl border border-theme-border p-6 shadow-xs">
                <h4 className="font-editorial text-base font-bold text-on-surface mb-4 flex items-center gap-2">
                  <span className="material-symbols-outlined text-theme-primary">location_on</span>
                  <span>Địa Chỉ Nhận Hàng</span>
                </h4>

                <div className="space-y-2 text-xs">
                  <div className="font-bold text-sm text-on-surface">
                    {order.shippingAddress?.recipientName || (user as any)?.fullName || 'Người nhận'}
                  </div>
                  {order.shippingAddress?.phone && (
                    <div className="text-on-surface-variant flex items-center gap-1.5">
                      <span className="material-symbols-outlined text-sm">call</span>
                      <span>{order.shippingAddress.phone}</span>
                    </div>
                  )}
                  <div className="text-on-surface-variant leading-relaxed pt-1">
                    {[
                      order.shippingAddress?.addressLine1 || order.shippingAddress?.line1,
                      order.shippingAddress?.ward,
                      order.shippingAddress?.district,
                      order.shippingAddress?.city || order.shippingAddress?.province,
                    ]
                      .filter(Boolean)
                      .join(', ')}
                  </div>

                  {order.note && (
                    <div className="mt-3 p-3 rounded-xl bg-theme-surface-subtle border border-theme-border text-[11px] text-on-surface-variant">
                      <b className="text-on-surface">Ghi chú:</b> {order.note}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Financial Payment Summary Card */}
            <div className="bg-theme-surface rounded-3xl border border-theme-border p-6 shadow-xs">
              <h4 className="font-editorial text-base font-bold text-on-surface mb-4 flex items-center gap-2">
                <span className="material-symbols-outlined text-theme-primary">receipt</span>
                <span>Tóm Tắt Thanh Toán</span>
              </h4>

              <div className="space-y-3 text-xs">
                <div className="flex justify-between text-on-surface-variant">
                  <span>Tạm tính ({totalItemsCount} cuốn):</span>
                  <span className="font-semibold text-on-surface">
                    {Number(order.itemSubtotal).toLocaleString('vi-VN')}đ
                  </span>
                </div>

                <div className="flex justify-between text-on-surface-variant">
                  <span>Phí vận chuyển tiêu chuẩn:</span>
                  <span className="font-semibold text-on-surface">
                    {Number(order.shippingTotal).toLocaleString('vi-VN')}đ
                  </span>
                </div>

                {/* Chi tiết giảm giá tách bạch sản phẩm & freeship */}
                {(() => {
                  const shippingDiscount = Number(order.shippingDiscountTotal ?? 0);
                  const totalDiscount = Number(order.discountTotal ?? 0);
                  const productDiscount = shippingDiscount > 0
                    ? Math.max(0, totalDiscount - shippingDiscount)
                    : totalDiscount;

                  return (
                    <>
                      {productDiscount > 0 && (
                        <div className="flex justify-between text-emerald-600 dark:text-emerald-400">
                          <span>Giảm giá sản phẩm:</span>
                          <span className="font-semibold font-mono">
                            -{productDiscount.toLocaleString('vi-VN')}đ
                          </span>
                        </div>
                      )}
                      {shippingDiscount > 0 && (
                        <div className="flex justify-between text-teal-600 dark:text-teal-400">
                          <span>Giảm phí vận chuyển (Freeship):</span>
                          <span className="font-semibold font-mono">
                            -{shippingDiscount.toLocaleString('vi-VN')}đ
                          </span>
                        </div>
                      )}
                      {productDiscount === 0 && shippingDiscount === 0 && totalDiscount > 0 && (
                        <div className="flex justify-between text-emerald-600 dark:text-emerald-400">
                          <span>Giảm giá:</span>
                          <span className="font-semibold font-mono">
                            -{totalDiscount.toLocaleString('vi-VN')}đ
                          </span>
                        </div>
                      )}
                    </>
                  );
                })()}

                <div className="pt-3 border-t border-theme-border flex justify-between items-center text-sm">
                  <span className="font-bold text-on-surface">Tổng thanh toán:</span>
                  <span className="font-bold text-lg text-theme-primary">
                    {Number(order.grandTotal).toLocaleString('vi-VN')}đ
                  </span>
                </div>

                {/* Dynamic Payment Method Badge */}
                {Number(order.grandTotal) === 0 || order.paymentMethod === 'FREE' ? (
                  <div className="mt-4 p-3 rounded-xl bg-teal-50 dark:bg-teal-950/30 border border-teal-200 dark:border-teal-800 text-[11px] text-teal-800 dark:text-teal-300 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="material-symbols-outlined text-base shrink-0 text-teal-600">redeem</span>
                      <span>Phương thức: <b>Miễn phí (Voucher 100%)</b></span>
                    </div>
                    <span className="px-2 py-0.5 rounded-md bg-teal-600 text-white font-bold text-[10px]">
                      0đ
                    </span>
                  </div>
                ) : order.paymentMethod === 'ONLINE_PAYMENT' || order.paymentMethod === 'PAYOS' ? (
                  (() => {
                    const isOrderCancelled = order.status === 'CANCELLED' || order.paymentStatus === 'CANCELLED';
                    return (
                      <div className={`mt-4 p-3 rounded-xl border text-[11px] flex items-center justify-between gap-2 ${
                        isOrderCancelled
                          ? 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300'
                          : 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
                      }`}>
                        <div className="flex items-center gap-2">
                          <span className={`material-symbols-outlined text-base shrink-0 ${isOrderCancelled ? 'text-rose-600' : 'text-emerald-600'}`}>
                            {isPaid ? 'verified' : isOrderCancelled ? 'cancel' : 'pending'}
                          </span>
                          <span>
                            Phương thức: <b>VietQR PayOS {isPaid ? '(Đã thanh toán)' : isOrderCancelled ? '(Đã hủy)' : '(Chờ thanh toán)'}</b>
                          </span>
                        </div>
                        {isPaid ? (
                          <span className="px-2 py-0.5 rounded-md bg-emerald-600 text-white font-bold text-[10px] shrink-0">
                            Thành công
                          </span>
                        ) : isOrderCancelled ? (
                          <span className="px-2 py-0.5 rounded-md bg-rose-600 text-white font-bold text-[10px] shrink-0">
                            Đã hủy
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => router.push(`/checkout/payment/${order.id}`)}
                            className="px-2 py-1 rounded-lg bg-emerald-600 text-white font-bold text-[10px] hover:bg-emerald-700 transition-all shrink-0 cursor-pointer shadow-xs inline-flex items-center gap-1"
                          >
                            <span className="material-symbols-outlined text-[12px]">qr_code_2</span>
                            <span>Thanh toán ngay</span>
                          </button>
                        )}
                      </div>
                    );
                  })()
                ) : (
                  <div className="mt-4 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-[11px] text-amber-900 dark:text-amber-300 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="material-symbols-outlined text-base shrink-0 text-amber-600">local_atm</span>
                      <span>Phương thức: <b>COD (Thanh toán khi nhận hàng)</b></span>
                    </div>
                    {!isPaid && !isCancelled && (
                      <button
                        type="button"
                        onClick={() => setShowCodQrModal(true)}
                        className="px-2 py-1 rounded-lg bg-amber-600 text-white font-bold text-[10px] hover:bg-amber-700 transition-all shrink-0 cursor-pointer shadow-xs inline-flex items-center gap-1"
                      >
                        <span className="material-symbols-outlined text-[12px]">qr_code_2</span>
                        <span>Quét QR COD</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* PayOS COD Simulated QR Modal */}
      {showCodQrModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-200">
          <div className="bg-[var(--theme-surface,#ffffff)] rounded-3xl border border-[var(--theme-border,#e8e5df)] p-6 sm:p-7 max-w-md w-full shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-[var(--theme-border,#e8e5df)]">
              <div className="flex items-center gap-2">
                <span className="w-7 h-7 rounded-lg bg-emerald-600 text-white flex items-center justify-center text-xs font-bold">
                  <span className="material-symbols-outlined text-[16px]">qr_code_scanner</span>
                </span>
                <h3 className="font-editorial text-base font-bold text-on-surface">
                  Thanh Toán COD Qua PayOS QR
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowCodQrModal(false)}
                className="p-1 rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-800 text-on-surface-variant cursor-pointer"
              >
                <span className="material-symbols-outlined text-lg">close</span>
              </button>
            </div>

            <div className="text-center py-2 space-y-3">
              <p className="text-xs text-on-surface-variant">
                Quét mã VietQR dưới đây để thanh toán trực tiếp cho bưu tá khi nhận kiện hàng.
              </p>

              {/* QR Code Container */}
              <div className="w-48 h-48 mx-auto bg-white p-3 rounded-2xl border-2 border-emerald-600/30 shadow-inner flex flex-col items-center justify-center">
                <img
                  src={`https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=PAYOS_COD_${order.code}_${order.grandTotal}`}
                  alt="PayOS COD QR"
                  className="w-full h-full object-contain"
                />
              </div>

              <div className="bg-[var(--theme-surface-subtle,#f4f3ef)] p-3 rounded-xl border border-[var(--theme-border,#e8e5df)] text-xs space-y-1">
                <div className="flex justify-between">
                  <span className="text-on-surface-variant">Số tiền thanh toán:</span>
                  <span className="font-bold text-emerald-700 dark:text-emerald-400">
                    {Number(order.grandTotal).toLocaleString('vi-VN')}₫
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-on-surface-variant">Nội dung chuyển:</span>
                  <span className="font-mono font-bold text-on-surface">HUKI {order.code}</span>
                </div>
              </div>
            </div>

            <div className="pt-2 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCodQrModal(false)}
                className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs transition-all shadow-xs cursor-pointer"
              >
                Đã Thanh Toán Xong
              </button>
            </div>
          </div>
        </div>
      )}

      {/* PayOS Online Payment Live Countdown Modal */}
      {showPayOsModal && (
        <PaymentCountdownModal
          isOpen={showPayOsModal}
          onClose={() => setShowPayOsModal(false)}
          orderId={order.id}
          orderCode={order.code}
          grandTotal={Number(order.grandTotal) || 0}
          paymentData={payOsData}
          onSuccess={() => {
            setShowPayOsModal(false);
            fetchOrderDetail();
          }}
        />
      )}

      {/* Cancel Sub-Order Modal */}
      {cancelSubOrderModal.open && cancelSubOrderModal.subOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-200">
          <div className="bg-theme-surface rounded-3xl border border-theme-border p-6 sm:p-8 max-w-lg w-full shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-theme-border">
              <div className="flex items-center gap-2">
                <span className="w-8 h-8 rounded-xl bg-red-100 dark:bg-red-950/50 text-red-600 flex items-center justify-center text-sm font-bold">
                  <span className="material-symbols-outlined text-[18px]">remove_shopping_cart</span>
                </span>
                <h3 className="font-editorial text-base font-bold text-on-surface">
                  Chọn sách cần hủy · Kiện #{cancelSubOrderModal.subOrder.code}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setCancelSubOrderModal({ open: false, subOrder: null, reason: '', itemIds: [] })}
                className="p-1 rounded-lg hover:bg-theme-surface-subtle text-on-surface-variant cursor-pointer"
              >
                <span className="material-symbols-outlined text-lg">close</span>
              </button>
            </div>

            <p className="text-xs text-on-surface-variant leading-relaxed">
              Chọn từng dòng sách muốn hủy từ gian hàng{' '}
              <b className="text-on-surface">
                {cancelSubOrderModal.subOrder.storeName || cancelSubOrderModal.subOrder.business?.displayName || 'này'}
              </b>
              . Combo được tính là một dòng nguyên khối. Các sách khác và phí giao hàng của kiện còn lại không đổi.
            </p>

            <div className="max-h-52 overflow-y-auto rounded-xl border border-theme-border divide-y divide-theme-border">
              {(cancelSubOrderModal.subOrder.items || [])
                .filter((item: any) => !item.cancelledAt)
                .map((item: any) => {
                  const isSelected = cancelSubOrderModal.itemIds.includes(item.id);
                  const itemFormat = String(item.format || '').toUpperCase();
                  const isDigitalItem = itemFormat === 'DIGITAL' || itemFormat.includes('EBOOK');
                  const canCancelItem = !isDigitalItem;
                  const formatLabel = itemFormat === 'BOTH'
                    ? 'Combo · hủy cả Sách giấy và Ebook'
                    : isDigitalItem
                      ? 'Ebook · chỉ yêu cầu hoàn, không hủy'
                      : 'Sách giấy';
                  const formatBadgeClass = itemFormat === 'BOTH'
                    ? 'bg-purple-50 text-purple-700'
                    : isDigitalItem
                      ? 'bg-indigo-50 text-indigo-700'
                      : 'bg-amber-50 text-amber-800';
                  return (
                    <label
                      key={item.id}
                      className={`flex items-center gap-3 p-3 hover:bg-theme-surface-subtle ${canCancelItem ? 'cursor-pointer' : 'cursor-not-allowed opacity-75'}`}
                    >
                      <input
                        type="checkbox"
                        checked={isSelected}
                        disabled={!canCancelItem}
                        onChange={(event) =>
                          setCancelSubOrderModal((prev) => ({
                            ...prev,
                            itemIds: event.target.checked
                              ? [...prev.itemIds, item.id]
                              : prev.itemIds.filter((itemId) => itemId !== item.id),
                          }))
                        }
                        className="h-4 w-4 accent-red-600"
                      />
                      <span className="min-w-0 flex-1 text-xs font-semibold text-on-surface">
                        <span>{item.bookTitle || item.title || 'Sách'}</span>
                        <span className={`ml-2 inline-flex rounded px-1.5 py-0.5 text-[10px] font-bold ${formatBadgeClass}`}>
                          {formatLabel}
                        </span>
                      </span>
                      <span className="shrink-0 text-[11px] text-on-surface-variant">
                        {Number(item.netAmount ?? item.subtotal ?? 0).toLocaleString('vi-VN')}đ
                      </span>
                    </label>
                  );
                })}
            </div>

            <div>
              <label className="block text-xs font-semibold text-on-surface mb-1.5">
                Lý do hủy:
              </label>
              <textarea
                value={cancelSubOrderModal.reason}
                onChange={(e) =>
                  setCancelSubOrderModal((prev) => ({ ...prev, reason: e.target.value }))
                }
                rows={3}
                placeholder="Nhập lý do hủy (ví dụ: Đổi ý, muốn thay đổi số lượng, ...)"
                className="w-full px-3 py-2 rounded-xl border border-theme-border bg-theme-bg text-xs text-on-surface focus:outline-none focus:border-theme-primary resize-none"
              />
            </div>

            {(order.paymentStatus === 'SUCCEEDED' || order.paymentStatus === 'PARTIAL_REFUND') && (
              <div className="space-y-2.5 p-3 rounded-2xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800/50">
                <p className="text-[11px] font-bold text-amber-800 dark:text-amber-300">
                  Đơn hàng đã thanh toán — Nhập tài khoản nhận tiền hoàn:
                </p>
                <select
                  value={cancelOrderModal.bankName || ''}
                  onChange={(e) => setCancelOrderModal((prev) => ({ ...prev, bankName: e.target.value }))}
                  className="w-full px-3 py-2.5 rounded-xl border border-theme-border bg-theme-bg text-xs text-on-surface focus:outline-none focus:border-theme-primary"
                >
                  <option value="">-- Chọn ngân hàng nhận hoàn tiền --</option>
                  {POPULAR_BANKS.map((bank) => (
                    <option key={bank.code} value={bank.name}>{bank.name}</option>
                  ))}
                </select>
                <input
                  type="text"
                  value={cancelOrderModal.accountNumber || ''}
                  onChange={(e) => setCancelOrderModal((prev) => ({ ...prev, accountNumber: e.target.value }))}
                  placeholder="Số tài khoản ngân hàng"
                  className="w-full px-3 py-2 rounded-xl border border-theme-border bg-theme-bg text-xs text-on-surface focus:outline-none focus:border-theme-primary"
                />
                <input
                  type="text"
                  value={cancelOrderModal.accountHolderName || ''}
                  onChange={(e) => setCancelOrderModal((prev) => ({ ...prev, accountHolderName: e.target.value }))}
                  placeholder="Tên chủ tài khoản (Viết hoa không dấu)"
                  className="w-full px-3 py-2 rounded-xl border border-theme-border bg-theme-bg text-xs text-on-surface focus:outline-none focus:border-theme-primary"
                />
              </div>
            )}

            <div className="pt-2 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={isSubmittingCancel}
                onClick={() => setCancelSubOrderModal({ open: false, subOrder: null, reason: '', itemIds: [] })}
                className="px-4 py-2.5 rounded-xl border border-theme-border text-on-surface font-semibold text-xs hover:bg-theme-surface-subtle transition-all cursor-pointer"
              >
                Giữ Lại
              </button>
              <button
                type="button"
                disabled={isSubmittingCancel || cancelSubOrderModal.itemIds.length === 0}
                onClick={handleCancelSubOrder}
                className="px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-xs transition-all shadow-xs cursor-pointer inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                {isSubmittingCancel ? 'Đang xử lý...' : `Hủy ${cancelSubOrderModal.itemIds.length} sách`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Cancel Master Order Modal */}
      {cancelOrderModal.open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-200">
          <div className="bg-theme-surface rounded-3xl border border-theme-border p-6 sm:p-8 max-w-lg w-full shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-theme-border">
              <div className="flex items-center gap-2">
                <span className="w-8 h-8 rounded-xl bg-red-100 dark:bg-red-950/50 text-red-600 flex items-center justify-center text-sm font-bold">
                  <span className="material-symbols-outlined text-[18px]">cancel</span>
                </span>
                <h3 className="font-editorial text-base font-bold text-on-surface">
                  Hủy Toàn Bộ Đơn Hàng #{order.code}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setCancelOrderModal((prev) => ({ ...prev, open: false, reason: '' }))}
                className="p-1 rounded-lg hover:bg-theme-surface-subtle text-on-surface-variant cursor-pointer"
              >
                <span className="material-symbols-outlined text-lg">close</span>
              </button>
            </div>

            <p className="text-xs text-on-surface-variant leading-relaxed">
              Thao tác này sẽ hủy toàn bộ các kiện hàng và sản phẩm thuộc đơn hàng #{order.code}. Số lượng tồn kho sẽ được tự động hoàn trả.
            </p>

            <div>
              <label className="block text-xs font-semibold text-on-surface mb-1.5">
                Lý do hủy đơn hàng:
              </label>
              <textarea
                value={cancelOrderModal.reason}
                onChange={(e) =>
                  setCancelOrderModal((prev) => ({ ...prev, reason: e.target.value }))
                }
                rows={3}
                placeholder="Nhập lý do hủy (ví dụ: Không còn nhu cầu, đặt nhầm sản phẩm, ...)"
                className="w-full px-3 py-2 rounded-xl border border-theme-border bg-theme-bg text-xs text-on-surface focus:outline-none focus:border-theme-primary resize-none"
              />
            </div>

            {(order.paymentStatus === 'SUCCEEDED' || order.paymentStatus === 'PARTIAL_REFUND') && (
              <div className="space-y-2.5 p-3 rounded-2xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800/50">
                <p className="text-[11px] font-bold text-amber-800 dark:text-amber-300">
                  Đơn hàng đã thanh toán — Nhập tài khoản nhận tiền hoàn:
                </p>
                <select
                  value={cancelOrderModal.bankName || ''}
                  onChange={(e) => setCancelOrderModal((prev) => ({ ...prev, bankName: e.target.value }))}
                  className="w-full px-3 py-2.5 rounded-xl border border-theme-border bg-theme-bg text-xs text-on-surface focus:outline-none focus:border-theme-primary"
                >
                  <option value="">-- Chọn ngân hàng nhận hoàn tiền --</option>
                  {POPULAR_BANKS.map((bank) => (
                    <option key={bank.code} value={bank.name}>{bank.name}</option>
                  ))}
                </select>
                <input
                  type="text"
                  value={cancelOrderModal.accountNumber || ''}
                  onChange={(e) => setCancelOrderModal((prev) => ({ ...prev, accountNumber: e.target.value }))}
                  placeholder="Số tài khoản ngân hàng"
                  className="w-full px-3 py-2 rounded-xl border border-theme-border bg-theme-bg text-xs text-on-surface focus:outline-none focus:border-theme-primary"
                />
                <input
                  type="text"
                  value={cancelOrderModal.accountHolderName || ''}
                  onChange={(e) => setCancelOrderModal((prev) => ({ ...prev, accountHolderName: e.target.value }))}
                  placeholder="Tên chủ tài khoản (Viết hoa không dấu)"
                  className="w-full px-3 py-2 rounded-xl border border-theme-border bg-theme-bg text-xs text-on-surface focus:outline-none focus:border-theme-primary"
                />
              </div>
            )}

            <div className="pt-2 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={isSubmittingCancel}
                onClick={() => setCancelOrderModal({ open: false, reason: '' })}
                className="px-4 py-2.5 rounded-xl border border-theme-border text-on-surface font-semibold text-xs hover:bg-theme-surface-subtle transition-all cursor-pointer"
              >
                Giữ Lại
              </button>
              <button
                type="button"
                disabled={isSubmittingCancel}
                onClick={handleCancelMasterOrder}
                className="px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-xs transition-all shadow-xs cursor-pointer inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                {isSubmittingCancel ? 'Đang xử lý...' : 'Xác Nhận Hủy Toàn Bộ'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Dispute / Complaint Modal (Task 62 / POL-12) */}
      {disputeModal.open && (
        <DisputeModal
          isOpen={disputeModal.open}
          onClose={() => setDisputeModal({ open: false, subOrder: null })}
          orderId={order.id}
          orderCode={order.code}
          subOrderId={disputeModal.subOrder?.id || null}
          storeName={
            disputeModal.subOrder?.storeName ||
            disputeModal.subOrder?.business?.displayName ||
            order.sellerOrders?.[0]?.storeName ||
            'Gian Hàng'
          }
          onSuccess={(disputeResult) => {
            showToast(
              {
                title: 'Gửi khiếu nại thành công!',
                message: `Hồ sơ khiếu nại #${disputeResult.id.slice(0, 8)} đã được chuyển đến Ban trọng tài Sàn Huki. Tiền ký quỹ đã được tạm khóa để bảo vệ quyền lợi của bạn.`,
              },
              'success',
            );
            fetchOrderDetail();
          }}
        />
      )}

      {/* Return Request Modal (Flow Đổi Trả V1) */}
      {returnModal.open && returnModal.item && (
        <ReturnRequestModal
          isOpen={returnModal.open}
          onClose={() => setReturnModal({ open: false, item: null, storeName: '' })}
          orderId={order.id}
          orderCode={order.code}
          orderItem={{
            id: returnModal.item.id,
            title: returnModal.item.bookTitle || returnModal.item.title || 'Sách',
            price: Number(returnModal.item.unitPrice || returnModal.item.price || 0),
            quantity: Number(returnModal.item.quantity || 1),
            netAmount: returnModal.item.netAmount == null
              ? undefined
              : Number(returnModal.item.netAmount),
            coverUrl: returnModal.item.bookCoverUrl || returnModal.item.coverUrl,
            physicalAmount: returnModal.item.physicalAmount == null
              ? undefined
              : Number(returnModal.item.physicalAmount),
            digitalAmount: returnModal.item.digitalAmount == null
              ? undefined
              : Number(returnModal.item.digitalAmount),
            format:
              returnModal.format ||
              (returnModal.item.format === 'BOTH'
                ? 'BOTH'
                : returnModal.item.format === 'DIGITAL' || returnModal.subOrderId?.includes('_ebook')
                  ? 'DIGITAL'
                  : 'PHYSICAL'),
          }}
          existingScopes={returnModal.existingScopes || []}
          physicalReturnAvailable={returnModal.physicalReturnAvailable}
          digitalReturnAvailable={returnModal.digitalReturnAvailable}
          storeName={returnModal.storeName}
          onSuccess={() => {
            fetchOrderDetail();
          }}
        />
      )}

      {/* Cross-role Dispatch Modal (Buyer -> Seller) */}
      {showDispatchModal && (
        <QuickDispatchNotificationModal
          isOpen={showDispatchModal}
          onClose={() => setShowDispatchModal(false)}
          senderRole="USER"
          targetRole="SELLER"
          targetId={primarySellerOrder?.ownerUserId || primarySellerOrder?.storeId || primarySellerOrder?.businessId || 'seller_channel'}
          targetName={primarySellerOrder?.storeName || 'Nhà Sách / Người Bán'}
          orderCode={order.code}
          orderId={order.id}
          orderStatus={order.status}
          onSuccess={() => {
            fetchOrderDetail(true);
          }}
        />
      )}
    </div>
  );
}

