"use client";

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import Link from 'next/link';
import { useAuth } from '@/ui/context/AuthContext';
import { useToast } from '@/ui/context/ToastContext';
import {
  walletApi,
  payoutApi,
  type WalletData,
  type SellerEscrowItem,
  type WalletTransactionItem,
  type PayoutRequestItem,
  type WalletSecurityStatus,
} from '@/ui/api/walletApi';
import { businessApi } from '@/ui/api/businessApi';
import WithdrawalPinModal, { type BankInfo } from '@/ui/components/seller/WithdrawalPinModal';
import UpdateBankModal from '@/ui/components/seller/UpdateBankModal';
import UpdatePinModal from '@/ui/components/seller/UpdatePinModal';
import { SellerPagination } from '@/ui/components/seller/SellerUI';
import { SellerPayoutGroupedTable } from '@/ui/components/seller/SellerPayoutGroupedTable';
import { featureFlagsService } from '@/ui/services/featureFlagsService';
import { realtimeSyncBus } from '@/ui/services/realtimeSyncBus';
import { calculateSellerFinancials, formatVND, ESCROW_CONFIG } from '@/ui/utils/sellerFinanceEngine';
import {
  getWalletTransactionMeta,
  formatWalletTransactionDescription,
} from '@/ui/utils/walletTransactionFormat';

function formatVietnamDateTime(dateStr?: string | null): string {
  if (!dateStr) return 'N/A';
  try {
    const date = new Date(dateStr);
    if (isNaN(date.getTime())) return dateStr;

    const formatter = new Intl.DateTimeFormat('vi-VN', {
      timeZone: 'Asia/Ho_Chi_Minh',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });

    const parts = formatter.formatToParts(date);
    const getPart = (type: string) => parts.find((p) => p.type === type)?.value || '';

    const day = getPart('day');
    const month = getPart('month');
    const year = getPart('year');
    const hour = getPart('hour');
    const minute = getPart('minute');

    return `${day}/${month}/${year} ${hour}:${minute}`;
  } catch {
    return dateStr;
  }
}

