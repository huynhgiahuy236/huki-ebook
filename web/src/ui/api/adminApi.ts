import { apiClient } from './apiClient';
import type { ApiResponse } from './types';
import type { BusinessData, StoreData } from './businessApi';
import type { BookData } from './catalogApi';
import { realtimeSyncBus } from '../services/realtimeSyncBus';

export interface AdminServiceCheck {
  service: string;
  status: 'ok' | 'unhealthy' | 'unavailable';
  statusCode?: number;
}

export interface AdminHealthResponse {
  status: 'ok' | 'unhealthy' | 'unavailable';
  services: AdminServiceCheck[];
}

export interface AdminStatsData {
  pendingBusinesses: number;
  approvedBusinesses: number;
  totalBusinesses: number;
  pendingStores: number;
  approvedStores: number;
  totalStores: number;
  totalBooks: number;
  activeBooks: number;
  suspendedBooks: number;
  healthStatus: 'ok' | 'degraded' | 'down';
}

export interface AdminEscrowFinanceStats {
  actualEscrowHolding: number;
  actualEscrowCount: number;
  codPendingRemittance: number;
  codPendingCount: number;
  totalReleased: number;
  releasedCount: number;
  totalFrozen: number;
  frozenCount: number;
  totalRefunded: number;
  refundedCount: number;
  totalCount: number;
}

export interface AdminEscrowOverview {
  items: any[];
  stats: AdminEscrowFinanceStats;
}

export interface AdminBusinessFilter {
  status?: 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'SUSPENDED';
  search?: string;
  page?: number;
  limit?: number;
}

export interface AdminStoreFilter {
  status?: 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'SUSPENDED' | 'CLOSED';
  search?: string;
  page?: number;
  limit?: number;
}

export interface AdminBookFilter {
  status?: string;
  search?: string;
  categoryId?: string;
  businessId?: string;
  page?: number;
  limit?: number;
}

export interface AdminDisputeFilter {
  status?: string;
  type?: string;
  search?: string;
  page?: number;
  limit?: number;
}

export interface AdminAuditLogItem {
  id: string;
  actorId?: string;
  actorEmail?: string;
  actorRole?: string;
  action: string;
  resource: string;
  resourceId?: string;
  before?: any;
  after?: any;
  diff?: any;
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
  createdAt: string;
}

export interface AdminWalletTransactionItem {
  id: string;
  walletId: string;
  storeId?: string;
  amount: number;
  type: string;
  referenceType?: string;
  referenceId?: string;
  availableBefore?: number;
  availableAfter?: number;
  pendingBefore?: number;
  pendingAfter?: number;
  frozenBefore?: number;
  frozenAfter?: number;
  description?: string;
  createdAt: string;
}

export type ArbitrationRuling =
  | 'BUYER_WINS'
  | 'SELLER_WINS'
  | 'PARTIAL_SETTLEMENT'
  | 'CARRIER_AT_FAULT'
  | 'REQUEST_MORE_INFO';

export interface DisputeItem {
  id: string;
  orderId: string;
  orderCode: string;
  userId: string;
  grandTotal: number;
  paymentMethod?: string;
  paymentStatus?: string;
  sellerOrderId?: string | null;
  type: string;
  description: string;
  resolution: string;
  evidence: string[];
  status: string;
  createdAt: string;
  updatedAt: string;
  ruling?: string | null;
  rulingNotes?: string | null;
  refundPercentage?: number | null;
  resolvedAt?: string | null;
  resolvedBy?: string | null;
  adminEmail?: string | null;
  isReturnRequest?: boolean;
  bookTitle?: string;
  format?: 'PHYSICAL' | 'DIGITAL' | 'BOTH' | string;
  returnScope?: string;
  storeName?: string;
  customerName?: string;
  customerEvidence?: { images?: string[]; videos?: string[]; reason?: string; reasonDetail?: string; type?: string };
  sellerEvidence?: { images?: string[]; videos?: string[]; note?: string };
}

