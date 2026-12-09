'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import AccountLayout from '@/ui/components/layout/AccountLayout';
import { affiliateApi } from '@/lib/affiliate/affiliateApi';
import { useAffiliateGuard } from '@/lib/affiliate/useAffiliateGuard';
import AffiliateKycModal from '@/ui/components/affiliate/AffiliateKycModal';
import AffiliatePayoutModal from '@/ui/components/affiliate/AffiliatePayoutModal';
import { useAuth } from '@/ui/context/AuthContext';
import { useToast } from '@/ui/context/ToastContext';
import { realtimeSyncBus } from '@/ui/services/realtimeSyncBus';
import { tokenStorage } from '@/ui/api/tokenStorage';
import { ESCROW_CONFIG } from '@/ui/constants/escrowConfig';

interface CtvStats {
  profile: {
    id: string;
    affiliateCode: string;
    displayName: string;
    status: string;
  };
  metrics: {
    clicksCount: number;
    conversionsCount: number;
    conversionRate: number;
    pendingCommission: number;
    holdingCommission: number;
    availableCommission: number;
    netAvailableCommission: number;
    debtCommission: number;
    lifetimePaid: number;
    reversedCommission: number;
    currency: string;
  };
  recentCommissions: Array<{
    id: string;
    orderId: string;
    orderItemId: string;
    bookTitle: string;
    commissionAmount: number;
    commissionRate: number;
    status: string;
    holdingUntil: string | null;
    createdAt: string;
  }>;
  topLinks: Array<{
    id: string;
    shortCode: string;
    targetType: string;
    clickCount: number;
    conversionCount: number;
    createdAt: string;
  }>;
  version: string;
  refreshedAt: string;
}

