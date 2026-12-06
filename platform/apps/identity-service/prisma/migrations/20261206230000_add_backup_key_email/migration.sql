ALTER TABLE "system_maintenance_config"
ADD COLUMN IF NOT EXISTS "backup_key_email" TEXT;
