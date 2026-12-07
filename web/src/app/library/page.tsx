'use client';

import React, { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { useAuth } from '@/ui/context/AuthContext';
import { libraryApi, type UserLibraryBook } from '@/ui/api/libraryApi';
import { catalogApi, type BookData } from '@/ui/api/catalogApi';
import BookCover from '@/ui/components/common/BookCover';
import CountdownConfirmModal from '@/ui/components/common/CountdownConfirmModal';

import { userApi } from '@/ui/api/userApi';
import { realtimeSyncBus } from '@/ui/services/realtimeSyncBus';
import { StandardPaginationBar } from '@/ui/components/common/GroupedDataTable';
import { matchesNormalizedSearch } from '@/ui/utils/searchNormalize';

type FilterTab = 'all' | 'reading' | 'favorite' | 'completed';

export default function LibraryPage() {
  const { user, isLoading: isAuthLoading } = useAuth();
  const [books, setBooks] = useState<UserLibraryBook[]>([]);
  const [externalWishlistBooks, setExternalWishlistBooks] = useState<UserLibraryBook[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [activeTab, setActiveTabState] = useState<FilterTab>('all');
  const [removeTarget, setRemoveTarget] = useState<{ bookId: string; title: string } | null>(null);
  const [isRemoving, setIsRemoving] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 15;
  const setActiveTab = (tab: FilterTab) => {
    setActiveTabState(tab);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      if (tab === 'all') {
        url.searchParams.delete('tab');
      } else {
        url.searchParams.set('tab', tab);
      }
      window.history.replaceState({}, '', url.pathname + url.search);
      window.dispatchEvent(new Event('huki_library_tab_change'));
    }
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const syncTabFromUrl = () => {
      const tab = new URLSearchParams(window.location.search).get('tab');
      if (tab === 'reading' || tab === 'favorite' || tab === 'completed' || tab === 'all') {
        setActiveTabState(tab);
      } else {
        setActiveTabState('all');
      }
    };
    syncTabFromUrl();
    window.addEventListener('popstate', syncTabFromUrl);
    window.addEventListener('huki_library_tab_change', syncTabFromUrl);
    return () => {
      window.removeEventListener('popstate', syncTabFromUrl);
      window.removeEventListener('huki_library_tab_change', syncTabFromUrl);
    };
  }, []);
  const [sortBy, setSortBy] = useState<'recent' | 'progress_desc' | 'title_asc'>('recent');
  const [wishlistIds, setWishlistIds] = useState<string[]>([]);

  // 1. Tải danh sách yêu thích từ Server (fallback sang cache) & lắng nghe sự kiện
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const loadWishlist = async () => {
      let currentLocalIds: string[] = [];
      try {
        const saved = JSON.parse(localStorage.getItem('huki_wishlist_ids') || '[]');
        if (Array.isArray(saved)) {
          currentLocalIds = saved;
          setWishlistIds(saved);
        }
      } catch {}

      if (user?.id) {
        try {
          const res = await userApi.getProfile();
          if (res.success && Array.isArray(res.data?.wishlist)) {
            const serverIds: string[] = res.data.wishlist;
            // SMART MERGE: Never wipe out local wishlist with empty or partial server data
            const mergedIds = Array.from(new Set([...currentLocalIds, ...serverIds]));
            setWishlistIds(mergedIds);
            try {
              localStorage.setItem('huki_wishlist_ids', JSON.stringify(mergedIds));
            } catch {}

            // If local storage had items that were not yet saved on server, sync merged list to server
            if (mergedIds.length > serverIds.length) {
              userApi.updateProfile({ wishlist: mergedIds }).catch((e) => {
                console.warn('Could not sync merged wishlist to server:', e);
              });
            }
          }
        } catch (e) {
          console.warn('Could not fetch server wishlist:', e);
        }
      }
    };

    loadWishlist();

    const handleWishlistUpdate = () => {
      loadWishlist();
    };

    window.addEventListener('huki_wishlist_updated', handleWishlistUpdate);
    return () => {
      window.removeEventListener('huki_wishlist_updated', handleWishlistUpdate);
    };
  }, [user?.id]);

  // 1b. Tải thông tin sách yêu thích thật từ Database nếu chưa có trong tủ cá nhân & đồng bộ ID hợp lệ
  useEffect(() => {
    if (wishlistIds.length === 0) {
      setExternalWishlistBooks([]);
      return;
    }

    const ownedIds = new Set(books.map((b) => b.bookId || b.id));
    const missingIds = wishlistIds.filter((id) => !ownedIds.has(id));

    if (missingIds.length === 0) {
      setExternalWishlistBooks([]);
      return;
    }

    Promise.all(missingIds.map((id) => catalogApi.getBookById(id).catch(() => null)))
      .then((responses) => {
        const currentOwnedIds = new Set(books.map((b) => b.bookId || b.id));
        const matched: UserLibraryBook[] = responses
          .filter((res): res is { success: boolean; data: BookData } => Boolean(res && res.success && res.data))
          .map((res) => res.data)
          .filter((b) => !currentOwnedIds.has(b.id))
          .map((b) => ({
            accessId: `wishlist-${b.id}`,
            bookId: b.id,
            id: b.id,
            title: b.title,
            slug: b.slug || '',
            author: typeof b.author === 'string' ? b.author : (b.author as any)?.name || 'Tác giả',
            publisher: typeof b.publisher === 'string' ? b.publisher : (b.publisher as any)?.name || 'Nhà xuất bản',
            category: typeof b.category === 'string' ? b.category : (b.category as any)?.name || 'Sách Số',
            categorySlug: (b.category as any)?.slug,
            coverUrl: b.coverUrl || (b as any).coverImage || (b as any).cover,
            cover: b.coverUrl || (b as any).coverImage || (b as any).cover,
            format: b.format || 'DIGITAL',
            price: Number(b.price || 0),
            readingProgress: 0,
            status: 'WISHLIST',
          }));
        setExternalWishlistBooks(matched);
      })
      .catch((err) => {
        console.warn('Lỗi lấy sách yêu thích từ catalog DB:', err);
      });
  }, [wishlistIds, books]);

  // 2. Tải sách thật từ cơ sở dữ liệu (PostgreSQL / commerce-service)
  useEffect(() => {
    let isMounted = true;

    if (isAuthLoading) {
      return;
    }

    if (!user?.id) {
      setBooks([]);
      setIsLoading(false);
      return;
    }

    const refreshLibrary = (initial = false) => {
      if (initial) setIsLoading(true);
      libraryApi.getMyLibrary(user.id)
        .then((data) => {
          if (!isMounted) return;
          setBooks(data);
          if (initial) setIsLoading(false);
        })
        .catch((err) => {
          if (!isMounted) return;
          if (initial) {
            console.error('Lỗi tải tủ sách cá nhân từ DB:', err);
            setBooks([]);
            setIsLoading(false);
          }
        });
    };

    refreshLibrary(true);
    const pollTimer = setInterval(() => refreshLibrary(false), 5000);
    const handleFocus = () => refreshLibrary(false);
    window.addEventListener('focus', handleFocus);

    return () => {
      isMounted = false;
      clearInterval(pollTimer);
      window.removeEventListener('focus', handleFocus);
    };
  }, [user?.id, isAuthLoading]);

  // 3. Toggle yêu thích trực tiếp trong tủ sách
  const handleRemoveBook = (bookId: string, title: string, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setRemoveTarget({ bookId, title });
  };

  const executeRemoveBook = async () => {
    if (!removeTarget) return;
    setIsRemoving(true);
    try {
      await libraryApi.removeBookFromLibrary(removeTarget.bookId);
      setBooks((prev) => prev.filter((b) => (b.bookId || b.id) !== removeTarget.bookId));
      setExternalWishlistBooks((prev) => prev.filter((b) => (b.bookId || b.id) !== removeTarget.bookId));
      setRemoveTarget(null);
    } finally {
      setIsRemoving(false);
    }
  };

  const handleToggleFavorite = (bookId: string, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      const willWishlist = !wishlistIds.includes(bookId);
      const newIds = willWishlist
        ? [...wishlistIds, bookId]
        : wishlistIds.filter((id) => id !== bookId);

      setWishlistIds(newIds);
      localStorage.setItem('huki_wishlist_ids', JSON.stringify(newIds));

      window.dispatchEvent(
        new CustomEvent('huki_wishlist_updated', {
          detail: { bookId, wishlisted: willWishlist },
        })
      );

      // Sync updated wishlist to server if logged in
      if (user?.id) {
        userApi.updateProfile({ wishlist: newIds }).catch(() => {});
      }
    } catch (err) {
      console.warn('Lỗi cập nhật yêu thích:', err);
    }
  };

  // Đồng bộ realtime khi Admin khóa/mở khóa Ebook
  useEffect(() => {
    const unsub = realtimeSyncBus.subscribe((event) => {
      if (event.type !== 'DRM_LICENSE_REVOKED' && event.type !== 'DRM_LICENSE_RESTORED') return;
      const p = event.payload as any;
      const targetBookId = String(p?.bookId || '');
      const isLocked = event.type === 'DRM_LICENSE_REVOKED';
      if (!targetBookId) return;
      setBooks((prev) =>
        prev.map((b) =>
          (b.bookId || b.id) === targetBookId
            ? { ...b, drmLocked: isLocked }
            : b
        )
      );
    });
    return unsub;
  }, []);

  // Danh sách toàn bộ sách yêu thích thực tế (gộp sách trong tủ + sách ngoài sàn từ DB)
  // Danh sách toàn bộ sách yêu thích thực tế (gộp sách trong tủ + sách ngoài sàn từ DB, loại bỏ trùng lặp 100%)
  const allFavoriteBooks = useMemo(() => {
    const ownedFavorites = books.filter((b) => wishlistIds.includes(b.bookId || b.id));
    const ownedKeys = new Set(ownedFavorites.map((b) => b.bookId || b.id));
    // Sách ngoài sàn yêu thích: loại trừ bất kỳ cuốn nào đã có sẵn trong tủ sách cá nhân
    const uniqueExternal = externalWishlistBooks.filter((b) => !ownedKeys.has(b.bookId || b.id));
    return [...ownedFavorites, ...uniqueExternal];
  }, [books, wishlistIds, externalWishlistBooks]);

  // 4. Thống kê số lượng sách theo từng danh mục (Số lượng khớp 100% với số sách thực tế)
  const counts = useMemo(() => {
    const total = books.length;
    const reading = books.filter((b) => b.readingProgress > 0 && b.readingProgress < 100).length;
    const completed = books.filter((b) => b.readingProgress >= 100).length;
    const favorite = allFavoriteBooks.length;
    return { total, reading, completed, favorite };
  }, [books, allFavoriteBooks]);

  // 5. Lọc và sắp xếp sách theo tab & từ khóa
  const filteredBooks = useMemo(() => {
    let result = [...books];

    // Lọc theo tab
    if (activeTab === 'reading') {
      result = result.filter((b) => b.readingProgress > 0 && b.readingProgress < 100);
    } else if (activeTab === 'completed') {
      result = result.filter((b) => b.readingProgress >= 100);
    } else if (activeTab === 'favorite') {
      result = allFavoriteBooks;
    }


    // Lọc theo tìm kiếm
    if (searchQuery.trim()) {
      result = result.filter((b) =>
        matchesNormalizedSearch(searchQuery, b.title, b.author, b.category)
      );
    }

    // Sắp xếp
    if (sortBy === 'progress_desc') {
      result.sort((a, b) => b.readingProgress - a.readingProgress);
    } else if (sortBy === 'title_asc') {
      result.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
    } else {
      // Mới cập nhật nhất
      result.sort(
        (a, b) =>
          new Date(b.lastReadAt || 0).getTime() - new Date(a.lastReadAt || 0).getTime()
      );
    }

    // Đảm bảo tuyệt đối không bao giờ có 2 cuốn sách trùng lặp hiển thị trên giao diện
    const seen = new Set<string>();
    const deduplicated: UserLibraryBook[] = [];
    for (const b of result) {
      const key = b.bookId || b.id || b.slug;
      if (!key || !seen.has(key)) {
        if (key) seen.add(key);
        deduplicated.push(b);
      }
    }

    return deduplicated;
  }, [books, activeTab, searchQuery, sortBy, wishlistIds]);

  useEffect(() => {
    setCurrentPage(1);
  }, [activeTab, searchQuery, sortBy]);

  const totalLibraryPages = Math.max(1, Math.ceil(filteredBooks.length / pageSize));
  const safeCurrentPage = Math.min(currentPage, totalLibraryPages);
  const paginatedBooks = useMemo(() => {
    const start = (safeCurrentPage - 1) * pageSize;
    return filteredBooks.slice(start, start + pageSize);
  }, [filteredBooks, safeCurrentPage]);

  return (
    <div className="w-full bg-[#f8fafc] min-h-screen font-sans pb-24 text-slate-900">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {/* 1. Clean Header & Summary */}
        <section className="w-full rounded-2xl bg-white border border-slate-200/80 p-5 sm:p-6 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight font-editorial">
              Tủ Sách Cá Nhân
            </h1>
            <p className="text-slate-500 text-xs sm:text-sm">
              Quản lý ấn bản sách điện tử (EPUB / PDF) và đồng bộ tiến độ đọc của bạn.
            </p>
          </div>

          <div className="flex items-center gap-4 sm:gap-6 shrink-0 flex-wrap text-xs">
            <div className="text-center">
              <span className="block text-lg font-extrabold text-slate-900">{counts.total}</span>
              <span className="text-[11px] text-slate-500 font-medium">Tổng sách</span>
            </div>
            <div className="h-7 w-px bg-slate-200 hidden sm:block" />
            <div className="text-center">
              <span className="block text-lg font-extrabold text-[#006953]">{counts.reading}</span>
              <span className="text-[11px] text-slate-500 font-medium">Đang đọc</span>
            </div>
            <div className="h-7 w-px bg-slate-200 hidden sm:block" />
            <div className="text-center">
              <span className="block text-lg font-extrabold text-rose-600">{counts.favorite}</span>
              <span className="text-[11px] text-slate-500 font-medium">Yêu thích</span>
            </div>
            <div className="h-7 w-px bg-slate-200 hidden sm:block" />
            <div className="text-center">
              <span className="block text-lg font-extrabold text-amber-600">{counts.completed}</span>
              <span className="text-[11px] text-slate-500 font-medium">Đã xong</span>
            </div>
          </div>
        </section>

        {/* 2. Thanh ngang chọn lọc & Tabs phân loại (Horizontal Filter Bar) */}
        <section className="bg-white border border-slate-200/80 rounded-2xl p-3.5 shadow-xs space-y-3">
          {/* Hàng Tabs Ngang chính */}
          <div className="flex items-center justify-between gap-2 overflow-x-auto pb-1 scrollbar-none">
            <div className="flex items-center gap-1.5 shrink-0 flex-wrap sm:flex-nowrap">
              <button
                type="button"
                onClick={() => setActiveTab('all')}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 cursor-pointer ${
                  activeTab === 'all'
                    ? 'bg-[#003B2B] text-white shadow-xs'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200 hover:text-slate-900'
                }`}
              >
                <span className="material-symbols-outlined text-base">menu_book</span>
                <span>Tất Cả Sách</span>
                <span
                  className={`px-1.5 py-0.2 rounded-md text-[10px] font-extrabold ${
                    activeTab === 'all' ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-700'
                  }`}
                >
                  {counts.total}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('reading')}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 cursor-pointer ${
                  activeTab === 'reading'
                    ? 'bg-[#00875A] text-white shadow-xs'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200 hover:text-slate-900'
                }`}
              >
                <span className="material-symbols-outlined text-base text-emerald-400">schedule</span>
                <span>Đang Đọc Dở</span>
                <span
                  className={`px-1.5 py-0.2 rounded-md text-[10px] font-extrabold ${
                    activeTab === 'reading' ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-700'
                  }`}
                >
                  {counts.reading}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('favorite')}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 cursor-pointer ${
                  activeTab === 'favorite'
                    ? 'bg-rose-600 text-white shadow-xs'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200 hover:text-slate-900'
                }`}
              >
                <span className="material-symbols-outlined text-base text-rose-400">favorite</span>
                <span>Sách Yêu Thích</span>
                <span
                  className={`px-1.5 py-0.2 rounded-md text-[10px] font-extrabold ${
                    activeTab === 'favorite' ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-700'
                  }`}
                >
                  {counts.favorite}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('completed')}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 cursor-pointer ${
                  activeTab === 'completed'
                    ? 'bg-amber-600 text-white shadow-xs'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200 hover:text-slate-900'
                }`}
              >
                <span className="material-symbols-outlined text-base text-amber-300">task_alt</span>
                <span>Đã Hoàn Thành</span>
                <span
                  className={`px-1.5 py-0.2 rounded-md text-[10px] font-extrabold ${
                    activeTab === 'completed' ? 'bg-white/20 text-white' : 'bg-slate-200 text-slate-700'
                  }`}
                >
                  {counts.completed}
                </span>
              </button>
            </div>

            {/* Link sang Quản lý thiết bị DRM (tạm ẩn theo yêu cầu UI)
            <Link
              href="/library/devices"
              className="px-3 py-2 rounded-xl text-xs font-semibold text-slate-600 hover:text-[#00875A] hover:bg-emerald-50 border border-slate-200 flex items-center gap-1.5 shrink-0 transition-colors"
              title="Quản lý các thiết bị đọc sách được cấp bản quyền DRM"
            >
              <span className="material-symbols-outlined text-base">devices</span>
              <span className="hidden sm:inline">Quản Lý Thiết Bị DRM</span>
            </Link>
            */}
          </div>

          {/* Hàng Thanh Công Cụ: Tìm kiếm + Sắp xếp */}
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2 border-t border-slate-100">
            {/* Search Input Ngang */}
            <div className="relative w-full sm:max-w-md">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                <span className="material-symbols-outlined text-lg">search</span>
              </div>
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Tìm tựa sách, tác giả, thể loại trong tủ..."
                className="w-full h-10 pl-9 pr-8 bg-slate-50 border border-slate-200 rounded-xl text-xs sm:text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-[#00875A] focus:bg-white transition-all"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute inset-y-0 right-0 pr-2.5 flex items-center text-slate-400 hover:text-slate-600"
                >
                  <span className="material-symbols-outlined text-base">close</span>
                </button>
              )}
            </div>

            {/* Sort Dropdown */}
            <div className="flex items-center gap-2 self-end sm:self-auto shrink-0 text-xs">
              <span className="text-slate-400 font-medium">Sắp xếp:</span>
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as any)}
                className="h-10 px-3 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 focus:outline-none focus:border-[#00875A] cursor-pointer"
              >
                <option value="recent">Đọc gần đây nhất</option>
                <option value="progress_desc">Tiến độ đọc cao nhất</option>
                <option value="title_asc">Tên sách (A-Z)</option>
              </select>
            </div>
          </div>
        </section>

        {/* 3. Danh sách Sách Trong Tủ (Grid Cards Lấy Từ DB Thật) */}
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-bold text-sm sm:text-base text-slate-800 flex items-center gap-2">
              <span>Danh sách tác phẩm ({filteredBooks.length})</span>
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            </h2>
            <Link
              href="/books"
              className="group text-xs font-bold text-[#00875A] flex items-center gap-1"
            >
              <span className="group-hover:underline">Mua thêm sách số</span>
              <span className="material-symbols-outlined text-sm">arrow_forward</span>
            </Link>
          </div>

          {isLoading ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4 sm:gap-5 py-8">
              {[...Array(6)].map((_, i) => (
                <div key={i} className="bg-white rounded-2xl p-3 border border-slate-200 animate-pulse space-y-3">
                  <div className="aspect-[3/4] bg-slate-200 rounded-xl" />
                  <div className="h-4 bg-slate-200 rounded-md w-3/4" />
                  <div className="h-3 bg-slate-100 rounded-md w-1/2" />
                  <div className="h-2 bg-slate-200 rounded-full" />
                </div>
              ))}
            </div>
          ) : filteredBooks.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-3xl p-10 sm:p-14 text-center space-y-4 shadow-xs">
              <div className="w-16 h-16 rounded-3xl bg-emerald-50 text-[#00875A] flex items-center justify-center mx-auto shadow-xs">
                <span className="material-symbols-outlined text-3xl">auto_stories</span>
              </div>
              <div className="max-w-md mx-auto space-y-1.5">
                <h3 className="font-bold text-base sm:text-lg text-slate-900">
                  {searchQuery
                    ? 'Không tìm thấy sách phù hợp'
                    : !user
                    ? 'Bạn chưa đăng nhập'
                    : activeTab === 'favorite'
                    ? 'Chưa có sách nào trong danh sách yêu thích'
                    : activeTab === 'reading'
                    ? 'Bạn chưa có cuốn sách nào đang đọc dở'
                    : 'Tủ Sách Của Bạn Đang Trống'}
                </h3>
                <p className="text-xs text-slate-500 leading-relaxed">
                  {searchQuery
                    ? `Thử tìm kiếm với từ khóa khác hoặc xóa bộ lọc tìm kiếm "${searchQuery}".`
                    : !user
                    ? 'Vui lòng đăng nhập để xem tủ sách cá nhân và tiếp tục đọc các ấn bản số đã sở hữu.'
                    : activeTab === 'favorite'
                    ? 'Bấm nút trái tim trên bìa bất kỳ cuốn sách nào để lưu vào danh sách yêu thích tiện theo dõi.'
                    : 'Bạn chưa sở hữu tựa sách số nào trong tủ sách. Khám phá hàng ngàn tựa sách bản quyền số DRM trên sàn HUKI để bắt đầu hành trình đọc sách của bạn.'}
                </p>
              </div>
              <div className="pt-2 flex items-center justify-center gap-3">
                {!user ? (
                  <>
                    <Link
                      href="/auth/login"
                      className="bg-[#00875A] hover:bg-[#00704A] text-white px-6 py-2.5 rounded-xl text-xs font-bold transition-all shadow-md inline-flex items-center gap-2"
                    >
                      <span className="material-symbols-outlined text-base">login</span>
                      <span>Đăng Nhập Ngay</span>
                    </Link>
                    <Link
                      href="/books"
                      className="bg-slate-100 hover:bg-slate-200 text-slate-700 px-5 py-2.5 rounded-xl text-xs font-bold transition-all inline-flex items-center gap-2"
                    >
                      <span className="material-symbols-outlined text-base">explore</span>
                      <span>Khám Phá Sách</span>
                    </Link>
                  </>
                ) : (
                  <Link
                    href="/books"
                    className="bg-[#00875A] hover:bg-[#00704A] text-white px-6 py-2.5 rounded-xl text-xs font-bold transition-all shadow-md inline-flex items-center gap-2"
                  >
                    <span className="material-symbols-outlined text-base">explore</span>
                    <span>Khám Phá Kho Sách Ngay</span>
                  </Link>
                )}
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4 sm:gap-5">
              {paginatedBooks.map((book) => {
                const bookKey = book.bookId || book.id;
                const isFav = wishlistIds.includes(bookKey);
                const progress = Math.min(100, Math.max(0, book.readingProgress || 0));
                const hasAudio = Boolean(
                  (book as any).hasAudio ||
                  (book as any).audiobookId ||
                  (book as any).audioKey ||
                  book.format === 'AUDIO' ||
                  book.format === 'BOTH'
                );

                return (
                  <div
                    key={book.accessId || bookKey}
                    className="group bg-white rounded-2xl border border-slate-200/90 hover:border-[#00875A] hover:shadow-md transition-all p-3 flex flex-col justify-between relative overflow-hidden"
                  >
                    <div>
                      {/* Book Cover */}
                      <div className="relative aspect-[3/4] w-full rounded-xl overflow-hidden bg-slate-100 mb-2.5 flex items-center justify-center border border-slate-100 group/cover">
                        <BookCover
                          src={book.coverUrl || book.cover}
                          title={book.title}
                          author={book.author}
                          className="group-hover/cover:scale-105 transition-transform duration-300 w-full h-full object-cover"
                        />

                        {/* Format Badge */}
                        <span className="absolute top-1.5 left-1.5 bg-[#003B2B] text-white text-[8.5px] font-bold px-1.5 py-0.5 rounded shadow-xs">
                          {book.format === 'BOTH' ? 'Combo DRM' : book.format === 'PHYSICAL' ? 'Sách Giấy' : 'Ebook DRM'}
                        </span>

                        {/* Nút Yêu Thích Trái Tim */}
                        <button
                          type="button"
                          onClick={(e) => handleToggleFavorite(bookKey, e)}
                          className={`group/heart absolute top-2 right-2 z-20 w-8 h-8 p-1.5 rounded-full flex items-center justify-center transition-all duration-200 backdrop-blur-md cursor-pointer active:scale-90 ${
                            isFav
                              ? 'bg-rose-500/95 text-white shadow-sm shadow-rose-500/25 ring-1 ring-white/80'
                              : 'bg-white/85 hover:bg-white text-slate-500 hover:text-rose-500 shadow-sm ring-1 ring-black/5'
                          }`}
                          title={isFav ? 'Bỏ khỏi yêu thích' : 'Thêm vào yêu thích'}
                          aria-label={isFav ? 'Bỏ khỏi yêu thích' : 'Thêm vào yêu thích'}
                        >
                          <svg
                            viewBox="0 0 24 24"
                            fill={isFav ? 'currentColor' : 'none'}
                            stroke="currentColor"
                            strokeWidth={1.9}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            className="w-4 h-4 transition-transform duration-200 group-hover/heart:scale-110"
                          >
                            <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
                          </svg>
                        </button>

                        {/* Hover Overlay Play Icon */}
                        <Link
                          href={book.status === 'WISHLIST' || book.format === 'PHYSICAL' ? `/book/${bookKey}` : `/reader?book=${bookKey}`}
                          className="absolute inset-0 bg-black/35 opacity-0 group-hover/cover:opacity-100 transition-opacity flex items-center justify-center"
                          title={book.status === 'WISHLIST' || book.format === 'PHYSICAL' ? 'Bấm để xem chi tiết sách' : 'Bấm để đọc sách'}
                        >
                          <div className="w-10 h-10 rounded-full bg-[#00875A] text-white flex items-center justify-center shadow-lg transform scale-90 group-hover/cover:scale-100 transition-transform">
                            <span className="material-symbols-outlined text-2xl">
                              {book.status === 'WISHLIST' || book.format === 'PHYSICAL' ? 'visibility' : 'auto_stories'}
                            </span>
                          </div>
                        </Link>
                      </div>

                      {/* Book Title */}
                      <Link
                        href={book.status === 'WISHLIST' || book.format === 'PHYSICAL' ? `/book/${bookKey}` : `/reader?book=${bookKey}`}
                        className="font-bold text-xs text-slate-900 line-clamp-2 leading-snug hover:text-[#00875A] transition-colors block mb-1 min-h-[2.25rem]"
                        title={book.title}
                      >
                        {book.title}
                      </Link>

                      {/* Author */}
                      <p className="text-[11px] text-slate-500 truncate mb-2">
                        {book.author}
                      </p>

                      {/* Reading Progress Bar */}
                      <div className="space-y-1 mb-3">
                        <div className="flex items-center justify-between text-[10px]">
                          <span className="text-slate-500 font-medium">Tiến độ</span>
                          <span
                            className={`font-bold ${
                              progress >= 100
                                ? 'text-amber-600'
                                : progress > 0
                                ? 'text-[#00875A]'
                                : 'text-slate-400'
                            }`}
                          >
                            {progress >= 100 ? 'Đã xong' : `${progress}%`}
                          </span>
                        </div>
                        <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all duration-500 ${
                              progress >= 100
                                ? 'bg-amber-500'
                                : progress > 0
                                ? 'bg-[#00875A]'
                                : 'bg-transparent'
                            }`}
                            style={{ width: `${progress}%` }}
                          />
                        </div>
                      </div>
                    </div>

                    {/* Action Buttons */}
                    <div className="pt-2.5 mt-auto border-t border-slate-100 flex flex-col gap-1.5">
                      {book.status === 'WISHLIST' || book.format === 'PHYSICAL' ? (
                        <Link
                          href={`/book/${bookKey}`}
                          className="w-full py-2 px-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold transition-all text-center flex items-center justify-center gap-1.5 shadow-2xs whitespace-nowrap"
                        >
                          <span className="material-symbols-outlined text-[15px] shrink-0">
                            {book.format === 'PHYSICAL' ? 'menu_book' : 'shopping_bag'}
                          </span>
                          <span>{book.format === 'PHYSICAL' ? 'Xem Sách In' : 'Xem & Mua'}</span>
                        </Link>
                      ) : (book as any).drmLocked ? (
                        <div className="w-full py-2 px-3 rounded-xl bg-rose-50 text-rose-700 text-xs font-bold text-center flex items-center justify-center border border-rose-200">
                          <span>Ebook đã bị khóa</span>
                        </div>
                      ) : book.hasPdf === false ? (
                        <div className="w-full py-2 px-3 rounded-xl bg-slate-100 text-slate-500 text-xs font-semibold text-center flex items-center justify-center gap-1.5 border border-slate-200">
                          <span className="material-symbols-outlined text-[15px] shrink-0">description</span>
                          <span>Chưa có bản đọc PDF</span>
                        </div>
                      ) : (
                        <Link
                          href={`/reader?book=${bookKey}`}
                          className="w-full py-2 px-3 rounded-xl bg-[#00875A] hover:bg-[#00704A] text-white text-xs font-bold transition-all text-center flex items-center justify-center gap-1.5 shadow-2xs whitespace-nowrap"
                        >
                          <span className="material-symbols-outlined text-[15px] shrink-0">auto_stories</span>
                          <span>{progress > 0 ? 'Đọc Tiếp' : 'Đọc Sách'}</span>
                        </Link>
                      )}

                      <div className="flex items-center justify-between gap-1.5">
                        {/* Tạm ẩn nút Nghe Audio theo yêu cầu UI (giữ nguyên code)
                        {hasAudio ? (
                          <Link
                            href={`/reader?book=${bookKey}&autoplay=true`}
                            className="flex-1 py-1.5 px-2.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-[#00875A] text-[11px] font-semibold transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap"
                            title="Nghe Giọng Đọc AI"
                          >
                            <span className="material-symbols-outlined text-[14px] shrink-0">headphones</span>
                            <span>Nghe Audio</span>
                          </Link>
                        ) : (
                          <span className="text-[11px] font-medium text-slate-400 px-1 truncate">
                            {book.status === 'WISHLIST' ? 'Yêu thích' : book.format === 'PHYSICAL' ? 'Sách in' : 'Ebook DRM'}
                          </span>
                        )}
                        */}
                        <span className="text-[11px] font-medium text-slate-400 px-1 truncate">
                          {book.status === 'WISHLIST' ? 'Yêu thích' : book.format === 'PHYSICAL' ? 'Sách in' : 'Ebook DRM'}
                        </span>

                        {/* Tạm ẩn nút xóa khỏi tủ sách (giữ nguyên code)
                        <button
                          type="button"
                          onClick={(e) => handleRemoveBook(bookKey, book.title, e)}
                          className="p-1.5 rounded-lg bg-slate-50 hover:bg-rose-50 text-slate-400 hover:text-rose-600 transition-colors flex items-center justify-center shrink-0 cursor-pointer"
                          title="Bỏ khỏi tủ sách"
                        >
                          <span className="material-symbols-outlined text-[15px]">delete</span>
                        </button>
                        */}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {!isLoading && filteredBooks.length > 0 && (
            <div className="mt-6 bg-white rounded-2xl border border-slate-200/80 shadow-2xs overflow-hidden">
              <StandardPaginationBar
                currentPage={safeCurrentPage}
                totalPages={totalLibraryPages}
                totalItems={filteredBooks.length}
                pageSize={pageSize}
                onPageChange={(p) => {
                  setCurrentPage(p);
                  if (typeof window !== 'undefined') {
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }
                }}
                itemLabel="tác phẩm"
              />
            </div>
          )}
        </section>
      </div>
      <CountdownConfirmModal
        isOpen={Boolean(removeTarget)}
        title="Bỏ sách khỏi Tủ Sách"
        description={`Bạn có chắc chắn muốn bỏ cuốn sách "${removeTarget?.title || ''}" khỏi Tủ Sách cá nhân?`}
        countdownSeconds={5}
        confirmLabel="Xác nhận bỏ sách"
        loading={isRemoving}
        onCancel={() => setRemoveTarget(null)}
        onConfirm={executeRemoveBook}
      />
    </div>
  );
}
