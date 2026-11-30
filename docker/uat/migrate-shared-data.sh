#!/usr/bin/env bash

set -Eeuo pipefail
umask 077

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo_root=$(cd "$script_dir/../.." && pwd)
env_file=/root/huki/.env
marker=/var/lib/huki-uat/shared-data-migrated
progress_marker=/var/lib/huki-uat/shared-data-migration-in-progress
direct_restore_marker=/var/lib/huki-restore/restore-ready-complete
database_names=(
  huki_uat_identity
  huki_uat_business
  huki_uat_commerce
  huki_uat_shipping
  huki_uat_promotion
  huki_uat_analytics
)
uat_app_containers=(
  huki-uat-api-gateway
  huki-uat-identity-service
  huki-uat-business-service
  huki-uat-commerce-service
  huki-uat-shipping-service
  huki-uat-community-service
  huki-uat-promotion-service
  huki-uat-analytics-service
  huki-uat-web
  huki-uat-nginx
)
production_app_containers=(
  huki-api-gateway
  huki-identity-service
  huki-business-service
  huki-commerce-service
  huki-shipping-service
  huki-community-service
  huki-promotion-service
  huki-analytics-service
  huki-web
)
stopped_containers=()
migration_complete=0

restart_previous_uat() {
  result=$?
  if [ "$result" -ne 0 ] && [ "$migration_complete" -eq 0 ]; then
    for container in "${stopped_containers[@]}"; do
      docker start "$container" >/dev/null || true
    done
  fi
  exit "$result"
}
trap restart_previous_uat EXIT

cd "$repo_root"
if [ ! -f "$env_file" ]; then
  echo "ERROR: /root/huki/.env is required for UAT data migration"
  exit 1
fi
docker compose --env-file "$env_file" -f "$repo_root/docker-compose.uat.yml" config --quiet

if [ ! -f "$marker" ] && [ ! -f "$progress_marker" ]; then
  for container in huki-uat-postgres huki-uat-mongo huki-uat-redis huki-uat-rabbitmq; do
    if docker inspect "$container" >/dev/null 2>&1; then
      echo "ERROR: $container already exists without a migration marker; refusing to overwrite unknown UAT data"
      exit 1
    fi
  done
  for volume in huki-uat-postgres-data huki-uat-mongo-data huki-uat-redis-data huki-uat-rabbitmq-data; do
    if docker volume inspect "$volume" >/dev/null 2>&1; then
      echo "ERROR: $volume already exists without a migration marker; refusing to overwrite unknown UAT data"
      exit 1
    fi
  done
  mkdir -p "$(dirname "$progress_marker")"
  printf '%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$progress_marker"
  chmod 600 "$progress_marker"
fi

wait_healthy() {
  container=$1
  for attempt in $(seq 1 60); do
    health=$(docker inspect --format '{{.State.Health.Status}}' "$container" 2>/dev/null || true)
    if [ "$health" = "healthy" ]; then
      return 0
    fi
    sleep 2
  done
  echo "ERROR: $container did not become healthy"
  return 1
}

stop_legacy_infrastructure_if_production_is_off() {
  if [ -f "$direct_restore_marker" ]; then
    echo "Direct restore marker exists; keeping production infrastructure online"
    return 0
  fi

  for container in "${production_app_containers[@]}"; do
    state=$(docker inspect --format '{{.State.Status}}' "$container" 2>/dev/null || true)
    if [ "$state" = "running" ]; then
      echo "Production container $container is running; keeping legacy infrastructure online"
      return 0
    fi
  done

  for container in huki-postgres huki-mongo huki-redis huki-rabbitmq; do
    state=$(docker inspect --format '{{.State.Status}}' "$container" 2>/dev/null || true)
    if [ "$state" = "running" ]; then
      if docker stop "$container" >/dev/null; then
        echo "Stopped unused legacy infrastructure container $container; its data volume is preserved"
      else
        echo "WARNING: Could not stop unused legacy infrastructure container $container"
      fi
    fi
  done
}

if [ -f "$marker" ] || [ -f "$direct_restore_marker" ]; then
  docker compose --env-file "$env_file" -f "$repo_root/docker-compose.uat.yml" up -d postgres mongo redis rabbitmq
  for container in huki-uat-postgres huki-uat-mongo huki-uat-redis huki-uat-rabbitmq; do
    wait_healthy "$container"
  done

  for database in "${database_names[@]}"; do
    exists=$(docker exec huki-uat-postgres psql -U postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '$database'")
    if [ "$exists" != "1" ]; then
      echo "ERROR: Migration marker exists but isolated database $database is missing"
      exit 1
    fi
    table_count=$(docker exec huki-uat-postgres psql -U postgres -d "$database" -tAc "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')")
    if [ "$table_count" = "0" ]; then
      echo "ERROR: Migration marker exists but isolated database $database has no application tables"
      exit 1
    fi
  done
  if [ -f "$direct_restore_marker" ]; then
    collection_count=$(docker exec huki-uat-mongo mongosh --quiet --eval 'db.getSiblingDB("community_uat_db").getCollectionNames().length')
    if ! [[ "$collection_count" =~ ^[0-9]+$ ]] || [ "$collection_count" -eq 0 ]; then
      echo "ERROR: Direct restore marker exists but community_uat_db has no collections"
      exit 1
    fi
  fi
  echo "UAT data is already initialized; leaving existing UAT volumes unchanged"
  migration_complete=1
  stop_legacy_infrastructure_if_production_is_off
  exit 0
fi

if docker inspect huki-uat-api-gateway >/dev/null 2>&1; then
  app_networks=$(docker inspect --format '{{range $name, $config := .NetworkSettings.Networks}}{{$name}} {{end}}' huki-uat-api-gateway)
  case " $app_networks " in
    *" huki-uat-network "*)
      echo "ERROR: UAT app is already attached to the isolated network but the data migration marker is missing"
      exit 1
      ;;
  esac
