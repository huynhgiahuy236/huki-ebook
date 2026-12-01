"use client";

import React, { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCart } from '@/ui/context/CartContext';
import { useAuth } from '@/ui/context/AuthContext';
import { useToast } from '@/ui/context/ToastContext';
import EmptyState from '@/ui/components/common/EmptyState';
import BookCover from '@/ui/components/common/BookCover';
import { voucherApi } from '@/ui/api/voucherApi';
import { getCachedFlashSale, invalidateFlashSaleCache, preloadActiveFlashSales } from '@/ui/api/flashSaleApi';
import { useFlashSaleRealtimeSync } from '@/ui/hooks/useFlashSaleRealtimeSync';
import { tokenStorage } from '@/ui/api/tokenStorage';

/**
 * CartPage - Migrated to Next.js App Router
 * Uses backend pricing, vouchers, and cart context
 */


export default function CartPage() {
  const router = useRouter();
  const { isLoggedIn, user } = useAuth();
  const {
    cartItems = [],
    availableItems = [],
    unavailableItems = [],
    storeGroups = [],
    toggleCheckItem,
    toggleStoreCheck,
    toggleAll,
    updateQuantity,
    changeItemFormat,
    removeFromCart,
    addItem,
    clearUnavailableItems,
    fetchServerCart,
    checkedSubtotal = 0,
    checkedItemsCount = 0,
    allChecked = false,
    hasPhysicalItems = false,
    hasEbookItems = false,
  } = (useCart() || {}) as any;
  const { showToast } = useToast();

  const [savedItems, setSavedItems] = useState<any[]>([]);
  const [availableVouchers, setAvailableVouchers] = useState<any[]>([]);
  const [loadingVouchers, setLoadingVouchers] = useState(false);
  const [selectedVoucher, setSelectedVoucher] = useState<any>(null);
  const [showVoucherAccordion, setShowVoucherAccordion] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [flashSaleTick, setFlashSaleTick] = useState(0);

  useEffect(() => {
    preloadActiveFlashSales().then(() => setFlashSaleTick((t) => t + 1));
  }, []);

  const cartBookIds = useMemo(
    () => (cartItems || []).map((i: any) => String(i.bookId || i.id || '')).filter(Boolean),
    [cartItems]
  );

  useFlashSaleRealtimeSync({
    enabled: Boolean(isLoggedIn && cartBookIds.length > 0),
    bookIds: cartBookIds,
    onUpdate: () => {
      invalidateFlashSaleCache();
      preloadActiveFlashSales().then(() => setFlashSaleTick((t) => t + 1));
      fetchServerCart?.();
    },
  });

  useEffect(() => {
    const syncOnFocus = () => {
      if (document.visibilityState && document.visibilityState !== 'visible') return;
      invalidateFlashSaleCache();
      preloadActiveFlashSales().then(() => setFlashSaleTick((t) => t + 1));
      if (isLoggedIn) {
        fetchServerCart?.();
      }
    };
    window.addEventListener('focus', syncOnFocus);
    document.addEventListener('visibilitychange', syncOnFocus);
    return () => {
      window.removeEventListener('focus', syncOnFocus);
      document.removeEventListener('visibilitychange', syncOnFocus);
    };
  }, [isLoggedIn, fetchServerCart]);

  const isCartItemFlashSale = (item: any): boolean => {
    void flashSaleTick;
    if (item?.isFlashSale || String(item?.id || '').includes('flash-sale')) return true;
    const fs = getCachedFlashSale(item?.bookId || item?.id);
    if (!fs?.salePrice) return false;
    const fsFmt = String(fs.targetFormat || 'BOTH').toUpperCase();
    const itemFmt =
      item?.type === 'ebook'
        ? 'DIGITAL'
        : String(item?.format || '').toLowerCase().includes('combo')
          ? 'BOTH'
          : 'PAPER';
    if (fsFmt === 'BOTH') return itemFmt === 'BOTH';
    if (fsFmt === 'DIGITAL') return itemFmt === 'DIGITAL';
    return itemFmt === 'PAPER';
  };

  useEffect(() => {
    const loadVouchers = async () => {
      setLoadingVouchers(true);
      try {
        const hasToken = typeof window !== "undefined" && Boolean(tokenStorage.getAccessToken());
        const res = hasToken ? await voucherApi.getAvailableVouchers() : await voucherApi.getPlatformVouchers();
        if (res.success && Array.isArray(res.data)) {
          const platformVouchers = res.data
            .filter((v: any) => v.scope === 'PLATFORM')
            .map((v: any) => ({
              code: v.code,
              name: v.name,
              discount: v.value,
              minSpend: v.minOrderAmount || 0,
              desc: v.description || `Giảm ${v.value}${v.type === 'PERCENTAGE' ? '%' : 'đ'}`,
              badge: v.scope,
              type: v.type,
              maxDiscount: v.maxDiscountAmount,
            }));
          setAvailableVouchers(platformVouchers);
        }
      } catch (err) {
        console.warn('Failed to load vouchers:', err);
        setAvailableVouchers([]);
      } finally {
        setLoadingVouchers(false);
      }
    };
    loadVouchers();
  }, []);

  const checkedItems = (availableItems || []).filter((i: any) => i.checked);
  const productDiscount = checkedItems.reduce((acc: number, item: any) => {
    if (item.originalPrice && item.originalPrice > item.price) {
      return acc + (item.originalPrice - item.price) * item.quantity;
    }
    return acc;
  }, 0);
  const originalSubtotal = checkedItems.reduce((acc: number, item: any) => {
    const orig = (item.originalPrice && item.originalPrice > item.price) ? item.originalPrice : item.price;
    return acc + orig * item.quantity;
  }, 0);
  const voucherDiscount = useMemo(() => {
    if (!selectedVoucher) return 0;
    if (selectedVoucher.minSpend && checkedSubtotal < selectedVoucher.minSpend) return 0;
    if (selectedVoucher.type === "PERCENTAGE") {
      const calculated = Math.round((checkedSubtotal * (selectedVoucher.discount || 0)) / 100);
      if (selectedVoucher.maxDiscount && calculated > selectedVoucher.maxDiscount) return selectedVoucher.maxDiscount;
      return calculated;
    }
    return Math.min(selectedVoucher.discount || 0, checkedSubtotal);
  }, [selectedVoucher, checkedSubtotal]);
  const finalTotal = Math.max(0, checkedSubtotal - voucherDiscount);

  const handleMoveToCart = (item: any) => {
    setSavedItems((prev) => prev.filter((i) => i.id !== item.id));
    addItem({
      id: `saved-${item.id}-${Date.now()}`,
      bookId: item.bookId,
      title: item.title,
      slug: item.slug,
      author: item.author,
      publisher: item.publisher,
      storeId: item.storeId,
      format: item.format,
      price: item.price,
      quantity: 1,
      cover: item.cover,
      type: item.format?.toLowerCase().includes('ebook') ? 'ebook' : 'physical',
    });
    showToast({ title: 'Đã chuyển vào giỏ', message: `Đã chuyển "${item.title}" vào giỏ hàng của bạn!` }, 'success');
  };

  const handleSaveForLater = (item: any) => {
    removeFromCart(item.id);
    setSavedItems((prev) => [
      ...prev,
      {
        id: `saved-${Date.now()}`,
        bookId: item.bookId,
        title: item.title,
        slug: item.slug,
        author: item.author || 'Tác giả',
        publisher: item.publisher,
        storeId: item.storeId,
        format: item.format,
        price: item.price,
        cover: item.cover,
      },
    ]);
    showToast({ title: 'Đã lưu lại', message: `Đã lưu ấn phẩm "${item.title}" vào danh sách mua sau.` }, 'info');
  };

  const handleSelectVoucher = (voucher: any) => {
    setSelectedVoucher(voucher);
    setShowVoucherAccordion(false);
    showToast({ title: 'Đã chọn mã giảm giá', message: `Mã ${voucher.code} sẽ được áp dụng khi thanh toán` }, 'success');
  };

  const handleClearVoucher = () => {
    setSelectedVoucher(null);
    showToast({ title: 'Đã xóa mã giảm giá', message: 'Bạn có thể chọn mã khác khi thanh toán' }, 'info');
  };

  const handleCheckout = () => {
    if (checkedItemsCount === 0) {
      showToast({ title: 'Chưa chọn ấn phẩm', message: 'Vui lòng tích chọn ít nhất 1 ấn phẩm khả dụng để tiến hành đặt hàng.' }, 'warning');
      return;
    }

    // Shopee Policy: Chặn người bán tự đặt mua sản phẩm của chính mình
    const isSelfPurchase = checkedItems.some((item: any) => {
      const storeId = item.storeId || item.sellerId || item.businessId;
      return (
        (user?.business?.id && storeId === user.business.id) ||
        (user?.id && (storeId === user.id || item.sellerId === user.id))
      );
    });
    if (isSelfPurchase) {
      showToast({
        title: 'Không thể mua sản phẩm của chính mình',
        message: 'Bạn không thể đặt mua sản phẩm từ gian hàng của chính mình (chính sách Shopee). Vui lòng bỏ tích chọn các sản phẩm này.',
      }, 'error');
      return;
    }

    if (typeof window !== 'undefined') {
      sessionStorage.removeItem('huki_direct_checkout_item');
      if (selectedVoucher?.code) {
        sessionStorage.setItem('huki_cart_selected_voucher', JSON.stringify(selectedVoucher));
      } else {
        sessionStorage.removeItem('huki_cart_selected_voucher');
      }
    }

    // Guest: redirect to login first, then back to checkout
    if (!isLoggedIn) {
      const currentPath = '/checkout';
      sessionStorage.setItem('huki_login_redirect', currentPath);
      router.push('/auth/login?redirect=' + encodeURIComponent(currentPath));
      return;
    }

    router.push('/checkout');
  };

  return (
    <div className="w-full bg-[var(--theme-background,#F2FBF9)] text-[var(--theme-text,#1c1b1f)] min-h-screen pb-10 transition-colors duration-200">
      <div className="max-w-[1360px] mx-auto px-3 sm:px-5 lg:px-8 pt-3.5 sm:pt-4">
        {/* Breadcrumb */}
        <nav className="flex items-center gap-1.5 text-xs text-[var(--theme-text-muted,#49454f)] mb-3">
          <Link href="/" className="hover:text-[var(--theme-primary,#003B2B)] transition-colors flex items-center gap-1 font-medium">
            <span className="material-symbols-outlined text-[14px]">home</span>Trang chủ
          </Link>
          <span className="opacity-40">/</span>
          <Link href="/books" className="hover:text-[var(--theme-primary,#003B2B)] transition-colors font-medium">Sàn TMĐT Sách</Link>
          <span className="opacity-40">/</span>
          <span className="font-bold text-[var(--theme-text,#1c1b1f)]">Giỏ hàng</span>
        </nav>

        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-baseline justify-between border-b border-[var(--theme-border,#e8e5df)] pb-2.5 mb-4 gap-2">
          <div className="flex items-baseline gap-2.5">
            <h1 className="font-editorial text-xl sm:text-2xl font-extrabold text-[var(--theme-text,#1c1b1f)] tracking-tight">Giỏ Hàng</h1>
            <span className="text-xs text-[var(--theme-text-muted,#49454f)] font-medium">({availableItems.length} ấn phẩm · {checkedItemsCount} đã chọn)</span>
          </div>
          <Link href="/books" className="text-xs font-bold text-[var(--theme-primary,#003B2B)] flex items-center gap-1 self-start sm:self-auto group">
            <span className="material-symbols-outlined text-[15px] transition-transform group-hover:-translate-x-0.5">arrow_back</span>
            <span className="group-hover:underline">Tiếp tục mua sách</span>
          </Link>
        </div>

        {/* Benefits Banner */}
        {/* {!bannerDismissed && (
          <div className="mb-4 p-3 rounded-xl bg-gradient-to-r from-[var(--theme-secondary-subtle,#e0f2fe)]/80 via-[var(--theme-surface,#ffffff)] to-[var(--theme-secondary-subtle,#e0f2fe)]/40 border border-[var(--theme-primary,#003B2B)]/20 flex items-center justify-between gap-2.5 shadow-2xs">
            <div className="flex items-center gap-2.5">
              <span className="w-8 h-8 rounded-lg bg-[var(--theme-primary,#003B2B)] text-white flex items-center justify-center shrink-0 shadow-2xs">
                <span className="material-symbols-outlined text-[18px]">local_shipping</span>
              </span>
              <div>
                <span className="font-bold text-xs text-[var(--theme-text,#1c1b1f)] block">Đặc quyền Ebook & Miễn phí vận chuyển HUKI</span>
                <span className="text-[11.5px] text-[var(--theme-text-muted,#49454f)]">
                  {hasEbookItems && hasPhysicalItems ? 'Ebook số kích hoạt tức thì + Miễn phí vận chuyển cho đơn sách giấy từ 250.000đ.' : hasEbookItems ? 'Đơn hàng Ebook bản quyền DRM được miễn phí 100% chi phí vận chuyển.' : 'Miễn phí vận chuyển toàn quốc cho đơn sách giấy từ 250.000đ.'}
                </span>
              </div>
            </div>
            <button onClick={() => setBannerDismissed(true)} className="text-[var(--theme-text-muted,#49454f)] hover:text-[var(--theme-text,#1c1b1f)] p-1 rounded-md hover:bg-black/5 transition-colors cursor-pointer" title="Đóng thông báo">
              <span className="material-symbols-outlined text-[16px]">close</span>
            </button>
          </div>
        )} */}

        {cartItems.length === 0 ? (
          <EmptyState
            icon="shopping_cart_off"
            title="Giỏ hàng của bạn đang trống"
            description="Hàng ngàn tựa sách giá trị, Ebook bản quyền DRM và sách nói đang chờ bạn khám phá trên HUKI."
            actionText="Khám Phá Sách Ngay"
            actionLink="/books"
            actionIcon="menu_book"
            onAction={() => router.push('/books')}
          />
        ) : (
          <div className="grid grid-cols-12 gap-4 lg:gap-5 items-start">
            {/* Left Column */}
            <div className="col-span-12 lg:col-span-8 flex flex-col gap-3.5">
              {/* Select All Toolbar */}
              <div className="bg-[var(--theme-surface,#ffffff)] rounded-xl p-3 border border-[var(--theme-border,#e8e5df)] flex items-center justify-between text-xs font-semibold shadow-2xs">
                <label className="flex items-center gap-2 cursor-pointer select-none">
                  <input type="checkbox" checked={allChecked} onChange={(e) => toggleAll(e.target.checked)} className="w-4 h-4 rounded text-[var(--theme-primary,#003B2B)] focus:ring-[var(--theme-primary,#003B2B)] border-[var(--theme-border,#e8e5df)] cursor-pointer" />
                  <span>Chọn tất cả ({availableItems.length} ấn phẩm khả dụng)</span>
                </label>
                <div className="hidden sm:flex items-center justify-end gap-3.5 text-right text-[var(--theme-text-muted,#49454f)] text-[11.5px] shrink-0">
                  <span className="min-w-[75px]">Đơn giá</span>
                  <span className="w-[78px] text-center">Số lượng</span>
                  <span className="min-w-[85px]">Thành tiền</span>
                  <span className="w-7" />
                </div>
              </div>

              {/* Store Groups */}
              {storeGroups.map((store: any) => (
                <div key={store.id} className="bg-[var(--theme-surface,#ffffff)] rounded-xl border border-[var(--theme-border,#e8e5df)] shadow-2xs overflow-hidden">
                  <div className="bg-[var(--theme-secondary-subtle,#f0fdf4)]/50 px-3.5 py-2.5 border-b border-[var(--theme-border,#e8e5df)] flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <input type="checkbox" checked={(store.items || []).every((i: any) => i.checked)} onChange={(e) => toggleStoreCheck(store.id, e.target.checked)} className="w-4 h-4 shrink-0 rounded text-[var(--theme-primary,#003B2B)] focus:ring-[var(--theme-primary,#003B2B)] border-[var(--theme-border,#e8e5df)] cursor-pointer" />
                      <span className={`w-5 h-5 shrink-0 rounded ${store.tagBg} text-white text-[9px] font-bold flex items-center justify-center shadow-2xs`}>{store.tag}</span>
                      <span className="font-bold text-xs sm:text-[13px] text-[var(--theme-text,#1c1b1f)] flex items-center gap-1 min-w-0 max-w-[210px] sm:max-w-[360px] lg:max-w-[440px]">
                        <span className="truncate">{store.name}</span>
                        <span className="material-symbols-outlined !text-[14px] text-[var(--theme-primary,#003B2B)] shrink-0" style={{ fontSize: '14px' }} title="Gian hàng chính hãng">verified</span>
                      </span>
                      <span className="bg-[var(--theme-primary,#003B2B)]/10 text-[var(--theme-primary,#003B2B)] text-[10px] px-2 py-0.5 rounded-full font-semibold hidden sm:inline-flex shrink-0 whitespace-nowrap">{store.badge}</span>
                    </div>
                    <div className="flex items-center gap-3 shrink-0 whitespace-nowrap">
                      <span className="text-[11px] text-[var(--theme-text-muted,#49454f)] font-medium whitespace-nowrap">{(store.items || []).length} món</span>
                      <Link href={`/shop/${store.id}`} className="group text-[11px] font-bold text-[var(--theme-primary,#003B2B)] flex items-center gap-0.5 whitespace-nowrap">
                        <span className="group-hover:underline">Xem Shop</span>
                        <span className="material-symbols-outlined !text-[13px]" style={{ fontSize: '13px' }}>chevron_right</span>
                      </Link>
                    </div>
                  </div>

                  <div className="divide-y divide-[var(--theme-border,#e8e5df)]/40 p-2.5 sm:p-3.5">
                    {(store.items || []).map((item: any) => {
                      const bookPath = `/book/${item.slug || item.bookId || item.id}`;
                      const itemOriginalPrice = Number(item.originalPrice || item.price);
                      const hasProductDiscount = itemOriginalPrice > item.price;
                      return (
                        <div key={item.id} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 group">
                          <div className="flex items-start gap-2.5 flex-1 min-w-0">
                            <input type="checkbox" checked={item.checked} onChange={() => toggleCheckItem(item.id)} className="w-4 h-4 rounded text-[var(--theme-primary,#003B2B)] focus:ring-[var(--theme-primary,#003B2B)] border-[var(--theme-border,#e8e5df)] mt-1 cursor-pointer" />
                            <Link href={bookPath} className="w-14 h-20 min-w-[56px] max-w-[56px] aspect-[2/3] rounded-md overflow-hidden shrink-0 bg-neutral-100 border border-[var(--theme-border,#e8e5df)] shadow-2xs group-hover:opacity-90 transition-opacity block">
                              <BookCover className="w-full h-full object-cover shrink-0" title={item.title} src={item.cover} />
                            </Link>
                            <div className="flex flex-col gap-1 min-w-0 pr-2">
                              {hasProductDiscount && (() => {
                                const isFs = isCartItemFlashSale(item);
                                return (
                                  <span className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold border whitespace-nowrap w-fit ${
                                    isFs ? 'bg-rose-50 text-rose-600 border-rose-200' : 'bg-emerald-50 text-[#00875A] border-emerald-200'
                                  }`}>
                                    {isFs ? 'Flash Sale' : 'Giảm'} -{(itemOriginalPrice - item.price).toLocaleString('vi-VN')}đ
                                  </span>
                                );
                              })()}
                              <Link href={bookPath} className="font-bold text-xs text-[var(--theme-text,#1c1b1f)] hover:text-[var(--theme-primary,#003B2B)] transition-colors line-clamp-1 leading-snug">{item.title}</Link>
                              <span className="text-[11px] text-[var(--theme-text-muted,#49454f)]">Tác giả: {item.author}</span>
                              {item.stockWarning && (
                                <div className="mt-0.5 px-2 py-0.5 rounded text-[10.5px] font-bold flex items-center gap-1 bg-amber-50 text-amber-900 border border-amber-200">
                                  <span className="material-symbols-outlined text-[13px]">warning</span><span>{item.stockWarning}</span>
                                </div>
                              )}
                            </div>
                          </div>
                          {/* Center-right Fixed Format Badge (BUG-79) */}
                          <div className="pl-6 sm:pl-0 shrink-0">
                            {(() => {
                              const rawFmt = String(item.apiFormat || item.format || '').toUpperCase();
                              const isEbookFmt = item.type === 'ebook' || rawFmt === 'DIGITAL';
                              const isComboFmt = rawFmt === 'BOTH' || rawFmt.includes('COMBO') || rawFmt.includes('HYBRID');
                              const badgeLabel = isEbookFmt
                                ? 'Ebook'
                                : isComboFmt
                                  ? 'Combo Giấy + Ebook'
                                  : 'Sách giấy';
                              const badgeClass = isEbookFmt
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : isComboFmt
                                  ? 'bg-purple-50 text-purple-700 border-purple-200'
                                  : 'bg-slate-100 text-slate-700 border-slate-200';
                              return (
                                <span className={`inline-flex items-center px-2.5 py-1 rounded-lg text-[11px] font-semibold border whitespace-nowrap ${badgeClass}`}>
                                  {badgeLabel}
                                </span>
                              );
                            })()}
                          </div>
                          <div className="flex items-center justify-between sm:justify-end gap-3.5 pl-6 sm:pl-0 shrink-0">
                            <div className="text-left sm:text-right min-w-[75px]">
                              <span className="text-xs font-bold text-[var(--theme-text,#1c1b1f)] block">{item.price.toLocaleString('vi-VN')}đ</span>
                              {hasProductDiscount && <span className="text-[10px] text-[var(--theme-text-muted,#49454f)] line-through block">{itemOriginalPrice.toLocaleString('vi-VN')}đ</span>}
                            </div>
                            {(() => {
                              const rawFmt = String(item.apiFormat || item.format || '').toUpperCase();
                              const isSingleUnitFormat =
                                item.type === 'ebook' ||
                                rawFmt === 'DIGITAL' ||
                                rawFmt === 'BOTH' ||
                                rawFmt.includes('COMBO') ||
                                rawFmt.includes('HYBRID');
                              if (isSingleUnitFormat) {
                                return (
                                  <div
                                    title="Ebook & Combo bản quyền cố định số lượng 1"
                                    className="w-[78px] h-6 flex items-center justify-center border border-slate-200 rounded-lg bg-slate-50 text-[11px] font-bold text-slate-600 select-none"
                                  >
                                    SL: 1
                                  </div>
                                );
                              }
                              return (
                                <div className="w-[78px] flex items-center justify-center border border-[var(--theme-border,#e8e5df)] rounded-lg overflow-hidden bg-[var(--theme-surface,#ffffff)]">
                                  <button onClick={() => updateQuantity(item.id, -1)} disabled={item.quantity <= 1} className="w-6 h-6 flex items-center justify-center hover:bg-black/5 transition-colors disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"><span className="material-symbols-outlined text-[13px]">remove</span></button>
                                  <span className="w-6 text-center font-bold text-xs">{item.quantity}</span>
                                  <button onClick={() => updateQuantity(item.id, 1)} disabled={item.quantity >= (item.availableStock || 99)} className="w-6 h-6 flex items-center justify-center hover:bg-black/5 transition-colors disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"><span className="material-symbols-outlined text-[13px]">add</span></button>
                                </div>
                              );
                            })()}
                            <div className="text-right min-w-[85px]">
                              <span className="text-xs font-bold text-[var(--theme-primary,#003B2B)] block">{(item.price * item.quantity).toLocaleString('vi-VN')}đ</span>
                              {hasProductDiscount && (() => {
                                const isFs = isCartItemFlashSale(item);
                                return (
                                  <span className={`text-[10px] font-semibold block ${isFs ? 'text-rose-600' : 'text-[#00875A]'}`}>
                                    -{(itemOriginalPrice - item.price) * item.quantity}đ
                                  </span>
                                );
                              })()}
                            </div>
                            <div className="w-7 flex items-center justify-end">
                              <button onClick={() => removeFromCart(item.id)} className="p-1 rounded-md text-[var(--theme-text-muted,#49454f)] hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer" title="Xóa ấn phẩm"><span className="material-symbols-outlined text-[16px]">delete</span></button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}

              {/* Unavailable Items */}
              {unavailableItems.length > 0 && (
                <div className="bg-slate-100/80 rounded-xl border border-slate-200 p-3.5 space-y-3">
                  <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                    <div className="flex items-center gap-1.5">
                      <span className="material-symbols-outlined text-slate-500 text-base">remove_shopping_cart</span>
                      <h3 className="font-extrabold text-xs text-slate-700">Sản phẩm tạm thời không khả dụng ({unavailableItems.length} ấn phẩm)</h3>
                    </div>
                    <button onClick={clearUnavailableItems} className="text-xs font-bold text-rose-600 hover:underline cursor-pointer">Xóa tất cả</button>
                  </div>
                  <div className="divide-y divide-slate-200/60">
                    {unavailableItems.map((item: any) => (
                      <div key={item.id} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 opacity-60 hover:opacity-80 transition-opacity">
                        <div className="flex items-start gap-2.5 flex-1 min-w-0">
                          <input type="checkbox" disabled checked={false} className="w-4 h-4 rounded border-slate-300 bg-slate-200 mt-1 cursor-not-allowed opacity-50" />
                          <div className="w-14 h-20 min-w-[56px] max-w-[56px] aspect-[2/3] rounded-md overflow-hidden shrink-0 bg-neutral-200 border border-slate-300 grayscale">
                            <img className="w-full h-full object-cover shrink-0" alt={item.title} src={item.cover} loading="lazy" />
                          </div>
                          <div className="flex flex-col gap-0.5 min-w-0">
                            <span className="inline-flex items-center gap-1 text-[9.5px] font-black px-1.5 py-0.2 rounded bg-slate-200 text-slate-700 w-fit">TẠM HẾT HÀNG</span>
                            <span className="font-bold text-xs text-slate-700 line-clamp-1">{item.title}</span>
                            <span className="text-[11px] text-slate-500">Tác giả: {item.author} • {item.publisher}</span>
                            <span className="text-[10.5px] text-rose-600 font-semibold">Ấn phẩm này hiện đang tạm hết hàng hoặc ngừng mở bán từ người bán.</span>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 pl-6 sm:pl-0 shrink-0">
                          <Link href={`/books?q=${encodeURIComponent(item.author || item.title)}`} className="px-2.5 py-1 rounded-md bg-white border border-slate-300 text-[11px] font-bold text-slate-700 hover:bg-slate-50 transition-colors flex items-center gap-1">
                            <span className="material-symbols-outlined text-[13px]">search</span><span>Tìm sách tương tự</span>
                          </Link>
                          <button onClick={() => removeFromCart(item.id)} className="p-1 rounded-md text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer" title="Xóa ấn phẩm"><span className="material-symbols-outlined text-[16px]">delete</span></button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Saved For Later */}
              {savedItems.length > 0 && (
                <div className="bg-[var(--theme-surface,#ffffff)] rounded-xl border border-[var(--theme-border,#e8e5df)] p-3.5 space-y-3 shadow-2xs">
                  <div className="flex items-center justify-between pb-1.5 border-b border-[var(--theme-border,#e8e5df)]">
                    <div className="flex items-center gap-1.5">
                      <span className="material-symbols-outlined text-[var(--theme-primary,#003B2B)] text-base">bookmark</span>
                      <h3 className="font-editorial font-bold text-xs sm:text-sm text-[var(--theme-text,#1c1b1f)]">Danh Sách Mua Sau ({savedItems.length} ấn phẩm)</h3>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {savedItems.map((item: any) => (
                      <div key={item.id} className="p-2.5 rounded-lg border border-[var(--theme-border,#e8e5df)] flex items-center gap-2.5 bg-[var(--theme-background,#F2FBF9)]/40">
                        <div className="w-10 h-14 rounded overflow-hidden shrink-0 bg-neutral-100 border border-[var(--theme-border,#e8e5df)]">
                          <img src={item.cover} alt={item.title} className="w-full h-full object-cover" />
                        </div>
                        <div className="flex flex-col flex-1 min-w-0">
                          <span className="font-bold text-xs text-[var(--theme-text,#1c1b1f)] line-clamp-1">{item.title}</span>
                          <span className="text-[10.5px] text-[var(--theme-text-muted,#49454f)] line-clamp-1">{item.author}</span>
                          <span className="text-xs font-bold text-[var(--theme-primary,#003B2B)] mt-0.5">{item.price.toLocaleString('vi-VN')}đ</span>
                        </div>
                        <button onClick={() => handleMoveToCart(item)} className="px-2 py-1 rounded-md bg-[var(--theme-primary,#003B2B)] text-white text-[10.5px] font-bold shrink-0 hover:bg-[var(--theme-primary-hover,#002a1e)] transition-colors cursor-pointer">Chuyển vào giỏ</button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Right Column - Order Summary */}
            <div className="col-span-12 lg:col-span-4 flex flex-col gap-4">
              <div className="bg-[var(--theme-surface,#ffffff)] rounded-xl border border-[var(--theme-border,#e8e5df)] p-4 shadow-2xs space-y-3.5 sticky top-20">
                <h3 className="font-editorial font-extrabold text-sm sm:text-base text-[var(--theme-text,#1c1b1f)] border-b border-[var(--theme-border,#e8e5df)] pb-2">Tóm Tắt Đơn Hàng</h3>

                {/* Vouchers */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-bold text-[var(--theme-text,#1c1b1f)]">
                    <span className="flex items-center gap-1 text-[var(--theme-primary,#003B2B)]">
                      <span className="material-symbols-outlined text-[15px]">local_activity</span>Mã Ưu Đãi HUKI
                    </span>
                    <button onClick={() => setShowVoucherAccordion(!showVoucherAccordion)} className="text-[var(--theme-primary,#003B2B)] hover:underline cursor-pointer">{showVoucherAccordion ? 'Thu gọn' : 'Chọn mã'}</button>
                  </div>

                  {selectedVoucher && (
                    <div className="p-2 rounded-lg bg-[var(--theme-secondary-subtle,#f0fdf4)] border border-[var(--theme-primary,#003B2B)]/30 flex items-center justify-between text-xs">
                      <div>
                        <span className="font-bold text-[var(--theme-primary,#003B2B)] block text-xs">{selectedVoucher.code}</span>
                        <span className="text-[10.5px] text-[var(--theme-text-muted,#49454f)]">{selectedVoucher.desc}</span>
                      </div>
                      <button onClick={handleClearVoucher} className="p-0.5 rounded hover:bg-black/10 cursor-pointer"><span className="material-symbols-outlined text-[14px] text-[var(--theme-text-muted,#49454f)]">close</span></button>
                    </div>
                  )}

                  {showVoucherAccordion && (
                    <div className="space-y-1.5 pt-1.5 border-t border-[var(--theme-border,#e8e5df)]">
                      {loadingVouchers ? (
                        <div className="p-3 text-center text-xs text-[var(--theme-text-muted,#49454f)]">
                          <span className="material-symbols-outlined text-[18px] animate-spin">progress_activity</span>
                          <p className="mt-0.5 text-[11px]">Đang tải...</p>
                        </div>
                      ) : availableVouchers.length === 0 ? (
                        <div className="p-3 text-center text-xs text-[var(--theme-text-muted,#49454f)]">
                          <span className="material-symbols-outlined text-[18px]">info</span>
                          <p className="mt-0.5 text-[11px]">Chưa có voucher khả dụng</p>
                        </div>
                      ) : availableVouchers.map((v: any) => (
                        <div key={v.code} onClick={() => handleSelectVoucher(v)} className={`p-2 rounded-lg border cursor-pointer transition-all ${selectedVoucher?.code === v.code ? 'border-[var(--theme-primary,#003B2B)] bg-[var(--theme-primary,#003B2B)]/5' : 'border-[var(--theme-border,#e8e5df)] hover:bg-black/5'}`}>
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-bold text-[var(--theme-text,#1c1b1f)]">{v.code}</span>
                            <span className="text-[9px] font-bold px-1.5 py-0.2 rounded bg-[var(--theme-primary,#003B2B)] text-white">{v.badge}</span>
                          </div>
                          <span className="text-[10.5px] text-[var(--theme-text-muted,#49454f)] block mt-0.5">{v.desc}</span>
                          {v.minSpend > 0 && <span className="text-[9.5px] text-orange-600 font-semibold block mt-0.5">Đơn tối thiểu: {v.minSpend.toLocaleString('vi-VN')}đ</span>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Checked items breakdown */}
                <div className="border-t border-[var(--theme-border,#e8e5df)] pt-3 space-y-2">
                  <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    <span>Ấn phẩm đã chọn ({checkedItems.length})</span>
                    <span>{checkedItemsCount} cuốn</span>
                  </div>
                  {checkedItems.length === 0 ? (
                    <p className="text-[11px] text-slate-400 italic py-1">
                      Chưa chọn ấn phẩm nào để thanh toán.
                    </p>
                  ) : (
                    <div className="max-h-[268px] overflow-y-auto pr-1 space-y-1.5">
                      {checkedItems.map((i: any, idx: number) => {
                        const qty = Number(i.quantity || 1);
                        const unitOrig = (i.originalPrice && i.originalPrice > i.price) ? Number(i.originalPrice) : Number(i.price);
                        const lineOrig = unitOrig * qty;
                        const lineSale = Number(i.price) * qty;
                        const hasDisc = lineOrig > lineSale;
                        const isFs = isCartItemFlashSale(i);
                        const rawFmt = String(i.apiFormat || i.format || '').toUpperCase();
                        const fmtLabel =
                          rawFmt === 'DIGITAL' || i.type === 'ebook'
                            ? 'Ebook'
                            : rawFmt === 'BOTH' || rawFmt.includes('COMBO')
                              ? 'Combo Giấy + Ebook'
                              : 'Sách giấy';
                        return (
                          <div
                            key={i.id}
                            className={`px-2.5 py-2 rounded-lg flex items-start justify-between gap-2.5 text-[11.5px] ${
                              idx % 2 === 0 ? 'bg-white border border-slate-100' : 'bg-slate-50/90 border border-slate-100/80'
                            }`}
                          >
                            <div className="min-w-0 flex-1 space-y-1">
                              <p className="font-semibold text-slate-800 line-clamp-1 leading-snug" title={i.title}>
                                {i.title}
                              </p>
                              <div className="flex items-center gap-1.5 flex-wrap text-[10.5px] text-slate-500">
                                <span>{fmtLabel}</span>
                                <span>× {qty}</span>
                                {hasDisc && (
                                  <span className={`px-1.5 py-0.5 rounded text-[9.5px] font-bold ${isFs ? 'bg-rose-50 text-rose-600' : 'bg-emerald-50 text-[#00875A]'}`}>
                                    {isFs ? 'Flash Sale' : 'Giảm Shop'}
                                  </span>
                                )}
                              </div>
                            </div>
                            <div className="text-right shrink-0 font-mono space-y-0.5">
                              <span className={`font-bold block ${hasDisc ? (isFs ? 'text-rose-600' : 'text-[#00875A]') : 'text-slate-800'}`}>
                                {lineSale.toLocaleString('vi-VN')}đ
                              </span>
                              {hasDisc && (
                                <span className="text-[10px] text-slate-400 line-through block">
                                  {lineOrig.toLocaleString('vi-VN')}đ
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Summary */}
                <div className="space-y-2 text-xs text-[var(--theme-text-muted,#49454f)] border-t border-[var(--theme-border,#e8e5df)] pt-3">
                  <div className="flex items-center justify-between">
                    <span>Tổng tiền niêm yết ({checkedItemsCount} ấn phẩm):</span>
                    <span className="font-bold text-[var(--theme-text,#1c1b1f)]">{originalSubtotal.toLocaleString('vi-VN')}đ</span>
                  </div>
                  {productDiscount > 0 && (() => {
                    let flashSaleDiscountTotal = 0;
                    let shopDiscountTotal = 0;
                    checkedItems.forEach((i: any) => {
                      const orig = (i.originalPrice && i.originalPrice > i.price) ? i.originalPrice : i.price;
                      const diff = Math.max(0, orig - i.price) * (i.quantity || 1);
                      if (diff > 0) {
                        if (isCartItemFlashSale(i)) {
                          flashSaleDiscountTotal += diff;
                        } else {
                          shopDiscountTotal += diff;
                        }
                      }
                    });
                    return (
                      <>
                        {flashSaleDiscountTotal > 0 && (
                          <div className="flex items-center justify-between text-rose-600 font-semibold">
                            <span className="flex items-center gap-1">
                              <span className="material-symbols-outlined !text-[13px]" style={{ fontSize: '13px' }}>bolt</span>
                              Giảm giá Flash Sale:
                            </span>
                            <span>-{Math.round(flashSaleDiscountTotal).toLocaleString('vi-VN')}đ</span>
                          </div>
                        )}
                        {shopDiscountTotal > 0 && (
                          <div className="flex items-center justify-between text-[#00875A] font-semibold">
                            <span className="flex items-center gap-1">
                              <span className="material-symbols-outlined !text-[13px]" style={{ fontSize: '13px' }}>sell</span>
                              Giảm giá sản phẩm (Shop):
                            </span>
                            <span>-{Math.round(shopDiscountTotal).toLocaleString('vi-VN')}đ</span>
                          </div>
                        )}
                      </>
                    );
                  })()}
                  {voucherDiscount > 0 && (
                    <div className="flex items-center justify-between text-emerald-600 font-semibold">
                      <span className="flex items-center gap-1"><span className="material-symbols-outlined text-[13px]">confirmation_number</span>Voucher ({selectedVoucher.code}):</span>
                      <span>-{voucherDiscount.toLocaleString('vi-VN')}đ</span>
                    </div>
                  )}
                </div>

                <div className="border-t border-[var(--theme-border,#e8e5df)] pt-3 space-y-0.5">
                  <div className="flex items-baseline justify-between">
                    <span className="font-bold text-xs sm:text-sm text-[var(--theme-text,#1c1b1f)]">Tạm tính:</span>
                    <span className="font-black text-lg text-[var(--theme-primary,#003B2B)]">{finalTotal.toLocaleString('vi-VN')}đ</span>
                  </div>
                  <span className="text-[10px] text-[var(--theme-text-muted,#49454f)] block text-right">{selectedVoucher ? `Đã áp dụng mã ${selectedVoucher.code}` : 'Shop Voucher & HUKI Voucher áp dụng thêm tại Checkout'}</span>
                </div>

                <button onClick={handleCheckout} disabled={checkedItemsCount === 0} className={`w-full h-10 rounded-xl font-bold text-xs uppercase tracking-wider flex items-center justify-center gap-1.5 shadow-2xs transition-all cursor-pointer ${checkedItemsCount === 0 ? 'bg-slate-200 text-slate-400 cursor-not-allowed' : 'bg-[#003B2B] hover:bg-[#00271e] text-white'}`}>
                  <span className="material-symbols-outlined text-[16px]">shopping_bag</span>
                  <span>Thanh Toán ({checkedItemsCount})</span>
                </button>

                <div className="flex items-center justify-center gap-3 pt-1 text-[9.5px] text-[var(--theme-text-muted,#49454f)]">
                  <span className="flex items-center gap-1"><span className="material-symbols-outlined text-[12px]">lock</span>Bảo mật</span>
                  <span className="flex items-center gap-1"><span className="material-symbols-outlined text-[12px]">verified</span>Chính hãng</span>
                  <span className="flex items-center gap-1"><span className="material-symbols-outlined text-[12px]">support_agent</span>Hỗ trợ 24/7</span>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
