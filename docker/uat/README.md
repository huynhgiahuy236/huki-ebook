# UAT Infrastructure Isolation

The UAT Compose stack runs on the VPS alongside production, but uses its own Docker network, PostgreSQL, MongoDB, Redis, RabbitMQ, and named volumes. UAT data services are not published on host ports.

## VPS environment

Add these UAT-only values to `/root/huki/.env` before the first deployment:

- `UAT_POSTGRES_PASSWORD`
- `UAT_RABBITMQ_USER` (use a non-`guest` account such as `huki_uat`)
- `UAT_RABBITMQ_PASS`
- `UAT_JWT_SECRET`
- `UAT_JWT_REFRESH_SECRET`
- `UAT_INTERNAL_SERVICE_KEY`
- `UAT_MAINTENANCE_BYPASS_KEY`
- `UAT_PAYOS_CLIENT_ID`
- `UAT_PAYOS_API_KEY`
- `UAT_PAYOS_CHECKSUM_KEY`

Use URL-safe random values for passwords and keys (for example, `openssl rand -hex 32`) because the database and RabbitMQ credentials are embedded in connection URLs. Keep the values in the VPS `.env`; do not commit or paste them into chat.

Other integrations (Google OAuth, Gmail, Cloudinary/R2, and Gemini) continue to use their existing unprefixed environment variables. PayOS is explicitly UAT-scoped. Prefer PayOS sandbox credentials; putting production values in the `UAT_PAYOS_*` variables will still use the live PayOS account and can create real transactions.

## First deployment and data transfer

On the first successful CI-gated UAT deployment, `migrate-shared-data.sh`:

1. Starts the isolated UAT data services and verifies the existing source containers and UAT databases.
2. Stops only the existing UAT application containers so the snapshot is consistent.
3. Creates protected PostgreSQL and MongoDB backups under `/root/huki-backups/uat-isolation/`.
4. Copies the `huki_uat_*` PostgreSQL databases and `community_uat_db` MongoDB database into the isolated UAT volumes.
5. Writes `/var/lib/huki-uat/shared-data-migrated` only after successful restore and validation.

Production databases and production application containers are not modified. Redis cache and RabbitMQ queues are intentionally recreated empty. Original UAT databases remain untouched in the old shared containers as frozen pre-cutover copies; they are not automatically deleted and do not receive writes after cutover. Once migration succeeds, the script stops those legacy shared infrastructure containers only when no production application container is running; their Docker volumes are preserved. Subsequent deployments skip the data copy and leave isolated UAT volumes untouched.

If the transfer fails, deployment stops before replacing the UAT applications; the script attempts to restart any UAT application containers it stopped. Keep the backup directory until the new UAT stack is verified. UAT JWT keys are now separate, so existing UAT login sessions will need to sign in again.

## Fresh VPS restore from backup

For a fresh VPS restored from the per-database archive, restore the six UAT PostgreSQL dumps and `community_uat_db` directly into the isolated UAT containers, and restore the PRO dumps into the production containers. After validating both environments, create `/var/lib/huki-restore/restore-ready-complete`. The UAT migration script recognizes this marker, rechecks the UAT databases and MongoDB collections, and preserves the production infrastructure instead of attempting a shared-data migration.

Do not create the marker until all restores have completed and been verified. Keep the original VPS and its volumes untouched until both environments on the new VPS are confirmed healthy.

This separates UAT's data services on the same VPS; it does not provision a second VPS. Database schema migrations remain a separate reviewed operation.
