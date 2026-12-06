"use client";

import React, { useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/ui/context/AuthContext';
import { tokenStorage } from '@/ui/api/tokenStorage';
import { maintenanceService, SystemMaintenanceConfig, DEFAULT_MAINTENANCE_CONFIG } from '@/ui/services/maintenanceService';
import { HukiLogo } from '@/components/brand/HukiLogo';

export default function MaintenancePage() {
  const router = useRouter();
  const { user, isLoggedIn, logout } = useAuth();
  const [, startTransition] = useTransition();
  const [config, setConfig] = useState<SystemMaintenanceConfig>({ ...DEFAULT_MAINTENANCE_CONFIG });
  const [timeLeft, setTimeLeft] = useState<{ hours: number; minutes: number; seconds: number }>({
    hours: 0,
    minutes: 0,
    seconds: 0,
  });

  // Admin Escape Hatch Modal State
  const [showAdminBypassModal, setShowAdminBypassModal] = useState(false);
  const [bypassInputKey, setBypassInputKey] = useState('');
  const [showBypassKey, setShowBypassKey] = useState(false);
  const [bypassError, setBypassError] = useState('');
  const [bypassSuccess, setBypassSuccess] = useState(false);
  const [hasMounted, setHasMounted] = useState(false);
  const hasScheduledEndTime = Boolean(
    config.scheduledEndTime && Number.isFinite(Date.parse(config.scheduledEndTime))
  );

  useEffect(() => {
    setHasMounted(true);
    const bodyOverflow = document.body.style.overflow;
    const documentOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';

    return () => {
      document.body.style.overflow = bodyOverflow;
      document.documentElement.style.overflow = documentOverflow;
    };
  }, []);

  // 1. Synchronize maintenance config changes in real-time
  useEffect(() => {
    const handleMaintenanceChange = (e: Event) => {
      const customEvent = e as CustomEvent<SystemMaintenanceConfig>;
      if (customEvent.detail) {
        setConfig(customEvent.detail);
        if (!customEvent.detail.isActive) {
          // Maintenance turned off! Return user back to home
          startTransition(() => {
            router.replace('/');
          });
        }
      }
    };

    window.addEventListener('huki_system_maintenance_changed', handleMaintenanceChange);
    setConfig(maintenanceService.getConfig());
    void maintenanceService.syncFromServer();
    return () => {
      window.removeEventListener('huki_system_maintenance_changed', handleMaintenanceChange);
    };
  }, [router]);

  // 2. Countdown timer to scheduled completion
  useEffect(() => {
    if (!config.scheduledEndTime) {
      setTimeLeft({ hours: 0, minutes: 0, seconds: 0 });
      return undefined;
    }

    const targetTime = new Date(config.scheduledEndTime).getTime();
    if (!Number.isFinite(targetTime)) {
      setTimeLeft({ hours: 0, minutes: 0, seconds: 0 });
      return undefined;
    }

    const updateTimeLeft = () => {
      const now = Date.now();
      const diff = Math.max(0, targetTime - now);

      const hours = Math.floor(diff / (1000 * 60 * 60));
      const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
      const seconds = Math.floor((diff % (1000 * 60)) / 1000);

      setTimeLeft({ hours, minutes, seconds });
    };

    updateTimeLeft();
    const interval = window.setInterval(updateTimeLeft, 1000);
    return () => window.clearInterval(interval);
  }, [config.scheduledEndTime]);

  // 3. STRICT ANTI-BYPASS NAVIGATION LOCK (Yêu cầu khắt khe từ người dùng)
  // Prevents Browser Back Button, Alt + Left Arrow, Alt + Up Arrow, and Backspace navigation
  useEffect(() => {
    // A. Intercept browser popstate (Back / Forward button)
    // Push the current state twice to ensure user stays on /maintenance
    window.history.pushState(null, '', window.location.href);

    const handlePopState = (e: PopStateEvent) => {
      e.preventDefault();
      window.history.pushState(null, '', window.location.href);
    };

    // B. Intercept keyboard shortcuts (Alt + ArrowLeft, Alt + ArrowUp, Backspace)
    const handleKeyDown = (e: KeyboardEvent) => {
      // Check if user is typing in input or textarea
      const target = e.target as HTMLElement;
      const isInput =
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.isContentEditable;

      // Block Alt + ArrowLeft (Browser Back)
      if (e.altKey && (e.key === 'ArrowLeft' || e.code === 'ArrowLeft')) {
        e.preventDefault();
        e.stopPropagation();
        return false;
      }

      // Block Alt + ArrowUp (Navigate Up/Back)
      if (e.altKey && (e.key === 'ArrowUp' || e.code === 'ArrowUp')) {
        e.preventDefault();
        e.stopPropagation();
        return false;
      }

      // Block Backspace outside text input
      if (e.key === 'Backspace' && !isInput) {
        e.preventDefault();
        e.stopPropagation();
        return false;
      }

      // Quick shortcut to open Admin Escape Hatch (Ctrl + Shift + M)
      if (e.ctrlKey && e.shiftKey && (e.key === 'M' || e.key === 'm')) {
        e.preventDefault();
        setShowAdminBypassModal(true);
      }
    };

    // C. Prevent beforeunload warnings / ensure staying on maintenance
    const handleBeforeUnload = () => {
      window.history.pushState(null, '', window.location.href);
    };

    window.addEventListener('popstate', handlePopState);
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, []);

  const handleVerifyBypassKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setBypassError('');

    if (!bypassInputKey.trim()) {
      setBypassError('Vui lòng nhập Master Bypass Key.');
      return;
    }

    try {
      const isValid = await maintenanceService.verifyAndSaveBypassKey(bypassInputKey.trim());
      if (isValid) {
        setBypassSuccess(true);
        // Clear any existing non-admin/seller/buyer session before going to Admin Login
        try {
          tokenStorage.clearTokens();
          await logout();
        } catch {}
        setTimeout(() => {
          const adminMaintenancePath = '/admin/maintenance';
          router.replace(`/auth/login?redirect=${encodeURIComponent(adminMaintenancePath)}`);
        }, 600);
      } else {
        setBypassError('Mã khóa kỹ thuật không chính xác. Quyền truy cập bị từ chối.');
      }
    } catch (error) {
      if (error instanceof Error && error.message === 'MAINTENANCE_BYPASS_NOT_CONFIGURED') {
        setBypassError('Lối truy cập khẩn cấp chưa được cấu hình trên máy chủ. Vui lòng liên hệ quản trị viên.');
      } else {
        console.error('[MaintenancePage] Bypass verification failed.', error);
        setBypassError('Không thể kết nối máy chủ xác thực. Vui lòng thử lại sau.');
      }
    }
  };

  return (
    <div className="fixed inset-0 z-[10000] flex h-dvh w-full flex-col overflow-hidden overscroll-none bg-[#f2fbf8] text-[#173b32] selection:bg-emerald-200 selection:text-[#003b2b]">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_50%_0%,rgba(0,105,83,0.07),transparent_58%)]" />

      {/* Top Brand Bar */}
      <header className="relative z-10 mx-auto flex w-full max-w-6xl shrink-0 items-center justify-between gap-4 px-5 py-4 sm:px-8 sm:py-5 [@media(max-height:520px)]:py-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <HukiLogo variant="dark" className="h-6 w-auto sm:h-7" priority />
            <span className="hidden rounded-full border border-[#cfe3da] px-2.5 py-1 text-[9px] font-bold tracking-[0.12em] text-[#477064] sm:inline-flex">
              HỆ THỐNG
            </span>
          </div>
          <p className="mt-1 text-[10px] text-[#647c74] sm:text-xs [@media(max-height:520px)]:hidden">Thông tin vận hành HUKI</p>
        </div>

        <div className="inline-flex shrink-0 items-center gap-2 rounded-full border border-[#cfe3da] bg-white/80 px-3 py-1.5 text-[10px] font-semibold text-[#006953] shadow-sm sm:text-xs">
          <span className="h-1.5 w-1.5 rounded-full bg-[#1a9b70]" />
          Đang bảo trì
        </div>
      </header>

      {/* Main Content Area */}
      <main className="relative z-10 flex min-h-0 flex-1 items-center justify-center overflow-hidden px-5 py-3 text-center sm:px-8 [@media(max-height:520px)]:py-1">
        <div className="w-full max-w-2xl">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-[#d1e8de] bg-white text-[#00785d] shadow-sm sm:mb-5 sm:h-14 sm:w-14 [@media(max-height:520px)]:hidden">
          <span className="material-symbols-outlined text-[27px]">settings</span>
        </div>

        <p className="mb-2 text-[10px] font-bold uppercase tracking-[0.18em] text-[#168264] sm:text-[11px]">
          HUKI · THÔNG BÁO HỆ THỐNG
        </p>
        <h1 className="font-editorial text-3xl font-bold leading-tight tracking-tight text-[#003b2b] sm:text-4xl md:text-5xl">
          Chúng tôi đang bảo trì hệ thống
        </h1>
        <p className="mx-auto mt-2 max-w-lg text-sm leading-5 text-[#526c64] sm:mt-3 sm:text-base sm:leading-6 [@media(max-height:520px)]:hidden">
          HUKI sẽ sớm hoạt động trở lại. Cảm ơn bạn đã kiên nhẫn trong thời gian này.
        </p>

        {/* Countdown Board */}
        {hasMounted && hasScheduledEndTime && (
          <section aria-label="Thời gian dự kiến" className="mx-auto mt-5 max-w-lg sm:mt-6 [@media(max-height:520px)]:mt-2">
            <p className="mb-3 text-xs font-semibold uppercase tracking-[0.14em] text-[#477064] sm:text-sm [@media(max-height:520px)]:mb-1">
              Thời gian dự kiến còn lại
            </p>
            <div className="grid grid-cols-3 divide-x divide-[#dcebe5] rounded-2xl border border-[#d5e7df] bg-white shadow-[0_14px_38px_-30px_rgba(0,59,43,0.5)]">
              {[
                { value: timeLeft.hours, label: 'Giờ' },
                { value: timeLeft.minutes, label: 'Phút' },
                { value: timeLeft.seconds, label: 'Giây' },
              ].map((unit) => (
                <div key={unit.label} className="px-3 py-3.5 sm:px-5 sm:py-4 [@media(max-height:520px)]:py-2">
                  <span className="font-mono text-4xl font-semibold tabular-nums text-[#006953] sm:text-5xl md:text-6xl [@media(max-height:520px)]:text-3xl">
                    {String(unit.value).padStart(2, '0')}
                  </span>
                  <span className="mt-1 block text-xs font-medium text-[#647c74] sm:text-sm">{unit.label}</span>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Reason Statement Card */}
        <section aria-label="Thông tin bảo trì" className="mx-auto mt-5 w-full max-w-2xl rounded-2xl border border-[#d5e7df] bg-white px-4 py-4 text-left shadow-[0_12px_35px_-28px_rgba(0,59,43,0.4)] font-sans sm:mt-6 sm:px-5 [@media(max-height:520px)]:mt-2 [@media(max-height:520px)]:py-3">
          <div className="flex items-start gap-3">
            <span aria-hidden="true" className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 border-[#168264] font-sans text-sm font-bold leading-none text-[#168264]">
              i
            </span>
            <div className="min-w-0">
              <h2 className="font-sans text-base font-semibold text-[#006953] sm:text-lg">Thông tin từ HUKI</h2>
              <p className="mt-1.5 text-sm leading-6 text-[#315b4e] sm:text-base sm:leading-7">
                {config.reason || DEFAULT_MAINTENANCE_CONFIG.reason}
              </p>
            </div>
          </div>
        </section>

        <div className="mt-5 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-xs text-[#526c64] sm:mt-6 sm:text-sm [@media(max-height:520px)]:hidden">
          <span className="inline-flex items-center gap-1.5">
            <span className="material-symbols-outlined text-[16px] text-[#168264]">local_shipping</span>
            Đơn đang giao tiếp tục theo lộ trình
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="material-symbols-outlined text-[16px] text-[#168264]">menu_book</span>
            Ebook đã tải vẫn có thể đọc offline
          </span>
        </div>

        {/* Support & Hotline */}
        <div className="mt-4 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs text-[#647c74] sm:mt-5 sm:text-sm [@media(max-height:520px)]:hidden">
          <a href={`tel:${config.supportHotline || '19006868'}`} className="hover:text-[#006953]">
            Hỗ trợ: {config.supportHotline || '1900 6868'}
          </a>
          <span className="hidden text-[#b8cec5] sm:inline">·</span>
          <a href={`mailto:${config.supportEmail || 'hotro@huki.vn'}`} className="hover:text-[#006953]">
            {config.supportEmail || 'hotro@huki.vn'}
          </a>
        </div>
        </div>
      </main>

      {/* Footer & Secret Admin Escape Hatch */}
      <footer className="relative z-10 mx-auto flex w-full max-w-6xl shrink-0 flex-col items-center justify-between gap-2 border-t border-[#dcebe5] px-5 py-3 text-[10px] text-[#71877f] sm:flex-row sm:px-8 sm:py-4 sm:text-xs [@media(max-height:520px)]:flex-row [@media(max-height:520px)]:py-1">
        <p>© 2026 HUKI EBOOK</p>

        {/* Discreet technician escape hatch button */}
        <button
          type="button"
          onClick={() => setShowAdminBypassModal(true)}
          className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[#477064] transition-colors hover:bg-[#e6f4ef] hover:text-[#003b2b]"
          title="Cổng kỹ thuật dành cho quản trị viên"
        >
          <span className="material-symbols-outlined text-[14px]">vpn_key</span>
          <span>Cổng kỹ thuật</span>
        </button>
      </footer>

      {/* Admin Bypass Escape Hatch Modal */}
      {showAdminBypassModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#123b30]/35 p-4 backdrop-blur-sm animate-fade-in">
          <div className="relative w-full max-w-md rounded-2xl border border-[#d5e7df] bg-white p-6 text-left shadow-2xl">
            <button
              type="button"
              onClick={() => {
                setShowAdminBypassModal(false);
                setBypassError('');
              }}
              className="absolute right-4 top-4 rounded-lg p-1 text-[#647c74] hover:bg-[#e6f4ef] hover:text-[#003b2b]"
            >
              <span className="material-symbols-outlined text-lg">close</span>
            </button>

            <div className="mb-4 flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#d5e7df] bg-[#e6f4ef] text-[#006953]">
                <span className="material-symbols-outlined text-2xl">admin_panel_settings</span>
              </div>
              <div>
                <h3 className="font-sans text-base font-bold text-[#173b32]">Cổng Thoát Hiểm Kỹ Thuật</h3>
                <p className="text-xs text-[#647c74]">Xác thực quyền Quản trị viên tối cao (DevOps / Admin)</p>
              </div>
            </div>

            <p className="mb-4 text-sm leading-relaxed text-[#526c64]">
              Nhập <strong className="text-[#173b32]">Master Bypass Key</strong> hoặc mã bảo mật kỹ thuật để mở khóa phiên làm việc và vào thẳng Bảng điều khiển bảo trì.
            </p>

            <form onSubmit={handleVerifyBypassKey} className="space-y-4">
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-[#315b4e]">
                  Master Bypass Key
                </label>
                <div className="relative">
                  <input
                    type={showBypassKey ? 'text' : 'password'}
                    value={bypassInputKey}
                    onChange={(e) => setBypassInputKey(e.target.value)}
                    placeholder="Nhập mã khóa thoát hiểm..."
                    className="w-full rounded-xl border border-[#cfe3da] bg-[#f7fbf9] py-2.5 pl-3.5 pr-10 font-mono text-sm text-[#173b32] placeholder-[#8ba49a] focus:border-[#168264] focus:outline-none"
                    autoFocus
                  />
                  <button
                    type="button"
                    onClick={() => setShowBypassKey((prev) => !prev)}
                    aria-label={showBypassKey ? 'Ẩn mã khóa' : 'Hiện mã khóa'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1 text-[#647c74] transition-colors hover:bg-[#e6f4ef] hover:text-[#003b2b]"
                  >
                    <span className="material-symbols-outlined text-[18px]">
                      {showBypassKey ? 'visibility_off' : 'visibility'}
                    </span>
                  </button>
                </div>
              </div>

              {bypassError && (
                <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
                  <span className="material-symbols-outlined text-base">error</span>
                  <span>{bypassError}</span>
                </div>
              )}

              {bypassSuccess && (
                <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">
                  <span className="material-symbols-outlined text-base">check_circle</span>
                  <span>Mã khóa hợp lệ! Đang chuyển tiếp đến cổng quản trị...</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAdminBypassModal(false)}
                  className="rounded-xl px-4 py-2 text-xs font-semibold text-[#526c64] transition-colors hover:bg-[#e6f4ef]"
                >
                  Hủy Bỏ
                </button>
                <button
                  type="submit"
                  className="flex items-center gap-1.5 rounded-xl bg-[#006953] px-4 py-2 text-xs font-bold text-white shadow-lg shadow-emerald-950/10 transition-colors hover:bg-[#00533f]"
                >
                  <span className="material-symbols-outlined text-sm">lock_open</span>
                  <span>Mở Khóa Phiên Admin</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