export default function AffiliateDashboardPage() {
  const { step, hasBank, kycData, refetch: refetchGuard } = useAffiliateGuard({ enforceActive: true });
  const [isKycModalOpen, setIsKycModalOpen] = useState(false);
  const [isPayoutModalOpen, setIsPayoutModalOpen] = useState(false);
  const { user } = useAuth();
  const { showToast } = useToast();

  const [stats, setStats] = useState<CtvStats | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [lastUpdated, setLastUpdated] = useState<string>('');
  const [isExporting, setIsExporting] = useState<boolean>(false);

  const fetchDashboardData = useCallback(async (isBackground = false) => {
    if (!isBackground) setLoading(true);
    setIsSyncing(true);

    try {
      const res = await affiliateApi.getCtvDashboardStats();
      if (res.success && res.data) {
        setStats(res.data);
        const date = new Date();
        setLastUpdated(
          date.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
        );
      }
    } catch {
      // In development / demo environment without active profile, keep stats null
    } finally {
      setLoading(false);
      setIsSyncing(false);
    }
  }, []);

  useEffect(() => {
    fetchDashboardData();

    // Event-driven real-time sync when clicks, orders occur or status changes (no polling)
    const unsubscribe = realtimeSyncBus.subscribe((msg) => {
      if (
        msg.type === 'AFFILIATE_CLICK_RECORDED' ||
        msg.type === 'AFFILIATE_COMMISSION_CREATED' ||
        msg.type === 'ORDER_CREATED' ||
        msg.type === 'ORDER_STATUS_CHANGED' ||
        msg.type === 'AFFILIATE_STATUS_CHANGED' ||
        msg.type === 'WALLET_BALANCE_UPDATED'
      ) {
        fetchDashboardData(true);
      }
    });

    // Realtime update when tab regains focus or becomes visible
    const handleVisibilityOrFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        fetchDashboardData(true);
      }
    };

    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);

    return () => {
      unsubscribe();
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    };
  }, [fetchDashboardData]);

  // Decision 2: Export CSV / Excel report
  const handleExport = async (format: 'csv' | 'xlsx' = 'csv') => {
    setIsExporting(true);
    try {
      const query = new URLSearchParams({ format });
      const response = await fetch(`/api/v1/affiliate/reports/export?${query.toString()}`, {
        headers: {
          Authorization: `Bearer ${tokenStorage.getAccessToken() || ''}`,
        },
      });

      if (!response.ok) {
        throw new Error('Export failed');
      }

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `huki-affiliate-report-${new Date().toISOString().slice(0, 10)}.${format}`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      a.remove();

      showToast('Đã xuất báo cáo thành công!', 'success');
    } catch {
      showToast('Không thể xuất báo cáo vào lúc này', 'error');
    } finally {
      setIsExporting(false);
    }
  };

  const formatVnd = (amount?: number) => {
    return (amount || 0).toLocaleString('vi-VN') + ' đ';
  };

  const isLive = Boolean(step === 'ACTIVE' || step === 'BANK_SETUP' || (stats && stats.profile?.status === 'ACTIVE'));

  return (
    <AccountLayout>
      <div className="w-full space-y-6 font-sans p-2 sm:p-4">
        {/* Header with Title and Realtime Status */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-gray-200">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-bold text-gray-900">
                Bảng Điều Khiển Đối Tác Tiếp Thị
              </h1>
              {isLive ? (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-100 text-emerald-800 border border-emerald-200">
                  <span className="w-2 h-2 rounded-full bg-[#00875A] mr-1.5 shrink-0 inline-block"></span>
                  Đang hoạt động
                </span>
              ) : (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-800 border border-amber-200">
                  Chưa mở chính thức
                </span>
              )}
            </div>
            <p className="text-xs sm:text-sm text-gray-500 mt-1">
              Trung tâm quản trị hiệu suất, lưu lượng và hoa hồng dành cho Đối tác Tiếp thị HuKi.
            </p>
          </div>

          <div className="flex items-center gap-2 self-start sm:self-auto flex-wrap">
            {lastUpdated && (
              <span className="text-[11px] text-gray-400 font-medium">
                Cập nhật lúc {lastUpdated}
              </span>
            )}

            <button
              onClick={() => fetchDashboardData(false)}
              disabled={isSyncing}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-semibold transition-colors disabled:opacity-50"
              title="Làm mới dữ liệu từ máy chủ"
            >
              <span
                className={`material-symbols-outlined text-[16px] ${
                  isSyncing ? 'animate-spin' : ''
                }`}
              >
                refresh
              </span>
              <span>Làm mới</span>
            </button>

            {isSyncing ? (
              <span className="inline-flex items-center gap-1 text-[11px] text-blue-600 font-medium px-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-ping" />
                Đang đồng bộ
              </span>
            ) : (
              <span className="hidden sm:inline-flex items-center gap-1 text-[11px] text-emerald-600 font-medium px-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                Thời gian thực
              </span>
            )}

            {isLive && (
              <button
                onClick={() => handleExport('csv')}
                disabled={isExporting}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-xs font-semibold transition-colors"
                title="Tải tệp báo cáo CSV UTF-8"
              >
                <span className="material-symbols-outlined text-[16px]">download</span>
                <span>Xuất CSV</span>
              </button>
            )}

            {isLive && (
              <button
                type="button"
                disabled={(stats?.metrics.netAvailableCommission ?? 0) < 100000}
                onClick={() => setIsPayoutModalOpen(true)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold shadow-xs transition-colors ${
                  (stats?.metrics.netAvailableCommission ?? 0) >= 100000
                    ? 'bg-emerald-700 hover:bg-emerald-800 text-white cursor-pointer'
                    : 'bg-slate-200 text-slate-500 cursor-not-allowed'
                }`}
                title={
                  (stats?.metrics.netAvailableCommission ?? 0) >= 100000
                    ? 'Tạo lệnh rút hoa hồng về tài khoản ngân hàng'
                    : 'Cần tối thiểu 100.000đ hoa hồng khả dụng để rút'
                }
              >
                <span className="material-symbols-outlined text-[16px]">account_balance_wallet</span>
                <span>Rút Hoa Hồng</span>
              </button>
            )}

            <Link
              href="/account/affiliate/application"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-xs transition-colors"
              title="Công cụ tạo link giới thiệu và thiết lập tài khoản ngân hàng"
            >
              <span className="material-symbols-outlined text-[16px]">link</span>
              <span>Tạo Link & Ngân hàng</span>
            </Link>

            <Link
              href="/affiliate"
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-semibold transition-colors"
            >
              <span className="material-symbols-outlined text-[16px]">help</span>
              <span>Chính sách</span>
            </Link>
          </div>
        </div>


        {/* Primary Status Banner for Inactive or Guidance */}
        {!isLive && (
          <div className="p-5 rounded-2xl bg-gradient-to-br from-stone-50 via-gray-50 to-amber-50/30 border border-stone-200/90 shadow-2xs">
            <div className="flex items-start gap-3.5">
              <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-800 flex items-center justify-center shrink-0 border border-amber-200">
                <span className="material-symbols-outlined text-[22px]">engineering</span>
              </div>
              <div className="space-y-1.5">
                <h2 className="text-sm font-bold text-gray-900">
                  Dịch Vụ Bảng Điều Khiển Chưa Được Kích Hoạt
                </h2>
                <p className="text-xs text-gray-600 leading-relaxed max-w-3xl">
                  Tính năng Bảng điều khiển đối tác tiếp thị đang được hoàn thiện và chưa mở chính thức.
                  Dữ liệu hiệu suất nhấp chuột, báo cáo chuyển đổi và các chỉ số tài chính sẽ khả dụng
                  khi hệ thống chính thức đi vào vận hành.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Debt Warning Banner if CTV has negative balance (Phase 7 Decision 3) */}
        {isLive && stats && stats.metrics.debtCommission > 0 && (
          <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="material-symbols-outlined text-[18px] text-rose-600">warning</span>
              <span>
                <strong>Tài khoản có công nợ thu hồi:</strong> {formatVnd(stats.metrics.debtCommission)}. Khoản tiền này sẽ được tự động cấn trừ vào các khoản hoa hồng phát sinh kế tiếp.
              </span>
            </div>
            <span className="font-semibold px-2 py-0.5 rounded bg-rose-100 text-rose-700">Công nợ</span>
          </div>
        )}

        {/* Step 3: Bank Setup Alert Banner */}
        {step === 'BANK_SETUP' && (
          <div className="p-4 rounded-2xl bg-amber-50 border-2 border-amber-300 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-in fade-in duration-200">
            <div className="flex items-start gap-3">
              <span className="material-symbols-outlined text-amber-700 text-2xl shrink-0 mt-0.5">account_balance</span>
              <div>
                <h3 className="font-bold text-sm text-amber-950">
                  Bước 3: Liên kết tài khoản ngân hàng để nhận hoa hồng
                </h3>
                <p className="text-xs text-amber-900 mt-0.5 leading-relaxed">
                  Hồ sơ Đối tác Tiếp thị của bạn đã được phê duyệt thành công! Vui lòng hoàn tất thông tin ngân hàng thụ hưởng để nhận giải ngân hoa hồng định kỳ.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsKycModalOpen(true)}
              className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs transition-colors shadow-xs shrink-0 cursor-pointer"
            >
              Thiết lập ngân hàng ngay
            </button>
          </div>
        )}

        {/* 7 Core KPI Cards */}
        <div className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-xs font-bold text-gray-500 uppercase tracking-wider">
              7 Chỉ Số Hiệu Suất Cốt Lõi
            </h2>
            {isLive && stats && (
              <span className="text-[11px] text-gray-500">
                Tỷ lệ chuyển đổi theo click: <strong className="text-emerald-700">{Math.min(100, Number(stats.metrics.conversionRate || 0))}%</strong>
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {[
              {
                label: 'Lượt click hợp lệ',
                desc: 'Tổng số lượt nhấp đã qua sàng lọc bot và giới hạn tần suất.',
                icon: 'ads_click',
                value: isLive ? (stats?.metrics.clicksCount ?? 0).toLocaleString('vi-VN') : '--',
                highlight: false,
              },
              {
                label: 'Chuyển đổi',
                desc: 'Đơn hàng đặt thành công gắn phiên giới thiệu (nhiều đơn trong cookie 30 ngày).',
                icon: 'shopping_bag',
                value: isLive ? (stats?.metrics.conversionsCount ?? 0).toLocaleString('vi-VN') : '--',
                highlight: false,
              },
              {
                label: 'Hoa hồng chờ duyệt',
                desc: 'Hoa hồng ghi nhận từ các đơn hàng mới phát sinh thành công.',
                icon: 'hourglass_top',
                value: isLive ? formatVnd(stats?.metrics.pendingCommission) : '--',
                highlight: false,
              },
              {
                label: 'Đang giữ đối soát',
                desc: `Hoa hồng tạm giữ trong ${ESCROW_CONFIG.DURATION_LABEL} theo thời hạn bảo chứng đổi trả.`,
                icon: 'lock_clock',
                value: isLive ? formatVnd(stats?.metrics.holdingCommission) : '--',
                highlight: false,
              },
              {
                label: 'Hoa hồng khả dụng',
                desc: 'Hoa hồng đã hoàn tất đối soát và sẵn sàng rút về tài khoản.',
                icon: 'account_balance_wallet',
                value: isLive ? formatVnd(stats?.metrics.netAvailableCommission) : '--',
                highlight: true,
              },
              {
                label: 'Đã giải ngân (Tổng chi trả)',
                desc: 'Tổng hoa hồng đã giải ngân thành công qua các kỳ thanh toán.',
                icon: 'payments',
                value: isLive ? formatVnd(stats?.metrics.lifetimePaid) : '--',
                highlight: false,
              },
              {
                label: 'Hoa hồng đã thu hồi',
                desc: 'Hoa hồng hoàn trả do đơn hàng bị hủy hoặc phát sinh khiếu nại.',
                icon: 'history_toggle_off',
                value: isLive ? formatVnd(stats?.metrics.reversedCommission) : '--',
                highlight: false,
              },
            ].map((kpi, idx) => (
              <div
                key={idx}
                className={`p-3.5 rounded-xl bg-white border shadow-2xs space-y-1 ${
                  kpi.highlight ? 'border-emerald-300 ring-1 ring-emerald-100' : 'border-gray-200/80'
                }`}
              >
                <div className="flex items-center justify-between text-gray-400">
                  <span className={`material-symbols-outlined text-[18px] ${kpi.highlight ? 'text-emerald-600' : ''}`}>
                    {kpi.icon}
                  </span>
                  <span className={`text-sm font-mono font-bold ${kpi.highlight ? 'text-emerald-700' : 'text-gray-900'}`}>
                    {kpi.value}
                  </span>
                </div>
                <span className="text-xs font-bold text-gray-800 block">{kpi.label}</span>
                <p className="text-[11px] text-gray-500 leading-snug">{kpi.desc}</p>
                {kpi.highlight && isLive && (
                  <div className="mt-2 space-y-1">
                    <button
                      type="button"
                      disabled={(stats?.metrics.netAvailableCommission ?? 0) < 100000}
                      onClick={() => setIsPayoutModalOpen(true)}
                      className={`w-full py-1.5 px-3 rounded-lg text-[11px] font-bold shadow-xs flex items-center justify-center gap-1 transition-colors ${
                        (stats?.metrics.netAvailableCommission ?? 0) >= 100000
                          ? 'bg-emerald-700 hover:bg-emerald-800 text-white cursor-pointer'
                          : 'bg-slate-200 text-slate-500 cursor-not-allowed'
                      }`}
                    >
                      <span className="material-symbols-outlined text-[14px]">account_balance_wallet</span>
                      <span>Rút hoa hồng ngay</span>
                    </button>
                    {(stats?.metrics.netAvailableCommission ?? 0) < 100000 && (
                      <p className="text-[10px] text-amber-700 text-center font-medium">
                        Tối thiểu 100.000đ để rút
                      </p>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Live Recent Commissions & Top Links (When Active) */}
        {isLive && stats && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Top Links */}
            <div className="p-4 rounded-xl bg-white border border-gray-200 shadow-2xs space-y-3">
              <div className="flex items-center justify-between border-b border-gray-100 pb-2">
                <h3 className="text-xs font-bold text-gray-800 uppercase tracking-wider flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-[16px] text-emerald-600">link</span>
                  Liên Kết Hiệu Quả Nhất
                </h3>
                <Link
                  href="/account/affiliate/links"
                  className="text-xs text-emerald-700 hover:text-emerald-800 font-semibold"
                >
                  Quản lý link →
                </Link>
              </div>

              {stats.topLinks.length === 0 ? (
                <p className="text-xs text-gray-400 py-4 text-center">Chưa có liên kết tiếp thị nào được tạo.</p>
              ) : (
                <div className="divide-y divide-gray-100 text-xs">
                  {stats.topLinks.map((link) => (
                    <div key={link.id} className="py-2.5 flex items-center justify-between">
                      <div className="space-y-0.5">
                        <span className="font-mono font-bold text-emerald-700">/r/{link.shortCode}</span>
                        <span className="text-[10px] text-gray-400 block uppercase font-semibold">
                          Loại: {link.targetType}
                        </span>
                      </div>
                      <div className="text-right">
                        <span className="font-semibold text-gray-800 block">
                          {link.clickCount} clicks / {link.conversionCount} đơn
                        </span>
                        <span className="text-[10px] text-gray-400">
                          {link.clickCount > 0
                            ? ((link.conversionCount / link.clickCount) * 100).toFixed(1) + '% CVR'
                            : '0% CVR'}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Recent Commissions */}
            <div className="p-4 rounded-xl bg-white border border-gray-200 shadow-2xs space-y-3">
              <div className="flex items-center justify-between border-b border-gray-100 pb-2">
                <h3 className="text-xs font-bold text-gray-800 uppercase tracking-wider flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-[16px] text-emerald-600">receipt_long</span>
                  Giao Dịch Hoa Hồng Gần Đây
                </h3>
                <span className="text-[11px] text-gray-400">{stats.recentCommissions.length} mục</span>
              </div>

              {stats.recentCommissions.length === 0 ? (
                <p className="text-xs text-gray-400 py-4 text-center">Chưa có đơn hàng hoa hồng nào được ghi nhận.</p>
              ) : (
                <div className="divide-y divide-gray-100 text-xs max-h-64 overflow-y-auto pr-1">
                  {stats.recentCommissions.map((comm) => (
                    <div key={comm.id} className="py-2 flex items-center justify-between">
                      <div className="space-y-0.5 max-w-[65%]">
                        <span className="font-medium text-gray-900 truncate block">{comm.bookTitle}</span>
                        <span className="text-[10px] text-gray-400 block font-mono">Đơn #{comm.orderId.slice(0, 8)}</span>
                      </div>
                      <div className="text-right space-y-0.5">
                        <span className="font-bold text-emerald-700 block">+{formatVnd(comm.commissionAmount)}</span>
                        <span
                          className={`inline-block px-1.5 py-0.2 rounded text-[9px] font-semibold ${
                            comm.status === 'AVAILABLE'
                              ? 'bg-emerald-100 text-emerald-800'
                              : comm.status === 'HOLDING'
                              ? 'bg-blue-100 text-blue-800'
                              : comm.status === 'CANCELLED'
                              ? 'bg-gray-100 text-gray-600'
                              : comm.status === 'REVERSED'
                              ? 'bg-rose-100 text-rose-700'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {comm.status === 'AVAILABLE' ? 'Khả dụng' : comm.status === 'HOLDING' ? 'Tạm giữ' : comm.status === 'PENDING' ? 'Chờ duyệt' : comm.status === 'CANCELLED' ? 'Đã hủy' : comm.status === 'REVERSED' ? 'Thu hồi' : comm.status}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Safe Navigation Actions */}
        <div className="p-4 rounded-xl bg-gray-50 border border-gray-200 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
          <span className="text-gray-600">
            Cần tìm hiểu điều kiện tham gia và chính sách tỷ lệ hoa hồng?
          </span>
          <div className="flex items-center gap-2">
            <Link
              href="/affiliate"
              className="px-3.5 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-semibold transition-colors"
            >
              Xem Trang Giới Thiệu
            </Link>
            <Link
              href="/"
              className="px-3.5 py-1.5 rounded-lg bg-white border border-gray-300 hover:bg-gray-100 text-gray-700 font-semibold transition-colors"
            >
              Về Trang Chủ
            </Link>
          </div>
        </div>
      </div>
      <AffiliateKycModal
        isOpen={isKycModalOpen}
        onClose={() => setIsKycModalOpen(false)}
        defaultHolderName={stats?.profile?.displayName || ''}
        currentBankSnapshot={kycData?.bankSnapshot || null}
        onSuccess={() => {
          refetchGuard();
          fetchDashboardData(true);
        }}
      />
      <AffiliatePayoutModal
        isOpen={isPayoutModalOpen}
        onClose={() => setIsPayoutModalOpen(false)}
        availableAmount={stats?.metrics.netAvailableCommission || 0}
        bankSnapshot={kycData?.bankSnapshot || null}
        onSuccess={() => {
          fetchDashboardData(true);
        }}
        onOpenKyc={() => setIsKycModalOpen(true)}
      />
    </AccountLayout>
  );
}
