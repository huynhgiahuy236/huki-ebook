import { ConflictException, Injectable, Logger, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { Prisma, CartItemFormat } from '../../../prisma/generated/client';

@Injectable()
export class InventoryReservationService {
  private readonly logger = new Logger(InventoryReservationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) { }

  async reserve(tx: Prisma.TransactionClient, orderId: string, items: any[]): Promise<void> {
    const physical = items
      .filter((item) => item.format === CartItemFormat.PHYSICAL || item.format === CartItemFormat.BOTH)
      .sort((a, b) => a.bookId.localeCompare(b.bookId));

    for (const item of physical) {
      const details = await tx.physicalBookDetails.findUnique({
        where: { bookId: item.bookId },
      });

      if (!details || !details.physicalEnabled) {
        throw new ConflictException(`Book ${item.bookId} physical edition is unavailable`);
      }

      const available = details.stock - details.reserved;
      if (available < item.quantity) {
        throw new ConflictException(`Insufficient stock for book ${item.bookId}`);
      }

      // Layer 1: Atomic Redis check & reserve
      let redisResult = await this.redisService.reserveStockAtomic(item.bookId, item.quantity);
      if (redisResult === -1) {
        // Key was missing in Redis -> initialize cache from DB and retry
        await this.redisService.syncStock(item.bookId, available);
        redisResult = await this.redisService.reserveStockAtomic(item.bookId, item.quantity);
      }

      if (redisResult === 0) {
        throw new ConflictException(`Sách đã hết hàng hoặc không đủ số lượng (Book ${item.bookId})`);
      }

      // Layer 2: PostgreSQL reservation update with Atomic Conditional Update (COM-INV-001)
      const updatedCount = await tx.$executeRaw`
        UPDATE physical_book_details
        SET reserved = reserved + ${item.quantity},
            updated_at = NOW()
        WHERE book_id = ${item.bookId}
          AND physical_enabled = true
          AND (stock - reserved) >= ${item.quantity}
      `;

      if (updatedCount === 0) {
        // Rollback Redis reservation
        await this.redisService.releaseStockAtomic(item.bookId, item.quantity);
        throw new ConflictException(`Sách đã hết hàng hoặc không đủ số lượng khả dụng (Book ${item.bookId})`);
      }

      // Create or reactivate reservation record (Upsert avoids 409 unique constraint on orderItemId - COM-ORD-001)
      await tx.inventoryReservation.upsert({
        where: { orderItemId: item.id },
        create: {
          orderId,
          orderItemId: item.id,
          bookId: item.bookId,
          quantity: item.quantity,
          status: 'ACTIVE',
        },
        update: {
          status: 'ACTIVE',
          releasedAt: null,
          quantity: item.quantity,
        },
      });

      // Audit trail in inventory_logs
      await tx.inventoryLog.create({
        data: {
          bookId: details.id,
          change: -item.quantity,
          balance: details.stock,
          reason: 'RESERVE',
          orderId,
          note: `Khóa tạm giữ ${item.quantity} cuốn cho đơn hàng ${orderId}`,
        },
      });

      // RT-03: Emit realtime inventory updated event
      this.eventEmitter?.emit('inventory.updated', {
        bookId: item.bookId,
        orderId,
        action: 'RESERVED',
        quantityDelta: item.quantity,
        totalStock: details.stock,
        reservedStock: details.reserved + item.quantity,
        availableStock: Math.max(0, details.stock - details.reserved - item.quantity),
        updatedAt: new Date().toISOString(),
      });
    }
  }

  async release(
    tx: Prisma.TransactionClient,
    orderId: string,
    itemIds?: string[],
    options?: { reason?: string; initiator?: string },
  ): Promise<{ releasedCount: number; totalQuantity: number }> {
    const where: any = { orderId, status: { in: ['ACTIVE', 'COMMITTED'] } };
    if (itemIds && itemIds.length > 0) {
      where.orderItemId = { in: itemIds };
    }

    const reservations = await tx.inventoryReservation.findMany({ where });
    let totalQuantity = 0;

    for (const reservation of reservations.sort((a, b) => a.bookId.localeCompare(b.bookId))) {
      totalQuantity += reservation.quantity;
      const details = await tx.physicalBookDetails.findUnique({
        where: { bookId: reservation.bookId },
      });

      let eventTotalStock = details?.stock ?? 0;
      let eventReservedStock = details?.reserved ?? 0;
      let eventAvailableStock = details ? Math.max(0, details.stock - details.reserved) : 0;

      if (details) {
        if (reservation.status === 'COMMITTED') {
          const updated = await tx.physicalBookDetails.update({
            where: { bookId: reservation.bookId },
            data: { stock: { increment: reservation.quantity } },
          });
          eventTotalStock = updated.stock;
          eventReservedStock = updated.reserved ?? 0;
          eventAvailableStock = Math.max(0, updated.stock - eventReservedStock);

          // Force-sync Redis counter to match restored physical stock
          await this.redisService.forceSyncStock(reservation.bookId, eventAvailableStock);

          const logNote = options?.initiator
            ? `Hoàn trả ${reservation.quantity} cuốn về kho từ đơn hàng ${orderId} đã trừ kho (Bởi: ${options.initiator})`
            : `Hoàn trả ${reservation.quantity} cuốn về kho từ đơn hàng ${orderId} đã trừ kho`;

          await tx.inventoryLog.create({
            data: {
              bookId: details.id,
              change: reservation.quantity,
              balance: updated.stock,
              reason: options?.reason || 'RESTORE_COMMITTED',
              orderId,
              note: logNote,
            },
          });
        } else {
          // Safe non-negative reserved update (POL-05 INV-001)
          const newReserved = Math.max(0, details.reserved - reservation.quantity);
          await tx.physicalBookDetails.update({
            where: { bookId: reservation.bookId },
            data: { reserved: newReserved },
          });
          eventReservedStock = newReserved;
          eventAvailableStock = Math.max(0, details.stock - newReserved);

          // Layer 1: Restore Redis atomic counter
          await this.redisService.releaseStockAtomic(reservation.bookId, reservation.quantity);

          // Audit trail in inventory_logs
          const logNote = options?.initiator
            ? `Giải phóng ${reservation.quantity} cuốn từ đơn hàng ${orderId} (Bởi: ${options.initiator})`
            : `Giải phóng ${reservation.quantity} cuốn từ đơn hàng ${orderId}`;

          await tx.inventoryLog.create({
            data: {
              bookId: details.id,
              change: reservation.quantity,
              balance: details.stock,
              reason: options?.reason || 'RELEASE',
              orderId,
              note: logNote,
            },
          });
        }
      }

      // Update reservation status
      await tx.inventoryReservation.update({
        where: { id: reservation.id },
        data: { status: 'RELEASED', releasedAt: new Date() },
      });

      // RT-03: Emit realtime inventory updated event
      this.eventEmitter?.emit('inventory.updated', {
        bookId: reservation.bookId,
        orderId,
        action: 'RELEASED',
        quantityDelta: reservation.quantity,
        totalStock: eventTotalStock,
        reservedStock: eventReservedStock,
        availableStock: eventAvailableStock,
        updatedAt: new Date().toISOString(),
      });
    }

    if (reservations.length > 0) {
      await (this.redisService as any).del?.('ai:books:catalog:v2');
    }

    return { releasedCount: reservations.length, totalQuantity };
  }

  async commit(tx: Prisma.TransactionClient, orderId: string, itemIds?: string[]): Promise<void> {
    const where: any = {
      orderId,
      status: { in: ['ACTIVE', 'RELEASED'] },
    };
    if (itemIds && itemIds.length > 0) {
      where.orderItemId = { in: itemIds };
    }

    const reservations = await tx.inventoryReservation.findMany({ where });

    for (const reservation of reservations.sort((a, b) => a.bookId.localeCompare(b.bookId))) {
      const details = await tx.physicalBookDetails.findUnique({
        where: { bookId: reservation.bookId },
      });

      if (!details) continue;

      const wasActive = reservation.status === 'ACTIVE';
      const reservedDec = wasActive
        ? Math.min(details.reserved, reservation.quantity)
        : 0;

      // Decrease physical stock and reserved lock
      const updated = await tx.physicalBookDetails.update({
        where: { bookId: reservation.bookId },
        data: {
          stock: { decrement: reservation.quantity },
          ...(reservedDec > 0 && { reserved: { decrement: reservedDec } }),
        },
      });

      // Synchronize available stock to Redis
      const available = Math.max(0, updated.stock - updated.reserved);
      await this.redisService.forceSyncStock(reservation.bookId, available);

      // Update reservation status
      await tx.inventoryReservation.update({
        where: { id: reservation.id },
        data: { status: 'COMMITTED', committedAt: new Date() },
      });

      // Audit trail in inventory_logs
      await tx.inventoryLog.create({
        data: {
          bookId: details.id,
          change: -reservation.quantity,
          balance: updated.stock,
          reason: 'SALE_DEDUCT',
          orderId,
          note: `Trừ kho thực tế khi đơn hàng ${orderId} thanh toán thành công`,
        },
      });

      // RT-03: Emit realtime inventory updated event
      this.eventEmitter?.emit('inventory.updated', {
        bookId: reservation.bookId,
        orderId,
        action: 'COMMITTED',
        quantityDelta: reservation.quantity,
        totalStock: updated.stock,
        reservedStock: updated.reserved,
        availableStock: available,
        updatedAt: new Date().toISOString(),
      });
    }
  }

  /**
   * Verify whether all inventory reservations for an order/items have been released (Task 61 Deliverables)
   */
  async verifyOrderRelease(
    orderId: string,
    itemIds?: string[],
  ): Promise<{
    verified: boolean;
    hasActiveReservations: boolean;
    totalReservations: number;
    activeCount: number;
    releasedCount: number;
    committedCount: number;
  }> {
    const where: any = { orderId };
    if (itemIds && itemIds.length > 0) {
      where.orderItemId = { in: itemIds };
    }

    const reservations = await this.prisma.inventoryReservation.findMany({ where });
    const activeCount = reservations.filter((r) => r.status === 'ACTIVE').length;
    const releasedCount = reservations.filter((r) => r.status === 'RELEASED').length;
    const committedCount = reservations.filter((r) => r.status === 'COMMITTED').length;

    return {
      verified: activeCount === 0,
      hasActiveReservations: activeCount > 0,
      totalReservations: reservations.length,
      activeCount,
      releasedCount,
      committedCount,
    };
  }

  /**
   * Reconciliation job: compare active reservation sum vs physicalBookDetails.reserved (Task 61 Consistency Check)
   */
  async reconcileBookStock(bookId: string): Promise<{
    bookId: string;
    stock: number;
    actualReserved: number;
    previousReserved: number;
    available: number;
    discrepancy: boolean;
  }> {
    const details = await this.prisma.physicalBookDetails.findUnique({
      where: { bookId },
    });

    if (!details) {
      throw new ConflictException(`Book ${bookId} physical details not found`);
    }

    const activeAgg = await this.prisma.inventoryReservation.aggregate({
      where: { bookId, status: 'ACTIVE' },
      _sum: { quantity: true },
    });

    const actualReserved = activeAgg._sum.quantity || 0;
    const previousReserved = details.reserved;
    const discrepancy = actualReserved !== previousReserved;

    if (discrepancy) {
      this.logger.warn(
        `[INVENTORY RECONCILIATION] Discrepancy detected for book ${bookId}: DB reserved=${previousReserved}, actual active reservations=${actualReserved}. Auto-healing...`,
      );

      await this.prisma.$transaction(async (tx) => {
        await tx.physicalBookDetails.update({
          where: { bookId },
          data: { reserved: actualReserved },
        });

        await tx.inventoryLog.create({
          data: {
            bookId: details.id,
            change: previousReserved - actualReserved,
            balance: details.stock,
            reason: 'RECONCILIATION',
            note: `Tự động đối soát tồn kho: điều chỉnh reserved từ ${previousReserved} thành ${actualReserved}`,
          },
        });
      });
    }

    const available = Math.max(0, details.stock - actualReserved);
    await this.redisService.forceSyncStock(bookId, available);

    return {
      bookId,
      stock: details.stock,
      actualReserved,
      previousReserved,
      available,
      discrepancy,
    };
  }
}
