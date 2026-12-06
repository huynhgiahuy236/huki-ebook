'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { ESCROW_CONFIG } from '@/ui/constants/escrowConfig';

export interface EscrowCountdownProps {
  orderId?: string;
  subOrderId?: string;
  storeName?: string;
  amount?: number;
  initialSeconds?: number;
  startTime?: string | number | Date;
  isFrozen?: boolean;
  isEbook?: boolean;
  hideConfirmButton?: boolean;
  onReleaseEscrow?: (params: { subOrderId?: string; orderId?: string; auto: boolean }) => void;
  onDispute?: (params: { subOrderId?: string; orderId?: string }) => void;
  className?: string;
}

/**
 * HUKI EBOOK - Escrow Countdown Timer Component (2-Minute Dispute Window)
 * Handles live countdown synchronized with persistent timestamps, escrow freeze upon dispute, and instant settlement release.
 */
export default function EscrowCountdown({
  orderId,
  subOrderId,
  storeName = 'Gian Hàng',
  amount = 0,
  initialSeconds = ESCROW_CONFIG.HOLD_DURATION_SECONDS,
  startTime,
  isFrozen = false,
  isEbook = false,
  hideConfirmButton = false,
  onReleaseEscrow,
  onDispute,
  className = '',
}: EscrowCountdownProps) {
  const router = useRouter();

  const calculateRemainingSeconds = useCallback(() => {
    const totalDuration = initialSeconds || ESCROW_CONFIG.HOLD_DURATION_SECONDS;

    let startTimestamp: number | null = null;
    if (startTime) {
      const parsed = new Date(startTime).getTime();
      if (!isNaN(parsed) && parsed > 0) {
        startTimestamp = parsed;
      }
    }

    // Fallback based on localStorage only when server timestamp is unavailable
    const storageKey = `huki_escrow_timer_${orderId || ''}_${subOrderId || ''}`;
    if (!startTimestamp && typeof window !== 'undefined' && (orderId || subOrderId)) {
      const stored = localStorage.getItem(storageKey);
      if (stored) {
        const parsed = Number(stored);
        if (!isNaN(parsed) && parsed > 0) {
          startTimestamp = parsed;
        }
      } else {
        startTimestamp = Date.now();
        localStorage.setItem(storageKey, String(startTimestamp));
      }
    }

    if (!startTimestamp) {
      return totalDuration;
    }

    const elapsed = Math.floor((Date.now() - startTimestamp) / 1000);
    return Math.max(0, totalDuration - elapsed);
  }, [startTime, initialSeconds, orderId, subOrderId]);

  const [secondsLeft, setSecondsLeft] = useState<number>(initialSeconds || ESCROW_CONFIG.HOLD_DURATION_SECONDS);
  const [isCompleted, setIsCompleted] = useState(false);
  const [frozen, setFrozen] = useState(isFrozen);
  const hasTriggeredReleaseRef = useRef(false);
  const timerRef = useRef<NodeJS.Timeout | null>(null);

  // Initialize remaining seconds on client mount
  useEffect(() => {
    const initial = calculateRemainingSeconds();
    setSecondsLeft(initial);
    setIsCompleted(initial <= 0);
  }, [calculateRemainingSeconds]);

  useEffect(() => {
    setFrozen(isFrozen);
  }, [isFrozen]);

  useEffect(() => {
    if (frozen || isCompleted) {
      if (timerRef.current) clearInterval(timerRef.current);
      return;
    }

    const syncRemaining = () => {
      const next = calculateRemainingSeconds();
      setSecondsLeft(next);
      if (next <= 0) {
        if (timerRef.current) clearInterval(timerRef.current);
      }
    };

    syncRemaining();
    timerRef.current = setInterval(syncRemaining, 1000);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', syncRemaining);
    }

    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', syncRemaining);
      }
    };
  }, [frozen, isCompleted, calculateRemainingSeconds]);

  // When countdown finishes, automatically release escrow funds to seller (Zero-F5 Shopee flow)
  useEffect(() => {
    if (secondsLeft <= 0 && !isCompleted && !frozen) {
      setIsCompleted(true);
      if (!hasTriggeredReleaseRef.current) {
        hasTriggeredReleaseRef.current = true;
        if (onReleaseEscrow) onReleaseEscrow({ subOrderId, orderId, auto: true });
      }
    }
  }, [secondsLeft, isCompleted, frozen, onReleaseEscrow, subOrderId, orderId]);

  const formatTime = (totalSec: number) => {
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const totalDuration = initialSeconds || ESCROW_CONFIG.HOLD_DURATION_SECONDS;
  const percent = Math.max(0, Math.min(100, (secondsLeft / totalDuration) * 100));

  const handleInstantConfirm = () => {
    if (timerRef.current) clearInterval(timerRef.current);
    setIsCompleted(true);
    setSecondsLeft(0);
    if (!hasTriggeredReleaseRef.current) {
      hasTriggeredReleaseRef.current = true;
      if (onReleaseEscrow) onReleaseEscrow({ subOrderId, orderId, auto: false });
    }
  };

  const handleDisputeClick = () => {
    if (timerRef.current) clearInterval(timerRef.current);
    setFrozen(true);
    if (onDispute) {
      onDispute({ subOrderId, orderId });
    } else {
      router.push(`/returns?orderId=${orderId}&subOrderId=${subOrderId}`);
    }
  };

  if (frozen) {
    return (
      <div className={`px-4 py-3 rounded-xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${className}`}>
        <div className="flex items-center gap-2.5">
          <span className="material-symbols-outlined text-[20px] text-amber-600 dark:text-amber-400 shrink-0">
            lock_clock
          </span>
          <div className="text-xs">
            <span className="font-semibold text-amber-900 dark:text-amber-200">
              Đang đóng băng ký quỹ {storeName ? `"${storeName}" ` : ''}({Number(amount).toLocaleString('vi-VN')}đ):
            </span>{' '}
            <span className="text-amber-800/85 dark:text-amber-300/85">
              Sản phẩm này đang có yêu cầu đổi trả — tiền được Sàn bảo vệ trong lúc xử lý.
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={() => router.push(`/returns?orderId=${orderId}&subOrderId=${subOrderId}`)}
          className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-medium transition-colors shrink-0 cursor-pointer inline-flex items-center gap-1 self-start sm:self-center"
        >
          <span className="material-symbols-outlined text-[14px]">history_edu</span>
          <span>Xem tiến trình</span>
        </button>
      </div>
    );
  }

  if (isCompleted || secondsLeft <= 0) {
    return (
      <div className={`p-4 rounded-2xl bg-slate-50 dark:bg-slate-900/40 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-200 flex items-center justify-between gap-3 ${className}`}>
        <div className="flex items-center gap-2.5">
          <span className="material-symbols-outlined text-[24px] text-emerald-600 dark:text-emerald-400">
            verified
          </span>
          <div>
            <div className="text-xs font-black uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
              Hết Hạn Đổi Trả (Dispute Window Closed)
            </div>
            <div className="text-xs text-slate-600 dark:text-slate-400">
              Thời hạn kiểm tra và đổi trả {ESCROW_CONFIG.DURATION_LABEL} đã kết thúc. Tiền ký quỹ ({Number(amount).toLocaleString('vi-VN')}₫) đang được Sàn xử lý bàn giao cho {storeName}.
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`p-4 sm:p-5 rounded-2xl bg-[var(--theme-surface,#ffffff)] border-2 border-[var(--theme-primary,#003B2B)]/30 shadow-sm flex flex-col gap-3.5 ${className}`}>
      {/* Header Info */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="material-symbols-outlined text-[22px] text-[var(--theme-primary,#003B2B)] animate-spin">
            progress_activity
          </span>
          <div>
            <span className="text-xs font-black uppercase tracking-wider text-[var(--theme-primary,#003B2B)]">
              Ký Quỹ Đổi Trả {ESCROW_CONFIG.DURATION_LABEL} (HUKI Escrow Holding)
            </span>
            <p className="text-[11px] text-[var(--theme-text-muted,#49454f)]">
              Tiền của gian hàng <strong className="text-[var(--theme-text,#1c1b1f)]">{storeName}</strong> được bảo vệ tại Sàn trong thời gian quý khách kiểm tra sách.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 self-start sm:self-center px-3 py-1 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 font-mono font-black text-sm shrink-0">
          <span className="material-symbols-outlined text-[16px]">timer</span>
          <span>{formatTime(secondsLeft)}</span>
        </div>
      </div>

      {/* Progress Bar */}
      <div className="w-full bg-neutral-100 dark:bg-neutral-800 h-2 rounded-full overflow-hidden">
        <div
          className="h-full bg-gradient-to-r from-[var(--theme-primary,#003B2B)] to-emerald-500 transition-all duration-1000 ease-linear rounded-full"
          style={{ width: `${percent}%` }}
        />
      </div>

      {/* Action Buttons */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
        <span className="text-[11px] text-[var(--theme-text-muted,#49454f)]">
          {isEbook || hideConfirmButton || subOrderId?.includes('_ebook') ? (
            <>Trong thời gian <strong>{formatTime(secondsLeft)}</strong>, tiền được giữ an toàn tại Sàn (quý khách có thể gửi Yêu Cầu Đổi Trả nếu sách có vấn đề).</>
          ) : (
            <>Trong thời gian <strong>{formatTime(secondsLeft)}</strong>, quý khách có thể xác nhận nhận hàng hoặc gửi Yêu Cầu Đổi Trả.</>
          )}
        </span>

        {!(isEbook || hideConfirmButton || subOrderId?.includes('_ebook')) && (
          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleInstantConfirm}
              className="px-4 py-1.5 rounded-xl bg-[var(--theme-primary,#003B2B)] text-white text-xs font-bold hover:opacity-95 shadow-xs transition-all cursor-pointer flex items-center gap-1"
            >
              <span className="material-symbols-outlined text-[15px]">check_circle</span>
              <span>Đã Nhận Đủ Hàng</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
