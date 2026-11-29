/**
 * HUKI System Maintenance Service
 * Manages platform-wide maintenance mode, emergency kill-switch, and graceful drain.
 * Syncs seamlessly across tabs via realtimeSyncBus, localStorage, and HTTP cookies.
 */

import { realtimeSyncBus } from './realtimeSyncBus';
import { adminNotificationService } from './adminNotificationService';
import { tokenStorage } from '../api/tokenStorage';

export interface SystemMaintenanceConfig {
  isActive: boolean;
  mode: 'IMMEDIATE' | 'GRACEFUL';
  scheduledStartTime?: string;
  scheduledEndTime?: string;
  scheduledMode?: 'IMMEDIATE' | 'GRACEFUL';
  drainDurationMinutes: number;
  drainStartedAt?: string;
  reason: string;
  affectedRoles: ('ALL' | 'CUSTOMER' | 'SELLER' | 'SHIPPER')[];
  allowOfflineDrm: boolean;
  allowShipperOfflineCod: boolean;
  supportHotline: string;
  supportEmail: string;
  masterBypassKey: string;
  whitelistIps: string[];
  updatedAt: string;
  updatedBy: string;
}

const STORAGE_KEY = 'huki_system_maintenance_config';
const BYPASS_COOKIE_NAME = 'huki_bypass_token';
const ACTIVE_COOKIE_NAME = 'huki_maintenance_active';
const MODE_COOKIE_NAME = 'huki_maintenance_mode';

export const DEFAULT_MAINTENANCE_CONFIG: SystemMaintenanceConfig = {
  isActive: false,
  mode: 'GRACEFUL',
  drainDurationMinutes: 5,
  reason: 'Hệ thống HUKI EBOOK đang thực hiện nâng cấp cơ sở dữ liệu và bảo mật cụm máy chủ thanh toán định kỳ. Chúng tôi sẽ sớm quay trở lại!',
  affectedRoles: ['ALL'],
  allowOfflineDrm: true,
  allowShipperOfflineCod: true,
  supportHotline: '1900 6868',
  supportEmail: 'hotro@huki.vn',
  masterBypassKey: 'HUKI_MASTER_ADMIN_2026',
  whitelistIps: ['127.0.0.1', '::1'],
  updatedAt: '2026-01-01T00:00:00.000Z',
  updatedBy: 'Hệ Thống HuKi',
};

class MaintenanceService {
  private config: SystemMaintenanceConfig = { ...DEFAULT_MAINTENANCE_CONFIG };
  private initialized = false;
  private isSyncing = false;
  private isSaving = false;

  constructor() {
    if (typeof window !== 'undefined') {
      this.init();
    }
  }

