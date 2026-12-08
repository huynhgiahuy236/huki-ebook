"use client";

import React, { useState, useEffect, useMemo, useRef } from "react";
import Link from "next/link";
import { useToast } from "../../context/ToastContext";
import { bannerApi } from "@/ui/api/bannerApi";
import { sanitizeImageUrl } from "@/ui/utils/imageUtils";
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
  recordBannerClick,
} from "./marketingTypes";

export type { BannerSlot, MarketingBanner };
export { SLOT_SPECS, DEFAULT_BANNERS, PRESET_BACKGROUNDS, LINK_OPTION_GROUPS, recordBannerClick };

type FilterTab = "ALL" | BannerSlot;

const FILTER_TABS: { key: FilterTab; label: string; icon: string }[] = [
  { key: "ALL", label: "Tất Cả Banner", icon: "apps" },
  { key: "HERO_SLIDER", label: "Slider Chính", icon: "view_carousel" },
  { key: "SUB_TOP", label: "Banner Phụ Trên", icon: "vertical_align_top" },
  { key: "SUB_BOTTOM", label: "Banner Phụ Dưới", icon: "vertical_align_bottom" },
];

function formatScheduleRange(startDate?: string | null, endDate?: string | null): string {
  const fmt = (iso: string) => {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    return d.toLocaleString("vi-VN", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  };
  if (startDate && endDate) return `${fmt(startDate)} → ${fmt(endDate)}`;
  if (startDate) return `Từ ${fmt(startDate)}`;
  if (endDate) return `Đến ${fmt(endDate)}`;
  return "";
}

export function AdminMarketingView() {
  const { showToast } = useToast();

  const [banners, setBanners] = useState<MarketingBanner[]>(() => {
    if (typeof window !== "undefined") {
      try {
        const saved = localStorage.getItem("huki_admin_marketing_banners");
        if (saved !== null) {
          const parsed = JSON.parse(saved);
          if (Array.isArray(parsed)) {
            return parsed.map((b: MarketingBanner) => ({
              ...b,
              clicks:
                b.clicks === 14280 || b.clicks === 9840 || b.clicks === 18450
                  ? 0
                  : Math.max(0, Number(b.clicks) || 0),
            }));
          }
        }
      } catch {
        // Fallback
      }
    }
    return DEFAULT_BANNERS;
  });

  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<FilterTab>("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 10;

  // Quick Schedule Modal state
  const [scheduleTarget, setScheduleTarget] = useState<MarketingBanner | null>(null);
  const [scheduleStart, setScheduleStart] = useState("");
  const [scheduleEnd, setScheduleEnd] = useState("");
  const [isSavingSchedule, setIsSavingSchedule] = useState(false);

  // Confirm Modal state (Delete or Replace Sub-banner)
  const skipConflictConfirmRef = useRef(false);
  const [marketingConfirm, setMarketingConfirm] = useState<{
    type: "REPLACE" | "DELETE" | "BULK_DELETE";
    title: string;
    description: string;
    confirmLabel: string;
    onConfirm: () => void;
  } | null>(null);

  useEffect(() => {
    saveBannersToLocalStorage(banners);
  }, [banners]);

  const syncBannersFromServer = async (showFeedback = false) => {
    try {
      const res: any = await bannerApi.getBanners();
      if (!res.success) {
        if (showFeedback) showToast?.("Không thể tải lại danh sách banner từ máy chủ.", "warning");
        return;
      }
      const items = Array.isArray(res.data) ? res.data : res.data?.items ?? [];
      if (Array.isArray(items)) {
        if (items.length > 0) {
          const backendBanners = items.map(mapBackendBanner);
          setBanners(backendBanners);
        } else {
          setBanners([]);
          if (typeof window !== "undefined") {
            try {
              localStorage.setItem("huki_admin_marketing_banners", JSON.stringify([]));
            } catch {}
          }
        }
        if (showFeedback) showToast?.("Đã đồng bộ dữ liệu banner mới nhất.", "success");
      }
    } catch (error) {
      console.error("[AdminMarketing] Failed to sync banners from the server.", error);
      if (showFeedback) showToast?.("Lỗi kết nối máy chủ khi tải banner.", "error");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let isSyncing = false;
    const runSync = async () => {
      if ((typeof document !== "undefined" && document.hidden) || isSyncing) return;
      isSyncing = true;
      await syncBannersFromServer(false);
      isSyncing = false;
    };

    void runSync();
    const timer = setInterval(() => void runSync(), 30_000);
    const onFocusOrVisible = () => {
      if (!document.hidden) void runSync();
    };
    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);

    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
    };
  }, []);

  useEffect(() => {
    const handleBannerClicked = (event: any) => {
      const bannerId = event?.detail?.bannerId;
      if (!bannerId) return;
      setBanners((prev) =>
        prev.map((b) => (b.id === bannerId ? { ...b, clicks: (b.clicks || 0) + 1 } : b))
      );
    };

    const handleStorageChange = (e: StorageEvent) => {
      if (e.key === "huki_admin_marketing_banners" && e.newValue) {
        try {
          const updated = JSON.parse(e.newValue);
          if (Array.isArray(updated)) setBanners(updated);
        } catch {}
      }
    };

    window.addEventListener("huki_banner_clicked", handleBannerClicked);
    window.addEventListener("storage", handleStorageChange);
    return () => {
      window.removeEventListener("huki_banner_clicked", handleBannerClicked);
      window.removeEventListener("storage", handleStorageChange);
    };
  }, []);

  // Stats
  const stats = useMemo(() => {
    const total = banners.length;
    const active = banners.filter((b) => b.status === "active").length;
    const hidden = total - active;
    const scheduled = banners.filter((b) => Boolean(b.startDate || b.endDate)).length;
    const totalClicks = banners.reduce((acc, b) => acc + (b.clicks || 0), 0);
    return { total, active, hidden, scheduled, totalClicks };
  }, [banners]);

  // Filtered & sorted banners
  const filteredBanners = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return banners
      .filter((b) => {
        const slot = resolveBannerSlot(b);
        if (activeTab !== "ALL" && slot !== activeTab) return false;
        if (!q) return true;
        return (
          b.title.toLowerCase().includes(q) ||
          b.link.toLowerCase().includes(q) ||
          b.id.toLowerCase().includes(q) ||
          SLOT_SPECS[slot].label.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => (a.order || 0) - (b.order || 0));
  }, [banners, activeTab, searchQuery]);

  useEffect(() => {
    setCurrentPage(1);
  }, [activeTab, searchQuery]);

  // Toggle Active / Hidden (with conflict check for SUB_TOP / SUB_BOTTOM)
  const executeToggleBanner = (target: MarketingBanner, nextActive: boolean) => {
    const slot = resolveBannerSlot(target);
    const isSub = slot === "SUB_TOP" || slot === "SUB_BOTTOM";
    let updatedList = [...banners];

    if (isSub && nextActive) {
      const conflict = banners.find(
        (b) => resolveBannerSlot(b) === slot && b.id !== target.id && b.status === "active"
      );
      if (conflict && !skipConflictConfirmRef.current) {
        setMarketingConfirm({
          type: "REPLACE",
          title: "Xác nhận thay thế banner phụ đang bật",
          description: `Vị trí "${SLOT_SPECS[slot].label}" hiện đang bật banner "${conflict.title}". Bật banner này sẽ tự động ẩn banner cũ.`,
          confirmLabel: "Bật & thay thế",
          onConfirm: () => {
            skipConflictConfirmRef.current = true;
            setMarketingConfirm(null);
            executeToggleBanner(target, true);
          },
        });
        return;
      }
      if (conflict) {
        skipConflictConfirmRef.current = false;
        updatedList = updatedList.map((b) =>
          b.id === conflict.id ? { ...b, status: "hidden" as const } : b
        );
        bannerApi.updateBanner(conflict.id, { isActive: false }).catch(() => {});
      }
    }
    skipConflictConfirmRef.current = false;

    bannerApi.updateBanner(target.id, { isActive: nextActive }).catch(() => {});
    const updated: MarketingBanner[] = updatedList.map((b) =>
      b.id === target.id ? { ...b, status: nextActive ? "active" : "hidden" } : b
    );
    setBanners(updated);
    broadcastMarketingUpdate(updated);
    showToast?.(
      nextActive ? `Đã bật banner "${target.title}"` : `Đã ẩn banner "${target.title}"`,
      "info"
    );
  };

  // Bulk Toggle
  const handleBulkToggle = (nextActive: boolean) => {
    if (selectedIds.length === 0) return;
    selectedIds.forEach((id) => {
      bannerApi.updateBanner(id, { isActive: nextActive }).catch(() => {});
    });
    const updated: MarketingBanner[] = banners.map((b) =>
      selectedIds.includes(b.id) ? { ...b, status: nextActive ? "active" : "hidden" } : b
    );
    setBanners(updated);
    broadcastMarketingUpdate(updated);
    showToast?.(
      `Đã ${nextActive ? "bật" : "ẩn"} ${selectedIds.length} banner đã chọn.`,
      "success"
    );
    setSelectedIds([]);
  };

  // Delete single banner
  const handleDeleteBanner = (banner: MarketingBanner) => {
    setMarketingConfirm({
      type: "DELETE",
      title: "Xác nhận xóa vĩnh viễn banner",
      description: `Bạn có chắc chắn muốn xóa banner "${banner.title}" khỏi hệ thống?`,
      confirmLabel: "Xóa vĩnh viễn",
      onConfirm: () => {
        setMarketingConfirm(null);
        bannerApi.deleteBanner(banner.id).catch((err) => {
          console.warn("[AdminMarketing] Delete API warning:", err);
        });
        const updated = banners.filter((b) => b.id !== banner.id);
        setBanners(updated);
        setSelectedIds((prev) => prev.filter((id) => id !== banner.id));
        broadcastMarketingUpdate(updated);
        showToast?.("Đã xóa banner khỏi hệ thống.", "success");
      },
    });
  };

  // Bulk Delete
  const handleBulkDelete = () => {
    if (selectedIds.length === 0) return;
    setMarketingConfirm({
      type: "BULK_DELETE",
      title: `Xóa ${selectedIds.length} banner đã chọn`,
      description: "Hành động này sẽ xóa vĩnh viễn các banner đang chọn khỏi hệ thống.",
      confirmLabel: `Xóa ${selectedIds.length} banner`,
      onConfirm: () => {
        setMarketingConfirm(null);
        selectedIds.forEach((id) => {
          bannerApi.deleteBanner(id).catch(() => {});
        });
        const updated = banners.filter((b) => !selectedIds.includes(b.id));
        setBanners(updated);
        setSelectedIds([]);
        broadcastMarketingUpdate(updated);
        showToast?.("Đã xóa các banner đã chọn.", "success");
      },
    });
  };

  // Quick Schedule Modal
  const openScheduleModal = (banner: MarketingBanner) => {
    setScheduleTarget(banner);
    setScheduleStart(toLocalDateTimeInput(banner.startDate));
    setScheduleEnd(toLocalDateTimeInput(banner.endDate));
  };

  const handleSaveSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!scheduleTarget) return;
    const startIso = toIsoDateOrNull(scheduleStart);
    const endIso = toIsoDateOrNull(scheduleEnd);
    if (startIso && endIso && new Date(endIso) <= new Date(startIso)) {
      showToast?.("Thời gian kết thúc phải sau thời gian bắt đầu!", "warning");
      return;
    }

    setIsSavingSchedule(true);
    try {
      const res = await bannerApi.updateBanner(scheduleTarget.id, {
        startDate: startIso,
        endDate: endIso,
      });
      if (!res.success) {
        showToast?.(res.error?.message || "Không thể lưu lịch hẹn giờ banner!", "error");
        return;
      }
      const updated = banners.map((b) =>
        b.id === scheduleTarget.id ? { ...b, startDate: startIso, endDate: endIso } : b
      );
      setBanners(updated);
      broadcastMarketingUpdate(updated);
      setScheduleTarget(null);
      showToast?.("Đã cập nhật lịch chạy banner thành công!", "success");
    } catch {
      showToast?.("Lỗi kết nối khi lưu lịch hẹn giờ!", "error");
    } finally {
      setIsSavingSchedule(false);
    }
  };

  const handleClearSchedule = async (banner: MarketingBanner) => {
    try {
      await bannerApi.updateBanner(banner.id, { startDate: null, endDate: null });
      const updated = banners.map((b) =>
        b.id === banner.id ? { ...b, startDate: null, endDate: null } : b
      );
      setBanners(updated);
      broadcastMarketingUpdate(updated);
      showToast?.("Đã hủy lịch hẹn giờ banner.", "info");
    } catch {
      showToast?.("Không thể hủy lịch hẹn giờ.", "error");
    }
  };

  const totalItems = filteredBanners.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedBanners = filteredBanners.slice((safePage - 1) * pageSize, safePage * pageSize);

  return (
    <div className="space-y-4 w-full max-w-[1600px] mx-auto pb-16 animate-in fade-in duration-200">
      {/* 1. HEADER CARD */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-4 rounded-2xl border border-slate-200 shadow-2xs">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <span className="material-symbols-outlined text-[#003B2B] text-2xl">campaign</span>
            <h1 className="text-xl font-bold text-slate-900 tracking-tight">
              Quản Lý Banner &amp; Tiếp Thị Trang Chủ
            </h1>
            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-black uppercase tracking-wider bg-emerald-100 text-emerald-800 border border-emerald-200">
              MARKETING HUB
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Kiểm soát bật/tắt banner trang chủ, hẹn giờ chiến dịch tự động và xem chi tiết hình ảnh từng vị trí.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {selectedIds.length > 0 && (
            <>
              <button
                type="button"
                onClick={() => handleBulkToggle(true)}
                className="flex items-center gap-1 px-3 py-2 bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-xl text-xs font-bold hover:bg-emerald-100 transition-colors cursor-pointer"
              >
                <span className="material-symbols-outlined text-[16px]">visibility</span>
                <span>Bật ({selectedIds.length})</span>
              </button>
              <button
                type="button"
                onClick={() => handleBulkToggle(false)}
                className="flex items-center gap-1 px-3 py-2 bg-slate-100 text-slate-700 border border-slate-200 rounded-xl text-xs font-bold hover:bg-slate-200 transition-colors cursor-pointer"
              >
                <span className="material-symbols-outlined text-[16px]">visibility_off</span>
                <span>Ẩn ({selectedIds.length})</span>
              </button>
              <button
                type="button"
                onClick={handleBulkDelete}
                className="flex items-center gap-1 px-3 py-2 bg-rose-50 text-rose-700 border border-rose-200 rounded-xl text-xs font-bold hover:bg-rose-100 transition-colors cursor-pointer"
              >
                <span className="material-symbols-outlined text-[16px]">delete</span>
                <span>Xóa ({selectedIds.length})</span>
              </button>
            </>
          )}

          <Link
            href="/admin/marketing/new"
            className="flex items-center gap-1.5 px-4 py-2 bg-[#003B2B] text-white rounded-xl text-xs font-bold hover:bg-[#00281D] transition-colors shadow-2xs active:scale-95"
          >
            <span className="material-symbols-outlined text-[17px]">add_photo_alternate</span>
            <span>Thêm Banner Mới</span>
          </Link>

          <button
            type="button"
            onClick={() => void syncBannersFromServer(true)}
            className="p-2 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-xl border border-slate-200 transition-colors cursor-pointer"
            title="Tải lại dữ liệu"
          >
            <span className="material-symbols-outlined text-[18px]">sync</span>
          </button>
        </div>
      </div>

      {/* 2. TOP STATS GRID (5 CARDS) */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <div className="bg-white p-3.5 rounded-2xl border border-slate-200 shadow-2xs flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-slate-100 flex items-center justify-center text-slate-700 shrink-0">
            <span className="material-symbols-outlined text-xl">view_carousel</span>
          </div>
          <div>
            <div className="text-lg font-black text-slate-900 leading-tight">{stats.total}</div>
            <div className="text-[11px] font-semibold text-slate-500">Tổng Banner</div>
          </div>
        </div>

        <div className="bg-white p-3.5 rounded-2xl border border-slate-200 shadow-2xs flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-50 flex items-center justify-center text-emerald-700 shrink-0">
            <span className="material-symbols-outlined text-xl">check_circle</span>
          </div>
          <div>
            <div className="text-lg font-black text-emerald-700 leading-tight">{stats.active}</div>
            <div className="text-[11px] font-semibold text-slate-500">Đang Bật (ON)</div>
          </div>
        </div>

        <div className="bg-white p-3.5 rounded-2xl border border-slate-200 shadow-2xs flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-rose-50 flex items-center justify-center text-rose-700 shrink-0">
            <span className="material-symbols-outlined text-xl">visibility_off</span>
          </div>
          <div>
            <div className="text-lg font-black text-rose-700 leading-tight">{stats.hidden}</div>
            <div className="text-[11px] font-semibold text-slate-500">Đang Ẩn (OFF)</div>
          </div>
        </div>

        <div className="bg-white p-3.5 rounded-2xl border border-slate-200 shadow-2xs flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-amber-50 flex items-center justify-center text-amber-700 shrink-0">
            <span className="material-symbols-outlined text-xl">alarm</span>
          </div>
          <div>
            <div className="text-lg font-black text-amber-700 leading-tight">{stats.scheduled}</div>
            <div className="text-[11px] font-semibold text-slate-500">Đang Hẹn Giờ</div>
          </div>
        </div>

        <div className="bg-white p-3.5 rounded-2xl border border-slate-200 shadow-2xs flex items-center gap-3 col-span-2 sm:col-span-1">
          <div className="w-10 h-10 rounded-xl bg-purple-50 flex items-center justify-center text-purple-700 shrink-0">
            <span className="material-symbols-outlined text-xl">ads_click</span>
          </div>
          <div>
            <div className="text-lg font-black text-purple-700 leading-tight">
              {stats.totalClicks.toLocaleString("vi-VN")}
            </div>
            <div className="text-[11px] font-semibold text-slate-500">Tổng Lượt Click</div>
          </div>
        </div>
      </div>

      {/* 3. FILTERS & SEARCH BAR */}
      <div className="bg-white p-3 rounded-2xl border border-slate-200 shadow-2xs flex flex-col md:flex-row items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 overflow-x-auto w-full md:w-auto pb-1 md:pb-0 scrollbar-none">
          {FILTER_TABS.map((tab) => {
            const isActive = activeTab === tab.key;
            const count =
              tab.key === "ALL"
                ? banners.length
                : banners.filter((b) => resolveBannerSlot(b) === tab.key).length;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveTab(tab.key)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-all shrink-0 cursor-pointer ${
                  isActive
                    ? "bg-[#003B2B] text-white shadow-2xs"
                    : "bg-slate-50 text-slate-600 hover:bg-slate-100 hover:text-slate-900 border border-slate-200/60"
                }`}
              >
                <span className="material-symbols-outlined text-[16px]">{tab.icon}</span>
                <span>{tab.label}</span>
                <span
                  className={`text-[10px] px-1.5 py-0.2 rounded-full font-extrabold ${
                    isActive ? "bg-white/20 text-white" : "bg-slate-200/80 text-slate-600"
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="relative w-full md:w-72 shrink-0">
          <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-lg">
            search
          </span>
          <input
            type="text"
            placeholder="Tìm theo tên banner, link đích..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-9 pr-3 py-1.5 text-xs rounded-xl bg-slate-50 border border-slate-200 focus:outline-none focus:border-[#003B2B] focus:bg-white transition-all"
          />
        </div>
      </div>

      {/* 4. DATA TABLE */}
      {loading && banners.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-14 bg-slate-100 animate-pulse rounded-xl" />
          ))}
        </div>
      ) : filteredBanners.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center text-slate-500">
          <span className="material-symbols-outlined text-4xl text-slate-300">image_search</span>
          <p className="text-sm font-bold text-slate-700 mt-2">Chưa có banner nào phù hợp</p>
          <p className="text-xs text-slate-400 mt-1">
            Thử đổi bộ lọc vị trí hoặc bấm &ldquo;Thêm Banner Mới&rdquo; để tạo chiến dịch.
          </p>
          <Link
            href="/admin/marketing/new"
            className="inline-flex items-center gap-1.5 mt-4 px-4 py-2 bg-[#003B2B] text-white rounded-xl text-xs font-bold hover:bg-[#00281D] transition-colors"
          >
            <span className="material-symbols-outlined text-[16px]">add_photo_alternate</span>
            <span>Thêm Banner Mới</span>
          </Link>
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#003B2B] text-white text-[11px] font-bold uppercase tracking-wider">
                  <th className="py-3.5 px-4 w-10 text-center">
                    <input
                      type="checkbox"
                      checked={
                        filteredBanners.length > 0 && selectedIds.length === filteredBanners.length
                      }
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedIds(filteredBanners.map((b) => b.id));
                        } else {
                          setSelectedIds([]);
                        }
                      }}
                      className="w-4 h-4 rounded border-white/40 cursor-pointer accent-emerald-500"
                    />
                  </th>
                  <th className="py-3.5 px-3 w-12 text-center">STT</th>
                  <th className="py-3.5 px-4">Banner &amp; Link Đích</th>
                  <th className="py-3.5 px-4 text-center">Vị Trí</th>
                  <th className="py-3.5 px-4 text-center">Trạng Thái</th>
                  <th className="py-3.5 px-4 text-center">Lượt Click</th>
                  <th className="py-3.5 px-4 text-center">Bật / Tắt</th>
                  <th className="py-3.5 px-4 text-right">Thao Tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {paginatedBanners.map((banner, idx) => {
                  const rowIndex = (safePage - 1) * pageSize + idx + 1;
                  const isSelected = selectedIds.includes(banner.id);
                  const slot = resolveBannerSlot(banner);
                  const slotSpec = SLOT_SPECS[slot];
                  const isActive = banner.status === "active";
                  const scheduleText = formatScheduleRange(banner.startDate, banner.endDate);
                  const safeImg = sanitizeImageUrl(banner.bgImage) || "/banners/hero-library.jpg";

                  return (
                    <tr
                      key={banner.id}
                      className={`transition-colors hover:bg-slate-50/80 ${
                        !isActive ? "bg-rose-50/25" : isSelected ? "bg-emerald-50/40" : ""
                      }`}
                    >
                      <td className="py-3.5 px-4 text-center">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedIds([...selectedIds, banner.id]);
                            } else {
                              setSelectedIds(selectedIds.filter((id) => id !== banner.id));
                            }
                          }}
                          className="w-4 h-4 rounded border-slate-300 text-[#003B2B] focus:ring-[#003B2B] cursor-pointer"
                        />
                      </td>

                      <td className="py-3.5 px-3 text-center font-medium text-slate-500">
                        {rowIndex}
                      </td>

                      <td className="py-3.5 px-4 max-w-md">
                        <div className="flex items-center gap-3">
                          <Link
                            href={`/admin/marketing/${encodeURIComponent(banner.id)}`}
                            className="w-20 h-10 rounded-lg overflow-hidden border border-slate-200 bg-slate-100 shrink-0 group relative block"
                            title="Bấm để xem ảnh chi tiết"
                          >
                            <img
                              src={safeImg}
                              alt={banner.title}
                              className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                            />
                          </Link>

                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <Link
                                href={`/admin/marketing/${encodeURIComponent(banner.id)}`}
                                className="font-bold text-slate-900 hover:text-[#003B2B] transition-colors line-clamp-1"
                              >
                                {banner.title}
                              </Link>
                              {slot === "HERO_SLIDER" && (
                                <span className="text-[10px] font-mono text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded">
                                  #{banner.order}
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-1 text-[11px] text-slate-500 mt-0.5 truncate">
                              <span className="material-symbols-outlined text-[13px] text-slate-400">
                                link
                              </span>
                              <span className="truncate font-mono">{banner.link || "/books"}</span>
                            </div>

                            {scheduleText && (
                              <div className="mt-1 inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-[10.5px] font-semibold">
                                <span className="material-symbols-outlined text-[13px] text-amber-600">
                                  alarm
                                </span>
                                <span>{scheduleText}</span>
                                <button
                                  type="button"
                                  onClick={() => handleClearSchedule(banner)}
                                  className="text-rose-700 hover:underline ml-1 cursor-pointer"
                                >
                                  Hủy
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      </td>

                      <td className="py-3.5 px-4 text-center whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold ${slotSpec.pillColor}`}
                        >
                          <span className="w-1.5 h-1.5 rounded-full bg-current opacity-70" />
                          <span>{slotSpec.shortLabel}</span>
                        </span>
                      </td>

                      <td className="py-3.5 px-4 text-center whitespace-nowrap">
                        {isActive ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200/70">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                            <span>Hoạt động</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200/70">
                            <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
                            <span>Đang ẩn</span>
                          </span>
                        )}
                      </td>

                      <td className="py-3.5 px-4 text-center whitespace-nowrap">
                        <span
                          className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                            banner.clicks > 0
                              ? "bg-purple-50 text-purple-700 border border-purple-200/70"
                              : "bg-slate-100 text-slate-600"
                          }`}
                        >
                          {(banner.clicks || 0).toLocaleString("vi-VN")} lượt
                        </span>
                      </td>

                      <td className="py-3.5 px-4 text-center whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => executeToggleBanner(banner, !isActive)}
                          className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                            isActive ? "bg-emerald-600" : "bg-rose-500"
                          }`}
                          title={
                            isActive
                              ? "Đang BẬT hiển thị (Bấm để ẩn)"
                              : "Đang ẨN (Bấm để bật hiển thị)"
                          }
                        >
                          <span
                            className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-sm ring-0 transition duration-200 ease-in-out ${
                              isActive ? "translate-x-5" : "translate-x-0"
                            }`}
                          />
                        </button>
                      </td>

                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openScheduleModal(banner)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-amber-900 bg-amber-50 hover:bg-amber-100 border border-amber-200/80 rounded-lg transition-colors cursor-pointer"
                          >
                            <span className="material-symbols-outlined text-[13px]">alarm</span>
                            <span>Hẹn Giờ</span>
                          </button>

                          <Link
                            href={`/admin/marketing/${encodeURIComponent(banner.id)}`}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-[#003B2B] bg-[#003B2B]/5 hover:bg-[#003B2B]/10 rounded-lg transition-colors"
                          >
                            <span className="material-symbols-outlined text-[13px]">
                              visibility
                            </span>
                            <span>Chi Tiết</span>
                          </Link>

                          <button
                            type="button"
                            onClick={() => handleDeleteBanner(banner)}
                            className="inline-flex items-center justify-center p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                            title="Xóa banner"
                          >
                            <span className="material-symbols-outlined text-[16px]">delete</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Pagination Footer */}
          {totalItems > pageSize && (
            <div className="flex flex-col sm:flex-row items-center justify-between gap-2 px-4 py-3 border-t border-slate-100 bg-slate-50/50 text-xs text-slate-600">
              <span>
                Hiển thị {(safePage - 1) * pageSize + 1}–
                {Math.min(safePage * pageSize, totalItems)} / {totalItems} banner
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                >
                  Trước
                </button>
                <span className="px-2 font-bold">
                  {safePage} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                  className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                >
                  Sau
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* QUICK SCHEDULE MODAL */}
      {scheduleTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-150">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-md overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 bg-slate-50/60">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-amber-600 text-xl">alarm</span>
                <h3 className="font-bold text-slate-900 text-sm">Hẹn Giờ Hiển Thị Banner</h3>
              </div>
              <button
                type="button"
                onClick={() => setScheduleTarget(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <span className="material-symbols-outlined text-lg">close</span>
              </button>
            </div>

            <form onSubmit={handleSaveSchedule} className="p-5 space-y-4 text-xs">
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80">
                <div className="font-bold text-slate-900 line-clamp-1">{scheduleTarget.title}</div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  {SLOT_SPECS[resolveBannerSlot(scheduleTarget)].label}
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Thời Gian Bắt Đầu (Tùy chọn)
                </label>
                <input
                  type="datetime-local"
                  value={scheduleStart}
                  onChange={(e) => setScheduleStart(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:outline-none focus:border-[#003B2B] text-xs"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Thời Gian Kết Thúc (Tùy chọn)
                </label>
                <input
                  type="datetime-local"
                  value={scheduleEnd}
                  onChange={(e) => setScheduleEnd(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:outline-none focus:border-[#003B2B] text-xs"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setScheduleTarget(null)}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-slate-600 font-bold hover:bg-slate-50 cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={isSavingSchedule}
                  className="px-4 py-2 rounded-xl bg-[#003B2B] text-white font-bold hover:bg-[#00281D] disabled:opacity-50 cursor-pointer"
                >
                  {isSavingSchedule ? "Đang lưu..." : "Lưu Lịch Hẹn"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CONFIRM MODAL */}
      <CountdownConfirmModal
        isOpen={Boolean(marketingConfirm)}
        onCancel={() => setMarketingConfirm(null)}
        onConfirm={() => marketingConfirm?.onConfirm()}
        title={marketingConfirm?.title || ""}
        description={marketingConfirm?.description || ""}
        confirmLabel={marketingConfirm?.confirmLabel || "Xác nhận"}
        countdownSeconds={marketingConfirm?.type === "REPLACE" ? 3 : 5}
      />
    </div>
  );
}
