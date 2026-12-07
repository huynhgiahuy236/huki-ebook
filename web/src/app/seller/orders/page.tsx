"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useState, useRef } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { normalizeSearchText } from '@/ui/utils/searchUtils';
import { orderApi } from '@/ui/api/orderApi';
import { businessApi } from '@/ui/api/businessApi';
import { useAuth } from '@/ui/context/AuthContext';
import { useToast } from '@/ui/context/ToastContext';
import { realtimeSyncBus } from '@/ui/services/realtimeSyncBus';
import GroupedDataTable, { Column } from '@/ui/components/common/GroupedDataTable';
import { can, PERMISSIONS } from '@/ui/utils/permissions';
import {
  SellerStatusBadge,
  SellerFilterTabs,
  SellerPagination,
  SellerTableContainer,
  SellerActionButton,
} from '@/ui/components/seller/SellerUI';
import {
  DataTableFilterBar,
  DateFilterValue,
  matchesDateFilter,
  BulkActionGroup,
  StatusTab,
} from '@/ui/components/common';


const STATUS_TABS = [
  { key: 'ALL', label: 'Tất Cả' },
  { key: 'PENDING_CONFIRMATION', label: 'Chờ Xác Nhận' },
  { key: 'PREPARING', label: 'Đang Chuẩn Bị' },
  { key: 'SHIPPED', label: 'Đang Giao' },
  { key: 'COMPLETED', label: 'Hoàn Tất' },
  { key: 'CANCELLED', label: 'Hủy & Hoàn Tiền' },
];

interface OrderItemProduct {
  id?: string;
  title?: string;
  bookTitle?: string;
  coverImage?: string;
  coverUrl?: string;
  bookCoverUrl?: string;
  price?: number;
  unitPrice?: number;
  quantity?: number;
  format?: string;
}

interface SellerOrder {
  id: string;
  code?: string;
  status: string;
  createdAt?: string;
  grandTotal?: number;
  totalAmount?: number;
  itemSubtotal?: number;
  shippingFee?: number;
  requiresShipping?: boolean;
  carrier?: string;
  trackingCode?: string;
  deliveredAt?: string;
  completedAt?: string;
  updatedAt?: string;
  items?: OrderItemProduct[];
  order?: {
    shippingAddress?: {
      fullName?: string;
      recipientName?: string;
      name?: string;
      phone?: string;
      phoneNumber?: string;
      fullAddress?: string;
      line1?: string;
      address?: string;
      ward?: string;
      district?: string;
      province?: string;
      city?: string;
    };
    buyer?: {
      fullName?: string;
      name?: string;
      phone?: string;
    };
    user?: {
      fullName?: string;
      name?: string;
      displayName?: string;
      phone?: string;
    };
    paymentMethod?: string;
  };
  shippingAddress?: {
    fullName?: string;
    recipientName?: string;
    name?: string;
    phone?: string;
    phoneNumber?: string;
    fullAddress?: string;
    line1?: string;
    address?: string;
    ward?: string;
    district?: string;
    province?: string;
    city?: string;
  };
  buyerName?: string;
  recipientName?: string;
  user?: {
    fullName?: string;
    displayName?: string;
  };
}

function SellerOrdersContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, activeBusinessId, setActiveBusinessId } = useAuth();
  const { showToast } = useToast();

  const [orders, setOrders] = useState<SellerOrder[]>([]);
  const [businessName, setBusinessName] = useState('');
  const [loading, setLoading] = useState(true);
  const tabFromUrl = searchParams.get('status') || searchParams.get('tab') || 'ALL';
  const [activeTab, setActiveTab] = useState(tabFromUrl);
  const [searchQuery, setSearchQuery] = useState('');
  const [formatFilter, setFormatFilter] = useState('ALL');
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([]);
  const [dateFilter, setDateFilter] = useState<DateFilterValue>({ mode: 'ALL_TIME' });
  const [bulkLoading, setBulkLoading] = useState(false);

  // Modal Action Box state (Portal architecture)
  const [activeActionBox, setActiveActionBox] = useState<{
    type: 'SHIP' | 'CANCEL';
    order: SellerOrder;
  } | null>(null);
  const [carrier, setCarrier] = useState('GHTK');
  const [trackingCode, setTrackingCode] = useState('');
  const [cancelReason, setCancelReason] = useState('');
  const [actionLoadingOrderId, setActionLoadingOrderId] = useState<string | null>(null);
  const [isMounted, setIsMounted] = useState(false);
  const [expandedOrderIds, setExpandedOrderIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    setIsMounted(true);
  }, []);

  const toggleExpandOrder = (id: string) => {
    setExpandedOrderIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  useEffect(() => {
    const currentParam = searchParams.get('status') || searchParams.get('tab') || 'ALL';
    if (currentParam !== activeTab) {
      setActiveTab(currentParam);
    }

    const codeParam = searchParams.get('code') || searchParams.get('orderCode') || searchParams.get('search');
    if (codeParam) {
      const cleanCode = codeParam.replace(/^#/, '').trim();
      setSearchQuery(cleanCode);
      if (currentParam === 'ALL') {
        setActiveTab('ALL');
      }
    }
  }, [searchParams]);

  // Auto-expand and scroll to matched order if code or search is provided in URL
  useEffect(() => {
    const codeParam = searchParams.get('code') || searchParams.get('orderCode') || searchParams.get('search');
    if (!codeParam || orders.length === 0) return;
    const cleanCode = codeParam.replace(/^#/, '').toLowerCase().trim();
    const matched = orders.find(
      (o) =>
        o.code?.toLowerCase().includes(cleanCode) ||
        o.id?.toLowerCase().includes(cleanCode)
    );
    if (matched) {
      setExpandedOrderIds((prev) => new Set([...prev, matched.id]));
      setTimeout(() => {
        const el = document.getElementById(`order-row-${matched.id}`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }, 350);
    }
  }, [searchParams, orders]);

  const handleTabChange = (newTab: string) => {
    setActiveTab(newTab);
    const params = new URLSearchParams(searchParams.toString());
    if (newTab === 'ALL') {
      params.delete('tab');
      params.delete('status');
    } else {
      params.set('status', newTab);
      params.set('tab', newTab);
    }
    const queryStr = params.toString();
    router.push(`/seller/orders${queryStr ? `?${queryStr}` : ''}`, { scroll: false });
  };

  const businessId = user?.business?.id || activeBusinessId || undefined;
  const canViewOrders = can(PERMISSIONS.ORDER_VIEW, businessId, user);

  const knownOrderStatusesRef = useRef<Map<string, string>>(new Map());
  const isInitialLoadDoneRef = useRef(false);

  // Load Business Name and Orders (supports silent background refresh)
  const loadData = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      let bizId = user?.business?.id || activeBusinessId;
      if (!bizId) {
        try {
          const bizRes = await businessApi.getMyBusiness();
          if (bizRes.success && bizRes.data) {
            bizId = bizRes.data.id;
            setActiveBusinessId(bizId);
            setBusinessName(bizRes.data.name || 'Gian Hàng Của Tôi');
          }
        } catch { /* ignore */ }
      } else {
        try {
          const bizRes = await businessApi.getMyBusiness();
          if (bizRes.success && bizRes.data) {
            setBusinessName(bizRes.data.name || 'Gian Hàng Của Tôi');
          }
        } catch { /* ignore */ }
      }

      const orderRes = await orderApi.getSellerOrders(bizId ? { limit: 100, business: bizId } : { limit: 100 });
      if (orderRes.success && orderRes.data) {
        const raw = orderRes.data as unknown;
        const items: SellerOrder[] = Array.isArray(raw)
          ? (raw as SellerOrder[])
          : Array.isArray((raw as { data?: SellerOrder[] })?.data)
            ? ((raw as { data: SellerOrder[] }).data)
            : Array.isArray((raw as { items?: SellerOrder[] })?.items)
              ? ((raw as { items: SellerOrder[] }).items)
              : [];

        // Check if there are newly arrived orders
        if (isInitialLoadDoneRef.current) {
          items.forEach((o) => {
            const prevStatus = knownOrderStatusesRef.current.get(o.id);
            const orderCode = o.code || o.id.slice(0, 8);
            const amountStr = o.grandTotal ? Number(o.grandTotal).toLocaleString('vi-VN') + ' đ' : '';

            if (!prevStatus) {
              const isPending = o.status === 'PENDING_PAYMENT';
              showToast({
                type: 'order',
                title: isPending ? 'Đơn hàng mới (Chờ thanh toán QR)!' : 'Nổ đơn hàng mới!',
                message: `Đơn hàng #${orderCode} vừa được tạo (${amountStr}).`,
                playSound: true,
                actionUrl: `/seller/orders?tab=${o.status}`,
                actionLabel: 'Xử lý ngay',
              });
            } else if (prevStatus === 'PENDING_PAYMENT' && o.status !== 'PENDING_PAYMENT' && o.status !== 'CANCELLED') {
              showToast({
                type: 'order',
                title: 'Nổ đơn hàng mới (Đã thanh toán)!',
                message: `Đơn hàng #${orderCode} đã thanh toán thành công (${amountStr}). Chuẩn bị hàng ngay!`,
                playSound: true,
                actionUrl: `/seller/orders?tab=${o.status}`,
                actionLabel: 'Xử lý ngay',
              });
            }
          });
        }

        // Cache known order statuses
        items.forEach((o) => knownOrderStatusesRef.current.set(o.id, o.status));
        isInitialLoadDoneRef.current = true;

        setOrders(items);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('huki_orders_updated'));
        }
      } else {
        if (!silent) setOrders([]);
        if (orderRes.error?.code === 'AUTHZ_ROLE_INSUFFICIENT') {
          showToast?.({
            title: 'Chưa đồng bộ quyền Người Bán',
            message: 'Tài khoản của bạn đang cập nhật quyền Doanh Nghiệp. Vui lòng bấm tải lại hoặc đăng nhập lại.',
            type: 'warning',
          });
        }
      }
    } catch (err) {
      console.error('Error fetching seller orders:', err);
      if (!silent) setOrders([]);
    } finally {
      if (!silent) setLoading(false);
    }
  }, [user, activeBusinessId, setActiveBusinessId, showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Periodic heartbeat polling every 30 seconds to guarantee realtime across devices/sessions
  useEffect(() => {
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        loadData(true);
      }
    }, 30000);

    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        loadData(true);
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      clearInterval(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [loadData]);

  // Instant cross-tab sync via BroadcastChannel / LocalStorage
  useEffect(() => {
    const unsubscribe = realtimeSyncBus.subscribe((msg) => {
      if (
        msg.type === 'ORDER_CREATED' ||
        msg.type === 'ORDER_PAYMENT_SUCCEEDED' ||
        msg.type === 'RETURN_REPLACEMENT_SHIPPED'
      ) {
        loadData(true);
      } else if (
        msg.type === 'ORDER_STATUS_CHANGED' ||
        msg.type === 'ORDER_CANCELLED' ||
        msg.type === 'ORDER_ITEM_CANCELLED' ||
        msg.type === 'SHIPPER_ORDER_CLAIMED' ||
        msg.type === 'SHIPPER_PICKED_UP' ||
        msg.type === 'SHIPPER_DELIVERED'
      ) {
        loadData(true);
      }
    });

    return () => {
      unsubscribe();
    };
  }, [loadData]);

  // Order counts & metrics
  const counts = useMemo(() => {
    // Only count orders that have reached fulfillment stage (exclude unpaid online checkout orders)
    const validOrders = orders.filter((o) => o.status !== 'PENDING_PAYMENT');
    const total = validOrders.length;
    let pending = 0;
    let confirmed = 0;
    let readyForPickup = 0;
    let shipped = 0;
    let completed = 0;
    let cancelled = 0;

    validOrders.forEach((o) => {
      const s = o.status;
      const isPhysical = o.requiresShipping !== false;
      if (s === 'PENDING_CONFIRMATION' && isPhysical) pending++;
      else if (s === 'CONFIRMED' && isPhysical) confirmed++;
      else if (s === 'PREPARING' && isPhysical) readyForPickup++;
      else if (s === 'SHIPPED' && isPhysical) shipped++;
      else if (s === 'DELIVERED' || s === 'COMPLETED' || (!isPhysical && s === 'COMPLETED')) completed++;
      else if (s === 'CANCELLED' || s === 'REFUNDED') cancelled++;
    });

    return { total, pending, confirmed, readyForPickup, shipped, completed, cancelled };
  }, [orders]);

  // Filtered orders
  const filteredOrders = useMemo(() => {
    return orders.filter((order) => {
      // Unpaid online orders should never clutter Seller fulfillment workflow
      if (order.status === 'PENDING_PAYMENT') return false;

      // Tab filter (Ebook/digital orders never belong in physical shipping workflow tabs)
      const isPhysical = order.requiresShipping !== false;
      if (activeTab === 'PENDING_CONFIRMATION' && (order.status !== 'PENDING_CONFIRMATION' || !isPhysical)) return false;
      if (activeTab === 'CONFIRMED' && (order.status !== 'CONFIRMED' || !isPhysical)) return false;
      if (activeTab === 'PREPARING' && (order.status !== 'PREPARING' || !isPhysical)) return false;
      if (activeTab === 'SHIPPED' && (order.status !== 'SHIPPED' || !isPhysical)) return false;
      if (activeTab === 'COMPLETED' && order.status !== 'COMPLETED' && order.status !== 'DELIVERED') return false;
      if (activeTab === 'CANCELLED' && order.status !== 'CANCELLED' && order.status !== 'REFUNDED') return false;

      // Search query (normalized: accent-insensitive, lowercase, collapsed spaces)
      const normQuery = normalizeSearchText(searchQuery);
      if (normQuery) {
        const codeMatch =
          normalizeSearchText(order.code).includes(normQuery) ||
          normalizeSearchText(order.id).includes(normQuery);
        const address = order.order?.shippingAddress || order.shippingAddress || {};
        const buyerName = normalizeSearchText(
          address.recipientName ||
          address.fullName ||
          address.name ||
          order.order?.buyer?.fullName ||
          order.order?.user?.fullName ||
          order.buyerName ||
          ''
        );
        const buyerPhone = normalizeSearchText(
          address.phone ||
          address.phoneNumber ||
          order.order?.buyer?.phone ||
          order.order?.user?.phone ||
          ''
        );
        const itemMatch = order.items?.some((it) =>
          normalizeSearchText(it.title || it.bookTitle).includes(normQuery)
        );

        if (!codeMatch && !buyerName.includes(normQuery) && !buyerPhone.includes(normQuery) && !itemMatch) {
          return false;
        }
      }

      // Format filter
      if (formatFilter !== 'ALL') {
        const isReplacement = Boolean(
          (order as any).isReplacementOrder ||
            order.code?.startsWith('ORD-RPL-') ||
            order.items?.some((it: any) => String(it.bookTitle || it.title || '').startsWith('[ĐỔI HÀNG 0Đ]'))
        );
        if (formatFilter === 'REPLACEMENT') {
          if (!isReplacement) return false;
        } else {
          const hasFormat = order.items?.some((it) => it.format === formatFilter);
          if (!hasFormat) return false;
        }
      }

      // Multi-tier Date filter
      if (!matchesDateFilter(order.createdAt, dateFilter)) {
        return false;
      }

      return true;
    });
  }, [orders, activeTab, searchQuery, formatFilter, dateFilter]);

  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  useEffect(() => {
    setCurrentPage(1);
  }, [activeTab, searchQuery, formatFilter, dateFilter]);


  const totalItems = filteredOrders.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const validPage = Math.min(currentPage, totalPages);

  const paginatedOrders = useMemo(() => {
    const start = (validPage - 1) * pageSize;
    return filteredOrders.slice(start, start + pageSize);
  }, [filteredOrders, validPage, pageSize]);

  const handleConfirm = async (orderId: string) => {
    setActionLoadingOrderId(orderId);
    try {
      const res = await orderApi.confirmOrder(orderId);
      if (res.success) {
        showToast?.({ title: 'Thành công', message: 'Đã xác nhận đơn hàng thành công!', type: 'success' });
        realtimeSyncBus.publish('ORDER_STATUS_CHANGED', { orderId, status: 'CONFIRMED' });
        await loadData();
      } else {
        showToast?.({ title: 'Lỗi', message: res.error?.message || 'Không thể xác nhận đơn hàng', type: 'error' });
      }
    } catch {
      showToast?.({ title: 'Lỗi kết nối', message: 'Không thể kết nối máy chủ khi xác nhận', type: 'error' });
    } finally {
      setActionLoadingOrderId(null);
    }
  };

  const handlePrepare = async (orderId: string) => {
    setActionLoadingOrderId(orderId);
    try {
      const res = await orderApi.prepareOrder(orderId);
      if (res.success) {
        showToast?.({ title: 'Thành công', message: 'Đã chuyển đơn hàng sang trạng thái đóng gói!', type: 'success' });
        const targetOrder = orders.find((o) => o.id === orderId);
        realtimeSyncBus.publish('ORDER_STATUS_CHANGED', { orderId, orderCode: targetOrder?.code, status: 'PREPARING' });
        realtimeSyncBus.publish('SHIPPER_AVAILABLE_ORDER_BROADCAST', { orderId, orderCode: targetOrder?.code, status: 'PREPARING' });
        await loadData();
      } else {
        showToast?.({ title: 'Lỗi', message: res.error?.message || 'Không thể chuẩn bị đơn hàng', type: 'error' });
      }
    } catch {
      showToast?.({ title: 'Lỗi kết nối', message: 'Lỗi kết nối khi chuẩn bị đơn hàng', type: 'error' });
    } finally {
      setActionLoadingOrderId(null);
    }
  };

  const handleShipSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeActionBox?.order?.id) return;
    if (!trackingCode.trim()) {
      showToast?.({ title: 'Thông báo', message: 'Vui lòng nhập mã vận đơn', type: 'warning' });
      return;
    }

    const orderIdToShip = activeActionBox.order.id;
    setActionLoadingOrderId(orderIdToShip);
    try {
      const res = await orderApi.shipOrder(orderIdToShip, {
        carrier,
        trackingCode: trackingCode.trim(),
      });
      if (res.success) {
        showToast?.({ title: 'Thành công', message: 'Đã bàn giao cho đơn vị vận chuyển thành công!', type: 'success' });
        realtimeSyncBus.publish('ORDER_STATUS_CHANGED', { orderId: orderIdToShip, status: 'SHIPPED' });
        realtimeSyncBus.publish('SHIPPER_PICKED_UP', { orderId: orderIdToShip });
        setActiveActionBox(null);
        setTrackingCode('');
        await loadData();
      } else {
        showToast?.({ title: 'Lỗi', message: res.error?.message || 'Không thể cập nhật vận chuyển', type: 'error' });
      }
    } catch {
      showToast?.({ title: 'Lỗi', message: 'Lỗi kết nối khi giao hàng', type: 'error' });
    } finally {
      setActionLoadingOrderId(null);
    }
  };

  const handleDeliver = async (orderId: string) => {
    setActionLoadingOrderId(orderId);
    try {
      const res = await orderApi.deliverOrder(orderId);
      if (res.success) {
        showToast?.({ title: 'Thành công', message: 'Đã cập nhật giao hàng thành công!', type: 'success' });
        await loadData();
      } else {
        showToast?.({ title: 'Lỗi', message: res.error?.message || 'Không thể hoàn tất đơn hàng', type: 'error' });
      }
    } catch {
      showToast?.({ title: 'Lỗi', message: 'Lỗi kết nối khi hoàn tất đơn hàng', type: 'error' });
    } finally {
      setActionLoadingOrderId(null);
    }
  };

  const handleCancelSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeActionBox?.order?.id) return;
    if (!cancelReason.trim()) {
      showToast?.({ title: 'Thông báo', message: 'Vui lòng nhập lý do hủy đơn', type: 'warning' });
      return;
    }

    const orderIdToCancel = activeActionBox.order.id;
    setActionLoadingOrderId(orderIdToCancel);
    try {
      const res = await orderApi.cancelSellerOrder(orderIdToCancel, {
        reason: cancelReason.trim(),
      });
      if (res.success) {
        showToast?.({ title: 'Thành công', message: 'Đã hủy đơn hàng thành công', type: 'success' });
        setActiveActionBox(null);
        setCancelReason('');
        await loadData();
      } else {
        showToast?.({ title: 'Lỗi', message: res.error?.message || 'Không thể hủy đơn hàng', type: 'error' });
      }
    } catch {
      showToast?.({ title: 'Lỗi', message: 'Lỗi kết nối khi hủy đơn hàng', type: 'error' });
    } finally {
      setActionLoadingOrderId(null);
    }
  };

  const toggleSelectAll = () => {
    if (selectedOrderIds.length === filteredOrders.length) {
      setSelectedOrderIds([]);
    } else {
      setSelectedOrderIds(filteredOrders.map((o) => o.id));
    }
  };

  const toggleSelectOrder = (id: string) => {
    setSelectedOrderIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const filterTabs: StatusTab[] = useMemo(() => [
    { key: 'ALL', label: 'Tất Cả', count: counts.total },
    { key: 'PENDING_CONFIRMATION', label: 'Chờ Xác Nhận', count: counts.pending },
    { key: 'CONFIRMED', label: 'Đang Đóng Gói', count: counts.confirmed },
    { key: 'PREPARING', label: 'Chờ Giao Bưu Tá', count: counts.readyForPickup },
    { key: 'SHIPPED', label: 'Đang Giao', count: counts.shipped },
    { key: 'COMPLETED', label: 'Hoàn Tất', count: counts.completed },
    { key: 'CANCELLED', label: 'Đã Hủy', count: counts.cancelled },
  ], [counts]);

  const orderBulkActionGroups: BulkActionGroup[] = [
    {
      groupLabel: 'Tiến trình xử lý',
      actions: [
        { value: 'CONFIRM_ALL', label: 'Xác nhận hàng loạt đơn chờ' },
        { value: 'PREPARE_ALL', label: 'Chuyển đóng gói hàng loạt' },
      ],
    },
    {
      groupLabel: 'In ấn & xuất file',
      actions: [
        { value: 'PRINT_SHIPPING_LABELS', label: 'In phiếu giao hàng (A4/A5)' },
        { value: 'EXPORT_EXCEL', label: 'Xuất danh sách đơn (.csv / .xlsx)' },
      ],
    },
    {
      groupLabel: 'Nguy hiểm / Hủy bỏ',
      actions: [
        {
          value: 'CANCEL_ALL',
          label: 'Hủy hàng loạt đơn được chọn',
          isDanger: true,
          confirmMessage: 'Bạn có chắc chắn muốn hủy tất cả các đơn hàng đã chọn không? Thao tác này không thể hoàn tác.',
        },
      ],
    },
  ];

  const handleExecuteBulkAction = async (actionValue: string) => {
    if (selectedOrderIds.length === 0) return;
    setBulkLoading(true);
    try {
      if (actionValue === 'CONFIRM_ALL') {
        const pendingOrders = orders.filter((o) => selectedOrderIds.includes(o.id) && o.status === 'PENDING_CONFIRMATION');
        if (pendingOrders.length === 0) {
          showToast?.({ title: 'Thông báo', message: 'Không có đơn nào ở trạng thái Chờ Xác Nhận trong các đơn đã chọn', type: 'warning' });
          return;
        }
        let successCount = 0;
        for (const o of pendingOrders) {
          const res = await orderApi.confirmOrder(o.id);
          if (res.success) {
            successCount++;
            realtimeSyncBus.publish('ORDER_STATUS_CHANGED', { orderId: o.id, orderCode: o.code, status: 'CONFIRMED' });
          }
        }
        showToast?.({ title: 'Thành công', message: `Đã xác nhận ${successCount}/${pendingOrders.length} đơn hàng!`, type: 'success' });
        setSelectedOrderIds([]);
        await loadData();
      } else if (actionValue === 'PREPARE_ALL') {
        const confirmedOrders = orders.filter((o) => selectedOrderIds.includes(o.id) && o.status === 'CONFIRMED');
        if (confirmedOrders.length === 0) {
          showToast?.({ title: 'Thông báo', message: 'Không có đơn nào ở trạng thái Đang Đóng Gói để chuyển giao bưu tá', type: 'warning' });
          return;
        }
        let successCount = 0;
        for (const o of confirmedOrders) {
          const res = await orderApi.prepareOrder(o.id);
          if (res.success) {
            successCount++;
            realtimeSyncBus.publish('ORDER_STATUS_CHANGED', { orderId: o.id, orderCode: o.code, status: 'PREPARING' });
            realtimeSyncBus.publish('SHIPPER_AVAILABLE_ORDER_BROADCAST', { orderId: o.id, orderCode: o.code, status: 'PREPARING' });
          }
        }
        showToast?.({ title: 'Thành công', message: `Đã chuyển ${successCount}/${confirmedOrders.length} đơn hàng sang Chờ Giao Bưu Tá!`, type: 'success' });
        setSelectedOrderIds([]);
        await loadData();
      } else if (actionValue === 'PRINT_SHIPPING_LABELS') {
        showToast?.({ title: 'In phiếu giao hàng', message: `Đang mở trình in cho ${selectedOrderIds.length} đơn hàng đã chọn...`, type: 'info' });
        if (typeof window !== 'undefined') {
          window.print();
        }
      } else if (actionValue === 'EXPORT_EXCEL') {
        const selectedList = orders.filter((o) => selectedOrderIds.includes(o.id));
        const header = ['Mã Đơn', 'Trạng Thái', 'Ngày Tạo', 'Khách Hàng', 'SĐT', 'Tổng Tiền (VNĐ)'];
        const rows = selectedList.map((o) => {
          const address = o.order?.shippingAddress || o.shippingAddress || {};
          const buyerName = address.recipientName || address.fullName || o.order?.buyer?.fullName || o.buyerName || 'Khách Hàng';
          const phone = address.phone || address.phoneNumber || o.order?.buyer?.phone || '';
          return [o.code || o.id, o.status, o.createdAt ? new Date(o.createdAt).toLocaleString('vi-VN') : '', buyerName, phone, o.grandTotal || 0];
        });
        const csvContent = 'data:text/csv;charset=utf-8,\uFEFF' + [header.join(','), ...rows.map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(','))].join('\n');
        const encodedUri = encodeURI(csvContent);
        const link = document.createElement('a');
        link.setAttribute('href', encodedUri);
        link.setAttribute('download', `danh_sach_don_hang_${new Date().toISOString().slice(0, 10)}.csv`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        showToast?.({ title: 'Thành công', message: `Đã xuất file dữ liệu cho ${selectedList.length} đơn hàng!`, type: 'success' });
      } else if (actionValue === 'CANCEL_ALL') {
        const cancellable = orders.filter((o) => selectedOrderIds.includes(o.id) && ['PENDING_CONFIRMATION', 'CONFIRMED'].includes(o.status));
        if (cancellable.length === 0) {
          showToast?.({ title: 'Thông báo', message: 'Không có đơn nào có thể hủy trong danh sách đã chọn', type: 'warning' });
          return;
        }
        let successCount = 0;
        for (const o of cancellable) {
          const res = await orderApi.cancelSellerOrder(o.id, { reason: 'Hủy hàng loạt bởi người bán' });
          if (res.success) {
            successCount++;
            realtimeSyncBus.publish('ORDER_CANCELLED', { orderId: o.id });
          }
        }
        showToast?.({ title: 'Hủy hoàn tất', message: `Đã hủy ${successCount}/${cancellable.length} đơn hàng đã chọn!`, type: 'info' });
        setSelectedOrderIds([]);
        await loadData();
      }
    } catch (err) {
      console.error('Bulk action error:', err);
      showToast?.({ title: 'Lỗi', message: 'Không thể hoàn tất thao tác hàng loạt', type: 'error' });
    } finally {
      setBulkLoading(false);
    }
  };



  const orderColumns: Column<SellerOrder>[] = useMemo(
    () => [
      {
        key: 'code',
        title: 'Mã Đơn & Ngày Tạo',
        width: 175,
        render: (_val, order) => (
          <div className="py-1">
            <Link
              href={`/seller/orders/${order.id}`}
              className="font-mono text-xs font-bold text-slate-900 hover:text-[#00875A] transition-colors block"
            >
              #{order.code || order.id.slice(0, 8).toUpperCase()}
            </Link>
            <span className="text-[11px] text-slate-400 block mt-0.5">
              {order.createdAt ? new Date(order.createdAt).toLocaleString('vi-VN') : 'Mới tạo'}
            </span>
          </div>
        ),
      },
      {
        key: 'customer',
        title: 'Khách Hàng & Nơi Nhận',
        minWidth: 200,
        render: (_val, order) => {
          const address = order.order?.shippingAddress || order.shippingAddress || {};
          const buyerName =
            address.recipientName ||
            address.fullName ||
            address.name ||
            order.order?.buyer?.fullName ||
            order.order?.buyer?.name ||
            order.order?.user?.fullName ||
            order.order?.user?.name ||
            order.buyerName ||
            order.recipientName ||
            'Khách Hàng';
          const buyerPhone =
            address.phone ||
            address.phoneNumber ||
            order.order?.buyer?.phone ||
            order.order?.user?.phone ||
            '—';
          const buyerAddress =
            address.fullAddress ||
            [address.line1 || address.address, address.ward, address.province || address.city]
              .filter(Boolean)
              .join(', ') ||
            address.address ||
            'Địa chỉ tiêu chuẩn';

          return (
            <div className="py-1 text-xs">
              <span className="font-semibold text-slate-800 text-xs block break-words line-clamp-2 leading-snug" title={buyerName}>
                {buyerName}
              </span>
              <span className="font-mono text-[11px] text-slate-400 block mt-0.5">
                {buyerPhone}
              </span>
              <span className="text-[10.5px] text-slate-500 block break-words line-clamp-2 leading-snug mt-0.5" title={buyerAddress}>
                {buyerAddress}
              </span>
            </div>
          );
        },
      },
      {
        key: 'items',
        title: 'Sản Phẩm Đặt Mua',
        minWidth: 240,
        render: (_val, order) => {
          const items = order.items || [];
          return (
            <div className="py-1 space-y-1.5">
              {items.slice(0, 2).map((item, idx) => {
                const itTitle = item.title || item.bookTitle || 'Sách HUKI';
                const itCover = item.coverImage || item.coverUrl || item.bookCoverUrl;
                const itPrice = Number(item.price ?? item.unitPrice ?? 0);
                const isEbook = item.format === 'DIGITAL' || item.format === 'EBOOK';

                return (
                  <div key={item.id || idx} className="flex items-center gap-2">
                    <div className="w-7 h-9 rounded bg-slate-100 shrink-0 overflow-hidden border border-slate-200">
                      {itCover ? (
                        <img src={itCover} alt={itTitle} className="w-full h-full object-cover" />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-slate-400">
                          <span className="material-symbols-outlined text-[13px]">menu_book</span>
                        </div>
                      )}
                    </div>
                    <div className="flex flex-col min-w-0">
                      <div className="flex items-center gap-1">
                        {item.format === 'BOTH' || String(item.format || '').toUpperCase().includes('COMBO') ? (
                          <span className="px-1 py-0.2 rounded text-[9px] font-semibold bg-purple-50 text-purple-700 border border-purple-200 shrink-0">
                            COMBO
                          </span>
                        ) : isEbook ? (
                          <span className="px-1 py-0.2 rounded text-[9px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-100 shrink-0">
                            EBOOK
                          </span>
                        ) : (
                          <span className="px-1 py-0.2 rounded text-[9px] font-semibold bg-amber-50 text-amber-800 border border-amber-200/60 shrink-0">
                            SÁCH IN
                          </span>
                        )}
                        <span className="font-medium text-slate-900 text-xs break-words line-clamp-2 leading-snug" title={itTitle}>
                          {itTitle}
                        </span>
                      </div>
                      <span className="text-[10.5px] text-slate-500 font-mono">
                        SL: {item.quantity || 1} × {itPrice.toLocaleString('vi-VN')} đ
                      </span>
                    </div>
                  </div>
                );
              })}
              {items.length > 2 && (
                <p className="text-[10.5px] text-slate-400 italic">
                  + {items.length - 2} sản phẩm khác (mở rộng để xem)
                </p>
              )}
            </div>
          );
        },
      },
      {
        key: 'totalAmount',
        title: 'Tổng Tiền & Thanh Toán',
        width: 175,
        render: (_val, order) => {
          const isReplacement = Boolean(
            (order as any).isReplacementOrder ||
              order.code?.startsWith('ORD-RPL-') ||
              order.items?.some((it: any) => String(it.bookTitle || it.title || '').startsWith('[ĐỔI HÀNG 0Đ]'))
          );
          return (
            <div className="py-1">
              <span className="font-mono text-xs font-bold text-slate-900 block">
                {order.grandTotal ? `${order.grandTotal.toLocaleString('vi-VN')} đ` : '0 đ'}
              </span>
              <div className="mt-1 flex items-center gap-1.5 flex-wrap">
                {isReplacement && (
                  <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200">
                    Đơn đổi hàng 0đ
                  </span>
                )}
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-slate-100 text-slate-600 border border-slate-200">
                  <span>{order.order?.paymentMethod || 'PayOS'}</span>
                </span>
                {order.shippingFee !== undefined && order.shippingFee > 0 && (
                  <span className="text-[10px] text-slate-400 font-mono">
                    Ship: {order.shippingFee.toLocaleString('vi-VN')} đ
                  </span>
                )}
              </div>
            </div>
          );
        },
      },
      {
        key: 'actions',
        title: 'Trạng Thái & Thao Tác',
        width: 250,
        align: 'right',
        render: (_val, order) => {
          const items = order.items || [];
          const physicalItems = items.filter((it) => it.format !== 'DIGITAL' && it.format !== 'EBOOK');
          const ebookItems = items.filter((it) => it.format === 'DIGITAL' || it.format === 'EBOOK');
          const hasPhysical = physicalItems.length > 0 || (order.requiresShipping && ebookItems.length === 0);

          return (
            <div className="flex items-center justify-end gap-1.5 flex-wrap">
              <SellerStatusBadge status={order.status} />

              <Link href={`/seller/orders/${order.id}`}>
                <SellerActionButton
                  variant="view"
                  label="Chi tiết"
                  icon="visibility"
                  size="sm"
                />
              </Link>

              {order.status === 'PENDING_CONFIRMATION' && hasPhysical && (
                <SellerActionButton
                  variant="success"
                  label="Xác nhận"
                  icon="check_circle"
                  size="sm"
                  onClick={() => handleConfirm(order.id)}
                  loading={actionLoadingOrderId === order.id}
                />
              )}

              {order.status === 'PENDING_CONFIRMATION' && !hasPhysical && (
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-lg border border-emerald-200">
                  <span className="material-symbols-outlined text-[13px]">auto_awesome</span>
                  Tự động
                </span>
              )}

              {order.status === 'CONFIRMED' && hasPhysical && (
                <SellerActionButton
                  variant="info"
                  label="Giao bưu tá"
                  icon="local_shipping"
                  size="sm"
                  onClick={() => handlePrepare(order.id)}
                  loading={actionLoadingOrderId === order.id}
                />
              )}

              {order.status === 'PREPARING' && hasPhysical && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-50 text-amber-700 text-[11px] font-semibold border border-amber-200">
                  <span className="material-symbols-outlined text-xs animate-pulse">schedule</span>
                  <span>Chờ Shipper</span>
                </span>
              )}
            </div>
          );
        },
      },
    ],
    [actionLoadingOrderId]
  );

  const renderExpandedOrderDetail = (order: SellerOrder) => {
    const address = order.order?.shippingAddress || order.shippingAddress || {};
    const buyerName =
      address.recipientName ||
      address.fullName ||
      address.name ||
      order.order?.buyer?.fullName ||
      order.order?.buyer?.name ||
      order.order?.user?.fullName ||
      order.order?.user?.name ||
      order.buyerName ||
      order.recipientName ||
      'Khách Hàng';
    const buyerPhone =
      address.phone ||
      address.phoneNumber ||
      order.order?.buyer?.phone ||
      order.order?.user?.phone ||
      '—';
    const buyerAddress =
      address.fullAddress ||
      [address.line1 || address.address, address.ward, address.province || address.city]
        .filter(Boolean)
        .join(', ') ||
      address.address ||
      'Địa chỉ tiêu chuẩn';

    const items = order.items || [];
    const physicalItems = items.filter(
      (it) => it.format === 'PHYSICAL' || it.format === 'BOTH' || (it.format !== 'DIGITAL' && it.format !== 'EBOOK'),
    );
    const ebookItems = items.filter(
      (it) => it.format === 'DIGITAL' || it.format === 'EBOOK' || it.format === 'BOTH',
    );
    const hasPhysical = physicalItems.length > 0 || (order.requiresShipping && ebookItems.length === 0);
    const isComboOrder = hasPhysical && ebookItems.length > 0;

    const isDigitalOrder = !hasPhysical;

    return (
      <div className="flex flex-col gap-4 text-xs">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
          {/* Cột 1: Thông tin người nhận */}
          <div className="p-3.5 rounded-xl bg-slate-50/80 border border-slate-200/80 flex flex-col gap-2">
            <div className="flex items-center gap-1.5 font-bold text-slate-800 text-[11px] uppercase tracking-wider border-b border-slate-200/60 pb-1.5">
              <span className="material-symbols-outlined text-[15px] text-[#00875A]">
                {isDigitalOrder ? 'menu_book' : 'local_shipping'}
              </span>
              <span>{isDigitalOrder ? 'Tài Khoản & Người Nhận Ebook' : 'Địa Chỉ Nhận Hàng & Người Mua'}</span>
            </div>
            <div className="space-y-1.5 text-[11.5px]">
              <div>
                <span className="text-slate-400">Người nhận: </span>
                <span className="font-semibold text-slate-800">{buyerName}</span>
              </div>
              <div>
                <span className="text-slate-400">Số điện thoại: </span>
                <span className="font-mono font-semibold text-slate-800">{buyerPhone}</span>
              </div>
              {isDigitalOrder ? (
                <div>
                  <span className="text-slate-400">Kênh đọc sách: </span>
                  <span className="font-medium text-emerald-700">Tủ Sách Trực Tuyến (HuKi DRM Reader)</span>
                </div>
              ) : (
                <div>
                  <span className="text-slate-400">Địa chỉ nhận: </span>
                  <span className="text-slate-700 break-words leading-relaxed">{buyerAddress}</span>
                </div>
              )}
              <div>
                <span className="text-slate-400">Thời gian đặt: </span>
                <span className="font-mono text-slate-600">{order.createdAt ? new Date(order.createdAt).toLocaleString('vi-VN') : '—'}</span>
              </div>
            </div>
          </div>

          {/* Cột 2: Chi tiết vận chuyển hoặc phân phối số */}
          <div className="p-3.5 rounded-xl bg-slate-50/80 border border-slate-200/80 flex flex-col gap-2">
            <div className="flex items-center gap-1.5 font-bold text-slate-800 text-[11px] uppercase tracking-wider border-b border-slate-200/60 pb-1.5">
              <span className="material-symbols-outlined text-[15px] text-purple-600">
                {isDigitalOrder ? 'verified' : 'inventory'}
              </span>
              <span>{isDigitalOrder ? 'Hình Thức Cung Cấp Sách Số' : 'Kiện Hàng & Vận Chuyển'}</span>
            </div>
            <div className="space-y-1.5 text-[11.5px]">
              <div>
                <span className="text-slate-400">{isDigitalOrder ? 'Định dạng: ' : 'Đơn vị giao: '}</span>
                <span className="font-semibold text-slate-800">
                  {isDigitalOrder ? 'Sách Điện Tử Bản Quyền (Ebook DRM)' : (order.carrier || 'Chờ chọn bưu tá')}
                </span>
              </div>
              {order.trackingCode && !isDigitalOrder && (
                <div>
                  <span className="text-slate-400">Mã vận đơn: </span>
                  <span className="font-mono font-bold text-purple-700">{order.trackingCode}</span>
                </div>
              )}
              {isDigitalOrder ? (
                <div>
                  <span className="text-slate-400">Phương thức: </span>
                  <span className="text-emerald-700 font-semibold">Tự động kích hoạt bản quyền DRM khi thanh toán</span>
                </div>
              ) : (
                <>
                  <div>
                    <span className="text-slate-400">Tổng đầu sách: </span>
                    <span className="font-semibold text-slate-800">{items.length} tựa sách ({items.reduce((s, it) => s + (it.quantity || 1), 0)} cuốn)</span>
                  </div>
                  {isComboOrder && (
                    <div>
                      <span className="text-slate-400">Phần Ebook Combo: </span>
                      <span className="text-emerald-700 font-semibold">Kích hoạt DRM kèm giao sách giấy</span>
                    </div>
                  )}
                </>
              )}
              <div>
                <span className="text-slate-400">Tổng thanh toán: </span>
                <span className="font-bold text-[#00875A] font-mono">{order.grandTotal?.toLocaleString('vi-VN')} đ</span>
              </div>
            </div>
          </div>

          {/* Cột 3: Tất cả sản phẩm & Thao tác */}
          <div className="p-3.5 rounded-xl bg-slate-50/80 border border-slate-200/80 flex flex-col justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5 font-bold text-slate-800 text-[11px] uppercase tracking-wider border-b border-slate-200/60 pb-1.5">
                <span className="material-symbols-outlined text-[15px] text-indigo-600">list_alt</span>
                <span>{isDigitalOrder ? 'Sản Phẩm Ebook' : `Tất Cả Sản Phẩm (${items.length})`}</span>
              </div>
              <div className="space-y-1.5 pt-1.5 max-h-36 overflow-y-auto">
                {items.length === 0 ? (
                  <p className="text-[11px] text-slate-400 italic">Đang đồng bộ ấn phẩm số...</p>
                ) : (
                  items.map((it, idx) => (
                    <div key={it.id || idx} className="flex items-center justify-between gap-2 text-[11px] border-b border-slate-100 pb-1">
                      <div className="flex items-center gap-1 min-w-0">
                        {(it.format === 'DIGITAL' || it.format === 'EBOOK') && (
                          <span className="px-1 py-0.2 rounded bg-purple-100 text-purple-700 text-[9.5px] font-bold shrink-0">Ebook</span>
                        )}
                        <span className="text-slate-800 font-medium break-words line-clamp-1">{it.title || it.bookTitle || 'Sách'}</span>
                      </div>
                      <span className="font-mono text-slate-500 shrink-0">x{it.quantity || 1}</span>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 pt-2 border-t border-slate-200/60 flex-wrap">
              <Link
                href={`/seller/orders/${order.id}`}
                className="px-3 py-1.5 rounded-lg bg-[#00875A] hover:bg-[#00704A] text-white font-bold text-xs flex items-center gap-1 shadow-2xs transition-colors"
              >
                <span className="material-symbols-outlined text-[14px]">receipt_long</span>
                <span>Xem Chi Tiết Đầy Đủ</span>
              </Link>
              {order.status === 'PREPARING' && hasPhysical && (
                <button
                  type="button"
                  onClick={() => setActiveActionBox({ type: 'SHIP', order })}
                  className="px-3 py-1.5 rounded-lg bg-purple-700 hover:bg-purple-800 text-white font-bold text-xs flex items-center gap-1 shadow-2xs transition-colors cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[14px]">local_shipping</span>
                  <span>Bàn Giao Bưu Tá</span>
                </button>
              )}
              {order.status === 'PENDING_CONFIRMATION' && hasPhysical && (
                <button
                  type="button"
                  onClick={() => setActiveActionBox({ type: 'CANCEL', order })}
                  className="px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-bold text-xs transition-colors cursor-pointer"
                >
                  Hủy Đơn
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  };

  if (!canViewOrders) {
    return (
      <div className="min-h-[70vh] flex flex-col items-center justify-center p-6 text-center">
        <span className="material-symbols-outlined text-4xl text-amber-600 mb-3">lock</span>
        <h2 className="text-xl font-bold text-slate-900">Không Có Quyền Truy Cập</h2>
        <p className="text-xs text-slate-500 mt-1.5">Tài khoản chưa được cấp quyền xem đơn hàng (`ORDER_VIEW`).</p>
        <Link href="/seller/dashboard" className="mt-5 px-4 py-2 rounded-xl bg-[#00875A] text-white font-semibold text-xs shadow-2xs">
          Quay lại Bảng Điều Khiển
        </Link>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6 w-full max-w-[1600px] mx-auto animate-in fade-in duration-200">
      {/* 1. Header & Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-3 border-b border-slate-200">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold font-editorial text-slate-900 tracking-tight flex items-center gap-2.5">
            <span className="w-2.5 h-6 bg-[#00875A] rounded-full inline-block"></span>
            <span>Quản Lý Đơn Hàng</span>
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Theo dõi, xác nhận và điều phối vận chuyển đơn hàng cho{' '}
            <strong className="text-slate-800 font-semibold">{businessName || 'Gian Hàng Của Bạn'}</strong>
          </p>
        </div>

        <div className="flex items-center gap-2.5 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => loadData(false)}
            disabled={loading}
            className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-medium text-xs transition-all shadow-2xs flex items-center gap-1.5 cursor-pointer active:scale-[0.98]"
          >
            <span className={`material-symbols-outlined text-[16px] text-slate-500 ${loading ? 'animate-spin text-[#00875A]' : ''}`}>
              refresh
            </span>
            <span>Làm mới dữ liệu</span>
          </button>

          <Link
            href="/seller/products"
            className="px-3.5 py-2 rounded-xl bg-[#00875A] hover:bg-[#00704A] text-white font-semibold text-xs transition-all shadow-2xs flex items-center gap-1.5 active:scale-[0.98]"
          >
            <span className="material-symbols-outlined text-[16px]">menu_book</span>
            <span>Kho Sách Đang Bán</span>
          </Link>
        </div>
      </div>



      {/* 3. Modal Action Box (Bàn giao bưu tá hoặc Hủy đơn) - Portal architecture */}
      {isMounted && activeActionBox && createPortal(
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto animate-in fade-in duration-200"
          onClick={(e) => {
            if (e.target === e.currentTarget && !actionLoadingOrderId) {
              setActiveActionBox(null);
            }
          }}
        >
          <div className="bg-white rounded-2xl p-6 border border-slate-200 shadow-xl max-w-lg w-full animate-in zoom-in-95 duration-200 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className={`w-9 h-9 rounded-xl flex items-center justify-center ${activeActionBox.type === 'SHIP' ? 'bg-purple-50 text-purple-700' : 'bg-rose-50 text-rose-700'}`}>
                  <span className="material-symbols-outlined text-[20px]">
                    {activeActionBox.type === 'SHIP' ? 'local_shipping' : 'cancel'}
                  </span>
                </div>
                <div>
                  <h3 className="font-bold text-sm text-slate-900">
                    {activeActionBox.type === 'SHIP' ? 'Bàn Giao Vận Chuyển Đơn Hàng' : 'Xác Nhận Hủy Đơn Hàng'}
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Mã đơn: <strong className="font-mono text-slate-800">#{activeActionBox.order.code || activeActionBox.order.id}</strong>
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setActiveActionBox(null)}
                disabled={Boolean(actionLoadingOrderId)}
                className="p-1.5 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer disabled:opacity-50"
              >
                <span className="material-symbols-outlined text-[18px]">close</span>
              </button>
            </div>

            {activeActionBox.type === 'SHIP' ? (
              <form onSubmit={handleShipSubmit} className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Đơn vị vận chuyển
                    </label>
                    <select
                      value={carrier}
                      onChange={(e) => setCarrier(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 focus:outline-none focus:border-[#00875A] focus:bg-white"
                    >
                      <option value="GHTK">Giao Hàng Tiết Kiệm (GHTK)</option>
                      <option value="ViettelPost">Viettel Post</option>
                      <option value="VNPost">VNPost</option>
                      <option value="Ahamove">Ahamove / Giao Siêu Tốc</option>
                      <option value="TuGiao">Cửa Hàng Tự Vận Chuyển</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Mã vận đơn / Tracking Code
                    </label>
                    <input
                      type="text"
                      required
                      value={trackingCode}
                      onChange={(e) => setTrackingCode(e.target.value)}
                      placeholder="VD: GHTK88291024VN..."
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 focus:outline-none focus:border-[#00875A] focus:bg-white font-mono"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2.5 pt-2">
                  <SellerActionButton
                    variant="neutral"
                    label="Hủy bỏ"
                    onClick={() => setActiveActionBox(null)}
                    disabled={Boolean(actionLoadingOrderId)}
                  />
                  <button
                    type="submit"
                    disabled={Boolean(actionLoadingOrderId)}
                    className="px-4 py-2 bg-[#00875A] hover:bg-[#00704A] disabled:opacity-50 text-white rounded-xl text-xs font-semibold transition-all shadow-2xs flex items-center gap-1.5 cursor-pointer active:scale-[0.96]"
                  >
                    <span className="material-symbols-outlined text-[15px]">local_shipping</span>
                    <span>{actionLoadingOrderId === activeActionBox.order.id ? 'Đang cập nhật...' : 'Xác nhận giao bưu tá'}</span>
                  </button>
                </div>
              </form>
            ) : (
              <form onSubmit={handleCancelSubmit} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                    Lý do hủy đơn hàng
                  </label>
                  <div className="flex flex-wrap gap-2 mb-2">
                    {['Hết hàng trong kho', 'Khách hàng yêu cầu hủy', 'Sai địa chỉ giao nhận', 'Không liên hệ được người mua'].map((reason) => (
                      <button
                        key={reason}
                        type="button"
                        onClick={() => setCancelReason(reason)}
                        className={`px-3 py-1 rounded-full text-xs font-medium cursor-pointer transition-colors ${cancelReason === reason
                          ? 'bg-rose-100 text-rose-800 border border-rose-300 font-semibold'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200 border border-slate-200/80'
                          }`}
                      >
                        {reason}
                      </button>
                    ))}
                  </div>
                  <textarea
                    required
                    rows={2}
                    value={cancelReason}
                    onChange={(e) => setCancelReason(e.target.value)}
                    placeholder="Nhập chi tiết lý do hủy đơn..."
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 focus:outline-none focus:border-rose-500 focus:bg-white"
                  />
                </div>

                <div className="flex items-center justify-end gap-2.5 pt-2">
                  <SellerActionButton
                    variant="neutral"
                    label="Đóng"
                    onClick={() => setActiveActionBox(null)}
                    disabled={Boolean(actionLoadingOrderId)}
                  />
                  <button
                    type="submit"
                    disabled={Boolean(actionLoadingOrderId)}
                    className="px-4 py-2 bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white rounded-xl text-xs font-semibold transition-all shadow-2xs flex items-center gap-1.5 cursor-pointer active:scale-[0.96]"
                  >
                    <span className="material-symbols-outlined text-[15px]">cancel</span>
                    <span>{actionLoadingOrderId === activeActionBox.order.id ? 'Đang xử lý...' : 'Xác nhận hủy đơn hàng'}</span>
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>,
        document.body
      )}

      {/* 4. Bộ Lọc Tabs Đa Tầng, Ngày Tháng Năm & Tìm Kiếm */}
      <DataTableFilterBar
        tabs={filterTabs}
        activeTab={activeTab}
        onTabChange={handleTabChange}
        dateFilter={dateFilter}
        onDateFilterChange={setDateFilter}
        searchQuery={searchQuery}
        onSearchChange={(val) => {
          setSearchQuery(val);
          if (!val.trim() && (searchParams.get('search') || searchParams.get('code') || searchParams.get('orderCode'))) {
            const params = new URLSearchParams(searchParams.toString());
            params.delete('search');
            params.delete('code');
            params.delete('orderCode');
            const qs = params.toString();
            router.replace(qs ? `/seller/orders?${qs}` : '/seller/orders', { scroll: false });
          }
        }}
        searchPlaceholder="Tìm mã đơn, SĐT, tên sách..."
        className="bg-white p-3.5 rounded-2xl border border-slate-200/80 shadow-2xs"
        extraFilters={
          <select
            value={formatFilter}
            onChange={(e) => setFormatFilter(e.target.value)}
            className="h-9 px-3 rounded-xl text-xs font-semibold border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-neutral-800 dark:text-neutral-200 hover:border-neutral-300 focus:outline-hidden focus:ring-1 focus:ring-primary cursor-pointer"
          >
            <option value="ALL">Mọi Định Dạng</option>
            <option value="PHYSICAL">Sách In (Giấy)</option>
            <option value="DIGITAL">Ebook (Bản Quyền)</option>
            <option value="BOTH">Combo (Giấy + Ebook)</option>
            <option value="REPLACEMENT">Đơn đổi / hoàn hàng (0đ)</option>
          </select>
        }
        bulkActionGroups={orderBulkActionGroups}
        selectedCount={selectedOrderIds.length}
        totalCount={filteredOrders.length}
        onExecuteBulkAction={handleExecuteBulkAction}
        onClearSelection={() => setSelectedOrderIds([])}
        bulkLoading={bulkLoading}
        itemName="đơn hàng"
      />


      {/* 5. Bảng Danh Sách Đơn Hàng Chuẩn Hóa GroupedDataTable */}
      <GroupedDataTable<SellerOrder>
        columns={orderColumns}
        data={paginatedOrders}
        keyField="id"
        loading={loading}
        selectable={true}
        selectedRowKeys={selectedOrderIds}
        onSelectionChange={(keys) => setSelectedOrderIds(keys as string[])}
        expandable={true}
        expandedRowKeys={Array.from(expandedOrderIds)}
        onExpandedRowsChange={(keys) => setExpandedOrderIds(new Set(keys as string[]))}
        expandedRowRender={renderExpandedOrderDetail}
        emptyTitle={searchQuery ? `Không tìm thấy đơn hàng "${searchQuery}"` : 'Chưa có đơn hàng nào'}
        emptyMessage={
          orders.length === 0
            ? 'Hiện tại gian hàng chưa có đơn hàng phát sinh.'
            : searchQuery
              ? 'Không tìm thấy đơn hàng nào trùng khớp với từ khóa tìm kiếm.'
              : 'Không tìm thấy đơn hàng nào phù hợp với bộ lọc hiện tại.'
        }
        emptyIcon="receipt_long"
        pagination={{
          currentPage: validPage,
          totalPages,
          totalItems,
          pageSize: 10,
          onPageChange: setCurrentPage,
          itemLabel: 'đơn hàng',
        }}
        className="w-full"
      />
    </div>
  );

}

export default function SellerOrdersPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-[50vh] flex items-center justify-center">
          <div className="text-center">
            <span className="material-symbols-outlined text-4xl text-[#00875A] animate-spin">
              refresh
            </span>
            <p className="mt-2 text-xs text-slate-500 font-medium">Đang tải đơn hàng...</p>
          </div>
        </div>
      }
    >
      <SellerOrdersContent />
    </Suspense>
  );
}
