import { Module } from '@nestjs/common';
import { EventsModule as SharedEventsModule } from '@huki/shared';
import { VouchersController } from './vouchers.controller';
import { SellerVouchersController } from './seller-vouchers.controller';
import { VouchersService } from './vouchers.service';

@Module({
  imports: [SharedEventsModule],
  controllers: [VouchersController, SellerVouchersController],
  providers: [VouchersService],
  exports: [VouchersService],
})
export class VouchersModule {}
