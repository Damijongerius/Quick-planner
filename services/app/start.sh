#!/bin/sh
set -e

# Wait for database to be ready using an instant TCP probe (parses DATABASE_URL, defaults to db:5432, max 60s)
echo "Waiting for database to be ready..."
node -e "
const net = require('net');
let host = 'db';
let port = 5432;
try {
  if (process.env.DATABASE_URL) {
    const parsed = new URL(process.env.DATABASE_URL);
    if (parsed.hostname) host = parsed.hostname;
    if (parsed.port) port = Number(parsed.port) || 5432;
  }
} catch (err) {
  console.warn('Could not parse DATABASE_URL, defaulting to db:5432:', err.message);
}
const deadline = Date.now() + 60000;
const probe = () => {
  let settled = false;
  const socket = net.createConnection({ host, port });
  const retry = (reason) => {
    if (settled) return;
    settled = true;
    socket.destroy();
    if (Date.now() >= deadline) {
      console.error('Database TCP probe timed out after 60s (' + host + ':' + port + '): ' + reason);
      process.exit(1);
    }
    setTimeout(probe, 500);
  };
  socket.setTimeout(2000);
  socket.once('connect', () => {
    if (settled) return;
    settled = true;
    socket.end();
    console.log('Database reachable at ' + host + ':' + port);
    process.exit(0);
  });
  socket.once('timeout', () => retry('connection timeout'));
  socket.once('error', (err) => retry(err.code || err.message));
};
probe();
"

# Smart schema sync: skip slow prisma db push if prisma/schema.prisma hash is unchanged
SCHEMA_HASH=$(node -e "
const fs = require('fs');
const crypto = require('crypto');
const hash = crypto.createHash('sha256').update(fs.readFileSync('prisma/schema.prisma')).digest('hex');
process.stdout.write(hash);
")

UPLOADS_ROOT="${UPLOADS_DIR:-/app/data/uploads}"
HASH_FILE="${UPLOADS_ROOT}/.prisma-schema.sha256"
PREV_HASH=""
if [ -r "$HASH_FILE" ]; then
  PREV_HASH=$(cat "$HASH_FILE" 2>/dev/null || true)
fi

if [ "$FORCE_DB_PUSH" != "true" ] && [ -n "$SCHEMA_HASH" ] && [ "$SCHEMA_HASH" = "$PREV_HASH" ]; then
  echo "Database schema unchanged (${SCHEMA_HASH}), skipping prisma db push."
else
  echo "Syncing database schema..."
  ./node_modules/.bin/prisma db push
  if mkdir -p "$UPLOADS_ROOT" 2>/dev/null && printf '%s' "$SCHEMA_HASH" > "$HASH_FILE" 2>/dev/null; then
    echo "Saved schema hash to ${HASH_FILE}."
  else
    echo "Warning: unable to persist schema hash to ${HASH_FILE}; next startup will re-run prisma db push."
  fi
fi

# Start the application with exec so Docker SIGTERM reaches Node directly
echo "Starting application..."
exec node server.js
