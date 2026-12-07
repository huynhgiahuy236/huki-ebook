import React from 'react';
import { useReader } from '../../context/ReaderContext';

export default function PdfReaderFooter() {
  const { currentPage, totalPages, viewMode, setCurrentPage } = useReader();

  const percentage = Math.max(1, Math.round((currentPage / (totalPages || 166)) * 100));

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

  return (
    <footer className="h-11 bg-[#18181b] border-t border-[#27272a] px-3 sm:px-4 md:px-6 flex items-center justify-between text-xs text-zinc-400 shrink-0 select-none z-40">
      {/* Left: Branding & Tag */}
      <div className="flex items-center gap-2">
        <div className="w-4 h-4 rounded-full bg-theme-secondary text-white flex items-center justify-center font-bold text-[9px]">
          H
        </div>
        <span className="hidden sm:inline font-medium text-zinc-300 text-xs">
          Trình đọc PDF Online HUKI Ebook
        </span>
      </div>

      {/* Center: Mobile Prev/Next Navigation + Desktop Real-time Page Counter */}
      <div className="flex items-center gap-2 sm:gap-3">
        <button
          type="button"
          onClick={handlePrevPage}
          disabled={currentPage <= 1}
          className="sm:hidden p-1.5 rounded-lg bg-zinc-800/80 text-zinc-200 disabled:opacity-30 cursor-pointer"
          aria-label="Trang trước"
        >
          <span className="material-symbols-outlined text-lg">chevron_left</span>
        </button>

        <div className="font-semibold text-zinc-200 text-xs sm:text-sm font-mono whitespace-nowrap">
          Trang <span className="text-emerald-400 font-bold">{currentPage}</span>/{totalPages}
          <span className="hidden sm:inline"> — <span className="text-zinc-100 font-bold">{percentage}%</span></span>
        </div>

        <button
          type="button"
          onClick={handleNextPage}
          disabled={currentPage >= totalPages}
          className="sm:hidden p-1.5 rounded-lg bg-zinc-800/80 text-zinc-200 disabled:opacity-30 cursor-pointer"
          aria-label="Trang tiếp"
        >
          <span className="material-symbols-outlined text-lg">chevron_right</span>
        </button>
      </div>

      {/* Right: Keyboard Shortcuts Hint (Desktop) / Swipe Hint (Mobile) */}
      <div className="sm:hidden text-[10px] text-zinc-500 whitespace-nowrap">
        Vuốt để lật
      </div>
      <div className="hidden md:flex items-center gap-1.5 text-xs text-zinc-400">
        <span>Phím <kbd className="px-1 py-0.5 rounded bg-zinc-800 text-zinc-300 font-mono">←</kbd> <kbd className="px-1 py-0.5 rounded bg-zinc-800 text-zinc-300 font-mono">→</kbd> để chuyển trang, <kbd className="px-1 py-0.5 rounded bg-zinc-800 text-zinc-300 font-mono">+/-</kbd> để phóng to</span>
      </div>
    </footer>
  );
}
