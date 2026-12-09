"use client";

import React, { useEffect, useState, useMemo, useCallback } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { businessApi, BusinessData } from '@/ui/api/businessApi';
import { useAuth } from '@/ui/context/AuthContext';
import {
  UpdateRequestNotification,
  REQUEST_FIELD_LABELS,
  formatBusinessTypeLabel,
  getRequestStatusBadge,
} from '../notificationUtils';

export default function SellerBusinessNotificationDetailPage() {
  const params = useParams();
  const requestId = decodeURIComponent(String(params?.id || ''));
  const { user, activeBusinessId } = useAuth();

  const [loading, setLoading] = useState(true);
  const [request, setRequest] = useState<UpdateRequestNotification | null>(null);
  const [business, setBusiness] = useState<BusinessData | null>(null);

  const loadDetail = useCallback(async () => {
    setLoading(true);
    try {
      const [reqRes, bizRes] = await Promise.all([
        businessApi.getMyUpdateRequests(),
        businessApi.getMyBusiness().catch(() => ({ success: false, data: null as any })),
      ]);

      if (bizRes?.success && bizRes.data) {
        setBusiness(bizRes.data);
        const bizId = user?.business?.id || activeBusinessId || bizRes.data.id;
        if (bizId && requestId && typeof window !== 'undefined') {
          try {
            const readMap = JSON.parse(localStorage.getItem(`huki_read_req_noti_${bizId}`) || '{}');
            if (!readMap[requestId]) {
              readMap[requestId] = true;
              localStorage.setItem(`huki_read_req_noti_${bizId}`, JSON.stringify(readMap));
              window.dispatchEvent(new CustomEvent('huki_noti_updated'));
            }
          } catch {
            // ignore
          }
        }
      }

      if (reqRes?.success && reqRes.data) {
        const list: UpdateRequestNotification[] = Array.isArray(reqRes.data)
          ? reqRes.data
          : (reqRes.data as any).data || [];
        const found = list.find((item) => item.id === requestId) || null;
        setRequest(found);
      }
    } catch (err) {
      console.error('Failed to load update request detail:', err);
    } finally {
      setLoading(false);
    }
  }, [requestId, user?.business?.id, activeBusinessId]);

  useEffect(() => {
    loadDetail();
  }, [loadDetail]);

  const comparisonRows = useMemo(() => {
    if (!request?.requestedData) return [];
    const reqData = request.requestedData;
    const currentBiz: any = business || {};
    const primaryStore: any = currentBiz?.stores?.[0] || {};

    const keys: Array<{ key: keyof NonNullable<UpdateRequestNotification['requestedData']>; currentVal: string }> = [
      { key: 'name', currentVal: currentBiz.name || '—' },
      { key: 'internationalName', currentVal: currentBiz.internationalName || '—' },
      { key: 'shortName', currentVal: currentBiz.shortName || '—' },
      { key: 'taxCode', currentVal: currentBiz.taxCode || '—' },
      { key: 'businessType', currentVal: formatBusinessTypeLabel(currentBiz.businessType) },
      { key: 'registrationNumber', currentVal: currentBiz.registrationNumber || '—' },
      { key: 'registrationAuthority', currentVal: currentBiz.registrationAuthority || '—' },
      { key: 'representativeName', currentVal: currentBiz.representativeName || '—' },
      { key: 'representativeTitle', currentVal: currentBiz.representativeTitle || '—' },
      { key: 'representativeIdNumber', currentVal: currentBiz.representativeIdNumber || '—' },
      { key: 'phone', currentVal: currentBiz.phone || '—' },
      { key: 'email', currentVal: currentBiz.email || '—' },
      { key: 'website', currentVal: currentBiz.website || '—' },
      { key: 'address', currentVal: currentBiz.address || '—' },
      { key: 'storeName', currentVal: primaryStore.name || currentBiz.storeName || '—' },
      { key: 'storeDescription', currentVal: primaryStore.description || currentBiz.storeDescription || '—' },
    ];

    return keys
      .map(({ key, currentVal }) => {
        const rawNext = reqData[key];
        if (rawNext === undefined || rawNext === null || String(rawNext).trim() === '') return null;
        const nextVal =
          key === 'businessType'
            ? formatBusinessTypeLabel(String(rawNext))
            : Array.isArray(rawNext)
            ? rawNext.join(' | ')
            : String(rawNext);
        const changed = currentVal !== nextVal;
        return {
          key,
          label: REQUEST_FIELD_LABELS[key] || key,
          currentVal,
          nextVal,
          changed,
        };
      })
      .filter((row): row is NonNullable<typeof row> => Boolean(row));
  }, [request, business]);

  if (loading) {
    return (
      <div className="flex flex-col gap-6 w-full max-w-[1600px] mx-auto min-w-0 py-20 items-center justify-center">
        <span className="w-9 h-9 border-3 border-emerald-200 border-t-[#00875A] rounded-full animate-spin" />
        <p className="text-xs sm:text-sm text-slate-500 font-medium">Đang tải chi tiết yêu cầu cập nhật...</p>
      </div>
    );
  }

  if (!request) {
    return (
      <div className="flex flex-col gap-6 w-full max-w-[1600px] mx-auto min-w-0 pb-16">
        <div className="bg-white rounded-3xl border border-slate-200/80 p-12 text-center space-y-4 shadow-xs">
          <div className="w-14 h-14 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
            <span className="material-symbols-outlined text-3xl">find_in_page</span>
          </div>
          <h2 className="font-editorial text-lg font-bold text-slate-900">Không tìm thấy yêu cầu cập nhật hồ sơ</h2>
          <p className="text-xs sm:text-sm text-slate-500">
            Mã hồ sơ <span className="font-mono font-semibold">#{requestId}</span> không tồn tại hoặc đã bị xóa.
          </p>
          <div className="pt-2">
            <Link
              href="/seller/business/notifications"
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#003B2B] text-white text-xs font-bold hover:bg-[#00281d] transition-colors"
            >
              <span className="material-symbols-outlined text-[16px]">arrow_back</span>
              <span>Quay lại danh sách thông báo</span>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const badge = getRequestStatusBadge(request.status);
  const upperStatus = (request.status || '').toUpperCase();

  return (
    <div className="flex flex-col gap-6 w-full max-w-[1600px] mx-auto min-w-0 font-sans animate-in fade-in duration-200 pb-16">
      {/* Header & Breadcrumb */}
      <header className="flex flex-col gap-4 border-b border-slate-200 pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-[#00875A]">
            <Link href="/seller/dashboard" className="hover:underline">
              Kênh Người Bán
            </Link>
            <span>&bull;</span>
            <Link href="/seller/business" className="hover:underline">
              Hồ Sơ Gian Hàng
            </Link>
            <span>&bull;</span>
            <Link href="/seller/business/notifications" className="hover:underline">
              Thông Báo &amp; Lịch Sử
            </Link>
            <span>&bull;</span>
            <span className="text-slate-600 font-mono">#{request.id.slice(0, 12)}</span>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-xl sm:text-2xl font-bold font-editorial text-slate-900 tracking-tight flex items-center gap-2.5">
              <span className="w-2.5 h-6 rounded-full bg-[#00875A] inline-block" />
              <span>Chi Tiết Yêu Cầu Chỉnh Sửa Hồ Sơ</span>
            </h1>
            <span
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold ${badge.className}`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${badge.dotColor}`} />
              <span>{badge.label}</span>
            </span>
          </div>

          <p className="text-xs text-slate-500 font-mono">
            Mã hồ sơ đầy đủ: #{request.id} &bull; Gửi lúc: {new Date(request.createdAt).toLocaleString('vi-VN')}
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <Link
            href="/seller/business/notifications"
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 transition-all shadow-2xs"
          >
            <span className="material-symbols-outlined text-[16px]">arrow_back</span>
            <span>Danh sách thông báo</span>
          </Link>
          <Link
            href="/seller/business"
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-[#003B2B] text-white hover:bg-[#00281d] transition-all shadow-xs"
          >
            <span className="material-symbols-outlined text-[16px]">domain</span>
            <span>Về Hồ Sơ Gian Hàng</span>
          </Link>
        </div>
      </header>

      {/* Admin Feedback Banner */}
      <div
        className={`p-5 rounded-2xl border flex items-start gap-3.5 ${
          upperStatus === 'APPROVED'
            ? 'bg-emerald-50/70 border-emerald-200 text-emerald-950'
            : upperStatus === 'REJECTED'
            ? 'bg-rose-50/70 border-rose-200 text-rose-950'
            : 'bg-amber-50/70 border-amber-200 text-amber-950'
        }`}
      >
        <span className="material-symbols-outlined text-2xl shrink-0 mt-0.5">
          {upperStatus === 'APPROVED' ? 'verified' : upperStatus === 'REJECTED' ? 'gpp_bad' : 'hourglass_top'}
        </span>
        <div className="space-y-1 text-xs sm:text-sm">
          <h2 className="font-bold">
            {upperStatus === 'APPROVED'
              ? 'Yêu cầu chỉnh sửa đã được Ban quản trị Sàn phê duyệt'
              : upperStatus === 'REJECTED'
              ? 'Yêu cầu chỉnh sửa bị từ chối'
              : 'Yêu cầu đang chờ Ban quản trị Sàn thẩm định'}
          </h2>
          <p className="leading-relaxed opacity-90">
            {upperStatus === 'REJECTED'
              ? request.rejectionReason || 'Hồ sơ chưa đạt điều kiện phê duyệt. Vui lòng cập nhật lại và gửi yêu cầu mới.'
              : upperStatus === 'APPROVED'
              ? request.adminNote || 'Các thông tin đề xuất hợp lệ đã được cập nhật chính thức vào hồ sơ doanh nghiệp.'
              : 'Ban quản trị HuKi Ebook sẽ xem xét và phản hồi yêu cầu của bạn trong thời gian sớm nhất.'}
          </p>
        </div>
      </div>

      {/* Field Comparison Table */}
      <section className="bg-white rounded-2xl border border-slate-200/80 shadow-2xs overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Bảng Đối Chiếu Thông Tin Đề Xuất Cập Nhật</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              So sánh dữ liệu hồ sơ hiện tại với nội dung gửi thẩm định
            </p>
          </div>
          <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-slate-100 text-slate-700">
            {comparisonRows.length} trường thông tin
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-[#003B2B] text-white uppercase text-[11px] tracking-wider">
                <th className="py-3 px-4 font-bold w-1/4">Trường Thông Tin</th>
                <th className="py-3 px-4 font-bold w-1/3">Giá Trị Hiện Tại</th>
                <th className="py-3 px-4 font-bold w-1/3">Giá Trị Đề Xuất Mới</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {comparisonRows.length === 0 ? (
                <tr>
                  <td colSpan={3} className="py-8 text-center text-slate-400 italic">
                    Không có trường dữ liệu chi tiết trong yêu cầu này.
                  </td>
                </tr>
              ) : (
                comparisonRows.map((row) => (
                  <tr key={row.key} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4 font-semibold text-slate-800">{row.label}</td>
                    <td className="py-3 px-4 text-slate-500">{row.currentVal}</td>
                    <td className="py-3 px-4">
                      <span
                        className={`font-semibold ${
                          row.changed ? 'text-[#00875A]' : 'text-slate-700'
                        }`}
                      >
                        {row.nextVal}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Headquarters List */}
      {Array.isArray(request.requestedData?.headquarters) &&
        request.requestedData.headquarters.length > 0 && (
          <section className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-2xs space-y-3">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <span className="material-symbols-outlined text-[18px] text-[#00875A]">warehouse</span>
              <span>Danh Sách Trụ Sở &amp; Chi Nhánh Đề Xuất ({request.requestedData.headquarters.length})</span>
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {request.requestedData.headquarters.map((hq, idx) => (
                <div
                  key={idx}
                  className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/70 flex items-start gap-2.5 text-xs"
                >
                  <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-[#00875A] font-semibold text-[11px] shrink-0">
                    {idx === 0 ? 'Trụ sở chính' : `Chi nhánh ${idx}`}
                  </span>
                  <span className="text-slate-800 font-medium leading-relaxed">{hq}</span>
                </div>
              ))}
            </div>
          </section>
        )}
    </div>
  );
}
