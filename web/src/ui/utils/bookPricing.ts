export interface BookPricingInput {
  price?: number | string | null;
  pricePaper?: number | string | null;
  pricePhysical?: number | string | null;
  priceEbook?: number | string | null;
  priceDigital?: number | string | null;
  priceCombo?: number | string | null;
  format?: string | null;
  physicalDetails?: {
    dimensions?: string | Record<string, any> | null;
  } | null;
}

export interface BookDiscountInput {
  type: 'PERCENTAGE' | 'FIXED' | 'FIXED_AMOUNT' | string;
  value: number;
  targetFormat?: string | null;
}

function parseDimensionsPrices(book: BookPricingInput): {
  pricePaper: number;
  priceEbook: number;
  priceCombo: number;
} {
  let pricePaper = Number(book.pricePaper ?? book.pricePhysical ?? 0) || 0;
  let priceEbook = Number(book.priceEbook ?? book.priceDigital ?? 0) || 0;
  let priceCombo = Number(book.priceCombo ?? 0) || 0;

  if (book.physicalDetails?.dimensions) {
    try {
      const dim =
        typeof book.physicalDetails.dimensions === 'string'
          ? JSON.parse(book.physicalDetails.dimensions)
          : book.physicalDetails.dimensions;
      if (dim && typeof dim === 'object') {
        if (!pricePaper && dim.pricePaper !== undefined) pricePaper = Number(dim.pricePaper) || 0;
        if (!priceEbook && dim.priceEbook !== undefined) priceEbook = Number(dim.priceEbook) || 0;
        if (!priceCombo && dim.priceCombo !== undefined) priceCombo = Number(dim.priceCombo) || 0;
      }
    } catch {
      // ignore invalid dimensions json
    }
  }

  return { pricePaper, priceEbook, priceCombo };
}

export function getBookBasePriceByFormat(book: BookPricingInput, fmt?: string | null): number {
  const fallbackPrice = Number(book.price) || 0;
  const { pricePaper, priceEbook, priceCombo } = parseDimensionsPrices(book);
  const comboPrice = priceCombo > 0 ? priceCombo : fallbackPrice;
  const bookFmt = String(book.format || 'BOTH').toUpperCase();
  const target = String(fmt || (bookFmt === 'DIGITAL' ? 'DIGITAL' : bookFmt === 'PHYSICAL' ? 'PAPER' : 'BOTH')).toUpperCase();

  if (bookFmt === 'PHYSICAL') {
    return pricePaper > 0 ? pricePaper : fallbackPrice;
  }
  if (bookFmt === 'DIGITAL') {
    return priceEbook > 0 ? priceEbook : fallbackPrice;
  }
  if (target === 'DIGITAL') {
    return priceEbook > 0 ? priceEbook : Math.round(comboPrice * 0.45);
  }
  if (target === 'PAPER' || target === 'PHYSICAL') {
    return pricePaper > 0 ? pricePaper : Math.round(comboPrice * 0.75);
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
      ? Math.max(0, Math.round(basePrice * (1 - Math.min(100, Math.max(0, Number(discount.value || 0))) / 100)))
      : Math.max(0, basePrice - Math.max(0, Number(discount.value || 0)))
    : basePrice;
  return {
    hasDiscount,
    basePrice,
    discountedPrice,
    savings: Math.max(0, basePrice - discountedPrice),
  };
}
