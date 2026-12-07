"use client";

import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useToast } from '@/ui/context/ToastContext';
import { realtimeSyncBus } from '@/ui/services/realtimeSyncBus';
import {
  AdminStatusBadge,
  AdminPagination,
  AdminTableContainer,
} from './AdminUI';
import DataTableFilterBar, { DateFilterValue, matchesDateFilter, BulkActionGroup } from '../common/DataTableFilterBar';
import CountdownConfirmModal from '../common/CountdownConfirmModal';
import {
  adminDrmApi,
  type DrmOverviewData,
  type DrmLicenseItem,
} from '@/ui/api/adminDrmApi';

export function AdminDrmVaultView() {
  const { showToast } = useToast();

  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [activeTab, setActiveTab] = useState<'all' | 'secure' | 'revoked'>('all');
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 10;

  const [overview, setOverview] = useState<DrmOverviewData | null>(null);
  const [licenses, setLicenses] = useState<DrmLicenseItem[]>([]);
  const [totalItems, setTotalItems] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [isLoading, setIsLoading] = useState(true);
  const [isRevokingId, setIsRevokingId] = useState<string | null>(null);
  const [isRestoringId, setIsRestoringId] = useState<string | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<DrmLicenseItem | null>(null);
  const [expandedDrmIds, setExpandedDrmIds] = useState<Set<string>>(new Set());
  const [hasActiveReadersPulse, setHasActiveReadersPulse] = useState(false);
  const previousActiveReadersRef = useRef<number | null>(null);

  const [selectedDrmIds, setSelectedDrmIds] = useState<string[]>([]);
  const [dateFilter, setDateFilter] = useState<DateFilterValue>({
    tier1: 'ALL',
    preset: 'ALL',
  });
  const [bulkLoading, setBulkLoading] = useState(false);

  // Debounce tìm kiếm 300ms
  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedSearch(searchQuery);
      setCurrentPage(1);
    }, 300);
    return () => clearTimeout(handler);
  }, [searchQuery]);

  // Load số liệu overview
  const fetchOverview = useCallback(async () => {
    try {
      const res = await adminDrmApi.getOverview();
      if (res.data) {
        setOverview(res.data);
        if (
          previousActiveReadersRef.current !== null &&
          previousActiveReadersRef.current !== res.data.activeReadersCount
        ) {
          setHasActiveReadersPulse(true);
          setTimeout(() => setHasActiveReadersPulse(false), 2000);
        }
        previousActiveReadersRef.current = res.data.activeReadersCount;
      }
    } catch (err) {
      console.error('Lỗi khi tải DRM overview:', err);
    }
  }, []);

  // Load danh sách giấy phép
  const fetchLicenses = useCallback(async (isSilent = false) => {
    if (!isSilent) setIsLoading(true);
    try {
      const res = await adminDrmApi.getLicenses({
        page: currentPage,
        limit: pageSize,
        search: debouncedSearch,
        status: activeTab,
      });

      if (res.data) {
        let items: DrmLicenseItem[] = [];
        let total = 0;
        let pages = 1;

        if (Array.isArray(res.data)) {
          items = res.data;
          total = items.length;
        } else if (typeof res.data === 'object') {
          const raw = res.data as any;
          if (Array.isArray(raw.items)) {
            items = raw.items;
          } else if (Array.isArray(raw.data)) {
            items = raw.data;
          }
          total = Number(raw.total) || items.length;
          pages = Number(raw.totalPages) || Math.ceil(total / pageSize) || 1;
        }

        setLicenses(items);
        setTotalItems(total || items.length);
        setTotalPages(pages);
      }
    } catch (err) {
      if (!isSilent) {
        console.error('Lỗi khi tải danh sách DRM licenses:', err);
        showToast?.('Không thể tải danh sách giấy phép DRM từ máy chủ', 'error');
      }
    } finally {
      if (!isSilent) setIsLoading(false);
    }
  }, [currentPage, pageSize, debouncedSearch, activeTab, showToast]);

  useEffect(() => {
    fetchOverview();
  }, [fetchOverview]);

  useEffect(() => {
    fetchLicenses();
  }, [fetchLicenses]);

  // Gentle Background Auto-Polling (30s) & Lắng nghe RealtimeSyncBus
  useEffect(() => {
    const pollTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        fetchOverview();
        fetchLicenses(true);
      }
    }, 30000);

    const unsubscribe = realtimeSyncBus.subscribe((msg) => {
      if (
        msg.type === 'DRM_READER_JOINED' ||
        msg.type === 'DRM_READER_LEFT' ||
        msg.type === 'DRM_ACTIVE_READERS_CHANGED' ||
        msg.type === 'DRM_LICENSE_REVOKED' ||
        msg.type === 'DRM_LICENSE_RESTORED'
      ) {
        fetchOverview();
        fetchLicenses(true);
      }
    });

    return () => {
      clearInterval(pollTimer);
      unsubscribe();
    };
  }, [fetchOverview, fetchLicenses]);

  // Xử lý khóa Ebook tức thì (ngắt phiên đọc & gửi thông báo)
  const handleRevokeLicense = (item: DrmLicenseItem) => {
    if (isRevokingId) return;
    setRevokeTarget(item);
  };

  const executeRevokeLicense = async () => {
    if (!revokeTarget || isRevokingId) return;
    const item = revokeTarget;
    setRevokeTarget(null);

    setIsRevokingId(item.id);
    try {
      const res = await adminDrmApi.revokeLicense(
        item.id,
        'Vi phạm chính sách bản quyền hoặc tạm ngưng lưu hành theo quyết định của Quản trị viên.'
      );
      if (res.success || res.data) {
        showToast?.(`Đã khóa Ebook "${item.bookTitle}", ngắt phiên đọc trực tuyến và gửi thông báo!`, 'success');
        realtimeSyncBus.publish('DRM_LICENSE_REVOKED', {
          licenseId: item.id,
          bookId: item.bookId,
          reason: `Ebook "${item.bookTitle}" đã bị Quản trị viên tạm khóa quyền đọc.`,
        });
        await Promise.all([fetchLicenses(true), fetchOverview()]);
      } else {
        showToast?.(res.error?.message || 'Không thể khóa Ebook', 'error');
      }
    } catch (err: any) {
      console.error('Lỗi khóa Ebook:', err);
      showToast?.(err?.message || 'Lỗi khi khóa quyền đọc Ebook', 'error');
    } finally {
      setIsRevokingId(null);
    }
  };

  // Xử lý mở khóa quyền đọc Ebook
  const handleRestoreLicense = async (item: DrmLicenseItem) => {
    if (isRestoringId) return;
    setIsRestoringId(item.id);
    try {
      const res = await adminDrmApi.restoreLicense(item.id);
      if (res.success || res.data) {
        showToast?.(`Đã mở khóa Ebook "${item.bookTitle}" và gửi thông báo tới độc giả!`, 'success');
        realtimeSyncBus.publish('DRM_LICENSE_RESTORED', {
          licenseId: item.id,
          bookId: item.bookId,
        });
        await Promise.all([fetchLicenses(true), fetchOverview()]);
      } else {
        showToast?.(res.error?.message || 'Không thể mở khóa Ebook', 'error');
      }
    } catch (err: any) {
      console.error('Lỗi mở khóa Ebook:', err);
      showToast?.(err?.message || 'Lỗi khi mở khóa quyền đọc Ebook', 'error');
    } finally {
      setIsRestoringId(null);
    }
  };

  // Đồng bộ danh sách Ebook số còn thiếu
  const handleScanIntegrity = async () => {
    if (isScanning) return;
    setIsScanning(true);
    showToast?.('Đang đồng bộ danh sách Ebook số từ hệ thống...', 'info');

    try {
      const res = await adminDrmApi.scanIntegrity();
      if (res.data) {
        const { scannedCount } = res.data;
        showToast?.(
          scannedCount === 0
            ? 'Hiện chưa có Ebook số nào trong hệ thống.'
            : `Đã đồng bộ xong ${scannedCount} đầu sách Ebook.`,
          'success'
        );
      }
      await Promise.all([fetchLicenses(true), fetchOverview()]);
    } catch (err: any) {
      console.error('Lỗi đồng bộ Ebook:', err);
      showToast?.(err?.message || 'Lỗi trong quá trình đồng bộ Ebook', 'error');
    } finally {
      setIsScanning(false);
    }
  };

  const toggleExpandDrm = (id: string) => {
    setExpandedDrmIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const tabs = [
    { key: 'all', label: 'Tất Cả Ebook', count: overview ? overview.totalEncryptedBooks : totalItems },
    {
      key: 'secure',
      label: 'Đang Hoạt Động',
      count: overview ? (overview.activeBooksCount ?? overview.totalEncryptedBooks) : totalItems,
    },
    {
      key: 'revoked',
      label: 'Đã Khóa',
      count: overview ? (overview.revokedBooksCount ?? 0) : 0,
    },
  ];

  const filteredLicenses = useMemo(() => {
    return licenses.filter((item) => matchesDateFilter(item.createdAt, dateFilter));
  }, [licenses, dateFilter]);

  const drmBulkActionGroups: BulkActionGroup[] = useMemo(
    () => [
      {
        label: 'Quản Lý Quyền Đọc Ebook',
        actions: [
          {
            value: 'REVOKE_KEYS',
            label: 'Khóa Ebook (Ngắt phiên đọc)',
            icon: 'block',
            color: 'danger',
            confirmTitle: 'Khóa các Ebook đã chọn?',
            confirmMessage: `Bạn có chắc muốn khóa quyền đọc ${selectedDrmIds.length} Ebook đã chọn? Người đang đọc sẽ bị ngắt kết nối ngay lập tức và nhận thông báo.`,
          },
          {
            value: 'RESTORE_KEYS',
            label: 'Mở khóa Ebook',
            icon: 'lock_open',
            color: 'success',
            confirmTitle: 'Mở khóa các Ebook đã chọn?',
            confirmMessage: `Bạn có chắc muốn mở khóa quyền đọc cho ${selectedDrmIds.length} Ebook đã chọn?`,
          },
        ],
      },
    ],
    [selectedDrmIds.length]
  );

  const handleExecuteBulkAction = async (action: string) => {
    if (selectedDrmIds.length === 0) return;
    setBulkLoading(true);
    try {
      if (action === 'REVOKE_KEYS') {
        let count = 0;
        for (const id of selectedDrmIds) {
          try {
            await adminDrmApi.revokeLicense(id);
            const matched = licenses.find((l) => l.id === id);
            realtimeSyncBus.publish('DRM_LICENSE_REVOKED', {
              licenseId: id,
              bookId: matched?.bookId,
              reason: 'Ebook đã bị Quản trị viên tạm khóa quyền đọc.',
            });
            count++;
          } catch {}
        }
        showToast?.(`Đã khóa thành công ${count}/${selectedDrmIds.length} Ebook!`, 'warning');
        setSelectedDrmIds([]);
        await Promise.all([fetchLicenses(true), fetchOverview()]);
      } else if (action === 'RESTORE_KEYS') {
        let count = 0;
        for (const id of selectedDrmIds) {
          try {
            await adminDrmApi.restoreLicense(id);
            const matched = licenses.find((l) => l.id === id);
            realtimeSyncBus.publish('DRM_LICENSE_RESTORED', {
              licenseId: id,
              bookId: matched?.bookId,
            });
            count++;
          } catch {}
        }
        showToast?.(`Đã mở khóa thành công ${count}/${selectedDrmIds.length} Ebook!`, 'success');
        setSelectedDrmIds([]);
        await Promise.all([fetchLicenses(true), fetchOverview()]);
      }
    } catch (err: any) {
      showToast?.(err.message || 'Lỗi thao tác hàng loạt', 'error');
    } finally {
      setBulkLoading(false);
    }
  };

  return (
    <div className="flex flex-col gap-6 w-full max-w-[1600px] mx-auto font-sans animate-in fade-in duration-200">
      {/* 1. TOP HEADER */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-2 border-b border-gray-200">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold text-gray-900 tracking-tight font-editorial">
            Quản Lý Quyền Đọc &amp; Khóa Ebook
          </h1>
          <p className="text-xs text-gray-500 mt-0.5">
            Khóa hoặc mở khóa lưu hành Ebook, ngắt phiên đọc trực tuyến tức thì và gửi thông báo tới người mua
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            onClick={handleScanIntegrity}
            disabled={isScanning}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-white text-xs font-bold transition-all shadow-xs cursor-pointer ${
              isScanning ? 'bg-purple-400 cursor-not-allowed' : 'bg-purple-700 hover:bg-purple-800'
            }`}
          >
            <span className={`material-symbols-outlined text-[16px] ${isScanning ? 'animate-spin' : ''}`}>
              {isScanning ? 'sync' : 'sync'}
            </span>
            <span>{isScanning ? 'Đang Đồng Bộ...' : 'Đồng Bộ Danh Sách Ebook'}</span>
          </button>
        </div>
      </div>

      {/* 2. STATS OVERVIEW CARDS */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Card 1: Tổng Ebook */}
        <div className="p-4 rounded-2xl bg-white border border-gray-200 shadow-2xs flex items-center justify-between">
          <div>
            <div className="text-[11px] text-gray-500 font-bold uppercase tracking-wider">Tổng Ebook Quản Lý</div>
            <div className="text-2xl font-extrabold text-gray-900 font-editorial mt-1">
              {overview ? overview.totalEncryptedBooks.toLocaleString('vi-VN') : '0'}
            </div>
            <div className="text-[11px] font-medium mt-0.5 text-emerald-700">
              {overview ? `${(overview.activeBooksCount ?? overview.totalEncryptedBooks).toLocaleString('vi-VN')} đang hoạt động` : 'Đang tải...'}
            </div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-purple-50 text-purple-700 flex items-center justify-center">
            <span className="material-symbols-outlined text-[20px]">menu_book</span>
          </div>
        </div>

        {/* Card 2: Độc giả đang đọc */}
        <div className={`p-4 rounded-2xl bg-white border border-gray-200 shadow-2xs flex items-center justify-between transition-all duration-300 ${
          hasActiveReadersPulse ? 'ring-2 ring-emerald-500 scale-[1.02]' : ''
        }`}>
          <div>
            <div className="text-[11px] text-gray-500 font-bold uppercase tracking-wider">Đang Đọc Trực Tuyến</div>
            <div className="text-2xl font-extrabold text-emerald-700 font-editorial mt-1 flex items-center gap-2">
              <span>{overview ? overview.activeReadersCount.toLocaleString('vi-VN') : '0'}</span>
              {overview && overview.activeReadersCount > 0 && (
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-ping inline-block" title="Realtime Active"></span>
              )}
            </div>
            <div className="text-[11px] text-gray-500 font-medium mt-0.5">
              {overview && overview.activeReadersCount > 0 ? 'Phiên đọc trực tuyến thực tế' : 'Chưa có phiên đọc trực tuyến'}
            </div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center">
            <span className="material-symbols-outlined text-[20px]">devices</span>
          </div>
        </div>

        {/* Card 3: Lượt cấp quyền */}
        <div className="p-4 rounded-2xl bg-white border border-gray-200 shadow-2xs flex items-center justify-between">
          <div>
            <div className="text-[11px] text-gray-500 font-bold uppercase tracking-wider">Lượt Cấp Quyền Đọc</div>
            <div className="text-2xl font-extrabold text-blue-700 font-editorial mt-1">
              {overview ? (overview.totalIssuedAccessCount ?? 0).toLocaleString('vi-VN') : '0'}
            </div>
            <div className="text-[11px] text-gray-500 font-medium mt-0.5">
              Tổng quyền sở hữu Ebook hợp lệ
            </div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-700 flex items-center justify-center">
            <span className="material-symbols-outlined text-[20px]">verified_user</span>
          </div>
        </div>

        {/* Card 4: Ebook bị khóa */}
        <div className="p-4 rounded-2xl bg-white border border-gray-200 shadow-2xs flex items-center justify-between">
          <div>
            <div className="text-[11px] text-gray-500 font-bold uppercase tracking-wider">Ebook Đang Bị Khóa</div>
            <div className="text-2xl font-extrabold text-rose-600 font-editorial mt-1">
              {overview ? (overview.revokedBooksCount ?? 0).toLocaleString('vi-VN') : '0'}
            </div>
            <div className="text-[11px] text-gray-500 font-medium mt-0.5">
              {overview && overview.revokedDevicesCount > 0
                ? `${overview.revokedDevicesCount} thiết bị đã thu hồi`
                : 'Chặn mua mới & ngắt phiên đọc'}
            </div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-rose-50 text-rose-700 flex items-center justify-center">
            <span className="material-symbols-outlined text-[20px]">lock</span>
          </div>
        </div>
      </div>

      {/* 3. CONTROLS TOOLBAR WITH 2-TIER DATE FILTER & INLINE BULK ACTIONS */}
      <div className="bg-white dark:bg-neutral-900 p-3.5 rounded-2xl border border-slate-200/80 dark:border-neutral-800 shadow-2xs">
        <DataTableFilterBar
          searchPlaceholder="Tìm theo ID giấy phép, tên sách, NXB..."
          searchValue={searchQuery}
          onSearchChange={(v) => {
            setSearchQuery(v);
            setCurrentPage(1);
          }}
          filterTabs={tabs}
          activeTab={activeTab}
          onTabChange={(key) => {
            setActiveTab(key as any);
            setCurrentPage(1);
          }}
          enableDateFilter={true}
          dateFilter={dateFilter}
          onDateFilterChange={(df) => {
            setDateFilter(df);
            setCurrentPage(1);
          }}
          selectedCount={selectedDrmIds.length}
          bulkActionGroups={drmBulkActionGroups}
          onBulkAction={handleExecuteBulkAction}
          isBulkLoading={bulkLoading}
        />
      </div>

      {/* 4. LICENSES LIST TABLE */}
      <AdminTableContainer>
        {/* Table View */}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="bg-[#003B2B] text-[10.5px] font-bold text-white uppercase tracking-wider border-b border-[#00281D]">
              <tr>
                <th className="py-3 px-3 w-10 text-center">
                  <input
                    type="checkbox"
                    className="rounded border-gray-300 text-purple-600 focus:ring-purple-600 cursor-pointer"
                    checked={
                      filteredLicenses.length > 0 &&
                      filteredLicenses.every((it: DrmLicenseItem) => selectedDrmIds.includes(it.id))
                    }
                    onChange={(e) => {
                      if (e.target.checked) {
                        setSelectedDrmIds(filteredLicenses.map((it: DrmLicenseItem) => it.id));
                      } else {
                        setSelectedDrmIds([]);
                      }
                    }}
                  />
                </th>
                <th className="py-3 px-2 w-8 text-center"></th>
                <th className="py-3 px-2 w-10 text-center">STT</th>
                <th className="py-3 px-3.5">Tác phẩm &amp; NXB</th>
                <th className="py-3 px-3.5">Độc giả &amp; Phiên đọc</th>
                <th className="py-3 px-4 text-right">Trạng thái &amp; Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 font-normal">
              {isLoading ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-gray-400">
                    <span className="material-symbols-outlined text-4xl text-purple-400 animate-spin block mb-2">
                      progress_activity
                    </span>
                    Đang tải danh sách Ebook từ máy chủ...
                  </td>
                </tr>
              ) : filteredLicenses.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-16 text-center text-gray-400">
                    <span className="material-symbols-outlined text-4xl text-gray-300 block mb-2">
                      menu_book
                    </span>
                    <div className="text-sm font-semibold text-gray-700">Chưa Có Ebook Nào Trong Hệ Thống</div>
                    <div className="text-xs text-gray-400 mt-1 max-w-md mx-auto">
                      Khi có ấn bản sách số được phát hành, thông tin quyền đọc và trạng thái khóa/mở sẽ hiển thị tại đây.
                    </div>
                  </td>
                </tr>
              ) : (
                filteredLicenses.map((item: DrmLicenseItem, idx: number) => {
                  const itemIndex = (currentPage - 1) * pageSize + idx + 1;
                  const isExpanded = expandedDrmIds.has(item.id);
                  const isSelected = selectedDrmIds.includes(item.id);

                  return (
                    <React.Fragment key={item.id}>
                      <tr
                        className={`transition-colors group ${
                          isSelected
                            ? 'bg-purple-50/50'
                            : isExpanded
                            ? 'bg-purple-50/30'
                            : idx % 2 === 0
                            ? 'bg-white'
                            : 'bg-[#F9FAFB]'
                        } hover:bg-purple-50/40`}
                      >
                        {/* Checkbox */}
                        <td className="py-3 px-3 text-center">
                          <input
                            type="checkbox"
                            className="rounded border-gray-300 text-purple-600 focus:ring-purple-600 cursor-pointer"
                            checked={isSelected}
                            onChange={(e) => {
                              e.stopPropagation();
                              setSelectedDrmIds((prev) =>
                                prev.includes(item.id)
                                  ? prev.filter((id) => id !== item.id)
                                  : [...prev, item.id]
                              );
                            }}
                          />
                        </td>

                        {/* Chevron toggle */}
                        <td className="py-3 px-2 text-center">
                          <button
                            type="button"
                            onClick={() => toggleExpandDrm(item.id)}
                            className="w-6 h-6 rounded-md hover:bg-purple-100 text-gray-500 hover:text-purple-800 flex items-center justify-center transition-all cursor-pointer"
                            title={isExpanded ? 'Thu gọn chi tiết' : 'Mở rộng chi tiết'}
                          >
                            <span
                              className={`material-symbols-outlined text-[16px] transition-transform duration-200 ${
                                isExpanded ? 'rotate-90 text-purple-700' : ''
                              }`}
                            >
                              chevron_right
                            </span>
                          </button>
                        </td>

                        {/* STT */}
                        <td className="py-3 px-2 text-center text-[11px] font-mono text-gray-400">
                          {itemIndex}
                        </td>

                        {/* Tác Phẩm & Mã Giấy Phép */}
                        <td className="py-3 px-3.5">
                          <div
                            onClick={() => toggleExpandDrm(item.id)}
                            className="font-bold text-gray-900 text-xs hover:text-purple-800 transition-colors cursor-pointer break-words line-clamp-2 leading-snug"
                          >
                            {item.bookTitle}
                          </div>
                          <div className="flex items-center gap-2 mt-0.5">
                            <span className="font-mono text-[10.5px] font-bold text-purple-900">{item.id}</span>
                            <span className="text-gray-300">•</span>
                            <span className="text-[10.5px] text-gray-500 break-words line-clamp-1">
                              {item.publisher}
                            </span>
                          </div>
                        </td>

                        {/* Độc Giả */}
                        <td className="py-3 px-3.5">
                          <div className="text-xs font-bold text-gray-900">
                            {item.activeReaders.toLocaleString('vi-VN')}{' '}
                            <span className="font-normal text-[11px] text-gray-500">đang đọc</span>
                          </div>
                          <div className="text-[10.5px] text-gray-500 mt-0.5">
                            Đã cấp quyền: {item.issuedLicenses.toLocaleString('vi-VN')}
                            {item.securityStatus === 'revoked' && item.issuedLicenses > 0 && (
                              <span className="ml-1 text-rose-600 font-semibold">(Đang tạm chặn)</span>
                            )}
                          </div>
                        </td>

                        {/* Trạng Thái & Thao Tác */}
                        <td className="py-3 px-4 text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            <AdminStatusBadge
                              status={item.securityStatus === 'revoked' ? 'ERROR' : 'ACTIVE'}
                              label={item.securityStatus === 'revoked' ? 'Đã khóa' : 'Đang hoạt động'}
                            />

                            {item.securityStatus === 'revoked' ? (
                              <button
                                onClick={() => handleRestoreLicense(item)}
                                disabled={isRestoringId === item.id}
                                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors cursor-pointer flex items-center gap-1 ${
                                  isRestoringId === item.id
                                    ? 'bg-emerald-100 text-emerald-400 cursor-not-allowed'
                                    : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-800'
                                }`}
                                title="Mở khóa quyền đọc Ebook"
                              >
                                {isRestoringId === item.id ? (
                                  <span className="material-symbols-outlined text-[12px] animate-spin">sync</span>
                                ) : (
                                  <span className="material-symbols-outlined text-[12px]">lock_open</span>
                                )}
                                <span>{isRestoringId === item.id ? 'Đang mở...' : 'Mở Khóa'}</span>
                              </button>
                            ) : (
                              <button
                                onClick={() => handleRevokeLicense(item)}
                                disabled={isRevokingId === item.id}
                                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors cursor-pointer flex items-center gap-1 ${
                                  isRevokingId === item.id
                                    ? 'bg-rose-100 text-rose-400 cursor-not-allowed'
                                    : 'bg-rose-50 hover:bg-rose-100 text-rose-700'
                                }`}
                                title="Khóa Ebook, ngắt phiên đang đọc & thông báo người mua"
                              >
                                {isRevokingId === item.id ? (
                                  <span className="material-symbols-outlined text-[12px] animate-spin">sync</span>
                                ) : (
                                  <span className="material-symbols-outlined text-[12px]">lock</span>
                                )}
                                <span>{isRevokingId === item.id ? 'Đang khóa...' : 'Khóa Ebook'}</span>
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>

                      {/* Master-Detail Expandable Subcard */}
                      {isExpanded && (
                        <tr className="bg-purple-50/20 border-b border-purple-100">
                          <td colSpan={6} className="p-4 sm:p-5">
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 bg-white rounded-xl p-4 border border-purple-200/70 shadow-xs">
                              {/* Cột 1: Thông tin tác phẩm */}
                              <div className="space-y-2 text-xs border-r border-gray-100 pr-3">
                                <div className="text-[11px] font-bold uppercase tracking-wider text-purple-800 flex items-center gap-1.5">
                                  <span className="material-symbols-outlined text-[14px]">menu_book</span>
                                  <span>Thông Tin Tác Phẩm</span>
                                </div>
                                <div className="space-y-1.5 pt-1 text-[11px]">
                                  <div>
                                    <span className="text-gray-400">Mã quản lý: </span>
                                    <span className="font-mono font-semibold">{item.id}</span>
                                  </div>
                                  <div>
                                    <span className="text-gray-400">Mã ISBN: </span>
                                    <span className="font-mono font-semibold">{item.isbn}</span>
                                  </div>
                                  <div>
                                    <span className="text-gray-400">Cập nhật: </span>
                                    <span className="font-semibold">
                                      {new Date(item.updatedAt).toLocaleString('vi-VN')}
                                    </span>
                                  </div>
                                </div>
                              </div>

                              {/* Cột 2: Quyền đọc & Bảo vệ */}
                              <div className="space-y-2 text-xs border-r border-gray-100 pr-3">
                                <div className="text-[11px] font-bold uppercase tracking-wider text-purple-800 flex items-center gap-1.5">
                                  <span className="material-symbols-outlined text-[14px]">shield</span>
                                  <span>Tình Hình Truy Cập</span>
                                </div>
                                <div className="space-y-1.5 pt-1 text-[11px]">
                                  <div>
                                    <span className="text-gray-400">Đang đọc trực tuyến: </span>
                                    <span className="font-semibold text-emerald-700">{item.activeReaders} người</span>
                                  </div>
                                  <div>
                                    <span className="text-gray-400">Tổng người sở hữu: </span>
                                    <span className="font-semibold text-gray-800">{item.issuedLicenses} tài khoản</span>
                                  </div>
                                  <div>
                                    <span className="text-gray-400">Trạng thái: </span>
                                    <span className={`font-semibold ${item.securityStatus === 'revoked' ? 'text-rose-700' : 'text-emerald-700'}`}>
                                      {item.statusLabel}
                                    </span>
                                  </div>
                                </div>
                              </div>

                              {/* Cột 3: Hành động quản trị */}
                              <div className="space-y-2 text-xs flex flex-col justify-between">
                                <div>
                                  <div className="text-[11px] font-bold uppercase tracking-wider text-purple-800 flex items-center gap-1.5">
                                    <span className="material-symbols-outlined text-[14px]">admin_panel_settings</span>
                                    <span>Kiểm Soát Lưu Hành Ebook</span>
                                  </div>
                                  <p className="text-[11px] text-gray-500 mt-1">
                                    {item.securityStatus === 'revoked'
                                      ? 'Ebook đang bị khóa: không thể mua mới, không thể mở đọc và người đang đọc đã bị ngắt kết nối.'
                                      : 'Khóa Ebook sẽ chặn mua mới, ngắt phiên đọc đang mở tức thì và gửi thông báo tới người mua.'}
                                  </p>
                                </div>
                                <div className="flex flex-wrap gap-2 pt-2">
                                  {item.securityStatus === 'revoked' ? (
                                    <button
                                      onClick={() => handleRestoreLicense(item)}
                                      disabled={isRestoringId === item.id}
                                      className={`px-3 py-1.5 rounded-lg text-white font-bold text-xs flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer ${
                                        isRestoringId === item.id
                                          ? 'bg-emerald-400 cursor-not-allowed'
                                          : 'bg-emerald-600 hover:bg-emerald-700'
                                      }`}
                                    >
                                      <span className="material-symbols-outlined text-[14px]">lock_open</span>
                                      <span>{isRestoringId === item.id ? 'Đang Mở Khóa...' : 'Mở Khóa Ebook'}</span>
                                    </button>
                                  ) : (
                                    <button
                                      onClick={() => handleRevokeLicense(item)}
                                      disabled={isRevokingId === item.id}
                                      className={`px-3 py-1.5 rounded-lg text-white font-bold text-xs flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer ${
                                        isRevokingId === item.id
                                          ? 'bg-rose-400 cursor-not-allowed'
                                          : 'bg-rose-600 hover:bg-rose-700'
                                      }`}
                                    >
                                      <span className="material-symbols-outlined text-[14px]">lock</span>
                                      <span>{isRevokingId === item.id ? 'Đang Khóa...' : 'Khóa Ebook & Đá Người Đọc'}</span>
                                    </button>
                                  )}
                                </div>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <AdminPagination
          currentPage={currentPage}
          totalPages={totalPages}
          totalItems={totalItems}
          pageSize={pageSize}
          onPageChange={setCurrentPage}
          itemLabel="giấy phép DRM"
        />
      </AdminTableContainer>
      <CountdownConfirmModal
        isOpen={Boolean(revokeTarget)}
        title="Xác nhận khóa Ebook & đá người đọc"
        description={`Xác nhận KHÓA Ebook "${revokeTarget?.bookTitle || ''}"? Người đang đọc sẽ bị ngắt kết nối ngay lập tức, không thể mua mới định dạng Ebook và hệ thống sẽ gửi thông báo tới người mua.`}
        countdownSeconds={3}
        confirmLabel="Khóa Ebook ngay"
        loading={Boolean(revokeTarget && isRevokingId === revokeTarget.id)}
        onCancel={() => setRevokeTarget(null)}
        onConfirm={executeRevokeLicense}
      />
    </div>
  );
}

export default AdminDrmVaultView;
