"use client";
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import Link from 'next/link';
import { adminApi } from '../../api/adminApi';
import { businessApi } from '../../api/businessApi';
import { useToast } from '../../context/ToastContext';
import { matchesNormalizedSearch } from '@/ui/utils/searchNormalize';
import {
  taxRegistryService,
  COMPLIANCE_33_FIELDS,
  COMPLIANCE_FIELD_MAP,
  SingleFieldAuditReview,
  BusinessFieldAuditMap,
} from '../../services/taxRegistryService';
import { realtimeSyncBus } from '../../services/realtimeSyncBus';
import { useSmartFormCollapse } from '../../utils/formHooks';
import { AdminStatusBadge, AdminFilterTabs, AdminPagination, AdminTableContainer, AdminActionButton } from './AdminUI';
import GroupedDataTable, { Column } from '../common/GroupedDataTable';
import AuditHistoryTimeline, { AuditLogItem } from '../common/AuditHistoryTimeline';
import { useDebounce } from '../../utils/useDebounce';
import { featureFlagsService, SellerFeature } from '../../services/featureFlagsService';
import CustomModal from '../common/CustomModal';
import {
  DataTableFilterBar,
  DateFilterValue,
  matchesDateFilter,
  BulkActionGroup,
} from '../common';

const STATUS_TABS = [
  { key: 'ALL', label: 'Tất Cả' },
  { key: 'PENDING_APPROVAL', label: 'Chờ Xét Duyệt' },
  { key: 'APPROVED', label: 'Đã Phê Duyệt' },
  { key: 'SUSPENDED', label: 'Tạm Ngưng / Khóa' },
  { key: 'REJECTED', label: 'Đã Từ Chối' },
];

const STATUS_CONFIG = {
  PENDING_APPROVAL: {
    label: 'Chờ xét duyệt',
    badge: 'bg-amber-100 text-amber-800 border-amber-300',
    icon: 'hourglass_top',
  },
  APPROVED: {
    label: 'Đã phê duyệt',
    badge: 'bg-emerald-100 text-emerald-800 border-emerald-300',
    icon: 'check_circle',
  },
  REJECTED: {
    label: 'Đã từ chối',
    badge: 'bg-rose-100 text-rose-800 border-rose-300',
    icon: 'cancel',
  },
  SUSPENDED: {
    label: 'Tạm ngưng',
    badge: 'bg-gray-100 text-gray-800 border-gray-300',
    icon: 'block',
  },
};

/**
 * Tạo profile 33 trường đầy đủ từ thông tin doanh nghiệp cơ bản (hoặc lấy từ Local Storage nếu đã lưu)
 */
function buildFullEnterpriseProfile(biz: any) {
  if (!biz) return null;

  // Kiểm tra nếu có dữ liệu lưu trữ chi tiết lúc đăng ký
  const storageKey = `huki_enterprise_profile_${biz.taxCode || biz.id}`;
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved) {
      return JSON.parse(saved);
    }
  } catch {
    // fallback
  }

  const lp = (biz.legalProfile && typeof biz.legalProfile === 'object') ? biz.legalProfile : {};
  const tax = biz.taxCode || lp.tax_code || '';
  const name = biz.name || lp.company_name || '';

  return {
    id: biz.id,
    status: biz.status,
    createdAt: biz.createdAt,

    // FORM 1: DOANH NGHIỆP & PHÁP LÝ
    tax_code: tax,
    company_name: name,
    international_name: lp.international_name || biz.internationalName || '',
    short_name: lp.short_name || biz.shortName || '',
    business_license_number: lp.business_license_number || tax,
    issue_date: lp.issue_date || '',
    issue_place: lp.issue_place || '',
    business_type: biz.businessType || lp.business_type || '',
    registered_address: biz.address || lp.registered_address || '',
    email: biz.email || lp.email || '',
    phone: biz.phone || lp.phone || '',
    website: lp.website || biz.website || '',

    // FORM 2: NGƯỜI ĐẠI DIỆN PHÁP LUẬT
    rep_full_name: lp.rep_full_name || '',
    rep_position: lp.rep_position || '',
    rep_id_card_number: lp.rep_id_card_number || '',
    rep_id_card_issue_date: lp.rep_id_card_issue_date || '',
    rep_id_card_issue_place: lp.rep_id_card_issue_place || '',
    rep_phone: lp.rep_phone || '',
    rep_email: lp.rep_email || '',
    rep_permanent_address: lp.rep_permanent_address || '',

    // KHO & TÀI KHOẢN NGÂN HÀNG
    warehouse_address: lp.warehouse_address || '',
    warehouse_contact_name: lp.warehouse_contact_name || '',
    warehouse_contact_phone: lp.warehouse_contact_phone || '',
    bank_name: biz.bankName || '',
    bank_branch: biz.bankBranch || '',
    bank_account_number: biz.bankAccountNumber || '',
    bank_account_holder_name: biz.bankAccountHolderName || biz.name || '',

    // FORM 4: HỒ SƠ NĂNG LỰC & XUẤT BẢN
    partner_type: lp.partner_type || '',
    publishing_license_number: lp.publishing_license_number || '',
    license_issue_date: lp.license_issue_date || '',
    estimated_book_count: lp.estimated_book_count ?? 0,
    main_genres: Array.isArray(lp.main_genres) ? lp.main_genres : [],

    // FORM 5: TÀI LIỆU MINH CHỨNG & CAM KẾT (Chỉ dùng URL thật từ DB)
    document_business_license: lp.document_business_license || '',
    document_id_front: lp.document_id_front || '',
    document_id_back: lp.document_id_back || '',
    document_publishing_permit: lp.document_publishing_permit || '',
    terms_accepted: Boolean(lp.terms_accepted),
    copyright_commitment: Boolean(lp.copyright_commitment),
  };
}