export interface DisputeDetailData {
  disputeId: string;
  orderId: string;
  orderCode: string;
  buyerId?: string;
  customerName?: string;
  storeId?: string;
  storeName?: string;
  bookTitle?: string;
  bookCoverUrl?: string;
  format?: 'PHYSICAL' | 'DIGITAL' | 'BOTH' | string;
  returnScope?: string;
  isReturnRequest?: boolean;
  customerEvidence?: { images?: string[]; videos?: string[]; reason?: string; reasonDetail?: string; type?: string };
  sellerEvidence?: { images?: string[]; videos?: string[]; note?: string };
  orderGrandTotal: number;
  orderPaymentMethod?: string;
  orderPaymentStatus?: string;
  orderStatus?: string;
  shippingAddress?: any;
  sellerOrderId?: string | null;
  targetSellerOrder?: {
    id: string;
    code: string;
    storeId: string;
    ownerUserId: string;
    grandTotal: number;
    status: string;
    carrier?: string;
    trackingCode?: string;
    items: Array<{
      id: string;
      bookId: string;
      bookTitle: string;
      bookCoverUrl?: string;
      quantity: number;
      unitPrice: number;
      subtotal: number;
      format: string;
    }>;
  } | null;
  type: string;
  description: string;
  resolution: string;
  evidence: string[];
  currentStatus: string;
  isFinalized: boolean;
  ruling?: string | null;
  rulingNotes?: string | null;
  refundPercentage?: number | null;
  resolvedAt?: string | null;
  resolvedBy?: string | null;
  adminEmail?: string | null;
  timeline: Array<{
    id: string;
    fromStatus?: string;
    toStatus: string;
    title: string;
    description?: string;
    actorType: string;
    actorId?: string;
    metadata?: any;
    createdAt: string;
  }>;
}

export interface ArbitrateDisputePayload {
  ruling: ArbitrationRuling;
  notes: string;
  refundPercentage?: number;
  targetSellerOrderId?: string;
}

