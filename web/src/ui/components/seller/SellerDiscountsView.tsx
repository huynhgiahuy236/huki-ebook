'use client';

/**
 * HUKI EBOOK - Seller Custom Book Discounts View (Giảm Giá Tự Do)
 * Quản lý chương trình giảm giá trực tiếp theo sách của Seller (No Popup / In-Page Expansion)
 */

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { catalogApi } from '@/ui/api/catalogApi';
import { discountApi, BookDiscount, DiscountType, DiscountTargetFormat } from '@/ui/api/discountApi';
import { getCachedFlashSale, preloadActiveFlashSales } from '@/ui/api/flashSaleApi';
import { useAuth } from '@/ui/context/AuthContext';
import { useToast } from '@/ui/context/ToastContext';
import { matchesNormalizedSearch } from '@/ui/utils/searchNormalize';
import { realtimeSyncBus } from '@/ui/services/realtimeSyncBus';
import {
  SellerTableContainer,
  SellerStatusBadge,
  SellerActionButton,
  SellerFilterTabs,
  SellerPagination,
} from '@/ui/components/seller/SellerUI';
import GroupedDataTable, { Column } from '@/ui/components/common/GroupedDataTable';
import { getBookBasePriceByFormat, resolveBookDisplayPrices } from '@/ui/utils/bookPricing';
import {
  DataTableFilterBar,
  DateFilterValue,
  matchesDateFilter,
  BulkActionGroup,
} from '@/ui/components/common';

const discountBulkActionGroups: BulkActionGroup[] = [
  {
    groupLabel: 'QUẢN LÝ GIẢM GIÁ',
    actions: [
      {
        value: 'APPLY_DISCOUNT',
        label: 'Áp dụng giảm giá đồng loạt',
      },
      {
        value: 'CANCEL_DISCOUNT',
        label: 'Hủy giảm giá các sách đã chọn',
        isDanger: true,
        confirmMessage: 'Bạn có chắc chắn muốn hủy áp dụng giảm giá cho các sách đã chọn?',
      },
    ],
  },
  {
    groupLabel: 'XUẤT DỮ LIỆU',
    actions: [
      { value: 'EXPORT_CSV', label: 'Xuất danh sách sách & giảm giá (.csv)' },
    ],
  },
];

interface BookItem {
  id: string;
  title: string;
  price?: number | string;
  pricePaper?: number | string;
  priceEbook?: number | string;
  coverUrl?: string | null;
  status?: string;
  format?: string;
  author?: string | { name?: string; id?: string } | null;
  businessId?: string;
  storeId?: string;
  category?: { name?: string } | null;
}

