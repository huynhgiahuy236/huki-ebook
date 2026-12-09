"use client";

import React, { useEffect, useState, useMemo, useCallback } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { businessApi } from '@/ui/api/businessApi';
import { useAuth } from '@/ui/context/AuthContext';
import { useToast } from '@/ui/context/ToastContext';
import { realtimeSyncBus } from '@/ui/services/realtimeSyncBus';
import GroupedDataTable, { Column } from '@/ui/components/common/GroupedDataTable';
import {
  DataTableFilterBar,
  DateFilterValue,
  matchesDateFilter,
  BulkActionGroup,
} from '@/ui/components/common';
import { SellerActionButton } from '@/ui/components/seller/SellerUI';
import {
  UpdateRequestNotification,
  BusinessAuditLogEntry,
  REQUEST_FIELD_LABELS,
  formatBusinessTypeLabel,
  getRequestStatusBadge,
  getRequestedFieldLabels,
  describeBusinessAuditLog,
} from './notificationUtils';

const notificationBulkActionGroups: BulkActionGroup[] = [
  {
    groupLabel: 'TRẠNG THÁI THÔNG BÁO',
    actions: [
      { value: 'MARK_READ', label: 'Đánh dấu các yêu cầu đã chọn là đã đọc' },
      {
        value: 'DELETE_SELECTED',
        label: 'Xóa các thông báo đã chọn',
        isDanger: true,
        confirmMessage: 'Bạn có chắc chắn muốn xóa các thông báo yêu cầu đã chọn?',
      },
    ],
  },
];