  private init() {
    if (this.initialized) return;
    this.initialized = true;

    // Load offline cache first
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored) {
        this.config = { ...DEFAULT_MAINTENANCE_CONFIG, ...JSON.parse(stored) };
      }
    } catch {
      this.config = { ...DEFAULT_MAINTENANCE_CONFIG };
    }

    this.syncCookies();
    this.syncFromServer();

    // Listen to Storage events from other tabs
    window.addEventListener('storage', (e) => {
      if (e.key === STORAGE_KEY && e.newValue) {
        try {
          this.config = { ...DEFAULT_MAINTENANCE_CONFIG, ...JSON.parse(e.newValue) };
          this.syncCookies();
          this.dispatchLocalEvent();
        } catch {}
      }
    });

    // Listen to RealtimeSyncBus
    realtimeSyncBus.subscribe((msg) => {
      if (msg.type === 'SYSTEM_MAINTENANCE_CHANGED') {
        const payload = (msg as any).payload as SystemMaintenanceConfig;
        if (payload) {
          this.config = { ...DEFAULT_MAINTENANCE_CONFIG, ...payload };
          this.syncCookies();
          this.dispatchLocalEvent();
        }
      }
    });

    // Background interval check for scheduled auto-maintenance & server sync (every 4s, visible tab only)
    setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      this.checkScheduledMaintenance();
      void this.syncFromServer();
    }, 4000);

    window.addEventListener('focus', () => {
      void this.syncFromServer();
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        void this.syncFromServer();
      }
    });
  }

  public async syncFromServer(): Promise<SystemMaintenanceConfig> {
    if (typeof window === 'undefined' || this.isSyncing || this.isSaving) return this.config;
    this.isSyncing = true;
    try {
      const token = typeof window !== 'undefined' ? tokenStorage.getAccessToken() : null;
      const headers: Record<string, string> = {};
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const res = await fetch('/api/v1/system/maintenance', { headers, cache: 'no-store' });
      if (res.ok) {
        const json = await res.json();
        const confData = json.data;
        if (confData && typeof confData === 'object') {
          this.config = { ...DEFAULT_MAINTENANCE_CONFIG, ...confData };
          try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(this.config));
          } catch {}
          this.syncCookies();
          this.dispatchLocalEvent();
        }
      }
    } catch {
      // offline fallback to memory config
    } finally {
      this.isSyncing = false;
    }
    return this.config;
  }

  public getConfig(): SystemMaintenanceConfig {
    if (typeof window !== 'undefined' && !this.initialized) {
      this.init();
    }
    return { ...this.config };
  }

  public isMaintenanceActive(): boolean {
    const conf = this.getConfig();
    if (!conf.isActive) return false;

    // If in graceful mode, verify whether drain timer has elapsed
    if (conf.mode === 'GRACEFUL' && conf.drainStartedAt) {
      const drainStartTime = new Date(conf.drainStartedAt).getTime();
      const drainLimitMs = (conf.drainDurationMinutes || 5) * 60 * 1000;
      const now = Date.now();
      // During drain, it's not full blackout yet, but users receive warnings
      if (now < drainStartTime + drainLimitMs) {
        return false; // Still draining!
      }
    }

    return true; // Full blackout active
  }

  public isUnderGracefulDrain(): boolean {
    const conf = this.getConfig();
    if (!conf.isActive || conf.mode !== 'GRACEFUL' || !conf.drainStartedAt) return false;

    const drainStartTime = new Date(conf.drainStartedAt).getTime();
    const drainLimitMs = (conf.drainDurationMinutes || 5) * 60 * 1000;
    const now = Date.now();
    return now < drainStartTime + drainLimitMs;
  }

  public getRemainingDrainSeconds(): number {
    const conf = this.getConfig();
    if (!conf.isActive || conf.mode !== 'GRACEFUL' || !conf.drainStartedAt) return 0;

    const drainStartTime = new Date(conf.drainStartedAt).getTime();
    const drainLimitMs = (conf.drainDurationMinutes || 5) * 60 * 1000;
    const now = Date.now();
    const remaining = Math.max(0, Math.floor((drainStartTime + drainLimitMs - now) / 1000));
    return remaining;
  }

  public updateConfig(
    partial: Partial<SystemMaintenanceConfig>,
    updatedBy: string = 'Super Admin'
  ): SystemMaintenanceConfig {
    this.config = {
      ...this.config,
      ...partial,
      updatedAt: new Date().toISOString(),
      updatedBy,
    };

    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(this.config));
      } catch {}
      this.syncCookies();
      this.dispatchLocalEvent();

      const token = tokenStorage.getAccessToken();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const {
        id: _omitId,
        createdAt: _omitCreatedAt,
        ...dtoPayload
      } = this.config as SystemMaintenanceConfig & { id?: string; createdAt?: string };

      this.isSaving = true;
      fetch('/api/v1/system/maintenance', {
        method: 'POST',
        headers,
        body: JSON.stringify(dtoPayload),
      })
        .then(async (res) => {
          if (!res.ok) {
            const errText = await res.text().catch(() => '');
            console.warn('Failed to persist maintenance to server:', res.status, errText);
          } else {
            const json = await res.json().catch(() => null);
            if (json?.data && typeof json.data === 'object') {
              this.config = { ...DEFAULT_MAINTENANCE_CONFIG, ...json.data };
              try {
                localStorage.setItem(STORAGE_KEY, JSON.stringify(this.config));
              } catch {}
              this.syncCookies();
              this.dispatchLocalEvent();
            }
          }
        })
        .catch((err) => console.warn('Failed to persist maintenance to server:', err))
        .finally(() => {
          this.isSaving = false;
        });
    }

    realtimeSyncBus.publish({
      type: 'SYSTEM_MAINTENANCE_CHANGED',
      payload: this.config,
    } as any);

    return { ...this.config };
  }

  public activateInstantBlackout(
    params: {
      reason?: string;
      scheduledEndTime?: string;
      updatedBy?: string;
    } = {}
  ): SystemMaintenanceConfig {
    const updated = this.updateConfig(
      {
        isActive: true,
        mode: 'IMMEDIATE',
        reason: params.reason || this.config.reason,
        scheduledStartTime: new Date().toISOString(),
        scheduledEndTime: params.scheduledEndTime || new Date(Date.now() + 2 * 3600 * 1000).toISOString(),
        drainStartedAt: undefined,
      },
      params.updatedBy || 'Super Admin'
    );

    // Notify all channels
    adminNotificationService.createNotification({
      title: 'THÔNG BÁO BẢO TRÌ KHẨN CẤP TOÀN HỆ THỐNG',
      summary: 'Hệ thống HuKi đang bước vào chế độ bảo trì khẩn cấp. Mọi giao dịch sẽ tạm dừng.',
      content: `Hệ thống HuKi đang bước vào chế độ bảo trì khẩn cấp. Mọi giao dịch sẽ tạm dừng. Lý do: ${updated.reason}`,
      category: 'MAINTENANCE',
      severity: 'CRITICAL',
      targetRole: 'ALL',
      targetType: 'ALL',
      channels: ['TOP_BAR', 'BELL', 'MODAL'],
      scheduleType: 'INSTANT',
      status: 'ACTIVE',
      authorName: params.updatedBy || 'Super Admin',
      isPinnedTop: true,
      isDismissible: false,
    });

    return updated;
  }

  public activateGracefulDrain(
    params: {
      drainDurationMinutes?: number;
      reason?: string;
      scheduledEndTime?: string;
      updatedBy?: string;
    } = {}
  ): SystemMaintenanceConfig {
    const minutes = params.drainDurationMinutes || this.config.drainDurationMinutes || 5;
    const updated = this.updateConfig(
      {
        isActive: true,
        mode: 'GRACEFUL',
        drainDurationMinutes: minutes,
        drainStartedAt: new Date().toISOString(),
        reason: params.reason || this.config.reason,
        scheduledStartTime: new Date().toISOString(),
        scheduledEndTime: params.scheduledEndTime || new Date(Date.now() + (minutes + 120) * 60 * 1000).toISOString(),
      },
      params.updatedBy || 'Super Admin'
    );

    // Notify all roles to wrap up in-flight work
    adminNotificationService.createNotification({
      title: `HỆ THỐNG SẼ BẢO TRÌ SAU ${minutes} PHÚT`,
      summary: `Hệ thống HuKi sẽ tiến hành bảo trì sau ${minutes} phút.`,
      content: `Hệ thống HuKi sẽ tiến hành bảo trì sau ${minutes} phút. Quý khách và đối tác vui lòng lưu đơn hàng, hoàn tất thanh toán hoặc nộp COD trước khi hệ thống ngắt kết nối.`,
      category: 'MAINTENANCE',
      severity: 'WARNING',
      targetRole: 'ALL',
      targetType: 'ALL',
      channels: ['TOP_BAR', 'BELL'],
      scheduleType: 'INSTANT',
      status: 'ACTIVE',
      authorName: params.updatedBy || 'Super Admin',
      isPinnedTop: true,
      isDismissible: true,
    });

    return updated;
  }

  /**
   * Schedule future auto-maintenance with timer countdown
   */
  public scheduleMaintenance(params: {
    scheduledStartTime: string;
    scheduledEndTime?: string;
    drainMinutes?: number;
    reason?: string;
    mode?: 'IMMEDIATE' | 'GRACEFUL';
    updatedBy?: string;
  }): SystemMaintenanceConfig {
    const updated = this.updateConfig(
      {
        scheduledStartTime: params.scheduledStartTime,
        scheduledEndTime: params.scheduledEndTime || new Date(new Date(params.scheduledStartTime).getTime() + 2 * 3600 * 1000).toISOString(),
        drainDurationMinutes: params.drainMinutes || this.config.drainDurationMinutes || 5,
        reason: params.reason || this.config.reason,
        scheduledMode: params.mode || 'GRACEFUL',
      },
      params.updatedBy || 'Super Admin'
    );

    const startTimeFormatted = new Date(params.scheduledStartTime).toLocaleTimeString('vi-VN', {
      hour: '2-digit',
      minute: '2-digit',
      day: '2-digit',
      month: '2-digit',
    });

    // Broadcast upcoming scheduled maintenance notification
    adminNotificationService.createNotification({
      title: 'LỊCH HẸN BẢO TRÌ NÂNG CẤP HỆ THỐNG',
      summary: `Hệ thống HUKI sẽ tạm dừng phục vụ để bảo trì vào lúc ${startTimeFormatted}.`,
      content: `Kính gửi Quý Khách Hàng và Quý Đối Tác,\n\nBan Quản Trị HUKI xin thông báo kế hoạch bảo trì hệ thống hạ tầng:\n- Thời điểm bắt đầu: ${startTimeFormatted}\n- Chế độ: ${params.mode === 'IMMEDIATE' ? 'Ngắt tức thì' : `Xả êm dịu (${params.drainMinutes || 5} phút)`}\n- Lý do: ${updated.reason}\n\nQuý khách vui lòng chủ động hoàn tất giao dịch và lưu trữ dữ liệu trước thời điểm trên. Trân trọng!`,
      category: 'MAINTENANCE',
      severity: 'WARNING',
      targetRole: 'ALL',
      targetType: 'ALL',
      channels: ['TOP_BAR', 'BELL'],
      scheduleType: 'INSTANT',
      status: 'ACTIVE',
      authorName: params.updatedBy || 'Super Admin',
      isPinnedTop: true,
      isDismissible: true,
    });

    return updated;
  }

  /**
   * Cancel active scheduled maintenance
   */
  public cancelScheduledMaintenance(updatedBy: string = 'Super Admin'): SystemMaintenanceConfig {
    const updated = this.updateConfig(
      {
        scheduledStartTime: undefined,
        scheduledEndTime: undefined,
        scheduledMode: undefined,
      },
      updatedBy
    );

    adminNotificationService.createNotification({
      title: 'HỦY LỊCH BẢO TRÌ HỆ THỐNG',
      summary: 'Kế hoạch bảo trì đã được hủy bỏ. Hệ thống hoạt động bình thường liên tục 24/7.',
      content: 'Kế hoạch bảo trì dự kiến đã được hủy bỏ. Hệ thống HuKi tiếp tục hoạt động ổn định và phục vụ quý khách hàng, độc giả và đối tác bình thường.',
      category: 'MAINTENANCE',
      severity: 'INFO',
      targetRole: 'ALL',
      targetType: 'ALL',
      channels: ['TOP_BAR', 'BELL'],
      scheduleType: 'INSTANT',
      status: 'ACTIVE',
      authorName: updatedBy,
      isPinnedTop: false,
      isDismissible: true,
    });

    return updated;
  }

  public getRemainingScheduleSeconds(): number {
    const conf = this.getConfig();
    if (conf.isActive || !conf.scheduledStartTime) return 0;
    const targetMs = new Date(conf.scheduledStartTime).getTime();
    return Math.max(0, Math.floor((targetMs - Date.now()) / 1000));
  }

  private checkScheduledMaintenance() {
    if (typeof window === 'undefined') return;
    const conf = this.getConfig();
    if (conf.isActive || !conf.scheduledStartTime) return;

    const targetMs = new Date(conf.scheduledStartTime).getTime();
    if (Date.now() >= targetMs) {
      // Auto trigger maintenance!
      const targetMode = conf.scheduledMode || 'GRACEFUL';
      if (targetMode === 'IMMEDIATE') {
        this.activateInstantBlackout({
          reason: conf.reason,
          scheduledEndTime: conf.scheduledEndTime,
          updatedBy: 'Hẹn Giờ Tự Động',
        });
      } else {
        this.activateGracefulDrain({
          drainDurationMinutes: conf.drainDurationMinutes || 5,
          reason: conf.reason,
          scheduledEndTime: conf.scheduledEndTime,
          updatedBy: 'Hẹn Giờ Tự Động',
        });
      }
    }
  }

  public deactivateMaintenance(updatedBy: string = 'Super Admin'): SystemMaintenanceConfig {
    const updated = this.updateConfig(
      {
        isActive: false,
        drainStartedAt: undefined,
        scheduledStartTime: undefined,
        scheduledEndTime: undefined,
        scheduledMode: undefined,
      },
      updatedBy
    );

    // Broadcast recovery message
    adminNotificationService.createNotification({
      title: '✅ HỆ THỐNG HUKI ĐÃ HOẠT ĐỘNG BÌNH THƯỜNG',
      summary: 'Quá trình bảo trì và nâng cấp kỹ thuật đã hoàn tất thành công.',
      content: 'Quá trình bảo trì và nâng cấp kỹ thuật đã hoàn tất thành công. Mọi tính năng mua bán, thanh toán, giao vận đã mở lại 100%.',
      category: 'MAINTENANCE',
      severity: 'INFO',
      targetRole: 'ALL',
      targetType: 'ALL',
      channels: ['BELL', 'TOP_BAR'],
      scheduleType: 'INSTANT',
      status: 'ACTIVE',
      authorName: updatedBy,
      isPinnedTop: false,
      isDismissible: true,
    });

    return updated;
  }

  public async verifyAndSaveBypassKey(key: string): Promise<boolean> {
    if (!key || !key.trim()) return false;
    try {
      const res = await fetch('/api/system/maintenance/bypass', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: key.trim() }),
      });
      if (res.ok) {
        const json = await res.json();
        return Boolean(json.success);
      }
    } catch (err) {
      console.warn('Error verifying bypass key with server:', err);
    }
    return false;
  }

  public async clearBypassKey(): Promise<void> {
    if (typeof window !== 'undefined') {
      try {
        localStorage.removeItem(BYPASS_COOKIE_NAME);
        document.cookie = `${BYPASS_COOKIE_NAME}=; path=/; max-age=0; SameSite=Lax`;
        await fetch('/api/system/maintenance/bypass', { method: 'DELETE' });
      } catch {}
    }
  }

  public hasBypassPermission(): boolean {
    if (typeof window === 'undefined') return false;

    // Check query param first
    try {
      const urlParams = new URLSearchParams(window.location.search);
      const tokenInQuery = urlParams.get('bypass_token') || urlParams.get('master_key');
      if (tokenInQuery) {
        this.verifyAndSaveBypassKey(tokenInQuery);
      }
    } catch {}

    // Check cookie set by server
    try {
      const cookies = document.cookie.split(';');
      for (const cookie of cookies) {
        const [k, v] = cookie.trim().split('=');
        if (k === BYPASS_COOKIE_NAME && v && decodeURIComponent(v).length > 0) {
          return true;
        }
      }
    } catch {}

    return false;
  }

  private syncCookies() {
    if (typeof document === 'undefined') return;
    try {
      const activeVal = this.config.isActive ? '1' : '0';
      const modeVal = this.config.mode;
      document.cookie = `${ACTIVE_COOKIE_NAME}=${activeVal}; path=/; max-age=86400; SameSite=Lax`;
      document.cookie = `${MODE_COOKIE_NAME}=${modeVal}; path=/; max-age=86400; SameSite=Lax`;
    } catch {}
  }

  private dispatchLocalEvent() {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('huki_system_maintenance_changed', { detail: this.config })
      );
    }
  }
}

export const maintenanceService = new MaintenanceService();
