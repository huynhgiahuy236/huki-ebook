import { apiClient } from './apiClient';
import type { ApiResponse } from './types';
import { realtimeSyncBus } from '../services/realtimeSyncBus';
import { memberApi } from './memberApi';
import { tokenStorage } from './tokenStorage';

export type SellerOrderStatus =
  | 'PENDING_PAYMENT'
  | 'PENDING_CONFIRMATION'
  | 'CONFIRMED'
  | 'PREPARING'
  | 'SHIPPED'
  | 'DELIVERED'
  | 'COMPLETED'
  | 'CANCELLED';

export interface OrderItem {
  id: string;
  orderId?: string;
  sellerOrderId?: string;
  bookId: string;
  title: string;
  bookTitle?: string;
  format: 'PHYSICAL' | 'DIGITAL' | 'BOTH';
  price: number;
  unitPrice?: number;
  quantity: number;
  subtotal?: number;
  netAmount?: number | null;
  physicalAmount?: number | null;
  digitalAmount?: number | null;
  cancelledAt?: string | null;
  cancelReason?: string | null;
  coverImage?: string | null;
  coverUrl?: string | null;
  bookCoverUrl?: string | null;
  bookIsbn?: string | null;
}

export interface ShippingAddress {
  recipientName?: string;
  fullName?: string;
  phone?: string;
  line1?: string;
  address?: string;
  ward?: string;
  district?: string;
  province?: string;
  city?: string;
  fullAddress?: string;
}

export interface OrderBuyerInfo {
  id: string;
  code: string;
  status: string;
  paymentMethod: string;
  paymentStatus: string;
  shippingAddress?: ShippingAddress | null;
  note?: string;
  createdAt: string;
}

export interface SellerOrder {
  id: string;
  orderId: string;
  code: string;
  storeId: string;
  ownerUserId: string;
  requiresShipping: boolean;
  itemSubtotal: number;
  shippingFee: number;
  grandTotal: number;
  status: SellerOrderStatus;
  carrier?: string | null;
  trackingCode?: string | null;
  confirmedAt?: string | null;
  shippedAt?: string | null;
  completedAt?: string | null;
  cancelledAt?: string | null;
  cancelReason?: string | null;
  createdAt: string;
  updatedAt?: string;
  items: OrderItem[];
  order?: OrderBuyerInfo | null;
  timeline?: Array<{
    id?: string;
    fromStatus?: string | null;
    toStatus: string;
    title?: string;
    description?: string | null;
    actorType?: string;
    createdAt: string;
  }>;
}

export interface OrderQuery {
  page?: number;
  limit?: number;
  status?: string;
  search?: string;
  business?: string;
  store?: string;
  startDate?: string;
  endDate?: string;
}

export interface ShipOrderPayload {
  carrier: string;
  trackingCode: string;
}

export interface CancelOrderPayload {
  reason: string;
  itemIds?: string[];
  bankAccount?: {
    bankName: string;
    accountNumber: string;
    accountHolderName: string;
  };
}

export interface OrderPagination {
  page?: number;
  limit?: number;
  total?: number;
  totalPages?: number;
}

export interface BuyerOrder {
  id: string;
  code: string;
  userId: string;
  status: string;
  paymentMethod: string;
  paymentStatus: string;
  itemSubtotal: number;
  shippingFee: number;
  shippingTotal?: number;
  discountAmount?: number;
  discountTotal?: number;
  grandTotal: number;
  shippingAddress?: ShippingAddress | null;
  items?: OrderItem[];
  sellerOrders?: SellerOrder[];
  refunds?: Array<{
    id: string;
    orderItemId?: string | null;
    amount: number;
    status: string;
    reason: string;
    createdAt: string;
  }>;
  createdAt: string;
  updatedAt?: string;
}

export interface OrderTrackingInfo {
  orderId: string;
  status: string;
  carrier?: string | null;
  trackingCode?: string | null;
  timeline?: Array<{
    status: string;
    description: string;
    timestamp: string;
  }>;
}


