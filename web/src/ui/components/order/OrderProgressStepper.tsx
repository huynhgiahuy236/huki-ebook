'use client';

import React from 'react';
import { ESCROW_CONFIG } from '@/ui/constants/escrowConfig';

export interface OrderProgressStep {
  id: number;
  title: string;
  time: string;
  status: 'completed' | 'current' | 'upcoming';
  icon: string;
  returnAlert?: boolean;
}

export default function OrderProgressStepper({
  steps,
  progressLineWidth,
  minimal = false,
}: {
  steps: OrderProgressStep[];
  progressLineWidth: string;
  minimal?: boolean;
}) {
  return (
    <div className="relative flex flex-col md:flex-row items-center justify-between w-full gap-6 md:gap-0 px-2 sm:px-6">
      <div className={`hidden md:block absolute left-12 right-12 -z-0 ${minimal ? 'top-3 h-px bg-theme-border' : 'top-5 h-1 bg-theme-surface-subtle'}`}></div>
      <div
        className={`hidden md:block absolute left-12 -z-0 transition-all duration-700 ${minimal ? 'top-3 h-px bg-theme-primary' : 'top-5 h-1 bg-emerald-600'}`}
        style={{ width: progressLineWidth }}
      ></div>
      {steps.map((step) => {
        const isCompleted = step.status === 'completed';
        const isCurrent = step.status === 'current';
        return (
          <div
            key={step.id}
            className={`relative z-10 flex flex-row md:flex-col items-center text-left md:text-center max-w-[170px] w-full md:w-auto ${minimal ? 'gap-2' : 'gap-3 md:gap-1.5'}`}
          >
            <div
              className={minimal
                ? `w-6 h-6 rounded-full flex items-center justify-center shrink-0 text-[10px] font-semibold bg-theme-surface ${
                  isCompleted
                    ? 'border border-theme-primary bg-theme-primary text-white'
                    : isCurrent
                      ? 'border-2 border-theme-primary text-theme-primary'
                      : 'border border-theme-border text-on-surface-variant'
                }`
                : `w-10 h-10 rounded-full flex items-center justify-center shrink-0 shadow-xs ring-4 ring-white dark:ring-slate-900 transition-all ${
                  isCompleted
                    ? 'bg-emerald-600 text-white'
                    : isCurrent
                      ? 'bg-amber-500 text-white ring-4 ring-amber-100 dark:ring-amber-900/40 animate-pulse'
                      : 'bg-theme-surface-subtle text-on-surface-variant border border-theme-border'
                }`}
            >
              {minimal ? step.id : (
                <span className="material-symbols-outlined text-[18px]">
                  {isCompleted ? 'check' : step.icon}
                </span>
              )}
            </div>
            <div>
              <span
                className={`block ${minimal ? 'text-[11px] font-medium' : 'text-xs font-bold'} ${
                  isCurrent
                    ? minimal ? 'text-theme-primary' : 'text-amber-600 dark:text-amber-400'
                    : isCompleted
                      ? 'text-on-surface'
                      : 'text-on-surface-variant'
                }`}
              >
                {step.title}
              </span>
              <span className={`block text-on-surface-variant ${minimal ? 'text-[10px]' : 'text-[11px]'}`}>{step.time}</span>
              {step.returnAlert && (
                minimal
                  ? <span className="mt-1 block text-[10px] text-on-surface-variant" title={`Đang trong thời hạn đổi trả ${ESCROW_CONFIG.DURATION_LABEL}`}>Còn hạn đổi trả</span>
                  : (
                    <span
                      className="inline-flex items-center gap-0.5 px-1.5 py-0.5 mt-0.5 rounded-md text-[9.5px] font-black bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border border-amber-300 dark:border-amber-700 animate-pulse"
                      title={`Đang trong thời hạn đổi trả ${ESCROW_CONFIG.DURATION_LABEL}`}
                    >
                      <span className="material-symbols-outlined text-[11px]">history</span>
                      <span>Hạn Đổi Trả ({ESCROW_CONFIG.DURATION_LABEL})</span>
                    </span>
                  )
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
