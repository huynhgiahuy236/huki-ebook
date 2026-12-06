"use client";

import React, { ReactNode, useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useAuth } from '@/ui/context/AuthContext';
import { maintenanceService } from '@/ui/services/maintenanceService';
import AppLayout from './AppLayout';
import AccountPendingDeletionModal from '@/ui/components/common/AccountPendingDeletionModal';
import Toast from '@/ui/components/common/Toast';
import { HukiLogo } from '@/components/brand/HukiLogo';

interface AppRouteShellProps {
  children: ReactNode;
}

export default function AppRouteShell({ children }: AppRouteShellProps) {
  const pathname = usePathname() || '';
  const router = useRouter();
  const { user, isLoggedIn, isLoading } = useAuth();
  const [hasMounted, setHasMounted] = useState(false);
  const [hasMaintenanceBypass, setHasMaintenanceBypass] = useState(false);
  const [isBypassStatusLoading, setIsBypassStatusLoading] = useState(true);
  const [maintenanceState, setMaintenanceState] = useState({
    isActive: false,
    isDrain: false,
    drainSec: 0,
  });

  useEffect(() => {
    setHasMounted(true);
    const updateFromService = () => {
      setMaintenanceState({
        isActive: maintenanceService.isMaintenanceActive(),
        isDrain: maintenanceService.isUnderGracefulDrain(),
        drainSec: maintenanceService.getRemainingDrainSeconds(),
      });
    };
    updateFromService();
    void maintenanceService.syncFromServer();

    window.addEventListener('huki_system_maintenance_changed', updateFromService);
    return () => {
      window.removeEventListener('huki_system_maintenance_changed', updateFromService);
    };
  }, []);

  useEffect(() => {
    let active = true;
    const handleBypassStatus = (event: Event) => {
      setHasMaintenanceBypass((event as CustomEvent<boolean>).detail === true);
      setIsBypassStatusLoading(false);
    };
    const refreshBypassStatus = async () => {
      try {
        const authorized = await maintenanceService.hasBypassPermission();
        if (active) {
          setHasMaintenanceBypass(authorized);
          setIsBypassStatusLoading(false);
        }
      } catch (error) {
        console.warn('[AppRouteShell] Failed to verify maintenance bypass status.', error);
        if (active) {
          setHasMaintenanceBypass(false);
          setIsBypassStatusLoading(false);
        }
      }
    };

    window.addEventListener('huki_maintenance_bypass_changed', handleBypassStatus);
    void refreshBypassStatus();
    return () => {
      active = false;
      window.removeEventListener('huki_maintenance_bypass_changed', handleBypassStatus);
    };
  }, []);

  // Synchronize maintenance state without causing unnecessary tree re-renders every second
  useEffect(() => {
    const handleUpdate = () => {
      const nextActive = maintenanceService.isMaintenanceActive();
      const nextDrain = maintenanceService.isUnderGracefulDrain();
      const nextDrainSec = nextDrain ? maintenanceService.getRemainingDrainSeconds() : 0;
      setMaintenanceState((prev) => {
        if (prev.isActive === nextActive && prev.isDrain === nextDrain && prev.drainSec === nextDrainSec) {
          return prev;
        }
        return { isActive: nextActive, isDrain: nextDrain, drainSec: nextDrainSec };
      });
    };

    window.addEventListener('huki_system_maintenance_changed', handleUpdate);
    const interval = setInterval(handleUpdate, maintenanceState.isDrain ? 1000 : 5000);

    return () => {
      window.removeEventListener('huki_system_maintenance_changed', handleUpdate);
      clearInterval(interval);
    };
  }, [maintenanceState.isDrain]);

  const isShipperUser = Boolean(
    user?.role === 'DELIVERY_STAFF' ||
    user?.role === 'SHIPPER' ||
    (user as any)?.role === 'DELIVERY_STAFF' ||
    (user as any)?.role === 'SHIPPER'
  );

  const isAdminUser = Boolean(
    user?.role === 'PLATFORM_ADMIN' ||
    user?.role === 'ADMIN' ||
    user?.role === 'SUPER_ADMIN' ||
    (user as any)?.role === 'PLATFORM_ADMIN' ||
    (user as any)?.role === 'ADMIN' ||
    (user as any)?.role === 'SUPER_ADMIN' ||
    (user as any)?.role === 'ADMIN_CON' ||
    user?.email === 'adminhuki@gmail.com'
  );

  const hasAdminBypass = isAdminUser || hasMaintenanceBypass;

  // Route classifications
  const isMaintenanceRoute = pathname.startsWith('/maintenance');
  const isAdminRoute = pathname.startsWith('/admin');
  const isBypassLoginRoute = pathname === '/auth/login' && hasMaintenanceBypass;
  const isForbiddenPortalForAdmin = pathname.startsWith('/seller') || pathname.startsWith('/shipper');

  // Hook 6: Maintenance redirect effect
  useEffect(() => {
    if (maintenanceState.isActive && !isBypassStatusLoading) {
      if (hasAdminBypass) {
        return;
      }
      if (isBypassLoginRoute) {
        return;
      }
      if (!isMaintenanceRoute) {
        router.replace('/maintenance');
      }
    }
  }, [
    maintenanceState.isActive,
    isBypassStatusLoading,
    hasAdminBypass,
    isBypassLoginRoute,
    isMaintenanceRoute,
    router,
  ]);

  // Hook 7: Super Admin portal guard effect
  useEffect(() => {
    if (!isLoading && isLoggedIn && isAdminUser && isForbiddenPortalForAdmin) {
      router.replace('/admin');
    }
  }, [isLoading, isLoggedIn, isAdminUser, isForbiddenPortalForAdmin, router]);

  // Hook 8: Shipper portal guard effect
  useEffect(() => {
    if (!isLoading && isLoggedIn && isShipperUser && !pathname.startsWith('/shipper')) {
      router.replace('/shipper');
    }
  }, [isLoading, isLoggedIn, isShipperUser, pathname, router]);

  // --- ALL HOOKS ABOVE. CONDITIONAL RETURNS BELOW ---

  // 1. Full Maintenance Active screen
  if (hasMounted && maintenanceState.isActive && !isBypassStatusLoading && !isMaintenanceRoute) {
    if (!(isAdminRoute && hasAdminBypass) && !isBypassLoginRoute) {
      return (
        <div className="fixed inset-0 z-[10000] flex h-dvh w-full items-center justify-center overflow-hidden bg-[#f2fbf9] px-5 text-[#17201f]">
          <div className="w-full max-w-md rounded-2xl border border-[#e1e9e5] bg-white p-7 text-center shadow-[0_20px_60px_-32px_rgba(0,59,43,0.28)] sm:p-9">
            <div className="mb-7 flex justify-center">
              <HukiLogo variant="mint" className="h-8 w-auto rounded-md bg-[#003b2b] px-3 py-1" priority />
            </div>
            <div className="mx-auto mb-5 flex h-12 w-12 items-center justify-center rounded-full bg-[#e8f4ef] text-[#006953]">
              <span className="material-symbols-outlined animate-spin text-[24px]">progress_activity</span>
            </div>
            <p className="mb-2 text-[11px] font-bold uppercase tracking-[0.16em] text-[#00875a]">HUKI · BẢO TRÌ HỆ THỐNG</p>
            <h2 className="font-editorial text-xl font-bold tracking-tight text-[#17201f] sm:text-2xl">
              Đang chuyển đến trang bảo trì
            </h2>
            <p className="mx-auto mt-2 max-w-sm text-sm leading-6 text-[#66716d]">
              Bạn sẽ được chuyển hướng tự động trong giây lát.
            </p>
          </div>
        </div>
      );
    }
  }

  // 2. Standalone Maintenance Page
  if (isMaintenanceRoute) {
    return <>{children}</>;
  }

  // 3. Super Admin redirected away from /seller or /shipper
  if (hasMounted && !isLoading && isLoggedIn && isAdminUser && isForbiddenPortalForAdmin) {
    return (
      <>
        <Toast />
        <div className="min-h-screen w-full bg-[#003B2B] text-white flex flex-col items-center justify-center p-6 text-center select-none font-sans">
          <div className="w-16 h-16 rounded-2xl bg-white/10 border border-white/20 flex items-center justify-center mb-4 shadow-xl">
            <span className="material-symbols-outlined text-[36px] text-amber-300 animate-pulse">admin_panel_settings</span>
          </div>
          <div className="flex items-center gap-2 mb-2">
            <HukiLogo variant="mint" className="h-6 w-auto" />
            <span className="bg-amber-400 text-zinc-950 text-[9px] font-black uppercase px-2 py-0.5 rounded-full tracking-wider font-sans">
              SUPER ADMIN
            </span>
          </div>
          <h2 className="text-base font-bold text-white mb-1">Cổng Quản Trị Hệ Thống Tối Cao</h2>
          <p className="text-xs text-white/70 max-w-sm mb-5">
            Tài khoản Quản trị viên sàn chỉ điều hành qua Bảng Quản Trị (/admin) hoặc trải nghiệm Store (/), không truy cập cổng đối tác riêng lẻ. Đang chuyển hướng bạn về Bảng Quản Trị Admin...
          </p>
          <div className="flex items-center gap-2 px-4 py-2 rounded-xl bg-white/10 text-xs font-semibold text-emerald-200 border border-white/10">
            <span className="w-4 h-4 border-2 border-amber-300 border-t-transparent rounded-full animate-spin" />
            <span>Đang chuyển về Cổng Admin...</span>
          </div>
        </div>
      </>
    );
  }

  // 4. Shipper redirected to /shipper
  if (hasMounted && !isLoading && isLoggedIn && isShipperUser && !pathname.startsWith('/shipper')) {
    return (
      <>
        <Toast />
        <div className="min-h-screen w-full bg-[#003B2B] text-white flex flex-col items-center justify-center p-6 text-center select-none font-sans">
          <div className="w-16 h-16 rounded-2xl bg-white/10 border border-white/20 flex items-center justify-center mb-4 shadow-xl">
            <span className="material-symbols-outlined text-[36px] text-emerald-300 animate-pulse">local_shipping</span>
          </div>
          <div className="flex items-center gap-2 mb-2">
            <HukiLogo variant="mint" className="h-6 w-auto" />
            <span className="bg-amber-400 text-zinc-950 text-[9px] font-black uppercase px-2 py-0.5 rounded-full tracking-wider font-sans">
              EXPRESS 3PL
            </span>
          </div>
          <h2 className="text-base font-bold text-white mb-1">Cổng Quản Trị Vận Hành Bưu Tá</h2>
          <p className="text-xs text-white/70 max-w-sm mb-5">
            Tài khoản bưu tá không sử dụng giao diện cửa hàng. Đang chuyển hướng bạn trực tiếp vào Bảng Điều Hành HuKi Express...
          </p>
          <div className="flex items-center gap-2 px-4 py-2 rounded-xl bg-white/10 text-xs font-semibold text-emerald-200 border border-white/10">
            <span className="w-4 h-4 border-2 border-emerald-300 border-t-transparent rounded-full animate-spin" />
            <span>Đang vào ca vận hành...</span>
          </div>
        </div>
      </>
    );
  }

  // Non-store routes that have their own specialized standalone layout
  const isAuthRoute = pathname.startsWith('/auth');
  const isSellerRoute = pathname.startsWith('/seller');
  const isShipperRoute = pathname.startsWith('/shipper');
  const isReaderRoute =
    pathname.startsWith('/reader') ||
    pathname.startsWith('/read') ||
    /^\/library\/[^/]+/.test(pathname);
  const isInvoiceRoute = pathname.includes('/invoice');
  const isMessagesRoute = pathname.startsWith('/account/messages') || pathname.startsWith('/messages');
  const isOnboardingRoute = pathname.startsWith('/onboarding') || pathname.startsWith('/welcome');

  const drainBanner = hasMounted && maintenanceState.isDrain && !isAdminRoute && (
    <div className="bg-amber-500 text-slate-950 font-sans px-4 py-2.5 flex items-center justify-between text-xs font-bold sticky top-0 z-[9999] shadow-lg border-b border-amber-600 animate-pulse">
      <div className="flex items-center gap-2">
        <span className="material-symbols-outlined text-base">timer</span>
        <span>
          CẢNH BÁO BẢO TRÌ HỆ THỐNG: Sàn HuKi sẽ tạm dừng sau {Math.floor(maintenanceState.drainSec / 60)} phút {maintenanceState.drainSec % 60} giây để nâng cấp máy chủ. Quý khách vui lòng hoàn tất giao dịch!
        </span>
      </div>
      <span className="shrink-0 text-[11px] bg-slate-950 text-amber-300 font-mono px-2.5 py-0.5 rounded-full uppercase tracking-wider font-black">
        {Math.floor(maintenanceState.drainSec / 60)}:{String(maintenanceState.drainSec % 60).padStart(2, '0')}
      </span>
    </div>
  );

  if (isAuthRoute || isSellerRoute || isAdminRoute || isShipperRoute || isReaderRoute || isInvoiceRoute || isMessagesRoute || isOnboardingRoute) {
    return (
      <>
        <Toast />
        {drainBanner}
        <AccountPendingDeletionModal />
        {children}
      </>
    );
  }

  // Wrap all Store & Community & Account pages in AppLayout (StoreHeader + HierarchicalSidebar + StoreFooter)
  return (
    <>
      <Toast />
      {drainBanner}
      <AccountPendingDeletionModal />
      <AppLayout>{children}</AppLayout>
    </>
  );
}
