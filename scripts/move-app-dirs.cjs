/**
 * One-time layout migration: apps/web -> frontend, services/api -> backend
 * Run from repo root: pnpm restructure   (or: node scripts/move-app-dirs.cjs)
 * Safe to re-run: no-ops if frontend/ and backend/ already exist.
 */
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const web = path.join(root, "apps", "web");
const api = path.join(root, "services", "api");
const destWeb = path.join(root, "frontend");
const destApi = path.join(root, "backend");

function moveIfExists(from, to) {
  if (!fs.existsSync(from)) {
    console.warn("skip (missing):", from);
    return;
  }
  if (fs.existsSync(to)) {
    console.warn("skip (exists):", to);
    return;
  }
  fs.renameSync(from, to);
  console.log("moved", from, "->", to);
}

moveIfExists(web, destWeb);
moveIfExists(api, destApi);

for (const dir of ["apps", "services"]) {
  const p = path.join(root, dir);
  try {
    fs.rmdirSync(p);
    console.log("removed empty", p);
  } catch {
    // not empty or missing
  }
}
