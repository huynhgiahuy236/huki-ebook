ALTER TABLE "order_items"
ADD COLUMN "physical_amount" DECIMAL(14,2),
ADD COLUMN "digital_amount" DECIMAL(14,2);

ALTER TABLE "return_requests"
ADD COLUMN "return_group_id" TEXT;

CREATE INDEX "return_requests_return_group_id_idx"
ON "return_requests"("return_group_id");