function recordOrderAuditAction(action: string, orderId: string, orderData?: SellerOrder | null, extra?: Record<string, any>) {
  try {
    if (typeof window === 'undefined') return;

    let user: any = null;
    try {
      const stored = localStorage.getItem('huki_user');
      if (stored) user = JSON.parse(stored);
    } catch { }

    // Fallback: decode JWT accessToken from tokenStorage
    if (!user) {
      try {
        const token = tokenStorage.getAccessToken();
        if (token) {
          const parts = token.split('.');
          if (parts.length === 3) {
            const base64Url = parts[1];
            const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
            const jsonPayload = decodeURIComponent(
              atob(base64)
                .split('')
                .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
                .join('')
            );
            const decoded = JSON.parse(jsonPayload);
            user = {
              id: decoded.sub,
              email: decoded.email,
              name: decoded.fullName || decoded.name || decoded.email?.split('@')[0],
              fullName: decoded.fullName,
              role: decoded.role,
            };
          }
        }
      } catch { }
    }

    const actorId = user?.id || 'current-user';
    const actorName = user?.fullName || user?.name || user?.email || 'Nhân sự';
    const actorEmail = user?.email || '';
    const actorRole = user?.role || 'ORDER_STAFF';

    const orderCode = (orderData as any)?.code || (orderData as any)?.order?.code || orderId.slice(0, 8);
    const storeId = (orderData as any)?.storeId || (orderData as any)?.store?.id || user?.businessId || user?.storeId || '';
    const businessId =
      localStorage.getItem('huki_active_business_id') ||
      user?.business?.id ||
      user?.businessId ||
      storeId;

    const statusAfter = action === 'CONFIRM' ? 'CONFIRMED' : action === 'PREPARE' ? 'PREPARING' : action === 'SHIP' ? 'SHIPPED' : action === 'DELIVER' ? 'DELIVERED' : action === 'CANCEL' ? 'CANCELLED' : 'UPDATED';
    const statusBefore = (orderData as any)?.status || (action === 'CONFIRM' ? 'PENDING_CONFIRMATION' : 'CONFIRMED');

    const newAuditLog = {
      id: `audit-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      actorId,
      actorName,
      actorEmail,
      actorRole,
      action,
      resource: 'Order',
      resourceId: orderId,
      storeId: businessId || storeId,
      timestamp: new Date().toISOString(),
      ipAddress: '127.0.0.1 (Nội bộ)',
      changedFields: ['status'],
      stateBefore: { status: statusBefore },
      stateAfter: { status: statusAfter },
      metadata: {
        orderId,
        orderCode,
        staffName: actorName,
        staffEmail: actorEmail,
        staffRole: actorRole,
        title: action === 'CONFIRM' ? 'Người bán đã xác nhận đơn hàng' : action === 'PREPARE' ? 'Người bán đang chuẩn bị & đóng gói kiện hàng' : action === 'SHIP' ? 'Đã bàn giao kiện hàng cho đơn vị vận chuyển' : action === 'DELIVER' ? 'Đơn hàng đã được giao thành công' : 'Hủy đơn hàng',
        ...(extra || {}),
      },
    };

    // 1. Broadcast to realtimeSyncBus so open /seller/staff tabs or components pick it up immediately
    realtimeSyncBus.publish('STAFF_AUDIT_LOG_CREATED', {
      log: newAuditLog,
      businessId: businessId || storeId,
    });

    // 2. Persist to localStorage across all relevant keys (businessId, storeId, global)
    const cacheKeys = new Set<string>(['huki_seller_audit_logs']);
    if (businessId) cacheKeys.add(`huki_seller_audit_logs_${businessId}`);
    if (storeId) cacheKeys.add(`huki_seller_audit_logs_${storeId}`);

    cacheKeys.forEach((key) => {
      try {
        const existingStr = localStorage.getItem(key);
        const list = existingStr ? JSON.parse(existingStr) : [];
        list.unshift(newAuditLog);
        localStorage.setItem(key, JSON.stringify(list.slice(0, 100)));
      } catch { }
    });

    // 3. Post to backend server audit log endpoint with resolved businessId / storeId
    const targetBizId = businessId || storeId;
    if (targetBizId) {
      memberApi.recordMemberAuditLog(targetBizId, {
        action,
        resource: 'Order',
        resourceId: orderId,
        actorName,
        actorEmail,
        actorRole,
        beforeState: { status: statusBefore },
        afterState: { status: statusAfter },
        changedFields: ['status'],
        metadata: {
          orderId,
          orderCode,
          staffName: actorName,
          staffEmail: actorEmail,
          staffRole: actorRole,
          ...(extra || {}),
        },
      }).catch((e) => console.warn('Could not post member audit log', e));
    }
  } catch (err) {
    console.warn('Failed to record order audit action', err);
  }
}

export const orderApi = {
  getSellerOrders: async (params?: OrderQuery | string): Promise<ApiResponse<{ items: SellerOrder[]; pagination?: OrderPagination }>> => {
    const query = new URLSearchParams();
    if (typeof params === 'string') {
      query.append('business', params);
    } else if (params) {
      if (params.page) query.append('page', String(params.page));
      if (params.limit) query.append('limit', String(params.limit));
      if (params.status && params.status !== 'ALL') query.append('status', params.status);
      if (params.business) query.append('business', params.business);
      if (params.store) query.append('store', params.store);
      if (params.search) query.append('search', params.search);
      if (params.startDate) query.append('startDate', params.startDate);
      if (params.endDate) query.append('endDate', params.endDate);
    }

    const queryString = query.toString();
    const endpoint = `/seller/orders${queryString ? `?${queryString}` : ''}`;
    return apiClient<{ items: SellerOrder[]; pagination?: OrderPagination }>(endpoint, { method: 'GET' });
  },

  getSellerOrderDetail: async (id: string): Promise<ApiResponse<SellerOrder>> => {
    return apiClient<SellerOrder>(`/seller/orders/${id}`, { method: 'GET' });
  },

  confirmOrder: async (id: string): Promise<ApiResponse<SellerOrder>> => {
    const res = await apiClient<SellerOrder>(`/seller/orders/${id}/confirm`, { method: 'PATCH' });
    if (res.success) {
      recordOrderAuditAction('CONFIRM', id, res.data);
      realtimeSyncBus.publish('ORDER_STATUS_CHANGED', { sellerOrderId: id, status: 'CONFIRMED' });
    }
    return res;
  },

  prepareOrder: async (id: string): Promise<ApiResponse<SellerOrder>> => {
    const res = await apiClient<SellerOrder>(`/seller/orders/${id}/prepare`, { method: 'PATCH' });
    if (res.success) {
      recordOrderAuditAction('PREPARE', id, res.data);
      realtimeSyncBus.publish('ORDER_STATUS_CHANGED', { sellerOrderId: id, status: 'PREPARING' });
    }
    return res;
  },

  shipOrder: async (id: string, payload: ShipOrderPayload): Promise<ApiResponse<SellerOrder>> => {
    const res = await apiClient<SellerOrder>(`/seller/orders/${id}/ship`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    if (res.success) {
      recordOrderAuditAction('SHIP', id, res.data, payload);
      realtimeSyncBus.publish('ORDER_STATUS_CHANGED', { sellerOrderId: id, status: 'SHIPPED', payload });
    }
    return res;
  },

  deliverOrder: async (id: string): Promise<ApiResponse<SellerOrder>> => {
    const res = await apiClient<SellerOrder>(`/seller/orders/${id}/deliver`, { method: 'PATCH' });
    if (res.success) {
      realtimeSyncBus.publish('ORDER_STATUS_CHANGED', { sellerOrderId: id, status: 'DELIVERED' });
    }
    return res;
  },

  cancelSellerOrder: async (id: string, payload: CancelOrderPayload): Promise<ApiResponse<SellerOrder>> => {
    const res = await apiClient<SellerOrder>(`/seller/orders/${id}/cancel`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    if (res.success) {
      recordOrderAuditAction('CANCEL', id, res.data, payload);
      realtimeSyncBus.publish('ORDER_CANCELLED', { sellerOrderId: id, status: 'CANCELLED', payload });
      if (res.data?.items) {
        res.data.items.forEach((it) => {
          if (it.bookId) {
            realtimeSyncBus.publish('INVENTORY_UPDATED', {
              bookId: it.bookId,
              action: 'RELEASED',
              quantityDelta: it.quantity,
              bookTitle: it.title,
              updatedAt: new Date().toISOString(),
            });
          }
        });
      }
    }
    return res;
  },

  getBuyerOrders: async (params?: OrderQuery): Promise<ApiResponse<{ items: BuyerOrder[]; pagination?: OrderPagination }>> => {
    const query = new URLSearchParams();
    if (params?.page) query.append('page', String(params.page));
    if (params?.limit) query.append('limit', String(params.limit));
    if (params?.status) query.append('status', params.status);

    const queryString = query.toString();
    return apiClient<{ items: BuyerOrder[]; pagination?: OrderPagination }>(`/orders${queryString ? `?${queryString}` : ''}`, { method: 'GET' });
  },

  getBuyerOrderDetail: async (id: string): Promise<ApiResponse<BuyerOrder>> => {
    return apiClient<BuyerOrder>(`/orders/${id}`, { method: 'GET' });
  },

  getOrderTracking: async (id: string): Promise<ApiResponse<OrderTrackingInfo>> => {
    return apiClient<OrderTrackingInfo>(`/orders/${id}/tracking`, { method: 'GET' });
  },

  cancelBuyerOrder: async (id: string, payload: CancelOrderPayload): Promise<ApiResponse<BuyerOrder>> => {
    const res = await apiClient<BuyerOrder>(`/orders/${id}/cancel`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (res.success) {
      realtimeSyncBus.publish('ORDER_CANCELLED', { orderId: id, status: 'CANCELLED', payload });
      if (res.data?.sellerOrders) {
        res.data.sellerOrders.forEach((so) => {
          so.items?.forEach((it) => {
            if (it.bookId) {
              realtimeSyncBus.publish('INVENTORY_UPDATED', {
                bookId: it.bookId,
                action: 'RELEASED',
                quantityDelta: it.quantity,
                bookTitle: it.title,
                updatedAt: new Date().toISOString(),
              });
            }
          });
        });
      }
    }
    return res;
  },

  cancelBuyerSubOrder: async (orderId: string, sellerOrderId: string, payload: CancelOrderPayload): Promise<ApiResponse<BuyerOrder>> => {
    const res = await apiClient<BuyerOrder>(`/orders/${orderId}/seller-orders/${sellerOrderId}/cancel`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (res.success) {
      realtimeSyncBus.publish('ORDER_ITEM_CANCELLED', {
        orderId,
        sellerOrderId,
        status: res.data?.status || 'PARTIALLY_CANCELLED',
        orderItemIds: payload.itemIds || [],
        payload,
      });
      if (res.data?.sellerOrders) {
        const foundSo = res.data.sellerOrders.find((s) => s.id === sellerOrderId);
        foundSo?.items?.filter((it) => payload.itemIds?.includes(it.id)).forEach((it) => {
          if (it.bookId) {
            realtimeSyncBus.publish('INVENTORY_UPDATED', {
              bookId: it.bookId,
              action: 'RELEASED',
              quantityDelta: it.quantity,
              bookTitle: it.title,
              updatedAt: new Date().toISOString(),
            });
          }
        });
      }
    }
    return res;
  },

  requestCancelBuyerSubOrder: async (orderId: string, sellerOrderId: string, payload: CancelOrderPayload): Promise<ApiResponse<BuyerOrder>> => {
    return apiClient<BuyerOrder>(`/orders/${orderId}/seller-orders/${sellerOrderId}/cancel-request`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  approveSellerCancellation: async (id: string, payload?: CancelOrderPayload): Promise<ApiResponse<SellerOrder>> => {
    return apiClient<SellerOrder>(`/seller/orders/${id}/approve-cancellation`, {
      method: 'PATCH',
      body: payload ? JSON.stringify(payload) : undefined,
    });
  },

  rejectSellerCancellation: async (id: string, payload: CancelOrderPayload): Promise<ApiResponse<SellerOrder>> => {
    return apiClient<SellerOrder>(`/seller/orders/${id}/reject-cancellation`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  createDispute: async (
    orderId: string,
    payload: {
      type: 'NOT_AS_DESCRIBED' | 'DAMAGED' | 'WRONG_PRODUCT' | 'NOT_RECEIVED' | 'COUNTERFEIT' | 'OTHER';
      description: string;
      resolution: 'REFUND' | 'REPLACE' | 'PARTIAL_REFUND';
      evidence?: string[];
      sellerOrderId?: string;
    },
  ): Promise<
    ApiResponse<{
      id: string;
      orderId: string;
      sellerOrderId?: string | null;
      type: string;
      description: string;
      resolution: string;
      evidence: string[];
      status: string;
      createdAt: string;
    }>
  > => {
    return apiClient<{
      id: string;
      orderId: string;
      sellerOrderId?: string | null;
      type: string;
      description: string;
      resolution: string;
      evidence: string[];
      status: string;
      createdAt: string;
    }>(`/orders/${orderId}/disputes`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  uploadDisputeEvidence: async (
    orderId: string,
    file: File,
  ): Promise<
    ApiResponse<{
      url: string;
      key: string;
      filename: string;
      size: number;
      mimeType: string;
      uploadedAt: string;
    }>
  > => {
    const formData = new FormData();
    formData.append('file', file);
    return apiClient<{
      url: string;
      key: string;
      filename: string;
      size: number;
      mimeType: string;
      uploadedAt: string;
    }>(`/orders/${orderId}/disputes/evidence`, {
      method: 'POST',
      body: formData,
    });
  },

  /**
   * Lấy trạng thái ký quỹ Escrow và đóng băng (Task 65 / POL-14)
   */
  getOrderEscrow: async (orderId: string): Promise<ApiResponse<EscrowStatusData>> => {
    return apiClient<EscrowStatusData>(`/orders/${orderId}/escrow`, { method: 'GET' });
  },

  /**
   * Lấy trạng thái ký quỹ cho gói hàng của gian hàng (Task 65 / POL-14)
   */
  getSubOrderEscrow: async (orderId: string, sellerOrderId: string): Promise<ApiResponse<EscrowStatusData>> => {
    return apiClient<EscrowStatusData>(`/orders/${orderId}/seller-orders/${sellerOrderId}/escrow`, { method: 'GET' });
  },

  // ===== FLOW ĐỔI TRẢ V1 =====

  /**
   * Khách hàng xác nhận đã nhận đủ hàng và giải ngân ký quỹ tức thì
   */
  confirmDelivered: async (
    orderId: string,
    subOrderId?: string
  ): Promise<ApiResponse<{ message?: string }>> => {
    return apiClient<{ message?: string }>(`/orders/${orderId}/confirm-delivered`, {
      method: 'POST',
      body: JSON.stringify({ orderId, subOrderId }),
    });
  },

  /**
   * Khách hàng đính kèm lời dặn dò đóng gói hoặc ghi chú vào đơn hàng (PostgreSQL)
   */
  addOrderNote: async (orderId: string, note: string): Promise<ApiResponse<BuyerOrder>> => {
    return apiClient<BuyerOrder>(`/orders/${orderId}/notes`, {
      method: 'PATCH',
      body: JSON.stringify({ note }),
    });
  },

  /**
   * Lấy toàn bộ lịch sử trạng thái (Audit trail / Ledger timeline) của đơn hàng
   */
  getOrderHistory: async (orderId: string): Promise<ApiResponse<any[]>> => {
    return apiClient<any[]>(`/orders/${orderId}/history`, { method: 'GET' });
  },

  /**
   * Khách hàng tạo yêu cầu đổi trả cho 1 sản phẩm
   */
  createReturnRequest: async (
    orderId: string,
    orderItemId: string,
    payload: {
      type: 'REFUND' | 'REPLACEMENT';
      reason: 'NOT_AS_DESCRIBED' | 'DAMAGED_TORN' | 'OTHER';
      reasonDetail?: string;
      evidenceImages?: string[];
      evidenceVideos?: string[];
      evidenceDocuments?: string[];
      evidencePdfs?: string[];
      bookTitle?: string;
      bookCoverUrl?: string;
      amount?: number;
      quantity?: number;
      shippingMethod?: 'PICKUP_BY_SHIPPER' | 'DROP_OFF_AT_POST_OFFICE' | 'NO_SHIPPING_REQUIRED';
      format?: 'DIGITAL' | 'PHYSICAL' | 'BOTH';
      originalFormat?: 'DIGITAL' | 'PHYSICAL' | 'BOTH';
      returnScope?: 'DIGITAL' | 'PHYSICAL' | 'BOTH';
      storeName?: string;
      bankAccount?: {
        bankName: string;
        accountNumber: string;
        accountHolderName: string;
      };
    }
  ): Promise<ApiResponse<ReturnRequestData>> => {
    const res = await apiClient<ReturnRequestData>(`/orders/${orderId}/items/${orderItemId}/return-request`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (res.success) {
      const requests = (res.data as any)?.componentRequests || [res.data];
      for (const request of requests) {
        realtimeSyncBus.publish('RETURN_REQUESTED', {
          returnRequestId: request?.id || request?._id,
          returnGroupId: request?.returnGroupId || (res.data as any)?.returnGroupId,
          orderId,
          orderItemId,
          type: request?.type || payload.type,
          format: request?.format || payload.format,
          returnScope: request?.returnScope || payload.returnScope,
          reason: payload.reason,
          status: request?.status || 'PENDING_REVIEW',
        });
        realtimeSyncBus.publish('ESCROW_FROZEN', {
          orderId,
          orderItemId,
          returnRequestId: request?.id || request?._id,
          amount: Number(request?.amount || 0),
        });
      }
    }
    return res;
  },

  /**
   * Khách hàng lấy danh sách hàng đổi đang giao
   */
  getBuyerReplacements: async (): Promise<ApiResponse<ReturnRequestData[]>> => {
    return apiClient<ReturnRequestData[]>('/orders/buyer/replacements', { method: 'GET' });
  },

  /**
   * Khách hàng lấy danh sách tất cả yêu cầu đổi trả & hoàn tiền
   */
  getBuyerReturnRequests: async (params?: { type?: string; status?: string; orderId?: string }): Promise<ApiResponse<ReturnRequestData[]>> => {
    const query = new URLSearchParams();
    if (params?.type) query.append('type', params.type);
    if (params?.status) query.append('status', params.status);
    if (params?.orderId) query.append('orderId', params.orderId);
    const qs = query.toString();
    return apiClient<ReturnRequestData[]>(`/orders/buyer/returns${qs ? `?${qs}` : ''}`, { method: 'GET' });
  },

  /**
   * Seller lấy danh sách yêu cầu đổi trả
   */
  getSellerReturnRequests: async (params?: { status?: string; search?: string }): Promise<ApiResponse<ReturnRequestData[]>> => {
    const query = new URLSearchParams();
    if (params?.status) query.append('status', params.status);
    if (params?.search) query.append('search', params.search);
    const qs = query.toString();
    return apiClient<ReturnRequestData[]>(`/orders/seller/returns${qs ? `?${qs}` : ''}`, { method: 'GET' });
  },

  /**
   * Seller lấy chi tiết yêu cầu đổi trả
   */
  getSellerReturnRequestDetail: async (id: string): Promise<ApiResponse<ReturnRequestData>> => {
    return apiClient<ReturnRequestData>(`/orders/seller/returns/${id}`, { method: 'GET' });
  },

  /**
   * Seller xác nhận yêu cầu đổi trả (đồng ý)
   */
  sellerAcceptReturnRequest: async (id: string): Promise<ApiResponse<ReturnRequestData>> => {
    const res = await apiClient<ReturnRequestData>(`/orders/seller/returns/${id}/accept`, { method: 'POST' });
    if (res.success) {
      realtimeSyncBus.publish(
        'RETURN_SELLER_ACCEPTED',
        {
          returnRequestId: id,
          orderCode: (res.data as any)?.orderCode,
          status: 'SELLER_ACCEPTED',
        },
        { roles: ['SHIPPER', 'BUYER', 'ALL'] }
      );
    }
    return res;
  },

  /**
   * Seller điều phối / nhắn bưu tá đến nhà khách lấy sách hoàn
   */
  sellerDispatchShipper: async (id: string, note?: string): Promise<ApiResponse<ReturnRequestData>> => {
    const res = await apiClient<ReturnRequestData>(`/orders/seller/returns/${id}/dispatch-shipper`, {
      method: 'POST',
      body: JSON.stringify({ note }),
    });
    if (res.success) {
      realtimeSyncBus.publish(
        'RETURN_SELLER_ACCEPTED',
        {
          returnRequestId: id,
          orderCode: (res.data as any)?.orderCode,
          status: 'SELLER_ACCEPTED',
          note,
        },
        { roles: ['SHIPPER', 'BUYER', 'ALL'] }
      );
      realtimeSyncBus.publish(
        'SHIPPER_AVAILABLE_ORDER_BROADCAST',
        {
          orderId: id,
          orderType: 'RETURN',
          note,
        },
        { roles: ['SHIPPER'] }
      );
    }
    return res;
  },

  /**
   * Seller 1-click xác nhận đã nhận hàng hoàn về kho
   */
  sellerConfirmReturnReceipt: async (id: string): Promise<ApiResponse<ReturnRequestData>> => {
    const res = await apiClient<ReturnRequestData>(`/orders/seller/returns/${id}/confirm-receipt`, { method: 'POST' });
    if (res.success) {
      realtimeSyncBus.publish('RETURN_RESOLVED', {
        returnRequestId: id,
        status: (res.data as any)?.status || 'RESOLVED',
      });
    }
    return res;
  },

  /**
   * Seller yêu cầu phản biện
   */
  sellerDisputeReturnRequest: async (
    id: string,
    payload: {
      reason: string;
      evidenceImages?: string[];
      evidenceVideos?: string[];
      evidenceDocuments?: string[];
      evidencePdfs?: string[];
    }
  ): Promise<ApiResponse<ReturnRequestData>> => {
    const res = await apiClient<ReturnRequestData>(`/orders/seller/returns/${id}/dispute`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (res.success) {
      realtimeSyncBus.publish(
        'RETURN_SELLER_DISPUTED',
        {
          disputeId: id,
          returnRequestId: id,
          reason: payload.reason,
          status: 'SELLER_DISPUTED',
        },
        { roles: ['ADMIN', 'ADMIN_CON', 'ALL'] }
      );
    }
    return res;
  },

  /**
   * Seller nhập mã vận đơn gửi hàng đổi cho khách
   */
  sellerShipReplacement: async (
    id: string,
    payload: {
      carrier: string;
      trackingCode: string;
    }
  ): Promise<ApiResponse<ReturnRequestData>> => {
    const res = await apiClient<ReturnRequestData>(`/orders/seller/returns/${id}/ship-replacement`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (res.success) {
      realtimeSyncBus.publish('RETURN_REPLACEMENT_SHIPPED', {
        returnRequestId: id,
        carrier: payload.carrier,
        trackingCode: payload.trackingCode,
        status: 'REPLACED',
      });
    }
    return res;
  },

  /**
   * Seller lấy danh sách đơn đổi hàng
   */
  getSellerReplacements: async (): Promise<ApiResponse<ReturnRequestData[]>> => {
    return apiClient<ReturnRequestData[]>('/orders/seller/replacements', { method: 'GET' });
  },

  /**
   * Shipper lấy danh sách đơn hàng thực tế từ CSDL
   */
  getShipperOrders: async (): Promise<ApiResponse<any[]>> => {
    return apiClient<any[]>('/orders/shipper/orders', { method: 'GET' });
  },

  /**
   * Shipper nhận đơn hàng (Atomic Claim)
   */
  shipperClaim: async (id: string): Promise<ApiResponse<any>> => {
    return apiClient(`/orders/shipper/orders/${id}/claim`, {
      method: 'PATCH',
    });
  },

  /**
   * Shipper xác nhận đã lấy hàng từ kho/shop
   */
  shipperPickup: async (
    id: string,
    payload?: { carrier?: string; trackingCode?: string; evidenceImages?: string[]; pickupImageUrl?: string; note?: string }
  ): Promise<ApiResponse<any>> => {
    return apiClient(`/orders/shipper/orders/${id}/pickup`, {
      method: 'PATCH',
      body: JSON.stringify(payload || {}),
    });
  },

  /**
   * Shipper xác nhận giao hàng thành công
   */
  shipperDeliver: async (
    id: string,
    payload?: { note?: string; podImageUrl?: string; evidenceImageUrl?: string }
  ): Promise<ApiResponse<any>> => {
    return apiClient(`/orders/shipper/orders/${id}/deliver`, {
      method: 'PATCH',
      body: JSON.stringify(payload || {}),
    });
  },

  /**
   * Shipper báo giao thất bại
   */
  shipperFail: async (
    id: string,
    payload: { reason: string }
  ): Promise<ApiResponse<any>> => {
    return apiClient(`/orders/shipper/orders/${id}/fail`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  /**
   * Admin lấy danh sách đội ngũ bưu tá và số liệu thực tế từ DB
   */
  getAdminShippers: async (): Promise<ApiResponse<any[]>> => {
    return apiClient<any[]>('/orders/shipper/admin/shippers', { method: 'GET' });
  },

  /**
   * Shipper nộp tiền COD về quỹ sàn
   */
  remitShipperCod: async (payload: { amount: number; method?: string; txCode?: string; orderIds?: string[] }): Promise<ApiResponse<any>> => {
    return apiClient<any>('/orders/shipper/remit-cod', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /**
   * Lấy lịch sử nộp tiền COD
   */
  getShipperRemittances: async (): Promise<ApiResponse<any[]>> => {
    return apiClient<any[]>('/orders/shipper/remittances', { method: 'GET' });
  },

  /**
   * Lấy thông tin hồ sơ bưu tá hiện tại
   */
  getDeliveryStaffProfile: async (): Promise<ApiResponse<any>> => {
    return apiClient<any>('/delivery-staff/me', { method: 'GET' });
  },

  /**
   * Cập nhật trạng thái trực ca Online/Offline của bưu tá
   */
  updateDeliveryStaffStatus: async (status: 'ACTIVE' | 'INACTIVE' | 'ON_LEAVE'): Promise<ApiResponse<any>> => {
    return apiClient<any>('/delivery-staff/me/status', {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
  },

  /**
   * Cập nhật thông tin hồ sơ bưu tá
   */
  updateShipperProfile: async (data: Partial<any>): Promise<ApiResponse<any>> => {
    return apiClient<any>('/orders/shipper/profile', {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  },

  /**
   * Lấy thông tin hồ sơ bưu tá từ cổng vận chuyển
   */
  getShipperProfile: async (): Promise<ApiResponse<any>> => {
    return apiClient<any>('/orders/shipper/profile', { method: 'GET' });
  },
};

export interface ReturnRequestData {
  id: string;
  orderId: string;
  orderItemId: string;
  sellerOrderId?: string | null;
  userId: string;
  storeId: string;
  type: 'REFUND' | 'REPLACEMENT';
  format?: 'PHYSICAL' | 'DIGITAL' | 'BOTH' | string;
  originalFormat?: 'PHYSICAL' | 'DIGITAL' | 'BOTH' | string;
  returnScope?: 'PHYSICAL' | 'DIGITAL' | 'BOTH' | string;
  returnGroupId?: string | null;
  componentRequests?: ReturnRequestData[];
  requiresShipping?: boolean;
  reason: 'NOT_AS_DESCRIBED' | 'DAMAGED_TORN' | 'OTHER';
  reasonDetail?: string | null;
  evidenceImages: string[];
  evidenceVideos: string[];
  evidenceDocuments?: string[];
  sellerEvidenceImages?: string[];
  sellerEvidenceVideos?: string[];
  sellerEvidenceDocuments?: string[];
  sellerDisputeReason?: string | null;
  status:
  | 'WAITING_FORWARD'
  | 'PENDING_REVIEW'
  | 'FORWARDED_TO_SELLER'
  | 'SELLER_ACCEPTED'
  | 'SELLER_DISPUTED'
  | 'ARBITRATED_BUYER_WINS'
  | 'ARBITRATED_SELLER_WINS'
  | 'REFUNDED'
  | 'REPLACED'
  | 'REJECTED'
  | 'COMPLETED';
  replacementStatus?: string | null;
  returnCarrier?: string | null;
  returnTrackingCode?: string | null;
  returnShipmentStatus?: string | null;
  returnPickedUpAt?: string | null;
  returnDeliveredToStoreAt?: string | null;
  sellerReceivedAt?: string | null;
  sellerReceivedBy?: string | null;
  bankAccount?: {
    bankName?: string;
    accountNumber?: string;
    accountHolderName?: string;
  } | null;
  amount?: number;
  quantity?: number;
  bookTitle?: string;
  bookCoverUrl?: string;
  storeName?: string;
  customerName?: string;
  customerPhone?: string;
  arbitrationRuling?: string | null;
  arbitrationNotes?: string | null;
  arbitratedBy?: string | null;
  forwardedToSellerAt?: string | null;
  sellerRespondedAt?: string | null;
  replacementTrackingCode?: string | null;
  replacementCarrier?: string | null;
  replacementShippedAt?: string | null;
  replacementDeliveredAt?: string | null;
  adminRuling?: string | null;
  adminRulingReason?: string | null;
  arbitratedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  orderItem?: {
    id: string;
    title: string;
    price: number;
    quantity: number;
    coverUrl?: string;
    format?: string;
  };
  order?: {
    code: string;
    createdAt: string;
    shippingAddress?: any;
  };
  store?: {
    id: string;
    name: string;
  };
  user?: {
    id: string;
    name?: string;
    fullName?: string;
    email?: string;
    phone?: string;
  };
}

export interface EscrowStatusData {
  orderId: string;
  orderCode: string;
  sellerOrderId: string | null;
  status: 'ESCROW_HOLDING' | 'ESCROW_FROZEN' | 'ESCROW_UNFROZEN' | 'ESCROW_RELEASED' | 'ESCROW_REFUNDED';
  isFrozen: boolean;
  canRelease: boolean;
  blockReason?: string;
  financials: {
    totalAmount: number;
    platformFee: number;
    sellerNet: number;
    frozenAmount?: number;
    sellerPortion?: number;
  };
  holdingPeriod: {
    totalHoldingSeconds: number;
    deliveredAt: string | null;
    isDelivered: boolean;
    isExpired: boolean;
  };
  disputeContext: {
    disputeId?: string;
    disputeType?: string;
    frozenAt?: string;
    ruling?: string;
    resolvedAt?: string;
    routing?: string;
  } | null;
}



