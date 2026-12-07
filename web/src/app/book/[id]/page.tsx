"use client";

import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCart } from '@/ui/context/CartContext';
import { useToast } from '@/ui/context/ToastContext';
import { useAuth } from '@/ui/context/AuthContext';
import { catalogApi } from '@/ui/api/catalogApi';
import { businessApi } from '@/ui/api/businessApi';
import { flashSaleApi, invalidateFlashSaleCache } from '@/ui/api/flashSaleApi';
import {
  doesFlashSaleMatchPurchaseFormat,
  formatTargetFormatLabel,
  normalizeFlashSaleTargetFormat,
} from '@/ui/utils/flashSaleFormat';
import { discountApi, BookDiscount } from '@/ui/api/discountApi';
import { reviewApi, ReviewItemData, ReviewSummaryData } from '@/ui/api/reviewApi';
import ReviewCard from '@/ui/components/review/ReviewCard';
import VerifiedPurchaseBadge from '@/ui/components/review/VerifiedPurchaseBadge';
import ReviewFormModal from '@/ui/components/review/ReviewFormModal';
import { trackEvent, getTracker } from '@/lib/tracker';
import { SimilarBooksSection } from '@/ui/components/recommendations/SimilarBooksSection';
import { personalizationService } from '@/ui/services/personalizationService';
import { realtimeSyncBus, InventoryUpdatePayload } from '@/ui/services/realtimeSyncBus';
import { reviewSummaryService } from '@/ui/services/reviewSummaryService';
import { useReviewSocket } from '@/ui/hooks/useReviewSocket';
import { useFlashSaleRealtimeSync } from '@/ui/hooks/useFlashSaleRealtimeSync';
import { affiliateApi } from '@/lib/affiliate/affiliateApi';
import BookAffiliateCard from '@/ui/components/affiliate/BookAffiliateCard';
import { userApi } from '@/ui/api/userApi';
import { StoreLogoImg } from '@/ui/components/common/StoreLogoImg';
import { sanitizeImageUrl } from '@/ui/utils/imageUtils';
import BookReportModal from '@/ui/components/book/BookReportModal';

export interface TableOfContentItem {
  id: number | string;
  title: string;
  page?: number;
}

export interface BookDetailData {
  id: string;
  slug?: string;
  title: string;
  author: string;
  publisher: string;
  issuingCompany?: string;
  translator?: string;
  publishingLicenseNumber?: string;
  language?: string;
  category?: string;
  isbn?: string;
  cover: string;
  coverImage?: string;
  description?: string;
  price?: number;
  priceEbook?: number;
  pricePaper?: number;
  priceCombo?: number;
  originalPrice?: number;
  originalPriceEbook?: number;
  originalPricePaper?: number;
  originalPriceCombo?: number;
  rating?: number;
  reviewCount?: number;
  readCount?: number;
  pages?: number;
  stock?: number;
  reserved?: number;
  available?: number;
  format?: string;
  isBestseller?: boolean;
  isReal?: boolean;
  toc?: TableOfContentItem[];
  hasEbook?: boolean;
  hasPaper?: boolean;
  weight?: number;
  dimensions?: string;
  physicalEnabled?: boolean;
  digitalEnabled?: boolean;
  accessType?: string;
  hasPdf?: boolean;
  hasEpub?: boolean;
  hasSourceFile?: boolean;
  hasPreviewFile?: boolean;
  publishedAt?: string;
  authorBio?: string;
  status?: string;
}

