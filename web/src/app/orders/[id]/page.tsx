"use client";

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { orderApi } from '@/ui/api/orderApi';
import { useAuth } from '@/ui/context/AuthContext';
import { useToast } from '@/ui/context/ToastContext';
import { POPULAR_BANKS } from '@/ui/components/order/ReturnRequestModal';
import OrderPackageOverview from '@/ui/components/order/OrderPackageOverview';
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
  const [isLoading, setIsLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [showCodQrModal, setShowCodQrModal] = useState(false);
  const [showPayOsModal, setShowPayOsModal] = useState(false);
  const [payOsData, setPayOsData] = useState<any>(null);
  const [cancelOrderModal, setCancelOrderModal] = useState<{ open: boolean; reason: string; bankName?: string; accountNumber?: string; accountHolderName?: string }>({ open: false, reason: '', bankName: '', accountNumber: '', accountHolderName: '' });
  const [showDispatchModal, setShowDispatchModal] = useState(false);
  const [isSubmittingCancel, setIsSubmittingCancel] = useState(false);
  const [isOrderReviewed, setIsOrderReviewed] = useState(false);

  useEffect(() => {
    if (!cancelOrderModal.open) return;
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
  }, [cancelOrderModal.open]);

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
      const [detailRes, trackRes] = await Promise.all([
        orderApi.getBuyerOrderDetail(id),
        orderApi.getOrderTracking(id).catch(() => ({ success: false, data: null })),
      ]);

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

  // Loading Skeleton State
  if (isLoading || (isAuthLoading && !order)) {
    return (
      <div className="w-full min-h-screen flex flex-col font-sans text-on-surface bg-theme-bg py-6 md:py-8">
        <div className="max-w-screen-2xl w-full mx-auto px-4 sm:px-6 lg:px-8 animate-pulse space-y-6">
          <div className="h-4 bg-theme-surface-subtle rounded w-48 mb-6"></div>
          <div className="h-28 bg-theme-surface rounded-3xl border border-theme-border p-6"></div>
          <div className="h-32 bg-theme-surface rounded-3xl border border-theme-border p-6"></div>
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="h-96 rounded-3xl border border-theme-border bg-theme-surface lg:col-span-8 xl:col-span-9"></div>
            <div className="h-96 rounded-3xl border border-theme-border bg-theme-surface lg:col-span-4 xl:col-span-3"></div>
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
  const isDelivered = order.sellerOrders?.some((sellerOrder: any) =>
    sellerOrder.status === 'DELIVERED' || sellerOrder.status === 'COMPLETED',
  ) || false;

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

  return (
    <div className="w-full min-h-screen flex flex-col font-sans text-on-surface bg-theme-bg py-6 md:py-8">
      <div className="max-w-screen-2xl w-full mx-auto px-4 sm:px-6 lg:px-8">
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

        </section>

        {/* MAIN 2-COLUMN LAYOUT */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* LEFT COLUMN: ORDER ITEMS & PACKAGE DETAILS */}
          <div className="space-y-4 lg:col-span-8 xl:col-span-9">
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

            {order.sellerOrders?.map((so: any, sIdx: number) => (
              <OrderPackageOverview
                key={so.id}
                orderId={order.id}
                sellerOrder={so}
                index={sIdx}
              />
            ))}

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
          <div className="space-y-6 lg:col-span-4 xl:col-span-3">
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

