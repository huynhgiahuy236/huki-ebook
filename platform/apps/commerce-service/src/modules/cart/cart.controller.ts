/**
 * HUKI EBOOK - Cart Controller
 *
 * Handles user shopping cart operations
 */

import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiTags,
  ApiParam,
} from '@nestjs/swagger';
import { ApiSuccessResponse, ApiStandardErrors } from '@huki/shared';
import { AuthenticatedGuard, BookActor } from '../../common/book-auth.guard';
import { CurrentBookActor } from '../../common/current-book-actor.decorator';
import { CartService } from './cart.service';
import { AddCartItemDto } from './dto/add-cart-item.dto';
import { UpdateCartItemDto } from './dto/update-cart-item.dto';
import { MergeCartDto } from './dto/merge-cart.dto';

@ApiTags('Cart')
@ApiBearerAuth('JWT-auth')
@UseGuards(AuthenticatedGuard)
@Controller('cart')
export class CartController {
  constructor(private readonly cartService: CartService) {}

  @Get()
  @ApiOperation({
    summary: 'Get current user cart',
    description: 'Returns the current user\'s shopping cart with all items.',
  })
  @ApiSuccessResponse(undefined, { description: 'Cart details' })
  @ApiStandardErrors(401)
  get(@CurrentBookActor() actor: BookActor) {
    return this.cartService.getCart(actor.sub);
  }

  private assertNotSellerActor(actor: BookActor) {
    const role = String(actor?.role || '').toUpperCase();
    if (role === 'BUSINESS' || role === 'BUSINESS_STAFF' || role === 'SELLER') {
      throw new ForbiddenException('Tài khoản Người bán (Seller) không thể thêm sách vào giỏ hàng hoặc mua hàng.');
    }
  }

  @Post('merge')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Merge guest cart into user account',
    description: 'Merges items stored in local storage during guest session into the authenticated user cart.',
  })
  @ApiSuccessResponse(undefined, { description: 'Cart merged successfully' })
  @ApiStandardErrors(400, 401, 403)
  merge(@CurrentBookActor() actor: BookActor, @Body() dto: MergeCartDto) {
    this.assertNotSellerActor(actor);
    return this.cartService.mergeGuestCart(actor.sub, dto.items || []);
  }

  @Post('items')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Add item to cart',
    description: 'Adds a book to the user\'s shopping cart.',
  })
  @ApiSuccessResponse(undefined, { status: 201, description: 'Item added to cart' })
  @ApiStandardErrors(400, 401, 403, 404, 409)
  add(@CurrentBookActor() actor: BookActor, @Body() dto: AddCartItemDto) {
    this.assertNotSellerActor(actor);
    return this.cartService.add(actor.sub, dto);
  }

  @Patch('items/:itemId')
  @ApiOperation({
    summary: 'Update cart item quantity',
    description: 'Updates the quantity of an item in the cart.',
  })
  @ApiParam({ name: 'itemId', description: 'Cart item ID' })
  @ApiSuccessResponse(undefined, { description: 'Item quantity updated' })
  @ApiStandardErrors(400, 401, 404, 409)
  update(
    @CurrentBookActor() actor: BookActor,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() dto: UpdateCartItemDto,
  ) {
    return this.cartService.update(actor.sub, itemId, dto.quantity);
  }

  @Delete('items/:itemId')
  @ApiOperation({
    summary: 'Remove item from cart',
    description: 'Removes a specific item from the cart.',
  })
  @ApiParam({ name: 'itemId', description: 'Cart item ID' })
  @ApiSuccessResponse(undefined, { description: 'Item removed from cart' })
  @ApiStandardErrors(401, 404)
  remove(
    @CurrentBookActor() actor: BookActor,
    @Param('itemId', ParseUUIDPipe) itemId: string,
  ) {
    return this.cartService.remove(actor.sub, itemId);
  }

  @Delete()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Clear entire cart',
    description: 'Removes all items from the user\'s cart.',
  })
  @ApiSuccessResponse(undefined, { description: 'Cart cleared' })
  @ApiStandardErrors(401)
  async clear(@CurrentBookActor() actor: BookActor) {
    await this.cartService.clear(actor.sub);
    return { message: 'Đã xóa giỏ hàng' };
  }
}
