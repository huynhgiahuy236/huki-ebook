import { bannerApi, BannerData } from '@/ui/api/bannerApi';
import { sanitizeImageUrl } from '@/ui/utils/imageUtils';

export type BannerSlot = 'HERO_SLIDER' | 'SUB_TOP' | 'SUB_BOTTOM';

export const SLOT_SPECS: Record<
  BannerSlot,
  {
    label: string;
    shortLabel: string;
    sizeHint: string;
    aspectNote: string;
    pillColor: string;
    icon: string;
  }
> = {
  HERO_SLIDER: {
    label: 'Banner Chính (Slider Giữa)',
    shortLabel: 'Slider Chính',
    sizeHint: '1200 × 600 px (Tỉ lệ 2:1)',
    aspectNote: 'Hiển thị full khung ở Slider trung tâm Trang Chủ',
    pillColor: 'bg-emerald-100 text-emerald-800',
    icon: 'view_carousel',
  },
  SUB_TOP: {
    label: 'Banner Phụ Trên (Cột Phải)',
    shortLabel: 'Phụ Trên',
    sizeHint: '600 × 280 px (Tỉ lệ ~2.1:1)',
    aspectNote: 'Khối banner trên ở cột phải Trang Chủ (tối đa 1 banner active)',
    pillColor: 'bg-sky-100 text-sky-800',
    icon: 'vertical_align_top',
  },
  SUB_BOTTOM: {
    label: 'Banner Phụ Dưới (Cột Phải)',
    shortLabel: 'Phụ Dưới',
    sizeHint: '600 × 280 px (Tỉ lệ ~2.1:1)',
    aspectNote: 'Khối banner dưới ở cột phải Trang Chủ (tối đa 1 banner active)',
    pillColor: 'bg-amber-100 text-amber-800',
    icon: 'vertical_align_bottom',
  },
};

export interface MarketingBanner {
  id: string;
  title: string;
  subtitle: string;
  link: string;
  badge: string;
  bgImage: string;
  status: 'active' | 'hidden';
  clicks: number;
  order: number;
  slot?: BannerSlot;
  startDate?: string | null;
  endDate?: string | null;
}

export const DEFAULT_BANNERS: MarketingBanner[] = [
  {
    id: 'e0000001-0000-4000-8000-000000000001',
    title: 'Tuần Lễ Văn Học Kinh Điển & Tinh Hoa Tri Thức 2026',
    subtitle: 'Giảm đến 40% cho tất cả tuyệt tác văn chương thế giới',
    link: '/books?category=van-hoc',
    badge: 'ĐẠI HỘI SÁCH',
    bgImage: '/banners/hero-library.jpg',
    status: 'active',
    clicks: 0,
    order: 1,
    slot: 'HERO_SLIDER',
  },
  {
    id: 'e0000002-0000-4000-8000-000000000002',
    title: 'Hội Sách Bản Quyền Alpha Books x HUKI',
    subtitle: 'Tặng ngay Ebook DRM độc quyền khi đặt trước sách in',
    link: '/shop/alpha-books',
    badge: 'ƯU ĐÃI ĐỘC QUYỀN',
    bgImage: '/banners/hero-podium.jpg',
    status: 'active',
    clicks: 0,
    order: 2,
    slot: 'HERO_SLIDER',
  },
  {
    id: 'e0000003-0000-4000-8000-000000000003',
    title: 'Kỷ Nguyên Sách Hybrid: Đọc Ngay Khi Chờ Giao',
    subtitle: 'Trải nghiệm sách giấy liền tay, đọc số tức thì',
    link: '/books?format=hybrid',
    badge: 'TÍNH NĂNG MỚI',
    bgImage: '/banners/sub-hybrid.jpg',
    status: 'active',
    clicks: 0,
    order: 3,
    slot: 'HERO_SLIDER',
  },
];

export const PRESET_BACKGROUNDS = [
  { label: 'Thư Viện Cổ Điển', url: '/banners/hero-library.jpg' },
  { label: 'Bục Sách Sang Trọng', url: '/banners/hero-podium.jpg' },
  { label: 'Kỷ Nguyên Sách Hybrid', url: '/banners/sub-hybrid.jpg' },
  { label: 'Năng Lượng Tri Thức', url: '/banners/sub-atomic.jpg' },
];

