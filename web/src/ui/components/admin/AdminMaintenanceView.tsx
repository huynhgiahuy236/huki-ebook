"use client";

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { maintenanceService, SystemMaintenanceConfig } from '@/ui/services/maintenanceService';
import CustomModal from '@/ui/components/common/CustomModal';
import { useToast } from '@/ui/context/ToastContext';

export default function AdminMaintenanceView() {
  const [config, setConfig] = useState<SystemMaintenanceConfig>(maintenanceService.getConfig());
  const [drainMinutes, setDrainMinutes] = useState<number>(5);
  const [reasonInput, setReasonInput] = useState<string>(config.reason);
  const [endTimeInput, setEndTimeInput] = useState<string>(
    config.scheduledEndTime ? config.scheduledEndTime.slice(0, 16) : ''
  );
  const [hotlineInput, setHotlineInput] = useState<string>(config.supportHotline);
  const [emailInput, setEmailInput] = useState<string>(config.supportEmail);
  const [adminNotifyEmailInput, setAdminNotifyEmailInput] = useState<string>(config.adminNotifyEmail || 'adminhuki@gmail.com');
  const [whitelistInput, setWhitelistInput] = useState<string>(config.whitelistIps.join(', '));
  const [allowOfflineDrm, setAllowOfflineDrm] = useState<boolean>(config.allowOfflineDrm);
  const [allowShipperCod, setAllowShipperCod] = useState<boolean>(config.allowShipperOfflineCod);

  // Scheduled Timer states
  const [remainingScheduleSec, setRemainingScheduleSec] = useState<number>(0);
  const [schedulePresetMinutes, setSchedulePresetMinutes] = useState<number>(15);
  const [scheduleCustomTime, setScheduleCustomTime] = useState<string>('');
  const [scheduleMode, setScheduleMode] = useState<'GRACEFUL' | 'IMMEDIATE'>('GRACEFUL');
  const [scheduleDrainMinutes, setScheduleDrainMinutes] = useState<number>(5);
  const [scheduleReasonInput, setScheduleReasonInput] = useState<string>('Nâng cấp cụm máy chủ và bảo mật định kỳ');

  // Modal confirmations & 5s safety cooldown
  const [isBlackoutModalOpen, setIsBlackoutModalOpen] = useState(false);
  const [isDrainModalOpen, setIsDrainModalOpen] = useState(false);
  const [isRestoreModalOpen, setIsRestoreModalOpen] = useState(false);
  const [modalCooldownSec, setModalCooldownSec] = useState<number>(0);
  const { showToast } = useToast();

  useEffect(() => {
    if (!isBlackoutModalOpen && !isDrainModalOpen) {
      setModalCooldownSec(0);
      return;
    }
    setModalCooldownSec(5);
    const cd = setInterval(() => {
      setModalCooldownSec((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(cd);
  }, [isBlackoutModalOpen, isDrainModalOpen]);

  // Remaining drain time
  const [remainingDrainSec, setRemainingDrainSec] = useState<number>(0);
  const [mounted, setMounted] = useState<boolean>(false);

  // Sync state
  useEffect(() => {
    setMounted(true);
    void maintenanceService.syncFromServer();
    const handleUpdate = () => {
      const current = maintenanceService.getConfig();
      setConfig(current);
      setReasonInput(current.reason);
      setHotlineInput(current.supportHotline);
      setEmailInput(current.supportEmail);
      setWhitelistInput(current.whitelistIps.join(', '));
      setAllowOfflineDrm(current.allowOfflineDrm);
      setAllowShipperCod(current.allowShipperOfflineCod);
      if (current.scheduledEndTime) {
        setEndTimeInput(current.scheduledEndTime.slice(0, 16));
      }
    };

    window.addEventListener('huki_system_maintenance_changed', handleUpdate);
    const interval = setInterval(() => {
      if (maintenanceService.isUnderGracefulDrain()) {
        setRemainingDrainSec(maintenanceService.getRemainingDrainSeconds());
      } else {
        setRemainingDrainSec(0);
      }
      setRemainingScheduleSec(maintenanceService.getRemainingScheduleSeconds());
    }, 1000);

    return () => {
      window.removeEventListener('huki_system_maintenance_changed', handleUpdate);
      clearInterval(interval);
    };
  }, []);

  const showNotification = (msg: string) => {
    showToast({
      type: 'success',
      title: 'Cập nhật hệ thống',
      message: msg,
    });
  };

  const showError = (msg: string) => {
    showToast({
      type: 'error',
      title: 'Không thể cập nhật hệ thống',
      message: msg,
    });
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const ips = whitelistInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    try {
      const updated = await maintenanceService.updateConfig({
        reason: reasonInput,
        scheduledEndTime: endTimeInput ? new Date(endTimeInput).toISOString() : undefined,
        supportHotline: hotlineInput,
        supportEmail: emailInput,
        adminNotifyEmail: adminNotifyEmailInput,
        whitelistIps: ips,
        allowOfflineDrm,
        allowShipperOfflineCod: allowShipperCod,
      });

      setConfig(updated);
      showNotification('Đã cập nhật các thông số kỹ thuật bảo trì thành công!');
    } catch (error) {
      console.error('[AdminMaintenanceView] Failed to save maintenance settings.', error);
      showError('Không thể lưu cấu hình. Vui lòng kiểm tra quyền quản trị và kết nối máy chủ.');
    }
  };

  const handleTriggerInstantBlackout = async () => {
    try {
      const updated = await maintenanceService.activateInstantBlackout({
        reason: reasonInput,
        scheduledEndTime: endTimeInput ? new Date(endTimeInput).toISOString() : undefined,
        updatedBy: 'Admin Trung Tâm',
      });
      setConfig(updated);
      setIsBlackoutModalOpen(false);
      showNotification('Đã bật chế độ bảo trì khẩn cấp.');
    } catch (error: any) {
      console.error('[AdminMaintenanceView] Failed to activate maintenance blackout.', error);
      showError(error?.message || 'Không thể bật bảo trì. Cấu hình chưa được lưu vào máy chủ.');
    }
  };

  const handleTriggerGracefulDrain = async () => {
    try {
      const updated = await maintenanceService.activateGracefulDrain({
        drainDurationMinutes: drainMinutes,
        reason: reasonInput,
        scheduledEndTime: endTimeInput ? new Date(endTimeInput).toISOString() : undefined,
        updatedBy: 'Admin Trung Tâm',
      });
      setConfig(updated);
      setIsDrainModalOpen(false);
      showNotification('Đã bắt đầu xả tải trước khi bảo trì.');
    } catch (error: any) {
      console.error('[AdminMaintenanceView] Failed to start graceful maintenance.', error);
      showError(error?.message || 'Không thể bắt đầu bảo trì. Cấu hình chưa được lưu vào máy chủ.');
    }
  };

  const handleRestoreSystem = async () => {
    try {
      const updated = await maintenanceService.deactivateMaintenance('Admin Trung Tâm');
      setConfig(updated);
      setIsRestoreModalOpen(false);
      showNotification('Đã khôi phục hệ thống.');
    } catch (error) {
      console.error('[AdminMaintenanceView] Failed to restore the system.', error);
      showError('Không thể khôi phục hệ thống. Vui lòng thử lại sau.');
    }
  };

  const handleSaveSchedule = async () => {
    let targetStartMs: number;
    if (scheduleCustomTime) {
      targetStartMs = new Date(scheduleCustomTime).getTime();
    } else {
      targetStartMs = Date.now() + schedulePresetMinutes * 60 * 1000;
    }

    if (!Number.isFinite(targetStartMs) || targetStartMs <= Date.now()) {
      showError('Thời gian hẹn giờ phải hợp lệ và lớn hơn thời điểm hiện tại.');
      return;
    }

    try {
      const updated = await maintenanceService.scheduleMaintenance({
        scheduledStartTime: new Date(targetStartMs).toISOString(),
        scheduledEndTime: endTimeInput ? new Date(endTimeInput).toISOString() : undefined,
        drainMinutes: scheduleDrainMinutes,
        reason: scheduleReasonInput.trim() || 'Bảo trì nâng cấp hệ thống định kỳ',
        mode: scheduleMode,
        updatedBy: 'Admin Trung Tâm',
      });

      setConfig(updated);
      showNotification('ĐÃ THIẾT LẬP LỊCH HẸN GIỜ BẢO TRÌ TỰ ĐỘNG THÀNH CÔNG!');
    } catch (error) {
      console.error('[AdminMaintenanceView] Failed to schedule maintenance.', error);
      showError('Không thể lưu lịch bảo trì. Vui lòng thử lại sau.');
    }
  };

  const handleCancelSchedule = async () => {
    try {
      const updated = await maintenanceService.cancelScheduledMaintenance('Admin Trung Tâm');
      setConfig(updated);
      showNotification('Đã hủy lịch hẹn giờ bảo trì hệ thống.');
    } catch (error) {
      console.error('[AdminMaintenanceView] Failed to cancel maintenance schedule.', error);
      showError('Không thể hủy lịch bảo trì. Vui lòng thử lại sau.');
    }
  };

  const isUnderDrain = maintenanceService.isUnderGracefulDrain();
  const isFullBlackout = maintenanceService.isMaintenanceActive();

  return (
    <div className="flex flex-col gap-6 w-full max-w-[1600px] mx-auto pb-12 font-sans animate-in fade-in duration-200">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-black text-slate-900 tracking-tight">
              Bảo Trì Hệ Thống & Kill-Switch Khẩn Cấp
            </h1>
            <span className="px-2.5 py-0.5 rounded-full text-xs font-bold uppercase tracking-wider bg-slate-100 text-slate-700 border border-slate-200">
              VẬN HÀNH NỀN TẢNG
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Điều khiển ngắt khẩn cấp toàn diện sàn thương mại điện tử, bảo vệ giao dịch tiền tệ và điều hướng người dùng.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <Link
            href="/maintenance"
            target="_blank"
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-white text-slate-700 hover:text-slate-900 border border-slate-200 hover:border-slate-300 shadow-sm transition-colors"
          >
            <span className="material-symbols-outlined text-sm">visibility</span>
            <span>Xem Trang Bảo Trì</span>
          </Link>

        </div>
      </div>

      {/* Live System Status Banner */}
      <div
        className={`rounded-2xl p-6 border transition-all shadow-sm ${
          isFullBlackout
            ? 'bg-rose-950/10 border-rose-300 text-rose-950'
            : isUnderDrain
            ? 'bg-amber-950/10 border-amber-300 text-amber-950'
            : 'bg-emerald-950/5 border-emerald-200 text-emerald-950'
        }`}
      >
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
          <div className="flex items-start gap-4">
            <div
              className={`w-14 h-14 rounded-2xl flex items-center justify-center shrink-0 shadow-md ${
                isFullBlackout
                  ? 'bg-rose-600 text-white animate-pulse'
                  : isUnderDrain
                  ? 'bg-amber-500 text-white animate-bounce'
                  : 'bg-emerald-600 text-white'
              }`}
            >
              <span className="material-symbols-outlined text-3xl">
                {isFullBlackout ? 'power_settings_new' : isUnderDrain ? 'hourglass_top' : 'cloud_done'}
              </span>
            </div>

            <div>
              <div className="flex items-center gap-2 mb-1">
                <span className="text-xs font-black uppercase tracking-widest text-slate-500">
                  TRẠNG THÁI NỀN TẢNG
                </span>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-xs font-black uppercase tracking-wider ${
                    isFullBlackout
                      ? 'bg-rose-600 text-white'
                      : isUnderDrain
                      ? 'bg-amber-500 text-white'
                      : 'bg-emerald-600 text-white'
                  }`}
                >
                  {isFullBlackout
                    ? 'BẢO TRÌ TOÀN SÀN (BLACKOUT)'
                    : isUnderDrain
                    ? 'ĐANG XẢ LƯU LƯỢNG (GRACEFUL DRAIN)'
                    : '100% HOẠT ĐỘNG BÌNH THƯỜNG'}
                </span>
              </div>

              <h2 className="text-lg font-bold text-slate-900">
                {isFullBlackout
                  ? 'Hệ thống đang ngắt kết nối công khai để bảo trì'
                  : isUnderDrain
                  ? `Hệ thống sẽ ngắt kết nối sau: ${Math.floor(remainingDrainSec / 60)} phút ${
                      remainingDrainSec % 60
                    } giây`
                  : 'Tất cả các dịch vụ (Store, Khách hàng, Bưu tá, Shop) đang sẵn sàng'}
              </h2>

              <p className="text-xs text-slate-600 mt-1 max-w-2xl leading-relaxed">
                {isFullBlackout
                  ? 'Mọi người dùng truy cập web đều được tự động chuyển hướng đến /maintenance. Chỉ quản trị viên đã đăng nhập và được xác thực mới có thể tiếp tục.'
                  : isUnderDrain
                  ? 'Cảnh báo bảo trì đang được phát toàn diện tới mọi màn hình. Sau khi đồng hồ đếm ngược kết thúc, hệ thống sẽ tự động chuyển sang chế độ Blackout hoàn toàn.'
                  : 'Hệ thống đang phục vụ bình thường. Các bộ đệm webhook thanh toán và quy trình bảo vệ sẵn sàng hoạt động khi có lệnh ngắt khẩn cấp.'}
              </p>
            </div>
          </div>

          {/* Quick Action Buttons */}
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {config.isActive ? (
              <button
                type="button"
                onClick={() => setIsRestoreModalOpen(true)}
                className="px-5 py-2.5 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-500 text-white shadow-md shadow-emerald-600/30 flex items-center gap-2 transition-transform active:scale-95"
              >
                <span className="material-symbols-outlined text-base">restore</span>
                <span>Khôi Phục Toàn Hệ Thống</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => setIsDrainModalOpen(true)}
                  className="px-4 py-2.5 rounded-xl text-xs font-bold bg-amber-500 hover:bg-amber-400 text-slate-950 shadow-md shadow-amber-500/20 flex items-center gap-1.5 transition-transform active:scale-95"
                >
                  <span className="material-symbols-outlined text-base">hourglass_empty</span>
                  <span>Xả Êm Dịu (3-5 Phút)</span>
                </button>

                <button
                  type="button"
                  onClick={() => setIsBlackoutModalOpen(true)}
                  className="px-4 py-2.5 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-500 text-white shadow-md shadow-rose-600/30 flex items-center gap-1.5 transition-transform active:scale-95"
                >
                  <span className="material-symbols-outlined text-base">emergency</span>
                  <span>Tắt Khẩn Cấp (Blackout Tức Thì)</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Scheduled Maintenance Panel */}
      {!config.isActive && config.scheduledStartTime ? (
        <div className="rounded-2xl p-5 border border-amber-300 bg-amber-50/70 text-amber-950 shadow-sm flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div
              className="w-12 h-12 rounded-xl bg-amber-500 text-white flex items-center justify-center shrink-0 shadow-xs animate-spin"
              style={{ animationDuration: '6s' }}
            >
              <span className="material-symbols-outlined text-2xl">alarm</span>
            </div>
            <div>
              <div className="flex items-center gap-2 mb-0.5">
                <span className="px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-amber-200 text-amber-900 border border-amber-300">
                  ĐANG HẸN GIỜ TỰ ĐỘNG
                </span>
                <span className="text-xs text-slate-500 font-medium" suppressHydrationWarning>
                  Kích hoạt lúc: {mounted && config.scheduledStartTime ? new Date(config.scheduledStartTime).toLocaleString('vi-VN') : '--:--'}
                </span>
              </div>
              <h3 className="text-base font-bold text-slate-900" suppressHydrationWarning>
                Sàn sẽ tự động tắt sau: {Math.floor(remainingScheduleSec / 3600)} giờ {Math.floor((remainingScheduleSec % 3600) / 60)} phút {remainingScheduleSec % 60} giây
              </h3>
              <p className="text-xs text-slate-600 mt-0.5">
                Chế độ: <strong className="text-slate-800">{config.scheduledMode === 'IMMEDIATE' ? 'Ngắt tức thì (Blackout)' : `Xả êm dịu (${config.drainDurationMinutes} phút)`}</strong> — Lý do: {config.reason}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 self-end md:self-auto shrink-0">
            <button
              type="button"
              onClick={handleCancelSchedule}
              className="px-3.5 py-2 rounded-xl text-xs font-bold bg-white text-rose-700 hover:bg-rose-50 border border-rose-200 shadow-2xs transition-colors cursor-pointer"
            >
              Hủy Lịch Hẹn Giờ
            </button>
            <button
              type="button"
              onClick={() => {
                if (config.scheduledMode === 'IMMEDIATE') {
                  handleTriggerInstantBlackout();
                } else {
                  handleTriggerGracefulDrain();
                }
              }}
              className="px-4 py-2 rounded-xl text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white shadow-xs transition-colors cursor-pointer"
            >
              Kích Hoạt Ngay
            </button>
          </div>
        </div>
      ) : !config.isActive ? (
        <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-sm">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3 mb-4">
            <div className="flex items-center gap-2">
              <span className="material-symbols-outlined text-amber-600 text-xl">schedule</span>
              <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wider">
                Lên Lịch Hẹn Giờ Bảo Trì & Tự Động Tắt Sàn
              </h3>
            </div>
            <span className="text-[11px] font-bold text-slate-500 bg-slate-100 px-2 py-0.5 rounded-full">
              TỰ ĐỘNG KÍCH HOẠT KHI ĐẾN GIỜ
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Column 1: Presets & Custom Time */}
            <div className="space-y-2.5">
              <label className="block text-xs font-bold text-slate-700">
                Chọn Thời Gian Tự Động Tắt:
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                {[15, 30, 60, 120].map((mins) => (
                  <button
                    key={mins}
                    type="button"
                    onClick={() => {
                      setSchedulePresetMinutes(mins);
                      setScheduleCustomTime('');
                    }}
                    className={`py-2 px-2.5 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                      !scheduleCustomTime && schedulePresetMinutes === mins
                        ? 'bg-[#003B2B] text-white border-[#003B2B] shadow-2xs'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {mins < 60 ? `+${mins} Phút` : `+${mins / 60} Giờ`}
                  </button>
                ))}
              </div>

              <div>
                <span className="text-[11px] text-slate-400 block mb-1">Hoặc thời điểm cụ thể:</span>
                <input
                  type="datetime-local"
                  value={scheduleCustomTime}
                  onChange={(e) => setScheduleCustomTime(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-xs focus:outline-none focus:border-emerald-600 focus:bg-white"
                />
              </div>
            </div>

            {/* Column 2: Mode & Reason */}
            <div className="space-y-2.5 md:col-span-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Chế Độ Khi Đến Giờ:
                  </label>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setScheduleMode('GRACEFUL')}
                      className={`flex-1 p-2 rounded-xl border text-xs font-bold transition-all text-left flex items-center gap-1.5 cursor-pointer ${
                        scheduleMode === 'GRACEFUL'
                          ? 'bg-amber-50 border-amber-300 text-amber-900 shadow-2xs'
                          : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      <span className="material-symbols-outlined text-base text-amber-600">hourglass_top</span>
                      <span>Xả êm dịu (5 Phút)</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setScheduleMode('IMMEDIATE')}
                      className={`flex-1 p-2 rounded-xl border text-xs font-bold transition-all text-left flex items-center gap-1.5 cursor-pointer ${
                        scheduleMode === 'IMMEDIATE'
                          ? 'bg-rose-50 border-rose-300 text-rose-900 shadow-2xs'
                          : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      <span className="material-symbols-outlined text-base text-rose-600">emergency</span>
                      <span>Ngắt ngay tức thì</span>
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Thời Gian Dự Kiến Hoàn Tất:
                  </label>
                  <input
                    type="datetime-local"
                    value={endTimeInput}
                    onChange={(e) => setEndTimeInput(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-xs focus:outline-none focus:border-emerald-600 focus:bg-white"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Lý Do / Thông Báo Lên Lịch Gửi Khách Hàng & Đối Tác:
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={scheduleReasonInput}
                    onChange={(e) => setScheduleReasonInput(e.target.value)}
                    placeholder="VD: Nâng cấp cụm máy chủ và bảo mật định kỳ..."
                    className="flex-1 px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs focus:outline-none focus:border-emerald-600 focus:bg-white"
                  />
                  <button
                    type="button"
                    onClick={handleSaveSchedule}
                    className="px-5 py-2 bg-[#003B2B] hover:bg-[#00281D] text-white text-xs font-bold rounded-xl shadow-xs transition-transform active:scale-95 cursor-pointer whitespace-nowrap flex items-center gap-1.5"
                  >
                    <span className="material-symbols-outlined text-[16px]">alarm_on</span>
                    <span>Thiết Lập Lịch Hẹn</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* Settings Form (Clean, Plain Vietnamese + Collapsible Technical Details) */}
      <form onSubmit={handleSaveSettings} className="bg-white rounded-2xl p-6 border border-slate-200 shadow-sm space-y-5">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wider flex items-center gap-2">
              <span className="material-symbols-outlined text-emerald-700">edit_notifications</span>
              <span>Nội Dung Thông Báo Bảo Trì (Hiển Thị Cho Khách Hàng)</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Thông điệp, thời gian mở lại dự kiến và kênh hỗ trợ sẽ hiển thị trực tiếp trên trang /maintenance khi sàn tạm ngưng.
            </p>
          </div>
          <span className="text-[11px] text-slate-400 shrink-0" suppressHydrationWarning>
            Cập nhật: {mounted && config.updatedAt ? new Date(config.updatedAt).toLocaleTimeString('vi-VN') : '--:--'} ({config.updatedBy})
          </span>
        </div>

        {/* Maintenance Reason */}
        <div>
          <label className="block text-xs font-bold text-slate-700 mb-1.5">
            Thông Điệp / Lý Do Bảo Trì
          </label>
          <textarea
            value={reasonInput}
            onChange={(e) => setReasonInput(e.target.value)}
            rows={2}
            className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-900 text-xs focus:outline-none focus:border-emerald-600 focus:bg-white transition-all leading-relaxed"
            placeholder="Ví dụ: Hệ thống HuKi đang nâng cấp máy chủ định kỳ và sẽ sớm hoạt động trở lại..."
            required
          />
        </div>

        {/* Scheduled End Time & Drain Duration & Hotline & Email */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              Dự Kiến Hoàn Tất Lúc
            </label>
            <input
              type="datetime-local"
              value={endTimeInput}
              onChange={(e) => setEndTimeInput(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-900 text-xs focus:outline-none focus:border-emerald-600 focus:bg-white"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              Thời Gian Xả Êm Dịu (Phút)
            </label>
            <select
              value={drainMinutes}
              onChange={(e) => setDrainMinutes(Number(e.target.value))}
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-900 text-xs focus:outline-none focus:border-emerald-600 focus:bg-white"
            >
              <option value={3}>3 Phút (Cấp tốc)</option>
              <option value={5}>5 Phút (Khuyến nghị chuẩn sàn)</option>
              <option value={10}>10 Phút (Bảo trì quy mô lớn)</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              Hotline Hỗ Trợ Khẩn
            </label>
            <input
              type="text"
              value={hotlineInput}
              onChange={(e) => setHotlineInput(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-900 text-xs focus:outline-none focus:border-emerald-600 focus:bg-white"
              placeholder="1900 6868"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              Email CSKH Tiếp Nhận
            </label>
            <input
              type="email"
              value={emailInput}
              onChange={(e) => setEmailInput(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-900 text-xs focus:outline-none focus:border-emerald-600 focus:bg-white"
              placeholder="hotro@huki.vn"
            />
          </div>

          <div className="md:col-span-2">
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              Email Admin Nhận Master Bypass Key (Tự động gửi Key khi bật bảo trì)
            </label>
            <input
              type="email"
              value={adminNotifyEmailInput}
              onChange={(e) => setAdminNotifyEmailInput(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-900 text-xs focus:outline-none focus:border-emerald-600 focus:bg-white"
              placeholder="adminhuki@gmail.com"
            />
          </div>
        </div>

        {/* Collapsible Technical & Bypass Settings */}
        <details className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
          <summary className="cursor-pointer text-xs font-bold text-slate-700 flex items-center gap-2 select-none">
            <span className="material-symbols-outlined text-base text-slate-500">settings_applications</span>
            <span>Cài Đặt Kỹ Thuật Nâng Cao (IP Whitelist &amp; Bảo Vệ Offline)</span>
          </summary>

          <div className="mt-4 space-y-4">
            <div className="grid grid-cols-1 gap-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Danh Sách IP Whitelist (Cách nhau dấu phẩy)
                </label>
                <input
                  type="text"
                  value={whitelistInput}
                  onChange={(e) => setWhitelistInput(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-slate-200 text-slate-900 font-mono text-xs focus:outline-none focus:border-emerald-600"
                  placeholder="127.0.0.1, 192.168.1.1"
                />
              </div>
            </div>

            <p className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs leading-relaxed text-emerald-900">
              Khóa truy cập khẩn cấp được cấu hình riêng trên máy chủ bằng biến
              <code className="mx-1 font-mono font-bold">MAINTENANCE_BYPASS_KEY</code>;
              khóa không được lưu hoặc hiển thị trong trình duyệt.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="flex items-center gap-3 p-3 rounded-xl bg-white border border-slate-200 cursor-pointer hover:bg-slate-50 transition-colors">
                <input
                  type="checkbox"
                  checked={allowOfflineDrm}
                  onChange={(e) => setAllowOfflineDrm(e.target.checked)}
                  className="w-4 h-4 rounded text-emerald-600 focus:ring-emerald-500"
                />
                <div>
                  <p className="text-xs font-bold text-slate-900">Cho phép đọc Offline Ebook DRM</p>
                  <p className="text-[10px] text-slate-500">Độc giả tiếp tục đọc sách đã lưu trong bộ nhớ máy</p>
                </div>
              </label>

              <label className="flex items-center gap-3 p-3 rounded-xl bg-white border border-slate-200 cursor-pointer hover:bg-slate-50 transition-colors">
                <input
                  type="checkbox"
                  checked={allowShipperCod}
                  onChange={(e) => setAllowShipperCod(e.target.checked)}
                  className="w-4 h-4 rounded text-emerald-600 focus:ring-emerald-500"
                />
                <div>
                  <p className="text-xs font-bold text-slate-900">Cho phép Bưu tá ghi nhận COD Offline</p>
                  <p className="text-[10px] text-slate-500">Bưu tá lưu cuốc giao trên app và đồng bộ khi mở sàn</p>
                </div>
              </label>
            </div>
          </div>
        </details>

        {/* Submit */}
        <div className="flex justify-end pt-2">
          <button
            type="submit"
            className="px-5 py-2.5 rounded-xl text-xs font-bold bg-[#003B2B] hover:bg-[#00281D] text-white shadow-sm flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <span className="material-symbols-outlined text-sm">save</span>
            <span>Lưu Cấu Hình Thông Báo</span>
          </button>
        </div>
      </form>

      {/* Confirmation Modal 1: Instant Blackout */}
      <CustomModal
        isOpen={isBlackoutModalOpen}
        onClose={() => setIsBlackoutModalOpen(false)}
        title="XÁC NHẬN BẬT BẢO TRÌ KHẨN CẤP (BLACKOUT)"
      >
        <div className="space-y-4 px-5 pb-5 pt-1 text-xs text-slate-700">
          <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 flex items-start gap-2.5">
            <span className="material-symbols-outlined shrink-0 text-xl text-rose-600 mt-0.5">warning</span>
            <div>
              <p className="font-bold">Hành động này sẽ ngắt toàn bộ truy cập ngay lập tức!</p>
              <p className="mt-1 leading-relaxed">
                Tất cả khách hàng, người bán và bưu tá sẽ bị ngắt kết nối và điều hướng ngay về trang <strong>/maintenance</strong>. Mọi thao tác quay lại URL hoặc bấm mũi tên Back/Up đều bị vô hiệu hóa.
              </p>
            </div>
          </div>

          <p className="leading-relaxed">
            Hệ thống đảm bảo: Cổng lắng nghe Webhook thanh toán (<code className="bg-slate-100 px-1 py-0.5 rounded">/api/payments/webhook/*</code>) và phiên làm việc Quản trị viên Admin với Master Key vẫn hoạt động bình thường.
          </p>

          <div className="flex justify-end items-center gap-2.5 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setIsBlackoutModalOpen(false)}
              className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
            >
              Hủy Bỏ
            </button>
            <button
              type="button"
              disabled={modalCooldownSec > 0}
              onClick={handleTriggerInstantBlackout}
              className={`px-4 py-2 rounded-xl text-xs font-bold text-white flex items-center gap-1.5 transition-all ${
                modalCooldownSec > 0
                  ? 'bg-rose-300 cursor-not-allowed'
                  : 'bg-rose-600 hover:bg-rose-500 shadow-md shadow-rose-600/30 cursor-pointer'
              }`}
            >
              <span className="material-symbols-outlined text-sm">power_settings_new</span>
              <span>
                {modalCooldownSec > 0
                  ? `Xác nhận lại sau ${modalCooldownSec}s...`
                  : 'Kích Hoạt Blackout Ngay'}
              </span>
            </button>
          </div>
        </div>
      </CustomModal>

      {/* Confirmation Modal 2: Graceful Drain */}
      <CustomModal
        isOpen={isDrainModalOpen}
        onClose={() => setIsDrainModalOpen(false)}
        title="XÁC NHẬN KÍCH HOẠT XẢ LƯU LƯỢNG ÊM DỊU"
      >
        <div className="space-y-4 px-5 pb-5 pt-1 text-xs text-slate-700">
          <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 flex items-start gap-2.5">
            <span className="material-symbols-outlined shrink-0 text-xl text-amber-600 mt-0.5">timer</span>
            <div>
              <p className="font-bold">Đếm ngược {drainMinutes} phút trước khi khóa toàn sàn</p>
              <p className="mt-1 leading-relaxed">
                Hệ thống sẽ gửi cảnh báo khẩn cấp đến toàn bộ màn hình người dùng, người bán và bưu tá để hoàn tất các giao dịch đang dở dang. Sau khi hết {drainMinutes} phút, sàn sẽ tự động ngắt kết nối.
              </p>
            </div>
          </div>

          <div className="flex justify-end items-center gap-2.5 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setIsDrainModalOpen(false)}
              className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
            >
              Hủy Bỏ
            </button>
            <button
              type="button"
              disabled={modalCooldownSec > 0}
              onClick={handleTriggerGracefulDrain}
              className={`px-4 py-2 rounded-xl text-xs font-bold text-slate-950 flex items-center gap-1.5 transition-all ${
                modalCooldownSec > 0
                  ? 'bg-amber-200 text-amber-800 cursor-not-allowed'
                  : 'bg-amber-500 hover:bg-amber-400 shadow-md shadow-amber-500/20 cursor-pointer'
              }`}
            >
              <span className="material-symbols-outlined text-sm">play_arrow</span>
              <span>
                {modalCooldownSec > 0
                  ? `Xác nhận lại sau ${modalCooldownSec}s...`
                  : `Bắt Đầu Đếm Ngược Xả ${drainMinutes} Phút`}
              </span>
            </button>
          </div>
        </div>
      </CustomModal>

      {/* Confirmation Modal 3: Restore */}
      <CustomModal
        isOpen={isRestoreModalOpen}
        onClose={() => setIsRestoreModalOpen(false)}
        title="XÁC NHẬN KHÔI PHỤC TOÀN HỆ THỐNG"
      >
        <div className="space-y-4 px-5 pb-5 pt-1 text-xs text-slate-700">
          <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 flex items-start gap-2.5">
            <span className="material-symbols-outlined shrink-0 text-xl text-emerald-600 mt-0.5">check_circle</span>
            <div>
              <p className="font-bold">Mở khóa toàn sàn và đưa người dùng trở lại hoạt động bình thường</p>
              <p className="mt-1 leading-relaxed">
                Người dùng tại trang /maintenance sẽ được thông báo và tự động trở về trang chủ. Thông báo hoàn tất bảo trì sẽ được gửi đồng loạt qua In-App notification.
              </p>
            </div>
          </div>

          <div className="flex justify-end items-center gap-2.5 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setIsRestoreModalOpen(false)}
              className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
            >
              Hủy Bỏ
            </button>
            <button
              type="button"
              onClick={handleRestoreSystem}
              className="px-4 py-2 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-500 text-white shadow-md shadow-emerald-600/30 flex items-center gap-1.5"
            >
              <span className="material-symbols-outlined text-sm">restore</span>
              <span>Xác Nhận Khôi Phục</span>
            </button>
          </div>
        </div>
      </CustomModal>
    </div>
  );
}
