export interface UpdateRequestNotification {
  id: string;
  status?: string;
  createdAt: string;
  updatedAt?: string;
  reviewedAt?: string;
  rejectionReason?: string;
  adminNote?: string;
  requestedData?: {
    name?: string;
    internationalName?: string;
    shortName?: string;
    taxCode?: string;
    businessType?: string;
    registrationNumber?: string;
    registrationDate?: string;
    registrationAuthority?: string;
    representativeName?: string;
    representativeTitle?: string;
    representativeIdNumber?: string;
    phone?: string;
    email?: string;
    website?: string;
    headquarters?: string[];
    address?: string;
    storeName?: string;
    storeDescription?: string;
  };
}

export interface BusinessAuditLogEntry {
  id: string;
  actorId?: string;
  actorRole?: string;
  action: string;
  resource: string;
  resourceId?: string;
  beforeState?: Record<string, any> | null;
  afterState?: Record<string, any> | null;
  changedFields?: string[];
  metadata?: Record<string, any> | null;
  createdAt: string;
}

export const REQUEST_FIELD_LABELS: Record<string, string> = {
  name: 'Tên pháp nhân / Công ty',
  internationalName: 'Tên giao dịch quốc tế',
  shortName: 'Tên viết tắt',
  taxCode: 'Mã số thuế / MST',
  businessType: 'Mô hình tổ chức',
  registrationNumber: 'Số giấy phép ĐKKD',
  registrationDate: 'Ngày cấp ĐKKD',
  registrationAuthority: 'Nơi cấp ĐKKD',
  representativeName: 'Người đại diện pháp luật',
  representativeTitle: 'Chức danh đại diện',
  representativeIdNumber: 'Số CCCD / Hộ chiếu',
  phone: 'Hotline CSKH / Vận hành',
  email: 'Email nhận thông báo',
  website: 'Website chính thức',
  headquarters: 'Danh sách trụ sở & chi nhánh',
  address: 'Địa chỉ trụ sở',
  storeName: 'Tên gian hàng hiển thị',
  storeDescription: 'Mô tả gian hàng',
  status: 'Trạng thái',
};

export function formatBusinessTypeLabel(type?: string): string {
  switch (type) {
    case 'CORPORATION':
      return 'Công ty Cổ phần';
    case 'INDIVIDUAL':
      return 'Hộ kinh doanh cá thể';
    case 'PARTNERSHIP':
      return 'Công ty Hợp danh';
    case 'LIMITED_LIABILITY':
    case 'LLC':
      return 'Công ty TNHH';
    default:
      return type || 'Doanh nghiệp';
  }
}

export function getRequestStatusBadge(status?: string): {
  label: string;
  className: string;
  dotColor: string;
} {
  const upper = (status || '').toUpperCase();
  if (upper === 'APPROVED') {
    return {
      label: 'Đã phê duyệt',
      className: 'bg-emerald-50 text-emerald-700',
      dotColor: 'bg-emerald-500',
    };
  }
  if (upper === 'REJECTED') {
    return {
      label: 'Từ chối cập nhật',
      className: 'bg-rose-50 text-rose-700',
      dotColor: 'bg-rose-500',
    };
  }
  return {
    label: 'Đang chờ thẩm định',
    className: 'bg-amber-50 text-amber-700',
    dotColor: 'bg-amber-500',
  };
}

export function getRequestedFieldLabels(req: UpdateRequestNotification): string[] {
  const data = req.requestedData;
  if (!data || typeof data !== 'object') return [];
  return Object.entries(data)
    .filter(([, value]) => {
      if (Array.isArray(value)) return value.length > 0;
      return value !== undefined && value !== null && String(value).trim() !== '';
    })
    .map(([key]) => REQUEST_FIELD_LABELS[key] || key);
}

