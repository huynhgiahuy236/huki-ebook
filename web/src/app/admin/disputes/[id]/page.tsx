'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { adminApi, DisputeDetailData, ArbitrationRuling } from '@/ui/api/adminApi';
import { useToast } from '@/ui/context/ToastContext';
import { realtimeSyncBus } from '@/ui/services/realtimeSyncBus';
import { BookFormatBadge } from '@/ui/components/seller/SellerUI';

const RULING_OPTIONS: Array<{ key: ArbitrationRuling; label: string; desc: string }> = [
  {
    key: 'BUYER_WINS',
    label: 'Người mua thắng (Hoàn tiền 100%)',
    desc: 'Chấp nhận yêu cầu khiếu nại. Sàn giải ngân 100% Escrow hoàn tiền cho người mua.',
  },
  {
    key: 'SELLER_WINS',
    label: 'Người bán thắng (Bác khiếu nại)',
    desc: 'Bác yêu cầu khiếu nại của người mua. Sàn kích hoạt giải ngân Escrow cho người bán.',
  },
];

export default function AdminDisputeDetailPage() {
  const params = useParams();
  const id = typeof params?.id === 'string' ? params.id : Array.isArray(params?.id) ? params.id[0] : '';
  const router = useRouter();
  const { showToast } = useToast();

  const [dispute, setDispute] = useState<DisputeDetailData | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedRuling, setSelectedRuling] = useState<ArbitrationRuling>('BUYER_WINS');
  const [refundPercentage, setRefundPercentage] = useState<number>(50);
  const [rulingNotes, setRulingNotes] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const fetchDetail = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    try {
      const res = await adminApi.getDisputeDetail(id);
      if (res.success && res.data) {
        setDispute(res.data);
      } else {
        setDispute(null);
      }
    } catch {
      setDispute(null);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    fetchDetail();
  }, [fetchDetail]);

  useEffect(() => {
    const unsub = realtimeSyncBus.subscribe((msg) => {
      if (
        msg.type === 'DISPUTE_ARBITRATED' ||
        msg.type === 'RETURN_SELLER_DISPUTED' ||
        msg.type === 'ESCROW_UPDATED'
      ) {
        fetchDetail();
      }
    }, { role: 'ADMIN' });
    return () => unsub();
  }, [fetchDetail]);

  const handleArbitrate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dispute) return;
    if (!rulingNotes.trim()) {
      showToast('Vui lòng nhập căn cứ pháp lý & ghi chú thẩm định.', 'warning');
      return;
    }
    setIsSubmitting(true);
    try {
      const res = await adminApi.arbitrateDispute(dispute.disputeId, {
        ruling: selectedRuling,
        notes: rulingNotes.trim(),
        targetSellerOrderId: dispute.sellerOrderId || undefined,
        ...(selectedRuling === 'PARTIAL_SETTLEMENT' ? { refundPercentage } : {}),
      });
      if (res.success) {
        showToast('Đã ban hành phán quyết trọng tài thành công.', 'success');
        realtimeSyncBus.publish('DISPUTE_ARBITRATED', {
          returnRequestId: dispute.disputeId,
          ruling: selectedRuling,
        });
        await fetchDetail();
      } else {
        showToast((res as any)?.error?.message || 'Không thể ban hành phán quyết.', 'error');
      }
    } catch (err: any) {
      showToast(err?.message || 'Lỗi kết nối máy chủ.', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="p-8 flex flex-col items-center justify-center min-h-[400px]">
        <div className="w-8 h-8 border-4 border-[#003B2B] border-t-transparent rounded-full animate-spin" />
        <p className="text-xs text-slate-500 mt-3">Đang tải hồ sơ trọng tài khiếu nại...</p>
      </div>
    );
  }

  if (!dispute) {
    return (
      <div className="p-8 max-w-3xl mx-auto text-center space-y-3">
        <p className="text-sm font-bold text-slate-800">Không tìm thấy hồ sơ khiếu nại này.</p>
        <Link
          href="/admin/disputes"
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#003B2B] text-white text-xs font-bold"
        >
          <span className="material-symbols-outlined text-sm">arrow_back</span>
          Quay lại danh sách khiếu nại
        </Link>
      </div>
    );
  }

  const d: any = dispute;
  const custEv = d.customerEvidence || {};
  const sellerEv = d.sellerEvidence || {};
  const custImages: string[] = Array.isArray(custEv.images) ? custEv.images : Array.isArray(custEv.imageUrls) ? custEv.imageUrls : [];
  const sellerImages: string[] = Array.isArray(sellerEv.images) ? sellerEv.images : Array.isArray(sellerEv.imageUrls) ? sellerEv.imageUrls : [];

  return (
    <div className="p-4 sm:p-6 max-w-7xl mx-auto space-y-5">
      {/* Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => router.push('/admin/disputes')}
            className="w-9 h-9 rounded-xl border border-slate-200 hover:bg-slate-50 flex items-center justify-center text-slate-600 cursor-pointer"
            title="Quay lại danh sách"
          >
            <span className="material-symbols-outlined text-lg">arrow_back</span>
          </button>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-base font-bold text-slate-900">
                Hồ Sơ Trọng Tài Khiếu Nại — #{dispute.orderCode}
              </h1>
              <BookFormatBadge format={d.format} bookTitle={d.bookTitle} />
            </div>
            <p className="text-xs text-slate-500 font-mono">Mã tranh chấp: {dispute.disputeId}</p>
          </div>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold ${
            dispute.isFinalized
              ? 'bg-emerald-50 text-emerald-700'
              : 'bg-amber-50 text-amber-800'
          }`}
        >
          <span className={`w-1.5 h-1.5 rounded-full ${dispute.isFinalized ? 'bg-emerald-500' : 'bg-amber-500'}`} />
          {dispute.isFinalized ? 'Đã ban hành phán quyết' : 'Đang chờ phán quyết sàn'}
        </span>
      </div>

      {/* 2-Column Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left Column: Product + Buyer vs Seller Evidence */}
        <div className="lg:col-span-7 space-y-4">
          {/* Product Card */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4 flex items-center justify-between gap-4 shadow-2xs">
            <div className="flex items-center gap-3">
              {dispute.bookCoverUrl ? (
                <img
                  src={dispute.bookCoverUrl}
                  alt={dispute.bookTitle || 'Book'}
                  className="w-12 h-16 object-cover rounded-lg border border-slate-200 shrink-0"
                />
              ) : (
                <div className="w-12 h-16 rounded-lg bg-slate-100 flex items-center justify-center text-slate-400">
                  <span className="material-symbols-outlined">menu_book</span>
                </div>
              )}
              <div>
                <div className="text-[11px] font-bold uppercase text-slate-400">Sản phẩm tranh chấp</div>
                <div className="text-sm font-bold text-slate-900">{dispute.bookTitle || 'Sách HUKI'}</div>
                <div className="text-xs text-slate-500 mt-0.5">
                  Gian hàng: <strong className="text-slate-700">{dispute.storeName || dispute.storeId}</strong> • Khách hàng:{' '}
                  <strong className="text-slate-700">{dispute.customerName || dispute.buyerId}</strong>
                </div>
              </div>
            </div>
            <div className="text-right shrink-0">
              <div className="text-[11px] text-slate-500">Giá trị đơn</div>
              <div className="text-sm font-bold text-emerald-700 font-mono">
                {(d.targetSellerOrder?.grandTotal || d.orderGrandTotal || 0).toLocaleString('vi-VN')} đ
              </div>
            </div>
          </div>

          {/* Buyer Evidence */}
          <div className="bg-white rounded-2xl border border-sky-200 p-5 space-y-3 shadow-2xs">
            <div className="flex items-center justify-between border-b border-sky-100 pb-2.5">
              <span className="inline-flex items-center gap-2 text-xs font-bold text-sky-900">
                <span className="material-symbols-outlined text-lg text-sky-600">person</span>
                Chứng Cứ Phía Người Mua (Buyer)
              </span>
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-sky-50 text-sky-700">
                {dispute.resolution === 'REFUND' ? 'Yêu cầu hoàn tiền 100%' : 'Yêu cầu đổi hàng mới'}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-sky-50/50 border border-sky-100 text-xs text-slate-800">
              <div className="text-[11px] font-bold text-slate-500 mb-1">Lý do khiếu nại:</div>
              <p className="leading-relaxed">{d.description || custEv.notes || custEv.note || custEv.reason || 'Không có mô tả chi tiết'}</p>
            </div>
            {custImages.length > 0 && (
              <div>
                <div className="text-[11px] font-bold text-slate-500 mb-1.5">Hình ảnh đính kèm ({custImages.length}):</div>
                <div className="flex flex-wrap gap-2">
                  {custImages.map((imgUrl, idx) => (
                    <a key={idx} href={imgUrl} target="_blank" rel="noreferrer" className="block w-20 h-20 rounded-xl overflow-hidden border border-sky-200 bg-slate-50 hover:opacity-90">
                      <img src={imgUrl} alt={`Buyer ${idx + 1}`} className="w-full h-full object-cover" />
                    </a>
                  ))}
                </div>
              </div>
            )}
            {custEv.videoUrl && (
              <a href={custEv.videoUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-xs font-bold text-sky-700 hover:underline">
                <span className="material-symbols-outlined text-base">videocam</span>
                Mở video mở hộp của Buyer
              </a>
            )}
          </div>

          {/* Seller Evidence */}
          <div className="bg-white rounded-2xl border border-amber-200 p-5 space-y-3 shadow-2xs">
            <div className="flex items-center justify-between border-b border-amber-100 pb-2.5">
              <span className="inline-flex items-center gap-2 text-xs font-bold text-amber-900">
                <span className="material-symbols-outlined text-lg text-amber-600">storefront</span>
                Phản Biện Phía Người Bán (Seller)
              </span>
            </div>
            <div className="p-3 rounded-xl bg-amber-50/50 border border-amber-100 text-xs text-slate-800">
              <div className="text-[11px] font-bold text-slate-500 mb-1">Nội dung phản biện:</div>
              <p className="leading-relaxed">{sellerEv.reason || sellerEv.notes || sellerEv.note || sellerEv.message || 'Shop chưa gửi nội dung phản biện chi tiết'}</p>
            </div>
            {sellerImages.length > 0 && (
              <div>
                <div className="text-[11px] font-bold text-slate-500 mb-1.5">Hình ảnh đối chứng ({sellerImages.length}):</div>
                <div className="flex flex-wrap gap-2">
                  {sellerImages.map((imgUrl, idx) => (
                    <a key={idx} href={imgUrl} target="_blank" rel="noreferrer" className="block w-20 h-20 rounded-xl overflow-hidden border border-amber-200 bg-slate-50 hover:opacity-90">
                      <img src={imgUrl} alt={`Seller ${idx + 1}`} className="w-full h-full object-cover" />
                    </a>
                  ))}
                </div>
              </div>
            )}
            {sellerEv.videoUrl && (
              <a href={sellerEv.videoUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-700 hover:underline">
                <span className="material-symbols-outlined text-base">videocam</span>
                Mở video đóng gói của Shop
              </a>
            )}
          </div>
        </div>

        {/* Right Column: Arbitration Ruling Form */}
        <div className="lg:col-span-5">
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs sticky top-5 space-y-4">
            <h2 className="text-sm font-bold text-slate-900 border-b border-slate-100 pb-3 flex items-center gap-2">
              <span className="material-symbols-outlined text-lg text-[#003B2B]">gavel</span>
              Phán Quyết Trọng Tài Sàn (POL-12)
            </h2>

            {dispute.isFinalized ? (
              <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 space-y-2">
                <div className="font-bold">Phán quyết đã ban hành: {dispute.ruling || dispute.currentStatus}</div>
                {dispute.rulingNotes && <p className="bg-white p-2.5 rounded-lg border border-emerald-100">{dispute.rulingNotes}</p>}
              </div>
            ) : (
              <form onSubmit={handleArbitrate} className="space-y-4">
                <div className="space-y-2">
                  <label className="text-xs font-bold text-slate-700 block">Chọn phán quyết *</label>
                  <div className="space-y-2">
                    {RULING_OPTIONS.map((opt) => (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => setSelectedRuling(opt.key)}
                        className={`w-full p-3 rounded-xl border text-left transition-all cursor-pointer ${
                          selectedRuling === opt.key
                            ? 'border-[#003B2B] bg-emerald-50/50 ring-1 ring-[#003B2B]'
                            : 'border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        <div className="text-xs font-bold text-slate-900">{opt.label}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">{opt.desc}</div>
                      </button>
                    ))}
                  </div>
                </div>

                {selectedRuling === 'PARTIAL_SETTLEMENT' && (
                  <div className="p-3 rounded-xl bg-purple-50 border border-purple-200 space-y-1.5 text-xs">
                    <label className="font-bold text-purple-900 block">Tỷ lệ hoàn tiền cho Buyer (%): {refundPercentage}%</label>
                    <input
                      type="range"
                      min={10}
                      max={90}
                      step={5}
                      value={refundPercentage}
                      onChange={(e) => setRefundPercentage(Number(e.target.value))}
                      className="w-full accent-purple-700"
                    />
                  </div>
                )}

                <div>
                  <label className="text-xs font-bold text-slate-700 block mb-1.5">Căn cứ pháp lý &amp; Ghi chú thẩm định *</label>
                  <textarea
                    rows={4}
                    value={rulingNotes}
                    onChange={(e) => setRulingNotes(e.target.value)}
                    placeholder="Nhập căn cứ đối chiếu chứng cứ giữa Buyer và Seller..."
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs focus:outline-none focus:border-[#003B2B] resize-none"
                  />
                </div>

                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="w-full py-2.5 rounded-xl bg-[#003B2B] hover:bg-[#00241A] text-white text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
                >
                  {isSubmitting ? 'Đang ban hành phán quyết...' : 'Ban Hành Phán Quyết'}
                </button>
              </form>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
