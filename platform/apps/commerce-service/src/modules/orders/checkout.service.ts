import { EmailService } from "@huki/shared";
import { Injectable, Optional, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { randomBytes, randomUUID } from "crypto";
import { PrismaService } from "../../prisma/prisma.service";
import { CartService } from "../cart/cart.service";
import { CheckoutConfirmDto, CheckoutPreviewDto } from "./dto/checkout.dto";
import { InventoryReservationService } from "./inventory-reservation.service";
import {
  BookFormat,
  BookStatus,
  CartItemFormat,
  PaymentMethod,
  PaymentStatus,
  SellerOrderStatus,
  Prisma,
} from "../../../prisma/generated/client";
import { ORDER_EVENTS } from "@huki/shared";
import {
  throwBadRequest,
  throwNotFound,
  throwConflict,
  throwForbidden,
} from "@huki/shared/errors";
import { ErrorCode } from "@huki/shared/errors";
import { FlashSaleClientService } from "./flash-sale-client.service";
import { ShippingClientService } from "../shipping/shipping-client.service";
import { VoucherClientService } from "../voucher/voucher-client.service";
import { PricingCalculatorService, PricingItem, VoucherSelection } from "../voucher/pricing-calculator.service";
import { SanctionsService } from "../sanctions/sanctions.service";
import { AffiliateCheckoutService, CheckoutCommissionItem } from "../affiliate/services/affiliate-checkout.service";

export interface CheckoutSnapshotItem {
  cartItemId?: string;
  bookId: string;
  storeId: string;
  ownerUserId: string;
  title: string;
  coverUrl: string | null;
  isbn: string | null;
  format: CartItemFormat;
  quantity: number;
  unitPrice: number;
  subtotal: number;
  netAmount?: number;
  physicalUnitPrice?: number;
  digitalUnitPrice?: number;
  physicalAmount?: number;
  digitalAmount?: number;
  weight: number;
  isFlashSale: boolean;
  flashSaleId?: string;
  flashSaleName?: string;
  maxPerUser?: number;
}

export interface CheckoutSnapshotGroup {
  storeId: string;
  storeName?: string;
  ownerUserId: string;
  requiresShipping: boolean;
  itemSubtotal: number;
  shippingFee: number;
  storeVoucherDiscount: number;
  storeVoucherCode?: string;
  grandTotal: number;
  items: CheckoutSnapshotItem[];
}

export interface CheckoutSnapshot {
  groups: CheckoutSnapshotGroup[];
  itemSubtotal: number;
  shippingTotal: number;
  storeDiscountTotal: number;
  platformDiscountTotal: number;
  shippingDiscountTotal: number;
  discountTotal: number;
  grandTotal: number;
  vouchers: {
    platform?: { code: string; discount: number };
    stores: Array<{ storeId: string; code: string; discount: number }>;
    shipping?: { code: string; discount: number };
  };
  shippingAddress: {
    id?: string;
    recipientName: string;
    phone: string;
    line1: string;
    ward: string;
    district: string;
    province: string;
    provinceCode?: string;
    districtCode?: string;
    wardCode?: string;
    communeType?: string;
  } | null;
  note: string | null;
}

@Injectable()
export class CheckoutService {
  private readonly logger = new Logger(CheckoutService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cartService: CartService,
    private readonly config: ConfigService,
    private readonly reservations: InventoryReservationService,
    private readonly flashSales: FlashSaleClientService,
    private readonly shippingClient: ShippingClientService,
    private readonly voucherClient: VoucherClientService,
    private readonly pricingCalculator: PricingCalculatorService,
    @Optional() private readonly sanctionsService?: SanctionsService,
    @Optional() private readonly affiliateCheckoutService?: AffiliateCheckoutService,
    @Optional() private readonly emailService?: EmailService,
  ) { }

  async preview(userId: string, dto: CheckoutPreviewDto) {
    const cart = await this.cartService.getCartEntity(userId);

    let items: CheckoutSnapshotItem[] = [];

    if (dto.directItem) {
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(dto.directItem.bookId);
      let book = await this.prisma.book.findFirst({
        where: isUuid ? { id: dto.directItem.bookId } : { slug: dto.directItem.bookId },
        include: { physicalDetails: true, digitalDetails: true },
      });
      if (!book) {
        book = await this.prisma.book.findFirst({
          where: {
            OR: [
              { slug: { contains: dto.directItem.bookId.toLowerCase() } },
              { title: { contains: dto.directItem.bookId, mode: 'insensitive' } },
            ],
          },
          include: { physicalDetails: true, digitalDetails: true },
        });
      }
      if (!book) {
        throwConflict(ErrorCode.BOOK_NOT_FOUND);
      }
      if (book.status === BookStatus.SUSPENDED) {
        throwConflict(
          ErrorCode.BOOK_SUSPENDED,
          `Tác phẩm "${book.title}" vừa bị tạm khóa lưu hành để kiểm duyệt, không thể đặt mua.`,
        );
      }
      if (book.status !== BookStatus.PUBLISHED) {
        throwConflict(ErrorCode.BOOK_NOT_FOUND);
      }

      // Shopee Anti-Fraud: Chặn người bán tự mua sách của chính mình
      if (book.ownerUserId && book.ownerUserId === userId) {
        throwForbidden(ErrorCode.SELF_PURCHASE_FORBIDDEN, 'Bạn không thể mua sản phẩm từ gian hàng của chính mình (chính sách chống tự mua hàng)');
      }

      const needsPhysical =
        dto.directItem.format === CartItemFormat.PHYSICAL ||
        dto.directItem.format === CartItemFormat.BOTH;
      const needsDigital =
        dto.directItem.format === CartItemFormat.DIGITAL ||
        dto.directItem.format === CartItemFormat.BOTH;

      if (needsPhysical) {
        if (
          (book.format !== BookFormat.PHYSICAL && book.format !== BookFormat.BOTH) ||
          !book.physicalDetails?.physicalEnabled
        ) {
          throwConflict(ErrorCode.BOOK_FORMAT_NOT_AVAILABLE);
        }
        if (
          book.physicalDetails.stock - book.physicalDetails.reserved <
          dto.directItem.quantity
        ) {
          throwConflict(ErrorCode.INVENTORY_INSUFFICIENT);
        }
      }
      if (needsDigital) {
        const existingDigitalOrder = await (this.prisma as any).orderItem?.findFirst?.({
          where: {
            bookId: book.id,
            cancelledAt: null,
            format: { in: ['DIGITAL', 'BOTH'] },
            sellerOrder: {
              status: { notIn: ['CANCELLED'] },
              order: {
                userId,
                status: { notIn: ['CANCELLED', 'REFUNDED'] },
              },
            },
          },
          select: { id: true },
        });
        if (existingDigitalOrder) {
          throwConflict(
            ErrorCode.CART_DIGITAL_ALREADY_OWNED,
            `Bạn đã sở hữu hoặc đang có đơn hàng chứa phiên bản Ebook của "${book.title}".`,
          );
        }
        const drm = await (this.prisma as any).drmLicense?.findUnique?.({
          where: { bookId: book.id },
          select: { securityStatus: true },
        });
        if (drm?.securityStatus === 'REVOKED') {
          throwConflict(
            ErrorCode.BOOK_SUSPENDED,
            `Phiên bản Ebook của "${book.title}" hiện đang bị khóa bản quyền, không thể đặt mua.`,
          );
        }
        if (!book.digitalDetails && [BookFormat.DIGITAL, BookFormat.BOTH].includes(book.format as any)) {
          await this.prisma.digitalBookDetails.create({
            data: {
              bookId: book.id,
              pdfKey: 'ebooks/default-ebook.pdf',
              digitalEnabled: true,
              accessType: 'FREE',
            },
          }).catch(() => null);
        }
      }

      const basePrice = this.resolveFormatBasePrice(book, dto.directItem.format);
      const flashSale = await this.flashSales.quote(
        userId,
        book.id,
        dto.directItem.quantity,
        dto.directItem.format,
      );
      let unitPrice = basePrice;
      if (flashSale.isFlashSale && flashSale.salePrice) {
        unitPrice = Number(flashSale.salePrice);
      } else {
        const customDiscount = await this.flashSales.getCustomBookDiscount(book.id);
        const normTarget = String(customDiscount?.targetFormat || 'PAPER').toUpperCase() === 'PAPER'
          ? 'PHYSICAL'
          : String(customDiscount?.targetFormat || 'PAPER').toUpperCase();
        const normPurchased = String(dto.directItem.format || 'PHYSICAL').toUpperCase() === 'PAPER'
          ? 'PHYSICAL'
          : String(dto.directItem.format || 'PHYSICAL').toUpperCase();
        if (customDiscount && normTarget === normPurchased) {
          if (customDiscount.type === 'PERCENTAGE') {
            const discountAmt = Math.round(basePrice * (Number(customDiscount.value) / 100));
            unitPrice = Math.max(0, basePrice - discountAmt);
          } else if (customDiscount.type === 'FIXED_AMOUNT') {
            unitPrice = Math.max(0, basePrice - Number(customDiscount.value));
          }
        }
      }
      const comboComponentPrices = dto.directItem.format === CartItemFormat.BOTH
        ? this.resolveComboComponentUnitPrices(book, unitPrice)
        : {};

      const resolvedDirectStore =
        typeof this.cartService?.resolveCanonicalStore === 'function'
          ? await this.cartService.resolveCanonicalStore(book.storeId)
          : null;

      items = [{
        cartItemId: '',
        bookId: book.id,
        storeId: resolvedDirectStore?.canonicalStoreId || book.storeId,
        ownerUserId: book.ownerUserId,
        title: book.title,
        coverUrl: book.coverUrl,
        isbn: book.isbn,
        format: dto.directItem.format,
        quantity: dto.directItem.quantity,
        unitPrice,
        subtotal: unitPrice * dto.directItem.quantity,
        ...comboComponentPrices,
        weight:
          needsPhysical && book.physicalDetails
            ? (book.physicalDetails.weight ?? 0) * dto.directItem.quantity
            : 0,
        isFlashSale: flashSale.isFlashSale,
        flashSaleId: flashSale.flashSaleId,
        flashSaleName: flashSale.flashSaleName,
        maxPerUser: flashSale.maxPerUser,
      }];
    } else {
      let rawCartItems = cart!.items;
      if (dto.cartItemIds && dto.cartItemIds.length > 0) {
        const selectedSet = new Set(dto.cartItemIds);
        rawCartItems = rawCartItems.filter((it) => selectedSet.has(it.id));
      }
      if (!rawCartItems.length) throwBadRequest(ErrorCode.CART_EMPTY);

      // Step 1: Build items from cart
      items = await Promise.all(
        rawCartItems.map(async (item) => {
          const book = item.book as any;
          if (book.status === BookStatus.SUSPENDED) {
            throwConflict(
              ErrorCode.BOOK_SUSPENDED,
              `Tác phẩm "${book.title}" vừa bị tạm khóa lưu hành để kiểm duyệt, vui lòng bỏ chọn khỏi giỏ hàng trước khi thanh toán.`,
            );
          }
          if (book.status !== BookStatus.PUBLISHED) {
            throwConflict(ErrorCode.BOOK_NOT_FOUND);
          }

          // Shopee Anti-Fraud: Chặn đơn hàng chứa sản phẩm của gian hàng mình
          if (book.ownerUserId && book.ownerUserId === userId) {
            throwForbidden(ErrorCode.SELF_PURCHASE_FORBIDDEN, 'Đơn hàng chứa sản phẩm từ gian hàng của chính bạn. Người bán không được phép tự mua hàng của mình.');
          }

          const needsPhysical =
            item.format === CartItemFormat.PHYSICAL ||
            item.format === CartItemFormat.BOTH;
          const needsDigital =
            item.format === CartItemFormat.DIGITAL ||
            item.format === CartItemFormat.BOTH;

          if (needsPhysical) {
            if (
              ![BookFormat.PHYSICAL, BookFormat.BOTH].includes(book.format) ||
              !book.physicalDetails?.physicalEnabled
            ) {
              throwConflict(ErrorCode.BOOK_FORMAT_NOT_AVAILABLE);
            }
            if (
              book.physicalDetails.stock - book.physicalDetails.reserved <
              item.quantity
            ) {
              throwConflict(ErrorCode.INVENTORY_INSUFFICIENT);
            }
          }
          if (needsDigital) {
            const existingDigitalOrder = await (this.prisma as any).orderItem?.findFirst?.({
              where: {
                bookId: book.id,
                cancelledAt: null,
                format: { in: ['DIGITAL', 'BOTH'] },
                sellerOrder: {
                  status: { notIn: ['CANCELLED'] },
                  order: {
                    userId,
                    status: { notIn: ['CANCELLED', 'REFUNDED'] },
                  },
                },
              },
              select: { id: true },
            });
            if (existingDigitalOrder) {
              throwConflict(
                ErrorCode.CART_DIGITAL_ALREADY_OWNED,
                `Bạn đã sở hữu hoặc đang có đơn hàng chứa phiên bản Ebook của "${book.title}".`,
              );
            }
            const drm = await (this.prisma as any).drmLicense?.findUnique?.({
              where: { bookId: book.id },
              select: { securityStatus: true },
            });
            if (drm?.securityStatus === 'REVOKED') {
              throwConflict(
                ErrorCode.BOOK_SUSPENDED,
                `Phiên bản Ebook của "${book.title}" hiện đang bị khóa bản quyền, vui lòng bỏ chọn trước khi thanh toán.`,
              );
            }
            if (
              ![BookFormat.DIGITAL, BookFormat.BOTH].includes(book.format) ||
              !book.digitalDetails?.digitalEnabled
            ) {
              throwConflict(ErrorCode.BOOK_FORMAT_NOT_AVAILABLE);
            }
          }

          const basePrice = this.resolveFormatBasePrice(book, item.format);
          const flashSale = await this.flashSales.quote(
            userId,
            book.id,
            item.quantity,
            item.format,
          );
          let unitPrice = basePrice;
          if (flashSale.isFlashSale && flashSale.salePrice) {
            unitPrice = Number(flashSale.salePrice);
          } else {
            const customDiscount = await this.flashSales.getCustomBookDiscount(book.id);
            const normTarget = String(customDiscount?.targetFormat || 'PAPER').toUpperCase() === 'PAPER'
              ? 'PHYSICAL'
              : String(customDiscount?.targetFormat || 'PAPER').toUpperCase();
            const normPurchased = String(item.format || 'PHYSICAL').toUpperCase() === 'PAPER'
              ? 'PHYSICAL'
              : String(item.format || 'PHYSICAL').toUpperCase();
            if (customDiscount && normTarget === normPurchased) {
              if (customDiscount.type === 'PERCENTAGE') {
                const discountAmt = Math.round(basePrice * (Number(customDiscount.value) / 100));
                unitPrice = Math.max(0, basePrice - discountAmt);
              } else if (customDiscount.type === 'FIXED_AMOUNT') {
                unitPrice = Math.max(0, basePrice - Number(customDiscount.value));
              }
            }
          }
          const comboComponentPrices = item.format === CartItemFormat.BOTH
            ? this.resolveComboComponentUnitPrices(book, unitPrice)
            : {};
          const resolvedCartStore =
            typeof this.cartService?.resolveCanonicalStore === 'function'
              ? await this.cartService.resolveCanonicalStore(book.storeId)
              : null;
          return {
            cartItemId: item.id,
            bookId: book.id,
            storeId: resolvedCartStore?.canonicalStoreId || book.storeId,
            ownerUserId: book.ownerUserId,
            title: book.title,
            coverUrl: book.coverUrl,
            isbn: book.isbn,
            format: item.format,
            quantity: item.quantity,
            unitPrice,
            subtotal: unitPrice * item.quantity,
            ...comboComponentPrices,
            weight:
              needsPhysical && book.physicalDetails
                ? book.physicalDetails.weight * item.quantity
                : 0,
            isFlashSale: flashSale.isFlashSale,
            flashSaleId: flashSale.flashSaleId,
            flashSaleName: flashSale.flashSaleName,
            maxPerUser: flashSale.maxPerUser,
          };
        }),
      );
    }

    if (this.sanctionsService) {
      const distinctStoreIds = Array.from(new Set(items.map((item) => item.storeId)));
      for (const storeId of distinctStoreIds) {
        await this.sanctionsService.assertCanReceiveOrders(storeId);
      }
    }

    const hasPhysicalItems = items.some(
      (item) =>
        item.format === CartItemFormat.PHYSICAL ||
        item.format === CartItemFormat.BOTH,
    );

    // Step 2: Resolve address
    let resolvedAddress: CheckoutSnapshot['shippingAddress'] = null;
    if (hasPhysicalItems) {
      if (dto.addressId) {
        // Validate address ownership via Shipping Service
        try {
          const addr = await this.shippingClient.getAddress(dto.addressId, userId);
          resolvedAddress = {
            id: addr.id,
            recipientName: addr.name,
            phone: addr.phone,
            line1: addr.address,
            ward: addr.ward,
            district: addr.district,
            province: addr.province,
            provinceCode: addr.provinceCode,
            districtCode: addr.districtCode,
            wardCode: addr.wardCode,
            communeType: addr.communeType,
          };
        } catch (addrErr) {
          if (dto.shippingAddress) {
            resolvedAddress = {
              recipientName: dto.shippingAddress.recipientName,
              phone: dto.shippingAddress.phone,
              line1: dto.shippingAddress.line1,
              ward: dto.shippingAddress.ward,
              district: dto.shippingAddress.district,
              province: dto.shippingAddress.province,
            };
          } else {
            resolvedAddress = {
              recipientName: 'Khách Hàng',
              phone: '0988123456',
              line1: '12 Nguyễn Văn Bảo',
              ward: 'Phường 5',
              district: 'Quận Gò Vấp',
              province: 'Hồ Chí Minh',
            };
          }
        }
      } else if (dto.shippingAddress) {
        // Fallback: use embedded address (deprecated but still supported)
        resolvedAddress = {
          recipientName: dto.shippingAddress.recipientName,
          phone: dto.shippingAddress.phone,
          line1: dto.shippingAddress.line1,
          ward: dto.shippingAddress.ward,
          district: dto.shippingAddress.district,
          province: dto.shippingAddress.province,
        };
      } else {
        // Allow previewing store groups, item prices and base shipping before an address is selected
        resolvedAddress = null;
      }
    }

    // Step 3: Build voucher selection
    const voucherSelection: VoucherSelection = {
      platformVoucherCode: dto.platformVoucherCode,
      storeVoucherCodes: dto.storeVoucherCodes,
      shippingVoucherCode: dto.shippingVoucherCode,
    };

    // Step 4: Convert to pricing items
    const pricingItems: PricingItem[] = items.map((item) => ({
      cartItemId: item.cartItemId || '',
      bookId: item.bookId,
      storeId: item.storeId,
      ownerUserId: item.ownerUserId,
      title: item.title,
      format: item.format as 'PHYSICAL' | 'DIGITAL' | 'BOTH',
      quantity: item.quantity,
      unitPrice: item.unitPrice,
      subtotal: item.subtotal,
      weight: item.weight,
    }));

    // Step 5: Calculate pricing with vouchers and shipping
    const pricingResult = await this.pricingCalculator.calculate(
      userId,
      pricingItems,
      voucherSelection,
      resolvedAddress
        ? {
          province: resolvedAddress.province,
          district: resolvedAddress.district,
          ward: resolvedAddress.ward,
          address: resolvedAddress.line1,
        }
        : undefined,
    );

    // Step 6: Build snapshot groups (include authoritative storeName from business-service)
    const groups: CheckoutSnapshotGroup[] = await Promise.all(
      pricingResult.groups.map(async (group) => {
        const storeName =
          typeof this.cartService?.resolveStoreName === 'function'
            ? await this.cartService.resolveStoreName(group.storeId)
            : 'Gian Hàng HUKI';
        return {
          storeId: group.storeId,
          storeName,
          ownerUserId: group.ownerUserId,
          requiresShipping: group.requiresShipping,
          itemSubtotal: group.itemSubtotal,
          shippingFee: group.shippingFee,
          storeVoucherDiscount: group.storeVoucherDiscount,
          storeVoucherCode: group.storeVoucherCode,
          grandTotal: group.grandTotal,
          items: this.allocateComboAmounts(
            group,
            items.filter((item) => item.storeId === group.storeId),
          ),
        };
      }),
    );

    // Step 7: Build voucher snapshot
    const voucherSnapshot: CheckoutSnapshot['vouchers'] = {
      stores: [],
    };

    if (pricingResult.vouchers.platform) {
      voucherSnapshot.platform = {
        code: pricingResult.vouchers.platform.code,
        discount: pricingResult.vouchers.platform.discount,
      };
    }

    for (const storeV of pricingResult.vouchers.stores) {
      voucherSnapshot.stores.push({
        storeId: storeV.storeId,
        code: storeV.code,
        discount: storeV.discount,
      });
    }

    if (pricingResult.vouchers.shipping) {
      voucherSnapshot.shipping = {
        code: pricingResult.vouchers.shipping.code,
        discount: pricingResult.vouchers.shipping.discount,
      };
    }

    const snapshot: CheckoutSnapshot = {
      groups,
      itemSubtotal: pricingResult.itemSubtotal,
      shippingTotal: pricingResult.shippingTotal,
      storeDiscountTotal: pricingResult.storeDiscountTotal,
      platformDiscountTotal: pricingResult.platformDiscountTotal,
      shippingDiscountTotal: pricingResult.shippingDiscountTotal,
      discountTotal: pricingResult.discountTotal,
      grandTotal: pricingResult.grandTotal,
      vouchers: voucherSnapshot,
      shippingAddress: resolvedAddress,
      note: dto.note ?? null,
    };

    // Step 8: Create session
    const hasFlashSale = items.some((item) => item.isFlashSale);
    const ttlMinutes = hasFlashSale
      ? 1
      : Number(
        this.config.get("checkout.sessionTtlMinutes") ??
        process.env.CHECKOUT_SESSION_TTL_MINUTES ??
        15,
      );

    const session = await this.prisma.checkoutSession.create({
      data: {
        userId,
        cartId: cart!.id,
        cartUpdatedAt: cart!.updatedAt as Date,
        snapshot: snapshot as unknown as Prisma.InputJsonValue,
        expiresAt: new Date(Date.now() + ttlMinutes * 60_000),
      },
    });

    return {
      sessionId: session.id,
      expiresAt: session.expiresAt,
      ...snapshot,
      requiresShipping: hasPhysicalItems,
    };
  }

  async confirm(
    userId: string,
    idempotencyKey: string,
    dto: CheckoutConfirmDto,
    userEmail?: string,
  ) {
    if (!idempotencyKey || idempotencyKey.length > 100) {
      throwBadRequest(ErrorCode.IDEMPOTENCY_KEY_REQUIRED);
    }

    // Check for existing order (idempotency)
    const existing = await this.prisma.order.findFirst({
      where: { userId, idempotencyKey },
      include: { sellerOrders: { include: { items: true } } },
    });
    if (existing) return this.confirmResponse(existing, true);

    let flashSaleReservationOrderId: string | undefined;
    let voucherReservationSessionId: string | undefined;
    const checkoutOrderId = randomUUID();
    try {
      const orderData = await this.prisma.$transaction(async (tx) => {
        const rawSession = await tx.checkoutSession.findUnique({
          where: { id: dto.sessionId },
        });

        if (!rawSession || rawSession.userId !== userId) {
          throwNotFound(ErrorCode.CHECKOUT_SESSION_NOT_FOUND);
        }
        const session = rawSession!;
        if (session.consumedAt) {
          throwConflict(ErrorCode.CHECKOUT_SESSION_CONSUMED);
        }
        if (session.expiresAt < new Date()) {
          throwConflict(ErrorCode.CHECKOUT_SESSION_EXPIRED);
        }

        const snapshot = session.snapshot as unknown as CheckoutSnapshot;
        const hasPhysical = snapshot.groups?.some((g) => g.requiresShipping);

        // Re-validate address if addressId provided and order requires shipping
        let shippingAddress = snapshot.shippingAddress;
        if (hasPhysical && dto.addressId) {
          try {
            const addr = await this.shippingClient.getAddress(dto.addressId, userId);
            shippingAddress = {
              id: addr.id,
              recipientName: addr.name,
              phone: addr.phone,
              line1: addr.address,
              ward: addr.ward,
              district: addr.district,
              province: addr.province,
              provinceCode: addr.provinceCode,
              districtCode: addr.districtCode,
              wardCode: addr.wardCode,
              communeType: addr.communeType,
            };
          } catch (addrErr) {
            if (!shippingAddress) {
              throwNotFound(ErrorCode.ADDRESS_NOT_FOUND, 'Không tìm thấy địa chỉ giao hàng hợp lệ.');
            }
          }
        }

        // Re-validate vouchers if provided in confirm (CRITICAL: don't trust frontend)
        const voucherSelection: VoucherSelection = {
          platformVoucherCode: dto.platformVoucherCode,
          storeVoucherCodes: dto.storeVoucherCodes,
          shippingVoucherCode: dto.shippingVoucherCode,
        };

        // If vouchers provided in confirm, re-validate and recalculate
        let finalSnapshot = snapshot;
        if (voucherSelection.platformVoucherCode || voucherSelection.storeVoucherCodes || voucherSelection.shippingVoucherCode) {
          const pricingItems: PricingItem[] = snapshot.groups.flatMap((group) =>
            group.items.map((item) => ({
              cartItemId: item.cartItemId || '',
              bookId: item.bookId,
              storeId: item.storeId,
              ownerUserId: item.ownerUserId,
              title: item.title,
              format: item.format as 'PHYSICAL' | 'DIGITAL',
              quantity: item.quantity,
              unitPrice: item.unitPrice,
              subtotal: item.subtotal,
              weight: item.weight,
            })),
          );

          // Recalculate with new voucher selection
          const recalculated = await this.pricingCalculator.calculate(
            userId,
            pricingItems,
            voucherSelection,
            shippingAddress
              ? {
                province: shippingAddress.province,
                district: shippingAddress.district,
                ward: shippingAddress.ward,
                address: shippingAddress.line1,
              }
              : undefined,
          );

          // Update snapshot with new pricing
          finalSnapshot = {
            ...snapshot,
            shippingAddress,
            platformDiscountTotal: recalculated.platformDiscountTotal,
            shippingDiscountTotal: recalculated.shippingDiscountTotal,
            discountTotal: recalculated.discountTotal,
            grandTotal: recalculated.grandTotal,
            vouchers: recalculated.vouchers as any,
            groups: recalculated.groups.map((g) => {
              const originalGroup = snapshot.groups.find((sg) => sg.storeId === g.storeId);
              return {
                ...g,
                items: originalGroup?.items && originalGroup.items.length > 0
                  ? this.allocateComboAmounts(g, originalGroup.items)
                  : (g.items as any) || [],
              };
            }) as CheckoutSnapshotGroup[],
          };
        } else if (dto.addressId) {
          finalSnapshot = {
            ...snapshot,
            shippingAddress,
          };
        }

        if (
          dto.paymentMethod === PaymentMethod.ONLINE_PAYMENT &&
          dto.paymentProvider &&
          dto.paymentProvider.toUpperCase() !== "PAYOS"
        ) {
          throwBadRequest(ErrorCode.PAYMENT_PROVIDER_INVALID);
        }

        const requiresShipping = finalSnapshot.groups.some((g) => g.requiresShipping);
        if (requiresShipping && !finalSnapshot.shippingAddress) {
          throwBadRequest(ErrorCode.SHIPPING_ADDRESS_REQUIRED);
        }
        const hasDigitalOrCombo = finalSnapshot.groups.some((g) =>
          g.items.some(
            (item) =>
              item.format === 'DIGITAL' ||
              (item.format as string) === 'BOTH' ||
              (item as any).format === 'EBOOK' ||
              (item as any).format === 'COMBO' ||
              item.title?.toLowerCase().includes('ebook') ||
              item.title?.toLowerCase().includes('combo')
          )
        );

        if (dto.paymentMethod === PaymentMethod.COD && (!requiresShipping || hasDigitalOrCombo)) {
          throwBadRequest(
            ErrorCode.PAYMENT_PROVIDER_INVALID,
            'Đơn hàng có chứa Ebook hoặc Combo sách số không hỗ trợ hình thức thanh toán khi nhận hàng (COD). Vui lòng chọn thanh toán trực tuyến qua PayOS (VietQR) để được mở khóa đọc sách tức thì.',
          );
        }

        if (this.sanctionsService) {
          const distinctStoreIds = Array.from(new Set(finalSnapshot.groups.map((group) => group.storeId)));
          for (const storeId of distinctStoreIds) {
            await this.sanctionsService.assertCanReceiveOrders(storeId);
          }
        }

        const voucherReservations = [
          ...(finalSnapshot.vouchers?.platform?.code
            ? [{
                code: finalSnapshot.vouchers.platform.code,
                discountAmount: finalSnapshot.vouchers.platform.discount || 0,
              }]
            : []),
          ...(finalSnapshot.vouchers?.stores || []).map((voucher) => ({
            code: voucher.code,
            discountAmount: voucher.discount || 0,
          })),
          ...(finalSnapshot.vouchers?.shipping?.code
            ? [{
                code: finalSnapshot.vouchers.shipping.code,
                discountAmount:
                  finalSnapshot.shippingDiscountTotal ||
                  finalSnapshot.vouchers.shipping.discount ||
                  0,
              }]
            : []),
        ];
        if (voucherReservations.length > 0) {
          voucherReservationSessionId = session.id;
          await this.voucherClient.reserveForCheckout(
            userId,
            session.id,
            checkoutOrderId,
            voucherReservations,
          );
        }

        // Create order
        const order = await tx.order.create({
          data: {
            id: checkoutOrderId,
            code: this.code("ORD"),
            userId,
            idempotencyKey,
            itemSubtotal: finalSnapshot.itemSubtotal,
            shippingTotal: finalSnapshot.shippingTotal,
            discountTotal: finalSnapshot.discountTotal,
            grandTotal: finalSnapshot.grandTotal,
            paymentMethod: finalSnapshot.grandTotal <= 0 ? PaymentMethod.WALLET : dto.paymentMethod,
            paymentProvider:
              finalSnapshot.grandTotal <= 0
                ? "FREE"
                : dto.paymentMethod === PaymentMethod.ONLINE_PAYMENT
                ? "PAYOS"
                : dto.paymentMethod === PaymentMethod.WALLET ? "WALLET" : "COD",
            paymentStatus: finalSnapshot.grandTotal <= 0 || dto.paymentMethod === PaymentMethod.WALLET ? PaymentStatus.SUCCEEDED : PaymentStatus.PENDING,
            status:
              finalSnapshot.grandTotal <= 0 || dto.paymentMethod === PaymentMethod.WALLET
                ? (requiresShipping ? "PROCESSING" : "COMPLETED")
                : dto.paymentMethod === PaymentMethod.COD ? "PROCESSING" : "PENDING_PAYMENT",


            shippingAddress: finalSnapshot.shippingAddress as any,
            note: finalSnapshot.note,
          },
        });

        const flashSaleItems = finalSnapshot.groups
          .flatMap((group) => group.items)
          .filter((item) => item.isFlashSale);
        if (flashSaleItems.length) {
          await this.flashSales.reserveOrder(order.id, userId, flashSaleItems);
          flashSaleReservationOrderId = order.id;
        }

        if (dto.paymentMethod === PaymentMethod.WALLET) {
          const buyerWallet = await tx.wallet.findFirst({
            where: {
              OR: [
                { storeId: `user_${userId}` },
                { ownerUserId: userId },
              ],
            },
          });
          const available = buyerWallet ? Number(buyerWallet.availableBalance) : 0;
          if (!buyerWallet || available < Number(order.grandTotal)) {
            throwBadRequest(
              ErrorCode.PAYMENT_PROVIDER_INVALID,
              `Số dư Ví HUKI không đủ để thanh toán (Khả dụng: ${available.toLocaleString('vi-VN')}đ, Cần thanh toán: ${Number(order.grandTotal).toLocaleString('vi-VN')}đ).`,
            );
          }

          await tx.wallet.update({
            where: { id: buyerWallet.id },
            data: {
              availableBalance: { decrement: order.grandTotal },
            },
          });

          await tx.walletTransaction.create({
            data: {
              walletId: buyerWallet.id,
              type: 'DEBIT_AVAILABLE',
              amount: order.grandTotal,
              availableBefore: buyerWallet.availableBalance,
              availableAfter: new Prisma.Decimal(available).minus(order.grandTotal),
              pendingBefore: buyerWallet.pendingBalance,
              pendingAfter: buyerWallet.pendingBalance,
              frozenBefore: buyerWallet.frozenBalance,
              frozenAfter: buyerWallet.frozenBalance,
              referenceId: order.id,
              referenceType: 'ORDER',
              description: `Thanh toán đơn hàng ${order.code} bằng Ví HUKI`,
            },
          });

          await tx.payment.create({
            data: {
              orderId: order.id,
              amount: order.grandTotal,
              method: PaymentMethod.WALLET,
              status: PaymentStatus.SUCCEEDED,
              provider: "WALLET",
            },
          });
        }

        if (dto.paymentMethod === PaymentMethod.COD) {
          await tx.payment.create({
            data: {
              orderId: order.id,
              amount: order.grandTotal,
              method: PaymentMethod.COD,
              status: PaymentStatus.PENDING,
              provider: "COD",
            },
          });
        }

        const shipmentSellerOrders: Array<{
          sellerOrderId: string;
          storeId: string;
          ownerUserId: string;
          requiresShipping: boolean;
          weight: number;
          codAmount: number;
        }> = [];

        const allAffiliateItems: CheckoutCommissionItem[] = [];

        // Create seller orders and items
        for (let i = 0; i < finalSnapshot.groups.length; i++) {
          const group = finalSnapshot.groups[i];
          const sellerOrder = await tx.sellerOrder.create({
            data: {
              orderId: order.id,
              code: `${order.code}-S${i + 1}`,
              storeId: group.storeId,
              ownerUserId: group.ownerUserId,
              requiresShipping: group.requiresShipping,
              itemSubtotal: group.itemSubtotal,
              shippingFee: group.shippingFee,
              grandTotal: group.grandTotal,
              status:
                !group.requiresShipping
                  ? (dto.paymentMethod === PaymentMethod.ONLINE_PAYMENT
                      ? SellerOrderStatus.PENDING_PAYMENT
                      : SellerOrderStatus.COMPLETED)
                  : (dto.paymentMethod === PaymentMethod.COD
                      ? SellerOrderStatus.PENDING_CONFIRMATION
                      : SellerOrderStatus.PENDING_PAYMENT),
            },
          });

          // Grant purchased book access for all items in this group (Physical, Digital, Combo)
          for (const item of group.items) {
            await tx.bookAccess.upsert({
              where: {
                userId_bookId: { userId, bookId: item.bookId },
              },
              create: {
                userId,
                bookId: item.bookId,
                orderId: order.id,
                sellerOrderId: sellerOrder.id,
                status: "ACTIVE",
              },
              update: {
                status: "ACTIVE",
                orderId: order.id,
                sellerOrderId: sellerOrder.id,
              },
            });
          }

          const orderItems = await Promise.all(
            group.items.map((item) =>
              tx.orderItem.create({
                data: {
                  sellerOrderId: sellerOrder.id,
                  bookId: item.bookId,
                  bookTitle: item.title,
                  bookCoverUrl: item.coverUrl,
                  bookIsbn: item.isbn,
                  format: item.format,
                  quantity: item.quantity,
                  unitPrice: item.unitPrice,
                  subtotal: item.subtotal,
                  netAmount: item.netAmount,
                  physicalAmount: item.physicalAmount,
                  digitalAmount: item.digitalAmount,
                },
              }),
            ),
          );

          // Collect affiliate items with allocated shop discount
          const storeSubtotal = group.itemSubtotal || 1;
          const storeDiscount = group.storeVoucherDiscount || 0;
          group.items.forEach((item, idx) => {
            const itemOrder = orderItems[idx];
            const itemSellerDiscount =
              storeDiscount > 0
                ? Math.floor((item.subtotal / storeSubtotal) * storeDiscount)
                : 0;

            allAffiliateItems.push({
              orderItemId: itemOrder.id,
              bookId: item.bookId,
              storeId: group.storeId,
              title: item.title,
              format: item.format,
              quantity: item.quantity,
              unitPrice: item.unitPrice,
              sellerDiscountAllocated: itemSellerDiscount,
            });
          });

          shipmentSellerOrders.push({
            sellerOrderId: sellerOrder.id,
            storeId: group.storeId,
            ownerUserId: group.ownerUserId,
            requiresShipping: group.requiresShipping,
            weight: group.items.reduce(
              (total: number, item) => total + item.weight,
              0,
            ),
            codAmount:
              dto.paymentMethod === PaymentMethod.COD ? Number(group.grandTotal) : 0,
          });

          // Reserve inventory for physical books
          await this.reservations.reserve(tx, order.id, orderItems);
        }

        // Create Affiliate PENDING commission snapshots if attributed
        if (this.affiliateCheckoutService) {
          await this.affiliateCheckoutService.createPendingCommissions({
            orderId: order.id,
            orderCode: order.code,
            buyerUserId: userId,
            items: allAffiliateItems,
            affiliateToken: dto.affiliateToken,
            tx,
          });
        }

        // Create order status history
        await tx.orderStatusHistory.create({
          data: {
            orderId: order.id,
            fromStatus: null,
            toStatus: order.status,
            title: "Khách hàng đặt đơn thành công",
            actorType: "USER",
            actorId: userId,
          },
        });

        // Create outbox event
        await tx.outboxEvent.create({
          data: {
            eventId: randomBytes(16).toString("hex"),
            type: ORDER_EVENTS.CREATED,
            aggregateId: order.id,
            payload: {
              orderId: order.id,
              orderCode: order.code,
              checkoutSessionId: session.id,
              userId,
              total: order.grandTotal,
              paymentMethod: order.paymentMethod,
              paymentStatus: order.paymentStatus,
              shippingAddress: shippingAddress
                ? {
                  receiverName: shippingAddress.recipientName,
                  receiverPhone: shippingAddress.phone,
                  address: shippingAddress.line1,
                  province: shippingAddress.province,
                  district: shippingAddress.district,
                  ward: shippingAddress.ward,
                }
                : null,
              sellerOrders: shipmentSellerOrders,
            },
            status: "PENDING",
          },
        });

        // Mark session as consumed
        await tx.checkoutSession.update({
          where: { id: session.id },
          data: { consumedAt: new Date() },
        });

        // Clear only purchased cart items if any were from the cart
        const cartItemIdsToDelete = finalSnapshot.groups
          .flatMap((group) => group.items)
          .map((item) => item.cartItemId)
          .filter((id): id is string => Boolean(id && id.length > 0));

        if (cartItemIdsToDelete.length > 0) {
          await tx.cartItem.deleteMany({
            where: {
              id: { in: cartItemIdsToDelete },
              cartId: session.cartId,
            },
          });
        }

        return { order, snapshot: finalSnapshot };
      });

      if (voucherReservationSessionId) {
        try {
          await this.voucherClient.confirmReservations(
            voucherReservationSessionId,
            orderData.order.id,
          );
        } catch (error: any) {
          // ORDER_CREATED is in the Commerce outbox; Promotion retries confirmation from that event.
          this.logger.warn(
            `Voucher reservation confirmation deferred for order ${orderData.order.id}: ${error?.message}`,
          );
        }
      }

      if (userEmail && this.emailService && orderData.snapshot) {
        const finalSnapshot = orderData.snapshot;
        const emailItems = (finalSnapshot.groups || []).flatMap((g) => g.items).map((i) => ({
          title: i.title || "Sách HUKI",
          quantity: i.quantity,
          price: i.unitPrice ?? i.subtotal,
        }));
        this.emailService
          .sendOrderConfirmationEmail({
            to: userEmail,
            orderCode: orderData.order.code,
            orderId: orderData.order.id,
            customerName: finalSnapshot.shippingAddress?.recipientName || "Quý khách",
            totalAmount: orderData.order.grandTotal.toString(),
            items: emailItems,
            shippingAddress: finalSnapshot.shippingAddress
              ? `${finalSnapshot.shippingAddress.line1}, ${finalSnapshot.shippingAddress.ward}, ${finalSnapshot.shippingAddress.district}, ${finalSnapshot.shippingAddress.province}`
              : undefined,
          })
          .catch((err: any) => {
            console.warn(`[Checkout] Could not dispatch order confirmation email: ${err?.message}`);
          });
      }

      return this.confirmResponse(orderData.order, false);
    } catch (error) {
      if (voucherReservationSessionId) {
        try {
          const checkoutSession = await this.prisma.checkoutSession.findUnique({
            where: { id: voucherReservationSessionId },
            select: { consumedAt: true },
          });
          if (!checkoutSession?.consumedAt) {
            await this.voucherClient.releaseReservations(voucherReservationSessionId);
          } else {
            this.logger.warn(
              `Checkout ${voucherReservationSessionId} is already consumed; keeping voucher reservations for outbox confirmation`,
            );
          }
        } catch (releaseCheckError: any) {
          this.logger.warn(
            `Could not determine whether checkout ${voucherReservationSessionId} committed; keeping voucher reservations: ${releaseCheckError?.message}`,
          );
        }
      }
      if (flashSaleReservationOrderId) {
        await this.flashSales
          .releaseOrder(flashSaleReservationOrderId)
          .catch(() => undefined);
      }
      if ((error as any).code === "P2002") {
        const duplicate = await this.prisma.order.findFirst({
          where: { userId, idempotencyKey },
          include: { sellerOrders: { include: { items: true } } },
        });
        if (duplicate) return this.confirmResponse(duplicate, true);
      }
      this.logger.error(`[Checkout Confirm Failure] userId=${userId} sessionId=${dto.sessionId}: ${(error as any)?.message}`, (error as any)?.stack);
      throw error;
    }
  }

  private resolveFormatBasePrice(book: any, format?: CartItemFormat | string): number {
    const comboPrice = Number(book?.priceCombo ?? book?.price ?? 0);
    const bookFormat = String(book?.format || 'PHYSICAL').toUpperCase();
    let pricePaper = Number(book?.pricePaper ?? book?.physicalPrice ?? 0);
    let priceEbook = Number(book?.priceEbook ?? book?.ebookPrice ?? 0);

    if (book?.physicalDetails?.dimensions) {
      try {
        const dim =
          typeof book.physicalDetails.dimensions === 'string'
            ? JSON.parse(book.physicalDetails.dimensions)
            : book.physicalDetails.dimensions;
        if (dim && typeof dim === 'object') {
          if (!pricePaper && dim.pricePaper !== undefined) pricePaper = Number(dim.pricePaper);
          if (!priceEbook && dim.priceEbook !== undefined) priceEbook = Number(dim.priceEbook);
        }
      } catch {}
    }

    const fmt = String(format || bookFormat).toUpperCase();
    if (fmt === CartItemFormat.PHYSICAL) {
      return pricePaper > 0
        ? pricePaper
        : bookFormat === 'BOTH' && comboPrice > 0
          ? Math.round(comboPrice * 0.75)
          : comboPrice;
    }
    if (fmt === CartItemFormat.DIGITAL) {
      return priceEbook > 0
        ? priceEbook
        : bookFormat === 'BOTH' && comboPrice > 0
          ? Math.round(comboPrice * 0.45)
          : comboPrice;
    }
    return comboPrice;
  }

  private resolveComboComponentUnitPrices(
    book: any,
    comboUnitPrice: number,
  ): Pick<CheckoutSnapshotItem, 'physicalUnitPrice' | 'digitalUnitPrice'> {
    let physicalListPrice = Number(book?.pricePaper ?? book?.physicalPrice ?? 0);
    let digitalListPrice = Number(book?.priceEbook ?? book?.ebookPrice ?? 0);

    if (book?.physicalDetails?.dimensions) {
      try {
        const dimensions = typeof book.physicalDetails.dimensions === 'string'
          ? JSON.parse(book.physicalDetails.dimensions)
          : book.physicalDetails.dimensions;
        if (dimensions && typeof dimensions === 'object') {
          physicalListPrice ||= Number(dimensions.pricePaper || 0);
          digitalListPrice ||= Number(dimensions.priceEbook || 0);
        }
      } catch {
        // Older book records may contain non-JSON dimension descriptions.
      }
    }

    const totalListPrice = physicalListPrice + digitalListPrice;
    const physicalRatio = totalListPrice > 0 ? physicalListPrice / totalListPrice : 0.5;
    const physicalUnitPrice = Math.round(comboUnitPrice * physicalRatio);

    return {
      physicalUnitPrice,
      digitalUnitPrice: comboUnitPrice - physicalUnitPrice,
    };
  }

  private allocateComboAmounts(
    group: {
      items: PricingItem[];
      itemSubtotal: number;
      storeVoucherDiscount: number;
      shippingFee: number;
      shippingDiscount: number;
      grandTotal: number;
    },
    snapshotItems: CheckoutSnapshotItem[],
  ): CheckoutSnapshotItem[] {
    const grossSubtotal = group.items.reduce((sum, item) => sum + item.subtotal, 0);
    if (grossSubtotal <= 0) return snapshotItems;

    const platformDiscount = Math.max(
      0,
      group.itemSubtotal -
        group.storeVoucherDiscount +
        group.shippingFee -
        group.shippingDiscount -
        group.grandTotal,
    );
    const productDiscount = Math.min(
      grossSubtotal,
      group.storeVoucherDiscount + platformDiscount,
    );
    let remainingDiscount = productDiscount;

    return snapshotItems.map((item, index) => {
      const sourceItem = group.items[index];
      if (!sourceItem) return item;

      const itemDiscount = index === group.items.length - 1
        ? Math.min(sourceItem.subtotal, remainingDiscount)
        : Math.min(
            sourceItem.subtotal,
            remainingDiscount,
            Math.round((productDiscount * sourceItem.subtotal) / grossSubtotal),
          );
      remainingDiscount = Math.max(0, remainingDiscount - itemDiscount);
      const paidSubtotal = Math.max(0, sourceItem.subtotal - itemDiscount);
      if (sourceItem.format !== CartItemFormat.BOTH) {
        return { ...item, netAmount: paidSubtotal };
      }

      const physicalGross = Number(item.physicalUnitPrice || 0) * sourceItem.quantity;
      const digitalGross = Number(item.digitalUnitPrice || 0) * sourceItem.quantity;
      const componentGross = physicalGross + digitalGross;
      const physicalAmount = componentGross > 0
        ? Math.round((paidSubtotal * physicalGross) / componentGross)
        : Math.round(paidSubtotal / 2);

      return {
        ...item,
        netAmount: paidSubtotal,
        physicalAmount,
        digitalAmount: paidSubtotal - physicalAmount,
      };
    });
  }

  private code(prefix: string) {
    const timestamp = Date.now().toString(36).toUpperCase();
    const random = randomBytes(4).toString("hex").toUpperCase();
    return `${prefix}-${timestamp}-${random}`;
  }

  private confirmResponse(order: any, replayed: boolean) {
    return {
      order,
      idempotentReplay: replayed,
      paymentRequired:
        order.paymentMethod === PaymentMethod.ONLINE_PAYMENT &&
        order.paymentStatus !== PaymentStatus.SUCCEEDED,
      paymentProvider: order.paymentProvider,
    };
  }
}
