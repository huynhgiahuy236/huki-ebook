import { Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { CreateStoreDto, UpdateStoreDto } from './dto/store.dto';
import { StoreStatus } from '../../../prisma/generated/client';
import { throwNotFound, throwBadRequest, throwForbidden, throwConflict } from '@huki/shared/errors';
import { ErrorCode } from '@huki/shared/errors';
import { BUSINESS_EVENTS } from '@huki/shared/events';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { IdentityClientService } from '../identity/identity-client.service';

@Injectable()
export class StoreService {
  constructor(
    private prisma: PrismaService,
    private eventEmitter: EventEmitter2,
    @Optional() private readonly identity?: IdentityClientService,
  ) {}

  // ==================== CREATE ====================
  async createStore(businessId: string, userId: string, dto: CreateStoreDto) {
    // Check if user is owner/manager of business
    const isMember = await this.checkStorePermission(businessId, userId, [
      'OWNER',
      'MANAGER',
    ]);
    if (!isMember) {
      throwForbidden(ErrorCode.AUTHZ_NOT_MEMBER);
    }

    // Check if business already has an active store (Strict 1-to-1 Model)
    const existingStore = await this.prisma.store.findFirst({
      where: { businessId, deletedAt: null },
    });
    if (existingStore) {
      throwConflict(ErrorCode.BUSINESS_ALREADY_EXISTS, 'Mỗi tài khoản đối tác chỉ được phép sở hữu duy nhất 1 gian hàng trên sàn HUKI.');
    }

    // Check if slug is unique
    const slugExists = await this.prisma.store.findUnique({
      where: { slug: dto.slug },
    });
    if (slugExists) {
      throwBadRequest(ErrorCode.STORE_SLUG_EXISTS);
    }

    // Check if business is approved
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
    });
    if (!business || business.status !== 'APPROVED') {
      throwBadRequest(ErrorCode.BUSINESS_NOT_APPROVED);
    }

    const store = await this.prisma.store.create({
      data: {
        name: dto.name,
        slug: dto.slug,
        description: dto.description,
        logo: this.sanitizeAssetUrl(dto.logo),
        banner: this.sanitizeAssetUrl(dto.banner),
        email: dto.email,
        phone: dto.phone,
        address: dto.address,
        businessId,
        categoryIds: dto.categoryIds || [],
        status: business.status === 'APPROVED' ? StoreStatus.APPROVED : StoreStatus.PENDING_APPROVAL,
        isActive: true,
      },
    });

    // Emit event
    this.eventEmitter.emit(BUSINESS_EVENTS.STORE_CREATED, {
      storeId: store.id,
      businessId,
    });

    return store;
  }

  // ==================== READ ====================
  private async withOwnerAvatarFallback<T extends { logo?: string | null; business?: { ownerId?: string | null } | null }>(
    store: T,
  ): Promise<T> {
    const sanitized = this.sanitizeStoreAssets(store);
    if (sanitized.logo || !store?.business?.ownerId || !this.identity) {
      return sanitized;
    }
    try {
      const profiles = await this.identity.getProfiles([store.business.ownerId]);
      const ownerAvatar = this.sanitizeAssetUrl(profiles?.[0]?.avatar);
      if (ownerAvatar) {
        return { ...sanitized, logo: ownerAvatar };
      }
    } catch {
      // non-blocking fallback
    }
    return sanitized;
  }

  async getStoreById(id: string) {
    const businessInclude = {
      select: {
        id: true,
        name: true,
        status: true,
        ownerId: true,
      },
    };

    let store = await this.prisma.store.findUnique({
      where: { id },
      include: { business: businessInclude },
    });

    if (!store) {
      store = await this.prisma.store.findFirst({
        where: {
          deletedAt: null,
          OR: [
            { businessId: id },
            { slug: id },
            { business: { ownerId: id, deletedAt: null } },
          ],
        },
        include: { business: businessInclude },
      });
    }

    if (!store) {
      throwNotFound(ErrorCode.STORE_NOT_FOUND);
    }

    this.ensurePublicStore(store);

    return this.withOwnerAvatarFallback(store);
  }

  async getStoreBySlug(slug: string) {
    const businessInclude = {
      select: {
        id: true,
        name: true,
        status: true,
        ownerId: true,
      },
    };

    let store = await this.prisma.store.findUnique({
      where: { slug },
      include: { business: businessInclude },
    });

    if (!store) {
      const cleanSlug = slug.toLowerCase().replace(/-(official|store|shop)$/, '');
      store = await this.prisma.store.findFirst({
        where: { slug: cleanSlug, deletedAt: null },
        include: { business: businessInclude },
      });
    }

    if (!store && (slug.includes('huki') || slug.includes('tri-tue-viet'))) {
      store = await this.prisma.store.findFirst({
        where: { id: '3094e54e-2549-42cc-92fb-14a8f8589277', deletedAt: null },
        include: { business: businessInclude },
      });
    }

    if (!store) {
      throwNotFound(ErrorCode.STORE_NOT_FOUND);
    }

    this.ensurePublicStore(store);

    return this.withOwnerAvatarFallback(store);
  }

  async getStoresByBusiness(businessId: string, userId: string) {
    let targetBusinessId = businessId;

    // BUG-02-015: If businessId is not provided, resolve automatically for the user
    if (!targetBusinessId && userId) {
      const member = await this.prisma.member.findFirst({
        where: { userId, status: 'ACTIVE' },
        select: { businessId: true },
      });
      if (member) {
        targetBusinessId = member.businessId;
      } else {
        const ownedBiz = await this.prisma.business.findFirst({
          where: { ownerId: userId, deletedAt: null },
          select: { id: true },
        });
        if (ownedBiz) {
          targetBusinessId = ownedBiz.id;
        }
      }
    }

    if (!targetBusinessId) {
      return [];
    }

    const hasPermission = await this.checkStorePermission(targetBusinessId, userId, [
      'OWNER',
      'MANAGER',
      'ORDER_STAFF',
      'CONTENT_STAFF',
    ]);

    if (!hasPermission) {
      const isOwner = await this.prisma.business.findFirst({
        where: { id: targetBusinessId, ownerId: userId, deletedAt: null },
      });
      if (!isOwner) {
        return [];
      }
    }

    const list = await this.prisma.store.findMany({
      where: {
        businessId: targetBusinessId,
        deletedAt: null,
      },
      orderBy: { createdAt: 'desc' },
    });
    return list.map((s) => this.sanitizeStoreAssets(s));
  }

  async getAllStores(filters: {
    status?: StoreStatus;
    search?: string;
    page?: number;
    limit?: number;
  }, includeNonPublic = false) {
    const { status, search, page = 1, limit = 20 } = filters;

    const where: any = {
      deletedAt: null,
      ...(!includeNonPublic && {
        status: StoreStatus.APPROVED,
        isActive: true,
        business: {
          status: 'APPROVED',
          deletedAt: null,
        },
      }),
    };

    if (includeNonPublic && status) {
      where.status = status;
    }

    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
      ];
    }

    const [stores, total] = await Promise.all([
      this.prisma.store.findMany({
        where,
        include: {
          business: {
            select: {
              id: true,
              name: true,
            },
          },
        },
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.store.count({ where }),
    ]);

    return {
      data: stores.map((s) => this.sanitizeStoreAssets(s)),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  // ==================== UPDATE ====================
  async updateStore(
    id: string,
    userId: string,
    dto: UpdateStoreDto,
  ) {
    const store = await this.prisma.store.findUnique({ where: { id } });
    if (!store) {
      throwNotFound(ErrorCode.STORE_NOT_FOUND);
    }

    await this.checkStorePermission(store!.businessId, userId, ['OWNER', 'MANAGER']);

    const sanitizedData: UpdateStoreDto = { ...dto };
    if (sanitizedData.logo !== undefined) {
      sanitizedData.logo = this.sanitizeAssetUrl(sanitizedData.logo) ?? undefined;
    }
    if (sanitizedData.banner !== undefined) {
      sanitizedData.banner = this.sanitizeAssetUrl(sanitizedData.banner) ?? undefined;
    }

    const updated = await this.prisma.store.update({
      where: { id },
      data: sanitizedData,
    });
    return this.sanitizeStoreAssets(updated);
  }

  // ==================== APPROVAL ====================
  async approveStore(id: string, adminId: string) {
    return this.prisma.store.update({
      where: { id },
      data: {
        status: StoreStatus.APPROVED,
      },
    });
  }

  async rejectStore(id: string, adminId: string) {
    return this.prisma.store.update({
      where: { id },
      data: {
        status: StoreStatus.REJECTED,
      },
    });
  }

  async suspendStore(id: string) {
    return this.prisma.store.update({
      where: { id },
      data: {
        status: StoreStatus.SUSPENDED,
      },
    });
  }

  // ==================== HELPERS ====================
  private sanitizeAssetUrl(url?: string | null): string | null {
    if (!url || typeof url !== 'string') return null;
    const trimmed = url.trim();
    if (!trimmed || trimmed.toLowerCase().startsWith('blob:')) return null;
    return trimmed;
  }

  private sanitizeStoreAssets<T extends { logo?: string | null; banner?: string | null }>(store: T): T {
    if (!store) return store;
    const result: any = { ...store };
    if (store.logo !== undefined) {
      result.logo = this.sanitizeAssetUrl(store.logo);
    }
    if (store.banner !== undefined) {
      result.banner = this.sanitizeAssetUrl(store.banner);
    }
    return result;
  }

  private ensurePublicStore(store: any) {
    if (
      store.deletedAt ||
      store.isActive === false ||
      store.status === StoreStatus.REJECTED ||
      store.status === StoreStatus.SUSPENDED ||
      store.business?.status !== 'APPROVED'
    ) {
      throwNotFound(ErrorCode.STORE_NOT_FOUND);
    }
  }

  private async checkStorePermission(
    businessId: string,
    userId: string,
    allowedRoles: string[],
  ): Promise<boolean> {
    if (!businessId || !userId) {
      return false;
    }
    const member = await this.prisma.member.findUnique({
      where: {
        businessId_userId: {
          businessId,
          userId,
        },
      },
    });

    if (!member || member.status !== 'ACTIVE') {
      return false;
    }

    return allowedRoles.includes(member.role);
  }
}
