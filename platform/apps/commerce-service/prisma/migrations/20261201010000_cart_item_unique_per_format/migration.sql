DROP INDEX IF EXISTS "cart_items_cart_id_book_id_key";
CREATE UNIQUE INDEX IF NOT EXISTS "cart_items_cart_id_book_id_format_key" ON "cart_items"("cart_id", "book_id", "format");
