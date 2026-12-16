#!/usr/bin/env bash
# Daily backup script for Quick Planner on Raspberry Pi:
# dumps PostgreSQL (quickplanner) + archives HDD uploads into /mnt/serverlister/quick-planner/backups.
# Keeps the most recent 14 backups.

set -euo pipefail

BACKUP_ROOT="${BACKUP_ROOT:-/mnt/serverlister/quick-planner/backups}"
UPLOADS_DIR="${UPLOADS_DIR:-/mnt/serverlister/quick-planner/uploads}"
KEEP_DAYS="${KEEP_DAYS:-14}"
STAMP="$(date -u +%Y%m%d-%H%M%S)"
TARGET_DIR="${BACKUP_ROOT}/${STAMP}"

DB_CONTAINER="$(docker ps --format '{{.Names}}' | grep -E 'mythos-db-|planner-db' | head -n 1 || true)"
if [ -z "${DB_CONTAINER}" ]; then
  echo "Error: could not find running Quick Planner Postgres container" >&2
  exit 1
fi

mkdir -p "${TARGET_DIR}"

echo "Dumping Postgres from ${DB_CONTAINER}..."
docker exec "${DB_CONTAINER}" pg_dump -U postgres quickplanner | gzip -9 > "${TARGET_DIR}/quickplanner.sql.gz"

if [ -d "${UPLOADS_DIR}" ]; then
  echo "Archiving uploads from ${UPLOADS_DIR}..."
  tar -czf "${TARGET_DIR}/uploads.tar.gz" -C "${UPLOADS_DIR}" .
fi

echo "Pruning backups older than ${KEEP_DAYS} days..."
find "${BACKUP_ROOT}" -mindepth 1 -maxdepth 1 -type d -mtime "+${KEEP_DAYS}" -exec rm -rf {} +

echo "Backup complete: ${TARGET_DIR}"
du -sh "${TARGET_DIR}"/*
