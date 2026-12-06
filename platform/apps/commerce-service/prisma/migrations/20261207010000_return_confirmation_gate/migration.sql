ALTER TABLE "return_requests"
ADD COLUMN "replacement_delivered_at" TIMESTAMP(3),
ADD COLUMN "return_carrier" TEXT,
ADD COLUMN "return_tracking_code" TEXT,
ADD COLUMN "return_shipment_status" TEXT,
ADD COLUMN "return_picked_up_at" TIMESTAMP(3),
ADD COLUMN "return_delivered_to_store_at" TIMESTAMP(3),
ADD COLUMN "seller_received_at" TIMESTAMP(3),
ADD COLUMN "seller_received_by" TEXT;

UPDATE "return_requests"
SET
  "return_carrier" = "replacement_carrier",
  "return_tracking_code" = "replacement_tracking_code",
  "return_shipment_status" = "replacement_status"
WHERE "replacement_status" IN ('PENDING_PICKUP', 'RETURNING', 'RETURNED_TO_STORE');

ALTER TABLE "refunds"
ADD COLUMN "return_request_id" TEXT;

CREATE UNIQUE INDEX "refunds_return_request_id_key"
ON "refunds"("return_request_id");

ALTER TABLE "refunds"
ADD CONSTRAINT "refunds_return_request_id_fkey"
FOREIGN KEY ("return_request_id") REFERENCES "return_requests"("id")
ON DELETE SET NULL ON UPDATE CASCADE;
