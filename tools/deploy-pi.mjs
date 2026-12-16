#!/usr/bin/env node
/**
 * One-command deployment script for Quick Planner on a Raspberry Pi managed by Pantheon.
 *
 * Usage:
 *   node tools/deploy-pi.mjs [--host 192.168.2.47] [--user dami] [--key ~/.ssh/ndw_pi_ed25519] [--branch main] [--dry-run]
 */

import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import process from "node:process";

const VALUE_FLAGS = {
  "--host": "host",
  "--user": "user",
  "--key": "key",
  "--branch": "branch",
  "--repo": "repo",
  "--tag": "tag",
};

function defaultTag() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}`;
}

function parseArgs(argv) {
  const opts = {
    host: process.env.PI_HOST || "192.168.2.47",
    user: process.env.PI_USER || "dami",
    key: process.env.PI_SSH_KEY || path.join(os.homedir(), ".ssh", "ndw_pi_ed25519"),
    branch: "main",
    repo: "https://github.com/Damijongerius/Quick-planner.git",
    tag: defaultTag(),
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "-h" || arg === "--help") opts.help = true;
    else if (VALUE_FLAGS[arg] && argv[i + 1]) opts[VALUE_FLAGS[arg]] = argv[++i];
  }
  return opts;
}

function validateSafeToken(value, label) {
  if (!/^[A-Za-z0-9._:@/-]+$/.test(value)) {
    throw new Error(`Unsafe ${label}: ${value}`);
  }
  return value;
}

function runRemoteBash(opts, script) {
  if (opts.dryRun) {
    console.log(`[dry-run] ssh ${opts.user}@${opts.host} <<'EOF'\n${script.trim()}\nEOF\n`);
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const target = `${opts.user}@${opts.host}`;
    const child = spawn("ssh", ["-i", opts.key, "-o", "BatchMode=yes", target, "tr -d '\\r' | bash -s"], {
      stdio: ["pipe", "inherit", "inherit"],
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Remote command exited with code ${code}`));
    });
    child.stdin.end(script.replace(/\r\n/g, "\n"));
  });
}

function buildRemoteImageScript(opts) {
  const branch = validateSafeToken(opts.branch, "branch");
  const repo = validateSafeToken(opts.repo, "repo");
  const tag = validateSafeToken(opts.tag, "tag");
  return `
set -e
rm -rf /tmp/qp-build
git clone --depth 1 --branch "${branch}" "${repo}" /tmp/qp-build
echo "Building Quick Planner commit $(git -C /tmp/qp-build rev-parse --short HEAD) as tag ${tag}..."
docker build -t "127.0.0.1:5000/planner/app:${tag}" /tmp/qp-build/services/app
docker push "127.0.0.1:5000/planner/app:${tag}"
rm -rf /tmp/qp-build
docker builder prune -f | tail -n 2 || true
`;
}

function redeployPantheonScript(opts) {
  const tag = validateSafeToken(opts.tag, "tag");
  return `
set -e
mkdir -p /mnt/serverlister/quick-planner/uploads 2>/dev/null || sudo -n mkdir -p /mnt/serverlister/quick-planner/uploads
python3 - <<'PYEOF'
import sys, time
sys.path.insert(0, "/opt/pantheon/migrate")
import pmig

pid = "quick-planner"
bp = pmig.api("GET", "/api/blueprints/quick-planner-app")
bp["tag"] = "${tag}"
env = dict(bp.get("env") or {})
env["UPLOADS_DIR"] = "/app/data/uploads"
for dead in ("GEMINI_API_KEY", "OLLAMA_URL"):
    env.pop(dead, None)
bp["env"] = env
vols = [v for v in (bp.get("volumes") or []) if v.get("container_path") != "/app/data/uploads"]
vols.append({"host_path": "/mnt/serverlister/quick-planner/uploads", "container_path": "/app/data/uploads", "mode": "rw"})
bp["volumes"] = vols
pmig.api("POST", "/api/blueprints", bp)
print("Updated blueprint quick-planner-app to tag ${tag}")

detail = pmig.api("GET", f"/api/projects/{pid}") or {}
for s in detail.get("servers", []):
    if s.get("name") == "app":
        print("Removing previous app server:", s["id"], s.get("status"))
        pmig.api("DELETE", f"/api/projects/{pid}/servers/{s['id']}")

time.sleep(2)
host = pmig.node_host()
created = pmig.api("POST", f"/api/projects/{pid}/servers", {
    "name": "app",
    "node_host": host,
    "blueprint_id": "quick-planner-app",
    "network_mode": "public",
    "category": "apps",
    "memory_mb": 768,
    "host_port": 4000,
})
sid = created["id"]
print("Provisioning new app server:", sid)

deadline = time.time() + 240
while time.time() < deadline:
    info = pmig.api("GET", f"/api/projects/{pid}") or {}
    srv = next((s for s in info.get("servers", []) if s["id"] == sid), None)
    if srv and srv.get("status") == "running":
        print("Server running:", sid, srv.get("container_id", "")[:12])
        break
    time.sleep(3)
else:
    raise SystemExit(f"Timed out waiting for {sid} to start")
PYEOF
`;
}

function smokeCheckScript(tag) {
  const safeTag = validateSafeToken(tag, "tag");
  return `
set -e
for i in $(seq 1 30); do
  code=$(curl -sS -o /dev/null -w "%{http_code}" http://127.0.0.1:4000/ || true)
  if [ "$code" = "200" ] || [ "$code" = "307" ]; then
    echo "App ready on :4000 (HTTP $code)"
    break
  fi
  sleep 3
done
mcp_code=$(curl -sS -o /dev/null -w "%{http_code}" -X POST http://127.0.0.1:4000/api/mcp || true)
echo "POST /api/mcp (unauth) => HTTP $mcp_code"
test "$mcp_code" = "401"
# Keep current image + 1 previous rollback tag; prune older local tags to protect SD card space.
docker images "127.0.0.1:5000/planner/app" --format "{{.Repository}}:{{.Tag}}" | grep -v ":${safeTag}$" | tail -n +2 | xargs -r docker rmi 2>/dev/null || true
docker image prune -f >/dev/null 2>&1 || true
docker images "127.0.0.1:5000/planner/app:${safeTag}" --format "Image size: {{.Size}}"
df -h / /mnt/serverlister | tail -n 2
`;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log("Usage: node tools/deploy-pi.mjs [--host <ip>] [--user <user>] [--key <sshKey>] [--branch <branch>] [--tag <tag>] [--dry-run]");
    return;
  }
  await runRemoteBash(opts, buildRemoteImageScript(opts));
  await runRemoteBash(opts, redeployPantheonScript(opts));
  await runRemoteBash(opts, smokeCheckScript(opts.tag));
  console.log(`Deploy complete (tag ${opts.tag}).`);
}

main().catch((err) => {
  console.error(`Deploy failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