export function describeBusinessAuditLog(log: BusinessAuditLogEntry): {
  title: string;
  badgeText: string;
  badgeClass: string;
  dotColor: string;
  icon: string;
  summary: string;
} {
  const key = `${log.resource}:${log.action}`;
  const table: Record<
    string,
    { title: string; badgeText: string; badgeClass: string; dotColor: string; icon: string }
  > = {
    'Business:CREATE': {
      title: 'Đăng ký hồ sơ doanh nghiệp & gian hàng',
      badgeText: 'Đăng ký hồ sơ',
      badgeClass: 'bg-sky-50 text-sky-700',
      dotColor: 'bg-sky-500',
      icon: 'domain_add',
    },
    'Business:APPROVE': {
      title: 'Ban quản trị sàn phê duyệt hồ sơ doanh nghiệp',
      badgeText: 'Đã phê duyệt',
      badgeClass: 'bg-emerald-50 text-emerald-700',
      dotColor: 'bg-emerald-500',
      icon: 'verified',
    },
    'Business:REJECT': {
      title: 'Hồ sơ doanh nghiệp bị từ chối',
      badgeText: 'Từ chối hồ sơ',
      badgeClass: 'bg-rose-50 text-rose-700',
      dotColor: 'bg-rose-500',
      icon: 'cancel',
    },
    'Business:SUSPEND': {
      title: 'Hồ sơ doanh nghiệp bị tạm ngưng hoạt động',
      badgeText: 'Tạm ngưng',
      badgeClass: 'bg-rose-50 text-rose-700',
      dotColor: 'bg-rose-500',
      icon: 'block',
    },
    'Business:UPDATE': {
      title: 'Cập nhật thông tin hồ sơ doanh nghiệp',
      badgeText: 'Cập nhật hồ sơ',
      badgeClass: 'bg-amber-50 text-amber-700',
      dotColor: 'bg-amber-500',
      icon: 'edit_note',
    },
    'BusinessUpdateOtp:UPDATE_REQUEST_OTP_SENT': {
      title: 'Gửi mã OTP 6 số xác thực qua Email',
      badgeText: 'Gửi mã OTP',
      badgeClass: 'bg-teal-50 text-teal-700',
      dotColor: 'bg-teal-500',
      icon: 'mark_email_read',
    },
    'BusinessUpdateOtp:UPDATE_REQUEST_OTP_USED': {
      title: 'Xác thực mã OTP 6 số hợp lệ',
      badgeText: 'Xác thực OTP',
      badgeClass: 'bg-emerald-50 text-emerald-700',
      dotColor: 'bg-emerald-500',
      icon: 'password',
    },
    'BusinessUpdateRequest:CREATE': {
      title: 'Gửi yêu cầu cập nhật hồ sơ doanh nghiệp',
      badgeText: 'Gửi yêu cầu',
      badgeClass: 'bg-amber-50 text-amber-700',
      dotColor: 'bg-amber-500',
      icon: 'send',
    },
    'BusinessUpdateRequest:APPROVE': {
      title: 'Admin sàn phê duyệt yêu cầu cập nhật hồ sơ',
      badgeText: 'Duyệt cập nhật',
      badgeClass: 'bg-emerald-50 text-emerald-700',
      dotColor: 'bg-emerald-500',
      icon: 'task_alt',
    },
    'BusinessUpdateRequest:REJECT': {
      title: 'Admin sàn từ chối yêu cầu cập nhật hồ sơ',
      badgeText: 'Từ chối cập nhật',
      badgeClass: 'bg-rose-50 text-rose-700',
      dotColor: 'bg-rose-500',
      icon: 'gpp_bad',
    },
  };

  const preset = table[key] || {
    title: 'Ghi nhận thay đổi thông tin hồ sơ',
    badgeText: 'Cập nhật hệ thống',
    badgeClass: 'bg-slate-100 text-slate-700',
    dotColor: 'bg-slate-400',
    icon: 'history',
  };

  const summary =
    log.metadata?.summary ||
    (log.metadata?.reason ? `Lý do: ${log.metadata.reason}` : '') ||
    (log.afterState?.rejectionReason ? `Lý do: ${log.afterState.rejectionReason}` : '') ||
    (log.metadata?.email ? `Email xác thực: ${log.metadata.email}` : '') ||
    (log.afterState?.name ? `Đơn vị: ${log.afterState.name}` : 'Ghi nhận kiểm toán hệ thống tự động');

  return { ...preset, summary };
}
