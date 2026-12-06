import { IsOptional, IsBoolean, IsString, IsArray, IsNumber, IsEmail, ValidateIf } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class UpdateMaintenanceDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  mode?: 'IMMEDIATE' | 'GRACEFUL';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  scheduledStartTime?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  scheduledEndTime?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  scheduledMode?: 'IMMEDIATE' | 'GRACEFUL';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  drainStartedAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  updatedAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  drainDurationMinutes?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  reason?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsArray()
  affectedRoles?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  allowOfflineDrm?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  allowShipperOfflineCod?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  supportHotline?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  supportEmail?: string;

  @ApiPropertyOptional({ description: 'Email dự phòng nhận Master Bypass Key khi bật bảo trì (độc lập với tài khoản Admin)' })
  @IsOptional()
  @ValidateIf((_, value) => value !== '')
  @IsEmail()
  backupKeyEmail?: string;

  @ApiPropertyOptional({ description: 'Alias tương thích ngược cho backupKeyEmail' })
  @IsOptional()
  @ValidateIf((_, value) => value !== '')
  @IsEmail()
  adminNotifyEmail?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsArray()
  whitelistIps?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  updatedBy?: string;
}

