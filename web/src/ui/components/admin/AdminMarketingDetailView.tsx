"use client";

import React, { useState, useEffect, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useToast } from "../../context/ToastContext";
import { bannerApi } from "@/ui/api/bannerApi";
import { compressImageToDataUrl, sanitizeImageUrl } from "@/ui/utils/imageUtils";
import CountdownConfirmModal from "../common/CountdownConfirmModal";
import {
  BannerSlot,
  MarketingBanner,
  SLOT_SPECS,
  DEFAULT_BANNERS,
  PRESET_BACKGROUNDS,
  LINK_OPTION_GROUPS,
  toLocalDateTimeInput,
  toIsoDateOrNull,
  resolveBannerSlot,
  mapBackendBanner,
  broadcastMarketingUpdate,
  saveBannersToLocalStorage,
} from "./marketingTypes";

interface AdminMarketingDetailViewProps {
  bannerId: string;
}

export function AdminMarketingDetailView({ bannerId }: AdminMarketingDetailViewProps) {
  const router = useRouter();
  const { showToast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const skipConflictConfirmRef = useRef(false);

  const isCreateMode = bannerId === "new";

  const [allBanners, setAllBanners] = useState<MarketingBanner[]>(() => {
    if (typeof window !== "undefined") {
      try {
        const saved = localStorage.getItem("huki_admin_marketing_banners");
        if (saved !== null) {
          const parsed = JSON.parse(saved);
          if (Array.isArray(parsed)) return parsed;
        }
      } catch {}
    }
    return DEFAULT_BANNERS;
  });

  const [loading, setLoading] = useState(!isCreateMode);
  const [notFound, setNotFound] = useState(false);
  const [currentBanner, setCurrentBanner] = useState<MarketingBanner | null>(null);

  // Preview state
  const [viewMode, setViewMode] = useState<"image" | "mockup">("image");
  const [previewDevice, setPreviewDevice] = useState<"desktop" | "mobile">("desktop");
  const [isLightboxOpen, setIsLightboxOpen] = useState(false);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);

  // Form state
  const [isUploadingImage, setIsUploadingImage] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [bannerForm, setBannerForm] = useState({
    title: "",
    link: "/books",
    bgImage: "/banners/hero-library.jpg",
    order: 1,
    slot: "HERO_SLIDER" as BannerSlot,
    startDate: "",
    endDate: "",
    isActive: true,
  });

  const [confirmModal, setConfirmModal] = useState<{
    type: "REPLACE" | "DELETE";
    title: string;
    description: string;
    confirmLabel: string;
    onConfirm: () => void;
  } | null>(null);

  const applyBannerToForm = (banner: MarketingBanner) => {
    const slot = resolveBannerSlot(banner);
    setCurrentBanner(banner);
    setBannerForm({
      title: banner.title,
      link: banner.link || "/books",
      bgImage: sanitizeImageUrl(banner.bgImage) || "/banners/hero-library.jpg",
      order: banner.order || 1,
      slot,
      startDate: toLocalDateTimeInput(banner.startDate),
      endDate: toLocalDateTimeInput(banner.endDate),
      isActive: banner.status === "active",
    });
  };

  useEffect(() => {
    if (isCreateMode) {
      const heroCount = allBanners.filter((b) => resolveBannerSlot(b) === "HERO_SLIDER").length;
      setBannerForm((prev) => ({
        ...prev,
        order: heroCount + 1,
      }));
      setLoading(false);
      return;
    }

    // Immediate local match while syncing from server
    const localMatch = allBanners.find((b) => b.id === bannerId);
    if (localMatch) {
      applyBannerToForm(localMatch);
    }

    let cancelled = false;
    const fetchBanner = async () => {
      try {
        const res: any = await bannerApi.getBanners();
        if (cancelled) return;
        if (res.success) {
          const items = Array.isArray(res.data) ? res.data : res.data?.items ?? [];
          if (Array.isArray(items)) {
            const mapped = items.map(mapBackendBanner);
            setAllBanners(mapped);
            saveBannersToLocalStorage(mapped);
            const found = mapped.find((b) => b.id === bannerId);
            if (found) {
              applyBannerToForm(found);
              setNotFound(false);
            } else if (!localMatch) {
              setNotFound(true);
            }
          }
        } else if (!localMatch) {
          setNotFound(true);
        }
      } catch {
        if (!localMatch && !cancelled) setNotFound(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void fetchBanner();
    return () => {
      cancelled = true;
    };
  }, [bannerId, isCreateMode]);

  // Reset natural size when image URL changes
  useEffect(() => {
    setNaturalSize(null);
  }, [bannerForm.bgImage]);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith("image/")) {
      showToast?.("Vui lòng chọn file hình ảnh hợp lệ (.JPG, .PNG, .WEBP)!", "error");
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      showToast?.("Dung lượng ảnh không được vượt quá 5 MB!", "warning");
      return;
    }

    setIsUploadingImage(true);
    try {
      const targetW = bannerForm.slot === "HERO_SLIDER" ? 1400 : 900;
      const targetH = bannerForm.slot === "HERO_SLIDER" ? 700 : 450;
      const compressed = await compressImageToDataUrl(file, targetW, targetH, 0.88);
      setBannerForm((prev) => ({ ...prev, bgImage: compressed }));
      showToast?.("Đã tải & tối ưu ảnh banner thành công!", "success");
    } catch {
      showToast?.("Không thể xử lý file ảnh, vui lòng thử ảnh khác!", "error");
    } finally {
      setIsUploadingImage(false);
    }
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const cleanTitle = bannerForm.title.trim();
    const cleanImage = sanitizeImageUrl(bannerForm.bgImage) || "/banners/hero-library.jpg";
    const cleanLink = bannerForm.link.trim() || "/books";

    if (!cleanTitle) {
      showToast?.("Vui lòng nhập tên chiến dịch / Alt banner!", "warning");
      return;
    }

    const startIso = toIsoDateOrNull(bannerForm.startDate);
    const endIso = toIsoDateOrNull(bannerForm.endDate);
    if (startIso && endIso && new Date(endIso) <= new Date(startIso)) {
      showToast?.("Thời gian kết thúc phải sau thời gian bắt đầu!", "warning");
      return;
    }

    const isSub = bannerForm.slot === "SUB_TOP" || bannerForm.slot === "SUB_BOTTOM";
    const finalPosition =
      bannerForm.slot === "SUB_TOP"
        ? 101
        : bannerForm.slot === "SUB_BOTTOM"
        ? 102
        : Math.max(1, Number(bannerForm.order) || 1);
    const slotLabel = SLOT_SPECS[bannerForm.slot].label;

    let updatedList = [...allBanners];
    if (isSub && bannerForm.isActive) {
      const existingConflict = allBanners.find(
        (b) =>
          resolveBannerSlot(b) === bannerForm.slot &&
          b.id !== (isCreateMode ? undefined : bannerId) &&
          b.status === "active"
      );
      if (existingConflict && !skipConflictConfirmRef.current) {
        setConfirmModal({
          type: "REPLACE",
          title: "Xác nhận thay thế banner đang kích hoạt",
          description: `Vị trí "${slotLabel}" hiện đã có banner "${existingConflict.title}". Thay thế sẽ tự động chuyển banner cũ sang trạng thái Ẩn.`,
          confirmLabel: "Thay thế banner",
          onConfirm: () => {
            skipConflictConfirmRef.current = true;
            setConfirmModal(null);
            void handleSubmit();
          },
        });
        return;
      }
      if (existingConflict) {
        skipConflictConfirmRef.current = false;
        updatedList = updatedList.map((b) =>
          b.id === existingConflict.id ? { ...b, status: "hidden" as const } : b
        );
        bannerApi.updateBanner(existingConflict.id, { isActive: false }).catch(() => {});
      }
    }
    skipConflictConfirmRef.current = false;

    setIsSubmitting(true);
    try {
      if (!isCreateMode) {
        const res = await bannerApi.updateBanner(bannerId, {
          title: cleanTitle,
          image: cleanImage,
          link: cleanLink,
          position: finalPosition,
          startDate: startIso,
          endDate: endIso,
          isActive: bannerForm.isActive,
        });
        if (!res.success) {
          showToast?.(res.error?.message || "Không thể lưu cập nhật banner lên máy chủ!", "error");
          return;
        }

        const updated: MarketingBanner[] = updatedList.map((b) =>
          b.id === bannerId
            ? {
                ...b,
                title: cleanTitle,
                subtitle: "",
                badge:
                  bannerForm.slot === "HERO_SLIDER"
                    ? `SLIDER #${finalPosition}`
                    : bannerForm.slot === "SUB_TOP"
                    ? "PHỤ TRÊN"
                    : "PHỤ DƯỚI",
                link: cleanLink,
                bgImage: cleanImage,
                status: bannerForm.isActive ? "active" : "hidden",
                order: finalPosition,
                slot: bannerForm.slot,
                startDate: startIso,
                endDate: endIso,
              }
            : b
        );
        setAllBanners(updated);
        saveBannersToLocalStorage(updated);
        broadcastMarketingUpdate(updated);
        const saved = updated.find((b) => b.id === bannerId);
        if (saved) setCurrentBanner(saved);
        showToast?.("Đã lưu thay đổi banner thành công!", "success");
      } else {
        const createRes = await bannerApi.createBanner({
          title: cleanTitle,
          image: cleanImage,
          link: cleanLink,
          position: finalPosition,
          scope: "HOMEPAGE",
          ...(startIso ? { startDate: startIso } : {}),
          ...(endIso ? { endDate: endIso } : {}),
        });
        if (!createRes.success) {
          showToast?.(createRes.error?.message || "Không thể tạo banner mới trên máy chủ!", "error");
          return;
        }

        const createdId =
          createRes.data?.id ||
          (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
            ? crypto.randomUUID()
            : `e0000000-0000-4000-8000-${Date.now().toString(16).padStart(12, "0")}`);

        if (!bannerForm.isActive && createRes.data?.id) {
          await bannerApi.updateBanner(createRes.data.id, { isActive: false }).catch(() => {});
        }

        const newBanner: MarketingBanner = {
          id: createdId,
          title: cleanTitle,
          subtitle: "",
          badge:
            bannerForm.slot === "HERO_SLIDER"
              ? `SLIDER #${finalPosition}`
              : bannerForm.slot === "SUB_TOP"
              ? "PHỤ TRÊN"
              : "PHỤ DƯỚI",
          link: cleanLink,
          bgImage: cleanImage,
          status: bannerForm.isActive ? "active" : "hidden",
          clicks: 0,
          order: finalPosition,
          slot: bannerForm.slot,
          startDate: startIso,
          endDate: endIso,
        };

        const updated = [newBanner, ...updatedList];
        setAllBanners(updated);
        saveBannersToLocalStorage(updated);
        broadcastMarketingUpdate(updated);
        showToast?.("Đã xuất bản banner mới lên trang chủ!", "success");
        router.push(`/admin/marketing/${encodeURIComponent(createdId)}`);
      }
    } catch (err: any) {
      showToast?.(err?.message || "Lỗi kết nối khi lưu banner!", "error");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = () => {
    if (isCreateMode) return;
    setConfirmModal({
      type: "DELETE",
      title: "Xác nhận xóa vĩnh viễn banner",
      description: `Bạn có chắc chắn muốn xóa banner "${bannerForm.title}" khỏi hệ thống?`,
      confirmLabel: "Xóa vĩnh viễn",
      onConfirm: () => {
        setConfirmModal(null);
        bannerApi.deleteBanner(bannerId).catch(() => {});
        const updated = allBanners.filter((b) => b.id !== bannerId);
        setAllBanners(updated);
        saveBannersToLocalStorage(updated);
        broadcastMarketingUpdate(updated);
        showToast?.("Đã xóa banner khỏi hệ thống.", "success");
        router.push("/admin/marketing");
      },
    });
  };

  if (loading) {
    return (
      <div className="space-y-4 w-full max-w-[1600px] mx-auto pb-16">
        <div className="h-20 bg-white rounded-2xl border border-slate-200 animate-pulse" />
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-7 h-96 bg-white rounded-2xl border border-slate-200 animate-pulse" />
          <div className="lg:col-span-5 h-96 bg-white rounded-2xl border border-slate-200 animate-pulse" />
        </div>
      </div>
    );
  }

  if (notFound) {
    return (
      <div className="w-full max-w-[1600px] mx-auto py-16">
        <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center">
          <span className="material-symbols-outlined text-5xl text-slate-300">broken_image</span>
          <h2 className="text-lg font-bold text-slate-900 mt-3">Không tìm thấy banner</h2>
          <p className="text-xs text-slate-500 mt-1">
            Banner này có thể đã bị xóa hoặc mã định danh không tồn tại.
          </p>
          <Link
            href="/admin/marketing"
            className="inline-flex items-center gap-1.5 mt-5 px-4 py-2 bg-[#003B2B] text-white rounded-xl text-xs font-bold hover:bg-[#00281D]"
          >
            <span className="material-symbols-outlined text-[16px]">arrow_back</span>
            <span>Quay lại danh sách Banner</span>
          </Link>
        </div>
      </div>
    );
  }

  const slotSpec = SLOT_SPECS[bannerForm.slot];
  const safeImg = sanitizeImageUrl(bannerForm.bgImage) || "/banners/hero-library.jpg";

  return (
    <div className="space-y-4 w-full max-w-[1600px] mx-auto pb-16 animate-in fade-in duration-200">
      {/* 1. HEADER BAR */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-4 rounded-2xl border border-slate-200 shadow-2xs">
        <div className="flex items-start sm:items-center gap-3">
          <Link
            href="/admin/marketing"
            className="p-2 rounded-xl border border-slate-200 text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition-colors shrink-0"
            title="Quay lại danh sách"
          >
            <span className="material-symbols-outlined text-[18px]">arrow_back</span>
          </Link>

          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight">
                {isCreateMode ? "Tạo & Xuất Bản Banner Mới" : bannerForm.title || "Chi Tiết Banner"}
              </h1>
              <span
                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold ${slotSpec.pillColor}`}
              >
                {slotSpec.shortLabel}
              </span>
              {bannerForm.isActive ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                  Đang Bật
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200">
                  <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
                  Đang Ẩn
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              {isCreateMode
                ? "Thiết lập hình ảnh, vị trí và xem trước trực quan trước khi xuất bản lên Trang Chủ."
                : `Mã Banner: ${bannerId} · ${slotSpec.sizeHint}`}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          {/* Quick Toggle in Header */}
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200">
            <span className="text-xs font-bold text-slate-700">Hiển thị:</span>
            <button
              type="button"
              onClick={() => setBannerForm((p) => ({ ...p, isActive: !p.isActive }))}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out ${
                bannerForm.isActive ? "bg-emerald-600" : "bg-rose-500"
              }`}
            >
              <span
                className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition duration-200 ease-in-out ${
                  bannerForm.isActive ? "translate-x-5" : "translate-x-0"
                }`}
              />
            </button>
          </div>

          {!isCreateMode && (
            <button
              type="button"
              onClick={handleDelete}
              className="flex items-center gap-1 px-3 py-2 rounded-xl border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 text-xs font-bold transition-colors cursor-pointer"
            >
              <span className="material-symbols-outlined text-[16px]">delete</span>
              <span>Xóa</span>
            </button>
          )}

          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => void handleSubmit()}
            className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#003B2B] hover:bg-[#00281D] text-white text-xs font-bold transition-colors shadow-2xs disabled:opacity-50 cursor-pointer"
          >
            <span className="material-symbols-outlined text-[17px]">
              {isSubmitting ? "hourglass_top" : "save"}
            </span>
            <span>
              {isSubmitting
                ? "Đang lưu..."
                : isCreateMode
                ? "Xuất Bản Banner"
                : "Lưu Thay Đổi"}
            </span>
          </button>
        </div>
      </div>

      {/* 2. MAIN 2-COLUMN CONTENT */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* LEFT COLUMN (7/12): FULL IMAGE VIEWER & MOCKUP PREVIEW */}
        <div className="lg:col-span-7 flex flex-col gap-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden flex-1 flex flex-col">
            {/* Viewer Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-slate-100 bg-slate-50/70">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setViewMode("image")}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                    viewMode === "image"
                      ? "bg-[#003B2B] text-white shadow-2xs"
                      : "bg-white text-slate-600 border border-slate-200 hover:bg-slate-100"
                  }`}
                >
                  <span className="material-symbols-outlined text-[15px]">image</span>
                  <span>Ảnh Gốc Chi Tiết</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("mockup")}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                    viewMode === "mockup"
                      ? "bg-[#003B2B] text-white shadow-2xs"
                      : "bg-white text-slate-600 border border-slate-200 hover:bg-slate-100"
                  }`}
                >
                  <span className="material-symbols-outlined text-[15px]">web</span>
                  <span>Mockup Trang Chủ</span>
                </button>
              </div>

              <div className="flex items-center gap-2">
                {viewMode === "mockup" && (
                  <div className="inline-flex rounded-xl bg-slate-200/70 p-0.5 text-[11px] font-bold">
                    <button
                      type="button"
                      onClick={() => setPreviewDevice("desktop")}
                      className={`px-2.5 py-1 rounded-lg cursor-pointer transition-all ${
                        previewDevice === "desktop"
                          ? "bg-white text-slate-900 shadow-2xs"
                          : "text-slate-600"
                      }`}
                    >
                      Desktop
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreviewDevice("mobile")}
                      className={`px-2.5 py-1 rounded-lg cursor-pointer transition-all ${
                        previewDevice === "mobile"
                          ? "bg-white text-slate-900 shadow-2xs"
                          : "text-slate-600"
                      }`}
                    >
                      Mobile
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => setIsLightboxOpen(true)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white border border-slate-200 text-slate-700 hover:bg-slate-100 text-[11px] font-bold cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[15px]">zoom_in</span>
                  <span>Phóng to</span>
                </button>
              </div>
            </div>

            {/* Viewer Canvas */}
            <div className="p-4 sm:p-5 bg-slate-50/40">
              {viewMode === "image" ? (
                <div className="space-y-3">
                  <div
                    onClick={() => setIsLightboxOpen(true)}
                    className={`w-full rounded-2xl overflow-hidden border border-slate-200 bg-[#003B2B]/5 shadow-sm relative group cursor-zoom-in ${
                      bannerForm.slot === "HERO_SLIDER" ? "aspect-[2/1]" : "aspect-[600/280]"
                    }`}
                  >
                    <img
                      src={safeImg}
                      alt={bannerForm.title || "Banner Preview"}
                      onLoad={(e) => {
                        const img = e.currentTarget;
                        if (img.naturalWidth && img.naturalHeight) {
                          setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
                        }
                      }}
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute bottom-3 right-3 px-2.5 py-1 rounded-lg bg-black/60 text-white text-[11px] font-semibold opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-1">
                      <span className="material-symbols-outlined text-[14px]">fullscreen</span>
                      <span>Bấm để xem toàn màn hình</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 px-1">
                    <div className="flex items-center gap-3">
                      <span>
                        <strong className="text-slate-700">Khuyến nghị:</strong> {slotSpec.sizeHint}
                      </span>
                      {naturalSize && (
                        <span>
                          <strong className="text-slate-700">Kích thước ảnh thật:</strong>{" "}
                          {naturalSize.w} × {naturalSize.h} px
                        </span>
                      )}
                    </div>
                    <span className="text-slate-400">{slotSpec.aspectNote}</span>
                  </div>
                </div>
              ) : previewDevice === "desktop" ? (
                <div className="rounded-2xl border border-slate-200 bg-[#FAF9F6] p-3">
                  <div className="grid grid-cols-12 gap-2.5 items-stretch">
                    {/* Mock Left Category Sidebar */}
                    <div className="col-span-3 bg-white rounded-xl border border-slate-200 p-2.5 flex flex-col justify-between text-[10px] text-slate-500">
                      <div className="space-y-1.5">
                        <div className="font-bold text-slate-700 pb-1 border-b border-slate-100 uppercase text-[9px]">
                          Danh Mục Sách
                        </div>
                        <div className="py-0.5">Kinh doanh &amp; Tech</div>
                        <div className="py-0.5">Tri thức &amp; Khoa học</div>
                        <div className="py-0.5">Tâm lý &amp; Kỹ năng</div>
                        <div className="py-0.5">Văn học</div>
                      </div>
                      <div className="mt-2 py-1 rounded-lg bg-slate-50 text-center font-bold text-[#003B2B] text-[9px]">
                        Khám Phá Kho Sách →
                      </div>
                    </div>

                    {/* Mock Center Hero Slider */}
                    <div
                      className={`col-span-6 rounded-xl overflow-hidden relative min-h-[180px] border-2 ${
                        bannerForm.slot === "HERO_SLIDER"
                          ? "border-emerald-500 ring-2 ring-emerald-500/20"
                          : "border-slate-200 opacity-70"
                      }`}
                    >
                      <img
                        src={
                          bannerForm.slot === "HERO_SLIDER" ? safeImg : "/banners/hero-library.jpg"
                        }
                        alt="Hero Mockup"
                        className="w-full h-full object-cover"
                      />
                      {bannerForm.slot === "HERO_SLIDER" && (
                        <span className="absolute top-2 left-2 px-2 py-0.5 rounded-full bg-emerald-600 text-white text-[9px] font-bold">
                          Đang xem vị trí này
                        </span>
                      )}
                    </div>

                    {/* Mock Right Sub-Banners */}
                    <div className="col-span-3 flex flex-col gap-2">
                      <div
                        className={`flex-1 rounded-xl overflow-hidden relative border-2 ${
                          bannerForm.slot === "SUB_TOP"
                            ? "border-sky-500 ring-2 ring-sky-500/20"
                            : "border-slate-200 opacity-70"
                        }`}
                      >
                        <img
                          src={bannerForm.slot === "SUB_TOP" ? safeImg : "/banners/sub-hybrid.jpg"}
                          alt="Sub Top Mockup"
                          className="w-full h-full object-cover"
                        />
                        {bannerForm.slot === "SUB_TOP" && (
                          <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-full bg-sky-600 text-white text-[8px] font-bold">
                            Phụ Trên
                          </span>
                        )}
                      </div>
                      <div
                        className={`flex-1 rounded-xl overflow-hidden relative border-2 ${
                          bannerForm.slot === "SUB_BOTTOM"
                            ? "border-amber-500 ring-2 ring-amber-500/20"
                            : "border-slate-200 opacity-70"
                        }`}
                      >
                        <img
                          src={
                            bannerForm.slot === "SUB_BOTTOM" ? safeImg : "/banners/sub-atomic.jpg"
                          }
                          alt="Sub Bottom Mockup"
                          className="w-full h-full object-cover"
                        />
                        {bannerForm.slot === "SUB_BOTTOM" && (
                          <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-full bg-amber-600 text-white text-[8px] font-bold">
                            Phụ Dưới
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="max-w-[360px] mx-auto rounded-2xl border-4 border-slate-800 bg-[#FAF9F6] p-2.5 shadow-lg">
                  <div className="w-full aspect-[2/1] rounded-xl overflow-hidden border border-slate-200">
                    <img src={safeImg} alt="Mobile Mockup" className="w-full h-full object-cover" />
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-1.5">
                    <div className="h-8 rounded-lg bg-white border border-slate-200" />
                    <div className="h-8 rounded-lg bg-white border border-slate-200" />
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Mini Metrics Strip */}
          {!isCreateMode && currentBanner && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="bg-white p-3.5 rounded-2xl border border-slate-200 shadow-2xs">
                <div className="text-[11px] font-semibold text-slate-500">Lượt Click</div>
                <div className="text-lg font-black text-purple-700 mt-0.5">
                  {(currentBanner.clicks || 0).toLocaleString("vi-VN")}
                </div>
              </div>
              <div className="bg-white p-3.5 rounded-2xl border border-slate-200 shadow-2xs">
                <div className="text-[11px] font-semibold text-slate-500">Vị Trí Hiển Thị</div>
                <div className="text-xs font-bold text-slate-900 mt-1">{slotSpec.shortLabel}</div>
              </div>
              <div className="bg-white p-3.5 rounded-2xl border border-slate-200 shadow-2xs">
                <div className="text-[11px] font-semibold text-slate-500">Thứ Tự Ưu Tiên</div>
                <div className="text-lg font-black text-slate-900 mt-0.5">#{bannerForm.order}</div>
              </div>
              <div className="bg-white p-3.5 rounded-2xl border border-slate-200 shadow-2xs">
                <div className="text-[11px] font-semibold text-slate-500">Link Đích</div>
                <div className="text-xs font-mono font-semibold text-[#003B2B] mt-1 truncate">
                  {bannerForm.link || "/books"}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* RIGHT COLUMN (5/12): EDIT FORM */}
        <form
          onSubmit={handleSubmit}
          className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 shadow-2xs p-5 flex flex-col justify-between gap-4 text-xs h-full"
        >
          <div className="space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-slate-100">
            <div className="flex items-center gap-2">
              <span className="material-symbols-outlined text-[#003B2B] text-xl">tune</span>
              <h2 className="font-bold text-slate-900 text-sm">Thông Tin &amp; Cấu Hình Banner</h2>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-bold text-slate-700 mb-1">
                Vị Trí (Slot) <span className="text-rose-500">*</span>
              </label>
              <select
                value={bannerForm.slot}
                onChange={(e) => {
                  const newSlot = e.target.value as BannerSlot;
                  const newOrder =
                    newSlot === "SUB_TOP"
                      ? 101
                      : newSlot === "SUB_BOTTOM"
                      ? 102
                      : bannerForm.order >= 100
                      ? 1
                      : bannerForm.order;
                  setBannerForm({ ...bannerForm, slot: newSlot, order: newOrder });
                }}
                className="w-full px-3 py-2 rounded-xl bg-white border border-slate-200 font-semibold text-slate-800 focus:border-[#003B2B] focus:outline-none cursor-pointer"
              >
                <option value="HERO_SLIDER">Banner Chính (Slider · 1200×600)</option>
                <option value="SUB_TOP">Banner Phụ Trên (600×280)</option>
                <option value="SUB_BOTTOM">Banner Phụ Dưới (600×280)</option>
              </select>
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">
                Thứ Tự {bannerForm.slot === "HERO_SLIDER" ? "(Slider #)" : "(Cố định)"}
              </label>
              <input
                type="text"
                inputMode="numeric"
                disabled={bannerForm.slot !== "HERO_SLIDER"}
                value={bannerForm.order === 0 ? "" : String(bannerForm.order)}
                onChange={(e) => {
                  const digits = e.target.value.replace(/\D/g, "");
                  if (!digits) {
                    setBannerForm({ ...bannerForm, order: 0 });
                    return;
                  }
                  const maxOrder = bannerForm.slot === "HERO_SLIDER" ? 99 : 102;
                  setBannerForm({ ...bannerForm, order: Math.min(maxOrder, Number(digits)) });
                }}
                onBlur={() => {
                  if (!bannerForm.order || bannerForm.order < 1) {
                    setBannerForm({ ...bannerForm, order: 1 });
                  }
                }}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:border-[#003B2B] focus:outline-none disabled:bg-slate-50 disabled:text-slate-400"
              />
            </div>
          </div>

          <div>
            <label className="block font-bold text-slate-700 mb-1">
              Tên Chiến Dịch / Alt Text <span className="text-rose-500">*</span>
            </label>
            <input
              type="text"
              required
              placeholder="Ví dụ: Flash Sale Giờ Vàng Giảm Đến 80%"
              value={bannerForm.title}
              onChange={(e) => setBannerForm({ ...bannerForm, title: e.target.value })}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:border-[#003B2B] focus:outline-none"
            />
          </div>

          <div>
            <label className="block font-bold text-slate-700 mb-1">Đường Dẫn Đích (Link)</label>
            <select
              value={
                LINK_OPTION_GROUPS.some((g) => g.options.some((o) => o.value === bannerForm.link))
                  ? bannerForm.link
                  : "__custom__"
              }
              onChange={(e) => {
                if (e.target.value !== "__custom__") {
                  setBannerForm({ ...bannerForm, link: e.target.value });
                }
              }}
              className="w-full px-3 py-2 rounded-xl bg-white border border-slate-200 focus:border-[#003B2B] focus:outline-none mb-2 cursor-pointer"
            >
              {LINK_OPTION_GROUPS.map((group) => (
                <optgroup key={group.group} label={group.group}>
                  {group.options.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label} ({opt.value})
                    </option>
                  ))}
                </optgroup>
              ))}
              <option value="__custom__">-- Nhập đường dẫn tùy chỉnh bên dưới --</option>
            </select>
            <input
              type="text"
              placeholder="/books?category=..."
              value={bannerForm.link}
              onChange={(e) => setBannerForm({ ...bannerForm, link: e.target.value })}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono text-[11px] focus:border-[#003B2B] focus:outline-none"
            />
          </div>

          {/* Image Upload & Presets */}
          <div className="space-y-2.5 pt-1">
            <div className="flex items-center justify-between">
              <label className="font-bold text-slate-700">Hình Ảnh Banner</label>
              <button
                type="button"
                disabled={isUploadingImage}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-50 text-[#003B2B] border border-emerald-200 font-bold hover:bg-emerald-100 transition-colors cursor-pointer"
              >
                <span className="material-symbols-outlined text-[15px]">upload</span>
                <span>{isUploadingImage ? "Đang tối ưu..." : "Tải Ảnh Từ Máy"}</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={handleFileUpload}
                className="hidden"
              />
            </div>

            <input
              type="text"
              placeholder="Hoặc dán URL ảnh (/banners/hero-library.jpg hoặc https://...)"
              value={bannerForm.bgImage}
              onChange={(e) => setBannerForm({ ...bannerForm, bgImage: e.target.value })}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono text-[11px] focus:border-[#003B2B] focus:outline-none"
            />

            <div className="grid grid-cols-4 gap-2">
              {PRESET_BACKGROUNDS.map((preset) => {
                const selected = bannerForm.bgImage === preset.url;
                return (
                  <button
                    key={preset.url}
                    type="button"
                    onClick={() => setBannerForm({ ...bannerForm, bgImage: preset.url })}
                    className={`rounded-xl overflow-hidden border-2 transition-all cursor-pointer text-left ${
                      selected
                        ? "border-[#003B2B] ring-2 ring-[#003B2B]/20"
                        : "border-slate-200 hover:border-slate-300"
                    }`}
                    title={preset.label}
                  >
                    <img src={preset.url} alt={preset.label} className="w-full h-10 object-cover" />
                  </button>
                );
              })}
            </div>
          </div>

          {/* Schedule */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div>
              <label className="block font-bold text-slate-700 mb-1">Ngày Bắt Đầu</label>
              <input
                type="datetime-local"
                value={bannerForm.startDate}
                onChange={(e) => setBannerForm({ ...bannerForm, startDate: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:border-[#003B2B] focus:outline-none"
              />
            </div>
            <div>
              <label className="block font-bold text-slate-700 mb-1">Ngày Kết Thúc</label>
              <input
                type="datetime-local"
                value={bannerForm.endDate}
                onChange={(e) => setBannerForm({ ...bannerForm, endDate: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:border-[#003B2B] focus:outline-none"
              />
            </div>
          </div>
          </div>

          <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-2 mt-auto">
            <Link
              href="/admin/marketing"
              className="px-4 py-2 rounded-xl border border-slate-200 text-slate-600 font-bold hover:bg-slate-50"
            >
              Quay lại
            </Link>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-5 py-2 rounded-xl bg-[#003B2B] hover:bg-[#00281D] text-white font-bold shadow-2xs disabled:opacity-50 cursor-pointer"
            >
              {isSubmitting
                ? "Đang lưu..."
                : isCreateMode
                ? "Xuất Bản Banner"
                : "Lưu Thay Đổi"}
            </button>
          </div>
        </form>
      </div>

      {/* FULLSCREEN LIGHTBOX */}
      {isLightboxOpen && (
        <div
          onClick={() => setIsLightboxOpen(false)}
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-150"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-w-6xl w-full flex flex-col items-center gap-3"
          >
            <div className="w-full flex items-center justify-between text-white text-xs">
              <div className="font-bold flex items-center gap-2">
                <span>{bannerForm.title || "Xem ảnh banner"}</span>
                {naturalSize && (
                  <span className="px-2 py-0.5 rounded-full bg-white/15 font-mono text-[11px]">
                    {naturalSize.w} × {naturalSize.h} px
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setIsLightboxOpen(false)}
                className="p-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-white cursor-pointer"
              >
                <span className="material-symbols-outlined text-lg">close</span>
              </button>
            </div>
            <img
              src={safeImg}
              alt={bannerForm.title || "Banner Fullscreen"}
              className="max-h-[82vh] w-auto max-w-full rounded-2xl shadow-2xl border border-white/15 object-contain"
            />
          </div>
        </div>
      )}

      {/* CONFIRM MODAL */}
      <CountdownConfirmModal
        isOpen={Boolean(confirmModal)}
        onCancel={() => setConfirmModal(null)}
        onConfirm={() => confirmModal?.onConfirm()}
        title={confirmModal?.title || ""}
        description={confirmModal?.description || ""}
        confirmLabel={confirmModal?.confirmLabel || "Xác nhận"}
        countdownSeconds={confirmModal?.type === "REPLACE" ? 3 : 5}
      />
    </div>
  );
}
