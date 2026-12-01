import { NotFoundException } from '@nestjs/common';
import { BookFormat } from '../../../prisma/generated/client';
import { PhysicalBooksService } from './physical-books.service';
import { InventoryOperation, InventoryReason } from './dto/update-inventory.dto';

describe('PhysicalBooksService (Prisma)', () => {
  const transactionClient = {
    physicalBookDetails: { findUnique: jest.fn(), update: jest.fn() },
    inventoryLog: { create: jest.fn() },
  };
  const prisma = {
    book: { findUnique: jest.fn() },
    physicalBookDetails: { findUnique: jest.fn() },
    $transaction: jest.fn((callback: (tx: typeof transactionClient) => Promise<unknown>) =>
      callback(transactionClient),
    ),
  };
  const books = { findForWrite: jest.fn() };
  const redis = { syncStock: jest.fn(), forceSyncStock: jest.fn() };
  const eventEmitter = { emit: jest.fn() };
  const service = new PhysicalBooksService(prisma as any, books as any, eventEmitter as any, redis as any);
  beforeEach(() => jest.clearAllMocks());

  it('returns physical details from Prisma after write authorization', async () => {
    books.findForWrite.mockResolvedValue({});
    prisma.physicalBookDetails.findUnique.mockResolvedValue({ bookId: 'book', stock: 2, reserved: 0 });
    await expect(service.get('book', {} as any)).resolves.toMatchObject({ stock: 2, available: 2 });
  });

  it('rejects a missing physical detail record', async () => {
    books.findForWrite.mockResolvedValue({});
    prisma.physicalBookDetails.findUnique.mockResolvedValue(null);
    await expect(service.get('book', {} as any)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('overwrites a stale Redis stock counter after restocking', async () => {
    prisma.book.findUnique.mockResolvedValue({
      id: 'book',
      format: BookFormat.PHYSICAL,
      storeId: 'store',
      title: 'Book',
    });
    transactionClient.physicalBookDetails.findUnique.mockResolvedValue({
      id: 'physical-book',
      stock: 0,
      reserved: 0,
    });
    transactionClient.physicalBookDetails.update.mockResolvedValue({
      id: 'physical-book',
      stock: 5,
      reserved: 0,
      lowStockThreshold: 1,
    });

    await service.updateInventory(
      'book',
      { operation: InventoryOperation.ADD, quantity: 5, reason: InventoryReason.RESTOCK },
      {} as any,
    );

    expect(redis.forceSyncStock).toHaveBeenCalledWith('book', 5);
    expect(redis.syncStock).not.toHaveBeenCalled();
  });
});