export function AdminBusinessesView() {
  const { showToast } = useToast();
  const [businesses, setBusinesses] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearch = useDebounce(searchQuery, 250);
  const [actionLoadingId, setActionLoadingId] = useState<any>(null);

  // Selection & Bulk Actions State
  const [selectedRowKeys, setSelectedRowKeys] = useState<string[]>([]);
  const [dateFilter, setDateFilter] = useState<DateFilterValue>({ mode: 'ALL_TIME' });
  const [bulkLoading, setBulkLoading] = useState(false);
  const [allFeatures, setAllFeatures] = useState<SellerFeature[]>([]);

  // Feature Flag Modal for single business
  const [featureModalBiz, setFeatureModalBiz] = useState<any>(null);

  // Bulk Feature Flag Modal
  const [bulkFeatureModalOpen, setBulkFeatureModalOpen] = useState(false);
  const [bulkFeatureIds, setBulkFeatureIds] = useState<string[]>([]);
  const [bulkFeatureAction, setBulkFeatureAction] = useState<'BLOCK' | 'UNBLOCK'>('BLOCK');

  // Suspend Modal
  const [suspendModalBiz, setSuspendModalBiz] = useState<any>(null);
  const [suspendReason, setSuspendReason] = useState('');

  // Full Page Detail State
  const [selectedBiz, setSelectedBiz] = useState<any>(null);
  const [detailTab, setDetailTab] = useState<'profile' | 'stores' | 'governance_audit'>('profile');
  const [auditResult, setAuditResult] = useState<any>(null);
  const [isAuditing, setIsAuditing] = useState(false);
  const [bizAuditLogs, setBizAuditLogs] = useState<AuditLogItem[]>([]);
  const [loadingAudit, setLoadingAudit] = useState(false);

  // =========================================================================
  // GRANULAR 33 FIELDS & CLUSTER AUDIT STATE
  // =========================================================================
  const [fieldReviews, setFieldReviews] = useState<BusinessFieldAuditMap>({});
  const [editingFieldNote, setEditingFieldNote] = useState<{
    key: string;
    label: string;
    currentValue?: any;
    note: string;
  } | null>(null);

  const [requestRevisionModalOpen, setRequestRevisionModalOpen] = useState(false);

  // Sync field reviews from storage or defaults
  useEffect(() => {
    if (!selectedBiz) {
      setFieldReviews({});
      return;
    }
    const storageKey = `huki_business_field_audit_${selectedBiz.id}`;
    const taxStorageKey = selectedBiz.taxCode ? `huki_business_field_audit_${selectedBiz.taxCode}` : null;
    try {
      const saved = localStorage.getItem(storageKey) || (taxStorageKey ? localStorage.getItem(taxStorageKey) : null);
      if (saved) {
        setFieldReviews(JSON.parse(saved));
        return;
      }
    } catch {
      // fallback
    }

    // Default initialization from automated auditResult
    const initial: BusinessFieldAuditMap = {};
    COMPLIANCE_33_FIELDS.forEach((f) => {
      const audit = auditResult?.fields?.[f.key];
      if (audit?.status === 'INVALID') {
        initial[f.key] = {
          status: 'FLAGGED',
          note: audit.message || 'Chưa khớp CSDL đối chiếu',
          updatedAt: new Date().toISOString(),
        };
      } else {
        initial[f.key] = {
          status: 'VALID',
          updatedAt: new Date().toISOString(),
        };
      }
    });
    setFieldReviews(initial);
  }, [selectedBiz?.id, auditResult]);

  // Derived Cluster Statuses (4 Cụm Thẩm Định: 1-Doanh nghiệp, 2-Người đại diện, 3-Bản quyền sách, 4-Chứng từ scan)
  const derivedClusters = useMemo(() => {
    const res: Record<'legal' | 'representative' | 'copyright' | 'documents', { passed: boolean; note?: string; validCount: number; totalCount: number }> = {
      legal: { passed: true, validCount: 0, totalCount: 12 },
      representative: { passed: true, validCount: 0, totalCount: 8 },
      copyright: { passed: true, validCount: 0, totalCount: 5 },
      documents: { passed: true, validCount: 0, totalCount: 4 },
    };

    COMPLIANCE_33_FIELDS.forEach((f) => {
      if (f.clusterKey === 'operation') return;
      const review = fieldReviews[f.key];
      const isVal = review?.status !== 'FLAGGED';
      const cluster = res[f.clusterKey as 'legal' | 'representative' | 'copyright' | 'documents'];
      if (!cluster) return;
      if (isVal) {
        cluster.validCount++;
      } else {
        cluster.passed = false;
        if (!cluster.note && review?.note) {
          cluster.note = review.note;
        }
      }
    });

    return res;
  }, [fieldReviews]);

  // Document Cluster Stats (Cụm 4: 4 documents)
  const docClusterStats = useMemo(() => {
    const docFields = COMPLIANCE_33_FIELDS.filter((f) => f.clusterKey === 'documents');
    const validCount = docFields.filter((f) => fieldReviews[f.key]?.status !== 'FLAGGED').length;
    return {
      validCount,
      totalCount: docFields.length,
      allPassed: validCount === docFields.length,
    };
  }, [fieldReviews]);

  const flaggedFields = useMemo(() => {
    return COMPLIANCE_33_FIELDS.filter((f) => fieldReviews[f.key]?.status === 'FLAGGED').map((f) => ({
      ...f,
      review: fieldReviews[f.key],
    }));
  }, [fieldReviews]);

  const totalValidCount = 29 - flaggedFields.length;
  const all33Passed = flaggedFields.length === 0;

  const updateSingleFieldReview = (key: string, status: 'VALID' | 'FLAGGED', note?: string) => {
    if (!selectedBiz) return;
    setFieldReviews((prev) => {
      const updated: BusinessFieldAuditMap = {
        ...prev,
        [key]: {
          status,
          note: status === 'FLAGGED' ? (note !== undefined ? note : prev[key]?.note || '') : undefined,
          updatedAt: new Date().toISOString(),
        },
      };

      if (selectedBiz.id) {
        localStorage.setItem(`huki_business_field_audit_${selectedBiz.id}`, JSON.stringify(updated));
      }
      if (selectedBiz.taxCode) {
        localStorage.setItem(`huki_business_field_audit_${selectedBiz.taxCode}`, JSON.stringify(updated));
      }

      // Sync legacy cluster state
      const legacyClusters = {
        legal: { passed: COMPLIANCE_33_FIELDS.filter(f => f.clusterKey === 'legal').every(f => updated[f.key]?.status !== 'FLAGGED') },
        representative: { passed: COMPLIANCE_33_FIELDS.filter(f => f.clusterKey === 'representative').every(f => updated[f.key]?.status !== 'FLAGGED') },
        copyright: { passed: COMPLIANCE_33_FIELDS.filter(f => f.clusterKey === 'copyright').every(f => updated[f.key]?.status !== 'FLAGGED') },
        documents: { passed: COMPLIANCE_33_FIELDS.filter(f => f.clusterKey === 'documents').every(f => updated[f.key]?.status !== 'FLAGGED') },
      };
      if (selectedBiz.id) {
        localStorage.setItem(`huki_business_cluster_audit_${selectedBiz.id}`, JSON.stringify(legacyClusters));
      }
      if (selectedBiz.taxCode) {
        localStorage.setItem(`huki_business_cluster_audit_${selectedBiz.taxCode}`, JSON.stringify(legacyClusters));
      }

      realtimeSyncBus.publish({
        type: 'BUSINESS_FIELD_AUDIT_UPDATED',
        payload: {
          businessId: selectedBiz.id,
          taxCode: selectedBiz.taxCode,
          fields: updated,
          flaggedCount: Object.values(updated).filter(v => v.status === 'FLAGGED').length,
          validCount: 29 - Object.values(updated).filter(v => v.status === 'FLAGGED').length,
          clusters: legacyClusters,
        },
      });

      return updated;
    });
  };

  const approveEntireCluster = (clusterKey: 'legal' | 'representative' | 'copyright' | 'operation' | 'documents') => {
    if (!selectedBiz) return;
    setFieldReviews((prev) => {
      const updated = { ...prev };
      const clusterFields = COMPLIANCE_33_FIELDS.filter(f => f.clusterKey === clusterKey);
      clusterFields.forEach(f => {
        updated[f.key] = {
          status: 'VALID',
          note: undefined,
          updatedAt: new Date().toISOString(),
        };
      });

      if (selectedBiz.id) {
        localStorage.setItem(`huki_business_field_audit_${selectedBiz.id}`, JSON.stringify(updated));
      }
      if (selectedBiz.taxCode) {
        localStorage.setItem(`huki_business_field_audit_${selectedBiz.taxCode}`, JSON.stringify(updated));
      }

      // Sync legacy cluster state
      const legacyClusters = {
        legal: { passed: COMPLIANCE_33_FIELDS.filter(f => f.clusterKey === 'legal').every(f => updated[f.key]?.status !== 'FLAGGED') },
        representative: { passed: COMPLIANCE_33_FIELDS.filter(f => f.clusterKey === 'representative').every(f => updated[f.key]?.status !== 'FLAGGED') },
        copyright: { passed: COMPLIANCE_33_FIELDS.filter(f => f.clusterKey === 'copyright').every(f => updated[f.key]?.status !== 'FLAGGED') },
      };
      if (selectedBiz.id) {
        localStorage.setItem(`huki_business_cluster_audit_${selectedBiz.id}`, JSON.stringify(legacyClusters));
      }
      if (selectedBiz.taxCode) {
        localStorage.setItem(`huki_business_cluster_audit_${selectedBiz.taxCode}`, JSON.stringify(legacyClusters));
      }

      realtimeSyncBus.publish({
        type: 'BUSINESS_FIELD_AUDIT_UPDATED',
        payload: {
          businessId: selectedBiz.id,
          taxCode: selectedBiz.taxCode,
          fields: updated,
          flaggedCount: Object.values(updated).filter(v => v.status === 'FLAGGED').length,
          validCount: 29 - Object.values(updated).filter(v => v.status === 'FLAGGED').length,
          clusters: legacyClusters,
        },
      });

      showToast?.({
        title: 'Đã duyệt toàn bộ mục trong cụm',
        message: `Tất cả ${clusterFields.length} trường của cụm đã được chuyển sang Hợp lệ.`,
        type: 'success',
      });

      return updated;
    });
  };

  const handleSendRevisionRequest = () => {
    if (!selectedBiz) return;
    if (flaggedFields.length === 0) {
      showToast?.({
        title: 'Hồ sơ đã hợp lệ 33/33 mục',
        message: 'Không có mục nào bị đánh dấu lỗi. Bạn có thể bấm Phê duyệt ngay!',
        type: 'info',
      });
      return;
    }

    if (selectedBiz.id) {
      localStorage.setItem(`huki_business_field_audit_${selectedBiz.id}`, JSON.stringify(fieldReviews));
      localStorage.setItem(`huki_business_cluster_audit_${selectedBiz.id}`, JSON.stringify(derivedClusters));
    }
    if (selectedBiz.taxCode) {
      localStorage.setItem(`huki_business_field_audit_${selectedBiz.taxCode}`, JSON.stringify(fieldReviews));
      localStorage.setItem(`huki_business_cluster_audit_${selectedBiz.taxCode}`, JSON.stringify(derivedClusters));
    }

    realtimeSyncBus.publish({
      type: 'BUSINESS_FIELD_AUDIT_UPDATED',
      payload: {
        businessId: selectedBiz.id,
        taxCode: selectedBiz.taxCode,
        fields: fieldReviews,
        flaggedCount: flaggedFields.length,
        validCount: 29 - flaggedFields.length,
        clusters: derivedClusters,
      },
    });

    showToast?.({
      title: 'Đã gửi yêu cầu bổ sung',
      message: `Đã phản hồi chi tiết ${flaggedFields.length} mục cần chỉnh sửa tới đối tác "${selectedBiz.name}".`,
      type: 'success',
    });
    setRequestRevisionModalOpen(false);
  };

  const renderClusterControl = (
    clusterKey: 'legal' | 'representative' | 'copyright',
    clusterNumber: number,
    clusterTitle: string,
    fieldCountText: string
  ) => {
    const stats = derivedClusters[clusterKey];
    const isPassed = stats.passed;

    return (
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
        <div className="flex items-center gap-2.5">
          <span
            className={`w-7 h-7 rounded-lg flex items-center justify-center font-bold text-xs ${
              isPassed ? 'bg-[#003B2B] text-white' : 'bg-amber-100 text-amber-900'
            }`}
          >
            {clusterNumber}
          </span>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-bold text-slate-900">{clusterTitle}</h3>
              <span className="text-[11px] font-medium text-slate-500">
                • {stats.validCount}/{stats.totalCount} Hợp lệ
              </span>
            </div>
            {!isPassed && stats.note && (
              <p className="text-xs text-rose-800 font-medium mt-0.5">
                Ghi chú: {stats.note}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => approveEntireCluster(clusterKey)}
            className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-[#003B2B] hover:text-white transition-all cursor-pointer"
          >
            Duyệt cả cụm
          </button>
        </div>
      </div>
    );
  };

  // Modal / Preview State
  const [previewImageUrl, setPreviewImageUrl] = useState<any>(null);
  const [previewImageTitle, setPreviewImageTitle] = useState('');
  const [rejectModalBiz, setRejectModalBiz] = useState<any>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectClusters, setRejectClusters] = useState<string[]>([]);
  const [rejectReasonError, setRejectReasonError] = useState('');

  const openDocumentInNewTab = (rawUrl: string) => {
    if (!rawUrl || typeof window === 'undefined') return;
    if (rawUrl.startsWith('data:application/pdf')) {
      try {
        const base64Part = rawUrl.split(',')[1] || '';
        const binary = window.atob(base64Part);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) {
          bytes[i] = binary.charCodeAt(i);
        }
        const blob = new Blob([bytes], { type: 'application/pdf' });
        const blobUrl = URL.createObjectURL(blob);
        window.open(blobUrl, '_blank', 'noopener,noreferrer');
        return;
      } catch {
        // fallback below
      }
    }
    window.open(rawUrl, '_blank', 'noopener,noreferrer');
  };

  useEffect(() => {
    if (selectedBiz?.id && detailTab === 'governance_audit') {
      setLoadingAudit(true);
      adminApi.getBusinessAuditLogs(selectedBiz.id)
        .then((res) => {
          if (res.success && res.data?.items) {
            setBizAuditLogs(res.data.items);
          } else {
            setBizAuditLogs([]);
          }
        })
        .catch(() => setBizAuditLogs([]))
        .finally(() => setLoadingAudit(false));
    }
  }, [selectedBiz?.id, detailTab]);

  const isRejectDirty = Boolean(rejectReason.trim());
  const rejectFormRef = useSmartFormCollapse({
    isOpen: Boolean(rejectModalBiz),
    onClose: () => {
      setRejectModalBiz(null);
      setRejectReason('');
      setRejectReasonError('');
    },
    isDirty: isRejectDirty,
  });

  const fetchBusinesses = useCallback(async () => {
    setLoading(true);
    try {
      const res = await adminApi.getBusinesses({ limit: 100 });
      if (res.success && Array.isArray(res.data)) {
        setBusinesses(res.data);
      } else {
        setBusinesses([]);
      }
    } catch (err: any) {
      console.warn('Lỗi khi tải danh sách doanh nghiệp:', err);
      showToast?.({
        title: 'Lỗi tải dữ liệu',
        message: 'Không thể kết nối đến máy chủ quản trị. Vui lòng thử lại!',
        type: 'error',
      });
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    fetchBusinesses();
  }, [fetchBusinesses]);

  // Khi chọn xem chi tiết một doanh nghiệp, đợi fetch đầy đủ dữ liệu thật từ DB trước khi chạy audit
  useEffect(() => {
    const bizId = selectedBiz?.id;
    if (!bizId) {
      setAuditResult(null);
      return;
    }

    let cancelled = false;
    const runAudit = async () => {
      setIsAuditing(true);
      let sourceBiz = selectedBiz;
      try {
        const detailRes = await businessApi.getBusinessById(bizId);
        if (!cancelled && detailRes.success && detailRes.data) {
          sourceBiz = { ...selectedBiz, ...detailRes.data };
          setSelectedBiz(sourceBiz);
        }
      } catch {
        // Fallback to list item if detail endpoint fails
      }
      if (cancelled) return;
      const fullProfile = buildFullEnterpriseProfile(sourceBiz);
      const res = await taxRegistryService.evaluateEnterpriseProfile(fullProfile);
      if (!cancelled) {
        setAuditResult(res);
        setIsAuditing(false);
      }
    };

    runAudit();
    return () => {
      cancelled = true;
    };
  }, [selectedBiz?.id]);

  // Bộ lọc danh sách (sử dụng debouncedSearch & dateFilter)
  const filteredBusinesses = useMemo(() => {
    return businesses.filter((biz: any) => {
      if (activeTab !== 'ALL' && biz.status !== activeTab) {
        return false;
      }
      if (!matchesDateFilter(biz.createdAt || biz.issue_date, dateFilter)) {
        return false;
      }
      if (debouncedSearch.trim()) {
        return matchesNormalizedSearch(
          debouncedSearch,
          biz.name,
          biz.taxCode,
          biz.email,
          biz.phone,
        );
      }
      return true;
    });
  }, [businesses, activeTab, dateFilter, debouncedSearch]);

  // Load features list
  useEffect(() => {
    setAllFeatures(featureFlagsService.getAllFeatures());
    const handleFeaturesUpdate = () => {
      setAllFeatures(featureFlagsService.getAllFeatures());
    };
    window.addEventListener('huki_feature_flags_updated', handleFeaturesUpdate);
    return () => window.removeEventListener('huki_feature_flags_updated', handleFeaturesUpdate);
  }, []);

  // Đếm số lượng theo tab
  const counts = useMemo(() => {
    return {
      ALL: businesses.length,
      PENDING_APPROVAL: businesses.filter((b) => b.status === 'PENDING_APPROVAL').length,
      APPROVED: businesses.filter((b) => b.status === 'APPROVED').length,
      SUSPENDED: businesses.filter((b) => b.status === 'SUSPENDED').length,
      REJECTED: businesses.filter((b) => b.status === 'REJECTED').length,
    };
  }, [businesses]);

  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 10;
  const totalPages = Math.ceil(filteredBusinesses.length / pageSize) || 1;
  const paginatedBusinesses = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredBusinesses.slice(start, start + pageSize);
  }, [filteredBusinesses, currentPage]);

  const handleTabChange = (key: string) => {
    setActiveTab(key);
    setCurrentPage(1);
  };

  const businessColumns: Column<any>[] = useMemo(
    () => [
      {
        key: 'stt',
        title: 'STT',
        width: 48,
        align: 'center',
        render: (_val, _row, idx) => (
          <span className="font-mono text-theme-text-muted text-[11px] font-semibold">
            {(currentPage - 1) * pageSize + idx + 1}
          </span>
        ),
      },
      {
        key: 'name',
        title: 'Đối tác & Gian hàng',
        sortable: true,
        render: (_val, biz) => {
          const avatarUrl =
            (biz as any).logo ||
            (biz as any).logoUrl ||
            (biz as any).avatarUrl ||
            (Array.isArray(biz.stores) && biz.stores[0]?.logo) ||
            '';
          return (
            <div className="flex items-center gap-2.5 py-0.5">
              {avatarUrl ? (
                <img
                  src={avatarUrl}
                  alt={biz.name || 'Đối tác'}
                  className="w-7 h-7 rounded-full object-cover border border-slate-200 bg-white shrink-0"
                  onError={(e) => {
                    e.currentTarget.style.display = 'none';
                    const fallback = e.currentTarget.nextElementSibling as HTMLElement | null;
                    if (fallback) fallback.style.display = 'flex';
                  }}
                />
              ) : null}
              <div
                className="w-7 h-7 rounded-full bg-slate-100 border border-slate-200 items-center justify-center text-slate-700 font-bold text-[11px] shrink-0"
                style={{ display: avatarUrl ? 'none' : 'flex' }}
              >
                {biz.name ? biz.name.charAt(0).toUpperCase() : 'B'}
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectedBiz(biz);
                  setDetailTab('profile');
                }}
                className="font-semibold text-gray-900 hover:text-[#00875A] cursor-pointer text-xs truncate max-w-[320px] text-left transition-colors"
                title={biz.name}
              >
                {biz.name}
              </button>
            </div>
          );
        },
      },
      {
        key: 'contact',
        title: 'Người đại diện',
        render: (_val, biz) => (
          <span className="text-xs text-gray-700 truncate block max-w-[220px]" title={biz.email || ''}>
            {biz.email || <span className="text-gray-400 italic">Chưa có email</span>}
          </span>
        ),
      },
      {
        key: 'partnerType',
        title: 'Loại hình',
        render: (_val, biz) => {
          const isPublisher = biz.name?.toUpperCase().includes('NXB') || biz.name?.toUpperCase().includes('XUẤT BẢN');
          return (
            <span
              className={`inline-block px-2 py-0.5 rounded-md text-[10.5px] font-semibold border whitespace-nowrap ${
                isPublisher
                  ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                  : 'bg-amber-50 text-amber-800 border-amber-200'
              }`}
            >
              {isPublisher ? 'Nhà Xuất Bản' : 'Nhà Phát Hành / DN'}
            </span>
          );
        },
      },
      {
        key: 'status',
        title: 'Trạng thái',
        width: 130,
        align: 'center',
        render: (val) => {
          let statusVariant: any = 'neutral';
          let statusLabel = 'Không xác định';
          if (val === 'APPROVED') {
            statusVariant = 'success';
            statusLabel = 'Đã phê duyệt';
          } else if (val === 'PENDING_APPROVAL') {
            statusVariant = 'warning';
            statusLabel = 'Chờ xét duyệt';
          } else if (val === 'REJECTED') {
            statusVariant = 'danger';
            statusLabel = 'Đã từ chối';
          } else if (val === 'SUSPENDED') {
            statusVariant = 'neutral';
            statusLabel = 'Tạm ngưng';
          }
          return <AdminStatusBadge variant={statusVariant} label={statusLabel} />;
        },
      },
      {
        key: 'actions',
        title: 'Thao tác',
        width: 220,
        align: 'right',
        render: (_val, biz) => {
          const isPending = biz.status === 'PENDING_APPROVAL';
          const isSuspended = biz.status === 'SUSPENDED';
          const isApproved = biz.status === 'APPROVED';
          const isBusy = actionLoadingId === biz.id;
          return (
            <div className="flex items-center justify-end gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setSelectedBiz(biz);
                  setDetailTab('profile');
                }}
                className="px-2.5 py-1 rounded-lg bg-white hover:bg-gray-50 text-gray-700 font-semibold text-xs flex items-center gap-1 transition-colors cursor-pointer border border-gray-200"
                title="Xem hồ sơ pháp lý chi tiết"
              >
                <span className="material-symbols-outlined text-[14px] text-gray-500">visibility</span>
                <span>Hồ sơ</span>
              </button>

              <button
                type="button"
                onClick={() => setFeatureModalBiz(biz)}
                className="px-2.5 py-1 bg-white hover:bg-gray-50 text-gray-700 border border-gray-200 rounded-lg text-xs font-semibold flex items-center gap-1 transition-colors cursor-pointer"
                title="Quản lý tính năng Seller của DN này"
              >
                <span className="material-symbols-outlined text-[14px] text-gray-500">tune</span>
                <span>Tính năng</span>
              </button>

              {isPending && (
                <>
                  <button
                    type="button"
                    onClick={() => handleApprove(biz)}
                    disabled={isBusy}
                    className="px-2 py-0.5 rounded-lg bg-[#00875A] hover:bg-[#00704A] text-white font-bold text-xs flex items-center gap-0.5 transition-colors cursor-pointer disabled:opacity-50"
                    title="Phê duyệt doanh nghiệp"
                  >
                    <span className="material-symbols-outlined text-[13px]">check</span>
                    <span>Duyệt</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRejectModalBiz(biz);
                      setRejectReason('');
                    }}
                    disabled={isBusy}
                    className="px-2 py-0.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-bold text-xs flex items-center gap-0.5 transition-colors cursor-pointer disabled:opacity-50"
                    title="Từ chối hồ sơ"
                  >
                    <span className="material-symbols-outlined text-[13px]">close</span>
                    <span>Từ Chối</span>
                  </button>
                </>
              )}

              {isApproved && (
                <button
                  type="button"
                  onClick={() => {
                    setSuspendModalBiz(biz);
                    setSuspendReason('');
                  }}
                  disabled={isBusy}
                  className="w-6 h-6 rounded-lg text-rose-600 hover:bg-rose-50 flex items-center justify-center transition-colors cursor-pointer"
                  title="Khóa / Tạm ngưng hoạt động doanh nghiệp"
                >
                  <span className="material-symbols-outlined text-[15px]">block</span>
                </button>
              )}

              {isSuspended && (
                <button
                  type="button"
                  onClick={() => handleReactivate(biz)}
                  disabled={isBusy}
                  className="px-2 py-0.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 font-bold text-xs flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
                  title="Mở khóa doanh nghiệp"
                >
                  <span className="material-symbols-outlined text-[13px]">lock_open</span>
                  <span>Mở</span>
                </button>
              )}
            </div>
          );
        },
      },
    ],
    [currentPage, pageSize, actionLoadingId]
  );

  // Xử lý phê duyệt
  const handleApprove = async (biz: any) => {
    if (!biz || actionLoadingId) return;
    setActionLoadingId(biz.id);
    try {
      const res = await adminApi.approveBusiness(biz.id);
      if (res.success) {
        showToast?.({
          title: 'Phê duyệt thành công',
          message: `Doanh nghiệp "${biz.name}" đã được cấp quyền hoạt động trên sàn!`,
          type: 'success',
        });
        fetchBusinesses();
        if (selectedBiz?.id === biz.id) {
          setSelectedBiz({ ...selectedBiz, status: 'APPROVED' });
        }
      } else {
        showToast?.({
          title: 'Phê duyệt thất bại',
          message: (typeof res.error === 'string' ? res.error : (res.error as any)?.message) || 'Vui lòng kiểm tra lại trạng thái hồ sơ!',
          type: 'error',
        });
      }
    } catch (err: any) {
      showToast?.({
        title: 'Lỗi thao tác',
        message: (err as any)?.message || 'Không thể thực hiện phê duyệt lúc này.',
        type: 'error',
      });
    } finally {
      setActionLoadingId(null);
    }
  };

  // Xử lý từ chối
  const handleConfirmReject = async () => {
    if (!rejectModalBiz || actionLoadingId) return;
    const hasFlaggedItemsInDetail = selectedBiz?.id === rejectModalBiz.id && flaggedFields.length > 0;
    if (!hasFlaggedItemsInDetail && rejectClusters.length === 0) {
      setRejectReasonError('Vui lòng tích chọn ít nhất 1 cụm/hạng mục bị lỗi trước khi từ chối.');
      return;
    }
    if (!rejectReason.trim()) {
      setRejectReasonError('Vui lòng nhập lý do từ chối hồ sơ doanh nghiệp.');
      return;
    }
    const flaggedSummary = hasFlaggedItemsInDetail
      ? flaggedFields.map((f) => f.label).join(', ')
      : rejectClusters.join(', ');
    const finalReason = `[Hạng mục lỗi: ${flaggedSummary}] ${rejectReason.trim()}`;
    setActionLoadingId(rejectModalBiz.id);
    try {
      const res = await adminApi.rejectBusiness(rejectModalBiz.id, finalReason);
      if (res.success) {
        showToast?.({
          title: 'Đã từ chối hồ sơ',
          message: `Đã từ chối doanh nghiệp "${rejectModalBiz.name}" kèm lý do.`,
          type: 'info',
        });
        setRejectModalBiz(null);
        setRejectReason('');
        setRejectClusters([]);
        setRejectReasonError('');
        fetchBusinesses();
        if (selectedBiz?.id === rejectModalBiz.id) {
          setSelectedBiz({ ...selectedBiz, status: 'REJECTED' });
        }
      } else {
        showToast?.({
          title: 'Thao tác thất bại',
          message: (typeof res.error === 'string' ? res.error : (res.error as any)?.message) || 'Không thể từ chối hồ sơ này.',
          type: 'error',
        });
      }
    } catch (err: any) {
      showToast?.({
        title: 'Lỗi thao tác',
        message: (err as any)?.message || 'Có lỗi xảy ra khi từ chối hồ sơ.',
        type: 'error',
      });
    } finally {
      setActionLoadingId(null);
    }
  };

  // Xử lý tạm ngưng / khóa doanh nghiệp
  const handleConfirmSuspend = async () => {
    if (!suspendModalBiz || actionLoadingId) return;
    setActionLoadingId(suspendModalBiz.id);
    try {
      const res = await adminApi.suspendBusiness(suspendModalBiz.id, suspendReason.trim() || undefined);
      if (res.success) {
        showToast?.({
          title: 'Đã tạm ngưng doanh nghiệp',
          message: `Doanh nghiệp "${suspendModalBiz.name}" đã được chuyển sang trạng thái Tạm ngưng.`,
          type: 'warning',
        });
        setSuspendModalBiz(null);
        setSuspendReason('');
        fetchBusinesses();
      } else {
        showToast?.({
          title: 'Khóa thất bại',
          message: (typeof res.error === 'string' ? res.error : (res.error as any)?.message) || 'Không thể tạm ngưng doanh nghiệp lúc này.',
          type: 'error',
        });
      }
    } catch (err: any) {
      showToast?.({
        title: 'Lỗi thao tác',
        message: err?.message || 'Có lỗi xảy ra khi tạm ngưng doanh nghiệp.',
        type: 'error',
      });
    } finally {
      setActionLoadingId(null);
    }
  };

  // Xử lý mở khóa / kích hoạt lại doanh nghiệp
  const handleReactivate = async (biz: any) => {
    if (!biz || actionLoadingId) return;
    setActionLoadingId(biz.id);
    try {
      const res = await adminApi.reactivateBusiness(biz.id);
      if (res.success) {
        showToast?.({
          title: 'Mở khóa thành công',
          message: `Doanh nghiệp "${biz.name}" đã hoạt động trở lại bình thường!`,
          type: 'success',
        });
        fetchBusinesses();
      } else {
        showToast?.({
          title: 'Mở khóa thất bại',
          message: (typeof res.error === 'string' ? res.error : (res.error as any)?.message) || 'Không thể kích hoạt lại.',
          type: 'error',
        });
      }
    } catch (err: any) {
      showToast?.({
        title: 'Lỗi thao tác',
        message: err?.message || 'Có lỗi xảy ra khi kích hoạt lại doanh nghiệp.',
        type: 'error',
      });
    } finally {
      setActionLoadingId(null);
    }
  };

  // Bulk Actions
  const handleBulkApprove = async () => {
    if (selectedRowKeys.length === 0) return;
    const pendingToApprove = businesses.filter((b) => selectedRowKeys.includes(b.id) && b.status === 'PENDING_APPROVAL');
    if (pendingToApprove.length === 0) {
      showToast?.({
        title: 'Không có mục hợp lệ',
        message: 'Các doanh nghiệp đã chọn không ở trạng thái Chờ xét duyệt.',
        type: 'info',
      });
      return;
    }

    try {
      await Promise.all(pendingToApprove.map((b) => adminApi.approveBusiness(b.id)));
      showToast?.({
        title: 'Phê duyệt hàng loạt thành công',
        message: `Đã duyệt thành công ${pendingToApprove.length} doanh nghiệp!`,
        type: 'success',
      });
      setSelectedRowKeys([]);
      fetchBusinesses();
    } catch (err: any) {
      showToast?.({
        title: 'Lỗi duyệt hàng loạt',
        message: err?.message || 'Một số doanh nghiệp không thể phê duyệt.',
        type: 'error',
      });
    }
  };

  const handleBulkSuspend = async () => {
    if (selectedRowKeys.length === 0) return;
    const activeToSuspend = businesses.filter((b) => selectedRowKeys.includes(b.id) && b.status === 'APPROVED');
    if (activeToSuspend.length === 0) {
      showToast?.({
        title: 'Không có mục hợp lệ',
        message: 'Chỉ có thể tạm ngưng các doanh nghiệp đang hoạt động (Đã phê duyệt).',
        type: 'info',
      });
      return;
    }

    try {
      await Promise.all(activeToSuspend.map((b) => adminApi.suspendBusiness(b.id, 'Tạm ngưng đồng loạt bởi Quản trị viên')));
      showToast?.({
        title: 'Tạm ngưng hàng loạt thành công',
        message: `Đã tạm ngưng ${activeToSuspend.length} doanh nghiệp!`,
        type: 'warning',
      });
      setSelectedRowKeys([]);
      fetchBusinesses();
    } catch (err: any) {
      showToast?.({
        title: 'Lỗi khóa hàng loạt',
        message: err?.message || 'Có lỗi xảy ra khi khóa doanh nghiệp.',
        type: 'error',
      });
    }
  };

  const handleApplyBulkFeatures = () => {
    if (selectedRowKeys.length === 0 || bulkFeatureIds.length === 0) return;
    featureFlagsService.bulkToggleBusinessFeatures(
      selectedRowKeys,
      bulkFeatureIds,
      bulkFeatureAction === 'BLOCK'
    );
    showToast?.({
      title: 'Cập nhật tính năng thành công',
      message: `Đã ${bulkFeatureAction === 'BLOCK' ? 'chặn' : 'mở'} ${bulkFeatureIds.length} tính năng cho ${selectedRowKeys.length} doanh nghiệp!`,
      type: 'success',
    });
    setBulkFeatureModalOpen(false);
    setBulkFeatureIds([]);
    setAllFeatures(featureFlagsService.getAllFeatures());
  };

  const businessBulkActionGroups: BulkActionGroup[] = useMemo(
    () => [
      {
        groupLabel: 'Xét duyệt hồ sơ',
        actions: [
          {
            label: 'Phê duyệt doanh nghiệp đã chọn',
            value: 'APPROVE',
            icon: 'check_circle',
            variant: 'primary',
          },
          {
            label: 'Tạm ngưng / Khóa doanh nghiệp',
            value: 'SUSPEND',
            icon: 'block',
            variant: 'danger',
            confirmMessage: 'Bạn có chắc chắn muốn tạm ngưng các doanh nghiệp đã chọn? Tất cả gian hàng trực thuộc sẽ bị tạm khóa.',
          },
        ],
      },
      {
        groupLabel: 'Cấu hình & Phân quyền',
        actions: [
          {
            label: 'Khóa / Mở tính năng doanh nghiệp',
            value: 'TOGGLE_FEATURES',
            icon: 'toggle_on',
          },
        ],
      },
    ],
    []
  );

  const handleExecuteBulkAction = async (actionValue: string) => {
    if (selectedRowKeys.length === 0) return;
    setBulkLoading(true);
    try {
      if (actionValue === 'APPROVE') {
        await handleBulkApprove();
      } else if (actionValue === 'SUSPEND') {
        await handleBulkSuspend();
      } else if (actionValue === 'TOGGLE_FEATURES') {
        setBulkFeatureIds([]);
        setBulkFeatureAction('BLOCK');
        setBulkFeatureModalOpen(true);
      }
    } finally {
      setBulkLoading(false);
    }
  };

  // Helper render 1 ô thông tin thẩm định: Phân biệt Cổng Quốc Gia vs Thẩm Định Người
  const renderFieldAuditCard = (fieldKey: string, defaultLabel: string, declaredVal: any) => {
    const audit = auditResult?.fields?.[fieldKey];
    const isPendingAudit = isAuditing || !audit;

    const review = fieldReviews[fieldKey];
    const isFlagged = review?.status === 'FLAGGED';
    const flagNote = review?.note || (isFlagged ? audit?.message : undefined);

    // Chỉ có mã số thuế và tên doanh nghiệp là đối chiếu Cổng CSDL Quốc Gia
    const isNationalRegistryField = fieldKey === 'tax_code' || fieldKey === 'company_name';

    return (
      <div
        className={`p-3 rounded-xl border flex flex-col justify-between gap-1.5 transition-all ${
          isFlagged
            ? 'border-rose-300 bg-rose-50/40 ring-1 ring-rose-200'
            : 'border-slate-200/80 bg-white hover:border-slate-300'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider truncate">
            {defaultLabel}
          </span>

          <div className="flex items-center gap-1.5 shrink-0">
            {isFlagged ? (
              <>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-rose-100 text-rose-800 border border-rose-300">
                  Cần sửa
                </span>
                <button
                  type="button"
                  onClick={() => updateSingleFieldReview(fieldKey, 'VALID')}
                  className="text-[11px] font-semibold text-[#003B2B] hover:underline px-1 py-0.5 transition-colors cursor-pointer"
                  title="Đánh dấu Hợp lệ"
                >
                  Duyệt lại
                </button>
              </>
            ) : (
              <>
                {isNationalRegistryField ? (
                  <span
                    className={`text-[10px] px-2 py-0.5 rounded font-medium ${
                      audit?.status === 'VALID'
                        ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                        : 'bg-rose-50 text-rose-800 border border-rose-200'
                    }`}
                  >
                    {isPendingAudit ? 'Đang so khớp...' : audit?.status === 'VALID' ? 'Cổng Quốc Gia' : 'Chưa có CSDL'}
                  </span>
                ) : (
                  <span className="text-[10px] px-2 py-0.5 rounded font-medium bg-emerald-50 text-emerald-800 border border-emerald-200">
                    Hợp lệ
                  </span>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setEditingFieldNote({
                      key: fieldKey,
                      label: defaultLabel,
                      currentValue: declaredVal,
                      note: flagNote || '',
                    });
                  }}
                  className="text-[11px] text-slate-500 hover:text-rose-700 hover:underline px-1.5 py-0.5 rounded hover:bg-rose-50 transition-colors cursor-pointer"
                  title="Báo lỗi mục này"
                >
                  Báo lỗi
                </button>
              </>
            )}
          </div>
        </div>

        <div className="text-xs font-semibold text-slate-900 break-words leading-snug">
          {String(declaredVal ?? '—')}
        </div>

        {isFlagged && flagNote && (
          <div className="text-[11px] text-rose-800 bg-rose-100/60 p-1.5 rounded border border-rose-200 font-medium leading-tight mt-0.5">
            Lý do: {flagNote}
          </div>
        )}
      </div>
    );
  };

    // Helper render 1 thẻ chứng từ scan: Tinh gọn, thanh lịch, dễ nhìn
  const renderDocAuditCard = (docKey: string, title: string, imgUrl: string, description: string) => {
    const review = fieldReviews[docKey];
    const isFlagged = review?.status === 'FLAGGED';
    const flagNote = review?.note;
    const isDeadUrl = Boolean(
      !imgUrl ||
      imgUrl.startsWith('blob:') ||
      imgUrl.includes('cdn.hukiebook.vn'),
    );
    const isValidUrl = Boolean(imgUrl && !isDeadUrl);
    const isPdf = isValidUrl && (imgUrl.toLowerCase().endsWith('.pdf') || imgUrl.startsWith('data:application/pdf'));

    return (
      <div
        className={`p-3.5 rounded-2xl border flex flex-col justify-between gap-2.5 transition-all ${
          isFlagged ? 'border-rose-300 bg-rose-50/40 ring-1 ring-rose-200' : 'border-slate-200/80 bg-white hover:border-slate-300'
        }`}
      >
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold text-slate-800">{title}</span>

          <div className="flex items-center gap-1.5">
            <span
              className={`text-[10px] font-bold px-2 py-0.5 rounded ${
                isFlagged
                  ? 'bg-rose-100 text-rose-800 border border-rose-300'
                  : isValidUrl
                    ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                    : 'bg-amber-50 text-amber-800 border border-amber-200'
              }`}
            >
              {isFlagged ? 'Cần tải lại' : isValidUrl ? 'Đã tải lên' : imgUrl ? 'Tệp mẫu/hết hạn' : 'Chưa có ảnh'}
            </span>

            {isFlagged ? (
              <button
                type="button"
                onClick={() => updateSingleFieldReview(docKey, 'VALID')}
                className="text-[11px] font-semibold text-[#003B2B] hover:underline px-1 py-0.5 transition-colors cursor-pointer"
              >
                Duyệt lại
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setEditingFieldNote({
                    key: docKey,
                    label: title,
                    currentValue: 'Bản scan đính kèm',
                    note: flagNote || '',
                  });
                }}
                className="text-[11px] text-slate-400 hover:text-rose-700 hover:underline px-1 py-0.5 transition-colors cursor-pointer"
              >
                Báo lỗi
              </button>
            )}
          </div>
        </div>

        <div
          onClick={() => {
            if (!isValidUrl) return;
            if (isPdf) {
              openDocumentInNewTab(imgUrl);
              return;
            }
            setPreviewImageUrl(imgUrl);
            setPreviewImageTitle(title);
          }}
          className={`relative h-40 rounded-xl overflow-hidden bg-slate-100 border border-slate-200 group flex items-center justify-center ${
            isValidUrl ? 'cursor-pointer' : 'cursor-default'
          }`}
        >
          {!isValidUrl ? (
            <div className="flex flex-col items-center justify-center text-slate-400 px-3 text-center gap-1">
              <span className="material-symbols-outlined text-2xl">hide_image</span>
              <span className="text-[11px] font-medium">
                {imgUrl?.startsWith('blob:') ? 'Ảnh tạm trình duyệt đã hết hạn' : 'Chưa tải lên bản scan'}
              </span>
            </div>
          ) : isPdf ? (
            <div className="flex flex-col items-center justify-center text-emerald-800 px-3 text-center gap-1.5">
              <span className="material-symbols-outlined text-3xl text-rose-600">picture_as_pdf</span>
              <span className="text-[11px] font-semibold">Tài liệu PDF đính kèm</span>
            </div>
          ) : (
            <img
              src={imgUrl}
              alt={title}
              onError={(e) => {
                const el = e.currentTarget;
                el.style.display = 'none';
                const fallback = el.nextElementSibling as HTMLElement | null;
                if (fallback) fallback.classList.remove('hidden');
              }}
              className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
            />
          )}
          <div className="hidden flex-col items-center justify-center text-slate-400 px-3 text-center gap-1">
            <span className="material-symbols-outlined text-2xl">broken_image</span>
            <span className="text-[11px] font-medium">Không tải được ảnh minh chứng</span>
          </div>
          {isValidUrl && (
            <div className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white gap-1 font-semibold text-xs">
              <span>Phóng to xem</span>
            </div>
          )}
        </div>

        <p className="text-[11px] text-slate-500 leading-tight">
          {description}
        </p>

        {isFlagged && flagNote && (
          <div className="text-[11px] text-rose-800 bg-rose-100/60 p-1.5 rounded border border-rose-200 font-medium">
            Lý do: {flagNote}
          </div>
        )}
      </div>
    );
  };

    // =========================================================================
  // VIEW 1: CHẾ ĐỘ XEM TOÀN TRANG (FULL PAGE INSPECTION VIEW) - KHÔNG DÙNG POPUP
  // =========================================================================
  if (selectedBiz) {
    const fullProfile = buildFullEnterpriseProfile(selectedBiz);
    const cfg = (STATUS_CONFIG as any)[selectedBiz.status] || STATUS_CONFIG.PENDING_APPROVAL;
    const isPending = selectedBiz.status === 'PENDING_APPROVAL';
    const passedClusterCount = Object.values(derivedClusters).filter((c) => c.passed).length;
    const allClustersPassed = all33Passed;

    return (
      <div className="flex flex-col gap-3.5 w-full max-w-[1600px] mx-auto pb-16 animate-in fade-in duration-200">
        
        {/* 1. TOP NAVIGATION & ACTION HEADER */}
        <div className="bg-white rounded-2xl border border-gray-200 p-5 shadow-2xs flex flex-col md:flex-row md:items-center justify-between gap-4 sticky top-4 z-20 backdrop-blur-md bg-white/95">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setSelectedBiz(null)}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold text-xs transition-colors cursor-pointer"
            >
              <span className="material-symbols-outlined text-[16px]">arrow_back</span>
              <span>Quay lại danh sách</span>
            </button>

            <div className="h-6 w-px bg-gray-200" />

            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-extrabold text-gray-900 truncate max-w-md">
                  {fullProfile.company_name}
                </span>
                <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${cfg.badge}`}>
                  <span className="material-symbols-outlined text-[13px]">{cfg.icon}</span>
                  <span>{cfg.label}</span>
                </span>
              </div>
              <p className="text-[11px] text-gray-500">
                Mã hồ sơ: <span className="font-mono font-medium">{fullProfile.id}</span> • Ngày nộp:{' '}
                {fullProfile.createdAt
                  ? new Date(fullProfile.createdAt).toLocaleString('vi-VN', { dateStyle: 'short', timeStyle: 'short' })
                  : '—'}
                {(() => {
                  const approvedTime =
                    selectedBiz.approvedAt ||
                    selectedBiz.reviewedAt ||
                    (selectedBiz.status === 'APPROVED' ? selectedBiz.updatedAt : null);
                  if (!approvedTime) return null;
                  return (
                    <>
                      {' '}• Ngày phê duyệt:{' '}
                      <span className="font-semibold text-emerald-700">
                        {new Date(approvedTime).toLocaleString('vi-VN', { dateStyle: 'short', timeStyle: 'short' })}
                      </span>
                    </>
                  );
                })()}
              </p>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="flex items-center gap-2 self-end md:self-auto">
            {isPending && (
              <>
                <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold ${
                  allClustersPassed ? 'bg-emerald-100 text-emerald-800 border border-emerald-200' : 'bg-amber-100 text-amber-900 border border-amber-300'
                }`}>
                  <span>{totalValidCount}/29 Mục Đạt ({passedClusterCount}/4 Cụm)</span>
                </span>

                <button
                  onClick={() => {
                    setRejectModalBiz(selectedBiz);
                    setRejectReason('');
                  }}
                  disabled={actionLoadingId === selectedBiz.id}
                  className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 font-bold text-xs transition-colors cursor-pointer disabled:opacity-50"
                >
                  <span className="material-symbols-outlined text-[16px]">close</span>
                  <span>Từ chối hồ sơ</span>
                </button>

                {allClustersPassed ? (
                  <button
                    onClick={() => handleApprove(selectedBiz)}
                    disabled={actionLoadingId === selectedBiz.id}
                    className="flex items-center gap-1.5 px-5 py-2 rounded-xl bg-[#00875A] hover:bg-[#00704A] text-white font-bold text-xs transition-all shadow-xs cursor-pointer disabled:opacity-50"
                  >
                    <span className="material-symbols-outlined text-[16px]">check_circle</span>
                    <span>Phê duyệt ngay (29/29 Đạt)</span>
                  </button>
                ) : (
                  <button
                    onClick={() => setRequestRevisionModalOpen(true)}
                    className="flex items-center gap-1.5 px-5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs transition-all shadow-xs cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[16px]">edit_note</span>
                    <span>Yêu cầu sửa ({flaggedFields.length} mục)</span>
                  </button>
                )}
              </>
            )}

            {!isPending && (
              <span className="text-xs text-gray-500 font-medium italic">
                Hồ sơ này đã ở trạng thái {cfg.label.toLowerCase()}
              </span>
            )}
          </div>
        </div>

        {/* TABS NAVIGATION */}
        <div className="flex items-center gap-2 border-b border-gray-200 pb-1">
          <button
            type="button"
            onClick={() => setDetailTab('profile')}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
              detailTab === 'profile'
                ? 'bg-emerald-50 text-[#00875A] border border-emerald-200 shadow-2xs'
                : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'
            }`}
          >
            <span className="material-symbols-outlined text-[16px]">verified</span>
            <span>Hồ Sơ Doanh Nghiệp</span>
          </button>
        </div>

        {/* TAB 1: HỒ SƠ DOANH NGHIỆP */}
        {true && (
          <>
        {/* 2. AUDIT SUMMARY BANNER (TỔNG KẾT THẨM ĐỊNH TỰ ĐỘNG) */}
        <div className="bg-gradient-to-r from-gray-900 to-slate-800 rounded-2xl p-6 text-white shadow-md flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="flex items-start gap-4">
            <div className="w-12 h-12 rounded-2xl bg-white/10 border border-white/20 flex items-center justify-center shrink-0">
              <span className="material-symbols-outlined text-3xl text-emerald-400">verified</span>
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-emerald-400 bg-emerald-950/60 px-2.5 py-0.5 rounded border border-emerald-800/60">
                  KẾT QUẢ ĐỐI CHIẾU CSDL TỰ ĐỘNG
                </span>
                <span className="text-xs text-gray-400">•</span>
                <span className="text-xs text-gray-300">Bộ máy thẩm định pháp lý 29 trường</span>
              </div>
              <h2 className="text-lg font-bold text-white mt-1">
                {auditResult?.overallStatus === 'PASS'
                  ? 'Hồ sơ đạt tiêu chuẩn pháp lý cao - Khớp dữ liệu Tổng cục Thuế'
                  : auditResult?.overallStatus === 'FLAGGED'
                  ? 'Hồ sơ có một số cảnh báo cần Admin lưu ý'
                  : 'Phát hiện sai lệch thông tin so với CSDL Quốc Gia'}
              </h2>
              <p className="text-xs text-gray-400 mt-0.5">
                Nguồn đối chiếu: <span className="text-emerald-300 font-medium">{auditResult?.registrySource === 'LOCAL_REGISTRY_DB' ? 'CSDL Doanh Nghiệp Quốc Gia (Cache Nội Bộ)' : auditResult?.registrySource === 'NATIONAL_TAX_API' ? 'Cổng Tra Cứu Thuế Trực Tuyến (Live API)' : 'Chưa tìm thấy trong CSDL'}</span>
              </p>
            </div>
          </div>

          {/* Quick Counter Badges */}
          <div className="flex items-center gap-3 shrink-0">
            <div className="px-4 py-2.5 rounded-xl bg-emerald-900/40 border border-emerald-500/30 text-center">
              <div className="text-xl font-extrabold text-emerald-400">
                {totalValidCount} / 29
              </div>
              <div className="text-[10px] font-bold text-emerald-200 uppercase tracking-wider">HỢP LỆ (XANH)</div>
            </div>

            <div className="px-4 py-2.5 rounded-xl bg-rose-900/40 border border-rose-500/30 text-center">
              <div className="text-xl font-extrabold text-rose-400">
                {flaggedFields.length}
              </div>
              <div className="text-[10px] font-bold text-rose-200 uppercase tracking-wider">CẦN BỔ SUNG</div>
            </div>

            <div className="px-4 py-2.5 rounded-xl bg-amber-900/40 border border-amber-500/30 text-center">
              <div className="text-xl font-extrabold text-amber-400">
                {docClusterStats.validCount} / 4
              </div>
              <div className="text-[10px] font-bold text-amber-200 uppercase tracking-wider">CHỨNG TỪ ĐẠT</div>
            </div>
          </div>
        </div>

        {/* ========================================================================= */}
        {/* 3. KHỐI 1: THÔNG TIN DOANH NGHIỆP & PHÁP LÝ (12 TRƯỜNG) */}
        {/* ========================================================================= */}
        <div className="bg-white rounded-2xl border border-gray-200 p-6 shadow-2xs flex flex-col gap-4">
          {renderClusterControl('legal', 1, 'Cụm 1: Thông Tin Doanh Nghiệp & Pháp Lý', '12 Trường Dữ Liệu')}

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {renderFieldAuditCard('tax_code', 'Mã số thuế', fullProfile.tax_code)}
            {renderFieldAuditCard('company_name', 'Tên doanh nghiệp', fullProfile.company_name)}
            {renderFieldAuditCard('international_name', 'Tên quốc tế', fullProfile.international_name)}
            {renderFieldAuditCard('short_name', 'Tên viết tắt / Thương hiệu', fullProfile.short_name)}
            {renderFieldAuditCard('business_license_number', 'Số Giấy phép ĐKKD', fullProfile.business_license_number)}
            {renderFieldAuditCard('issue_date', 'Ngày cấp GPKD', fullProfile.issue_date)}
            {renderFieldAuditCard('issue_place', 'Nơi cấp GPKD', fullProfile.issue_place)}
            {renderFieldAuditCard('business_type', 'Loại hình doanh nghiệp', fullProfile.business_type)}
            {renderFieldAuditCard('email', 'Email doanh nghiệp', fullProfile.email)}
            {renderFieldAuditCard('phone', 'Hotline liên hệ', fullProfile.phone)}
            {renderFieldAuditCard('website', 'Website công ty', fullProfile.website)}
            <div className="md:col-span-2 lg:col-span-3">
              {renderFieldAuditCard('registered_address', 'Địa chỉ trụ sở chính', fullProfile.registered_address)}
            </div>
          </div>
        </div>

        {/* ========================================================================= */}
        {/* 4. CỤM 2: NGƯỜI ĐẠI DIỆN PHÁP LUẬT (8 TRƯỜNG) */}
        {/* ========================================================================= */}
        <div className="bg-white rounded-2xl border border-gray-200 p-6 shadow-2xs flex flex-col gap-4">
          {renderClusterControl('representative', 2, 'Cụm 2: Người Đại Diện Pháp Luật & CCCD', '8 Trường Dữ Liệu')}

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3.5">
            {renderFieldAuditCard('rep_full_name', 'Họ tên người đại diện', fullProfile.rep_full_name)}
            {renderFieldAuditCard('rep_position', 'Chức vụ đại diện', fullProfile.rep_position)}
            {renderFieldAuditCard('rep_id_card_number', 'Số CCCD (12 số)', fullProfile.rep_id_card_number)}
            {renderFieldAuditCard('rep_id_card_issue_date', 'Ngày cấp CCCD', fullProfile.rep_id_card_issue_date)}
            {renderFieldAuditCard('rep_id_card_issue_place', 'Nơi cấp CCCD', fullProfile.rep_id_card_issue_place)}
            {renderFieldAuditCard('rep_phone', 'SĐT người đại diện', fullProfile.rep_phone)}
            {renderFieldAuditCard('rep_email', 'Email người đại diện', fullProfile.rep_email)}
            {renderFieldAuditCard('rep_permanent_address', 'Địa chỉ thường trú', fullProfile.rep_permanent_address)}
          </div>
        </div>

        {/* ========================================================================= */}
        {/* 5. CỤM 3: HỒ SƠ NĂNG LỰC & XUẤT BẢN (5 TRƯỜNG) */}
        {/* ========================================================================= */}
        <div className="bg-white rounded-2xl border border-gray-200 p-6 shadow-2xs flex flex-col gap-4">
          {renderClusterControl('copyright', 3, 'Cụm 3: Hồ Sơ Năng Lực & Tiêu Chuẩn Bản Quyền Sách', '5 Trường Dữ Liệu')}

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {renderFieldAuditCard('partner_type', 'Phân loại đối tác', fullProfile.partner_type)}
            {renderFieldAuditCard('publishing_license_number', 'Số GP Xuất bản / ĐKKD', fullProfile.publishing_license_number)}
            {renderFieldAuditCard('license_issue_date', 'Ngày cấp GP Xuất bản', fullProfile.license_issue_date)}
            {renderFieldAuditCard('estimated_book_count', 'Số lượng đầu sách', fullProfile.estimated_book_count)}
            <div className="md:col-span-2">
              {renderFieldAuditCard('main_genres', 'Thể loại sách chính', fullProfile.main_genres)}
            </div>
          </div>

          <div className="pt-2 border-t border-slate-100">
            <h4 className="text-xs font-bold text-slate-700 mb-2.5 flex items-center gap-1.5">
              <span className="material-symbols-outlined text-[15px] text-emerald-700">warehouse</span>
              <span>Thông Tin Kho Hàng &amp; Đầu Mối Giao Nhận</span>
            </h4>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
              {renderFieldAuditCard('warehouse_address', 'Địa chỉ kho lấy hàng', fullProfile.warehouse_address)}
              {renderFieldAuditCard('warehouse_contact_name', 'Người phụ trách kho', fullProfile.warehouse_contact_name)}
              {renderFieldAuditCard('warehouse_contact_phone', 'SĐT liên hệ kho', fullProfile.warehouse_contact_phone)}
            </div>
          </div>
        </div>

        {/* ========================================================================= */}
        {/* 6. CỤM 4: TÀI LIỆU MINH CHỨNG & SCAN (ADMIN TỰ MẮT THẨM ĐỊNH) */}
        {/* ========================================================================= */}
        <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-2xs flex flex-col gap-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2.5">
              <span className={`w-7 h-7 rounded-lg flex items-center justify-center font-bold text-xs ${
                docClusterStats.allPassed ? 'bg-[#003B2B] text-white' : 'bg-amber-100 text-amber-900'
              }`}>
                4
              </span>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-bold text-slate-900">
                    Cụm 4: Tài Liệu Minh Chứng (Admin Tự Mắt Thẩm Định)
                  </h3>
                  <span className="text-[11px] font-medium text-slate-500">
                    • {docClusterStats.validCount}/{docClusterStats.totalCount} Đạt
                  </span>
                </div>
                <p className="text-[11px] text-slate-500">
                  Bấm vào ảnh để phóng to đối chiếu con dấu, số văn bản. Duyệt hoặc báo lỗi cho từng bản scan bên dưới.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => approveEntireCluster('documents')}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-[#003B2B] hover:text-white transition-all cursor-pointer"
              >
                Duyệt cả cụm
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            {renderDocAuditCard(
              'document_business_license',
              'Scan GPKD (Dấu Đỏ)',
              fullProfile.document_business_license,
              'Admin soi con dấu đỏ của Sở Kế hoạch & Đầu tư và số MST trên giấy.'
            )}
            {renderDocAuditCard(
              'document_id_front',
              'CCCD Mặt Trước',
              fullProfile.document_id_front,
              'Admin đối chiếu ảnh chân dung, họ tên và số CCCD 12 chữ số.'
            )}
            {renderDocAuditCard(
              'document_id_back',
              'CCCD Mặt Sau',
              fullProfile.document_id_back,
              'Admin kiểm tra đặc điểm nhận dạng, vân tay và ngày cấp của Cục CSQLHC.'
            )}
            {renderDocAuditCard(
              'document_publishing_permit',
              'Giấy Phép Xuất Bản',
              fullProfile.document_publishing_permit,
              'Admin đối chiếu giấy phép của Cục Xuất Bản hoặc Giấy ủy quyền phân phối.'
            )}
          </div>
        </div>

        {/* ========================================================================= */}
        {/* 7. THÔNG TIN THAM KHẢO: TÀI KHOẢN NGÂN HÀNG & ĐỐI SOÁT (SELLER TỰ THIẾT LẬP SAU DUYỆT) */}
        {/* ========================================================================= */}
        <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-2xs flex flex-col gap-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2.5">
              <span className="w-7 h-7 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center font-bold text-xs">
                <span className="material-symbols-outlined text-[16px]">account_balance</span>
              </span>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-bold text-slate-900">Tài Khoản Ngân Hàng Nhận Doanh Thu & Đối Soát</h3>
                  <span className="text-[11px] font-semibold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                    Seller tự liên kết sau duyệt
                  </span>
                </div>
                <p className="text-[11px] text-slate-500">
                  Theo quy trình HuKi, tài khoản ngân hàng do đối tác tự thiết lập tại bước Onboarding sau khi hồ sơ pháp lý được duyệt. Không chặn xét duyệt hồ sơ ban đầu.
                </p>
              </div>
            </div>

            {selectedBiz.bankAccountNumber ? (
              <span className="text-xs font-semibold text-emerald-800 bg-emerald-50 px-2.5 py-1 rounded-lg border border-emerald-200 self-start sm:self-auto">
                Đã liên kết tài khoản
              </span>
            ) : (
              <span className="text-xs font-medium text-slate-500 bg-slate-100 px-2.5 py-1 rounded-lg self-start sm:self-auto">
                Chưa liên kết (Sẽ nhập tại bước Setup)
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3.5 text-xs">
            <div className="p-3 rounded-xl bg-slate-50/70 border border-slate-200/80">
              <span className="text-[11px] font-semibold text-slate-500 uppercase block">Ngân hàng thụ hưởng</span>
              <span className="font-semibold text-slate-900 mt-1 block">
                {selectedBiz.bankName || 'Chưa thiết lập'}
              </span>
            </div>

            <div className="p-3 rounded-xl bg-slate-50/70 border border-slate-200/80">
              <span className="text-[11px] font-semibold text-slate-500 uppercase block">Chi nhánh</span>
              <span className="font-semibold text-slate-900 mt-1 block">
                {selectedBiz.bankBranch || 'Chưa thiết lập'}
              </span>
            </div>

            <div className="p-3 rounded-xl bg-slate-50/70 border border-slate-200/80">
              <span className="text-[11px] font-semibold text-slate-500 uppercase block">Số tài khoản</span>
              <span className="font-mono font-semibold text-slate-900 mt-1 block">
                {selectedBiz.bankAccountNumber || 'Chưa thiết lập'}
              </span>
            </div>

            <div className="p-3 rounded-xl bg-slate-50/70 border border-slate-200/80">
              <span className="text-[11px] font-semibold text-slate-500 uppercase block">Tên chủ tài khoản</span>
              <span className="font-semibold text-slate-900 mt-1 block">
                {selectedBiz.bankAccountHolderName || selectedBiz.name || 'Chưa thiết lập'}
              </span>
            </div>
          </div>
        </div>

        {/* 8. BOTTOM FIXED ACTION BAR */}
        <div className="bg-white rounded-2xl border border-gray-200 p-5 shadow-lg flex flex-col sm:flex-row sm:items-center justify-between gap-4 sticky bottom-4 z-20">
          <div>
            <div className="text-xs font-bold text-gray-900">Quyết Định Thẩm Định Hồ Sơ Đối Tác</div>
            <p className="text-[11px] text-gray-500">
              Kiểm tra kỹ các trường báo đỏ và các bản scan tài liệu trước khi phê duyệt.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setSelectedBiz(null)}
              className="px-4 py-2.5 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold text-xs transition-colors cursor-pointer"
            >
              Đóng xem chi tiết
            </button>

            {isPending && (
              <>
                <button
                  onClick={() => {
                    setRejectModalBiz(selectedBiz);
                    setRejectReason('');
                  }}
                  disabled={actionLoadingId === selectedBiz.id}
                  className="px-4 py-2.5 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 font-bold text-xs transition-colors cursor-pointer"
                >
                  Từ chối hồ sơ
                </button>

                {allClustersPassed ? (
                  <button
                    onClick={() => handleApprove(selectedBiz)}
                    disabled={actionLoadingId === selectedBiz.id}
                    className="px-6 py-2.5 rounded-xl bg-[#00875A] hover:bg-[#00704A] text-white font-bold text-xs transition-all shadow-md cursor-pointer flex items-center gap-1.5"
                  >
                    <span className="material-symbols-outlined text-[16px]">check_circle</span>
                    <span>Phê duyệt hồ sơ này (29/29 Đạt)</span>
                  </button>
                ) : (
                  <button
                    onClick={() => setRequestRevisionModalOpen(true)}
                    className="px-6 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs transition-all shadow-md cursor-pointer flex items-center gap-1.5"
                  >
                    <span className="material-symbols-outlined text-[16px]">edit_note</span>
                    <span>Yêu cầu bổ sung hồ sơ ({flaggedFields.length} mục chưa đạt)</span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>
        </>
        )}

        {/* MODAL PHÓNG TO ẢNH TÀI LIỆU MINH CHỨNG */}
        {previewImageUrl && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fade-in">
            <div className="relative max-w-4xl w-full bg-white rounded-2xl overflow-hidden shadow-2xl flex flex-col max-h-[90vh]">
              <div className="p-4 bg-gray-900 text-white flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="material-symbols-outlined text-emerald-400 text-[20px]">verified</span>
                  <span className="font-bold text-sm">{previewImageTitle}</span>
                </div>
                <button
                  onClick={() => setPreviewImageUrl(null)}
                  className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors"
                >
                  <span className="material-symbols-outlined text-[20px]">close</span>
                </button>
              </div>
              <div className="flex-1 overflow-auto p-4 bg-gray-100 flex items-center justify-center">
                {String(previewImageUrl).toLowerCase().endsWith('.pdf') ||
                String(previewImageUrl).startsWith('data:application/pdf') ? (
                  <iframe
                    src={previewImageUrl}
                    title={previewImageTitle}
                    className="w-full h-[70vh] rounded-lg shadow-md border border-gray-300 bg-white"
                  />
                ) : (
                  <img
                    src={previewImageUrl}
                    alt={previewImageTitle}
                    className="max-w-full max-h-[70vh] object-contain rounded-lg shadow-md border border-gray-300"
                  />
                )}
              </div>
              <div className="p-3 bg-white border-t border-gray-200 flex items-center justify-between text-xs text-gray-500">
                <span>Chế độ soi chứng từ chất lượng cao</span>
                <div className="flex items-center gap-2">
                  <a
                    href={previewImageUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-[#003B2B] font-semibold text-xs"
                  >
                    Mở tab mới
                  </a>
                  <button
                    onClick={() => setPreviewImageUrl(null)}
                    className="px-4 py-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-800 font-bold text-xs"
                  >
                    Đóng
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* FORM TỪ CHỐI IN-PAGE COLLAPSIBLE */}
        {rejectModalBiz && (
          <div
            ref={rejectFormRef}
            className="bg-white rounded-3xl p-6 sm:p-8 shadow-sm border-2 border-rose-300 animate-in fade-in slide-in-from-top-4 duration-300 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-rose-100 pb-4">
              <div className="flex items-center gap-3 text-rose-600">
                <span className="material-symbols-outlined text-3xl">cancel</span>
                <div>
                  <h3 className="text-base font-bold text-gray-900">Từ Chối Hồ Sơ Doanh Nghiệp</h3>
                  <p className="text-xs text-gray-500">Doanh nghiệp: {rejectModalBiz.name}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setRejectModalBiz(null);
                  setRejectReason('');
                  setRejectReasonError('');
                }}
                className="text-gray-400 hover:text-gray-700 p-1.5 rounded-lg hover:bg-gray-100 transition-colors cursor-pointer"
              >
                <span className="material-symbols-outlined text-xl">close</span>
              </button>
            </div>

            <div className="flex flex-col gap-2">
              <label className="text-xs font-bold text-gray-700">
                Lý do từ chối <span className="text-rose-500">*</span>:
              </label>
              <textarea
                rows={3}
                placeholder="Nhập lý do từ chối (VD: Mã số thuế không khớp CSDL Quốc gia, Thiếu bản scan GPKD có dấu mộc...)"
                value={rejectReason}
                onChange={(e: any) => {
                  setRejectReason(e.target.value);
                  if (rejectReasonError) setRejectReasonError('');
                }}
                className={`w-full p-3 rounded-xl bg-gray-50 border text-xs text-gray-800 focus:outline-none focus:border-rose-500 focus:bg-white transition-all resize-none ${
                  rejectReasonError ? 'border-rose-500 ring-1 ring-rose-500' : 'border-gray-200'
                }`}
              />
              {rejectReasonError && (
                <p className="text-xs text-rose-500 mt-1 flex items-center gap-1 font-medium animate-in fade-in">
                  <span className="material-symbols-outlined text-[14px]">error</span>
                  <span>{rejectReasonError}</span>
                </p>
              )}

              <div className="flex flex-wrap gap-1.5 mt-1">
                {[
                  'Mã số thuế không tồn tại trong CSDL',
                  'Tên doanh nghiệp không khớp CSDL Thuế',
                  'Thiếu bản scan GPKD dấu đỏ',
                  'Tên chủ tài khoản không khớp tên DN',
                ].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => {
                      setRejectReason(preset);
                      if (rejectReasonError) setRejectReasonError('');
                    }}
                    className="text-[10px] px-2.5 py-1 rounded-lg bg-gray-100 hover:bg-rose-50 hover:text-rose-700 text-gray-700 font-medium transition-colors cursor-pointer"
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-gray-100">
              <button
                type="button"
                onClick={() => {
                  setRejectModalBiz(null);
                  setRejectReason('');
                  setRejectReasonError('');
                }}
                className="px-4 py-2 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold text-xs transition-colors"
              >
                Hủy bỏ
              </button>
              <button
                type="button"
                onClick={handleConfirmReject}
                disabled={actionLoadingId === rejectModalBiz.id}
                className="px-5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs transition-all shadow-xs"
              >
                Xác nhận từ chối
              </button>
            </div>
          </div>
        )}

      
        {/* MODAL: BÁO LỖI / YÊU CẦU CHỈNH SỬA TỪNG MỤC (CHUYÊN VIÊN THẨM ĐỊNH) */}
        {editingFieldNote && (
          <CustomModal
            isOpen={true}
            onClose={() => setEditingFieldNote(null)}
            title={`Báo Lỗi Mục: ${editingFieldNote.label}`}
            size="md"
          >
            <div className="p-4 flex flex-col gap-3.5">
              <div>
                <div className="text-xs font-medium text-slate-500">Dữ liệu đối tác đã nộp:</div>
                <div className="text-xs font-semibold text-slate-900 font-mono mt-0.5 bg-slate-50 p-2 rounded border border-slate-200 break-words">
                  {String(editingFieldNote.currentValue || '—')}
                </div>
              </div>

              <div>
                <div className="text-xs font-semibold text-slate-700 mb-1.5">Chọn nhanh lý do thẩm định:</div>
                <div className="flex flex-wrap gap-1.5">
                  {(editingFieldNote.key.startsWith('document_')
                    ? [
                        'Bản scan bị mờ / chói sáng',
                        'Con dấu đỏ không rõ nét',
                        'Ảnh bị cắt góc / thiếu thông tin',
                        'Hết thời hạn hiệu lực',
                      ]
                    : editingFieldNote.key.includes('bank_')
                    ? [
                        'Sai tên chủ tài khoản thụ hưởng',
                        'Số tài khoản không chính xác',
                        'Chi nhánh ngân hàng không khớp hồ sơ',
                      ]
                    : editingFieldNote.key.includes('rep_')
                    ? [
                        'Họ tên không khớp CCCD',
                        'Số CCCD không khớp bản scan',
                        'Ngày cấp / Nơi cấp CCCD chưa chính xác',
                        'Địa chỉ thường trú không khớp',
                      ]
                    : editingFieldNote.key.includes('license') || editingFieldNote.key.includes('publishing')
                    ? [
                        'Số giấy phép không khớp bản scan',
                        'Ngày cấp giấy phép chưa khớp',
                        'Chưa có ủy quyền phát hành hợp pháp',
                      ]
                    : [
                        'Sai thông tin so với CSDL',
                        'Thông tin không khớp bản scan',
                        'Địa chỉ không chính xác / thiếu cấp xã',
                        'Yêu cầu kiểm tra và khai báo lại',
                      ]
                  ).map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setEditingFieldNote({ ...editingFieldNote, note: preset })}
                      className="text-[11px] px-2.5 py-1 rounded-md bg-slate-100 text-slate-700 hover:bg-[#003B2B]/10 hover:text-[#003B2B] border border-slate-200 transition-colors cursor-pointer"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">
                  Lời nhắn gửi đối tác (Hiển thị trực tiếp bên trang Seller):
                </label>
                <textarea
                  rows={3}
                  value={editingFieldNote.note}
                  onChange={(e) => setEditingFieldNote({ ...editingFieldNote, note: e.target.value })}
                  placeholder="VD: Số giấy phép trên bản scan khác với số đã nhập, vui lòng kiểm tra và nhập lại..."
                  className="w-full text-xs p-2.5 border border-slate-300 rounded-xl focus:border-[#003B2B] focus:ring-1 focus:ring-[#003B2B] outline-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditingFieldNote(null)}
                  className="px-3.5 py-2 rounded-xl border border-slate-200 text-slate-700 text-xs font-semibold hover:bg-slate-50 cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="button"
                  onClick={() => {
                    updateSingleFieldReview(editingFieldNote.key, 'FLAGGED', editingFieldNote.note.trim() || 'Chưa đạt yêu cầu thẩm định');
                    setEditingFieldNote(null);
                  }}
                  className="px-4 py-2 rounded-xl bg-rose-700 text-white text-xs font-bold hover:bg-rose-800 cursor-pointer"
                >
                  Lưu Báo Lỗi
                </button>
              </div>
            </div>
          </CustomModal>
        )}

        {/* MODAL: XÁC NHẬN GỬI YÊU CẦU BỔ SUNG HỒ SƠ */}
        {requestRevisionModalOpen && (
          <CustomModal
            isOpen={true}
            onClose={() => setRequestRevisionModalOpen(false)}
            title={`Yêu Cầu Bổ Sung Hồ Sơ (${flaggedFields.length} Mục Chưa Đạt)`}
            size="md"
          >
            <div className="p-4 flex flex-col gap-3.5">
              <div className="p-3 bg-[#FEF3E2] border border-amber-300 rounded-xl text-xs text-amber-950 leading-relaxed">
                Bạn đang yêu cầu doanh nghiệp <strong>{selectedBiz?.name}</strong> bổ sung lại <strong>{flaggedFields.length} mục</strong> sau đây. Lời nhắn sẽ được gửi trực tiếp tới trang đối tác:
              </div>

              <div className="space-y-2 max-h-[45vh] overflow-y-auto pr-1">
                {flaggedFields.map((f) => (
                  <div key={f.key} className="p-2.5 bg-slate-50 border border-slate-200 rounded-lg text-xs">
                    <div className="font-bold text-slate-800 flex items-center justify-between">
                      <span>{f.label}</span>
                      <span className="text-[10px] font-semibold text-rose-700 bg-rose-50 px-2 py-0.5 rounded border border-rose-200">
                        Cần bổ sung
                      </span>
                    </div>
                    <div className="text-slate-600 mt-1 text-[11px] leading-snug">
                      Lời nhắn: {f.review?.note || 'Yêu cầu kiểm tra và chỉnh sửa lại'}
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setRequestRevisionModalOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-slate-700 text-xs font-semibold hover:bg-slate-50 cursor-pointer"
                >
                  Hủy bỏ
                </button>
                <button
                  type="button"
                  onClick={handleSendRevisionRequest}
                  className="px-5 py-2 rounded-xl bg-[#003B2B] text-white text-xs font-bold hover:bg-[#00281d] shadow-2xs cursor-pointer flex items-center gap-1.5"
                >
                  <span>Gửi Yêu Cầu Chỉnh Sửa</span>
                </button>
              </div>
            </div>
          </CustomModal>
        )}

      </div>
    );
  }

  // =========================================================================
  // VIEW 2: BẢNG DANH SÁCH DOANH NGHIỆP TRUYỀN THỐNG
  // =========================================================================
  return (
    <div className="flex flex-col gap-6 w-full max-w-[1600px] mx-auto animate-in fade-in duration-200">
      {/* 1. TOP HEADER & SUMMARY */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-2.5 border-b border-gray-200">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-gray-900 tracking-tight font-editorial">
            Thẩm Định Pháp Lý &amp; Mã Số Thuế Doanh Nghiệp
          </h1>
          <p className="text-xs text-gray-500 mt-1">Quản lý 1:1 Đối tác pháp lý & Gian hàng mặt tiền chính hãng, thẩm định MST và duyệt mở bán trên sàn HuKi</p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto flex-wrap">
          <Link
            href="/admin/business-requests"
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-theme-primary/10 text-theme-primary hover:bg-theme-primary hover:text-white border border-theme-primary/30 text-xs font-bold transition-all shadow-2xs cursor-pointer"
          >
            <span className="material-symbols-outlined text-[16px]">edit_note</span>
            <span>Yêu Cầu Chỉnh Sửa</span>
          </Link>

          <button
            onClick={fetchBusinesses}
            disabled={loading}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-gray-300 hover:bg-gray-50 text-xs font-semibold text-gray-700 transition-colors shadow-2xs cursor-pointer disabled:opacity-60"
          >
            <span className={`material-symbols-outlined text-[16px] ${loading ? 'animate-spin text-emerald-600' : 'text-gray-500'}`}>
              refresh
            </span>
            <span>Làm mới danh sách</span>
          </button>
        </div>
      </div>

      {/* 2. TABS & SEARCH BAR WITH MULTI-TIER DATE & BULK ACTIONS */}
      <DataTableFilterBar
        className="bg-white dark:bg-neutral-900 p-3.5 rounded-2xl border border-slate-200/80 dark:border-neutral-800 shadow-2xs"
        searchPlaceholder="Tìm theo tên DN, MST, email, SĐT..."
        searchValue={searchQuery}
        onSearchChange={(val) => {
          setSearchQuery(val);
          setCurrentPage(1);
        }}
        statusFilter={{
          current: activeTab,
          options: STATUS_TABS.map((t) => ({
            value: t.key,
            label: t.label,
            count: counts[t.key as keyof typeof counts],
          })),
          onChange: handleTabChange,
        }}
        dateFilter={{
          value: dateFilter,
          onChange: (df) => {
            setDateFilter(df);
            setCurrentPage(1);
          },
        }}
        bulkActions={{
          selectedCount: selectedRowKeys.length,
          loading: bulkLoading,
          groups: businessBulkActionGroups,
          onSelectAction: handleExecuteBulkAction,
        }}
      />

      {/* 3. BUSINESSES TABLE / LIST */}
      <GroupedDataTable
        columns={businessColumns}
        data={paginatedBusinesses}
        keyField="id"
        loading={loading}
        selectable={true}
        selectedRowKeys={selectedRowKeys}
        onSelectionChange={(keys) => setSelectedRowKeys(keys as string[])}
        expandable={true}
        expandedRowRender={(biz: any) => {
          const full = buildFullEnterpriseProfile(biz);
          const isPending = biz.status === 'PENDING_APPROVAL';
          const isBusy = actionLoadingId === biz.id;
          const store = Array.isArray(biz.stores) && biz.stores.length > 0 ? biz.stores[0] : null;
          const storeSlug = store?.slug || biz.slug;

          return (
            <div className="flex flex-col gap-4 text-xs">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
                {/* Card 1: Pháp Lý & Mã Số Thuế */}
                <div className="p-3.5 rounded-xl bg-gray-50/80 border border-gray-200/80 flex flex-col gap-2">
                  <div className="flex items-center gap-1.5 font-bold text-gray-800 text-[11px] uppercase tracking-wider border-b border-gray-200/60 pb-1.5">
                    <span className="material-symbols-outlined text-[15px] text-[#00875A]">apartment</span>
                    <span>Hồ Sơ Pháp Lý &amp; CSDL Thuế</span>
                  </div>
                  <div className="space-y-1.5 text-[11.5px]">
                    <div className="flex justify-between items-start gap-2">
                      <span className="text-gray-500 shrink-0">Tên Quốc Tế:</span>
                      <span className="font-medium text-gray-800 text-right break-words">{full?.international_name || '—'}</span>
                    </div>
                    <div className="flex justify-between items-start gap-2">
                      <span className="text-gray-500 shrink-0">Tên Viết Tắt:</span>
                      <span className="font-semibold text-gray-900 text-right break-words">{full?.short_name || '—'}</span>
                    </div>
                    <div className="flex justify-between items-start gap-2">
                      <span className="text-gray-500 shrink-0">Mã Số Thuế:</span>
                      <span className="font-mono font-bold text-emerald-800">{full?.tax_code || 'Chưa cung cấp'}</span>
                    </div>
                    <div className="flex justify-between items-start gap-2">
                      <span className="text-gray-500 shrink-0">Loại Hình DN:</span>
                      <span className="font-medium text-gray-700 text-right">{full?.business_type === 'CORPORATION' ? 'Công ty Cổ Phần' : 'Công ty TNHH'}</span>
                    </div>
                    <div className="flex justify-between items-start gap-2">
                      <span className="text-gray-500 shrink-0">Ngày Đăng Ký:</span>
                      <span className="font-mono text-gray-700">
                        {biz.createdAt
                          ? new Date(biz.createdAt).toLocaleString('vi-VN', { dateStyle: 'short', timeStyle: 'short' })
                          : '—'}
                      </span>
                    </div>
                    <div className="flex justify-between items-start gap-2">
                      <span className="text-gray-500 shrink-0">Ngày Phê Duyệt:</span>
                      <span className="font-mono font-semibold text-emerald-700">
                        {(() => {
                          const approvedTime =
                            biz.approvedAt ||
                            biz.reviewedAt ||
                            (biz.status === 'APPROVED' ? biz.updatedAt : null);
                          return approvedTime
                            ? new Date(approvedTime).toLocaleString('vi-VN', { dateStyle: 'short', timeStyle: 'short' })
                            : 'Chờ phê duyệt';
                        })()}
                      </span>
                    </div>
                    <div className="pt-1 border-t border-gray-100 flex flex-col">
                      <span className="text-gray-500 text-[10.5px]">Địa chỉ trụ sở chính:</span>
                      <span className="font-medium text-gray-800 text-[11px] leading-snug mt-0.5 break-words">{full?.registered_address || '—'}</span>
                    </div>
                  </div>
                </div>

                {/* Card 2: Người Đại Diện Pháp Luật */}
                <div className="p-3.5 rounded-xl bg-gray-50/80 border border-gray-200/80 flex flex-col gap-2">
                  <div className="flex items-center gap-1.5 font-bold text-gray-800 text-[11px] uppercase tracking-wider border-b border-gray-200/60 pb-1.5">
                    <span className="material-symbols-outlined text-[15px] text-blue-600">badge</span>
                    <span>Người Đại Diện Pháp Luật</span>
                  </div>
                  <div className="space-y-1.5 text-[11.5px]">
                    <div className="flex justify-between items-start gap-2">
                      <span className="text-gray-500 shrink-0">Họ &amp; Tên:</span>
                      <span className="font-bold text-gray-900 text-right break-words">{full?.rep_full_name || '—'}</span>
                    </div>
                    <div className="flex justify-between items-start gap-2">
                      <span className="text-gray-500 shrink-0">Chức Vụ:</span>
                      <span className="font-medium text-gray-700 text-right">{full?.rep_position || 'Người đại diện'}</span>
                    </div>
                    <div className="flex justify-between items-start gap-2">
                      <span className="text-gray-500 shrink-0">Số CCCD / CMND:</span>
                      <span className="font-mono font-medium text-gray-800">{full?.rep_id_card_number || '—'}</span>
                    </div>
                    <div className="flex justify-between items-start gap-2">
                      <span className="text-gray-500 shrink-0">SĐT Liên Hệ:</span>
                      <span className="font-mono text-gray-700">{full?.rep_phone || full?.phone || '—'}</span>
                    </div>
                    <div className="pt-1 border-t border-gray-100 flex flex-col">
                      <span className="text-gray-500 text-[10.5px]">Email Đại Diện:</span>
                      <span className="font-medium text-gray-800 text-[11px] break-words">{full?.rep_email || full?.email || '—'}</span>
                    </div>
                  </div>
                </div>

                {/* Card 3: Ngân Hàng & Năng Lực Phát Hành */}
                <div className="p-3.5 rounded-xl bg-gray-50/80 border border-gray-200/80 flex flex-col gap-2">
                  <div className="flex items-center gap-1.5 font-bold text-gray-800 text-[11px] uppercase tracking-wider border-b border-gray-200/60 pb-1.5">
                    <span className="material-symbols-outlined text-[15px] text-purple-600">account_balance</span>
                    <span>Tài Khoản &amp; Năng Lực Sách</span>
                  </div>
                  <div className="space-y-1.5 text-[11.5px]">
                    <div className="flex justify-between items-start gap-2">
                      <span className="text-gray-500 shrink-0">Số TK Ngân Hàng:</span>
                      <span className="font-mono font-bold text-gray-900">{full?.bank_account_number || '—'}</span>
                    </div>
                    <div className="flex flex-col">
                      <span className="text-gray-500 text-[10.5px]">Ngân hàng:</span>
                      <span className="font-medium text-gray-800 text-[11px] break-words">{full?.bank_name || '—'}</span>
                    </div>
                    <div className="flex justify-between items-start gap-2">
                      <span className="text-gray-500 shrink-0">Số GP Xuất Bản:</span>
                      <span className="font-mono text-indigo-700 font-semibold">{full?.publishing_license_number || 'Chưa cấp'}</span>
                    </div>
                    <div className="flex justify-between items-start gap-2">
                      <span className="text-gray-500 shrink-0">Quy Mô Đầu Sách:</span>
                      <span className="font-bold text-[#00875A]">{full?.estimated_book_count || 0} tựa sách</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Action Toolbar */}
              <div className="flex items-center justify-between gap-3 pt-3 border-t border-gray-200/60 bg-gray-50/50 p-2.5 rounded-xl">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedBiz(biz);
                      setDetailTab('profile');
                    }}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-[#00875A] border border-emerald-200 font-bold text-xs transition-colors cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[15px]">verified</span>
                    <span>Mở hồ sơ thẩm định 33 trường toàn trang</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedBiz(biz);
                      setDetailTab('stores');
                    }}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-gray-100 text-gray-700 border border-gray-300 font-semibold text-xs transition-colors cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[15px]">storefront</span>
                    <span>Xem gian hàng ({biz.stores?.length || 0})</span>
                  </button>
                  {storeSlug && (
                    <a
                      href={`/shop/${storeSlug}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-gray-100 text-indigo-700 border border-gray-300 font-semibold text-xs transition-colors"
                    >
                      <span className="material-symbols-outlined text-[15px]">open_in_new</span>
                      <span>/{storeSlug}</span>
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => setFeatureModalBiz(biz)}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold text-xs transition-colors cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[15px]">tune</span>
                    <span>Quản lý tính năng Seller</span>
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  {isPending && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setRejectModalBiz(biz);
                          setRejectReason('');
                        }}
                        disabled={isBusy}
                        className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-bold text-xs transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <span className="material-symbols-outlined text-[15px]">cancel</span>
                        <span>Từ chối</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleApprove(biz)}
                        disabled={isBusy}
                        className="flex items-center gap-1 px-4 py-1.5 rounded-lg bg-[#00875A] hover:bg-[#00704A] text-white font-bold text-xs transition-all shadow-2xs cursor-pointer disabled:opacity-50"
                      >
                        <span className="material-symbols-outlined text-[15px]">check_circle</span>
                        <span>Phê duyệt ngay</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          );
        }}
        emptyTitle="Không tìm thấy doanh nghiệp nào"
        emptyMessage={searchQuery ? 'Thử thay đổi từ khóa tìm kiếm hoặc bộ lọc trạng thái.' : 'Hiện không có hồ sơ nào trong danh mục này.'}
        emptyIcon="domain_disabled"
        pagination={{
          currentPage,
          totalPages,
          totalItems: filteredBusinesses.length,
          pageSize: 10,
          onPageChange: setCurrentPage,
          itemLabel: 'doanh nghiệp',
        }}
      />

      {/* 4. MODAL: QUẢN LÝ TÍNH NĂNG SELLER CHO 1 DOANH NGHIỆP */}
      {featureModalBiz && (
        <CustomModal
          isOpen={true}
          onClose={() => setFeatureModalBiz(null)}
          title={`Tính Năng Seller: ${featureModalBiz.name}`}
          size="lg"
        >
          <div className="p-4 flex flex-col gap-3.5 max-h-[75vh] overflow-hidden">
            <div className="flex items-center justify-between p-3 bg-slate-50 rounded-xl border border-slate-200 text-xs">
              <div>
                <span className="font-bold text-slate-800">Doanh nghiệp: {featureModalBiz.name}</span>
                <div className="text-slate-500 mt-0.5">MST: {featureModalBiz.taxCode || 'N/A'} • Email: {featureModalBiz.email}</div>
              </div>
              <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                featureModalBiz.status === 'APPROVED' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-700'
              }`}>
                {featureModalBiz.status}
              </span>
            </div>

            <p className="text-xs text-slate-500">
              Bật hoặc chặn các tính năng hoạt động của Seller dành riêng cho doanh nghiệp này. Nếu tính năng đang bảo trì toàn sàn (Global OFF), seller vẫn sẽ bị khóa.
            </p>

            <div className="flex-1 overflow-y-auto max-h-[380px] divide-y divide-slate-100 border border-slate-200 rounded-xl">
              {allFeatures.map((feat) => {
                const isBlockedForThisBiz = (feat.disabledBusinesses || []).includes(featureModalBiz.id);
                const isGlobalDisabled = !feat.isEnabledGlobally;

                return (
                  <div key={feat.id} className="p-3 flex items-center justify-between gap-3 hover:bg-slate-50">
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-slate-900">{feat.name}</span>
                        <span className="text-[10px] font-mono text-slate-400 bg-slate-100 px-1 py-0.2 rounded">
                          {feat.id}
                        </span>
                        {isGlobalDisabled && (
                          <span className="text-[10px] bg-rose-100 text-rose-700 font-bold px-1.5 py-0.2 rounded">
                            Bảo trì toàn sàn
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500 mt-0.5">{feat.description}</p>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        featureFlagsService.toggleBusinessForFeature(feat.id, featureModalBiz.id, !isBlockedForThisBiz);
                        setAllFeatures(featureFlagsService.getAllFeatures());
                      }}
                      className={`px-3 py-1 rounded-lg text-xs font-bold transition-colors cursor-pointer shrink-0 ${
                        isBlockedForThisBiz
                          ? 'bg-rose-600 text-white hover:bg-rose-700'
                          : 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200'
                      }`}
                    >
                      {isBlockedForThisBiz ? 'Đang Chặn (Bấm Mở)' : 'Được Phép (Bấm Chặn)'}
                    </button>
                  </div>
                );
              })}
            </div>

            <div className="flex justify-end pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setFeatureModalBiz(null)}
                className="px-4 py-1.5 text-xs font-bold bg-[#003B2B] text-white rounded-xl hover:bg-[#00281D]"
              >
                Đóng
              </button>
            </div>
          </div>
        </CustomModal>
      )}

      {/* MODAL: BÁO LỖI / YÊU CẦU CHỈNH SỬA TỪNG MỤC */}
      {editingFieldNote && (
        <CustomModal
          isOpen={true}
          onClose={() => setEditingFieldNote(null)}
          title={`Báo Lỗi Mục: ${editingFieldNote.label}`}
          size="md"
        >
          <div className="p-4 flex flex-col gap-3.5">
            <div>
              <div className="text-xs font-medium text-slate-500">Dữ liệu đối tác đã nộp:</div>
              <div className="text-xs font-semibold text-slate-900 font-mono mt-0.5 bg-slate-50 p-2 rounded border border-slate-200 break-words">
                {String(editingFieldNote.currentValue || '—')}
              </div>
            </div>

            <div>
              <div className="text-xs font-semibold text-slate-700 mb-1.5">Chọn nhanh lý do mẫu:</div>
              <div className="flex flex-wrap gap-1.5">
                {[
                  'Sai thông tin so với CSDL',
                  'Bản scan bị mờ / chói sáng',
                  'Con dấu đỏ không rõ nét',
                  'Hết thời hạn hiệu lực',
                  'Thiếu tài liệu đính kèm',
                  'Thông tin không khớp bản scan',
                ].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setEditingFieldNote({ ...editingFieldNote, note: preset })}
                    className="text-[11px] px-2.5 py-1 rounded-md bg-slate-100 text-slate-700 hover:bg-[#003B2B]/10 hover:text-[#003B2B] border border-slate-200 transition-colors cursor-pointer"
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">
                Lời nhắn gửi đối tác (Hiển thị trực tiếp bên trang Seller):
              </label>
              <textarea
                rows={3}
                value={editingFieldNote.note}
                onChange={(e) => setEditingFieldNote({ ...editingFieldNote, note: e.target.value })}
                placeholder="VD: Số giấy phép trên bản scan khác với số đã nhập, vui lòng kiểm tra và nhập lại..."
                className="w-full text-xs p-2.5 border border-slate-300 rounded-xl focus:border-[#003B2B] focus:ring-1 focus:ring-[#003B2B] outline-none"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setEditingFieldNote(null)}
                className="px-3.5 py-2 rounded-xl border border-slate-200 text-slate-700 text-xs font-semibold hover:bg-slate-50 cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={() => {
                  updateSingleFieldReview(editingFieldNote.key, 'FLAGGED', editingFieldNote.note.trim() || 'Chưa đạt yêu cầu thẩm định');
                  setEditingFieldNote(null);
                }}
                className="px-4 py-2 rounded-xl bg-rose-700 text-white text-xs font-bold hover:bg-rose-800 cursor-pointer"
              >
                Lưu Báo Lỗi
              </button>
            </div>
          </div>
        </CustomModal>
      )}

      {/* MODAL: XÁC NHẬN GỬI YÊU CẦU BỔ SUNG HỒ SƠ */}
      {requestRevisionModalOpen && (
        <CustomModal
          isOpen={true}
          onClose={() => setRequestRevisionModalOpen(false)}
          title={`Yêu Cầu Bổ Sung Hồ Sơ (${flaggedFields.length} Mục Chưa Đạt)`}
          size="md"
        >
          <div className="p-4 flex flex-col gap-3.5">
            <div className="p-3 bg-[#FEF3E2] border border-amber-300 rounded-xl text-xs text-amber-950 leading-relaxed">
              Bạn đang yêu cầu doanh nghiệp <strong>{selectedBiz?.name}</strong> bổ sung lại <strong>{flaggedFields.length} mục</strong> sau đây. Lời nhắn sẽ được gửi trực tiếp tới trang đối tác:
            </div>

            <div className="space-y-2 max-h-[45vh] overflow-y-auto pr-1">
              {flaggedFields.map((f) => (
                <div key={f.key} className="p-2.5 bg-slate-50 border border-slate-200 rounded-lg text-xs">
                  <div className="font-bold text-slate-800 flex items-center justify-between">
                    <span>{f.label}</span>
                    <span className="text-[10px] font-semibold text-rose-700 bg-rose-50 px-2 py-0.5 rounded border border-rose-200">
                      Cần bổ sung
                    </span>
                  </div>
                  <div className="text-slate-600 mt-1 text-[11px] leading-snug">
                    Lời nhắn: {f.review?.note || 'Yêu cầu kiểm tra và chỉnh sửa lại'}
                  </div>
                </div>
              ))}
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setRequestRevisionModalOpen(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-slate-700 text-xs font-semibold hover:bg-slate-50 cursor-pointer"
              >
                Hủy bỏ
              </button>
              <button
                type="button"
                onClick={handleSendRevisionRequest}
                className="px-5 py-2 rounded-xl bg-[#003B2B] text-white text-xs font-bold hover:bg-[#00281d] shadow-2xs cursor-pointer flex items-center gap-1.5"
              >
                <span>Gửi Yêu Cầu Chỉnh Sửa</span>
              </button>
            </div>
          </div>
        </CustomModal>
      )}

      {/* 5. MODAL: KHÓA / MỞ TÍNH NĂNG HÀNG LOẠT CHO CÁC DOANH NGHIỆP ĐƯỢC CHỌN */}
      {bulkFeatureModalOpen && (
        <CustomModal
          isOpen={true}
          onClose={() => setBulkFeatureModalOpen(false)}
          title={`Quản Lý Tính Năng Cho ${selectedRowKeys.length} Doanh Nghiệp Đã Chọn`}
          size="lg"
        >
          <div className="p-4 flex flex-col gap-3.5 max-h-[75vh] overflow-hidden">
            <div className="flex items-center gap-3">
              <label className="text-xs font-bold text-slate-700">Hành động:</label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setBulkFeatureAction('BLOCK')}
                  className={`px-3 py-1 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                    bulkFeatureAction === 'BLOCK' ? 'bg-rose-600 text-white' : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  Chặn / Khóa tính năng
                </button>
                <button
                  type="button"
                  onClick={() => setBulkFeatureAction('UNBLOCK')}
                  className={`px-3 py-1 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                    bulkFeatureAction === 'UNBLOCK' ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  Mở khóa / Cấp quyền
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between text-xs font-bold text-slate-700">
              <span>Chọn các tính năng muốn áp dụng:</span>
              <button
                type="button"
                onClick={() => {
                  if (bulkFeatureIds.length === allFeatures.length) {
                    setBulkFeatureIds([]);
                  } else {
                    setBulkFeatureIds(allFeatures.map((f) => f.id));
                  }
                }}
                className="text-[#003B2B] hover:underline cursor-pointer"
              >
                {bulkFeatureIds.length === allFeatures.length ? 'Bỏ chọn tất cả' : 'Chọn tất cả'}
              </button>
            </div>

            <div className="flex-1 overflow-y-auto max-h-[300px] divide-y divide-slate-100 border border-slate-200 rounded-xl">
              {allFeatures.map((feat) => {
                const checked = bulkFeatureIds.includes(feat.id);
                return (
                  <label key={feat.id} className="p-2.5 flex items-center gap-3 hover:bg-slate-50 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setBulkFeatureIds([...bulkFeatureIds, feat.id]);
                        } else {
                          setBulkFeatureIds(bulkFeatureIds.filter((id) => id !== feat.id));
                        }
                      }}
                      className="w-4 h-4 rounded border-slate-300 text-[#003B2B] focus:ring-[#003B2B]"
                    />
                    <div>
                      <div className="text-xs font-bold text-slate-900">{feat.name}</div>
                      <div className="text-[10px] text-slate-500">{feat.description}</div>
                    </div>
                  </label>
                );
              })}
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setBulkFeatureModalOpen(false)}
                className="px-3.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={handleApplyBulkFeatures}
                disabled={bulkFeatureIds.length === 0}
                className="px-4 py-1.5 text-xs font-bold text-white bg-[#003B2B] hover:bg-[#00281D] disabled:opacity-50 rounded-xl transition-colors shadow-2xs cursor-pointer"
              >
                Áp Dụng Cho {selectedRowKeys.length} Doanh Nghiệp
              </button>
            </div>
          </div>
        </CustomModal>
      )}

      {/* 6. MODAL: TẠM NGƯNG / KHÓA DOANH NGHIỆP */}
      {suspendModalBiz && (
        <CustomModal
          isOpen={true}
          onClose={() => setSuspendModalBiz(null)}
          title={`Tạm Ngưng Doanh Nghiệp: ${suspendModalBiz.name}`}
          size="md"
        >
          <div className="p-4 flex flex-col gap-3">
            <div className="p-3 bg-rose-50 rounded-xl border border-rose-200 text-rose-800 text-xs flex items-start gap-2">
              <span className="material-symbols-outlined text-[18px] text-rose-600 shrink-0">warning</span>
              <div>
                <p className="font-bold">Cảnh báo tạm ngưng hoạt động:</p>
                <p className="mt-0.5">
                  Tất cả gian hàng và sản phẩm sách thuộc doanh nghiệp <strong>{suspendModalBiz.name}</strong> sẽ tạm thời bị ẩn khỏi sàn thương mại và người bán sẽ bị khóa quyền truy cập Seller Hub.
                </p>
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Lý do tạm ngưng / Khóa tài khoản:
              </label>
              <textarea
                rows={3}
                value={suspendReason}
                onChange={(e) => setSuspendReason(e.target.value)}
                placeholder="Nhập lý do khóa (VD: Vi phạm chính sách bản quyền, chưa hoàn thành đối soát tài chính...)"
                className="w-full p-2.5 text-xs rounded-xl border border-slate-300 focus:outline-none focus:border-rose-500 focus:ring-1 focus:ring-rose-500"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setSuspendModalBiz(null)}
                className="px-3.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl"
              >
                Hủy bỏ
              </button>
              <button
                type="button"
                onClick={handleConfirmSuspend}
                className="px-4 py-1.5 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-xl transition-colors shadow-2xs cursor-pointer"
              >
                Xác Nhận Khóa Doanh Nghiệp
              </button>
            </div>
          </div>
        </CustomModal>
      )}

      {/* 7. REJECT IN-PAGE FORM */}
      {rejectModalBiz && (
        <div
          ref={rejectFormRef}
          className="mt-6 bg-white rounded-3xl p-6 sm:p-8 shadow-sm border-2 border-rose-300 animate-in fade-in slide-in-from-top-4 duration-300"
        >
          <div className="flex items-center justify-between border-b border-rose-100 pb-4">
            <div className="flex items-center gap-3 text-rose-600">
              <div className="w-10 h-10 rounded-2xl bg-rose-50 flex items-center justify-center">
                <span className="material-symbols-outlined text-2xl">cancel</span>
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">Từ Chối Hồ Sơ Doanh Nghiệp</h3>
                <p className="text-xs text-slate-500">Doanh nghiệp: <strong>{rejectModalBiz.name}</strong> (MST: {rejectModalBiz.taxCode || rejectModalBiz.id})</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setRejectModalBiz(null);
                setRejectReason('');
                setRejectReasonError('');
              }}
              className="text-slate-400 hover:text-slate-700 p-2 rounded-xl hover:bg-slate-100 transition-colors cursor-pointer"
            >
              <span className="material-symbols-outlined text-xl">close</span>
            </button>
          </div>

          <div className="flex flex-col gap-3 mt-5">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                Chọn cụm / hạng mục bị lỗi <span className="text-rose-500">*</span>:
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {[
                  'Cụm 1: Thông tin Doanh nghiệp & Pháp lý',
                  'Cụm 2: Người đại diện pháp luật & CCCD',
                  'Cụm 3: Năng lực xuất bản & Kho hàng',
                  'Cụm 4: Tài liệu minh chứng / Bản scan',
                ].map((clusterLabel) => {
                  const checked = rejectClusters.includes(clusterLabel);
                  return (
                    <label
                      key={clusterLabel}
                      className={`flex items-center gap-2 p-2.5 rounded-xl border text-xs font-semibold cursor-pointer transition-all ${
                        checked
                          ? 'bg-rose-50 border-rose-300 text-rose-800'
                          : 'bg-slate-50 border-slate-200 text-slate-700 hover:border-slate-300'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {
                          setRejectClusters((prev) =>
                            checked ? prev.filter((c) => c !== clusterLabel) : [...prev, clusterLabel],
                          );
                          if (rejectReasonError) setRejectReasonError('');
                        }}
                        className="accent-rose-600"
                      />
                      <span>{clusterLabel}</span>
                    </label>
                  );
                })}
              </div>
              {selectedBiz?.id === rejectModalBiz.id && flaggedFields.length > 0 && (
                <p className="text-[11px] text-rose-700 mt-1.5 font-medium">
                  Đã gắn cờ sẵn {flaggedFields.length} mục chi tiết: {flaggedFields.map((f) => f.label).join(', ')}
                </p>
              )}
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                Lý do từ chối hồ sơ <span className="text-rose-500">*</span>:
              </label>
              <textarea
                rows={3}
                placeholder="Nhập chi tiết lý do từ chối để thông báo cho đối tác bổ sung/chỉnh sửa lại..."
                value={rejectReason}
                onChange={(e: any) => {
                  setRejectReason(e.target.value);
                  if (rejectReasonError) setRejectReasonError('');
                }}
                className={`w-full p-3.5 rounded-xl bg-slate-50 border text-sm text-slate-800 focus:outline-none transition-all resize-none ${
                  rejectReasonError
                    ? 'border-rose-400 focus:border-rose-500 bg-rose-50/30'
                    : 'border-slate-200 focus:border-rose-500 focus:bg-white'
                }`}
              />
              {rejectReasonError && (
                <p className="text-xs text-rose-500 mt-1.5 flex items-center gap-1 font-medium animate-in fade-in">
                  <span className="material-symbols-outlined text-[14px]">error</span>
                  <span>{rejectReasonError}</span>
                </p>
              )}
            </div>

            <div>
              <span className="text-xs text-slate-500 font-medium mb-1.5 block">Chọn mẫu lý do nhanh:</span>
              <div className="flex flex-wrap gap-2">
                {[
                  'Mã số thuế không hợp lệ hoặc chưa kích hoạt trên Cổng Thuế Quốc Gia',
                  'Thiếu giấy chứng nhận đăng ký kinh doanh (GPKD) hợp lệ',
                  'Thông tin người đại diện pháp luật không khớp với CCCD',
                  'Trùng lặp hồ sơ doanh nghiệp đã đăng ký trên hệ thống',
                  'Chưa cung cấp giấy phép hoạt động xuất bản/phát hành hợp chuẩn',
                ].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => {
                      setRejectReason(preset);
                      if (rejectReasonError) setRejectReasonError('');
                    }}
                    className="text-xs px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 border border-transparent text-slate-700 font-medium transition-all cursor-pointer"
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100 mt-2">
              <button
                type="button"
                onClick={() => {
                  setRejectModalBiz(null);
                  setRejectReason('');
                  setRejectReasonError('');
                }}
                className="px-4 py-2.5 rounded-xl border border-slate-200 hover:bg-slate-100 text-slate-700 font-semibold text-sm transition-colors cursor-pointer"
              >
                Hủy bỏ
              </button>
              <button
                type="button"
                onClick={handleConfirmReject}
                disabled={actionLoadingId === rejectModalBiz.id}
                className="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-semibold text-sm transition-all shadow-xs cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
              >
                <span className="material-symbols-outlined text-lg">cancel</span>
                <span>{actionLoadingId === rejectModalBiz.id ? 'Đang xử lý...' : 'Xác Nhận Từ Chối Hồ Sơ'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default AdminBusinessesView;

