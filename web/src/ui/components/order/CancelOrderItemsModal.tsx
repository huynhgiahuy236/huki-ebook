'use client';

import React, { useEffect, useState } from 'react';
import { POPULAR_BANKS } from './ReturnRequestModal';

export interface CancelOrderItemsPayload {
  itemIds: string[];
  reason: string;
  bankAccount?: {
    bankName: string;
    accountNumber: string;
    accountHolderName: string;
  };
}

interface CancelOrderItemsModalProps {
  isOpen: boolean;
  orderCode: string;
  paymentStatus: string;
  sellerOrder: {
    code: string;
    storeName?: string;
    business?: { displayName?: string };
    items: Array<{
      id: string;
      bookTitle?: string;
      title?: string;
      format?: string;
      quantity?: number;
      netAmount?: number | null;
      subtotal?: number;
      cancelledAt?: string | null;
    }>;
  };
  isSubmitting?: boolean;
  onClose: () => void;
  onSubmit: (payload: CancelOrderItemsPayload) => void;
}

export default function CancelOrderItemsModal({
  isOpen,
  orderCode,
  paymentStatus,
  sellerOrder,
  isSubmitting = false,
  onClose,
  onSubmit,
}: CancelOrderItemsModalProps) {
  const isPaid = paymentStatus === 'SUCCEEDED' || paymentStatus === 'PARTIAL_REFUND';
  const [itemIds, setItemIds] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  const [bankName, setBankName] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [accountHolderName, setAccountHolderName] = useState('');
  const [validationMessage, setValidationMessage] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setItemIds([]);
    setReason('');
    setValidationMessage('');
    try {
      const saved = window.localStorage.getItem('huki_buyer_bank_info');
      if (!saved) return;
      const bankInfo = JSON.parse(saved) as Record<string, unknown>;
      setBankName(typeof bankInfo.bankName === 'string' ? bankInfo.bankName : '');
      setAccountNumber(typeof bankInfo.accountNumber === 'string' ? bankInfo.accountNumber : '');
      setAccountHolderName(typeof bankInfo.accountHolderName === 'string' ? bankInfo.accountHolderName : '');
    } catch (error) {
      console.warn('Could not load saved buyer bank information:', error);
    }
  }, [isOpen]);

  useEffect(() => {
    if (
      !bankName.trim() ||
      accountNumber.trim().length < 6 ||
      !accountHolderName.trim()
    ) {
      return;
    }
    try {
      window.localStorage.setItem(
        'huki_buyer_bank_info',
        JSON.stringify({
          bankName: bankName.trim(),
          accountNumber: accountNumber.trim(),
          accountHolderName: accountHolderName.trim().toUpperCase(),
        }),
      );
    } catch (error) {
      console.warn('Could not save buyer bank information:', error);
    }
  }, [accountHolderName, accountNumber, bankName]);

  if (!isOpen) return null;

  const handleSubmit = () => {
    if (itemIds.length === 0) return;
    if (
      isPaid &&
      (!bankName.trim() || accountNumber.trim().length < 6 || !accountHolderName.trim())
    ) {
      setValidationMessage('Vui lòng nhập đầy đủ thông tin tài khoản nhận tiền hoàn.');
      return;
    }
    setValidationMessage('');
    onSubmit({
      itemIds,
      reason: reason.trim() || 'Người mua yêu cầu hủy mặt hàng trong kiện',
      ...(isPaid
        ? {
            bankAccount: {
              bankName: bankName.trim(),
              accountNumber: accountNumber.trim(),
              accountHolderName: accountHolderName.trim().toUpperCase(),
            },
          }
        : {}),
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
      <div className="bg-theme-surface rounded-3xl border border-theme-border p-6 sm:p-8 max-w-lg w-full shadow-2xl space-y-4">
        <div className="flex items-center justify-between pb-3 border-b border-theme-border">
          <div>
            <h2 className="font-editorial text-base font-bold text-on-surface">
              Chọn mặt hàng cần hủy · Kiện #{sellerOrder.code}
            </h2>
            <p className="text-[11px] text-on-surface-variant mt-1">Đơn hàng #{orderCode}</p>
          </div>
          <button type="button" onClick={onClose} className="p-1 rounded-lg hover:bg-theme-surface-subtle">
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>

        <p className="text-xs text-on-surface-variant">
          Chọn các mặt hàng muốn hủy tại {sellerOrder.storeName || sellerOrder.business?.displayName || 'gian hàng này'}.
          Combo là một dòng hàng: hủy sẽ áp dụng cho cả sách giấy và Ebook.
        </p>

        <div className="max-h-56 overflow-y-auto rounded-xl border border-theme-border divide-y divide-theme-border">
          {sellerOrder.items.filter((item) => !item.cancelledAt).map((item) => {
            const format = String(item.format || '').toUpperCase();
            const isDigital = format === 'DIGITAL' || format.includes('EBOOK');
            const isSelected = itemIds.includes(item.id);
            const badge = format === 'BOTH'
              ? 'Combo · hủy cả hai phần'
              : isDigital
                ? 'Ebook · yêu cầu hoàn riêng'
                : 'Sách giấy';
            return (
              <label
                key={item.id}
                className={`flex items-center gap-3 p-3 ${isDigital ? 'cursor-not-allowed opacity-75' : 'cursor-pointer hover:bg-theme-surface-subtle'}`}
              >
                <input
                  type="checkbox"
                  checked={isSelected}
                  disabled={isDigital || isSubmitting}
                  onChange={(event) =>
                    setItemIds((current) =>
                      event.target.checked
                        ? [...current, item.id]
                        : current.filter((id) => id !== item.id),
                    )
                  }
                  className="h-4 w-4 accent-red-600"
                />
                <span className="min-w-0 flex-1 text-xs font-semibold text-on-surface">
                  {item.bookTitle || item.title || 'Sách'}
                  <span className="ml-1 text-on-surface-variant">× {item.quantity || 1}</span>
                  <span className="ml-2 inline-flex rounded px-1.5 py-0.5 text-[10px] font-bold bg-theme-surface-subtle">
                    {badge}
                  </span>
                </span>
                <span className="shrink-0 text-[11px] text-on-surface-variant">
                  {Number(item.netAmount ?? item.subtotal ?? 0).toLocaleString('vi-VN')}đ
                </span>
              </label>
            );
          })}
        </div>

        <label className="block text-xs font-semibold text-on-surface">
          Lý do hủy
          <textarea
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            rows={3}
            placeholder="Nhập lý do hủy"
            className="mt-1.5 w-full px-3 py-2 rounded-xl border border-theme-border bg-theme-bg text-xs text-on-surface"
          />
        </label>

        {isPaid && (
          <div className="space-y-2 p-3 rounded-2xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800/50">
            <p className="text-[11px] font-bold text-amber-800 dark:text-amber-300">
              Đơn đã thanh toán — nhập tài khoản nhận tiền hoàn:
            </p>
            <select
              value={bankName}
              onChange={(event) => setBankName(event.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-theme-border bg-theme-bg text-xs text-on-surface"
            >
              <option value="">-- Chọn ngân hàng --</option>
              {POPULAR_BANKS.map((bank) => (
                <option key={bank.code} value={bank.name}>{bank.name}</option>
              ))}
            </select>
            <input
              value={accountNumber}
              onChange={(event) => setAccountNumber(event.target.value)}
              placeholder="Số tài khoản (tối thiểu 6 ký tự)"
              className="w-full px-3 py-2 rounded-xl border border-theme-border bg-theme-bg text-xs text-on-surface"
            />
            <input
              value={accountHolderName}
              onChange={(event) => setAccountHolderName(event.target.value)}
              placeholder="Tên chủ tài khoản"
              className="w-full px-3 py-2 rounded-xl border border-theme-border bg-theme-bg text-xs text-on-surface"
            />
          </div>
        )}

        {validationMessage && <p role="alert" className="text-xs text-red-600">{validationMessage}</p>}

        <div className="flex justify-end gap-2">
          <button type="button" disabled={isSubmitting} onClick={onClose} className="px-4 py-2 rounded-xl border border-theme-border text-xs font-semibold">
            Quay lại
          </button>
          <button
            type="button"
            disabled={isSubmitting || itemIds.length === 0}
            onClick={handleSubmit}
            className="px-4 py-2 rounded-xl bg-red-600 text-white text-xs font-bold disabled:opacity-50"
          >
            {isSubmitting ? 'Đang xử lý…' : `Hủy ${itemIds.length} mặt hàng`}
          </button>
        </div>
      </div>
    </div>
  );
}
