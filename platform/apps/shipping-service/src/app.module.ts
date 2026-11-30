import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { CommonModule } from './common/common.module';
import { AddressesModule } from './modules/addresses/addresses.module';
import { DeliveryStaffModule } from './modules/delivery-staff/delivery-staff.module';
import { ShipmentsModule } from './modules/shipments/shipments.module';
import { ShippingModule } from './modules/shipping/shipping.module';
import { PrismaModule } from './prisma/prisma.module';
import { AuditModule } from './modules/audit/audit.module';
import { ShippingEventsModule } from './modules/events/events.module';
import { HealthController } from './health.controller';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env.local', '.env', '../../.env.local', '../../.env'],
    }),
    JwtModule.registerAsync({
      global: true,
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const secret = config.get<string>('JWT_SECRET') || process.env.JWT_SECRET;
        if (!secret) {
          throw new Error('JWT_SECRET environment variable is required');
        }
        return { secret };
      },
    }),
    CommonModule,
    PrismaModule,
    AuditModule,
    AddressesModule,
    DeliveryStaffModule,
    ShippingModule,
    ShipmentsModule,
    ShippingEventsModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
