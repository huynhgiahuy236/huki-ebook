import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsEnum,
  IsNumber,
  IsObject,
  IsOptional,
  IsPhoneNumber,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { CartItemFormat, PaymentMethod } from '../../../../prisma/generated/client';

export interface ShippingAddress {
  recipientName: string;
  phone: string;
  line1: string;
  ward: string;
  district: string;
  province: string;
}

export class DirectCheckoutItemDto {
  @ApiProperty({ description: 'Book ID (UUID) or Book Slug' })
  @IsString()
  bookId: string;

  @ApiProperty({ enum: CartItemFormat })
  @IsEnum(CartItemFormat)
  format: CartItemFormat;

  @ApiProperty()
  @IsNumber()
  @Min(1)
  quantity: number;
}

export class ShippingAddressDto implements ShippingAddress {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  recipientName: string;
  @ApiProperty() @IsString() phone: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(250) line1: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(100) ward: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(100) district: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(100) province: string;
}

export class CheckoutPreviewDto {
  @ApiPropertyOptional({ type: DirectCheckoutItemDto, description: 'Direct checkout item (bypasses cart items)' })
  @IsOptional()
  @ValidateNested()
  @Type(() => DirectCheckoutItemDto)
  directItem?: DirectCheckoutItemDto;

  @ApiPropertyOptional({ type: [String], description: 'Selected cart item IDs to checkout' })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  cartItemIds?: string[];

  @ApiPropertyOptional({ description: 'Address ID - validated against user ownership' })
  @IsOptional()
  @IsUUID()
  addressId?: string;

  @ApiPropertyOptional({ type: ShippingAddressDto, description: 'Deprecated: Use addressId instead' })
  @IsOptional()
  @ValidateNested()
  @Type(() => ShippingAddressDto)
  shippingAddress?: ShippingAddressDto;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @ApiPropertyOptional({ description: 'Platform voucher code' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  platformVoucherCode?: string;

  @ApiPropertyOptional({ description: 'Store voucher codes by store ID' })
  @IsOptional()
  storeVoucherCodes?: Record<string, string>;

  @ApiPropertyOptional({ description: 'Shipping voucher code' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  shippingVoucherCode?: string;
}

export class CheckoutConfirmDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() sessionId: string;

  @ApiPropertyOptional({ description: 'Address ID - validated against user ownership' })
  @IsOptional()
  @IsUUID()
  addressId?: string;

  @ApiPropertyOptional({ enum: PaymentMethod })
  @IsEnum(PaymentMethod)
  paymentMethod: PaymentMethod;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(50)
  paymentProvider?: string;

  @ApiPropertyOptional({ description: 'Platform voucher code (re-validated on confirm)' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  platformVoucherCode?: string;

  @ApiPropertyOptional({ description: 'Store voucher codes by store ID (re-validated on confirm)' })
  @IsOptional()
  storeVoucherCodes?: Record<string, string>;

  @ApiPropertyOptional({ description: 'Shipping voucher code (re-validated on confirm)' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  shippingVoucherCode?: string;

  @ApiPropertyOptional({ description: 'Affiliate tracking cookie token or session nonce' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  affiliateToken?: string;
}

export class CancelOrderDto {
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(500) reason: string;
  @ApiPropertyOptional({ type: [String], description: 'Order item IDs to cancel within this seller order' })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  itemIds?: string[];
  @ApiPropertyOptional({ description: 'Thông tin tài khoản ngân hàng hoàn tiền nếu đơn đã thanh toán PayOS' })
  @IsOptional()
  @IsObject()
  bankAccount?: {
    bankName: string;
    accountNumber: string;
    accountHolderName: string;
  };
}

export class ShipOrderDto {
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(100) carrier: string;
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(100) trackingCode: string;
}

export class AddOrderNoteDto {
  @ApiProperty({ description: 'Nội dung dặn dò hoặc ghi chú đơn hàng' })
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  note: string;
}