export function SellerDiscountsView() {
  const { user, activeBusinessId } = useAuth();
  const { showToast } = useToast();

  const [loading, setLoading] = useState(true);
  const [books, setBooks] = useState<BookItem[]>([]);
  const [discountsMap, setDiscountsMap] = useState<Record<string, BookDiscount>>({});
  const [searchQuery, setSearchQuery] = useState('');
  const [filterTab, setFilterTab] = useState<'ALL' | 'DISCOUNTED' | 'NOT_DISCOUNTED'>('ALL');
  const [formatFilter, setFormatFilter] = useState<'ALL' | 'PHYSICAL' | 'DIGITAL' | 'BOTH'>('ALL');
  const [discountFormatFilter, setDiscountFormatFilter] = useState<'ALL' | 'PAPER' | 'DIGITAL' | 'BOTH'>('ALL');
  const [dateFilter, setDateFilter] = useState<DateFilterValue>({ mode: 'ALL_TIME' });
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkLoading, setBulkLoading] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [flashSaleTick, setFlashSaleTick] = useState(0);
  const pageSize = 10;

  useEffect(() => {
    preloadActiveFlashSales().then(() => setFlashSaleTick((t) => t + 1));
  }, []);

  // In-Page Configuration State (NO POPUP)
  const [selectedBook, setSelectedBook] = useState<BookItem | null>(null);
  const [bulkDiscountOpen, setBulkDiscountOpen] = useState(false);
  const [discountType, setDiscountType] = useState<DiscountType>('PERCENTAGE');
  const [targetFormat, setTargetFormat] = useState<DiscountTargetFormat>('PAPER');
  const [discountValue, setDiscountValue] = useState<string>('');
  const [startsAt, setStartsAt] = useState<string>('');
  const [expiresAt, setExpiresAt] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  const formatVND = (amount?: number | string | null) => {
    const num = Number(amount) || 0;
    return num.toLocaleString('vi-VN') + 'đ';
  };

  const getBasePriceByFormat = (book: BookItem, fmt?: string): number =>
    getBookBasePriceByFormat(book, fmt);

  const getSupportedDiscountFormats = useCallback((book: BookItem): DiscountTargetFormat[] => {
    const fmt = String(book.format || 'BOTH').toUpperCase();
    if (fmt === 'PHYSICAL') return ['PAPER'];
    if (fmt === 'DIGITAL') return ['DIGITAL'];
    return ['PAPER', 'DIGITAL', 'BOTH'];
  }, []);

  const selectedBulkBooks = useMemo(
    () => books.filter((b) => selectedIds.includes(b.id)),
    [books, selectedIds]
  );

  const supportedFormats = useMemo<DiscountTargetFormat[]>(() => {
    if (bulkDiscountOpen) {
      if (selectedBulkBooks.length === 0) return [];
      return (['PAPER', 'DIGITAL', 'BOTH'] as DiscountTargetFormat[]).filter((fmt) =>
        selectedBulkBooks.every((b) => getSupportedDiscountFormats(b).includes(fmt))
      );
    }
    if (selectedBook) {
      return getSupportedDiscountFormats(selectedBook);
    }
    return ['PAPER', 'DIGITAL', 'BOTH'];
  }, [bulkDiscountOpen, selectedBulkBooks, selectedBook, getSupportedDiscountFormats]);

  const getAuthorName = (book: BookItem): string => {
    if (!book.author) return 'HUKI Official';
    if (typeof book.author === 'string') return book.author;
    return book.author.name || 'HUKI Official';
  };

  const toLocalDatetimeString = (date: Date): string => {
    const pad = (n: number) => n.toString().padStart(2, '0');
    const yyyy = date.getFullYear();
    const mm = pad(date.getMonth() + 1);
    const dd = pad(date.getDate());
    const hh = pad(date.getHours());
    const mi = pad(date.getMinutes());
    return `${yyyy}-${mm}-${dd}T${hh}:${mi}`;
  };

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const bizId = user?.business?.id || activeBusinessId || ((user?.business as any)?.stores?.[0]?.id);
      let booksList: any[] = [];
      try {
        const ownedRes = await catalogApi.getSellerBooks({
          limit: 100,
          ...(bizId ? { business: bizId } : {}),
        });
        if (ownedRes && ownedRes.success && Array.isArray(ownedRes.data) && ownedRes.data.length > 0) {
          booksList = ownedRes.data;
        }
      } catch { }

      if (booksList.length === 0) {
        const booksRes = await catalogApi.getPublicBooks({
          limit: 100,
          ...(bizId ? { business: bizId } : {}),
        });
        if (booksRes && booksRes.success && Array.isArray(booksRes.data)) {
          booksList = booksRes.data;
        }
      }

      const publishedBooks = booksList.filter((b: any) => {
        const belongsToBiz = bizId
          ? (b.business?.id === bizId || b.businessId === bizId || b.storeId === bizId || b.ownerUserId === user?.id)
          : true;
        return (b.status === 'PUBLISHED' || !b.status || b.status === 'APPROVED') && (booksList.length <= 5 || belongsToBiz);
      });

      const finalBooks = publishedBooks.length > 0 ? publishedBooks : booksList;
      setBooks(finalBooks);

        const bookIds = publishedBooks.map((b: any) => b.id);
        if (bookIds.length > 0) {
          try {
            const discRes = await discountApi.getDiscountsForBooks(bookIds);
            if (discRes.success && Array.isArray(discRes.data)) {
              const map: Record<string, BookDiscount> = {};
              discRes.data.forEach((d) => {
                if (d && d.bookId) {
                  map[d.bookId] = d;
                }
              });
              setDiscountsMap(map);
            }
          } catch {
            // ignore
          }
        }
    } catch {
      showToast({ title: 'Lỗi', message: 'Không thể tải danh mục sách.' }, 'error');
    } finally {
      setLoading(false);
    }
  }, [user, activeBusinessId, showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleOpenForm = (book: BookItem) => {
    setBulkDiscountOpen(false);
    setSelectedBook(book);
    const allowedFormats = getSupportedDiscountFormats(book);
    const existing = discountsMap[book.id];
    if (existing) {
      setDiscountType(existing.type);
      const preferred = (existing.targetFormat || allowedFormats[0]) as DiscountTargetFormat;
      setTargetFormat(allowedFormats.includes(preferred) ? preferred : allowedFormats[0]);
      setDiscountValue(existing.value.toString());
      setStartsAt(toLocalDatetimeString(new Date(existing.startsAt)));
      setExpiresAt(toLocalDatetimeString(new Date(existing.expiresAt)));
    } else {
      setDiscountType('PERCENTAGE');
      setTargetFormat(allowedFormats[0]);
      setDiscountValue('10');
      const now = new Date();
      const nextWeek = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
      setStartsAt(toLocalDatetimeString(now));
      setExpiresAt(toLocalDatetimeString(nextWeek));
    }
  };

  const handleValueChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    if (val === '' || /^\d+$/.test(val)) {
      setDiscountValue(val);
    }
  };

  const validation = useMemo(() => {
    if (!selectedBook && !bulkDiscountOpen) return { isValid: false, message: '' };

    if (bulkDiscountOpen && supportedFormats.length === 0) {
      return {
        isValid: false,
        message: 'Các sách đã chọn không có định dạng chung để giảm giá đồng loạt. Vui lòng chọn các sách có cùng định dạng.',
      };
    }

    if (!supportedFormats.includes(targetFormat)) {
      return {
        isValid: false,
        message: 'Ấn phẩm này không hỗ trợ loại sách áp dụng đang chọn.',
      };
    }

    const basePrice = selectedBook
      ? getBasePriceByFormat(selectedBook, targetFormat)
      : selectedBulkBooks.length > 0
      ? Math.min(...selectedBulkBooks.map((b) => getBasePriceByFormat(b, targetFormat)))
      : 0;
    const numVal = Number(discountValue);

    if (!discountValue || isNaN(numVal) || numVal <= 0) {
      return { isValid: false, message: 'Vui lòng nhập mức giảm lớn hơn 0.' };
    }

    if (discountType === 'PERCENTAGE') {
      if (numVal < 1 || numVal > 100) {
        return { isValid: false, message: 'Phần trăm giảm phải từ 1% đến 100%.' };
      }
    } else if (discountType === 'FIXED_AMOUNT') {
      if (numVal > basePrice) {
        return {
          isValid: false,
          message: bulkDiscountOpen
            ? `Số tiền giảm (${formatVND(numVal)}) không được lớn hơn giá thấp nhất trong các sách đã chọn (${formatVND(basePrice)}).`
            : `Số tiền giảm (${formatVND(numVal)}) không được lớn hơn giá gốc (${formatVND(basePrice)}).`,
        };
      }
    }

    if (!startsAt || !expiresAt) {
      return { isValid: false, message: 'Vui lòng chọn thời gian bắt đầu và kết thúc.' };
    }

    const start = new Date(startsAt).getTime();
    const end = new Date(expiresAt).getTime();

    if (isNaN(start) || isNaN(end)) {
      return { isValid: false, message: 'Định dạng ngày giờ không hợp lệ.' };
    }

    if (end <= start) {
      return { isValid: false, message: 'Thời gian kết thúc phải sau thời gian bắt đầu.' };
    }

    return { isValid: true, message: '' };
  }, [selectedBook, bulkDiscountOpen, supportedFormats, targetFormat, selectedBulkBooks, discountType, discountValue, startsAt, expiresAt]);

  const preview = useMemo(() => {
    if (!selectedBook) return { basePrice: 0, discountAmt: 0, salePrice: 0 };
    const basePrice = getBasePriceByFormat(selectedBook, targetFormat);
    const numVal = Number(discountValue) || 0;

    let discountAmt = 0;
    if (discountType === 'PERCENTAGE') {
      discountAmt = Math.round((basePrice * Math.min(100, Math.max(0, numVal))) / 100);
    } else {
      discountAmt = Math.min(basePrice, Math.max(0, numVal));
    }
    const salePrice = Math.max(0, basePrice - discountAmt);
    return { basePrice, discountAmt, salePrice };
  }, [selectedBook, discountType, discountValue, targetFormat]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if ((!selectedBook && !bulkDiscountOpen) || !validation.isValid) return;

    setSubmitting(true);
    try {
      if (bulkDiscountOpen) {
        const targetIds = [...selectedIds];
        const results = await Promise.all(
          targetIds.map((bId) =>
            discountApi.createOrUpdateDiscount({
              bookId: bId,
              type: discountType,
              targetFormat,
              value: Number(discountValue),
              startsAt: new Date(startsAt).toISOString(),
              expiresAt: new Date(expiresAt).toISOString(),
            })
          )
        );
        const nextUpdates: Record<string, BookDiscount> = {};
        let successCount = 0;
        results.forEach((r, idx) => {
          if (r.success && r.data) {
            nextUpdates[targetIds[idx]] = r.data;
            successCount++;
          }
        });
        if (successCount > 0) {
          setDiscountsMap((prev) => ({ ...prev, ...nextUpdates }));
          realtimeSyncBus.publish('FLASH_SALE_UPDATED', { bulk: true, bookIds: targetIds });
          preloadActiveFlashSales().then(() => setFlashSaleTick((t) => t + 1));
          showToast(
            { title: 'Thành công', message: `Đã áp dụng giảm giá đồng loạt cho ${successCount} ấn phẩm.` },
            'success'
          );
          setBulkDiscountOpen(false);
          setSelectedIds([]);
        } else {
          showToast({ title: 'Lỗi', message: 'Không thể áp dụng giảm giá đồng loạt.' }, 'error');
        }
        return;
      }

      const res = await discountApi.createOrUpdateDiscount({
        bookId: selectedBook!.id,
        type: discountType,
        targetFormat,
        value: Number(discountValue),
        startsAt: new Date(startsAt).toISOString(),
        expiresAt: new Date(expiresAt).toISOString(),
      });

      if (res.success && res.data) {
        showToast(
          {
            title: 'Thành công',
            message: `Đã thiết lập giảm giá cho sách "${selectedBook!.title}".`,
          },
          'success'
        );
        setDiscountsMap((prev) => ({
          ...prev,
          [selectedBook!.id]: res.data!,
        }));
        realtimeSyncBus.publish('FLASH_SALE_UPDATED', {
          bookId: selectedBook!.id,
          discount: res.data,
        });
        preloadActiveFlashSales().then(() => setFlashSaleTick((t) => t + 1));
        setSelectedBook(null);
      } else {
        showToast(
          {
            title: 'Lỗi',
            message: res.error?.message || 'Không thể áp dụng giảm giá.',
          },
          'error'
        );
      }
    } catch {
      showToast({ title: 'Lỗi', message: 'Lỗi kết nối máy chủ.' }, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelDiscount = async (bookId: string) => {
    const disc = discountsMap[bookId];
    if (!disc) return;

    setCancellingId(disc.id);
    try {
      const res = await discountApi.cancelDiscount(disc.id);
      if (res.success) {
        showToast({ title: 'Đã hủy', message: 'Đã hủy áp dụng giảm giá cho ấn phẩm này.' }, 'info');
        setDiscountsMap((prev) => {
          const next = { ...prev };
          delete next[bookId];
          return next;
        });
        if (selectedBook?.id === bookId) {
          setSelectedBook(null);
        }
        realtimeSyncBus.publish('FLASH_SALE_UPDATED', { bookId });
      } else {
        showToast({ title: 'Lỗi', message: res.error?.message || 'Không thể hủy giảm giá' }, 'error');
      }
    } catch {
      showToast({ title: 'Lỗi', message: 'Lỗi kết nối máy chủ.' }, 'error');
    } finally {
      setCancellingId(null);
    }
  };

  const filteredBooks = useMemo(() => {
    return books.filter((b) => {
      const matchesSearch =
        !searchQuery.trim() ||
        matchesNormalizedSearch(searchQuery, b.title, b.id, (b as any).isbn);

      const hasDisc = Boolean(discountsMap[b.id]);
      let matchesTab = true;
      if (filterTab === 'DISCOUNTED') matchesTab = hasDisc;
      if (filterTab === 'NOT_DISCOUNTED') matchesTab = !hasDisc;

      const disc = discountsMap[b.id];
      const dateToCheck = disc?.startsAt || disc?.createdAt || (b as any).createdAt;
      const matchesDate = matchesDateFilter(dateToCheck, dateFilter);

      const bookFmt = String(b.format || 'BOTH').toUpperCase();
      const matchesFormat = formatFilter === 'ALL' || bookFmt === formatFilter;

      const discFmt = String(disc?.targetFormat || 'PAPER').toUpperCase();
      const matchesDiscountFormat =
        discountFormatFilter === 'ALL' || (hasDisc && discFmt === discountFormatFilter);

      return matchesSearch && matchesTab && matchesDate && matchesFormat && matchesDiscountFormat;
    });
  }, [books, discountsMap, searchQuery, filterTab, dateFilter, formatFilter, discountFormatFilter]);

  const toggleSelectAll = () => {
    if (selectedIds.length === filteredBooks.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(filteredBooks.map((b) => b.id));
    }
  };

  const toggleSelectRow = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleExecuteBulkAction = async (actionId: string) => {
    if (selectedIds.length === 0) return;
    if (actionId === 'APPLY_DISCOUNT') {
      const targetBooks = books.filter((b) => selectedIds.includes(b.id));
      const commonFormats = (['PAPER', 'DIGITAL', 'BOTH'] as DiscountTargetFormat[]).filter((fmt) =>
        targetBooks.length > 0 && targetBooks.every((b) => getSupportedDiscountFormats(b).includes(fmt))
      );
      setSelectedBook(null);
      setBulkDiscountOpen(true);
      setDiscountType('PERCENTAGE');
      setTargetFormat(commonFormats[0] || 'PAPER');
      setDiscountValue('10');
      const now = new Date();
      const nextWeek = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
      setStartsAt(toLocalDatetimeString(now));
      setExpiresAt(toLocalDatetimeString(nextWeek));
      return;
    }
    setBulkLoading(true);
    try {
      if (actionId === 'CANCEL_DISCOUNT') {
        let count = 0;
        for (const bookId of selectedIds) {
          const disc = discountsMap[bookId];
          if (disc) {
            await discountApi.cancelDiscount(disc.id);
            count++;
          }
        }
        setDiscountsMap((prev) => {
          const next = { ...prev };
          selectedIds.forEach((id) => delete next[id]);
          return next;
        });
        realtimeSyncBus.publish('FLASH_SALE_UPDATED', { bulk: true, bookIds: selectedIds });
        showToast({ title: 'Thành công', message: `Đã hủy giảm giá cho ${count} sách.` }, 'success');
        setSelectedIds([]);
      } else if (actionId === 'EXPORT_CSV') {
        const selectedBooks = books.filter((b) => selectedIds.includes(b.id));
        const headers = ['Mã Sách', 'Tên Sách', 'Tác Giả', 'Giá Gốc', 'Có Giảm Giá', 'Loại Giảm', 'Giá Trị Giảm', 'Bắt Đầu', 'Kết Thúc'];
        const rows = selectedBooks.map((b) => {
          const disc = discountsMap[b.id];
          const { basePrice } = resolveBookDisplayPrices(b, disc);
          return [
            b.id,
            `"${b.title.replace(/"/g, '""')}"`,
            `"${getAuthorName(b).replace(/"/g, '""')}"`,
            basePrice,
            disc ? 'CÓ' : 'KHÔNG',
            disc ? disc.type : '',
            disc ? disc.value : '',
            disc ? disc.startsAt : '',
            disc ? disc.expiresAt : '',
          ].join(',');
        });
        const csvContent = '\uFEFF' + [headers.join(','), ...rows].join('\n');
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `Danh_Sach_Giam_Gia_${new Date().toISOString().slice(0, 10)}.csv`;
        link.click();
        URL.revokeObjectURL(url);
        showToast({ title: 'Xuất file thành công', message: `Đã xuất ${selectedBooks.length} dòng.` }, 'success');
      }
    } catch (err: any) {
      showToast({ title: 'Lỗi', message: err.message || 'Thao tác thất bại' }, 'error');
    } finally {
      setBulkLoading(false);
    }
  };

  const totalPages = Math.ceil(filteredBooks.length / pageSize) || 1;
  const paginatedBooks = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredBooks.slice(start, start + pageSize);
  }, [filteredBooks, currentPage, pageSize]);

  const [expandedDiscountIds, setExpandedDiscountIds] = useState<Record<string, boolean>>({});

  const toggleExpand = (id: string) => {
    setExpandedDiscountIds((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  };

  const tabs = [
    { key: 'ALL', label: 'Tất cả', count: books.length },
    { key: 'DISCOUNTED', label: 'Đang giảm giá', count: Object.keys(discountsMap).length },
    { key: 'NOT_DISCOUNTED', label: 'Chưa giảm giá', count: Math.max(0, books.length - Object.keys(discountsMap).length) },
  ];


  const discountColumns: Column<BookItem>[] = useMemo(
    () => [
      {
        key: 'book',
        title: 'Sách & Tác Giả',
        width: 280,
        minWidth: 260,
        render: (_val, book) => {
          const author = getAuthorName(book);
          return (
            <div className="flex items-center gap-2.5 py-1">
              <div className="w-8 h-11 rounded bg-slate-100 overflow-hidden shrink-0 border border-slate-200 shadow-2xs">
                {book.coverUrl ? (
                  <img src={book.coverUrl} alt={book.title} className="w-full h-full object-cover" />
                ) : (
                  <span className="material-symbols-outlined text-slate-400 text-sm flex items-center justify-center h-full">auto_stories</span>
                )}
              </div>
              <div className="min-w-0">
                <span
                  title={book.title}
                  className="font-bold text-slate-900 block break-words line-clamp-2 leading-snug text-xs hover:text-[#00875A] transition-colors"
                >
                  {book.title}
                </span>
                <span className="text-[11px] text-slate-400 block mt-0.5 truncate" title={author}>
                  {author}
                </span>
              </div>
            </div>
          );
        },
      },
      {
        key: 'format',
        title: 'Định Dạng',
        width: 145,
        align: 'center',
        render: (_val, book) => {
          const fmt = String(book.format || 'BOTH').toUpperCase();
          if (fmt === 'DIGITAL') {
            return (
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[10.5px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 whitespace-nowrap">
                Ebook
              </span>
            );
          }
          if (fmt === 'PHYSICAL') {
            return (
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[10.5px] font-semibold bg-slate-100 text-slate-700 border border-slate-200 whitespace-nowrap">
                Sách giấy
              </span>
            );
          }
          return (
            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[10.5px] font-semibold bg-purple-50 text-purple-700 border border-purple-200 whitespace-nowrap">
              Giấy &amp; Ebook
            </span>
          );
        },
      },
      {
        key: 'pricing',
        title: 'Giá Bán & Giảm Giá',
        width: 190,
        render: (_val, book) => {
          const discount = discountsMap[book.id];
          const { hasDiscount, basePrice, discountedPrice } = resolveBookDisplayPrices(book, discount);

          return (
            <div className="py-1 text-xs">
              {hasDiscount ? (
                <div className="flex flex-col gap-0.5">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-bold text-[#00875A] font-mono">{formatVND(discountedPrice)}</span>
                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200">
                      {discount.type === 'PERCENTAGE' ? `-${discount.value}%` : `-${formatVND(discount.value)}`}
                    </span>
                    <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full border ${
                      discount.targetFormat === 'DIGITAL'
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                        : discount.targetFormat === 'BOTH'
                        ? 'bg-purple-50 text-purple-700 border-purple-200'
                        : 'bg-slate-100 text-slate-700 border-slate-200'
                    }`}>
                      {discount.targetFormat === 'DIGITAL' ? 'Ebook' : discount.targetFormat === 'BOTH' ? 'Combo' : 'Sách giấy'}
                    </span>
                  </div>
                  <span className="text-[11px] text-slate-400 line-through font-mono">
                    {formatVND(basePrice)}
                  </span>
                </div>
              ) : (
                <span className="font-bold text-slate-900 font-mono">{formatVND(basePrice)}</span>
              )}
            </div>
          );
        },
      },
      {
        key: 'duration',
        title: 'Thời Hạn Áp Dụng',
        width: 180,
        render: (_val, book) => {
          const discount = discountsMap[book.id];
          const hasDiscount = Boolean(discount);
          if (!hasDiscount) {
            return <span className="text-slate-400 text-xs italic">Chưa áp dụng</span>;
          }
          return (
            <div className="py-1 text-[11px] text-slate-600 font-mono flex flex-col gap-0.5">
              <span>Từ: {new Date(discount.startsAt).toLocaleDateString('vi-VN')}</span>
              <span>Đến: {new Date(discount.expiresAt).toLocaleDateString('vi-VN')}</span>
            </div>
          );
        },
      },
      {
        key: 'status',
        title: 'Trạng Thái',
        width: 130,
        align: 'center',
        render: (_val, book) => {
          const discount = discountsMap[book.id];
          const hasDiscount = Boolean(discount);
          const fs = getCachedFlashSale(book.id);
          const discTarget = String(discount?.targetFormat || 'PAPER').toUpperCase() === 'PAPER'
            ? 'PHYSICAL'
            : String(discount?.targetFormat || 'PAPER').toUpperCase();
          const fsTargetRaw = String(fs?.targetFormat || fs?.format || book.format || 'PHYSICAL').toUpperCase();
          const fsTarget = fsTargetRaw === 'PAPER' ? 'PHYSICAL' : fsTargetRaw;
          const hasOverlappingFlashSale = Boolean(fs?.salePrice && discTarget === fsTarget);
          if (hasDiscount && hasOverlappingFlashSale) {
            return <SellerStatusBadge variant="warning" text="Tạm ngưng (Đang Flash Sale)" />;
          }
          return hasDiscount ? (
            <SellerStatusBadge variant="success" dot text="Đang giảm giá" />
          ) : (
            <SellerStatusBadge variant="neutral" text="Chưa áp dụng" />
          );
        },
      },
      {
        key: 'actions',
        title: 'Thao Tác',
        width: 130,
        align: 'right',
        render: (_val, book) => {
          const discount = discountsMap[book.id];
          const hasDiscount = Boolean(discount);
          return (
            <div className="flex items-center justify-end gap-1">
              {hasDiscount ? (
                <>
                  <SellerActionButton
                    type="button"
                    variant="secondary"
                    size="sm"
                    icon="edit"
                    onClick={() => handleOpenForm(book)}
                  >
                    Sửa
                  </SellerActionButton>
                  <SellerActionButton
                    type="button"
                    variant="danger"
                    size="sm"
                    icon="delete"
                    loading={cancellingId === discount.id}
                    onClick={() => handleCancelDiscount(book.id)}
                  >
                    Hủy
                  </SellerActionButton>
                </>
              ) : (
                <SellerActionButton
                  type="button"
                  variant="primary"
                  size="sm"
                  icon="add_circle"
                  onClick={() => handleOpenForm(book)}
                >
                  Thiết Lập
                </SellerActionButton>
              )}
            </div>
          );
        },
      },
    ],
    [discountsMap, cancellingId, handleOpenForm, handleCancelDiscount]
  );

  const renderExpandedDiscountDetail = (book: BookItem) => {
    const discount = discountsMap[book.id];
    const { hasDiscount, basePrice, discountedPrice, savings } = resolveBookDisplayPrices(book, discount);

    return (
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 bg-white rounded-xl p-4 border border-emerald-200/70 shadow-xs">
        {/* Card 1: Thông tin giá & Mức chiết khấu */}
        <div className="space-y-2 text-xs">
          <div className="flex items-center gap-1.5 font-bold text-[#003B2B] pb-1.5 border-b border-slate-100">
            <span className="material-symbols-outlined text-[16px] text-[#00875A]">price_change</span>
            <span>Giá Bán &amp; Mức Giảm</span>
          </div>
          <div className="space-y-1.5 text-xs">
            <div className="flex justify-between">
              <span className="text-slate-500">Giá gốc niêm yết:</span>
              <span className="font-bold text-slate-800">{formatVND(basePrice)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Giá sau giảm:</span>
              <span className="font-bold text-[#00875A]">{formatVND(discountedPrice)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Tiết kiệm cho khách:</span>
              <span className="font-bold text-rose-600">
                {hasDiscount ? formatVND(basePrice - discountedPrice) : '0đ'}
              </span>
            </div>
          </div>
        </div>

        {/* Card 2: Thời hạn chương trình */}
        <div className="space-y-2 text-xs">
          <div className="flex items-center gap-1.5 font-bold text-[#003B2B] pb-1.5 border-b border-slate-100">
            <span className="material-symbols-outlined text-[16px] text-amber-600">date_range</span>
            <span>Thời Gian Khuyến Mãi</span>
          </div>
          <div className="space-y-1.5 text-xs">
            <div className="flex justify-between">
              <span className="text-slate-500">Bắt đầu từ:</span>
              <span className="font-semibold text-slate-800">
                {hasDiscount ? new Date(discount.startsAt).toLocaleString('vi-VN') : 'Chưa thiết lập'}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Hết hạn vào:</span>
              <span className="font-semibold text-slate-800">
                {hasDiscount ? new Date(discount.expiresAt).toLocaleString('vi-VN') : 'Chưa thiết lập'}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Hình thức giảm:</span>
              <span className="font-medium text-slate-700">
                {hasDiscount ? (discount.type === 'PERCENTAGE' ? 'Theo tỷ lệ %' : 'Trừ tiền mặt trực tiếp') : '—'}
              </span>
            </div>
          </div>
        </div>

        {/* Card 3: Thao tác nhanh */}
        <div className="space-y-2 flex flex-col justify-between text-xs">
          <div>
            <div className="flex items-center gap-1.5 font-bold text-[#003B2B] pb-1.5 border-b border-slate-100">
              <span className="material-symbols-outlined text-[16px] text-emerald-600">sell</span>
              <span>Hành Động Khuyến Mãi</span>
            </div>
            <p className="text-[11px] text-slate-500 mt-2">
              {hasDiscount
                ? 'Ấn phẩm đang được giảm giá. Bạn có thể điều chỉnh mức giảm hoặc hủy ngay.'
                : 'Cài đặt giảm giá tức thì để tăng tỷ lệ chốt đơn cho ấn phẩm này.'}
            </p>
          </div>
          <div className="pt-2">
            <button
              type="button"
              onClick={() => handleOpenForm(book)}
              className="w-full py-2 px-3 bg-[#00875A] hover:bg-[#003B2B] text-white rounded-xl font-semibold text-xs transition-colors flex items-center justify-center gap-1 cursor-pointer shadow-xs"
            >
              <span className="material-symbols-outlined text-[15px]">edit_note</span>
              <span>{hasDiscount ? 'Chỉnh Sửa Giảm Giá' : 'Thiết Lập Giảm Giá Ngay'}</span>
            </button>
          </div>
        </div>
      </div>
    );
  };

    return (
    <div className="flex flex-col gap-6 w-full max-w-[1600px] mx-auto font-sans animate-in fade-in duration-200">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-3 border-b border-slate-200">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold font-editorial text-slate-900 tracking-tight flex items-center gap-2.5">
            <span className="w-2.5 h-6 bg-[#00875A] rounded-full inline-block"></span>
            <span>Giảm Giá Sách Tự Do</span>
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Chủ động cài đặt mức giảm giá theo % hoặc tiền mặt cho từng ấn phẩm của gian hàng
          </p>
        </div>

        <button
          type="button"
          onClick={loadData}
          disabled={loading}
          className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-medium text-xs transition-all shadow-2xs flex items-center gap-1.5 cursor-pointer self-start sm:self-auto active:scale-[0.98]"
        >
          <span className={`material-symbols-outlined text-[16px] text-slate-500 ${loading ? 'animate-spin text-[#00875A]' : ''}`}>
            refresh
          </span>
          <span>Làm mới dữ liệu</span>
        </button>
      </div>

      {/* In-Page Collapsible Discount Configuration Form (NO POPUP) */}
      {(selectedBook || bulkDiscountOpen) && (
        <div className="p-5 rounded-2xl bg-white border-2 border-rose-200 shadow-sm space-y-4 animate-in fade-in slide-in-from-top-3 duration-200">
          <div className="flex items-center justify-between border-b border-rose-100 pb-3">
            <div className="flex items-center gap-2 text-rose-700">
              <span className="material-symbols-outlined text-lg">sell</span>
              <h3 className="font-bold text-sm text-slate-900">
                {bulkDiscountOpen
                  ? `Thiết Lập Giảm Giá Đồng Loạt · ${selectedIds.length} ấn phẩm đã chọn`
                  : `Thiết Lập Giảm Giá · ${selectedBook?.title}`}
              </h3>
            </div>
            <button
              type="button"
              onClick={() => {
                setSelectedBook(null);
                setBulkDiscountOpen(false);
              }}
              className="w-7 h-7 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
            >
              <span className="material-symbols-outlined text-base">close</span>
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4 text-xs">
            {/* Selected Book Info */}
            {selectedBook && (
              <div className="flex items-center gap-3 p-3 rounded-xl bg-slate-50 border border-slate-100">
                <div className="w-10 h-14 rounded-md overflow-hidden bg-slate-200 border border-slate-200 shrink-0 flex items-center justify-center">
                  {selectedBook.coverUrl ? (
                    <img src={selectedBook.coverUrl} alt={selectedBook.title} className="w-full h-full object-cover" />
                  ) : (
                    <span className="material-symbols-outlined text-slate-400 text-sm">auto_stories</span>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="font-bold text-xs text-slate-900 truncate">{selectedBook.title}</p>
                  <p className="text-[11px] text-slate-500 mt-0.5">Tác giả: {getAuthorName(selectedBook)}</p>
                  <p className="text-xs font-bold text-slate-800 mt-0.5">
                    Giá niêm yết ({targetFormat === 'DIGITAL' ? 'Ebook' : targetFormat === 'BOTH' ? 'Combo' : 'Sách giấy'}):{' '}
                    {formatVND(getBasePriceByFormat(selectedBook, targetFormat))}
                  </p>
                </div>
              </div>
            )}

            {/* Target Format Selector (like Flash Sale) */}
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                Loại sách áp dụng <span className="text-rose-500">*</span>
              </label>
              <div className="grid grid-cols-3 gap-2 max-w-lg">
                {[
                  { value: 'PAPER' as const, label: 'Sách giấy' },
                  { value: 'DIGITAL' as const, label: 'Ebook' },
                  { value: 'BOTH' as const, label: 'Combo Giấy + Ebook' },
                ].map((opt) => {
                  const isAllowed = supportedFormats.includes(opt.value);
                  const isSelected = isAllowed && targetFormat === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={!isAllowed}
                      title={!isAllowed ? 'Ấn phẩm không có định dạng này' : undefined}
                      onClick={() => isAllowed && setTargetFormat(opt.value)}
                      className={`py-2 px-3 rounded-xl border text-xs font-bold transition-all ${
                        !isAllowed
                          ? 'opacity-40 cursor-not-allowed border-slate-200 bg-slate-100 text-slate-400'
                          : isSelected
                          ? 'border-[#003B2B] bg-emerald-50 text-[#003B2B] cursor-pointer'
                          : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 cursor-pointer'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Horizontal Responsive Form Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-12 gap-3.5 items-end">
              {/* Discount Type */}
              <div className="xl:col-span-4">
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Hình thức giảm giá <span className="text-rose-500">*</span>
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setDiscountType('PERCENTAGE')}
                    className={`h-9 px-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                      discountType === 'PERCENTAGE'
                        ? 'border-rose-500 bg-rose-50 text-rose-700 font-bold'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <span className="material-symbols-outlined !text-[15px]" style={{ fontSize: '15px' }}>percent</span>
                    Phần trăm (%)
                  </button>

                  <button
                    type="button"
                    onClick={() => setDiscountType('FIXED_AMOUNT')}
                    className={`h-9 px-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                      discountType === 'FIXED_AMOUNT'
                        ? 'border-rose-500 bg-rose-50 text-rose-700 font-bold'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <span className="material-symbols-outlined !text-[15px]" style={{ fontSize: '15px' }}>attach_money</span>
                    Giá tiền (VNĐ)
                  </button>
                </div>
              </div>

              {/* Discount Value */}
              <div className="xl:col-span-3">
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  {discountType === 'PERCENTAGE' ? 'Số Phần Trăm Giảm (%)' : 'Số Tiền Muốn Giảm (VNĐ)'}{' '}
                  <span className="text-rose-500">*</span>
                </label>
                <div className="relative">
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder={discountType === 'PERCENTAGE' ? 'VD: 5, 10, 20...' : 'VD: 10000...'}
                    value={discountValue}
                    onChange={handleValueChange}
                    className="w-full h-9 px-3 text-xs rounded-xl bg-white border border-slate-200 text-slate-900 font-semibold focus:outline-none focus:border-rose-500"
                  />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">
                    {discountType === 'PERCENTAGE' ? '%' : 'đ'}
                  </span>
                </div>
              </div>

              {/* Start Datetime */}
              <div className="xl:col-span-2">
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Bắt đầu <span className="text-rose-500">*</span>
                </label>
                <input
                  type="datetime-local"
                  value={startsAt}
                  onChange={(e) => setStartsAt(e.target.value)}
                  className="w-full h-9 px-2.5 text-xs rounded-xl bg-white border border-slate-200 text-slate-900 focus:outline-none focus:border-rose-500"
                />
              </div>

              {/* End Datetime */}
              <div className="xl:col-span-3">
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Kết thúc <span className="text-rose-500">*</span>
                </label>
                <input
                  type="datetime-local"
                  value={expiresAt}
                  onChange={(e) => setExpiresAt(e.target.value)}
                  className="w-full h-9 px-2.5 text-xs rounded-xl bg-white border border-slate-200 text-slate-900 focus:outline-none focus:border-rose-500"
                />
              </div>
            </div>

            {/* Live Preview Box */}
            {!bulkDiscountOpen && discountValue && Number(discountValue) > 0 && (
              <div className="px-4 py-2.5 rounded-xl bg-rose-50/50 border border-rose-200 text-xs flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-2">
                  <span className="text-slate-500">Mức giảm:</span>
                  <span className="font-bold text-rose-600">-{formatVND(preview.discountAmt)}</span>
                </div>
                <div className="flex items-center gap-2 font-bold">
                  <span className="text-slate-800">Giá bán sau khi giảm:</span>
                  <span className="text-slate-900 text-sm font-extrabold">{formatVND(preview.salePrice)}</span>
                </div>
              </div>
            )}

            {!validation.isValid && validation.message && (
              <div className="flex items-center gap-2 p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-700 text-xs max-w-xl">
                <span className="material-symbols-outlined text-sm shrink-0">warning</span>
                <span>{validation.message}</span>
              </div>
            )}

            <div className="pt-2 border-t border-slate-100 flex items-center justify-end gap-2.5">
              <SellerActionButton
                type="button"
                variant="neutral"
                size="sm"
                onClick={() => {
                  setSelectedBook(null);
                  setBulkDiscountOpen(false);
                }}
              >
                Hủy
              </SellerActionButton>
              <SellerActionButton
                type="submit"
                variant="danger"
                size="sm"
                loading={submitting}
                disabled={!validation.isValid}
                icon="check_circle"
              >
                Áp Dụng Giảm Giá
              </SellerActionButton>
            </div>
          </form>
        </div>
      )}

      {/* Filter Bar with Tabs, Format Filter, Search, Split Date Filter, and Integrated Bulk Actions */}
      <DataTableFilterBar
        searchPlaceholder="Tìm theo tên sách hoặc mã ID..."
        searchQuery={searchQuery}
        onSearchChange={(v: string) => {
          setSearchQuery(v);
          setCurrentPage(1);
        }}
        className="bg-white dark:bg-neutral-900 p-3.5 rounded-2xl border border-slate-200/80 dark:border-neutral-800 shadow-2xs"
        tabs={tabs}
        activeTab={filterTab}
        onTabChange={(k: string) => {
          setFilterTab(k as any);
          setCurrentPage(1);
        }}
        dateFilter={dateFilter}
        onDateFilterChange={(v: DateFilterValue) => {
          setDateFilter(v);
          setCurrentPage(1);
        }}
        leftCustomActions={
          <div className="flex items-center gap-2 shrink-0">
            <select
              value={formatFilter}
              onChange={(e: any) => {
                setFormatFilter(e.target.value);
                setCurrentPage(1);
              }}
              className="px-3 py-2 rounded-xl bg-gray-50 border border-gray-200 text-xs font-semibold text-gray-700 focus:outline-none focus:border-[#00875A] cursor-pointer shrink-0"
            >
              <option value="ALL">Mọi Định Dạng</option>
              <option value="PHYSICAL">Sách Giấy</option>
              <option value="DIGITAL">Ebook Số</option>
              <option value="BOTH">Combo Hybrid</option>
            </select>
            <select
              value={discountFormatFilter}
              onChange={(e: any) => {
                setDiscountFormatFilter(e.target.value);
                setCurrentPage(1);
              }}
              className="px-3 py-2 rounded-xl bg-gray-50 border border-gray-200 text-xs font-semibold text-gray-700 focus:outline-none focus:border-[#00875A] cursor-pointer shrink-0"
            >
              <option value="ALL">Giảm theo: Tất cả</option>
              <option value="PAPER">Giảm Sách giấy</option>
              <option value="DIGITAL">Giảm Ebook</option>
              <option value="BOTH">Giảm Combo</option>
            </select>
          </div>
        }
        bulkActionGroups={discountBulkActionGroups}
        selectedCount={selectedIds.length}
        totalCount={filteredBooks.length}
        onExecuteBulkAction={handleExecuteBulkAction}
        onClearSelection={() => setSelectedIds([])}
        bulkLoading={bulkLoading}
        itemName="đầu sách"
      />

      {/* Discounts Grouped Data Table */}
      <GroupedDataTable<BookItem>
        columns={discountColumns}
        data={paginatedBooks}
        keyField="id"
        loading={loading}
        selectable={true}
        selectedRowKeys={selectedIds}
        onSelectionChange={(keys) => setSelectedIds(keys as string[])}
        expandable={true}
        expandedRowRender={renderExpandedDiscountDetail}
        emptyTitle="Không tìm thấy sách nào phù hợp"
        emptyMessage={
          searchQuery
            ? `Không tìm thấy sách khớp với từ khóa "${searchQuery}"`
            : 'Hiện tại gian hàng chưa có ấn phẩm nào trong danh sách này.'
        }
        emptyIcon="sell"
        pagination={{
          currentPage,
          totalPages,
          totalItems: filteredBooks.length,
          pageSize: 10,
          onPageChange: setCurrentPage,
          itemLabel: 'đầu sách',
        }}
        className="w-full"
      />
    </div>
  );
}

export default SellerDiscountsView;
