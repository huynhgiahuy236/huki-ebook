import React, { useEffect, useRef, useState, useCallback } from 'react';
import Link from 'next/link';
import { useReader } from '../../context/ReaderContext';
import { loadPdfDocument } from '../../utils/pdfLoader';
import { tokenStorage } from '../../api/tokenStorage';
import WatermarkOverlay from './WatermarkOverlay';

export interface PdfCanvasViewerProps {
  pdfUrl?: string;
  bookTitle?: string;
  bookId?: string;
}

export default function PdfCanvasViewer({
  pdfUrl,
  bookTitle = 'Con Đường Phía Trước',
  bookId = 'con-duong-phia-truoc'
}: PdfCanvasViewerProps) {
  const {
    currentPage,
    setCurrentPage,
    setTotalPages,
    zoom,
    viewMode,
    isHighlighterActive,
    highlighterColor,
    highlighterSize,
    highlighterMode,
    highlighterShape,
    highlights,
    addHighlightStroke,
    removeHighlightStroke
  } = useReader();

  const [pdfDoc, setPdfDoc] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorIsRetryable, setErrorIsRetryable] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);

  const canvasRef1 = useRef<HTMLCanvasElement>(null);
  const canvasRef2 = useRef<HTMLCanvasElement>(null);
  const overlayRef1 = useRef<HTMLCanvasElement>(null);
  const overlayRef2 = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // Drawing state
  const [isDrawing, setIsDrawing] = useState(false);
  const [startPoint, setStartPoint] = useState<{ x: number; y: number } | null>(null);
  const [currentStroke, setCurrentStroke] = useState<Array<{ x: number; y: number }>>([]);

  // 1. Tải tài liệu PDF
  useEffect(() => {
    let isMounted = true;
    setLoading(true);
    setError(null);
    setErrorIsRetryable(false);

    if (pdfUrl === undefined) {
      return;
    }

    if (!pdfUrl) {
      setError('Tác phẩm này hiện chưa có bản đọc số điện tử.');
      setLoading(false);
      return;
    }

    let cancelled = false;
    loadPdfDocument(pdfUrl)
      .then((doc) => {
        if (!isMounted || cancelled) return;
        setPdfDoc(doc);
        setTotalPages(doc.numPages);
        setLoading(false);
      })
      .catch(async (err) => {
        if (!isMounted || cancelled) return;
        console.error('Lỗi khi tải PDF:', err);
        let msg = 'Tác phẩm này hiện chưa có bản đọc số điện tử.';
        let retryable = false;
        try {
          const accessToken = tokenStorage.getAccessToken();
          const checkRes = await fetch(pdfUrl, {
            method: 'GET',
            credentials: 'include',
            headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined,
          });
          let errJson: any = null;
          try {
            errJson = await checkRes.clone().json();
          } catch {
            // non-json error response
          }
          if (checkRes.status === 401 || checkRes.status === 403) {
            retryable = false;
            msg =
              errJson?.message ||
              (checkRes.status === 401
                ? 'Vui lòng đăng nhập để đọc tác phẩm bản quyền này.'
                : 'Bạn chưa sở hữu bản quyền đọc Ebook này.');
          } else if (checkRes.status >= 500) {
            retryable = true;
            msg =
              errJson?.message ||
              'Không thể kết nối kho lưu trữ Ebook. Vui lòng thử lại sau giây lát.';
          } else if (checkRes.status !== 404 && !checkRes.ok) {
            retryable = true;
            msg =
              errJson?.message ||
              'Không thể truy cập tệp PDF của tác phẩm này. Vui lòng thử lại.';
          } else if (errJson?.message) {
            msg = errJson.message;
          }
        } catch {
          retryable = true;
        }
        if (isMounted && !cancelled) {
          setError(msg);
          setErrorIsRetryable(retryable);
          setLoading(false);
        }
      });

    return () => {
      isMounted = false;
      cancelled = true;
    };
  }, [pdfUrl, setTotalPages, retryNonce]);

  // Vẽ lại các nét highlight của trang lên overlay canvas
  const redrawHighlights = useCallback((pageNum: number, overlayCanvas: HTMLCanvasElement | null, dpr: number) => {
    if (!overlayCanvas) return;
    const ctx = overlayCanvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const pageStrokes = (highlights[bookId] && highlights[bookId][pageNum]) || [];
    if (pageStrokes.length === 0) return;

    ctx.save();

    pageStrokes.forEach((stroke: any) => {
      if (stroke.type === 'rect') {
        // Vẽ khối highlight chữ nhật thẳng tắp
        ctx.fillStyle = stroke.color || '#fef08a';
        ctx.globalAlpha = 0.38;
        ctx.fillRect(stroke.x, stroke.y, stroke.width, stroke.height);
      } else if (stroke.points && stroke.points.length > 0) {
        // Vẽ nét tự do
        ctx.strokeStyle = stroke.color || '#fef08a';
        ctx.fillStyle = stroke.color || '#fef08a';
        ctx.lineWidth = stroke.size || 20;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.globalAlpha = 0.4;

        ctx.beginPath();
        const first = stroke.points[0];
        ctx.moveTo(first.x, first.y);

        if (stroke.points.length === 1) {
          ctx.arc(first.x, first.y, (stroke.size || 20) / 2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          for (let i = 1; i < stroke.points.length; i++) {
            ctx.lineTo(stroke.points[i].x, stroke.points[i].y);
          }
          ctx.stroke();
        }
      }
    });

    ctx.restore();
  }, [highlights, bookId]);

  // 2. Render trang PDF lên Canvas
  const renderPage = useCallback(async (pageNum: number, canvas: HTMLCanvasElement | null, overlayCanvas: HTMLCanvasElement | null) => {
    if (!pdfDoc || !canvas || pageNum < 1 || pageNum > pdfDoc.numPages) return;

    try {
      const page = await pdfDoc.getPage(pageNum);
      const containerWidth = containerRef.current?.clientWidth || window.innerWidth;
      const dpr = window.devicePixelRatio || 1.5;

      const unscaledViewport = page.getViewport({ scale: 1 });
      const targetWidth = viewMode === 'spread' ? Math.min((containerWidth - 64) / 2, 680) : Math.min(containerWidth - 48, 800);
      const baseScale = targetWidth / unscaledViewport.width;
      const finalScale = baseScale * (zoom / 100);

      const viewport = page.getViewport({ scale: finalScale });

      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = `${Math.floor(viewport.width)}px`;
      canvas.style.height = `${Math.floor(viewport.height)}px`;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, viewport.width, viewport.height);

      const renderContext = {
        canvasContext: ctx,
        viewport: viewport
      };

      await page.render(renderContext).promise;

      if (overlayCanvas) {
        overlayCanvas.width = canvas.width;
        overlayCanvas.height = canvas.height;
        overlayCanvas.style.width = canvas.style.width;
        overlayCanvas.style.height = canvas.style.height;
        redrawHighlights(pageNum, overlayCanvas, dpr);
      }
    } catch (err) {
      console.warn(`Render page ${pageNum} error:`, err);
    }
  }, [pdfDoc, zoom, viewMode, redrawHighlights]);

  // Render khi đổi trang hoặc zoom
  useEffect(() => {
    if (pdfDoc && canvasRef1.current) {
      renderPage(currentPage, canvasRef1.current, overlayRef1.current);
    }
    if (pdfDoc && viewMode === 'spread' && canvasRef2.current && currentPage < pdfDoc.numPages) {
      renderPage(currentPage + 1, canvasRef2.current, overlayRef2.current);
    }
  }, [pdfDoc, currentPage, zoom, viewMode, renderPage]);

  // Vẽ lại highlights khi có thay
  useEffect(() => {
    if (overlayRef1.current) {
      const dpr = window.devicePixelRatio || 1.5;
      redrawHighlights(currentPage, overlayRef1.current, dpr);
    }
    if (viewMode === 'spread' && overlayRef2.current && currentPage < (pdfDoc?.numPages || 166)) {
      const dpr = window.devicePixelRatio || 1.5;
      redrawHighlights(currentPage + 1, overlayRef2.current, dpr);
    }
  }, [highlights, currentPage, viewMode, pdfDoc, redrawHighlights]);

  // 3. Xử lý vẽ Highlight (Hình chữ nhật kéo thả hoặc vẽ tự do)
  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>, pageNum: number, overlayCanvas: HTMLCanvasElement | null) => {
    if (!isHighlighterActive || !overlayCanvas) return;
    const rect = overlayCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    if (highlighterMode === 'eraser') {
      const pageStrokes = (highlights[bookId] && highlights[bookId][pageNum]) || [];
      const hitStroke = pageStrokes.find((s: any) => {
        if (s.type === 'rect') {
          return x >= s.x - 4 && x <= s.x + s.width + 4 && y >= s.y - 4 && y <= s.y + s.height + 4;
        }
        return s.points?.some((p: any) => Math.hypot(p.x - x, p.y - y) <= (s.size || 20) + 10);
      });
      if (hitStroke) {
        removeHighlightStroke(bookId, pageNum, hitStroke.id);
      }
      return;
    }

    setIsDrawing(true);
    setStartPoint({ x, y });

    if (highlighterShape === 'freehand') {
      setCurrentStroke([{ x, y }]);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>, pageNum: number, overlayCanvas: HTMLCanvasElement | null) => {
    if (!isDrawing || !isHighlighterActive || highlighterMode !== 'draw' || !overlayCanvas || !startPoint) return;
    const rect = overlayCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const dpr = window.devicePixelRatio || 1.5;

    if (highlighterShape === 'rect') {
      // Vẽ preview hình chữ nhật kéo thả chuẩn chỉ
      redrawHighlights(pageNum, overlayCanvas, dpr);
      const ctx = overlayCanvas.getContext('2d');
      if (!ctx) return;
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const rx = Math.min(startPoint.x, x);
      const ry = Math.min(startPoint.y, y);
      const rw = Math.abs(x - startPoint.x);
      const rh = Math.abs(y - startPoint.y);

      // Nền highlight bán trong suốt
      ctx.fillStyle = highlighterColor;
      ctx.globalAlpha = 0.38;
      ctx.fillRect(rx, ry, rw, rh);

      // Viền nét đứt chỉ dẫn khi đang kéo
      ctx.strokeStyle = highlighterColor;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.globalAlpha = 0.9;
      ctx.strokeRect(rx, ry, rw, rh);

      ctx.restore();
    } else {
      // Vẽ tự do
      const newPoint = { x, y };
      setCurrentStroke(prev => [...prev, newPoint]);

      const ctx = overlayCanvas.getContext('2d');
      if (!ctx) return;
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.strokeStyle = highlighterColor;
      ctx.lineWidth = highlighterSize;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.globalAlpha = 0.4;

      if (currentStroke.length > 0) {
        const lastPoint = currentStroke[currentStroke.length - 1];
        ctx.beginPath();
        ctx.moveTo(lastPoint.x, lastPoint.y);
        ctx.lineTo(x, y);
        ctx.stroke();
      }
      ctx.restore();
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>, pageNum: number, overlayCanvas: HTMLCanvasElement | null) => {
    if (!isDrawing || !startPoint) {
      setIsDrawing(false);
      setStartPoint(null);
      setCurrentStroke([]);
      return;
    }

    if (highlighterShape === 'rect' && overlayCanvas) {
      const rect = overlayCanvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;

      const rx = Math.min(startPoint.x, x);
      const ry = Math.min(startPoint.y, y);
      const rw = Math.abs(x - startPoint.x);
      const rh = Math.abs(y - startPoint.y);

      // Lưu nếu khung có kích thước tối thiểu
      if (rw > 5 && rh > 4) {
        const strokeData = {
          id: `rect_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
          type: 'rect',
          color: highlighterColor,
          x: rx,
          y: ry,
          width: rw,
          height: rh
        };
        addHighlightStroke(bookId, pageNum, strokeData);
      }
    } else if (highlighterShape === 'freehand' && currentStroke.length > 0) {
      const strokeData = {
        id: `strk_${Date.now()}_${Math.random().toString(36).substr(2, 4)}`,
        type: 'freehand',
        color: highlighterColor,
        size: highlighterSize,
        points: currentStroke
      };
      addHighlightStroke(bookId, pageNum, strokeData);
    }

    setIsDrawing(false);
    setStartPoint(null);
    setCurrentStroke([]);

    const dpr = window.devicePixelRatio || 1.5;
    if (overlayCanvas) {
      redrawHighlights(pageNum, overlayCanvas, dpr);
    }
  };

  // 4. Phím tắt bàn phím & Chống sao chép
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        if (currentPage > 1) {
          setCurrentPage(viewMode === 'spread' ? Math.max(1, currentPage - 2) : currentPage - 1);
        }
      } else if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') {
        e.preventDefault();
        const total = pdfDoc?.numPages || 166;
        if (currentPage < total) {
          setCurrentPage(viewMode === 'spread' ? Math.min(total, currentPage + 2) : currentPage + 1);
        }
      } else if ((e.ctrlKey || e.metaKey) && (e.key === 'c' || e.key === 'u' || e.key === 's' || e.key === 'p')) {
        e.preventDefault();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [currentPage, pdfDoc, viewMode, setCurrentPage]);

  const touchStartRef = useRef<{ x: number; y: number; time: number } | null>(null);

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (isHighlighterActive || e.touches.length !== 1) return;
    const touch = e.touches[0];
    touchStartRef.current = { x: touch.clientX, y: touch.clientY, time: Date.now() };
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start || isHighlighterActive || e.changedTouches.length !== 1) return;

    const touch = e.changedTouches[0];
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    const dt = Date.now() - start.time;
    const step = viewMode === 'spread' ? 2 : 1;
    const total = pdfDoc?.numPages || 1;

    // Swipe left/right to turn page on mobile
    if (dt < 700 && Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.35) {
      if (dx < 0 && currentPage < total) {
        setCurrentPage(Math.min(total, currentPage + step));
      } else if (dx > 0 && currentPage > 1) {
        setCurrentPage(Math.max(1, currentPage - step));
      }
      return;
    }

    // Tap left/right 15% edge on mobile to turn page
    if (typeof window !== 'undefined' && window.innerWidth < 768 && dt < 260 && Math.abs(dx) < 10 && Math.abs(dy) < 10) {
      const ratioX = touch.clientX / window.innerWidth;
      if (ratioX >= 0.85 && currentPage < total) {
        setCurrentPage(Math.min(total, currentPage + step));
      } else if (ratioX <= 0.15 && currentPage > 1) {
        setCurrentPage(Math.max(1, currentPage - step));
      }
    }
  };

  return (
    <div
      ref={containerRef}
      onContextMenu={(e) => e.preventDefault()}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      className="flex-1 overflow-y-auto overflow-x-auto p-3 sm:p-8 flex flex-col items-center select-none relative bg-[#121212] custom-scrollbar"
      style={{ userSelect: 'none', WebkitUserSelect: 'none', touchAction: 'pan-y pinch-zoom' }}
    >
      {/* Loading state */}
      {loading && (
        <div className="flex flex-col items-center justify-center my-auto py-24 text-zinc-300 gap-3">
          <span className="w-10 h-10 border-4 border-[#006953] border-t-transparent rounded-full animate-spin" />
          <p className="font-semibold text-sm">Đang nạp tệp sách điện tử...</p>
        </div>
      )}

      {/* Error state */}
      {error && (
        <div className="my-auto p-8 bg-[#1a1a1e] border border-white/10 rounded-3xl text-white max-w-md text-center shadow-2xl flex flex-col items-center animate-fade-in">
          <div className="w-14 h-14 rounded-2xl bg-amber-500/15 text-amber-400 flex items-center justify-center mb-3">
            <span className="material-symbols-outlined text-3xl">menu_book</span>
          </div>
          <p className="font-editorial text-xl font-bold mb-1.5">
            {errorIsRetryable ? 'Không Thể Tải Tệp Ebook' : 'Chưa Có Bản Đọc Số'}
          </p>
          <p className="text-xs text-zinc-400 mb-6 leading-relaxed">
            {error || 'Tác phẩm này hiện chưa có bản đọc số điện tử. Bạn có thể đón đọc các ấn bản khác tại gian hàng.'}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            {errorIsRetryable && (
              <button
                type="button"
                onClick={() => setRetryNonce((n) => n + 1)}
                className="px-4 py-2.5 bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold rounded-xl transition-colors flex items-center gap-1.5 shadow-md cursor-pointer"
              >
                <span className="material-symbols-outlined text-[16px]">refresh</span>Thử tải lại PDF
              </button>
            )}
            <Link
              href="/library"
              className="px-4 py-2.5 bg-[#006953] hover:bg-[#00523c] text-white text-xs font-semibold rounded-xl transition-colors flex items-center gap-1.5 shadow-md"
            >
              <span className="material-symbols-outlined text-[16px]">auto_stories</span>Về Tủ Sách
            </Link>
            <Link
              href="/books"
              className="px-4 py-2.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium rounded-xl transition-colors flex items-center gap-1.5"
            >
              <span className="material-symbols-outlined text-[16px]">storefront</span>Cửa Hàng Sách
            </Link>
          </div>
        </div>
      )}

      {/* Main PDF Page Display with Shadow & Clean Margins */}
      {!loading && !error && (
        <div className="flex items-start justify-center gap-6 max-w-full my-2">
          {/* Page 1 Canvas Container */}
          <div className="relative shadow-2xl rounded-sm overflow-hidden bg-white shrink-0">
            <canvas ref={canvasRef1} className="block shadow-md max-w-full" />

            {/* Highlighter Overlay Canvas */}
            <canvas
              ref={overlayRef1}
              onPointerDown={(e) => handlePointerDown(e, currentPage, overlayRef1.current)}
              onPointerMove={(e) => handlePointerMove(e, currentPage, overlayRef1.current)}
              onPointerUp={(e) => handlePointerUp(e, currentPage, overlayRef1.current)}
              onPointerLeave={(e) => handlePointerUp(e, currentPage, overlayRef1.current)}
              className={`absolute inset-0 z-20 ${isHighlighterActive
                  ? highlighterMode === 'eraser'
                    ? 'cursor-pointer'
                    : 'cursor-crosshair'
                  : 'pointer-events-none'
                }`}
            />

            {/* Forensic Watermark DRM Layer (Task 55 / POL-04 DRM-002) */}
            <WatermarkOverlay
              pageNum={currentPage}
              bookTitle={bookTitle}
              bookId={bookId}
            />
          </div>

          {/* Page 2 Canvas Container (Spread Mode) */}
          {viewMode === 'spread' && currentPage < (pdfDoc?.numPages || 166) && (
            <div className="relative shadow-2xl rounded-sm overflow-hidden bg-white shrink-0 hidden md:block">
              <canvas ref={canvasRef2} className="block shadow-md max-w-full" />

              {/* Highlighter Overlay Canvas */}
              <canvas
                ref={overlayRef2}
                onPointerDown={(e) => handlePointerDown(e, currentPage + 1, overlayRef2.current)}
                onPointerMove={(e) => handlePointerMove(e, currentPage + 1, overlayRef2.current)}
                onPointerUp={(e) => handlePointerUp(e, currentPage + 1, overlayRef2.current)}
                onPointerLeave={(e) => handlePointerUp(e, currentPage + 1, overlayRef2.current)}
                className={`absolute inset-0 z-20 ${isHighlighterActive
                    ? highlighterMode === 'eraser'
                      ? 'cursor-pointer'
                      : 'cursor-crosshair'
                    : 'pointer-events-none'
                  }`}
              />

              {/* Forensic Watermark DRM Layer (Task 55 / POL-04 DRM-002) */}
              <WatermarkOverlay
                pageNum={currentPage + 1}
                bookTitle={bookTitle}
                bookId={bookId}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
