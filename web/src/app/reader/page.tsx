'use client';

import React, { useEffect, useMemo, useState, Suspense } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { useAuth } from '@/ui/context/AuthContext';
import { useReader } from '@/ui/context/ReaderContext';
import { catalogApi, type BookData } from '@/ui/api/catalogApi';
import { adminDrmApi } from '@/ui/api/adminDrmApi';
import { realtimeSyncBus } from '@/ui/services/realtimeSyncBus';
import PdfReaderHeader from '@/ui/components/reader/PdfReaderHeader';
import PdfReaderFooter from '@/ui/components/reader/PdfReaderFooter';
import PdfThumbnailList from '@/ui/components/reader/PdfThumbnailList';
import PdfCanvasViewer from '@/ui/components/reader/PdfCanvasViewer';
import PdfHighlightToolbar from '@/ui/components/reader/PdfHighlightToolbar';
import ReaderSettingsPanel from '@/ui/components/reader/ReaderSettingsPanel';
import DRMGuard from '@/ui/components/reader/DRMGuard';
import { useFlashSaleRealtimeSync } from '@/ui/hooks/useFlashSaleRealtimeSync';

function ReaderContent() {
  const params = useParams();
  const searchParams = useSearchParams();
  const paramBookId = typeof params?.id === 'string' ? params.id : Array.isArray(params?.id) ? params.id[0] : '';
  const queryBookId = searchParams.get('book');
  const targetBookId = paramBookId || queryBookId || 'con-duong-phia-truoc';

  const {
    activeBookId,
    setActiveBookId,
    currentPage,
    setCurrentPage,
    setTotalPages,
    totalPages,
    isHighlighterActive,
  } = useReader();

  const { user } = useAuth();

  const [realBook, setRealBook] = useState<BookData | null>(null);
  const [isBookResolved, setIsBookResolved] = useState<boolean>(false);
  const [accessStatus, setAccessStatus] = useState<'LOADING' | 'ALLOWED' | 'REVOKED' | 'UNAUTHORIZED'>('ALLOWED');
  const [accessMessage, setAccessMessage] = useState<string>('');
  const [drmFingerprint, setDrmFingerprint] = useState<string>('');

  const fallbackMockBook = useMemo(() => {
    return { title: 'Tác phẩm', author: 'Tác giả', pages: 100 };
  }, []);

  // 1. Tải thông tin sách thật từ CSDL Commerce Service
  useEffect(() => {
    let isMounted = true;
    setIsBookResolved(false);

    async function loadBookData() {
      try {
        let res = await catalogApi.getBookById(targetBookId);
        if (!res.data && res.error) {
          // Thử tìm theo slug nếu targetBookId là slug
          res = await catalogApi.getBookBySlug(targetBookId);
        }

        if (isMounted && res.data) {
          setRealBook(res.data);
          if ((res.data as any).drmLocked) {
            setAccessStatus('REVOKED');
            setAccessMessage(
              (res.data as any).drmLockReason ||
                'Ebook này hiện đang bị khóa quyền đọc bởi Quản trị viên.'
            );
          }
        }
      } catch (err) {
        console.warn('Không thể nạp sách thật từ CSDL:', err);
      } finally {
        if (isMounted) {
          setIsBookResolved(true);
        }
      }
    }

    loadBookData();
    return () => {
      isMounted = false;
    };
  }, [targetBookId]);

  // Thông tin tổng hợp của cuốn sách (ưu tiên sách thật từ DB)
  const currentTitle = realBook?.title || fallbackMockBook.title;
  const currentAuthor = realBook?.author?.name || fallbackMockBook.author || 'Tác giả HUKI';
  const effectiveBookId = realBook?.id || targetBookId;

  // Giữ kết nối WebSocket /notifications ngay trong Reader để nhận lệnh khóa Ebook tức thì
  useFlashSaleRealtimeSync({
    enabled: Boolean(isBookResolved && effectiveBookId),
    bookIds: effectiveBookId ? [effectiveBookId] : [],
    onUpdate: () => {},
  });
  const hasKnownPdfSource = Boolean(
    realBook?.hasPdf === true ||
      realBook?.hasSourceFile === true ||
      realBook?.hasPreviewFile === true ||
      realBook?.digitalDetails?.hasSourceFile ||
      realBook?.digitalDetails?.hasPreviewFile,
  );
  const bookExplicitlyMissingPdf =
    isBookResolved &&
    realBook !== null &&
    realBook.hasPdf === false &&
    !hasKnownPdfSource;
  const currentPdfUrl = !isBookResolved
    ? undefined
    : bookExplicitlyMissingPdf
      ? ''
      : `/api/v1/books/${encodeURIComponent(effectiveBookId)}/pdf`;

  // 2. Kích hoạt phiên đọc DRM, Heartbeat 30s & Cưỡng Chế Thu Hồi Bản Quyền Thời Gian Thực
  useEffect(() => {
    if (!isBookResolved) return;
    setActiveBookId(effectiveBookId);
    setTotalPages(fallbackMockBook.pages || 166);

    // Tạo deviceId ngẫu nhiên bền vững trong localStorage
    let deviceId = '';
    if (typeof window !== 'undefined') {
      deviceId = localStorage.getItem('huki_drm_device_id') || '';
      if (!deviceId) {
        deviceId = 'dev_' + Math.random().toString(36).substring(2, 10);
        localStorage.setItem('huki_drm_device_id', deviceId);
      }
    }

    let isTerminated = false;

    // Gửi tín hiệu kích hoạt phiên đọc tới DRM Vault
    const sendJoinSession = async () => {
      try {
        const effectiveUserId = user?.id || 'guest_reader';
        const res = await adminDrmApi.startSession(effectiveBookId, {
          userId: effectiveUserId,
          deviceId: deviceId || 'web_browser_01',
          deviceName: typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac') ? 'MacBook Pro Reader' : 'Windows PC Reader',
        });

        const payload = (res.data as any)?.data ?? res.data;
        if (payload?.isRevoked) {
          isTerminated = true;
          setAccessStatus('REVOKED');
          setAccessMessage(payload.message || 'Quyền đọc tác phẩm đã bị thu hồi bởi Ban Quản Trị.');
          return;
        }

        if (payload && !payload.success && payload.code === 'DRM_DEVICE_LIMIT_EXCEEDED') {
          isTerminated = true;
          setAccessStatus('UNAUTHORIZED');
          setAccessMessage(payload.message || 'Tài khoản đã đạt giới hạn tối đa 5 thiết bị đọc sách DRM. Vui lòng thu hồi bớt thiết bị cũ trong Cài đặt tài khoản > Thiết bị.');
          return;
        }

        if (payload?.keyFingerprint) {
          setDrmFingerprint(payload.keyFingerprint);
        }

        // Báo cho Admin DRM Vault qua bus realtime
        realtimeSyncBus.publish('DRM_READER_JOINED', {
          bookId: effectiveBookId,
          title: currentTitle,
          deviceId,
        });
      } catch (err) {
        console.warn('DRM session start failed:', err);
      }
    };

    sendJoinSession();

    // Heartbeat định kỳ mỗi 3 giây + khi focus tab để đá người đọc tức thì trên mọi trình duyệt
    const checkHeartbeat = async () => {
      if (isTerminated) return;
      try {
        const effectiveUserId = user?.id || 'guest_reader';
        const res = await adminDrmApi.startSession(effectiveBookId, {
          userId: effectiveUserId,
          deviceId: deviceId || 'web_browser_01',
        });
        const payload = (res.data as any)?.data ?? res.data;

        if (payload?.isRevoked) {
          isTerminated = true;
          clearInterval(heartbeatTimer);
          setAccessStatus('REVOKED');
          setAccessMessage(payload.message || 'Ebook này đã bị khóa quyền đọc bởi Quản trị viên.');
          return;
        }

        if (payload && !payload.success && payload.code === 'DRM_DEVICE_LIMIT_EXCEEDED') {
          isTerminated = true;
          clearInterval(heartbeatTimer);
          setAccessStatus('UNAUTHORIZED');
          setAccessMessage(payload.message || 'Tài khoản đã đạt giới hạn tối đa 5 thiết bị đọc sách DRM. Vui lòng thu hồi bớt thiết bị cũ trong Cài đặt tài khoản > Thiết bị.');
          return;
        }

        // Dự phòng: kiểm tra trực tiếp trạng thái drmLocked trên đầu sách nếu startSession trả null
        if (!payload) {
          const bRes = await catalogApi.getBookById(effectiveBookId).catch(() => null);
          if ((bRes?.data as any)?.drmLocked) {
            isTerminated = true;
            clearInterval(heartbeatTimer);
            setAccessStatus('REVOKED');
            setAccessMessage(
              (bRes?.data as any)?.drmLockReason ||
                'Ebook này đã bị khóa quyền đọc bởi Quản trị viên.'
            );
            return;
          }
        }
      } catch (e) {
        console.warn('DRM heartbeat error:', e);
      }
    };

    const heartbeatTimer = setInterval(checkHeartbeat, 3000);
    window.addEventListener('focus', checkHeartbeat);

    // Lắng nghe lệnh Thu Hồi Bản Quyền từ xa (Instant Kill-Switch) từ Admin DRM Vault
    const unsubscribeBus = realtimeSyncBus.subscribe((msg) => {
      if (msg.type === 'DRM_LICENSE_REVOKED') {
        const payload = msg.payload as any;
        const matchesBook = !payload?.bookId || payload.bookId === effectiveBookId;
        const matchesLicense = payload?.licenseId === effectiveBookId;
        if (matchesBook || matchesLicense || payload?.all) {
          isTerminated = true;
          clearInterval(heartbeatTimer);
          setAccessStatus('REVOKED');
          setAccessMessage(
            payload?.reason || 'Quyền đọc tác phẩm này đã bị thu hồi tức thì bởi Ban Quản Trị do phát hiện vi phạm bản quyền hoặc đọc lậu (POL-04).'
          );
        }
      } else if (msg.type === 'DRM_LICENSE_RESTORED') {
        const payload = msg.payload as any;
        if (!payload?.bookId || payload.bookId === effectiveBookId) {
          isTerminated = false;
          setAccessStatus('ALLOWED');
          setAccessMessage('');
        }
      }
    });

    // Xử lý khi người dùng đóng tab hoặc chuyển trang (pagehide / beforeunload)
    const handleLeave = () => {
      realtimeSyncBus.publish('DRM_READER_LEFT', {
        bookId: effectiveBookId,
        deviceId,
      });

      const leaveUrl = `/api/v1/admin/drm/licenses/${encodeURIComponent(effectiveBookId)}/session-leave`;
      const leavePayload = JSON.stringify({
        userId: user?.id || 'guest_reader',
        deviceId: deviceId || 'web_browser_01',
      });
      if (typeof navigator !== 'undefined' && navigator.sendBeacon) {
        try {
          const blob = new Blob([leavePayload], { type: 'application/json' });
          navigator.sendBeacon(leaveUrl, blob);
        } catch {
          fetch(leaveUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: leavePayload,
            keepalive: true,
          }).catch(() => { });
        }
      } else {
        fetch(leaveUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: leavePayload,
          keepalive: true,
        }).catch(() => { });
      }
    };

    window.addEventListener('beforeunload', handleLeave);
    window.addEventListener('pagehide', handleLeave);

    // Giải phóng phiên đọc khi component unmount
    return () => {
      clearInterval(heartbeatTimer);
      unsubscribeBus();
      window.removeEventListener('focus', checkHeartbeat);
      window.removeEventListener('beforeunload', handleLeave);
      window.removeEventListener('pagehide', handleLeave);
      handleLeave();
    };
  }, [isBookResolved, effectiveBookId, currentTitle, setActiveBookId, setTotalPages, fallbackMockBook.pages, user?.id]);

  // 3. Tiến độ đọc sách & khôi phục trang
  useEffect(() => {
    // Check if query or storage indicates revoked state
    const isRevoked = searchParams.get('revoked') === 'true';
    if (isRevoked) {
      setAccessStatus('REVOKED');
      setAccessMessage('Quyền truy cập sách này đã bị thu hồi do đơn hàng đã được hoàn tiền.');
      return;
    }

    const queryPage = searchParams.get('page');
    if (queryPage) {
      const p = parseInt(queryPage, 10);
      if (!isNaN(p) && p >= 1 && p <= (fallbackMockBook.pages || 166)) {
        setCurrentPage(p);
        return;
      }
    }

    try {
      const savedProgress = localStorage.getItem(`huki_progress_${effectiveBookId}`);
      if (savedProgress) {
        const parsed = JSON.parse(savedProgress);
        if (parsed.page && parsed.page >= 1 && parsed.page <= (fallbackMockBook.pages || 166)) {
          setCurrentPage(parsed.page);
        }
      }
    } catch (e) {
      console.warn('Lỗi đọc tiến độ:', e);
    }
  }, [effectiveBookId, searchParams, setCurrentPage, fallbackMockBook.pages]);

  // Handle Access Revoked state (Task 50 / POL-04 EC-002)
  if (accessStatus === 'REVOKED') {
    return (
      <div className="h-screen w-screen flex flex-col items-center justify-center bg-[#121212] text-white p-6 text-center">
        <div className="max-w-md w-full bg-[#1e1e1e] border border-red-500/30 rounded-3xl p-8 shadow-2xl space-y-5">
          <div className="w-16 h-16 rounded-2xl bg-red-500/15 text-red-400 flex items-center justify-center mx-auto">
            <span className="material-symbols-outlined text-4xl">block</span>
          </div>
          <h2 className="font-editorial text-2xl font-bold text-white">Ebook Đã Bị Khóa Quyền Đọc</h2>
          <p className="text-sm text-gray-400 leading-relaxed">
            {accessMessage || 'Bản quyền số của tài khoản cho cuốn sách này đã bị thu hồi do đơn hàng đã hoàn tiền hoặc hết hạn quyền truy cập.'}
          </p>
          <div className="pt-2 flex flex-col sm:flex-row gap-3 justify-center">
            <Link
              href="/library"
              className="px-5 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold transition-all flex items-center justify-center gap-1.5"
            >
              <span className="material-symbols-outlined text-sm">auto_stories</span>
              Về Tủ Sách
            </Link>
            <Link
              href="/books"
              className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition-all flex items-center justify-center gap-1.5 shadow-md"
            >
              <span className="material-symbols-outlined text-sm">shopping_bag</span>
              Khám Phá Sách Khác
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // Handle DRM 5-Device Limit Exceeded (BUG-034 / POL-04)
  if (accessStatus === 'UNAUTHORIZED') {
    return (
      <div className="h-screen w-screen flex flex-col items-center justify-center bg-[#121212] text-white p-6 text-center">
        <div className="max-w-md w-full bg-[#1e1e1e] border border-amber-500/30 rounded-3xl p-8 shadow-2xl space-y-5">
          <div className="w-16 h-16 rounded-2xl bg-amber-500/15 text-amber-400 flex items-center justify-center mx-auto">
            <span className="material-symbols-outlined text-4xl">devices</span>
          </div>
          <h2 className="font-editorial text-2xl font-bold text-white">Giới Hạn 5 Thiết Bị Đọc Sách DRM</h2>
          <p className="text-sm text-gray-300 leading-relaxed">
            {accessMessage || 'Tài khoản của bạn đã đạt giới hạn tối đa 5 thiết bị đọc sách DRM bản quyền. Vui lòng vào Cài đặt tài khoản > Thiết bị để thu hồi các thiết bị cũ trước khi tiếp tục.'}
          </p>
          <div className="pt-2 flex flex-col sm:flex-row gap-3 justify-center">
            <Link
              href="/library/devices"
              className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition-all flex items-center justify-center gap-1.5 shadow-md"
            >
              <span className="material-symbols-outlined text-sm">phonelink_setup</span>
              Quản Lý Thiết Bị DRM
            </Link>
            <Link
              href="/library"
              className="px-5 py-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold transition-all flex items-center justify-center gap-1.5"
            >
              <span className="material-symbols-outlined text-sm">auto_stories</span>
              Về Tủ Sách
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <DRMGuard bookTitle={currentTitle}>
      <div className="h-screen w-screen flex flex-col overflow-hidden bg-[#121212] select-none text-white">
        {/* Top Header Navigation */}
        <PdfReaderHeader
          bookTitle={currentTitle}
          bookAuthor={currentAuthor}
          bookId={effectiveBookId}
          pdfUrl={currentPdfUrl}
        />

        {/* Main Reading Viewport & Drawer */}
        <div className="flex-1 flex overflow-hidden relative">
          {/* Left Drawer: 166 Trang thu nhỏ */}
          <PdfThumbnailList
            totalPages={totalPages || fallbackMockBook.pages || 1}
            bookId={effectiveBookId}
          />

          {/* Floating Highlighter Toolbar */}
          {isHighlighterActive && (
            <div className="absolute top-3 right-6 z-40 animate-fade-in">
              <PdfHighlightToolbar
                bookId={effectiveBookId}
                pageNum={currentPage}
              />
            </div>
          )}

          {/* Center PDF Canvas Viewport */}
          <main className="flex-1 flex flex-col min-w-0 overflow-hidden relative bg-[#121212]">
            {!isBookResolved ? (
              <div className="flex-1 flex flex-col items-center justify-center gap-3 text-gray-300">
                <span className="material-symbols-outlined text-4xl text-[#00875A] animate-spin">progress_activity</span>
                <p className="text-xs font-medium">Đang chuẩn bị bản đọc số...</p>
              </div>
            ) : (
              <PdfCanvasViewer
                pdfUrl={currentPdfUrl}
                bookTitle={currentTitle}
                bookId={effectiveBookId}
              />
            )}
          </main>
        </div>

        {/* Bottom Status & Shortcut Bar */}
        <PdfReaderFooter />

        {/* Typography & Appearance Settings Drawer */}
        <ReaderSettingsPanel />
      </div>
    </DRMGuard>
  );
}

export default function ReaderPage() {
  return (
    <Suspense fallback={<div className="h-screen w-screen flex items-center justify-center bg-[#121212] text-white">Đang tải trình đọc sách...</div>}>
      <ReaderContent />
    </Suspense>
  );
}
