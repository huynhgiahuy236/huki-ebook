"use client";

import React, { useState, useMemo, useEffect } from 'react';
import Link from 'next/link';
import { useShipper, ShipperOrder } from '@/ui/context/ShipperContext';
import { realtimeSyncBus } from '@/ui/services/realtimeSyncBus';
import {
  DataTableFilterBar,
  DataTableBulkActionBar,
  DateFilterValue,
  matchesDateFilter,
  BulkActionGroup,
} from '../common';
import GroupedDataTable, { Column, StandardPaginationBar } from '../common/GroupedDataTable';
import QuickDispatchNotificationModal from '../common/QuickDispatchNotificationModal';
import CustomModal from '../common/CustomModal';
import { compressImageToDataUrl } from '@/ui/utils/imageUtils';

const isUuid = (val?: string) => Boolean(val && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val));

export default function ShipperReturnsView() {
  const { activeDeliveries, confirmPickup, completeDelivery, refreshOrders } = useShipper();

  useEffect(() => {
    const triggerRefresh = () => {
      void (refreshOrders as any)(true);
    };
    const unsub = realtimeSyncBus.subscribe((msg) => {
      if (
        msg.type === 'RETURN_SELLER_ACCEPTED' ||
        msg.type === 'RETURN_REPLACEMENT_SHIPPED' ||
        msg.type === 'RETURN_PICKED_UP' ||
        msg.type === 'RETURN_COMPLETED' ||
        msg.type === 'NOTIFICATIONS_UPDATED'
      ) {
        triggerRefresh();
      }
    });
    const pollTimer = setInterval(triggerRefresh, 8000);
    window.addEventListener('focus', triggerRefresh);
    return () => {
      unsub();
      clearInterval(pollTimer);
      window.removeEventListener('focus', triggerRefresh);
    };
  }, [refreshOrders]);

  // Chỉ lấy các đơn hoàn hàng (RETURN)
  const returnOrders = useMemo(() => {
    return activeDeliveries.filter((o) => o.orderType === 'RETURN');
  }, [activeDeliveries]);

  const [activeTab, setActiveTab] = useState<'ALL' | 'STEP_1' | 'STEP_2'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [dateFilter, setDateFilter] = useState<DateFilterValue>({ mode: 'ALL_TIME' });
  
  // Double-Lock: strictly 10 items / page
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 10;

  // Multi-Select
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [bulkLoading, setBulkLoading] = useState(false);



  // SH-006: Modal xác nhận bàn giao sách hoàn về kho shop (Bỏ OTP)
  const [handoverModalOrder, setHandoverModalOrder] = useState<ShipperOrder | null>(null);
  const [handoverNote, setHandoverNote] = useState('');
  const [handoverImages, setHandoverImages] = useState<string[]>([]);
  const [handoverError, setHandoverError] = useState('');
  const [handoverSubmitting, setHandoverSubmitting] = useState(false);

  const [pickupModalOrder, setPickupModalOrder] = useState<ShipperOrder | null>(null);
  const [pickupEvidenceImages, setPickupEvidenceImages] = useState<string[]>([]);
  const [pickupNote, setPickupNote] = useState('');
  const [pickupError, setPickupError] = useState('');
  const [pickupSubmitting, setPickupSubmitting] = useState(false);

  const openPickupModal = (order: ShipperOrder) => {
    setPickupModalOrder(order);
    setPickupEvidenceImages([]);
    setPickupNote('');
    setPickupError('');
  };

  const handlePickupImage = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setPickupError('Vui lòng chỉ tải lên file ảnh.');
      return;
    }
    try {
      const compressed = await compressImageToDataUrl(file, 1200, 1200, 0.82);
      setPickupEvidenceImages((prev) => [...prev.slice(0, 4), compressed]);
      setPickupError('');
    } catch {
      setPickupError('Không thể đọc ảnh minh chứng. Vui lòng thử lại.');
    }
  };

  const handleConfirmPickup = async () => {
    if (!pickupModalOrder) return;
    if (pickupEvidenceImages.length === 0) {
      setPickupError('Cần ít nhất 1 ảnh minh chứng tình trạng sách khi lấy từ khách.');
      return;
    }
    setPickupSubmitting(true);
    try {
      await confirmPickup(pickupModalOrder.id, pickupEvidenceImages, pickupNote.trim());
      setPickupModalOrder(null);
    } catch (err: any) {
      setPickupError(err?.message || 'Không thể xác nhận đã lấy sách hoàn.');
    } finally {
      setPickupSubmitting(false);
    }
  };

  const handleOpenHandoverModal = (order: ShipperOrder) => {
    setHandoverModalOrder(order);
    setHandoverNote('');
    setHandoverImages([]);
    setHandoverError('');
  };

  const handleHandoverImage = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setHandoverError('Vui lòng chỉ tải lên file ảnh.');
      return;
    }
    try {
      const compressed = await compressImageToDataUrl(file, 1200, 1200, 0.82);
      setHandoverImages((prev) => [...prev.slice(0, 4), compressed]);
      setHandoverError('');
    } catch {
      setHandoverError('Không thể đọc ảnh minh chứng. Vui lòng thử lại.');
    }
  };

  const handleConfirmHandover = async () => {
    if (!handoverModalOrder) return;
    if (handoverImages.length === 0) {
      setHandoverError('Bắt buộc phải chụp hoặc tải ít nhất 1 ảnh minh chứng bàn giao.');
      return;
    }
    setHandoverSubmitting(true);
    try {
      const note = handoverNote.trim() || 'Bàn giao sách hoàn về kho Shop thành công';
      await completeDelivery(handoverModalOrder.id, note, handoverImages[0]);
      setHandoverModalOrder(null);
    } catch (err: any) {
      setHandoverError(err?.message || 'Có lỗi khi xác nhận bàn giao kho');
    } finally {
      setHandoverSubmitting(false);
    }
  };

  // Quick Dispatch Notification Modal
  const [dispatchModal, setDispatchModal] = useState<{
    open: boolean;
    targetRole: 'SELLER' | 'USER';
    targetId: string;
    targetName: string;
    orderCode: string;
    orderId?: string;
  }>({
    open: false,
    targetRole: 'USER',
    targetId: '',
    targetName: '',
    orderCode: '',
  });

  // Lọc dữ liệu
  const filteredOrders = useMemo(() => {
    return returnOrders.filter((order) => {
      if (activeTab === 'STEP_1' && order.status !== 'PICKING_UP') return false;
      if (activeTab === 'STEP_2' && order.status !== 'IN_TRANSIT') return false;
      if (!matchesDateFilter(order.createdAt, dateFilter)) return false;

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const matchCode = order.code.toLowerCase().includes(q);
        const matchTracking = (order.returnTrackingCode || '').toLowerCase().includes(q);
        const matchCustomer = order.customerName.toLowerCase().includes(q);
        const matchPhone = (order.customerPhone || '').includes(q);
        const matchShop = order.shopName.toLowerCase().includes(q);
        const matchAddr = order.deliveryAddress.toLowerCase().includes(q);
        return matchCode || matchTracking || matchCustomer || matchPhone || matchShop || matchAddr;
      }
      return true;
    });
  }, [returnOrders, activeTab, dateFilter, searchQuery]);

  // Double-Lock slicing
  const pagedOrders = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredOrders.slice(start, start + pageSize);
  }, [filteredOrders, currentPage, pageSize]);

  const selectedCount = Object.keys(selectedIds).filter((k) => selectedIds[k]).length;

  const handleBulkPickup = async () => {
    const pickingList = filteredOrders.filter((o) => selectedIds[o.id] && o.status === 'PICKING_UP');
    if (pickingList.length === 0) return;
    openPickupModal(pickingList[0]);
  };

  const handleBulkComplete = async () => {
    const transitList = filteredOrders.filter((o) => selectedIds[o.id] && o.status === 'IN_TRANSIT');
    if (transitList.length === 0) return;
    handleOpenHandoverModal(transitList[0]);
  };

  const returnBulkGroups: BulkActionGroup[] = useMemo(
    () => [
      {
        groupLabel: 'Xử lý hoàn hàng loạt',
        actions: [
          {
            value: 'BULK_RETURN_DELIVER',
            label: 'Đã bàn giao về kho Shop hàng loạt',
            confirmMessage: 'Đánh dấu đã hoàn tất bàn giao các kiện sách về kho Shop?',
          },
        ],
      },
    ],
    []
  );

  const handleExecuteBulkAction = async (val: string) => {
    if (val === 'BULK_RETURN_PICKUP') {
      await handleBulkPickup();
    } else if (val === 'BULK_RETURN_DELIVER') {
      await handleBulkComplete();
    }
  };

  // 5 CỘT VÀNG CHUẨN MỰC
  const columns: Column<ShipperOrder>[] = [
    {
      key: 'code',
      title: 'Mã Hoàn & Kiện Sách',
      width: '24%',
      render: (_, row) => {
        const isStep1 = row.status === 'PICKING_UP';
        const displayCode = row.returnTrackingCode || row.code;

        return (
          <div className="space-y-1 py-1">
            <div className="flex items-center gap-1.5 flex-wrap">
              <strong className="font-mono text-xs font-bold text-slate-900">{displayCode}</strong>
              <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-purple-100 text-purple-900">
                THU HỒI SÁCH IN
              </span>
              <span
                className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                  isStep1
                    ? 'bg-purple-100 text-purple-900'
                    : 'bg-blue-100 text-blue-900'
                }`}
              >
                {isStep1 ? 'B1: Lấy từ khách' : 'B2: Trả về kho Shop'}
              </span>
            </div>
            <div className="text-[11px] text-slate-500">
              {row.items?.length || 1} tựa sách hoàn
            </div>
          </div>
        );
      },
    },
    {
      key: 'customer',
      title: 'Điểm Lấy Hàng (Khách)',
      width: '24%',
      render: (_, row) => {
        return (
          <div className="text-xs space-y-1 py-1">
            <div className="font-bold text-slate-800 break-words line-clamp-1 leading-snug" title={row.customerName}>
              {row.customerName}
            </div>
            <a
              href={`tel:${row.customerPhone}`}
              className="text-[#00875A] font-semibold text-[11px] hover:underline inline-flex items-center gap-0.5"
            >
              <span className="material-symbols-outlined text-[13px]">call</span>
              <span>{row.customerPhone}</span>
            </a>
          </div>
        );
      },
    },
    {
      key: 'shop',
      title: 'Điểm Trả Sách (Kho Shop)',
      width: '24%',
      render: (_, row) => {
        return (
          <div className="text-xs space-y-1 py-1">
            <div className="font-bold text-slate-800 break-words line-clamp-1 leading-snug">
              {isUuid(row.shopName) ? 'Kho Sách HuKi (Đối Tác)' : (row.shopName || 'Kho Sách HuKi')}
            </div>
            <a
              href={`tel:${row.shopPhone}`}
              className="text-[#00875A] font-semibold text-[11px] hover:underline inline-flex items-center gap-0.5"
            >
              <span className="material-symbols-outlined text-[13px]">call</span>
              <span>{row.shopPhone}</span>
            </a>
          </div>
        );
      },
    },
    {
      key: 'finance',
      title: 'Cước Thu Hồi & COD',
      width: '14%',
      render: (_, row) => {
        const isReplacement = Boolean(
          (row as any).isReplacementShipment || row.items?.[0]?.title?.startsWith('[ĐỔI HÀNG 0Đ]')
        );
        return (
          <div className="text-xs space-y-0.5 py-1">
            <div className={isReplacement ? 'text-blue-700 font-bold' : 'text-[#00875A] font-bold'}>
              {isReplacement ? '0đ' : `+${row.shippingFee?.toLocaleString('vi-VN')}đ`}
            </div>
            <div className="text-[11px] text-slate-400 font-medium">
              {isReplacement ? 'Đơn đổi hàng 0đ' : '0đ COD (Hàng hoàn)'}
            </div>
          </div>
        );
      },
    },
    {
      key: 'status',
      title: 'Trạng Thái & Thao Tác',
      width: '14%',
      align: 'right',
      render: (_, row) => {
        const isStep1 = row.status === 'PICKING_UP';
        const isStep2 = row.status === 'IN_TRANSIT';
        const isReplacement = Boolean(
          (row as any).isReplacementShipment || row.items?.[0]?.title?.startsWith('[ĐỔI HÀNG 0Đ]')
        );

        return (
          <div className="flex flex-col items-end gap-1.5 py-1">
            {isStep1 ? (
              <button
                type="button"
                onClick={() => openPickupModal(row)}
                className="px-2.5 py-1 rounded-lg bg-purple-700 hover:bg-purple-800 text-white text-xs font-bold shadow-2xs transition-colors flex items-center gap-1 cursor-pointer"
                title="Bấm sau khi đã nhận sách từ người mua"
              >
                <span className="material-symbols-outlined text-[13px]">done</span>
                <span>Đã lấy từ khách</span>
              </button>
            ) : isStep2 ? (
              <button
                type="button"
                onClick={() => handleOpenHandoverModal(row)}
                className={`px-2.5 py-1 rounded-lg text-white text-xs font-bold shadow-2xs transition-colors flex items-center gap-1 cursor-pointer ${
                  isReplacement ? 'bg-blue-700 hover:bg-blue-800' : 'bg-[#003B2B] hover:bg-emerald-950'
                }`}
                title={isReplacement ? 'Xác nhận đã giao kiện hàng đổi 0đ cho khách' : 'Bàn giao xong kiện hàng về kho của Shop'}
              >
                <span className="material-symbols-outlined text-[13px]">task_alt</span>
                <span>{isReplacement ? 'Giao khách (0đ)' : 'Bàn giao kho'}</span>
              </button>
            ) : null}

            {/* Quick Dispatch Notification Button */}
            <button
              type="button"
              onClick={() =>
                setDispatchModal({
                  open: true,
                  targetRole: isStep1 ? 'USER' : 'SELLER',
                  targetId: isStep1 ? row.customerPhone : row.shopName,
                  targetName: isStep1 ? row.customerName : row.shopName,
                  orderCode: row.returnTrackingCode || row.code,
                  orderId: row.id,
                })
              }
              className="text-[10.5px] text-slate-500 hover:text-slate-800 flex items-center gap-0.5 cursor-pointer"
              title="Phát thông báo nhanh cho Khách hoặc Kho Shop"
            >
              <span className="material-symbols-outlined text-[12px]">notifications_active</span>
              <span>Báo tin</span>
            </button>
          </div>
        );
      },
    },
  ];

  const step1Count = returnOrders.filter((o) => o.status === 'PICKING_UP').length;
  const step2Count = returnOrders.filter((o) => o.status === 'IN_TRANSIT').length;
  const totalReturnEarnings = returnOrders.reduce((sum, o) => sum + o.shippingFee, 0);

  return (
    <div className="space-y-5 animate-in fade-in duration-200">
      {/* 1. Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[var(--theme-border,#e8e5df)] pb-3.5">
        <div>
          <h1 className="font-editorial text-xl sm:text-2xl font-bold text-[var(--theme-text,#1c1b1f)] flex items-center gap-2">
            <span className="w-8 h-8 rounded-xl bg-purple-500/15 text-purple-700 dark:text-purple-300 flex items-center justify-center">
              <span className="material-symbols-outlined text-[20px]">assignment_return</span>
            </span>
            <span>Thu Hồi &amp; Hoàn Trả Sách ({returnOrders.length})</span>
          </h1>
          <p className="text-xs text-[var(--theme-text-muted,#49454f)] mt-0.5">
            Quy trình 2 bước: Đến nhà khách thu hồi sách hoàn &bull; Bàn giao về kho Shop/Nhà xuất bản.
          </p>
        </div>

        <Link
          href="/shipper/active-deliveries"
          className="px-4 py-2 rounded-xl bg-[var(--theme-surface,#ffffff)] border border-[var(--theme-border,#e8e5df)] hover:border-[var(--theme-primary,#003B2B)] text-xs font-bold text-[var(--theme-text,#1c1b1f)] flex items-center gap-1.5 self-start sm:self-auto shadow-2xs"
        >
          <span className="material-symbols-outlined text-[16px] text-emerald-600">route</span>
          <span>Xem đơn giao đi</span>
        </Link>
      </div>

      {/* 2. Stat cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
        <div className="bg-white dark:bg-neutral-900 rounded-2xl border border-purple-200 dark:border-purple-900/40 p-4 shadow-2xs flex items-center justify-between">
          <div>
            <span className="text-[11px] font-bold text-purple-600 dark:text-purple-400 uppercase tracking-wider">
              Bước 1: Thu hồi sách từ khách
            </span>
            <div className="text-2xl font-black text-purple-900 dark:text-purple-200 mt-0.5">
              {step1Count} kiện
            </div>
            <span className="text-xs text-slate-500">Cần đến nhà người nhận lấy sách</span>
          </div>
          <div className="w-10 h-10 rounded-xl bg-purple-50 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 flex items-center justify-center font-bold">
            1
          </div>
        </div>

        <div className="bg-white dark:bg-neutral-900 rounded-2xl border border-blue-200 dark:border-blue-900/40 p-4 shadow-2xs flex items-center justify-between">
          <div>
            <span className="text-[11px] font-bold text-blue-600 dark:text-blue-400 uppercase tracking-wider">
              Bước 2: Trả hàng về kho Shop
            </span>
            <div className="text-2xl font-black text-blue-900 dark:text-blue-200 mt-0.5">
              {step2Count} kiện
            </div>
            <span className="text-xs text-slate-500">Đã lấy từ khách, đang chuyển về kho</span>
          </div>
          <div className="w-10 h-10 rounded-xl bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 flex items-center justify-center font-bold">
            2
          </div>
        </div>

        <div className="bg-white dark:bg-neutral-900 rounded-2xl border border-emerald-200 dark:border-emerald-900/40 p-4 shadow-2xs flex items-center justify-between">
          <div>
            <span className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400 uppercase tracking-wider">
              Tổng tiền công thu hồi
            </span>
            <div className="text-2xl font-black text-emerald-700 dark:text-emerald-400 mt-0.5">
              +{totalReturnEarnings.toLocaleString('vi-VN')}đ
            </div>
            <span className="text-xs text-slate-500">Cộng ngay vào ví khi trả kho xong</span>
          </div>
          <div className="w-10 h-10 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 flex items-center justify-center">
            <span className="material-symbols-outlined text-[20px]">account_balance_wallet</span>
          </div>
        </div>
      </div>

      {/* 3. Filter Bar */}
      <DataTableFilterBar
        tabs={[
          { key: 'ALL', label: 'Tất cả đơn hoàn', count: returnOrders.length },
          { key: 'STEP_1', label: '1. Thu hồi từ khách', count: step1Count },
          { key: 'STEP_2', label: '2. Trả về kho Shop', count: step2Count },
        ]}
        activeTab={activeTab}
        onTabChange={(tab) => {
          setActiveTab(tab as any);
          setCurrentPage(1);
        }}
        dateFilter={dateFilter}
        onDateFilterChange={(df) => {
          setDateFilter(df);
          setCurrentPage(1);
        }}
        searchQuery={searchQuery}
        onSearchChange={(q) => {
          setSearchQuery(q);
          setCurrentPage(1);
        }}
        searchPlaceholder="Tìm mã hoàn HUKI-RET, tên khách, số điện thoại, kho shop..."
        bulkActionGroups={returnBulkGroups}
        selectedCount={selectedCount}
        totalCount={filteredOrders.length}
        onExecuteBulkAction={handleExecuteBulkAction}
        onClearSelection={() => setSelectedIds({})}
        bulkLoading={bulkLoading}
        itemName="kiện hàng hoàn"
        className="bg-white dark:bg-neutral-900 p-3.5 rounded-2xl border border-slate-200/80 dark:border-neutral-800 shadow-2xs"
      />

      {/* 4. Bulk Action Bar */}
      <DataTableBulkActionBar
        selectedCount={selectedCount}
        totalCount={filteredOrders.length}
        onClearSelection={() => setSelectedIds({})}
        actionGroups={returnBulkGroups}
        onExecuteAction={handleExecuteBulkAction}
        isLoading={bulkLoading}
        itemName="kiện hàng hoàn"
      />

      {/* 5. Mobile Parcel Cards (< md) */}
      <div className="block md:hidden space-y-3">
        {pagedOrders.length === 0 ? (
          <div className="p-8 text-center bg-white dark:bg-neutral-900 rounded-2xl border border-slate-200 text-slate-400 text-xs">
            Không có kiện hàng hoàn nào trong danh sách.
          </div>
        ) : (
          pagedOrders.map((row) => {
            const isStep1 = row.status === 'PICKING_UP';
            const shopDisplayName = isUuid(row.shopName) ? 'Kho Sách HuKi (Đối Tác)' : (row.shopName || 'Kho Sách HuKi');
            const fullAddr = `${row.deliveryAddress}, ${row.deliveryWard || ''}, ${row.deliveryDistrict || ''}, ${row.deliveryProvince || ''}`;
            const customerMapUrl = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(fullAddr)}`;
            const shopMapUrl = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(row.shopAddress)}`;

            return (
              <div key={row.id} className="bg-white dark:bg-neutral-900 rounded-2xl p-4 border border-slate-200 dark:border-neutral-800 shadow-2xs space-y-3">
                <div className="flex items-center justify-between pb-2 border-b border-slate-100 dark:border-neutral-800">
                  <div className="flex items-center gap-1.5 font-mono text-xs font-bold text-[#00875A]">
                    <span>#{row.returnTrackingCode || row.code}</span>
                  </div>
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                    isStep1
                      ? 'bg-purple-50 text-purple-700 border border-purple-200'
                      : 'bg-blue-50 text-blue-700 border border-blue-200'
                  }`}>
                    {isStep1 ? 'B1: Thu hồi từ khách' : 'B2: Trả về kho Shop'}
                  </span>
                </div>

                <div className="text-xs space-y-1">
                  <div className="font-bold text-slate-800 dark:text-slate-200">
                    {row.items?.[0]?.title || '1x Sách hoàn trả'}
                  </div>
                  {row.returnReason && (
                    <div className="text-rose-600 text-[11px] bg-rose-50 p-1.5 rounded">
                      Lý do: {row.returnReason}
                    </div>
                  )}
                </div>

                <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-neutral-800/60 text-xs space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500 text-[10.5px]">Điểm lấy (Khách):</span>
                    <div className="flex items-center gap-2">
                      <a href={`tel:${row.customerPhone}`} className="text-[#00875A] font-bold text-[11px] flex items-center gap-0.5">
                        <span className="material-symbols-outlined text-[13px]">call</span>
                        <span>Gọi</span>
                      </a>
                      <a href={customerMapUrl} target="_blank" rel="noopener noreferrer" className="text-slate-500 font-bold text-[11px] flex items-center gap-0.5">
                        <span className="material-symbols-outlined text-[13px]">navigation</span>
                        <span>Bản đồ</span>
                      </a>
                    </div>
                  </div>
                  <div className="font-semibold text-slate-800 dark:text-slate-200">{row.customerName} - {row.customerPhone}</div>
                  <div className="text-slate-500 text-[11px]">{fullAddr}</div>
                </div>

                <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-neutral-800/60 text-xs space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500 text-[10.5px]">Điểm trả (Kho Shop):</span>
                    <div className="flex items-center gap-2">
                      <a href={`tel:${row.shopPhone}`} className="text-[#00875A] font-bold text-[11px] flex items-center gap-0.5">
                        <span className="material-symbols-outlined text-[13px]">call</span>
                        <span>Gọi</span>
                      </a>
                      <a href={shopMapUrl} target="_blank" rel="noopener noreferrer" className="text-slate-500 font-bold text-[11px] flex items-center gap-0.5">
                        <span className="material-symbols-outlined text-[13px]">navigation</span>
                        <span>Kho</span>
                      </a>
                    </div>
                  </div>
                  <div className="font-semibold text-slate-800 dark:text-slate-200">{shopDisplayName}</div>
                  <div className="text-slate-500 text-[11px]">{row.shopAddress}</div>
                </div>

                <div className="pt-1 flex items-center justify-between">
                  <div>
                    <span className="text-[10px] text-slate-400 block">Tiền công thu hồi</span>
                    <strong className="text-[#00875A] text-sm font-bold">+{row.shippingFee?.toLocaleString('vi-VN')}đ</strong>
                  </div>

                  {isStep1 ? (
                    <button
                      type="button"
                      onClick={() => openPickupModal(row)}
                      className="px-3 py-1.5 bg-purple-700 hover:bg-purple-800 text-white text-xs font-bold rounded-xl shadow-xs transition-colors flex items-center gap-1 cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-[15px]">done</span>
                      <span>Đã Lấy Hàng</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleOpenHandoverModal(row)}
                      className="px-3.5 py-1.5 bg-[#00875A] hover:bg-[#00704A] text-white text-xs font-bold rounded-xl shadow-xs transition-colors flex items-center gap-1 cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-[15px]">task_alt</span>
                      <span>Bàn Giao Kho</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* 6. Grouped Data Table (Desktop view) */}
      <div className="hidden md:block bg-white dark:bg-neutral-900 rounded-2xl border border-slate-200/80 dark:border-neutral-800 shadow-2xs overflow-hidden">
        <GroupedDataTable
          columns={columns}
          data={pagedOrders}
          keyField="id"
          expandable
          expandedRowRender={(row) => {
            const isStep1 = row.status === 'PICKING_UP';
            const fullAddr = `${row.deliveryAddress}, ${row.deliveryWard || ''}, ${row.deliveryDistrict || ''}, ${row.deliveryProvince || ''}`;
            const customerMapUrl = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(fullAddr)}`;
            const shopMapUrl = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(row.shopAddress)}`;
            const shopDisplayName = isUuid(row.shopName) ? 'Kho Sách HuKi (Đối Tác)' : (row.shopName || 'Kho Sách HuKi');

            return (
              <div className="p-3.5 bg-slate-50/80 dark:bg-neutral-800/40 rounded-xl space-y-2.5 text-xs border border-slate-200/60 dark:border-neutral-700/60">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5 pb-2 border-b border-slate-200/60 dark:border-neutral-700/60">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-bold text-slate-800 dark:text-white flex items-center gap-1">
                      <span className="material-symbols-outlined text-[15px] text-[#00875A]">route</span>
                      <span>Lộ trình:</span>
                    </span>
                    <span className="text-slate-600">Khách: <strong>{row.customerName}</strong> ({row.customerPhone})</span>
                    <span className="text-slate-400">➔</span>
                    <span className="text-slate-600">Kho: <strong>{shopDisplayName}</strong></span>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    <a
                      href={`tel:${row.customerPhone}`}
                      className="px-2.5 py-1 rounded-lg bg-white dark:bg-neutral-800 border border-slate-200 dark:border-neutral-700 text-[#00875A] font-semibold text-[11px] hover:bg-slate-50 flex items-center gap-1"
                    >
                      <span className="material-symbols-outlined text-[13px]">call</span>
                      <span>Gọi Khách</span>
                    </a>
                    <a
                      href={customerMapUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-2.5 py-1 rounded-lg bg-white dark:bg-neutral-800 border border-slate-200 dark:border-neutral-700 text-slate-700 font-semibold text-[11px] hover:bg-slate-50 flex items-center gap-1"
                    >
                      <span className="material-symbols-outlined text-[13px]">navigation</span>
                      <span>Chỉ đường (Buyer)</span>
                    </a>
                    <a
                      href={shopMapUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-2.5 py-1 rounded-lg bg-white dark:bg-neutral-800 border border-slate-200 dark:border-neutral-700 text-slate-700 font-semibold text-[11px] hover:bg-slate-50 flex items-center gap-1"
                    >
                      <span className="material-symbols-outlined text-[13px]">navigation</span>
                      <span>Chỉ đường (Shop)</span>
                    </a>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px] text-slate-600 pb-1 border-b border-slate-200/60">
                  <div>
                    <span className="font-bold text-slate-700">Lấy hàng (Buyer): </span>
                    <span>{fullAddr}</span>
                  </div>
                  <div>
                    <span className="font-bold text-slate-700">Trả sách (Shop · {row.shopPhone}): </span>
                    <span>{row.shopAddress}</span>
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11.5px]">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-bold text-purple-800 dark:text-purple-300">Sách hoàn:</span>
                    <span className="text-slate-700 dark:text-slate-200 font-medium">
                      {row.items?.map((it: any) => `${it.quantity}x ${it.title}`).join(', ') || '1x Sách thu hồi'}
                    </span>
                    {row.returnReason && (
                      <span className="text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 px-2 py-0.5 rounded border border-rose-200 text-[10.5px]">
                        Lý do: {row.returnReason}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-slate-500">Tiền công thu hồi:</span>
                    <strong className="text-[#00875A] font-bold text-xs">
                      +{row.shippingFee?.toLocaleString('vi-VN')}đ (Cộng ví khi xong)
                    </strong>
                  </div>
                </div>
              </div>
            );
          }}
          pagination={false}
          selectable
          selectedRowKeys={Object.keys(selectedIds).filter((k) => selectedIds[k])}
          onSelectionChange={(keys) => {
            const next: Record<string, boolean> = {};
            keys.forEach((k) => {
              next[String(k)] = true;
            });
            setSelectedIds(next);
          }}
          emptyTitle="Hiện tại không có kiện hàng hoàn nào cần xử lý!"
          emptyMessage="Mọi yêu cầu trả hàng từ người mua đã được thu hồi và bàn giao hoàn tất."
        />

        {/* 6. Standard Pagination Bar (Double-Lock: 10 items/page) */}
        <StandardPaginationBar
          currentPage={currentPage}
          totalItems={filteredOrders.length}
          pageSize={pageSize}
          onPageChange={(page) => setCurrentPage(page)}
          itemLabel="kiện hàng hoàn"
        />
      </div>

      {/* Modal bắt buộc ảnh minh chứng khi thu hồi sách từ khách */}
      {pickupModalOrder && (
        <CustomModal
          isOpen
          onClose={() => !pickupSubmitting && setPickupModalOrder(null)}
          title={`Ảnh minh chứng thu hồi - ${pickupModalOrder.code}`}
          size="md"
          showCloseButton={!pickupSubmitting}
        >
          <div className="p-5 space-y-4">
            <div className="rounded-xl border border-purple-200 bg-purple-50 p-3 text-xs text-purple-950">
              <strong>THU HỒI SÁCH IN</strong>
              <div className="mt-1 text-[11px] text-purple-800">
                Chụp hoặc tải tối thiểu 1 ảnh rõ tình trạng sách tại nhà người mua.
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {pickupEvidenceImages.map((image, index) => (
                <div key={image.slice(0, 40) + index} className="relative aspect-square rounded-xl overflow-hidden border border-slate-200 bg-slate-100">
                  <img src={image} alt={`Ảnh minh chứng ${index + 1}`} className="w-full h-full object-cover" />
                  <button
                    type="button"
                    onClick={() => setPickupEvidenceImages((prev) => prev.filter((_, i) => i !== index))}
                    className="absolute top-1 right-1 w-6 h-6 rounded-full bg-black/70 text-white flex items-center justify-center"
                    aria-label="Xóa ảnh minh chứng"
                  >
                    <span className="material-symbols-outlined text-[14px]">close</span>
                  </button>
                </div>
              ))}
              {pickupEvidenceImages.length < 5 && (
                <label className="aspect-square rounded-xl border-2 border-dashed border-slate-300 hover:border-purple-500 cursor-pointer flex flex-col items-center justify-center gap-1 text-slate-500 hover:text-purple-700">
                  <span className="material-symbols-outlined text-xl">photo_camera</span>
                  <span className="text-[10px] font-bold">Thêm ảnh</span>
                  <input type="file" accept="image/*" capture="environment" onChange={handlePickupImage} className="hidden" />
                </label>
              )}
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">Ghi chú tình trạng sách (tùy chọn)</label>
              <textarea
                value={pickupNote}
                onChange={(event) => setPickupNote(event.target.value)}
                rows={3}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs focus:outline-none focus:border-purple-600"
                placeholder="VD: Sách còn nguyên, có rách nhẹ ở gáy..."
              />
            </div>

            {pickupError && (
              <p className="text-xs font-semibold text-rose-600">{pickupError}</p>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setPickupModalOrder(null)}
                disabled={pickupSubmitting}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={handleConfirmPickup}
                disabled={pickupSubmitting}
                className="px-5 py-2.5 rounded-xl bg-purple-700 hover:bg-purple-800 disabled:opacity-50 text-white text-xs font-bold"
              >
                {pickupSubmitting ? 'Đang lưu...' : 'Xác nhận đã lấy sách'}
              </button>
            </div>
          </div>
        </CustomModal>
      )}

      {/* Modal Xác Nhận Bàn Giao Hàng Hoàn Cho Shop (SH-006: Không Cần OTP) */}
      {handoverModalOrder && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 animate-in fade-in zoom-in-95 duration-150 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <span className="w-9 h-9 rounded-xl bg-emerald-100/70 text-[#00875A] flex items-center justify-center font-bold">
                  <span className="material-symbols-outlined text-[20px]">warehouse</span>
                </span>
                <div>
                  <h3 className="font-bold text-slate-900 text-sm">Xác Nhận Bàn Giao Sách Hoàn</h3>
                  <span className="text-[11px] text-slate-500 font-mono">Đơn #{handoverModalOrder.code}</span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setHandoverModalOrder(null)}
                className="text-slate-400 hover:text-slate-700 p-1 rounded-lg hover:bg-slate-100 cursor-pointer"
              >
                <span className="material-symbols-outlined text-lg">close</span>
              </button>
            </div>

            <div className="p-3 bg-slate-50 rounded-xl border border-slate-100 space-y-1.5 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-500">Kho nhận sách:</span>
                <strong className="text-slate-800">{isUuid(handoverModalOrder.shopName) ? 'Kho Hàng Đối Tác HuKi' : handoverModalOrder.shopName}</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Sách hoàn trả:</span>
                <span className="text-slate-700 font-medium truncate max-w-[200px]">{handoverModalOrder.items?.[0]?.title || 'Ấn phẩm sách hoàn'}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Cước thu hồi được cộng:</span>
                <strong className="text-[#00875A]">+{handoverModalOrder.shippingFee?.toLocaleString('vi-VN')} ₫</strong>
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-bold text-slate-700">
                Ảnh minh chứng bàn giao (Bắt buộc) <span className="text-rose-500">*</span>
              </label>
              <label className="flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border border-dashed border-emerald-400 bg-emerald-50/40 hover:bg-emerald-50 text-emerald-800 text-xs font-semibold cursor-pointer">
                <span className="material-symbols-outlined text-[16px]">add_a_photo</span>
                <span>Chụp / Tải ảnh minh chứng bàn giao</span>
                <input type="file" accept="image/*" onChange={handleHandoverImage} className="hidden" />
              </label>
              {handoverImages.length > 0 && (
                <div className="flex flex-wrap gap-2 pt-1">
                  {handoverImages.map((img, i) => (
                    <div key={i} className="relative w-14 h-14 rounded-lg overflow-hidden border border-slate-200">
                      <img src={img} alt="Minh chứng" className="w-full h-full object-cover" />
                      <button
                        type="button"
                        onClick={() => setHandoverImages((prev) => prev.filter((_, idx) => idx !== i))}
                        className="absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-black/60 text-white text-[10px] flex items-center justify-center cursor-pointer"
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <label className="block text-xs font-bold text-slate-700 pt-1">
                Ghi chú bàn giao kho (Tùy chọn)
              </label>
              <input
                type="text"
                value={handoverNote}
                onChange={(e) => setHandoverNote(e.target.value)}
                placeholder="VD: Đã bàn giao cho anh Nam thủ kho, sách còn nguyên tem"
                className="w-full text-xs p-2.5 rounded-xl border border-slate-300 focus:outline-hidden focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100"
              />
              {handoverError && (
                <p className="text-rose-600 text-xs font-semibold flex items-center gap-1 pt-1">
                  <span className="material-symbols-outlined text-[14px]">error</span>
                  <span>{handoverError}</span>
                </p>
              )}
              <p className="text-[11px] text-slate-500 leading-tight pt-1">
                Bấm xác nhận để hoàn tất bàn giao kiện hàng về kho Shop. Hệ thống sẽ tự động cộng ngay +{handoverModalOrder.shippingFee?.toLocaleString('vi-VN')}đ tiền cước vào ví của bạn.
              </p>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setHandoverModalOrder(null)}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                Đóng
              </button>
              <button
                type="button"
                disabled={handoverSubmitting}
                onClick={handleConfirmHandover}
                className="px-5 py-2.5 rounded-xl text-xs font-bold bg-[#00875A] hover:bg-[#007048] text-white shadow-md disabled:opacity-50 cursor-pointer flex items-center gap-1.5 transition-all"
              >
                {handoverSubmitting ? (
                  <>
                    <span className="inline-block w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                    <span>Đang bàn giao...</span>
                  </>
                ) : (
                  <>
                    <span className="material-symbols-outlined text-[16px]">task_alt</span>
                    <span>Xác Nhận Bàn Giao Kho Shop</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Quick Dispatch Modal */}
      {dispatchModal.open && (
        <QuickDispatchNotificationModal
          isOpen={dispatchModal.open}
          onClose={() => setDispatchModal((prev) => ({ ...prev, open: false }))}
          senderRole="SHIPPER"
          targetRole={dispatchModal.targetRole}
          targetId={dispatchModal.targetId}
          targetName={dispatchModal.targetName}
          orderCode={dispatchModal.orderCode}
          orderId={dispatchModal.orderId}
        />
      )}
    </div>
  );
}