export default function SellerBusinessNotificationsPage() {
  const router = useRouter();
  const { user, activeBusinessId } = useAuth();
  const { showToast } = useToast();

  const [loading, setLoading] = useState(true);
  const [requests, setRequests] = useState<UpdateRequestNotification[]>([]);
  const [auditLogs, setAuditLogs] = useState<BusinessAuditLogEntry[]>([]);
  const [resolvedBusinessId, setResolvedBusinessId] = useState<string | undefined>(undefined);

  // Separated 2 main parts: 1) GroupedDataTable for Update Requests, 2) Normal History for System Audit Logs
  const [sectionTab, setSectionTab] = useState<'REQUESTS' | 'HISTORY'>('REQUESTS');

  // Filter & Pagination State for Part 1 (GroupedDataTable)
  const [statusTab, setStatusTab] = useState<'ALL' | 'APPROVED' | 'REJECTED' | 'PENDING'>('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  const [dateFilter, setDateFilter] = useState<DateFilterValue>({ mode: 'ALL_TIME' });
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [currentPage, setCurrentPage] = useState(1);

  // Filter & Pagination State for Part 2 (System History)
  const [historySearch, setHistorySearch] = useState('');
  const [historyPage, setHistoryPage] = useState(1);

  // Local storage state for Read & Deleted tracking
  const [readMap, setReadMap] = useState<Record<string, boolean>>({});
  const [deletedMap, setDeletedMap] = useState<Record<string, boolean>>({});

  const bizId = user?.business?.id || activeBusinessId || resolvedBusinessId;

  useEffect(() => {
    if (!bizId || typeof window === 'undefined') return;
    try {
      const storedRead = JSON.parse(localStorage.getItem(`huki_read_req_noti_${bizId}`) || '{}');
      const storedDeleted = JSON.parse(localStorage.getItem(`huki_deleted_req_noti_${bizId}`) || '{}');
      setReadMap(storedRead);
      setDeletedMap(storedDeleted);
    } catch {
      // ignore
    }
  }, [bizId]);

  const loadNotifications = useCallback(async () => {
    setLoading(true);
    try {
      const [reqRes, auditRes, bizRes] = await Promise.all([
        businessApi.getMyUpdateRequests(),
        businessApi.getMyAuditLogs({ limit: 50 }).catch(() => ({ success: false, data: null as any })),
        businessApi.getMyBusiness().catch(() => ({ success: false, data: null as any })),
      ]);

      if (bizRes?.success && bizRes.data?.id) {
        setResolvedBusinessId(bizRes.data.id);
      }

      if (reqRes.success && reqRes.data) {
        const list = Array.isArray(reqRes.data) ? reqRes.data : (reqRes.data as any).data || [];
        setRequests(list);
      }

      if (auditRes?.success && auditRes.data) {
        const logItems = Array.isArray(auditRes.data.items)
          ? auditRes.data.items
          : Array.isArray(auditRes.data)
          ? auditRes.data
          : [];
        setAuditLogs(logItems);
      }
    } catch (err) {
      console.error('Failed to load business update notifications:', err);
      showToast?.('Không thể tải danh sách thông báo.', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadNotifications();
  }, [loadNotifications]);

  useEffect(() => {
    const handleSync = () => {
      if (!bizId || typeof window === 'undefined') return;
      try {
        const storedRead = JSON.parse(localStorage.getItem(`huki_read_req_noti_${bizId}`) || '{}');
        const storedDeleted = JSON.parse(localStorage.getItem(`huki_deleted_req_noti_${bizId}`) || '{}');
        setReadMap(storedRead);
        setDeletedMap(storedDeleted);
      } catch {
        // ignore
      }
    };
    window.addEventListener('huki_noti_updated', handleSync);
    window.addEventListener('storage', handleSync);
    const unsubRealtime = realtimeSyncBus.subscribe((msg) => {
      if (
        msg.type === 'BUSINESS_STATUS_UPDATED' ||
        msg.type === 'BUSINESS_APPROVED' ||
        msg.type === 'BUSINESS_REVISION_SUBMITTED'
      ) {
        void loadNotifications();
      }
    });
    return () => {
      window.removeEventListener('huki_noti_updated', handleSync);
      window.removeEventListener('storage', handleSync);
      unsubRealtime();
    };
  }, [bizId, loadNotifications]);

  const nonDeletedRequests = useMemo(() => {
    return requests.filter((req) => !deletedMap[req.id]);
  }, [requests, deletedMap]);

  const counts = useMemo(() => {
    return {
      all: nonDeletedRequests.length,
      approved: nonDeletedRequests.filter((r) => r.status === 'APPROVED').length,
      rejected: nonDeletedRequests.filter((r) => r.status === 'REJECTED').length,
      pending: nonDeletedRequests.filter((r) => r.status === 'PENDING').length,
      unread: nonDeletedRequests.filter((r) => !readMap[r.id]).length,
      audit: auditLogs.length,
    };
  }, [nonDeletedRequests, readMap, auditLogs]);

  const filteredRequests = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return nonDeletedRequests.filter((req) => {
      const matchStatus = statusTab === 'ALL' || req.status === statusTab;
      const matchDate = matchesDateFilter(req.createdAt, dateFilter);
      const matchSearch =
        !q ||
        req.id.toLowerCase().includes(q) ||
        (req.requestedData?.name || '').toLowerCase().includes(q) ||
        (req.requestedData?.storeName || '').toLowerCase().includes(q) ||
        (req.rejectionReason || '').toLowerCase().includes(q);
      return matchStatus && matchDate && matchSearch;
    });
  }, [nonDeletedRequests, statusTab, dateFilter, searchTerm]);

  const pageSize = 10;
  const totalPages = Math.max(1, Math.ceil(filteredRequests.length / pageSize));
  const paginatedRequests = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredRequests.slice(start, start + pageSize);
  }, [filteredRequests, currentPage]);

  const filteredAuditLogs = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    if (!q) return auditLogs;
    return auditLogs.filter((log) => {
      const desc = describeBusinessAuditLog(log);
      return (
        log.id.toLowerCase().includes(q) ||
        desc.title.toLowerCase().includes(q) ||
        desc.summary.toLowerCase().includes(q) ||
        (log.changedFields || []).some((f) => (REQUEST_FIELD_LABELS[f] || f).toLowerCase().includes(q))
      );
    });
  }, [auditLogs, historySearch]);

  const historyPageSize = 10;
  const historyTotalPages = Math.max(1, Math.ceil(filteredAuditLogs.length / historyPageSize));
  const paginatedAuditLogs = useMemo(() => {
    const start = (historyPage - 1) * historyPageSize;
    return filteredAuditLogs.slice(start, start + historyPageSize);
  }, [filteredAuditLogs, historyPage]);

  const markAsRead = useCallback(
    (reqId: string) => {
      if (!bizId || readMap[reqId] || typeof window === 'undefined') return;
      const updated = { ...readMap, [reqId]: true };
      setReadMap(updated);
      localStorage.setItem(`huki_read_req_noti_${bizId}`, JSON.stringify(updated));
      window.dispatchEvent(new CustomEvent('huki_noti_updated'));
    },
    [bizId, readMap]
  );

  const markAllAsRead = useCallback(() => {
    if (!bizId || nonDeletedRequests.length === 0 || typeof window === 'undefined') return;
    const updated = { ...readMap };
    nonDeletedRequests.forEach((r) => {
      updated[r.id] = true;
    });
    setReadMap(updated);
    localStorage.setItem(`huki_read_req_noti_${bizId}`, JSON.stringify(updated));
    window.dispatchEvent(new CustomEvent('huki_noti_updated'));
    showToast?.('Đã đánh dấu tất cả yêu cầu là đã đọc.', 'success');
  }, [bizId, nonDeletedRequests, readMap, showToast]);

  const handleDeleteOne = useCallback(
    (reqId: string) => {
      if (!bizId || typeof window === 'undefined') return;
      const updated = { ...deletedMap, [reqId]: true };
      setDeletedMap(updated);
      localStorage.setItem(`huki_deleted_req_noti_${bizId}`, JSON.stringify(updated));
      setSelectedIds((prev) => prev.filter((id) => id !== reqId));
      window.dispatchEvent(new CustomEvent('huki_noti_updated'));
      showToast?.('Đã xóa 1 thông báo yêu cầu.', 'success');
    },
    [bizId, deletedMap, showToast]
  );

  const handleExecuteBulkAction = useCallback(
    (actionId: string) => {
      if (!bizId || selectedIds.length === 0 || typeof window === 'undefined') return;
      if (actionId === 'MARK_READ') {
        const updated = { ...readMap };
        selectedIds.forEach((id) => {
          updated[id] = true;
        });
        setReadMap(updated);
        localStorage.setItem(`huki_read_req_noti_${bizId}`, JSON.stringify(updated));
        window.dispatchEvent(new CustomEvent('huki_noti_updated'));
        showToast?.(`Đã đánh dấu đã đọc ${selectedIds.length} thông báo.`, 'success');
        setSelectedIds([]);
      } else if (actionId === 'DELETE_SELECTED') {
        const updated = { ...deletedMap };
        selectedIds.forEach((id) => {
          updated[id] = true;
        });
        setDeletedMap(updated);
        localStorage.setItem(`huki_deleted_req_noti_${bizId}`, JSON.stringify(updated));
        const count = selectedIds.length;
        setSelectedIds([]);
        window.dispatchEvent(new CustomEvent('huki_noti_updated'));
        showToast?.(`Đã xóa ${count} thông báo đã chọn.`, 'success');
      }
    },
    [bizId, selectedIds, readMap, deletedMap, showToast]
  );

  const handleOpenDetail = useCallback(
    (req: UpdateRequestNotification) => {
      markAsRead(req.id);
      router.push(`/seller/business/notifications/${encodeURIComponent(req.id)}`);
    },
    [markAsRead, router]
  );

  const filterTabs = useMemo(
    () => [
      { key: 'ALL', label: 'Tất cả', count: counts.all },
      { key: 'APPROVED', label: 'Đã duyệt', count: counts.approved },
      { key: 'REJECTED', label: 'Bị từ chối', count: counts.rejected },
      { key: 'PENDING', label: 'Đang chờ', count: counts.pending },
    ],
    [counts]
  );

  const requestColumns = useMemo<Column<UpdateRequestNotification>[]>(
    () => [
      {
        key: 'code',
        title: 'Mã Yêu Cầu & Thời Gian',
        width: 210,
        render: (_val, req) => {
          const isUnread = !readMap[req.id];
          return (
            <div className="flex items-start gap-2 py-1">
              {isUnread && (
                <span
                  className="w-2 h-2 rounded-full bg-rose-500 mt-1.5 shrink-0"
                  title="Chưa đọc"
                />
              )}
              <div className="min-w-0">
                <div className="font-mono font-bold text-xs text-slate-900 truncate">
                  #{req.id.slice(0, 12)}
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5 font-mono">
                  {new Date(req.createdAt).toLocaleString('vi-VN')}
                </div>
              </div>
            </div>
          );
        },
      },
      {
        key: 'changes',
        title: 'Nội Dung Đề Xuất Cập Nhật',
        width: 280,
        render: (_val, req) => {
          const fields = getRequestedFieldLabels(req);
          const displayTitle =
            req.requestedData?.name || req.requestedData?.storeName || 'Cập nhật hồ sơ gian hàng';
          return (
            <div className="py-1 space-y-1 min-w-0">
              <p className="text-xs font-semibold text-slate-900 truncate">{displayTitle}</p>
              {fields.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-[10.5px] font-medium text-slate-600 bg-slate-100 px-2 py-0.5 rounded-full">
                    {fields.slice(0, 2).join(', ')}
                    {fields.length > 2 ? ` (+${fields.length - 2})` : ''}
                  </span>
                </div>
              ) : (
                <span className="text-[11px] text-slate-400 italic">Cập nhật thông tin hồ sơ</span>
              )}
            </div>
          );
        },
      },
      {
        key: 'status',
        title: 'Trạng Thái Thẩm Định',
        width: 175,
        align: 'center',
        render: (_val, req) => {
          const badge = getRequestStatusBadge(req.status);
          return (
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold whitespace-nowrap ${badge.className}`}
            >
              <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${badge.dotColor}`} />
              <span>{badge.label}</span>
            </span>
          );
        },
      },
      {
        key: 'feedback',
        title: 'Phản Hồi Từ Sàn',
        width: 250,
        render: (_val, req) => {
          const upper = (req.status || '').toUpperCase();
          if (upper === 'REJECTED') {
            return (
              <p className="text-xs text-rose-700 font-medium line-clamp-2">
                {req.rejectionReason || 'Hồ sơ chưa đáp ứng yêu cầu, vui lòng kiểm tra và gửi lại.'}
              </p>
            );
          }
          if (upper === 'APPROVED') {
            return (
              <p className="text-xs text-emerald-700 font-medium">
                {req.adminNote || 'Thông tin mới đã được áp dụng lên hệ thống.'}
              </p>
            );
          }
          return (
            <p className="text-xs text-slate-500 italic">
              Đang chờ Ban quản trị sàn HuKi thẩm định...
            </p>
          );
        },
      },
      {
        key: 'actions',
        title: 'Thao Tác',
        width: 175,
        align: 'right',
        render: (_val, req) => (
          <div className="flex items-center justify-end gap-1.5">
            <SellerActionButton
              type="button"
              variant="secondary"
              size="sm"
              icon="visibility"
              onClick={() => handleOpenDetail(req)}
            >
              Chi tiết
            </SellerActionButton>
            <SellerActionButton
              type="button"
              variant="danger"
              size="sm"
              icon="delete"
              onClick={() => handleDeleteOne(req.id)}
            >
              Xóa
            </SellerActionButton>
          </div>
        ),
      },
    ],
    [readMap, handleOpenDetail, handleDeleteOne]
  );

  const renderExpandedRequestDetail = (req: UpdateRequestNotification) => {
    const fields = getRequestedFieldLabels(req);
    const data = req.requestedData || {};

    return (
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 bg-white rounded-xl p-4 border border-slate-200/80 shadow-xs text-xs">
        <div className="space-y-1.5">
          <div className="font-bold text-[#003B2B] pb-1.5 border-b border-slate-100 flex items-center gap-1.5">
            <span className="material-symbols-outlined text-[16px] text-[#00875A]">apartment</span>
            <span>Thông Tin Pháp Nhân Đề Xuất</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Tên công ty / NXB:</span>
            <span className="font-semibold text-slate-900 text-right">{data.name || 'Không đổi'}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Mã số thuế:</span>
            <span className="font-mono font-semibold text-slate-900">{data.taxCode || 'Không đổi'}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Mô hình:</span>
            <span className="font-semibold text-slate-900">
              {data.businessType ? formatBusinessTypeLabel(data.businessType) : 'Không đổi'}
            </span>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="font-bold text-[#003B2B] pb-1.5 border-b border-slate-100 flex items-center gap-1.5">
            <span className="material-symbols-outlined text-[16px] text-[#00875A]">storefront</span>
            <span>Gian Hàng &amp; Liên Hệ</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Tên gian hàng:</span>
            <span className="font-semibold text-slate-900 text-right">{data.storeName || 'Không đổi'}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Hotline:</span>
            <span className="font-semibold text-slate-900">{data.phone || 'Không đổi'}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Email:</span>
            <span className="font-semibold text-slate-900 truncate max-w-[180px]">{data.email || 'Không đổi'}</span>
          </div>
        </div>

        <div className="space-y-2 flex flex-col justify-between">
          <div className="space-y-1.5">
            <div className="font-bold text-[#003B2B] pb-1.5 border-b border-slate-100 flex items-center gap-1.5">
              <span className="material-symbols-outlined text-[16px] text-[#00875A]">fact_check</span>
              <span>Trường Gửi Thẩm Định ({fields.length})</span>
            </div>
            <p className="text-slate-600 leading-relaxed">
              {fields.length > 0 ? fields.join(' • ') : 'Chưa có dữ liệu trường thay đổi.'}
            </p>
          </div>
          <div className="pt-1 flex justify-end">
            <button
              type="button"
              onClick={() => handleOpenDetail(req)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#003B2B] text-white font-semibold hover:bg-[#00281d] transition-colors cursor-pointer"
            >
              <span>Mở trang chi tiết đầy đủ</span>
              <span className="material-symbols-outlined text-[15px]">arrow_forward</span>
            </button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-6 w-full max-w-[1600px] mx-auto min-w-0 font-sans animate-in fade-in duration-200 pb-16">
      {/* 1. Header & Breadcrumb */}
      <header className="flex flex-col gap-4 border-b border-slate-200 pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-[#00875A]">
            <Link href="/seller/dashboard" className="hover:underline">
              Kênh Người Bán
            </Link>
            <span>&bull;</span>
            <Link href="/seller/business" className="hover:underline">
              Hồ Sơ Gian Hàng
            </Link>
            <span>&bull;</span>
            <span className="text-slate-600">Thông Báo &amp; Lịch Sử Hồ Sơ</span>
          </div>
          <h1 className="text-xl sm:text-2xl font-bold font-editorial text-slate-900 tracking-tight flex items-center gap-2.5">
            <span className="w-2.5 h-6 rounded-full bg-[#00875A] inline-block" />
            <span>Thông Báo Yêu Cầu &amp; Lịch Sử Hồ Sơ</span>
          </h1>
          <p className="text-xs sm:text-sm text-slate-500">
            Theo dõi kết quả thẩm định cập nhật thông tin doanh nghiệp và nhật ký thay đổi hệ thống.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {sectionTab === 'REQUESTS' && counts.unread > 0 && (
            <button
              type="button"
              onClick={markAllAsRead}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-[#00875A] border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 transition-all cursor-pointer"
            >
              <span className="material-symbols-outlined text-[16px]">mark_email_read</span>
              <span>Đọc tất cả ({counts.unread})</span>
            </button>
          )}
          <button
            type="button"
            onClick={loadNotifications}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 transition-all cursor-pointer shadow-2xs"
          >
            <span className={`material-symbols-outlined text-[16px] ${loading ? 'animate-spin text-[#00875A]' : 'text-slate-500'}`}>
              refresh
            </span>
            <span>Làm mới</span>
          </button>
          <Link
            href="/seller/business"
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-[#003B2B] text-white hover:bg-[#00281d] transition-all shadow-xs"
          >
            <span className="material-symbols-outlined text-[16px]">arrow_back</span>
            <span>Quay lại Hồ Sơ</span>
          </Link>
        </div>
      </header>

      {/* 2. Top-level 2-Section Switcher */}
      <div className="flex flex-wrap items-center gap-2 bg-white p-1.5 rounded-2xl border border-slate-200/80 shadow-2xs self-start">
        <button
          type="button"
          onClick={() => setSectionTab('REQUESTS')}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
            sectionTab === 'REQUESTS'
              ? 'bg-[#003B2B] text-white shadow-xs'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          <span className="material-symbols-outlined text-[16px]">table_chart</span>
          <span>Yêu Cầu Chỉnh Sửa Hồ Sơ</span>
          <span
            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
              sectionTab === 'REQUESTS' ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-700'
            }`}
          >
            {counts.all}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setSectionTab('HISTORY')}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
            sectionTab === 'HISTORY'
              ? 'bg-[#003B2B] text-white shadow-xs'
              : 'text-slate-600 hover:bg-slate-100'
          }`}
        >
          <span className="material-symbols-outlined text-[16px]">history</span>
          <span>Lịch Sử Hệ Thống</span>
          <span
            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
              sectionTab === 'HISTORY' ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-700'
            }`}
          >
            {counts.audit}
          </span>
        </button>
      </div>

      {/* PART 1: GroupedDataTable for Profile Update Requests */}
      {sectionTab === 'REQUESTS' ? (
        <div className="space-y-4">
          <DataTableFilterBar
            searchPlaceholder="Tìm theo mã yêu cầu, tên công ty, lý do từ chối..."
            searchQuery={searchTerm}
            onSearchChange={(v: string) => {
              setSearchTerm(v);
              setCurrentPage(1);
            }}
            className="bg-white p-3.5 rounded-2xl border border-slate-200/80 shadow-2xs"
            tabs={filterTabs}
            activeTab={statusTab}
            onTabChange={(k: string) => {
              setStatusTab(k as any);
              setCurrentPage(1);
            }}
            dateFilter={dateFilter}
            onDateFilterChange={(v: DateFilterValue) => {
              setDateFilter(v);
              setCurrentPage(1);
            }}
            bulkActionGroups={notificationBulkActionGroups}
            selectedCount={selectedIds.length}
            totalCount={filteredRequests.length}
            onExecuteBulkAction={handleExecuteBulkAction}
            onClearSelection={() => setSelectedIds([])}
            itemName="yêu cầu"
          />

          <GroupedDataTable<UpdateRequestNotification>
            columns={requestColumns}
            data={paginatedRequests}
            keyField="id"
            loading={loading}
            selectable={true}
            selectedRowKeys={selectedIds}
            onSelectionChange={(keys) => setSelectedIds(keys as string[])}
            expandable={true}
            expandedRowRender={renderExpandedRequestDetail}
            emptyTitle="Chưa có yêu cầu chỉnh sửa hồ sơ nào"
            emptyMessage={
              searchTerm
                ? `Không tìm thấy yêu cầu khớp với từ khóa "${searchTerm}"`
                : 'Khi bạn gửi yêu cầu cập nhật thông tin doanh nghiệp lên Ban quản trị, kết quả thẩm định sẽ hiển thị tại đây.'
            }
            emptyIcon="notifications_none"
            pagination={{
              currentPage,
              totalPages,
              totalItems: filteredRequests.length,
              pageSize,
              onPageChange: setCurrentPage,
              itemLabel: 'yêu cầu',
            }}
            className="w-full"
          />
        </div>
      ) : (
        /* PART 2: Normal History Timeline for Business System Audit Logs */
        <section className="space-y-4">
          <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <span className="material-symbols-outlined text-[#00875A] text-[18px]">history</span>
                <span>Lịch Sử Hệ Thống &amp; Xác Thực Hồ Sơ</span>
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Ghi nhận tự động các thao tác đăng ký, phê duyệt, gửi OTP và cập nhật hồ sơ doanh nghiệp.
              </p>
            </div>

            <div className="relative w-full sm:w-72">
              <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-[16px]">
                search
              </span>
              <input
                type="text"
                value={historySearch}
                onChange={(e) => {
                  setHistorySearch(e.target.value);
                  setHistoryPage(1);
                }}
                placeholder="Tìm trong lịch sử hệ thống..."
                className="w-full h-9 pl-9 pr-3 rounded-xl border border-slate-200 bg-slate-50/70 text-xs text-slate-900 focus:outline-none focus:border-[#00875A] focus:bg-white"
              />
            </div>
          </div>

          {loading ? (
            <div className="bg-white rounded-2xl border border-slate-200/80 p-12 text-center space-y-3">
              <span className="w-8 h-8 border-3 border-emerald-200 border-t-[#00875A] rounded-full animate-spin inline-block" />
              <p className="text-xs text-slate-500 font-medium">Đang tải lịch sử hệ thống...</p>
            </div>
          ) : paginatedAuditLogs.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200/80 p-10 text-center text-xs text-slate-500">
              Chưa ghi nhận nhật ký hệ thống nào phù hợp.
            </div>
          ) : (
            <div className="bg-white rounded-2xl border border-slate-200/80 divide-y divide-slate-100 shadow-2xs overflow-hidden">
              {paginatedAuditLogs.map((log) => {
                const desc = describeBusinessAuditLog(log);
                const actorLabel =
                  log.actorRole === 'PLATFORM_ADMIN'
                    ? 'Ban quản trị sàn'
                    : log.actorRole === 'SYSTEM'
                    ? 'Hệ thống'
                    : 'Chủ doanh nghiệp / Đối tác';

                const translatedFields = (log.changedFields || [])
                  .filter((f) => f && f !== 'id' && f !== 'updatedAt' && f !== 'createdAt')
                  .map((f) => REQUEST_FIELD_LABELS[f] || f);

                return (
                  <div
                    key={log.id}
                    className="p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70 transition-colors"
                  >
                    <div className="flex items-start gap-3.5 min-w-0">
                      <div className="w-9 h-9 rounded-xl bg-emerald-50 text-[#00875A] flex items-center justify-center shrink-0 mt-0.5">
                        <span className="material-symbols-outlined text-[18px]">{desc.icon}</span>
                      </div>
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${desc.badgeClass}`}
                          >
                            <span className={`w-1.5 h-1.5 rounded-full ${desc.dotColor}`} />
                            <span>{desc.badgeText}</span>
                          </span>
                          <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">
                            {actorLabel}
                          </span>
                          <span className="font-mono text-[11px] text-slate-400">
                            #{String(log.id).slice(0, 12)}
                          </span>
                        </div>
                        <h3 className="text-xs sm:text-sm font-bold text-slate-900">{desc.title}</h3>
                        <p className="text-xs text-slate-600 leading-relaxed">{desc.summary}</p>
                        {translatedFields.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                            <span className="text-[11px] text-slate-500">Trường dữ liệu:</span>
                            {translatedFields.slice(0, 5).map((label, idx) => (
                              <span
                                key={`${label}-${idx}`}
                                className="px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-slate-100 text-slate-700"
                              >
                                {label}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 text-[11px] text-slate-500 font-mono shrink-0">
                      <span className="material-symbols-outlined text-[15px] text-slate-400">schedule</span>
                      <span>{new Date(log.createdAt).toLocaleString('vi-VN')}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {filteredAuditLogs.length > historyPageSize && (
            <div className="flex items-center justify-between bg-white px-4 py-3 rounded-2xl border border-slate-200/80 text-xs text-slate-600">
              <span>
                Hiển thị {(historyPage - 1) * historyPageSize + 1} -{' '}
                {Math.min(historyPage * historyPageSize, filteredAuditLogs.length)} / {filteredAuditLogs.length} bản ghi
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={historyPage <= 1}
                  onClick={() => setHistoryPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 disabled:opacity-40 cursor-pointer hover:bg-slate-50"
                >
                  Trang trước
                </button>
                <span className="font-semibold">
                  {historyPage} / {historyTotalPages}
                </span>
                <button
                  type="button"
                  disabled={historyPage >= historyTotalPages}
                  onClick={() => setHistoryPage((p) => Math.min(historyTotalPages, p + 1))}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 disabled:opacity-40 cursor-pointer hover:bg-slate-50"
                >
                  Trang sau
                </button>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
