'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { orderApi, BuyerOrder } from '@/ui/api/orderApi';
import { paymentApi, PaymentView } from '@/ui/api/paymentApi';
import { useToast } from '@/ui/context/ToastContext';
import { useAuth } from '@/ui/context/AuthContext';
import { realtimeSyncBus } from '@/ui/services/realtimeSyncBus';
import CountdownConfirmModal from '@/ui/components/common/CountdownConfirmModal';

const VIETQR_BANK_NAMES: Record<string, string> = {
  '970416': 'Ngân Hàng ACB',
  '970422': 'Ngân Hàng MB Bank',
  '970436': 'Ngân Hàng Vietcombank',
  '970418': 'Ngân Hàng BIDV',
  '970415': 'Ngân Hàng VietinBank',
  '970407': 'Ngân Hàng Techcombank',
  '970423': 'Ngân Hàng TPBank',
  '970432': 'Ngân Hàng VPBank',
  '970405': 'Ngân Hàng Agribank',
  '970403': 'Ngân Hàng Sacombank',
  '970441': 'Ngân Hàng VIB',
  '970448': 'Ngân Hàng OCB',
  '970437': 'Ngân Hàng HDBank',
  '970426': 'Ngân Hàng MSB',
  '970454': 'Ngân Hàng BVBank',
};

function resolvePayOSBankName(bin?: string): string {
  if (bin && VIETQR_BANK_NAMES[bin]) return VIETQR_BANK_NAMES[bin];
  return bin ? `Ngân Hàng (BIN ${bin})` : 'Cổng Thanh Toán PayOS (VietQR)';
}