export const LINK_OPTION_GROUPS = [
  {
    group: 'Trang Chính & Chiến Dịch Toàn Sàn',
    options: [
      { label: 'Trang Chủ HUKI EBOOK', value: '/' },
      { label: 'Tất Cả Sách', value: '/books' },
      { label: 'Flash Sale Giờ Vàng', value: '/flash-sale' },
      { label: 'Sách Bán Chạy Nhất', value: '/books?sort=bestseller' },
      { label: 'Sách Mới Phát Hành', value: '/books?sort=newest' },
      { label: 'Sách Đang Giảm Giá Sâu', value: '/books?filter=discount' },
    ],
  },
  {
    group: 'Thể Loại Sách Tuyển Chọn',
    options: [
      { label: 'Văn Học & Tiểu Thuyết', value: '/books?category=van-hoc' },
      { label: 'Kinh Tế & Khởi Nghiệp', value: '/books?category=kinh-te' },
      { label: 'Tâm Lý & Kỹ Năng Sống', value: '/books?category=tam-ly-ky-nang' },
      { label: 'Thiếu Nhi & Tuổi Mới Lớn', value: '/books?category=thieu-nhi' },
      { label: 'Khoa Học & Công Nghệ', value: '/books?category=khoa-hoc-cong-nghe' },
      { label: 'Lịch Sử & Triết Học', value: '/books?category=lich-su' },
      { label: 'Ngoại Ngữ & Từ Điển', value: '/books?category=ngoai-ngu' },
      { label: 'Nghệ Thuật & Đời Sống', value: '/books?category=nghe-thuat-doi-song' },
    ],
  },
  {
    group: 'Định Dạng & Trải Nghiệm Đọc',
    options: [
      { label: 'Sách Điện Tử Ebook DRM', value: '/books?format=ebook' },
      { label: 'Kỷ Nguyên Sách Hybrid (Giấy + Ebook)', value: '/books?format=hybrid' },
      { label: 'Sách Giấy Truyền Thống', value: '/books?format=physical' },
      { label: 'Sách Nói AI Audio Book', value: '/books?format=audio' },
    ],
  },
  {
    group: 'Gian Hàng NXB & Nhà Bán Hàng',
    options: [
      { label: 'Gian Hàng Alpha Books', value: '/shop/alpha-books' },
      { label: 'Gian Hàng NXB Trẻ', value: '/shop/nxb-tre' },
      { label: 'Gian Hàng NXB Kim Đồng', value: '/shop/nxb-kim-dong' },
      { label: 'Gian Hàng Nhã Nam', value: '/shop/nha-nam' },
      { label: 'Gian Hàng First News Trí Việt', value: '/shop/first-news' },
    ],
  },
  {
    group: 'Cộng Đồng & Tiện Ích Độc Giả',
    options: [
      { label: 'Cộng Đồng Độc Giả HUKI', value: '/community' },
      { label: 'Bảng Xếp Hạng Độc Giả', value: '/community/leaderboard' },
      { label: 'Kho Tủ Sách Cá Nhân', value: '/library' },
      { label: 'Săn Mã Giảm Giá & Voucher', value: '/vouchers' },
    ],
  },
];

export function toLocalDateTimeInput(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function toIsoDateOrNull(localStr?: string): string | null {
  if (!localStr || !localStr.trim()) return null;
  const d = new Date(localStr);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

export function resolveBannerSlot(banner: Pick<MarketingBanner, 'slot' | 'order'>): BannerSlot {
  if (banner.slot) return banner.slot;
  if (banner.order === 101) return 'SUB_TOP';
  if (banner.order === 102) return 'SUB_BOTTOM';
  return 'HERO_SLIDER';
}

export function mapBackendBanner(b: BannerData, idx: number): MarketingBanner {
  const pos = b.position || idx + 1;
  const slot: BannerSlot = pos === 101 ? 'SUB_TOP' : pos === 102 ? 'SUB_BOTTOM' : 'HERO_SLIDER';
  return {
    id: b.id,
    title: b.title,
    subtitle: '',
    badge: slot === 'HERO_SLIDER' ? `SLIDER #${pos}` : slot === 'SUB_TOP' ? 'PHỤ TRÊN' : 'PHỤ DƯỚI',
    link: b.link || '/books',
    bgImage: sanitizeImageUrl(b.image) || '/banners/hero-library.jpg',
    status: b.isActive ? 'active' : 'hidden',
    clicks: b.clicks || 0,
    order: pos,
    slot,
    startDate: b.startDate || null,
    endDate: b.endDate || null,
  };
}

export function broadcastMarketingUpdate(updatedBanners: MarketingBanner[]) {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent('huki_marketing_updated', { detail: updatedBanners }));
  } catch {}
  try {
    const channel = new BroadcastChannel('huki_marketing_sync');
    channel.postMessage({ type: 'BANNERS_UPDATED', banners: updatedBanners });
    channel.close();
  } catch {}
}

export function saveBannersToLocalStorage(banners: MarketingBanner[]) {
  if (typeof window === 'undefined') return;
  try {
    const lightweight = banners.map((b) => ({
      ...b,
      bgImage:
        b.bgImage.startsWith('data:') && b.bgImage.length > 200_000
          ? '/banners/hero-library.jpg'
          : b.bgImage,
    }));
    localStorage.setItem('huki_admin_marketing_banners', JSON.stringify(lightweight));
  } catch (err) {
    console.warn('[AdminMarketing] LocalStorage quota exceeded, skipping offline cache:', err);
  }
}

export function recordBannerClick(bannerId: string) {
  if (!bannerId) return;
  bannerApi.trackClick(bannerId).catch(() => {});
  if (typeof window === 'undefined') return;
  try {
    const saved = localStorage.getItem('huki_admin_marketing_banners');
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed)) {
        const updated = parsed.map((b: MarketingBanner) =>
          b.id === bannerId ? { ...b, clicks: (Number(b.clicks) || 0) + 1 } : b
        );
        localStorage.setItem('huki_admin_marketing_banners', JSON.stringify(updated));
      }
    }
  } catch {}
  try {
    window.dispatchEvent(new CustomEvent('huki_banner_clicked', { detail: { bannerId } }));
  } catch {}
}
