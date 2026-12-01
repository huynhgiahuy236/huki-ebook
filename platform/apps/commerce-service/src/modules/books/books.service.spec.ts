import { NotFoundException } from '@nestjs/common';
import { BooksService } from './books.service';
import { PublishersService } from '../publishers/publishers.service';
import {
  MAJOR_VN_ISSUING_COMPANIES,
  OFFICIAL_VN_PUBLISHERS,
} from '../publishers/publishing-master-data';

describe('BooksService (Prisma)', () => {
  const prisma = {
    book: { findUnique: jest.fn(), findMany: jest.fn(), count: jest.fn() },
    $transaction: jest.fn(),
  };
  const service = new BooksService(prisma as any);
  beforeEach(() => jest.clearAllMocks());

  it('maps a missing Prisma book to a not-found error', async () => {
    prisma.book.findUnique.mockResolvedValue(null);
    await expect(service.findOne('missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('normalizes API sort direction for Prisma', async () => {
    prisma.book.findMany.mockReturnValue('books-query');
    prisma.book.count.mockReturnValue('count-query');
    prisma.$transaction.mockResolvedValue([[], 0]);

    await service.findAll({
      page: 1,
      limit: 20,
      sortBy: 'createdAt',
      order: 'DESC',
    } as any);

    expect(prisma.book.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: 'PUBLISHED' }),
        orderBy: { createdAt: 'desc' },
      }),
    );
  });

  it('hides an unpublished book from a guest', async () => {
    prisma.book.findUnique.mockResolvedValue({ id: 'draft', status: 'DRAFT', ownerUserId: 'owner' });

    await expect(service.findOne('draft')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('returns 404 NO_PDF_AVAILABLE when a book has no PDF key', async () => {
    const prismaWithFirst = {
      ...prisma,
      book: {
        ...prisma.book,
        findFirst: jest.fn().mockResolvedValue({
          id: 'book-no-pdf',
          slug: 'sach-khong-co-pdf',
          title: 'Sách Không Có PDF',
          ownerUserId: 'owner-1',
          digitalDetails: null,
        }),
      },
    };
    const svc = new BooksService(prismaWithFirst as any);
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      setHeader: jest.fn(),
    };

    await svc.streamPdf('sach-khong-co-pdf', { headers: {} }, res, { sub: 'owner-1', role: 'BUSINESS' });

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'NO_PDF_AVAILABLE' }),
    );
  });

  it('streams real PDF when book has an uploaded pdfKey on storage', async () => {
    const pipe = jest.fn();
    const ebookStorage = {
      upload: jest.fn(),
      delete: jest.fn(),
      getStream: jest.fn().mockResolvedValue({
        stream: { pipe },
        contentLength: 1024,
        contentType: 'application/pdf',
      }),
    };
    const prismaWithFirst = {
      ...prisma,
      book: {
        ...prisma.book,
        findFirst: jest.fn().mockResolvedValue({
          id: 'book-with-pdf',
          slug: 'sach-co-pdf',
          title: 'Sách Có PDF',
          ownerUserId: 'owner-1',
          digitalDetails: { pdfKey: 'stores/s1/books/b1/pdf-1.pdf' },
        }),
      },
    };
    const svc = new BooksService(prismaWithFirst as any, undefined, undefined, ebookStorage as any);
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      setHeader: jest.fn(),
    };

    await svc.streamPdf('sach-co-pdf', { headers: {} }, res, { sub: 'owner-1', role: 'BUSINESS' });

    expect(ebookStorage.getStream).toHaveBeenCalledWith('stores/s1/books/b1/pdf-1.pdf', undefined);
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'application/pdf');
    expect(pipe).toHaveBeenCalledWith(res);
  });

  it('exposes issuingCompany, translator, publishingLicenseNumber, language, and integer pageCount', async () => {
    const prismaWithRelations = {
      ...prisma,
      book: {
        ...prisma.book,
        findUnique: jest.fn().mockResolvedValue({
          id: 'book-pub-1',
          storeId: 'store-1',
          ownerUserId: 'owner-1',
          title: 'Nghĩ Lớn Để Thành Công',
          slug: 'nghi-lon-de-thanh-cong',
          isbn: '978-604-58-9999-9',
          publishingLicenseNumber: '2456/QĐ-NXBTH',
          language: 'Tiếng Việt',
          description: 'Sách kinh doanh & lãnh đạo',
          price: 115000,
          format: 'BOTH',
          status: 'PUBLISHED',
          coverUrl: null,
          publishedAt: new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
          viewCount: 10,
          category: { id: 'cat-1', name: 'Kinh doanh & Lãnh đạo' },
          author: { id: 'auth-1', name: 'Donald J. Trump & Bill Zanker' },
          publisher: { id: 'pub-1', name: 'NXB Tổng hợp TP.HCM' },
          issuingCompany: { id: 'iss-1', name: 'First News - Trí Việt' },
          translator: { id: 'tr-1', name: 'Nguyễn Văn Dịch' },
          physicalDetails: { stock: 25, reserved: 0, pageCount: 456, weight: 400 },
          digitalDetails: null,
          affiliateSetting: null,
        }),
      },
      orderItem: {
        aggregate: jest.fn().mockResolvedValue({ _sum: { quantity: 5 } }),
      },
    };
    const svc = new BooksService(prismaWithRelations as any);
    const result = await svc.findOne('book-pub-1');

    expect(result.publisher?.name).toBe('NXB Tổng hợp TP.HCM');
    expect(result.issuingCompany?.name).toBe('First News - Trí Việt');
    expect(result.translator?.name).toBe('Nguyễn Văn Dịch');
    expect(result.publishingLicenseNumber).toBe('2456/QĐ-NXBTH');
    expect(result.language).toBe('Tiếng Việt');
    expect(result.pageCount).toBe(456);
  });

  it('seeds ~60 official VN publishers and issuing companies master data idempotently', async () => {
    const pubCreateMany = jest.fn().mockResolvedValue({ count: OFFICIAL_VN_PUBLISHERS.length });
    const issuingCreateMany = jest.fn().mockResolvedValue({ count: MAJOR_VN_ISSUING_COMPANIES.length });
    const mockPrisma = {
      publisher: { createMany: pubCreateMany },
      issuingCompany: { createMany: issuingCreateMany },
    };
    const mockRedis = { get: jest.fn(), set: jest.fn(), delPattern: jest.fn() };
    const pubService = new PublishersService(mockPrisma as any, mockRedis as any);

    await pubService.seedPublishingMasterData();

    expect(OFFICIAL_VN_PUBLISHERS.length).toBeGreaterThanOrEqual(55);
    expect(MAJOR_VN_ISSUING_COMPANIES.length).toBeGreaterThanOrEqual(15);
    expect(pubCreateMany).toHaveBeenCalledWith(
      expect.objectContaining({ skipDuplicates: true }),
    );
    expect(issuingCreateMany).toHaveBeenCalledWith(
      expect.objectContaining({ skipDuplicates: true }),
    );
  });

  it('returns 503 EBOOK_STORAGE_UNAVAILABLE when R2 storage throws a non-404 error', async () => {
    const ebookStorage = {
      upload: jest.fn(),
      delete: jest.fn(),
      getStream: jest.fn().mockRejectedValue(Object.assign(new Error('R2 timeout'), { name: 'TimeoutError' })),
    };
    const prismaWithFirst = {
      ...prisma,
      book: {
        ...prisma.book,
        findFirst: jest.fn().mockResolvedValue({
          id: 'book-r2-err',
          slug: 'sach-loi-r2',
          title: 'Sách Lỗi R2',
          ownerUserId: 'owner-1',
          digitalDetails: { pdfKey: 'stores/s1/books/b1/pdf-1.pdf' },
        }),
      },
    };
    const svc = new BooksService(prismaWithFirst as any, undefined, undefined, ebookStorage as any);
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      setHeader: jest.fn(),
    };

    await svc.streamPdf('sach-loi-r2', { headers: {} }, res, { sub: 'owner-1', role: 'BUSINESS' });

    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'EBOOK_STORAGE_UNAVAILABLE' }),
    );
  });

  it('skips orderItem.aggregate and ebookStorage.exists when findOne({ light: true }) is called', async () => {
    const ebookStorage = {
      upload: jest.fn(),
      delete: jest.fn(),
      exists: jest.fn().mockResolvedValue(true),
      getStream: jest.fn(),
    };
    const prismaLight = {
      ...prisma,
      book: {
        ...prisma.book,
        findUnique: jest.fn().mockResolvedValue({
          id: 'book-light-1',
          slug: 'book-light-1',
          title: 'Light Lookup Book',
          status: 'PUBLISHED',
          storeId: 'store-1',
          digitalDetails: { pdfKey: 'stores/s1/books/b1/pdf-1.pdf' },
          variants: [],
          store: { id: 'store-1', name: 'Shop 1' },
        }),
      },
      orderItem: {
        aggregate: jest.fn().mockResolvedValue({ _sum: { quantity: 10 } }),
      },
    };
    const svc = new BooksService(prismaLight as any, undefined, undefined, ebookStorage as any);

    const book = await svc.findOne('book-light-1', undefined, { light: true });

    expect(book.id).toBe('book-light-1');
    expect(prismaLight.orderItem.aggregate).not.toHaveBeenCalled();
    expect(ebookStorage.exists).not.toHaveBeenCalled();
  });

  it('includes safe diagnostic summary (without secret keys) in 503 EBOOK_STORAGE_UNAVAILABLE', async () => {
    const ebookStorage = {
      upload: jest.fn(),
      delete: jest.fn(),
      getStream: jest.fn().mockRejectedValue(Object.assign(new Error('R2 auth error'), { name: 'InvalidAccessKeyId' })),
      getDiagnostics: jest.fn().mockReturnValue({
        configured: true,
        bucket: 'huki-ebooks',
        activeCandidate: 'cf:path',
        candidateCount: 2,
        publicBaseUrlConfigured: true,
        circuitBreakerActive: true,
      }),
    };
    const prismaDiag = {
      ...prisma,
      book: {
        ...prisma.book,
        findFirst: jest.fn().mockResolvedValue({
          id: 'book-diag-1',
          slug: 'sach-diag',
          title: 'Diag Book',
          ownerUserId: 'owner-1',
          digitalDetails: { pdfKey: 'stores/s1/books/b1/pdf-1.pdf' },
        }),
      },
    };
    const svc = new BooksService(prismaDiag as any, undefined, undefined, ebookStorage as any);
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      setHeader: jest.fn(),
    };

    await svc.streamPdf('sach-diag', { headers: {} }, res, { sub: 'owner-1', role: 'BUSINESS' });

    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'EBOOK_STORAGE_UNAVAILABLE',
        diagnostic: expect.objectContaining({
          bucket: 'huki-ebooks',
          activeCandidate: 'cf:path',
          errorCode: 'InvalidAccessKeyId',
        }),
      }),
    );
  });

  it('exposes public physical dimensions and digital capabilities in findOne and prioritizes same-category in findRelated', async () => {
    const prismaRel = {
      ...prisma,
      discount: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      book: {
        ...prisma.book,
        findUnique: jest.fn().mockResolvedValue({
          id: 'book-main',
          slug: 'tu-huyet-cam-xuc',
          title: 'Tử Huyệt Cảm Xúc',
          status: 'PUBLISHED',
          format: 'BOTH',
          storeId: 'store-1',
          categoryId: 'cat-psych',
          authorId: 'auth-1',
          publisherId: 'pub-1',
          price: 115000,
          category: { id: 'cat-psych', name: 'Tâm lý học' },
          author: { id: 'auth-1', name: 'Roy Garn' },
          publisher: { id: 'pub-1', name: 'First News' },
          physicalDetails: { weight: 350, dimensions: '14 x 20.5 cm', pageCount: 240, stock: 99, reserved: 0, physicalEnabled: true },
          digitalDetails: { pdfKey: 'ebooks/tu-huyet.pdf', epubKey: null, previewPdfKey: 'ebooks/prev.pdf', digitalEnabled: true, accessType: 'PAID' },
        }),
        findFirst: jest.fn().mockResolvedValue({
          id: 'book-main',
          categoryId: 'cat-psych',
          authorId: 'auth-1',
          publisherId: 'pub-1',
          format: 'BOTH',
        }),
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            {
              id: 'book-rel-cat',
              slug: 'sach-cung-the-loai',
              title: 'Sách Cùng Thể Loại',
              format: 'PHYSICAL',
              status: 'PUBLISHED',
              price: 90000,
              physicalDetails: { weight: 280, dimensions: '13 x 20 cm', stock: 10, reserved: 0 },
              digitalDetails: null,
            },
          ])
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([]),
      },
      orderItem: {
        aggregate: jest.fn().mockResolvedValue({ _sum: { quantity: 5 } }),
      },
    };
    const svc = new BooksService(prismaRel as any);
    const detail = await svc.findOne('book-main', undefined, { light: true });
    expect(detail.dimensions).toBe('14 x 20.5 cm');
    expect(detail.weight).toBe(350);
    expect(detail.digitalEnabled).toBe(true);
    expect(detail.accessType).toBe('PAID');

    const related = await svc.findRelated('tu-huyet-cam-xuc', 6);
    expect(related).toHaveLength(1);
    expect(related[0].id).toBe('book-rel-cat');
    expect(related[0].matchReason).toBe('SAME_CATEGORY');
  });

  it('blocks unauthenticated requests (401) and non-owners without ACTIVE bookAccess (403) on full streamPdf', async () => {
    const ebookStorage = {
      upload: jest.fn(),
      delete: jest.fn(),
      getStream: jest.fn().mockResolvedValue({
        stream: { pipe: jest.fn() },
        contentLength: 1024,
        contentType: 'application/pdf',
      }),
    };
    const prismaAuth = {
      ...prisma,
      book: {
        ...prisma.book,
        findFirst: jest.fn().mockResolvedValue({
          id: 'book-drm-1',
          slug: 'sach-drm',
          ownerUserId: 'seller-owner',
          digitalDetails: { pdfKey: 'stores/s1/books/full.pdf', previewPdfKey: 'stores/s1/books/preview.pdf' },
        }),
      },
      bookAccess: {
        findUnique: jest.fn(),
      },
    };
    const svc = new BooksService(prismaAuth as any, undefined, undefined, ebookStorage as any);

    // 1. No auth -> 401
    const resUnauth = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis(), setHeader: jest.fn() };
    await svc.streamPdf('sach-drm', { headers: {}, query: {} }, resUnauth);
    expect(resUnauth.status).toHaveBeenCalledWith(401);
    expect(resUnauth.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'AUTH_TOKEN_MISSING' }));

    // 2. Logged-in buyer without purchase -> 403 ACCESS_DENIED
    prismaAuth.bookAccess.findUnique.mockResolvedValueOnce(null);
    const resDenied = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis(), setHeader: jest.fn() };
    await svc.streamPdf('sach-drm', { headers: {}, query: {} }, resDenied, { sub: 'buyer-1', role: 'USER' });
    expect(resDenied.status).toHaveBeenCalledWith(403);
    expect(resDenied.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'ACCESS_DENIED' }));

    // 3. Logged-in buyer with REVOKED access -> 403 ACCESS_REVOKED
    prismaAuth.bookAccess.findUnique.mockResolvedValueOnce({ status: 'REVOKED' });
    const resRevoked = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis(), setHeader: jest.fn() };
    await svc.streamPdf('sach-drm', { headers: {}, query: {} }, resRevoked, { sub: 'buyer-1', role: 'USER' });
    expect(resRevoked.status).toHaveBeenCalledWith(403);
    expect(resRevoked.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'ACCESS_REVOKED' }));

    // 4. Logged-in buyer with ACTIVE access -> 200 stream
    prismaAuth.bookAccess.findUnique.mockResolvedValueOnce({ status: 'ACTIVE' });
    const resOk = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis(), setHeader: jest.fn() };
    await svc.streamPdf('sach-drm', { headers: {}, query: {} }, resOk, { sub: 'buyer-1', role: 'USER' });
    expect(ebookStorage.getStream).toHaveBeenCalledWith('stores/s1/books/full.pdf', undefined);

    // 5. Public preview (?preview=1) -> streams previewPdfKey without auth
    const resPreview = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis(), setHeader: jest.fn() };
    await svc.streamPdf('sach-drm', { headers: {}, query: { preview: '1' } }, resPreview);
    expect(ebookStorage.getStream).toHaveBeenCalledWith('stores/s1/books/preview.pdf', undefined);
  });
});
