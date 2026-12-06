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
}: {
  steps: OrderProgressStep[];
  progressLineWidth: string;
}) {
  return (
    <div className="relative flex flex-col md:flex-row items-center justify-between w-full gap-6 md:gap-0 px-2 sm:px-6">
      <div className="hidden md:block absolute left-12 right-12 top-5 h-1 bg-theme-surface-subtle -z-0"></div>
      <div
        className="hidden md:block absolute left-12 top-5 h-1 bg-emerald-600 -z-0 transition-all duration-700"
        style={{ width: progressLineWidth }}
      ></div>
      {steps.map((step) => {
        const isCompleted = step.status === 'completed';
        const isCurrent = step.status === 'current';
        return (
          <div
            key={step.id}
            className="relative z-10 flex flex-row md:flex-col items-center text-left md:text-center gap-3 md:gap-1.5 max-w-[170px] w-full md:w-auto"
          >
            <div
              className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 shadow-xs ring-4 ring-white dark:ring-slate-900 transition-all ${
                isCompleted
                  ? 'bg-emerald-600 text-white'
                  : isCurrent
                  ? 'bg-amber-500 text-white ring-4 ring-amber-100 dark:ring-amber-900/40 animate-pulse'
                  : 'bg-theme-surface-subtle text-on-surface-variant border border-theme-border'
              }`}
            >
              <span className="material-symbols-outlined text-[18px]">
                {isCompleted ? 'check' : step.icon}
              </span>
            </div>
            <div>
              <span
                className={`text-xs font-bold block ${
                  isCurrent
                    ? 'text-amber-600 dark:text-amber-400'
                    : isCompleted
                    ? 'text-on-surface'
                    : 'text-on-surface-variant'
                }`}
              >
                {step.title}
              </span>
              <span className="text-[11px] text-on-surface-variant block">{step.time}</span>
              {step.returnAlert && (
                <span
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 mt-0.5 rounded-md text-[9.5px] font-black bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border border-amber-300 dark:border-amber-700 animate-pulse"
                  title={`Đang trong thời hạn đổi trả ${ESCROW_CONFIG.DURATION_LABEL}`}
                >
                  <span className="material-symbols-outlined text-[11px]">history</span>
                  <span>Hạn Đổi Trả ({ESCROW_CONFIG.DURATION_LABEL})</span>
                </span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
