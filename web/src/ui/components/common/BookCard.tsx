'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCart } from '../../context/CartContext';
import { flashSaleApi, getCachedFlashSale, preloadActiveFlashSales } from '../../api/flashSaleApi';
import { realtimeSyncBus } from '../../services/realtimeSyncBus';
import { personalizationService } from '../../services/personalizationService';
import { useReviewSummary } from '../../services/reviewSummaryService';
import { userApi } from '../../api/userApi';
import { tokenStorage } from '../../api/tokenStorage';
import BookCover from './BookCover';

export interface BookCardData {
  id: string;
  slug?: string;
  title: string;
  price?: number;
  priceEbook?: number;
  pricePaper?: number;
  originalPrice?: number;
  originalPriceEbook?: number;
  originalPricePaper?: number;
  discount?: string | null;
  discountPercent?: number;
  rating?: number;
  reviewCount?: number | string;
  reviews?: number | string;
  sales?: number | string;
  soldCount?: number | string;
  soldQuantity?: number | string;
  publisher?: string | { name?: string; displayName?: string } | null;
  shop?: string;
  storeId?: string;
  businessId?: string;
  format?: string | { name?: string } | null;
  formatType?: 'ebook' | 'physical' | 'hybrid' | string;
  hasEbook?: boolean;
  hasPaper?: boolean;
  stock?: number;
  author?: string | { name?: string } | null;
  authorName?: string;
  cover?: string;
  coverUrl?: string;
  isMock?: boolean;
  drmLocked?: boolean;
  drmLockReason?: string | null;
  isFlashSale?: boolean;
  flashSaleInfo?: {
    salePrice: number;
    originalPrice: number;
    discountPercent: number;
    flashSaleId?: string;
    endsAt?: string;
  } | null;
}

export interface BookCardProps {
  book: BookCardData;
  variant?: 'standard' | 'compact' | 'list' | 'grid';
  className?: string;
  isMock?: boolean;
  priority?: boolean;
}

/**
 * Compact, modern BookCard Component for HUKI EBOOK
 * Optimized to match Shopee/Tiki ecommerce product cards with full Flash Sale support
 */
