ALTER TABLE "order_items"
ADD COLUMN "net_amount" DECIMAL(14,2),
ADD COLUMN "cancelled_at" TIMESTAMP(3),
ADD COLUMN "cancel_reason" TEXT;

ALTER TABLE "refunds"
ADD COLUMN "order_item_id" TEXT;

CREATE INDEX "refunds_order_item_id_idx" ON "refunds"("order_item_id");

ALTER TABLE "refunds"
ADD CONSTRAINT "refunds_order_item_id_fkey"
FOREIGN KEY ("order_item_id") REFERENCES "order_items"("id")
ON DELETE SET NULL ON UPDATE CASCADE;
