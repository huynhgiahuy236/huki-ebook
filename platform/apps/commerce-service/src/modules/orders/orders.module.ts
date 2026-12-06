import { EmailModule } from "@huki/shared";
import { Module } from "@nestjs/common";
import { CartModule } from "../cart/cart.module";
import { CheckoutController } from "./checkout.controller";
import { CheckoutService } from "./checkout.service";
import { InventoryReservationService } from "./inventory-reservation.service";
import { OrdersController } from "./orders.controller";
import { OrdersService } from "./orders.service";
import { SellerOrdersController } from "./seller-orders.controller";
import { ShipperOrdersController } from "./shipper-orders.controller";
import { InternalOrdersController } from "./internal-orders.controller";
import { OrderCompletionService } from "./order-completion.service";
import { FlashSaleClientService } from "./flash-sale-client.service";
import { EscrowService } from "./escrow.service";
import { SettlementService } from "./settlement.service";
import { ShippingModule } from "../shipping/shipping.module";
import { VoucherModule } from "../voucher/voucher.module";
import { WalletModule } from "../wallet/wallet.module";
import { LedgerModule } from "../ledger/ledger.module";
import { AffiliateModule } from "../affiliate/affiliate.module";
import { PolicyConfigService } from "@huki/shared";
import { PayOSModule } from "../payments/payos.module";

@Module({
  imports: [EmailModule, CartModule, ShippingModule, VoucherModule, WalletModule, LedgerModule, AffiliateModule, PayOSModule],
  controllers: [
    CheckoutController,
    OrdersController,
    SellerOrdersController,
    ShipperOrdersController,
    InternalOrdersController,
  ],
  providers: [
    CheckoutService,
    OrdersService,
    InventoryReservationService,
    OrderCompletionService,
    FlashSaleClientService,
    EscrowService,
    SettlementService,
    PolicyConfigService,
  ],
  exports: [
    OrdersService,
    InventoryReservationService,
    OrderCompletionService,
    FlashSaleClientService,
    EscrowService,
    SettlementService,
  ],
})
export class OrdersModule {}