export default function SellerFinancePage() {
  const { user, activeBusinessId, isLoading: isAuthLoading } = useAuth();
  const { showToast } = useToast();
  const [businessDetail, setBusinessDetail] = useState<any>(null);
  const storeId = businessDetail?.stores?.[0]?.id || (user?.business as any)?.stores?.[0]?.id || (user as any)?.storeId || user?.business?.id || activeBusinessId || null;

  const fetchBiz = useCallback(async () => {
    try {
      const res = await businessApi.getMyBusiness();
      if (res.success && res.data) {
        const b = (res.data as any)?.data || res.data;
        setBusinessDetail(b);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    fetchBiz();
  }, [fetchBiz]);

  // Bank Info KYC
  const bankInfo: BankInfo = useMemo(() => {
    const b = businessDetail || (user?.business as any);
    return {
      bankName: b?.bankName || 'Ngân hàng TMCP Ngoại Thương Việt Nam (Vietcombank)',
      accountNumber: b?.bankAccountNumber || 'Chưa thiết lập STK',
      accountHolder: b?.bankAccountHolderName || b?.bankAccountHolder || b?.ownerName || b?.name || user?.fullName || 'CHỦ TÀI KHOẢN',
      businessName: b?.name || 'Gian hàng',
    };
  }, [businessDetail, user]);

  const modalBankInfo = useMemo(() => ({
    bankName: bankInfo.bankName,
    accountNumber: bankInfo.accountNumber,
    accountHolder: bankInfo.accountHolder,
    bankBranch: businessDetail?.bankBranch || '',
  }), [bankInfo, businessDetail?.bankBranch]);

  // States
  const [wallet, setWallet] = useState<WalletData | null>(null);
  const [escrowItems, setEscrowItems] = useState<SellerEscrowItem[]>([]);
  const [recentTransactions, setRecentTransactions] = useState<WalletTransactionItem[]>([]);
  const [isWalletLoading, setIsWalletLoading] = useState(true);
  const [walletError, setWalletError] = useState<string | null>(null);

  // Modals State
  const [isWithdrawalModalOpen, setIsWithdrawalModalOpen] = useState(false);
  const [isBankModalOpen, setIsBankModalOpen] = useState(false);
  const [isPinModalOpen, setIsPinModalOpen] = useState(false);
  const [isForgotPinModalOpen, setIsForgotPinModalOpen] = useState(false);
  const [forgotStep, setForgotStep] = useState<1 | 2>(1);
  const [forgotChallengeId, setForgotChallengeId] = useState('');
  const [forgotMaskedEmail, setForgotMaskedEmail] = useState('');
  const [forgotOtp, setForgotOtp] = useState('');
  const [forgotNewPin, setForgotNewPin] = useState('');
  const [forgotConfirmPin, setForgotConfirmPin] = useState('');
  const [forgotError, setForgotError] = useState('');
  const [isForgotSubmitting, setIsForgotSubmitting] = useState(false);

  // PIN & Security Status (90 days rotation)
  const [securityStatus, setSecurityStatus] = useState<WalletSecurityStatus | null>(null);

  // Tab State: 2 Tab Tinh Gọn (Ví & Rút tiền — không trùng bảng đơn hàng ở /seller/reports)
  const [activeTab, setActiveTab] = useState<'TRANSACTIONS' | 'PAYOUTS'>('TRANSACTIONS');

  // Payout Requests History State & Pagination
  const [payoutRequests, setPayoutRequests] = useState<PayoutRequestItem[]>([]);
  const [isPayoutsLoading, setIsPayoutsLoading] = useState(true);
  const [payoutPage, setPayoutPage] = useState(1);
  const [payoutTotalPages, setPayoutTotalPages] = useState(1);
  const [payoutTotalItems, setPayoutTotalItems] = useState(0);

  // Transactions Pagination State
  const [txPage, setTxPage] = useState(1);
  const txPageSize = 12;
  const txTotalPages = Math.max(1, Math.ceil(recentTransactions.length / txPageSize));
  const paginatedTransactions = useMemo(() => {
    const start = (txPage - 1) * txPageSize;
    return recentTransactions.slice(start, start + txPageSize);
  }, [recentTransactions, txPage]);

  // Realtime balance pulse indicator
  const [hasBalancePulse, setHasBalancePulse] = useState(false);
  const prevBalanceRef = useRef<number | null>(null);

  // RT-04 Realtime Feature Flag check for WITHDRAWALS
  const [featureVersion, setFeatureVersion] = useState(0);

  useEffect(() => {
    const unsub = realtimeSyncBus.subscribe((msg) => {
      if (msg.type === 'FEATURE_FLAGS_UPDATED') {
        setFeatureVersion((v) => v + 1);
      }
    });
    return () => unsub();
  }, []);

  const withdrawalCheck = useMemo(() => {
    return featureFlagsService.isFeatureAccessible('WITHDRAWALS', storeId || undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeId, featureVersion]);

  // Fetch Wallet Data (supports silent background updates)
  const fetchWallet = useCallback(async (isSilent = false) => {
    if (!storeId) {
      if (!isAuthLoading) setIsWalletLoading(false);
      return;
    }
    if (!isSilent) setIsWalletLoading(true);
    setWalletError(null);
    try {
      const res = await walletApi.getStoreWallet(storeId);
      if (res.success && res.data) {
        setWallet(res.data);
        const avail = Number(res.data.availableBalance) || 0;
        if (prevBalanceRef.current !== null && prevBalanceRef.current !== avail) {
          setHasBalancePulse(true);
          setTimeout(() => setHasBalancePulse(false), 2000);
        }
        prevBalanceRef.current = avail;
      } else {
        if (!isSilent) setWalletError(res.error?.message || 'Không thể tải thông tin số dư ví.');
      }
    } catch (err: any) {
      if (!isSilent) setWalletError(err?.message || 'Lỗi kết nối máy chủ khi tải ví.');
    } finally {
      if (!isSilent) setIsWalletLoading(false);
    }
  }, [storeId, isAuthLoading]);

  // Fetch Escrow Items Summary
  const fetchEscrowItems = useCallback(async () => {
    if (isAuthLoading) return;
    try {
      const res = await walletApi.getSellerEscrowItems();
      if (res.success && Array.isArray(res.data)) {
        setEscrowItems(res.data);
      }
    } catch (err) {
      console.warn('Lỗi tải dữ liệu tiền treo:', err);
    }
  }, [isAuthLoading]);

  // Fetch Recent Transactions
  const fetchRecentTransactions = useCallback(async () => {
    if (!storeId) return;
    try {
      const res = await walletApi.getStoreWalletTransactions(storeId, { page: 1, limit: 100 });
      if (res.success && res.data?.items) {
        setRecentTransactions(res.data.items);
      }
    } catch (err) {
      console.warn('Lỗi tải giao dịch gần đây:', err);
    }
  }, [storeId]);

  // Fetch Payout Requests History
  const fetchPayoutRequests = useCallback(async (pageNum = 1, isSilent = false) => {
    if (!storeId) {
      if (!isAuthLoading) setIsPayoutsLoading(false);
      return;
    }
    if (!isSilent) setIsPayoutsLoading(true);
    try {
      const res = await payoutApi.getStorePayoutRequests(storeId, { page: pageNum, limit: 10 });
      if (res.success && res.data) {
        setPayoutRequests(res.data.items || []);
        setPayoutPage(res.data.page || pageNum);
        setPayoutTotalItems(res.data.total || 0);
        setPayoutTotalPages(Math.max(1, Math.ceil((res.data.total || 0) / (res.data.limit || 10))));
      }
    } catch (err) {
      console.warn('Lỗi tải lịch sử yêu cầu rút tiền:', err);
    } finally {
      if (!isSilent) setIsPayoutsLoading(false);
    }
  }, [storeId, isAuthLoading]);

  // Fetch Security PIN Status (90 days rotation check)
  const fetchSecurityStatus = useCallback(async () => {
    if (!storeId) return;
    try {
      const res = await walletApi.getSecurityStatus(storeId);
      if (res.success && res.data) {
        setSecurityStatus(res.data);
      }
    } catch (err) {
      console.warn('Lỗi tải trạng thái bảo mật PIN:', err);
    }
  }, [storeId]);

  const handleRefreshAll = useCallback(async () => {
    if (!storeId && isAuthLoading) return;
    await Promise.all([
      fetchWallet(),
      fetchEscrowItems(),
      fetchRecentTransactions(),
      fetchPayoutRequests(1),
      fetchSecurityStatus(),
      fetchBiz(),
    ]);
  }, [storeId, isAuthLoading, fetchWallet, fetchEscrowItems, fetchRecentTransactions, fetchPayoutRequests, fetchSecurityStatus, fetchBiz]);

  useEffect(() => {
    handleRefreshAll();
  }, [handleRefreshAll]);

  // Gentle Fallback Polling (30s heartbeat with visibility guard) & RealtimeSyncBus
  useEffect(() => {
    if (!storeId) return;

    const pollTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      fetchWallet(true);
      fetchEscrowItems();
      fetchPayoutRequests(payoutPage, true);
    }, 30000);

    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        fetchWallet(true);
        fetchEscrowItems();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    const unsubscribe = realtimeSyncBus.subscribe((msg) => {
      const payload = msg.payload as any;
      const isCurrentStore = !payload?.storeId || payload.storeId === storeId;

      if ((msg.type === 'ORDER_CREATED' || msg.type === 'ORDER_PAYMENT_SUCCEEDED') && isCurrentStore) {
        fetchWallet(true);
        fetchEscrowItems();
        fetchRecentTransactions();
        showToast?.('Khách vừa thanh toán đơn hàng VietQR/PayOS mới! Tiền đã nổ vào mục Tiền Ký Quỹ Đang Giữ.', 'success');
      } else if (msg.type === 'PAYOUT_REQUESTED' && isCurrentStore) {
        fetchWallet(true);
        fetchPayoutRequests(1, true);
      } else if (msg.type === 'PAYOUT_APPROVED' && isCurrentStore) {
        fetchWallet(true);
        fetchPayoutRequests(payoutPage, true);
        showToast?.('Lệnh rút tiền của bạn đã được Kế Toán Sàn phê duyệt!', 'success');
      } else if (msg.type === 'PAYOUT_REJECTED' && isCurrentStore) {
        fetchWallet(true);
        fetchPayoutRequests(payoutPage, true);
        const reason = payload?.reason ? `: ${payload.reason}` : '';
        showToast?.(`Lệnh rút tiền bị từ chối${reason}. Tiền đã được hoàn lại số dư khả dụng!`, 'error');
      } else if (msg.type === 'PAYOUT_DISBURSED' && isCurrentStore) {
        fetchWallet(true);
        fetchPayoutRequests(payoutPage, true);
        showToast?.('Tiền rút đã được ngân hàng giải ngân thành công về STK của bạn!', 'success');
      } else if ((msg.type === 'WALLET_BALANCE_UPDATED' || msg.type === 'ESCROW_RELEASED') && isCurrentStore) {
        fetchWallet(true);
        fetchEscrowItems();
        fetchRecentTransactions();
        showToast?.('Số dư ví vừa được giải phóng tiền hàng thành công vào Số Dư Khả Dụng!', 'success');
      } else if (msg.type === 'BUSINESS_STATUS_UPDATED') {
        fetchBiz();
      }
    });

    return () => {
      clearInterval(pollTimer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      unsubscribe();
    };
  }, [storeId, payoutPage, fetchWallet, fetchEscrowItems, fetchPayoutRequests, fetchRecentTransactions, fetchBiz, showToast]);

  // Xử lý tự động giải ngân khi bộ đếm 2 phút đổi trả kết thúc
  const handleAutoReleaseItem = useCallback((item: SellerEscrowItem) => {
    realtimeSyncBus.publish('ESCROW_RELEASED', {
      storeId,
      amount: item.sellerNet,
      orderId: item.orderId,
      orderCode: item.orderCode,
    });

    setEscrowItems((prev) =>
      prev.map((it) => (it.id === item.id ? { ...it, escrowStatus: 'RELEASED' } : it))
    );

    showToast?.(
      `Đơn #${item.orderCode} đã hoàn tất ${ESCROW_CONFIG.DURATION_LABEL} đổi trả! +${formatVND(item.sellerNet)} đã chuyển sang Số Dư Khả Dụng!`,
      'success'
    );

    fetchWallet(true);
  }, [storeId, fetchWallet, showToast]);

  // TÍNH TOÁN DÒNG TIỀN THEO SINGLE SOURCE OF TRUTH (ENGINE CHUẨN SHOPEE)
  const metrics = useMemo(() => {
    return calculateSellerFinancials({
      escrowItems,
      wallet,
      payouts: payoutRequests,
      transactions: recentTransactions,
      platformFeeRate: 0.05,
    });
  }, [escrowItems, wallet, payoutRequests, recentTransactions]);

  return (
    <div className="flex flex-col gap-6 w-full max-w-[1600px] mx-auto font-sans animate-in fade-in duration-200">
      {/* 1. TOP BAR & CONTROLS */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-3 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold font-editorial text-slate-900 dark:text-white tracking-tight flex items-center gap-2.5">
            <span className="w-2.5 h-6 bg-[#00875A] rounded-full inline-block"></span>
            <span>Tài Chính &amp; Ví Số Dư Người Bán</span>
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Chu kỳ dòng tiền minh bạch: Vận chuyển &rarr; Ký quỹ đổi trả ({ESCROW_CONFIG.DURATION_LABEL}) &rarr; Ví khả dụng &rarr; Rút về tài khoản ngân hàng.
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={handleRefreshAll}
            className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition-colors cursor-pointer shadow-2xs"
            title="Tải lại dữ liệu thời gian thực"
          >
            <span className={`material-symbols-outlined text-[18px] ${isWalletLoading ? 'animate-spin text-[#00875A]' : ''}`}>
              refresh
            </span>
          </button>
          <button
            type="button"
            onClick={() => setIsWithdrawalModalOpen(true)}
            disabled={metrics.availableBalance <= 0 || !withdrawalCheck.accessible}
            title={!withdrawalCheck.accessible ? (withdrawalCheck.reason || 'Tính năng rút tiền đang tạm bảo trì') : undefined}
            className={`px-4 py-2.5 rounded-xl text-white text-xs font-bold shadow-2xs transition-all flex items-center justify-center gap-2 ${!withdrawalCheck.accessible
              ? 'bg-amber-600/80 cursor-not-allowed opacity-75'
              : 'bg-[#00875A] hover:bg-[#003B2B] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed'
              }`}
          >
            <span className="material-symbols-outlined text-base">
              {!withdrawalCheck.accessible ? 'construction' : 'payments'}
            </span>
            <span>{!withdrawalCheck.accessible ? 'Rút Tiền (Đang Bảo Trì)' : `Rút ${formatVND(metrics.availableBalance)} Về STK`}</span>
          </button>
        </div>
      </div>

      {!withdrawalCheck.accessible && (
        <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 text-xs sm:text-sm flex items-center gap-2.5">
          <span className="material-symbols-outlined text-amber-600 text-xl shrink-0">construction</span>
          <div className="flex-1">
            <span className="font-bold">Cổng Rút Tiền Đang Tạm Bảo Trì: </span>
            <span>{withdrawalCheck.reason || 'Hệ thống đang tiến hành nâng cấp đối soát ngân hàng theo định kỳ. Quý đối tác vui lòng quay lại sau.'}</span>
          </div>
        </div>
      )}

      {walletError && (
        <div className="p-4 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200 text-xs sm:text-sm flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="material-symbols-outlined text-xl shrink-0">error</span>
            <span>{walletError}</span>
          </div>
          <button
            type="button"
            onClick={() => fetchWallet()}
            className="px-3 py-1 rounded-lg bg-rose-600 text-white text-xs font-bold hover:bg-rose-700 transition-colors"
          >
            Thử Lại
          </button>
        </div>
      )}

      {/* Cảnh báo mã PIN hết hạn (chu kỳ 3 tháng / 90 ngày) */}
      {securityStatus?.isPinExpired && (
        <div className="p-4 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-800 text-rose-900 dark:text-rose-200 flex items-center justify-between gap-4 shadow-xs">
          <div className="flex items-center gap-3">
            <span className="material-symbols-outlined text-rose-600 text-2xl shrink-0 animate-bounce">
              security_update_warning
            </span>
            <div className="text-xs sm:text-sm space-y-0.5">
              <p className="font-bold text-rose-950 dark:text-rose-100">
                Mã PIN bảo mật cấp 2 đã quá hạn 3 tháng (90 ngày)
              </p>
              <p className="text-rose-700 dark:text-rose-300 text-xs">
                Theo quy định an toàn tài chính, bạn cần cập nhật mã PIN mới (không trùng mã PIN cũ) để tiếp tục tạo lệnh rút tiền.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setIsPinModalOpen(true)}
            className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold transition-all shadow-xs shrink-0 cursor-pointer"
          >
            Đổi PIN Ngay
          </button>
        </div>
      )}

      {/* 2. HEADER: 3 THẺ TINH GỌN CHUẨN SHOPEE (KHÔNG TRÙNG LẶP) */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
        {/* THẺ 1: SỐ DƯ KHẢ DỤNG (TÂM ĐIỂM) */}
        <div className={`p-6 rounded-3xl bg-gradient-to-br from-emerald-500/15 via-emerald-500/5 to-white dark:to-slate-800 border-2 border-emerald-500/40 shadow-sm flex flex-col justify-between transition-all ${hasBalancePulse ? 'ring-4 ring-emerald-400/50 scale-[1.01]' : ''
          }`}>
          <div>
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
                <span>Số Dư Khả Dụng (Ví Rút Tiền)</span>
              </span>
              <span className="w-9 h-9 rounded-2xl bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-400 flex items-center justify-center shadow-2xs">
                <span className="material-symbols-outlined text-xl">account_balance_wallet</span>
              </span>
            </div>

            <div className="my-4">
              <div className="text-3xl sm:text-4xl font-black text-emerald-800 dark:text-emerald-300 font-mono tracking-tight">
                {formatVND(metrics.availableBalance)}
              </div>
              <div className="mt-2 text-[11.5px] text-slate-600 dark:text-slate-300 space-y-1">
                <div className="flex items-center justify-between">
                  <span>Tổng đã giải ngân ({metrics.releasedCount} đơn):</span>
                  <span className="font-bold text-slate-800 dark:text-slate-200 font-mono">{formatVND(metrics.totalReleasedAmount)}</span>
                </div>
                <div className="flex items-center justify-between text-slate-500">
                  <span>Đã rút về STK ({metrics.withdrawnCount} lệnh):</span>
                  <span className="font-bold text-slate-700 dark:text-slate-300 font-mono">-{formatVND(metrics.totalWithdrawnAmount)}</span>
                </div>
              </div>
            </div>
          </div>

          <div className="pt-3 border-t border-emerald-200/60 dark:border-emerald-900/50 flex items-center justify-between">
            <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
              {metrics.availableBalance > 0 ? '✓ Sẵn sàng tạo lệnh rút' : 'Chờ hoàn tất đổi trả'}
            </span>
            <button
              type="button"
              onClick={() => setIsWithdrawalModalOpen(true)}
              disabled={metrics.availableBalance <= 0}
              className="px-3.5 py-1.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold transition-all disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer flex items-center gap-1.5 shadow-2xs"
            >
              <span className="material-symbols-outlined text-sm">payments</span>
              <span>Rút Tiền</span>
            </button>
          </div>
        </div>

        {/* THẺ 2: TIỀN CHỜ QUYẾT TOÁN (ESCROW SÀN TẠM GIỮ) */}
        <div className="p-6 rounded-3xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 shadow-sm flex flex-col justify-between hover:border-blue-300 transition-all">
          <div>
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400 flex items-center gap-1.5">
                <span className="material-symbols-outlined text-base">hourglass_top</span>
                <span>Tiền Chờ Quyết Toán (Sàn Giữ)</span>
              </span>
              <span className="w-9 h-9 rounded-2xl bg-blue-50 dark:bg-blue-950 text-blue-600 dark:text-blue-400 flex items-center justify-center shadow-2xs">
                <span className="material-symbols-outlined text-xl">lock_clock</span>
              </span>
            </div>

            <div className="my-4">
              <div className="text-3xl sm:text-4xl font-black text-blue-700 dark:text-blue-400 font-mono tracking-tight">
                {formatVND(metrics.totalPendingEscrow)}
              </div>
              <div className="mt-2 text-[11.5px] text-slate-600 dark:text-slate-300 space-y-1">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1">
                    <span className="material-symbols-outlined text-xs text-blue-500">local_shipping</span>
                    <span>Đang giao hàng ({metrics.inTransitCount} món):</span>
                  </span>
                  <span className="font-bold text-slate-800 dark:text-slate-200 font-mono">{formatVND(metrics.inTransitAmount)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1">
                    <span className="material-symbols-outlined text-xs text-amber-500">timer</span>
                    <span>Bảo chứng đổi trả {ESCROW_CONFIG.DURATION_LABEL} ({metrics.holdingEscrowCount} món):</span>
                  </span>
                  <span className="font-bold text-amber-600 font-mono">{formatVND(metrics.holdingEscrowAmount)}</span>
                </div>
              </div>
            </div>
          </div>

          <div className="pt-3 border-t border-slate-100 dark:border-slate-700/60 flex items-center justify-between text-[11px] text-slate-500">
            <span>Khấu trừ sàn: <strong className="text-slate-700 dark:text-slate-300">5%</strong></span>
            <Link
              href="/seller/escrow"
              className="text-blue-600 dark:text-blue-400 font-bold hover:underline flex items-center gap-0.5"
            >
              <span>Chi tiết đơn chờ giải ngân</span>
              <span className="material-symbols-outlined text-xs">arrow_forward</span>
            </Link>
          </div>
        </div>

        {/* THẺ 3: TÀI KHOẢN NGÂN HÀNG THỤ HƯỞNG (KYC) & MÃ PIN */}
        <div className="p-6 rounded-3xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 shadow-sm flex flex-col justify-between space-y-3">
          <div>
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <span className="material-symbols-outlined text-emerald-600 text-base">verified</span>
                <span>Tài Khoản Thụ Hưởng (KYC)</span>
              </span>
              <button
                type="button"
                onClick={() => setIsBankModalOpen(true)}
                className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 transition-colors cursor-pointer"
                title="Thay đổi tài khoản ngân hàng nhận tiền"
              >
                <span className="material-symbols-outlined text-sm">edit</span>
                <span>Cập nhật STK</span>
              </button>
            </div>

            <div className="my-3 space-y-1">
              <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                {bankInfo.bankName}
              </div>
              <div className="font-mono text-lg font-black text-slate-900 dark:text-white tracking-wider flex items-center gap-2">
                <span>{bankInfo.accountNumber}</span>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                  Chính chủ
                </span>
              </div>
              <div className="text-xs font-bold text-emerald-700 dark:text-emerald-400 uppercase tracking-wide leading-snug">
                {bankInfo.accountHolder}
              </div>
              <div className="text-[11px] text-slate-400 truncate">
                {businessDetail?.bankBranch
                  ? `Chi nhánh: ${businessDetail.bankBranch}`
                  : 'Tài khoản nhận tiền giải ngân đã xác thực KYC'}
              </div>
            </div>
          </div>

          <div className="pt-3 border-t border-slate-100 dark:border-slate-700/60 flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="space-y-0.5">
              <div className="flex items-center gap-1.5">
                <span className="text-slate-500 font-medium">Mã PIN:</span>
                <span className={`px-2 py-0.5 rounded font-bold text-[10px] ${securityStatus?.isPinExpired
                  ? 'bg-rose-100 text-rose-800 border border-rose-300 animate-pulse'
                  : (securityStatus?.pinDaysRemaining ?? 90) <= 15
                    ? 'bg-amber-100 text-amber-800 border border-amber-300'
                    : 'bg-emerald-100 text-emerald-800'
                  }`}>
                  {securityStatus?.isPinExpired
                    ? 'Hết hạn (Quá 90 ngày)'
                    : `An toàn (Còn ${securityStatus?.pinDaysRemaining ?? 90} ngày)`}
                </span>
              </div>
              <p className="text-[10px] text-slate-400">
                {securityStatus?.pinUpdatedAt
                  ? `Đổi ngày: ${new Date(securityStatus.pinUpdatedAt).toLocaleDateString('vi-VN')}`
                  : 'Bảo mật 2 lớp · Đổi định kỳ 3 tháng/lần'}
              </p>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setIsPinModalOpen(true)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/40 dark:hover:bg-amber-900/40 text-amber-900 dark:text-amber-200 border border-amber-200 dark:border-amber-800 text-xs font-bold transition-colors cursor-pointer"
                title="Đổi mã PIN bảo mật 6 số"
              >
                <span className="material-symbols-outlined text-sm">lock_reset</span>
                <span>Đổi mã PIN</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setForgotStep(1);
                  setForgotChallengeId('');
                  setForgotMaskedEmail('');
                  setForgotOtp('');
                  setForgotNewPin('');
                  setForgotConfirmPin('');
                  setForgotError('');
                  setIsForgotPinModalOpen(true);
                }}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-semibold text-slate-600 hover:text-emerald-700 hover:bg-emerald-50 dark:text-slate-300 dark:hover:bg-emerald-950/40 transition-colors cursor-pointer"
                title="Quên mã PIN? Gửi OTP xác thực về Email"
              >
                <span>Quên PIN?</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* 3. BẢNG ĐIỀU KHIỂN VÍ & RÚT TIỀN (2 TABS CHUẨN SHOPEE — KHÔNG TRÙNG /seller/reports) */}
      <div className="bg-white dark:bg-slate-800 rounded-3xl border border-slate-200 dark:border-slate-700 shadow-sm overflow-hidden">
        {/* Navigation Tabs Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-700/60 px-6 pt-4 bg-slate-50/50 dark:bg-slate-900/30">
          <div className="flex items-center gap-2 sm:gap-6 overflow-x-auto scrollbar-none">
            <button
              type="button"
              onClick={() => {
                setActiveTab('TRANSACTIONS');
                setTxPage(1);
              }}
              className={`px-4 py-2.5 text-xs sm:text-sm font-bold flex items-center gap-2 border-b-2 rounded-t-xl transition-all cursor-pointer whitespace-nowrap ${activeTab === 'TRANSACTIONS'
                ? 'border-emerald-700 text-emerald-800 bg-emerald-50/50 dark:bg-emerald-950/30 dark:text-emerald-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
            >
              <span className="material-symbols-outlined text-base">history</span>
              <span>Sổ Cái Biến Động Ví</span>
              <span className="px-2 py-0.5 rounded-full text-[10.5px] bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200">
                {recentTransactions.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveTab('PAYOUTS');
                fetchPayoutRequests(1);
              }}
              className={`px-4 py-2.5 text-xs sm:text-sm font-bold flex items-center gap-2 border-b-2 rounded-t-xl transition-all cursor-pointer whitespace-nowrap ${activeTab === 'PAYOUTS'
                ? 'border-emerald-700 text-emerald-800 bg-emerald-50/50 dark:bg-emerald-950/30 dark:text-emerald-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
            >
              <span className="material-symbols-outlined text-base">payments</span>
              <span>Lịch Sử Rút Tiền Về STK</span>
              <span className="px-2 py-0.5 rounded-full text-[10.5px] bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200">
                {payoutTotalItems || payoutRequests.length}
              </span>
            </button>
          </div>

          <div className="flex items-center gap-4 pb-3 shrink-0">
            <Link
              href="/seller/escrow"
              className="text-xs font-bold text-blue-600 hover:text-blue-700 flex items-center gap-1"
            >
              <span>Đơn chờ quyết toán ({escrowItems.length})</span>
              <span className="material-symbols-outlined text-sm">arrow_forward</span>
            </Link>
            <Link
              href="/seller/reports"
              className="text-xs font-bold text-emerald-600 hover:text-emerald-700 flex items-center gap-1"
            >
              <span>Báo cáo doanh thu &amp; CSV</span>
              <span className="material-symbols-outlined text-sm">arrow_forward</span>
            </Link>
          </div>
        </div>

        {/* TAB 1: SỔ CÁI BIẾN ĐỘNG VÍ (7 CỘT CHUẨN KẾ TOÁN, TIẾNG VIỆT SẠCH SẼ) */}
        {activeTab === 'TRANSACTIONS' && (
          <div className="overflow-x-auto">
            {recentTransactions.length === 0 ? (
              <div className="p-6">
                <div className="py-12 flex flex-col items-center justify-center text-slate-400 gap-2 border border-dashed border-slate-200 dark:border-slate-700 rounded-2xl text-center">
                  <span className="material-symbols-outlined text-4xl text-slate-300">receipt_long</span>
                  <p className="text-sm font-medium text-slate-600 dark:text-slate-300">Chưa có giao dịch nào</p>
                  <p className="text-xs text-slate-400">Các biến động tăng giảm số dư ví sẽ được ghi lại đầy đủ tại đây</p>
                </div>
              </div>
            ) : (
              <div>
                <table className="w-full text-left text-xs text-gray-700">
                  <thead className="bg-[#F8FAFC] text-[11px] font-bold text-gray-500 uppercase border-b border-gray-200">
                    <tr>
                      <th className="p-3.5">Thời Gian</th>
                      <th className="p-3.5">Loại Biến Động</th>
                      <th className="p-3.5">Nội Dung Chi Tiết</th>
                      <th className="p-3.5 text-right">Số Tiền Phát Sinh</th>
                      <th className="p-3.5 text-right">Khả Dụng Trước</th>
                      <th className="p-3.5 text-right">Khả Dụng Sau</th>
                      <th className="p-3.5 text-center">Trạng Thái</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {paginatedTransactions.map((tx) => {
                      const meta = getWalletTransactionMeta(tx.type, tx.referenceType, tx.description);
                      const desc = formatWalletTransactionDescription(tx.description, tx.metadata);
                      return (
                        <tr key={tx.id} className="hover:bg-gray-50/70 transition-colors">
                          <td className="p-3.5 font-mono text-gray-500 whitespace-nowrap">
                            {formatVietnamDateTime(tx.createdAt)}
                          </td>
                          <td className="p-3.5 whitespace-nowrap">
                            <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${meta.badgeClass}`}>
                              <span className="w-1.5 h-1.5 rounded-full bg-current opacity-80"></span>
                              <span>{meta.label}</span>
                            </span>
                          </td>
                          <td className="p-3.5 max-w-md">
                            <div className="font-semibold text-gray-900">{desc}</div>
                            {tx.metadata?.orderCode && (
                              <div className="text-[11px] text-gray-500 font-mono mt-0.5">
                                Mã đơn: #{tx.metadata.orderCode}
                              </div>
                            )}
                          </td>
                          <td className={`p-3.5 text-right font-black font-mono text-sm whitespace-nowrap ${
                            !meta.affectsAvailable
                              ? 'text-sky-700'
                              : meta.isPositive
                                ? 'text-emerald-700'
                                : 'text-rose-600'
                          }`}>
                            {meta.sign}
                            {formatVND(tx.amount)}
                          </td>
                          <td className="p-3.5 text-right font-mono text-gray-500 whitespace-nowrap">
                            {meta.affectsAvailable ? formatVND(tx.availableBefore) : '—'}
                          </td>
                          <td className="p-3.5 text-right font-mono font-bold text-gray-900 whitespace-nowrap">
                            {meta.affectsAvailable ? (
                              formatVND(tx.availableAfter)
                            ) : (
                              <span className="text-[11px] font-medium text-sky-700">Chờ ký quỹ</span>
                            )}
                          </td>
                          <td className="p-3.5 text-center whitespace-nowrap">
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                              <span>Thành công</span>
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>

                <div className="p-4 border-t border-slate-100 dark:border-slate-700/60">
                  <SellerPagination
                    currentPage={txPage}
                    totalPages={txTotalPages}
                    totalItems={recentTransactions.length}
                    pageSize={txPageSize}
                    onPageChange={(p) => setTxPage(p)}
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 2: BẢNG LỊCH SỬ RÚT TIỀN (GROUPED DATA TABLE) */}
        {activeTab === 'PAYOUTS' && (
          <div className="p-6">
            <SellerPayoutGroupedTable
              items={payoutRequests}
              loading={isPayoutsLoading}
              totalItems={payoutTotalItems}
              currentPage={payoutPage}
              onPageChange={(p) => fetchPayoutRequests(p)}
              defaultBankName={bankInfo.bankName}
              defaultAccountNumber={bankInfo.accountNumber}
            />
          </div>
        )}
      </div>

      {/* MODAL RÚT TIỀN 2 BƯỚC (XÁC THỰC MÃ PIN 6 SỐ) */}
      <WithdrawalPinModal
        isOpen={isWithdrawalModalOpen}
        onClose={() => setIsWithdrawalModalOpen(false)}
        storeId={storeId || undefined}
        availableBalance={metrics.availableBalance}
        bankInfo={bankInfo}
        onSuccess={handleRefreshAll}
      />

      {/* MODAL CẬP NHẬT TÀI KHOẢN NGÂN HÀNG THỤ HƯỞNG */}
      <UpdateBankModal
        isOpen={isBankModalOpen}
        onClose={() => setIsBankModalOpen(false)}
        businessId={businessDetail?.id || user?.business?.id || undefined}
        storeId={storeId || undefined}
        currentBankInfo={modalBankInfo}
        onSuccess={async () => {
          await handleRefreshAll();
          if (!securityStatus?.hasPin) {
            setIsPinModalOpen(true);
          }
        }}
      />

      {/* MODAL CẬP NHẬT MÃ PIN (QUY ĐỊNH 3 THÁNG / LẦN & KHÔNG TRÙNG MÃ PIN CŨ) */}
      <UpdatePinModal
        isOpen={isPinModalOpen}
        onClose={() => setIsPinModalOpen(false)}
        storeId={storeId || undefined}
        hasPin={securityStatus?.hasPin ?? false}
        onSuccess={handleRefreshAll}
      />

      {/* MODAL QUÊN MÃ PIN (XÁC THỰC EMAIL OTP -> ĐẶT PIN MỚI) */}
      {isForgotPinModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-theme-surface rounded-3xl border border-theme-border p-6 max-w-md w-full shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-theme-border">
              <div className="flex items-center gap-2.5">
                <span className="w-9 h-9 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 flex items-center justify-center">
                  <span className="material-symbols-outlined text-[20px]">mark_email_read</span>
                </span>
                <div>
                  <h3 className="text-sm font-bold text-on-surface">Khôi Phục Mã PIN Ví</h3>
                  <p className="text-[11px] text-on-surface-variant">
                    {forgotStep === 1 ? 'Bước 1/2: Gửi mã OTP qua Email' : 'Bước 2/2: Nhập OTP & PIN mới'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsForgotPinModalOpen(false)}
                className="p-1 rounded-lg hover:bg-theme-surface-subtle text-on-surface-variant cursor-pointer"
              >
                <span className="material-symbols-outlined text-lg">close</span>
              </button>
            </div>

            {forgotError && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/50 text-xs text-rose-700 dark:text-rose-300 font-medium">
                {forgotError}
              </div>
            )}

            {forgotStep === 1 ? (
              <div className="space-y-4">
                <p className="text-xs text-on-surface-variant leading-relaxed">
                  Hệ thống sẽ gửi mã xác thực OTP gồm 6 chữ số tới địa chỉ Email đã đăng ký của tài khoản Seller để đảm bảo an toàn tài chính.
                </p>
                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setIsForgotPinModalOpen(false)}
                    className="px-4 py-2 rounded-xl border border-theme-border text-xs font-semibold text-on-surface hover:bg-theme-surface-subtle cursor-pointer"
                  >
                    Hủy
                  </button>
                  <button
                    type="button"
                    disabled={isForgotSubmitting || !storeId}
                    onClick={async () => {
                      if (!storeId) return;
                      setForgotError('');
                      setIsForgotSubmitting(true);
                      try {
                        const res = await walletApi.forgotPin(storeId);
                        if (!res.success || !res.data?.challengeId) {
                          throw new Error((res as any)?.error?.message || (res as any)?.message || 'Không thể gửi mã OTP.');
                        }
                        setForgotChallengeId(res.data.challengeId);
                        setForgotMaskedEmail(res.data.maskedEmail || '');
                        setForgotStep(2);
                        showToast({ title: 'Đã gửi OTP', message: res.data.message || 'Vui lòng kiểm tra Email.' }, 'success');
                      } catch (err: any) {
                        setForgotError(err?.message || 'Không thể gửi mã OTP.');
                      } finally {
                        setIsForgotSubmitting(false);
                      }
                    }}
                    className="px-5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    {isForgotSubmitting ? 'Đang gửi OTP...' : 'Gửi Mã OTP'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {forgotMaskedEmail && (
                  <p className="text-[11px] text-emerald-700 dark:text-emerald-300 font-medium">
                    Mã OTP đã được gửi đến: <span className="font-bold">{forgotMaskedEmail}</span>
                  </p>
                )}
                <div>
                  <label className="block text-xs font-semibold text-on-surface mb-1">Mã OTP (6 chữ số)</label>
                  <input
                    type="text"
                    maxLength={6}
                    value={forgotOtp}
                    onChange={(e) => setForgotOtp(e.target.value.replace(/\D/g, ''))}
                    placeholder="Nhập 6 số OTP từ Email"
                    className="w-full px-3 py-2 rounded-xl border border-theme-border bg-theme-bg text-xs font-mono tracking-widest focus:outline-none focus:border-emerald-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-on-surface mb-1">Mã PIN mới (6 chữ số)</label>
                  <input
                    type="password"
                    maxLength={6}
                    value={forgotNewPin}
                    onChange={(e) => setForgotNewPin(e.target.value.replace(/\D/g, ''))}
                    placeholder="••••••"
                    className="w-full px-3 py-2 rounded-xl border border-theme-border bg-theme-bg text-xs font-mono tracking-widest focus:outline-none focus:border-emerald-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-on-surface mb-1">Xác nhận mã PIN mới</label>
                  <input
                    type="password"
                    maxLength={6}
                    value={forgotConfirmPin}
                    onChange={(e) => setForgotConfirmPin(e.target.value.replace(/\D/g, ''))}
                    placeholder="••••••"
                    className="w-full px-3 py-2 rounded-xl border border-theme-border bg-theme-bg text-xs font-mono tracking-widest focus:outline-none focus:border-emerald-600"
                  />
                </div>
                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setForgotStep(1)}
                    className="px-4 py-2 rounded-xl border border-theme-border text-xs font-semibold text-on-surface hover:bg-theme-surface-subtle cursor-pointer"
                  >
                    Gửi lại OTP
                  </button>
                  <button
                    type="button"
                    disabled={isForgotSubmitting}
                    onClick={async () => {
                      if (!storeId) return;
                      if (forgotOtp.length !== 6) {
                        setForgotError('Vui lòng nhập đủ 6 chữ số OTP.');
                        return;
                      }
                      if (!/^\d{6}$/.test(forgotNewPin)) {
                        setForgotError('Mã PIN mới phải gồm đúng 6 chữ số.');
                        return;
                      }
                      if (forgotNewPin !== forgotConfirmPin) {
                        setForgotError('Mã PIN xác nhận không khớp.');
                        return;
                      }
                      setForgotError('');
                      setIsForgotSubmitting(true);
                      try {
                        const res = await walletApi.resetPin(storeId, {
                          challengeId: forgotChallengeId,
                          otpCode: forgotOtp,
                          newPin: forgotNewPin,
                        });
                        if (!res.success) {
                          throw new Error((res as any)?.error?.message || (res as any)?.message || 'Không thể đặt lại mã PIN.');
                        }
                        showToast({ title: 'Thành công', message: res.data?.message || 'Đặt lại mã PIN thành công.' }, 'success');
                        setIsForgotPinModalOpen(false);
                        handleRefreshAll();
                      } catch (err: any) {
                        setForgotError(err?.message || 'Không thể đặt lại mã PIN.');
                      } finally {
                        setIsForgotSubmitting(false);
                      }
                    }}
                    className="px-5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    {isForgotSubmitting ? 'Đang xử lý...' : 'Xác Nhận Đổi PIN'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