fi

for container in huki-postgres huki-mongo; do
  state=$(docker inspect --format '{{.State.Status}}' "$container" 2>/dev/null || true)
  if [ "$state" != "running" ]; then
    echo "ERROR: Existing shared source container $container is not running"
    exit 1
  fi
done

docker exec huki-mongo mongosh --quiet --eval 'db.adminCommand({ ping: 1 }).ok' | grep -qx '1'
docker exec huki-mongo sh -c 'command -v mongodump >/dev/null'

for database in "${database_names[@]}"; do
  exists=$(docker exec huki-postgres psql -U postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '$database'")
  if [ "$exists" != "1" ]; then
    echo "ERROR: Existing UAT database $database is missing from huki-postgres"
    exit 1
  fi
done

backup_root=/root/huki-backups/uat-isolation
mkdir -p "$backup_root"
source_postgres_bytes=$(docker exec huki-postgres psql -U postgres -tAc "SELECT COALESCE(SUM(pg_database_size(datname)), 0) FROM pg_database WHERE datname IN ('huki_uat_identity', 'huki_uat_business', 'huki_uat_commerce', 'huki_uat_shipping', 'huki_uat_promotion', 'huki_uat_analytics')" | tr -d '[:space:]')
source_mongo_bytes=$(docker exec huki-mongo mongosh --quiet --eval 'const stats = db.getSiblingDB("community_uat_db").stats(); print((stats.storageSize || 0) + (stats.indexSize || 0))' | tr -d '[:space:]')
if ! [[ "$source_postgres_bytes" =~ ^[0-9]+$ && "$source_mongo_bytes" =~ ^[0-9]+$ ]]; then
  echo "ERROR: Could not estimate the existing UAT data size"
  exit 1
fi
required_bytes=$(((source_postgres_bytes + source_mongo_bytes) * 2 + 536870912))
docker_root=$(docker info --format '{{.DockerRootDir}}')
available_bytes=$(df -B1 --output=avail "$docker_root" "$backup_root" | awk 'NR == 2 { min = $1 } NR > 2 && $1 < min { min = $1 } END { print min + 0 }')
if [ "$available_bytes" -lt "$required_bytes" ]; then
  echo "ERROR: Insufficient disk space for a safe UAT data copy"
  exit 1
fi

for container in "${uat_app_containers[@]}"; do
  state=$(docker inspect --format '{{.State.Status}}' "$container" 2>/dev/null || true)
  if [ "$state" = "running" ]; then
    stopped_containers+=("$container")
    docker stop "$container" >/dev/null
  fi
done

docker compose --env-file "$env_file" -f "$repo_root/docker-compose.uat.yml" up -d postgres mongo redis rabbitmq
for container in huki-uat-postgres huki-uat-mongo huki-uat-redis huki-uat-rabbitmq; do
  wait_healthy "$container"
done
docker exec huki-uat-mongo sh -c 'command -v mongorestore >/dev/null'

backup_dir="$backup_root/$(date -u +%Y%m%dT%H%M%SZ)"
backup_dir=$(mktemp -d "${backup_dir}-XXXXXX")
chmod 700 "$backup_dir"
echo "Creating protected UAT backups in $backup_dir"

for database in "${database_names[@]}"; do
  docker exec huki-postgres pg_dump -U postgres --format=custom "$database" > "$backup_dir/$database.dump"
done
docker exec huki-mongo mongodump --db community_uat_db --archive > "$backup_dir/community_uat_db.archive"
source_collection_count=$(docker exec huki-mongo mongosh --quiet --eval 'db.getSiblingDB("community_uat_db").getCollectionNames().length')

for database in "${database_names[@]}"; do
  docker exec -i huki-uat-postgres pg_restore \
    -U postgres \
    --dbname="$database" \
    --clean \
    --if-exists \
    --no-owner \
    --no-acl < "$backup_dir/$database.dump"
done

docker exec -i huki-uat-mongo mongorestore \
  --archive \
  --nsInclude='community_uat_db.*' \
  --drop < "$backup_dir/community_uat_db.archive"

for database in "${database_names[@]}"; do
  table_count=$(docker exec huki-uat-postgres psql -U postgres -d "$database" -tAc "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')")
  if [ "$table_count" = "0" ]; then
    echo "ERROR: Restored database $database has no application tables"
    exit 1
  fi
done

target_collection_count=$(docker exec huki-uat-mongo mongosh --quiet --eval 'db.getSiblingDB("community_uat_db").getCollectionNames().length')
if [ "$source_collection_count" != "$target_collection_count" ]; then
  echo "ERROR: MongoDB collection count differs after restore"
  exit 1
fi

mkdir -p "$(dirname "$marker")"
printf '%s\n' "$backup_dir" > "$marker.tmp"
chmod 600 "$marker.tmp"
mv "$marker.tmp" "$marker"
rm -f "$progress_marker"

migration_complete=1
stopped_containers=()
stop_legacy_infrastructure_if_production_is_off
echo "UAT PostgreSQL and MongoDB data copied; Redis and RabbitMQ start with isolated state"
