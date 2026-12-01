export interface BookPricingInput {
  price?: number | string | null;
  pricePaper?: number | string | null;
  pricePhysical?: number | string | null;
  priceEbook?: number | string | null;
  priceDigital?: number | string | null;
  priceCombo?: number | string | null;
  format?: string | null;
}

export interface BookDiscountInput {
  type: 'PERCENTAGE' | 'FIXED' | string;
  value: number;
  targetFormat?: string | null;
}

export function getBookBasePriceByFormat(book: BookPricingInput, fmt?: string | null): number {
  const fallbackPrice = Number(book.price) || 0;
  const comboPrice = Number(book.priceCombo ?? book.price) || fallbackPrice;
  const bookFmt = String(book.format || 'BOTH').toUpperCase();
  const target = String(fmt || (bookFmt === 'DIGITAL' ? 'DIGITAL' : bookFmt === 'PHYSICAL' ? 'PAPER' : 'BOTH')).toUpperCase();

  if (bookFmt === 'PHYSICAL') {
    const p = Number(book.pricePaper ?? book.pricePhysical ?? book.price) || 0;
    return p > 0 ? p : fallbackPrice;
  }
  if (bookFmt === 'DIGITAL') {
    const e = Number(book.priceEbook ?? book.priceDigital ?? book.price) || 0;
    return e > 0 ? e : fallbackPrice;
  }
  if (target === 'DIGITAL') {
    const ebookP = Number(book.priceEbook ?? book.priceDigital) || 0;
    return ebookP > 0 ? ebookP : Math.round(comboPrice * 0.45);
  }
  if (target === 'PAPER' || target === 'PHYSICAL') {
    const paperP = Number(book.pricePaper ?? book.pricePhysical) || 0;
    return paperP > 0 ? paperP : Math.round(comboPrice * 0.75);
  }
  return comboPrice;
}

export function resolveBookDisplayPrices(
  book: BookPricingInput,
  discount?: BookDiscountInput | null,
): {
  hasDiscount: boolean;
  basePrice: number;
  discountedPrice: number;
  savings: number;
} {
  const hasDiscount = Boolean(discount);
  const basePrice = hasDiscount
    ? getBookBasePriceByFormat(book, discount?.targetFormat)
    : Number(book.price) || 0;
  const discountedPrice = hasDiscount && discount
    ? discount.type === 'PERCENTAGE'
      ? Math.max(0, basePrice * (1 - Number(discount.value || 0) / 100))
      : Math.max(0, basePrice - Number(discount.value || 0))
    : basePrice;
  return {
    hasDiscount,
    basePrice,
    discountedPrice,
    savings: Math.max(0, basePrice - discountedPrice),
  };
}
