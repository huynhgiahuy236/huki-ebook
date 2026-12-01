'use client';

import React, { useState, useEffect, useMemo } from 'react';
import {
  adminNotificationService,
  AdminBroadcastNotification,
  NotificationCategory,
  NotificationSeverity,
  TargetRole,
  TargetAudienceType,
  TargetSegment,
  NotificationPlacement,
  ScheduleType,
  RecurringFrequency,
} from '@/ui/services/adminNotificationService';
import CountdownConfirmModal from '@/ui/components/common/CountdownConfirmModal';
import { businessApi, BusinessData } from '@/ui/api/businessApi';
import { realtimeSyncBus } from '@/ui/services/realtimeSyncBus';
import { useToast } from '@/ui/context/ToastContext';
import { AdminPagination } from './AdminUI';

export default function AdminNotificationsView() {
  const { showToast } = useToast();

  const [notifications, setNotifications] = useState<AdminBroadcastNotification[]>([]);
  const [businesses, setBusinesses] = useState<BusinessData[]>([]);
  const [filterCategory, setFilterCategory] = useState<string>('all');
  const [filterAudience, setFilterAudience] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 10;

  // Modal State for Composer
  const [isComposerOpen, setIsComposerOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [content, setContent] = useState('');
  const [category, setCategory] = useState<NotificationCategory>('MAINTENANCE');
  const [severity, setSeverity] = useState<NotificationSeverity>('INFO');
  const [targetRole, setTargetRole] = useState<TargetRole>('ALL');
  const [targetType, setTargetType] = useState<TargetAudienceType>('ALL');
  const [targetSegment, setTargetSegment] = useState<TargetSegment>('ALL');
  const [targetBusinessId, setTargetBusinessId] = useState<string>('');
  const [channels, setChannels] = useState<NotificationPlacement[]>(['TOP_BAR', 'BELL']);
  const [isPinnedTop, setIsPinnedTop] = useState(true);
  const [scheduleType, setScheduleType] = useState<ScheduleType>('INSTANT');
  const [scheduledAt, setScheduledAt] = useState('');
  const [recurringRule, setRecurringRule] = useState<RecurringFrequency>('BI_MONTHLY');
  const [actionUrl, setActionUrl] = useState('#detail');
  const [actionLabel, setActionLabel] = useState('');

  // Modal State for Detail View
  const [detailNotif, setDetailNotif] = useState<AdminBroadcastNotification | null>(null);

  const loadData = async () => {
    setNotifications(adminNotificationService.getAll());
    try {
      const res = await businessApi.getAllBusinesses({ limit: 100 });
      if (res && res.success && res.data) {
        setBusinesses(Array.isArray(res.data) ? res.data : (res.data as any).data || []);
      }
    } catch (e) {
      console.warn('Failed to load businesses for notifications:', e);
    }
  };

  useEffect(() => {
    loadData();
    const handleUpdate = () => {
      setNotifications(adminNotificationService.getAll());
    };
    window.addEventListener('huki_admin_notifications_updated', handleUpdate);
    const unsubscribe = realtimeSyncBus.subscribe((msg) => {
      if (msg.type === 'ADMIN_NOTIFICATIONS_UPDATED' || msg.type === 'NOTIFICATION_READ') {
        handleUpdate();
      }
    });

    return () => {
      window.removeEventListener('huki_admin_notifications_updated', handleUpdate);
      unsubscribe();
    };
  }, []);

  // Stats
  const stats = useMemo(() => {
    const total = notifications.length;
    const pinned = notifications.filter((n) => n.isPinnedTop).length;
    const scheduled = notifications.filter((n) => n.scheduleType !== 'INSTANT').length;
    const totalReads = notifications.reduce((acc, curr) => acc + (curr.readByBusinessIds?.length || 0), 0);
    return { total, pinned, scheduled, totalReads };
  }, [notifications]);

  // Filtered List
  const filtered = useMemo(() => {
    return notifications.filter((n) => {
      if (filterCategory !== 'all' && n.category !== filterCategory) return false;
      if (filterAudience !== 'all') {
        const role = n.targetRole || (n.targetType === 'ALL' ? 'ALL' : 'SELLER');
        if (filterAudience === 'ALL' && role !== 'ALL') return false;
        if (filterAudience === 'SELLER' && role !== 'SELLER') return false;
        if (filterAudience === 'CUSTOMER' && role !== 'CUSTOMER') return false;
        if (filterAudience === 'SHIPPER' && role !== 'SHIPPER') return false;
        if (filterAudience === 'SEGMENT' && n.targetType !== 'SEGMENT') return false;
        if (filterAudience === 'DIRECT' && n.targetType !== 'DIRECT') return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        return (
          n.title.toLowerCase().includes(q) ||
          n.summary.toLowerCase().includes(q) ||
          n.content.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [notifications, filterCategory, filterAudience, searchQuery]);

  useEffect(() => {
    setCurrentPage(1);
  }, [filterCategory, filterAudience, searchQuery]);

  const paginated = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filtered.slice(start, start + pageSize);
  }, [filtered, currentPage, pageSize]);

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !summary.trim() || !content.trim()) {
      showToast('Vui lòng điền đầy đủ tiêu đề, tóm tắt và nội dung thông báo', 'error');
      return;
    }

    const trimmedUrl = actionUrl.trim();
    const isValidTarget =
      trimmedUrl === '#detail' ||
      trimmedUrl.startsWith('/') ||
      trimmedUrl.startsWith('http://') ||
      trimmedUrl.startsWith('https://');
    if (!isValidTarget) {
      showToast('Vui lòng chọn đích đến hoặc đường dẫn hợp lệ (bắt đầu bằng /, http(s):// hoặc Mở popup chi tiết) để tránh 404', 'error');
      return;
    }

    const selectedBiz = businesses.find((b) => b.id === targetBusinessId);

    adminNotificationService.createNotification({
      title: title.trim(),
      summary: summary.trim(),
      content: content.trim(),
      category,
      severity,
      targetRole,
      targetType: targetRole === 'ALL' ? 'ALL' : targetType,
      targetSegment: targetRole === 'ALL' ? undefined : targetSegment,
      targetBusinessIds: targetRole === 'SELLER' && targetType === 'DIRECT' && targetBusinessId ? [targetBusinessId] : undefined,
      targetBusinessNames: targetRole === 'SELLER' && selectedBiz ? [selectedBiz.name] : undefined,
      channels,
      isPinnedTop: channels.includes('TOP_BAR'),
      isDismissible: true,
      scheduleType,
      scheduledAt: scheduleType === 'SCHEDULED' ? scheduledAt : undefined,
      recurringRule: scheduleType === 'RECURRING' ? recurringRule : undefined,
      status: 'ACTIVE',
      authorName: 'Ban Quản Trị HUKI',
      actionUrl: trimmedUrl,
      actionLabel: actionLabel.trim() || (trimmedUrl === '#detail' ? 'Xem chi tiết' : undefined),
    });

    const targetDesc =
      targetRole === 'ALL'
        ? 'toàn bộ hệ thống (Bạn đọc, Shop, Bưu tá)'
        : targetRole === 'CUSTOMER'
        ? 'độc giả bạn đọc'
        : targetRole === 'SHIPPER'
        ? 'đội ngũ bưu tá'
        : 'đối tác người bán';

    showToast(`Đã phát sóng thông báo thành công đến ${targetDesc}!`, 'success');
    setIsComposerOpen(false);
    resetComposer();
  };

  const resetComposer = () => {
    setTitle('');
    setSummary('');
    setContent('');
    setCategory('MAINTENANCE');
    setSeverity('INFO');
    setTargetRole('ALL');
    setTargetType('ALL');
    setTargetSegment('ALL');
    setTargetBusinessId('');
    setChannels(['TOP_BAR', 'BELL']);
    setIsPinnedTop(true);
    setScheduleType('INSTANT');
    setScheduledAt('');
    setRecurringRule('BI_MONTHLY');
    setActionUrl('');
    setActionLabel('');
  };

  const handleTogglePin = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    adminNotificationService.togglePin(id);
    showToast('Đã cập nhật trạng thái ghim đầu trang', 'success');
  };

  const [deleteNotifId, setDeleteNotifId] = useState<string | null>(null);

  const handleDelete = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setDeleteNotifId(id);
  };

  const executeDeleteNotif = () => {
    if (!deleteNotifId) return;
    adminNotificationService.deleteNotification(deleteNotifId);
    setDeleteNotifId(null);
    showToast('Đã thu hồi thông báo', 'info');
  };

  const getCategoryMeta = (cat: NotificationCategory) => {
    switch (cat) {
      case 'MAINTENANCE':
        return { label: 'Bảo Trì', color: 'bg-amber-100 text-amber-800 border-amber-200' };
      case 'POLICY':
        return { label: 'Chính Sách', color: 'bg-indigo-100 text-indigo-800 border-indigo-200' };
      case 'FINANCE':
        return { label: 'Tài Chính & Escrow', color: 'bg-emerald-100 text-emerald-800 border-emerald-200' };
      case 'ORDER':
        return { label: 'Đơn Hàng', color: 'bg-blue-100 text-blue-800 border-blue-200' };
      case 'MARKETING':
        return { label: 'Marketing', color: 'bg-rose-100 text-rose-800 border-rose-200' };
      default:
        return { label: 'Hệ Thống', color: 'bg-slate-100 text-slate-800 border-slate-200' };
    }
  };

  return (
    <div className="flex flex-col gap-6 w-full max-w-[1600px] mx-auto pb-16 font-sans animate-in fade-in duration-200">
      {/* 1. Header & Quick Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 text-[#00875A] text-xs font-bold border border-emerald-200 mb-2">
            <span className="material-symbols-outlined text-[15px]">broadcast_on_personal</span>
            <span>Hệ Thống Phát Tin &amp; Quản Lý Đối Tác Seller</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-black text-slate-900 tracking-tight">
            Quản Lý &amp; Phát Sóng Thông Báo
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            Gửi thông báo bảo trì, lịch đối soát tài chính định kỳ, chính sách sàn hoặc nhắc nhở riêng biệt tới từng nhà xuất bản.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setIsComposerOpen(true)}
          className="bg-[#00875A] hover:bg-[#00704A] text-white px-5 py-2.5 rounded-xl text-xs font-bold transition-all shadow-md inline-flex items-center gap-2 cursor-pointer shrink-0 self-start sm:self-auto"
        >
          <span className="material-symbols-outlined text-base">add_circle</span>
          <span>Soạn &amp; Phát Thông Báo Mới</span>
        </button>
      </div>

      {/* 2. Stat Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-2xl border border-slate-200/90 p-4 shadow-xs">
          <div className="flex items-center justify-between text-slate-500 text-xs font-semibold mb-2">
            <span>Tổng Thông Báo</span>
            <span className="material-symbols-outlined text-emerald-600">campaign</span>
          </div>
          <div className="text-2xl font-black text-slate-900">{stats.total}</div>
          <span className="text-[11px] text-slate-400">Bản tin trên toàn hệ thống</span>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/90 p-4 shadow-xs">
          <div className="flex items-center justify-between text-slate-500 text-xs font-semibold mb-2">
            <span>Ghim Top Notice</span>
            <span className="material-symbols-outlined text-amber-600">push_pin</span>
          </div>
          <div className="text-2xl font-black text-amber-600">{stats.pinned}</div>
          <span className="text-[11px] text-slate-400">Đang nổi trên đầu Dashboard Seller</span>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/90 p-4 shadow-xs">
          <div className="flex items-center justify-between text-slate-500 text-xs font-semibold mb-2">
            <span>Định Kỳ &amp; Lên Lịch</span>
            <span className="material-symbols-outlined text-blue-600">schedule</span>
          </div>
          <div className="text-2xl font-black text-blue-600">{stats.scheduled}</div>
          <span className="text-[11px] text-slate-400">Tự động đối soát ngày 1 &amp; 15</span>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/90 p-4 shadow-xs">
          <div className="flex items-center justify-between text-slate-500 text-xs font-semibold mb-2">
            <span>Lượt Đọc Từ Đối Tác</span>
            <span className="material-symbols-outlined text-rose-600">visibility</span>
          </div>
          <div className="text-2xl font-black text-rose-600">{stats.totalReads}</div>
          <span className="text-[11px] text-slate-400">Lượt Seller đã xác nhận đọc</span>
        </div>
      </div>

      {/* 3. Filter Bar */}
      <div className="bg-white rounded-2xl border border-slate-200/90 p-3.5 shadow-xs flex flex-col sm:flex-row items-center justify-between gap-3">
        <div className="flex items-center gap-2 w-full sm:w-auto flex-wrap">
          <select
            value={filterCategory}
            onChange={(e) => setFilterCategory(e.target.value)}
            className="h-9 px-3 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700 cursor-pointer focus:outline-none focus:border-[#00875A]"
          >
            <option value="all">Tất Cả Chuyên Mục</option>
            <option value="MAINTENANCE">Bảo Trì Hệ Thống</option>
            <option value="FINANCE">Tài Chính &amp; Escrow</option>
            <option value="POLICY">Chính Sách &amp; Bản Quyền</option>
            <option value="ORDER">Đơn Hàng &amp; Vận Hành</option>
            <option value="MARKETING">Marketing &amp; Flash Sale</option>
          </select>

          <select
            value={filterAudience}
            onChange={(e) => setFilterAudience(e.target.value)}
            className="h-9 px-3 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700 cursor-pointer focus:outline-none focus:border-[#00875A]"
          >
            <option value="all">Tất Cả Đối Tượng</option>
            <option value="ALL">Toàn Hệ Thống (Mọi người)</option>
            <option value="SELLER">Đối Tác Người Bán (Shop)</option>
            <option value="CUSTOMER">Khách Hàng / Độc Giả</option>
            <option value="SHIPPER">Đội Ngũ Bưu Tá (Shipper)</option>
            <option value="SEGMENT">Theo Nhóm Đối Tác</option>
            <option value="DIRECT">Gửi Riêng 1 Shop</option>
          </select>
        </div>

        <div className="relative w-full sm:max-w-xs">
          <span className="material-symbols-outlined absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 text-[18px]">
            search
          </span>
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Tìm theo tiêu đề, nội dung..."
            className="w-full h-9.5 pl-10.5 pr-3 bg-white border border-slate-200 hover:border-slate-300 rounded-xl text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-[#00875A] focus:ring-2 focus:ring-emerald-500/10 shadow-2xs transition-all"
          />
        </div>
      </div>

      {/* 4. Notification Table */}
      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#003B2B] text-[10.5px] uppercase font-bold text-white tracking-wider select-none border-b border-[#00281D]">
              <tr>
                <th className="py-3 px-4 text-white">Bản Tin &amp; Tiêu Đề</th>
                <th className="py-3 px-4 text-white">Chuyên Mục</th>
                <th className="py-3 px-4 text-white">Đối Tượng Nhận</th>
                <th className="py-3 px-4 text-white">Kênh Hiển Thị</th>
                <th className="py-3 px-4 text-white">Lịch Trình</th>
                <th className="py-3 px-4 text-center text-white">Lượt Đọc</th>
                <th className="py-3 px-4 text-right text-white">Thao Tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-slate-400">
                    Không tìm thấy bản tin nào phù hợp
                  </td>
                </tr>
              ) : (
                paginated.map((n) => {
                  const catMeta = getCategoryMeta(n.category);
                  const readCount = n.readByBusinessIds?.length || 0;

                  return (
                    <tr
                      key={n.id}
                      onClick={() => setDetailNotif(n)}
                      className="hover:bg-slate-50/80 transition-colors cursor-pointer group"
                    >
                      <td className="py-3.5 px-4 max-w-sm">
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-1.5">
                            {n.isPinnedTop && (
                              <span className="material-symbols-outlined text-amber-500 text-[14px]" title="Đang ghim Top">
                                push_pin
                              </span>
                            )}
                            <span className="font-bold text-slate-900 group-hover:text-[#00875A] transition-colors line-clamp-1">
                              {n.title}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-500 line-clamp-1">{n.summary}</p>
                        </div>
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <span className={`text-[10px] font-black uppercase px-2 py-0.5 rounded-md border ${catMeta.color}`}>
                          {catMeta.label}
                        </span>
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap">
                        {n.targetRole === 'ALL' || (!n.targetRole && n.targetType === 'ALL') ? (
                          <span className="font-medium text-slate-700 inline-flex items-center gap-1.5">
                            <span className="material-symbols-outlined text-[14px] text-slate-400">hub</span>
                            <span>Toàn Sàn (100%)</span>
                          </span>
                        ) : n.targetRole === 'CUSTOMER' ? (
                          <span className="font-medium text-slate-700 inline-flex items-center gap-1.5">
                            <span className="material-symbols-outlined text-[14px] text-slate-400">menu_book</span>
                            <span>
                              {n.targetSegment === 'VIP_CUSTOMERS'
                                ? 'Độc Giả VIP'
                                : n.targetSegment === 'CUSTOMERS_WITH_ACTIVE_ORDERS'
                                ? 'Khách Đang Có Đơn'
                                : 'Toàn Bộ Độc Giả'}
                            </span>
                          </span>
                        ) : n.targetRole === 'SHIPPER' ? (
                          <span className="font-medium text-slate-700 inline-flex items-center gap-1.5">
                            <span className="material-symbols-outlined text-[14px] text-slate-400">local_shipping</span>
                            <span>
                              {n.targetSegment === 'ONLINE_SHIPPERS'
                                ? 'Bưu Tá Online'
                                : n.targetSegment === 'REGION_HANOI'
                                ? 'Bưu Cục Hà Nội'
                                : n.targetSegment === 'REGION_HCMC'
                                ? 'Bưu Cục TP.HCM'
                                : 'Toàn Bộ Bưu Tá'}
                            </span>
                          </span>
                        ) : n.targetType === 'SEGMENT' ? (
                          <span className="font-medium text-slate-700 inline-flex items-center gap-1.5">
                            <span className="material-symbols-outlined text-[14px] text-slate-400">storefront</span>
                            <span>
                              {n.targetSegment === 'DIGITAL_SELLERS'
                                ? 'NXB Sách Số'
                                : n.targetSegment === 'PHYSICAL_SELLERS'
                                ? 'Shop Sách In'
                                : n.targetSegment === 'NEW_SELLERS'
                                ? 'Shop Mới'
                                : 'Nhóm Người Bán'}
                            </span>
                          </span>
                        ) : n.targetType === 'DIRECT' ? (
                          <span className="font-medium text-slate-700 inline-flex items-center gap-1.5">
                            <span className="material-symbols-outlined text-[14px] text-slate-400">storefront</span>
                            <span>Riêng: {n.targetBusinessNames?.[0] || '1 Gian Hàng'}</span>
                          </span>
                        ) : (
                          <span className="font-medium text-slate-700 inline-flex items-center gap-1.5">
                            <span className="material-symbols-outlined text-[14px] text-slate-400">storefront</span>
                            <span>100% Shop</span>
                          </span>
                        )}
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <span className="text-xs text-slate-600 font-medium">
                          {[
                            n.channels.includes('TOP_BAR') ? 'Top Bar' : '',
                            n.channels.includes('BELL') ? 'Chuông' : '',
                            n.channels.includes('MODAL') ? 'Popup' : '',
                          ]
                            .filter(Boolean)
                            .join(' · ') || '—'}
                        </span>
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap">
                        {n.scheduleType === 'INSTANT' ? (
                          <span className="text-slate-600">Phát ngay</span>
                        ) : n.scheduleType === 'RECURRING' ? (
                          <span className="text-blue-700 font-semibold flex items-center gap-1">
                            <span className="material-symbols-outlined text-[13px]">autorenew</span>
                            <span>Định kỳ (Ngày 1 &amp; 15)</span>
                          </span>
                        ) : (
                          <span className="text-slate-600">{new Date(n.scheduledAt || n.createdAt).toLocaleDateString('vi-VN')}</span>
                        )}
                      </td>

                      <td className="py-3.5 px-4 text-center whitespace-nowrap font-bold text-slate-800">
                        {readCount}{(() => {
                          const totalTargets =
                            n.targetType === 'DIRECT' && n.targetBusinessIds?.length
                              ? n.targetBusinessIds.length
                              : businesses.length;
                          return totalTargets > 0 ? ` / ${totalTargets} shop` : ' lượt';
                        })()}
                      </td>

                      <td className="py-3.5 px-4 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={(e) => handleTogglePin(n.id, e)}
                            className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                              n.isPinnedTop
                                ? 'text-amber-600 bg-amber-50 hover:bg-amber-100'
                                : 'text-slate-400 hover:text-slate-700 hover:bg-slate-100'
                            }`}
                            title={n.isPinnedTop ? 'Bỏ ghim đầu trang' : 'Ghim lên đầu trang'}
                          >
                            <span className="material-symbols-outlined text-[16px]">push_pin</span>
                          </button>

                          <button
                            type="button"
                            onClick={(e) => handleDelete(n.id, e)}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                            title="Xóa / Thu hồi bản tin"
                          >
                            <span className="material-symbols-outlined text-[16px]">delete</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <AdminPagination
          currentPage={currentPage}
          totalPages={Math.ceil(filtered.length / pageSize) || 1}
          totalItems={filtered.length}
          pageSize={pageSize}
          onPageChange={setCurrentPage}
        />
      </div>

      {/* 5. Create Notification Composer Modal */}
      {isComposerOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-black/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white rounded-3xl max-w-5xl w-full p-6 sm:p-8 space-y-6 shadow-2xl border border-slate-100 animate-in zoom-in-95 duration-150 max-h-[92vh] flex flex-col">
            {/* Modal Header */}
            <div className="flex items-center justify-between pb-4 border-b border-slate-100">
              <div className="space-y-1">
                <h2 className="text-xl font-black text-slate-900 flex items-center gap-2.5">
                  <span className="material-symbols-outlined text-[#00875A] text-[22px]">add_alert</span>
                  <span>Soạn &amp; Phát Sóng Thông Báo Cho Seller</span>
                </h2>
                <p className="text-xs text-slate-500">
                  Điều phối thông tin chuẩn xác theo từng nhóm đối tượng hoặc toàn bộ mạng lưới người bán.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsComposerOpen(false)}
                className="w-9 h-9 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 hover:text-slate-700 flex items-center justify-center transition-colors cursor-pointer shrink-0"
                aria-label="Đóng"
              >
                <span className="material-symbols-outlined text-[19px]">close</span>
              </button>
            </div>

            {/* Modal Body Form */}
            <form onSubmit={handleCreateSubmit} className="flex-1 overflow-y-auto space-y-6 pr-1.5 text-xs">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 lg:gap-8 items-start">
                {/* Left Column: Nội Dung & Thông Tin Bản Tin */}
                <div className="space-y-4">
                  {/* Category & Severity */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label className="block font-bold text-slate-700 mb-1.5">Chuyên Mục Thông Báo *</label>
                      <select
                        value={category}
                        onChange={(e) => setCategory(e.target.value as any)}
                        className="w-full h-10 px-3.5 bg-white border border-slate-200 hover:border-slate-300 rounded-lg font-semibold text-slate-800 focus:outline-none focus:border-[#00875A] focus:ring-2 focus:ring-emerald-500/10 shadow-2xs transition-all"
                      >
                        <option value="MAINTENANCE">Bảo Trì Hệ Thống / Tính Năng</option>
                        <option value="FINANCE">Tài Chính &amp; Quyết Toán Escrow</option>
                        <option value="POLICY">Chính Sách &amp; Bản Quyền</option>
                        <option value="ORDER">Vận Hành &amp; Đơn Hàng</option>
                        <option value="MARKETING">Marketing &amp; Flash Sale</option>
                        <option value="SECURITY">Bảo Mật &amp; Hệ Thống</option>
                      </select>
                    </div>

                    <div>
                      <label className="block font-bold text-slate-700 mb-1.5">Mức Độ Nghiêm Trọng *</label>
                      <select
                        value={severity}
                        onChange={(e) => setSeverity(e.target.value as any)}
                        className="w-full h-10 px-3.5 bg-white border border-slate-200 hover:border-slate-300 rounded-lg font-semibold text-slate-800 focus:outline-none focus:border-[#00875A] focus:ring-2 focus:ring-emerald-500/10 shadow-2xs transition-all"
                      >
                        <option value="INFO">Thông Tin Bình Thường (Xanh)</option>
                        <option value="WARNING">Cảnh Báo / Cần Lưu Ý (Vàng Cam)</option>
                        <option value="CRITICAL">Khẩn Cấp / Bắt Buộc (Đỏ)</option>
                      </select>
                    </div>
                  </div>

                  {/* Title */}
                  <div>
                    <label className="block font-bold text-slate-700 mb-1.5">Tiêu Đề Thông Báo *</label>
                    <input
                      type="text"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="Ví dụ: Kế hoạch bảo trì máy chủ mã hóa DRM từ 01:00 - 03:00 sáng mai"
                      className="w-full h-10 px-3.5 bg-white border border-slate-200 hover:border-slate-300 rounded-lg font-bold text-slate-900 focus:outline-none focus:border-[#00875A] focus:ring-2 focus:ring-emerald-500/10 shadow-2xs transition-all"
                      required
                    />
                  </div>

                  {/* 1-line Summary */}
                  <div>
                    <label className="block font-bold text-slate-700 mb-1.5">
                      Tóm Tắt Ngắn 1 Dòng (Hiện trên Top Notice Bar &amp; Chuông) *
                    </label>
                    <input
                      type="text"
                      value={summary}
                      onChange={(e) => setSummary(e.target.value)}
                      placeholder="Ví dụ: Hệ thống tạm ngắt tính năng xuất bản Ebook để nâng cấp hạ tầng mã hóa"
                      className="w-full h-10 px-3.5 bg-white border border-slate-200 hover:border-slate-300 rounded-lg text-slate-800 focus:outline-none focus:border-[#00875A] focus:ring-2 focus:ring-emerald-500/10 shadow-2xs transition-all"
                      required
                    />
                  </div>

                  {/* Full Content */}
                  <div>
                    <label className="block font-bold text-slate-700 mb-1.5">Nội Dung Chi Tiết Bản Tin *</label>
                    <textarea
                      value={content}
                      onChange={(e) => setContent(e.target.value)}
                      rows={5}
                      placeholder="Điền nội dung chi tiết thông báo gửi đến người bán..."
                      className="w-full p-3.5 bg-white border border-slate-200 hover:border-slate-300 rounded-lg text-slate-800 focus:outline-none focus:border-[#00875A] focus:ring-2 focus:ring-emerald-500/10 leading-relaxed shadow-2xs transition-all"
                      required
                    />
                  </div>

                  {/* Action Link (Bắt buộc chọn đích đến hoặc Mở popup chi tiết tránh 404) */}
                  <div className="space-y-2.5 pt-1">
                    <div>
                      <label className="block font-bold text-slate-700 mb-1.5">Đích Đến Khi Bấm Thông Báo *</label>
                      <select
                        value={[
                          '#detail',
                          '/books',
                          '/flash-sales',
                          '/vouchers',
                          '/seller/finance',
                          '/seller/orders',
                          '/seller/promotions',
                          '/seller/notifications',
                          '/shipper',
                        ].includes(actionUrl) ? actionUrl : 'CUSTOM'}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val === 'CUSTOM') {
                            if (actionUrl === '#detail') setActionUrl('/');
                          } else {
                            setActionUrl(val);
                          }
                        }}
                        className="w-full h-10 px-3.5 bg-white border border-slate-200 hover:border-slate-300 rounded-lg font-medium text-slate-800 focus:outline-none focus:border-[#00875A] focus:ring-2 focus:ring-emerald-500/10 shadow-2xs transition-all"
                      >
                        <option value="#detail">Mở Popup Chi Tiết Thông Báo (An toàn - Không 404)</option>
                        <option value="/books">Trang Khám Phá Sách (/books)</option>
                        <option value="/flash-sales">Trang Giờ Vàng Flash Sale (/flash-sales)</option>
                        <option value="/vouchers">Trang Kho Voucher (/vouchers)</option>
                        <option value="/seller/finance">Ví &amp; Doanh Thu Seller (/seller/finance)</option>
                        <option value="/seller/orders">Đơn Hàng Seller (/seller/orders)</option>
                        <option value="/seller/promotions">Khuyến Mãi Seller (/seller/promotions)</option>
                        <option value="/seller/notifications">Trung Tâm Thông Báo Seller (/seller/notifications)</option>
                        <option value="/shipper">Cổng Bưu Tá (/shipper)</option>
                        <option value="CUSTOM">Nhập đường dẫn tùy chỉnh...</option>
                      </select>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      <div>
                        <label className="block font-bold text-slate-700 mb-1.5">Đường Dẫn Chi Tiết *</label>
                        <input
                          type="text"
                          value={actionUrl}
                          onChange={(e) => setActionUrl(e.target.value)}
                          placeholder="Ví dụ: #detail hoặc /seller/finance"
                          className="w-full h-10 px-3.5 bg-white border border-slate-200 hover:border-slate-300 rounded-lg font-medium text-slate-800 focus:outline-none focus:border-[#00875A] focus:ring-2 focus:ring-emerald-500/10 shadow-2xs transition-all"
                          required
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1.5">Nhãn Nút Bấm</label>
                        <input
                          type="text"
                          value={actionLabel}
                          onChange={(e) => setActionLabel(e.target.value)}
                          placeholder="Ví dụ: Xem chi tiết / Kiểm Tra Ví"
                          className="w-full h-10 px-3.5 bg-white border border-slate-200 hover:border-slate-300 rounded-lg font-medium text-slate-800 focus:outline-none focus:border-[#00875A] focus:ring-2 focus:ring-emerald-500/10 shadow-2xs transition-all"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* Right Column: Đối Tượng, Kênh Phát Sóng & Lịch Trình */}
                <div className="space-y-4">
                  {/* Target Audience Section */}
                  <div className="p-4 sm:p-5 bg-slate-50/70 rounded-2xl border border-slate-200/80 space-y-3.5">
                    <div className="flex items-center justify-between">
                      <label className="block font-black text-slate-800 text-xs">1. Đối Tượng &amp; Nhóm Nhận Thông Báo *</label>
                      <span className="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                        Đa vai trò
                      </span>
                    </div>

                    {/* 4 Role Selector Cards (2x2 Grid for optimal breathing room) */}
                    <div className="grid grid-cols-2 gap-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          setTargetRole('ALL');
                          setTargetType('ALL');
                        }}
                        className={`p-3 rounded-xl border text-left cursor-pointer transition-all flex flex-col gap-1 ${
                          targetRole === 'ALL'
                            ? 'border-[#00875A] bg-emerald-50/90 text-[#00875A] shadow-xs ring-2 ring-emerald-500/20'
                            : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50/50'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 font-bold text-xs">
                          <span className="material-symbols-outlined text-[17px]">hub</span>
                          <span>Toàn Sàn</span>
                        </div>
                        <span className="text-[10.5px] text-slate-500">Bạn đọc + Shop + Bưu tá</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setTargetRole('SELLER')}
                        className={`p-3 rounded-xl border text-left cursor-pointer transition-all flex flex-col gap-1 ${
                          targetRole === 'SELLER'
                            ? 'border-[#00875A] bg-emerald-50/90 text-[#00875A] shadow-xs ring-2 ring-emerald-500/20'
                            : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50/50'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 font-bold text-xs">
                          <span className="material-symbols-outlined text-[17px]">storefront</span>
                          <span>Người Bán</span>
                        </div>
                        <span className="text-[10.5px] text-slate-500">Các NXB &amp; Gian hàng</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setTargetRole('CUSTOMER');
                          setTargetSegment('ALL_CUSTOMERS');
                        }}
                        className={`p-3 rounded-xl border text-left cursor-pointer transition-all flex flex-col gap-1 ${
                          targetRole === 'CUSTOMER'
                            ? 'border-[#00875A] bg-emerald-50/90 text-[#00875A] shadow-xs ring-2 ring-emerald-500/20'
                            : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50/50'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 font-bold text-xs">
                          <span className="material-symbols-outlined text-[17px]">menu_book</span>
                          <span>Độc Giả</span>
                        </div>
                        <span className="text-[10.5px] text-slate-500">Người mua &amp; Đọc Ebook</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setTargetRole('SHIPPER');
                          setTargetSegment('ALL_SHIPPERS');
                        }}
                        className={`p-3 rounded-xl border text-left cursor-pointer transition-all flex flex-col gap-1 ${
                          targetRole === 'SHIPPER'
                            ? 'border-[#00875A] bg-emerald-50/90 text-[#00875A] shadow-xs ring-2 ring-emerald-500/20'
                            : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50/50'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 font-bold text-xs">
                          <span className="material-symbols-outlined text-[17px]">local_shipping</span>
                          <span>Bưu Tá</span>
                        </div>
                        <span className="text-[10.5px] text-slate-500">Shipper toàn mạng lưới</span>
                      </button>
                    </div>

                    {/* Sub Options for SELLER */}
                    {targetRole === 'SELLER' && (
                      <div className="p-3.5 bg-white rounded-xl border border-slate-200 space-y-3">
                        <span className="text-[11.5px] font-bold text-slate-600 block">Phạm vi gian hàng người bán:</span>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <label className="flex items-center gap-2 p-2.5 rounded-lg bg-slate-50/70 border border-slate-200 cursor-pointer text-xs font-semibold hover:bg-slate-100/70 transition-colors">
                            <input
                              type="radio"
                              name="targetType"
                              checked={targetType === 'ALL'}
                              onChange={() => setTargetType('ALL')}
                              className="text-[#00875A]"
                            />
                            <span>Toàn Sàn (100%)</span>
                          </label>
                          <label className="flex items-center gap-2 p-2.5 rounded-lg bg-slate-50/70 border border-slate-200 cursor-pointer text-xs font-semibold hover:bg-slate-100/70 transition-colors">
                            <input
                              type="radio"
                              name="targetType"
                              checked={targetType === 'SEGMENT'}
                              onChange={() => setTargetType('SEGMENT')}
                              className="text-[#00875A]"
                            />
                            <span>Theo Nhóm</span>
                          </label>
                          <label className="flex items-center gap-2 p-2.5 rounded-lg bg-slate-50/70 border border-slate-200 cursor-pointer text-xs font-semibold hover:bg-slate-100/70 transition-colors">
                            <input
                              type="radio"
                              name="targetType"
                              checked={targetType === 'DIRECT'}
                              onChange={() => setTargetType('DIRECT')}
                              className="text-[#00875A]"
                            />
                            <span>Gửi Riêng 1 Shop</span>
                          </label>
                        </div>

                        {targetType === 'SEGMENT' && (
                          <div className="pt-1">
                            <label className="block font-bold text-slate-600 mb-1">Chọn Phân Khúc Người Bán:</label>
                            <select
                              value={targetSegment}
                              onChange={(e) => setTargetSegment(e.target.value as any)}
                              className="w-full h-10 px-3.5 bg-slate-50 border border-slate-200 rounded-lg font-semibold text-xs"
                            >
                              <option value="DIGITAL_SELLERS">Nhà Xuất Bản &amp; Đối Tác Sách Số (Ebook DRM)</option>
                              <option value="PHYSICAL_SELLERS">Gian Hàng Sách In &amp; Sách Cũ</option>
                              <option value="NEW_SELLERS">Shop Mới Gia Nhập (&lt; 30 Ngày)</option>
                              <option value="AT_RISK_SELLERS">Shop Có Cảnh Báo Vi Phạm / Tỷ Lệ Hủy Cao</option>
                            </select>
                          </div>
                        )}

                        {targetType === 'DIRECT' && (
                          <div className="pt-1">
                            <label className="block font-bold text-slate-600 mb-1">Chọn Gian Hàng Đích Danh:</label>
                            <select
                              value={targetBusinessId}
                              onChange={(e) => setTargetBusinessId(e.target.value)}
                              className="w-full h-10 px-3.5 bg-slate-50 border border-slate-200 rounded-lg font-semibold text-xs"
                              required
                            >
                              <option value="">-- Chọn một Gian Hàng / Doanh Nghiệp --</option>
                              {businesses.map((b) => (
                                <option key={b.id} value={b.id}>
                                  {b.name} ({b.email || b.phone || 'NXB Đối Tác'})
                                </option>
                              ))}
                            </select>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Sub Options for CUSTOMER */}
                    {targetRole === 'CUSTOMER' && (
                      <div className="p-3.5 bg-white rounded-xl border border-slate-200 space-y-2">
                        <label className="block font-bold text-slate-600 text-xs">Phân khúc Độc Giả / Khách Hàng:</label>
                        <select
                          value={targetSegment}
                          onChange={(e) => setTargetSegment(e.target.value as any)}
                          className="w-full h-10 px-3.5 bg-slate-50 border border-slate-200 rounded-lg font-semibold text-xs"
                        >
                          <option value="ALL_CUSTOMERS">Toàn Bộ Bạn Đọc (100% Khách Hàng Đã Đăng Ký Tài Khoản)</option>
                          <option value="VIP_CUSTOMERS">Độc Giả Thân Thiết / Khách Mua Ebook Thường Xuyên (VIP)</option>
                          <option value="CUSTOMERS_WITH_ACTIVE_ORDERS">Khách Hàng Đang Có Đơn Vận Chuyển Trong 48 Giờ Qua</option>
                        </select>
                      </div>
                    )}

                    {/* Sub Options for SHIPPER */}
                    {targetRole === 'SHIPPER' && (
                      <div className="p-3.5 bg-white rounded-xl border border-slate-200 space-y-2">
                        <label className="block font-bold text-slate-600 text-xs">Phân nhóm Đội Ngũ Bưu Tá / Shipper:</label>
                        <select
                          value={targetSegment}
                          onChange={(e) => setTargetSegment(e.target.value as any)}
                          className="w-full h-10 px-3.5 bg-slate-50 border border-slate-200 rounded-lg font-semibold text-xs"
                        >
                          <option value="ALL_SHIPPERS">Toàn Bộ Đội Ngũ Bưu Tá Trên Toàn Quốc</option>
                          <option value="ONLINE_SHIPPERS">Bưu Tá Đang Bật Trạng Thái Trực Tuyến (Sẵn Sàng Nhận Đơn)</option>
                          <option value="REGION_HANOI">Bưu Cục Khu Vực Hà Nội &amp; Các Tỉnh Miền Bắc</option>
                          <option value="REGION_HCMC">Bưu Cục Khu Vực TP.HCM &amp; Các Tỉnh Miền Nam</option>
                          <option value="REGION_OTHER">Bưu Cục Miền Trung &amp; Các Tỉnh Thành Khác</option>
                        </select>
                      </div>
                    )}

                    {/* Hint for ALL */}
                    {targetRole === 'ALL' && (
                      <div className="p-3 bg-emerald-50 rounded-xl border border-emerald-200 text-emerald-900 text-[11.5px] flex items-center gap-2">
                        <span className="material-symbols-outlined text-[18px] text-emerald-700 shrink-0">info</span>
                        <span>Bản tin sẽ được phát sóng đồng thời trên cả 3 giao diện: Cửa hàng Khách mua, Dashboard Shop và Ứng dụng Bưu tá.</span>
                      </div>
                    )}
                  </div>

                  {/* Channels & Placement Section */}
                  <div className="p-4 sm:p-5 bg-slate-50/70 rounded-2xl border border-slate-200/80 space-y-2.5">
                    <label className="block font-black text-slate-800 text-xs">2. Vị Trí &amp; Kênh Hiển Thị</label>
                    <div className="space-y-2 text-xs font-semibold">
                      <label className="flex items-center gap-2.5 p-2.5 rounded-xl border border-slate-200/80 bg-white hover:bg-slate-50 transition-colors cursor-pointer">
                        <input
                          type="checkbox"
                          checked={channels.includes('TOP_BAR')}
                          onChange={(e) => {
                            if (e.target.checked) setChannels([...channels, 'TOP_BAR']);
                            else setChannels(channels.filter((c) => c !== 'TOP_BAR'));
                          }}
                          className="w-4 h-4 rounded text-[#00875A]"
                        />
                        <span className="text-slate-700">Ghim Thanh Notice Trên Cùng (WordPress Style)</span>
                      </label>

                      <label className="flex items-center gap-2.5 p-2.5 rounded-xl border border-slate-200/80 bg-white hover:bg-slate-50 transition-colors cursor-pointer">
                        <input
                          type="checkbox"
                          checked={channels.includes('BELL')}
                          onChange={(e) => {
                            if (e.target.checked) setChannels([...channels, 'BELL']);
                            else setChannels(channels.filter((c) => c !== 'BELL'));
                          }}
                          className="w-4 h-4 rounded text-[#00875A]"
                        />
                        <span className="text-slate-700">Chuông &amp; Trung Tâm Thông Báo Riêng</span>
                      </label>

                      <label className="flex items-center gap-2.5 p-2.5 rounded-xl border border-slate-200/80 bg-white hover:bg-slate-50 transition-colors cursor-pointer">
                        <input
                          type="checkbox"
                          checked={channels.includes('MODAL')}
                          onChange={(e) => {
                            if (e.target.checked) setChannels([...channels, 'MODAL']);
                            else setChannels(channels.filter((c) => c !== 'MODAL'));
                          }}
                          className="w-4 h-4 rounded text-[#00875A]"
                        />
                        <span className="text-slate-700">Bật Modal Bắt Buộc Đọc Khi Đăng Nhập</span>
                      </label>
                    </div>
                  </div>

                  {/* Scheduling & Recurring Section */}
                  <div className="p-4 sm:p-5 bg-slate-50/70 rounded-2xl border border-slate-200/80 space-y-3">
                    <label className="block font-black text-slate-800 text-xs">3. Thời Gian &amp; Lịch Phát Sóng</label>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <label className="flex items-center gap-2 p-2.5 rounded-xl bg-white border border-slate-200 hover:border-slate-300 cursor-pointer font-semibold text-xs transition-colors">
                        <input
                          type="radio"
                          name="scheduleType"
                          checked={scheduleType === 'INSTANT'}
                          onChange={() => setScheduleType('INSTANT')}
                          className="text-[#00875A]"
                        />
                        <span>Phát Sóng Ngay</span>
                      </label>

                      <label className="flex items-center gap-2 p-2.5 rounded-xl bg-white border border-slate-200 hover:border-slate-300 cursor-pointer font-semibold text-xs transition-colors">
                        <input
                          type="radio"
                          name="scheduleType"
                          checked={scheduleType === 'SCHEDULED'}
                          onChange={() => setScheduleType('SCHEDULED')}
                          className="text-[#00875A]"
                        />
                        <span>Hẹn Giờ Gửi</span>
                      </label>

                      <label className="flex items-center gap-2 p-2.5 rounded-xl bg-white border border-slate-200 hover:border-slate-300 cursor-pointer font-semibold text-xs transition-colors">
                        <input
                          type="radio"
                          name="scheduleType"
                          checked={scheduleType === 'RECURRING'}
                          onChange={() => setScheduleType('RECURRING')}
                          className="text-[#00875A]"
                        />
                        <span>Định Kỳ</span>
                      </label>
                    </div>

                    {scheduleType === 'RECURRING' && (
                      <div className="pt-1">
                        <label className="block font-bold text-slate-600 mb-1">Quy Tắc Lặp Lại Định Kỳ:</label>
                        <select
                          value={recurringRule}
                          onChange={(e) => setRecurringRule(e.target.value as any)}
                          className="w-full h-10 px-3.5 bg-white border border-slate-200 rounded-lg font-semibold text-xs"
                        >
                          <option value="BI_MONTHLY">Ngày 1 &amp; Ngày 15 hàng tháng (Kỳ đối soát Ví Escrow)</option>
                          <option value="WEEKLY_MONDAY">8:00 Sáng thứ Hai hàng tuần (Báo cáo kinh doanh tuần)</option>
                          <option value="MONTHLY_FIRST">Ngày 1 đầu tháng (Tổng kết doanh số &amp; chiết khấu)</option>
                        </select>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Form Buttons Footer */}
              <div className="pt-5 border-t border-slate-100 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setIsComposerOpen(false)}
                  className="px-5 py-2.5 rounded-xl text-slate-600 hover:bg-slate-100 font-bold transition-colors cursor-pointer text-xs"
                >
                  Hủy Bỏ
                </button>
                <button
                  type="submit"
                  className="bg-[#00875A] hover:bg-[#00704A] text-white px-6 py-2.5 rounded-xl font-bold transition-all shadow-sm hover:shadow active:scale-98 inline-flex items-center gap-2 cursor-pointer text-xs"
                >
                  <span className="material-symbols-outlined text-[17px]">send</span>
                  <span>Phát Sóng Thông Báo Ngay</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 6. Detail View Modal */}
      {detailNotif && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white rounded-3xl max-w-xl w-full p-6 sm:p-7 space-y-5 shadow-2xl border border-slate-100 animate-in zoom-in-95 duration-150">
            <div className="flex items-start justify-between gap-4 pb-3 border-b border-slate-100">
              <div className="space-y-1">
                <span className={`text-[10px] font-black uppercase px-2 py-0.5 rounded-md border ${getCategoryMeta(detailNotif.category).color}`}>
                  {getCategoryMeta(detailNotif.category).label}
                </span>
                <h2 className="text-xl font-black text-slate-900 leading-tight">
                  {detailNotif.title}
                </h2>
                <p className="text-xs text-slate-400">
                  Phát sóng lúc: {new Date(detailNotif.createdAt).toLocaleString('vi-VN')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetailNotif(null)}
                className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 flex items-center justify-center transition-colors cursor-pointer shrink-0"
              >
                <span className="material-symbols-outlined text-[18px]">close</span>
              </button>
            </div>

            <div className="space-y-3 text-xs sm:text-sm text-slate-700 leading-relaxed whitespace-pre-wrap max-h-64 overflow-y-auto">
              <div className="p-3 bg-slate-50 rounded-2xl border border-slate-200/60 font-semibold text-slate-800">
                {detailNotif.summary}
              </div>
              <p>{detailNotif.content}</p>
            </div>

            <div className="p-3 bg-emerald-50/60 rounded-2xl border border-emerald-100 text-xs text-emerald-950 flex items-center justify-between">
              <div>
                <span className="font-bold">Đã có {detailNotif.readByBusinessIds?.length || 0} shop</span> xác nhận đọc bản tin này.
              </div>
              {detailNotif.isPinnedTop && (
                <span className="text-[10.5px] font-bold text-amber-700 bg-amber-100 px-2 py-0.5 rounded-full">
                  Đang ghim Top Notice
                </span>
              )}
            </div>

            <div className="pt-2 flex justify-end">
              <button
                type="button"
                onClick={() => setDetailNotif(null)}
                className="bg-slate-100 hover:bg-slate-200 text-slate-700 px-5 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer"
              >
                Đóng
              </button>
            </div>
          </div>
        </div>
      )}
      <CountdownConfirmModal
        isOpen={Boolean(deleteNotifId)}
        title="Xác nhận thu hồi / xóa thông báo"
        description="Bạn có chắc chắn muốn thu hồi và xóa thông báo này khỏi hệ thống?"
        countdownSeconds={5}
        confirmLabel="Thu hồi thông báo"
        onCancel={() => setDeleteNotifId(null)}
        onConfirm={executeDeleteNotif}
      />
    </div>
  );
}
