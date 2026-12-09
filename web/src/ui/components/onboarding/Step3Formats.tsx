"use client";

import React from 'react';
import { ONBOARDING_FORMATS } from './onboardingData';

interface Step3FormatsProps {
  selectedFormats: string[];
  onToggleFormat: (formatId: string) => void;
}

export const Step3Formats: React.FC<Step3FormatsProps> = ({
  selectedFormats,
  onToggleFormat,
}) => {
  return (
    <div className="w-full max-w-4xl mx-auto flex flex-col space-y-4">
      {/* Fixed Consistent Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 min-h-[48px] flex-shrink-0">
        <div className="space-y-1">
          <h1 className="text-xl sm:text-2xl font-bold text-[#17201f] leading-tight">
            Định dạng đọc sách ưa chuộng
          </h1>
          <p className="text-xs text-[#6b7280]">
            Chọn các định dạng sách bạn thường xuyên đọc hoặc mua trên HuKi
          </p>
        </div>
      </div>

      {/* Formats Container */}
      <div className="max-h-[400px] overflow-y-auto pr-1.5 py-1 space-y-5 scrollbar-thin">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {ONBOARDING_FORMATS.map((format) => {
            const isSelected = selectedFormats.includes(format.id);

            return (
              <button
                key={format.id}
                type="button"
                onClick={() => onToggleFormat(format.id)}
                className={`p-4 rounded-xl border transition-all text-left flex flex-col justify-between gap-3 cursor-pointer ${
                  isSelected
                    ? 'bg-[#003b2b] text-white border-[#003b2b] shadow-2xs font-semibold'
                    : 'bg-white text-[#17201f] border-[#e5e2db] hover:border-gray-400'
                }`}
              >
                <div className="flex items-center justify-between w-full">
                  <span
                    className={`material-symbols-outlined text-2xl ${
                      isSelected ? 'text-[#94f5d6]' : 'text-[#006953]'
                    }`}
                  >
                    {format.icon}
                  </span>
                  <div
                    className={`w-4 h-4 rounded-full flex items-center justify-center flex-shrink-0 transition-colors ${
                      isSelected ? 'bg-[#94f5d6] text-[#003b2b]' : 'border border-gray-300'
                    }`}
                  >
                    {isSelected && (
                      <svg className="w-2.5 h-2.5" viewBox="0 0 12 10" fill="none" aria-hidden="true">
                        <path d="M1.5 5L4.5 8L10.5 2" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    )}
                  </div>
                </div>

                <div>
                  <div className="font-bold text-xs sm:text-sm">{format.name}</div>
                  <div className={`text-[11px] mt-0.5 leading-snug ${isSelected ? 'text-white/80' : 'text-[#737373]'}`}>
                    {format.desc}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
