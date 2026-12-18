#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

if (process.platform !== "darwin") {
  console.error("[Hakimi macOS Setup] This installer is for macOS only.");
  process.exit(1);
}

const args = new Set(process.argv.slice(2));
const WITH_LAUNCHER = args.has("--with-launcher") || args.has("--launcher-only");
const LAUNCHER_ONLY = args.has("--launcher-only");
const BASE_DIR = path.dirname(fileURLToPath(import.meta.url));
const HOME = os.homedir();
const PORT = Number(process.env.HAKIMI_PORT) || 19829;
const APP_NAME = "Antigravity (哈基米).app";

function log(msg) {
  console.log(`[Hakimi macOS Setup] ${msg}`);
}

function resolveNodeBin() {
  const candidates = [
    process.execPath,
    path.join(HOME, ".local", "bin", "node"),
    "/opt/homebrew/bin/node",
    "/usr/local/bin/node",
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return "node";
}

function findAntigravityApp() {
  for (const p of ["/Applications/Antigravity.app", path.join(HOME, "Applications", "Antigravity.app")]) {
    if (fs.existsSync(p)) return p;
  }
  return "/Applications/Antigravity.app";
}

function pickInstallAppsDir() {
  try {
    fs.accessSync("/Applications", fs.constants.W_OK);
    return "/Applications";
  } catch {
    const userApps = path.join(HOME, "Applications");
    fs.mkdirSync(userApps, { recursive: true });
    return userApps;
  }
}

function shSingleQuote(s) {
  return `'${String(s).replace(/'/g, "'\\''")}'`;
}

function xmlEscape(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function installLauncherApp(nodeBin) {
  const appsDir = pickInstallAppsDir();
  const appPath = path.join(appsDir, APP_NAME);
  const contentsDir = path.join(appPath, "Contents");
  const macosDir = path.join(contentsDir, "MacOS");
  const resDir = path.join(contentsDir, "Resources");

  fs.mkdirSync(macosDir, { recursive: true });
  fs.mkdirSync(resDir, { recursive: true });

  // Copy native Antigravity icon so Dock / Spotlight / Launchpad look 100% native
  const agyApp = findAntigravityApp();
  const iconCandidates = [
    path.join(agyApp, "Contents", "Resources", "icon.icns"),
    path.join(agyApp, "Contents", "Resources", "Antigravity.icns"),
    path.join(agyApp, "Contents", "Resources", "electron.icns"),
  ];
  let hasIcon = false;
  for (const ic of iconCandidates) {
    if (fs.existsSync(ic)) {
      fs.copyFileSync(ic, path.join(resDir, "AppIcon.icns"));
      hasIcon = true;
      break;
    }
  }
  if (!hasIcon) {
    try {
      const rDir = path.join(agyApp, "Contents", "Resources");
      if (fs.existsSync(rDir)) {
        const firstIcns = fs.readdirSync(rDir).find((f) => f.endsWith(".icns"));
        if (firstIcns) {
          fs.copyFileSync(path.join(rDir, firstIcns), path.join(resDir, "AppIcon.icns"));
          hasIcon = true;
        }
      }
    } catch {}
  }

  let version = "10.72";
  try {
    const vj = JSON.parse(fs.readFileSync(path.join(BASE_DIR, "version.json"), "utf8"));
    if (vj?.version) version = String(vj.version);
  } catch {}

  const infoPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh_CN</string>
  <key>CFBundleDisplayName</key>
  <string>Antigravity (哈基米)</string>
  <key>CFBundleExecutable</key>
  <string>launch</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>com.hakimi.antigravity-launcher</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>Antigravity (哈基米)</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${xmlEscape(version)}</string>
  <key>CFBundleVersion</key>
  <string>${xmlEscape(version)}</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
`;
  fs.writeFileSync(path.join(contentsDir, "Info.plist"), infoPlist, "utf8");

  const launchSh = `#!/bin/sh
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
BASE_DIR=${shSingleQuote(BASE_DIR)}
NODE_BIN=${shSingleQuote(nodeBin)}
PORT="${PORT}"

if [ ! -x "$NODE_BIN" ]; then
  NODE_BIN="$(command -v node || true)"
fi
if [ -z "$NODE_BIN" ]; then
  for cand in "$HOME/.local/bin/node" "/opt/homebrew/bin/node" "/usr/local/bin/node"; do
    if [ -x "$cand" ]; then
      NODE_BIN="$cand"
      break
    fi
  done
fi

# 1. Ensure Hakimi companion daemon is running
if ! /usr/bin/curl -sf --max-time 1 "http://127.0.0.1:\${PORT}/health" >/dev/null 2>&1; then
  UID_NUM="$(/usr/bin/id -u)"
  STARTED_LOOP=0
  for pl in "$HOME/Library/LaunchAgents/"*hakimi*loop*.plist; do
    if [ -f "$pl" ]; then
      /bin/launchctl bootstrap "gui/\${UID_NUM}" "$pl" >/dev/null 2>&1 || true
      LBL="$(/usr/bin/defaults read "$pl" Label 2>/dev/null || true)"
      if [ -n "$LBL" ]; then
        /bin/launchctl kickstart "gui/\${UID_NUM}/\${LBL}" >/dev/null 2>&1 || true
        STARTED_LOOP=1
      fi
    fi
  done
  if [ "$STARTED_LOOP" = "0" ] && [ -x "$NODE_BIN" ]; then
    /usr/bin/nohup "$NODE_BIN" "$BASE_DIR/loop-companion.mjs" >>"$BASE_DIR/companion.log" 2>&1 </dev/null &
  fi
fi

# 2. Ensure macOS floating pet host is running
if ! /usr/bin/pgrep -f "floating-pet.js" >/dev/null 2>&1; then
  UID_NUM="$(/usr/bin/id -u)"
  STARTED_PET=0
  for pl in "$HOME/Library/LaunchAgents/"*hakimi*pet*.plist; do
    if [ -f "$pl" ]; then
      /bin/launchctl bootstrap "gui/\${UID_NUM}" "$pl" >/dev/null 2>&1 || true
      LBL="$(/usr/bin/defaults read "$pl" Label 2>/dev/null || true)"
      if [ -n "$LBL" ]; then
        /bin/launchctl kickstart "gui/\${UID_NUM}/\${LBL}" >/dev/null 2>&1 || true
        STARTED_PET=1
      fi
    fi
  done
  if [ "$STARTED_PET" = "0" ]; then
    /usr/bin/nohup /usr/bin/osascript -l JavaScript "$BASE_DIR/floating-pet.js" >>"$BASE_DIR/floating-pet.log" 2>&1 </dev/null &
  fi
fi

# 3. Smart-launch Antigravity (focus if CDP already active, cold-launch with CDP if closed, relaunch if vanilla)
if [ -x "$NODE_BIN" ] && [ -f "$BASE_DIR/relaunch-antigravity-themed.mjs" ]; then
  exec "$NODE_BIN" "$BASE_DIR/relaunch-antigravity-themed.mjs" --smart
else
  exec /usr/bin/open -a "/Applications/Antigravity.app" --args --remote-debugging-port=0 --remote-allow-origins=*
fi
`;
  const launchPath = path.join(macosDir, "launch");
  fs.writeFileSync(launchPath, launchSh, "utf8");
  fs.chmodSync(launchPath, 0o755);

  // Refresh macOS LaunchServices icon & Spotlight metadata
  try {
    execFileSync(
      "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister",
      ["-f", appPath],
      { stdio: "ignore", timeout: 5000 }
    );
  } catch {}
  try {
    const now = new Date();
    fs.utimesSync(appPath, now, now);
  } catch {}

  log(`Installed macOS themed launcher app: ${appPath}`);
  return appPath;
}

function findExistingLaunchAgent(laDir, pattern) {
  try {
    if (!fs.existsSync(laDir)) return "";
    for (const name of fs.readdirSync(laDir)) {
      if (!name.endsWith(".plist")) continue;
      const full = path.join(laDir, name);
      if (pattern.test(name)) return full;
      try {
        const raw = fs.readFileSync(full, "utf8");
        if (pattern.test(raw)) return full;
      } catch {}
    }
  } catch {}
  return "";
}

function ensureLaunchAgents(nodeBin) {
  const laDir = path.join(HOME, "Library", "LaunchAgents");
  fs.mkdirSync(laDir, { recursive: true });
  const uid = typeof process.getuid === "function" ? process.getuid() : 501;

  const existingLoop = findExistingLaunchAgent(laDir, /loop-companion\.mjs|hakimi.*loop/i);
  const existingPet = findExistingLaunchAgent(laDir, /floating-pet\.js|hakimi.*pet/i);

  const nodeDir = path.dirname(nodeBin);
  const envPath = [...new Set([nodeDir, path.join(HOME, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"])].join(":");
  const netEnvKeys = [
    "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy",
    "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy",
    "AGY_PROXY_URL", "AGY_PROXY_STRICT_SSL", "AGY_CA_CERT",
    "SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS",
  ];
  const extraPlistEnvLines = [];
  const capturedNet = {};
  for (const k of netEnvKeys) {
    const val = String(process.env[k] || "").trim();
    if (val && !/[\r\n\0]/.test(val)) capturedNet[k] = val;
  }
  if (["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy", "AGY_PROXY_URL"].some((k) => Boolean(capturedNet[k]))) {
    const rawNo = String(capturedNet.NO_PROXY || capturedNet.no_proxy || "").trim();
    const parts = rawNo ? rawNo.split(",").map((s) => s.trim()).filter(Boolean) : [];
    for (const host of ["localhost", "127.0.0.1", "::1"]) {
      if (!parts.some((p) => p.toLowerCase() === host)) parts.push(host);
    }
    capturedNet.NO_PROXY = parts.join(",");
    capturedNet.no_proxy = capturedNet.NO_PROXY;
  }
  for (const [k, v] of Object.entries(capturedNet)) {
    extraPlistEnvLines.push(`    <key>${xmlEscape(k)}</key>\n    <string>${xmlEscape(v)}</string>`);
  }
  const extraEnvXml = extraPlistEnvLines.length > 0 ? "\n" + extraPlistEnvLines.join("\n") : "";

  const loopPlistPath = existingLoop || path.join(laDir, "com.hakimi.antigravity-loop.plist");
  if (!existingLoop) {
    const loopPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.hakimi.antigravity-loop</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(nodeBin)}</string>
    <string>${xmlEscape(path.join(BASE_DIR, "loop-companion.mjs"))}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>AbandonProcessGroup</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${xmlEscape(path.join(BASE_DIR, "companion.log"))}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(path.join(BASE_DIR, "companion.log"))}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${xmlEscape(envPath)}</string>${extraEnvXml}
  </dict>
</dict>
</plist>
`;
    fs.writeFileSync(loopPlistPath, loopPlist, "utf8");
    try { execFileSync("/bin/launchctl", ["bootout", `gui/${uid}`, loopPlistPath], { stdio: "ignore" }); } catch {}
    try { execFileSync("/bin/launchctl", ["bootstrap", `gui/${uid}`, loopPlistPath], { stdio: "ignore" }); } catch {}
    log(`Installed macOS LaunchAgent: ${loopPlistPath}`);
  } else {
    log(`Existing LaunchAgent kept (no duplicate): ${existingLoop}`);
  }

  // Desktop pet LaunchAgent disabled in theme-only lite edition; clean up any legacy pet agent if present
  if (existingPet) {
    try { execFileSync("/bin/launchctl", ["bootout", `gui/${uid}`, existingPet], { stdio: "ignore" }); } catch {}
    try { fs.unlinkSync(existingPet); log(`Removed legacy pet LaunchAgent: ${existingPet}`); } catch {}
  }
}

function removeLegacyLauncherApp() {
  for (const dir of ["/Applications", path.join(HOME, "Applications")]) {
    const appPath = path.join(dir, APP_NAME);
    if (!fs.existsSync(appPath)) continue;
    try {
      execFileSync(
        "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister",
        ["-u", appPath],
        { stdio: "ignore", timeout: 5000 }
      );
    } catch {}
    try {
      fs.rmSync(appPath, { recursive: true, force: true });
      log(`Removed duplicate macOS launcher app: ${appPath}`);
    } catch {}
  }
}

const nodeBin = resolveNodeBin();
if (WITH_LAUNCHER) {
  installLauncherApp(nodeBin);
} else {
  // Default single-icon mode: avoid creating a second Antigravity icon in Launchpad;
  // loop-companion's autoAttachTheme watchdog attaches the 4K theme automatically when launching original Antigravity.app.
  removeLegacyLauncherApp();
}
if (!LAUNCHER_ONLY) {
  ensureLaunchAgents(nodeBin);
}
log("Done!");
if (!LAUNCHER_ONLY) {
  console.log("\n✨ 安装完成！以后直接点击原版 Antigravity 图标启动即可，后台会自动加载轻量化纯主题（不会启动桌宠，也不会产生重复图标）。");
}
