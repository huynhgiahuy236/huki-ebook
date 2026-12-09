"use client";

import React, { useState, useEffect, useRef } from 'react';
import type { SellerEscrowItem } from '@/ui/api/walletApi';
import { ESCROW_CONFIG } from '@/ui/constants/escrowConfig';

export interface EscrowTableBadgeProps {
  item: SellerEscrowItem;
  onAutoRelease?: (item: SellerEscrowItem) => void;
}

/**
 * HUKI EBOOK - Escrow Table Status Badge
 * - Đơn chưa giao: Hiển thị "Đang Vận Chuyển (Tạm Giữ)"
 * - Đơn đã giao: Đếm ngược thời gian thực theo cấu hình ESCROW_CONFIG
 * - Hết thời hạn: Tự động chuyển màu xanh "Đã Vào Ví" và kích hoạt onAutoRelease
 */
export default function EscrowTableBadge({ item, onAutoRelease }: EscrowTableBadgeProps) {
  const isCombo = item.format === 'BOTH';
  const isDigital = !isCombo && (
    item.format === 'DIGITAL' ||
    item.requiresShipping === false ||
    Boolean(item.bookTitle?.toLowerCase().includes('ebook'))
  );

  const isDelivered =
    item.orderStatus === 'DELIVERED' ||
    item.orderStatus === 'COMPLETED' ||
    Boolean(item.deliveredAt) ||
    (isDigital && item.escrowStatus === 'HOLDING');

  const calculateRemaining = () => {
    if (item.escrowStatus === 'RELEASED') return 0;
    if (!isDelivered) return ESCROW_CONFIG.HOLD_DURATION_SECONDS;

    const rawStart = isDigital
      ? item.paidAt || item.orderCreatedAt
      : item.deliveredAt || (item as any).completedAt || item.paidAt || item.orderCreatedAt;
    const startTimestamp = new Date(rawStart).getTime();
    if (isNaN(startTimestamp) || startTimestamp <= 0) return ESCROW_CONFIG.HOLD_DURATION_SECONDS;

    const elapsed = Math.floor((Date.now() - startTimestamp) / 1000);
    return Math.max(0, ESCROW_CONFIG.HOLD_DURATION_SECONDS - elapsed);
  };

  const [secondsLeft, setSecondsLeft] = useState<number>(calculateRemaining);
  const autoTriggeredRef = useRef(false);

  useEffect(() => {
    setSecondsLeft(calculateRemaining());
  }, [item.escrowStatus, item.orderStatus, item.deliveredAt, item.paidAt, isDelivered]);

  const canTriggerAutoRelease =
    isDelivered &&
    item.escrowStatus === 'HOLDING' &&
    !(item as any).isFrozen &&
    !(item.paymentMethod === 'COD' && !item.isCodRemitted) &&
    !['REQUESTED', 'PENDING', 'SELLER_ACCEPTED', 'SELLER_DISPUTED', 'ARBITRATED_BUYER_WINS'].includes(
      String((item as any).returnRequestStatus || ''),
    );

  useEffect(() => {
    if (!canTriggerAutoRelease) {
      return;
    }

    const timer = setInterval(() => {
      const remaining = calculateRemaining();
      setSecondsLeft(remaining);

      if (remaining <= 0) {
        clearInterval(timer);
        if (!autoTriggeredRef.current) {
          autoTriggeredRef.current = true;
          onAutoRelease?.(item);
        }
      }
    }, 1000);

    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canTriggerAutoRelease, item.id, item.escrowStatus, onAutoRelease]);

  const renderPill = (label: string, className: string, title?: string) => (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold whitespace-nowrap ${className}`}
      title={title}
    >
      <span className="w-1.5 h-1.5 rounded-full bg-current opacity-80 shrink-0"></span>
      <span>{label}</span>
    </span>
  );

  // 0. ĐƠN ĐÃ HỦY
  if (item.escrowStatus === 'CANCELLED' || item.orderStatus === 'CANCELLED' || Boolean(item.cancelledAt)) {
    const label = item.orderStatus === 'CANCELLED' ? 'Đơn đã hủy' : 'Sản phẩm đã hủy';
    return renderPill(label, 'bg-slate-100 text-slate-600');
  }

  // 1. ĐÃ HOÀN TIỀN
  if (
    item.escrowStatus === 'REFUNDED' ||
    (item as any).refundStatus === 'SUCCEEDED' ||
    (item as any).returnRequestStatus === 'REFUNDED' ||
    item.paymentStatus === 'REFUNDED'
  ) {
    return renderPill('Đã hoàn tiền', 'bg-sky-50 text-sky-700');
  }

  // 2. ĐÃ GIẢI NGÂN (SSOT: Đã có bút toán SETTLEMENT vào ví Seller)
  if (item.escrowStatus === 'RELEASED') {
    return renderPill('Đã vào ví', 'bg-emerald-50 text-emerald-700');
  }

  // 3. KHIẾU NẠI / ĐỔI TRẢ ĐÓNG BĂNG
  if (item.escrowStatus === 'FROZEN') {
    const retStatus = (item as any).returnRequestStatus;
    if (retStatus === 'ARBITRATED_BUYER_WINS') {
      return renderPill('Chờ hoàn tiền khách', 'bg-amber-50 text-amber-700');
    }
    if (retStatus === 'SELLER_ACCEPTED') {
      return renderPill('Chờ thu hồi & hoàn tiền', 'bg-amber-50 text-amber-700');
    }
    if (retStatus) {
      return renderPill('Đang xử lý đổi trả', 'bg-rose-50 text-rose-700');
    }
    return renderPill('Đóng băng khiếu nại', 'bg-rose-50 text-rose-700');
  }

  // 4. CHỜ SHOP XÁC NHẬN / ĐÓNG GÓI
  if (
    item.escrowStatus === 'PENDING_CONFIRMATION' ||
    item.orderStatus === 'PENDING_CONFIRMATION' ||
    item.orderStatus === 'CONFIRMED' ||
    item.orderStatus === 'PREPARING'
  ) {
    return renderPill('Chờ đóng gói', 'bg-amber-50 text-amber-700');
  }

  // 5. CHỜ THANH TOÁN / ĐANG VẬN CHUYỂN / CHỜ BƯU TÁ NỘP COD
  if (item.escrowStatus === 'PENDING_PAYMENT') {
    const isOnlineUnpaid =
      item.paymentMethod !== 'COD' &&
      item.paymentStatus !== 'SUCCEEDED' &&
      item.paymentStatus !== 'PARTIAL_REFUND';
    if (isOnlineUnpaid) {
      return renderPill('Chờ thanh toán', 'bg-slate-100 text-slate-600');
    }
    if (
      item.paymentMethod === 'COD' &&
      !item.isCodRemitted &&
      (item.orderStatus === 'DELIVERED' || item.orderStatus === 'COMPLETED')
    ) {
      return renderPill('Chờ bưu tá nộp COD', 'bg-amber-50 text-amber-700');
    }
    return renderPill('Đang vận chuyển', 'bg-sky-50 text-sky-700');
  }

  // 6. HOLDING NHƯNG CHƯA GIAO XONG
  if (!isDelivered) {
    return renderPill('Đang vận chuyển', 'bg-sky-50 text-sky-700');
  }

  // 7. ĐÃ GIAO HÀNG VÀ ĐANG TẠM GIỮ KÝ QUỸ (ĐẾM NGƯỢC HOẶC CHỜ SÀN GIẢI NGÂN)
  const formatRemainingTime = (totalSec: number) => {
    if (totalSec >= 86400) {
      const days = Math.floor(totalSec / 86400);
      const hours = Math.floor((totalSec % 86400) / 3600);
      return `${days}d ${hours}h`;
    }
    const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
    const ss = String(totalSec % 60).padStart(2, '0');
    return `${mm}:${ss}`;
  };

  if (secondsLeft <= 0) {
    return renderPill('Chờ sàn giải ngân', 'bg-indigo-50 text-indigo-700');
  }

  return renderPill(
    `Tạm giữ ký quỹ (${formatRemainingTime(secondsLeft)})`,
    'bg-sky-50 text-sky-700 font-mono',
    `Đang trong thời hạn bảo chứng ${ESCROW_CONFIG.DURATION_LABEL}`,
  );
}