export default function BookCard({
  book,
  variant = 'standard',
  className = '',
  isMock: explicitMock,
  priority = false,
}: BookCardProps) {
  const router = useRouter();
  const { addToCart, cartItems } = useCart();

  const isMock = explicitMock !== undefined ? explicitMock : (book?.isMock ?? false);
  const cachedInitial = book?.flashSaleInfo !== undefined ? book.flashSaleInfo : (book?.id ? getCachedFlashSale(book.id) : null);
  const [flashSale, setFlashSale] = useState<any>(cachedInitial);

  // Auto-detect active Flash Sale price for the book
  useEffect(() => {
    if (book?.flashSaleInfo !== undefined) {
      setFlashSale(book.flashSaleInfo);
      return;
    }
    if (!book?.id || isMock || String(book.id).startsWith('mock-')) return;

    let isMounted = true;
    const hit = getCachedFlashSale(book.id);
    if (hit) {
      setFlashSale(hit);
    } else {
      preloadActiveFlashSales().then((map) => {
        if (isMounted) {
          const found = map.get(book.id);
          setFlashSale(found || null);
        }
      });
    }

    const handleFlashSaleUpdate = () => {
      if (book?.id) {
        preloadActiveFlashSales().then((map) => {
          if (isMounted) {
            const found = map.get(book.id);
            setFlashSale(found || null);
          }
        });
      }
    };
    window.addEventListener('huki_flash_sale_updated', handleFlashSaleUpdate);
    const unsubscribeBus = realtimeSyncBus.subscribe((msg) => {
      if (msg.type === 'FLASH_SALE_UPDATED') {
        handleFlashSaleUpdate();
      }
    });

    return () => {
      isMounted = false;
      window.removeEventListener('huki_flash_sale_updated', handleFlashSaleUpdate);
      unsubscribeBus();
    };
  }, [book?.id, book?.flashSaleInfo, isMock]);

  // Wishlist state and sync with localStorage
  const [isWishlisted, setIsWishlisted] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !book?.id) return;
    try {
      const saved = JSON.parse(localStorage.getItem('huki_wishlist_ids') || '[]');
      setIsWishlisted(Array.isArray(saved) && saved.includes(book.id));
    } catch { }

    const handleWishlistEvent = (e: any) => {
      if (e?.detail?.bookId === book.id) {
        setIsWishlisted(Boolean(e.detail.wishlisted));
      }
    };
    window.addEventListener('huki_wishlist_updated', handleWishlistEvent);
    return () => {
      window.removeEventListener('huki_wishlist_updated', handleWishlistEvent);
    };
  }, [book?.id]);

  const fallbackNum = typeof book?.rating === 'number'
    ? book.rating
    : (!isNaN(Number((book as any)?.averageRating)) ? Number((book as any)?.averageRating) : 0);
  const { rating: reviewRating, displayRating: hookDisplayRating } = useReviewSummary(
    book?.id || '',
    fallbackNum > 0 ? fallbackNum : undefined
  );

  if (!book) return null;

  const isFlashSale = Boolean(flashSale?.salePrice);
  const basePrice = book.price ?? book.priceEbook ?? 0;
  const baseOriginalPrice = book.originalPrice ?? book.originalPriceEbook;

  // Normalized book properties (with Flash Sale priority)
  const price = isFlashSale ? flashSale.salePrice : basePrice;
  const originalPrice = isFlashSale ? (flashSale.originalPrice || basePrice) : baseOriginalPrice;
  const discountPercent = isFlashSale
    ? flashSale.discountPercent
    : (book.discountPercent ?? (originalPrice && originalPrice > price ? Math.round(((originalPrice - price) / originalPrice) * 100) : null));
  const discountLabel = isFlashSale
    ? `-${flashSale.discountPercent}%`
    : (book.discount ?? (discountPercent ? `-${discountPercent}%` : null));

  const handleToggleWishlist = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (typeof window === 'undefined' || !book?.id) return;
    try {
      const savedIds: string[] = JSON.parse(localStorage.getItem('huki_wishlist_ids') || '[]');
      let newIds: string[];
      const willWishlist = !isWishlisted;
      if (savedIds.includes(book.id)) {
        newIds = savedIds.filter(id => id !== book.id);
      } else {
        newIds = [...savedIds, book.id];
      }
      setIsWishlisted(willWishlist);
      localStorage.setItem('huki_wishlist_ids', JSON.stringify(newIds));

      const savedBooks = JSON.parse(localStorage.getItem('huki_wishlist_books') || '{}');
      if (willWishlist) {
        savedBooks[book.id] = {
          id: book.id,
          title: book.title,
          author: typeof book.author === 'object' && book.author !== null ? (book.author.name || 'Tác giả') : (book.author || book.authorName || 'Tác giả'),
          coverUrl: book.cover || book.coverUrl,
          price: price,
        };
      } else {
        delete savedBooks[book.id];
      }
      localStorage.setItem('huki_wishlist_books', JSON.stringify(savedBooks));

      window.dispatchEvent(new CustomEvent('huki_wishlist_updated', {
        detail: { bookId: book.id, wishlisted: willWishlist }
      }));

      // Sync with server if authenticated
      if (tokenStorage.getAccessToken()) {
        userApi.updateProfile({ wishlist: newIds }).catch((e) => {
          console.warn('Could not sync wishlist to server profile:', e);
        });
      }
    } catch (err) {
      console.warn('Wishlist update error:', err);
    }
  };

  // Authentic rating & sales strictly from DB & reviews service - NO fake data
  const displayRating = hookDisplayRating || (fallbackNum > 0 ? fallbackNum.toFixed(1) : null);

  const rawSales = book.soldCount ?? book.sales ?? book.soldQuantity ?? (book as any).salesCount ?? (book as any).orderCount ?? (book as any).readCount ?? 0;
  const salesNum = typeof rawSales === 'number' ? rawSales : (!isNaN(Number(rawSales)) ? Number(rawSales) : 0);
  const formattedSales = salesNum >= 1000
    ? `${(salesNum / 1000).toFixed(1)}k`
    : `${salesNum}`;
  const displaySales = formattedSales;

  const publisher = (typeof book.publisher === 'object' && book.publisher !== null)
    ? (book.publisher.displayName || book.publisher.name || 'HUKI Publisher')
    : (book.publisher ?? book.shop ?? 'HUKI Publisher');
  const rawFmt = typeof book.format === 'string' ? book.format.toUpperCase() : '';
  const format = (typeof book.format === 'object' && book.format !== null)
    ? (book.format.name || '')
    : (rawFmt === 'DIGITAL'
      ? 'Ebook'
      : rawFmt === 'PHYSICAL'
        ? 'Sách giấy'
        : rawFmt === 'BOTH'
          ? 'Combo'
          : (book.format ?? (book.hasEbook && book.hasPaper ? 'Combo' : book.hasEbook ? 'Ebook' : 'Sách giấy')));
  const formatType =
    rawFmt === 'DIGITAL'
      ? 'ebook'
      : rawFmt === 'PHYSICAL'
        ? 'physical'
        : rawFmt === 'BOTH'
          ? 'hybrid'
          : (book.formatType ?? (book.hasEbook && !book.hasPaper ? 'ebook' : book.hasPaper && !book.hasEbook ? 'physical' : 'hybrid'));
  const authorName = (typeof book.author === 'object' && book.author !== null)
    ? (book.author.name || 'Tác giả')
    : (book.author || book.authorName || 'Tác giả');

  const handleCardClick = (e: React.MouseEvent) => {
    if (isMock) return;
    const target = e.target as HTMLElement;
    if (target.closest('button') || target.closest('a')) {
      return;
    }
    // Ghi nhận tương tác xem sách / bấm vô detail ngay lập tức để render lại gợi ý cá nhân hóa
    try {
      personalizationService.recordBookInteraction(
        book.id,
        (book as any).categoryId || (book as any).category?.id,
        (book as any).categoryName || (book as any).category?.name || (typeof book.format === 'string' ? book.format : undefined),
        authorName,
        publisher,
        book.title
      );
    } catch { }
    router.push(`/book/${book.slug || book.id}`);
  };

  const isSingleUnitInCart = Boolean(
    (formatType === 'ebook' || formatType === 'hybrid') &&
    cartItems.some((ci) => {
      if (ci.bookId !== book.id) return false;
      const rawFmt = String(ci.apiFormat || ci.format || '').toUpperCase();
      if (formatType === 'ebook') return rawFmt === 'DIGITAL' || ci.type === 'ebook';
      return rawFmt === 'BOTH' || rawFmt.includes('COMBO') || rawFmt.includes('HYBRID');
    })
  );

  const isDigitalOnlyLocked = Boolean(book.drmLocked) && formatType === 'ebook';

  const handleAddToCart = (e: React.MouseEvent) => {
    if (isMock || isSingleUnitInCart || isDigitalOnlyLocked) return;
    e.preventDefault();
    e.stopPropagation();
    const effectiveStoreId =
      book.storeId ||
      book.businessId ||
      (book as any).store?.id ||
      (book as any).business?.id ||
      'huki-official';
    const effectiveBusinessId =
      book.businessId ||
      book.storeId ||
      (book as any).business?.id ||
      effectiveStoreId;

    const resolvedFormat =
      formatType === 'hybrid'
        ? 'Combo Hybrid'
        : formatType === 'physical'
          ? 'Sách giấy'
          : 'Ebook Số';

    const resolvedType =
      formatType === 'hybrid' || formatType === 'physical'
        ? 'physical'
        : 'ebook';

    addToCart(
      {
        id: isFlashSale ? `${book.id}-flash-sale` : book.id,
        bookId: book.id,
        title: book.title,
        price: price,
        priceEbook: book.priceEbook ?? price,
        pricePaper: book.pricePaper ?? (formatType === 'physical' ? price : originalPrice ?? price),
        originalPriceEbook: book.originalPriceEbook,
        originalPricePaper: book.originalPricePaper,
        cover: book.cover || book.coverUrl,
        author: typeof book.author === 'string' ? book.author : authorName,
        publisher: publisher,
        storeName:
          (book as any).storeName ||
          (book as any).store?.name ||
          (book as any).business?.displayName ||
          (book as any).business?.name,
        storeId: effectiveStoreId,
        businessId: effectiveBusinessId,
        format: resolvedFormat,
        type: resolvedType,
        hasEbook: book.hasEbook ?? (formatType === 'ebook' || formatType === 'hybrid'),
        hasPaper: book.hasPaper ?? (formatType === 'physical' || formatType === 'hybrid'),
        stock: book.stock ?? 99,
        book: (book as any).book || book,
        store: (book as any).store,
        business: (book as any).business,
      },
      formatType === 'hybrid' ? 'hybrid' : formatType === 'physical' ? 'paper' : 'ebook',
      1
    );
  };

  const handleDirectBuy = (e: React.MouseEvent) => {
    if (isMock || isDigitalOnlyLocked) return;
    e.preventDefault();
    e.stopPropagation();

    const effectiveStoreId =
      book.storeId ||
      book.businessId ||
      (book as any).store?.id ||
      (book as any).business?.id ||
      'huki-official';
    const effectiveBusinessId =
      book.businessId ||
      book.storeId ||
      (book as any).business?.id ||
      effectiveStoreId;

    const directItem = {
      id: `${book.id}-direct-flash-sale`,
      bookId: book.id,
      title: book.title,
      author: typeof book.author === 'string' ? book.author : authorName,
      price: price,
      originalPrice: originalPrice,
      cover: book.cover || book.coverUrl,
      quantity: 1,
      format: formatType === 'ebook' ? 'DIGITAL' : 'PHYSICAL',
      type: formatType === 'ebook' ? 'ebook' : 'physical',
      storeId: effectiveStoreId,
      businessId: effectiveBusinessId,
      publisher: publisher,
      flashSaleId: flashSale?.flashSaleId,
      isFlashSale: isFlashSale,
    };

    if (typeof window !== 'undefined') {
      sessionStorage.setItem('huki_direct_checkout_item', JSON.stringify(directItem));
    }

    router.push('/checkout?direct=1');
  };

  const mockClasses = isMock
    ? 'opacity-45 grayscale-[20%] pointer-events-none select-none relative cursor-not-allowed'
    : 'cursor-pointer';

  // 1. LIST VARIANT (Horizontal mode)
  if (variant === 'list') {
    return (
      <article
        onClick={handleCardClick}
        className={`bg-white border border-gray-200/80 rounded-xl p-3 flex flex-row items-center justify-between gap-3 hover:shadow-sm hover:border-[#00875A] transition-all group relative cursor-pointer ${className}`}
      >
        <div className="flex items-center gap-3 flex-1 min-w-0">
          <div className="relative aspect-[3/4] w-20 rounded-lg overflow-hidden bg-gray-50 shadow-2xs shrink-0 group/cover">
            {/* Book Cover */}
            <BookCover
              src={book.cover || book.coverUrl}
              title={book.title}
              author={authorName}
              widthHint={200}
              className="group-hover:scale-105 transition-transform duration-300"
            />
            {/* Nút Yêu Thích trên List Variant */}
            <button
              type="button"
              onClick={handleToggleWishlist}
              className={`group/heart absolute top-1.5 right-1.5 z-20 w-6.5 h-6.5 p-1 rounded-full flex items-center justify-center transition-all duration-200 backdrop-blur-md cursor-pointer active:scale-90 ${isWishlisted
                ? 'bg-rose-500/95 text-white shadow-sm shadow-rose-500/25 ring-1 ring-white/80'
                : 'bg-white/85 hover:bg-white text-slate-500 hover:text-rose-500 shadow-sm ring-1 ring-black/5'
                }`}
              title={isWishlisted ? 'Bỏ khỏi yêu thích' : 'Thêm vào yêu thích'}
              aria-label={isWishlisted ? 'Bỏ khỏi yêu thích' : 'Thêm vào yêu thích'}
            >
              <svg
                viewBox="0 0 24 24"
                fill={isWishlisted ? 'currentColor' : 'none'}
                stroke="currentColor"
                strokeWidth={1.9}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="w-3.5 h-3.5 transition-transform duration-200 group-hover/heart:scale-110"
              >
                <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
              </svg>
            </button>
            {isFlashSale && (
              <span className="absolute top-1 left-1 bg-rose-600 text-white font-bold text-[8.5px] px-1.5 py-0.5 rounded shadow-2xs">
                Flash Sale
              </span>
            )}
          </div>

          <div className="min-w-0 flex-1">
            <h3 className="font-semibold text-xs text-gray-900 group-hover:text-[#003b2b] transition-colors line-clamp-2 leading-snug">
              {book.title}
            </h3>
            <p className="text-[11px] text-gray-400 mt-0.5 truncate">{authorName}</p>

            {/* Rating & Sales (Luôn hiển thị rõ ràng, không hiển thị ★ 0) */}
            <div className="flex items-center gap-1.5 mt-0.5 text-[10.5px]">
              {displayRating ? (
                <div className="flex items-center gap-0.5 text-amber-500 font-bold">
                  <span className="material-symbols-outlined text-[12px] fill-current">star</span>
                  <span>{displayRating}</span>
                </div>
              ) : (
                <span className="text-gray-400 text-[10px]">Chưa có đánh giá</span>
              )}
              <span className="text-gray-300 text-[9px]">•</span>
              <span className="text-gray-500 text-[10px]">
                Đã bán {displaySales}
              </span>
            </div>

            <div className="flex items-center gap-2 mt-1">
              <span className="text-xs font-bold text-[#003b2b]">
                {price.toLocaleString('vi-VN')} đ
              </span>
              {discountLabel && (
                <span className="bg-[#e6f4f0] text-[#006953] text-[9px] font-bold px-1 py-0.2 rounded border border-[#006953]/30">
                  {discountLabel}
                </span>
              )}
            </div>
          </div>
        </div>

        {
          isFlashSale ? (
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleDirectBuy}
                className="px-3 py-1.5 rounded-lg bg-[#003b2b] hover:bg-[#00241a] text-white text-xs font-bold transition-all shadow-2xs cursor-pointer flex items-center gap-1"
              >
                <span className="material-symbols-outlined text-[13px]">bolt</span>
                <span>Mua Ngay</span>
              </button>
              <button
                type="button"
                onClick={handleAddToCart}
                disabled={isSingleUnitInCart}
                title={isSingleUnitInCart ? 'Đã có trong giỏ (SL 1)' : 'Thêm vào giỏ'}
                className={`p-1.5 rounded-lg border transition-colors flex items-center justify-center shadow-2xs ${isSingleUnitInCart
                  ? 'bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed'
                  : 'bg-[#e6f4f0] hover:bg-[#d0ebe3] text-[#003b2b] border-[#003b2b]/20 cursor-pointer'
                  }`}
              >
                <span className="material-symbols-outlined text-[15px]">add_shopping_cart</span>
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={handleAddToCart}
              disabled={isSingleUnitInCart}
              className={`px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors shrink-0 ${isSingleUnitInCart
                ? 'border-gray-200 bg-gray-100 text-gray-400 cursor-not-allowed'
                : 'border-[#003b2b] text-[#003b2b] hover:bg-[#003b2b] hover:text-white cursor-pointer'
                }`}
            >
              {isSingleUnitInCart ? 'Đã trong giỏ' : 'Thêm giỏ hàng'}
            </button>
          )
        }
      </article >
    );
  }

  // 2. STANDARD / COMPACT / GRID VARIANT (Shopee-style Compact & High-density)
  return (
    <article
      onClick={handleCardClick}
      className={`group bg-white rounded-lg border border-slate-200/80 hover:border-[#00875A] hover:shadow-md transition-all flex flex-col justify-between relative cursor-pointer overflow-hidden ${className}`}
    >
      {/* 1:1 Aspect Ratio Cover Container (Flush with card edges like Shopee) */}
      <div className="relative aspect-square w-full overflow-hidden bg-slate-50 flex items-center justify-center group/cover border-b border-slate-100">
        <BookCover
          src={book.cover || book.coverUrl}
          title={book.title}
          author={authorName}
          widthHint={400}
          priority={priority}
          className="group-hover:scale-105 transition-transform duration-300 w-full h-full object-cover"
        />

        {/* Nút Yêu Thích (Wishlist Heart Button) */}
        <button
          type="button"
          onClick={handleToggleWishlist}
          className={`group/heart absolute top-2.5 right-2.5 z-20 w-8 h-8 p-1.5 rounded-full flex items-center justify-center transition-all duration-200 backdrop-blur-md cursor-pointer active:scale-90 ${isWishlisted
            ? 'bg-rose-500/95 text-white shadow-sm shadow-rose-500/25 ring-1 ring-white/80'
            : 'bg-white/85 hover:bg-white text-slate-500 hover:text-rose-500 shadow-sm ring-1 ring-black/5'
            }`}
          title={isWishlisted ? 'Bỏ khỏi yêu thích' : 'Thêm vào yêu thích'}
          aria-label={isWishlisted ? 'Bỏ khỏi yêu thích' : 'Thêm vào yêu thích'}
        >
          <svg
            viewBox="0 0 24 24"
            fill={isWishlisted ? 'currentColor' : 'none'}
            stroke="currentColor"
            strokeWidth={1.9}
            strokeLinecap="round"
            strokeLinejoin="round"
            className="w-4 h-4 transition-transform duration-200 group-hover/heart:scale-110"
          >
            <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
          </svg>
        </button>

        {/* Genuine Format / Flash Sale / Discount / DRM Lock Badges in Top-Left */}
        <div className="absolute top-1.5 left-1.5 z-10 flex flex-col gap-1 pointer-events-none">
          {book.drmLocked && (
            <span className="bg-rose-600 text-white text-[9px] sm:text-[10px] font-bold px-1.5 py-0.5 rounded shadow-2xs inline-flex items-center">
              Ebook đã khóa
            </span>
          )}
          {discountLabel && (
            <span className="bg-amber-400 text-slate-900 text-[9px] sm:text-[10px] font-black px-1.5 py-0.5 rounded shadow-2xs">
              {discountLabel}
            </span>
          )}
          {isFlashSale && (
            <span className="bg-rose-600 text-white text-[8.5px] font-bold px-1.5 py-0.5 rounded-sm shadow-2xs">
              Flash Sale
            </span>
          )}
          {formatType === 'ebook' && (
            <span className="bg-[#00875A] text-white text-[8px] font-bold px-1.5 py-0.5 rounded shadow-xs">
              Ebook
            </span>
          )}
          {formatType === 'hybrid' && (
            <span className="bg-indigo-700 text-white text-[8px] font-bold px-1.5 py-0.5 rounded shadow-xs">
              Combo
            </span>
          )}
        </div>
      </div>

      {/* Card Body - Balanced E-commerce Padding */}
      <div className="p-3 sm:p-3.5 flex flex-col flex-1 justify-between gap-2">
        <div>
          {/* Authentic Book Title */}
          <h3
            className="text-[12px] sm:text-[12.5px] font-semibold text-slate-800 line-clamp-2 leading-[1.35] group-hover:text-[#00875A] transition-colors min-h-[34px]"
            title={book.title}
          >
            {book.title}
          </h3>

          {/* Author & Sales */}
          <div className="flex items-center justify-between text-[10px] sm:text-[10.5px] text-slate-600 mt-1.5 min-w-0">
            <span className="truncate max-w-[65%]">
              {authorName && authorName !== 'Tác giả' ? authorName : publisher}
            </span>
            <span className="shrink-0 text-slate-500 font-medium">
              Đã bán {displaySales}
            </span>
          </div>
        </div>

        {/* Full-width Add to Cart + Price Bar */}
        <div className="pt-2.5 mt-auto">
          <button
            type="button"
            onClick={handleAddToCart}
            disabled={isSingleUnitInCart}
            title={isSingleUnitInCart ? 'Đã có trong giỏ hàng (SL 1)' : 'Thêm vào giỏ hàng'}
            aria-label="Thêm vào giỏ hàng"
            className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-white transition-all duration-200 shadow-xs ${isSingleUnitInCart
              ? 'bg-slate-400 cursor-not-allowed'
              : isFlashSale
                ? 'bg-gradient-to-r from-rose-600 to-orange-600 hover:from-rose-700 hover:to-orange-700 cursor-pointer active:scale-[0.98]'
                : 'bg-[#003B2B] hover:bg-[#005140] cursor-pointer active:scale-[0.98]'
              }`}
          >
            <div className="flex items-baseline gap-1.5 min-w-0 truncate">
              <span className="text-[12px] sm:text-[13px] font-bold font-mono">
                {price.toLocaleString('vi-VN')}₫
              </span>
              {originalPrice && originalPrice > price && (
                <span className="text-[10.5px] text-white/85 line-through font-mono">
                  {originalPrice.toLocaleString('vi-VN')}₫
                </span>
              )}
            </div>
            <span className="border-l border-white/20 pl-2.5 shrink-0 flex items-center justify-center">
              <span className="material-symbols-outlined !text-[18px] text-white leading-none" style={{ fontSize: '15px' }}>add_shopping_cart</span>
            </span>
          </button>
        </div>
      </div>
    </article>
  );
}
