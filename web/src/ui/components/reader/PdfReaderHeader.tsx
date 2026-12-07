'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useReader } from '../../context/ReaderContext';
import { aiAudioService } from '@/ui/services/aiAudioService';
import AiVoiceNarratorBar from './AiVoiceNarratorBar';

export interface PdfReaderHeaderProps {
  bookTitle?: string;
  bookAuthor?: string;
  bookId?: string;
  pdfUrl?: string;
}

export default function PdfReaderHeader({
  bookTitle = 'Đang đọc sách',
  bookAuthor = '',
  bookId = 'con-duong-phia-truoc',
  pdfUrl = ''
}: PdfReaderHeaderProps) {
  const {
    currentPage,
    setCurrentPage,
    totalPages,
    zoom,
    setZoom,
    changeZoom,
    viewMode,
    setViewMode,
    showToc,
    setShowToc,
    isSavedProgress,
    isHighlighterActive,
    setIsHighlighterActive,
    highlighterColor,
    isCurrentPageBookmarked,
    toggleBookmark,
    theme,
    setTheme,
    isSettingsOpen,
    setIsSettingsOpen
  } = useReader();

  const router = useRouter();
  const searchParams = useSearchParams();
  const autoPlayParam = searchParams.get('autoplay') === 'true';

  const [inputPage, setInputPage] = useState(String(currentPage));
  const [showThemeMenu, setShowThemeMenu] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isAiAudioActive, setIsAiAudioActive] = useState<boolean>(false);
  const [checkingAiAudio, setCheckingAiAudio] = useState<boolean>(true);
  const [isAiVoiceOpen, setIsAiVoiceOpen] = useState<boolean>(false);
  const [showInactiveModal, setShowInactiveModal] = useState<boolean>(false);

  useEffect(() => {
    if (!bookId) {
      setCheckingAiAudio(false);
      return;
    }
    setCheckingAiAudio(true);
    aiAudioService.isBookAiAudioActive(bookId)
      .then((active) => {
        setIsAiAudioActive(active);
        setCheckingAiAudio(false);
        if (active && autoPlayParam) {
          setIsAiVoiceOpen(true);
        }
      })
      .catch((err) => {
        console.warn('Lỗi kiểm tra AI Audio subscription:', err);
        setIsAiAudioActive(false);
        setCheckingAiAudio(false);
      });
  }, [bookId, autoPlayParam]);

  useEffect(() => {
    setInputPage(String(currentPage));
  }, [currentPage]);

  const handlePageSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const pageNum = parseInt(inputPage, 10);
    if (!isNaN(pageNum) && pageNum >= 1 && pageNum <= totalPages) {
      setCurrentPage(pageNum);
    } else {
      setInputPage(String(currentPage));
    }
  };

  const handlePrevPage = () => {
    if (currentPage > 1) {
      setCurrentPage(viewMode === 'spread' ? Math.max(1, currentPage - 2) : currentPage - 1);
    }
  };

  const handleNextPage = () => {
    if (currentPage < totalPages) {
      setCurrentPage(viewMode === 'spread' ? Math.min(totalPages, currentPage + 2) : currentPage + 1);
    }
  };

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(err => console.warn(err));
      setIsFullscreen(true);
    } else {
      if (document.exitFullscreen) {
        document.exitFullscreen();
        setIsFullscreen(false);
      }
    }
  };

  return (
    <header className="h-14 bg-[#18181b] border-b border-[#27272a] px-2.5 sm:px-4 md:px-6 flex items-center justify-between gap-2 z-40 shrink-0 text-white select-none">
      {/* Left Section: Back, TOC Drawer Toggle, Book Title & Author */}
      <div className="flex items-center gap-2 sm:gap-3 min-w-0">
        <button
          type="button"
          onClick={() => {
            if (typeof window !== 'undefined' && window.history.length > 1) {
              router.back();
            } else {
              router.push(bookId ? `/book/${bookId}` : '/library');
            }
          }}
          className="p-2 rounded-lg text-zinc-300 hover:text-white hover:bg-white/10 transition-colors flex items-center justify-center cursor-pointer shrink-0"
          title="Quay lại"
        >
          <span className="material-symbols-outlined text-xl">arrow_back</span>
        </button>

        <div className="h-4 w-px bg-zinc-700/80 shrink-0" />

        <button
          onClick={() => setShowToc(!showToc)}
          className={`p-2 rounded-lg transition-all flex items-center justify-center cursor-pointer shrink-0 ${
            showToc ? 'bg-[#006953] text-white shadow-sm' : 'text-zinc-300 hover:text-white hover:bg-white/10'
          }`}
          title="Bật/Tắt Mục lục & Trang thu nhỏ"
          aria-label="Mở mục lục"
        >
          <span className="material-symbols-outlined text-xl">menu</span>
        </button>

        <div className="h-4 w-px bg-zinc-700 hidden sm:block shrink-0" />

        <div className="min-w-0 max-w-[130px] sm:max-w-xs md:max-w-md truncate">
          <h1 className="font-bold text-xs sm:text-sm text-white truncate leading-tight">
            {bookTitle}
          </h1>
          <p className="text-[11px] text-zinc-400 truncate">
            {bookAuthor}
          </p>
        </div>
      </div>

      {/* Center Section: Navigation < [ 3 ] / 166 > (Desktop/Tablet; Mobile uses bottom bar + swipe) */}
      <div className="hidden sm:flex items-center gap-1 sm:gap-3 shrink-0">
        {/* Prev Page */}
        <button
          onClick={handlePrevPage}
          disabled={currentPage <= 1}
          className="p-1 sm:p-1.5 rounded-lg text-zinc-300 hover:text-white hover:bg-white/10 disabled:opacity-20 disabled:hover:bg-transparent transition-colors flex items-center justify-center cursor-pointer disabled:cursor-not-allowed"
          title="Trang trước (←)"
        >
          <span className="material-symbols-outlined text-lg sm:text-xl">chevron_left</span>
        </button>

        {/* Page Input Form */}
        <form onSubmit={handlePageSubmit} className="flex items-center gap-1 sm:gap-1.5 text-xs sm:text-sm">
          <input
            type="text"
            value={inputPage}
            onChange={(e) => setInputPage(e.target.value)}
            onBlur={handlePageSubmit}
            className="w-9 sm:w-12 h-7 sm:h-8 text-center rounded-lg bg-[#27272a] border border-zinc-600 text-white font-mono font-bold focus:outline-none focus:border-[#006953] focus:ring-1 focus:ring-[#006953] transition-all"
            title="Nhập số trang và nhấn Enter"
          />
          <span className="text-zinc-400 text-[11px] sm:text-xs font-medium whitespace-nowrap">/ {totalPages}</span>
        </form>

        {/* Next Page */}
        <button
          onClick={handleNextPage}
          disabled={currentPage >= totalPages}
          className="p-1 sm:p-1.5 rounded-lg text-zinc-300 hover:text-white hover:bg-white/10 disabled:opacity-20 disabled:hover:bg-transparent transition-colors flex items-center justify-center cursor-pointer disabled:cursor-not-allowed"
          title="Trang tiếp (→)"
        >
          <span className="material-symbols-outlined text-lg sm:text-xl">chevron_right</span>
        </button>

        {/* Saved Progress Badge */}
        {isSavedProgress && (
          <div className="hidden lg:flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#006953]/20 text-[#34d399] border border-[#006953]/40 text-[11px] font-semibold">
            <span className="material-symbols-outlined text-sm text-[#34d399]">check</span>
            <span>Đã lưu tiến độ</span>
          </div>
        )}
      </div>

      {/* Right Section: Highlighter, Zoom, View Modes, Theme, Fullscreen */}
      <div className="flex items-center gap-1.5 sm:gap-2">
        {/* Highlighter Tool Button */}
        <button
          onClick={() => setIsHighlighterActive(!isHighlighterActive)}
          className={`relative p-2 rounded-lg transition-all flex items-center justify-center cursor-pointer ${
            isHighlighterActive
              ? 'bg-[#ea580c] text-white shadow-md'
              : 'text-zinc-300 hover:text-white hover:bg-white/10'
          }`}
          title="Bút dạ quang highlight"
        >
          <span className="material-symbols-outlined text-xl">edit</span>
          <span
            className="w-2 h-2 rounded-full absolute bottom-1 right-1 border border-black"
            style={{ backgroundColor: highlighterColor }}
          />
        </button>

        {/* Zoom Controls */}
        <div className="hidden sm:flex items-center bg-[#27272a] rounded-lg p-0.5 border border-zinc-700">
          <button
            onClick={() => changeZoom(-10)}
            disabled={zoom <= 50}
            className="p-1 rounded text-zinc-300 hover:text-white hover:bg-white/10 disabled:opacity-20 transition-colors cursor-pointer"
            title="Thu nhỏ (-)"
          >
            <span className="material-symbols-outlined text-base">remove</span>
          </button>

          <button
            onClick={() => setZoom(100)}
            className="px-2 py-0.5 text-xs font-mono font-bold text-zinc-200 hover:text-white hover:bg-white/10 rounded transition-colors cursor-pointer"
            title="Đặt lại 100%"
          >
            {zoom}%
          </button>

          <button
            onClick={() => changeZoom(10)}
            disabled={zoom >= 250}
            className="p-1 rounded text-zinc-300 hover:text-white hover:bg-white/10 disabled:opacity-20 transition-colors cursor-pointer"
            title="Phóng to (+)"
          >
            <span className="material-symbols-outlined text-base">add</span>
          </button>
        </div>

        {/* Single vs Dual Spread Page Mode */}
        <button
          onClick={() => setViewMode(viewMode === 'single' ? 'spread' : 'single')}
          className={`hidden md:flex p-2 rounded-lg text-zinc-300 hover:text-white hover:bg-white/10 transition-colors items-center justify-center cursor-pointer ${
            viewMode === 'spread' ? 'text-[#fea619]' : ''
          }`}
          title={viewMode === 'single' ? 'Chuyển sang 2 trang song song' : 'Chuyển sang 1 trang đơn'}
        >
          <span className="material-symbols-outlined text-xl">
            {viewMode === 'single' ? 'auto_stories' : 'menu_book'}
          </span>
        </button>

        {/* AI Audio Narrator Button - Hidden */}

        {/* Bookmark Toggle */}
        <button
          onClick={() => toggleBookmark(bookId, currentPage)}
          className={`p-2 rounded-lg text-zinc-300 hover:text-white hover:bg-white/10 transition-colors flex items-center justify-center cursor-pointer ${
            isCurrentPageBookmarked ? 'text-[#fea619]' : ''
          }`}
          title={isCurrentPageBookmarked ? 'Đã lưu dấu trang này' : 'Đánh dấu trang'}
        >
          <span className="material-symbols-outlined text-xl">
            {isCurrentPageBookmarked ? 'bookmark' : 'bookmark_border'}
          </span>
        </button>

        {/* Theme Selector (tạm ẩn theo yêu cầu UI)
        <div className="relative">
          <button
            onClick={() => setShowThemeMenu(!showThemeMenu)}
            className="p-2 rounded-lg text-zinc-300 hover:text-white hover:bg-white/10 transition-colors flex items-center justify-center cursor-pointer"
            title="Màu nền đọc sách"
          >
            <span className="material-symbols-outlined text-xl">visibility</span>
          </button>

          {showThemeMenu && (
            <div className="absolute right-0 mt-2 w-48 bg-[#1f2227] text-white rounded-xl shadow-2xl border border-zinc-700 p-2 z-50 text-xs space-y-1">
              <span className="block px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                Chế độ đọc
              </span>
              <button
                onClick={() => { setTheme('dark'); setShowThemeMenu(false); }}
                className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-lg transition-all cursor-pointer ${
                  theme === 'dark' ? 'bg-[#006953] text-white font-bold' : 'hover:bg-zinc-800'
                }`}
              >
                <span className="w-3 h-3 rounded-full bg-[#121212] border border-zinc-500" />
                <span>Nền Tối (Mặc định)</span>
              </button>
              <button
                onClick={() => { setTheme('sepia'); setShowThemeMenu(false); }}
                className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-lg transition-all cursor-pointer ${
                  theme === 'sepia' ? 'bg-[#006953] text-white font-bold' : 'hover:bg-zinc-800'
                }`}
              >
                <span className="w-3 h-3 rounded-full bg-[#f4ecd8] border border-[#e2d6be]" />
                <span>Nền Sepia</span>
              </button>
              <button
                onClick={() => { setTheme('warm'); setShowThemeMenu(false); }}
                className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-lg transition-all cursor-pointer ${
                  theme === 'warm' ? 'bg-[#006953] text-white font-bold' : 'hover:bg-zinc-800'
                }`}
              >
                <span className="w-3 h-3 rounded-full bg-[#f8f6f1] border border-zinc-400" />
                <span>Nền Ấm (Warm)</span>
              </button>
            </div>
          )}
        </div>
        */}

        {/* Typography & Appearance Settings (Task 52 - tạm ẩn theo yêu cầu UI)
        <button
          onClick={() => setIsSettingsOpen(!isSettingsOpen)}
          className={`p-2 rounded-lg transition-colors flex items-center justify-center cursor-pointer ${
            isSettingsOpen ? 'bg-emerald-600 text-white shadow-sm' : 'text-zinc-300 hover:text-white hover:bg-white/10'
          }`}
          title="Tùy chỉnh phông chữ & hiển thị"
        >
          <span className="material-symbols-outlined text-xl">format_size</span>
        </button>
        */}

        {/* Fullscreen Button */}
        <button
          onClick={toggleFullscreen}
          className="p-2 rounded-lg text-zinc-300 hover:text-white hover:bg-white/10 transition-colors hidden sm:flex items-center justify-center cursor-pointer"
          title={isFullscreen ? 'Thoát toàn màn hình' : 'Toàn màn hình'}
        >
          <span className="material-symbols-outlined text-xl">
            {isFullscreen ? 'fullscreen_exit' : 'fullscreen'}
          </span>
        </button>
      </div>


    </header>
  );
}