export const adminApi = {
  /**
   * Lấy danh sách tranh chấp / khiếu nại (Task 64 / POL-12)
   */
  async getDisputes(params: AdminDisputeFilter = {}): Promise<ApiResponse<{ data: DisputeItem[]; total: number }>> {
    const query = new URLSearchParams();
    if (params.status) query.append('status', params.status);
    if (params.type) query.append('type', params.type);
    if (params.search) query.append('search', params.search);
    if (params.page) query.append('page', String(params.page));
    if (params.limit) query.append('limit', String(params.limit));

    const qs = query.toString();
    return apiClient<{ data: DisputeItem[]; total: number }>(`/orders/admin/disputes${qs ? `?${qs}` : ''}`, {
      method: 'GET',
    });
  },

  /**
   * Lấy chi tiết hồ sơ tranh chấp và bằng chứng (Task 64 / POL-12)
   */
  async getDisputeDetail(disputeId: string): Promise<ApiResponse<DisputeDetailData>> {
    return apiClient<DisputeDetailData>(`/orders/admin/disputes/${disputeId}`, {
      method: 'GET',
    });
  },

  /**
   * Ban hành phán quyết trọng tài Platform Admin (Task 64 / POL-12)
   */
  async arbitrateDispute(disputeId: string, payload: ArbitrateDisputePayload): Promise<ApiResponse<any>> {
    const res = await apiClient<any>(`/orders/admin/disputes/${disputeId}/arbitrate`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (res.success) {
      realtimeSyncBus.publish('DISPUTE_ARBITRATED', {
        disputeId,
        returnRequestId: disputeId,
        ruling: payload.ruling,
        notes: payload.notes,
        refundPercentage: payload.refundPercentage,
        arbitratedAt: new Date().toISOString(),
      });
      // Also unfreeze or refund escrow in realtime
      if (payload.ruling === 'BUYER_WINS') {
        realtimeSyncBus.publish('ESCROW_UPDATED', { disputeId, action: 'REFUNDED' });
      } else if (payload.ruling === 'SELLER_WINS') {
        realtimeSyncBus.publish('ESCROW_UNFROZEN', { disputeId, action: 'UNFROZEN' });
      }
    }
    return res;
  },
  /**
   * Lấy danh sách doanh nghiệp dành riêng cho Admin HUKI
   */
  async getBusinesses(params: AdminBusinessFilter = {}): Promise<ApiResponse<BusinessData[]>> {
    const query = new URLSearchParams();
    if (params.status) query.append('status', params.status);
    if (params.search) query.append('search', params.search);
    if (params.page) query.append('page', String(params.page));
    if (params.limit) query.append('limit', String(params.limit));

    const qs = query.toString();
    return apiClient<BusinessData[]>(`/businesses/admin/all${qs ? `?${qs}` : ''}`, {
      method: 'GET',
    });
  },

  /**
   * Phê duyệt hồ sơ doanh nghiệp
   */
  async approveBusiness(id: string): Promise<ApiResponse<BusinessData>> {
    return apiClient<BusinessData>(`/businesses/${id}/approve`, {
      method: 'POST',
    });
  },

  /**
   * Từ chối hồ sơ doanh nghiệp kèm lý do
   */
  async rejectBusiness(id: string, reason: string): Promise<ApiResponse<BusinessData>> {
    return apiClient<BusinessData>(`/businesses/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },

  /**
   * Tạm ngưng / Khóa tài khoản doanh nghiệp
   */
  async suspendBusiness(id: string, reason?: string): Promise<ApiResponse<BusinessData>> {
    return apiClient<BusinessData>(`/businesses/${id}/suspend`, {
      method: 'POST',
      body: reason ? JSON.stringify({ reason }) : undefined,
    });
  },

  /**
   * Kích hoạt lại doanh nghiệp đã bị tạm ngưng
   */
  async reactivateBusiness(id: string): Promise<ApiResponse<BusinessData>> {
    return apiClient<BusinessData>(`/businesses/${id}/reactivate`, {
      method: 'POST',
    });
  },

  /**
   * Lấy danh sách cửa hàng (Stores) dành riêng cho Admin HUKI
   */
  async getStores(params: AdminStoreFilter = {}): Promise<ApiResponse<StoreData[]>> {
    const query = new URLSearchParams();
    if (params.status) query.append('status', params.status);
    if (params.search) query.append('search', params.search);
    if (params.page) query.append('page', String(params.page));
    if (params.limit) query.append('limit', String(params.limit));

    const qs = query.toString();
    return apiClient<StoreData[]>(`/stores/admin/all${qs ? `?${qs}` : ''}`, {
      method: 'GET',
    });
  },

  /**
   * Phê duyệt cửa hàng
   */
  async approveStore(id: string): Promise<ApiResponse<StoreData>> {
    return apiClient<StoreData>(`/stores/${id}/approve`, {
      method: 'POST',
    });
  },

  /**
   * Từ chối cửa hàng kèm lý do
   */
  async rejectStore(id: string, reason?: string): Promise<ApiResponse<StoreData>> {
    return apiClient<StoreData>(`/stores/${id}/reject`, {
      method: 'POST',
      body: reason ? JSON.stringify({ reason }) : undefined,
    });
  },

  /**
   * Lấy danh sách sách toàn sàn dành cho Admin
   */
  async getBooks(params: AdminBookFilter = {}): Promise<ApiResponse<BookData[]>> {
    const query = new URLSearchParams();
    if (params.status) query.append('status', params.status);
    if (params.search) query.append('search', params.search);
    if (params.categoryId) query.append('categoryId', params.categoryId);
    if (params.businessId) query.append('business', params.businessId);
    if (params.page) query.append('page', String(params.page));
    if (params.limit) query.append('limit', String(params.limit || 50));

    const qs = query.toString();
    return apiClient<BookData[]>(`/books${qs ? `?${qs}` : ''}`, {
      method: 'GET',
    });
  },

  /**
   * Khóa / Đình chỉ sách vi phạm chính sách nền tảng (PLATFORM_ADMIN only)
   */
  async suspendBook(bookId: string): Promise<ApiResponse<BookData>> {
    return apiClient<BookData>(`/books/${bookId}/suspend`, {
      method: 'POST',
    });
  },

  /**
   * Mở khóa / Kích hoạt lại sách
   */
  async activateBook(bookId: string): Promise<ApiResponse<BookData>> {
    return apiClient<BookData>(`/books/${bookId}/publish`, {
      method: 'POST',
    });
  },

  /**
   * Kiểm tra trạng thái sức khỏe Gateway và 6 Microservices backend
   */
  async getServiceHealth(): Promise<ApiResponse<AdminHealthResponse>> {
    return apiClient<AdminHealthResponse>('/health/services', {
      method: 'GET',
    });
  },

  /**
   * Lấy số liệu thống kê tổng quan cho Admin Dashboard
   */
  async getAdminStats(): Promise<ApiResponse<AdminStatsData>> {
    try {
      const [businessesRes, storesRes, booksRes, healthRes] = await Promise.allSettled([
        this.getBusinesses({ limit: 100 }),
        this.getStores({ limit: 100 }),
        this.getBooks({ limit: 100 }),
        this.getServiceHealth(),
      ]);

      const businesses = businessesRes.status === 'fulfilled' && businessesRes.value.success && Array.isArray(businessesRes.value.data)
        ? businessesRes.value.data
        : [];

      const stores = storesRes.status === 'fulfilled' && storesRes.value.success && Array.isArray(storesRes.value.data)
        ? storesRes.value.data
        : [];

      const books = booksRes.status === 'fulfilled' && booksRes.value.success && Array.isArray(booksRes.value.data)
        ? booksRes.value.data
        : [];

      const health = healthRes.status === 'fulfilled' && healthRes.value.success
        ? healthRes.value.data
        : null;

      const pendingBusinesses = businesses.filter(b => b.status === 'PENDING_APPROVAL').length;
      const approvedBusinesses = businesses.filter(b => b.status === 'APPROVED').length;
      const pendingStores = stores.filter(s => s.status === 'PENDING_APPROVAL').length;
      const approvedStores = stores.filter(s => s.status === 'APPROVED').length;
      const suspendedBooks = books.filter(b => b.status === 'SUSPENDED').length;
      const activeBooks = books.filter(b => b.status === 'PUBLISHED').length;

      let healthStatus: 'ok' | 'degraded' | 'down' = 'ok';
      if (!health || health.status !== 'ok') {
        healthStatus = health?.services?.some(s => s.status === 'ok') ? 'degraded' : 'down';
      }

      return {
        success: true,
        data: {
          pendingBusinesses,
          approvedBusinesses,
          totalBusinesses: businesses.length,
          pendingStores,
          approvedStores,
          totalStores: stores.length,
          totalBooks: books.length,
          activeBooks,
          suspendedBooks,
          healthStatus,
        },
      };
    } catch (error: unknown) {
      return {
        success: false,
        error: {
          code: 'ADMIN_STATS_FAILED',
          message: error instanceof Error
            ? error.message
            : 'Không thể lấy số liệu thống kê quản trị',
        },
      };
    }
  },

  /**
   * Lấy danh sách toàn bộ người dùng từ DB dành cho Admin Sàn
   */
  async getUsers(params: { search?: string; role?: string; status?: string } = {}): Promise<ApiResponse<any[]>> {
    const query = new URLSearchParams();
    if (params.search) query.append('search', params.search);
    if (params.role) query.append('role', params.role);
    if (params.status) query.append('status', params.status);

    const qs = query.toString();
    return apiClient<any[]>(`/users/admin/all${qs ? `?${qs}` : ''}`, {
      method: 'GET',
    });
  },

  /**
   * Tạo khách hàng mới vào database
   */
  async createCustomer(dto: { fullName: string; email: string; phone: string; password?: string }): Promise<ApiResponse<any>> {
    const res = await apiClient<any>('/users/admin/customer', {
      method: 'POST',
      body: JSON.stringify(dto),
    });
    if (res.success) {
      realtimeSyncBus.publish('USER_REGISTERED', { email: dto.email, fullName: dto.fullName });
    }
    return res;
  },

  /**
   * Cập nhật thông tin người dùng trong database
   */
  async updateUser(id: string, dto: { fullName?: string; email?: string; phone?: string; role?: string; status?: string; storeName?: string }): Promise<ApiResponse<any>> {
    const res = await apiClient<any>(`/users/admin/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(dto),
    });
    if (res.success) {
      realtimeSyncBus.publish('USER_UPDATED', { userId: id, ...dto });
    }
    return res;
  },

  /**
   * Khóa hoặc mở khóa người dùng trong database
   */
  async toggleLockUser(id: string): Promise<ApiResponse<any>> {
    const res = await apiClient<any>(`/users/admin/${id}/toggle-lock`, {
      method: 'POST',
    });
    if (res.success) {
      realtimeSyncBus.publish('USER_STATUS_UPDATED', { userId: id });
    }
    return res;
  },

  /**
   * Xóa người dùng (soft-delete) trong database
   */
  async deleteUser(id: string): Promise<ApiResponse<any>> {
    return apiClient<any>(`/users/admin/${id}`, {
      method: 'DELETE',
    });
  },

  /**
   * Khôi phục mở lại chốt an toàn tài khoản người dùng đã xóa hoặc chờ xóa
   */
  async restoreUser(id: string): Promise<ApiResponse<any>> {
    const res = await apiClient<any>(`/users/admin/${id}/restore`, {
      method: 'POST',
    });
    if (res.success) {
      realtimeSyncBus.publish('USER_STATUS_UPDATED', { userId: id, action: 'RESTORE' });
    }
    return res;
  },

  /**
   * Lấy danh sách toàn bộ các món hàng trong quỹ tài khoản trung gian
   */
  async getEscrowItems(params?: { status?: string; search?: string }): Promise<ApiResponse<any[]>> {
    const query = new URLSearchParams();
    if (params?.status) query.append('status', params.status);
    if (params?.search) query.append('search', params.search);
    const qs = query.toString();
    return apiClient<any[]>(`/orders/admin/escrow/items${qs ? `?${qs}` : ''}`, {
      method: 'GET',
    });
  },

  async getEscrowOverview(): Promise<ApiResponse<AdminEscrowOverview>> {
    return apiClient<AdminEscrowOverview>('/orders/admin/escrow/overview', {
      method: 'GET',
    });
  },

  /**
   * Cập nhật trạng thái dòng tiền của từng món hàng trong quỹ tài khoản trung gian
   */
  async updateEscrowItemStatus(
    orderItemId: string,
    dto: { status: 'HOLDING' | 'FROZEN' | 'RELEASED' | 'REFUNDED'; reason?: string },
  ): Promise<ApiResponse<any>> {
    const res = await apiClient<any>(`/orders/admin/escrow/items/${orderItemId}/status`, {
      method: 'PATCH',
      body: JSON.stringify(dto),
    });
    if (res.success) {
      if (dto.status === 'RELEASED') {
        realtimeSyncBus.publish('ESCROW_RELEASED', { orderItemId, reason: dto.reason });
      } else if (dto.status === 'FROZEN') {
        realtimeSyncBus.publish('ESCROW_FROZEN', { orderItemId, reason: dto.reason });
      } else if (dto.status === 'REFUNDED') {
        realtimeSyncBus.publish('ESCROW_REFUNDED', { orderItemId, reason: dto.reason });
      }
    }
    return res;
  },

  /**
   * Admin lấy danh sách yêu cầu đổi trả
   */
  async getReturnRequests(params?: { status?: string; search?: string }): Promise<ApiResponse<any[]>> {
    const query = new URLSearchParams();
    if (params?.status) query.append('status', params.status);
    if (params?.search) query.append('search', params.search);
    const qs = query.toString();
    return apiClient<any[]>(`/orders/admin/returns${qs ? `?${qs}` : ''}`, {
      method: 'GET',
    });
  },

  /**
   * Admin gửi yêu cầu đổi trả đến cửa hàng
   */
  async forwardReturnRequestToSeller(id: string): Promise<ApiResponse<any>> {
    const res = await apiClient<any>(`/orders/admin/returns/${id}/forward`, {
      method: 'POST',
    });
    if (res.success) {
      realtimeSyncBus.publish('RETURN_FORWARDED', {
        returnRequestId: id,
        status: 'FORWARDED_TO_SELLER',
      });
    }
    return res;
  },

  /**
   * Admin ra phán quyết trọng tài cho tranh chấp đổi trả
   */
  async arbitrateReturnRequest(
    id: string,
    dto: { ruling: 'BUYER_WINS' | 'SELLER_WINS'; reason: string },
  ): Promise<ApiResponse<any>> {
    const res = await apiClient<any>(`/orders/admin/returns/${id}/arbitrate`, {
      method: 'POST',
      body: JSON.stringify(dto),
    });
    if (res.success) {
      realtimeSyncBus.publish('DISPUTE_ARBITRATED', {
        returnRequestId: id,
        disputeId: id,
        ruling: dto.ruling,
        notes: dto.reason,
        arbitratedAt: new Date().toISOString(),
      });
      if (dto.ruling === 'BUYER_WINS') {
        realtimeSyncBus.publish('ESCROW_UPDATED', { returnRequestId: id, action: 'REFUNDED' });
      } else if (dto.ruling === 'SELLER_WINS') {
        realtimeSyncBus.publish('ESCROW_UNFROZEN', { returnRequestId: id, action: 'UNFROZEN' });
      }
    }
    return res;
  },

  /**
   * Lấy lịch sử kiểm toán quản trị doanh nghiệp (Platform Admin)
   */
  async getBusinessAuditLogs(
    businessId: string,
    params: { page?: number; limit?: number; action?: string } = {},
  ): Promise<ApiResponse<{ items: any[]; total: number; page: number; limit: number }>> {
    const query = new URLSearchParams();
    if (params.page) query.append('page', String(params.page));
    if (params.limit) query.append('limit', String(params.limit));
    if (params.action) query.append('action', params.action);
    const qs = query.toString();
    return apiClient<{ items: any[]; total: number; page: number; limit: number }>(
      `/businesses/admin/${businessId}/audit-logs${qs ? `?${qs}` : ''}`,
      { method: 'GET' },
    );
  },

  /**
   * Lấy lịch sử kiểm toán quản trị tài khoản người dùng (Platform Admin)
   */
  async getUserAuditLogs(
    userId: string,
    params: { page?: number; limit?: number; action?: string } = {},
  ): Promise<ApiResponse<{ items: any[]; total: number; page: number; limit: number }>> {
    const query = new URLSearchParams();
    if (params.page) query.append('page', String(params.page));
    if (params.limit) query.append('limit', String(params.limit));
    if (params.action) query.append('action', params.action);
    const qs = query.toString();
    return apiClient<{ items: any[]; total: number; page: number; limit: number }>(
      `/users/admin/${userId}/audit-logs${qs ? `?${qs}` : ''}`,
      { method: 'GET' },
    );
  },

  /**
   * Lấy danh sách biến động số dư / giao dịch ví toàn sàn (Platform Admin)
   */
  async getAdminWalletTransactions(
    params: {
      page?: number;
      limit?: number;
      storeId?: string;
      type?: string;
      dateFrom?: string;
      dateTo?: string;
    } = {},
  ): Promise<ApiResponse<{ items: any[]; total: number; page: number; limit: number }>> {
    const query = new URLSearchParams();
    if (params.page) query.append('page', String(params.page));
    if (params.limit) query.append('limit', String(params.limit));
    if (params.storeId) query.append('storeId', params.storeId);
    if (params.type) query.append('type', params.type);
    if (params.dateFrom) query.append('dateFrom', params.dateFrom);
    if (params.dateTo) query.append('dateTo', params.dateTo);
    const qs = query.toString();
    return apiClient<{ items: any[]; total: number; page: number; limit: number }>(
      `/wallet/admin/transactions${qs ? `?${qs}` : ''}`,
      { method: 'GET' },
    );
  },

  /**
   * Lấy danh sách bút toán kế toán kép chuẩn (Double-entry ledger transactions) từ PostgreSQL
   */
  async getLedgerTransactions(
    params: {
      page?: number;
      limit?: number;
      storeId?: string;
      referenceType?: string;
      search?: string;
    } = {},
  ): Promise<ApiResponse<{ items: any[]; total: number; page: number; limit: number; totalPages: number }>> {
    const query = new URLSearchParams();
    if (params.page) query.append('page', String(params.page));
    if (params.limit) query.append('limit', String(params.limit));
    if (params.storeId) query.append('storeId', params.storeId);
    if (params.referenceType) query.append('referenceType', params.referenceType);
    if (params.search) query.append('search', params.search);
    const qs = query.toString();
    return apiClient<{ items: any[]; total: number; page: number; limit: number; totalPages: number }>(
      `/ledger/transactions${qs ? `?${qs}` : ''}`,
      { method: 'GET' },
    );
  },

  /**
   * Lấy số dư tài khoản tổng hợp kế toán kép (Escrow Holding, Seller Pending, Revenue...)
   */
  async getLedgerSummaries(storeId?: string): Promise<ApiResponse<any[]>> {
    const qs = storeId ? `?storeId=${storeId}` : '';
    return apiClient<any[]>(`/ledger/summaries${qs}`, { method: 'GET' });
  },
};