export default function PayOSPaymentPage() {
  const params = useParams();
  const router = useRouter();
  const { showToast } = useToast();
  const { user } = useAuth();
  const orderId = params?.orderId as string;

  const [order, setOrder] = useState<BuyerOrder | null>(null);
  const [paymentData, setPaymentData] = useState<any>(null);
  const [paymentInitError, setPaymentInitError] = useState<string | null>(null);
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const [isLoadingOrder, setIsLoadingOrder] = useState(true);
  const [isSimulating, setIsSimulating] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [timeLeftSeconds, setTimeLeftSeconds] = useState(15 * 60);

  // 1. Fetch order details & initiate PayOS payment link
  const loadOrderAndPayment = useCallback(async () => {
    if (!orderId) return;
    setIsLoadingOrder(true);
    setPaymentInitError(null);
    try {
      const orderRes = await orderApi.getBuyerOrderDetail(orderId);
      if (orderRes.success && orderRes.data) {
        const orderData = orderRes.data;
        setOrder(orderData);

        // If already cancelled, do NOT allow payment or render QR
        if (orderData.status === 'CANCELLED' || orderData.paymentStatus === 'CANCELLED') {
          showToast(
            (orderData as any).cancelReason || 'Đơn hàng này đã bị hủy, không thể thanh toán.',
            'error'
          );
          return;
        }

        // If already paid or completed, redirect to success page
        if (
          orderData.paymentStatus === 'SUCCEEDED' ||
          orderData.paymentStatus === 'PAID' ||
          orderData.status === 'PROCESSING' ||
          orderData.status === 'CONFIRMED'
        ) {
          router.replace(`/order-success?orderId=${orderData.id}&code=${orderData.code}&paymentMethod=ONLINE_PAYMENT`);
          return;
        }

        // Initiate / retrieve PayOS payment link
        try {
          const origin = typeof window !== 'undefined' ? window.location.origin : '';
          const initRes = await paymentApi.initiatePayment(orderId, {
            returnUrl: `${origin}/order-success?orderId=${orderData.id}&code=${orderData.code}&paymentMethod=ONLINE_PAYMENT`,
            cancelUrl: `${origin}/checkout/payment/${orderId}`,
          });

          if (initRes.success && initRes.data) {
            setPaymentData(initRes.data);
          } else {
            const errCode = (initRes as any)?.error?.code;
            const errMsg = (initRes as any)?.error?.message;
            if (errCode === 'BOOK_SUSPENDED' || errCode === 'ORDER_CANNOT_CANCEL') {
              const refreshed = await orderApi.getBuyerOrderDetail(orderId).catch(() => null);
              if (refreshed?.success && refreshed.data) setOrder(refreshed.data);
              showToast(errMsg || 'Đơn hàng đã tự động hủy do tác phẩm tạm khóa lưu hành.', 'error');
              return;
            }
            // Check status directly
            const statusRes = await paymentApi.getOrderPayment(orderId);
            if (statusRes.success && statusRes.data?.payments?.[0]?.qrCode) {
              setPaymentData(statusRes.data.payments[0]);
            } else {
              setPaymentInitError(errMsg || 'Không thể khởi tạo mã QR PayOS. Vui lòng thử lại.');
            }
          }
        } catch (err: any) {
          console.warn('Could not initiate PayOS payment:', err);
          setPaymentInitError(err?.message || 'Không thể kết nối cổng thanh toán PayOS. Vui lòng thử lại.');
        }
      } else {
        showToast('Không tìm thấy thông tin đơn hàng.', 'error');
        router.push('/orders');
      }
    } catch (err) {
      console.error('Error loading order for payment:', err);
      showToast('Lỗi khi tải thông tin đơn hàng.', 'error');
    } finally {
      setIsLoadingOrder(false);
    }
  }, [orderId, router, showToast]);

  useEffect(() => {
    loadOrderAndPayment();
  }, [loadOrderAndPayment]);

  // 2. Countdown timer (15 minutes)
  useEffect(() => {
    const timer = setInterval(() => {
      setTimeLeftSeconds((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const formatTimer = useMemo(() => {
    const m = Math.floor(timeLeftSeconds / 60);
    const s = timeLeftSeconds % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }, [timeLeftSeconds]);

  // Helper to broadcast inventory commit or release
  const broadcastInventoryStatus = (action: 'COMMITTED' | 'RELEASED') => {
    try {
      const rawSOs = (order as any)?.sellerOrders;
      if (Array.isArray(rawSOs) && rawSOs.length > 0) {
        rawSOs.forEach((so: any) => {
          if (Array.isArray(so.items)) {
            so.items.forEach((it: any) => {
              const fmt = String(it.format || it.bookFormat || '').toUpperCase();
              const isPhysical = fmt === 'PHYSICAL' || fmt === 'BOTH' || fmt === '' || it.format !== 'DIGITAL';
              if (isPhysical && it.bookId) {
                realtimeSyncBus.publish('INVENTORY_UPDATED', {
                  bookId: it.bookId,
                  storeId: so.storeId || so.businessId,
                  action,
                  quantityDelta: Number(it.quantity) || 1,
                  bookTitle: it.bookTitle || it.title,
                  updatedAt: new Date().toISOString(),
                });
              }
            });
          }
        });
      } else if (Array.isArray((order as any)?.items)) {
        (order as any).items.forEach((it: any) => {
          const fmt = String(it.format || it.bookFormat || '').toUpperCase();
          const isPhysical = fmt === 'PHYSICAL' || fmt === 'BOTH' || fmt === '' || it.format !== 'DIGITAL';
          if (isPhysical && (it.bookId || it.id)) {
            realtimeSyncBus.publish('INVENTORY_UPDATED', {
              bookId: it.bookId || it.id,
              action,
              quantityDelta: Number(it.quantity) || 1,
              bookTitle: it.bookTitle || it.title,
              updatedAt: new Date().toISOString(),
            });
          }
        });
      }
    } catch {
      // ignore
    }
  };

  // 3. Navigation Guard & Single Toast Redirect
  const isNavigatingRef = useRef(false);

  const navigateToSuccess = useCallback(
    (targetCode?: string, customToastMsg?: string) => {
      if (isNavigatingRef.current) return;
      isNavigatingRef.current = true;
      const code = targetCode || order?.code || '';
      showToast(customToastMsg || 'Thanh toán thành công! Đang chuyển hướng...', 'success');
      setTimeout(() => {
        window.location.href = `/order-success?orderId=${order?.id || orderId}&code=${encodeURIComponent(code)}&paymentMethod=ONLINE_PAYMENT`;
      }, 350);
    },
    [order?.code, order?.id, orderId, showToast]
  );

  // 4. Realtime listener & Auto-poll status
  useEffect(() => {
    if (!orderId || !order) return;

    // Realtime bus listener (triggers in <50ms without waiting for 4-sec poll)
    const unsubscribe = realtimeSyncBus.subscribe(async (msg) => {
      if (
        msg.type === 'ORDER_PAYMENT_SUCCEEDED' &&
        (msg.payload as any)?.orderId === orderId
      ) {
        navigateToSuccess((msg.payload as any)?.orderCode);
      }
      if (msg.type === 'BOOK_MODERATED' && (msg.payload as any)?.action === 'BLOCK') {
        const blockedBookId = String((msg.payload as any)?.bookId || '');
        const containsBlockedBook =
          blockedBookId &&
          ((order as any)?.sellerOrders?.some((so: any) =>
            so.items?.some((it: any) => String(it.bookId || it.book?.id) === blockedBookId)
          ) ||
            (order as any)?.items?.some((it: any) => String(it.bookId || it.book?.id) === blockedBookId));

        try {
          const refreshed = await orderApi.getBuyerOrderDetail(orderId);
          if (refreshed.success && refreshed.data) {
            if (refreshed.data.status === 'CANCELLED' || refreshed.data.paymentStatus === 'CANCELLED') {
              setOrder(refreshed.data);
              clearInterval(pollInterval);
              showToast(
                (refreshed.data as any).cancelReason ||
                'Đơn hàng đã tự động hủy do tác phẩm vừa bị tạm khóa lưu hành.',
                'error'
              );
              return;
            }
          }
        } catch { }

        if (containsBlockedBook) {
          setOrder((prev: any) =>
            prev
              ? {
                ...prev,
                status: 'CANCELLED',
                paymentStatus: 'CANCELLED',
                cancelReason: 'Tác phẩm trong đơn hàng vừa bị Ban Quản Trị tạm khóa lưu hành.',
              }
              : prev
          );
          clearInterval(pollInterval);
          showToast('Đơn hàng đã tự động hủy do tác phẩm vừa bị tạm khóa lưu hành.', 'error');
        }
      }
    });

    const pollInterval = setInterval(async () => {
      try {
        const res = await paymentApi.getOrderPayment(orderId);
        if (res.success && res.data) {
          if (res.data.paymentStatus === 'CANCELLED') {
            const refreshed = await orderApi.getBuyerOrderDetail(orderId).catch(() => null);
            if (refreshed?.success && refreshed.data) {
              setOrder(refreshed.data);
            } else {
              setOrder((prev: any) => (prev ? { ...prev, status: 'CANCELLED', paymentStatus: 'CANCELLED' } : prev));
            }
            clearInterval(pollInterval);
            return;
          }
          const isPaid =
            res.data.paymentStatus === 'SUCCEEDED' ||
            res.data.paymentStatus === 'PAID' ||
            res.data.payments?.some((p) => p.status === 'SUCCEEDED');
          if (isPaid) {
            clearInterval(pollInterval);
            realtimeSyncBus.publish('ORDER_PAYMENT_SUCCEEDED', {
              orderId: order?.id || orderId,
              orderCode: order?.code || res.data.orderCode || '',
              grandTotal: order?.grandTotal,
              sellerOrders: order?.sellerOrders,
            });
            broadcastInventoryStatus('COMMITTED');
            navigateToSuccess(order?.code || res.data?.orderCode);
          }
        }
      } catch {
        // ignore polling errors
      }
    }, 4000);

    return () => {
      unsubscribe();
      clearInterval(pollInterval);
    };
  }, [orderId, order, navigateToSuccess]);

  // 5. Copy to clipboard helper
  const handleCopy = (text: string, fieldName: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(text);
      setCopiedField(fieldName);
      showToast(`Đã sao chép ${fieldName}`, 'success');
      setTimeout(() => setCopiedField(null), 2000);
    }
  };

  // 6. Action 1: Simulate Payment Success (Fast flow & Escrow test)
  const handleSimulateSuccess = async () => {
    if (!orderId) return;
    setIsSimulating(true);
    try {
      const res = await paymentApi.simulateSuccess(orderId);
      if (res.success) {
        const targetCode = order?.code || (res.data as any)?.orderCode || '';
        realtimeSyncBus.publish('ORDER_PAYMENT_SUCCEEDED', {
          orderId,
          orderCode: targetCode,
          grandTotal: order?.grandTotal,
          sellerOrders: order?.sellerOrders,
        });
        broadcastInventoryStatus('COMMITTED');
        navigateToSuccess(targetCode, 'Xác nhận thanh toán thành công! Dòng tiền đã được ghi nhận.');
      } else {
        showToast(res.error?.message || 'Không thể mô phỏng thanh toán.', 'error');
        setIsSimulating(false);
      }
    } catch (err: any) {
      console.error('Error simulating payment:', err);
      showToast(err?.message || 'Lỗi khi mô phỏng thanh toán.', 'error');
      setIsSimulating(false);
    }
  };

  // 6. Action 2: Cancel Payment & Cancel Order cleanly (Prevents clutter on Seller dashboard)
  const handleCancelPayment = () => {
    if (!orderId || !order) return;
    setShowCancelConfirm(true);
  };

  const executeCancelPayment = async () => {
    if (!orderId || !order) return;
    setShowCancelConfirm(false);

    setIsCancelling(true);
    try {
      const res = await orderApi.cancelBuyerOrder(orderId, {
        reason: 'Khách hàng hủy thanh toán trực tuyến PayOS',
      });
      if (res.success) {
        realtimeSyncBus.publish('ORDER_CANCELLED', {
          orderId: order.id,
          orderCode: order.code,
        });
        broadcastInventoryStatus('RELEASED');
        showToast('Đã hủy giao dịch và giải phóng tồn kho thành công.', 'info');
        router.replace('/cart');
      } else {
        showToast(res.error?.message || 'Không thể hủy đơn hàng.', 'error');
        setIsCancelling(false);
      }
    } catch (err: any) {
      console.error('Error cancelling order:', err);
      showToast(err?.message || 'Lỗi khi hủy đơn hàng.', 'error');
      setIsCancelling(false);
    }
  };

  if (isLoadingOrder) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-4">
        <div className="w-12 h-12 border-4 border-emerald-600 border-t-transparent rounded-full animate-spin mb-4" />
        <p className="text-slate-600 font-medium text-sm">Đang tải cổng thanh toán PayOS...</p>
      </div>
    );
  }

  if (!order) {
    return null;
  }

  if (order.status === 'CANCELLED' || order.paymentStatus === 'CANCELLED') {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white rounded-3xl border border-rose-200 shadow-xl p-6 sm:p-8 text-center space-y-4">
          <div className="w-16 h-16 rounded-2xl bg-rose-50 text-rose-600 border border-rose-200 flex items-center justify-center mx-auto">
            <span className="material-symbols-outlined text-4xl">cancel</span>
          </div>
          <h1 className="text-lg font-black text-slate-900">Đơn Hàng Đã Bị Hủy — Giao Dịch Đã Đóng</h1>
          <p className="text-xs text-rose-800 bg-rose-50 border border-rose-100 rounded-xl p-3 leading-relaxed">
            {(order as any).cancelReason ||
              'Đơn hàng đã tự động hủy do tác phẩm trong đơn bị Ban Quản Trị tạm khóa lưu hành hoặc giao dịch đã hết hạn.'}
          </p>
          <p className="text-xs text-slate-500">
            Mã QR thanh toán đã bị vô hiệu hóa để bảo vệ quyền lợi người mua. Vui lòng không chuyển khoản cho đơn hàng này.
          </p>
          <div className="flex items-center justify-center gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => router.push(`/orders/${order.id}`)}
              className="px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer transition-colors"
            >
              Xem chi tiết đơn hủy
            </button>
            <button
              type="button"
              onClick={() => router.push('/cart')}
              className="px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer transition-colors"
            >
              Quay lại giỏ hàng
            </button>
          </div>
        </div>
      </div>
    );
  }

  const grandTotal = Number(order.grandTotal) || 0;
  const transferContent = paymentData?.description || order.code || `HUKI-${order.id.slice(0, 8).toUpperCase()}`;
  const bankName = resolvePayOSBankName(paymentData?.bin);
  const accountNumber = paymentData?.accountNumber || '';
  const accountHolder = paymentData?.accountName || '';

  // Build VietQR image URL (handles both direct image URL and raw EMVCo VietQR string)
  const rawQr = paymentData?.qrCode;
  const qrCodeUrl =
    rawQr && (rawQr.startsWith('http://') || rawQr.startsWith('https://') || rawQr.startsWith('data:image/'))
      ? rawQr
      : rawQr
        ? `https://api.qrserver.com/v1/create-qr-code/?size=320x320&data=${encodeURIComponent(rawQr)}`
        : null;

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-slate-100/60 pb-16">

      {/* Stepper progress */}
      <div className="max-w-4xl mx-auto px-4 pt-6 pb-4">
        <div className="flex items-center justify-between text-xs font-semibold text-slate-500 mb-2">
          <span className="text-emerald-700 flex items-center gap-1">
            <span className="material-symbols-outlined text-sm">check_circle</span> 1. Đặt hàng
          </span>
          <span className="text-emerald-700 font-bold flex items-center gap-1">
            <span className="w-4 h-4 rounded-full bg-emerald-600 text-white flex items-center justify-center text-[10px]">2</span>
            2. Thanh toán PayOS VietQR
          </span>
          <span className="text-slate-400 flex items-center gap-1">
            <span className="w-4 h-4 rounded-full bg-slate-200 text-slate-500 flex items-center justify-center text-[10px]">3</span>
            3. Hoàn tất
          </span>
        </div>
        <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
          <div className="h-full bg-emerald-600 w-2/3 transition-all duration-300" />
        </div>
      </div>

      {/* Main Content Container */}
      <main className="max-w-5xl mx-auto px-4 sm:px-6">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Column: VietQR Frame & Banking Information (7 cols) */}
          <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200/90 shadow-sm p-6 space-y-6">
            {/* Timer Banner */}
            <div className="bg-amber-50/80 border border-amber-200/80 rounded-xl p-3.5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="material-symbols-outlined text-amber-600 text-xl animate-spin">timelapse</span>
                <div>
                  <p className="text-xs font-bold text-amber-900">Giao dịch hết hạn sau:</p>
                  <p className="text-[11px] text-amber-700">Vui lòng hoàn tất thanh toán trước khi hết giờ</p>
                </div>
              </div>
              <div className="px-3 py-1 rounded-lg bg-white border border-amber-300 font-mono text-base font-bold text-amber-800 shadow-2xs">
                {formatTimer}
              </div>
            </div>

            {/* QR Code Frame */}
            <div className="text-center space-y-3">
              <h2 className="text-base sm:text-lg font-bold text-slate-800">
                Quét mã VietQR bằng bất kỳ App Ngân Hàng hoặc Ví
              </h2>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Hỗ trợ hơn 40+ ứng dụng ngân hàng (Vietcombank, MB Bank, Techcombank, BIDV, MoMo, ZaloPay...)
              </p>

              <div className="relative inline-block p-4 rounded-2xl bg-gradient-to-b from-white to-slate-50 border-2 border-emerald-500/80 shadow-md">
                {qrCodeUrl ? (
                  <div className="w-64 h-64 mx-auto bg-white p-2 rounded-xl flex items-center justify-center border border-slate-200 overflow-hidden">
                    <img
                      src={qrCodeUrl}
                      alt="VietQR PayOS"
                      className="w-full h-full object-contain"
                    />
                  </div>
                ) : (
                  <div className="w-64 h-64 mx-auto bg-rose-50 p-4 rounded-xl flex flex-col items-center justify-center gap-3 border border-rose-200 text-center">
                    <span className="material-symbols-outlined text-3xl text-rose-500">error_outline</span>
                    <p className="text-xs font-medium text-rose-700">
                      {paymentInitError || 'Chưa nhận được mã QR từ PayOS.'}
                    </p>
                    <button
                      type="button"
                      onClick={loadOrderAndPayment}
                      className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer transition-colors"
                    >
                      Tải lại mã QR PayOS
                    </button>
                  </div>
                )}
                <div className="mt-2 text-center">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-emerald-700 bg-emerald-50 px-2.5 py-0.5 rounded-full border border-emerald-200">
                    <span className="w-2 h-2 rounded-full bg-emerald-500 animate-ping" />
                    Cổng đối soát tự động 24/7 PayOS
                  </span>
                </div>
              </div>
            </div>

            {/* Banking Details Box */}
            <div className="bg-slate-50 rounded-xl p-4 border border-slate-200 space-y-3 text-xs">
              <h3 className="font-bold text-slate-800 text-sm flex items-center gap-1.5 pb-2 border-b border-slate-200">
                <span className="material-symbols-outlined text-base text-slate-600">account_balance</span>
                Thông tin tài khoản chuyển khoản
              </h3>

              {/* Ngân hàng */}
              <div className="flex items-center justify-between py-1">
                <span className="text-slate-500">Ngân hàng:</span>
                <span className="font-bold text-slate-800">{bankName}</span>
              </div>

              {/* Chủ tài khoản */}
              <div className="flex items-center justify-between py-1">
                <span className="text-slate-500">Chủ tài khoản:</span>
                <span className="font-bold text-slate-800">{accountHolder || 'Đang chờ PayOS...'}</span>
              </div>

              {/* Số tài khoản */}
              <div className="flex items-center justify-between py-1">
                <span className="text-slate-500">Số tài khoản:</span>
                <div className="flex items-center gap-2">
                  <span className="font-mono font-bold text-slate-900 text-sm">
                    {accountNumber || 'Đang chờ PayOS...'}
                  </span>
                  {accountNumber && (
                    <button
                      type="button"
                      onClick={() => handleCopy(accountNumber, 'Số tài khoản')}
                      className="px-2 py-0.5 rounded bg-white hover:bg-slate-100 border border-slate-300 text-[11px] font-semibold text-slate-700 transition-colors"
                    >
                      {copiedField === 'Số tài khoản' ? 'Đã sao chép' : 'Sao chép'}
                    </button>
                  )}
                </div>
              </div>

              {/* Số tiền */}
              <div className="flex items-center justify-between py-1">
                <span className="text-slate-500">Số tiền:</span>
                <div className="flex items-center gap-2">
                  <span className="font-bold text-[#00875A] text-sm">{grandTotal.toLocaleString('vi-VN')} đ</span>
                  <button
                    type="button"
                    onClick={() => handleCopy(String(grandTotal), 'Số tiền')}
                    className="px-2 py-0.5 rounded bg-white hover:bg-slate-100 border border-slate-300 text-[11px] font-semibold text-slate-700 transition-colors"
                  >
                    {copiedField === 'Số tiền' ? 'Đã sao chép' : 'Sao chép'}
                  </button>
                </div>
              </div>

              {/* Nội dung chuyển khoản */}
              <div className="flex items-center justify-between py-1 bg-amber-50/60 p-2 rounded-lg border border-amber-200/60">
                <span className="text-amber-900 font-medium">Nội dung chuyển khoản (bắt buộc):</span>
                <div className="flex items-center gap-2">
                  <span className="font-mono font-bold text-amber-950 text-sm">{transferContent}</span>
                  <button
                    type="button"
                    onClick={() => handleCopy(transferContent, 'Nội dung chuyển khoản')}
                    className="px-2 py-0.5 rounded bg-white hover:bg-amber-100 border border-amber-300 text-[11px] font-semibold text-amber-900 transition-colors"
                  >
                    {copiedField === 'Nội dung chuyển khoản' ? 'Đã sao chép' : 'Sao chép'}
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Right Column: Order Summary & Action Controls (5 cols) */}
          <div className="lg:col-span-5 space-y-5">
            {/* Order Card */}
            <div className="bg-white rounded-2xl border border-slate-200/90 shadow-sm p-5 space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                <div>
                  <p className="text-[11px] text-slate-400 font-medium uppercase tracking-wider">Mã đơn hàng</p>
                  <p className="font-bold text-slate-900 text-sm">#{order.code}</p>
                </div>
                <div className="text-right">
                  <p className="text-[11px] text-slate-400 font-medium uppercase tracking-wider">Tổng tiền</p>
                  <p className="font-bold text-[#00875A] text-base">{grandTotal.toLocaleString('vi-VN')} đ</p>
                </div>
              </div>

              {/* Order Items Preview */}
              <div className="space-y-2.5 max-h-56 overflow-y-auto custom-scrollbar pr-1">
                {(order.sellerOrders?.flatMap((so) => so.items || []) || order.items || []).map((item, idx) => {
                  const displayTitle = item.bookTitle || item.title || 'Sách HUKI';
                  const coverSrc = item.bookCoverUrl || item.coverUrl || item.coverImage;
                  const unitPrice = Number(item.unitPrice ?? item.price ?? 0);
                  const qty = Number(item.quantity || 1);
                  const lineTotal =
                    item.subtotal !== undefined && item.subtotal !== null
                      ? Number(item.subtotal)
                      : unitPrice * qty;
                  return (
                    <div key={item.id || idx} className="flex items-center gap-3 text-xs py-1.5 border-b border-slate-100 last:border-0">
                      <div className="w-10 h-13 rounded bg-slate-100 border border-slate-200 overflow-hidden shrink-0 flex items-center justify-center text-slate-400">
                        {coverSrc ? (
                          <img src={coverSrc} alt={displayTitle} className="w-full h-full object-cover" />
                        ) : (
                          <span className="material-symbols-outlined text-sm">menu_book</span>
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="font-semibold text-slate-800 truncate">{displayTitle}</p>
                        <p className="text-[11px] text-slate-500">
                          {item.format === 'DIGITAL'
                            ? 'Ebook'
                            : item.format === 'BOTH'
                              ? 'Combo (Giấy + Ebook)'
                              : 'Sách In'} • SL: {qty}
                        </p>
                      </div>
                      <span className="font-medium text-slate-700 shrink-0">
                        {lineTotal.toLocaleString('vi-VN')} đ
                      </span>
                    </div>
                  );
                })}
              </div>

              {/* Cost summary */}
              <div className="pt-2 border-t border-slate-100 space-y-1.5 text-xs text-slate-600">
                <div className="flex justify-between">
                  <span>Tiền hàng:</span>
                  <span>{Number(order.itemSubtotal || 0).toLocaleString('vi-VN')} đ</span>
                </div>
                <div className="flex justify-between">
                  <span>Phí vận chuyển:</span>
                  <span>{Number(order.shippingTotal ?? order.shippingFee ?? 0).toLocaleString('vi-VN')} đ</span>
                </div>
                {Number(order.discountTotal ?? order.discountAmount ?? 0) > 0 && (
                  <div className="flex justify-between text-emerald-600">
                    <span>Giảm giá:</span>
                    <span>-{Number(order.discountTotal ?? order.discountAmount ?? 0).toLocaleString('vi-VN')} đ</span>
                  </div>
                )}
                <div className="flex justify-between pt-2 border-t border-slate-200 text-sm font-bold text-slate-900">
                  <span>Thực thanh toán:</span>
                  <span className="text-[#00875A]">{grandTotal.toLocaleString('vi-VN')} đ</span>
                </div>
              </div>
            </div>

            {/* ACTION BUTTONS (Mô Phỏng & Hủy) */}
            <div className="bg-white rounded-2xl border border-slate-200/90 shadow-sm p-5 space-y-3">
              <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                <span className="material-symbols-outlined text-base text-emerald-600">tune</span>
                Thao tác kiểm thử & dòng tiền
              </h4>

              {/* Nút 1: Xác Nhận Đã Thanh Toán Thành Công (Test Nhanh Dòng Tiền) */}
              <button
                type="button"
                onClick={handleSimulateSuccess}
                disabled={isSimulating || isCancelling}
                className="w-full py-3.5 px-4 rounded-xl bg-[#00875A] hover:bg-[#00704a] text-white font-bold text-xs sm:text-sm shadow-md hover:shadow-lg transition-all flex items-center justify-center gap-2 cursor-pointer active:scale-[0.98] disabled:opacity-50"
              >
                {isSimulating ? (
                  <>
                    <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                    <span>Đang cập nhật dòng tiền PayOS...</span>
                  </>
                ) : (
                  <>
                    <span className="material-symbols-outlined text-lg">check_circle</span>
                    <span>Xác Nhận Thanh Toán Thành Công</span>
                  </>
                )}
              </button>
              <p className="text-[11px] text-slate-500 text-center">
                Bấm nút trên để mô phỏng webhook PayOS: tiền chuyển vào Escrow gian hàng và đơn hàng sang trạng thái tiếp nhận.
              </p>

              {/* Nút 2: Hủy Thanh Toán (Xóa/Hủy Đơn, Không Rác Seller) */}
              <button
                type="button"
                onClick={handleCancelPayment}
                disabled={isSimulating || isCancelling}
                className="w-full py-2.5 px-4 rounded-xl border border-rose-300 text-rose-700 hover:bg-rose-50 font-semibold text-xs transition-all flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 mt-2"
              >
                {isCancelling ? (
                  <>
                    <span className="w-3.5 h-3.5 border-2 border-rose-600 border-t-transparent rounded-full animate-spin" />
                    <span>Đang hủy giao dịch...</span>
                  </>
                ) : (
                  <>
                    <span className="material-symbols-outlined text-base">close</span>
                    <span>Hủy Thanh Toán & Bỏ Đơn Hàng</span>
                  </>
                )}
              </button>

              {/* Nút 3: Mở Link PayOS Trực Tiếp (nếu có checkoutUrl) */}
              {paymentData?.checkoutUrl && (
                <a
                  href={paymentData.checkoutUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full py-2 px-3 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-600 text-[11px] font-medium flex items-center justify-center gap-1 transition-colors"
                >
                  <span>Mở Trang Cổng PayOS Chính Thức</span>
                  <span className="material-symbols-outlined text-xs">open_in_new</span>
                </a>
              )}
            </div>
          </div>
        </div>
      </main>
      <CountdownConfirmModal
        isOpen={showCancelConfirm}
        title="Xác nhận hủy thanh toán & đơn hàng"
        description="Bạn có chắc chắn muốn hủy thanh toán và hủy đơn hàng này không? Đơn hàng sẽ được hủy để giải phóng sản phẩm trong kho."
        countdownSeconds={5}
        confirmLabel="Xác nhận hủy đơn"
        loading={isCancelling}
        onCancel={() => setShowCancelConfirm(false)}
        onConfirm={executeCancelPayment}
      />
    </div>
  );
}
