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
  minimal = false,
}: {
  steps: OrderProgressStep[];
  progressLineWidth?: string;
  minimal?: boolean;
}) {
  return (
    <div className="w-full px-1 sm:px-2">
      {/* Desktop horizontal stepper: connector lines sit strictly between adjacent circles */}
      <div className="hidden md:flex items-start justify-between w-full">
        {steps.map((step, idx) => {
          const isCompleted = step.status === 'completed';
          const isCurrent = step.status === 'current';
          const nextStep = steps[idx + 1];
          const isConnectorActive =
            isCompleted && (nextStep?.status === 'completed' || nextStep?.status === 'current');

          return (
            <React.Fragment key={step.id}>
              <div className="flex flex-col items-center text-center min-w-[100px] max-w-[150px] shrink-0">
                <div
                  className={
                    minimal
                      ? `w-7 h-7 rounded-full flex items-center justify-center transition-all ${
                          isCompleted
                            ? 'bg-[#006B47] text-white shadow-xs'
                            : isCurrent
                              ? 'bg-emerald-50 text-[#006B47] border-2 border-[#006B47] ring-4 ring-emerald-50'
                              : 'bg-slate-100 text-slate-400 border border-slate-200'
                        }`
                      : `w-9 h-9 rounded-full flex items-center justify-center transition-all shadow-xs ${
                          isCompleted
                            ? 'bg-emerald-600 text-white ring-4 ring-emerald-50'
                            : isCurrent
                              ? 'bg-amber-500 text-white ring-4 ring-amber-100 animate-pulse'
                              : 'bg-slate-100 text-slate-400 border border-slate-200'
                        }`
                  }
                >
                  {isCompleted ? (
                    <svg className="w-3.5 h-3.5" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                      <path
                        fillRule="evenodd"
                        d="M16.704 5.29a1 1 0 010 1.414l-7.25 7.25a1 1 0 01-1.414 0l-3.5-3.5a1 1 0 111.414-1.414l2.793 2.793 6.543-6.543a1 1 0 011.414 0z"
                        clipRule="evenodd"
                      />
                    </svg>
                  ) : isCurrent ? (
                    <span className="w-2 h-2 rounded-full bg-current" />
                  ) : (
                    <span className="text-[11px] font-semibold">{step.id}</span>
                  )}
                </div>

                <div className="mt-2">
                  <span
                    className={`block leading-snug ${minimal ? 'text-[11.5px] font-semibold' : 'text-xs font-bold'} ${
                      isCurrent
                        ? minimal
                          ? 'text-[#006B47]'
                          : 'text-amber-600'
                        : isCompleted
                          ? 'text-slate-900 dark:text-white'
                          : 'text-slate-400'
                    }`}
                  >
                    {step.title}
                  </span>
                  <span className="mt-0.5 block text-[10.5px] text-slate-400">{step.time}</span>
                  {step.returnAlert && (
                    <span
                      className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-700"
                      title={`Đang trong thời hạn đổi trả ${ESCROW_CONFIG.DURATION_LABEL}`}
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                      <span>Còn hạn đổi trả</span>
                    </span>
                  )}
                </div>
              </div>

              {idx < steps.length - 1 && (
                <div className="flex-1 flex items-center pt-3.5 px-1">
                  <div
                    className={`w-full h-[2px] rounded-full transition-colors ${
                      isConnectorActive ? 'bg-[#006B47]' : 'bg-slate-200'
                    }`}
                  />
                </div>
              )}
            </React.Fragment>
          );
        })}
      </div>

      {/* Mobile vertical stepper */}
      <div className="flex md:hidden flex-col gap-3">
        {steps.map((step, idx) => {
          const isCompleted = step.status === 'completed';
          const isCurrent = step.status === 'current';
          return (
            <div key={step.id} className="flex items-start gap-3">
              <div className="flex flex-col items-center">
                <div
                  className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 ${
                    isCompleted
                      ? 'bg-[#006B47] text-white'
                      : isCurrent
                        ? 'bg-emerald-50 text-[#006B47] border-2 border-[#006B47]'
                        : 'bg-slate-100 text-slate-400 border border-slate-200'
                  }`}
                >
                  {isCompleted ? (
                    <svg className="w-3 h-3" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                      <path
                        fillRule="evenodd"
                        d="M16.704 5.29a1 1 0 010 1.414l-7.25 7.25a1 1 0 01-1.414 0l-3.5-3.5a1 1 0 111.414-1.414l2.793 2.793 6.543-6.543a1 1 0 011.414 0z"
                        clipRule="evenodd"
                      />
                    </svg>
                  ) : isCurrent ? (
                    <span className="w-2 h-2 rounded-full bg-current" />
                  ) : (
                    <span className="text-[10px] font-semibold">{step.id}</span>
                  )}
                </div>
                {idx < steps.length - 1 && (
                  <div className={`w-[2px] h-5 mt-1 rounded-full ${isCompleted ? 'bg-[#006B47]' : 'bg-slate-200'}`} />
                )}
              </div>
              <div className="pb-1">
                <span className={`block text-xs font-semibold ${isCurrent ? 'text-[#006B47]' : isCompleted ? 'text-slate-900' : 'text-slate-400'}`}>
                  {step.title}
                </span>
                <span className="block text-[11px] text-slate-400">{step.time}</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