export default function BookDetailPage() {
  const params = useParams();
  const router = useRouter();
  const id = (params?.id as string) || '';
  const { addItem, cartItems } = useCart();
  const { showToast } = useToast();
  const { user, isLoggedIn, activeBusinessId } = useAuth();

  const [selectedFormat, setSelectedFormat] = useState<'ebook' | 'physical' | 'hybrid' | string>('ebook');
  const hasManualFormatChoiceRef = useRef(false);
  const [quantity, setQuantity] = useState(1);
  const [activeTab, setActiveTab] = useState('intro');
  const [isDescriptionExpanded, setIsDescriptionExpanded] = useState(false);
  const [isWishlisted, setIsWishlisted] = useState(false);
  const [isReportModalOpen, setIsReportModalOpen] = useState(false);

  // Sync wishlist from localStorage and RealtimeBus
  useEffect(() => {
    try {
      const saved: string[] = JSON.parse(localStorage.getItem('huki_wishlist_ids') || '[]');
      if (Array.isArray(saved) && id) {
        setIsWishlisted(saved.includes(id));
      }
    } catch (e) { }

    const handleWishlistUpdated = (e: any) => {
      if (e?.detail?.bookId === id) {
        setIsWishlisted(Boolean(e.detail.wishlisted));
      }
    };
    window.addEventListener('huki_wishlist_updated', handleWishlistUpdated);

    const unsubRealtime = realtimeSyncBus.subscribe((msg: any) => {
      if (msg?.type === 'WISHLIST_UPDATED') {
        const payload = msg.payload as any;
        if (payload?.bookId === id && typeof payload?.wishlisted === 'boolean') {
          setIsWishlisted(payload.wishlisted);
        }
      }
    });

    return () => {
      window.removeEventListener('huki_wishlist_updated', handleWishlistUpdated);
      unsubRealtime();
    };
  }, [id]);

  const handleToggleWishlist = async () => {
    const willWishlist = !isWishlisted;
    setIsWishlisted(willWishlist);
    try {
      const savedIds: string[] = JSON.parse(localStorage.getItem('huki_wishlist_ids') || '[]');
      const newIds = willWishlist
        ? Array.from(new Set([...savedIds, book.id]))
        : savedIds.filter((id) => id !== book.id);
      localStorage.setItem('huki_wishlist_ids', JSON.stringify(newIds));
      window.dispatchEvent(new CustomEvent('huki_wishlist_updated', {
        detail: { bookId: book.id, wishlisted: willWishlist }
      }));
      realtimeSyncBus.publish('WISHLIST_UPDATED', { bookId: book.id, wishlisted: willWishlist, newIds });
      showToast(willWishlist ? 'Đã lưu vào danh sách Yêu thích!' : 'Đã bỏ khỏi Yêu thích', 'info');
      if (isLoggedIn) {
        userApi.updateProfile({ wishlist: newIds }).catch(() => { });
      }
      if (willWishlist) {
        trackEvent.addToWishlist(book.id, realBook?.categoryId);
      }
    } catch (err) {
      console.warn('Wishlist error:', err);
    }
  };

  const handleShareBook = async () => {
    if (typeof window === 'undefined') return;
    let shareUrl = window.location.href;
    try {
      if (isLoggedIn) {
        const res = await affiliateApi.getMyProfile();
        const code = res?.data?.profile?.affiliateCode;
        if (res?.data?.hasProfile && code && res?.data?.profile?.status === 'ACTIVE') {
          const url = new URL(shareUrl);
          url.searchParams.set('ref', code);
          await navigator.clipboard?.writeText(url.toString());
          showToast(`Đã sao chép liên kết Tiếp Thị Liên Kết (Mã: ${code}). Hoa hồng ghi nhận 30 ngày!`, 'success');
          return;
        }
      }
    } catch (err) { }
    try {
      const url = new URL(shareUrl);
      url.searchParams.delete('ref');
      await navigator.clipboard?.writeText(url.toString());
      setIsShareCopied(true);
      setTimeout(() => setIsShareCopied(false), 2000);
      showToast('Đã sao chép liên kết sách thành công!', 'success');
    } catch (err) {
      showToast('Không thể sao chép liên kết', 'error');
    }
  };
  const [isFollowingStore, setIsFollowingStore] = useState(false);
  const [isFollowDropdownOpen, setIsFollowDropdownOpen] = useState(false);
  const [isUnfollowModalOpen, setIsUnfollowModalOpen] = useState(false);
  const [unfollowCountdown, setUnfollowCountdown] = useState(5);
  const [isUnfollowing, setIsUnfollowing] = useState(false);
  const followDropdownRef = useRef<HTMLDivElement>(null);
  const [realBook, setRealBook] = useState<any>(null);
  const [isLoadingBook, setIsLoadingBook] = useState(true);

  useEffect(() => {
    const unsub = realtimeSyncBus.subscribe((msg: any) => {
      if (msg?.type === 'BOOK_MODERATED') {
        const payload = msg.payload as any;
        const targetId = payload?.bookId;
        if (targetId && (targetId === id || targetId === realBook?.id)) {
          if (payload?.action === 'BLOCK') {
            setRealBook((prev: any) => (prev ? { ...prev, status: 'SUSPENDED' } : prev));
            showToast('Tác phẩm này vừa bị Ban Quản Trị tạm khóa lưu hành.', 'warning');
          } else if (payload?.action === 'UNBLOCK') {
            setRealBook((prev: any) => (prev ? { ...prev, status: 'PUBLISHED' } : prev));
            showToast('Tác phẩm đã được mở khóa lưu hành trở lại.', 'success');
          }
        }
      }
    });
    return () => unsub();
  }, [id, realBook?.id, showToast]);
  const [storeInfo, setStoreInfo] = useState<any>(null);
  const [flashSaleInfo, setFlashSaleInfo] = useState<any>(null);
  const [bookDiscount, setBookDiscount] = useState<BookDiscount | null>(null);
  const [flashSaleSecondsLeft, setFlashSaleSecondsLeft] = useState(0);
  const [reviewsList, setReviewsList] = useState<ReviewItemData[]>([]);
  const [reviewSummary, setReviewSummary] = useState<ReviewSummaryData | null>(null);
  const [reviewsFilterRating, setReviewsFilterRating] = useState<number | undefined>(undefined);
  const [isLoadingReviews, setIsLoadingReviews] = useState(false);
  const [isReviewModalOpen, setIsReviewModalOpen] = useState(false);
  const [isShareCopied, setIsShareCopied] = useState(false);

  const handleOpenReviewModal = () => {
    if (!isLoggedIn) {
      showToast('Vui lòng đăng nhập để viết đánh giá sách!', 'warning');
      router.push(`/auth/login?redirect=${encodeURIComponent(typeof window !== 'undefined' ? window.location.pathname : `/book/${id}`)}`);
      return;
    }
    setIsReviewModalOpen(prev => !prev);
  };

  // Track view time for analytics
  const pageLoadTimeRef = useRef<number>(Date.now());

  useEffect(() => {
    // Track book view when component mounts
    if (id) {
      const tracker = getTracker();
      if (user?.id) {
        tracker.setUserId(user.id);
      }

      // Track initial view (will be refined with duration on unmount)
      trackEvent.bookView(id, realBook?.categoryId, 0);
    }

    // Cleanup: track actual time spent on page
    return () => {
      const duration = Math.round((Date.now() - pageLoadTimeRef.current) / 1000);
      if (id && duration > 0) {
        trackEvent.bookView(id, realBook?.categoryId, duration);
      }
    };
  }, [id, user?.id, realBook?.categoryId]);

  useEffect(() => {
    if (!id) return;
    setIsLoadingBook(true);
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    const fetchPromise = isUuid ? catalogApi.getBookById(id) : catalogApi.getBookBySlug(id);
    fetchPromise
      .then((res) => {
        const bookData = (res?.data as any)?.data || res?.data;
        if (bookData && (bookData.id || bookData.title)) {
          setRealBook(bookData);
          if (bookData.format === 'PHYSICAL') setSelectedFormat('physical');
          else if (bookData.format === 'DIGITAL') setSelectedFormat('ebook');
          else if (bookData.format === 'BOTH') setSelectedFormat('hybrid');

          try {
            personalizationService.recordBookInteraction(
              bookData.id,
              bookData.category?.id || bookData.categoryId,
              bookData.category?.name || bookData.categoryName,
              bookData.author?.name || bookData.authorName,
              bookData.publisher?.name || (bookData as any).publisherName,
              bookData.title
            );
          } catch { }
          setIsLoadingBook(false);
        } else {
          tryFallback();
        }
      })
      .catch(() => {
        tryFallback();
      });

    function tryFallback() {
      const fallback = isUuid ? catalogApi.getBookBySlug(id) : catalogApi.getBookById(id);
      fallback
        .then((res) => {
          const bookData = (res?.data as any)?.data || res?.data;
          if (bookData && (bookData.id || bookData.title)) {
            setRealBook(bookData);
            if (bookData.format === 'PHYSICAL') setSelectedFormat('physical');
            else if (bookData.format === 'DIGITAL') setSelectedFormat('ebook');
            else if (bookData.format === 'BOTH') setSelectedFormat('hybrid');

            try {
              personalizationService.recordBookInteraction(
                bookData.id,
                bookData.category?.id || bookData.categoryId,
                bookData.category?.name || bookData.categoryName,
                bookData.author?.name || bookData.authorName,
                bookData.publisher?.name || (bookData as any).publisherName,
                bookData.title
              );
            } catch { }
          }
        })
        .catch((err) => console.warn('Could not fetch book detail:', err))
        .finally(() => setIsLoadingBook(false));
    }
  }, [id]);

  useEffect(() => {
    let isCancelled = false;
    const targetStoreId = realBook?.storeId || realBook?.businessId || realBook?.business?.id;

    async function resolveStore() {
      if (targetStoreId) {
        try {
          const bizListRes = await businessApi.getPublicBusinesses({ limit: 50 }).catch(() => null);
          if (isCancelled) return;
          const businesses = Array.isArray(bizListRes?.data) ? bizListRes!.data : [];
          const lowerTarget = String(targetStoreId).trim().toLowerCase();
          const matchedBiz =
            businesses.find((biz: any) => {
              if (
                String(biz.id || '').toLowerCase() === lowerTarget ||
                String(biz.ownerId || '').toLowerCase() === lowerTarget ||
                String(biz.slug || '').toLowerCase() === lowerTarget
              ) {
                return true;
              }
              return Array.isArray(biz.stores) && biz.stores.some(
                (st: any) => String(st.id || '').toLowerCase() === lowerTarget || String(st.slug || '').toLowerCase() === lowerTarget,
              );
            }) || null;

          if (matchedBiz) {
            const matchedSubStore = Array.isArray((matchedBiz as any).stores)
              ? (matchedBiz as any).stores.find((st: any) => String(st.id || '').toLowerCase() === lowerTarget) || (matchedBiz as any).stores[0]
              : null;
            setStoreInfo({
              ...matchedBiz,
              name: matchedSubStore?.name || matchedBiz.displayName || matchedBiz.name,
              logo: matchedSubStore?.logo || matchedBiz.logo,
            });
            return;
          }

          // Fallback to single lookup only if not resolved from public business directory
          const storeRes = await businessApi.getStoreById(targetStoreId).catch(() => null);
          if (!isCancelled && storeRes?.success && storeRes.data) {
            setStoreInfo(storeRes.data);
            return;
          }
          const bizRes = await businessApi.getBusinessById(targetStoreId).catch(() => null);
          if (!isCancelled && bizRes?.success && bizRes.data) {
            setStoreInfo(bizRes.data);
          }
        } catch {
          // ignore
        }
      } else if (realBook?.business?.id || realBook?.business?.name) {
        setStoreInfo(realBook.business);
      }
    }

    resolveStore();

    if (realBook?.id) {
      flashSaleApi
        .getBookPrice(realBook.id)
        .then((res) => {
          if (!isCancelled && res?.success && res.data && res.data.salePrice) setFlashSaleInfo(res.data);
          else if (!isCancelled) setFlashSaleInfo(null);
        })
        .catch(() => { if (!isCancelled) setFlashSaleInfo(null); });

      discountApi
        .getDiscountByBookId(realBook.id)
        .then((res) => {
          if (!isCancelled && res?.success && res.data && (res.data.status === 'ACTIVE' || res.data.isCurrentlyActive)) {
            setBookDiscount(res.data);
          } else if (!isCancelled) {
            setBookDiscount(null);
          }
        })
        .catch(() => { if (!isCancelled) setBookDiscount(null); });
    }

    return () => {
      isCancelled = true;
    };
  }, [realBook]);

  const flashSaleInfoRef = useRef<any>(null);
  flashSaleInfoRef.current = flashSaleInfo;

  useFlashSaleRealtimeSync({
    enabled: Boolean(realBook?.id),
    bookIds: realBook?.id ? [realBook.id] : undefined,
    onUpdate: (evtPayload) => {
      if (!realBook?.id) return;
      invalidateFlashSaleCache();
      const prevFs = flashSaleInfoRef.current;
      flashSaleApi
        .getBookPrice(realBook.id)
        .then((res) => {
          const fresh = res?.success && res.data && res.data.salePrice ? res.data : null;
          setFlashSaleInfo(fresh);
          if (prevFs?.salePrice && !fresh) {
            showToast(
              'Ưu đãi Flash Sale cho sách này vừa kết thúc. Giá đã tự động cập nhật.',
              'info',
            );
          } else if (
            evtPayload?.eventType === 'flash_sale.early_ending_scheduled' &&
            fresh?.endsAt
          ) {
            showToast(
              'Flash Sale cho sách này sẽ kết thúc sớm sau 5 phút. Nhanh tay đặt hàng nhé!',
              'warning',
            );
          }
        })
        .catch(() => { });

      discountApi
        .getDiscountByBookId(realBook.id)
        .then((res) => {
          if (res?.success && res.data && (res.data.status === 'ACTIVE' || res.data.isCurrentlyActive)) {
            setBookDiscount(res.data);
          } else {
            setBookDiscount(null);
          }
        })
        .catch(() => { });
    },
  });

  useEffect(() => {
    if (!realBook?.id) return undefined;
    const unsubscribe = realtimeSyncBus.subscribe((message) => {
      if (
        message.type !== 'BOOK_UPDATED' &&
        message.type !== 'DRM_LICENSE_REVOKED' &&
        message.type !== 'DRM_LICENSE_RESTORED'
      ) {
        return;
      }
      const payload = message.payload as any;
      if (String(payload?.bookId || '') !== realBook.id) return;

      if (message.type === 'DRM_LICENSE_REVOKED' || message.type === 'DRM_LICENSE_RESTORED') {
        const isLocked = message.type === 'DRM_LICENSE_REVOKED';
        setRealBook((prev: any) =>
          prev
            ? {
                ...prev,
                drmLocked: isLocked,
                drmLockReason: isLocked ? payload?.reason || 'Ebook đang bị tạm khóa bản quyền' : null,
              }
            : prev
        );
      }

      const fetchTarget = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(realBook.id)
        ? catalogApi.getBookById(realBook.id)
        : catalogApi.getBookBySlug(realBook.slug || realBook.id);
      fetchTarget
        .then((res) => {
          const fresh = (res?.data as any)?.data || res?.data;
          if (fresh && (fresh.id || fresh.title)) setRealBook(fresh);
        })
        .catch(() => {});
    });
    const refreshBookSilently = () => {
      const fetchTarget = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(realBook.id)
        ? catalogApi.getBookById(realBook.id)
        : catalogApi.getBookBySlug(realBook.slug || realBook.id);
      fetchTarget
        .then((res) => {
          const fresh = (res?.data as any)?.data || res?.data;
          if (fresh && (fresh.id || fresh.title)) setRealBook(fresh);
        })
        .catch(() => {});
    };

    const pollTimer = setInterval(refreshBookSilently, 8000);
    window.addEventListener('focus', refreshBookSilently);

    return () => {
      unsubscribe();
      clearInterval(pollTimer);
      window.removeEventListener('focus', refreshBookSilently);
    };
  }, [realBook?.id, realBook?.slug]);

  useEffect(() => {
    if (!flashSaleInfo?.endsAt) {
      setFlashSaleSecondsLeft(0);
      return undefined;
    }
    const updateCountdown = () => {
      const seconds = Math.max(0, Math.ceil((new Date(flashSaleInfo.endsAt).getTime() - Date.now()) / 1000));
      setFlashSaleSecondsLeft(seconds);
      if (seconds === 0) setFlashSaleInfo(null);
    };
    updateCountdown();
    const timer = window.setInterval(updateCountdown, 1000);
    return () => window.clearInterval(timer);
  }, [flashSaleInfo?.endsAt]);

  const fetchBookReviews = useCallback((options?: { silent?: boolean }) => {
    // If realBook is not loaded yet and id is a slug (not UUID), wait for realBook to resolve
    const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    const bookTargetId = realBook?.id || (isUUID ? id : null);
    if (!bookTargetId) return;

    if (!options?.silent) {
      setIsLoadingReviews(true);
    }
    reviewApi
      .getBookReviews(
        bookTargetId,
        {
          rating: reviewsFilterRating,
          limit: 20,
        }
      )
      .then((res) => {
        if (res?.success && res.data) {
          setReviewsList(res.data.data || []);
          if (res.data.summary) {
            setReviewSummary(res.data.summary);
            reviewSummaryService.set(bookTargetId, res.data.summary);
          }
        }
      })
      .catch((err) => {
        console.warn('Could not fetch book reviews:', err);
      })
      .finally(() => {
        if (!options?.silent) {
          setIsLoadingReviews(false);
        }
      });
  }, [realBook?.id, id, reviewsFilterRating]);

  const currentUserReview = useMemo(() => {
    if (!user?.id) return null;
    return reviewsList.find((r) => r.author?.id === user.id) || null;
  }, [user?.id, reviewsList]);

  // Prioritize placing user's own review at the top & restrict auto-flagged reviews from public viewers
  const isSellerOrAdmin = useMemo(() => {
    if (!isLoggedIn || !user) return false;
    return Boolean(
      user.role === 'BUSINESS' ||
      user.role === 'PLATFORM_ADMIN' ||
      (user as any).role === 'SELLER' ||
      Boolean((user as any).business) ||
      Boolean(activeBusinessId)
    );
  }, [isLoggedIn, user, activeBusinessId]);

  const [visibleReviewCount, setVisibleReviewCount] = useState(3);
  const reviewSentinelRef = useRef<HTMLDivElement | null>(null);

  const displayedReviews = useMemo(() => {
    const visibleList = reviewsList.filter((r) => {
      if (r.status !== 'FLAGGED') return true;
      const isMine = Boolean(user?.id && r.author?.id === user.id);
      return isMine || isSellerOrAdmin;
    });
    if (!currentUserReview) return visibleList;
    const myReview = visibleList.find((r) => String(r.id) === String(currentUserReview.id));
    if (!myReview) return visibleList;
    const others = visibleList.filter((r) => String(r.id) !== String(currentUserReview.id));
    return [myReview, ...others];
  }, [reviewsList, currentUserReview, user?.id, isSellerOrAdmin]);

  useEffect(() => {
    fetchBookReviews();
  }, [fetchBookReviews]);

  // Real-time synchronization: cross-tab, local events, & WebSocket review replies
  useEffect(() => {
    const handleSync = (e?: any) => {
      const targetId = realBook?.id || id;
      if (!e?.detail?.bookId || e?.detail?.bookId === targetId) {
        fetchBookReviews({ silent: true });
      }
    };
    const handleReplySync = (e?: any) => {
      const detail = e?.detail;
      if (detail?.reviewId && detail?.reply) {
        setReviewsList((prev) =>
          prev.map((r) =>
            String(r.id) === String(detail.reviewId)
              ? {
                ...r,
                replies: (r.replies || []).some((x) => String(x.id) === String(detail.reply.id))
                  ? r.replies
                  : [...(r.replies || []), detail.reply],
              }
              : r
          )
        );
      }
      fetchBookReviews({ silent: true });
    };
    const handleStorage = (e: StorageEvent) => {
      if (e.key === 'huki_review_sync') {
        fetchBookReviews({ silent: true });
      }
    };
    const unsubscribeNotifs = realtimeSyncBus.subscribe((event) => {
      if (event.type === 'NOTIFICATIONS_UPDATED') {
        const type = String((event.payload as any)?.type || '').toUpperCase();
        if (!type || type === 'NEW_REVIEW' || type === 'NEW_REPLY') {
          fetchBookReviews({ silent: true });
        }
      }
    });
    window.addEventListener('huki_review_created', handleSync);
    window.addEventListener('huki_review_reply_created', handleReplySync);
    window.addEventListener('storage', handleStorage);
    return () => {
      unsubscribeNotifs();
      window.removeEventListener('huki_review_created', handleSync);
      window.removeEventListener('huki_review_reply_created', handleReplySync);
      window.removeEventListener('storage', handleStorage);
    };
  }, [fetchBookReviews, realBook?.id, id]);

  const activeReviewBookId = useMemo(() => {
    const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    return realBook?.id || (isUUID ? id : undefined);
  }, [realBook?.id, id]);

  useReviewSocket({
    bookId: activeReviewBookId,
    enabled: Boolean(activeReviewBookId),
    onReviewCreated: (evt) => {
      if (evt.summary) {
        setReviewSummary(evt.summary);
        if (activeReviewBookId) {
          reviewSummaryService.set(activeReviewBookId, evt.summary);
        }
      }
      if (evt.review) {
        const incoming = evt.review;
        if (!reviewsFilterRating || incoming.rating === reviewsFilterRating) {
          setReviewsList((prev) => {
            if (prev.some((r) => String(r.id) === String(incoming.id))) return prev;
            return [incoming, ...prev];
          });
        }
      } else {
        fetchBookReviews({ silent: true });
      }
    },
    onReviewUpdated: (evt) => {
      if (evt.summary) {
        setReviewSummary(evt.summary);
        if (activeReviewBookId) {
          reviewSummaryService.set(activeReviewBookId, evt.summary);
        }
      }
      if (evt.review) {
        const updated = evt.review;
        setReviewsList((prev) =>
          prev.map((r) => (String(r.id) === String(updated.id) ? { ...r, ...updated } : r)),
        );
      } else {
        fetchBookReviews({ silent: true });
      }
    },
    onReviewReplied: (evt) => {
      if (evt.reviewId && evt.reply) {
        setReviewsList((prev) =>
          prev.map((r) =>
            String(r.id) === String(evt.reviewId)
              ? {
                ...r,
                replies: (r.replies || []).some((x) => String(x.id) === String(evt.reply!.id))
                  ? r.replies
                  : [...(r.replies || []), evt.reply!],
              }
              : r,
          ),
        );
      } else {
        fetchBookReviews({ silent: true });
      }
    },
    onReviewHelpful: (evt) => {
      if (evt.reviewId && typeof evt.helpfulCount === 'number') {
        setReviewsList((prev) =>
          prev.map((r) =>
            String(r.id) === String(evt.reviewId)
              ? { ...r, helpfulCount: evt.helpfulCount! }
              : r,
          ),
        );
      }
    },
    onReviewRemoved: (evt) => {
      if (evt.reviewId) {
        setReviewsList((prev) => prev.filter((r) => String(r.id) !== String(evt.reviewId)));
      }
      fetchBookReviews({ silent: true });
    },
  });

  // RT-03: Realtime inventory reservation watcher for this book
  useEffect(() => {
    const handleInventorySync = (msg: any) => {
      if (msg.type === 'INVENTORY_UPDATED' && msg.payload) {
        const payload = msg.payload as InventoryUpdatePayload;
        const currentTargetId = realBook?.id || id;
        const currentSlug = realBook?.slug;

        const isTarget =
          payload.bookId === currentTargetId ||
          payload.bookId === currentSlug ||
          payload.bookId === id ||
          Boolean(
            payload.bookTitle &&
            realBook?.title &&
            payload.bookTitle.trim().toLowerCase() === realBook.title.trim().toLowerCase()
          );

        if (isTarget) {
          setRealBook((prev: any) => {
            if (!prev) return prev;
            const currentStock = Number(prev.stock ?? prev.physicalDetails?.stock ?? 0);
            const currentReserved = Number(prev.reserved ?? prev.physicalDetails?.reserved ?? 0);
            const delta = payload.quantityDelta || 0;

            let nextStock = payload.totalStock !== undefined ? payload.totalStock : currentStock;
            let nextReserved = payload.reservedStock !== undefined ? payload.reservedStock : currentReserved;

            if (payload.action === 'RESERVED' && payload.reservedStock === undefined) {
              nextReserved = currentReserved + delta;
            } else if (payload.action === 'RELEASED' && payload.reservedStock === undefined) {
              nextReserved = Math.max(0, currentReserved - delta);
            } else if (payload.action === 'COMMITTED' && payload.reservedStock === undefined) {
              nextReserved = Math.max(0, currentReserved - delta);
              nextStock = Math.max(0, currentStock - delta);
            }

            const nextAvailable = payload.availableStock !== undefined
              ? payload.availableStock
              : Math.max(0, nextStock - nextReserved);

            return {
              ...prev,
              stock: nextStock,
              reserved: nextReserved,
              available: nextAvailable,
              physicalDetails: {
                ...(prev.physicalDetails || {}),
                stock: nextStock,
                reserved: nextReserved,
              },
            };
          });

          // Also re-fetch authoritative data from backend
          if (id) {
            const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
            const queryApi = isUuid ? catalogApi.getBookById(id) : catalogApi.getBookBySlug(id);
            queryApi
              .then((res) => {
                const fresh = (res?.data as any)?.data || res?.data;
                if (fresh && (fresh.id || fresh.title)) {
                  setRealBook(fresh);
                }
              })
              .catch(() => { });
          }

          if (payload.action === 'RESERVED') {
            showToast('Cuốn sách này vừa có khách đặt đơn giữ chỗ.', 'warning');
          } else if (payload.action === 'RELEASED') {
            showToast('Tồn kho khả dụng vừa được cập nhật lại.', 'info');
          } else if (payload.action === 'MANUAL_ADJUST') {
            showToast('Người bán vừa cập nhật lại số lượng tồn kho sách.', 'info');
          } else if (payload.action === 'COMMITTED') {
            showToast('Đã có giao dịch thanh toán thành công cho cuốn sách này.', 'info');
          }
        }
      } else if (msg.type === 'ORDER_CANCELLED' || msg.type === 'ORDER_PAYMENT_SUCCEEDED') {
        // Re-fetch to ensure stock is 100% in sync with database
        if (id) {
          const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
          const queryApi = isUuid ? catalogApi.getBookById(id) : catalogApi.getBookBySlug(id);
          queryApi
            .then((res) => {
              const fresh = (res?.data as any)?.data || res?.data;
              if (fresh && (fresh.id || fresh.title)) {
                setRealBook(fresh);
              }
            })
            .catch(() => { });
        }
      }
    };

    const unsubscribe = realtimeSyncBus.subscribe(handleInventorySync);
    return () => {
      unsubscribe();
    };
  }, [realBook?.id, realBook?.slug, realBook?.title, id, showToast]);

  useEffect(() => {
    if (isLoggedIn && (storeInfo?.id || realBook?.businessId)) {
      const candidates = [
        storeInfo?.id,
        (storeInfo as any)?.businessId,
        realBook?.businessId,
      ].filter(Boolean) as string[];
      businessApi
        .getMyFollowedBusinessIds()
        .then((res) => {
          if (res?.success && Array.isArray(res.data)) {
            setIsFollowingStore(candidates.some((cid) => res.data!.includes(cid)));
          }
        })
        .catch(() => { });
    }
  }, [isLoggedIn, storeInfo?.id, realBook?.businessId]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (followDropdownRef.current && !followDropdownRef.current.contains(e.target as Node)) {
        setIsFollowDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    if (!isUnfollowModalOpen) {
      setUnfollowCountdown(5);
      return undefined;
    }
    setUnfollowCountdown(5);
    const timer = window.setInterval(() => {
      setUnfollowCountdown((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [isUnfollowModalOpen]);

  const handleFollowStore = async () => {
    if (!isLoggedIn) {
      showToast('Vui lòng đăng nhập để theo dõi gian hàng!', 'warning');
      return;
    }
    const targetBizId = publisherProfile.id || storeInfo?.id || realBook?.businessId;
    if (!targetBizId) return;

    try {
      const res = await businessApi.followBusiness(targetBizId);
      if (res?.success) {
        setIsFollowingStore(true);
        showToast(`Đã theo dõi gian hàng ${publisherProfile.name}!`, 'success');
        // Track follow store event cho recommendation engine
        trackEvent.followStore?.(targetBizId, realBook?.categoryId);
      } else {
        showToast(res?.error?.message || 'Không thể theo dõi gian hàng', 'error');
      }
    } catch {
      showToast('Có lỗi xảy ra khi theo dõi gian hàng', 'error');
    }
  };

  const handleConfirmUnfollow = async () => {
    if (unfollowCountdown > 0) return;
    const targetBizId = publisherProfile.id || storeInfo?.id || realBook?.businessId;
    if (!targetBizId) return;

    setIsUnfollowing(true);
    try {
      const res = await businessApi.unfollowBusiness(targetBizId);
      if (res?.success) {
        setIsFollowingStore(false);
        setIsFollowDropdownOpen(false);
        setIsUnfollowModalOpen(false);
        showToast(`Đã hủy theo dõi gian hàng ${publisherProfile.name}!`, 'info');
      } else {
        showToast(res?.error?.message || 'Không thể hủy theo dõi', 'error');
      }
    } catch {
      showToast('Có lỗi xảy ra khi hủy theo dõi', 'error');
    } finally {
      setIsUnfollowing(false);
    }
  };

  const flashSaleCountdown = useMemo(() => {
    const hours = Math.floor(flashSaleSecondsLeft / 3600);
    const minutes = Math.floor((flashSaleSecondsLeft % 3600) / 60);
    const seconds = flashSaleSecondsLeft % 60;
    return [hours, minutes, seconds].map((value) => String(value).padStart(2, '0')).join(':');
  }, [flashSaleSecondsLeft]);

  const book = useMemo<BookDetailData>(() => {
    if (realBook) {
      const authorName = typeof realBook.author === 'object' ? realBook.author?.name : realBook.author || 'Tác giả HUKI';
      const publisherName =
        typeof realBook.publisher === 'object'
          ? realBook.publisher?.name
          : realBook.publisher || 'Đang cập nhật';
      const issuingCompanyName =
        typeof realBook.issuingCompany === 'object'
          ? realBook.issuingCompany?.name
          : realBook.issuingCompany || '';
      const translatorName =
        typeof realBook.translator === 'object'
          ? realBook.translator?.name
          : realBook.translator || '';
      const rawPages =
        realBook.pageCount ??
        realBook.physicalDetails?.pageCount ??
        realBook.physicalDetails?.pages ??
        (realBook as any)?.pages;
      const parsedPages =
        typeof rawPages === 'number' && Number.isFinite(rawPages) && rawPages > 0
          ? Math.trunc(rawPages)
          : typeof rawPages === 'string' && /^\d+$/.test(rawPages.trim()) && Number(rawPages) > 0
            ? Number(rawPages)
            : undefined;
      const categoryName = typeof realBook.category === 'object' ? realBook.category?.name : realBook.category || 'Văn học & Tri thức';
      const priceVal = typeof realBook.price === 'number' ? realBook.price : 150000;
      const originalPriceVal =
        typeof realBook.originalPrice === 'number' && realBook.originalPrice > priceVal
          ? realBook.originalPrice
          : realBook.originalPrice;
      const stockVal = typeof realBook.stock === 'number' ? realBook.stock : (realBook.physicalDetails?.stock ?? 0);
      const reservedVal = typeof realBook.reserved === 'number' ? realBook.reserved : (realBook.physicalDetails?.reserved ?? 0);
      const availableVal = typeof realBook.available === 'number' ? realBook.available : Math.max(0, stockVal - reservedVal);
      const rawWeight = realBook.weight ?? realBook.physicalDetails?.weight;
      const parsedWeight =
        typeof rawWeight === 'number' && Number.isFinite(rawWeight) && rawWeight > 0
          ? rawWeight
          : typeof rawWeight === 'string' && Number(rawWeight) > 0
            ? Number(rawWeight)
            : undefined;
      const parsedDimensions =
        (realBook.dimensions || realBook.physicalDetails?.dimensions || '')?.trim() || undefined;
      const authorBio = typeof realBook.author === 'object' ? realBook.author?.bio : undefined;

      return {
        id: realBook.id,
        slug: realBook.slug,
        title: realBook.title || 'Sách Tuyển Chọn',
        author: authorName || 'Tác giả HUKI',
        authorBio: authorBio || undefined,
        publisher: publisherName || 'Đang cập nhật',
        issuingCompany: issuingCompanyName || undefined,
        translator: translatorName || undefined,
        publishingLicenseNumber: realBook.publishingLicenseNumber || undefined,
        language: realBook.language || (realBook as any)?.language_code || 'Tiếng Việt',
        category: categoryName || 'Văn học & Tri thức',
        isbn: realBook.isbn || undefined,
        cover: realBook.coverUrl || realBook.coverImage || 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?auto=format&fit=crop&q=80&w=600',
        coverImage: realBook.coverUrl || realBook.coverImage,
        description: realBook.description || 'Cuốn sách được xuất bản chính thức trên hệ thống HUKI.',
        price: priceVal,
        priceEbook: Number(realBook.priceEbook || (realBook as any).ebookPrice) || (realBook.format === 'DIGITAL' ? priceVal : Math.round(priceVal * 0.6)),
        pricePaper: Number(realBook.pricePaper || (realBook as any).physicalPrice) || priceVal,
        priceCombo: Number(realBook.priceCombo || (realBook as any).comboPrice) || (realBook.format === 'BOTH' ? priceVal : Math.round(priceVal * 1.3)),
        originalPrice: originalPriceVal,
        rating: 5.0,
        reviewCount: 120,
        readCount: 850,
        pages: parsedPages,
        stock: stockVal,
        reserved: reservedVal,
        available: availableVal,
        weight: parsedWeight,
        dimensions: parsedDimensions,
        physicalEnabled: realBook.physicalEnabled ?? realBook.physicalDetails?.physicalEnabled ?? (realBook.format !== 'DIGITAL'),
        digitalEnabled: realBook.digitalEnabled ?? realBook.digitalDetails?.digitalEnabled ?? (realBook.format !== 'PHYSICAL'),
        accessType: realBook.accessType || realBook.digitalDetails?.accessType || undefined,
        hasPdf: Boolean(realBook.hasPdf || realBook.hasSourceFile || realBook.digitalDetails?.pdfKey),
        hasEpub: Boolean(realBook.hasEpub || realBook.digitalDetails?.epubKey),
        hasSourceFile: Boolean(realBook.hasSourceFile || realBook.digitalDetails?.pdfKey),
        hasPreviewFile: Boolean(realBook.hasPreviewFile || realBook.digitalDetails?.previewPdfKey),
        publishedAt: realBook.publishedAt || undefined,
        format: realBook.format || 'BOTH',
        status: realBook.status || 'PUBLISHED',
        isBestseller: Boolean(realBook.isBestseller),
        isReal: true,
      };
    }
    return {
      id: id || '',
      slug: id || '',
      title: 'Tác phẩm đang cập nhật',
      author: 'Đang cập nhật',
      publisher: 'Đang cập nhật',
      category: 'Đang cập nhật',
      isbn: '',
      cover: '/banners/hero-library.jpg',
      coverImage: '/banners/hero-library.jpg',
      description: 'Tác phẩm đang được cập nhật thông tin.',
      price: 0,
      priceEbook: 0,
      pricePaper: 0,
      priceCombo: 0,
      originalPrice: 0,
      rating: 5.0,
      reviewCount: 0,
      readCount: 0,
      stock: 0,
      reserved: 0,
      available: 0,
      format: 'PHYSICAL',
      isBestseller: false,
      isReal: false,
    };
  }, [id, realBook, storeInfo]);

  const publisherReviewStats = useMemo(() => {
    const rawRating = storeInfo?.rating || realBook?.business?.rating;
    const rawCount = storeInfo?.reviewsCount || storeInfo?.reviewCount || realBook?.business?.reviewsCount;
    if (rawCount && Number(rawCount) > 0) {
      return {
        rating: Number(rawRating || 5.0),
        reviewsCount: String(rawCount),
        hasReviews: true,
      };
    }
    if (reviewSummary && reviewSummary.totalReviews > 0) {
      return {
        rating: reviewSummary.averageRating,
        reviewsCount: String(reviewSummary.totalReviews),
        hasReviews: true,
      };
    }
    return {
      rating: 5.0,
      reviewsCount: '0',
      hasReviews: false,
    };
  }, [storeInfo, realBook, reviewSummary]);

  const publisherProfile = useMemo(() => {
    // Tuyệt đối không lấy Nhà xuất bản (book.publisher) làm tên/slug Gian Hàng (Shop)
    const defaultName =
      realBook?.business?.displayName ||
      realBook?.business?.name ||
      'Gian Hàng HUKI';

    const storeLogo =
      sanitizeImageUrl(storeInfo?.logo) ||
      sanitizeImageUrl(storeInfo?.stores?.[0]?.logo) ||
      sanitizeImageUrl(storeInfo?.avatar) ||
      sanitizeImageUrl(realBook?.business?.logo) ||
      sanitizeImageUrl(realBook?.business?.stores?.[0]?.logo) ||
      sanitizeImageUrl(realBook?.business?.avatar) ||
      null;

    if (storeInfo) {
      return {
        id: storeInfo.id,
        name: storeInfo.name || defaultName,
        slug: storeInfo.slug || storeInfo.stores?.[0]?.slug || storeInfo.id,
        logo: storeLogo,
        description: storeInfo.description || storeInfo.stores?.[0]?.description || 'Gian hàng phân phối chính thức được chứng nhận bởi HUKI Platform.',
        address: storeInfo.address || 'Hà Nội & TP. Hồ Chí Minh, Việt Nam',
        rating: publisherReviewStats.rating,
        reviewsCount: publisherReviewStats.reviewsCount,
        hasReviews: publisherReviewStats.hasReviews,
        responseRate: '99%',
        isVerified: true,
        hasShopPage: true,
      };
    }
    if (realBook?.business) {
      return {
        id: realBook.business.id || realBook.business.slug || 'stores',
        name: realBook.business.displayName || realBook.business.name || defaultName,
        slug: realBook.business.slug || realBook.business.stores?.[0]?.slug || realBook.business.id,
        logo: storeLogo,
        description: realBook.business.description || realBook.business.stores?.[0]?.description || 'Gian hàng phân phối chính thức được chứng nhận bởi HUKI Platform.',
        address: realBook.business.address || 'Hà Nội & TP. Hồ Chí Minh, Việt Nam',
        rating: publisherReviewStats.rating,
        reviewsCount: publisherReviewStats.reviewsCount,
        hasReviews: publisherReviewStats.hasReviews,
        responseRate: '99%',
        isVerified: true,
        hasShopPage: true,
      };
    }
    return {
      id: realBook?.storeId || realBook?.businessId || '',
      name: defaultName,
      slug: '',
      logo: storeLogo,
      description: 'Gian hàng đối tác chính hãng trên hệ sinh thái HUKI Platform.',
      address: 'Hà Nội & TP. Hồ Chí Minh, Việt Nam',
      rating: publisherReviewStats.rating,
      reviewsCount: publisherReviewStats.reviewsCount,
      hasReviews: publisherReviewStats.hasReviews,
      responseRate: '99%',
      isVerified: Boolean(realBook?.storeId || realBook?.businessId),
      hasShopPage: false,
    };
  }, [storeInfo, realBook, publisherReviewStats]);

  const formatPricing = useMemo(() => {
    const bookFormat = realBook?.format || book.format || 'BOTH';

    // Determine true original base price (e.g. 110.000)
    const originalBasePrice =
      book.originalPrice && Number(book.originalPrice) > 0
        ? Number(book.originalPrice)
        : Number(book.price) || 0;

    let salePrice = Number(book.price) || 0;

    let discountPercentValue = 0;
    let discountFixedValue = 0;

    const nowMs = Date.now();
    const isWithinDiscountWindow = Boolean(
      bookDiscount &&
        bookDiscount.status === 'ACTIVE' &&
        (bookDiscount.isCurrentlyActive === true ||
          (bookDiscount.startsAt &&
            bookDiscount.expiresAt &&
            nowMs >= new Date(bookDiscount.startsAt).getTime() &&
            nowMs <= new Date(bookDiscount.expiresAt).getTime()))
    );
    const hasActiveBookDiscount = isWithinDiscountWindow;
    const hasActiveFlashSale = Boolean(flashSaleInfo?.salePrice);

    if (hasActiveBookDiscount && bookDiscount) {
      if (bookDiscount.type === 'PERCENTAGE') {
        discountPercentValue = Number(bookDiscount.value);
        const discountAmt = Math.round(originalBasePrice * (discountPercentValue / 100));
        salePrice = Math.max(0, originalBasePrice - discountAmt);
      } else if (bookDiscount.type === 'FIXED_AMOUNT') {
        discountFixedValue = Number(bookDiscount.value);
        const discountAmt = Math.min(originalBasePrice, discountFixedValue);
        salePrice = Math.max(0, originalBasePrice - discountAmt);
      }
    } else if (!hasActiveFlashSale && !bookDiscount && book.originalPrice && Number(book.originalPrice) > Number(book.price)) {
      salePrice = Number(book.price);
      discountPercentValue = Math.round(((originalBasePrice - salePrice) / originalBasePrice) * 100);
    } else {
      salePrice = originalBasePrice;
    }

    // Helper to calculate discounted price for any base price
    const calcSalePrice = (base: number) => {
      if (discountPercentValue > 0) {
        return Math.max(0, Math.round(base * (1 - discountPercentValue / 100)));
      }
      if (discountFixedValue > 0 && originalBasePrice > 0) {
        const discountRatio = discountFixedValue / originalBasePrice;
        return Math.max(0, Math.round(base * (1 - discountRatio)));
      }
      return base;
    };

    // 1. SÁCH GIẤY (PHYSICAL ONLY) -> Chỉ hiển thị 1 lựa chọn: Mua sách giấy
    if (bookFormat === 'PHYSICAL') {
      return {
        physical: {
          type: 'physical',
          title: 'Sách Giấy Bìa Mềm',
          subtitle: 'Giấy xốp ngà chống lóa',
          price: salePrice,
          originalPrice: originalBasePrice,
          badge: 'GIAO TẬN NƠI',
          icon: 'local_shipping',
          delivery: 'Giao trong 2-3 ngày làm việc',
          note: 'Tặng kèm bookmark độc quyền',
        },
      };
    }

    // 2. EBOOK (DIGITAL ONLY) -> Chỉ hiển thị 1 lựa chọn: Mua Ebook
    if (bookFormat === 'DIGITAL') {
      return {
        ebook: {
          type: 'ebook',
          title: 'Ebook Bản Quyền',
          subtitle: 'Đọc tức thì trên App & Web',
          price: salePrice,
          originalPrice: originalBasePrice,
          badge: 'ĐỌC NGAY',
          icon: 'bolt',
          delivery: 'Kích hoạt ngay vào Tủ Sách cá nhân',
          note: 'Hỗ trợ DRM đọc trên 5 thiết bị',
        },
      };
    }

    // 3. COMBO HYBRID (BOTH) -> Hiển thị cả 3 lựa chọn: Sách giấy, Ebook, Combo
    const discountTargetFmt = hasActiveBookDiscount && bookDiscount ? (bookDiscount.targetFormat || 'PAPER') : null;
    const comboOriginalPrice = originalBasePrice;
    const comboSalePrice =
      discountTargetFmt === 'BOTH'
        ? calcSalePrice(comboOriginalPrice)
        : !hasActiveBookDiscount && !hasActiveFlashSale && !bookDiscount
          ? salePrice
          : comboOriginalPrice;

    const physicalOriginalPrice =
      Number(realBook?.pricePaper || (realBook as any)?.physicalPrice) ||
      (comboOriginalPrice > 0 ? Math.round(comboOriginalPrice * 0.75) : 0);
    const physicalSalePrice =
      hasActiveBookDiscount && discountTargetFmt === 'PAPER'
        ? calcSalePrice(physicalOriginalPrice)
        : physicalOriginalPrice;

    const ebookOriginalPrice =
      Number(realBook?.priceEbook || (realBook as any)?.ebookPrice) ||
      (comboOriginalPrice > 0 ? Math.round(comboOriginalPrice * 0.45) : 0);
    const ebookSalePrice =
      hasActiveBookDiscount && discountTargetFmt === 'DIGITAL'
        ? calcSalePrice(ebookOriginalPrice)
        : ebookOriginalPrice;

    return {
      physical: {
        type: 'physical',
        title: 'Sách Giấy Bìa Mềm',
        subtitle: 'Bản in truyền thống',
        price: physicalSalePrice,
        originalPrice: physicalOriginalPrice,
        badge: 'GIAO TẬN NƠI',
        icon: 'local_shipping',
        delivery: 'Giao trong 2-3 ngày làm việc',
        note: 'Tặng kèm bookmark độc quyền',
      },
      ebook: {
        type: 'ebook',
        title: 'Ebook Bản Quyền',
        subtitle: 'Đọc tức thì trên App & Web',
        price: ebookSalePrice,
        originalPrice: ebookOriginalPrice,
        badge: 'ĐỌC NGAY',
        icon: 'bolt',
        delivery: 'Kích hoạt ngay vào Tủ Sách cá nhân',
        note: 'Hỗ trợ DRM đọc trên 5 thiết bị',
      },
      hybrid: {
        type: 'hybrid',
        title: 'Combo Giấy + Ebook',
        subtitle: 'Tiết kiệm nhất',
        price: comboSalePrice,
        originalPrice: comboOriginalPrice,
        badge: 'TIẾT KIỆM',
        icon: 'auto_awesome',
        delivery: 'Đọc Ebook ngay + Giao Sách Giấy',
        note: 'Trọn bộ giải pháp đọc kép tiện lợi',
      },
    };
  }, [book, bookDiscount, realBook, flashSaleInfo?.salePrice]);

  // Ensure selectedFormat is always valid for the available options
  useEffect(() => {
    const availableKeys = Object.keys(formatPricing);
    if (availableKeys.length > 0 && !availableKeys.includes(selectedFormat)) {
      setSelectedFormat(availableKeys[0]);
    }
  }, [formatPricing, selectedFormat]);

  // Auto-focus the exact format participating in Flash Sale on initial load (never overrides manual clicks)
  useEffect(() => {
    if (!flashSaleInfo || hasManualFormatChoiceRef.current) return;
    const targetFmt =
      normalizeFlashSaleTargetFormat(flashSaleInfo.targetFormat || flashSaleInfo.format) ||
      normalizeFlashSaleTargetFormat(realBook?.format || book.format) ||
      'PHYSICAL';
    const preferredKey =
      targetFmt === 'DIGITAL' ? 'ebook' : targetFmt === 'BOTH' ? 'hybrid' : 'physical';
    const availableKeys = Object.keys(formatPricing);
    if (availableKeys.includes(preferredKey) && selectedFormat !== preferredKey) {
      setSelectedFormat(preferredKey);
    }
  }, [flashSaleInfo, formatPricing, realBook?.format, book.format, selectedFormat]);

  const currentPrice =
    (formatPricing as any)[selectedFormat] || Object.values(formatPricing)[0] || {
      type: 'physical',
      title: 'Sách Giấy Bìa Mềm',
      price: book.price || 0,
      originalPrice: book.originalPrice || book.price || 0,
    };

  const isSelectedFormatFlashSale = useMemo(
    () =>
      doesFlashSaleMatchPurchaseFormat(
        flashSaleInfo,
        selectedFormat,
        realBook?.format || book.format,
      ),
    [flashSaleInfo, selectedFormat, realBook?.format, book.format],
  );
  const activeFlashSale = isSelectedFormatFlashSale ? flashSaleInfo : null;

  const flashSaleTargetKey = useMemo(() => {
    if (!flashSaleInfo?.salePrice) return null;
    const fmt =
      normalizeFlashSaleTargetFormat(flashSaleInfo.targetFormat || flashSaleInfo.format) ||
      normalizeFlashSaleTargetFormat(realBook?.format || book.format) ||
      'PHYSICAL';
    return fmt === 'DIGITAL' ? 'ebook' : fmt === 'BOTH' ? 'hybrid' : 'physical';
  }, [flashSaleInfo, realBook?.format, book.format]);

  const isCurrentFormatDiscounted = Boolean(
    activeFlashSale || (currentPrice && currentPrice.originalPrice > currentPrice.price)
  );
  const discountPercent = activeFlashSale?.discountPercent
    ? activeFlashSale.discountPercent
    : isCurrentFormatDiscounted
      ? (bookDiscount && bookDiscount.type === 'PERCENTAGE'
          ? Number(bookDiscount.value)
          : Math.round(((currentPrice.originalPrice - currentPrice.price) / currentPrice.originalPrice) * 100))
      : 0;
  const isPhysicalSelected = selectedFormat === 'physical' || selectedFormat === 'hybrid';
  const physicalAvailable =
    book.available !== undefined
      ? Number(book.available)
      : book.stock !== undefined
        ? Math.max(0, Number(book.stock) - Number(book.reserved || 0))
        : null;
  const isOutOfStock = isPhysicalSelected && physicalAvailable !== null && physicalAvailable <= 0;
  const isLowStock = isPhysicalSelected && physicalAvailable !== null && physicalAvailable > 0 && physicalAvailable <= 5;

  // Shopee Policy: Chặn người bán tự mua sách từ gian hàng của chính mình
  const isSuspended = Boolean(
    realBook?.status === 'SUSPENDED' ||
    (realBook as any)?.status === 'BLOCKED' ||
    book.status === 'SUSPENDED'
  );
  const isDrmLocked = Boolean((realBook as any)?.drmLocked || (book as any)?.drmLocked);
  const isSelectedFormatDrmLocked =
    isDrmLocked && (selectedFormat === 'ebook' || selectedFormat === 'hybrid');

  useEffect(() => {
    if (
      isDrmLocked &&
      (selectedFormat === 'ebook' || selectedFormat === 'hybrid') &&
      (formatPricing as any)?.physical
    ) {
      setSelectedFormat('physical');
    }
  }, [isDrmLocked, selectedFormat, formatPricing]);

  const isOwnerOfBook = Boolean(
    user && (
      (user.id && (user.id === realBook?.ownerUserId || user.id === (book as any)?.ownerUserId)) ||
      (user.business?.id && (user.business.id === realBook?.businessId || user.business.id === realBook?.storeId || user.business.id === (book as any)?.businessId)) ||
      (user.id && (user.id === realBook?.sellerId || user.id === (book as any)?.sellerId || user.id === realBook?.business?.ownerId))
    )
  );

  const isSingleUnitFormat = selectedFormat === 'ebook' || selectedFormat === 'hybrid';
  const isSingleUnitInCart = Boolean(
    isSingleUnitFormat &&
    cartItems.some((ci) => {
      if (ci.bookId !== book.id) return false;
      const rawFmt = String(ci.apiFormat || ci.format || '').toUpperCase();
      if (selectedFormat === 'ebook') return rawFmt === 'DIGITAL' || ci.type === 'ebook';
      return rawFmt === 'BOTH' || rawFmt.includes('COMBO') || rawFmt.includes('HYBRID');
    })
  );

  const handleAddToCart = async () => {
    if (isSuspended) {
      showToast('Tác phẩm này đang tạm ngưng lưu hành để kiểm tra tiêu chuẩn.', 'warning');
      return;
    }
    if (isOwnerOfBook) {
      showToast('Bạn không thể mua sản phẩm từ gian hàng của chính mình (chính sách Shopee).', 'warning');
      return;
    }
    if (isSingleUnitInCart) {
      showToast('Ebook / Combo bản quyền đã có trong giỏ hàng (giới hạn số lượng 1).', 'warning');
      return;
    }
    if (isOutOfStock) {
      showToast('Sách giấy hiện đang tạm hết hàng!', 'error');
      return;
    }
    if (activeFlashSale && quantity > (activeFlashSale.maxPerUser || 1)) {
      showToast(`Flash Sale giới hạn tối đa ${activeFlashSale.maxPerUser || 1} cuốn/khách`, 'warning');
      return;
    }

    // Track add to cart event
    trackEvent.addToCart(book.id, realBook?.categoryId);

    const resolvedStoreName =
      storeInfo?.name ||
      (realBook as any)?.storeName ||
      (realBook as any)?.store?.name ||
      realBook?.business?.displayName ||
      realBook?.business?.name ||
      'Nhà Sách HuKi Official';

    await addItem({
      id: `${book.id}-${selectedFormat}`,
      bookId: book.id,
      title: book.title,
      author: book.author,
      publisher: book.publisher,
      storeName: resolvedStoreName,
      storeId: realBook?.storeId || realBook?.businessId || storeInfo?.id || publisherProfile?.id,
      price: activeFlashSale ? activeFlashSale.salePrice : currentPrice.price,
      originalPrice: activeFlashSale ? activeFlashSale.originalPrice : currentPrice.originalPrice,
      format: currentPrice.title,
      type: selectedFormat === 'ebook' ? 'ebook' : selectedFormat === 'hybrid' ? 'hybrid' : 'physical',
      cover: book.cover,
      quantity: isSingleUnitFormat ? 1 : quantity,
    });
  };

  const handleBuyNow = () => {
    if (isSuspended) {
      showToast('Tác phẩm này đang tạm ngưng lưu hành để kiểm tra tiêu chuẩn.', 'warning');
      return;
    }
    if (isOwnerOfBook) {
      showToast('Bạn không thể mua sản phẩm từ gian hàng của chính mình (chính sách Shopee).', 'warning');
      return;
    }
    if (isOutOfStock) {
      showToast('Sách giấy hiện đang tạm hết hàng!', 'error');
      return;
    }
    if (activeFlashSale && quantity > (activeFlashSale.maxPerUser || 1)) {
      showToast(`Flash Sale giới hạn tối đa ${activeFlashSale.maxPerUser || 1} cuốn/khách`, 'warning');
      return;
    }

    const buyFormat =
      selectedFormat === 'ebook'
        ? 'DIGITAL'
        : selectedFormat === 'hybrid'
          ? 'BOTH'
          : 'PHYSICAL';
    const buyPrice = activeFlashSale ? activeFlashSale.salePrice : currentPrice.price;
    const buyOriginalPrice = activeFlashSale ? activeFlashSale.originalPrice : currentPrice.originalPrice;

    const resolvedStoreName =
      storeInfo?.name ||
      (realBook as any)?.storeName ||
      (realBook as any)?.store?.name ||
      (realBook as any)?.business?.displayName ||
      (realBook as any)?.business?.name ||
      'Nhà Sách HuKi Official';

    const directItem = {
      id: `${book.id}-direct-${Date.now()}`,
      bookId: book.id,
      title: book.title,
      author: typeof book.author === 'string' ? book.author : (book.author as any)?.name || 'Tác giả HUKI',
      price: buyPrice,
      originalPrice: buyOriginalPrice,
      cover: book.cover || book.coverImage,
      quantity: quantity || 1,
      format: buyFormat,
      type: selectedFormat === 'ebook' ? 'ebook' : selectedFormat === 'hybrid' ? 'hybrid' : 'physical',
      storeId: realBook?.storeId || realBook?.businessId || storeInfo?.id || publisherProfile?.id || 'huki-official',
      storeName: resolvedStoreName,
      publisher: book.publisher || resolvedStoreName,
      flashSaleId: activeFlashSale?.flashSaleId,
      isFlashSale: Boolean(activeFlashSale?.isFlashSale),
    };

    if (typeof window !== 'undefined') {
      sessionStorage.setItem('huki_direct_checkout_item', JSON.stringify(directItem));
    }

    router.push('/checkout?direct=1');
  };

  if (isLoadingBook) {
    return (
      <div className="w-full min-h-screen bg-[#f8f6f1] flex items-center justify-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-[#006953]" />
      </div>
    );
  }

  if (!realBook || !book.isReal) {
    return (
      <div className="w-full bg-[#f8f6f1] text-[#17201f] min-h-[70vh] flex flex-col items-center justify-center p-6 text-center font-sans">
        <span className="material-symbols-outlined text-6xl text-[#006953]/50 mb-3">menu_book</span>
        <h1 className="text-2xl font-bold font-editorial mb-2">Không tìm thấy tác phẩm</h1>
        <p className="text-sm text-gray-600 max-w-md mb-6">Tác phẩm bạn đang tìm kiếm không tồn tại, đã ngừng kinh doanh hoặc đường dẫn không chính xác.</p>
        <Link href="/books" className="px-5 py-2.5 rounded-full bg-[#006953] hover:bg-[#00523c] text-white font-bold text-sm shadow-sm transition-all flex items-center gap-2">
          <span className="material-symbols-outlined text-base">arrow_back</span>Quay lại Tủ Sách
        </Link>
      </div>
    );
  }

  return (
    <div className="w-full bg-[#f8f6f1] text-[#17201f] min-h-screen font-sans pb-16">
      <div className="max-w-[1240px] mx-auto px-4 sm:px-6 pt-4 pb-2">
        <nav className="flex items-center gap-1.5 text-xs text-[#6b7280]">
          <Link href="/" className="hover:text-[#006953] transition-colors flex items-center gap-1">
            <span className="material-symbols-outlined text-sm">home</span>Trang chủ
          </Link>
          <span className="material-symbols-outlined text-xs text-gray-400">chevron_right</span>
          <Link href="/books" className="hover:text-[#006953] transition-colors">Tủ Sách</Link>
          <span className="material-symbols-outlined text-xs text-gray-400">chevron_right</span>
          <span className="text-[#17201f] font-medium truncate max-w-[240px] sm:max-w-md">{book.title}</span>
        </nav>
      </div>

      <section className="max-w-[1240px] mx-auto px-3.5 sm:px-6 pt-2 pb-6">
        <div className="grid grid-cols-12 gap-4 lg:gap-5 items-stretch">
          {/* 1. Left Column: Book Cover & Official DRM Trust Badges */}
          <div className="col-span-12 lg:col-span-3.5 xl:col-span-3 flex flex-col">
            <div className="w-full h-full bg-white rounded-2xl p-4.5 sm:p-5 border border-[#e8e5df] shadow-xs flex flex-col justify-between items-center group">
              <div className="w-full flex-1 flex flex-col items-center justify-center py-2">
                <div className="relative w-[200px] sm:w-[220px] aspect-[1/1.45] rounded-xl overflow-hidden shadow-md border border-slate-100 transition-transform duration-300 group-hover:scale-[1.02]">
                  <img
                    src={book.cover}
                    alt={book.title}
                    referrerPolicy="no-referrer"
                    onError={(e) => {
                      const target = e.currentTarget as HTMLImageElement;
                      target.onerror = null;
                      target.src = '/images/book-placeholder.png';
                    }}
                    className="w-full h-full object-cover"
                  />

                  {/* Floating Action Icons: Top-Left Heart, Top-Right Share */}
                  <button
                    type="button"
                    onClick={handleToggleWishlist}
                    title={isWishlisted ? 'Bỏ khỏi yêu thích' : 'Thêm vào yêu thích'}
                    aria-label={isWishlisted ? 'Bỏ khỏi yêu thích' : 'Thêm vào yêu thích'}
                    className={`group/heart absolute top-2.5 left-2.5 z-10 w-8 h-8 p-1.5 rounded-full backdrop-blur-md flex items-center justify-center transition-all duration-200 cursor-pointer active:scale-90 ${
                      isWishlisted
                        ? 'bg-rose-500/95 text-white shadow-sm shadow-rose-500/25 ring-1 ring-white/80'
                        : 'bg-white/85 hover:bg-white text-slate-500 hover:text-rose-500 shadow-sm ring-1 ring-black/5'
                    }`}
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

                  <button
                    onClick={handleShareBook}
                    title="Chia sẻ liên kết sách"
                    className="absolute top-2.5 right-2.5 z-10 w-8 h-8 rounded-full bg-white/85 backdrop-blur-md shadow-sm border border-white/60 flex items-center justify-center text-gray-700 hover:text-[#006953] hover:scale-110 active:scale-95 transition-all"
                  >
                    <span className={`material-symbols-outlined text-[17px] leading-none transition-colors ${isShareCopied ? 'text-emerald-600 font-bold' : ''}`}>
                      {isShareCopied ? 'check' : 'share'}
                    </span>
                  </button>

                  {book.isBestseller && (
                    <div className="absolute bottom-2 left-2 bg-[#fea619] text-black text-[9px] font-black px-1.5 py-0.5 rounded shadow-xs flex items-center gap-0.5">
                      <span className="material-symbols-outlined text-xs">local_fire_department</span>BÁN CHẠY
                    </div>
                  )}
                </div>
              </div>

              {/* Official Platform Security & DRM Guarantee Badges */}
              <div className="w-full space-y-2 mt-3 pt-3 border-t border-slate-100">
                <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-emerald-50/70 border border-emerald-200/60 text-[#006953]">
                  <span className="material-symbols-outlined text-[18px] shrink-0 text-[#00875A]">verified_user</span>
                  <div className="text-left min-w-0">
                    <p className="text-[11px] font-bold text-slate-800 leading-tight">Bản Quyền Chính Hãng 100%</p>
                    <p className="text-[10px] text-slate-500 leading-tight">Phát hành số HUKI DRM & NXB</p>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-1.5 text-center text-[10px] text-slate-600">
                  <div className="p-1.5 rounded-lg bg-slate-50 border border-slate-100 flex items-center justify-center gap-1">
                    <span className="material-symbols-outlined text-[13px] text-emerald-600">devices</span>
                    <span>5 thiết bị đọc</span>
                  </div>
                  <div className="p-1.5 rounded-lg bg-slate-50 border border-slate-100 flex items-center justify-center gap-1">
                    <span className="material-symbols-outlined text-[13px] text-emerald-600">sync</span>
                    <span>Đồng bộ mây</span>
                  </div>
                </div>

                {/* Báo cáo sách vi phạm */}
                <button
                  type="button"
                  onClick={() => setIsReportModalOpen(true)}
                  className="w-full flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-xl text-[11px] font-semibold text-slate-500 hover:text-rose-600 hover:bg-rose-50/70 transition-colors cursor-pointer border border-transparent hover:border-rose-200/60 group mt-1"
                  title="Báo cáo tác phẩm có dấu hiệu vi phạm bản quyền hoặc nội dung không phù hợp"
                >
                  <span className="material-symbols-outlined text-[15px] text-slate-400 group-hover:text-rose-600 transition-colors">flag</span>
                  <span>Báo cáo sách vi phạm</span>
                </button>
              </div>
            </div>
          </div>

          {/* 2. Middle Column: Book Info, Specs & Formats */}
          <div className="col-span-12 lg:col-span-5.5 xl:col-span-6 flex flex-col">
            <div className="w-full h-full bg-white rounded-2xl p-4.5 sm:p-5 border border-[#e8e5df] shadow-xs flex flex-col justify-between gap-4">
              <div className="space-y-3">
                {/* Banner Tác phẩm tạm khóa */}
                {isSuspended && (
                  <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 flex items-start gap-2.5 animate-in fade-in">
                    <span className="material-symbols-outlined text-[20px] text-rose-600 shrink-0 mt-0.5">lock</span>
                    <div className="text-xs space-y-0.5">
                      <span className="font-bold text-rose-950 block">Tác Phẩm Đang Tạm Ngừng Lưu Hành</span>
                      <p className="text-[11.5px] text-rose-800 leading-snug">
                        Tác phẩm này đang tạm ngưng kinh doanh do Ban Quản Trị đang tiến hành rà soát tiêu chuẩn xuất bản hoặc bản quyền.
                      </p>
                    </div>
                  </div>
                )}

                {/* Title & Meta */}
                <div>
                  <div className="flex items-center gap-2 mb-1.5 flex-wrap">
                    {book.category && (
                      <span className="bg-[#006953]/10 text-[#006953] text-[10.5px] font-bold px-2 py-0.5 rounded-full">{book.category}</span>
                    )}
                    {book.isbn && (
                      <>
                        <span className="text-xs text-gray-300">•</span>
                        <span className="text-[11px] text-gray-500 font-medium">ISBN: {book.isbn}</span>
                      </>
                    )}
                  </div>
                  <h1 className="font-editorial text-lg sm:text-xl font-bold text-[#17201f] leading-snug">{book.title}</h1>
                  <div className="flex flex-wrap items-center gap-2 mt-1.5 text-xs text-[#6b7280]">
                    <span>Tác giả: <strong className="text-[#17201f] font-semibold">{book.author}</strong></span>
                    {book.translator && (
                      <>
                        <span>•</span>
                        <span>Dịch giả: <strong className="text-[#17201f] font-semibold">{book.translator}</strong></span>
                      </>
                    )}
                    <span>•</span>
                    <span>
                      Đơn vị phát hành:{' '}
                      <strong className="text-[#006953] font-bold">
                        {book.issuingCompany || book.publisher}
                      </strong>
                    </span>
                  </div>
                </div>

                {/* Rating & Sales */}
                <div className="flex items-center gap-3 py-2 border-y border-[#e8e5df]/70 text-xs">
                  <div className="flex items-center gap-1 text-[#fea619]">
                    <span className="material-symbols-outlined text-[15px] fill text-[#fea619]" style={{ fontVariationSettings: "'FILL' 1" }}>star</span>
                    <span className="font-bold text-[#17201f] text-xs">
                      {reviewSummary && reviewSummary.totalReviews > 0
                        ? reviewSummary.averageRating.toFixed(1)
                        : realBook?.rating
                          ? Number(realBook.rating).toFixed(1)
                          : 'Chưa có'}
                    </span>
                    <span className="text-gray-400 text-[11px]">
                      ({(reviewSummary ? reviewSummary.totalReviews : (reviewsList.length || realBook?.reviewCount || 0)).toLocaleString('vi-VN')} đánh giá)
                    </span>
                  </div>
                  <span className="text-gray-200">|</span>
                  <span className="text-gray-600 text-[11.5px]">Đã bán <strong className="text-[#17201f]">{(realBook?.soldCount || (realBook as any)?.sales || realBook?.readCount || 0).toLocaleString('vi-VN')}</strong> bản</span>
                </div>

                {/* 3 Specs Mini Grid */}
                <div className="grid grid-cols-3 gap-2.5 text-center">
                  <div className="bg-[#f8f6f1]/80 p-2 rounded-lg border border-[#e8e5df]/70">
                    <span className="block text-gray-400 text-[9.5px]">Số trang</span>
                    <strong className="text-xs text-[#17201f]">
                      {selectedFormat === 'ebook'
                        ? (book.pages ? `${book.pages} trang` : 'Tùy chỉnh theo thiết bị')
                        : (book.pages ? `${book.pages} trang` : 'Đang cập nhật')}
                    </strong>
                  </div>
                  <div className="bg-[#f8f6f1]/80 p-2 rounded-lg border border-[#e8e5df]/70">
                    <span className="block text-gray-400 text-[9.5px]">Ngôn ngữ</span>
                    <strong className="text-xs text-[#17201f]">{book.language || 'Tiếng Việt'}</strong>
                  </div>
                  <div className="bg-[#f8f6f1]/80 p-2 rounded-lg border border-[#e8e5df]/70">
                    <span className="block text-gray-400 text-[9.5px]">Định dạng</span>
                    <strong className="text-xs text-[#006953]">
                      {selectedFormat === 'physical'
                        ? 'Bìa mềm'
                        : selectedFormat === 'ebook'
                          ? 'Ebook (EPUB/PDF)'
                          : 'Combo Sách in & Ebook'}
                    </strong>
                  </div>
                </div>

                {/* Short Description */}
                <div className="p-3 rounded-xl bg-[#f8f6f1]/60 border border-[#e8e5df]/60 text-[11.5px] text-gray-600 leading-relaxed">
                  <p className="line-clamp-2">{book.description || 'Cuốn sách được xuất bản chính thức trên hệ thống HUKI.'}</p>
                </div>
              </div>

              {/* Format Options */}
              <div className="pt-1">
                <span className="block text-[11px] font-bold uppercase tracking-wider text-gray-500 mb-2.5">Chọn hình thức mua:</span>
                <div className="grid grid-cols-1 gap-3">
                  {Object.values(formatPricing).map((fmt) => {
                    const isFmtDrmLocked =
                      isDrmLocked && (fmt.type === 'ebook' || fmt.type === 'hybrid');
                    const isSelected = !isFmtDrmLocked && selectedFormat === fmt.type;
                    const isFormatFlashSale = doesFlashSaleMatchPurchaseFormat(
                      flashSaleInfo,
                      fmt.type,
                      realBook?.format || book.format,
                    );
                    const displayPrice = isFormatFlashSale ? Number(flashSaleInfo.salePrice) : fmt.price;
                    const displayOriginalPrice = isFormatFlashSale
                      ? Number(flashSaleInfo.originalPrice || fmt.originalPrice)
                      : fmt.originalPrice;
                    const isDiscounted = displayOriginalPrice > displayPrice;
                    const fsPct = isFormatFlashSale
                      ? Number(
                        flashSaleInfo.discountPercent ||
                        (displayOriginalPrice > displayPrice
                          ? Math.round(((displayOriginalPrice - displayPrice) / displayOriginalPrice) * 100)
                          : 0),
                      )
                      : 0;
                    return (
                      <div
                        key={fmt.type}
                        aria-disabled={isFmtDrmLocked}
                        onClick={() => {
                          if (isFmtDrmLocked) return;
                          hasManualFormatChoiceRef.current = true;
                          setSelectedFormat(fmt.type);
                        }}
                        className={`relative p-3.5 rounded-xl transition-all border-[1.5px] flex items-center justify-between gap-3 select-none ${isFormatFlashSale && !isFmtDrmLocked ? 'mt-1.5' : ''
                          } ${isFmtDrmLocked
                            ? 'border-gray-200 bg-gray-100/80 opacity-60 cursor-not-allowed'
                            : isSelected
                              ? isFormatFlashSale
                                ? 'border-rose-500 bg-rose-50/40 shadow-xs cursor-pointer'
                                : 'border-[#006953] bg-[#006953]/5 shadow-2xs cursor-pointer'
                              : isFormatFlashSale
                                ? 'border-rose-300 bg-rose-50/15 hover:border-rose-400 cursor-pointer'
                                : isDiscounted
                                  ? 'border-emerald-300/80 bg-emerald-50/15 hover:border-emerald-400 cursor-pointer'
                                  : 'border-gray-200 bg-white hover:border-gray-300 cursor-pointer'
                          }`}
                      >
                        {isFormatFlashSale && !isFmtDrmLocked && (
                          <span className="absolute -top-2.5 right-3 inline-flex items-center px-2.5 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-bold tracking-wide shadow-xs ring-2 ring-white">
                            Flash Sale{fsPct > 0 ? ` -${fsPct}%` : ''}
                          </span>
                        )}
                        {!isFormatFlashSale && isDiscounted && !isFmtDrmLocked && (
                          <span className="absolute -top-2.5 right-3 inline-flex items-center px-2.5 py-0.5 rounded-full bg-[#00875A] text-white text-[10px] font-bold tracking-wide shadow-xs ring-2 ring-white">
                            Ưu đãi
                          </span>
                        )}

                        <div className="flex items-center gap-2.5 min-w-0 pr-2">
                          <div className={`w-4 h-4 rounded-full border-[1.5px] flex items-center justify-center transition-colors shrink-0 ${isSelected
                            ? isFormatFlashSale
                              ? 'border-rose-600 bg-rose-600'
                              : 'border-[#006953] bg-[#006953]'
                            : 'border-gray-300 bg-white'
                            }`}>
                            {isSelected && <div className="w-1.5 h-1.5 rounded-full bg-white" />}
                          </div>

                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className={`text-xs font-bold truncate ${isFmtDrmLocked ? 'text-gray-500' : isSelected ? (isFormatFlashSale ? 'text-rose-700' : 'text-[#006953]') : 'text-[#17201f]'}`}>
                                {fmt.title}
                              </span>
                              {isFmtDrmLocked && (
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 text-[10px] font-bold shrink-0">
                                  Đã khóa
                                </span>
                              )}
                            </div>
                            <span className="text-[10.5px] text-gray-500 block truncate mt-0.5">
                              {fmt.subtitle}
                            </span>
                          </div>
                        </div>

                        <div className="flex flex-col items-end text-right shrink-0">
                          <span className={`text-xs sm:text-sm font-bold leading-tight ${isFormatFlashSale ? 'text-rose-600' : 'text-[#006953]'}`}>
                            {displayPrice.toLocaleString('vi-VN')}₫
                          </span>
                          {isDiscounted && (
                            <span className="text-[10.5px] text-gray-400 line-through leading-tight mt-0.5">
                              {displayOriginalPrice.toLocaleString('vi-VN')}₫
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>

          {/* 3. Right Column: Buy Box & Store Card */}
          <div className="col-span-12 lg:col-span-3 xl:col-span-3 flex flex-col">
            <div className="w-full h-full bg-white border border-[#e8e5df] rounded-2xl p-4.5 sm:p-5 shadow-xs flex flex-col justify-between gap-3.5">
              <div className="space-y-3">
                {activeFlashSale ? (
                  <div className="px-3 py-2 bg-rose-50/70 border border-rose-200/80 rounded-xl space-y-1">
                    <div className="flex items-center justify-between gap-2 text-rose-600">
                      <span className="inline-flex items-center gap-1 font-bold text-[11px]">
                        <span className="material-symbols-outlined text-[13px]">bolt</span>
                        <span>Flash Sale -{activeFlashSale.discountPercent}%</span>
                      </span>
                      <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-rose-700">
                        <span className="material-symbols-outlined text-[12px]">timer</span>
                        <span>{flashSaleCountdown}</span>
                      </span>
                    </div>
                    <div className="text-[10.5px] text-rose-700/80">
                      Đang áp dụng cho <strong>{currentPrice.title}</strong>
                    </div>
                  </div>
                ) : flashSaleInfo && flashSaleTargetKey ? (
                  <button
                    type="button"
                    onClick={() => {
                      hasManualFormatChoiceRef.current = true;
                      setSelectedFormat(flashSaleTargetKey);
                    }}
                    className="w-full text-left px-3 py-2 bg-slate-50 hover:bg-rose-50/60 border border-slate-200 hover:border-rose-200 rounded-xl transition-colors cursor-pointer space-y-0.5"
                  >
                    <div className="flex items-center justify-between gap-1 text-rose-600 font-semibold text-[11px]">
                      <span className="inline-flex items-center gap-1">
                        <span className="material-symbols-outlined text-[13px]">bolt</span>
                        <span>Flash Sale -{flashSaleInfo.discountPercent}% ({formatTargetFormatLabel(flashSaleInfo.targetFormat || flashSaleInfo.format || realBook?.format)})</span>
                      </span>
                      <span className="text-slate-700 underline shrink-0">Xem giá sale</span>
                    </div>
                    <div className="text-[10.5px] text-slate-500">
                      Hình thức hiện tại đang dùng giá niêm yết thường.
                    </div>
                  </button>
                ) : null}

                <div className="border-b border-gray-100 pb-2.5">
                  <span className="text-[11px] text-gray-500 block mb-0.5">Tạm tính ({currentPrice.title}):</span>
                  <div className="flex items-baseline gap-2 flex-wrap">
                    <span className={`text-2xl font-black ${activeFlashSale ? 'text-rose-600' : discountPercent > 0 ? 'text-[#00875A]' : 'text-[#006953]'}`}>
                      {((activeFlashSale ? activeFlashSale.salePrice : currentPrice.price) * quantity).toLocaleString('vi-VN')}₫
                    </span>
                    {(activeFlashSale || currentPrice.originalPrice > currentPrice.price) && (
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs text-gray-400 line-through">
                          {((activeFlashSale ? activeFlashSale.originalPrice : currentPrice.originalPrice) * quantity).toLocaleString('vi-VN')}₫
                        </span>
                        <span className={`text-[10px] font-bold px-1.5 py-0.2 rounded-md border ${activeFlashSale ? 'bg-rose-50 text-rose-600 border-rose-200' : 'bg-emerald-50 text-[#00875A] border-emerald-200'}`}>
                          -{discountPercent}%
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between text-xs">
                  <span className="text-gray-700 font-semibold text-xs">Số lượng:</span>
                  <div className="flex items-center border border-gray-200 rounded-lg overflow-hidden bg-white shadow-2xs">
                    <button onClick={() => setQuantity(Math.max(1, quantity - 1))} disabled={quantity <= 1} className="w-7 h-7 flex items-center justify-center hover:bg-gray-100 disabled:opacity-30 cursor-pointer text-gray-700 transition-colors"><span className="material-symbols-outlined text-[14px]">remove</span></button>
                    <span className="w-8 text-center font-bold text-xs">{quantity}</span>
                    <button onClick={() => setQuantity(quantity + 1)} disabled={Boolean(activeFlashSale && quantity >= (activeFlashSale.maxPerUser || 1))} className="w-7 h-7 flex items-center justify-center hover:bg-gray-100 disabled:opacity-30 cursor-pointer text-gray-700 transition-colors"><span className="material-symbols-outlined text-[14px]">add</span></button>
                  </div>
                </div>

                <div>
                  {isOutOfStock ? (
                    <div className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-red-50 border border-red-200 text-red-700 text-[11.5px] font-semibold animate-pulse">
                      <span className="material-symbols-outlined text-[16px]">error</span>
                      <span>
                        {book.reserved && book.reserved > 0
                          ? 'Tạm hết hàng (Đang có người giữ chỗ)'
                          : 'Tạm hết hàng'}
                      </span>
                    </div>
                  ) : isLowStock ? (
                    <div className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-[11.5px] font-semibold animate-pulse">
                      <span className="material-symbols-outlined text-[16px]">warning</span>
                      <span>Chỉ còn {physicalAvailable} cuốn!</span>
                    </div>
                  ) : isPhysicalSelected && physicalAvailable !== null ? (
                    <div className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11.5px] font-semibold">
                      <span className="material-symbols-outlined text-[16px] text-emerald-600">check_circle</span>
                      <span>Còn hàng ({physicalAvailable} cuốn có sẵn)</span>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11.5px] font-semibold">
                      <span className="material-symbols-outlined text-[16px] text-emerald-600">bolt</span>
                      <span>Kích hoạt ngay (Không giới hạn)</span>
                    </div>
                  )}
                </div>

                {isOwnerOfBook ? (
                  <div className="flex items-center gap-2 p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-medium">
                    <span className="material-symbols-outlined text-[20px] text-amber-600 shrink-0">store</span>
                    <span>Bạn là chủ gian hàng sở hữu sản phẩm này. Không thể tự đặt mua sản phẩm của chính mình (chính sách Shopee).</span>
                  </div>
                ) : isSuspended ? (
                  <div className="flex items-center gap-2 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold justify-center">
                    <span className="material-symbols-outlined text-[18px]">lock</span>
                    <span>Tác phẩm đang tạm khóa lưu hành</span>
                  </div>
                ) : isSelectedFormatDrmLocked ? (
                  <div className="flex items-center gap-2 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold justify-center text-center">
                    <span className="material-symbols-outlined text-[18px] shrink-0">lock</span>
                    <span>{(realBook as any)?.drmLockReason || 'Ebook này hiện đang bị khóa bản quyền, không thể mua'}</span>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      onClick={handleAddToCart}
                      disabled={isOutOfStock || isSingleUnitInCart}
                      title={isSingleUnitInCart ? 'Đã có trong giỏ hàng (SL 1)' : 'Thêm Vào Giỏ Hàng'}
                      aria-label="Thêm Vào Giỏ Hàng"
                      className={`w-11 h-10 shrink-0 border rounded-xl transition-colors flex items-center justify-center ${
                        isOutOfStock || isSingleUnitInCart
                          ? 'border-gray-200 bg-gray-100 text-gray-400 cursor-not-allowed'
                          : 'border-[#006953] text-[#006953] hover:bg-[#006953]/10 cursor-pointer'
                      }`}
                    >
                      <span className="material-symbols-outlined text-[20px]">add_shopping_cart</span>
                    </button>
                    <button
                      onClick={handleBuyNow}
                      disabled={isOutOfStock}
                      className={`flex-1 h-10 rounded-xl font-bold text-xs shadow-xs transition-all flex items-center justify-center gap-1.5 cursor-pointer ${isOutOfStock
                        ? 'bg-gray-300 text-gray-500 cursor-not-allowed'
                        : 'bg-[#006953] hover:bg-[#00523c] text-white'
                        }`}
                    >
                      <span className="material-symbols-outlined text-[18px]">shopping_cart_checkout</span>
                      <span>{isOutOfStock ? 'Tạm Hết Hàng' : 'Mua Ngay'}</span>
                    </button>
                  </div>
                )}
              </div>


              {/* Trust & E-Commerce Guarantees */}
              <div className="p-3 rounded-xl bg-[#f8f6f1]/80 border border-[#e8e5df]/70 space-y-1.5 text-[11px] text-gray-700">
                <div className="flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-[15px] text-[#006953] shrink-0">verified</span>
                  <span className="truncate">100% Sách Thật &amp; Bản Quyền NXB</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-[15px] text-[#006953] shrink-0">autorenew</span>
                  <span className="truncate">Đổi trả miễn phí trong 7 ngày</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-[15px] text-[#006953] shrink-0">devices</span>
                  <span className="truncate">Bảo hộ HUKI DRM đọc trên 5 thiết bị</span>
                </div>
              </div>

              {/* Publisher / Store Footer */}
              <Link href={`/shop/${publisherProfile.slug || publisherProfile.id}`} className="pt-3 border-t border-gray-100 flex items-center justify-between gap-2 group hover:opacity-95 transition-opacity">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-full bg-[#006953] text-white font-bold flex items-center justify-center text-xs overflow-hidden shrink-0 shadow-2xs">
                    <StoreLogoImg
                      src={publisherProfile.logo}
                      alt={publisherProfile.name}
                      fallbackText={publisherProfile.name.charAt(0).toUpperCase()}
                      className="w-full h-full object-cover"
                      fallbackClassName="w-full h-full flex items-center justify-center bg-[#006953] text-white font-bold text-xs"
                    />
                  </div>
                  <div className="min-w-0">
                    <span className="font-bold text-xs text-gray-900 block truncate group-hover:text-[#006953] transition-colors">{publisherProfile.name}</span>
                    <span className="text-[10px] text-[#006953] flex items-center gap-0.5 font-medium"><span className="material-symbols-outlined text-[12px]">verified</span>Gian hàng chính hãng</span>
                  </div>
                </div>
                <span className="text-[11px] font-bold text-[#006953] group-hover:underline flex items-center shrink-0">
                  <span>Xem Shop</span>
                  <span className="material-symbols-outlined text-sm">chevron_right</span>
                </span>
              </Link>
            </div>
          </div>
        </div>
      </section>

      <section className="max-w-[1240px] mx-auto px-4 sm:px-6">
        <div className="bg-white rounded-2xl border border-[#e8e5df] shadow-sm overflow-hidden mb-6">
          <div className="flex items-center border-b border-gray-200 px-4 sm:px-6 gap-6 sm:gap-8 overflow-x-auto text-xs sm:text-sm font-semibold">
            <button onClick={() => setActiveTab('intro')} className={`py-4 border-b-2 flex items-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer ${activeTab === 'intro' ? 'border-[#006953] text-[#006953] font-bold' : 'border-transparent text-gray-500 hover:text-gray-900'}`}><span className="material-symbols-outlined text-base">menu_book</span>Giới Thiệu</button>
            <button onClick={() => setActiveTab('reviews')} className={`py-4 border-b-2 flex items-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer ${activeTab === 'reviews' ? 'border-[#006953] text-[#006953] font-bold' : 'border-transparent text-gray-500 hover:text-gray-900'}`}><span className="material-symbols-outlined text-base">star</span>Đánh Giá ({((reviewSummary?.totalReviews ?? reviewsList.length) || 0).toLocaleString('vi-VN')})</button>
          </div>

          {activeTab === 'intro' && (
            <div className="p-6 sm:p-8 space-y-6">
              {/* Mô tả sách có Xem thêm / Thu gọn */}
              <div className="space-y-3">
                <div className="text-sm text-gray-800 leading-relaxed whitespace-pre-line">
                  <p className={!isDescriptionExpanded ? 'line-clamp-2' : ''}>
                    {book.description || 'Chưa có thông tin mô tả chi tiết cho cuốn sách này.'}
                  </p>
                </div>
                {book.description && book.description.length > 120 && (
                  <button
                    type="button"
                    onClick={() => setIsDescriptionExpanded(!isDescriptionExpanded)}
                    className="inline-flex items-center gap-1 text-xs font-bold text-[#006953] hover:underline cursor-pointer pt-1"
                  >
                    <span>{isDescriptionExpanded ? 'Thu gọn' : 'Xem thêm'}</span>
                    <span className="material-symbols-outlined text-sm">
                      {isDescriptionExpanded ? 'expand_less' : 'expand_more'}
                    </span>
                  </button>
                )}
              </div>

              {/* Thông tin chi tiết & pháp lý xuất bản thật từ database */}
              <div className="border-t border-gray-100 pt-6 space-y-6">
                <div>
                  <h3 className="font-bold text-sm text-[#17201f] mb-4 flex items-center gap-2">
                    <span className="material-symbols-outlined text-[#006953] text-base">info</span>
                    Thông Tin Chi Tiết &amp; Pháp Lý Xuất Bản
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-2.5 text-xs">
                    <div className="flex justify-between gap-4 py-2 border-b border-gray-100">
                      <span className="text-gray-500 shrink-0">Tác giả:</span>
                      <span className="font-semibold text-gray-800 text-right">{book.author}</span>
                    </div>
                    <div className="flex justify-between gap-4 py-2 border-b border-gray-100">
                      <span className="text-gray-500 shrink-0">Nhà xuất bản:</span>
                      <span className="font-semibold text-gray-800 text-right">{book.publisher}</span>
                    </div>
                    <div className="flex justify-between gap-4 py-2 border-b border-gray-100">
                      <span className="text-gray-500 shrink-0">Đơn vị phát hành:</span>
                      <span className="font-semibold text-[#006953] text-right">{book.issuingCompany || book.publisher}</span>
                    </div>
                    {book.translator && (
                      <div className="flex justify-between gap-4 py-2 border-b border-gray-100">
                        <span className="text-gray-500 shrink-0">Dịch giả:</span>
                        <span className="font-semibold text-gray-800 text-right">{book.translator}</span>
                      </div>
                    )}
                    <div className="flex justify-between gap-4 py-2 border-b border-gray-100">
                      <span className="text-gray-500 shrink-0">Thể loại:</span>
                      <span className="font-semibold text-gray-800 text-right">{book.category || 'Văn học & Tri thức'}</span>
                    </div>
                    <div className="flex justify-between gap-4 py-2 border-b border-gray-100">
                      <span className="text-gray-500 shrink-0">Phiên bản phát hành:</span>
                      <span className="font-semibold text-[#006953] text-right">
                        {book.format === 'BOTH'
                          ? 'Sách Vật Lý + Ebook (Combo)'
                          : book.format === 'DIGITAL'
                            ? 'Sách Điện Tử (Ebook)'
                            : 'Sách Vật Lý (Bản in)'}
                      </span>
                    </div>
                    <div className="flex justify-between gap-4 py-2 border-b border-gray-100">
                      <span className="text-gray-500 shrink-0">Ngôn ngữ:</span>
                      <span className="font-semibold text-gray-800 text-right">{book.language || 'Tiếng Việt'}</span>
                    </div>
                    {book.publishedAt && (
                      <div className="flex justify-between gap-4 py-2 border-b border-gray-100">
                        <span className="text-gray-500 shrink-0">Ngày phát hành:</span>
                        <span className="font-semibold text-gray-800 text-right">
                          {new Date(book.publishedAt).toLocaleDateString('vi-VN')}
                        </span>
                      </div>
                    )}
                    {(book.publishingLicenseNumber || book.isbn) && (
                      <div className="flex justify-between gap-4 py-2 border-b border-gray-100">
                        <span className="text-gray-500 shrink-0">Số giấy phép XB / ISBN:</span>
                        <span className="font-mono font-semibold text-gray-800 text-right">
                          {[book.publishingLicenseNumber, book.isbn].filter(Boolean).join(' • ')}
                        </span>
                      </div>
                    )}
                  </div>

                  {book.authorBio && (
                    <div className="mt-4 p-3.5 rounded-xl bg-[#f8f6f1]/70 border border-[#e8e5df] text-xs text-gray-700 leading-relaxed flex items-start gap-2.5">
                      <span className="material-symbols-outlined text-[#006953] text-base shrink-0 mt-0.5">history_edu</span>
                      <div>
                        <span className="font-bold text-[#17201f]">Về tác giả {book.author}: </span>
                        <span>{book.authorBio}</span>
                      </div>
                    </div>
                  )}
                </div>

                {/* Khối thông số riêng theo định dạng: Sách Vật Lý / Sách Điện Tử / Cả Hai */}
                <div
                  className={`grid grid-cols-1 ${book.format === 'BOTH' ? 'md:grid-cols-2' : ''
                    } gap-4`}
                >
                  {(book.format === 'PHYSICAL' || book.format === 'BOTH') && (
                    <div className="p-4 sm:p-5 rounded-2xl bg-[#f8f6f1]/75 border border-[#e8e5df] space-y-2.5 text-xs">
                      <h4 className="font-bold text-xs sm:text-sm text-[#17201f] flex items-center gap-2 pb-2 border-b border-[#e8e5df]">
                        <span className="material-symbols-outlined text-[#006953] text-base">package_2</span>
                        <span>Quy Cách Sách Vật Lý &amp; Giao Hàng</span>
                      </h4>
                      <div className="flex justify-between gap-4 py-1 border-b border-[#e8e5df]/60">
                        <span className="text-gray-500">Trọng lượng:</span>
                        <span className="font-semibold text-gray-900">
                          {book.weight
                            ? `${book.weight}g (${(book.weight / 1000).toFixed(2)} kg)`
                            : 'Đang cập nhật'}
                        </span>
                      </div>
                      <div className="flex justify-between gap-4 py-1 border-b border-[#e8e5df]/60">
                        <span className="text-gray-500 shrink-0">Kích thước:</span>
                        <span className="font-semibold text-gray-900 text-right truncate max-w-[65%]">
                          {(() => {
                            if (!book.dimensions) return 'Tiêu chuẩn khổ sách NXB (Đang cập nhật)';
                            const raw = String(book.dimensions).trim();
                            if (raw.startsWith('{')) {
                              try {
                                const parsed = JSON.parse(raw);
                                return parsed.dimensions || parsed.size || 'Tiêu chuẩn khổ sách NXB';
                              } catch {
                                return 'Tiêu chuẩn khổ sách NXB';
                              }
                            }
                            return raw;
                          })()}
                        </span>
                      </div>
                      <div className="flex justify-between gap-4 py-1 border-b border-[#e8e5df]/60">
                        <span className="text-gray-500">Số trang bản in:</span>
                        <span className="font-semibold text-gray-900">
                          {book.pages ? `${book.pages} trang` : 'Đang cập nhật'}
                        </span>
                      </div>
                      <div className="flex justify-between gap-4 py-1 border-b border-[#e8e5df]/60">
                        <span className="text-gray-500">Tồn kho khả dụng:</span>
                        <span className={`font-bold ${(book.available ?? 0) > 0 ? 'text-[#006953]' : 'text-rose-600'}`}>
                          {(book.available ?? 0) > 0
                            ? `Còn ${book.available} cuốn sẵn sàng giao`
                            : 'Tạm hết hàng'}
                        </span>
                      </div>
                      <div className="flex justify-between gap-4 py-1">
                        <span className="text-gray-500">Đóng gói bảo quản:</span>
                        <span className="font-medium text-gray-800 text-right">Màng co + hộp chống sốc 2 lớp</span>
                      </div>
                    </div>
                  )}

                  {(book.format === 'DIGITAL' || book.format === 'BOTH') && (
                    <div className="p-4 sm:p-5 rounded-2xl bg-[#f0f7f4]/75 border border-[#006953]/20 space-y-2.5 text-xs">
                      <h4 className="font-bold text-xs sm:text-sm text-[#17201f] flex items-center gap-2 pb-2 border-b border-[#006953]/15">
                        <span className="material-symbols-outlined text-[#006953] text-base">tablet_mac</span>
                        <span>Thông Số Phiên Bản Ebook &amp; Bản Quyền Số</span>
                      </h4>
                      <div className="flex justify-between gap-4 py-1 border-b border-[#006953]/10">
                        <span className="text-gray-500">Định dạng tệp:</span>
                        <span className="font-semibold text-[#006953] text-right">
                          {[
                            (book.hasPdf || book.hasSourceFile) && 'PDF chuẩn NXB',
                            book.hasEpub && 'EPUB tái dòng',
                            'HUKI Web Reader',
                          ]
                            .filter(Boolean)
                            .join(' • ')}
                        </span>
                      </div>
                      <div className="flex justify-between gap-4 py-1 border-b border-[#006953]/10">
                        <span className="text-gray-500">Chế độ đọc thử:</span>
                        <span className="font-semibold text-gray-900">
                          {book.hasPreviewFile ? 'Hỗ trợ xem trước trực tuyến' : 'Mở toàn văn sau kích hoạt'}
                        </span>
                      </div>
                      <div className="flex justify-between gap-4 py-1 border-b border-[#006953]/10">
                        <span className="text-gray-500">Quyền sở hữu:</span>
                        <span className="font-semibold text-gray-900">
                          {book.accessType === 'FREE' ? 'Đọc miễn phí trực tuyến' : 'Kích hoạt tức thì & Vĩnh viễn'}
                        </span>
                      </div>
                      <div className="flex justify-between gap-4 py-1 border-b border-[#006953]/10">
                        <span className="text-gray-500">Bảo hộ bản quyền:</span>
                        <span className="font-semibold text-[#006953]">HUKI DRM v3.4 (Tối đa 5 thiết bị)</span>
                      </div>
                      <div className="flex justify-between gap-4 py-1">
                        <span className="text-gray-500">Tiện ích đi kèm:</span>
                        <span className="font-medium text-gray-800 text-right">Lưu trang tự động, đánh dấu &amp; ghi chú</span>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Thông Tin Gian Hàng & Nhà Phát Hành */}
              <div className="border-t border-gray-100 pt-6">
                <h3 className="font-bold text-sm text-[#17201f] mb-4 flex items-center gap-2">
                  <span className="material-symbols-outlined text-[#006953] text-base">storefront</span>
                  Thông Tin Gian Hàng &amp; Đơn Vị Phát Hành
                </h3>

                <div className="p-4 sm:p-5 rounded-2xl bg-[#f8f6f1]/60 border border-[#e8e5df] flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="flex items-center gap-4 min-w-0">
                    <Link
                      href={publisherProfile.hasShopPage ? `/shop/${publisherProfile.slug || publisherProfile.id}` : '/stores'}
                      className="relative w-14 h-14 rounded-2xl bg-white border border-[#006953]/20 flex items-center justify-center shrink-0 overflow-hidden group shadow-2xs hover:border-[#006953] transition-colors"
                    >
                      <StoreLogoImg
                        src={publisherProfile.logo}
                        alt={publisherProfile.name}
                        fallbackText={publisherProfile.name.charAt(0).toUpperCase()}
                        className="w-full h-full object-cover"
                        fallbackClassName="w-full h-full flex items-center justify-center text-[#006953] font-bold text-xl font-editorial bg-white"
                      />
                      <div className="absolute bottom-0 inset-x-0 bg-[#006953] text-white text-[8px] font-bold text-center py-0.5 uppercase tracking-wider">
                        Official
                      </div>
                    </Link>

                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <Link
                          href={publisherProfile.hasShopPage ? `/shop/${publisherProfile.slug || publisherProfile.id}` : '/stores'}
                          className="font-bold text-sm sm:text-base text-[#17201f] hover:text-[#006953] transition-colors truncate"
                        >
                          {publisherProfile.name}
                        </Link>
                        <span className="inline-flex items-center gap-1.5 bg-emerald-50 text-[#006953] text-[11px] font-semibold px-2 py-0.5 rounded-md whitespace-nowrap">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                          Gian hàng chính hãng
                        </span>
                      </div>
                      <p className="text-xs text-gray-500 line-clamp-1 mt-0.5">{publisherProfile.description}</p>
                      <div className="flex items-center gap-3 sm:gap-4 mt-2 text-xs text-gray-500 flex-wrap">
                        <span className="flex items-center gap-1 text-[#fea619] font-bold">
                          <span className="material-symbols-outlined text-sm fill" style={{ fontVariationSettings: "'FILL' 1" }}>star</span>
                          {publisherProfile.hasReviews ? (
                            <>
                              {publisherProfile.rating.toFixed(1)} <span className="text-gray-400 font-normal">({publisherProfile.reviewsCount})</span>
                            </>
                          ) : (
                            <span className="text-gray-500 font-normal text-xs">Chưa có đánh giá</span>
                          )}
                        </span>
                        <span className="text-gray-300">•</span>
                        <span>Phản hồi: <strong className="text-gray-800">{publisherProfile.responseRate}</strong></span>
                        <span className="text-gray-300">•</span>
                        <span>Bảo hộ: <strong className="text-[#006953]">HUKI DRM</strong></span>
                      </div>
                    </div>
                  </div>

                  {/* Actions: Nút Xem Gian Hàng viền trắng thanh lịch, ẩn icon khi màn hình nhỏ để không vỡ hàng */}
                  <div className="flex flex-wrap items-center gap-2 sm:gap-2.5 shrink-0 lg:self-center w-full lg:w-auto">
                    {!isFollowingStore ? (
                      <button
                        onClick={handleFollowStore}
                        className="flex-1 lg:flex-initial px-2.5 sm:px-3.5 py-2 rounded-xl border border-gray-300 hover:border-[#006953] bg-white text-gray-700 hover:text-[#006953] text-xs font-semibold whitespace-nowrap transition-all flex items-center justify-center gap-1.5 cursor-pointer shadow-2xs"
                      >
                        <span className="material-symbols-outlined text-sm hidden sm:inline-flex">person_add</span>
                        <span>Theo dõi</span>
                      </button>
                    ) : (
                      <div className="relative flex-1 lg:flex-initial" ref={followDropdownRef}>
                        <button
                          onClick={() => setIsFollowDropdownOpen(!isFollowDropdownOpen)}
                          className="w-full px-2.5 sm:px-3.5 py-2 rounded-xl bg-gray-200/80 hover:bg-gray-200 text-gray-700 text-xs font-semibold whitespace-nowrap transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <span className="material-symbols-outlined text-sm hidden sm:inline-flex">check</span>
                          <span>Đang theo dõi</span>
                          <span className="material-symbols-outlined text-xs">expand_more</span>
                        </button>

                        {isFollowDropdownOpen && (
                          <div className="absolute right-0 bottom-full mb-2 w-48 bg-white rounded-xl shadow-xl border border-gray-100 p-1.5 z-40 animate-in fade-in zoom-in-95 duration-100">
                            {/* Option 1: Nhắn tin trực tiếp */}
                            <Link
                              href={`/account/messages?shop=${encodeURIComponent(publisherProfile.id)}&storeName=${encodeURIComponent(publisherProfile.name)}&bookTitle=${encodeURIComponent(book.title)}`}
                              onClick={() => setIsFollowDropdownOpen(false)}
                              className="w-full px-3 py-2 rounded-lg text-xs font-semibold text-gray-700 hover:text-[#006953] hover:bg-emerald-50 flex items-center justify-between transition-colors mb-1 cursor-pointer"
                            >
                              <div className="flex items-center gap-2">
                                <span className="material-symbols-outlined text-sm text-[#006953]">chat</span>
                                <span>Nhắn tin với Shop</span>
                              </div>
                              <span className="text-[10px] bg-emerald-100 text-[#006953] px-1.5 py-0.5 rounded font-bold">
                                Trực tuyến
                              </span>
                            </Link>

                            {/* Option 2: Hủy theo dõi */}
                            <button
                              onClick={() => {
                                setIsFollowDropdownOpen(false);
                                setIsUnfollowModalOpen(true);
                              }}
                              className="w-full px-3 py-2 rounded-lg text-xs font-semibold text-rose-600 hover:bg-rose-50 flex items-center gap-2 transition-colors cursor-pointer text-left"
                            >
                              <span className="material-symbols-outlined text-sm text-rose-600">person_remove</span>
                              <span>Hủy theo dõi</span>
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    <Link
                      href={`/account/messages?shop=${encodeURIComponent(publisherProfile.id)}&storeName=${encodeURIComponent(publisherProfile.name)}&bookTitle=${encodeURIComponent(book.title)}`}
                      className="flex-1 lg:flex-initial px-2.5 sm:px-3.5 py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 text-[#006953] text-xs font-bold whitespace-nowrap transition-colors flex items-center justify-center gap-1.5 shadow-2xs"
                      title="Trò chuyện trực tiếp với nhà phát hành sách"
                    >
                      <span className="material-symbols-outlined text-sm hidden sm:inline-flex">chat</span>
                      <span>Chat Với Shop</span>
                    </Link>
                    <Link
                      href={`/shop/${publisherProfile.slug || publisherProfile.id}`}
                      className="flex-1 lg:flex-initial px-2.5 sm:px-3.5 py-2 rounded-xl border border-[#006953] bg-white hover:bg-[#006953]/5 text-[#006953] text-xs font-bold whitespace-nowrap transition-colors flex items-center justify-center gap-1.5 shadow-2xs"
                    >
                      <span className="material-symbols-outlined text-sm hidden sm:inline-flex">storefront</span>
                      <span>Xem Gian Hàng</span>
                    </Link>
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'reviews' && (
            <div className="p-6 sm:p-8 space-y-6">
              {/* Header: Rating Breakdown Summary (Shopee Luxury Soft Design) */}
              <div className="bg-gradient-to-br from-[#faf9f6] via-white to-[#f0f6f4] dark:from-zinc-900 dark:via-zinc-900/90 dark:to-zinc-800/80 rounded-3xl p-6 sm:p-8 border border-slate-100 dark:border-zinc-800 shadow-[0_4px_24px_-6px_rgba(0,0,0,0.04)] flex flex-col md:flex-row md:items-center justify-between gap-6">
                <div className="flex items-center gap-6 sm:gap-10 flex-wrap">
                  <div className="text-center md:text-left shrink-0">
                    <div className="flex items-baseline gap-1.5 justify-center md:justify-start">
                      <span className="text-4xl sm:text-5xl font-black text-slate-900 dark:text-white font-editorial leading-none tracking-tight">
                        {reviewSummary && reviewSummary.totalReviews > 0
                          ? reviewSummary.averageRating.toFixed(1)
                          : '0.0'}
                      </span>
                      <span className="text-sm text-slate-400 font-bold">/ 5.0</span>
                    </div>
                    <div className="flex text-amber-500 justify-center md:justify-start mt-2 gap-0.5">
                      {[1, 2, 3, 4, 5].map((i) => {
                        const avg = reviewSummary?.averageRating || 0;
                        return (
                          <span
                            key={i}
                            className={`material-symbols-outlined text-[19px] ${i <= Math.round(avg) && avg > 0 ? 'text-amber-500' : 'text-slate-200 dark:text-zinc-700'
                              }`}
                            style={{ fontVariationSettings: "'FILL' 1" }}
                          >
                            star
                          </span>
                        );
                      })}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-zinc-400 mt-1.5 font-medium">
                      {((reviewSummary?.totalReviews ?? reviewsList.length) || 0).toLocaleString('vi-VN')} đánh giá đã xác thực
                    </div>
                  </div>

                  {/* Rating distribution progress bars */}
                  <div className="flex flex-col gap-2 border-l border-slate-200/80 dark:border-zinc-700/80 pl-6 sm:pl-8 text-xs text-slate-600 dark:text-zinc-300">
                    {[5, 4, 3, 2, 1].map((stars) => {
                      const count = reviewSummary?.ratingDistribution?.[String(stars)] ?? 0;
                      const total = reviewSummary?.totalReviews || 0;
                      const pct = total > 0 ? Math.min(100, Math.round((count / total) * 100)) : 0;
                      return (
                        <div key={stars} className="flex items-center gap-2.5">
                          <span className="w-10 font-bold text-slate-700 dark:text-zinc-200 text-xs">{stars} sao</span>
                          <div className="w-28 sm:w-48 bg-slate-100 dark:bg-zinc-800 rounded-full h-2.5 overflow-hidden shadow-inner">
                            <div
                              className="bg-gradient-to-r from-amber-400 to-amber-500 h-full rounded-full transition-all duration-700 shadow-xs"
                              style={{ width: `${pct}%` }}
                            ></div>
                          </div>
                          <span className="w-10 text-right text-[11px] text-slate-400 font-bold">{pct}%</span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3 shrink-0">
                  <div className="flex items-center gap-1 bg-slate-100/90 dark:bg-zinc-800/90 p-1 rounded-full border border-slate-200/60 dark:border-zinc-700/60">
                    <button
                      onClick={() => setReviewsFilterRating(undefined)}
                      className={`px-3.5 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer ${reviewsFilterRating === undefined
                        ? 'bg-[#003B2B] text-white shadow-xs'
                        : 'text-slate-600 dark:text-zinc-300 hover:text-slate-900'
                        }`}
                    >
                      Tất cả
                    </button>
                    {[5, 4, 3, 2, 1].map((r) => (
                      <button
                        key={r}
                        onClick={() => setReviewsFilterRating(r)}
                        className={`px-3 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer ${reviewsFilterRating === r
                          ? 'bg-[#003B2B] text-white shadow-xs'
                          : 'text-slate-600 dark:text-zinc-300 hover:text-slate-900'
                          }`}
                      >
                        {r}★
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={handleOpenReviewModal}
                    className={`px-5 py-2.5 rounded-full text-white text-xs font-bold transition-all shadow-md hover:shadow-lg flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap shrink-0 active:scale-95 bg-gradient-to-r from-[#003B2B] to-[#005a42] hover:from-[#002b1f] hover:to-[#004a37]`}
                  >
                    <span className="material-symbols-outlined text-base">
                      {isReviewModalOpen ? 'close' : currentUserReview ? 'edit_note' : 'rate_review'}
                    </span>
                    <span>
                      {isReviewModalOpen
                        ? 'Đóng Form'
                        : currentUserReview
                          ? 'Sửa Đánh Giá Của Bạn'
                          : 'Viết Đánh Giá'}
                    </span>
                  </button>
                </div>
              </div>

              {/* Review Form Modal */}
              <ReviewFormModal
                isOpen={isReviewModalOpen}
                onClose={() => setIsReviewModalOpen(false)}
                onSuccess={() => {
                  fetchBookReviews({ silent: true });
                }}
                bookId={realBook?.id || id}
                bookTitle={book.title}
                bookCover={book.cover}
                bookAuthor={book.author}
                defaultFormat={selectedFormat === 'ebook' ? 'DIGITAL' : 'PHYSICAL'}
                initialReview={currentUserReview}
              />

              {/* User Already Reviewed Banner */}
              {currentUserReview && (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 bg-emerald-50/80 border border-emerald-200/90 rounded-xl text-xs text-emerald-900 shadow-2xs">
                  <div className="flex items-center gap-2.5">
                    <span className="material-symbols-outlined text-emerald-700 text-xl shrink-0">check_circle</span>
                    <div>
                      <span className="font-bold text-emerald-800">Bạn đã đánh giá sản phẩm này ({currentUserReview.rating}★).</span>
                      <span className="text-emerald-700 ml-1">Đánh giá đã được lưu vào hệ thống của tác phẩm.</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 self-start sm:self-auto shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        const el = document.getElementById('my-user-review');
                        if (el) {
                          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                          el.classList.add('ring-2', 'ring-emerald-500', 'ring-offset-2');
                          setTimeout(() => {
                            el.classList.remove('ring-2', 'ring-emerald-500', 'ring-offset-2');
                          }, 2500);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 font-bold text-emerald-800 hover:text-emerald-950 hover:bg-emerald-100 text-xs bg-white px-3 py-1.5 rounded-lg border border-emerald-300 shadow-2xs cursor-pointer active:scale-95 transition-all"
                    >
                      <span className="material-symbols-outlined text-sm">visibility</span>
                      <span>Xem đánh giá</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Verified Purchase Info Banner */}
              <div className="flex items-center gap-2.5 p-3.5 bg-gradient-to-r from-emerald-50/80 via-[#f7faf8] to-emerald-50/50 dark:from-emerald-950/30 dark:via-zinc-900 dark:to-emerald-950/20 border border-emerald-500/20 dark:border-emerald-500/30 rounded-2xl text-xs text-emerald-900 dark:text-emerald-300 shadow-2xs">
                <span className="material-symbols-outlined text-base font-bold shrink-0 text-[#006953] dark:text-emerald-400">verified_user</span>
                <span className="leading-snug font-medium">
                  <strong className="font-bold text-[#006953] dark:text-emerald-300">Cam kết minh bạch:</strong> Tất cả đánh giá có huy hiệu <VerifiedPurchaseBadge variant="compact" /> được xác thực từ khách hàng đã mua và hoàn tất đơn hàng trên HUKI theo chính sách POL-13.
                </span>
              </div>

              {/* Reviews List */}
              <div className="space-y-4 pt-2">
                {isLoadingReviews ? (
                  <div className="text-center py-10 text-xs text-gray-500 flex flex-col items-center gap-2">
                    <span className="material-symbols-outlined animate-spin text-2xl text-[#006953]">
                      progress_activity
                    </span>
                    <span>Đang tải đánh giá độc giả...</span>
                  </div>
                ) : displayedReviews.length > 0 ? (
                  <div className="space-y-4">
                    <div className="max-h-[680px] overflow-y-auto pr-1 space-y-4">
                      {displayedReviews.slice(0, visibleReviewCount).map((rev) => {
                        const isMyReview = currentUserReview && String(rev.id) === String(currentUserReview.id);
                        return (
                          <div
                            key={rev.id}
                            id={isMyReview ? 'my-user-review' : undefined}
                            className={isMyReview ? 'rounded-2xl transition-all duration-300' : ''}
                          >
                            <ReviewCard
                              review={rev}
                              canReply={isSellerOrAdmin}
                              isOwner={Boolean(isMyReview)}
                              onEdit={isMyReview ? () => setIsReviewModalOpen(true) : undefined}
                              onReplySuccess={(reply) => {
                                setReviewsList((prev) =>
                                  prev.map((r) =>
                                    String(r.id) === String(rev.id)
                                      ? {
                                        ...r,
                                        replies: (r.replies || []).some((x) => String(x.id) === String(reply.id))
                                          ? r.replies
                                          : [...(r.replies || []), reply],
                                      }
                                      : r
                                  )
                                );
                                fetchBookReviews({ silent: true });
                              }}
                            />
                          </div>
                        );
                      })}
                      {visibleReviewCount < displayedReviews.length && (
                        <div
                          ref={(node) => {
                            reviewSentinelRef.current = node;
                            if (!node) return;
                            const observer = new IntersectionObserver(
                              (entries) => {
                                if (entries[0]?.isIntersecting) {
                                  setVisibleReviewCount((c) => Math.min(c + 3, displayedReviews.length));
                                }
                              },
                              { threshold: 0.1 }
                            );
                            observer.observe(node);
                          }}
                          className="py-3 text-center text-xs text-slate-400"
                        >
                          Đang tải thêm đánh giá ({visibleReviewCount}/{displayedReviews.length})...
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="py-12 px-4 text-center bg-gray-50/50 rounded-2xl border border-dashed border-gray-200 flex flex-col items-center justify-center gap-3">
                    <div className="w-12 h-12 rounded-full bg-emerald-50 text-[#006953] flex items-center justify-center">
                      <span className="material-symbols-outlined text-2xl">rate_review</span>
                    </div>
                    <div className="max-w-md">
                      <h4 className="text-sm font-bold text-gray-800 mb-1">Chưa có đánh giá nào</h4>
                      <p className="text-xs text-gray-500 leading-relaxed">
                        Sản phẩm này chưa có nhận xét từ độc giả. Hãy trở thành người đầu tiên đọc và để lại cảm nhận của bạn!
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleOpenReviewModal}
                      className="mt-2 px-4 py-2 rounded-xl bg-[#006953] hover:bg-[#00523c] text-white text-xs font-bold transition-all shadow-xs inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-base">rate_review</span>
                      <span>Viết Đánh Giá Đầu Tiên</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Modal Popup Xác Nhận Hủy Theo Dõi (Đếm ngược 5s) */}
      {isUnfollowModalOpen && (
        <div className="fixed inset-0 w-screen h-screen z-[99999] bg-black/65 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 sm:p-7 shadow-2xl border border-gray-100 relative animate-in fade-in zoom-in-95 duration-150">
            {/* Icon Warning */}
            <div className="w-14 h-14 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center mx-auto mb-4 border border-rose-100">
              <span className="material-symbols-outlined text-2xl">person_remove</span>
            </div>

            {/* Title & Body */}
            <h3 className="font-bold text-center text-gray-900 text-lg mb-2">
              Xác Nhận Hủy Theo Dõi Gian Hàng
            </h3>
            <p className="text-xs sm:text-sm text-center text-gray-600 mb-6 leading-relaxed">
              Bạn có chắc chắn muốn hủy theo dõi gian hàng{' '}
              <strong className="text-gray-900">{publisherProfile.name}</strong> không? Bạn sẽ không còn nhận được các thông báo cập nhật sách mới và ưu đãi độc quyền từ gian hàng này.
            </p>

            {/* Actions */}
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setIsUnfollowModalOpen(false)}
                disabled={isUnfollowing}
                className="flex-1 py-2.5 px-4 rounded-xl border border-gray-200 text-xs sm:text-sm font-bold text-gray-700 hover:bg-gray-50 transition-colors cursor-pointer disabled:opacity-50"
              >
                Đóng / Hủy
              </button>
              <button
                type="button"
                onClick={handleConfirmUnfollow}
                disabled={unfollowCountdown > 0 || isUnfollowing}
                className={`flex-1 py-2.5 px-4 rounded-xl text-xs sm:text-sm font-bold text-white transition-all flex items-center justify-center gap-1.5 shadow-sm ${unfollowCountdown > 0 || isUnfollowing
                  ? 'bg-gray-400 cursor-not-allowed opacity-80'
                  : 'bg-rose-600 hover:bg-rose-700 cursor-pointer'
                  }`}
              >
                {isUnfollowing ? (
                  <>
                    <span className="inline-block w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"></span>
                    <span>Đang xử lý...</span>
                  </>
                ) : unfollowCountdown > 0 ? (
                  <>
                    <span className="material-symbols-outlined text-sm">timer</span>
                    <span>Xác nhận ({unfollowCountdown}s)</span>
                  </>
                ) : (
                  <>
                    <span className="material-symbols-outlined text-sm">check</span>
                    <span>Xác nhận hủy</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Similar Books Recommendations */}
      {realBook?.id && (
        <SimilarBooksSection
          bookId={realBook.id}
          categoryId={realBook?.category?.id || realBook?.categoryId}
          categoryName={realBook?.category?.name}
          limit={6}
        />
      )}
      {/* 4. MOBILE STICKY ACTION BAR (Chuẩn TMĐT Shopee/Tiki cho điện thoại) */}
      <div className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 dark:bg-zinc-900/95 backdrop-blur-md border-t border-slate-200 dark:border-zinc-800 px-3 py-2 flex items-center gap-2 shadow-lg">
        <Link
          href="/cart"
          className="w-10 h-10 rounded-lg border border-slate-200 dark:border-zinc-700 flex items-center justify-center text-slate-700 dark:text-slate-200 relative shrink-0"
          title="Giỏ hàng"
        >
          <span className="material-symbols-outlined text-[20px]">shopping_cart</span>
        </Link>
        <button
          type="button"
          onClick={handleAddToCart}
          disabled={isOutOfStock || isOwnerOfBook || isSuspended || isSelectedFormatDrmLocked}
          className="flex-1 h-10 rounded-lg border border-[#006953] text-[#006953] hover:bg-[#006953]/10 text-xs font-bold flex items-center justify-center gap-1 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
        >
          <span className="material-symbols-outlined text-[17px]">add_shopping_cart</span>
          <span>Thêm giỏ</span>
        </button>
        <button
          type="button"
          onClick={handleBuyNow}
          disabled={isOutOfStock || isOwnerOfBook || isSuspended || isSelectedFormatDrmLocked}
          className="flex-1 h-10 rounded-lg bg-[#006953] hover:bg-[#00523c] text-white text-xs font-bold flex items-center justify-center gap-1 disabled:opacity-40 disabled:cursor-not-allowed shadow-xs transition-colors cursor-pointer"
        >
          <span>{isSuspended ? 'Tác phẩm tạm khóa' : isSelectedFormatDrmLocked ? 'Ebook đã khóa' : 'Mua ngay'}</span>
        </button>
      </div>
      {/* Book Report Modal */}
      <BookReportModal
        isOpen={isReportModalOpen}
        onClose={() => setIsReportModalOpen(false)}
        book={{
          id: book.id,
          title: book.title,
          author: book.author,
          cover: book.cover,
          publisher: book.publisher || book.issuingCompany,
          sellerId: (realBook as any)?.storeId || (realBook as any)?.businessId || (book as any)?.businessId,
          sellerName: (realBook as any)?.store?.name || book.issuingCompany || book.publisher,
          isbn: book.isbn,
          format: selectedFormat,
          price: book.price,
        }}
      />
    </div>
  );
}
