import { Injectable, Logger, Optional } from '@nestjs/common';
import { EmailService } from '@huki/shared';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { UpdateMaintenanceDto } from './maintenance.dto';

const CACHE_KEY = 'system:maintenance:config';

@Injectable()
export class MaintenanceService {
  private readonly logger = new Logger(MaintenanceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    @Optional() private readonly emailService?: EmailService,
  ) {}

  async getConfig() {
    // 1. Try reading from Redis cache first
    try {
      const cached = await this.redis.get(CACHE_KEY);
      if (cached) {
        return JSON.parse(cached);
      }
    } catch (err: any) {
      this.logger.warn(`Redis get failed: ${err.message}`);
    }

    // 2. Fallback to PostgreSQL
    let config = await this.prisma.systemMaintenanceConfig.findUnique({
      where: { id: 'SYSTEM_DEFAULT' },
    });

    if (!config) {
      config = await this.prisma.systemMaintenanceConfig.create({
        data: {
          id: 'SYSTEM_DEFAULT',
          isActive: false,
          mode: 'GRACEFUL',
          drainDurationMinutes: 5,
          reason: 'Hệ thống HUKI EBOOK đang thực hiện bảo trì nâng cấp định kỳ. Chúng tôi sẽ sớm quay trở lại!',
          affectedRoles: ['ALL'],
          allowOfflineDrm: true,
          allowShipperOfflineCod: true,
          supportHotline: '1900 6868',
          supportEmail: 'hotro@huki.vn',
          whitelistIps: ['127.0.0.1', '::1'],
          updatedBy: 'Hệ Thống HuKi',
        },
      });
    }

    // Write back to Redis (10 minutes TTL)
    try {
      await this.redis.set(CACHE_KEY, JSON.stringify(config), 600);
    } catch (err: any) {
      this.logger.warn(`Redis set failed: ${err.message}`);
    }

    if (!config.isActive && config.scheduledStartTime && new Date() >= new Date(config.scheduledStartTime)) {
      const activated = await this.prisma.systemMaintenanceConfig.update({
        where: { id: 'SYSTEM_DEFAULT' },
        data: {
          isActive: true,
          scheduledStartTime: null,
          updatedAt: new Date(),
        },
      });
      try {
        await this.redis.set(CACHE_KEY, JSON.stringify(activated), 600);
      } catch {}
      return activated;
    }

    return config;
  }

  async updateConfig(dto: UpdateMaintenanceDto, operatorName?: string) {
    const existing = await this.getConfig();
    const updatedBy = dto.updatedBy || operatorName || 'Admin System';

    let drainStartedAt = existing.drainStartedAt;
    let scheduledStartTime =
      dto.scheduledStartTime !== undefined
        ? dto.scheduledStartTime
          ? new Date(dto.scheduledStartTime)
          : null
        : existing.scheduledStartTime;
    let scheduledEndTime =
      dto.scheduledEndTime !== undefined
        ? dto.scheduledEndTime
          ? new Date(dto.scheduledEndTime)
          : null
        : existing.scheduledEndTime;

    if (dto.isActive === false) {
      drainStartedAt = null;
      scheduledStartTime = null;
      scheduledEndTime = null;
    } else if (dto.isActive && dto.mode === 'IMMEDIATE') {
      drainStartedAt = null;
    } else if (dto.isActive && !existing.isActive && dto.mode === 'GRACEFUL') {
      drainStartedAt = new Date();
    }

    const incomingBackupEmail =
      dto.backupKeyEmail !== undefined
        ? dto.backupKeyEmail.trim() || null
        : dto.adminNotifyEmail !== undefined
          ? dto.adminNotifyEmail.trim() || null
          : existing.backupKeyEmail ?? null;

    const updated = await this.prisma.systemMaintenanceConfig.upsert({
      where: { id: 'SYSTEM_DEFAULT' },
      update: {
        isActive: dto.isActive !== undefined ? dto.isActive : existing.isActive,
        mode: dto.mode || existing.mode,
        scheduledStartTime,
        scheduledEndTime,
        drainDurationMinutes: dto.drainDurationMinutes !== undefined ? dto.drainDurationMinutes : existing.drainDurationMinutes,
        drainStartedAt,
        reason: dto.reason || existing.reason,
        affectedRoles: dto.affectedRoles || existing.affectedRoles,
        allowOfflineDrm: dto.allowOfflineDrm !== undefined ? dto.allowOfflineDrm : existing.allowOfflineDrm,
        allowShipperOfflineCod: dto.allowShipperOfflineCod !== undefined ? dto.allowShipperOfflineCod : existing.allowShipperOfflineCod,
        supportHotline: dto.supportHotline || existing.supportHotline,
        supportEmail: dto.supportEmail || existing.supportEmail,
        backupKeyEmail: incomingBackupEmail,
        whitelistIps: dto.whitelistIps || existing.whitelistIps,
        updatedBy,
        updatedAt: new Date(),
      },
      create: {
        id: 'SYSTEM_DEFAULT',
        isActive: dto.isActive !== undefined ? dto.isActive : false,
        mode: dto.mode || 'GRACEFUL',
        scheduledStartTime: dto.scheduledStartTime ? new Date(dto.scheduledStartTime) : null,
        scheduledEndTime: dto.scheduledEndTime ? new Date(dto.scheduledEndTime) : null,
        drainDurationMinutes: dto.drainDurationMinutes || 5,
        drainStartedAt,
        reason: dto.reason || 'Hệ thống bảo trì định kỳ',
        affectedRoles: dto.affectedRoles || ['ALL'],
        allowOfflineDrm: dto.allowOfflineDrm !== undefined ? dto.allowOfflineDrm : true,
        allowShipperOfflineCod: dto.allowShipperOfflineCod !== undefined ? dto.allowShipperOfflineCod : true,
        supportHotline: dto.supportHotline || '1900 6868',
        supportEmail: dto.supportEmail || 'hotro@huki.vn',
        backupKeyEmail: incomingBackupEmail,
        whitelistIps: dto.whitelistIps || ['127.0.0.1', '::1'],
        updatedBy,
      },
    });

    // Update Redis cache immediately
    try {
      await this.redis.set(CACHE_KEY, JSON.stringify(updated), 600);
    } catch (err: any) {
      this.logger.warn(`Redis set failed: ${err.message}`);
    }

    // Send Master Bypass Key to configured Backup Email (completely decoupled from Admin login/roles)
    const notifyEmail = (updated.backupKeyEmail || dto.backupKeyEmail || dto.adminNotifyEmail || '').trim();
    if (updated.isActive && notifyEmail && notifyEmail.includes('@') && this.emailService) {
      const bypassKey = process.env.MAINTENANCE_BYPASS_KEY || 'HUKI-ADMIN-BYPASS-2026';
      try {
        await this.emailService.sendVerificationEmail(
          notifyEmail,
          `[HUKI BẢO TRÌ] Mã Master Bypass Key của bạn là: ${bypassKey}`,
        );
      } catch (err: any) {
        this.logger.warn(`Failed to send maintenance bypass key email to ${notifyEmail}: ${err.message}`);
      }
    }

    return updated;
  }
}

