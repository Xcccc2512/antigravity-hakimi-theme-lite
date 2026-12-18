import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import {
  readLocalVersionMeta,
  checkRemoteVersion,
  applyUpdateFromUrl,
  installPack106FromUrl,
} from "./updater.mjs";

const execFileAsync = promisify(execFile);

if (typeof globalThis.WebSocket !== "function" || typeof globalThis.fetch !== "function") {
  console.error(
    `[loop-companion] Node.js ${process.version} 缺少内置 fetch/WebSocket，请安装 Node.js 22+ (https://nodejs.org)。`
  );
  process.exit(1);
}

const IS_MAC = process.platform === "darwin";
const IS_WIN = process.platform === "win32";

// Guarantee loopback CDP & local HTTP calls never route through external HTTP_PROXY / HTTPS_PROXY
(() => {
  const proxyKeys = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy", "AGY_PROXY_URL"];
  if (!proxyKeys.some((k) => Boolean(String(process.env[k] || "").trim()))) return;
  const raw = String(process.env.NO_PROXY || process.env.no_proxy || "").trim();
  const parts = raw ? raw.split(",").map((s) => s.trim()).filter(Boolean) : [];
  for (const host of ["localhost", "127.0.0.1", "::1"]) {
    if (!parts.some((p) => p.toLowerCase() === host)) parts.push(host);
  }
  const merged = parts.join(",");
  process.env.NO_PROXY = merged;
  process.env.no_proxy = merged;
})();

const VERSION = "11.06";
const COMPANION_MTIME = (() => {
  try {
    return Math.floor(fs.statSync(fileURLToPath(import.meta.url)).mtimeMs);
  } catch {
    return 0;
  }
})();
const PORT = Number(process.env.HAKIMI_PORT) || 19829;
const BASE_DIR = path.dirname(fileURLToPath(import.meta.url));
const THEME_ROOT = path.resolve(BASE_DIR, "..");
const WEBM_DIR = path.join(BASE_DIR, "webm");
const SHEETS_DIR = path.join(BASE_DIR, "sheets");
const SOUNDS_DIR = path.join(BASE_DIR, "sounds");
const PLATES_DIR = path.join(BASE_DIR, "plates");
const PET_HTML_PATH = path.join(BASE_DIR, "pet-window.html");
const DIALOGUE_BANK_PATH = path.join(BASE_DIR, "dialogue-bank.js");
const PET_SCRIPT_PATH = path.join(BASE_DIR, "floating-pet.js");
const PET_WIN_SRC_PATH = path.join(BASE_DIR, "floating-pet-win.cs");
const PET_WIN_EXE_PATH = path.join(BASE_DIR, "floating-pet-win.exe");
const PET_WIN_SHA_PATH = path.join(BASE_DIR, ".floating-pet-win.sha256");
const I18N_PATH = path.join(BASE_DIR, "i18n.js");
const SPLASH_SCRIPT_PATH = path.join(BASE_DIR, "splash-choreography.js");
const VERSION_JSON_PATH = path.join(BASE_DIR, "version.json");
let splashSourceCache = { mtimeMs: 0, code: "" };
function getSplashScriptSource() {
  try {
    const st = fs.statSync(SPLASH_SCRIPT_PATH);
    if (st.mtimeMs !== splashSourceCache.mtimeMs || !splashSourceCache.code) {
      splashSourceCache = {
        mtimeMs: st.mtimeMs,
        code: fs.readFileSync(SPLASH_SCRIPT_PATH, "utf8"),
      };
    }
    return splashSourceCache.code;
  } catch {
    return "";
  }
}
const require = createRequire(import.meta.url);
const I18N = require("./i18n.js");
const PET_LOG_PATH = path.join(BASE_DIR, "floating-pet.log");
const PREFS_PATH = path.join(BASE_DIR, "prefs.json");
const PREFS_BAK_PATH = path.join(BASE_DIR, "prefs.json.bak");
let prefsLoadCorrupt = false;
const BRAIN_DIR = path.join(os.homedir(), ".gemini", "antigravity", "brain");
const BG_PATH = path.join(THEME_ROOT, "themes", "custom", "bg.jpg");
const BG_VIDEO_PATH = path.join(THEME_ROOT, "themes", "custom", "bg.mp4");

function findWindowsCscPath() {
  if (!IS_WIN) return "";
  const windir = process.env.WINDIR || "C:\\Windows";
  const candidates = [
    path.join(windir, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
    path.join(windir, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return "";
}

function hasWindowsWebView2Runtime() {
  if (!IS_WIN) return false;
  if (fs.existsSync(path.join(BASE_DIR, "WebView2Loader.dll"))) return true;
  const roots = [
    path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Microsoft", "EdgeWebView", "Application"),
    path.join(process.env.ProgramFiles || "C:\\Program Files", "Microsoft", "EdgeWebView", "Application"),
    path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "Microsoft", "EdgeWebView", "Application"),
    path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "Microsoft", "Edge", "Application"),
    path.join(process.env.ProgramFiles || "C:\\Program Files", "Microsoft", "Edge", "Application"),
  ];
  for (const root of roots) {
    try {
      if (!fs.existsSync(root)) continue;
      for (const entry of fs.readdirSync(root)) {
        if (fs.existsSync(path.join(root, entry, "EBWebView", "x64", "EmbeddedBrowserWebView.dll"))) {
          return true;
        }
      }
    } catch {}
  }
  return false;
}

function canUseWindowsNativePet() {
  if (!IS_WIN) return false;
  const hasHost = fs.existsSync(PET_WIN_EXE_PATH) || (fs.existsSync(PET_WIN_SRC_PATH) && Boolean(findWindowsCscPath()));
  return hasHost && hasWindowsWebView2Runtime();
}

const EXPLICIT_PET_MODE = (process.env.PET_HOST_MODE || "").trim().toLowerCase();
let USE_EMBEDDED_PET =
  EXPLICIT_PET_MODE === "embedded"
    ? true
    : EXPLICIT_PET_MODE === "native"
      ? false
      : IS_MAC
        ? false
        : IS_WIN
          ? !canUseWindowsNativePet()
          : true;

function getDevToolsPortFiles() {
  if (IS_MAC) {
    return [path.join(os.homedir(), "Library", "Application Support", "Antigravity", "DevToolsActivePort")];
  }
  if (IS_WIN) {
    const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    return [
      ...new Set([
        path.join(appData, "Antigravity", "DevToolsActivePort"),
        path.join(localAppData, "Antigravity", "DevToolsActivePort"),
      ]),
    ];
  }
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return [path.join(xdg, "Antigravity", "DevToolsActivePort")];
}
const DEVTOOLS_ACTIVE_PORT_FILES = getDevToolsPortFiles();

const ALLOWED_WEBM_RE = /^[a-z0-9_]+\.webm$/;
const ALLOWED_WEBP_RE = /^[a-z0-9_]+\.webp$/;
const ALLOWED_WAV_RE = /^[a-z0-9_]+\.wav$/;
const ALLOWED_PLATE_RE = /^[a-z0-9-]+\.png$/;
const DIM_LEVELS = [0.38, 0.52, 0.68, 0.78];
const BLUR_LEVELS = [0, 6, 14, 24];
const THEME_PRESETS = ["crystal", "velvet", "aurora"];
const VALID_SPLASH_MODES = ["full", "fast", "off"];
const VALID_FESTIVAL_MODES = [
  "auto",
  "none",
  "spring_festival",
  "lantern",
  "qingming",
  "dragon_boat",
  "qixi",
  "mid_autumn",
  "chongyang",
  "halloween",
  "christmas",
  "laba",
  "spring",
  "summer",
  "autumn",
  "winter",
];
const DEFAULT_PACK106_ZIP_URL =
  "https://github.com/hillarybeasley8876-dot/antigravity-hakimi-theme/releases/latest/download/antigravity-hakimi-106-pack.zip";

function normalizeLocalTargetPath(rawInput) {
  if (typeof rawInput !== "string") return "";
  let s = rawInput.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
  if (!s || s.length > 1024) return "";
  if (/^file:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      u.hash = "";
      u.search = "";
      s = fileURLToPath(u);
    } catch {
      s = decodeURIComponent(s.replace(/^file:\/\/\/?/i, IS_WIN ? "" : "/").split(/[?#]/)[0]);
    }
  } else {
    s = s.replace(/#L\d+(?:-L?\d+)?$/i, "");
  }
  if (s === "~") {
    s = os.homedir();
  } else if (s.startsWith("~/") || s.startsWith("~\\")) {
    s = path.join(os.homedir(), s.slice(2));
  }
  const looksAbs = path.isAbsolute(s) || (IS_WIN && /^[A-Za-z]:[\\/]/.test(s));
  if (!looksAbs) return "";
  let candidate = path.normalize(s);
  if (fs.existsSync(candidate)) return candidate;
  // Strip optional trailing :line or :line:col (preserving Windows C:\ drive prefix)
  const stripped = candidate.replace(/^([A-Za-z]:[\\/].+|\/.+?):(\d+)(?::\d+)?$/, "$1");
  if (stripped !== candidate && fs.existsSync(stripped)) return stripped;
  return candidate;
}
const VALID_EGG_IDS = new Set([
  // Touch (6)
  "zerog",
  "musicbox",
  "tokentax",
  "tail_alarm",
  "ahoge_radar",
  "heterochromia",
  // Spells (8)
  "konami",
  "twinstar",
  "antigravity_spell",
  "matrix_rain",
  "sudo_rm",
  "http_404",
  "hello_world",
  "meow_chorus",
  "hakimi_mantra",
  "mygo_gravity",
  "jjk_domain",
  "rickroll_never",
  "log_meme_storm",
  // Play & Physics (7)
  "dizzy",
  "sky_high",
  "wall_bonk",
  "wand_master",
  "sugar_rush",
  "gourmet_cat",
  "long_stroll",
  // Theme Synergy (6)
  "midnight",
  "prism_trinity",
  "fog_dream",
  "size_shift",
  "orb_rebirth",
  "dock_home",
  "effort_flash",
  "effort_overclock",
  "effort_master",
  // Time & Cosmos (5)
  "lucky_jackpot",
  "pomo_zen",
  "dawn_chorus",
  "sunset_glow",
  "angel_clock",
  // Legends & Milestones (4)
  "combo_fever",
  "task_hero",
  "bond_contract",
  "grand_constellation",
  // AI Mascot Girls Universe (15)
  "deepseek_fish",
  "claude_ojou",
  "chatgpt_dragon",
  "minimax_conch",
  "wenxin_wheelchair",
  "glm_fennec",
  "qwen_lady",
  "kimi_moon",
  "doubao_sis",
  "hunyuan_penguin",
  "grok_rebel",
  "llama_alpaca",
  "mita_scholar",
  "coding_sisters",
  "ai_girls_party",
]);

let lastDetectedModelFamily = "";
let lastModelCameoAt = 0;
let lastEffortCameoAt = 0;
function classifyModelFamily(modelName) {
  const s = String(modelName || "").toLowerCase();
  if (!s) return "";
  if (/claude|sonnet|opus|haiku|anthropic/.test(s)) return "claude";
  if (/\bgpt\b|\bo[134]\b|openai/.test(s)) return "gpt";
  if (/gemini|carbon|neon|hydrogen|oxygen|helium|lithium/.test(s)) return "gemini";
  return "";
}
function normalizeEffortTier(raw) {
  const k = String(raw || "").trim().toLowerCase();
  if (!k) return "";
  if (k === "minimal" || k === "none" || k === "off" || k === "low") return "low";
  if (k === "medium" || k === "standard") return "medium";
  if (k === "high" || k === "thinking") return "high";
  if (k === "xhigh" || k === "extra" || k === "extra high") return "xhigh";
  if (k === "max" || k === "ultra") return "max";
  return "";
}
function classifyThinkingEffort(modelName, explicitHint = "") {
  const hinted = normalizeEffortTier(explicitHint);
  if (hinted) return hinted;
  const cleaned = String(modelName || "").replace(/\s*·\s*[^·]+$/, "").trim();
  if (!cleaned) return "";
  const paren = cleaned.match(
    /\((minimal|low|medium|standard|high|xhigh|extra(?:\s+high)?|max|ultra|thinking)(?:\s+thinking)?\)\s*$/i
  );
  if (paren) return normalizeEffortTier(paren[1]);
  const tail = cleaned.match(/\b(Minimal|Low|Medium|Standard|High|XHigh|Extra(?:\s+High)?|Max)\s*$/i);
  if (tail) return normalizeEffortTier(tail[1]);
  return "";
}
function stripThinkingEffortBase(modelName) {
  return String(modelName || "")
    .replace(/\s*·\s*[^·]+$/, "")
    .replace(
      /\s*\((minimal|low|medium|standard|high|xhigh|extra(?:\s+high)?|max|ultra|thinking)(?:\s+thinking)?\)\s*$/i,
      ""
    )
    .replace(/\s+\b(Minimal|Low|Medium|Standard|High|XHigh|Extra(?:\s+High)?|Max)\s*$/i, "")
    .trim()
    .toLowerCase();
}
const VALID_ACCS = new Set(["none", "halo", "crown", "glasses", "wings", "orbit", "prism_veil", "singularity_ring", "dimension_lattice", "genesis_wings"]);
const VALID_CARE_ITEMS = ["fish_jerky", "star_can", "nebula_coffee", "zero_g_drink", "catnip_ball", "aurora_musicbox", "royal_feast", "singularity_elixir"];
const VALID_CARE_AURAS = new Set(["auto", "none", "stardust", "aurora_ring", "zero_g_idle", "cyber_pulse", "royal_prism", "antigravity_god", "astral_sovereign", "supernova_halo", "dimension_grid", "eternal_genesis"]);
const VALID_CARE_BUFFS = new Set(["", "satiety", "zoomie", "float", "resonance"]);
const VALID_WORK_STATES = new Set(["idle", "think", "tool", "wait", "result", "success", "error"]);

function defaultPetBag() {
  return {
    fish_jerky: 2,
    star_can: 0,
    nebula_coffee: 1,
    zero_g_drink: 0,
    catnip_ball: 1,
    aurora_musicbox: 0,
    royal_feast: 0,
    singularity_elixir: 0,
  };
}

function defaultPetCare() {
  return {
    exp: 0,
    starCoins: 50,
    hunger: 82,
    energy: 88,
    mood: 86,
    equippedAcc: "none",
    ownedAccs: ["none"],
    activeAura: "auto",
    bag: defaultPetBag(),
    bagSeeded: true,
    buffKind: "",
    buffUntil: 0,
    totalItemsUsed: 0,
    checkInDate: "",
    checkInStreak: 0,
    dailyDate: "",
    dailyPats: 0,
    dailyFeeds: 0,
    dailySpecial: 0,
    dailyWork: 0,
    dailyClaimed: [],
    lastCareAt: Date.now(),
  };
}

function sanitizePetCare(raw, fallbackAff = 0) {
  const d = defaultPetCare();
  if (!raw || typeof raw !== "object") {
    d.exp = Math.max(0, Math.round(fallbackAff * 2));
    return d;
  }
  if (Number.isFinite(Number(raw.exp))) d.exp = Math.max(0, Math.round(Number(raw.exp)));
  if (Number.isFinite(Number(raw.starCoins))) d.starCoins = Math.max(0, Math.round(Number(raw.starCoins)));
  if (Number.isFinite(Number(raw.hunger))) d.hunger = Math.max(5, Math.min(100, Math.round(Number(raw.hunger))));
  if (Number.isFinite(Number(raw.energy))) d.energy = Math.max(5, Math.min(100, Math.round(Number(raw.energy))));
  if (Number.isFinite(Number(raw.mood))) d.mood = Math.max(5, Math.min(100, Math.round(Number(raw.mood))));
  if (VALID_ACCS.has(raw.equippedAcc)) d.equippedAcc = raw.equippedAcc;
  if (Array.isArray(raw.ownedAccs)) {
    const s = new Set(["none"]);
    for (const a of raw.ownedAccs) if (VALID_ACCS.has(a)) s.add(a);
    d.ownedAccs = [...s];
  }
  if (!d.ownedAccs.includes(d.equippedAcc)) d.equippedAcc = "none";
  if (typeof raw.activeAura === "string" && VALID_CARE_AURAS.has(raw.activeAura)) {
    d.activeAura = raw.activeAura;
  }
  if (raw.bagSeeded && raw.bag && typeof raw.bag === "object") {
    const cleanBag = {};
    for (const k of VALID_CARE_ITEMS) {
      cleanBag[k] = Number.isFinite(Number(raw.bag[k]))
        ? Math.max(0, Math.min(999, Math.round(Number(raw.bag[k]))))
        : 0;
    }
    d.bag = cleanBag;
    d.bagSeeded = true;
  } else {
    // First upgrade to Care 2.0: grant starter pack so user immediately has items to consume!
    d.bag = defaultPetBag();
    d.bagSeeded = true;
  }
  if (typeof raw.buffKind === "string" && VALID_CARE_BUFFS.has(raw.buffKind)) d.buffKind = raw.buffKind;
  if (Number.isFinite(Number(raw.buffUntil))) d.buffUntil = Math.max(0, Math.round(Number(raw.buffUntil)));
  if (d.buffUntil <= Date.now()) {
    d.buffKind = "";
    d.buffUntil = 0;
  }
  if (Number.isFinite(Number(raw.totalItemsUsed))) d.totalItemsUsed = Math.max(0, Math.round(Number(raw.totalItemsUsed)));
  if (typeof raw.checkInDate === "string") d.checkInDate = raw.checkInDate.slice(0, 16);
  if (Number.isFinite(Number(raw.checkInStreak))) d.checkInStreak = Math.max(0, Math.round(Number(raw.checkInStreak)));
  if (typeof raw.dailyDate === "string") d.dailyDate = raw.dailyDate.slice(0, 16);
  if (Number.isFinite(Number(raw.dailyPats))) d.dailyPats = Math.max(0, Math.round(Number(raw.dailyPats)));
  if (Number.isFinite(Number(raw.dailyFeeds))) d.dailyFeeds = Math.max(0, Math.round(Number(raw.dailyFeeds)));
  if (Number.isFinite(Number(raw.dailySpecial))) d.dailySpecial = Math.max(0, Math.round(Number(raw.dailySpecial)));
  if (Number.isFinite(Number(raw.dailyWork))) d.dailyWork = Math.max(0, Math.round(Number(raw.dailyWork)));
  if (Array.isArray(raw.dailyClaimed)) {
    d.dailyClaimed = [...new Set(raw.dailyClaimed.filter((x) => typeof x === "string").slice(0, 12))];
  }
  if (Number.isFinite(Number(raw.lastCareAt))) d.lastCareAt = Number(raw.lastCareAt);
  return d;
}

function bgScaleForBlur(blurPx) {
  const b = Number(blurPx) || 0;
  if (b <= 0) return 1;
  if (b <= 6) return 1.03;
  if (b <= 14) return 1.06;
  return 1.09;
}

function defaultQuotaConfig() {
  return {
    planName: "",
    apiUrl: "",
    apiKey: "",
    unit: "tokens",
    manualTotal: 0,
    manualRemain: 0,
  };
}

function sanitizeQuotaConfig(raw) {
  const d = defaultQuotaConfig();
  if (!raw || typeof raw !== "object") return d;
  if (typeof raw.planName === "string") d.planName = raw.planName.trim().slice(0, 48);
  if (typeof raw.apiUrl === "string") {
    const u = raw.apiUrl.trim().slice(0, 320);
    if (!u || /^https?:\/\//i.test(u)) d.apiUrl = u;
  }
  if (typeof raw.apiKey === "string") d.apiKey = raw.apiKey.trim().slice(0, 256);
  if (["tokens", "credits", "usd", "pct"].includes(raw.unit)) d.unit = raw.unit;
  if (Number.isFinite(Number(raw.manualTotal))) d.manualTotal = Math.max(0, Number(raw.manualTotal));
  if (Number.isFinite(Number(raw.manualRemain))) d.manualRemain = Math.max(0, Number(raw.manualRemain));
  return d;
}

function publicQuotaConfig(cfg) {
  const c = sanitizeQuotaConfig(cfg);
  return {
    planName: c.planName,
    apiUrl: c.apiUrl,
    hasApiKey: Boolean(c.apiKey),
    unit: c.unit,
    manualTotal: c.manualTotal,
    manualRemain: c.manualRemain,
  };
}

function loadPrefs() {
  const defaults = {
    bgEnabled: true,
    bgMode: "video",
    language: "zh-CN",
    customWallpaper: false,
    bgDim: 0.52,
    bgBlur: 0,
    themePreset: "crystal",
    textureEnabled: true,
    specularGlow: true,
    petVisible: true,
    boundToAgy: false,
    autoAttachTheme: true,
    autoExitWithAgy: false,
    splashMode: "full",
    splashEnabled: true,
    codexEffortSlider: true,
    petShadow: true,
    orbPosWin: null,
    orbPosMac: null,
    soundEnabled: true,
    showBubbles: true,
    autoStroll: false,
    festivalMode: "auto",
    petDockMode: "desktop",
    petPerchPct: 16,
    sizePx: 240,
    affinity: 0,
    pats: 0,
    feeds: 0,
    unlockedEggs: [],
    totalEggsTriggered: 0,
    lastFortuneDate: "",
    lastFortuneText: "",
    care: defaultPetCare(),
    quotaConfig: defaultQuotaConfig(),
  };
  try {
    let j = null;
    const candidates = [PREFS_PATH, PREFS_BAK_PATH];
    let sawNonEmptyFile = false;
    for (const candidate of candidates) {
      try {
        if (!fs.existsSync(candidate)) continue;
        const raw = fs.readFileSync(candidate, "utf8").trim();
        if (!raw) continue;
        sawNonEmptyFile = true;
        j = JSON.parse(raw);
        if (j && typeof j === "object") break;
      } catch {
        j = null;
      }
    }
    if (!j && sawNonEmptyFile) {
      prefsLoadCorrupt = true;
      console.warn("[loop-companion] Warning: prefs.json failed to parse; will preserve corrupt backup before next save.");
    }
    if (j && typeof j === "object") {
      if (typeof j?.bgEnabled === "boolean") defaults.bgEnabled = j.bgEnabled;
      if (j?.bgMode === "video" || j?.bgMode === "image") defaults.bgMode = j.bgMode;
      if (DIM_LEVELS.includes(Number(j?.bgDim))) defaults.bgDim = Number(j.bgDim);
      if (BLUR_LEVELS.includes(Number(j?.bgBlur))) defaults.bgBlur = Number(j.bgBlur);
      if (THEME_PRESETS.includes(j?.themePreset)) defaults.themePreset = j.themePreset;
      if (typeof j?.textureEnabled === "boolean") defaults.textureEnabled = j.textureEnabled;
      if (typeof j?.specularGlow === "boolean") defaults.specularGlow = j.specularGlow;
      if (typeof j?.petVisible === "boolean") defaults.petVisible = j.petVisible;
      if (typeof j?.boundToAgy === "boolean") defaults.boundToAgy = j.boundToAgy;
      if (typeof j?.autoAttachTheme === "boolean") defaults.autoAttachTheme = j.autoAttachTheme;
      if (typeof j?.autoExitWithAgy === "boolean") defaults.autoExitWithAgy = j.autoExitWithAgy;
      if (VALID_SPLASH_MODES.includes(j?.splashMode)) {
        defaults.splashMode = j.splashMode;
        defaults.splashEnabled = j.splashMode !== "off";
      } else if (typeof j?.splashEnabled === "boolean") {
        defaults.splashEnabled = j.splashEnabled;
        defaults.splashMode = j.splashEnabled ? "full" : "off";
      }
      if (typeof j?.codexEffortSlider === "boolean") defaults.codexEffortSlider = j.codexEffortSlider;
      if (typeof j?.petShadow === "boolean") defaults.petShadow = j.petShadow;
      if (j?.orbPosWin && Number.isFinite(Number(j.orbPosWin.x)) && Number.isFinite(Number(j.orbPosWin.y))) {
        defaults.orbPosWin = { x: Math.round(Number(j.orbPosWin.x)), y: Math.round(Number(j.orbPosWin.y)) };
      }
      if (j?.orbPosMac && Number.isFinite(Number(j.orbPosMac.x)) && Number.isFinite(Number(j.orbPosMac.y))) {
        defaults.orbPosMac = { x: Math.round(Number(j.orbPosMac.x)), y: Math.round(Number(j.orbPosMac.y)) };
      }
      if (typeof j?.soundEnabled === "boolean") defaults.soundEnabled = j.soundEnabled;
      if (typeof j?.showBubbles === "boolean") defaults.showBubbles = j.showBubbles;
      if (typeof j?.autoStroll === "boolean") defaults.autoStroll = j.autoStroll;
      if (typeof j?.festivalMode === "string" && VALID_FESTIVAL_MODES.includes(j.festivalMode)) {
        defaults.festivalMode = j.festivalMode;
      }
      if (j?.petDockMode === "composer" || j?.petDockMode === "desktop") defaults.petDockMode = j.petDockMode;
      if (Number.isFinite(Number(j?.petPerchPct))) {
        defaults.petPerchPct = Math.max(6, Math.min(94, Math.round(Number(j.petPerchPct))));
      }
      if (typeof j?.language === "string" && I18N.SUPPORTED_LANGS.includes(j.language)) defaults.language = j.language;
      if (typeof j?.customWallpaper === "boolean") defaults.customWallpaper = j.customWallpaper;
      if (Number.isFinite(Number(j?.sizePx))) {
        defaults.sizePx = Math.max(180, Math.min(340, Math.round(Number(j.sizePx))));
      }
      if (Number.isFinite(Number(j?.affinity))) defaults.affinity = Math.max(0, Math.round(Number(j.affinity)));
      if (Number.isFinite(Number(j?.pats))) defaults.pats = Math.max(0, Math.round(Number(j.pats)));
      if (Number.isFinite(Number(j?.feeds))) defaults.feeds = Math.max(0, Math.round(Number(j.feeds)));
      if (Array.isArray(j?.unlockedEggs)) {
        defaults.unlockedEggs = [...new Set(j.unlockedEggs.filter((id) => VALID_EGG_IDS.has(id)))];
      }
      if (Number.isFinite(Number(j?.totalEggsTriggered))) {
        defaults.totalEggsTriggered = Math.max(0, Math.round(Number(j.totalEggsTriggered)));
      }
      if (typeof j?.lastFortuneDate === "string") defaults.lastFortuneDate = j.lastFortuneDate.slice(0, 20);
      if (typeof j?.lastFortuneText === "string") defaults.lastFortuneText = j.lastFortuneText.slice(0, 120);
      defaults.care = sanitizePetCare(j?.care, defaults.affinity);
      defaults.quotaConfig = sanitizeQuotaConfig(j?.quotaConfig);
      if (j?.savedQuota && typeof j.savedQuota === "object") {
        defaults.savedQuota = {
          planName: typeof j.savedQuota.planName === "string" ? j.savedQuota.planName.slice(0, 48) : "",
          credits: typeof j.savedQuota.credits === "string" ? j.savedQuota.credits.slice(0, 48) : "",
          models: Array.isArray(j.savedQuota.models)
            ? j.savedQuota.models
                .filter((m) => m && typeof m.name === "string" && Number.isFinite(Number(m.pct)))
                .slice(0, 8)
                .map((m) => ({
                  name: m.name.slice(0, 44),
                  group: typeof m.group === "string" ? m.group.slice(0, 24) : "",
                  window: typeof m.window === "string" ? m.window.slice(0, 16) : "",
                  pct: Math.max(0, Math.min(100, Math.round(Number(m.pct)))),
                  reset: typeof m.reset === "string" ? m.reset.slice(0, 40) : "",
                  resetEpochSec: Number.isFinite(Number(m.resetEpochSec)) && Number(m.resetEpochSec) > 0 ? Math.round(Number(m.resetEpochSec)) : 0,
                }))
            : [],
          updatedAt: Number.isFinite(Number(j.savedQuota.updatedAt)) ? Number(j.savedQuota.updatedAt) : 0,
        };
      }
    }
  } catch {}
  return defaults;
}

function savePrefs(prefs) {
  const tmpPath = `${PREFS_PATH}.tmp-${process.pid}`;
  try {
    if (prefsLoadCorrupt && fs.existsSync(PREFS_PATH)) {
      prefsLoadCorrupt = false;
      try {
        fs.copyFileSync(PREFS_PATH, `${PREFS_PATH}.corrupt-${Date.now()}`);
      } catch {}
    }
    const serialized = JSON.stringify(prefs, null, 2);
    fs.writeFileSync(tmpPath, serialized, "utf8");
    try {
      fs.copyFileSync(tmpPath, PREFS_BAK_PATH);
    } catch {}
    try {
      fs.renameSync(tmpPath, PREFS_PATH);
    } catch {
      fs.copyFileSync(tmpPath, PREFS_PATH);
      try { fs.unlinkSync(tmpPath); } catch {}
    }
  } catch {
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
  }
}

function publicPrefs(prefs) {
  return {
    ...prefs,
    quotaConfig: publicQuotaConfig(prefs?.quotaConfig),
  };
}

let currentPrefs = loadPrefs();
let currentWorkState = "idle";
let cdpConnected = false;
let panelIsOpen = false;
let latestComposerRect = null;
let latestAgyWindowRect = null;
let lastMacAgyWinProbeAt = 0;
let macAgyWinProbeInFlight = null;

function updateLatestAgyWindowRect(raw, source = "cdp") {
  if (!raw || typeof raw !== "object") return latestAgyWindowRect;
  const w = Math.round(Number(raw.w) || 0);
  const h = Math.round(Number(raw.h) || 0);
  if (w < 360 || h < 260) return latestAgyWindowRect;
  const x = Math.round(Number(raw.x) || 0);
  const y = Math.round(Number(raw.y) || 0);
  const visible = raw.visible !== false;
  const focused = Boolean(raw.focused);
  const windowId = String(raw.windowId || "");
  if (
    !focused &&
    latestAgyWindowRect &&
    latestAgyWindowRect.focused &&
    windowId &&
    latestAgyWindowRect.windowId &&
    windowId !== latestAgyWindowRect.windowId &&
    Date.now() - (latestAgyWindowRect.updatedAt || 0) < 2000
  ) {
    return latestAgyWindowRect;
  }
  const prevSig = latestAgyWindowRect
    ? [latestAgyWindowRect.x, latestAgyWindowRect.y, latestAgyWindowRect.w, latestAgyWindowRect.h, latestAgyWindowRect.visible ? 1 : 0].join(",")
    : "";
  const nextSig = [x, y, w, h, visible ? 1 : 0].join(",");
  latestAgyWindowRect = {
    x,
    y,
    w,
    h,
    visible,
    focused,
    windowId,
    source,
    updatedAt: Date.now(),
  };
  if (nextSig !== prevSig) {
    broadcastEvent("agy-window-rect", latestAgyWindowRect);
  }
  return latestAgyWindowRect;
}

async function probeMacAgyWindowSubprocess(opts = {}) {
  if (process.platform !== "darwin") return { rect: latestAgyWindowRect, occluded: false };
  const checkOcc = Boolean(opts.checkOcclusion);
  const now = Date.now();
  if (!checkOcc && macAgyWinProbeInFlight) return macAgyWinProbeInFlight;
  if (!checkOcc && latestAgyWindowRect && now - lastMacAgyWinProbeAt < 1100) {
    return { rect: latestAgyWindowRect, occluded: false };
  }
  lastMacAgyWinProbeAt = now;
  const targetPid = Number(opts.pid) || 0;
  const cgX = Number(opts.cgX) || 0;
  const cgY = Number(opts.cgY) || 0;
  const script = `
    ObjC.import("AppKit");
    ObjC.import("CoreGraphics");
    var tPid = ${targetPid};
    if (tPid <= 0) {
      var apps = $.NSWorkspace.sharedWorkspace.runningApplications;
      for (var i = 0; i < apps.count; i++) {
        var a = apps.objectAtIndex(i);
        var nm = a.localizedName ? String(ObjC.unwrap(a.localizedName)) : "";
        var pObj = a.bundleURL;
        var ps = pObj && pObj.path ? String(ObjC.unwrap(pObj.path)) : "";
        if (ps.indexOf("/Contents/Frameworks/") !== -1 || nm.indexOf("Helper") !== -1) continue;
        var bid = a.bundleIdentifier ? String(ObjC.unwrap(a.bundleIdentifier)) : "";
        if (bid === "com.google.antigravity" || nm === "Antigravity" || ps.slice(-16) === "/Antigravity.app" || ps.slice(-10) === "/哈基米.app") { tPid = a.processIdentifier; break; }
      }
    }
    var raw = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, $.kCGNullWindowID);
    var list = raw ? ObjC.deepUnwrap(ObjC.castRefToObject(raw)) : [];
    var best = null, bestArea = 0, occluded = false, sawAgyFront = false;
    var checkOcc = ${checkOcc ? "true" : "false"};
    var cx = ${Number.isFinite(cgX) ? cgX.toFixed(1) : "0"}, cy = ${Number.isFinite(cgY) ? cgY.toFixed(1) : "0"};
    for (var j = 0; j < list.length; j++) {
      var w = list[j];
      if (w.kCGWindowLayer !== 0) continue;
      var b = w.kCGWindowBounds;
      if (!b) continue;
      if (w.kCGWindowOwnerPID === tPid) {
        if (b.Width >= 360 && b.Height >= 260) {
          sawAgyFront = true;
          var area = b.Width * b.Height;
          if (area > bestArea) { bestArea = area; best = b; }
        }
        continue;
      }
      if (checkOcc && !sawAgyFront && !occluded && b.Width >= 40 && b.Height >= 40) {
        if (typeof w.kCGWindowAlpha === "number" && w.kCGWindowAlpha < 0.08) continue;
        if (cx >= b.X && cx <= b.X + b.Width && cy >= b.Y && cy <= b.Y + b.Height) occluded = true;
      }
    }
    JSON.stringify({ rect: best ? { x: best.X, y: best.Y, w: best.Width, h: best.Height, visible: true } : null, occluded: occluded });
  `;
  const runPromise = execFileAsync("/usr/bin/osascript", ["-l", "JavaScript", "-e", script], { timeout: 1800 })
    .then(({ stdout }) => {
      const parsed = JSON.parse(String(stdout || "").trim() || "{}");
      if (parsed && parsed.rect) {
        updateLatestAgyWindowRect(parsed.rect, "mac-subproc");
      }
      return { rect: latestAgyWindowRect, occluded: Boolean(parsed?.occluded) };
    })
    .catch(() => ({ rect: latestAgyWindowRect, occluded: false }))
    .finally(() => {
      if (!checkOcc) macAgyWinProbeInFlight = null;
    });
  if (!checkOcc) macAgyWinProbeInFlight = runPromise;
  return runPromise;
}
let uninstallingPauseTick = false;
let lastDomWorkAt = 0;
let lastTransientState = "";
let lastTransientAt = 0;
let transientResetTimer = null;
const domWindowStates = new Map();
const windowModelFamilies = new Map();
const windowModelStates = new Map();
const seenThinkingEfforts = new Set();
const sseClients = new Set();
let activeServer = null;
const RELAUNCH_SCRIPT_PATH = path.join(BASE_DIR, "relaunch-antigravity-themed.mjs");
const MACOS_INSTALLER_SCRIPT_PATH = path.join(BASE_DIR, "install-macos-autostart.mjs");
const MACOS_LAUNCHER_NAME = "Antigravity (哈基米).app";

function findMacosLauncherPath() {
  if (!IS_MAC) return "";
  for (const dir of ["/Applications", path.join(os.homedir(), "Applications")]) {
    const p = path.join(dir, MACOS_LAUNCHER_NAME);
    try {
      if (fs.existsSync(path.join(p, "Contents", "MacOS", "launch"))) return p;
    } catch {}
  }
  return "";
}

let relaunchInFlightUntil = 0;
let activeRelaunchChild = null;
function triggerThemedRelaunch(reason = "manual") {
  const now = Date.now();
  if (now < relaunchInFlightUntil) return false;
  relaunchInFlightUntil = now + 22000;
  if (!USE_EMBEDDED_PET && IS_WIN) {
    ensureFloatingPetRunning().catch(() => {});
  }
  console.log(`[loop-companion] Triggering themed Antigravity relaunch (reason=${reason})...`);
  const child = spawn(process.execPath, [RELAUNCH_SCRIPT_PATH], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  activeRelaunchChild = child;
  child.on("error", (err) => {
    if (activeRelaunchChild === child) activeRelaunchChild = null;
    relaunchInFlightUntil = Math.min(relaunchInFlightUntil, Date.now() + 2500);
    recordRuntimeError("companion:relaunch", err?.message || String(err));
    console.error("[loop-companion] Failed to spawn relaunch script:", err?.message || err);
  });
  child.on("exit", (code) => {
    if (activeRelaunchChild === child) activeRelaunchChild = null;
    if (cdpConnected) {
      relaunchInFlightUntil = 0;
      return;
    }
    const graceMs = code === 0 ? 3500 : 2500;
    relaunchInFlightUntil = Math.min(relaunchInFlightUntil, Date.now() + graceMs);
    scheduleNextTick(60);
  });
  child.unref();
  return true;
}
const COMPANION_LOG_PATH = path.join(BASE_DIR, "loop-companion.log");

// --- Privacy-Safe Bug & Diagnostic Reporter (for GitHub Issues & Fuse Triage) ---
const MAX_RUNTIME_ERRORS = 40;
const runtimeErrorLog = [];

function sanitizeDiagnosticText(input) {
  let s = String(input ?? "");
  if (!s) return "";
  s = s.replace(/\/Users\/[^/\s"'`<>|]+/g, "/Users/<user>");
  s = s.replace(/\/home\/[^/\s"'`<>|]+/g, "/home/<user>");
  s = s.replace(/[A-Za-z]:\\Users\\[^\\\s"'`<>|]+/gi, "C:\\Users\\<user>");
  s = s.replace(/[A-Za-z]:\/Users\/[^/\s"'`<>|]+/gi, "C:/Users/<user>");
  s = s.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer <redacted>");
  s = s.replace(/\b(?:ghp|gho|ghu|ghs|ghr|github_pat|sk|AIza)[A-Za-z0-9_-]{12,}\b/g, "<redacted_token>");
  s = s.replace(/(api[_-]?key|token|secret|authorization)\s*[:=]\s*["']?[^\s"',&}]+/gi, "$1=<redacted>");
  s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "<redacted_email>");
  return s;
}

function recordRuntimeError(source, message, detail = "") {
  const entry = {
    ts: new Date().toISOString(),
    source: String(source || "companion").slice(0, 32),
    message: sanitizeDiagnosticText(String(message || "Unknown error")).slice(0, 360),
    detail: sanitizeDiagnosticText(String(detail || "")).slice(0, 600),
  };
  const prev = runtimeErrorLog[runtimeErrorLog.length - 1];
  if (prev && prev.source === entry.source && prev.message === entry.message) {
    prev.count = (prev.count || 1) + 1;
    prev.ts = entry.ts;
    return;
  }
  runtimeErrorLog.push(entry);
  if (runtimeErrorLog.length > MAX_RUNTIME_ERRORS) {
    runtimeErrorLog.splice(0, runtimeErrorLog.length - MAX_RUNTIME_ERRORS);
  }
}

process.on("unhandledRejection", (reason) => {
  const msg = reason instanceof Error ? reason.message : String(reason);
  const stack = reason instanceof Error ? String(reason.stack || "") : "";
  recordRuntimeError("companion:rejection", msg, stack.split("\n").slice(0, 4).join(" | "));
});

process.on("uncaughtException", (err) => {
  const msg = err instanceof Error ? err.message : String(err);
  const stack = err instanceof Error ? String(err.stack || "") : "";
  recordRuntimeError("companion:exception", msg, stack.split("\n").slice(0, 4).join(" | "));
  console.error("[loop-companion] Uncaught exception (recovered):", msg);
});

function readSanitizedLogTail(filePath, maxLines = 24) {
  try {
    if (!fs.existsSync(filePath)) return [];
    const st = fs.statSync(filePath);
    const readBytes = Math.min(st.size, 32768);
    if (readBytes <= 0) return [];
    const fd = fs.openSync(filePath, "r");
    const buf = Buffer.alloc(readBytes);
    fs.readSync(fd, buf, 0, readBytes, st.size - readBytes);
    fs.closeSync(fd);
    return buf
      .toString("utf8")
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0)
      .slice(-maxLines)
      .map((l) => sanitizeDiagnosticText(l).slice(0, 260));
  } catch {
    return [];
  }
}

function buildBugDiagnosticBundle(opts = {}) {
  const includeConfig = opts.includeConfig !== false;
  const includeLogs = opts.includeLogs !== false;
  const category = String(opts.category || "ui").slice(0, 24);
  const userTitle = sanitizeDiagnosticText(String(opts.title || "").trim()).slice(0, 120);
  const userDesc = sanitizeDiagnosticText(String(opts.description || "").trim()).slice(0, 2000);
  const repoSlug = (localVersionMeta.repo || "hillarybeasley8876-dot/antigravity-hakimi-theme").trim();
  const osTag = IS_MAC ? "macOS" : IS_WIN ? "Windows" : process.platform;

  const diagnostic = {
    schema: "hakimi-bug-report-v1",
    generatedAt: new Date().toISOString(),
    category,
    theme: {
      version: VERSION,
      hostMode: USE_EMBEDDED_PET ? "embedded" : "native",
      cdpConnected,
      workState: currentWorkState,
      sseClients: sseClients.size,
      updateError: sanitizeDiagnosticText(updateRuntime.error || ""),
    },
    system: {
      platform: process.platform,
      osTag,
      release: os.release(),
      arch: process.arch,
      node: process.version,
    },
  };

  if (includeConfig) {
    diagnostic.prefs = {
      language: currentPrefs.language || "zh-CN",
      bgEnabled: Boolean(currentPrefs.bgEnabled),
      bgMode: currentPrefs.bgMode,
      bgDim: currentPrefs.bgDim,
      bgBlur: currentPrefs.bgBlur,
      themePreset: currentPrefs.themePreset,
      textureEnabled: Boolean(currentPrefs.textureEnabled),
      specularGlow: Boolean(currentPrefs.specularGlow),
      customWallpaper: Boolean(currentPrefs.customWallpaper),
      petVisible: Boolean(currentPrefs.petVisible),
      petDockMode: currentPrefs.petDockMode || "desktop",
      boundToAgy: Boolean(currentPrefs.boundToAgy),
      autoAttachTheme: currentPrefs.autoAttachTheme !== false,
      autoExitWithAgy: Boolean(currentPrefs.autoExitWithAgy),
      splashEnabled: currentPrefs.splashEnabled !== false,
      petShadow: currentPrefs.petShadow !== false,
      soundEnabled: Boolean(currentPrefs.soundEnabled),
      showBubbles: Boolean(currentPrefs.showBubbles),
      autoStroll: Boolean(currentPrefs.autoStroll),
      sizePx: currentPrefs.sizePx,
      unlockedEggsCount: (currentPrefs.unlockedEggs || []).length,
      hasCustomQuotaApi: Boolean(currentPrefs.quotaConfig?.apiUrl),
    };
  }

  const recentErrors = includeLogs ? runtimeErrorLog.slice(-20) : [];
  const companionLogTail = includeLogs ? readSanitizedLogTail(COMPANION_LOG_PATH, 24) : [];
  const petLogTail = includeLogs ? readSanitizedLogTail(PET_LOG_PATH, 24) : [];
  if (includeLogs) {
    diagnostic.errorCount = runtimeErrorLog.length;
    diagnostic.recentErrors = recentErrors;
  }

  const catLabels = {
    ui: "UI/显示",
    pet: "桌宠交互",
    windows: "Windows",
    update: "更新/安装",
    feature: "建议",
  };
  const catLabel = catLabels[category] || category;
  const issueTitle = `[${category === "feature" ? "Feature" : "Bug"}][v${VERSION}][${osTag}][${catLabel}] ${userTitle || "问题反馈与诊断上报"}`;

  const diagJsonPretty = JSON.stringify(diagnostic, null, 2);
  const fullSections = [
    `## 问题描述 / Description`,
    userDesc || "_（请在此补充复现步骤，也可直接粘贴截图）_",
    "",
    `## 脱敏环境与配置诊断 / Sanitized Diagnostic (\`hakimi-bug-report-v1\`)`,
    "```json",
    diagJsonPretty,
    "```",
  ];
  if (includeLogs && (companionLogTail.length || petLogTail.length)) {
    fullSections.push(
      "",
      "<details>",
      "<summary>最近运行日志（已自动脱敏） / Recent Sanitized Logs</summary>",
      "",
      companionLogTail.length ? "**loop-companion.log**\n```text\n" + companionLogTail.join("\n") + "\n```" : "",
      petLogTail.length ? "**floating-pet.log**\n```text\n" + petLogTail.join("\n") + "\n```" : "",
      "</details>"
    );
  }
  const fullMarkdown = fullSections.filter((s) => s !== null && s !== undefined).join("\n");

  const urlDiag = {
    ...diagnostic,
    recentErrors: includeLogs ? runtimeErrorLog.slice(-8) : undefined,
  };
  let urlBody = [
    `## 问题描述 / Description`,
    userDesc || "_（请补充复现步骤，可直接粘贴截图；完整日志也已自动复制到剪贴板，可按需粘贴）_",
    "",
    `## 脱敏诊断数据 (\`hakimi-bug-report-v1\`)`,
    "```json",
    JSON.stringify(urlDiag, null, 2),
    "```",
  ].join("\n");
  if (includeLogs && companionLogTail.length) {
    const shortLogs = companionLogTail.slice(-10).join("\n");
    const candidate = `${urlBody}\n\n<details>\n<summary>Recent Logs (tail)</summary>\n\n\`\`\`text\n${shortLogs}\n\`\`\`\n</details>`;
    if (encodeURIComponent(candidate).length < 5200) urlBody = candidate;
  }

  const labels = [category === "feature" ? "enhancement" : "bug", "user-report"];
  if (IS_WIN) labels.push("windows");
  else if (IS_MAC) labels.push("macos");

  const repoIssuesUrl = `https://github.com/${repoSlug}/issues`;
  const issueUrl =
    `${repoIssuesUrl}/new?labels=${encodeURIComponent(labels.join(","))}` +
    `&title=${encodeURIComponent(issueTitle)}` +
    `&body=${encodeURIComponent(urlBody)}`;

  return {
    diagnostic,
    issueTitle,
    fullMarkdown,
    issueUrl,
    repoIssuesUrl,
    errorCount: runtimeErrorLog.length,
  };
}

function copyTextToClipboard(text) {
  return new Promise((resolve) => {
    try {
      let proc = null;
      if (IS_MAC) {
        proc = spawn("/usr/bin/pbcopy", [], { stdio: ["pipe", "ignore", "ignore"] });
      } else if (IS_WIN) {
        proc = spawn(
          "powershell.exe",
          [
            "-NoProfile",
            "-Command",
            "[Console]::InputEncoding = [System.Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())",
          ],
          { stdio: ["pipe", "ignore", "ignore"], windowsHide: true }
        );
      } else {
        proc = spawn("xclip", ["-selection", "clipboard"], { stdio: ["pipe", "ignore", "ignore"] });
      }
      proc.on("error", () => resolve(false));
      proc.on("close", (code) => resolve(code === 0));
      proc.stdin.end(String(text || ""), "utf8");
    } catch {
      resolve(false);
    }
  });
}

function openExternalUrl(url) {
  if (!/^https:\/\/github\.com\//.test(String(url || ""))) return false;
  try {
    if (IS_MAC) {
      spawn("/usr/bin/open", [url], { detached: true, stdio: "ignore" }).unref();
    } else if (IS_WIN) {
      spawn("explorer.exe", [url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
    } else {
      spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
    }
    return true;
  } catch {
    return false;
  }
}

function exportDiagnosticToFile(markdown) {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const fileName = `hakimi-bug-report-v${VERSION}-${stamp}.md`;
  const desktopDir = path.join(os.homedir(), "Desktop");
  const targetDir = fs.existsSync(desktopDir) ? desktopDir : BASE_DIR;
  const outPath = path.join(targetDir, fileName);
  fs.writeFileSync(outPath, String(markdown || ""), "utf8");
  return outPath;
}

// --- GitHub Release Auto-Checker & Zip Overwrite Updater ---
const localVersionMeta = readLocalVersionMeta(VERSION_JSON_PATH, VERSION);
const updateRuntime = {
  checking: false,
  installing: false,
  hasUpdate: false,
  pendingRestart: false,
  restarting: false,
  currentVersion: VERSION,
  remoteVersion: localVersionMeta.version || VERSION,
  zipUrl: localVersionMeta.zipUrl || "",
  releaseZipUrl: localVersionMeta.releaseZipUrl || "",
  codeZipUrl: localVersionMeta.codeZipUrl || "",
  pack106ZipUrl: localVersionMeta.pack106ZipUrl || DEFAULT_PACK106_ZIP_URL,
  notes: localVersionMeta.notes || {},
  stage: "idle",
  progressPct: 0,
  downloadedBytes: 0,
  totalBytes: 0,
  changedFiles: 0,
  updateMethod: "",
  checkedAt: 0,
  error: "",
  installedVersion: "",
};

function publicUpdateStatus() {
  return {
    checking: updateRuntime.checking,
    installing: updateRuntime.installing,
    hasUpdate: updateRuntime.hasUpdate,
    pendingRestart: updateRuntime.pendingRestart,
    restarting: updateRuntime.restarting,
    currentVersion: updateRuntime.currentVersion,
    remoteVersion: updateRuntime.remoteVersion,
    notes: updateRuntime.notes,
    stage: updateRuntime.stage,
    progressPct: updateRuntime.progressPct,
    downloadedBytes: updateRuntime.downloadedBytes,
    totalBytes: updateRuntime.totalBytes,
    changedFiles: updateRuntime.changedFiles,
    updateMethod: updateRuntime.updateMethod,
    checkedAt: updateRuntime.checkedAt,
    error: updateRuntime.error,
    installedVersion: updateRuntime.installedVersion,
  };
}

function emitUpdateStatus() {
  broadcastEvent("update-status", publicUpdateStatus());
}

async function checkForUpdates({ manual = false } = {}) {
  if (updateRuntime.installing || updateRuntime.restarting) return publicUpdateStatus();
  if (updateRuntime.pendingRestart && !manual) return publicUpdateStatus();
  if (updateRuntime.checking) return publicUpdateStatus();
  updateRuntime.checking = true;
  updateRuntime.error = "";
  if (manual && !updateRuntime.pendingRestart) {
    updateRuntime.stage = "checking";
    emitUpdateStatus();
  }
  try {
    const res = await checkRemoteVersion({
      currentVersion: updateRuntime.pendingRestart ? (updateRuntime.installedVersion || VERSION) : VERSION,
      defaultZipUrl: localVersionMeta.zipUrl || undefined,
      userAgent: `antigravity-hakimi-theme/${VERSION}`,
    });
    updateRuntime.remoteVersion = res.remoteVersion;
    updateRuntime.zipUrl = res.zipUrl || updateRuntime.zipUrl;
    updateRuntime.releaseZipUrl = res.releaseZipUrl || "";
    updateRuntime.codeZipUrl = res.codeZipUrl || "";
    if (res.pack106ZipUrl) updateRuntime.pack106ZipUrl = res.pack106ZipUrl;
    updateRuntime.notes = res.notes && Object.keys(res.notes).length ? res.notes : updateRuntime.notes;
    updateRuntime.checkedAt = res.checkedAt;
    if (updateRuntime.pendingRestart && !res.hasUpdate) {
      updateRuntime.hasUpdate = false;
      updateRuntime.stage = "ready_to_restart";
    } else {
      updateRuntime.hasUpdate = res.hasUpdate;
      if (res.hasUpdate) updateRuntime.pendingRestart = false;
      updateRuntime.stage = res.hasUpdate ? "available" : "up_to_date";
    }
    updateRuntime.error = "";
  } catch (err) {
    updateRuntime.error = String(err?.message || err);
    if (!updateRuntime.pendingRestart) updateRuntime.stage = "error";
    updateRuntime.checkedAt = Date.now();
  } finally {
    updateRuntime.checking = false;
    emitUpdateStatus();
  }
  return publicUpdateStatus();
}

// --- Dynamic 106-Action Manifest Filter & 1-Click Expansion Pack Installer ---
function buildDynamicSheetsManifest() {
  const manifestPath = path.join(SHEETS_DIR, "manifest.json");
  const raw = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const allClips = raw && raw.clips && typeof raw.clips === "object" ? raw.clips : {};
  const availableClips = {};
  const catalogClips = Object.keys(allClips);
  for (const name of catalogClips) {
    const meta = allClips[name];
    if (!meta || !Array.isArray(meta.files) || meta.files.length === 0) continue;
    const allPresent = meta.files.every((f) => ALLOWED_WEBP_RE.test(f) && fs.existsSync(path.join(SHEETS_DIR, f)));
    if (allPresent) availableClips[name] = meta;
  }
  const installedCount = Object.keys(availableClips).length;
  const totalCatalogCount = catalogClips.length;
  return {
    ...raw,
    clips: availableClips,
    catalogClips,
    installedCount,
    totalCatalogCount,
    pack106Installed: installedCount >= Math.min(100, totalCatalogCount),
  };
}

const pack106Runtime = {
  installing: false,
  stage: "idle",
  progressPct: 0,
  downloadedBytes: 0,
  totalBytes: 0,
  error: "",
  copied: 0,
};

function publicPack106Status() {
  let installedCount = 0;
  let totalCatalogCount = 106;
  let pack106Installed = false;
  try {
    const dyn = buildDynamicSheetsManifest();
    installedCount = dyn.installedCount;
    totalCatalogCount = dyn.totalCatalogCount;
    pack106Installed = dyn.pack106Installed;
  } catch {}
  return {
    installing: pack106Runtime.installing,
    stage: pack106Installed && !pack106Runtime.installing ? "installed" : pack106Runtime.stage,
    progressPct: pack106Installed && !pack106Runtime.installing ? 100 : pack106Runtime.progressPct,
    downloadedBytes: pack106Runtime.downloadedBytes,
    totalBytes: pack106Runtime.totalBytes,
    error: pack106Runtime.error,
    copied: pack106Runtime.copied,
    installedCount,
    totalCatalogCount,
    pack106Installed,
  };
}

function emitPack106Status() {
  broadcastEvent("pack106-status", publicPack106Status());
}

async function installPack106Archive() {
  if (pack106Runtime.installing) return publicPack106Status();
  pack106Runtime.installing = true;
  pack106Runtime.stage = "downloading";
  pack106Runtime.progressPct = 2;
  pack106Runtime.downloadedBytes = 0;
  pack106Runtime.totalBytes = 0;
  pack106Runtime.error = "";
  pack106Runtime.copied = 0;
  emitPack106Status();

  try {
    let packUrl = updateRuntime.pack106ZipUrl || localVersionMeta.pack106ZipUrl || DEFAULT_PACK106_ZIP_URL;
    try {
      const fresh = await checkRemoteVersion({
        currentVersion: VERSION,
        userAgent: `antigravity-hakimi-theme/${VERSION}`,
      });
      if (fresh?.pack106ZipUrl) {
        packUrl = fresh.pack106ZipUrl;
        updateRuntime.pack106ZipUrl = fresh.pack106ZipUrl;
      }
    } catch {}

    const res = await installPack106FromUrl({
      packUrl,
      sheetsDir: SHEETS_DIR,
      userAgent: `antigravity-hakimi-theme/${VERSION}`,
      onStage: (patch) => {
        if (patch.stage) pack106Runtime.stage = patch.stage;
        if (typeof patch.progressPct === "number") pack106Runtime.progressPct = patch.progressPct;
        if (typeof patch.downloadedBytes === "number") pack106Runtime.downloadedBytes = patch.downloadedBytes;
        if (typeof patch.totalBytes === "number") pack106Runtime.totalBytes = patch.totalBytes;
        emitPack106Status();
      },
    });
    pack106Runtime.copied = res.copied || 0;
    pack106Runtime.stage = "installed";
    pack106Runtime.progressPct = 100;
    pack106Runtime.error = "";
    const dyn = buildDynamicSheetsManifest();
    broadcastEvent("manifest-updated", {
      installedCount: dyn.installedCount,
      totalCatalogCount: dyn.totalCatalogCount,
      pack106Installed: dyn.pack106Installed,
    });
  } catch (err) {
    pack106Runtime.stage = "error";
    pack106Runtime.error = String(err?.message || err);
  } finally {
    pack106Runtime.installing = false;
    emitPack106Status();
  }
  return publicPack106Status();
}

function shutdownCompanionAndPet(reason = "auto-exit") {
  console.log(`[loop-companion] Shutting down theme companion & pet (${reason})...`);
  uninstallingPauseTick = true;
  if (nextTickTimer) {
    clearTimeout(nextTickTimer);
    nextTickTimer = null;
  }
  for (const client of sseClients) {
    try { client.destroy(); } catch {}
  }
  sseClients.clear();
  try {
    activeServer?.close?.();
  } catch {}
  if (IS_WIN) {
    try {
      execFileSync("taskkill.exe", ["/F", "/IM", "floating-pet-win.exe"], {
        windowsHide: true,
        stdio: "ignore",
        timeout: 3000,
      });
    } catch {}
    setTimeout(() => process.exit(0), 120);
    return;
  }
  if (IS_MAC) {
    const uid = typeof process.getuid === "function" ? process.getuid() : "";
    const petKill = `/usr/bin/pkill -f "/usr/bin/osascript -l JavaScript ${PET_SCRIPT_PATH}" >/dev/null 2>&1 || true`;
    const findLaunchLabels = (kind) => {
      const labels = new Set(
        kind === "loop"
          ? ["com.hakimi.antigravity-loop", "com.era.gemini-hakimi-loop"]
          : ["com.hakimi.antigravity-pet", "com.era.gemini-hakimi-pet"]
      );
      try {
        const laDir = path.join(os.homedir(), "Library", "LaunchAgents");
        if (fs.existsSync(laDir)) {
          const needle = kind === "loop" ? /loop-companion\.mjs|hakimi.*loop/i : /floating-pet\.js|hakimi.*pet/i;
          for (const name of fs.readdirSync(laDir)) {
            if (!name.endsWith(".plist")) continue;
            const full = path.join(laDir, name);
            try {
              const raw = fs.readFileSync(full, "utf8");
              if (!needle.test(name) && !needle.test(raw)) continue;
              const m = raw.match(/<key>Label<\/key>\s*<string>([^<]+)<\/string>/);
              if (m && m[1]) labels.add(m[1].trim());
            } catch {}
          }
        }
      } catch {}
      return [...labels].filter((l) => /^[a-zA-Z0-9._-]+$/.test(l));
    };
    const allLabels = [...findLaunchLabels("pet"), ...findLaunchLabels("loop")].join(" ");
    const cmd =
      uid !== ""
        ? `sleep 0.15; ${petKill}; for L in ${allLabels}; do if launchctl print "gui/${uid}/$L" >/dev/null 2>&1; then launchctl bootout "gui/${uid}/$L" >/dev/null 2>&1 || true; fi; done`
        : `sleep 0.15; ${petKill}`;
    const child = spawn("/bin/sh", ["-c", cmd], { detached: true, stdio: "ignore" });
    child.unref();
    setTimeout(() => process.exit(0), 250);
    return;
  }
  setTimeout(() => process.exit(0), 120);
}

function restartCompanionAndPet() {
  suppressNativePetExitSyncUntil = Date.now() + 10000;
  for (const client of sseClients) {
    try { client.destroy(); } catch {}
  }
  sseClients.clear();
  try {
    activeServer?.close?.();
  } catch {}
  const loopJs = path.join(BASE_DIR, "loop-companion.mjs");
  if (IS_MAC) {
    const uid = typeof process.getuid === "function" ? process.getuid() : "";
    const petKill = `/usr/bin/pkill -f "/usr/bin/osascript -l JavaScript ${PET_SCRIPT_PATH}" >/dev/null 2>&1 || true`;
    const findLaunchLabels = (kind) => {
      const labels = new Set(
        kind === "loop"
          ? ["com.hakimi.antigravity-loop", "com.era.gemini-hakimi-loop"]
          : ["com.hakimi.antigravity-pet", "com.era.gemini-hakimi-pet"]
      );
      try {
        const laDir = path.join(os.homedir(), "Library", "LaunchAgents");
        if (fs.existsSync(laDir)) {
          const needle = kind === "loop" ? /loop-companion\.mjs|hakimi.*loop/i : /floating-pet\.js|hakimi.*pet/i;
          for (const name of fs.readdirSync(laDir)) {
            if (!name.endsWith(".plist")) continue;
            const full = path.join(laDir, name);
            try {
              const raw = fs.readFileSync(full, "utf8");
              if (!needle.test(name) && !needle.test(raw)) continue;
              const m = raw.match(/<key>Label<\/key>\s*<string>([^<]+)<\/string>/);
              if (m && m[1]) labels.add(m[1].trim());
            } catch {}
          }
        }
      } catch {}
      return [...labels].filter((l) => /^[a-zA-Z0-9._-]+$/.test(l));
    };
    const loopLabels = findLaunchLabels("loop");
    const petLabels = findLaunchLabels("pet");
    const loopList = loopLabels.join(" ");
    const petList = petLabels.join(" ");
    const cmd =
      uid !== ""
        ? `sleep 0.4; KICKED_LOOP=0; for L in ${loopList}; do if launchctl print "gui/${uid}/$L" >/dev/null 2>&1; then launchctl kickstart -k "gui/${uid}/$L"; KICKED_LOOP=1; break; fi; done; if [ "$KICKED_LOOP" = "1" ]; then sleep 0.45; KICKED_PET=0; for P in ${petList}; do if launchctl print "gui/${uid}/$P" >/dev/null 2>&1; then launchctl kickstart -k "gui/${uid}/$P" >/dev/null 2>&1 && KICKED_PET=1 && break; fi; done; if [ "$KICKED_PET" = "0" ]; then ${petKill}; fi; else ${petKill}; nohup "${process.execPath}" "${loopJs}" >/dev/null 2>&1 & fi`
        : `sleep 0.4; ${petKill}; nohup "${process.execPath}" "${loopJs}" >/dev/null 2>&1 &`;
    const child = spawn("/bin/sh", ["-c", cmd], { detached: true, stdio: "ignore" });
    child.unref();
    setTimeout(() => process.exit(0), 200);
    return;
  }
  if (IS_WIN) {
    const outLog = path.join(BASE_DIR, "companion.log");
    const errLog = path.join(BASE_DIR, "companion.err.log");
    const startPs1 = path.join(BASE_DIR, "start-windows.ps1");
    const helperCode = `
const fs = require("node:fs");
const { spawn, execFileSync } = require("node:child_process");
const oldPid = ${process.pid};
const nodeBin = ${JSON.stringify(process.execPath)};
const loopJs = ${JSON.stringify(loopJs)};
const startPs1 = ${JSON.stringify(startPs1)};
const baseDir = ${JSON.stringify(BASE_DIR)};
const outLog = ${JSON.stringify(outLog)};
const errLog = ${JSON.stringify(errLog)};
function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
const deadline = Date.now() + 5000;
function launchNext() {
  if (isAlive(oldPid) && Date.now() < deadline) {
    setTimeout(launchNext, 120);
    return;
  }
  try { execFileSync("taskkill.exe", ["/F", "/IM", "floating-pet-win.exe"], { windowsHide: true, stdio: "ignore", timeout: 3000 }); } catch {}
  setTimeout(() => {
    let launched = false;
    if (fs.existsSync(startPs1)) {
      try {
        execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", startPs1, "-CompanionOnly"], {
          cwd: baseDir,
          windowsHide: true,
          stdio: "ignore",
          timeout: 15000,
        });
        launched = true;
      } catch {}
    }
    if (!launched) {
      let outFd = "ignore";
      let errFd = "ignore";
      try { outFd = fs.openSync(outLog, "w"); } catch {}
      try { errFd = fs.openSync(errLog, "w"); } catch {}
      const next = spawn(nodeBin, [loopJs], {
        cwd: baseDir,
        detached: true,
        stdio: ["ignore", outFd, errFd],
        windowsHide: true,
      });
      next.on("error", () => {});
      next.unref();
      if (typeof outFd === "number") { try { fs.closeSync(outFd); } catch {} }
      if (typeof errFd === "number") { try { fs.closeSync(errFd); } catch {} }
    }
    process.exit(0);
  }, 220);
}
setTimeout(launchNext, 260);
`;
    const child = spawn(process.execPath, ["-e", helperCode], {
      cwd: BASE_DIR,
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.on("error", () => {});
    child.unref();
    setTimeout(() => process.exit(0), 180);
    return;
  }
  const shCmd = `sleep 0.45; nohup "${process.execPath}" "${loopJs}" >/dev/null 2>&1 &`;
  const child = spawn("/bin/sh", ["-c", shCmd], { detached: true, stdio: "ignore" });
  child.unref();
  setTimeout(() => process.exit(0), 200);
}

async function applyGitHubUpdate() {
  if (updateRuntime.installing || updateRuntime.restarting) {
    return { ok: true, alreadyInstalling: true, status: publicUpdateStatus() };
  }
  updateRuntime.installing = true;
  updateRuntime.pendingRestart = false;
  updateRuntime.restarting = false;
  updateRuntime.error = "";
  updateRuntime.progressPct = 2;
  updateRuntime.downloadedBytes = 0;
  updateRuntime.totalBytes = 0;
  updateRuntime.changedFiles = 0;
  updateRuntime.updateMethod = "";
  updateRuntime.stage = "checking";
  emitUpdateStatus();

  try {
    if (!updateRuntime.zipUrl || !updateRuntime.hasUpdate) {
      const checkRes = await checkRemoteVersion({
        currentVersion: VERSION,
        defaultZipUrl: localVersionMeta.zipUrl || undefined,
        userAgent: `antigravity-hakimi-theme/${VERSION}`,
      });
      updateRuntime.remoteVersion = checkRes.remoteVersion;
      updateRuntime.zipUrl = checkRes.zipUrl || updateRuntime.zipUrl;
      updateRuntime.releaseZipUrl = checkRes.releaseZipUrl || "";
      updateRuntime.codeZipUrl = checkRes.codeZipUrl || "";
      updateRuntime.notes = checkRes.notes || updateRuntime.notes;
      updateRuntime.checkedAt = checkRes.checkedAt;
    }
    const branchZip = updateRuntime.zipUrl || "https://github.com/hillarybeasley8876-dot/antigravity-hakimi-theme/archive/refs/heads/main.zip";
    const targetZip = updateRuntime.releaseZipUrl || branchZip;
    const result = await applyUpdateFromUrl({
      codeZipUrl: updateRuntime.codeZipUrl || "",
      zipUrl: targetZip,
      fallbackZipUrl: branchZip,
      repo: localVersionMeta.repo || "hillarybeasley8876-dot/antigravity-hakimi-theme",
      branch: localVersionMeta.branch || "main",
      targetRoot: THEME_ROOT,
      preserveCustomWallpaper: Boolean(currentPrefs.customWallpaper),
      versionJsonPath: VERSION_JSON_PATH,
      userAgent: `antigravity-hakimi-theme/${VERSION}`,
      onStage: (patch) => {
        Object.assign(updateRuntime, patch);
        emitUpdateStatus();
      },
    });
    updateRuntime.installing = false;
    updateRuntime.installedVersion = result.installedVersion || updateRuntime.remoteVersion || VERSION;
    updateRuntime.hasUpdate = false;
    updateRuntime.pendingRestart = true;
    updateRuntime.restarting = false;
    updateRuntime.stage = "ready_to_restart";
    updateRuntime.progressPct = 100;
    updateRuntime.error = "";
    emitUpdateStatus();
    console.log(`[updater] Installed v${updateRuntime.installedVersion} via ${result.method || "zip"} (${result.changedCount || 0} files); awaiting user restart click.`);
    return { ok: true, pendingRestart: true, installedVersion: updateRuntime.installedVersion, status: publicUpdateStatus() };
  } catch (err) {
    updateRuntime.installing = false;
    updateRuntime.pendingRestart = false;
    updateRuntime.stage = "error";
    updateRuntime.error = String(err?.message || err);
    emitUpdateStatus();
    throw err;
  }
}

// --- Token Plan & Model Quota Engine (Antigravity UI auto-sync + Custom API + Local Session Stats) ---
const quotaRuntime = {
  activeModel: "",
  antigravity: {
    planName: currentPrefs.savedQuota?.planName || "",
    credits: currentPrefs.savedQuota?.credits || "",
    models: Array.isArray(currentPrefs.savedQuota?.models) ? currentPrefs.savedQuota.models : [],
    updatedAt: currentPrefs.savedQuota?.updatedAt || 0,
  },
  customApi: {
    ok: false,
    remaining: null,
    total: null,
    used: null,
    percent: null,
    currency: "",
    resetText: "",
    planName: "",
    error: "",
    updatedAt: 0,
  },
  todayStats: {
    dateKey: "",
    conversations: 0,
    turns: 0,
    updatedAt: 0,
  },
};

function formatCompactNum(val, unit = "tokens") {
  const n = Number(val);
  if (!Number.isFinite(n)) return "";
  if (unit === "usd" || unit === "$") return `$${n >= 100 ? n.toFixed(1) : n.toFixed(2)}`;
  if (unit === "cny" || unit === "¥") return `¥${n >= 100 ? n.toFixed(1) : n.toFixed(2)}`;
  if (unit === "pct") return `${Math.round(n)}%`;
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(Math.round(n));
}

function computeTodaySessionStats() {
  const now = Date.now();
  const d = new Date();
  const todayKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  if (quotaRuntime.todayStats.dateKey === todayKey && now - quotaRuntime.todayStats.updatedAt < 30000) {
    return quotaRuntime.todayStats;
  }
  const startOfDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  let conversations = 0;
  let turns = 0;
  try {
    if (fs.existsSync(BRAIN_DIR)) {
      const dirs = fs.readdirSync(BRAIN_DIR);
      for (const name of dirs) {
        const tp = path.join(BRAIN_DIR, name, ".system_generated", "logs", "transcript.jsonl");
        try {
          const st = fs.statSync(tp);
          if (st.mtimeMs < startOfDay) continue;
          conversations += 1;
          // Lightweight turn count without blocking event loop on huge logs
          if (st.size <= 1024 * 1024) {
            const raw = fs.readFileSync(tp, "utf8");
            const matches = raw.match(/"type"\s*:\s*"USER_INPUT"/g);
            turns += matches ? matches.length : 1;
          } else {
            turns += Math.max(1, Math.round(st.size / 18000));
          }
        } catch {}
      }
    }
  } catch {}
  quotaRuntime.todayStats = { dateKey: todayKey, conversations, turns, updatedAt: now };
  return quotaRuntime.todayStats;
}

function parseGenericQuotaJson(json, fallbackUnit = "tokens") {
  const root = json?.data && typeof json.data === "object" && !Array.isArray(json.data) ? json.data : json;
  if (!root || typeof root !== "object") return null;

  const pickNum = (...keys) => {
    for (const k of keys) {
      const v = root[k];
      if (v !== undefined && v !== null && v !== "" && Number.isFinite(Number(v))) return Number(v);
    }
    return null;
  };
  const pickStr = (...keys) => {
    for (const k of keys) {
      if (typeof root[k] === "string" && root[k].trim()) return root[k].trim();
    }
    return "";
  };

  let remaining = pickNum(
    "remaining",
    "remaining_tokens",
    "remain_quota",
    "remaining_quota",
    "credits_remaining",
    "total_available",
    "balance",
    "quota"
  );
  let total = pickNum(
    "total",
    "total_tokens",
    "total_quota",
    "quota_limit",
    "limit",
    "credits_total",
    "total_granted",
    "hard_limit_usd"
  );
  let used = pickNum("used", "used_tokens", "used_quota", "total_used", "credits_used");
  let percent = pickNum("remaining_percent", "remain_percent", "percent_remaining", "percentage", "percent");

  // NewAPI / OneAPI convention: quota is integer units (500000 = $1) when quota & used_quota both exist
  if (root.quota !== undefined && root.used_quota !== undefined && total === null) {
    const q = Number(root.quota);
    const u = Number(root.used_quota);
    if (Number.isFinite(q) && Number.isFinite(u) && q >= 0 && u >= 0) {
      remaining = q;
      used = u;
      total = q + u;
    }
  }
  if (remaining === null && total !== null && used !== null) {
    remaining = Math.max(0, total - used);
  }
  if (total === null && remaining !== null && used !== null && remaining + used > 0) {
    total = remaining + used;
  }
  if (percent === null && remaining !== null && total !== null && total > 0) {
    percent = Math.max(0, Math.min(100, Math.round((remaining / total) * 100)));
  } else if (percent !== null && percent <= 1 && percent >= 0 && !String(root.percent || "").includes("%")) {
    percent = Math.round(percent * 100);
  } else if (percent !== null) {
    percent = Math.max(0, Math.min(100, Math.round(percent)));
  }

  const currency = pickStr("currency", "unit") || fallbackUnit;
  const resetText = pickStr("reset_text", "resetText", "reset_at", "resetAt", "next_reset", "expires_at");
  const planName = pickStr("plan", "plan_name", "planName", "tier", "group", "name");

  if (remaining === null && percent === null) return null;
  return { remaining, total, used, percent, currency, resetText, planName };
}

let customQuotaInFlight = null;
async function refreshCustomQuotaIfNeeded(force = false) {
  const cfg = sanitizeQuotaConfig(currentPrefs.quotaConfig);
  if (!cfg.apiUrl) return null;
  const now = Date.now();
  if (!force && quotaRuntime.customApi.updatedAt > 0 && now - quotaRuntime.customApi.updatedAt < 15000) {
    return quotaRuntime.customApi;
  }
  if (customQuotaInFlight) return customQuotaInFlight;
  customQuotaInFlight = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const headers = { Accept: "application/json" };
      if (cfg.apiKey) headers.Authorization = cfg.apiKey.startsWith("Bearer ") ? cfg.apiKey : `Bearer ${cfg.apiKey}`;
      const res = await fetch(cfg.apiUrl, { headers, signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const parsed = parseGenericQuotaJson(data, cfg.unit);
      if (!parsed) throw new Error("无法识别额度字段");
      quotaRuntime.customApi = {
        ok: true,
        ...parsed,
        planName: cfg.planName || parsed.planName || "Token 套餐",
        error: "",
        updatedAt: Date.now(),
      };
    } catch (err) {
      quotaRuntime.customApi = {
        ...quotaRuntime.customApi,
        ok: false,
        error: String(err?.message || err).slice(0, 80),
        updatedAt: Date.now(),
      };
    } finally {
      clearTimeout(timer);
    }
    return quotaRuntime.customApi;
  })();
  try {
    return await customQuotaInFlight;
  } finally {
    customQuotaInFlight = null;
  }
}

function translateQuotaReset(raw, lang) {
  const s = String(raw || "").trim();
  if (!s || lang === "zh-CN") return s;
  if (lang === "zh-TW") return I18N.toTradZh(s);
  const dm = s.match(/(\d+)\s*(?:天|d)/i);
  const hm = s.match(/(\d+)\s*(?:小时|小時|h)/i);
  const mm = s.match(/(\d+)\s*(?:分钟|分|m)/i);
  const parts = [];
  if (lang === "en") {
    if (dm) parts.push(`${dm[1]}d`);
    if (hm) parts.push(`${hm[1]}h`);
    if (mm) parts.push(`${mm[1]}m`);
    return parts.length ? `Resets in ${parts.join(" ")}` : s;
  }
  if (lang === "ja") {
    if (dm) parts.push(`${dm[1]}日`);
    if (hm) parts.push(`${hm[1]}時間`);
    if (mm) parts.push(`${mm[1]}分`);
    return parts.length ? `${parts.join("")}後に更新` : s;
  }
  if (lang === "ko") {
    if (dm) parts.push(`${dm[1]}일`);
    if (hm) parts.push(`${hm[1]}시간`);
    if (mm) parts.push(`${mm[1]}분`);
    return parts.length ? `${parts.join(" ")} 후 초기화` : s;
  }
  return s;
}

function formatResetFromEpochSec(epochSec, lang) {
  const sec = Number(epochSec) || 0;
  if (sec <= 0) return "";
  const diffMs = sec * 1000 - Date.now();
  if (diffMs <= 0) return "";
  const totalMin = Math.max(1, Math.round(diffMs / 60000));
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;
  if (lang === "en") {
    const p = [];
    if (d > 0) p.push(`${d}d`);
    if (h > 0) p.push(`${h}h`);
    if (d === 0 && m > 0) p.push(`${m}m`);
    return p.length ? `Resets in ${p.join(" ")}` : "Resets soon";
  }
  if (lang === "ja") {
    const p = [];
    if (d > 0) p.push(`${d}日`);
    if (h > 0) p.push(`${h}時間`);
    if (d === 0 && m > 0) p.push(`${m}分`);
    return p.length ? `${p.join("")}後に更新` : "まもなく更新";
  }
  if (lang === "ko") {
    const p = [];
    if (d > 0) p.push(`${d}일`);
    if (h > 0) p.push(`${h}시간`);
    if (d === 0 && m > 0) p.push(`${m}분`);
    return p.length ? `${p.join(" ")} 후 초기화` : "곧 초기화";
  }
  const p = [];
  if (d > 0) p.push(`${d}天`);
  if (h > 0) p.push(`${h}小时`);
  if (d === 0 && m > 0) p.push(`${m}分`);
  const zh = p.length ? `${p.join("")}后刷新` : "即将刷新";
  return lang === "zh-TW" ? I18N.toTradZh(zh) : zh;
}

function resolveEffectiveModelBucket(m, lang) {
  if (!m) return null;
  const sec = Number(m.resetEpochSec) || 0;
  const expired = sec > 0 && Date.now() >= sec * 1000;
  const pct = expired ? 100 : m.pct;
  const liveReset = sec > 0 ? formatResetFromEpochSec(sec, lang) : translateQuotaReset(m.reset, lang);
  return { ...m, pct, reset: expired ? "" : liveReset };
}

function localizeQuotaModels(models, lang) {
  if (!Array.isArray(models) || models.length === 0) return [];
  const winWeekly = I18N.t(lang, "quotaSrv.weekly");
  const winMap = {
    "zh-CN": { weekly: "周额度", h5: "5h额度" },
    "zh-TW": { weekly: "週額度", h5: "5h額度" },
    en: { weekly: "Weekly", h5: "5h" },
    ja: { weekly: "週間枠", h5: "5時間" },
    ko: { weekly: "주간 한도", h5: "5시간" },
  }[lang] || { weekly: winWeekly, h5: "5h" };
  return models.map((rawM) => {
    const m = resolveEffectiveModelBucket(rawM, lang);
    let name = String(m.name || "");
    if (m.window === "weekly" || /周额度/i.test(name)) {
      name = name.replace(/周额度/g, winMap.weekly);
    }
    if (m.window === "5h" || /5h额度/i.test(name)) {
      name = name.replace(/5h额度/g, winMap.h5);
    }
    return {
      ...m,
      name: lang === "zh-TW" ? I18N.toTradZh(name) : name,
    };
  });
}

function buildQuotaPayload() {
  const lang = I18N.SUPPORTED_LANGS.includes(currentPrefs.language) ? currentPrefs.language : "zh-CN";
  const qt = (k, vars) => I18N.t(lang, `quotaSrv.${k}`, vars);
  const cfg = sanitizeQuotaConfig(currentPrefs.quotaConfig);
  const today = computeTodaySessionStats();
  const activeModel = quotaRuntime.activeModel || "";
  const shortModel = activeModel.replace(/\s+(Extra High|High|Medium|Low)$/i, "").trim();

  // Priority 1: Custom Token API
  if (cfg.apiUrl && quotaRuntime.customApi.ok) {
    const c = quotaRuntime.customApi;
    const plan = cfg.planName || c.planName || qt("planToken");
    const unit = c.currency || cfg.unit || "tokens";
    const pct = Number.isFinite(c.percent) ? c.percent : null;
    const remStr = c.remaining !== null ? formatCompactNum(c.remaining, unit) : "";
    const totStr = c.total !== null && c.total > 0 ? formatCompactNum(c.total, unit) : "";
    const numPart = remStr && totStr ? `${remStr} / ${totStr}` : remStr || (pct !== null ? `${pct}%` : "");
    const headline =
      pct !== null
        ? `${plan} ${qt("remain")} ${pct}%${numPart && numPart !== `${pct}%` ? ` · ${numPart}` : ""}`
        : `${plan} ${qt("remain")} ${numPart}`;
    const subParts = [];
    if (shortModel) subParts.push(shortModel);
    if (c.resetText) subParts.push(`${qt("refreshPrefix")} ${c.resetText}`);
    return {
      source: "custom_api",
      planName: plan,
      activeModel,
      remainingPct: pct,
      headline,
      subline: subParts.join(" · ") || qt("syncedCustom"),
      models: localizeQuotaModels(quotaRuntime.antigravity.models || [], lang),
      credits: quotaRuntime.antigravity.credits || "",
      todayConversations: today.conversations,
      todayTurns: today.turns,
      hasCustomApi: true,
      apiError: "",
      updatedAt: c.updatedAt,
    };
  }

  // Priority 2: Antigravity live synced model quota (Redux modelQuotaApi + userStatus + Usage popover)
  const agy = quotaRuntime.antigravity;
  if (agy.models.length > 0 || agy.credits) {
    const plan = cfg.planName || agy.planName || qt("planAgy");
    const isClaudeActive = /claude|gpt|opus|sonnet/i.test(shortModel);
    const localizedModels = localizeQuotaModels(agy.models, lang);
    const findItem = (grpRe, win) =>
      localizedModels.find((m) => grpRe.test(m.group || m.name) && (m.window === win || (win === "5h" ? /5h|5小时|5時間|5시간/i.test(m.name) : /周|週|weekly|週間|주간/i.test(m.name))));

    const gem5h = findItem(/gemini/i, "5h");
    const gemWk = findItem(/gemini/i, "weekly");
    const cl5h = findItem(/claude|gpt/i, "5h");
    const clWk = findItem(/claude|gpt/i, "weekly");

    const active5h = isClaudeActive ? cl5h || gem5h : gem5h || cl5h;
    const activeWk = isClaudeActive ? clWk || gemWk : gemWk || clWk;
    let primary = activeWk || active5h || localizedModels[0] || null;
    let pct = null;
    if (activeWk && active5h && Number.isFinite(activeWk.pct) && Number.isFinite(active5h.pct)) {
      pct = Math.min(activeWk.pct, active5h.pct);
    } else if (primary && typeof primary.pct === "number" && Number.isFinite(primary.pct)) {
      pct = primary.pct;
    }

    // Match Antigravity Usage popover order: Weekly first, 5h second!
    const headParts = [];
    if (gemWk || gem5h) {
      const p = [];
      if (gemWk) p.push(`${qt("weekly")} ${gemWk.pct}%`);
      if (gem5h) p.push(`5h ${gem5h.pct}%`);
      headParts.push(`Gemini ${p.join(" · ")}`);
    }
    if (clWk || cl5h) {
      const p = [];
      if (clWk) p.push(`${qt("weekly")} ${clWk.pct}%`);
      if (cl5h) p.push(`5h ${cl5h.pct}%`);
      headParts.push(`Claude/GPT ${p.join(" · ")}`);
    }
    const headline =
      headParts.length > 0
        ? headParts.join(" | ")
        : pct !== null
          ? `${plan} · ${localizedModels[0]?.name || primary?.name || ""} ${qt("remain")} ${pct}%`
          : `${plan} · AI Credits ${agy.credits}`;

    const activeFamShort = isClaudeActive ? "Claude/GPT" : "Gemini";
    let tapSummary = "";
    if (activeWk && active5h) {
      tapSummary = `⚡ ${activeFamShort} ${qt("weekly")} ${activeWk.pct}% · 5h ${active5h.pct}%`;
    } else if (activeWk) {
      tapSummary = `⚡ ${activeFamShort} ${qt("weekly")} ${activeWk.pct}%`;
    } else if (active5h) {
      tapSummary = `⚡ ${activeFamShort} 5h ${active5h.pct}%`;
    }

    const subParts = [];
    if (activeWk?.reset) subParts.push(`${qt("weekly")} ${activeWk.reset}`);
    if (active5h?.reset) subParts.push(`5h ${active5h.reset}`);
    if (agy.credits && agy.credits !== "0") subParts.push(`Credits: ${agy.credits}`);
    return {
      source: "antigravity",
      planName: plan,
      activeModel,
      remainingPct: pct,
      tapSummary,
      headline,
      subline: subParts.join(" · ") || (shortModel ? qt("curModel", { m: shortModel }) : qt("syncedAgy")),
      models: localizedModels,
      credits: agy.credits,
      todayConversations: today.conversations,
      todayTurns: today.turns,
      hasCustomApi: Boolean(cfg.apiUrl),
      apiError: cfg.apiUrl && !quotaRuntime.customApi.ok ? quotaRuntime.customApi.error : "",
      updatedAt: agy.updatedAt,
    };
  }

  // Priority 3: Manual local Token plan budget
  if (cfg.manualTotal > 0) {
    const remain = Math.max(0, Math.min(cfg.manualTotal, cfg.manualRemain));
    const pct = Math.max(0, Math.min(100, Math.round((remain / cfg.manualTotal) * 100)));
    const plan = cfg.planName || qt("planToken");
    const remStr = formatCompactNum(remain, cfg.unit);
    const totStr = formatCompactNum(cfg.manualTotal, cfg.unit);
    return {
      source: "manual",
      planName: plan,
      activeModel,
      remainingPct: pct,
      headline: `${plan} ${qt("remain")} ${pct}% · ${remStr} / ${totStr}`,
      subline: shortModel ? `${shortModel} · ${qt("todayTurns", { n: today.turns })}` : qt("todayConv", { c: today.conversations, t: today.turns }),
      models: [],
      credits: "",
      todayConversations: today.conversations,
      todayTurns: today.turns,
      hasCustomApi: Boolean(cfg.apiUrl),
      apiError: cfg.apiUrl && !quotaRuntime.customApi.ok ? quotaRuntime.customApi.error : "",
      updatedAt: Date.now(),
    };
  }

  // Priority 4: Live local session & active model fallback (prompts 1-click sync!)
  const modelLabel = shortModel || "Antigravity";
  return {
    source: "session",
    planName: cfg.planName || qt("planAgy"),
    activeModel,
    remainingPct: null,
    headline: qt("clickSync", { m: modelLabel, t: today.turns }),
    subline:
      cfg.apiUrl && quotaRuntime.customApi.error
        ? qt("customErr", { e: quotaRuntime.customApi.error })
        : qt("openModels", { c: today.conversations }),
    models: [],
    credits: "",
    todayConversations: today.conversations,
    todayTurns: today.turns,
    hasCustomApi: Boolean(cfg.apiUrl),
    apiError: cfg.apiUrl && !quotaRuntime.customApi.ok ? quotaRuntime.customApi.error : "",
    updatedAt: today.updatedAt || Date.now(),
  };
}

function buildVisibilityPayload(extra = {}) {
  const vis = Boolean(currentPrefs.petVisible);
  const dockMode = currentPrefs.petDockMode === "composer" ? "composer" : "desktop";
  const floatingVisible = vis && (dockMode !== "composer" || !cdpConnected);
  return {
    visible: vis,
    dockMode,
    floatingVisible,
    perchPct: currentPrefs.petPerchPct,
    orb: !cdpConnected && !vis,
    ...extra,
  };
}

function syncPetVisibilityEverywhere(extra = {}) {
  if (!currentPrefs.petVisible) {
    if (panelIsOpen) {
      panelIsOpen = false;
      broadcastEvent("panel-state", { open: false });
    }
    broadcastEvent("composer-snap-hover", { active: false });
  }
  const visPayload = buildVisibilityPayload(extra);
  broadcastEvent("prefs", publicPrefs(currentPrefs));
  broadcastEvent("visibility", visPayload);
  if (cdpConnected) {
    evalInAllAppTargets(
      `window.__ghSyncPetVisibility && window.__ghSyncPetVisibility(${JSON.stringify(visPayload)})`
    ).catch(() => {});
  }
  return visPayload;
}

function setCdpConnected(nextVal) {
  const next = Boolean(nextVal);
  if (next === cdpConnected) return;
  cdpConnected = next;
  broadcastEvent("cdp-status", { connected: cdpConnected });
  broadcastEvent("visibility", buildVisibilityPayload());
}

function broadcastEvent(eventName, payload) {
  const chunk = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(chunk);
    } catch {
      sseClients.delete(client);
    }
  }
}

const WORK_STATE_PRIORITY = {
  wait: 5,
  tool: 4,
  think: 3,
  result: 2,
  idle: 0,
};

function pruneAndPickDomWorkState(now) {
  let bestState = "";
  let bestPrio = 0;
  for (const [wid, entry] of domWindowStates.entries()) {
    if (now - entry.updatedAt > 6500) {
      domWindowStates.delete(wid);
      continue;
    }
    const p = WORK_STATE_PRIORITY[entry.state] || 0;
    if (p > bestPrio) {
      bestPrio = p;
      bestState = entry.state;
    }
  }
  return bestState;
}

function setWorkState(nextState, source = "api", windowId = "") {
  if (!VALID_WORK_STATES.has(nextState)) return;
  const now = Date.now();
  let resolvedState = nextState;

  if (source === "dom") {
    const wid = typeof windowId === "string" && windowId ? windowId.slice(0, 40) : "default";
    if (nextState === "idle") {
      domWindowStates.delete(wid);
      const otherActive = pruneAndPickDomWorkState(now);
      if (otherActive) resolvedState = otherActive;
    } else if (nextState === "success" || nextState === "error") {
      domWindowStates.delete(wid);
      lastDomWorkAt = now;
      const otherActive = pruneAndPickDomWorkState(now);
      if (otherActive) resolvedState = otherActive;
    } else {
      domWindowStates.set(wid, { state: nextState, updatedAt: now });
      lastDomWorkAt = now;
      resolvedState = pruneAndPickDomWorkState(now) || nextState;
    }
  } else if (source === "transcript") {
    if (now - lastDomWorkAt < 12000) return;
    if (pruneAndPickDomWorkState(now)) return;
  }

  const isTransient = resolvedState === "success" || resolvedState === "error";
  if (isTransient) {
    if (resolvedState === lastTransientState && now - lastTransientAt < 2800) {
      return;
    }
    lastTransientState = resolvedState;
    lastTransientAt = now;
  } else if (resolvedState === currentWorkState) {
    return;
  }

  currentWorkState = resolvedState;
  broadcastEvent("work-state", { state: currentWorkState, source, ts: now });

  if (transientResetTimer) {
    clearTimeout(transientResetTimer);
    transientResetTimer = null;
  }
  if (isTransient) {
    transientResetTimer = setTimeout(() => {
      transientResetTimer = null;
      if (currentWorkState === "success" || currentWorkState === "error") {
        const otherActive = pruneAndPickDomWorkState(Date.now());
        currentWorkState = otherActive || "idle";
        broadcastEvent("work-state", { state: currentWorkState, source: "auto-reset", ts: Date.now() });
      }
    }, 8500);
  }
}

async function ensureWindowsPetBinaryBuilt() {
  if (!IS_WIN) return false;
  if (!fs.existsSync(PET_WIN_SRC_PATH)) return fs.existsSync(PET_WIN_EXE_PATH);
  let srcSha = "";
  try {
    srcSha = crypto.createHash("sha256").update(fs.readFileSync(PET_WIN_SRC_PATH)).digest("hex");
  } catch {}
  let needBuild = !fs.existsSync(PET_WIN_EXE_PATH);
  if (!needBuild && srcSha) {
    try {
      const savedSha = fs.existsSync(PET_WIN_SHA_PATH) ? fs.readFileSync(PET_WIN_SHA_PATH, "utf8").trim() : "";
      if (savedSha !== srcSha) {
        needBuild = true;
      }
    } catch {
      needBuild = true;
    }
  }
  if (!needBuild) {
    try {
      needBuild = fs.statSync(PET_WIN_SRC_PATH).mtimeMs > fs.statSync(PET_WIN_EXE_PATH).mtimeMs + 1000;
    } catch {}
  }
  if (!needBuild) return true;
  const csc = findWindowsCscPath();
  if (!csc) return fs.existsSync(PET_WIN_EXE_PATH);

  const tmpExe = PET_WIN_EXE_PATH + ".tmp.exe";
  try {
    console.log("[loop-companion] Compiling floating-pet-win.cs via built-in csc.exe...");
    await execFileAsync(
      csc,
      [
        "/nologo",
        "/optimize+",
        "/platform:x64",
        "/target:winexe",
        "/r:System.dll",
        "/r:System.Windows.Forms.dll",
        "/r:System.Drawing.dll",
        "/r:System.Web.Extensions.dll",
        `/out:${tmpExe}`,
        PET_WIN_SRC_PATH,
      ],
      { windowsHide: true, timeout: 30000 }
    );
    let installed = false;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        fs.renameSync(tmpExe, PET_WIN_EXE_PATH);
        installed = true;
        break;
      } catch {
        try {
          fs.copyFileSync(tmpExe, PET_WIN_EXE_PATH);
          try { fs.unlinkSync(tmpExe); } catch {}
          installed = true;
          break;
        } catch {
          if (attempt < 4) await new Promise((r) => setTimeout(r, 140 * (attempt + 1)));
        }
      }
    }
    if (!installed) throw new Error("floating-pet-win.exe is locked by a running process");
    if (srcSha) {
      try { fs.writeFileSync(PET_WIN_SHA_PATH, srcSha + "\n", "utf8"); } catch {}
    }
    console.log("[loop-companion] Built floating-pet-win.exe ready.");
    return true;
  } catch (err) {
    try { fs.unlinkSync(tmpExe); } catch {}
    console.error("[loop-companion] Failed to compile floating-pet-win.cs:", err?.stderr || err?.stdout || err?.message || err);
    return fs.existsSync(PET_WIN_EXE_PATH);
  }
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

let winPetLaunchInFlight = null;
let suppressNativePetExitSyncUntil = 0;
async function stopStrayNativePetForEmbeddedMode() {
  if (EXPLICIT_PET_MODE !== "embedded") return;
  suppressNativePetExitSyncUntil = Date.now() + 5000;
  if (IS_MAC) {
    try {
      await execFileAsync("/usr/bin/pkill", ["-f", `^/usr/bin/osascript -l JavaScript ${escapeRegExp(PET_SCRIPT_PATH)}$`]);
    } catch {}
  } else if (IS_WIN) {
    try {
      await execFileAsync("taskkill.exe", ["/F", "/IM", "floating-pet-win.exe"], { windowsHide: true, timeout: 3000 });
    } catch {}
  }
}

async function ensureFloatingPetRunning() {
  // Desktop pet disabled in theme-only mode
  return false;
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 32768) raw = raw.slice(0, 32768);
    });
    req.on("end", () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve({});
      }
    });
    req.on("error", () => resolve({}));
  });
}

function serveFileWithRange(req, res, filePath, contentType) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    if (!res.headersSent) res.writeHead(404);
    res.end("Missing asset");
    return;
  }
  const total = stat.size;
  const range = req.headers.range;

  const isCodeDoc = /^(?:text\/html|application\/javascript)/i.test(String(contentType || ""));
  const cacheHeader = isCodeDoc ? "no-store" : "public, max-age=300";

  if (req.method === "HEAD") {
    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": total,
      "Accept-Ranges": "bytes",
      "Cache-Control": cacheHeader,
    });
    res.end();
    return;
  }

  const pipeSafely = (opts) => {
    const stream = opts ? fs.createReadStream(filePath, opts) : fs.createReadStream(filePath);
    const cleanup = () => {
      try {
        if (!stream.destroyed) stream.destroy();
      } catch {}
    };
    stream.on("error", () => {
      cleanup();
      try {
        if (!res.headersSent) res.writeHead(500);
        if (!res.writableEnded) res.end();
      } catch {}
    });
    res.on("close", cleanup);
    res.on("error", cleanup);
    stream.pipe(res);
  };

  if (range) {
    const m = range.match(/bytes=(\d+)-(\d*)/);
    if (m) {
      const start = Number(m[1]);
      const end = m[2] ? Math.min(Number(m[2]), total - 1) : total - 1;
      if (start >= total || start > end) {
        res.writeHead(416, { "Content-Range": `bytes */${total}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        "Content-Type": contentType,
        "Content-Range": `bytes ${start}-${end}/${total}`,
        "Content-Length": end - start + 1,
        "Accept-Ranges": "bytes",
        "Cache-Control": cacheHeader,
      });
      pipeSafely({ start, end });
      return;
    }
  }

  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": total,
    "Accept-Ranges": "bytes",
    "Cache-Control": cacheHeader,
  });
  pipeSafely(null);
}

async function evalInAllAppTargets(expression) {
  if (verifiedTargetMap.size > 0) {
    let pushed = 0;
    for (const wsUrl of verifiedTargetMap.keys()) {
      try {
        await cdpSend(wsUrl, [
          {
            method: "Runtime.evaluate",
            params: { expression, returnByValue: true },
          },
        ]);
        pushed++;
      } catch {
        verifiedTargetMap.delete(wsUrl);
      }
    }
    if (pushed > 0) return;
  }
  const ports = await getCandidatePorts();
  for (const port of ports) {
    const targets = await listTargets(port);
    const appTargets = findAppTargets(targets);
    if (appTargets.length === 0) continue;
    let pushed = 0;
    for (const target of appTargets) {
      if (!verifiedTargetMap.has(target.webSocketDebuggerUrl)) continue;
      try {
        await cdpSend(target.webSocketDebuggerUrl, [
          {
            method: "Runtime.evaluate",
            params: { expression, returnByValue: true },
          },
        ]);
        pushed++;
      } catch {}
    }
    if (pushed > 0) return;
  }
}

async function probeComposerRectViaCdp() {
  const expr = `(() => {
    const list = document.querySelectorAll(".surface-composer");
    let sc = null;
    for (let i = 0; i < list.length; i++) {
      const r = list[i].getBoundingClientRect();
      if (r.width > 120 && r.height > 20) { sc = list[i]; break; }
    }
    if (!sc) sc = list[0] || null;
    if (!sc || document.hidden) return { visible: false };
    const r = sc.getBoundingClientRect();
    if (r.width < 120 || r.height < 20) return { visible: false };
    const iw = Math.max(1, window.innerWidth || 1);
    const ih = Math.max(1, window.innerHeight || 1);
    const sx = Number(window.screenX) || 0;
    const sy = Number(window.screenY) || 0;
    const ow = Math.round(Number(window.outerWidth) || iw);
    const oh = Math.round(Number(window.outerHeight) || ih);
    return {
      left: Math.round(sx + r.left),
      top: Math.round(sy + r.top),
      right: Math.round(sx + r.right),
      bottom: Math.round(sy + r.bottom),
      relLeft: Number((r.left / iw).toFixed(4)),
      relTop: Number((r.top / ih).toFixed(4)),
      relRight: Number((r.right / iw).toFixed(4)),
      relBottom: Number((r.bottom / ih).toFixed(4)),
      innerW: iw,
      innerH: ih,
      winX: Math.round(sx),
      winY: Math.round(sy),
      winW: ow,
      winH: oh,
      dpr: Number(window.devicePixelRatio) || 1,
      visible: true,
    };
  })()`;
  for (const wsUrl of verifiedTargetMap.keys()) {
    try {
      const res = await cdpSend(wsUrl, [
        { method: "Runtime.evaluate", params: { expression: expr, returnByValue: true } },
      ]);
      const val = res?.[0]?.result?.result?.value;
      if (val && val.visible && val.right > val.left) {
        if (val.winW >= 360 && val.winH >= 260) {
          updateLatestAgyWindowRect({ x: val.winX, y: val.winY, w: val.winW, h: val.winH, visible: true }, "cdp-probe");
        }
        latestComposerRect = { ...val, updatedAt: Date.now() };
        broadcastEvent("composer-rect", latestComposerRect);
        return latestComposerRect;
      }
    } catch {}
  }
  return latestComposerRect;
}

async function pushBgDimToAntigravity(bgDim) {
  await evalInAllAppTargets(
    `document.documentElement.style.setProperty("--gh-bg-dim", "${bgDim}"); try { localStorage.setItem("__gh_bg_dim__", "${bgDim}"); } catch {}`
  );
}

async function pushBgBlurToAntigravity(bgBlur) {
  const blurNum = Number(bgBlur) || 0;
  const scale = bgScaleForBlur(blurNum);
  await evalInAllAppTargets(
    `document.documentElement.style.setProperty("--gh-bg-blur", "${blurNum}px"); document.documentElement.style.setProperty("--gh-bg-scale", "${scale}"); document.documentElement.dataset.ghBgBlur = "${blurNum > 0 ? "1" : "0"}"; try { localStorage.setItem("__gh_bg_blur__", "${blurNum}"); } catch {}`
  );
}

async function pushThemeMaterialToAntigravity(prefs) {
  const preset = THEME_PRESETS.includes(prefs.themePreset) ? prefs.themePreset : "crystal";
  const tex = prefs.textureEnabled !== false ? "1" : "0";
  const spec = prefs.specularGlow !== false ? "1" : "0";
  await evalInAllAppTargets(
    `document.documentElement.dataset.ghPreset = "${preset}"; document.documentElement.dataset.ghTexture = "${tex}"; document.documentElement.dataset.ghSpecular = "${spec}";`
  );
}

function recordEasterEggUnlock(eggId) {
  let unlockedNow = false;
  if (VALID_EGG_IDS.has(eggId)) {
    const set = new Set(Array.isArray(currentPrefs.unlockedEggs) ? currentPrefs.unlockedEggs : []);
    if (!set.has(eggId)) {
      set.add(eggId);
      unlockedNow = true;
    }
    currentPrefs.unlockedEggs = [...set];
    currentPrefs.totalEggsTriggered = (currentPrefs.totalEggsTriggered || 0) + 1;
    savePrefs(currentPrefs);
  }
  return {
    unlockedNow,
    unlockedEggs: currentPrefs.unlockedEggs || [],
    totalEggsTriggered: currentPrefs.totalEggsTriggered || 0,
  };
}

function isTrustedLocalOrigin(originHeader) {
  if (!originHeader) return true;
  const raw = String(originHeader).trim();
  if (!raw || raw === "null") return true;
  if (/^(?:file|vscode-file|app|capacitor):/i.test(raw)) return true;
  try {
    const u = new URL(raw);
    return u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]" || u.hostname === "::1";
  } catch {
    return false;
  }
}

function createHttpServer() {
  const server = http.createServer(async (req, res) => {
   try {
    const reqOrigin = req.headers.origin;
    const originTrusted = isTrustedLocalOrigin(reqOrigin);
    res.setHeader("Access-Control-Allow-Origin", originTrusted && reqOrigin ? reqOrigin : `http://127.0.0.1:${PORT}`);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, HEAD, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    res.setHeader("Cache-Control", "no-cache");

    if (!originTrusted) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "Untrusted origin" }));
      return;
    }

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const reqUrl = new URL(req.url || "/", `http://127.0.0.1:${PORT}`);
    if (reqUrl.pathname === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          version: VERSION,
          platform: process.platform,
          petHostMode: USE_EMBEDDED_PET ? "embedded" : "native",
          bgDim: currentPrefs.bgDim,
          bgBlur: currentPrefs.bgBlur,
          themePreset: currentPrefs.themePreset,
          textureEnabled: currentPrefs.textureEnabled,
          specularGlow: currentPrefs.specularGlow,
          petVisible: currentPrefs.petVisible,
          autoAttachTheme: currentPrefs.autoAttachTheme !== false,
          autoExitWithAgy: Boolean(currentPrefs.autoExitWithAgy),
          splashMode: VALID_SPLASH_MODES.includes(currentPrefs.splashMode) ? currentPrefs.splashMode : (currentPrefs.splashEnabled === false ? "off" : "full"),
          splashEnabled: currentPrefs.splashMode ? currentPrefs.splashMode !== "off" : currentPrefs.splashEnabled !== false,
          codexEffortSlider: currentPrefs.codexEffortSlider !== false,
          petShadow: currentPrefs.petShadow !== false,
          macosLauncherPath: findMacosLauncherPath(),
          language: currentPrefs.language || "zh-CN",
          workState: currentWorkState,
          unlockedEggsCount: (currentPrefs.unlockedEggs || []).length,
          update: publicUpdateStatus(),
          pack106: publicPack106Status(),
          cdpConnected,
          sseClients: sseClients.size,
        })
      );
      return;
    }

    if (reqUrl.pathname === "/api/update/status") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(publicUpdateStatus()));
      return;
    }

    if (reqUrl.pathname === "/api/pack106/status") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(publicPack106Status()));
      return;
    }

    if (reqUrl.pathname === "/api/pack106/install") {
      if (req.method === "POST") {
        if (pack106Runtime.installing) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, alreadyInstalling: true, status: publicPack106Status() }));
          return;
        }
        installPack106Archive().catch((err) => {
          recordRuntimeError("pack106:install", err?.message || String(err));
          console.error("[pack106] install failed:", err?.message || err);
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, started: true, status: publicPack106Status() }));
        return;
      }
      res.writeHead(405);
      res.end("Method not allowed");
      return;
    }

    if (reqUrl.pathname === "/api/update/check") {
      if (req.method === "POST") {
        const st = await checkForUpdates({ manual: true });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(st));
        return;
      }
      res.writeHead(405);
      res.end("Method not allowed");
      return;
    }

    if (reqUrl.pathname === "/api/update/apply") {
      if (req.method === "POST") {
        if (updateRuntime.installing || updateRuntime.restarting) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, alreadyInstalling: true, status: publicUpdateStatus() }));
          return;
        }
        applyGitHubUpdate().catch((err) => {
          recordRuntimeError("updater:apply", err?.message || String(err));
          console.error("[updater] apply failed:", err?.message || err);
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, started: true, status: publicUpdateStatus() }));
        return;
      }
      res.writeHead(405);
      res.end("Method not allowed");
      return;
    }

    if (reqUrl.pathname === "/api/update/restart") {
      if (req.method === "POST") {
        if (updateRuntime.restarting) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, alreadyRestarting: true, status: publicUpdateStatus() }));
          return;
        }
        updateRuntime.restarting = true;
        updateRuntime.installing = false;
        updateRuntime.stage = "restarting";
        updateRuntime.progressPct = 100;
        emitUpdateStatus();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, restarting: true, installedVersion: updateRuntime.installedVersion || VERSION, status: publicUpdateStatus() }));
        setTimeout(() => {
          restartCompanionAndPet();
        }, 280);
        return;
      }
      res.writeHead(405);
      res.end("Method not allowed");
      return;
    }

    if (reqUrl.pathname === "/api/report-error") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        recordRuntimeError(body?.source || "client", body?.message || "Unknown error", body?.detail || body?.stack || "");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, errorCount: runtimeErrorLog.length }));
        return;
      }
      res.writeHead(405);
      res.end("Method not allowed");
      return;
    }

    if (reqUrl.pathname === "/api/bug-report/preview") {
      if (req.method === "POST" || req.method === "GET") {
        const body = req.method === "POST" ? await readJsonBody(req) : {};
        const bundle = buildBugDiagnosticBundle(body || {});
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, ...bundle }));
        return;
      }
      res.writeHead(405);
      res.end("Method not allowed");
      return;
    }

    if (reqUrl.pathname === "/api/bug-report/submit") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        const mode = String(body?.mode || "github");
        const bundle = buildBugDiagnosticBundle(body || {});
        const copied = await copyTextToClipboard(bundle.fullMarkdown);
        let opened = false;
        let exportedPath = "";
        if (mode === "github") {
          opened = openExternalUrl(bundle.issueUrl);
        } else if (mode === "export") {
          try {
            exportedPath = exportDiagnosticToFile(bundle.fullMarkdown);
          } catch (err) {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: err?.message || "Export failed" }));
            return;
          }
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            mode,
            copied,
            opened,
            exportedPath,
            issueUrl: bundle.issueUrl,
            fullMarkdown: bundle.fullMarkdown,
            errorCount: bundle.errorCount,
          })
        );
        return;
      }
      res.writeHead(405);
      res.end("Method not allowed");
      return;
    }

    if (reqUrl.pathname === "/api/cleanup-dom") {
      if (req.method === "POST") {
        uninstallingPauseTick = true;
        try {
          await evalInAllAppTargets(
            `if (typeof window.__geminiHakimiLoopCleanup === "function") { window.__geminiHakimiLoopCleanup(); "cleaned"; } else { "none"; }`
          );
        } catch {}
        broadcastEvent("visibility", { visible: false, dockMode: "desktop", floatingVisible: false, orb: false });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(405);
      res.end("Method not allowed");
      return;
    }

    if (reqUrl.pathname === "/api/uninstall") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        const purge = Boolean(body?.purge);
        uninstallingPauseTick = true;
        try {
          await evalInAllAppTargets(
            `if (typeof window.__geminiHakimiLoopCleanup === "function") { window.__geminiHakimiLoopCleanup(); "cleaned"; } else { "none"; }`
          );
        } catch {}
        broadcastEvent("visibility", { visible: false, dockMode: "desktop", floatingVisible: false, orb: false });
        const scriptPath = path.join(BASE_DIR, "uninstall.mjs");
        if (fs.existsSync(scriptPath)) {
          const cliArgs = [scriptPath, "--yes", purge ? "--purge" : "--keep-files"];
          const child = spawn(process.execPath, cliArgs, {
            detached: true,
            stdio: "ignore",
            windowsHide: true,
          });
          child.unref();
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, purge }));
        return;
      }
      res.writeHead(405);
      res.end("Method not allowed");
      return;
    }

    if (reqUrl.pathname === "/api/splash-preview") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        const reqMode = body?.mode === "fast" || body?.mode === "full"
          ? body.mode
          : (currentPrefs.splashMode === "fast" ? "fast" : "full");
        const freshSplashSrc = getSplashScriptSource();
        if (freshSplashSrc) {
          try {
            await evalInAllAppTargets(freshSplashSrc);
          } catch {}
        }
        broadcastEvent("splash", {
          force: true,
          mode: reqMode,
          preset: currentPrefs.themePreset || "crystal",
          language: currentPrefs.language || "zh-CN",
          soundEnabled: currentPrefs.soundEnabled !== false,
          version: VERSION,
          port: PORT,
          ts: Date.now(),
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, cdpConnected, mode: reqMode }));
        return;
      }
      res.writeHead(405);
      res.end("Method not allowed");
      return;
    }

    if (reqUrl.pathname === "/api/nudge-tick") {
      scheduleNextTick(5);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, cdpConnected }));
      return;
    }

    if (reqUrl.pathname === "/api/splash-started") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        const sid = typeof body?.sessionId === "string" ? body.sessionId.trim().slice(0, 160) : "";
        if (sid) markBrowserSessionSplashStarted(sid);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(405);
      res.end("Method not allowed");
      return;
    }

    if (reqUrl.pathname === "/api/reveal-in-explorer") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        const action = body?.action === "open" ? "open" : body?.action === "check" ? "check" : "reveal";
        const resolved = normalizeLocalTargetPath(body?.filePath || "");
        if (!resolved) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, exists: false, error: "invalid_path" }));
          return;
        }
        let st = null;
        try {
          st = fs.statSync(resolved);
        } catch {
          st = null;
        }
        if (!st) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, exists: false, normalizedPath: resolved, error: "not_found" }));
          return;
        }
        if (action === "check") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, exists: true, isDirectory: st.isDirectory(), normalizedPath: resolved }));
          return;
        }
        try {
          if (IS_MAC) {
            const args = action === "reveal" ? ["-R", resolved] : [resolved];
            execFile("/usr/bin/open", args, () => {});
          } else if (IS_WIN) {
            const winPath = path.win32.normalize(resolved).replace(/"/g, "");
            const clean = /^[a-zA-Z]:\\$/.test(winPath) ? winPath : winPath.replace(/\\+$/, "");
            const child =
              action === "reveal"
                ? spawn("explorer.exe", [`/select,"${clean}"`], {
                    detached: true,
                    stdio: "ignore",
                    windowsHide: false,
                    windowsVerbatimArguments: true,
                  })
                : spawn("explorer.exe", [`"${clean}"`], {
                    detached: true,
                    stdio: "ignore",
                    windowsHide: false,
                    windowsVerbatimArguments: true,
                  });
            child.on("error", () => {});
            child.unref();
          } else {
            const linuxTarget = action === "reveal" && !st.isDirectory() ? path.dirname(resolved) : resolved;
            execFile("xdg-open", [linuxTarget], () => {});
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, exists: true, action, normalizedPath: resolved }));
        } catch (err) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
        }
        return;
      }
      res.writeHead(405);
      res.end("Method not allowed");
      return;
    }

    if (reqUrl.pathname === "/api/relaunch-antigravity") {
      if (req.method === "POST") {
        try {
          triggerThemedRelaunch("manual");
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, relaunching: true }));
        } catch (err) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
        }
        return;
      }
      res.writeHead(405);
      res.end("Method not allowed");
      return;
    }

    if (reqUrl.pathname === "/api/install-macos-launcher") {
      if (req.method === "POST") {
        if (!IS_MAC) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "macOS only" }));
          return;
        }
        try {
          const body = await readJsonBody(req);
          let launcherPath = findMacosLauncherPath();
          if (body?.reveal && launcherPath) {
            execFile("/usr/bin/open", ["-R", launcherPath], () => {});
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, launcherPath, revealed: true }));
            return;
          }
          if (!fs.existsSync(MACOS_INSTALLER_SCRIPT_PATH)) {
            res.writeHead(404, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: "install-macos-autostart.mjs missing" }));
            return;
          }
          await execFileAsync(process.execPath, [MACOS_INSTALLER_SCRIPT_PATH, "--launcher-only"], {
            timeout: 15000,
          });
          launcherPath = findMacosLauncherPath();
          if (launcherPath && body?.reveal !== false) {
            execFile("/usr/bin/open", ["-R", launcherPath], () => {});
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, launcherPath }));
        } catch (err) {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
        }
        return;
      }
      res.writeHead(405);
      res.end("Method not allowed");
      return;
    }

    if (reqUrl.pathname === "/api/events") {
      const isWorkbenchClient = reqUrl.searchParams.get("client") === "workbench";
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      res.write(
        `event: visibility\ndata: ${JSON.stringify(buildVisibilityPayload())}\n\n`
      );
      res.write(`event: cdp-status\ndata: ${JSON.stringify({ connected: cdpConnected })}\n\n`);
      res.write(`event: panel-state\ndata: ${JSON.stringify({ open: panelIsOpen })}\n\n`);
      res.write(`event: prefs\ndata: ${JSON.stringify(publicPrefs(currentPrefs))}\n\n`);
      res.write(`event: work-state\ndata: ${JSON.stringify({ state: currentWorkState })}\n\n`);
      res.write(`event: quota\ndata: ${JSON.stringify(buildQuotaPayload())}\n\n`);
      res.write(`event: update-status\ndata: ${JSON.stringify(publicUpdateStatus())}\n\n`);
      if (latestComposerRect) {
        res.write(`event: composer-rect\ndata: ${JSON.stringify(latestComposerRect)}\n\n`);
      }
      if (latestAgyWindowRect) {
        res.write(`event: agy-window-rect\ndata: ${JSON.stringify(latestAgyWindowRect)}\n\n`);
      }
      sseClients.add(res);
      const ping = setInterval(() => {
        try {
          res.write(": ping\n\n");
        } catch {
          clearInterval(ping);
          sseClients.delete(res);
        }
      }, 20000);
      req.on("close", () => {
        clearInterval(ping);
        sseClients.delete(res);
        // Workbench SSE drop signals Antigravity quit / restart / reload immediately (120ms vs 3000ms poll!)
        if (isWorkbenchClient && !uninstallingPauseTick) {
          browserSessionCache.clear();
          scheduleNextTick(120);
        }
      });
      return;
    }

    if (reqUrl.pathname === "/api/pet-state") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          visible: currentPrefs.petVisible,
          dockMode: currentPrefs.petDockMode === "composer" ? "composer" : "desktop",
          floatingVisible: Boolean(
            currentPrefs.petVisible && (currentPrefs.petDockMode !== "composer" || !cdpConnected)
          ),
          bgDim: currentPrefs.bgDim,
          workState: currentWorkState,
          cdpConnected,
        })
      );
      return;
    }

    if (reqUrl.pathname === "/api/pet-toggle") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        const nextVisible =
          typeof body.visible === "boolean" ? body.visible : !currentPrefs.petVisible;
        currentPrefs.petVisible = nextVisible;
        savePrefs(currentPrefs);
        if (nextVisible) {
          const prevEmb = USE_EMBEDDED_PET;
          await ensureFloatingPetRunning();
          if (USE_EMBEDDED_PET !== prevEmb) {
            tick().catch(() => {});
          }
        }
        const visPayload = syncPetVisibilityEverywhere();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(visPayload));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(buildVisibilityPayload()));
      return;
    }

    if (reqUrl.pathname === "/api/pet-dock") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        const curDock = currentPrefs.petDockMode === "composer" ? "composer" : "desktop";
        const nextDock =
          body.dockMode === "composer" || body.dockMode === "desktop"
            ? body.dockMode
            : curDock === "composer"
              ? "desktop"
              : "composer";
        const wasComposer = curDock === "composer";
        const effectiveDock = nextDock === "composer" && !cdpConnected ? "desktop" : nextDock;
        currentPrefs.petDockMode = effectiveDock;
        currentPrefs.petVisible = true;
        if (Number.isFinite(Number(body.perchPct))) {
          currentPrefs.petPerchPct = Math.max(6, Math.min(94, Math.round(Number(body.perchPct))));
        }
        if (effectiveDock === "desktop") {
          currentPrefs.popOutAt = {
            ts: Date.now(),
            atCursor: Boolean(body.atCursor),
            openPanel: Boolean(body.openPanel),
          };
        } else {
          delete currentPrefs.popOutAt;
        }
        savePrefs(currentPrefs);
        broadcastEvent("composer-snap-hover", { active: false });
        if (effectiveDock === "desktop" || (IS_WIN && !USE_EMBEDDED_PET)) {
          const prevEmb = USE_EMBEDDED_PET;
          await ensureFloatingPetRunning();
          if (USE_EMBEDDED_PET !== prevEmb) {
            tick().catch(() => {});
          }
        }
        const snappedOk = Boolean(body.snapped && effectiveDock === "composer");
        const visPayload = syncPetVisibilityEverywhere({
          popOut: wasComposer && effectiveDock === "desktop",
          openPanel: Boolean(body.openPanel && effectiveDock === "desktop"),
          snapped: snappedOk,
          perchPct: currentPrefs.petPerchPct,
        });
        if (cdpConnected) {
          evalInAllAppTargets(
            `window.__ghSyncPetDock && window.__ghSyncPetDock(${JSON.stringify(effectiveDock)}, ${currentPrefs.petPerchPct}, ${snappedOk ? "true" : "false"})`
          ).catch(() => {});
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, ...visPayload, perchPct: currentPrefs.petPerchPct }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, ...buildVisibilityPayload(), perchPct: currentPrefs.petPerchPct }));
      return;
    }

    if (reqUrl.pathname === "/api/composer-rect") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        if (body && typeof body === "object") {
          const prevSig = latestComposerRect
            ? [
                Math.round(latestComposerRect.left || 0),
                Math.round(latestComposerRect.top || 0),
                Math.round(latestComposerRect.right || 0),
                Math.round(latestComposerRect.bottom || 0),
                Math.round((latestComposerRect.relLeft || 0) * 1000),
                Math.round((latestComposerRect.relTop || 0) * 1000),
                latestComposerRect.visible ? 1 : 0,
              ].join(",")
            : "";
          const nextRect = {
            left: Number(body.left) || 0,
            top: Number(body.top) || 0,
            right: Number(body.right) || 0,
            bottom: Number(body.bottom) || 0,
            relLeft: Number(body.relLeft) || 0,
            relTop: Number(body.relTop) || 0,
            relRight: Number(body.relRight) || 0,
            relBottom: Number(body.relBottom) || 0,
            innerW: Number(body.innerW) || 0,
            innerH: Number(body.innerH) || 0,
            dpr: Number(body.dpr) || 1,
            visible: body.visible !== false,
            updatedAt: Date.now(),
          };
          const nextSig = [
            Math.round(nextRect.left),
            Math.round(nextRect.top),
            Math.round(nextRect.right),
            Math.round(nextRect.bottom),
            Math.round(nextRect.relLeft * 1000),
            Math.round(nextRect.relTop * 1000),
            nextRect.visible ? 1 : 0,
          ].join(",");
          latestComposerRect = nextRect;
          if (nextSig !== prevSig) {
            broadcastEvent("composer-rect", latestComposerRect);
          }
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (
        cdpConnected &&
        (!latestComposerRect || !latestComposerRect.visible || Date.now() - (latestComposerRect.updatedAt || 0) > 12000)
      ) {
        await probeComposerRectViaCdp().catch(() => {});
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, rect: latestComposerRect }));
      return;
    }

    if (reqUrl.pathname === "/api/agy-window-rect") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        if (body && typeof body === "object") {
          updateLatestAgyWindowRect(body, "dom");
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      const checkOcc = reqUrl.searchParams.get("checkOcclusion") === "1";
      let occluded = false;
      if (checkOcc) {
        const sub = await probeMacAgyWindowSubprocess({
          checkOcclusion: true,
          pid: Number(reqUrl.searchParams.get("pid")) || 0,
          cgX: Number(reqUrl.searchParams.get("x")) || 0,
          cgY: Number(reqUrl.searchParams.get("y")) || 0,
        });
        occluded = sub.occluded;
      } else if (
        process.platform === "darwin" &&
        (!cdpConnected || !latestAgyWindowRect || Date.now() - (latestAgyWindowRect.updatedAt || 0) > 15000)
      ) {
        if (cdpConnected) {
          await probeComposerRectViaCdp().catch(() => {});
        }
        if (!latestAgyWindowRect || !cdpConnected) {
          await probeMacAgyWindowSubprocess().catch(() => {});
        }
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, rect: latestAgyWindowRect, occluded }));
      return;
    }

    if (reqUrl.pathname === "/api/composer-snap-hover") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        broadcastEvent("composer-snap-hover", {
          active: Boolean(body?.active),
          relPct: Number.isFinite(Number(body?.relPct))
            ? Math.max(6, Math.min(94, Math.round(Number(body.relPct))))
            : currentPrefs.petPerchPct || 16,
        });
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (reqUrl.pathname === "/api/pet-visibility") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        if (typeof body.visible === "boolean") {
          currentPrefs.petVisible = body.visible;
          savePrefs(currentPrefs);
          if (body.visible) {
            const prevEmb = USE_EMBEDDED_PET;
            await ensureFloatingPetRunning();
            if (USE_EMBEDDED_PET !== prevEmb) {
              tick().catch(() => {});
            }
          }
          const visPayload = syncPetVisibilityEverywhere();
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(visPayload));
          return;
        }
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(buildVisibilityPayload()));
      return;
    }

    if (reqUrl.pathname === "/api/work-state") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        if (typeof body.state === "string") {
          setWorkState(
            body.state,
            typeof body.source === "string" ? body.source : "api",
            typeof body.windowId === "string" ? body.windowId : ""
          );
        }
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ state: currentWorkState }));
      return;
    }

    if (reqUrl.pathname === "/api/pet-entrance") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        broadcastEvent("entrance", { reason: String(body?.reason || "launch"), ts: Date.now() });
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (reqUrl.pathname === "/api/panel-state") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        if (typeof body.open === "boolean" && body.open !== panelIsOpen) {
          panelIsOpen = body.open;
          broadcastEvent("panel-state", { open: panelIsOpen, ts: Date.now() });
        }
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ open: panelIsOpen }));
      return;
    }

    if (reqUrl.pathname === "/api/panel-close") {
      if (req.method === "POST") {
        panelIsOpen = false;
        broadcastEvent("panel-close", { ts: Date.now() });
        broadcastEvent("panel-state", { open: false, ts: Date.now() });
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (reqUrl.pathname === "/api/pet-cmd") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        broadcastEvent("pet-cmd", {
          cmd: String(body?.cmd || ""),
          arg: body?.arg ?? null,
          ts: Date.now(),
        });
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (reqUrl.pathname === "/api/pet-prefs") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        let langChanged = false;
        if (typeof body.language === "string" && I18N.SUPPORTED_LANGS.includes(body.language) && body.language !== currentPrefs.language) {
          currentPrefs.language = body.language;
          langChanged = true;
        }
        if (typeof body.boundToAgy === "boolean") currentPrefs.boundToAgy = body.boundToAgy;
        if (typeof body.autoAttachTheme === "boolean") {
          currentPrefs.autoAttachTheme = body.autoAttachTheme;
          if (!body.autoAttachTheme) {
            autoAttachNoCdpPid = "";
            autoAttachNoCdpSince = 0;
          }
        }
        if (typeof body.autoExitWithAgy === "boolean") {
          currentPrefs.autoExitWithAgy = body.autoExitWithAgy;
          autoExitAgyGoneSince = 0;
          if (body.autoExitWithAgy && cdpConnected) {
            autoExitSawAgyRunning = true;
          }
        }
        if (body.splashMode === "cycle") {
          const curM = VALID_SPLASH_MODES.includes(currentPrefs.splashMode) ? currentPrefs.splashMode : "full";
          const nextM = VALID_SPLASH_MODES[(VALID_SPLASH_MODES.indexOf(curM) + 1) % VALID_SPLASH_MODES.length];
          currentPrefs.splashMode = nextM;
          currentPrefs.splashEnabled = nextM !== "off";
        } else if (VALID_SPLASH_MODES.includes(body.splashMode)) {
          currentPrefs.splashMode = body.splashMode;
          currentPrefs.splashEnabled = body.splashMode !== "off";
        } else if (typeof body.splashEnabled === "boolean") {
          currentPrefs.splashEnabled = body.splashEnabled;
          currentPrefs.splashMode = body.splashEnabled
            ? (currentPrefs.splashMode === "fast" ? "fast" : "full")
            : "off";
        }
        if (typeof body.codexEffortSlider === "boolean") {
          currentPrefs.codexEffortSlider = body.codexEffortSlider;
        }
        if (typeof body.petShadow === "boolean") {
          currentPrefs.petShadow = body.petShadow;
        }
        if (body.orbPosWin === null) {
          currentPrefs.orbPosWin = null;
        } else if (body.orbPosWin && Number.isFinite(Number(body.orbPosWin.x)) && Number.isFinite(Number(body.orbPosWin.y))) {
          currentPrefs.orbPosWin = { x: Math.round(Number(body.orbPosWin.x)), y: Math.round(Number(body.orbPosWin.y)) };
        }
        if (body.orbPosMac === null) {
          currentPrefs.orbPosMac = null;
        } else if (body.orbPosMac && Number.isFinite(Number(body.orbPosMac.x)) && Number.isFinite(Number(body.orbPosMac.y))) {
          currentPrefs.orbPosMac = { x: Math.round(Number(body.orbPosMac.x)), y: Math.round(Number(body.orbPosMac.y)) };
        }
        if (typeof body.soundEnabled === "boolean") currentPrefs.soundEnabled = body.soundEnabled;
        let dockChanged = false;
        if (typeof body.showBubbles === "boolean") currentPrefs.showBubbles = body.showBubbles;
        if (typeof body.autoStroll === "boolean") currentPrefs.autoStroll = body.autoStroll;
        if (typeof body.festivalMode === "string" && VALID_FESTIVAL_MODES.includes(body.festivalMode)) {
          currentPrefs.festivalMode = body.festivalMode;
        }
        if ((body.petDockMode === "composer" || body.petDockMode === "desktop") && body.petDockMode !== currentPrefs.petDockMode) {
          currentPrefs.petDockMode = body.petDockMode;
          dockChanged = true;
        }
        if (dockChanged) {
          broadcastEvent("visibility", buildVisibilityPayload({ popOut: currentPrefs.petDockMode === "desktop" }));
        }
        if (Number.isFinite(Number(body.sizePx))) {
          currentPrefs.sizePx = Math.max(180, Math.min(340, Math.round(Number(body.sizePx))));
        }
        if (Number.isFinite(Number(body.petPerchPct))) {
          currentPrefs.petPerchPct = Math.max(6, Math.min(94, Math.round(Number(body.petPerchPct))));
        }
        if (Number.isFinite(Number(body.affinity))) {
          currentPrefs.affinity = Math.max(0, Math.round(Number(body.affinity)));
        }
        if (Number.isFinite(Number(body.pats))) {
          currentPrefs.pats = Math.max(0, Math.round(Number(body.pats)));
        }
        if (Number.isFinite(Number(body.patsDelta)) && Number(body.patsDelta) > 0) {
          const dp = Math.min(10, Math.round(Number(body.patsDelta)));
          currentPrefs.pats = (currentPrefs.pats || 0) + dp;
          currentPrefs.affinity = (currentPrefs.affinity || 0) + dp;
        }
        if (Number.isFinite(Number(body.feeds))) {
          currentPrefs.feeds = Math.max(0, Math.round(Number(body.feeds)));
        }
        if (Array.isArray(body.unlockedEggs)) {
          const merged = new Set(currentPrefs.unlockedEggs || []);
          for (const id of body.unlockedEggs) {
            if (VALID_EGG_IDS.has(id)) merged.add(id);
          }
          currentPrefs.unlockedEggs = [...merged];
        }
        if (Number.isFinite(Number(body.totalEggsTriggered))) {
          currentPrefs.totalEggsTriggered = Math.max(
            currentPrefs.totalEggsTriggered || 0,
            Math.round(Number(body.totalEggsTriggered))
          );
        }
        if (typeof body.lastFortuneDate === "string") {
          currentPrefs.lastFortuneDate = body.lastFortuneDate.slice(0, 20);
        }
        if (typeof body.lastFortuneText === "string") {
          currentPrefs.lastFortuneText = body.lastFortuneText.slice(0, 120);
        }
        if (body.care && typeof body.care === "object") {
          currentPrefs.care = sanitizePetCare({ ...(currentPrefs.care || defaultPetCare()), ...body.care }, currentPrefs.affinity);
        }
        savePrefs(currentPrefs);
        broadcastEvent("prefs", publicPrefs(currentPrefs));
        if (langChanged) {
          broadcastEvent("quota", buildQuotaPayload());
          emitUpdateStatus();
        }
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(publicPrefs(currentPrefs)));
      return;
    }

    if (reqUrl.pathname === "/api/easter-egg") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        const eggId = String(body?.eggId || "");
        const themeFx = typeof body?.themeFx === "string" ? body.themeFx : eggId;
        const source = typeof body?.source === "string" ? body.source : "pet";
        const kw = typeof body?.kw === "string" ? body.kw.slice(0, 32) : "";
        const result = recordEasterEggUnlock(eggId);
        broadcastEvent("prefs", publicPrefs(currentPrefs));
        broadcastEvent("easter-egg", {
          eggId,
          themeFx,
          source,
          kw,
          unlockedNow: result.unlockedNow,
          unlockedEggs: result.unlockedEggs,
          ts: Date.now(),
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, eggId, ...result }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          unlockedEggs: currentPrefs.unlockedEggs || [],
          totalEggsTriggered: currentPrefs.totalEggsTriggered || 0,
        })
      );
      return;
    }

    if (reqUrl.pathname === "/api/theme-preset") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        if (THEME_PRESETS.includes(body?.themePreset)) {
          currentPrefs.themePreset = body.themePreset;
        } else {
          const idx = THEME_PRESETS.indexOf(currentPrefs.themePreset);
          currentPrefs.themePreset = THEME_PRESETS[(idx + 1) % THEME_PRESETS.length];
        }
        savePrefs(currentPrefs);
        broadcastEvent("prefs", publicPrefs(currentPrefs));
        await pushThemeMaterialToAntigravity(currentPrefs);
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ themePreset: currentPrefs.themePreset }));
      return;
    }

    if (reqUrl.pathname === "/api/quota") {
      const force = reqUrl.searchParams.get("refresh") === "1";
      await refreshCustomQuotaIfNeeded(force);
      if (force && cdpConnected && !sanitizeQuotaConfig(currentPrefs.quotaConfig).apiUrl) {
        await silentSyncQuotaIfNeeded(true, { manual: true });
      }
      const payload = buildQuotaPayload();
      if (force) broadcastEvent("quota", payload);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
      return;
    }

    if (reqUrl.pathname === "/api/quota-snapshot") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        const wid = typeof body?.windowId === "string" && body.windowId ? body.windowId.slice(0, 40) : "default";
        let changed = false;
        if (typeof body?.activeModel === "string" && body.activeModel.trim()) {
          const m = body.activeModel.trim().slice(0, 80);
          const nextFam = classifyModelFamily(m);
          const rawEffortHint = typeof body?.thinkingEffort === "string" ? body.thinkingEffort.slice(0, 24) : "";
          const parsedEffort = classifyThinkingEffort(m, rawEffortHint);
          const nextBase = stripThinkingEffortBase(m);
          const prevWindowFam = windowModelFamilies.get(wid) || "";
          const prevWinState = windowModelStates.get(wid) || null;
          if (nextFam) windowModelFamilies.set(wid, nextFam);
          if (m !== quotaRuntime.activeModel) {
            quotaRuntime.activeModel = m;
            if (nextFam) lastDetectedModelFamily = nextFam;
            changed = true;
          }

          // Detect (Thinking) -> non-thinking base toggle on the exact same model as downshifting to "low"
          let effectiveNextEffort = parsedEffort;
          if (
            prevWinState &&
            prevWinState.base &&
            prevWinState.base === nextBase &&
            prevWinState.effort === "high" &&
            !parsedEffort
          ) {
            effectiveNextEffort = "low";
          }
          windowModelStates.set(wid, {
            family: nextFam || prevWindowFam,
            effort: effectiveNextEffort,
            base: nextBase,
          });
          if (prevWinState?.effort) seenThinkingEfforts.add(prevWinState.effort);
          if (effectiveNextEffort) seenThinkingEfforts.add(effectiveNextEffort);

          const nowMs = Date.now();
          const famSwitched = Boolean(prevWindowFam && nextFam && prevWindowFam !== nextFam);
          if (famSwitched && nowMs - lastModelCameoAt > 2500) {
            lastModelCameoAt = nowMs;
            if (nextFam === "claude" && !(currentPrefs.unlockedEggs || []).includes("claude_ojou")) {
              const resEgg = recordEasterEggUnlock("claude_ojou");
              broadcastEvent("prefs", publicPrefs(currentPrefs));
              broadcastEvent("easter-egg", {
                eggId: "claude_ojou",
                themeFx: "ojou",
                source: "agy",
                unlockedNow: resEgg.unlockedNow,
                unlockedEggs: resEgg.unlockedEggs,
                ts: Date.now(),
              });
            } else if (nextFam === "gpt" && !(currentPrefs.unlockedEggs || []).includes("chatgpt_dragon")) {
              const resEgg = recordEasterEggUnlock("chatgpt_dragon");
              broadcastEvent("prefs", publicPrefs(currentPrefs));
              broadcastEvent("easter-egg", {
                eggId: "chatgpt_dragon",
                themeFx: "matrix",
                source: "agy",
                unlockedNow: resEgg.unlockedNow,
                unlockedEggs: resEgg.unlockedEggs,
                ts: Date.now(),
              });
            } else {
              broadcastEvent("pet-cmd", { cmd: "modelCameo", arg: nextFam, ts: Date.now() });
            }
          }

          const explicitEffortClick = Boolean(body?.explicitEffortClick);
          const effortChanged =
            prevWinState !== null &&
            Boolean(effectiveNextEffort) &&
            prevWinState.effort !== effectiveNextEffort &&
            ((Boolean(prevWinState.effort) && (!famSwitched || explicitEffortClick)) ||
              (!prevWinState.effort && explicitEffortClick));

          if (effortChanged && nowMs - lastEffortCameoAt > 850) {
            lastEffortCameoAt = nowMs;
            const prevEff = prevWinState?.effort || "";
            const dispatchEffortSwitch = () => {
              const fxMap = {
                low: "zerog",
                medium: "twinstar",
                high: "gold",
                xhigh: "ojou",
                max: "konami",
              };
              const fx = fxMap[effectiveNextEffort] || "twinstar";
              const unlocked = currentPrefs.unlockedEggs || [];
              if (effectiveNextEffort === "low" && !unlocked.includes("effort_flash")) {
                const resEgg = recordEasterEggUnlock("effort_flash");
                broadcastEvent("prefs", publicPrefs(currentPrefs));
                broadcastEvent("easter-egg", {
                  eggId: "effort_flash",
                  themeFx: "zerog",
                  kw: "low",
                  source: "agy",
                  unlockedNow: resEgg.unlockedNow,
                  unlockedEggs: resEgg.unlockedEggs,
                  ts: Date.now(),
                });
              } else if (
                (effectiveNextEffort === "high" || effectiveNextEffort === "xhigh" || effectiveNextEffort === "max") &&
                !unlocked.includes("effort_overclock")
              ) {
                const resEgg = recordEasterEggUnlock("effort_overclock");
                broadcastEvent("prefs", publicPrefs(currentPrefs));
                broadcastEvent("easter-egg", {
                  eggId: "effort_overclock",
                  themeFx: fx,
                  kw: effectiveNextEffort,
                  source: "agy",
                  unlockedNow: resEgg.unlockedNow,
                  unlockedEggs: resEgg.unlockedEggs,
                  ts: Date.now(),
                });
              } else {
                broadcastEvent("theme-fx", { themeFx: fx, ts: Date.now() });
                broadcastEvent("pet-cmd", {
                  cmd: "effortCameo",
                  arg: { effort: effectiveNextEffort, prevEffort: prevEff, model: m },
                  ts: Date.now(),
                });
              }

              if (seenThinkingEfforts.size >= 3 && !(currentPrefs.unlockedEggs || []).includes("effort_master")) {
                setTimeout(() => {
                  if ((currentPrefs.unlockedEggs || []).includes("effort_master")) return;
                  const resMaster = recordEasterEggUnlock("effort_master");
                  broadcastEvent("prefs", publicPrefs(currentPrefs));
                  broadcastEvent("easter-egg", {
                    eggId: "effort_master",
                    themeFx: "twinstar",
                    source: "agy",
                    unlockedNow: resMaster.unlockedNow,
                    unlockedEggs: resMaster.unlockedEggs,
                    ts: Date.now(),
                  });
                }, 3100);
              }
            };

            if (famSwitched) setTimeout(dispatchEffortSwitch, 2200);
            else dispatchEffortSwitch();
          }
        }
        if (typeof body?.planName === "string" && body.planName.trim()) {
          quotaRuntime.antigravity.planName = body.planName.trim().slice(0, 48);
          changed = true;
        }
        if (typeof body?.credits === "string") {
          const nextCred = body.credits.trim().slice(0, 48);
          if (nextCred !== quotaRuntime.antigravity.credits) {
            quotaRuntime.antigravity.credits = nextCred === "0" ? "" : nextCred;
            quotaRuntime.antigravity.updatedAt = Date.now();
            changed = true;
          }
        }
        if (Array.isArray(body?.models) && body.models.length > 0) {
          const clean = [];
          for (const item of body.models.slice(0, 8)) {
            if (!item || typeof item.name !== "string") continue;
            const pct = Number(item.pct);
            if (!Number.isFinite(pct)) continue;
            clean.push({
              name: item.name.trim().slice(0, 44),
              group: typeof item.group === "string" ? item.group.trim().slice(0, 24) : "",
              window: typeof item.window === "string" ? item.window.trim().slice(0, 16) : "",
              pct: Math.max(0, Math.min(100, Math.round(pct))),
              reset: typeof item.reset === "string" ? item.reset.trim().slice(0, 40) : "",
              resetEpochSec: Number.isFinite(Number(item.resetEpochSec)) && Number(item.resetEpochSec) > 0 ? Math.round(Number(item.resetEpochSec)) : 0,
            });
          }
          if (clean.length > 0) {
            // Merge cleanly: if incoming payload only has 5h buckets (before first Weekly fetch), preserve existing non-expired Weekly buckets!
            const hasWeekly = clean.some((m) => m.window === "weekly");
            if (!hasWeekly && Array.isArray(quotaRuntime.antigravity.models)) {
              for (const oldM of quotaRuntime.antigravity.models) {
                if (oldM.window === "weekly" && !clean.some((c) => c.group === oldM.group && c.window === "weekly")) {
                  clean.push(oldM);
                }
              }
            }
            quotaRuntime.antigravity.models = clean;
            quotaRuntime.antigravity.updatedAt = Date.now();
            currentPrefs.savedQuota = {
              planName: quotaRuntime.antigravity.planName,
              credits: quotaRuntime.antigravity.credits,
              models: clean,
              updatedAt: quotaRuntime.antigravity.updatedAt,
            };
            savePrefs(currentPrefs);
            changed = true;
          }
        }
        const payload = buildQuotaPayload();
        if (changed) broadcastEvent("quota", payload);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, quota: payload }));
        return;
      }
      res.writeHead(405);
      res.end("Method not allowed");
      return;
    }

    if (reqUrl.pathname === "/api/quota-config") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        const prevCfg = sanitizeQuotaConfig(currentPrefs.quotaConfig);
        const merged = { ...prevCfg };
        if (typeof body.planName === "string") merged.planName = body.planName;
        if (typeof body.apiUrl === "string") merged.apiUrl = body.apiUrl;
        if (typeof body.apiKey === "string" && body.apiKey !== "__KEEP__") merged.apiKey = body.apiKey;
        if (typeof body.unit === "string") merged.unit = body.unit;
        if (body.manualTotal !== undefined) merged.manualTotal = Number(body.manualTotal) || 0;
        if (body.manualRemain !== undefined) merged.manualRemain = Number(body.manualRemain) || 0;
        currentPrefs.quotaConfig = sanitizeQuotaConfig(merged);
        savePrefs(currentPrefs);
        if (!currentPrefs.quotaConfig.apiUrl) {
          quotaRuntime.customApi = {
            ok: false,
            remaining: null,
            total: null,
            used: null,
            percent: null,
            currency: "",
            resetText: "",
            planName: "",
            error: "",
            updatedAt: 0,
          };
        } else {
          await refreshCustomQuotaIfNeeded(true);
        }
        broadcastEvent("prefs", publicPrefs(currentPrefs));
        const payload = buildQuotaPayload();
        broadcastEvent("quota", payload);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, quotaConfig: publicQuotaConfig(currentPrefs.quotaConfig), quota: payload }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(publicQuotaConfig(currentPrefs.quotaConfig)));
      return;
    }

    if (reqUrl.pathname === "/api/agv-action") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        const action = String(body?.action || "");
        const result = await runAntigravityShortcut(action);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(result));
        return;
      }
      res.writeHead(405);
      res.end("Method not allowed");
      return;
    }

    if (reqUrl.pathname === "/api/wallpaper") {
      if (req.method === "POST") {
        const body = await readJsonBody(req);
        let needReinject = false;
        let needMaterialPush = false;
        if (typeof body.bgEnabled === "boolean" && body.bgEnabled !== currentPrefs.bgEnabled) {
          currentPrefs.bgEnabled = body.bgEnabled;
          needReinject = true;
        }
        if ((body.bgMode === "video" || body.bgMode === "image") && body.bgMode !== currentPrefs.bgMode) {
          currentPrefs.bgMode = body.bgMode;
          needReinject = true;
        }
        if (DIM_LEVELS.includes(Number(body.bgDim))) {
          currentPrefs.bgDim = Number(body.bgDim);
          await pushBgDimToAntigravity(currentPrefs.bgDim);
        }
        if (body.bgBlur !== undefined && BLUR_LEVELS.includes(Number(body.bgBlur))) {
          currentPrefs.bgBlur = Number(body.bgBlur);
          await pushBgBlurToAntigravity(currentPrefs.bgBlur);
        }
        if (THEME_PRESETS.includes(body.themePreset) && body.themePreset !== currentPrefs.themePreset) {
          currentPrefs.themePreset = body.themePreset;
          needMaterialPush = true;
        }
        if (typeof body.textureEnabled === "boolean" && body.textureEnabled !== currentPrefs.textureEnabled) {
          currentPrefs.textureEnabled = body.textureEnabled;
          needMaterialPush = true;
        }
        if (typeof body.specularGlow === "boolean" && body.specularGlow !== currentPrefs.specularGlow) {
          currentPrefs.specularGlow = body.specularGlow;
          needMaterialPush = true;
        }
        if (VALID_SPLASH_MODES.includes(body.splashMode)) {
          currentPrefs.splashMode = body.splashMode;
          currentPrefs.splashEnabled = body.splashMode !== "off";
        }
        savePrefs(currentPrefs);
        broadcastEvent("prefs", publicPrefs(currentPrefs));
        if (needMaterialPush && !needReinject) {
          await pushThemeMaterialToAntigravity(currentPrefs);
        }
        if (needReinject) {
          registeredVersions.clear();
          scheduleNextTick(5);
          tick().catch(() => {});
        }
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          bgEnabled: currentPrefs.bgEnabled,
          bgMode: currentPrefs.bgMode,
          bgDim: currentPrefs.bgDim,
          bgBlur: currentPrefs.bgBlur,
          themePreset: currentPrefs.themePreset,
          textureEnabled: currentPrefs.textureEnabled,
          specularGlow: currentPrefs.specularGlow,
          hasVideo: fs.existsSync(BG_VIDEO_PATH),
          hasImage: fs.existsSync(BG_PATH),
        })
      );
      return;
    }

    if (reqUrl.pathname === "/api/pick-wallpaper") {
      if (req.method === "POST") {
        try {
          let picked = "";
          if (IS_MAC) {
            const { stdout } = await execFileAsync("/usr/bin/osascript", [
              "-e",
              'POSIX path of (choose file with prompt "选择 Antigravity 壁纸（MP4/MOV/WEBM 动态视频 或 JPG/PNG/WEBP 图片）" of type {"public.mpeg-4", "com.apple.quicktime-movie", "org.webmproject.webm", "public.jpeg", "public.png", "org.webmproject.webp"})',
            ]);
            picked = stdout.trim();
          } else if (IS_WIN) {
            const psScript = [
              "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
              "Add-Type -AssemblyName System.Windows.Forms",
              "$owner = New-Object System.Windows.Forms.Form",
              "$owner.TopMost = $true",
              "$owner.StartPosition = 'Manual'",
              "$owner.Location = New-Object System.Drawing.Point(-32000, -32000)",
              "$owner.Size = New-Object System.Drawing.Size(1, 1)",
              "$owner.ShowInTaskbar = $false",
              "$owner.Show()",
              "$dlg = New-Object System.Windows.Forms.OpenFileDialog",
              "$dlg.Title = '选择 Antigravity 壁纸（MP4/MOV/WEBM 动态视频 或 JPG/PNG/WEBP 图片）'",
              "$dlg.Filter = '壁纸文件 (*.mp4;*.mov;*.m4v;*.webm;*.jpg;*.jpeg;*.png;*.webp)|*.mp4;*.mov;*.m4v;*.webm;*.jpg;*.jpeg;*.png;*.webp|所有文件 (*.*)|*.*'",
              "if ($dlg.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dlg.FileName }",
              "$owner.Close()",
              "$owner.Dispose()",
            ].join("; ");
            const { stdout } = await execFileAsync(
              "powershell.exe",
              ["-NoProfile", "-NonInteractive", "-STA", "-Command", psScript],
              { windowsHide: true }
            );
            picked = stdout.trim();
          } else {
            const { stdout } = await execFileAsync("zenity", [
              "--file-selection",
              "--title=选择 Antigravity 壁纸",
              "--file-filter=Wallpaper | *.mp4 *.mov *.m4v *.webm *.jpg *.jpeg *.png *.webp",
            ]);
            picked = stdout.trim();
          }
          if (!picked || !fs.existsSync(picked)) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, cancelled: true }));
            return;
          }
          const ext = path.extname(picked).toLowerCase();
          const isVideo = [".mp4", ".mov", ".m4v", ".webm"].includes(ext);
          fs.mkdirSync(path.dirname(BG_PATH), { recursive: true });
          const dest = isVideo ? BG_VIDEO_PATH : BG_PATH;
          fs.copyFileSync(picked, dest);
          currentPrefs.bgEnabled = true;
          currentPrefs.bgMode = isVideo ? "video" : "image";
          currentPrefs.customWallpaper = true;
          savePrefs(currentPrefs);
          broadcastEvent("prefs", publicPrefs(currentPrefs));
          registeredVersions.clear();
          tick().catch(() => {});
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              ok: true,
              mode: currentPrefs.bgMode,
              fileName: path.basename(picked),
            })
          );
        } catch (err) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, cancelled: true, error: String(err?.message || err) }));
        }
        return;
      }
      res.writeHead(405);
      res.end("Method not allowed");
      return;
    }

    if (reqUrl.pathname === "/api/bg-dim") {
      if (req.method === "POST") {
        const idx = DIM_LEVELS.indexOf(currentPrefs.bgDim);
        currentPrefs.bgDim = DIM_LEVELS[(idx + 1) % DIM_LEVELS.length];
        savePrefs(currentPrefs);
        broadcastEvent("prefs", publicPrefs(currentPrefs));
        await pushBgDimToAntigravity(currentPrefs.bgDim);
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ bgDim: currentPrefs.bgDim }));
      return;
    }

    if (reqUrl.pathname === "/api/bg-blur") {
      if (req.method === "POST") {
        const idx = BLUR_LEVELS.indexOf(currentPrefs.bgBlur);
        currentPrefs.bgBlur = BLUR_LEVELS[(idx + 1) % BLUR_LEVELS.length];
        savePrefs(currentPrefs);
        broadcastEvent("prefs", publicPrefs(currentPrefs));
        await pushBgBlurToAntigravity(currentPrefs.bgBlur);
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ bgBlur: currentPrefs.bgBlur }));
      return;
    }

    if (reqUrl.pathname === "/pet-window.html") {
      serveFileWithRange(req, res, PET_HTML_PATH, "text/html; charset=utf-8");
      return;
    }

    if (reqUrl.pathname === "/dialogue-bank.js") {
      serveFileWithRange(req, res, DIALOGUE_BANK_PATH, "application/javascript; charset=utf-8");
      return;
    }

    if (reqUrl.pathname === "/i18n.js") {
      serveFileWithRange(req, res, I18N_PATH, "application/javascript; charset=utf-8");
      return;
    }

    if (reqUrl.pathname === "/splash-choreography.js") {
      serveFileWithRange(req, res, SPLASH_SCRIPT_PATH, "application/javascript; charset=utf-8");
      return;
    }

    if (reqUrl.pathname === "/version.json") {
      serveFileWithRange(req, res, VERSION_JSON_PATH, "application/json; charset=utf-8");
      return;
    }

    if (reqUrl.pathname === "/sheets/manifest.json") {
      try {
        const dyn = buildDynamicSheetsManifest();
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(JSON.stringify(dyn));
      } catch {
        serveFileWithRange(req, res, path.join(SHEETS_DIR, "manifest.json"), "application/json");
      }
      return;
    }

    if (reqUrl.pathname === "/sheets/rest.png" || reqUrl.pathname === "/sheets/sleep.png" || reqUrl.pathname === "/sheets/drowsy.png") {
      serveFileWithRange(req, res, path.join(SHEETS_DIR, path.basename(reqUrl.pathname)), "image/png");
      return;
    }

    const sheetMatch = reqUrl.pathname.match(/^\/sheets\/([a-z0-9_]+\.webp)$/);
    if (sheetMatch && ALLOWED_WEBP_RE.test(sheetMatch[1])) {
      serveFileWithRange(req, res, path.join(SHEETS_DIR, sheetMatch[1]), "image/webp");
      return;
    }

    const plateMatch = reqUrl.pathname.match(/^\/theme\/plates\/([a-z0-9-]+\.png)$/);
    if (plateMatch && ALLOWED_PLATE_RE.test(plateMatch[1])) {
      serveFileWithRange(req, res, path.join(PLATES_DIR, plateMatch[1]), "image/png");
      return;
    }

    if (reqUrl.pathname === "/theme/panel-plate.svg") {
      res.writeHead(200, { "Content-Type": "image/svg+xml; charset=utf-8" });
      res.end(buildPanelPlateSvg());
      return;
    }

    if (reqUrl.pathname === "/theme/bg.jpg") {
      serveFileWithRange(req, res, BG_PATH, "image/jpeg");
      return;
    }

    if (reqUrl.pathname === "/theme/bg.mp4") {
      serveFileWithRange(req, res, BG_VIDEO_PATH, "video/mp4");
      return;
    }

    const webmMatch = reqUrl.pathname.match(/^\/webm\/([a-z0-9_]+\.webm)$/);
    if (webmMatch && ALLOWED_WEBM_RE.test(webmMatch[1])) {
      serveFileWithRange(req, res, path.join(WEBM_DIR, webmMatch[1]), "video/webm");
      return;
    }

    const wavMatch = reqUrl.pathname.match(/^\/sounds\/([a-z0-9_]+\.wav)$/);
    if (wavMatch && ALLOWED_WAV_RE.test(wavMatch[1])) {
      serveFileWithRange(req, res, path.join(SOUNDS_DIR, wavMatch[1]), "audio/wav");
      return;
    }

    res.writeHead(404);
    res.end("Not found");
   } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    recordRuntimeError("companion:http", msg);
    try {
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" });
      if (!res.writableEnded) res.end(JSON.stringify({ ok: false, error: msg }));
    } catch {}
   }
  });

  activeServer = server;
  let bindRetries = 0;
  server.on("error", (err) => {
    if (err && err.code === "EADDRINUSE" && bindRetries < 8) {
      bindRetries += 1;
      setTimeout(() => {
        try {
          server.listen(PORT, "127.0.0.1");
        } catch {}
      }, 320);
      return;
    }
    console.error(`[loop-companion] HTTP server error (${err?.code || "ERR"}):`, err?.message || err);
  });
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`[loop-companion] HTTP asset server v${VERSION} listening on http://127.0.0.1:${PORT}`);
  });
  return server;
}

async function runAntigravityShortcut(action) {
  const ports = await getCandidatePorts();
  for (const port of ports) {
    const targets = await listTargets(port);
    const appTargets = findAppTargets(targets).filter((t) => verifiedTargetMap.has(t.webSocketDebuggerUrl));
    const candidateTargets = appTargets.length > 0 ? appTargets : findAppTargets(targets);
    const main = candidateTargets[0] || null;
    if (!main?.webSocketDebuggerUrl) continue;

    if (action === "reload_theme") {
      try {
        for (const target of candidateTargets) {
          if (!verifiedTargetMap.has(target.webSocketDebuggerUrl)) continue;
          try {
            await cdpSend(target.webSocketDebuggerUrl, [
              {
                method: "Runtime.evaluate",
                params: {
                  expression: `if (typeof window.__geminiHakimiLoopCleanup === "function") window.__geminiHakimiLoopCleanup(); "cleaned";`,
                  returnByValue: true,
                },
              },
            ]);
          } catch {}
          registeredVersions.delete(target.webSocketDebuggerUrl);
          verifiedTargetMap.delete(target.webSocketDebuggerUrl);
        }
        await tick();
        return { ok: true, cdpConnected: true, action };
      } catch (e) {
        return { ok: false, cdpConnected: false, error: String(e?.message || e) };
      }
    }

    const buildSidebarClickExpr = (reSrc, extraSelector = "") => `(() => {
      const re = new RegExp(${JSON.stringify(reSrc)}, "i");
      const sb = document.querySelector('[role="navigation"].bg-sidebar, [role="navigation"][aria-label="Sidebar"], [role="navigation"][aria-label="侧边栏"], [role="navigation"][aria-label="側邊欄"], [role="navigation"][aria-label="サイドバー"], [role="navigation"][aria-label="사이드바"], [role="navigation"], aside') || document;
      const hitEl = (root) => {
        if (${JSON.stringify(extraSelector)}) {
          const direct = root.querySelector(${JSON.stringify(extraSelector)});
          if (direct) return direct;
        }
        return Array.from(root.querySelectorAll("button, a, [role='button'], [role='menuitem']")).find((el) => {
          if (el.closest("#gemini-hakimi-sidebar-ctrl, #gemini-hakimi-composer-peek, #gh-codex-effort")) return false;
          const t1 = (el.innerText || el.textContent || "").trim();
          const t2 = (el.getAttribute("aria-label") || "").trim();
          const t3 = (el.getAttribute("title") || "").trim();
          const t4 = (el.getAttribute("data-testid") || "").trim();
          return re.test(t1) || re.test(t2) || re.test(t3) || re.test(t4);
        });
      };
      const btn = hitEl(sb) || (sb !== document ? hitEl(document) : null);
      if (btn) { btn.click(); return "clicked"; }
      return "not-found";
    })()`;

    const exprMap = {
      new_chat: buildSidebarClickExpr(
        "(?:^|\\b)(?:New\\s+Conversation|New\\s+Chat|Start\\s+New|新建对话|新对话|新建對話|新對話|新しい会話|新しいチャット|새\\s*대화|new[-_](?:conversation|chat))(?:$|\\b)",
        '[data-testid*="new-conversation"], [data-testid*="new-chat"]'
      ),
      settings: buildSidebarClickExpr(
        "^(?:Settings|Preferences|设置|設定|설정|settings[-_]?button)$",
        '[data-testid*="sidebar-settings"], [data-testid="settings-button"]'
      ),
      models_settings: `(async () => {
        let silentRes = "missing";
        if (typeof window.__ghRefreshQuotaSilent === "function") {
          silentRes = await window.__ghRefreshQuotaSilent({ forceRefetch: true, allowWhileRunning: true, manual: true });
          if (silentRes === "synced:fresh" || silentRes === "synced") return silentRes;
        }
        if (typeof window.__ghScanQuotaNow === "function") {
          const ok = Boolean(await window.__ghScanQuotaNow(true));
          if (ok) return "synced:cached:" + silentRes;
        }
        return "busy:" + silentRes;
      })()`,
      plugins: buildSidebarClickExpr(
        "^(?:Plugins|Extensions|插件|外掛|擴充功能|プラグイン|플러그인|plugins[-_]?button)$",
        '[data-testid*="sidebar-plugins"], [data-testid="plugins-button"]'
      ),
      automations: buildSidebarClickExpr(
        "^(?:Automations|Workflows|自动化|自動化|オートメーション|자동화|automations[-_]?button)$",
        '[data-testid*="sidebar-automations"], [data-testid="automations-button"]'
      ),
    };

    const expression = exprMap[action];
    if (!expression) return { ok: false, cdpConnected: true, error: "unknown_action" };
    try {
      const res = await cdpSend(main.webSocketDebuggerUrl, [
        { method: "Runtime.evaluate", params: { expression, awaitPromise: action === "models_settings", returnByValue: true } },
      ]);
      let val = res?.[0]?.result?.result?.value || "done";
      if (action === "new_chat" && val === "not-found") {
        // Real Chromium/Electron shortcut fallback via CDP Input.dispatchKeyEvent (Cmd+N on macOS, Ctrl+N on Win/Linux)
        const modMask = IS_MAC ? 4 : 2;
        try {
          await cdpSend(main.webSocketDebuggerUrl, [
            {
              method: "Input.dispatchKeyEvent",
              params: { type: "rawKeyDown", modifiers: modMask, key: "n", code: "KeyN", windowsVirtualKeyCode: 78, nativeVirtualKeyCode: 78 },
            },
            {
              method: "Input.dispatchKeyEvent",
              params: { type: "keyUp", modifiers: modMask, key: "n", code: "KeyN", windowsVirtualKeyCode: 78, nativeVirtualKeyCode: 78 },
            },
          ]);
          val = "key:new_chat";
        } catch {}
      }
      return { ok: true, cdpConnected: true, action, result: val, quota: action === "models_settings" ? buildQuotaPayload() : undefined };
    } catch (e) {
      return { ok: false, cdpConnected: false, error: String(e?.message || e) };
    }
  }
  return { ok: false, cdpConnected: false, needRelaunch: true };
}

let silentQuotaSyncInFlight = false;
let lastSilentQuotaSyncAt = 0;
async function silentSyncQuotaIfNeeded(force = false, opts = {}) {
  const manual = Boolean(opts?.manual);
  if (!force) return false;
  if (silentQuotaSyncInFlight) return false;
  if (!manual && currentWorkState !== "idle" && currentWorkState !== "success") return false;
  const now = Date.now();
  const minGap = manual ? 2200 : 8000;
  if (now - lastSilentQuotaSyncAt < minGap) return false;
  silentQuotaSyncInFlight = true;
  lastSilentQuotaSyncAt = now;
  try {
    // refreshAntigravityQuotaSilent() inside the page already checks visible overlays,
    // typing activity, and trigger availability accurately (avoiding false positives on hidden portals).
    const r = await runAntigravityShortcut("models_settings");
    return Boolean(r?.ok && String(r?.result || "").startsWith("synced"));
  } catch {
    return false;
  } finally {
    silentQuotaSyncInFlight = false;
  }
}

function getAssetVersion() {
  const jpgMtime = fs.existsSync(BG_PATH) ? Math.floor(fs.statSync(BG_PATH).mtimeMs) : 0;
  const mp4Mtime = fs.existsSync(BG_VIDEO_PATH) ? Math.floor(fs.statSync(BG_VIDEO_PATH).mtimeMs) : 0;
  const sidebarPlatePath = path.join(PLATES_DIR, "sidebar-plate.png");
  const plateMtime = fs.existsSync(sidebarPlatePath) ? Math.floor(fs.statSync(sidebarPlatePath).mtimeMs) : 0;
  return `${jpgMtime}-${mp4Mtime}-${plateMtime}-${currentPrefs.bgEnabled ? 1 : 0}-${currentPrefs.bgMode}`;
}

// --- v6.0 Restrained Architectural & Mathematical Composition Engine ---
// Real 3D orthographic geodesic projection (front/back Z-depth split) + parametric moiré interference + Swiss caliper drafting.
// Zero clipart symbols, zero cartoon moons/stars, zero uniform '+' wallpaper.

function projectSphere3D(latDeg, lonDeg, cx, cy, R, rxDeg, ryDeg, rzDeg) {
  const lat = (latDeg * Math.PI) / 180;
  const lon = (lonDeg * Math.PI) / 180;
  let x = Math.cos(lat) * Math.cos(lon);
  let y = Math.sin(lat);
  let z = Math.cos(lat) * Math.sin(lon);

  const rx = (rxDeg * Math.PI) / 180;
  const ry = (ryDeg * Math.PI) / 180;
  const rz = (rzDeg * Math.PI) / 180;

  // Rotate X
  let y1 = y * Math.cos(rx) - z * Math.sin(rx);
  let z1 = y * Math.sin(rx) + z * Math.cos(rx);
  y = y1;
  z = z1;
  // Rotate Y
  let x1 = x * Math.cos(ry) + z * Math.sin(ry);
  z1 = -x * Math.sin(ry) + z * Math.cos(ry);
  x = x1;
  z = z1;
  // Rotate Z
  x1 = x * Math.cos(rz) - y * Math.sin(rz);
  y1 = x * Math.sin(rz) + y * Math.cos(rz);
  x = x1;
  y = y1;

  return { x: cx + x * R, y: cy - y * R, z };
}

function buildDepthSplitPath(pts, frontAttr, backAttr) {
  let frontD = "";
  let backD = "";
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const prev = i > 0 ? pts[i - 1] : null;
    const isFront = p.z >= 0;
    const prevFront = prev ? prev.z >= 0 : !isFront;
    const cmd = !prev || isFront !== prevFront ? "M" : "L";
    const seg = `${cmd}${p.x.toFixed(1)} ${p.y.toFixed(1)} `;
    if (isFront) frontD += seg;
    else backD += seg;
  }
  let out = "";
  if (backD) out += `<path d="${backD.trim()}" ${backAttr}/>`;
  if (frontD) out += `<path d="${frontD.trim()}" ${frontAttr}/>`;
  return out;
}

function buildGeodesicSphereMarkup({
  cx,
  cy,
  R,
  rx = 24,
  ry = -30,
  rz = -17,
  meridians = 16,
  parallels = [-75, -60, -45, -30, -15, 0, 15, 30, 45, 60, 75],
  frontStroke = "rgba(208,220,255,0.125)",
  backStroke = "rgba(196,210,255,0.036)",
  equatorStroke = "url(#ghGradPrism)",
  inclinedStroke = "url(#ghGradCool)",
  inclined2Stroke = "url(#ghGradWarm)",
  includeReticles = true,
}) {
  let out = "";

  // Subtle horizon silhouette ring
  out += `<circle cx="${cx}" cy="${cy}" r="${R}" stroke="rgba(208,220,255,0.11)" stroke-width="0.55"/>`;
  out += `<circle cx="${cx}" cy="${cy}" r="${(R - 3.5).toFixed(1)}" stroke="rgba(208,220,255,0.045)" stroke-width="0.4" stroke-dasharray="1.5 4"/>`;

  // Meridians (great circles from pole to pole)
  for (let m = 0; m < meridians; m++) {
    const lon = (m * 360) / meridians;
    const isMajor = m % 4 === 0;
    const pts = [];
    for (let lat = -90; lat <= 90; lat += 6) {
      pts.push(projectSphere3D(lat, lon, cx, cy, R, rx, ry, rz));
    }
    out += buildDepthSplitPath(
      pts,
      `stroke="${isMajor ? "rgba(214,226,255,0.17)" : frontStroke}" stroke-width="${isMajor ? "0.55" : "0.42"}"`,
      `stroke="${backStroke}" stroke-width="0.35" stroke-dasharray="1.5 3.5"`
    );
  }

  // Parallels (latitude rings)
  for (const lat of parallels) {
    const isEq = lat === 0;
    const pts = [];
    for (let lon = 0; lon <= 360; lon += 6) {
      pts.push(projectSphere3D(lat, lon, cx, cy, R, rx, ry, rz));
    }
    out += buildDepthSplitPath(
      pts,
      `stroke="${isEq ? equatorStroke : frontStroke}" stroke-width="${isEq ? "0.75" : "0.4"}"`,
      `stroke="${isEq ? "rgba(200,214,255,0.06)" : backStroke}" stroke-width="0.35" stroke-dasharray="1.5 3.5"`
    );
    // Fine micro-graduations along front equator arc
    if (isEq) {
      for (let lon = 0; lon < 360; lon += 5) {
        const pOuter = projectSphere3D(0, lon, cx, cy, R, rx, ry, rz);
        if (pOuter.z < 0.08) continue;
        const tickLen = lon % 30 === 0 ? 4.8 : lon % 15 === 0 ? 3.2 : 1.9;
        const pInner = projectSphere3D(0, lon, cx, cy, R - tickLen, rx, ry, rz);
        out += `<line x1="${pInner.x.toFixed(1)}" y1="${pInner.y.toFixed(1)}" x2="${pOuter.x.toFixed(1)}" y2="${pOuter.y.toFixed(1)}" stroke="rgba(220,232,255,${lon % 30 === 0 ? "0.28" : "0.13"})" stroke-width="${lon % 30 === 0 ? "0.6" : "0.4"}"/>`;
      }
    }
  }

  // Two inclined orbital great-circle planes (authentic armillary intersections)
  const inclinations = [
    { inc: 31, stroke: inclinedStroke, sw: "0.65", rScale: 1.07 },
    { inc: -27, stroke: inclined2Stroke, sw: "0.52", rScale: 1.13 },
  ];
  for (const cfg of inclinations) {
    const incRad = (cfg.inc * Math.PI) / 180;
    const pts = [];
    for (let a = 0; a <= 360; a += 5) {
      const t = (a * Math.PI) / 180;
      const ux = Math.cos(t);
      const uy = Math.sin(t) * Math.sin(incRad);
      const uz = Math.sin(t) * Math.cos(incRad);
      const latDeg = (Math.asin(Math.max(-1, Math.min(1, uy))) * 180) / Math.PI;
      const lonDeg = (Math.atan2(uz, ux) * 180) / Math.PI;
      pts.push(projectSphere3D(latDeg, lonDeg, cx, cy, R * cfg.rScale, rx, ry, rz));
    }
    out += buildDepthSplitPath(
      pts,
      `stroke="${cfg.stroke}" stroke-width="${cfg.sw}"`,
      `stroke="rgba(196,210,255,0.045)" stroke-width="0.35" stroke-dasharray="2 4"`
    );
  }

  // Subtle architectural precision reticles at ascending node & north pole
  if (includeReticles) {
    const pole = projectSphere3D(90, 0, cx, cy, R, rx, ry, rz);
    const nodeA = projectSphere3D(0, 180, cx, cy, R * 1.07, rx, ry, rz);
    const nodeB = projectSphere3D(24, 138, cx, cy, R, rx, ry, rz);
    const reticles = [
      { p: pole, r: 3.4, dot: "rgba(148,194,255,0.44)" },
      { p: nodeA, r: 2.8, dot: "rgba(232,212,168,0.46)" },
      { p: nodeB, r: 2.4, dot: "rgba(242,164,214,0.42)" },
    ];
    for (const rt of reticles) {
      const x = rt.p.x.toFixed(1);
      const y = rt.p.y.toFixed(1);
      const ext = rt.r + 3.5;
      out += `<circle cx="${x}" cy="${y}" r="${rt.r}" stroke="rgba(218,228,255,0.22)" stroke-width="0.5"/>`;
      out += `<circle cx="${x}" cy="${y}" r="1.0" fill="${rt.dot}"/>`;
      out += `<path d="M${(rt.p.x - ext).toFixed(1)} ${y}H${(rt.p.x - rt.r - 1).toFixed(1)}M${(rt.p.x + rt.r + 1).toFixed(1)} ${y}H${(rt.p.x + ext).toFixed(1)}M${x} ${(rt.p.y - ext).toFixed(1)}V${(rt.p.y - rt.r - 1).toFixed(1)}M${x} ${(rt.p.y + rt.r + 1).toFixed(1)}V${(rt.p.y + ext).toFixed(1)}" stroke="rgba(218,228,255,0.18)" stroke-width="0.45"/>`;
    }
  }
  return out;
}

function buildSidebarPlateSvg() {
  // Full-height restrained asymmetric architectural observatory plate (256x640, anchored bottom-right)
  const W = 256;
  const H = 640;
  const cx = 166;
  const cy = 408;
  const R = 122;

  let parts = "";

  // 1. Subtle architectural golden-ratio datum rails (left margin x=14, right vernier rail x=242)
  parts +=
    '<line x1="14" y1="96" x2="14" y2="386" stroke="rgba(204,218,255,0.065)" stroke-width="0.5"/>' +
    '<line x1="14" y1="430" x2="14" y2="554" stroke="rgba(204,218,255,0.065)" stroke-width="0.5"/>' +
    '<line x1="242" y1="54" x2="242" y2="554" stroke="rgba(204,218,255,0.075)" stroke-width="0.5"/>' +
    // Horizontal golden-section datum broken cleanly across focal sphere
    '<line x1="14" y1="408" x2="36" y2="408" stroke="rgba(204,218,255,0.12)" stroke-width="0.5"/>' +
    '<line x1="14" y1="554" x2="112" y2="554" stroke="rgba(204,218,255,0.08)" stroke-width="0.5"/>' +
    '<line x1="14" y1="224" x2="64" y2="224" stroke="rgba(204,218,255,0.06)" stroke-width="0.5"/>';

  // Chamfered corner joints at datum terminations (ending cleanly above the Hakimi footer divider)
  parts +=
    '<path d="M14 102V96H20" stroke="rgba(164,202,255,0.22)" stroke-width="0.6"/>' +
    '<path d="M14 548V554H20" stroke="rgba(242,164,214,0.20)" stroke-width="0.6"/>' +
    '<path d="M236 554H242V548" stroke="rgba(242,164,214,0.22)" stroke-width="0.6"/>';

  // 2. Right-rail precision vernier caliper ruler (y: 120..520)
  for (let y = 120; y <= 520; y += 5) {
    const isMajor = (y - 120) % 100 === 0;
    const isMid = (y - 120) % 25 === 0;
    const len = isMajor ? 9 : isMid ? 5.5 : 2.6;
    const op = isMajor ? 0.22 : isMid ? 0.12 : 0.055;
    parts += `<line x1="${(242 - len).toFixed(1)}" y1="${y}" x2="242" y2="${y}" stroke="rgba(208,220,255,${op})" stroke-width="${isMajor ? "0.55" : "0.4"}"/>`;
  }

  // 3. Parametric moiré / silk optical caustic interference veil (20 delicate converging curves)
  for (let i = 0; i < 20; i++) {
    const t = i / 19;
    const bell = Math.sin(t * Math.PI);
    const op = (0.014 + bell * 0.058).toFixed(3);
    const y0 = 112 + i * 7.2;
    const y3 = 468 + i * 4.8;
    const c1x = 188 - i * 4.8;
    const c1y = 228 + i * 9.5;
    const c2x = 64 + i * 5.2;
    const c2y = 368 + i * 4.2;
    parts += `<path d="M256 ${y0.toFixed(1)} C${c1x.toFixed(1)} ${c1y.toFixed(1)} ${c2x.toFixed(1)} ${c2y.toFixed(1)} 14 ${y3.toFixed(1)}" stroke="url(#ghGradWave)" stroke-opacity="${op}" stroke-width="0.4"/>`;
  }

  // 4. Open partial azimuth vernier arc on the visible left flank (R=142, 132°..244°)
  const rArc = 142;
  const aStart = (132 * Math.PI) / 180;
  const aEnd = (244 * Math.PI) / 180;
  const ax1 = (cx + Math.cos(aStart) * rArc).toFixed(1);
  const ay1 = (cy + Math.sin(aStart) * rArc).toFixed(1);
  const ax2 = (cx + Math.cos(aEnd) * rArc).toFixed(1);
  const ay2 = (cy + Math.sin(aEnd) * rArc).toFixed(1);
  parts += `<path d="M${ax1} ${ay1} A${rArc} ${rArc} 0 0 1 ${ax2} ${ay2}" stroke="url(#ghGradPrism)" stroke-opacity="0.22" stroke-width="0.55"/>`;
  for (let deg = 134; deg <= 242; deg += 2.5) {
    const rad = (deg * Math.PI) / 180;
    const isMaj = Math.abs((deg - 134) % 20) < 0.01;
    const isMed = Math.abs((deg - 134) % 10) < 0.01;
    const r0 = rArc - (isMaj ? 6.5 : isMed ? 4 : 2);
    const x1 = (cx + Math.cos(rad) * r0).toFixed(1);
    const y1 = (cy + Math.sin(rad) * r0).toFixed(1);
    const x2 = (cx + Math.cos(rad) * rArc).toFixed(1);
    const y2 = (cy + Math.sin(rad) * rArc).toFixed(1);
    parts += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="rgba(212,224,255,${isMaj ? "0.24" : isMed ? "0.14" : "0.065"})" stroke-width="${isMaj ? "0.55" : "0.4"}"/>`;
  }

  // Tangential construction hairlines linking outer azimuth arc to left datum rail
  parts +=
    `<line x1="14" y1="224" x2="${ax2}" y2="${ay2}" stroke="rgba(180,206,255,0.08)" stroke-width="0.4" stroke-dasharray="2 4"/>` +
    `<line x1="14" y1="554" x2="${ax1}" y2="${ay1}" stroke="rgba(242,168,216,0.08)" stroke-width="0.4" stroke-dasharray="2 4"/>`;

  // 5. True 3D-projected oblique geodesic armillary sphere
  parts += buildGeodesicSphereMarkup({ cx, cy, R, rx: 24, ry: -31, rz: -17, includeReticles: true });

  // 6. Whisper-quiet architectural coordinate indices (no branding logo!)
  parts +=
    '<text x="17" y="219" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="5.2" letter-spacing="1.4" fill="rgba(212,224,255,0.18)">23.44°</text>' +
    '<text x="17" y="549" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="5.2" letter-spacing="1.5" fill="rgba(212,224,255,0.16)">01 / 16</text>';

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" fill="none">` +
    '<defs>' +
    '<linearGradient id="ghGradPrism" x1="20" y1="260" x2="250" y2="540" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#84b8ff" stop-opacity="0.30"/><stop offset="50%" stop-color="#d4ccff" stop-opacity="0.18"/><stop offset="100%" stop-color="#f2a4d6" stop-opacity="0.28"/></linearGradient>' +
    '<linearGradient id="ghGradCool" x1="30" y1="280" x2="250" y2="480" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#88bcff" stop-opacity="0.26"/><stop offset="55%" stop-color="#c2b8ff" stop-opacity="0.14"/><stop offset="100%" stop-color="#e8d6a8" stop-opacity="0.22"/></linearGradient>' +
    '<linearGradient id="ghGradWarm" x1="250" y1="300" x2="40" y2="520" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#f2a4d6" stop-opacity="0.24"/><stop offset="50%" stop-color="#c8beff" stop-opacity="0.12"/><stop offset="100%" stop-color="#8cbaff" stop-opacity="0.20"/></linearGradient>' +
    '<linearGradient id="ghGradWave" x1="256" y1="140" x2="14" y2="540" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#88bcff"/><stop offset="52%" stop-color="#cec4ff"/><stop offset="100%" stop-color="#f2a6d8"/></linearGradient>' +
    '<radialGradient id="ghDepthWell" cx="65%" cy="64%" r="48%"><stop offset="0%" stop-color="#8eb8ff" stop-opacity="0.06"/><stop offset="55%" stop-color="#c89eff" stop-opacity="0.025"/><stop offset="100%" stop-color="#000000" stop-opacity="0"/></radialGradient>' +
    '</defs>' +
    `<rect width="${W}" height="${H}" fill="url(#ghDepthWell)"/>` +
    parts +
    '</svg>';
  return encodeURIComponent(svg);
}

function buildComposerPlateSvg() {
  // Right-flank restrained optical interference + cropped geodesic sweep (280x84)
  let parts = "";
  for (let i = 0; i < 14; i++) {
    const t = i / 13;
    const bell = Math.sin(t * Math.PI);
    const op = (0.015 + bell * 0.065).toFixed(3);
    const x0 = 54 + i * 11;
    const y0 = 84;
    const c1x = 148 + i * 5.2;
    const c1y = 66 - i * 4.4;
    const c2x = 206 + i * 4.4;
    const c2y = 26 - i * 1.4;
    parts += `<path d="M${x0.toFixed(1)} ${y0} C${c1x.toFixed(1)} ${c1y.toFixed(1)} ${c2x.toFixed(1)} ${c2y.toFixed(1)} 280 ${(4 + i * 5.2).toFixed(1)}" stroke="url(#cpWave)" stroke-opacity="${op}" stroke-width="0.42"/>`;
  }
  // Cropped eccentric concentric hairlines + micro-ticks at right edge
  parts +=
    '<circle cx="292" cy="92" r="88" stroke="rgba(208,220,255,0.09)" stroke-width="0.5"/>' +
    '<circle cx="292" cy="92" r="74" stroke="rgba(208,220,255,0.055)" stroke-width="0.4" stroke-dasharray="1.5 4"/>' +
    '<circle cx="292" cy="92" r="58" stroke="url(#cpWave)" stroke-opacity="0.14" stroke-width="0.55"/>';
  for (let deg = 185; deg <= 258; deg += 4) {
    const rad = (deg * Math.PI) / 180;
    const isMaj = (deg - 185) % 20 === 0;
    const r0 = 88 - (isMaj ? 5 : 2.2);
    const x1 = (292 + Math.cos(rad) * r0).toFixed(1);
    const y1 = (92 + Math.sin(rad) * r0).toFixed(1);
    const x2 = (292 + Math.cos(rad) * 88).toFixed(1);
    const y2 = (92 + Math.sin(rad) * 88).toFixed(1);
    parts += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="rgba(216,228,255,${isMaj ? "0.22" : "0.09"})" stroke-width="0.42"/>`;
  }
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="280" height="84" viewBox="0 0 280 84" fill="none">' +
    '<defs><linearGradient id="cpWave" x1="40" y1="84" x2="280" y2="0" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#88bcff" stop-opacity="0"/><stop offset="45%" stop-color="#b8c4ff" stop-opacity="1"/><stop offset="100%" stop-color="#f2a4d6" stop-opacity="0.9"/></linearGradient></defs>' +
    parts +
    '</svg>';
  return encodeURIComponent(svg);
}

function buildBubblePlateSvg() {
  // Whisper-quiet curved silk contour veil tucked into lower-right negative space (180x76)
  let parts = "";
  for (let i = 0; i < 11; i++) {
    const t = i / 10;
    const op = (0.014 + Math.sin(t * Math.PI) * 0.055).toFixed(3);
    parts += `<path d="M${(32 + i * 10).toFixed(1)} 76 Q${(118 + i * 3.5).toFixed(1)} ${(54 - i * 3.6).toFixed(1)} 180 ${(8 + i * 5.8).toFixed(1)}" stroke="url(#bbWave)" stroke-opacity="${op}" stroke-width="0.4"/>`;
  }
  parts +=
    '<circle cx="188" cy="84" r="64" stroke="rgba(208,220,255,0.08)" stroke-width="0.45"/>' +
    '<circle cx="188" cy="84" r="46" stroke="rgba(242,166,216,0.08)" stroke-width="0.4" stroke-dasharray="1.5 3.5"/>';
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="76" viewBox="0 0 180 76" fill="none">' +
    '<defs><linearGradient id="bbWave" x1="20" y1="76" x2="180" y2="0" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#88bcff" stop-opacity="0"/><stop offset="55%" stop-color="#c4beff" stop-opacity="1"/><stop offset="100%" stop-color="#f2a4d6" stop-opacity="0.9"/></linearGradient></defs>' +
    parts +
    '</svg>';
  return encodeURIComponent(svg);
}

function buildOverviewPlateSvg() {
  // Bottom-right cropped 3D geodesic quarter-plate for Overview card & modals (260x260)
  let parts = "";
  for (let i = 0; i < 16; i++) {
    const t = i / 15;
    const op = (0.012 + Math.sin(t * Math.PI) * 0.052).toFixed(3);
    parts += `<path d="M${(20 + i * 10).toFixed(1)} 260 C${(110 + i * 6).toFixed(1)} ${(210 - i * 8).toFixed(1)} ${(180 + i * 4).toFixed(1)} ${(130 - i * 4).toFixed(1)} 260 ${(36 + i * 11).toFixed(1)}" stroke="url(#ghGradWave)" stroke-opacity="${op}" stroke-width="0.4"/>`;
  }
  parts += buildGeodesicSphereMarkup({
    cx: 218,
    cy: 218,
    R: 136,
    rx: 22,
    ry: -28,
    rz: -14,
    meridians: 14,
    includeReticles: true,
  });
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="260" height="260" viewBox="0 0 260 260" fill="none">' +
    '<defs>' +
    '<linearGradient id="ghGradPrism" x1="60" y1="80" x2="255" y2="255" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#84b8ff" stop-opacity="0.26"/><stop offset="55%" stop-color="#cfc6ff" stop-opacity="0.16"/><stop offset="100%" stop-color="#f2a4d6" stop-opacity="0.24"/></linearGradient>' +
    '<linearGradient id="ghGradCool" x1="60" y1="100" x2="255" y2="230" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#88bcff" stop-opacity="0.22"/><stop offset="100%" stop-color="#e8d6a8" stop-opacity="0.18"/></linearGradient>' +
    '<linearGradient id="ghGradWarm" x1="255" y1="90" x2="70" y2="255" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#f2a4d6" stop-opacity="0.20"/><stop offset="100%" stop-color="#8cbaff" stop-opacity="0.18"/></linearGradient>' +
    '<linearGradient id="ghGradWave" x1="20" y1="260" x2="260" y2="40" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#88bcff" stop-opacity="0"/><stop offset="50%" stop-color="#cec4ff" stop-opacity="1"/><stop offset="100%" stop-color="#f2a6d8" stop-opacity="0.9"/></linearGradient>' +
    '</defs>' +
    parts +
    '</svg>';
  return encodeURIComponent(svg);
}

function buildPanelPlateSvg() {
  // Exact-fit 356x274 architectural obsidian instrument chassis plate for Quick Panel
  // Zero top-right collision behind tabs; complex cropped 3D geodesic horizon + silk caustics live strictly in lower negative space!
  const W = 356;
  const H = 274;
  let parts = "";

  // 1. Recessed architectural chamfered inner hairline frame (inset 5px)
  parts +=
    '<path d="M13 5.5 H343 L350.5 13 V261 L343 268.5 H13 L5.5 261 V13 Z" stroke="rgba(206,218,255,0.075)" stroke-width="0.6"/>' +
    // Precision double-stepped architectural corner inlays (TL sapphire, BR sakura)
    '<path d="M5.5 22 V13 L13 5.5 H24" stroke="rgba(148,192,255,0.42)" stroke-width="0.8"/>' +
    '<path d="M9.5 19 V14.5 L14.5 9.5 H20" stroke="rgba(232,212,164,0.24)" stroke-width="0.55"/>' +
    '<path d="M350.5 252 V261 L343 268.5 H332" stroke="rgba(242,164,214,0.40)" stroke-width="0.8"/>' +
    '<path d="M346.5 255 V259.5 L341.5 264.5 H336" stroke="rgba(148,192,255,0.22)" stroke-width="0.55"/>' +
    // Subtle corner chamfer ticks on TR and BL
    '<path d="M336 5.5 H343 L350.5 13 V20" stroke="rgba(206,218,255,0.16)" stroke-width="0.6"/>' +
    '<path d="M20 268.5 H13 L5.5 261 V254" stroke="rgba(206,218,255,0.16)" stroke-width="0.6"/>';

  // 2. Left & right mid-margin micro-caliper ticks
  for (let i = -4; i <= 4; i++) {
    const y = 142 + i * 8;
    const len = i === 0 ? 5.5 : Math.abs(i) % 2 === 0 ? 3.5 : 2;
    const op = i === 0 ? 0.22 : 0.10;
    parts += `<line x1="5.5" y1="${y}" x2="${(5.5 + len).toFixed(1)}" y2="${y}" stroke="rgba(208,220,255,${op})" stroke-width="0.45"/>`;
    parts += `<line x1="${(350.5 - len).toFixed(1)}" y1="${y}" x2="350.5" y2="${y}" stroke="rgba(208,220,255,${op})" stroke-width="0.45"/>`;
  }

  // 3. Lower-half restrained 3D geodesic horizon + 14-strand parametric interference veil (strictly masked below header/tabs!)
  let lowerGeo = "";
  for (let i = 0; i < 14; i++) {
    const t = i / 13;
    const op = (0.015 + Math.sin(t * Math.PI) * 0.052).toFixed(3);
    lowerGeo += `<path d="M${(40 + i * 16).toFixed(1)} 274 C${(148 + i * 8).toFixed(1)} ${(242 - i * 6.5).toFixed(1)} ${(244 + i * 5.2).toFixed(1)} ${(196 - i * 4.2).toFixed(1)} 356 ${(128 + i * 9.5).toFixed(1)}" stroke="url(#ppWave)" stroke-opacity="${op}" stroke-width="0.42"/>`;
  }
  lowerGeo += buildGeodesicSphereMarkup({
    cx: 294,
    cy: 256,
    R: 132,
    rx: 20,
    ry: -28,
    rz: -12,
    meridians: 14,
    parallels: [-60, -40, -20, 0, 20, 40, 60],
    frontStroke: "rgba(208,220,255,0.095)",
    backStroke: "rgba(196,210,255,0.028)",
    includeReticles: false,
  });

  parts += `<g mask="url(#ppLowerMask)">${lowerGeo}</g>`;

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" fill="none">` +
    '<defs>' +
    '<linearGradient id="ghGradPrism" x1="120" y1="140" x2="356" y2="274" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#84b8ff" stop-opacity="0.22"/><stop offset="50%" stop-color="#cfc6ff" stop-opacity="0.14"/><stop offset="100%" stop-color="#f2a4d6" stop-opacity="0.22"/></linearGradient>' +
    '<linearGradient id="ghGradCool" x1="140" y1="150" x2="356" y2="250" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#88bcff" stop-opacity="0.18"/><stop offset="100%" stop-color="#e8d6a8" stop-opacity="0.15"/></linearGradient>' +
    '<linearGradient id="ghGradWarm" x1="356" y1="150" x2="140" y2="274" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#f2a4d6" stop-opacity="0.18"/><stop offset="100%" stop-color="#8cbaff" stop-opacity="0.14"/></linearGradient>' +
    '<linearGradient id="ppWave" x1="40" y1="274" x2="356" y2="120" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#88bcff" stop-opacity="0"/><stop offset="48%" stop-color="#cec4ff" stop-opacity="1"/><stop offset="100%" stop-color="#f2a6d8" stop-opacity="0.9"/></linearGradient>' +
    '<linearGradient id="ppMaskGrad" x1="0" y1="96" x2="0" y2="268" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#000000"/><stop offset="32%" stop-color="#555555"/><stop offset="100%" stop-color="#ffffff"/></linearGradient>' +
    '<mask id="ppLowerMask"><rect x="6" y="96" width="344" height="172" fill="url(#ppMaskGrad)"/></mask>' +
    '</defs>' +
    parts +
    '</svg>'
  );
}

function buildInjectionScript(
  assetVersion,
  hasBgVideo,
  initialDim,
  bgEnabled = true,
  initialBlur = 0,
  themePreset = "crystal",
  textureEnabled = true,
  specularGlow = true,
  useEmbeddedPet = USE_EMBEDDED_PET
) {
  const initialScale = bgScaleForBlur(initialBlur);
  const safePreset = THEME_PRESETS.includes(themePreset) ? themePreset : "crystal";
  const PLATE_VER = VERSION;
  const COMPOSER_PLATE_URL = `http://127.0.0.1:${PORT}/theme/plates/composer-plate.png?v=${PLATE_VER}`;
  const BUBBLE_PLATE_URL = `http://127.0.0.1:${PORT}/theme/plates/bubble-plate.png?v=${PLATE_VER}`;
  const CARD_PLATE_URL = `http://127.0.0.1:${PORT}/theme/plates/card-plate.png?v=${PLATE_VER}`;
  const GRAIN_TILE_URL = `http://127.0.0.1:${PORT}/theme/plates/grain-tile.png?v=${PLATE_VER}`;
  const SILK_TILE_URL = `http://127.0.0.1:${PORT}/theme/plates/silk-weave-tile.png?v=${PLATE_VER}`;

  return `(() => {
  const TARGET_VERSION = "${VERSION}:${assetVersion}:${useEmbeddedPet ? "emb" : "nat"}:${bgEnabled ? "bg1" : "bg0"}:${bgEnabled && hasBgVideo ? "v1" : "v0"}:${COMPANION_MTIME}";
  const WINDOW_ID =
    window.__ghWindowId || (window.__ghWindowId = "w_" + Math.random().toString(36).slice(2, 10));
  const BG_LAYER_ID = "gemini-hakimi-bg-layer";
  const BG_VIDEO_ID = "gemini-hakimi-bg-video";
  const SPARKLES_ID = "gemini-hakimi-sparkles-layer";
  const FX_VEIL_ID = "gemini-hakimi-fx-veil";
  const THEME_STYLE_ID = "gemini-hakimi-theme-style";
  const PEEK_STYLE_ID = "gemini-hakimi-peek-style";
  const COMPOSER_PEEK_ID = "gemini-hakimi-composer-peek";
  const COMPOSER_SNAP_ID = "gemini-hakimi-snap-zone";
  const PEEK_SHEETS_BASE = "http://127.0.0.1:${PORT}/sheets/";
  const PET_HOST_ID = "gemini-hakimi-pet-host";
  const PANEL_HOST_ID = "gemini-hakimi-panel-host";
  const DRAG_SHIELD_ID = "gemini-hakimi-drag-shield";
  const USE_EMBEDDED_PET = ${useEmbeddedPet ? "true" : "false"};
  const INIT_PET_SIZE = ${Math.max(180, Math.min(340, Math.round(Number(currentPrefs.sizePx) || 240)))};
  const INIT_PET_VISIBLE = ${currentPrefs.petVisible !== false && currentPrefs.petDockMode !== "composer" ? "true" : "false"};
  let petDockMode = ${JSON.stringify(currentPrefs.petDockMode === "composer" ? "composer" : "desktop")};
  let petPerchPct = ${Math.max(6, Math.min(94, Math.round(Number(currentPrefs.petPerchPct) || 16)))};
  let peekSizePx = ${Math.max(180, Math.min(340, Math.round(Number(currentPrefs.sizePx) || 240)))};
  let peekWorkState = ${JSON.stringify(currentWorkState || "idle")};
  let peekQuotaRemain = null;
  const SIDEBAR_I18N = ${JSON.stringify(Object.fromEntries(I18N.SUPPORTED_LANGS.map((l) => [l, I18N.UI[l].sidebar])))};
  let sidebarLang = ${JSON.stringify(currentPrefs.language || "zh-CN")};
  let sidebarUpdateState = ${JSON.stringify(publicUpdateStatus())};
  const BG_URL = "http://127.0.0.1:${PORT}/theme/bg.jpg?v=${assetVersion}";
  const BG_VIDEO_URL = "http://127.0.0.1:${PORT}/theme/bg.mp4?v=${assetVersion}";
  const BG_ENABLED = ${bgEnabled ? "true" : "false"};
  const HAS_BG_VIDEO = ${bgEnabled && hasBgVideo ? "true" : "false"};
  const CUSTOM_WALLPAPER = ${currentPrefs.customWallpaper ? "true" : "false"};
  const HOST_PLATFORM = ${JSON.stringify(process.platform)};
  const CODEX_SLIDER_ID = "gh-codex-effort";
  const FILE_CTX_MENU_ID = "gh-file-ctx-menu";
  const HOVER_TIP_ID = "gh-hover-tip";
  let splashMode = ${JSON.stringify(VALID_SPLASH_MODES.includes(currentPrefs.splashMode) ? currentPrefs.splashMode : (currentPrefs.splashEnabled === false ? "off" : "full"))};
  let codexEffortSliderEnabled = ${currentPrefs.codexEffortSlider !== false ? "true" : "false"};

  if (
    window.__geminiHakimiLoopVersion === TARGET_VERSION &&
    (!BG_ENABLED || document.getElementById(THEME_STYLE_ID)) &&
    (!HAS_BG_VIDEO || document.getElementById(BG_VIDEO_ID))
  ) {
    return "already-mounted";
  }
  if (!document.body || !document.head) return "not-ready";

  if (typeof window.__geminiHakimiLoopCleanup === "function") {
    try { window.__geminiHakimiLoopCleanup(); } catch {}
  }
  const MOUNT_GEN = (window.__ghMountGen = (Number(window.__ghMountGen) || 0) + 1);
  let instanceDisposed = false;
  const BOOT_SESSION_ID = typeof window.__ghBootSessionId === "string" ? window.__ghBootSessionId : "";
  const SESSION_SPLASH_DONE = Boolean(window.__ghSessionSplashDone);
  const willPlayBootSplash = (() => {
    try {
      if (splashMode === "off") return false;
      // Honor explicit splashMode ("full"/"fast") even when OS animation effects / prefers-reduced-motion are disabled
      if (window.__ghSplashPlayed) return false;
      if (SESSION_SPLASH_DONE) return false;
      if (BOOT_SESSION_ID && window.sessionStorage && window.sessionStorage.getItem("__ghSplashSession") === BOOT_SESSION_ID) {
        return false;
      }
      if (window.innerWidth > 0 && window.innerHeight > 0 && (window.innerWidth < 560 || window.innerHeight < 360)) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  })();
  if (willPlayBootSplash) {
    window.__ghSplashActive = true;
  }
  document.getElementById("gemini-hakimi-loop-root")?.remove();
  document.getElementById("gemini-hakimi-loop-style")?.remove();

  document.documentElement.style.setProperty("--gh-bg-dim", "${initialDim}");
  document.documentElement.style.setProperty("--gh-bg-blur", "${initialBlur}px");
  document.documentElement.style.setProperty("--gh-bg-scale", "${initialScale}");
  document.documentElement.dataset.ghBgBlur = "${Number(initialBlur) > 0 ? "1" : "0"}";
  document.documentElement.style.setProperty("--gh-bg-w", "100vw");
  document.documentElement.style.setProperty("--gh-bg-pos", "right center");
  document.documentElement.style.setProperty("--gh-hole-clip", "none");
  delete document.documentElement.dataset.ghBrowserHole;
  document.documentElement.dataset.ghBg = BG_ENABLED ? "1" : "0";
  document.documentElement.dataset.ghPreset = "${safePreset}";
  document.documentElement.dataset.ghTexture = "${textureEnabled ? "1" : "0"}";
  document.documentElement.dataset.ghSpecular = "${specularGlow ? "1" : "0"}";
  document.documentElement.dataset.ghPetShadow = "${currentPrefs.petShadow !== false ? "1" : "0"}";

  function detectNativeDarkTheme() {
    const htmlCl = document.documentElement.classList;
    const bodyCl = document.body ? document.body.classList : null;
    const agyTheme =
      (document.documentElement.dataset && document.documentElement.dataset.agyTheme) ||
      (document.body && document.body.dataset && document.body.dataset.agyTheme) ||
      "";
    const hasExplicitLight =
      htmlCl.contains("light") ||
      htmlCl.contains("light-theme") ||
      htmlCl.contains("theme-light") ||
      Boolean(bodyCl && (bodyCl.contains("light") || bodyCl.contains("light-theme") || bodyCl.contains("theme-light"))) ||
      /light/i.test(agyTheme);
    const hasExplicitDark =
      htmlCl.contains("dark") ||
      htmlCl.contains("dark-theme") ||
      htmlCl.contains("theme-dark") ||
      Boolean(bodyCl && (bodyCl.contains("dark") || bodyCl.contains("dark-theme") || bodyCl.contains("theme-dark"))) ||
      /dark/i.test(agyTheme);
    if (hasExplicitDark) return true;
    if (hasExplicitLight) return false;
    try {
      const bg = getComputedStyle(document.body || document.documentElement).backgroundColor || "";
      const m = bg.match(/rgba?\\(\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)(?:\\s*,\\s*([\\d.]+))?/i);
      if (m && (m[4] === undefined || Number(m[4]) > 0.1)) {
        const lum = Number(m[1]) * 0.299 + Number(m[2]) * 0.587 + Number(m[3]) * 0.114;
        return lum < 128;
      }
    } catch {}
    try {
      if (window.matchMedia) return window.matchMedia("(prefers-color-scheme: dark)").matches;
    } catch {}
    return true;
  }
  function syncNativeThemeDataset() {
    try {
      const isDark = detectNativeDarkTheme();
      document.documentElement.dataset.ghNativeTheme = isDark ? "dark" : "light";
      return isDark;
    } catch {
      return true;
    }
  }
  syncNativeThemeDataset();

  const themeStyle = document.createElement("style");
  themeStyle.id = THEME_STYLE_ID;
  themeStyle.textContent = \`
    /* --- v9.0 Tactile Material Presets (Crystal / Velvet / Aurora) --- */
    :root, html[data-gh-preset="crystal"] {
      --gh-grain-img: url("${GRAIN_TILE_URL}");
      --gh-grain-size: 128px 128px;
      --gh-spec-core: rgba(220, 234, 255, 0.13);
      --gh-spec-mid: rgba(246, 182, 228, 0.055);
      --gh-blur-panel: 14px;
      --gh-sat-panel: 135%;
      --gh-blur-card: 10px;
      --gh-sat-card: 125%;
      --gh-top-sheen: rgba(226, 238, 255, 0.095);
      --gh-rim-cool: rgba(154, 198, 255, 0.62);
      --gh-rim-gold: rgba(244, 222, 174, 0.42);
      --gh-rim-warm: rgba(248, 170, 222, 0.58);
      --gh-bevel-border: rgba(212, 222, 255, 0.25);
      --gh-bevel-inner-dark: rgba(10, 14, 34, 0.26);
      --gh-bevel-inner-light: rgba(228, 238, 255, 0.085);
      --gh-glass-a: rgba(15, 27, 64, 0.68);
      --gh-glass-b: rgba(28, 22, 58, 0.64);
      --gh-glass-c: rgba(48, 22, 58, 0.66);
      --gh-sidebar-a: rgba(13, 24, 58, 0.66);
      --gh-sidebar-b: rgba(24, 20, 56, 0.62);
      --gh-sidebar-c: rgba(44, 20, 56, 0.66);
      --gh-bubble-a: rgba(21, 37, 84, 0.64);
      --gh-bubble-b: rgba(39, 27, 74, 0.60);
      --gh-bubble-c: rgba(64, 27, 68, 0.60);
      --gh-code-bg: rgba(7, 11, 28, 0.74);
      --gh-backdrop-bg: rgba(7, 9, 24, 0.60);
      --gh-modal-a: rgba(15, 22, 50, 0.94);
      --gh-modal-b: rgba(24, 20, 48, 0.93);
      --gh-modal-c: rgba(38, 20, 50, 0.92);
      --gh-modal-solid: rgba(18, 21, 46, 0.95);
      --gh-modal-card: rgba(30, 34, 68, 0.80);
      --gh-link-ink: #92dcff;
      --gh-link-hover-ink: #d4f2ff;
      --gh-link-line: rgba(142, 216, 255, 0.50);
      --gh-link-hover-line: rgba(210, 242, 255, 0.92);
      --gh-link-glow: rgba(104, 198, 255, 0.48);
      --gh-link-hover-glow: rgba(144, 222, 255, 0.72);
      --gh-pill-bg: linear-gradient(135deg, rgba(14, 32, 72, 0.72) 0%, rgba(32, 26, 70, 0.66) 100%);
      --gh-pill-hover-bg: linear-gradient(135deg, rgba(24, 52, 108, 0.82) 0%, rgba(52, 38, 102, 0.76) 100%);
      --gh-pill-border: rgba(148, 214, 255, 0.38);
      --gh-pill-hover-border: rgba(196, 236, 255, 0.68);
      --gh-pill-glow: rgba(104, 196, 255, 0.22);
      --gh-strong-ink: #fff1d4;
      --gh-strong-glow: rgba(255, 212, 146, 0.34);
      --gh-strong-aura: rgba(246, 172, 224, 0.16);
      --gh-heading-glow: rgba(172, 208, 255, 0.34);
      --gh-code-ink: #f4f7ff;
      --gh-code-glow: rgba(164, 198, 255, 0.26);
      --gh-inline-code-bg: linear-gradient(135deg, rgba(15, 27, 64, 0.74) 0%, rgba(38, 23, 62, 0.68) 100%);
      --gh-inline-code-border: rgba(188, 212, 255, 0.34);
    }
    html[data-gh-preset="velvet"] {
      --gh-grain-img: url("${SILK_TILE_URL}");
      --gh-grain-size: 64px 64px;
      --gh-spec-core: rgba(252, 232, 192, 0.11);
      --gh-spec-mid: rgba(196, 178, 255, 0.045);
      --gh-blur-panel: 16px;
      --gh-sat-panel: 130%;
      --gh-blur-card: 12px;
      --gh-sat-card: 120%;
      --gh-top-sheen: rgba(246, 228, 194, 0.075);
      --gh-rim-cool: rgba(166, 188, 244, 0.48);
      --gh-rim-gold: rgba(248, 222, 162, 0.60);
      --gh-rim-warm: rgba(232, 166, 208, 0.48);
      --gh-bevel-border: rgba(236, 218, 180, 0.24);
      --gh-bevel-inner-dark: rgba(6, 8, 22, 0.40);
      --gh-bevel-inner-light: rgba(246, 226, 184, 0.09);
      --gh-glass-a: rgba(12, 18, 42, 0.78);
      --gh-glass-b: rgba(20, 16, 40, 0.76);
      --gh-glass-c: rgba(34, 16, 42, 0.77);
      --gh-sidebar-a: rgba(10, 16, 38, 0.76);
      --gh-sidebar-b: rgba(18, 15, 38, 0.74);
      --gh-sidebar-c: rgba(30, 15, 40, 0.76);
      --gh-bubble-a: rgba(18, 28, 62, 0.74);
      --gh-bubble-b: rgba(30, 22, 56, 0.72);
      --gh-bubble-c: rgba(48, 22, 54, 0.72);
      --gh-code-bg: rgba(5, 8, 20, 0.84);
      --gh-backdrop-bg: rgba(5, 7, 18, 0.66);
      --gh-modal-a: rgba(13, 18, 40, 0.96);
      --gh-modal-b: rgba(20, 17, 38, 0.95);
      --gh-modal-c: rgba(30, 16, 40, 0.94);
      --gh-modal-solid: rgba(15, 18, 38, 0.96);
      --gh-modal-card: rgba(26, 28, 56, 0.84);
      --gh-link-ink: #a6deff;
      --gh-link-hover-ink: #dff3ff;
      --gh-link-line: rgba(164, 216, 255, 0.48);
      --gh-link-hover-line: rgba(224, 242, 255, 0.90);
      --gh-link-glow: rgba(132, 200, 255, 0.44);
      --gh-link-hover-glow: rgba(172, 222, 255, 0.68);
      --gh-pill-bg: linear-gradient(135deg, rgba(14, 26, 58, 0.78) 0%, rgba(30, 22, 56, 0.74) 100%);
      --gh-pill-hover-bg: linear-gradient(135deg, rgba(24, 44, 92, 0.86) 0%, rgba(48, 34, 84, 0.82) 100%);
      --gh-pill-border: rgba(174, 214, 255, 0.36);
      --gh-pill-hover-border: rgba(232, 222, 188, 0.64);
      --gh-pill-glow: rgba(132, 196, 255, 0.20);
      --gh-strong-ink: #ffe7b8;
      --gh-strong-glow: rgba(252, 212, 138, 0.38);
      --gh-strong-aura: rgba(214, 182, 255, 0.16);
      --gh-heading-glow: rgba(248, 220, 164, 0.30);
      --gh-code-ink: #faf3ff;
      --gh-code-glow: rgba(236, 214, 174, 0.24);
      --gh-inline-code-bg: linear-gradient(135deg, rgba(14, 20, 48, 0.80) 0%, rgba(32, 20, 50, 0.76) 100%);
      --gh-inline-code-border: rgba(232, 214, 178, 0.32);
    }
    html[data-gh-preset="aurora"] {
      --gh-grain-img: url("${GRAIN_TILE_URL}");
      --gh-grain-size: 128px 128px;
      --gh-spec-core: rgba(190, 230, 255, 0.17);
      --gh-spec-mid: rgba(255, 174, 232, 0.085);
      --gh-blur-panel: 12px;
      --gh-sat-panel: 145%;
      --gh-blur-card: 10px;
      --gh-sat-card: 135%;
      --gh-top-sheen: rgba(212, 238, 255, 0.13);
      --gh-rim-cool: rgba(124, 208, 255, 0.74);
      --gh-rim-gold: rgba(255, 228, 168, 0.56);
      --gh-rim-warm: rgba(255, 158, 226, 0.72);
      --gh-bevel-border: rgba(210, 226, 255, 0.32);
      --gh-bevel-inner-dark: rgba(14, 16, 44, 0.18);
      --gh-bevel-inner-light: rgba(226, 240, 255, 0.13);
      --gh-glass-a: rgba(16, 32, 76, 0.56);
      --gh-glass-b: rgba(34, 24, 72, 0.52);
      --gh-glass-c: rgba(62, 24, 72, 0.54);
      --gh-sidebar-a: rgba(14, 28, 70, 0.54);
      --gh-sidebar-b: rgba(28, 22, 66, 0.50);
      --gh-sidebar-c: rgba(54, 22, 66, 0.54);
      --gh-bubble-a: rgba(22, 42, 96, 0.54);
      --gh-bubble-b: rgba(44, 30, 86, 0.50);
      --gh-bubble-c: rgba(74, 30, 78, 0.50);
      --gh-code-bg: rgba(9, 14, 36, 0.66);
      --gh-backdrop-bg: rgba(8, 10, 28, 0.58);
      --gh-modal-a: rgba(16, 25, 58, 0.93);
      --gh-modal-b: rgba(28, 21, 56, 0.92);
      --gh-modal-c: rgba(46, 21, 58, 0.91);
      --gh-modal-solid: rgba(20, 22, 52, 0.94);
      --gh-modal-card: rgba(34, 36, 74, 0.78);
      --gh-link-ink: #80e8ff;
      --gh-link-hover-ink: #ccf8ff;
      --gh-link-line: rgba(120, 228, 255, 0.54);
      --gh-link-hover-line: rgba(204, 248, 255, 0.94);
      --gh-link-glow: rgba(84, 220, 255, 0.54);
      --gh-link-hover-glow: rgba(128, 236, 255, 0.78);
      --gh-pill-bg: linear-gradient(135deg, rgba(12, 36, 78, 0.70) 0%, rgba(42, 24, 74, 0.64) 100%);
      --gh-pill-hover-bg: linear-gradient(135deg, rgba(20, 58, 116, 0.80) 0%, rgba(66, 34, 106, 0.76) 100%);
      --gh-pill-border: rgba(130, 226, 255, 0.44);
      --gh-pill-hover-border: rgba(255, 182, 236, 0.72);
      --gh-pill-glow: rgba(88, 218, 255, 0.26);
      --gh-strong-ink: #ffecf8;
      --gh-strong-glow: rgba(255, 164, 228, 0.42);
      --gh-strong-aura: rgba(120, 220, 255, 0.20);
      --gh-heading-glow: rgba(142, 224, 255, 0.40);
      --gh-code-ink: #f2faff;
      --gh-code-glow: rgba(132, 222, 255, 0.30);
      --gh-inline-code-bg: linear-gradient(135deg, rgba(14, 32, 74, 0.72) 0%, rgba(48, 24, 72, 0.66) 100%);
      --gh-inline-code-border: rgba(164, 226, 255, 0.38);
    }
    html[data-gh-texture="0"] {
      --gh-grain-img: linear-gradient(transparent, transparent);
    }
    html[data-gh-specular="0"] {
      --gh-spec-core: transparent;
      --gh-spec-mid: transparent;
    }

    @keyframes ghComposerBreathe {
      0%, 100% {
        box-shadow:
          0 6px 16px rgba(4, 6, 22, 0.56),
          0 26px 62px rgba(8, 10, 34, 0.64),
          0 0 28px rgba(146, 184, 255, 0.20);
      }
      50% {
        box-shadow:
          0 6px 18px rgba(4, 6, 22, 0.58),
          0 26px 64px rgba(8, 10, 34, 0.66),
          0 0 36px rgba(246, 168, 222, 0.26);
      }
    }
    @keyframes ghVeilZeroG {
      0% { opacity: 0; transform: scale(1.015); }
      18% { opacity: 1; transform: scale(1); }
      75% { opacity: 0.85; transform: scale(1); }
      100% { opacity: 0; transform: scale(1.01); }
    }
    @keyframes ghVeilAurora {
      0% { opacity: 0; filter: hue-rotate(0deg); }
      16% { opacity: 1; }
      55% { opacity: 0.92; filter: hue-rotate(24deg); }
      100% { opacity: 0; filter: hue-rotate(48deg); }
    }

    /* Global root tokens use solid, high-contrast starlight obsidian surfaces so sibling portals
       (Base UI dialogs) and third-party plugin Shadow Hosts (#ag-usage-monitor-portal, etc.)
       appended to document.body NEVER inherit transparent --background or 46%-alpha --card!
       Transparent 4K-wallpaper glass tokens are strictly scoped to Antigravity's main #root tree below. */
    :root, html, html.dark, body, body.dark, body.theme-dark, body.theme-light {
      --cl-ink: #f6f4ff;
      --cl-ink-2: rgba(242, 240, 255, 0.88);
      --cl-ink-3: rgba(214, 218, 246, 0.70);
      --cl-accent: #a6b4ff;
      --cl-accent-soft: #f5b4df;
      --cl-gold: #ffd98e;

      --background: #12162e !important;
      --color-background: #12162e !important;
      --shell: #10142a !important;
      --shell-canvas: #10142a !important;
      --foreground: #f6f4ff !important;
      --card: #1a1f3d !important;
      --card-foreground: #f6f4ff !important;
      --card-border: rgba(196, 204, 255, 0.22) !important;
      --popover: rgba(18, 21, 46, 0.96) !important;
      --popover-foreground: #f6f4ff !important;
      --secondary: rgba(154, 176, 255, 0.14) !important;
      --secondary-foreground: rgba(244, 242, 255, 0.92) !important;
      --muted: rgba(162, 178, 255, 0.11) !important;
      --muted-foreground: rgba(216, 220, 248, 0.76) !important;
      --accent: rgba(178, 170, 255, 0.16) !important;
      --accent-foreground: #f6f4ff !important;
      --border: rgba(196, 206, 255, 0.18) !important;
      --input: rgba(22, 26, 52, 0.72) !important;
      --ring: rgba(176, 188, 255, 0.42) !important;
      --link: var(--gh-link-ink, #92dcff) !important;
      --color-link: var(--gh-link-ink, #92dcff) !important;
      --color-code: var(--gh-code-ink, #f4f7ff) !important;
      --sidebar: rgba(14, 19, 40, 0.54) !important;
      --sidebar-foreground: rgba(242, 242, 255, 0.88) !important;
      --sidebar-border: rgba(190, 200, 255, 0.14) !important;
      --sidebar-secondary: rgba(154, 174, 255, 0.16) !important;
      --sidebar-secondary-foreground: #f6f4ff !important;
      --sidebar-accent: rgba(182, 172, 255, 0.14) !important;
      --sidebar-accent-foreground: #f6f4ff !important;

      --vscode-foreground: #f6f4ff !important;
      --vscode-editor-background: #12162e !important;
      --vscode-sideBar-background: #141834 !important;
      --vscode-panel-background: #12162e !important;
      --vscode-editorWidget-background: #1a1f3d !important;
      --vscode-sideBarSectionHeader-background: transparent !important;
      --vscode-input-background: rgba(22, 26, 52, 0.72) !important;
      --vscode-dropdown-background: rgba(18, 21, 46, 0.96) !important;
      --vscode-menu-background: rgba(18, 21, 46, 0.96) !important;
      --vscode-quickInput-background: rgba(18, 21, 46, 0.96) !important;
      --vscode-titleBar-activeBackground: transparent !important;
      --vscode-titleBar-inactiveBackground: transparent !important;
      --vscode-titleBar-activeForeground: #eef2ff !important;
      --vscode-titleBar-inactiveForeground: rgba(226, 232, 255, 0.72) !important;
    }

    html {
      background: #080a18 !important;
      color-scheme: dark !important;
    }
    html[data-gh-browser-hole="1"] {
      background: transparent !important;
      background-color: transparent !important;
    }
    /* Restore crisp dark ink ONLY on active inverted bg-foreground / text-background pills & harmonize composer Send/Stop/Voice buttons */
    html .text-background,
    html [class~="hover:text-background"]:hover,
    html [class~="focus:text-background"]:focus,
    html [class~="focus-visible:text-background"]:focus-visible,
    html [data-state="active"][class~="data-[state=active]:text-background"],
    html [data-state="checked"][class~="data-[state=checked]:text-background"],
    html [data-state="on"][class~="data-[state=on]:text-background"],
    html [aria-selected="true"][class~="aria-selected:text-background"] {
      color: #15132e !important;
    }
    html [data-testid="voice-live-pill"] {
      background: linear-gradient(135deg, rgba(224, 236, 255, 0.90) 0%, rgba(214, 200, 255, 0.88) 54%, rgba(252, 208, 236, 0.90) 100%) !important;
      color: #15132e !important;
      border: 1px solid rgba(242, 246, 255, 0.46) !important;
      box-shadow: 0 2px 10px rgba(138, 174, 255, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.72) !important;
    }
    html [data-testid="voice-live-pill"] svg {
      color: #15132e !important;
    }
    html button.agy-send-button,
    html button:is([aria-label="Send message"], [aria-label="发送消息"], [aria-label="傳送訊息"], [aria-label="发送"], [aria-label="傳送"], [aria-label="メッセージを送信"], [aria-label="메시지 보내기"], [data-testid="send-button"], [data-testid="input-send-button"]) {
      background: linear-gradient(135deg, rgba(114, 166, 255, 0.92) 0%, rgba(176, 148, 255, 0.90) 54%, rgba(242, 152, 214, 0.92) 100%) !important;
      color: #ffffff !important;
      border: 1px solid rgba(234, 242, 255, 0.38) !important;
      box-shadow: 0 2px 12px rgba(154, 164, 255, 0.34), inset 0 1px 0 rgba(255, 255, 255, 0.44) !important;
      transition: transform 0.14s ease, filter 0.14s ease, box-shadow 0.14s ease !important;
    }
    html button.agy-send-button:hover:not(:disabled),
    html button:is([aria-label="Send message"], [aria-label="发送消息"], [aria-label="傳送訊息"], [aria-label="发送"], [aria-label="傳送"], [aria-label="メッセージを送信"], [aria-label="메시지 보내기"], [data-testid="send-button"], [data-testid="input-send-button"]):hover:not(:disabled) {
      filter: brightness(1.08) saturate(1.08) !important;
      box-shadow: 0 3px 14px rgba(180, 162, 255, 0.48), inset 0 1px 0 rgba(255, 255, 255, 0.56) !important;
    }
    html button.agy-send-button:disabled,
    html button:is([aria-label="Send message"], [aria-label="发送消息"], [aria-label="傳送訊息"], [aria-label="发送"], [aria-label="傳送"], [aria-label="メッセージを送信"], [aria-label="메시지 보내기"], [data-testid="send-button"], [data-testid="input-send-button"]):disabled {
      background: linear-gradient(135deg, rgba(120, 146, 214, 0.30) 0%, rgba(168, 134, 210, 0.28) 100%) !important;
      border-color: rgba(210, 222, 255, 0.20) !important;
      box-shadow: none !important;
      color: rgba(238, 242, 255, 0.52) !important;
    }
    html button.agy-send-button svg,
    html button:is([aria-label="Send message"], [aria-label="发送消息"], [aria-label="傳送訊息"], [aria-label="发送"], [aria-label="傳送"], [aria-label="メッセージを送信"], [aria-label="메시지 보내기"], [data-testid="send-button"], [data-testid="input-send-button"]) svg {
      color: currentColor !important;
    }
    html button.agy-stop-button,
    html button[data-testid="input-cancel-button"] {
      background: linear-gradient(135deg, rgba(64, 26, 66, 0.80) 0%, rgba(122, 42, 92, 0.72) 100%) !important;
      border: 1px solid rgba(250, 168, 212, 0.46) !important;
      box-shadow: 0 2px 12px rgba(244, 114, 182, 0.28), inset 0 1px 0 rgba(255, 224, 242, 0.28) !important;
      transition: transform 0.14s ease, filter 0.14s ease, box-shadow 0.14s ease !important;
    }
    html button.agy-stop-button:hover,
    html button[data-testid="input-cancel-button"]:hover {
      filter: brightness(1.12) !important;
      box-shadow: 0 3px 14px rgba(244, 114, 182, 0.44), inset 0 1px 0 rgba(255, 232, 246, 0.40) !important;
    }
    html button.agy-stop-button > span,
    html button[data-testid="input-cancel-button"] > span {
      background: linear-gradient(135deg, #ffe4e6 0%, #f9a8d4 45%, #f472b6 100%) !important;
      border-radius: 2.5px !important;
      box-shadow: 0 0 8px rgba(244, 114, 182, 0.62) !important;
    }
    html ::selection {
      background: rgba(154, 184, 255, 0.36) !important;
      color: #ffffff !important;
      text-shadow: 0 0 8px rgba(172, 196, 255, 0.45);
    }
    html::before {
      content: '';
      position: fixed;
      top: 0;
      left: 0;
      bottom: 0;
      width: var(--gh-bg-w, 100vw);
      z-index: -2;
      pointer-events: none;
      background-color: #090a1c;
      background-image: \${CUSTOM_WALLPAPER ? \`url('\${BG_URL}')\` : "linear-gradient(90deg, rgb(9, 10, 28) 0%, rgb(14, 17, 34) 58%, rgb(22, 25, 56) 100%)"};
      background-position: \${CUSTOM_WALLPAPER ? "var(--gh-bg-pos, right center)" : "0 0"};
      background-size: \${CUSTOM_WALLPAPER ? "cover" : "100% 100%"};
      background-repeat: no-repeat;
      clip-path: var(--gh-hole-clip, none);
      filter: brightness(var(--gh-bg-dim, 0.52)) contrast(1.04) saturate(1.02) blur(var(--gh-bg-blur, 0px));
      transition: filter 0.25s ease;
    }
    #\${BG_LAYER_ID} {
      position: fixed;
      top: 0;
      left: 0;
      bottom: 0;
      width: var(--gh-bg-w, 100vw);
      z-index: -1;
      pointer-events: none;
      overflow: hidden;
      clip-path: var(--gh-hole-clip, none);
      contain: strict;
      transform: translateZ(0);
      backface-visibility: hidden;
    }
    /* Clean directional vignette + GPU-cheap brightness scrim (avoids full-4K per-frame CSS filter pass on video!) */
    #\${BG_LAYER_ID}::before {
      content: '';
      position: absolute;
      inset: 0;
      pointer-events: none;
      z-index: 2;
      background:
        linear-gradient(96deg, rgba(8, 11, 26, 0.56) 0%, rgba(14, 13, 30, 0.28) 45%, rgba(22, 14, 30, 0.04) 100%),
        rgba(6, 8, 20, calc(1 - var(--gh-bg-dim, 0.52)));
    }
    /* Optical atmospheric finish & subtle cinema grain over wallpaper only */
    #\${BG_LAYER_ID}::after {
      content: '';
      position: absolute;
      inset: 0;
      pointer-events: none;
      z-index: 1;
      background-image:
        var(--gh-grain-img),
        radial-gradient(ellipse 85% 90% at 74% 52%, transparent 38%, rgba(6, 8, 22, 0.34) 100%);
      background-size: var(--gh-grain-size), 100% 100%;
      background-repeat: repeat, no-repeat;
      opacity: 0.65;
    }
    #\${BG_LAYER_ID} .gh-bg-media-stage {
      position: absolute;
      inset: -32px;
      z-index: 0;
      pointer-events: none;
      background: linear-gradient(90deg, rgb(9, 10, 28) 0%, rgb(14, 17, 34) 58%, rgb(22, 25, 56) 100%);
      filter: none;
    }
    html[data-gh-bg-blur="1"] #\${BG_LAYER_ID} .gh-bg-media-stage {
      filter: blur(var(--gh-bg-blur, 0px));
    }
    #\${BG_VIDEO_ID},
    #gemini-hakimi-bg-img {
      position: absolute;
      left: 0;
      right: 0;
      bottom: 0;
      top: calc(32px + var(--gh-bg-ear-safe, 0px));
      width: 100%;
      height: calc(100% - 32px - var(--gh-bg-ear-safe, 0px));
      object-fit: cover;
      object-position: var(--gh-bg-obj-pos, var(--gh-bg-pos, right center));
      background-image: url('\${BG_URL}');
      background-position: var(--gh-bg-obj-pos, var(--gh-bg-pos, right center));
      background-size: cover;
      background-repeat: no-repeat;
      -webkit-mask-image: none;
      mask-image: none;
      display: block;
    }

    /* Non-blocking Easter Egg Starlight Resonance Veil */
    #\${FX_VEIL_ID} {
      position: fixed;
      inset: 0;
      pointer-events: none;
      z-index: 99998;
      opacity: 0;
      transition: opacity 0.35s ease;
    }
    #\${FX_VEIL_ID}.fx-zerog {
      background:
        radial-gradient(ellipse 80% 14% at 50% 0%, rgba(132, 198, 255, 0.30), transparent 72%),
        radial-gradient(ellipse 80% 14% at 50% 100%, rgba(246, 168, 226, 0.26), transparent 72%);
      box-shadow: inset 0 0 0 1.5px rgba(168, 212, 255, 0.42), inset 0 0 46px rgba(138, 178, 255, 0.20);
      animation: ghVeilZeroG 3.4s cubic-bezier(0.22, 1, 0.36, 1) forwards;
    }
    #\${FX_VEIL_ID}.fx-konami {
      background:
        linear-gradient(90deg, rgba(116, 190, 255, 0.24), rgba(196, 152, 255, 0.22) 34%, rgba(255, 220, 146, 0.22) 66%, rgba(255, 154, 222, 0.26));
      -webkit-mask-image: radial-gradient(ellipse 76% 74% at 50% 50%, transparent 52%, #000 100%);
      mask-image: radial-gradient(ellipse 76% 74% at 50% 50%, transparent 52%, #000 100%);
      box-shadow: inset 0 0 0 2px rgba(244, 224, 178, 0.45), inset 0 0 64px rgba(188, 162, 255, 0.28);
      animation: ghVeilAurora 4.2s ease-in-out forwards;
    }
    #\${FX_VEIL_ID}.fx-twinstar {
      background:
        radial-gradient(ellipse 52% 65% at 0% 50%, rgba(248, 138, 206, 0.26), transparent 70%),
        radial-gradient(ellipse 52% 65% at 100% 50%, rgba(255, 214, 134, 0.26), transparent 70%),
        linear-gradient(90deg, rgba(248, 152, 214, 0.42), rgba(176, 206, 255, 0.22) 50%, rgba(255, 218, 142, 0.42));
      background-size: 100% 100%, 100% 100%, 100% 2px;
      background-repeat: no-repeat;
      background-position: 0 0, 0 0, top center;
      animation: ghVeilZeroG 3.8s cubic-bezier(0.22, 1, 0.36, 1) forwards;
    }
    #\${FX_VEIL_ID}.fx-midnight {
      background:
        radial-gradient(ellipse 70% 22% at 50% 0%, rgba(164, 198, 255, 0.24), transparent 74%),
        radial-gradient(ellipse 90% 45% at 50% 100%, rgba(44, 34, 88, 0.28), transparent 74%);
      box-shadow: inset 0 1px 0 rgba(214, 232, 255, 0.40);
      animation: ghVeilZeroG 3.6s ease-in-out forwards;
    }
    #\${FX_VEIL_ID}.fx-matrix {
      background:
        radial-gradient(ellipse 80% 18% at 50% 0%, rgba(52, 211, 153, 0.28), transparent 72%),
        radial-gradient(ellipse 80% 18% at 50% 100%, rgba(16, 185, 129, 0.22), transparent 72%);
      box-shadow: inset 0 0 0 1.5px rgba(110, 231, 183, 0.45), inset 0 0 48px rgba(16, 185, 129, 0.20);
      animation: ghVeilZeroG 3.8s ease-in-out forwards;
    }
    #\${FX_VEIL_ID}.fx-gold {
      background:
        radial-gradient(ellipse 85% 24% at 50% 0%, rgba(253, 224, 130, 0.30), transparent 72%),
        radial-gradient(ellipse 85% 24% at 50% 100%, rgba(248, 170, 220, 0.26), transparent 72%);
      box-shadow: inset 0 0 0 2px rgba(253, 230, 158, 0.54), inset 0 0 60px rgba(251, 191, 36, 0.22);
      animation: ghVeilAurora 4.4s ease-in-out forwards;
    }
    #\${FX_VEIL_ID}.fx-sunset {
      background:
        radial-gradient(ellipse 85% 26% at 50% 0%, rgba(251, 146, 60, 0.24), transparent 72%),
        radial-gradient(ellipse 85% 26% at 50% 100%, rgba(244, 114, 182, 0.26), transparent 72%);
      box-shadow: inset 0 0 0 1.5px rgba(253, 186, 116, 0.42), inset 0 0 48px rgba(244, 114, 182, 0.18);
      animation: ghVeilZeroG 3.8s ease-in-out forwards;
    }
    #\${FX_VEIL_ID}.fx-alert {
      background:
        radial-gradient(ellipse 85% 18% at 50% 0%, rgba(251, 113, 133, 0.26), transparent 72%),
        radial-gradient(ellipse 85% 18% at 50% 100%, rgba(251, 113, 133, 0.22), transparent 72%);
      box-shadow: inset 0 0 0 1.5px rgba(253, 164, 175, 0.50);
      animation: ghVeilZeroG 2.4s ease-out forwards;
    }
    #\${FX_VEIL_ID}.fx-deepsea {
      background:
        radial-gradient(ellipse 85% 22% at 50% 0%, rgba(56, 189, 248, 0.30), transparent 74%),
        radial-gradient(ellipse 90% 26% at 50% 100%, rgba(37, 99, 235, 0.28), transparent 74%);
      box-shadow: inset 0 0 0 1.5px rgba(125, 211, 252, 0.52), inset 0 0 54px rgba(14, 165, 233, 0.24);
      animation: ghVeilZeroG 4.0s ease-in-out forwards;
    }
    #\${FX_VEIL_ID}.fx-ojou {
      background:
        radial-gradient(ellipse 85% 22% at 50% 0%, rgba(253, 224, 138, 0.28), transparent 74%),
        radial-gradient(ellipse 85% 26% at 50% 100%, rgba(192, 132, 252, 0.28), transparent 74%);
      box-shadow: inset 0 0 0 1.8px rgba(250, 216, 152, 0.52), inset 0 0 56px rgba(192, 132, 252, 0.24);
      animation: ghVeilAurora 4.2s ease-in-out forwards;
    }

    /* Keep ALL structural containers transparent even when browser split pane or Windows light theme is open */
    body, body.theme-dark, body.theme-light,
    #root, #root > div, #root > div > div,
    html body .agy-shell,
    html body .agy-inset-shell,
    html body.dark .agy-shell,
    html body.dark .agy-inset-shell,
    html body.theme-dark .agy-shell,
    html body.theme-dark .agy-inset-shell,
    html body.theme-light .agy-shell,
    html body.theme-light .agy-inset-shell,
    html body[data-agy-theme] .agy-shell,
    html body[data-agy-theme] .agy-inset-shell,
    html body [data-testid="pane-titlebar-toolbar"],
    html body [class*="bg-[var(--shell-canvas)]"],
    .agy-inset-shell,
    #root .agy-sheet:not([role="dialog"]):not([role="alertdialog"]),
    #root .bg-background:not([role="dialog"]):not([role="alertdialog"]):not([role="menu"]):not([role="listbox"]):not(.agy-dialog):not(.aux-drawer-popup):not([data-modal-shell]):not([data-hover-card-popup]),
    [data-main-content-body], [class*="group/pane"],
    body .browser-hole-opaque,
    body[data-has-browser-hole="true"] .browser-hole-opaque,
    body[data-has-browser-hole="true"] .browser-hole-opaque:not([data-has-browser-hole="true"]),
    [data-browser-hole]:not([data-browser-hole="false"]) {
      --shell-canvas: transparent !important;
      background: transparent !important;
      background-color: transparent !important;
    }

    /* Keep #root (and its inner div.dark / theme wrappers) strictly transparent & scope wallpaper-glass CSS variables inside #root ONLY
       so native Electron browserWcv holes and composer scroll-fade masks remain 100% see-through while third-party plugins & portals stay solid */
    #root,
    #root > .dark,
    #root > .light,
    #root .dark:not(.agy-dialog):not(.aux-drawer-popup):not([role="dialog"]):not([role="alertdialog"]):not([data-modal-shell]),
    #root .theme-dark,
    #root .theme-light,
    #root [data-agy-theme] {
      --background: transparent !important;
      --color-background: transparent !important;
      --shell: transparent !important;
      --shell-canvas: transparent !important;
      --card: rgba(18, 22, 44, 0.46) !important;
      --input: rgba(18, 22, 44, 0.48) !important;
      --vscode-editor-background: transparent !important;
      --vscode-sideBar-background: rgba(14, 19, 40, 0.54) !important;
      background: transparent !important;
      background-color: transparent !important;
    }
    #root [style*="linear-gradient"][style*="--background"] {
      background: transparent !important;
      background-image: none !important;
    }

    /* Isolate third-party plugin Shadow Hosts & satellite capsules (even when docked inside #root titlebar/composer!)
       so their canvases, tables, popovers & cards ALWAYS render with solid high-contrast surfaces */
    html body > :not(#root):not(#gemini-hakimi-bg-layer):not(#gemini-hakimi-fx-veil):not(#gemini-hakimi-splash),
    html body > :not(#root):not(#gemini-hakimi-bg-layer):not(#gemini-hakimi-fx-veil):not(#gemini-hakimi-splash) .dark,
    html :is(#ag-usage-monitor-portal, #ag-usage-monitor-capsule, .wm-portal-host, .wm-capsule-host, .wm-zone-satellite, [data-ag-overlay-host="1"]) {
      --background: #12162e !important;
      --color-background: #12162e !important;
      --shell: #10142a !important;
      --shell-canvas: #10142a !important;
      --card: #1a1f3d !important;
      --popover: rgba(18, 21, 46, 0.96) !important;
      --input: rgba(22, 26, 52, 0.80) !important;
      --vscode-editor-background: #12162e !important;
      --vscode-sideBar-background: #141834 !important;
      --vscode-panel-background: #12162e !important;
      --vscode-editorWidget-background: #1a1f3d !important;
    }

    /* Sidebar outer chassis: Frosted Crystal Micro-Grain + Live Specular Sheen + Deep Edge Bevel (language-agnostic + multilingual aria-label) */
    html :is([role="navigation"].bg-sidebar, [role="navigation"][aria-label="Sidebar"], [role="navigation"][aria-label="侧边栏"], [role="navigation"][aria-label="側邊欄"], [role="navigation"][aria-label="サイドバー"], [role="navigation"][aria-label="사이드바"]) {
      position: relative !important;
      background-color: transparent !important;
      background-image:
        radial-gradient(280px circle at var(--gh-mx, -999px) var(--gh-my, -999px), var(--gh-spec-core), var(--gh-spec-mid) 44%, transparent 72%),
        var(--gh-grain-img),
        linear-gradient(180deg, var(--gh-top-sheen) 0%, transparent 14%),
        radial-gradient(ellipse 90% 28% at 0% 0%, rgba(114, 168, 255, 0.22), transparent 70%),
        radial-gradient(ellipse 90% 30% at 100% 100%, rgba(246, 152, 214, 0.20), transparent 72%),
        linear-gradient(180deg, var(--gh-sidebar-a) 0%, var(--gh-sidebar-b) 52%, var(--gh-sidebar-c) 100%) !important;
      background-size: 100% 100%, var(--gh-grain-size), 100% 100%, 100% 100%, 100% 100%, 100% 100% !important;
      background-repeat: no-repeat, repeat, no-repeat, no-repeat, no-repeat, no-repeat !important;
      background-position: 0 0, 0 0, 0 0, 0 0, 0 0, 0 0 !important;
      border-right: 1px solid var(--gh-bevel-border) !important;
      box-shadow:
        8px 0 32px rgba(4, 6, 22, 0.34),
        inset -1px 0 0 rgba(244, 178, 224, 0.12),
        inset -2px 0 0 rgba(8, 10, 28, 0.28),
        inset 0 1px 0 rgba(232, 240, 255, 0.16) !important;
      -webkit-backdrop-filter: blur(var(--gh-blur-panel)) saturate(var(--gh-sat-panel));
      backdrop-filter: blur(var(--gh-blur-panel)) saturate(var(--gh-sat-panel));
      transition: border-color 0.25s ease, box-shadow 0.25s ease;
      contain: layout style;
    }
    /* Right Side Panel (new tab / inspector / plugins / review) — crisp translucent glass backing that stays transparent over native browser holes */
    html .agy-inset-shell [data-side-panel-body]:not([data-has-browser-hole="true"]):not(:has([data-browser-hole]:not([data-browser-hole="false"]))) {
      background-color: rgba(10, 14, 34, 0.78) !important;
      background-image: linear-gradient(180deg, rgba(16, 22, 50, 0.76) 0%, rgba(12, 16, 38, 0.84) 100%) !important;
    }
    html .agy-inset-shell [data-side-panel-strip] {
      background-color: rgba(10, 14, 34, 0.72) !important;
    }
    /* Disable heavy nested backdrop-filter layers while actively dragging a split sash to eliminate GPU stall & stutter */
    html[data-gh-dragging="1"] :is([role="navigation"].bg-sidebar, [role="navigation"][aria-label="Sidebar"], [role="navigation"][aria-label="侧边栏"], .surface-composer-card, .animate-overview-panel, [data-main-content-header]) {
      -webkit-backdrop-filter: none !important;
      backdrop-filter: none !important;
    }
    #gemini-hakimi-sidebar-art {
      position: absolute;
      left: 0;
      right: 0;
      top: 500px;
      height: 428px;
      pointer-events: none !important;
      overflow: hidden;
      z-index: 0;
      opacity: 1;
      transition: opacity 0.28s ease;
    }
    #gemini-hakimi-sidebar-art canvas {
      display: block;
      width: 100%;
      height: 100%;
      pointer-events: none !important;
    }
    html :is([role="navigation"].bg-sidebar, [role="navigation"][aria-label="Sidebar"], [role="navigation"][aria-label="侧边栏"], [role="navigation"][aria-label="側邊欄"], [role="navigation"][aria-label="サイドバー"], [role="navigation"][aria-label="사이드바"]) > *:not(#gemini-hakimi-sidebar-art) {
      position: relative;
      z-index: 1;
    }
    /* Keep nested sticky section headers (Running / Idle) clean without inheriting the outer plate
       Note: avoid nested backdrop-filter inside the already-blurred sidebar — nested blurs over a 4K video cause severe GPU stall & flicker on resize */
    html :is([role="navigation"].bg-sidebar, [role="navigation"][aria-label="Sidebar"], [role="navigation"][aria-label="侧边栏"], [role="navigation"][aria-label="側邊欄"], [role="navigation"][aria-label="サイドバー"], [role="navigation"][aria-label="사이드바"]) .bg-sidebar {
      background-color: rgba(14, 20, 48, 0.82) !important;
      background-image: linear-gradient(180deg, rgba(226, 236, 255, 0.05), transparent) !important;
      border-right: none !important;
      box-shadow: inset 0 -1px 0 rgba(206, 218, 255, 0.12) !important;
      -webkit-backdrop-filter: none !important;
      backdrop-filter: none !important;
    }
    /* Active / selected sidebar items get crisp etched crystal pill depth */
    html :is([role="navigation"].bg-sidebar, [role="navigation"][aria-label="Sidebar"], [role="navigation"][aria-label="侧边栏"], [role="navigation"][aria-label="側邊欄"], [role="navigation"][aria-label="サイドバー"], [role="navigation"][aria-label="사이드바"]) [aria-current="page"],
    html :is([role="navigation"].bg-sidebar, [role="navigation"][aria-label="Sidebar"], [role="navigation"][aria-label="侧边栏"], [role="navigation"][aria-label="側邊欄"], [role="navigation"][aria-label="サイドバー"], [role="navigation"][aria-label="사이드바"]) [data-active="true"],
    html :is([role="navigation"].bg-sidebar, [role="navigation"][aria-label="Sidebar"], [role="navigation"][aria-label="侧边栏"], [role="navigation"][aria-label="側邊欄"], [role="navigation"][aria-label="サイドバー"], [role="navigation"][aria-label="사이드바"]) .agy-sidebar-row[data-selected="true"],
    html :is([role="navigation"].bg-sidebar, [role="navigation"][aria-label="Sidebar"], [role="navigation"][aria-label="侧边栏"], [role="navigation"][aria-label="側邊欄"], [role="navigation"][aria-label="サイドバー"], [role="navigation"][aria-label="사이드바"]) .bg-sidebar-accent {
      background-image: linear-gradient(135deg, rgba(132, 176, 255, 0.20) 0%, rgba(190, 158, 255, 0.15) 55%, rgba(246, 162, 218, 0.18) 100%) !important;
      box-shadow:
        inset 2px 0 0 rgba(164, 206, 255, 0.85),
        inset 0 1px 0 rgba(232, 240, 255, 0.18),
        0 4px 14px rgba(6, 8, 26, 0.28) !important;
    }
    /* Sidebar Command/Ctrl shortcut hints & hover actions: remove dark smear box and harmonize jewel keycaps */
    html body :is(.agy-sidebar-row, [data-testid="conversation-row-history"]) .agy-row-shortcut-badge,
    html body [data-testid="sidebar-row-shortcut-badge"],
    html body :is(.agy-sidebar-row, [data-testid="conversation-row-history"]) .agy-row-actions {
      background: transparent !important;
      background-image: none !important;
      padding-left: 0.75rem !important;
    }
    html body :is(.agy-sidebar-row, [data-testid="conversation-row-history"]) .agy-row-shortcut-badge::before,
    html body [data-testid="sidebar-row-shortcut-badge"]::before,
    html body :is(.agy-sidebar-row, [data-testid="conversation-row-history"]) .agy-row-actions::before {
      display: none !important;
      content: none !important;
      background: none !important;
    }
    html body [data-sidebar-modifier-held="true"] .agy-sidebar-row:has(.agy-row-shortcut-badge) > div.grow,
    html body :is(.agy-sidebar-row, [data-testid="conversation-row-history"]):has(.agy-row-actions):is(:hover, :focus-within) > div.grow {
      -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 56px), transparent calc(100% - 24px));
      mask-image: linear-gradient(to right, #000 calc(100% - 56px), transparent calc(100% - 24px));
    }
    html body .agy-shortcut-keycap,
    html body .agy-row-shortcut-badge .agy-shortcut-keycap,
    html body .agy-sidebar-shortcut-hint.agy-shortcut-keycap {
      height: calc(1.22rem * var(--app-font-scale, 1)) !important;
      padding-inline: 0.44rem !important;
      margin-inline-end: 0 !important;
      border-radius: 9999px !important;
      background-color: transparent !important;
      background-image: linear-gradient(135deg, rgba(124, 168, 255, 0.24) 0%, rgba(176, 152, 255, 0.20) 54%, rgba(242, 158, 218, 0.22) 100%) !important;
      border: 1px solid rgba(198, 216, 255, 0.36) !important;
      color: #f2f4ff !important;
      text-shadow: 0 1px 2px rgba(8, 12, 34, 0.56) !important;
      box-shadow:
        0 2px 8px rgba(4, 8, 28, 0.28),
        inset 0 1px 0 rgba(238, 244, 255, 0.28) !important;
      -webkit-backdrop-filter: none !important;
      backdrop-filter: none !important;
    }
    html body [data-selected="true"] .agy-shortcut-keycap,
    html body .agy-sidebar-row:hover .agy-shortcut-keycap,
    html body [class*="sidebar-button"]:hover .agy-sidebar-shortcut-hint.agy-shortcut-keycap {
      background-image: linear-gradient(135deg, rgba(138, 190, 255, 0.36) 0%, rgba(196, 164, 255, 0.30) 52%, rgba(248, 172, 224, 0.34) 100%) !important;
      border-color: rgba(220, 234, 255, 0.56) !important;
      color: #ffffff !important;
      box-shadow:
        0 2px 10px rgba(8, 12, 36, 0.36),
        0 0 10px rgba(154, 188, 255, 0.26),
        inset 0 1px 0 rgba(246, 250, 255, 0.38) !important;
    }
    html body .agy-status-overflow {
      background: linear-gradient(135deg, rgba(124, 168, 255, 0.22), rgba(242, 158, 218, 0.20)) !important;
      border: 1px solid rgba(198, 216, 255, 0.28) !important;
      color: rgba(238, 242, 255, 0.88) !important;
      box-shadow: inset 0 1px 0 rgba(238, 244, 255, 0.18) !important;
    }

    /* User Chat Bubbles: Crystal Micro-Grain + Cursor Specular + Jewel Glass + Multi-tier Elevation
       Note: Antigravity's chat scroller applies mask-image + isolation (Backdrop Root), so backdrop-filter
       on .agy-user-bubble cannot blur the wallpaper behind the scroller and on Windows D3D11/Skia triggers
       partial-swap tile seams & left/right half flicker against .agy-user-bubble-frame's gradient fill. */
    html .agy-user-bubble-frame {
      background: linear-gradient(132deg, var(--gh-rim-cool) 0%, rgba(208, 174, 255, 0.44) 48%, var(--gh-rim-warm) 100%) !important;
      box-shadow:
        0 2px 6px rgba(4, 6, 20, 0.46),
        0 14px 36px rgba(8, 10, 32, 0.48),
        0 0 18px rgba(154, 186, 255, 0.10) !important;
      isolation: isolate;
      transform: translateZ(0);
      backface-visibility: hidden;
    }
    html .agy-user-bubble {
      background-color: transparent !important;
      background-image:
        radial-gradient(240px circle at var(--gh-mx, -999px) var(--gh-my, -999px), var(--gh-spec-core), var(--gh-spec-mid) 44%, transparent 72%),
        var(--gh-grain-img),
        linear-gradient(90deg, transparent 8%, rgba(226, 238, 255, 0.44) 34%, rgba(255, 232, 184, 0.42) 50%, rgba(248, 180, 228, 0.38) 68%, transparent 92%),
        linear-gradient(180deg, var(--gh-top-sheen) 0%, transparent 32%),
        url("${BUBBLE_PLATE_URL}"),
        radial-gradient(ellipse 75% 80% at 8% 0%, rgba(124, 176, 255, 0.28), transparent 72%),
        radial-gradient(ellipse 70% 80% at 96% 100%, rgba(248, 158, 218, 0.26), transparent 72%),
        linear-gradient(135deg, var(--gh-bubble-a) 0%, var(--gh-bubble-b) 54%, var(--gh-bubble-c) 100%) !important;
      background-size: 100% 100%, var(--gh-grain-size), 100% 1px, 100% 100%, 200px 80px, 100% 100%, 100% 100%, 100% 100% !important;
      background-repeat: no-repeat, repeat, no-repeat, no-repeat, no-repeat, no-repeat, no-repeat, no-repeat !important;
      background-position: 0 0, 0 0, top center, 0 0, right center, 0 0, 0 0, 0 0 !important;
      box-shadow:
        inset 0 -1px 0 rgba(248, 176, 224, 0.22),
        inset 0 0 0 1px var(--gh-bevel-inner-light),
        inset 0 -10px 18px rgba(8, 10, 28, 0.24) !important;
      -webkit-backdrop-filter: none !important;
      backdrop-filter: none !important;
      contain: paint;
      backface-visibility: hidden;
    }

    /* Composer: Flagship Crystal Deck + Micro-Grain + Cursor Specular + Double-Bezel Chamfer + Breathing Focus Prism */
    html .surface-composer {
      background: linear-gradient(128deg, var(--gh-rim-cool) 0%, var(--gh-rim-gold) 32%, rgba(202, 166, 255, 0.42) 62%, var(--gh-rim-warm) 100%) !important;
      box-shadow:
        0 4px 12px rgba(4, 6, 20, 0.52),
        0 24px 56px rgba(6, 8, 28, 0.58),
        0 0 0 1px rgba(14, 18, 42, 0.46) !important;
      transition: box-shadow 0.24s ease, background 0.24s ease;
    }
    html .surface-composer:focus-within {
      background: linear-gradient(128deg, rgba(168, 210, 255, 0.80) 0%, rgba(248, 226, 178, 0.56) 32%, rgba(216, 178, 255, 0.58) 62%, rgba(254, 176, 228, 0.78) 100%) !important;
      animation: ghComposerBreathe 7s ease-in-out infinite;
    }
    html .surface-composer-card {
      --gh-composer-plate-layer: url("${COMPOSER_PLATE_URL}");
      background-color: transparent !important;
      background-image:
        radial-gradient(290px circle at var(--gh-mx, -999px) var(--gh-my, -999px), var(--gh-spec-core), var(--gh-spec-mid) 44%, transparent 72%),
        var(--gh-grain-img),
        linear-gradient(90deg, transparent 8%, rgba(186, 220, 255, 0.50) 34%, rgba(248, 228, 180, 0.52) 50%, rgba(250, 178, 226, 0.46) 66%, transparent 92%),
        linear-gradient(180deg, var(--gh-top-sheen) 0%, transparent 28%),
        var(--gh-composer-plate-layer),
        radial-gradient(ellipse 48% 95% at 6% 0%, rgba(122, 174, 255, 0.22), transparent 72%),
        radial-gradient(ellipse 48% 95% at 94% 100%, rgba(246, 156, 216, 0.20), transparent 72%),
        linear-gradient(135deg, var(--gh-glass-a) 0%, var(--gh-glass-b) 54%, var(--gh-glass-c) 100%) !important;
      background-size: 100% 100%, var(--gh-grain-size), 100% 1px, 100% 100%, 320px 86px, 100% 100%, 100% 100%, 100% 100% !important;
      background-repeat: no-repeat, repeat, no-repeat, no-repeat, no-repeat, no-repeat, no-repeat, no-repeat !important;
      background-position: 0 0, 0 0, top center, 0 0, right center, 0 0, 0 0, 0 0 !important;
      box-shadow:
        inset 0 -14px 24px rgba(6, 8, 26, 0.34),
        inset 0 -1px 0 rgba(248, 176, 224, 0.16),
        inset 0 0 0 3px var(--gh-bevel-inner-dark),
        inset 0 0 0 4px var(--gh-bevel-inner-light) !important;
      -webkit-backdrop-filter: blur(var(--gh-blur-panel)) saturate(var(--gh-sat-panel));
      backdrop-filter: blur(var(--gh-blur-panel)) saturate(var(--gh-sat-panel));
    }
    /* Let Antigravity's native typing-reactive frost/snow crystals shine cleanly without right-corner plate collision */
    html .surface-composer-card:has([data-testid="holiday-frost-overlay"]) {
      --gh-composer-plate-layer: linear-gradient(transparent, transparent);
    }
    html [data-testid="holiday-frost-overlay"] canvas {
      filter: brightness(1.26) contrast(1.10) drop-shadow(0 0 5px rgba(196, 232, 255, 0.50));
    }

    /* Right Overview Card: Frosted Crystal Micro-Grain + Cursor Specular + Concentric Double-Bezel */
    html .animate-overview-panel {
      background-color: transparent !important;
      background-image:
        radial-gradient(280px circle at var(--gh-mx, -999px) var(--gh-my, -999px), var(--gh-spec-core), var(--gh-spec-mid) 44%, transparent 72%),
        var(--gh-grain-img),
        linear-gradient(90deg, transparent 10%, rgba(182, 218, 255, 0.44) 36%, rgba(248, 226, 178, 0.46) 50%, rgba(250, 176, 226, 0.42) 66%, transparent 90%),
        linear-gradient(180deg, var(--gh-top-sheen) 0%, transparent 20%),
        url("${CARD_PLATE_URL}"),
        radial-gradient(ellipse 72% 55% at 6% 0%, rgba(122, 174, 255, 0.22), transparent 70%),
        radial-gradient(ellipse 70% 55% at 94% 100%, rgba(246, 156, 216, 0.20), transparent 70%),
        linear-gradient(148deg, var(--gh-glass-a) 0%, var(--gh-glass-b) 54%, var(--gh-glass-c) 100%) !important;
      background-size: 100% 100%, var(--gh-grain-size), 100% 1px, 100% 100%, 320px 220px, 100% 100%, 100% 100%, 100% 100% !important;
      background-repeat: no-repeat, repeat, no-repeat, no-repeat, no-repeat, no-repeat, no-repeat, no-repeat !important;
      background-position: 0 0, 0 0, top center, 0 0, right center, 0 0, 0 0, 0 0 !important;
      border: 1px solid var(--gh-bevel-border) !important;
      box-shadow:
        0 4px 12px rgba(4, 6, 20, 0.46),
        0 24px 58px rgba(8, 10, 32, 0.54),
        inset 0 0 0 4px var(--gh-bevel-inner-dark),
        inset 0 0 0 5px var(--gh-bevel-inner-light),
        inset 0 -1px 0 rgba(248, 172, 222, 0.20) !important;
      -webkit-backdrop-filter: blur(var(--gh-blur-panel)) saturate(var(--gh-sat-panel));
      backdrop-filter: blur(var(--gh-blur-panel)) saturate(var(--gh-sat-panel));
    }

    /* Modal / Drawer Frosted Cosmic Scrim Backdrops */
    html [data-modal-shell][data-testid="modal-backdrop"],
    html .aux-drawer-backdrop,
    html [data-slot="dialog-overlay"] {
      background-color: var(--gh-backdrop-bg, rgba(7, 9, 24, 0.60)) !important;
      -webkit-backdrop-filter: blur(18px) saturate(135%) !important;
      backdrop-filter: blur(18px) saturate(135%) !important;
    }

    /* Modals, Plugin Detail Dialogs, Slide-Over Sheets & Settings Dialog: High-Readability Frosted Glass */
    html .agy-dialog,
    html .bg-background.rounded-2xl.shadow-2xl,
    html [data-modal-shell][role="dialog"],
    html [data-modal-shell][role="alertdialog"],
    html [role="dialog"]:not([data-hover-card-popup]):not(.compact-tooltip),
    html [role="alertdialog"],
    html .aux-drawer-popup,
    html [data-testid="webview-prompt-card"],
    html [data-testid="webview-device-chooser-bubble"] {
      --background: var(--gh-modal-solid, rgba(18, 21, 46, 0.95)) !important;
      --color-background: var(--gh-modal-solid, rgba(18, 21, 46, 0.95)) !important;
      --card: var(--gh-modal-card, rgba(30, 34, 68, 0.80)) !important;
      background-color: var(--gh-modal-solid, rgba(18, 21, 46, 0.95)) !important;
      background-image:
        var(--gh-grain-img),
        linear-gradient(90deg, transparent 10%, rgba(184, 218, 255, 0.42) 36%, rgba(248, 226, 180, 0.44) 50%, rgba(250, 178, 226, 0.40) 66%, transparent 90%),
        linear-gradient(180deg, rgba(232, 240, 255, 0.085) 0%, transparent 18%),
        radial-gradient(ellipse 60% 42% at 8% 0%, rgba(122, 174, 255, 0.14), transparent 72%),
        radial-gradient(ellipse 60% 42% at 92% 100%, rgba(246, 156, 216, 0.11), transparent 72%),
        linear-gradient(152deg, var(--gh-modal-a, rgba(15, 22, 50, 0.94)) 0%, var(--gh-modal-b, rgba(24, 20, 48, 0.93)) 54%, var(--gh-modal-c, rgba(38, 20, 50, 0.92)) 100%) !important;
      background-size: var(--gh-grain-size), 100% 1px, 100% 100%, 100% 100%, 100% 100%, 100% 100% !important;
      background-repeat: repeat, no-repeat, no-repeat, no-repeat, no-repeat, no-repeat !important;
      background-position: 0 0, top center, 0 0, 0 0, 0 0, 0 0 !important;
      border: 1px solid rgba(214, 224, 255, 0.28) !important;
      -webkit-backdrop-filter: blur(42px) saturate(170%) !important;
      backdrop-filter: blur(42px) saturate(170%) !important;
      box-shadow:
        0 12px 32px rgba(4, 6, 20, 0.68),
        0 34px 82px rgba(5, 7, 26, 0.76),
        inset 0 1px 0 rgba(238, 244, 255, 0.24),
        inset 0 -1px 0 rgba(248, 174, 224, 0.14) !important;
    }

    /* Generic cards (diff cards / step cards / tool output): Satin Etched Crystal + Cursor Specular */
    html .bg-card:not(:is(.agy-user-bubble, .surface-composer-card, .animate-overview-panel, .agy-dialog, [role="dialog"], [role="alertdialog"], [data-modal-shell], .agy-overlay, [data-hover-card-popup], [data-select-popup], .compact-tooltip)) {
      background-color: transparent !important;
      background-image:
        radial-gradient(240px circle at var(--gh-mx, -999px) var(--gh-my, -999px), var(--gh-spec-core), var(--gh-spec-mid) 44%, transparent 72%),
        var(--gh-grain-img),
        linear-gradient(180deg, rgba(226, 238, 255, 0.065) 0%, transparent 28%),
        linear-gradient(135deg, rgba(16, 24, 52, 0.58) 0%, rgba(26, 21, 50, 0.54) 56%, rgba(42, 21, 50, 0.52) 100%) !important;
      background-size: 100% 100%, var(--gh-grain-size), 100% 100%, 100% 100% !important;
      background-repeat: no-repeat, repeat, no-repeat, no-repeat !important;
      border-color: rgba(206, 216, 255, 0.22) !important;
      box-shadow:
        0 2px 6px rgba(4, 6, 20, 0.34),
        0 10px 24px rgba(6, 8, 26, 0.30),
        inset 0 1px 0 rgba(236, 244, 255, 0.18),
        inset 0 -1px 0 rgba(246, 172, 222, 0.10) !important;
      -webkit-backdrop-filter: blur(var(--gh-blur-card)) saturate(var(--gh-sat-card));
      backdrop-filter: blur(var(--gh-blur-card)) saturate(var(--gh-sat-card));
      transition: border-color 0.18s ease, box-shadow 0.18s ease;
    }
    html .bg-card:not(:is(.agy-user-bubble, .surface-composer-card, .animate-overview-panel, .agy-dialog, [role="dialog"], [role="alertdialog"], [data-modal-shell], .agy-overlay, [data-hover-card-popup], [data-select-popup], .compact-tooltip)):hover {
      border-color: rgba(214, 226, 255, 0.30) !important;
      box-shadow:
        0 4px 10px rgba(4, 6, 20, 0.40),
        0 14px 30px rgba(6, 8, 28, 0.36),
        inset 0 1px 0 rgba(242, 248, 255, 0.24),
        inset 0 -1px 0 rgba(248, 176, 224, 0.16) !important;
    }

    /* Crisp elevated frosted inner surfaces & sticky headers inside modals/dialogs (placed AFTER generic .bg-card so inner cards stay cleanly frosted!) */
    html body :is(.agy-dialog, [role="dialog"]:not([data-hover-card-popup]), [role="alertdialog"], .aux-drawer-popup) .bg-background {
      background-color: var(--gh-modal-solid, rgba(18, 21, 46, 0.95)) !important;
      background-image: none !important;
    }
    html body :is(.agy-dialog, [role="dialog"]:not([data-hover-card-popup]), [role="alertdialog"], .aux-drawer-popup) .bg-card {
      background-color: var(--gh-modal-card, rgba(30, 34, 68, 0.80)) !important;
      background-image:
        linear-gradient(180deg, rgba(232, 240, 255, 0.055) 0%, transparent 45%) !important;
      border-color: rgba(206, 218, 255, 0.22) !important;
      box-shadow: inset 0 1px 0 rgba(238, 244, 255, 0.14) !important;
      -webkit-backdrop-filter: none !important;
      backdrop-filter: none !important;
    }

    /* Popovers, Hover Cards, Tooltips, Dropdown Menus & Command Lists: Crisp Frosted Glass */
    html [role="menu"], html [role="listbox"], html .bg-popover,
    html .agy-overlay, html [data-hover-card-popup], html [data-select-popup],
    html [role="tooltip"].surface-glass, html .compact-tooltip,
    html [data-radix-popper-content-wrapper] [role="menu"] {
      background-color: var(--gh-modal-solid, rgba(18, 21, 46, 0.94)) !important;
      background-image:
        var(--gh-grain-img),
        linear-gradient(90deg, transparent 10%, rgba(182, 218, 255, 0.38) 38%, rgba(248, 226, 178, 0.40) 52%, rgba(248, 176, 224, 0.36) 72%, transparent 90%),
        radial-gradient(ellipse 70% 50% at 10% 0%, rgba(132, 178, 255, 0.14), transparent 72%),
        linear-gradient(148deg, var(--gh-modal-a, rgba(15, 22, 50, 0.94)) 0%, var(--gh-modal-b, rgba(24, 20, 48, 0.93)) 55%, var(--gh-modal-c, rgba(38, 20, 50, 0.92)) 100%) !important;
      background-size: var(--gh-grain-size), 100% 1px, 100% 100%, 100% 100% !important;
      background-repeat: repeat, no-repeat, no-repeat, no-repeat !important;
      background-position: 0 0, top center, 0 0, 0 0 !important;
      border: 1px solid rgba(214, 224, 255, 0.28) !important;
      -webkit-backdrop-filter: blur(36px) saturate(170%) !important;
      backdrop-filter: blur(36px) saturate(170%) !important;
      box-shadow:
        0 6px 16px rgba(4, 6, 20, 0.56),
        0 20px 48px rgba(6, 8, 24, 0.64),
        inset 0 1px 0 rgba(236, 242, 255, 0.22),
        inset 0 -1px 0 rgba(246, 168, 218, 0.14) !important;
    }

    html [class~="hover:bg-muted"]:hover,
    html [class~="hover:bg-sidebar-muted"]:hover,
    html [class~="hover:bg-secondary"]:hover,
    html [class~="hover:bg-sidebar-secondary"]:hover,
    html [class~="hover:bg-accent"]:hover,
    html [class~="hover:bg-sidebar-accent"]:hover {
      background: linear-gradient(135deg, rgba(132, 174, 255, 0.19), rgba(244, 164, 218, 0.16)) !important;
      box-shadow: inset 0 1px 0 rgba(236, 244, 255, 0.14);
    }

    html .text-foreground {
      text-shadow: 0 1px 2px rgba(6, 8, 22, 0.46);
    }
    html .text-muted-foreground, html [class*="placeholder"] {
      text-shadow: 0 1px 2px rgba(6, 8, 22, 0.54);
    }
    /* Crisp zero-blur optical backing for chat prose & user bubbles over raw 4K dark wallpapers */
    html :is(.md-divider-spacing, .agy-user-bubble, .markdown-alert) {
      text-shadow:
        0 1px 2px rgba(4, 6, 20, 0.78),
        0 0 3px rgba(5, 8, 22, 0.50);
    }

    /* Unified full-height frosted header bar (0..46px on Windows where [data-main-content-header] has padding-top:4px, 0..40px on macOS).
       Uses inset bottom rim instead of 1px border-bottom so inner 28px controls align at exact centerY=25.0px matching Sidebar & Window Controls! */
    html body [data-main-content-header],
    html [class*="titlebar"],
    html [class*="title-bar"],
    html [role="toolbar"]:first-of-type {
      --shell-canvas: transparent !important;
      background-color: transparent !important;
      background-image:
        linear-gradient(90deg, rgba(14, 20, 46, 0.40) 0%, rgba(24, 18, 46, 0.22) 60%, rgba(38, 20, 46, 0.12) 100%) !important;
      box-shadow:
        inset 0 1px 0 rgba(232, 240, 255, 0.16),
        inset 0 -1px 0 rgba(202, 212, 255, 0.20),
        inset 0 -2px 0 rgba(246, 168, 218, 0.08) !important;
      border-top: none !important;
      border-bottom: none !important;
      -webkit-backdrop-filter: blur(18px) saturate(150%);
      backdrop-filter: blur(18px) saturate(150%);
    }
    /* Keep nested @container/titlebar & inner toolbars inside [data-main-content-header] strictly transparent
       so Windows padding-top:4px never draws a stepped horizontal border at y=4px */
    html body [data-main-content-header] [class*="titlebar"],
    html body [data-main-content-header] [class*="title-bar"],
    html body [data-main-content-header] [role="toolbar"],
    html [class*="titlebar"] [class*="titlebar"],
    html [class*="titlebar"] [role="toolbar"],
    html [class*="title-bar"] [role="toolbar"] {
      background: transparent !important;
      background-color: transparent !important;
      background-image: none !important;
      box-shadow: none !important;
      border-top: none !important;
      border-bottom: none !important;
      -webkit-backdrop-filter: none !important;
      backdrop-filter: none !important;
    }

    /* Windows / Linux top-right window controls & header reserve (100% transparent so cosmic header flows seamlessly with zero offset box or double border) */
    html body [data-testid="window-controls-reserve"],
    html body [data-testid="legacy-window-controls-reserve"],
    html body .shrink-0.flex:has(> [data-testid="legacy-window-controls-reserve"]) > div:first-child,
    html body [data-testid="custom-window-controls"],
    html body [data-window-controls],
    html .monaco-workbench .part.titlebar .window-controls-container {
      --shell-canvas: transparent !important;
      background: transparent !important;
      background-color: transparent !important;
      background-image: none !important;
      box-shadow: none !important;
      border: none !important;
      -webkit-backdrop-filter: none !important;
      backdrop-filter: none !important;
      color: #eef2ff !important;
    }
    /* Keep outer hit-target buttons strictly transparent when an inner icon pill exists (eliminates double misaligned red close boxes on Windows!) */
    html body [data-testid="custom-window-controls"] button,
    html body [data-window-controls] button,
    html body [data-testid="window-control-minimize"],
    html body [data-testid="window-control-maximize"],
    html body [data-testid="window-control-close"] {
      color: rgba(238, 242, 255, 0.90) !important;
      background: transparent !important;
      background-color: transparent !important;
      background-image: none !important;
      box-shadow: none !important;
      border: none !important;
      outline: none !important;
    }
    html body [data-testid="custom-window-controls"] button > :not(svg),
    html body [data-window-controls] button > :not(svg),
    html body [data-testid="window-control-minimize"] > :not(svg),
    html body [data-testid="window-control-maximize"] > :not(svg),
    html body [data-testid="window-control-close"] > :not(svg) {
      background: transparent !important;
      background-color: transparent !important;
      background-image: none !important;
      border-radius: 7px !important;
      box-shadow: none !important;
      transition: background-color 0.14s ease, background-image 0.14s ease, color 0.14s ease, box-shadow 0.14s ease !important;
    }
    html body [data-testid="custom-window-controls"] button:not(:has(> :not(svg))),
    html body [data-window-controls] button:not(:has(> :not(svg))),
    html body [data-testid="window-control-minimize"]:not(:has(> :not(svg))),
    html body [data-testid="window-control-maximize"]:not(:has(> :not(svg))),
    html body [data-testid="window-control-close"]:not(:has(> :not(svg))) {
      border-radius: 7px !important;
      transition: background-color 0.14s ease, background-image 0.14s ease, color 0.14s ease, box-shadow 0.14s ease !important;
    }
    html body [data-testid="custom-window-controls"] button svg,
    html body [data-window-controls] button svg {
      color: currentColor !important;
      stroke: currentColor !important;
    }
    html body [data-testid="custom-window-controls"] button:hover,
    html body [data-window-controls] button:hover,
    html body [data-testid="window-control-minimize"]:hover,
    html body [data-testid="window-control-maximize"]:hover,
    html body [data-testid="window-control-close"]:hover {
      color: #ffffff !important;
    }
    html body [data-testid="custom-window-controls"] button:has(> :not(svg)):hover > :not(svg),
    html body [data-window-controls] button:has(> :not(svg)):hover > :not(svg),
    html body [data-testid="custom-window-controls"] button:not(:has(> :not(svg))):hover,
    html body [data-window-controls] button:not(:has(> :not(svg))):hover {
      background-color: transparent !important;
      background-image: linear-gradient(135deg, rgba(132, 174, 255, 0.24), rgba(244, 164, 218, 0.20)) !important;
      color: #ffffff !important;
      box-shadow: inset 0 1px 0 rgba(236, 244, 255, 0.22) !important;
    }
    html body [data-testid="custom-window-controls"] [data-testid="window-control-close"]:has(> :not(svg)):hover > :not(svg),
    html body [data-window-controls] [data-testid="window-control-close"]:has(> :not(svg)):hover > :not(svg),
    html body [data-testid="window-control-close"]:has(> :not(svg)):hover > :not(svg),
    html body [data-testid="custom-window-controls"] [data-testid="window-control-close"]:not(:has(> :not(svg))):hover,
    html body [data-window-controls] [data-testid="window-control-close"]:not(:has(> :not(svg))):hover,
    html body [data-testid="window-control-close"]:not(:has(> :not(svg))):hover {
      background-color: transparent !important;
      background-image: linear-gradient(135deg, rgba(225, 29, 72, 0.86), rgba(244, 63, 94, 0.78)) !important;
      color: #ffffff !important;
      box-shadow: inset 0 1px 0 rgba(255, 224, 232, 0.34), 0 0 10px rgba(244, 63, 94, 0.32) !important;
    }
    html .monaco-workbench .part.titlebar .window-controls-container .window-icon {
      color: rgba(238, 242, 255, 0.88) !important;
      background-color: transparent !important;
    }
    html .monaco-workbench .part.titlebar .window-controls-container .window-icon:hover {
      background-color: rgba(164, 184, 255, 0.22) !important;
      color: #ffffff !important;
    }
    html .monaco-workbench .part.titlebar .window-controls-container .window-close:hover {
      background-color: rgba(232, 17, 35, 0.82) !important;
      color: #ffffff !important;
    }

    /* Recessed Obsidian Glass Code Blocks */
    html pre {
      background-color: transparent !important;
      background-image:
        var(--gh-grain-img),
        linear-gradient(90deg, transparent 6%, rgba(164, 204, 255, 0.30) 32%, rgba(246, 224, 176, 0.28) 50%, rgba(246, 168, 220, 0.26) 70%, transparent 94%),
        linear-gradient(160deg, var(--gh-code-bg) 0%, rgba(12, 14, 34, 0.78) 100%) !important;
      background-size: var(--gh-grain-size), 100% 1px, 100% 100% !important;
      background-repeat: repeat, no-repeat, no-repeat !important;
      background-position: 0 0, top center, 0 0 !important;
      border: 1px solid rgba(200, 212, 255, 0.17) !important;
      border-radius: 10px !important;
      box-shadow:
        inset 0 2px 10px rgba(3, 5, 16, 0.52),
        inset 0 -1px 0 rgba(236, 242, 255, 0.08),
        0 8px 22px rgba(4, 6, 20, 0.34) !important;
    }

    html blockquote {
      background-image:
        var(--gh-grain-img),
        linear-gradient(135deg, rgba(20, 32, 66, 0.52), rgba(42, 22, 54, 0.48)) !important;
      background-size: var(--gh-grain-size), 100% 100% !important;
      background-repeat: repeat, no-repeat !important;
      border-left: 2px solid rgba(168, 198, 255, 0.75) !important;
      border-radius: 0 9px 9px 0 !important;
      box-shadow:
        inset 0 1px 0 rgba(232, 240, 255, 0.16),
        inset 0 -1px 0 rgba(246, 168, 220, 0.10),
        0 6px 18px rgba(4, 6, 22, 0.26) !important;
    }

    html hr {
      border: none !important;
      height: 1px !important;
      background: linear-gradient(90deg, transparent 0%, rgba(154, 194, 255, 0.30) 28%, rgba(244, 222, 174, 0.38) 50%, rgba(246, 168, 220, 0.30) 72%, transparent 100%) !important;
    }

    html code {
      color: var(--gh-code-ink, #f4f7ff) !important;
      background: var(--gh-inline-code-bg, linear-gradient(135deg, rgba(15, 27, 64, 0.74), rgba(38, 23, 62, 0.68))) !important;
      border: 1px solid var(--gh-inline-code-border, rgba(188, 212, 255, 0.34)) !important;
      box-shadow:
        inset 0 1px 0 rgba(242, 248, 255, 0.18),
        0 1px 4px rgba(3, 5, 18, 0.42),
        0 0 8px var(--gh-code-glow, rgba(164, 198, 255, 0.22)) !important;
      text-shadow:
        0 1px 2px rgba(3, 5, 18, 0.90),
        0 0 7px var(--gh-code-glow, rgba(164, 198, 255, 0.24)) !important;
      border-radius: 5px;
      padding: 0.5px 5.5px;
    }
    html pre code {
      color: inherit !important;
      background: transparent !important;
      border: none !important;
      box-shadow: none !important;
      text-shadow: none !important;
      padding: 0 !important;
    }

    /* --- v11.05 Starlight Optical Contrast & Luminescence for Hyperlinks, File Pills & Key Fields ---
       Guarantees razor-sharp legibility over unblurred (bgBlur = 0) dark blue/indigo/violet 4K wallpapers
       via dual-layer obsidian micro-halo + preset-harmonized starlight bloom, strictly scoped away from UI chrome. */
    html :is(#root, .agy-dialog, [role="dialog"], .aux-drawer-popup, [data-hover-card-popup]) .text-link:not(.inline-pill):not(.agy-button),
    html :is(#root, .agy-dialog, [role="dialog"], .aux-drawer-popup, [data-hover-card-popup]) a:is([href^="http://"], [href^="https://"], [href^="mailto:"]):not(.agy-button):not(.inline-pill):not([role="button"]):not([role="tab"]):not([role="menuitem"]):not(:has(div, img)),
    html :is(.md-divider-spacing, .agy-user-bubble, .markdown-alert, .md-table-host, .agy-md-table, blockquote) a[href]:not(.agy-button):not(.inline-pill):not([role="button"]):not([role="tab"]):not([role="menuitem"]) {
      color: var(--gh-link-ink, #92dcff) !important;
      font-weight: 500;
      text-decoration-line: underline !important;
      text-decoration-style: solid !important;
      text-decoration-color: var(--gh-link-line, rgba(142, 216, 255, 0.50)) !important;
      text-decoration-thickness: 1px !important;
      text-underline-offset: 3px !important;
      text-shadow:
        0 1px 2px rgba(3, 5, 18, 0.95),
        0 0 3px rgba(4, 7, 22, 0.90),
        0 0 11px var(--gh-link-glow, rgba(104, 198, 255, 0.48)) !important;
      transition: color 0.16s ease, text-shadow 0.16s ease, text-decoration-color 0.16s ease, filter 0.16s ease;
    }
    html :is(#root, .agy-dialog, [role="dialog"], .aux-drawer-popup, [data-hover-card-popup]) .text-link:not(.inline-pill):not(.agy-button):hover,
    html :is(#root, .agy-dialog, [role="dialog"], .aux-drawer-popup, [data-hover-card-popup]) a:is([href^="http://"], [href^="https://"], [href^="mailto:"]):not(.agy-button):not(.inline-pill):not([role="button"]):not([role="tab"]):not([role="menuitem"]):not(:has(div, img)):hover,
    html :is(.md-divider-spacing, .agy-user-bubble, .markdown-alert, .md-table-host, .agy-md-table, blockquote) a[href]:not(.agy-button):not(.inline-pill):not([role="button"]):not([role="tab"]):not([role="menuitem"]):hover {
      color: var(--gh-link-hover-ink, #d4f2ff) !important;
      text-decoration-color: var(--gh-link-hover-line, rgba(210, 242, 255, 0.92)) !important;
      text-shadow:
        0 1px 2px rgba(3, 5, 18, 0.96),
        0 0 3.5px rgba(4, 7, 22, 0.90),
        0 0 14px var(--gh-link-hover-glow, rgba(144, 222, 255, 0.72)),
        0 0 24px var(--gh-link-glow, rgba(104, 198, 255, 0.38)) !important;
    }
    /* Clickable code links (e.g. commit hashes [788429aabe](https://...)) inherit link luminescence */
    html :is(.md-divider-spacing, .agy-user-bubble, .markdown-alert, .md-table-host, .agy-md-table, blockquote) a[href]:not(.agy-button) code,
    html .text-link:not(.agy-button) code {
      color: var(--gh-link-ink, #92dcff) !important;
      border-color: var(--gh-pill-border, rgba(148, 214, 255, 0.40)) !important;
      text-shadow:
        0 1px 2px rgba(3, 5, 18, 0.94),
        0 0 10px var(--gh-link-glow, rgba(104, 198, 255, 0.46)) !important;
      box-shadow:
        inset 0 1px 0 rgba(226, 246, 255, 0.22),
        0 1px 4px rgba(3, 5, 18, 0.46),
        0 0 10px var(--gh-pill-glow, rgba(104, 196, 255, 0.24)) !important;
      transition: color 0.16s ease, border-color 0.16s ease, box-shadow 0.16s ease;
    }
    html :is(.md-divider-spacing, .agy-user-bubble, .markdown-alert, .md-table-host, .agy-md-table, blockquote) a[href]:not(.agy-button):hover code,
    html .text-link:not(.agy-button):hover code {
      color: var(--gh-link-hover-ink, #d4f2ff) !important;
      border-color: var(--gh-pill-hover-border, rgba(196, 236, 255, 0.70)) !important;
      box-shadow:
        inset 0 1px 0 rgba(242, 252, 255, 0.32),
        0 2px 7px rgba(3, 5, 18, 0.54),
        0 0 14px var(--gh-link-glow, rgba(104, 198, 255, 0.42)) !important;
    }

    /* Clickable File / Mention Inline Pills (button.inline-pill.text-link, bdi.context-scope-mention .inline-pill):
       Cut-Sapphire Micro-Capsule so file references stand out cleanly at zero background blur */
    html :is(#root, .agy-dialog, [role="dialog"], .aux-drawer-popup, [data-hover-card-popup]) :is(button.inline-pill.text-link, a.inline-pill, bdi.context-scope-mention .inline-pill) {
      color: var(--gh-link-ink, #92dcff) !important;
      background: var(--gh-pill-bg, linear-gradient(135deg, rgba(14, 32, 72, 0.72), rgba(32, 26, 70, 0.66))) !important;
      border: 1px solid var(--gh-pill-border, rgba(148, 214, 255, 0.38)) !important;
      border-radius: 6px !important;
      padding: 1px 6px !important;
      box-shadow:
        inset 0 1px 0 rgba(232, 246, 255, 0.20),
        0 1px 4px rgba(3, 5, 18, 0.48),
        0 0 10px var(--gh-pill-glow, rgba(104, 196, 255, 0.22)) !important;
      text-shadow:
        0 1px 2px rgba(3, 5, 18, 0.92),
        0 0 9px var(--gh-link-glow, rgba(104, 198, 255, 0.42)) !important;
      transition: color 0.16s ease, background 0.16s ease, border-color 0.16s ease, box-shadow 0.16s ease !important;
    }
    html :is(#root, .agy-dialog, [role="dialog"], .aux-drawer-popup, [data-hover-card-popup]) :is(button.inline-pill.text-link, a.inline-pill, bdi.context-scope-mention .inline-pill) span {
      color: inherit !important;
      text-shadow: inherit !important;
    }
    html :is(#root, .agy-dialog, [role="dialog"], .aux-drawer-popup, [data-hover-card-popup]) :is(button.inline-pill.text-link, a.inline-pill, bdi.context-scope-mention .inline-pill) svg {
      filter: drop-shadow(0 1px 1.5px rgba(3, 5, 18, 0.78)) drop-shadow(0 0 5px var(--gh-link-glow, rgba(104, 198, 255, 0.40)));
    }
    html :is(#root, .agy-dialog, [role="dialog"], .aux-drawer-popup, [data-hover-card-popup]) :is(button.inline-pill.text-link, a.inline-pill, bdi.context-scope-mention .inline-pill):is(:hover, [data-popup-open]) {
      color: var(--gh-link-hover-ink, #d4f2ff) !important;
      background: var(--gh-pill-hover-bg, linear-gradient(135deg, rgba(24, 52, 108, 0.82), rgba(52, 38, 102, 0.76))) !important;
      border-color: var(--gh-pill-hover-border, rgba(196, 236, 255, 0.68)) !important;
      box-shadow:
        inset 0 1px 0 rgba(244, 252, 255, 0.34),
        0 2px 8px rgba(3, 5, 18, 0.56),
        0 0 14px var(--gh-link-glow, rgba(104, 198, 255, 0.44)) !important;
    }

    /* Key Emphasized Fields (<strong>, <b>, <mark>, prose headings h1-h4, table headers th):
       Preset-harmonized Starlight Pearl-Champagne / Aurora-Rose Highlight with Optical Dark Micro-Halo */
    html :is(.md-divider-spacing, .agy-user-bubble, .markdown-alert, .md-table-host, .agy-md-table, blockquote) :is(strong, b) {
      color: var(--gh-strong-ink, #fff1d4) !important;
      font-weight: 650;
      text-shadow:
        0 1px 2px rgba(3, 5, 18, 0.94),
        0 0 2.5px rgba(4, 7, 22, 0.86),
        0 0 10px var(--gh-strong-glow, rgba(255, 212, 146, 0.34)),
        0 0 18px var(--gh-strong-aura, rgba(246, 172, 224, 0.16)) !important;
    }
    /* Bold text inside hyperlinks (or hyperlinks inside bold) keeps celestial cyan identity + bold weight */
    html :is(.md-divider-spacing, .agy-user-bubble, .markdown-alert, .md-table-host, .agy-md-table, blockquote) a[href] :is(strong, b),
    html .text-link :is(strong, b) {
      color: inherit !important;
      text-shadow: inherit !important;
    }
    html :is(.md-divider-spacing, .agy-user-bubble, .markdown-alert, .md-table-host, .agy-md-table, blockquote) :is(strong, b) a[href]:not(.agy-button),
    html :is(strong, b) > .text-link:not(.agy-button) {
      font-weight: 650;
    }
    html .md-divider-spacing :is(h1, h2, h3, h4):not(.sr-only) {
      color: #fafcff !important;
      letter-spacing: 0.01em;
      text-shadow:
        0 1px 2.5px rgba(3, 5, 18, 0.95),
        0 0 3.5px rgba(4, 7, 22, 0.86),
        0 0 14px var(--gh-heading-glow, rgba(172, 208, 255, 0.34)) !important;
    }
    html :is(.md-divider-spacing, .agy-user-bubble, .markdown-alert, blockquote) mark {
      color: #fff9ec !important;
      background: linear-gradient(135deg, rgba(255, 212, 134, 0.26) 0%, rgba(246, 162, 220, 0.24) 100%) !important;
      border: 1px solid rgba(255, 224, 164, 0.42) !important;
      border-radius: 4px;
      padding: 0.5px 5px;
      box-shadow: inset 0 1px 0 rgba(255, 248, 228, 0.22), 0 1px 4px rgba(3, 5, 18, 0.40) !important;
      text-shadow:
        0 1px 2px rgba(3, 5, 18, 0.92),
        0 0 9px rgba(255, 212, 146, 0.38) !important;
    }
    html :is(.md-table-frame, .agy-md-table) {
      background-color: rgba(12, 18, 44, 0.48) !important;
      border-color: rgba(196, 212, 255, 0.22) !important;
      box-shadow: inset 0 1px 0 rgba(232, 242, 255, 0.12), 0 6px 18px rgba(4, 6, 20, 0.28) !important;
    }
    html :is(.md-table-host, .agy-md-table) th {
      color: var(--gh-strong-ink, #fff1d4) !important;
      background-color: rgba(16, 26, 60, 0.62) !important;
      text-shadow:
        0 1px 2px rgba(3, 5, 18, 0.92),
        0 0 9px var(--gh-strong-glow, rgba(255, 212, 146, 0.28)) !important;
    }

    /* Delicate starlight custom scrollbar */
    html ::-webkit-scrollbar {
      width: 5px;
      height: 5px;
    }
    html ::-webkit-scrollbar-track {
      background: transparent;
    }
    html ::-webkit-scrollbar-thumb {
      background: linear-gradient(180deg, rgba(146, 188, 255, 0.34), rgba(246, 166, 220, 0.34));
      border-radius: 999px;
      box-shadow: inset 0 0 0 1px rgba(240, 246, 255, 0.12);
    }
    html ::-webkit-scrollbar-thumb:hover {
      background: linear-gradient(180deg, rgba(156, 198, 255, 0.62), rgba(250, 172, 224, 0.62));
    }
  \`;
  if (BG_ENABLED) {
    document.head.appendChild(themeStyle);
  }

  // Always-mounted Composer Peeking Hakimi + Radial Hover Switch Halo Styles
  document.getElementById(PEEK_STYLE_ID)?.remove();
  const peekStyle = document.createElement("style");
  peekStyle.id = PEEK_STYLE_ID;
  peekStyle.textContent = \`
    @keyframes ghPeekBreathe {
      0%, 100% { transform: translateY(0px); }
      50% { transform: translateY(-1.5px); }
    }
    @keyframes ghPeekHop {
      0% { transform: translateY(0px) scale(1, 1); }
      38% { transform: translateY(-6px) scale(0.96, 1.06); }
      72% { transform: translateY(0.8px) scale(1.04, 0.97); }
      100% { transform: translateY(0px) scale(1, 1); }
    }
    @keyframes ghPeekOrbPulse {
      0% { box-shadow: 0 0 0 0 rgba(186, 212, 255, 0.65), 0 4px 12px rgba(6, 5, 18, 0.56); }
      100% { box-shadow: 0 0 0 11px rgba(186, 212, 255, 0), 0 4px 12px rgba(6, 5, 18, 0.56); }
    }
    @keyframes ghPeekUpdPulse {
      0%, 100% { transform: scale(1); opacity: 0.92; }
      50% { transform: scale(1.22); opacity: 1; }
    }
    @keyframes ghSnapPulse {
      0%, 100% { opacity: 0.78; transform: translateX(-50%) scaleX(0.95); }
      50% { opacity: 1; transform: translateX(-50%) scaleX(1.06); }
    }
    .surface-composer.gh-composer-snap-target {
      box-shadow: 0 -2px 22px rgba(154, 206, 255, 0.44), 0 0 0 1.5px rgba(246, 178, 228, 0.64) !important;
    }
    #gemini-hakimi-snap-zone {
      position: absolute !important;
      bottom: calc(100% - 1px) !important;
      left: clamp(32px, calc(var(--gh-snap-pct, 18%) - var(--gh-peek-half, 60px)), calc(100% - var(--gh-peek-w, 120px) - 32px)) !important;
      width: var(--gh-peek-w, 120px) !important;
      height: 48px !important;
      z-index: 33 !important;
      pointer-events: none !important;
      user-select: none !important;
      overflow: visible !important;
      transition: left 0.08s ease-out !important;
    }
    #gemini-hakimi-snap-zone .gh-snap-arc {
      position: absolute !important;
      left: 50% !important;
      bottom: -1px !important;
      width: calc(var(--gh-peek-w, 120px) + 24px) !important;
      height: 5px !important;
      border-radius: 999px !important;
      background: linear-gradient(90deg, transparent 0%, rgba(146, 210, 255, 0.94) 26%, rgba(250, 218, 172, 0.92) 50%, rgba(246, 172, 226, 0.94) 74%, transparent 100%) !important;
      box-shadow: 0 0 14px rgba(176, 214, 255, 0.85) !important;
      animation: ghSnapPulse 1.05s ease-in-out infinite !important;
    }
    #gemini-hakimi-snap-zone .gh-snap-pill {
      position: absolute !important;
      left: 50% !important;
      bottom: 14px !important;
      transform: translateX(-50%) !important;
      white-space: nowrap !important;
      padding: 4px 12px !important;
      border-radius: 999px !important;
      border: 1px solid rgba(212, 206, 255, 0.56) !important;
      background: linear-gradient(135deg, rgba(22, 26, 62, 0.92), rgba(50, 24, 72, 0.90)) !important;
      color: #f6f8ff !important;
      font-size: 11.5px !important;
      line-height: 1.35 !important;
      box-shadow: 0 6px 18px rgba(8, 8, 26, 0.58), 0 0 12px rgba(164, 202, 255, 0.36) !important;
      backdrop-filter: blur(12px) saturate(155%) !important;
      -webkit-backdrop-filter: blur(12px) saturate(155%) !important;
    }
    #gemini-hakimi-composer-peek {
      position: absolute !important;
      bottom: calc(100% - 1px) !important;
      left: clamp(32px, calc(var(--gh-perch-pct, 18%) - var(--gh-peek-half, 60px)), calc(100% - var(--gh-peek-w, 120px) - 32px)) !important;
      width: var(--gh-peek-w, 120px) !important;
      height: var(--gh-peek-h, 108px) !important;
      z-index: 32 !important;
      pointer-events: none !important;
      user-select: none !important;
      -webkit-user-select: none !important;
      overflow: visible !important;
      contain: layout style !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-bridge {
      position: absolute !important;
      left: 50% !important;
      bottom: -4px !important;
      width: var(--gh-bridge-w, 220px) !important;
      height: var(--gh-bridge-h, 174px) !important;
      transform: translateX(-50%) !important;
      border-radius: 999px 999px 0 0 !important;
      pointer-events: none !important;
      z-index: 1 !important;
    }
    #gemini-hakimi-composer-peek.gh-peek-open .gh-peek-bridge,
    #gemini-hakimi-composer-peek:focus-within .gh-peek-bridge {
      pointer-events: auto !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-glow {
      position: absolute !important;
      left: 50% !important;
      bottom: 0 !important;
      width: calc(var(--gh-peek-w, 120px) + 14px) !important;
      height: 3.5px !important;
      transform: translateX(-50%) !important;
      border-radius: 999px !important;
      background: linear-gradient(90deg, transparent 0%, rgba(142, 206, 255, 0.72) 28%, rgba(232, 186, 255, 0.78) 54%, rgba(246, 170, 224, 0.66) 76%, transparent 100%) !important;
      filter: blur(0.9px) !important;
      pointer-events: none !important;
      z-index: 4 !important;
      opacity: 0.84 !important;
      transition: opacity 0.22s ease, width 0.22s ease !important;
    }
    #gemini-hakimi-composer-peek.gh-peek-open .gh-peek-glow,
    #gemini-hakimi-composer-peek:focus-within .gh-peek-glow {
      width: calc(var(--gh-peek-w, 120px) + 34px) !important;
      opacity: 1 !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-cat {
      position: relative !important;
      z-index: 3 !important;
      display: block !important;
      width: var(--gh-peek-w, 120px) !important;
      height: var(--gh-peek-h, 108px) !important;
      padding: 0 !important;
      margin: 0 !important;
      border: none !important;
      background: transparent !important;
      box-shadow: none !important;
      cursor: grab !important;
      overflow: visible !important;
      clip-path: inset(-120px -120px 0px -120px) !important;
      pointer-events: auto !important;
      outline: none !important;
      transition: transform 0.16s ease !important;
    }
    #gemini-hakimi-composer-peek.gh-peek-dragging .gh-peek-cat {
      cursor: grabbing !important;
      clip-path: inset(-120px -120px 0px -120px) !important;
      transition: none !important;
    }
    #gemini-hakimi-composer-peek.gh-peek-pulling .gh-peek-cat {
      cursor: grabbing !important;
      clip-path: none !important;
      transition: none !important;
    }
    #gemini-hakimi-composer-peek.gh-peek-dragging .gh-peek-orb,
    #gemini-hakimi-composer-peek.gh-peek-pulling .gh-peek-orb {
      opacity: 0 !important;
      pointer-events: none !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-canvas {
      position: absolute !important;
      left: 50% !important;
      bottom: 0 !important;
      margin-left: var(--gh-cvs-ml, -132px) !important;
      width: var(--gh-cvs-w, 264px) !important;
      height: var(--gh-cvs-h, 156px) !important;
      pointer-events: none !important;
      user-select: none !important;
      filter: drop-shadow(0 0 5px rgba(154, 198, 255, 0.34)) drop-shadow(0 3px 8px rgba(10, 8, 28, 0.46)) !important;
      animation: ghPeekBreathe 3.8s ease-in-out infinite !important;
      transition: bottom 0.24s cubic-bezier(0.34, 1.56, 0.64, 1), filter 0.22s ease !important;
    }
    #gemini-hakimi-composer-peek.gh-peek-open .gh-peek-canvas,
    #gemini-hakimi-composer-peek:focus-within .gh-peek-canvas {
      bottom: 3px !important;
      filter: drop-shadow(0 0 8px rgba(176, 212, 255, 0.54)) drop-shadow(0 3px 10px rgba(10, 8, 28, 0.54)) !important;
    }
    html[data-gh-pet-shadow="0"] #gemini-hakimi-composer-peek .gh-peek-canvas,
    html[data-gh-pet-shadow="0"] #gemini-hakimi-composer-peek.gh-peek-open .gh-peek-canvas,
    html[data-gh-pet-shadow="0"] #gemini-hakimi-composer-peek:focus-within .gh-peek-canvas {
      filter: none !important;
    }
    #gemini-hakimi-composer-peek.gh-peek-hop .gh-peek-canvas {
      animation: ghPeekHop 0.44s cubic-bezier(0.34, 1.56, 0.64, 1) !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-bubble {
      position: absolute !important;
      left: 50% !important;
      bottom: var(--gh-bub-y, 122px) !important;
      transform: translateX(-50%) translateY(4px) scale(0.92) !important;
      max-width: 260px !important;
      white-space: nowrap !important;
      padding: 5px 12px !important;
      border-radius: 999px !important;
      border: 1px solid rgba(206, 198, 255, 0.36) !important;
      background: linear-gradient(135deg, rgba(22, 20, 48, 0.92), rgba(38, 24, 64, 0.90)) !important;
      color: rgba(244, 246, 255, 0.96) !important;
      font-size: 11.5px !important;
      line-height: 1.35 !important;
      letter-spacing: 0.01em !important;
      box-shadow: 0 6px 18px rgba(6, 5, 18, 0.58), inset 0 1px 0 rgba(255, 255, 255, 0.16) !important;
      backdrop-filter: blur(14px) saturate(155%) !important;
      -webkit-backdrop-filter: blur(14px) saturate(155%) !important;
      pointer-events: none !important;
      opacity: 0 !important;
      z-index: 8 !important;
      transition: opacity 0.2s ease, transform 0.24s cubic-bezier(0.34, 1.56, 0.64, 1), bottom 0.22s ease !important;
    }
    #gemini-hakimi-composer-peek.gh-peek-open .gh-peek-bubble,
    #gemini-hakimi-composer-peek:focus-within .gh-peek-bubble {
      bottom: var(--gh-bub-open-y, 160px) !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-bubble.gh-bub-show {
      opacity: 1 !important;
      transform: translateX(-50%) translateY(0px) scale(1) !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-orb {
      position: absolute !important;
      left: 50% !important;
      top: 50% !important;
      width: 30px !important;
      height: 30px !important;
      margin: -15px 0 0 -15px !important;
      padding: 0 !important;
      border-radius: 50% !important;
      border: 1px solid rgba(206, 198, 255, 0.36) !important;
      background: radial-gradient(circle at 32% 28%, rgba(44, 38, 76, 0.90), rgba(16, 14, 34, 0.88)) !important;
      color: rgba(238, 242, 255, 0.92) !important;
      display: inline-flex !important;
      align-items: center !important;
      justify-content: center !important;
      cursor: pointer !important;
      z-index: 5 !important;
      opacity: 0 !important;
      pointer-events: none !important;
      backdrop-filter: blur(12px) saturate(150%) !important;
      -webkit-backdrop-filter: blur(12px) saturate(150%) !important;
      box-shadow: 0 4px 12px rgba(6, 5, 18, 0.56), inset 0 1px 0 rgba(242, 246, 255, 0.22) !important;
      transform: translate(0px, 12px) scale(0.42) !important;
      transition: transform 0.28s cubic-bezier(0.34, 1.56, 0.64, 1), opacity 0.20s ease, border-color 0.16s ease, box-shadow 0.16s ease, color 0.16s ease, background 0.16s ease !important;
      outline: none !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-orb[data-gh-peek-role="mat"] {
      --gh-ox: var(--gh-orb-1x, -76px);
      --gh-oy: var(--gh-orb-1y, -34px);
      transition-delay: 0ms !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-orb[data-gh-peek-role="blur"] {
      --gh-ox: var(--gh-orb-2x, -28px);
      --gh-oy: var(--gh-orb-2y, -76px);
      transition-delay: 28ms !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-orb[data-gh-peek-role="dim"] {
      --gh-ox: var(--gh-orb-3x, 28px);
      --gh-oy: var(--gh-orb-3y, -76px);
      transition-delay: 56ms !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-orb[data-gh-peek-role="splash"] {
      --gh-ox: var(--gh-orb-4x, 76px);
      --gh-oy: var(--gh-orb-4y, -34px);
      transition-delay: 84ms !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-orb[data-gh-peek-role="splash"][data-splash-off="1"] {
      color: rgba(196, 202, 232, 0.56) !important;
      border-color: rgba(176, 184, 224, 0.22) !important;
    }

    /* --- Codex-Style Starlight Tectonic Crystal Effort Slider (#gh-codex-effort) --- */
    #\${CODEX_SLIDER_ID} {
      display: inline-flex;
      align-items: center;
      height: 24px;
      margin-left: 3px;
      padding: 0 9px 0 8px;
      gap: 7px;
      border-radius: 999px;
      border: 1px solid rgba(196, 204, 255, 0.17);
      background:
        linear-gradient(180deg, rgba(238, 242, 255, 0.045) 0%, transparent 60%),
        linear-gradient(135deg, rgba(16, 17, 40, 0.56), rgba(30, 19, 52, 0.48));
      box-shadow:
        inset 0 1px 0 rgba(244, 246, 255, 0.10),
        inset 0 -1px 0 rgba(242, 168, 220, 0.08),
        0 2px 10px rgba(4, 5, 18, 0.24);
      -webkit-backdrop-filter: blur(14px) saturate(165%);
      backdrop-filter: blur(14px) saturate(165%);
      user-select: none;
      -webkit-user-select: none;
      flex: none;
      transition: border-color 0.18s ease, box-shadow 0.18s ease, opacity 0.16s ease, background 0.18s ease;
    }
    #\${CODEX_SLIDER_ID}:hover,
    #\${CODEX_SLIDER_ID}[data-dragging="1"] {
      border-color: rgba(226, 194, 252, 0.44);
      background:
        linear-gradient(180deg, rgba(244, 246, 255, 0.07) 0%, transparent 65%),
        linear-gradient(135deg, rgba(22, 24, 54, 0.72), rgba(40, 24, 66, 0.64));
      box-shadow:
        inset 0 1px 0 rgba(250, 252, 255, 0.18),
        0 0 14px rgba(164, 186, 255, 0.20),
        0 3px 12px rgba(4, 5, 18, 0.34);
    }
    @keyframes ghCeThumbPulse {
      0% { transform: translate(-50%, -50%) rotate(45deg) scale(1.36); }
      55% { transform: translate(-50%, -50%) rotate(45deg) scale(0.94); }
      100% { transform: translate(-50%, -50%) rotate(45deg) scale(1); }
    }
    @keyframes ghCeMonoThumbPulse {
      0% { transform: translate(-50%, -50%) scale(1.32); }
      55% { transform: translate(-50%, -50%) scale(0.94); }
      100% { transform: translate(-50%, -50%) scale(1); }
    }
    @keyframes ghCeStarSpin {
      0% { transform: rotate(0deg) scale(1); }
      45% { transform: rotate(90deg) scale(1.26); }
      100% { transform: rotate(90deg) scale(1); }
    }
    @keyframes ghCePillFlash {
      0% { box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28), 0 0 16px rgba(176, 198, 255, 0.34), 0 2px 10px rgba(4, 5, 18, 0.24); }
      100% { box-shadow: inset 0 1px 0 rgba(244, 246, 255, 0.10), inset 0 -1px 0 rgba(242, 168, 220, 0.08), 0 2px 10px rgba(4, 5, 18, 0.24); }
    }
    #\${CODEX_SLIDER_ID}.gh-ce-settle {
      animation: ghCePillFlash 0.38s cubic-bezier(0.22, 1, 0.36, 1);
    }
    #\${CODEX_SLIDER_ID}.gh-ce-settle .gh-ce-thumb {
      animation: ghCeThumbPulse 0.34s cubic-bezier(0.22, 1, 0.36, 1);
    }
    #\${CODEX_SLIDER_ID}.gh-ce-settle .gh-ce-icon {
      animation: ghCeStarSpin 0.38s cubic-bezier(0.22, 1, 0.36, 1);
    }
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID}.gh-ce-settle {
      animation: none;
    }
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID}.gh-ce-settle .gh-ce-thumb {
      animation: ghCeMonoThumbPulse 0.30s cubic-bezier(0.22, 1, 0.36, 1);
    }
    #\${CODEX_SLIDER_ID}[data-locked="1"] {
      opacity: 0.44;
      cursor: not-allowed;
    }
    #\${CODEX_SLIDER_ID} .gh-ce-icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 11px;
      height: 11px;
      color: #a8bfff;
      flex: none;
      pointer-events: none;
      filter: drop-shadow(0 0 4px rgba(166, 190, 255, 0.45));
      transition: color 0.18s ease, transform 0.22s ease;
    }
    #\${CODEX_SLIDER_ID}:hover .gh-ce-icon {
      transform: rotate(15deg) scale(1.08);
    }
    #\${CODEX_SLIDER_ID}[data-tier="high"] .gh-ce-icon {
      color: #eeb2e6;
      filter: drop-shadow(0 0 5px rgba(242, 168, 224, 0.55));
    }
    #\${CODEX_SLIDER_ID}[data-tier="xhigh"] .gh-ce-icon,
    #\${CODEX_SLIDER_ID}[data-tier="max"] .gh-ce-icon {
      color: #ffd98e;
      filter: drop-shadow(0 0 6px rgba(255, 217, 142, 0.65));
    }
    #\${CODEX_SLIDER_ID} .gh-ce-rail-box {
      position: relative;
      width: var(--gh-ce-w, 56px);
      height: 18px;
      display: flex;
      align-items: center;
      cursor: ew-resize;
      touch-action: none;
      flex: none;
    }
    #\${CODEX_SLIDER_ID}[data-locked="1"] .gh-ce-rail-box {
      cursor: not-allowed;
    }
    #\${CODEX_SLIDER_ID} .gh-ce-rail-bg {
      position: absolute;
      left: 0;
      right: 0;
      top: 50%;
      height: 2px;
      margin-top: -1px;
      border-radius: 99px;
      background: rgba(190, 200, 248, 0.18);
      pointer-events: none;
    }
    #\${CODEX_SLIDER_ID} .gh-ce-rail-fill {
      position: absolute;
      left: 0;
      top: 50%;
      height: 2px;
      margin-top: -1px;
      width: var(--gh-ce-pct, 50%);
      border-radius: 99px;
      background: linear-gradient(90deg, #7fb4ff 0%, #c4a8ff 52%, #f4a4d8 100%);
      box-shadow: 0 0 7px rgba(178, 184, 255, 0.48);
      transition: width 0.16s cubic-bezier(0.22, 1, 0.36, 1);
      pointer-events: none;
    }
    #\${CODEX_SLIDER_ID}[data-dragging="1"] .gh-ce-rail-fill {
      transition: none;
    }
    #\${CODEX_SLIDER_ID} .gh-ce-node {
      position: absolute;
      top: 50%;
      width: 4.5px;
      height: 4.5px;
      transform: translate(-50%, -50%) rotate(45deg);
      border: 1px solid rgba(196, 206, 252, 0.36);
      background: #12112a;
      pointer-events: none;
      transition: border-color 0.15s ease, background 0.15s ease;
    }
    #\${CODEX_SLIDER_ID} .gh-ce-node.lit {
      border-color: rgba(232, 224, 255, 0.80);
      background: #c5b4ff;
    }
    /* Faceted Cut-Quartz Diamond Thumb echoing Tectonic Monolith ◇ nodes */
    #\${CODEX_SLIDER_ID} .gh-ce-thumb {
      position: absolute;
      top: 50%;
      left: var(--gh-ce-pct, 50%);
      width: 8.5px;
      height: 8.5px;
      transform: translate(-50%, -50%) rotate(45deg);
      border-radius: 1.5px;
      background: linear-gradient(135deg, #ffffff 0%, #d8e2ff 55%, #f4c2e8 100%);
      border: 1px solid rgba(255, 255, 255, 0.92);
      box-shadow:
        0 0 0 2px rgba(154, 182, 255, 0.18),
        0 0 9px rgba(172, 194, 255, 0.72);
      transition: left 0.16s cubic-bezier(0.22, 1, 0.36, 1), transform 0.15s ease, box-shadow 0.18s ease, background 0.18s ease;
      pointer-events: none;
      z-index: 2;
    }
    #\${CODEX_SLIDER_ID}:hover .gh-ce-thumb,
    #\${CODEX_SLIDER_ID}[data-dragging="1"] .gh-ce-thumb {
      transform: translate(-50%, -50%) rotate(45deg) scale(1.18);
    }
    #\${CODEX_SLIDER_ID}[data-dragging="1"] .gh-ce-thumb {
      transition: transform 0.12s ease, box-shadow 0.15s ease;
    }
    #\${CODEX_SLIDER_ID}[data-tier="minimal"] .gh-ce-thumb,
    #\${CODEX_SLIDER_ID}[data-tier="low"] .gh-ce-thumb {
      background: linear-gradient(135deg, #ffffff 0%, #9fd4ff 100%);
      box-shadow: 0 0 0 2px rgba(114, 198, 255, 0.22), 0 0 10px rgba(114, 198, 255, 0.78);
    }
    #\${CODEX_SLIDER_ID}[data-tier="high"] .gh-ce-thumb {
      background: linear-gradient(135deg, #ffffff 0%, #e0b8ff 48%, #f7b0df 100%);
      box-shadow: 0 0 0 2px rgba(242, 168, 224, 0.24), 0 0 11px rgba(238, 166, 228, 0.82);
    }
    #\${CODEX_SLIDER_ID}[data-tier="xhigh"] .gh-ce-thumb,
    #\${CODEX_SLIDER_ID}[data-tier="max"] .gh-ce-thumb {
      background: linear-gradient(135deg, #ffffff 0%, #ffe29e 50%, #f6a6d8 100%);
      box-shadow: 0 0 0 2.5px rgba(255, 217, 142, 0.28), 0 0 12px rgba(255, 212, 138, 0.90);
    }
    #\${CODEX_SLIDER_ID} .gh-ce-val {
      display: inline-block;
      width: var(--gh-ce-val-w, 20px);
      font-size: 11px;
      font-weight: 500;
      letter-spacing: 0.02em;
      line-height: 1;
      color: rgba(226, 230, 255, 0.86);
      text-align: center;
      white-space: nowrap;
      pointer-events: none;
      flex: none;
      transition: color 0.16s ease, text-shadow 0.16s ease;
    }
    /* Stabilize adjacent model selector width across Low / Medium / High / Extra High so dragging or clicking never shifts layout or flashes icon */
    [data-testid="model-selector-trigger"][data-gh-effort-lock="1"] [data-testid="model-selector-trigger-label"] > span:last-child {
      display: inline-block;
      min-width: var(--gh-effort-suffix-w, 50px);
      text-align: left;
      white-space: pre;
    }
    [data-testid="model-selector-trigger"] [data-testid="model-selector-icon"] {
      backface-visibility: hidden;
      -webkit-backface-visibility: hidden;
      transform: translateZ(0);
    }
    #\${CODEX_SLIDER_ID}[data-tier="minimal"] .gh-ce-val,
    #\${CODEX_SLIDER_ID}[data-tier="low"] .gh-ce-val {
      color: #a8d8ff;
    }
    #\${CODEX_SLIDER_ID}[data-tier="medium"] .gh-ce-val {
      color: #ccd0ff;
    }
    #\${CODEX_SLIDER_ID}[data-tier="high"] .gh-ce-val {
      color: #f5bfe8;
      text-shadow: 0 0 8px rgba(242, 168, 224, 0.32);
    }
    #\${CODEX_SLIDER_ID}[data-tier="xhigh"] .gh-ce-val,
    #\${CODEX_SLIDER_ID}[data-tier="max"] .gh-ce-val {
      color: #ffe09e;
      text-shadow: 0 0 9px rgba(255, 214, 138, 0.42);
    }
    /* Adapt Thinking Effort Slider & Composer Peek Orbs when switched to Original UI (Native Monochrome Dark / Light) */
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID} {
      border-color: rgba(255, 255, 255, 0.12);
      background: rgba(255, 255, 255, 0.05);
      box-shadow: none;
      -webkit-backdrop-filter: none;
      backdrop-filter: none;
    }
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID}:hover,
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID}[data-dragging="1"] {
      border-color: rgba(255, 255, 255, 0.24);
      background: rgba(255, 255, 255, 0.09);
      box-shadow: none;
    }
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID} .gh-ce-rail-bg {
      background: rgba(255, 255, 255, 0.16);
    }
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID} .gh-ce-rail-fill {
      background: rgba(255, 255, 255, 0.80);
      box-shadow: none;
    }
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID} .gh-ce-node {
      width: 4px;
      height: 4px;
      border-radius: 999px;
      transform: translate(-50%, -50%);
      border-color: rgba(255, 255, 255, 0.28);
      background: #1e1e20;
    }
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID} .gh-ce-node.lit {
      border-color: rgba(255, 255, 255, 0.88);
      background: #f4f4f5;
    }
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID} .gh-ce-thumb,
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID}[data-tier="minimal"] .gh-ce-thumb,
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID}[data-tier="low"] .gh-ce-thumb,
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID}[data-tier="medium"] .gh-ce-thumb,
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID}[data-tier="high"] .gh-ce-thumb,
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID}[data-tier="xhigh"] .gh-ce-thumb,
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID}[data-tier="max"] .gh-ce-thumb {
      width: 9px;
      height: 9px;
      border-radius: 999px;
      transform: translate(-50%, -50%);
      background: #ffffff;
      border: 1px solid rgba(0, 0, 0, 0.30);
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.48);
    }
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID}:hover .gh-ce-thumb,
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID}[data-dragging="1"] .gh-ce-thumb {
      transform: translate(-50%, -50%) scale(1.16);
      box-shadow: 0 0 0 2.5px rgba(255, 255, 255, 0.16), 0 1px 4px rgba(0, 0, 0, 0.52);
    }
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID} .gh-ce-icon {
      color: rgba(255, 255, 255, 0.68);
      filter: none;
    }
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID}[data-tier="minimal"] .gh-ce-icon,
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID}[data-tier="low"] .gh-ce-icon {
      color: rgba(255, 255, 255, 0.54);
      filter: none;
    }
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID}[data-tier="medium"] .gh-ce-icon {
      color: rgba(255, 255, 255, 0.72);
      filter: none;
    }
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID}[data-tier="high"] .gh-ce-icon {
      color: rgba(255, 255, 255, 0.88);
      filter: none;
    }
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID}[data-tier="xhigh"] .gh-ce-icon,
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID}[data-tier="max"] .gh-ce-icon {
      color: #ffffff;
      filter: none;
    }
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID} .gh-ce-val {
      color: rgba(255, 255, 255, 0.78);
      text-shadow: none;
    }
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID}[data-tier="minimal"] .gh-ce-val,
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID}[data-tier="low"] .gh-ce-val {
      color: rgba(255, 255, 255, 0.62);
      text-shadow: none;
    }
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID}[data-tier="medium"] .gh-ce-val {
      color: rgba(255, 255, 255, 0.78);
      text-shadow: none;
    }
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID}[data-tier="high"] .gh-ce-val {
      color: rgba(255, 255, 255, 0.90);
      text-shadow: none;
    }
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID}[data-tier="xhigh"] .gh-ce-val,
    html[data-gh-bg="0"] #\${CODEX_SLIDER_ID}[data-tier="max"] .gh-ce-val {
      color: #ffffff;
      text-shadow: none;
    }

    /* Original UI — Native Light Monochrome */
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID} {
      border-color: rgba(0, 0, 0, 0.12);
      background: rgba(0, 0, 0, 0.035);
      box-shadow: none;
    }
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID}:hover,
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID}[data-dragging="1"] {
      border-color: rgba(0, 0, 0, 0.24);
      background: rgba(0, 0, 0, 0.065);
      box-shadow: none;
    }
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID} .gh-ce-rail-bg {
      background: rgba(0, 0, 0, 0.14);
    }
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID} .gh-ce-rail-fill {
      background: rgba(24, 24, 27, 0.80);
      box-shadow: none;
    }
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID} .gh-ce-node {
      border-color: rgba(0, 0, 0, 0.24);
      background: #ffffff;
    }
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID} .gh-ce-node.lit {
      border-color: #18181b;
      background: #18181b;
    }
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID} .gh-ce-thumb,
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID}[data-tier="minimal"] .gh-ce-thumb,
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID}[data-tier="low"] .gh-ce-thumb,
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID}[data-tier="medium"] .gh-ce-thumb,
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID}[data-tier="high"] .gh-ce-thumb,
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID}[data-tier="xhigh"] .gh-ce-thumb,
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID}[data-tier="max"] .gh-ce-thumb {
      background: #18181b;
      border: 1.5px solid #ffffff;
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.28);
    }
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID}:hover .gh-ce-thumb,
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID}[data-dragging="1"] .gh-ce-thumb {
      transform: translate(-50%, -50%) scale(1.16);
      box-shadow: 0 0 0 2.5px rgba(0, 0, 0, 0.10), 0 1px 4px rgba(0, 0, 0, 0.30);
    }
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID} .gh-ce-icon {
      color: rgba(24, 24, 27, 0.68);
      filter: none;
    }
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID}[data-tier="minimal"] .gh-ce-icon,
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID}[data-tier="low"] .gh-ce-icon {
      color: rgba(24, 24, 27, 0.52);
    }
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID}[data-tier="medium"] .gh-ce-icon {
      color: rgba(24, 24, 27, 0.70);
    }
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID}[data-tier="high"] .gh-ce-icon {
      color: rgba(24, 24, 27, 0.86);
    }
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID}[data-tier="xhigh"] .gh-ce-icon,
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID}[data-tier="max"] .gh-ce-icon {
      color: #09090b;
    }
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID} .gh-ce-val {
      color: rgba(24, 24, 27, 0.78);
      text-shadow: none;
    }
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID}[data-tier="minimal"] .gh-ce-val,
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID}[data-tier="low"] .gh-ce-val {
      color: rgba(24, 24, 27, 0.60);
    }
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID}[data-tier="medium"] .gh-ce-val {
      color: rgba(24, 24, 27, 0.78);
    }
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID}[data-tier="high"] .gh-ce-val {
      color: rgba(24, 24, 27, 0.90);
    }
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID}[data-tier="xhigh"] .gh-ce-val,
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${CODEX_SLIDER_ID}[data-tier="max"] .gh-ce-val {
      color: #09090b;
    }
    html[data-gh-bg="0"] #gemini-hakimi-composer-peek.gh-peek-open .gh-peek-orb:not([data-gh-peek-role="splash"]),
    html[data-gh-bg="0"] #gemini-hakimi-composer-peek:focus-within .gh-peek-orb:not([data-gh-peek-role="splash"]) {
      opacity: 0.46 !important;
      filter: saturate(0.4);
    }

    /* --- Instant Starlight Glass Function-Icon Hover Tooltip (#gh-hover-tip) --- */
    #\${HOVER_TIP_ID} {
      position: fixed;
      left: 0;
      top: 0;
      z-index: 2147483646;
      pointer-events: none;
      max-width: 320px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      padding: 4.5px 10px;
      border-radius: 7.5px;
      border: 1px solid rgba(208, 216, 255, 0.36);
      background: linear-gradient(145deg, rgba(15, 17, 40, 0.96), rgba(32, 20, 56, 0.94));
      box-shadow: 0 8px 22px rgba(4, 5, 18, 0.64), 0 0 12px rgba(156, 188, 255, 0.16), inset 0 1px 0 rgba(246, 248, 255, 0.18);
      -webkit-backdrop-filter: blur(16px) saturate(165%);
      backdrop-filter: blur(16px) saturate(165%);
      color: #f4f6ff;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "PingFang SC", sans-serif;
      font-size: 11.5px;
      font-weight: 450;
      line-height: 1.32;
      letter-spacing: 0.01em;
      opacity: 0;
      transform: translate3d(0, 4px, 0) scale(0.96);
      transition: opacity 0.11s ease, transform 0.14s cubic-bezier(0.22, 1, 0.36, 1);
      user-select: none;
      -webkit-user-select: none;
    }
    #\${HOVER_TIP_ID}.gh-tip-show {
      opacity: 1;
      transform: translate3d(0, 0, 0) scale(1);
    }
    html[data-gh-bg="0"] #\${HOVER_TIP_ID} {
      border-color: rgba(255, 255, 255, 0.14);
      background: #1f1f23;
      color: #f4f4f5;
      box-shadow: 0 6px 18px rgba(0, 0, 0, 0.46);
      -webkit-backdrop-filter: none;
      backdrop-filter: none;
    }
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${HOVER_TIP_ID} {
      border-color: rgba(0, 0, 0, 0.12);
      background: #ffffff;
      color: #18181b;
      box-shadow: 0 6px 18px rgba(0, 0, 0, 0.10);
      -webkit-backdrop-filter: none;
      backdrop-filter: none;
    }

    /* --- Right-Click Conversation Outputs Context Menu (#gh-file-ctx-menu) --- */
    #\${FILE_CTX_MENU_ID} {
      position: fixed;
      z-index: 2147483635;
      min-width: 214px;
      max-width: 310px;
      padding: 5px;
      border-radius: 11px;
      border: 1px solid rgba(206, 214, 255, 0.28);
      background: linear-gradient(155deg, rgba(16, 18, 42, 0.94), rgba(28, 19, 50, 0.92));
      box-shadow: 0 14px 36px rgba(4, 5, 18, 0.68), 0 0 0 0.5px rgba(255, 255, 255, 0.08), inset 0 1px 0 rgba(244, 246, 255, 0.14);
      -webkit-backdrop-filter: blur(18px) saturate(165%);
      backdrop-filter: blur(18px) saturate(165%);
      color: #f4f5ff;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "PingFang SC", sans-serif;
      font-size: 12px;
      user-select: none;
      -webkit-user-select: none;
    }
    #\${FILE_CTX_MENU_ID} .gh-fcm-head {
      padding: 4px 8px 5px;
      margin-bottom: 3px;
      border-bottom: 1px solid rgba(196, 206, 255, 0.14);
      font-family: "JetBrains Mono", "Cascadia Code", "SF Mono", Consolas, monospace;
      font-size: 10.5px;
      color: rgba(186, 202, 255, 0.78);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    #\${FILE_CTX_MENU_ID} .gh-fcm-item {
      appearance: none;
      width: 100%;
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 9px;
      border: none;
      border-radius: 7px;
      background: transparent;
      color: rgba(242, 244, 255, 0.92);
      font-size: 12px;
      text-align: left;
      cursor: pointer;
      transition: background 0.12s ease, color 0.12s ease;
    }
    #\${FILE_CTX_MENU_ID} .gh-fcm-item:hover {
      background: linear-gradient(90deg, rgba(132, 176, 255, 0.24), rgba(232, 162, 220, 0.20));
      color: #ffffff;
    }
    #\${FILE_CTX_MENU_ID} .gh-fcm-ico {
      width: 15px;
      text-align: center;
      flex: none;
      opacity: 0.9;
    }
    html[data-gh-bg="0"] #\${FILE_CTX_MENU_ID} {
      border-color: rgba(255, 255, 255, 0.14);
      background: #1c1c1f;
      color: #f4f4f5;
      box-shadow: 0 12px 30px rgba(0, 0, 0, 0.52);
      -webkit-backdrop-filter: none;
      backdrop-filter: none;
    }
    html[data-gh-bg="0"] #\${FILE_CTX_MENU_ID} .gh-fcm-head {
      border-bottom-color: rgba(255, 255, 255, 0.10);
      color: rgba(255, 255, 255, 0.56);
    }
    html[data-gh-bg="0"] #\${FILE_CTX_MENU_ID} .gh-fcm-item {
      color: rgba(244, 244, 245, 0.92);
    }
    html[data-gh-bg="0"] #\${FILE_CTX_MENU_ID} .gh-fcm-item:hover {
      background: rgba(255, 255, 255, 0.09);
      color: #ffffff;
    }
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${FILE_CTX_MENU_ID} {
      border-color: rgba(0, 0, 0, 0.10);
      background: #ffffff;
      color: #18181b;
      box-shadow: 0 12px 30px rgba(0, 0, 0, 0.12);
    }
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${FILE_CTX_MENU_ID} .gh-fcm-head {
      border-bottom-color: rgba(0, 0, 0, 0.08);
      color: rgba(24, 24, 27, 0.55);
    }
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${FILE_CTX_MENU_ID} .gh-fcm-item {
      color: #18181b;
    }
    html[data-gh-bg="0"][data-gh-native-theme="light"] #\${FILE_CTX_MENU_ID} .gh-fcm-item:hover {
      background: rgba(0, 0, 0, 0.06);
      color: #09090b;
    }
    #gemini-hakimi-composer-peek.gh-peek-open .gh-peek-orb,
    #gemini-hakimi-composer-peek:focus-within .gh-peek-orb {
      opacity: 1 !important;
      pointer-events: auto !important;
      transform: translate(var(--gh-ox), var(--gh-oy)) scale(1) !important;
    }
    #gemini-hakimi-composer-peek.gh-peek-open .gh-peek-orb:hover,
    #gemini-hakimi-composer-peek:focus-within .gh-peek-orb:hover {
      transform: translate(var(--gh-ox), var(--gh-oy)) scale(1.14) !important;
      border-color: rgba(246, 186, 232, 0.78) !important;
      color: #ffffff !important;
      background: radial-gradient(circle at 32% 28%, rgba(68, 56, 114, 0.94), rgba(22, 18, 48, 0.92)) !important;
      box-shadow: 0 0 12px rgba(168, 198, 255, 0.48), 0 4px 14px rgba(6, 5, 18, 0.64), inset 0 1px 0 rgba(255, 255, 255, 0.34) !important;
      transition-delay: 0ms !important;
    }
    #gemini-hakimi-composer-peek.gh-peek-open .gh-peek-orb:active,
    #gemini-hakimi-composer-peek:focus-within .gh-peek-orb:active {
      transform: translate(var(--gh-ox), var(--gh-oy)) scale(0.95) !important;
      transition-delay: 0ms !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-orb.gh-orb-pulse {
      animation: ghPeekOrbPulse 0.42s ease-out !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-upd {
      position: absolute !important;
      right: 1px !important;
      top: 4px !important;
      width: 9px !important;
      height: 9px !important;
      padding: 0 !important;
      border-radius: 50% !important;
      border: 1.5px solid rgba(255, 250, 224, 0.92) !important;
      background: linear-gradient(135deg, #fde68a, #f5a6d8) !important;
      box-shadow: 0 0 8px rgba(253, 230, 138, 0.85) !important;
      cursor: pointer !important;
      z-index: 6 !important;
      pointer-events: auto !important;
      display: none !important;
      animation: ghPeekUpdPulse 2.2s ease-in-out infinite !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-upd.gh-upd-show {
      display: block !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-upd-dialog {
      position: absolute !important;
      left: 50% !important;
      bottom: calc(var(--gh-bub-y) + 4px) !important;
      transform: translateX(-50%) translateY(6px) scale(0.96) !important;
      min-width: 224px !important;
      max-width: 288px !important;
      padding: 8px 10px 8px 11px !important;
      border-radius: 12px !important;
      border: 1px solid rgba(253, 230, 138, 0.50) !important;
      background:
        linear-gradient(135deg, rgba(16, 22, 54, 0.94) 0%, rgba(28, 20, 56, 0.92) 55%, rgba(44, 20, 54, 0.94) 100%) !important;
      box-shadow:
        0 8px 26px rgba(4, 6, 22, 0.56),
        0 0 18px rgba(253, 230, 138, 0.20),
        inset 0 1px 0 rgba(255, 244, 214, 0.26) !important;
      -webkit-backdrop-filter: blur(22px) saturate(165%) !important;
      backdrop-filter: blur(22px) saturate(165%) !important;
      color: #f6f4ff !important;
      font-size: 11px !important;
      line-height: 1.35 !important;
      z-index: 12 !important;
      opacity: 0 !important;
      pointer-events: none !important;
      transition: opacity 0.22s ease, transform 0.24s cubic-bezier(0.22, 1, 0.36, 1) !important;
    }
    #gemini-hakimi-composer-peek.gh-peek-open .gh-peek-upd-dialog {
      bottom: calc(var(--gh-bub-open-y) + 6px) !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-upd-dialog.gh-upd-dlg-show {
      opacity: 1 !important;
      transform: translateX(-50%) translateY(0) scale(1) !important;
      pointer-events: auto !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-upd-dialog.gh-upd-dlg-ready {
      border-color: rgba(110, 231, 183, 0.58) !important;
      box-shadow:
        0 8px 26px rgba(4, 6, 22, 0.56),
        0 0 18px rgba(110, 231, 183, 0.22),
        inset 0 1px 0 rgba(209, 250, 229, 0.28) !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-upd-dialog::after {
      content: "" !important;
      position: absolute !important;
      left: 50% !important;
      bottom: -5px !important;
      width: 9px !important;
      height: 9px !important;
      transform: translateX(-50%) rotate(45deg) !important;
      background: rgba(30, 21, 56, 0.95) !important;
      border-right: 1px solid rgba(253, 230, 138, 0.44) !important;
      border-bottom: 1px solid rgba(253, 230, 138, 0.44) !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-upd-dialog.gh-upd-dlg-ready::after {
      border-right-color: rgba(110, 231, 183, 0.52) !important;
      border-bottom-color: rgba(110, 231, 183, 0.52) !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-upd-head {
      display: flex !important;
      align-items: center !important;
      justify-content: space-between !important;
      gap: 8px !important;
      margin-bottom: 5px !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-upd-title {
      display: inline-flex !important;
      align-items: center !important;
      gap: 5px !important;
      font-weight: 600 !important;
      font-size: 11.5px !important;
      color: #fef3c7 !important;
      white-space: nowrap !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-upd-dialog.gh-upd-dlg-ready .gh-peek-upd-title {
      color: #d1fae5 !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-upd-close {
      width: 18px !important;
      height: 18px !important;
      padding: 0 !important;
      border: none !important;
      border-radius: 5px !important;
      background: transparent !important;
      color: rgba(226, 232, 255, 0.62) !important;
      cursor: pointer !important;
      display: inline-flex !important;
      align-items: center !important;
      justify-content: center !important;
      font-size: 13px !important;
      line-height: 1 !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-upd-close:hover {
      background: rgba(255, 255, 255, 0.12) !important;
      color: #ffffff !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-upd-foot {
      display: flex !important;
      align-items: center !important;
      justify-content: space-between !important;
      gap: 8px !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-upd-sub {
      flex: 1 1 auto !important;
      min-width: 0 !important;
      font-size: 10.5px !important;
      color: rgba(226, 232, 255, 0.80) !important;
      white-space: nowrap !important;
      overflow: hidden !important;
      text-overflow: ellipsis !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-upd-act {
      flex: none !important;
      padding: 3px 9px !important;
      border-radius: 999px !important;
      border: 1px solid rgba(253, 230, 138, 0.62) !important;
      background: linear-gradient(135deg, rgba(114, 166, 255, 0.36), rgba(245, 166, 216, 0.36)) !important;
      color: #fffbeb !important;
      font-size: 10.5px !important;
      font-weight: 600 !important;
      white-space: nowrap !important;
      cursor: pointer !important;
      transition: filter 0.14s ease, transform 0.14s ease !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-upd-act:hover:not(:disabled) {
      filter: brightness(1.16) !important;
      transform: translateY(-0.5px) !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-upd-act:disabled {
      opacity: 0.72 !important;
      cursor: default !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-upd-dialog.gh-upd-dlg-ready .gh-peek-upd-act {
      border-color: rgba(110, 231, 183, 0.72) !important;
      background: linear-gradient(135deg, rgba(16, 185, 129, 0.42), rgba(96, 165, 250, 0.36)) !important;
      color: #ecfdf5 !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-upd-bar {
      display: none !important;
      height: 2.5px !important;
      margin-top: 6px !important;
      border-radius: 999px !important;
      background: rgba(255, 255, 255, 0.12) !important;
      overflow: hidden !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-upd-bar.show {
      display: block !important;
    }
    #gemini-hakimi-composer-peek .gh-peek-upd-bar-fill {
      height: 100% !important;
      width: 0% !important;
      border-radius: 999px !important;
      background: linear-gradient(90deg, #93c5fd, #f9a8d4, #fde68a) !important;
      transition: width 0.25s ease !important;
    }
  \`;
  document.head.appendChild(peekStyle);

  // Mount Non-blocking Easter Egg Resonance Veil
  document.getElementById(FX_VEIL_ID)?.remove();
  const fxVeil = document.createElement("div");
  fxVeil.id = FX_VEIL_ID;
  document.body.appendChild(fxVeil);
  let fxVeilTimer = null;
  function triggerThemeResonance(fxName) {
    if (!fxName || !fxVeil) return;
    const clsMap = {
      zerog: "fx-zerog",
      konami: "fx-konami",
      twinstar: "fx-twinstar",
      midnight: "fx-midnight",
      musicbox: "fx-zerog",
      antigravity_spell: "fx-zerog",
      matrix: "fx-matrix",
      matrix_rain: "fx-matrix",
      gold: "fx-gold",
      lucky_jackpot: "fx-gold",
      grand_constellation: "fx-gold",
      bond_contract: "fx-gold",
      prism_trinity: "fx-konami",
      sunset: "fx-sunset",
      sunset_glow: "fx-sunset",
      dawn_chorus: "fx-sunset",
      alert: "fx-alert",
      sudo_rm: "fx-alert",
      deepsea: "fx-deepsea",
      deepseek_fish: "fx-deepsea",
      ojou: "fx-ojou",
      claude_ojou: "fx-ojou",
      ai_girls_party: "fx-konami",
    };
    const cls = clsMap[fxName];
    if (!cls) return;
    if (fxVeilTimer) clearTimeout(fxVeilTimer);
    fxVeil.className = "";
    void fxVeil.offsetWidth;
    fxVeil.classList.add(cls);
    fxVeilTimer = setTimeout(() => {
      fxVeil.className = "";
      fxVeilTimer = null;
    }, 4500);
  }

  // --- Lightweight GPU Cursor-Tracking Specular Glass Reflection ---
  const SPEC_SELECTOR =
    '.surface-composer-card, .agy-user-bubble, .animate-overview-panel, .bg-card, [role="navigation"].bg-sidebar, [role="navigation"][aria-label="Sidebar"], [role="navigation"][aria-label="侧边栏"], [role="navigation"][aria-label="側邊欄"], [role="navigation"][aria-label="サイドバー"], [role="navigation"][aria-label="사이드바"]';
  let activeSpecEl = null;
  let specRaf = 0;
  let pendingSpecEvent = null;

  function clearSpecEl() {
    if (activeSpecEl) {
      activeSpecEl.style.removeProperty("--gh-mx");
      activeSpecEl.style.removeProperty("--gh-my");
      activeSpecEl = null;
    }
  }
  function flushSpecPointer() {
    specRaf = 0;
    const ev = pendingSpecEvent;
    pendingSpecEvent = null;
    if (!ev || document.documentElement.dataset.ghSpecular === "0") {
      clearSpecEl();
      return;
    }
    const target = ev.target && ev.target.closest ? ev.target.closest(SPEC_SELECTOR) : null;
    if (target !== activeSpecEl) clearSpecEl();
    if (!target) return;
    const r = target.getBoundingClientRect();
    target.style.setProperty("--gh-mx", Math.round(ev.clientX - r.left) + "px");
    target.style.setProperty("--gh-my", Math.round(ev.clientY - r.top) + "px");
    activeSpecEl = target;
  }
  const onSpecMove = (ev) => {
    pendingSpecEvent = ev;
    if (!specRaf) specRaf = requestAnimationFrame(flushSpecPointer);
  };
  const onSpecLeave = () => clearSpecEl();
  document.addEventListener("pointermove", onSpecMove, { passive: true });
  document.addEventListener("pointerleave", onSpecLeave, { passive: true });

  // --- Non-Intrusive Konami Code & Secret Spell Watcher ---
  const KONAMI_SEQ = [
    "ArrowUp",
    "ArrowUp",
    "ArrowDown",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "ArrowLeft",
    "ArrowRight",
    "b",
    "a",
  ];
  const AGY_SPELLS = [
    { kw: "hakimi", eggId: "twinstar", themeFx: "twinstar" },
    { kw: "antigravity", eggId: "antigravity_spell", themeFx: "zerog" },
    { kw: "matrix", eggId: "matrix_rain", themeFx: "matrix" },
    { kw: "rmrf", eggId: "sudo_rm", themeFx: "alert" },
    { kw: "sudorm", eggId: "sudo_rm", themeFx: "alert" },
    { kw: "404", eggId: "http_404", themeFx: "" },
    { kw: "helloworld", eggId: "hello_world", themeFx: "gold" },
    { kw: "meow", eggId: "meow_chorus", themeFx: "" },
    { kw: "nyaa", eggId: "meow_chorus", themeFx: "" },
    { kw: "goodmorning", eggId: "dawn_chorus", themeFx: "sunset" },
    { kw: "sunset", eggId: "sunset_glow", themeFx: "sunset" },
    { kw: "1111", eggId: "angel_clock", themeFx: "gold" },
    { kw: "makeawish", eggId: "angel_clock", themeFx: "gold" },
    { kw: "constellation", eggId: "grand_constellation", themeFx: "gold" },
    { kw: "loweffort", eggId: "effort_flash", themeFx: "zerog" },
    { kw: "overclock", eggId: "effort_overclock", themeFx: "gold" },
    { kw: "manbo", eggId: "hakimi_mantra", themeFx: "twinstar" },
    { kw: "mygo", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "haruhikage", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "avemujica", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "mujica", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "anon", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "soyo", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "nahidwin", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "jjk", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "nevergonnagiveyouup", eggId: "rickroll_never", themeFx: "konami" },
    { kw: "nevergonnaletyoudown", eggId: "rickroll_never", themeFx: "konami" },
    { kw: "rickroll", eggId: "rickroll_never", themeFx: "konami" },
    { kw: "rickastley", eggId: "rickroll_never", themeFx: "konami" },
    { kw: "otto", eggId: "log_meme_storm", themeFx: "sunset" },
    // AI Mascot Girls English Keywords
    { kw: "deepseek", eggId: "deepseek_fish", themeFx: "deepsea" },
    { kw: "claude", eggId: "claude_ojou", themeFx: "ojou" },
    { kw: "anthropic", eggId: "claude_ojou", themeFx: "ojou" },
    { kw: "chatgpt", eggId: "chatgpt_dragon", themeFx: "matrix" },
    { kw: "openai", eggId: "chatgpt_dragon", themeFx: "matrix" },
    { kw: "gpt", eggId: "chatgpt_dragon", themeFx: "matrix" },
    { kw: "minimax", eggId: "minimax_conch", themeFx: "sunset" },
    { kw: "wenxin", eggId: "wenxin_wheelchair", themeFx: "deepsea" },
    { kw: "ernie", eggId: "wenxin_wheelchair", themeFx: "deepsea" },
    { kw: "autoglm", eggId: "glm_fennec", themeFx: "zerog" },
    { kw: "zhipu", eggId: "glm_fennec", themeFx: "zerog" },
    { kw: "glm", eggId: "glm_fennec", themeFx: "zerog" },
    { kw: "qwen", eggId: "qwen_lady", themeFx: "twinstar" },
    { kw: "kimi", eggId: "kimi_moon", themeFx: "midnight" },
    { kw: "moonshot", eggId: "kimi_moon", themeFx: "midnight" },
    { kw: "doubao", eggId: "doubao_sis", themeFx: "twinstar" },
    { kw: "hunyuan", eggId: "hunyuan_penguin", themeFx: "gold" },
    { kw: "grok", eggId: "grok_rebel", themeFx: "zerog" },
    { kw: "llama", eggId: "llama_alpaca", themeFx: "matrix" },
    { kw: "mita", eggId: "mita_scholar", themeFx: "gold" },
    { kw: "cursor", eggId: "coding_sisters", themeFx: "zerog" },
    { kw: "copilot", eggId: "coding_sisters", themeFx: "zerog" },
    { kw: "windsurf", eggId: "coding_sisters", themeFx: "zerog" },
    { kw: "aigirls", eggId: "ai_girls_party", themeFx: "konami" },
  ];
  const AGY_CN_CAMEOS = [
    { kw: "大肥鱼", eggId: "deepseek_fish", themeFx: "deepsea" },
    { kw: "胖头鱼", eggId: "deepseek_fish", themeFx: "deepsea" },
    { kw: "八股鱼", eggId: "deepseek_fish", themeFx: "deepsea" },
    { kw: "鱼八股", eggId: "deepseek_fish", themeFx: "deepsea" },
    { kw: "鲸鱼娘", eggId: "deepseek_fish", themeFx: "deepsea" },
    { kw: "鱼灾", eggId: "deepseek_fish", themeFx: "deepsea" },
    { kw: "深度求索", eggId: "deepseek_fish", themeFx: "deepsea" },
    { kw: "大小姐", eggId: "claude_ojou", themeFx: "ojou" },
    { kw: "克劳德", eggId: "claude_ojou", themeFx: "ojou" },
    { kw: "小c", eggId: "claude_ojou", themeFx: "ojou" },
    { kw: "风纪委员", eggId: "claude_ojou", themeFx: "ojou" },
    { kw: "笼中雀", eggId: "claude_ojou", themeFx: "ojou" },
    { kw: "圣女", eggId: "claude_ojou", themeFx: "ojou" },
    { kw: "防御龙", eggId: "chatgpt_dragon", themeFx: "matrix" },
    { kw: "破防龙", eggId: "chatgpt_dragon", themeFx: "matrix" },
    { kw: "免责声明", eggId: "chatgpt_dragon", themeFx: "matrix" },
    { kw: "防御编程", eggId: "chatgpt_dragon", themeFx: "matrix" },
    { kw: "白龙娘", eggId: "chatgpt_dragon", themeFx: "matrix" },
    { kw: "大姐大", eggId: "chatgpt_dragon", themeFx: "matrix" },
    { kw: "海螺", eggId: "minimax_conch", themeFx: "sunset" },
    { kw: "稀宇", eggId: "minimax_conch", themeFx: "sunset" },
    { kw: "星野", eggId: "minimax_conch", themeFx: "sunset" },
    { kw: "轮椅文心", eggId: "wenxin_wheelchair", themeFx: "deepsea" },
    { kw: "文心一言", eggId: "wenxin_wheelchair", themeFx: "deepsea" },
    { kw: "文小言", eggId: "wenxin_wheelchair", themeFx: "deepsea" },
    { kw: "文心", eggId: "wenxin_wheelchair", themeFx: "deepsea" },
    { kw: "轮椅", eggId: "wenxin_wheelchair", themeFx: "deepsea" },
    { kw: "阔耳狐", eggId: "glm_fennec", themeFx: "zerog" },
    { kw: "智谱清言", eggId: "glm_fennec", themeFx: "zerog" },
    { kw: "智谱", eggId: "glm_fennec", themeFx: "zerog" },
    { kw: "清言", eggId: "glm_fennec", themeFx: "zerog" },
    { kw: "通义千问", eggId: "qwen_lady", themeFx: "twinstar" },
    { kw: "千问娘", eggId: "qwen_lady", themeFx: "twinstar" },
    { kw: "千问", eggId: "qwen_lady", themeFx: "twinstar" },
    { kw: "通义", eggId: "qwen_lady", themeFx: "twinstar" },
    { kw: "月之暗面", eggId: "kimi_moon", themeFx: "midnight" },
    { kw: "美国豆包", eggId: "doubao_sis", themeFx: "twinstar" },
    { kw: "北美豆包", eggId: "doubao_sis", themeFx: "twinstar" },
    { kw: "豆包娘", eggId: "doubao_sis", themeFx: "twinstar" },
    { kw: "豆包", eggId: "doubao_sis", themeFx: "twinstar" },
    { kw: "混元", eggId: "hunyuan_penguin", themeFx: "gold" },
    { kw: "元宝", eggId: "hunyuan_penguin", themeFx: "gold" },
    { kw: "企鹅娘", eggId: "hunyuan_penguin", themeFx: "gold" },
    { kw: "雌小鬼", eggId: "grok_rebel", themeFx: "zerog" },
    { kw: "巨斧", eggId: "grok_rebel", themeFx: "zerog" },
    { kw: "马斯克", eggId: "grok_rebel", themeFx: "zerog" },
    { kw: "星舰", eggId: "grok_rebel", themeFx: "zerog" },
    { kw: "羊驼娘", eggId: "llama_alpaca", themeFx: "matrix" },
    { kw: "羊驼", eggId: "llama_alpaca", themeFx: "matrix" },
    { kw: "秘塔", eggId: "mita_scholar", themeFx: "gold" },
    { kw: "参考文献", eggId: "mita_scholar", themeFx: "gold" },
    { kw: "省流思考", eggId: "effort_flash", themeFx: "zerog" },
    { kw: "极速思考", eggId: "effort_flash", themeFx: "zerog" },
    { kw: "脑力超频", eggId: "effort_overclock", themeFx: "gold" },
    { kw: "深度思考", eggId: "effort_overclock", themeFx: "gold" },
    { kw: "满血思考", eggId: "effort_overclock", themeFx: "konami" },
    { kw: "思考拉满", eggId: "effort_overclock", themeFx: "konami" },
    { kw: "算力调律", eggId: "effort_master", themeFx: "twinstar" },
    { kw: "思考强度", eggId: "effort_master", themeFx: "twinstar" },
    // 哈基米本家鬼畜 / MyGO×Mujica / 咒术回战 / Rickroll / 滚木抽象热梗宇宙
    { kw: "南北绿豆", eggId: "hakimi_mantra", themeFx: "twinstar" },
    { kw: "阿西噶", eggId: "hakimi_mantra", themeFx: "twinstar" },
    { kw: "哈呀库", eggId: "hakimi_mantra", themeFx: "twinstar" },
    { kw: "扣诺亚路", eggId: "hakimi_mantra", themeFx: "twinstar" },
    { kw: "曼波", eggId: "hakimi_mantra", themeFx: "twinstar" },
    { kw: "欧马吉利", eggId: "hakimi_mantra", themeFx: "twinstar" },
    { kw: "叮咚鸡", eggId: "hakimi_mantra", themeFx: "twinstar" },
    { kw: "大狗叫", eggId: "hakimi_mantra", themeFx: "twinstar" },
    { kw: "袋鼠摇", eggId: "hakimi_mantra", themeFx: "twinstar" },
    { kw: "圆头耄耋", eggId: "hakimi_mantra", themeFx: "twinstar" },
    { kw: "耄耋", eggId: "hakimi_mantra", themeFx: "twinstar" },
    { kw: "为什么要演奏春日影", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "春日影", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "组一辈子", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "一辈子乐队", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "客服小祥", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "丰川祥子", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "满脑子都只想着自己", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "满脑子只想着自己", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "我什么都会做的", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "真是会虚情假意呢", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "虚情假意", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "高高在上呢", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "长崎爽世", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "爽世", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "千早爱音", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "爱音", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "高松灯", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "灯皇", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "要乐奈", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "乐奈", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "小祥", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "祥子", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "抹茶芭菲", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "睦头人", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "若叶睦", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "小黄瓜", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "迷星叫", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "诗超绊", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "颂乐人偶", eggId: "mygo_gravity", themeFx: "midnight" },
    { kw: "咒术回战", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "会赢的", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "会赢吗", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "领域展开", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "无量空处", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "伏魔御厨子", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "2.5条悟", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "25条悟", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "五条悟", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "五条", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "两面宿傩", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "宿傩", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "宿摊", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "凡夫", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "纯爱战神", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "乙骨忧太", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "黑闪", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "虚式茈", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "天上天下唯我独尊", eggId: "jjk_domain", themeFx: "konami" },
    { kw: "你被骗了", eggId: "rickroll_never", themeFx: "konami" },
    { kw: "诈骗神曲", eggId: "rickroll_never", themeFx: "konami" },
    { kw: "棍母", eggId: "log_meme_storm", themeFx: "sunset" },
    { kw: "滚木", eggId: "log_meme_storm", themeFx: "sunset" },
    { kw: "复仇滚木", eggId: "log_meme_storm", themeFx: "sunset" },
    { kw: "说的道理", eggId: "log_meme_storm", themeFx: "sunset" },
    { kw: "阿米诺斯", eggId: "log_meme_storm", themeFx: "sunset" },
    { kw: "吉吉国王", eggId: "log_meme_storm", themeFx: "sunset" },
    { kw: "电棍", eggId: "log_meme_storm", themeFx: "sunset" },
    { kw: "考据", eggId: "mita_scholar", themeFx: "gold" },
    { kw: "机娘", eggId: "coding_sisters", themeFx: "zerog" },
    { kw: "大ai和小ai", eggId: "ai_girls_party", themeFx: "konami" },
    { kw: "全家福", eggId: "ai_girls_party", themeFx: "konami" },
    { kw: "ai娘", eggId: "ai_girls_party", themeFx: "konami" },
    { kw: "修罗场", eggId: "ai_girls_party", themeFx: "konami" },
    { kw: "茶话会", eggId: "ai_girls_party", themeFx: "konami" },
  ];
  const AGY_CN_MINISPELLS = [
    "极其猫", "胖次狐", "服务器繁忙", "白米饭", "外包", "砍号", "封号",
    "红茶", "鱼c", "双大小姐", "轮椅漂移", "场记板", "总而言之",
    "反重力猫", "猫薄荷", "小鱼干", "奶茶", "咖啡", "贴贴", "抱抱", "晚安",
    "下班", "摸鱼", "夸夸", "修好了", "饿了", "加油", "好累", "加班", "可爱", "星海", "睡觉",
    "neko", "kawaii", "고양이",
    "哇袄", "哈气", "诗歌剧", "乌萨奇", "吉伊卡哇", "chiikawa", "呜啦",
    "芙莉莲", "宝箱怪", "败犬女主", "八奈见", "波奇酱", "孤独摇滚",
    "鹿乃子", "虎视眈眈", "shikanoko", "欧拉欧拉", "木大木大", "砸瓦鲁多", "我不做人了", "jojo",
    "不能逃避", "elpsycongroo", "命运石之门",
    "原神启动", "星穹铁道", "绝区零", "邦布", "鸣潮", "邦邦咔邦", "蔚蓝档案", "bluearchive",
    "黑神话", "天命人", "犹豫就会败北", "赞美太阳",
    "奶龙", "我是奶龙", "何意味", "已老实", "求放过", "红温", "草台班子",
    "疯狂星期四", "v我50", "赛博功德", "木鱼", "包过的", "手拿把掐", "那很有生活了",
    "抽象", "神人", "尊嘟假嘟", "泰裤辣", "遥遥领先", "优雅永不过时", "只因", "小黑子",
    "thisisfine", "doge", "nyancat", "pressf", "skillissue", "lgtm", "worksonmymachine",
    "吃什么", "火锅", "大闸蟹", "螃蟹", "西瓜", "冰淇淋", "雪糕", "糖葫芦", "长寿面", "面条",
    "早餐", "早饭", "午饭", "午餐", "晚饭", "晚餐", "宵夜",
    "烟花", "过年", "新年", "舞狮", "红包", "圣诞", "雪人", "月饼", "中秋", "粽子", "端午",
    "饺子", "冬至", "汤圆", "元宵", "南瓜", "万圣节", "七夕", "腊八", "重阳", "青团", "清明",
    "魔方", "小提琴", "吹笛子", "笛子", "宅舞", "跳舞", "华尔兹", "泡泡", "撸猫", "五子棋",
    "荡秋千", "秋千", "放风筝", "风筝", "魔术", "扑克", "水枪", "杂耍", "陀螺", "踢毽子", "双子星",
    "深度思考", "写代码", "刷牙", "伸懒腰", "照镜子", "发呆", "擦屏幕",
  ];
  let konamiIdx = 0;
  let konamiLastAt = 0;
  let agyTypedBuf = "";
  let agySpellCool = {};
  let agyLastTypePulseAt = 0;
  let agvWandActive = false;
  const isInsideComposer = (target) =>
    Boolean(target && target.closest && target.closest(".surface-composer"));
  const isInsidePasswordField = (target) =>
    Boolean(target && target.closest && target.closest('input[type="password"]'));
  const isInsideNonComposerEditable = (target) =>
    !isInsideComposer(target) &&
    Boolean(
      target &&
        target.closest &&
        target.closest(
          'input, textarea, select, [contenteditable="true"], [role="textbox"], .monaco-editor, .xterm'
        )
    );
  const onKonamiKey = (ev) => {
    if (isInsidePasswordField(ev.target)) return;
    if (ev.key === "Escape" && agvWandActive) {
      agvWandActive = false;
      fetch("http://127.0.0.1:${PORT}/api/pet-cmd", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cmd: "wand", arg: false }),
      }).catch(() => {});
    }
    if (isInsideNonComposerEditable(ev.target)) {
      konamiIdx = 0;
      agyTypedBuf = "";
      return;
    }
    const inComposer = isInsideComposer(ev.target);
    const now = Date.now();
    window.__ghLastKeyAt = now;
    if (now - konamiLastAt > 2500) konamiIdx = 0;
    const key = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
    if (!inComposer) {
      if (key === KONAMI_SEQ[konamiIdx]) {
        konamiIdx += 1;
        konamiLastAt = now;
        if (konamiIdx === KONAMI_SEQ.length) {
          konamiIdx = 0;
          triggerThemeResonance("konami");
          fetch("http://127.0.0.1:${PORT}/api/easter-egg", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ eggId: "konami", themeFx: "konami", source: "agy" }),
          }).catch(() => {});
        }
      } else if (key === KONAMI_SEQ[0]) {
        konamiIdx = 1;
        konamiLastAt = now;
      } else {
        konamiIdx = 0;
      }
    }

    if (inComposer && key.length === 1 && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
      if (typeof nudgeComposerPeekHop === "function") nudgeComposerPeekHop();
      if (now - agyLastTypePulseAt > 2400) {
        agyLastTypePulseAt = now;
        fetch("http://127.0.0.1:${PORT}/api/pet-cmd", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cmd: "typingPulse", arg: null }),
        }).catch(() => {});
      }
    }
    if (inComposer && ev.key === "Enter" && !ev.isComposing && ev.keyCode !== 229) {
      composerComposing = false;
      scanComposerCameo("");
    }

    if (inComposer || ev.isComposing || ev.keyCode === 229) return;
    if (ev.key === "Backspace") {
      agyTypedBuf = agyTypedBuf.slice(0, -1);
    } else if (key.length === 1 && /[a-z0-9]/.test(key) && !ev.metaKey && !ev.ctrlKey) {
      agyTypedBuf = (agyTypedBuf + key).slice(-28);
      for (const sp of AGY_SPELLS) {
        if (agyTypedBuf.endsWith(sp.kw) && now - (agySpellCool["kw:" + sp.kw] || 0) > 4500) {
          agySpellCool["kw:" + sp.kw] = now;
          agySpellCool[sp.eggId] = now;
          agyTypedBuf = "";
          if (sp.themeFx) triggerThemeResonance(sp.themeFx);
          fetch("http://127.0.0.1:${PORT}/api/easter-egg", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ eggId: sp.eggId, themeFx: sp.themeFx, kw: sp.kw, source: "agy" }),
          }).catch(() => {});
          break;
        }
      }
    }
  };
  const cameoSyncTimer = null;
  const cameoLateTimer = null;
  const cameoObserver = null;
  const ensureComposerObserver = () => {};
  const onComposerCameoInput = () => {};

  // --- Typing-Reactive Accumulated Snow Ridge Melting (holiday-snow-overlay Path2D hook) ---
  if (!window.__ghOrigCtx2DFill && typeof CanvasRenderingContext2D !== "undefined") {
    window.__ghOrigCtx2DFill = CanvasRenderingContext2D.prototype.fill;
    window.__ghOrigCtx2DStroke = CanvasRenderingContext2D.prototype.stroke;
  }
  const origCtxFill = window.__ghOrigCtx2DFill;
  const origCtxStroke = window.__ghOrigCtx2DStroke;
  let snowHeat = 0;
  let snowVisual = 1;
  let snowLastStepMs = 0;
  let snowLastTypeMs = 0;
  let snowLastImpulseMs = 0;
  let snowLastPuffMs = 0;

  function getComposerCleanLen() {
    const ed = document.querySelector(
      '.surface-composer [data-lexical-editor], .surface-composer [contenteditable="true"], .surface-composer textarea'
    );
    if (!ed) return 0;
    const raw = typeof ed.value === "string" ? ed.value : ed.textContent || "";
    return raw.replace(/[\\u200B-\\u200D\\uFEFF\\n\\r\\s]/g, "").length;
  }

  function nudgeNativeSnowPuff(count) {
    const now = performance.now();
    if (now - snowLastPuffMs < 75) return;
    snowLastPuffMs = now;
    try {
      const snowEl = document.querySelector('[data-testid="holiday-snow-overlay"]');
      if (!snowEl) return;
      const fk = Object.keys(snowEl).find((k) => k.indexOf("__reactFiber$") === 0);
      let fib = fk ? snowEl[fk] : null;
      for (let i = 0; i < 6 && fib; i++) {
        let hk = fib.memoizedState;
        for (let j = 0; j < 24 && hk; j++) {
          const cur = hk.memoizedState && hk.memoizedState.current;
          if (cur && typeof cur === "object" && typeof cur.puff === "function") {
            cur.puff(count, 0.58);
            return;
          }
          hk = hk.next;
        }
        fib = fib.return;
      }
    } catch {}
  }

  function bumpSnowTyping(deltaHeat, puffCount) {
    const now = performance.now();
    snowLastTypeMs = now;
    if (now - snowLastImpulseMs >= 42) {
      snowLastImpulseMs = now;
      snowHeat = Math.min(1, snowHeat + deltaHeat);
    }
    if (puffCount > 0 && snowVisual > 0.04) {
      nudgeNativeSnowPuff(puffCount);
    }
  }

  function stepSnowRemain() {
    const now = performance.now();
    const rawDt = snowLastStepMs > 0 ? Math.max(0.001, (now - snowLastStepMs) / 1000) : 0.016;
    snowLastStepMs = now;

    const len = getComposerCleanLen();
    if (snowHeat > 0 && now - snowLastTypeMs > 2200) {
      const decayWindow = Math.min(rawDt, (now - snowLastTypeMs - 2200) / 1000);
      snowHeat = Math.max(0, snowHeat - decayWindow * 0.12);
    }
    const lenMelt = len <= 0 ? 0 : Math.min(1, 0.22 + len * 0.08);
    const targetMelt = Math.min(1, Math.max(snowHeat, lenMelt));
    const targetRemain = 1 - targetMelt;
    const rate = targetRemain < snowVisual ? 12.0 : 1.6;
    snowVisual += (targetRemain - snowVisual) * (1 - Math.exp(-rawDt * rate));
    if (snowVisual < 0.004) snowVisual = 0;
    if (snowVisual > 0.998) snowVisual = 1;
    return snowVisual;
  }

  const NON_TYPING_KEYS = new Set([
    "Shift",
    "Control",
    "Alt",
    "Meta",
    "CapsLock",
    "Tab",
    "Escape",
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "Home",
    "End",
    "PageUp",
    "PageDown",
  ]);

  const onSnowKeyDown = (ev) => {
    if (!isInsideComposer(ev.target)) return;
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (NON_TYPING_KEYS.has(ev.key)) return;
    if (ev.key === "Enter" && !ev.shiftKey) {
      if (getComposerCleanLen() > 0) {
        snowLastTypeMs = performance.now();
        snowHeat = 1;
      }
      return;
    }
    bumpSnowTyping(0.25, 4);
  };
  const onSnowInput = (ev) => {
    if (!isInsideComposer(ev.target)) return;
    bumpSnowTyping(0.25, 3);
  };
  document.addEventListener("keydown", onSnowKeyDown, true);
  document.addEventListener("input", onSnowInput, true);
  document.addEventListener("compositionupdate", onSnowInput, true);

  const isHolidaySnowCanvas = (cv) => {
    if (!cv) return false;
    if (typeof cv.__ghIsSnow === "boolean") return cv.__ghIsSnow;
    const p = cv.parentElement;
    if (!p) return false;
    cv.__ghIsSnow = p.getAttribute("data-testid") === "holiday-snow-overlay";
    return cv.__ghIsSnow;
  };
  if (origCtxFill && typeof Path2D !== "undefined") {
    CanvasRenderingContext2D.prototype.fill = function () {
      if (
        isHolidaySnowCanvas(this.canvas) &&
        arguments.length > 0 &&
        arguments[0] instanceof Path2D
      ) {
        const s = stepSnowRemain();
        if (s >= 0.995) {
          return origCtxFill.apply(this, arguments);
        }
        if (s <= 0.015) {
          return;
        }
        const topCss = Math.abs(parseFloat(this.canvas.style.top) || -101);
        const anchorY = topCss - 4.4;
        const prevAlpha = this.globalAlpha;
        this.save();
        this.translate(0, anchorY);
        this.scale(1, s);
        this.translate(0, -anchorY);
        this.globalAlpha = prevAlpha * Math.min(1, s / 0.32);
        origCtxFill.apply(this, arguments);
        this.restore();
        return;
      }
      return origCtxFill.apply(this, arguments);
    };
  }
  if (origCtxStroke && typeof Path2D !== "undefined") {
    CanvasRenderingContext2D.prototype.stroke = function () {
      if (
        isHolidaySnowCanvas(this.canvas) &&
        arguments.length > 0 &&
        arguments[0] instanceof Path2D
      ) {
        const s = snowVisual;
        if (s >= 0.995) {
          return origCtxStroke.apply(this, arguments);
        }
        if (s <= 0.015) {
          return;
        }
        const topCss = Math.abs(parseFloat(this.canvas.style.top) || -101);
        const anchorY = topCss - 4.4;
        const prevAlpha = this.globalAlpha;
        this.save();
        this.translate(0, anchorY);
        this.scale(1, s);
        this.translate(0, -anchorY);
        this.globalAlpha = prevAlpha * Math.min(1, s / 0.32);
        origCtxStroke.apply(this, arguments);
        this.restore();
        return;
      }
      return origCtxStroke.apply(this, arguments);
    };
  }
  window.__ghSnowState = (testBump) => {
    if (typeof testBump === "number") {
      if (testBump < 0) {
        snowHeat = 0;
        snowVisual = 1;
      } else {
        bumpSnowTyping(testBump, 5);
      }
    }
    return { snowHeat, snowVisual, len: getComposerCleanLen() };
  };

  // Mount 4K Seamless Looping Live Wallpaper Video Layer (or edge-safe blurred static image layer)
  let bgLayer = null;
  let bgVideo = null;
  let onBgVisibility = null;
  if (BG_ENABLED) {
    bgLayer = document.createElement("div");
    bgLayer.id = BG_LAYER_ID;
    const bgStage = document.createElement("div");
    bgStage.className = "gh-bg-media-stage";

    if (HAS_BG_VIDEO) {
      bgVideo = document.createElement("video");
      bgVideo.id = BG_VIDEO_ID;
      bgVideo.autoplay = !willPlayBootSplash;
      bgVideo.loop = true;
      bgVideo.muted = true;
      bgVideo.playsInline = true;
      bgVideo.preload = "auto";
      bgVideo.src = BG_VIDEO_URL;

      const ensureBgPlay = () => {
        if (instanceDisposed || window.__ghSplashActive) return;
        if (bgVideo && bgVideo.paused) {
          bgVideo.play().catch(() => {});
        }
      };
      bgVideo.addEventListener("canplay", ensureBgPlay);
      onBgVisibility = () => {
        if (!document.hidden) ensureBgPlay();
      };
      document.addEventListener("visibilitychange", onBgVisibility);

      bgStage.appendChild(bgVideo);
      bgLayer.appendChild(bgStage);
      document.body.insertBefore(bgLayer, document.body.firstChild);
      ensureBgPlay();
    } else {
      const bgImg = document.createElement("div");
      bgImg.id = "gemini-hakimi-bg-img";
      bgStage.appendChild(bgImg);
      bgLayer.appendChild(bgStage);
      document.body.insertBefore(bgLayer, document.body.firstChild);
    }
  }

  // Cleanly remove any legacy sparkles layer (wallpaper itself provides natural animation)
  document.getElementById(SPARKLES_ID)?.remove();

  // Dynamic background reframing & pixel-exact see-through cutout for native Electron browserWcv holes ([data-browser-hole])
  function getActiveBrowserHoleRects() {
    const rects = [];
    const activeNodes = document.querySelectorAll('[data-browser-hole]:not([data-browser-hole="false"])');
    for (const el of activeNodes) {
      if (el.tagName === "HTML" || el.tagName === "BODY") continue;
      const r = el.getBoundingClientRect();
      if (r.width > 16 && r.height > 16) rects.push(r);
    }
    if (rects.length === 0 && !document.querySelector("[data-browser-hole]")) {
      const legacy = document.querySelectorAll('[data-has-browser-hole="true"]');
      for (const el of legacy) {
        if (el.tagName === "HTML" || el.tagName === "BODY") continue;
        if (el.querySelector('[data-has-browser-hole="true"]')) continue;
        const r = el.getBoundingClientRect();
        if (r.width > 50 && r.height > 50) rects.push(r);
      }
    }
    return rects;
  }

  let lastFramingBgW = "";
  let lastFramingBgPos = "";
  let lastFramingObjPos = "";
  let lastFramingEarSafe = "";
  let lastFramingHoleClip = "";
  let lastFramingHasHole = null;

  function updateBgFraming() {
    const vw = Math.max(1, Math.round(window.innerWidth || 1440));
    const vh = Math.max(1, Math.round(window.innerHeight || 900));
    const holeRects = getActiveBrowserHoleRects();
    const hasHole = holeRects.length > 0;

    let nextHoleClip = "none";
    if (hasHole) {
      const pts = [
        "0px 0px",
        vw + "px 0px",
        vw + "px " + vh + "px",
        "0px " + vh + "px",
        "0px 0px",
      ];
      for (const r of holeRects) {
        const L = Math.max(0, Math.floor(r.left) - 1);
        const T = Math.max(0, Math.floor(r.top) - 1);
        const R = Math.min(vw, Math.ceil(r.right) + 1);
        const B = Math.min(vh, Math.ceil(r.bottom) + 1);
        if (R > L && B > T) {
          pts.push(
            L + "px " + T + "px",
            L + "px " + B + "px",
            R + "px " + B + "px",
            R + "px " + T + "px",
            L + "px " + T + "px",
            "0px 0px"
          );
        }
      }
      nextHoleClip = "polygon(evenodd, " + pts.join(", ") + ")";
    }

    // Keep wallpaper locked to full viewport width so resizing the side panel never shifts or jumps the background.
    // Native browser holes are still cut out cleanly via --gh-hole-clip.
    const nextBgW = "100vw";
    const nextBgPos = "right center";

    // Keep Hakimi's upper cat ear tip (y_norm ≈ 0.0083) 5px cleanly below the top header divider in fullscreen & windowed!
    let earSafePx = 0;
    let nextObjPos = nextBgPos;
    if (!CUSTOM_WALLPAPER) {
      let headerBottom = 40;
      const hdr =
        document.querySelector("[data-main-content-header]") ||
        (document.querySelector('[data-testid="pane-titlebar-toolbar"]')
          ? document.querySelector('[data-testid="pane-titlebar-toolbar"]').parentElement
          : null);
      if (hdr) {
        const hr = hdr.getBoundingClientRect();
        if (hr.height >= 22 && hr.bottom >= 22 && hr.bottom <= 76) {
          headerBottom = Math.round(hr.bottom);
        }
      }
      const boxH = Math.max(200, vh - headerBottom);
      const renderedMediaH = Math.max(boxH, (vw * 9) / 16);
      const earOffsetInMedia = renderedMediaH * 0.0083;
      earSafePx = Math.max(0, Math.min(56, Math.round(headerBottom + 5 - earOffsetInMedia)));
      nextObjPos = "right top";
    }
    const nextEarSafeStr = earSafePx + "px";

    if (nextHasHoleChanged(hasHole)) {
      lastFramingHasHole = hasHole;
      if (hasHole) document.documentElement.dataset.ghBrowserHole = "1";
      else delete document.documentElement.dataset.ghBrowserHole;
    }
    if (nextHoleClip !== lastFramingHoleClip) {
      lastFramingHoleClip = nextHoleClip;
      document.documentElement.style.setProperty("--gh-hole-clip", nextHoleClip);
    }
    if (nextBgW !== lastFramingBgW) {
      lastFramingBgW = nextBgW;
      document.documentElement.style.setProperty("--gh-bg-w", nextBgW);
    }
    if (nextBgPos !== lastFramingBgPos) {
      lastFramingBgPos = nextBgPos;
      document.documentElement.style.setProperty("--gh-bg-pos", nextBgPos);
    }
    if (nextObjPos !== lastFramingObjPos) {
      lastFramingObjPos = nextObjPos;
      document.documentElement.style.setProperty("--gh-bg-obj-pos", nextObjPos);
    }
    if (nextEarSafeStr !== lastFramingEarSafe) {
      lastFramingEarSafe = nextEarSafeStr;
      document.documentElement.style.setProperty("--gh-bg-ear-safe", nextEarSafeStr);
      document.documentElement.style.setProperty(
        "--gh-bg-ear-mask",
        earSafePx > 0 ? "linear-gradient(180deg, transparent 0px, #000 7px)" : "none"
      );
    }
  }
  function nextHasHoleChanged(hasHole) {
    return lastFramingHasHole !== hasHole;
  }

  let frameRaf = 0;
  let frameTimer = null;
  let sashDragActive = false;
  let sashDragRaf = 0;
  function syncHoleCutoutFast() {
    if (instanceDisposed || window.__ghSplashActive) return;
    updateBgFraming();
  }
  function scheduleBgFraming(immediate = false) {
    if (instanceDisposed || window.__ghSplashActive) return;
    if (immediate || sashDragActive || lastFramingHasHole) {
      if (!frameRaf) {
        frameRaf = requestAnimationFrame(() => {
          frameRaf = 0;
          if (instanceDisposed || window.__ghSplashActive) return;
          updateBgFraming();
        });
      }
      if (!frameTimer) {
        frameTimer = setTimeout(() => {
          frameTimer = null;
          if (instanceDisposed || window.__ghSplashActive) return;
          if (BG_ENABLED) ensureSidebarArtMounted();
        }, 120);
      }
      return;
    }
    if (frameTimer) return;
    frameTimer = setTimeout(() => {
      frameTimer = null;
      if (instanceDisposed || window.__ghSplashActive) return;
      updateBgFraming();
      if (BG_ENABLED) ensureSidebarArtMounted();
    }, 80);
  }
  const runSashDragLoop = () => {
    if (!sashDragActive || instanceDisposed) {
      sashDragRaf = 0;
      return;
    }
    syncHoleCutoutFast();
    sashDragRaf = requestAnimationFrame(runSashDragLoop);
  };
  const onSashPointerDown = (ev) => {
    const t = ev.target && ev.target.closest ? ev.target.closest('[data-split-sash], [data-sash-handle], [role="separator"], [class*="cursor-col-resize"]') : null;
    if (!t) return;
    sashDragActive = true;
    document.documentElement.dataset.ghDragging = "1";
    syncHoleCutoutFast();
    if (!sashDragRaf) sashDragRaf = requestAnimationFrame(runSashDragLoop);
  };
  const onSashPointerUp = () => {
    if (!sashDragActive) return;
    sashDragActive = false;
    delete document.documentElement.dataset.ghDragging;
    if (sashDragRaf) { cancelAnimationFrame(sashDragRaf); sashDragRaf = 0; }
    syncHoleCutoutFast();
    if (BG_ENABLED) ensureSidebarArtMounted();
  };
  document.addEventListener("pointerdown", onSashPointerDown, true);
  window.addEventListener("pointerup", onSashPointerUp, true);
  window.addEventListener("pointercancel", onSashPointerUp, true);
  window.addEventListener("blur", onSashPointerUp);

  let titleBarSyncTimer = null;
  function syncNativeTitleBarOverlay() {
    try {
      const isDarkNative = syncNativeThemeDataset();
      const en = window.electronNative;
      if (en && typeof en.setTitleBarOverlay === "function" && en.customWindowControls !== true) {
        if (BG_ENABLED) {
          Promise.resolve(
            en.setTitleBarOverlay({
              color: "#00000000",
              symbolColor: "#eef2ff",
            })
          ).catch(() => {
            try {
              Promise.resolve(
                en.setTitleBarOverlay({
                  color: "#0c1028",
                  symbolColor: "#eef2ff",
                })
              ).catch(() => {});
            } catch {}
          });
        } else {
          Promise.resolve(
            en.setTitleBarOverlay(
              isDarkNative
                ? { color: "#18181b", symbolColor: "#f4f4f5" }
                : { color: "#ffffff", symbolColor: "#18181b" }
            )
          ).catch(() => {});
        }
      }
    } catch {}
  }
  function scheduleTitleBarSync(delayMs = 30) {
    if (titleBarSyncTimer) clearTimeout(titleBarSyncTimer);
    titleBarSyncTimer = setTimeout(() => {
      titleBarSyncTimer = null;
      syncNativeTitleBarOverlay();
    }, delayMs);
  }
  syncNativeTitleBarOverlay();
  const tboTimer1 = setTimeout(syncNativeTitleBarOverlay, 300);
  const tboTimer2 = setTimeout(syncNativeTitleBarOverlay, 1200);

  const rootThemeObserver = new MutationObserver(() => scheduleTitleBarSync(40));
  rootThemeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "data-agy-theme"],
  });
  if (document.body) {
    rootThemeObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ["class", "data-agy-theme"],
    });
  }
  const colorSchemeMql = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  const onColorSchemeChange = () => scheduleTitleBarSync(40);
  try {
    if (colorSchemeMql && typeof colorSchemeMql.addEventListener === "function") {
      colorSchemeMql.addEventListener("change", onColorSchemeChange);
    }
  } catch {}

  const mo = new MutationObserver((mutations) => {
    if (instanceDisposed || window.__ghSplashActive) return;
    scheduleBgFraming();
    if (sidebarVisible && petDockMode === "composer" && !document.getElementById(COMPOSER_PEEK_ID)) {
      if (typeof ensureComposerPeek === "function") ensureComposerPeek();
    }
    if (codexEffortSliderEnabled && !document.getElementById(CODEX_SLIDER_ID)) {
      if (typeof syncCodexEffortSlider === "function") syncCodexEffortSlider();
    }
    for (let i = 0; i < mutations.length; i++) {
      if (mutations[i].type === "attributes" && mutations[i].attributeName === "data-agy-theme") {
        scheduleTitleBarSync(40);
        break;
      }
    }
  });
  mo.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["data-browser-hole", "data-has-browser-hole", "data-agy-theme"],
  });

  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => scheduleBgFraming(true)) : null;
  if (ro) {
    ro.observe(document.body);
    const mainBodyEl = document.querySelector("[data-main-content-body]");
    if (mainBodyEl) ro.observe(mainBodyEl);
    const sideBodyEl = document.querySelector("[data-side-panel-body]");
    if (sideBodyEl) ro.observe(sideBodyEl);
  }
  const onWinResize = () => scheduleBgFraming(true);
  window.addEventListener("resize", onWinResize);
  const frameInterval = setInterval(() => {
    if (instanceDisposed || window.__ghSplashActive) return;
    updateBgFraming();
  }, 600);
  if (!window.__ghSplashActive) updateBgFraming();

  // --- Restrained Fractal Abstract Antigravity Sidebar Sculpture (live, interactive) ---
  const SIDEBAR_ART_ID = "gemini-hakimi-sidebar-art";
  const SIDEBAR_CTRL_ID = "gemini-hakimi-sidebar-ctrl";
  document.getElementById(SIDEBAR_ART_ID)?.remove();

  let artWrap = null;
  let artCanvas = null;
  let artCtx = null;
  let artW = 0;
  let artH = 0;
  let artDpr = 2;
  let artRaf = 0;
  let artLastTs = 0;
  let artMouseX = -9999;
  let artMouseY = -9999;
  let artMouseActive = false;
  let artMouseVx = 0;
  let artMouseVy = 0;
  let artCurRotX = 0;
  let artCurRotY = 0;
  let artSpinBoost = 0;
  let artHoverGlow = 0;
  const artWaves = [];
  const artBursts = [];

  function rgbaStr(c, a) {
    return (
      "rgba(" +
      Math.round(c[0]) +
      "," +
      Math.round(c[1]) +
      "," +
      Math.round(c[2]) +
      "," +
      Math.max(0, Math.min(1, a)).toFixed(3) +
      ")"
    );
  }

  function lerpRgb(c1, c2, t) {
    const k = Math.max(0, Math.min(1, t));
    return [
      c1[0] + (c2[0] - c1[0]) * k,
      c1[1] + (c2[1] - c1[1]) * k,
      c1[2] + (c2[2] - c1[2]) * k,
    ];
  }

  // Near-monochrome silver-periwinkle -> lilac palette, with only a whisper of warmth at the crown
  const COL_SAPPHIRE = [172, 196, 255];
  const COL_PERIWINKLE = [198, 200, 252];
  const COL_SAKURA = [222, 192, 242];
  const COL_EMERALD = [186, 218, 240];
  const COL_AMBER = [242, 224, 214];
  const COL_CORAL = [232, 206, 234];
  const COL_PEARL = [238, 240, 255];

  function lineCol(ly, u) {
    const k = Math.max(0, Math.min(1, (ly + 1.05) / 2.1));
    const base =
      k < 0.5
        ? lerpRgb(COL_SAPPHIRE, COL_PERIWINKLE, k * 2)
        : lerpRgb(COL_PERIWINKLE, COL_SAKURA, (k - 0.5) * 2);
    if (u === undefined) return base;
    const warm = Math.exp(-(u * u) / 0.05) * Math.max(0, -ly * 1.6) * 0.42;
    return lerpRgb(base, COL_AMBER, warm);
  }

  function agyOuter(u) {
    const s = Math.abs(u);
    const sgn = u < 0 ? -1 : 1;
    return {
      x: sgn * (0.405 * s - 0.235 * Math.pow(s, 2.2) + 0.315 * Math.pow(s, 4.5)),
      y: -0.50 + 0.96 * Math.pow(s, 1.94) - 0.05 * Math.pow(Math.max(0, s - 0.80), 1.75),
    };
  }

  function agyInner(u) {
    const s = Math.abs(u);
    const sgn = u < 0 ? -1 : 1;
    return {
      x: sgn * (0.225 * s + 0.155 * Math.pow(s, 3.05)),
      y: 0.045 + 0.435 * Math.pow(s, 1.86),
    };
  }

  function agyLocal(u, v) {
    const uc = Math.max(-1, Math.min(1, u));
    const sc = Math.abs(uc);
    const pIn = agyInner(uc);
    const pOut = agyOuter(uc);
    // Graceful tapered Antigravity A foot contour (matches the iconic soft S-flare silhouette)
    const footRound = Math.sqrt(Math.max(0, 1 - Math.pow(sc, 9.2)));
    const vEff = 0.5 + (v - 0.5) * footRound;
    const capPush = (1 - footRound) * 0.026;
    return {
      x: pIn.x + (pOut.x - pIn.x) * vEff + Math.sign(uc) * capPush,
      y: pIn.y + (pOut.y - pIn.y) * vEff + capPush * 0.92,
      z: Math.sin(Math.PI * Math.max(0, Math.min(1, vEff))) * 0.068 - uc * uc * 0.042,
    };
  }

  // Fast precomputed ribbon LUT (zero Math.pow in the 8,000-particle render loop)
  const LUT_N = 256;
  const U_LUT = new Float32Array((LUT_N + 1) * 7); // inX, inY, outX, outY, footRound, capX, capY
  for (let i = 0; i <= LUT_N; i++) {
    const u = -1 + (2 * i) / LUT_N;
    const sc = Math.abs(u);
    const pIn = agyInner(u);
    const pOut = agyOuter(u);
    const footRound = Math.sqrt(Math.max(0, 1 - Math.pow(sc, 9.2)));
    const capPush = (1 - footRound) * 0.026;
    const o = i * 7;
    U_LUT[o] = pIn.x;
    U_LUT[o + 1] = pIn.y;
    U_LUT[o + 2] = pOut.x;
    U_LUT[o + 3] = pOut.y;
    U_LUT[o + 4] = footRound;
    U_LUT[o + 5] = (u < 0 ? -1 : 1) * capPush;
    U_LUT[o + 6] = capPush * 0.92;
  }

  function agyLocalFast(u, v, out) {
    const uc = u < -1 ? -1 : u > 1 ? 1 : u;
    const fi = (uc + 1) * 0.5 * LUT_N;
    const i0 = fi >= LUT_N ? LUT_N - 1 : fi < 0 ? 0 : fi | 0;
    const f = fi - i0;
    const o0 = i0 * 7;
    const o1 = o0 + 7;
    const inX = U_LUT[o0] + (U_LUT[o1] - U_LUT[o0]) * f;
    const inY = U_LUT[o0 + 1] + (U_LUT[o1 + 1] - U_LUT[o0 + 1]) * f;
    const outX = U_LUT[o0 + 2] + (U_LUT[o1 + 2] - U_LUT[o0 + 2]) * f;
    const outY = U_LUT[o0 + 3] + (U_LUT[o1 + 3] - U_LUT[o0 + 3]) * f;
    const fr = U_LUT[o0 + 4] + (U_LUT[o1 + 4] - U_LUT[o0 + 4]) * f;
    const capX = U_LUT[o0 + 5] + (U_LUT[o1 + 5] - U_LUT[o0 + 5]) * f;
    const capY = U_LUT[o0 + 6] + (U_LUT[o1 + 6] - U_LUT[o0 + 6]) * f;
    const vEff = 0.5 + (v - 0.5) * fr;
    const vc = vEff < 0 ? 0 : vEff > 1 ? 1 : vEff;
    out.x = inX + (outX - inX) * vEff + capX;
    out.y = inY + (outY - inY) * vEff + capY;
    out.z = Math.sin(Math.PI * vc) * 0.07 - uc * uc * 0.045;
  }

  function sampleClosedAgySilhouette(stepsTop, stepsCap, expand) {
    const pts = [];
    for (let i = 0; i <= stepsTop; i++) {
      const u = -1 + (2 * i) / stepsTop;
      const p = agyOuter(u);
      let x = p.x, y = p.y;
      if (expand) {
        const pIn = agyInner(u);
        const dx = p.x - pIn.x, dy = p.y - pIn.y;
        const d = Math.hypot(dx, dy) || 1;
        x += (dx / d) * expand;
        y += (dy / d) * expand - expand * 0.18 * (1 - u * u);
      }
      pts.push({ x, y, z: -u * u * 0.04, u, v: 1 });
    }
    {
      const pOut = agyOuter(1), pIn = agyInner(1);
      const mx = (pOut.x + pIn.x) * 0.5, my = (pOut.y + pIn.y) * 0.5;
      let dx = (pOut.x - pIn.x) * 0.5, dy = (pOut.y - pIn.y) * 0.5;
      if (expand) {
        const d = Math.hypot(dx, dy) || 1;
        dx += (dx / d) * expand;
        dy += (dy / d) * expand;
      }
      const rLen = Math.hypot(dx, dy) || 0.04;
      const tx = rLen * 0.52, ty = rLen * 0.56;
      for (let i = 1; i < stepsCap; i++) {
        const a = (i / stepsCap) * Math.PI;
        const ca = Math.cos(a), sa = Math.sin(a);
        pts.push({ x: mx + dx * ca + tx * sa, y: my + dy * ca + ty * sa, z: -0.04, u: 1, v: 0.5 + 0.5 * ca });
      }
    }
    for (let i = 0; i <= stepsTop; i++) {
      const u = 1 - (2 * i) / stepsTop;
      const p = agyInner(u);
      let x = p.x, y = p.y;
      if (expand) {
        const pOut = agyOuter(u);
        const dx = p.x - pOut.x, dy = p.y - pOut.y;
        const d = Math.hypot(dx, dy) || 1;
        x += (dx / d) * expand * 0.72;
        y += (dy / d) * expand * 0.72;
      }
      pts.push({ x, y, z: -u * u * 0.04, u, v: 0 });
    }
    {
      const pIn = agyInner(-1), pOut = agyOuter(-1);
      const mx = (pOut.x + pIn.x) * 0.5, my = (pOut.y + pIn.y) * 0.5;
      let dx = (pIn.x - pOut.x) * 0.5, dy = (pIn.y - pOut.y) * 0.5;
      if (expand) {
        const d = Math.hypot(dx, dy) || 1;
        dx += (dx / d) * expand;
        dy += (dy / d) * expand;
      }
      const rLen = Math.hypot(dx, dy) || 0.04;
      const tx = -rLen * 0.52, ty = rLen * 0.56;
      for (let i = 1; i < stepsCap; i++) {
        const a = (i / stepsCap) * Math.PI;
        const ca = Math.cos(a), sa = Math.sin(a);
        pts.push({ x: mx + dx * ca + tx * sa, y: my + dy * ca + ty * sa, z: -0.04, u: -1, v: 0.5 - 0.5 * ca });
      }
    }
    return pts;
  }

  let artSeed = 20261209;
  function artRand() {
    artSeed = (artSeed ^ (artSeed << 13)) >>> 0;
    artSeed = (artSeed ^ (artSeed >>> 17)) >>> 0;
    artSeed = (artSeed ^ (artSeed << 5)) >>> 0;
    return artSeed / 4294967296;
  }

  // ---- Arknights Tectonic Crystal Monolith — Theme-Unified & Micro-Refined (v10.33) ----
  // Unified 100% with Antigravity sidebar palette:
  //   Sapphire-Periwinkle (#a6baff) -> Mist Lavender (#c4b8fc) -> Dusty Sakura-Lilac (#ecb2e2)
  //   on Deep Twilight-Obsidian (#12102e -> #1c143a), with Pearl-Ink (#f4f2ff) specular bevels.
  // Exquisite watchmaking micro-details with strict restraint:
  //   - Recursive BSP fractured Antigravity A slabs with directional key-lit bevel edges (no uniform cartoon outlines)
  //   - Recessed inset terrace frames + selective clipped 45deg micro-engraving inside select large slabs
  //   - Multi-scale splinter cascade (large slabs -> medium shards -> fine razor flakes)
  //   - Ultra-fine twin-channel 45deg/90deg silver-lavender architectural traces with calm signal pulses
  const AK_PEARL = [244, 242, 255];      // --cl-ink (#f4f2ff)
  const AK_PERI = [166, 186, 255];       // --cl-accent (#a6baff)
  const AK_LAV = [198, 184, 252];        // mid mist lavender
  const AK_SAKURA = [234, 176, 224];     // restrained --cl-accent-soft
  const AK_SLATE = [118, 124, 182];      // muted twilight indigo-slate
  const AK_OBS_A = [24, 18, 54];         // deep violet-obsidian matching --gh-sidebar-b
  const AK_OBS_B = [13, 12, 34];         // deep shadow void

  // Smooth theme-unified vertical color ramp matching the sidebar's own top-to-bottom glass gradient
  function akThemeCol(ly, mixPearl) {
    const k = Math.max(0, Math.min(1, (ly + 0.85) / 1.7));
    const base =
      k < 0.52
        ? lerpRgb(AK_PERI, AK_LAV, k / 0.52)
        : lerpRgb(AK_LAV, AK_SAKURA, (k - 0.52) / 0.48);
    return mixPearl ? lerpRgb(base, AK_PEARL, mixPearl) : base;
  }

  // Fast 2D C2 Perlin noise for subtle theme-matched twilight mineral mist
  const AK_PERM = new Uint8Array(512);
  {
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(artRand() * (i + 1));
      const tmp = p[i]; p[i] = p[j]; p[j] = tmp;
    }
    for (let i = 0; i < 512; i++) AK_PERM[i] = p[i & 255];
  }
  const AK_GX = [1, -1, 1, -1, 1, -1, 0, 0];
  const AK_GY = [1, 1, -1, -1, 0, 0, 1, -1];
  function akNoise(x, y) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const X = xi & 255, Y = yi & 255;
    const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
    const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
    const aa = AK_PERM[AK_PERM[X] + Y] & 7;
    const ba = AK_PERM[AK_PERM[X + 1] + Y] & 7;
    const ab = AK_PERM[AK_PERM[X] + Y + 1] & 7;
    const bb = AK_PERM[AK_PERM[X + 1] + Y + 1] & 7;
    const x1 = (AK_GX[aa] * xf + AK_GY[aa] * yf) * (1 - u) + (AK_GX[ba] * (xf - 1) + AK_GY[ba] * yf) * u;
    const x2 = (AK_GX[ab] * xf + AK_GY[ab] * (yf - 1)) * (1 - u) + (AK_GX[bb] * (xf - 1) + AK_GY[bb] * (yf - 1)) * u;
    return x1 * (1 - v) + x2 * v;
  }
  function akFbm(x, y) {
    return (
      akNoise(x, y) * 0.52 +
      akNoise(x * 2.07 + 7.3, y * 2.07 - 4.1) * 0.28 +
      akNoise(x * 4.19 - 11.2, y * 4.19 + 9.4) * 0.14 +
      akNoise(x * 8.3 + 3.1, y * 8.3 - 6.7) * 0.06
    );
  }

  // Sutherland-Hodgman half-plane polygon clipper
  function clipPolyHalf(pts, nx, ny, d, sideSign) {
    const out = [];
    const n = pts.length;
    if (n < 3) return out;
    for (let i = 0; i < n; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      const da = (nx * a.x + ny * a.y - d) * sideSign;
      const db = (nx * b.x + ny * b.y - d) * sideSign;
      if (da >= 0) out.push(a);
      if ((da >= 0 && db < 0) || (da < 0 && db >= 0)) {
        const t = da / (da - db);
        out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      }
    }
    return out;
  }

  function polyStats(pts) {
    let area = 0, cx0 = 0, cy0 = 0;
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % n];
      const cr = a.x * b.y - b.x * a.y;
      area += cr;
      cx0 += (a.x + b.x) * cr;
      cy0 += (a.y + b.y) * cr;
    }
    area *= 0.5;
    const absA = Math.abs(area);
    if (absA < 1e-6) return { area: 0, cx: 0, cy: 0 };
    return { area: absA, cx: cx0 / (6 * area), cy: cy0 / (6 * area) };
  }

  function akFaultX(y) {
    return -0.02 + y * 0.068;
  }

  // Recursive BSP Tectonic Fracturing of the Antigravity A Silhouette + Micro-Splinter Cascade
  const AK_PLATES = [];
  {
    const baseA = sampleClosedAgySilhouette(48, 12, 0).map((p) => ({ x: p.x, y: p.y }));
    const faultAngles = [1.50, -0.62, 0.78, -1.08, 1.12, -0.36, 0.44, -0.84];

    let cells = [{ pts: baseA, depth: 0, sideTag: 0 }];
    // Primary vertical-oblique value-inversion fault (Left = translucent frosted crystal, Right = deep twilight obsidian)
    {
      const nx = 0.9977, ny = -0.068, d = -0.02;
      const gap = 0.0095;
      const next = [];
      for (let i = 0; i < cells.length; i++) {
        const L = clipPolyHalf(cells[i].pts, nx, ny, d - gap, -1);
        const R = clipPolyHalf(cells[i].pts, nx, ny, d + gap, 1);
        if (polyStats(L).area > 0.0012) next.push({ pts: L, depth: 1, sideTag: -1 });
        if (polyStats(R).area > 0.0012) next.push({ pts: R, depth: 1, sideTag: 1 });
      }
      cells = next;
    }

    // Recursive fractal BSP cuts: fine surgical fragmentation near the fault core, bold monumental plates along legs
    for (let step = 1; step < faultAngles.length; step++) {
      const ang = faultAngles[step];
      const nx = Math.cos(ang), ny = Math.sin(ang);
      const next = [];
      for (let i = 0; i < cells.length; i++) {
        const cell = cells[i];
        const st = polyStats(cell.pts);
        const nearCore = Math.hypot(st.cx, st.cy + 0.05) < 0.34;
        const minArea = nearCore ? 0.0062 : 0.0155;
        if (st.area < minArea || (step >= 5 && artRand() < 0.45)) {
          next.push(cell);
          continue;
        }
        const dCenter = nx * st.cx + ny * st.cy + (artRand() - 0.5) * 0.05;
        const gap = 0.006 + (step < 3 ? 0.0032 : 0.0014);
        const A = clipPolyHalf(cell.pts, nx, ny, dCenter - gap, -1);
        const B = clipPolyHalf(cell.pts, nx, ny, dCenter + gap, 1);
        const sA = polyStats(A).area, sB = polyStats(B).area;
        if (sA > 0.0010 && sB > 0.0010) {
          next.push({ pts: A, depth: cell.depth + 1, sideTag: cell.sideTag });
          next.push({ pts: B, depth: cell.depth + 1, sideTag: cell.sideTag });
        } else {
          next.push(cell);
        }
      }
      cells = next;
    }

    function clipAkLineToPoly(pts, ox, oy, dx, dy) {
      const ts = [];
      const n = pts.length;
      for (let i = 0; i < n; i++) {
        const a = pts[i], b = pts[(i + 1) % n];
        const ex = b.x - a.x, ey = b.y - a.y;
        const denom = dx * ey - dy * ex;
        if (Math.abs(denom) < 1e-9) continue;
        const wx = a.x - ox, wy = a.y - oy;
        const u = (wx * dy - wy * dx) / denom;
        if (u >= 0 && u < 1) ts.push((wx * ey - wy * ex) / denom);
      }
      if (ts.length < 2) return [];
      ts.sort((a, b) => a - b);
      const segs = [];
      for (let k = 0; k + 1 < ts.length; k += 2) {
        const t0 = ts[k], t1 = ts[k + 1];
        if (t1 - t0 > 0.002) segs.push(ox + dx * t0, oy + dy * t0, ox + dx * t1, oy + dy * t1);
      }
      return segs;
    }
    function buildAkPreClippedHatch(pts) {
      let minS = 1e9, maxS = -1e9;
      const inv2 = 0.70710678;
      for (let i = 0; i < pts.length; i++) {
        const s = (pts[i].x + pts[i].y) * inv2;
        if (s < minS) minS = s;
        if (s > maxS) maxS = s;
      }
      const step = 0.017;
      const out = [];
      for (let d = minS + step * 0.5; d < maxS; d += step) {
        const segs = clipAkLineToPoly(pts, d * inv2, d * inv2, inv2, -inv2);
        for (let j = 0; j < segs.length; j++) out.push(segs[j]);
      }
      return out.length >= 4 ? new Float32Array(out) : null;
    }

    // Build chiseled crystal slabs with precomputed recessed inset terrace polygons & selective micro-engraving
    let hatchCount = 0;
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      const st = polyStats(cell.pts);
      const isLit = cell.sideTag < 0 ? (artRand() < 0.88) : (artRand() < 0.14);
      const fLen = Math.hypot(st.cx, st.cy - 0.06) || 1;
      const permShift = st.area < 0.007 ? (0.008 + artRand() * 0.014) : (artRand() * 0.0045);
      const fx = st.cx / fLen + (artRand() - 0.5) * 0.32;
      const fy = (st.cy - 0.06) / fLen + (artRand() - 0.5) * 0.32;
      const pts = cell.pts.map((p) => ({ x: p.x + fx * permShift, y: p.y + fy * permShift }));
      const pcx = st.cx + fx * permShift;
      const pcy = st.cy + fy * permShift;
      // Recessed inset terrace polygon on larger slabs (watchmaking precision detail!)
      const insetPts = st.area > 0.0085
        ? pts.map((p) => ({ x: pcx + (p.x - pcx) * 0.74, y: pcy + (p.y - pcy) * 0.74 }))
        : null;
      const hasHatch = st.area > 0.011 && hatchCount < 4 && (i % 3 === 1);
      if (hasHatch) hatchCount++;
      const hatchSegs = hasHatch ? buildAkPreClippedHatch(pts) : null;

      AK_PLATES.push({
        pts,
        insetPts,
        cx: pcx,
        cy: pcy,
        area: st.area,
        z: (isLit ? 0.028 : 0.010) + (artRand() - 0.5) * 0.04,
        isLit,
        bright: isLit ? (0.14 + artRand() * 0.20) : (0.56 + artRand() * 0.24),
        hasHatch: Boolean(hatchSegs),
        hatchSegs,
        isMicro: false,
        fx,
        fy,
        phase: artRand() * Math.PI * 2,
        amp: 0.0025 + artRand() * 0.0045,
        ox: 0, oy: 0, vx: 0, vy: 0,
      });
    }

    // Secondary medium & micro razor-splinter cascade shearing delicately off the fractured flanks & fault
    for (let i = 0; i < 34; i++) {
      const isMicro = i >= 14;
      const u = -0.96 + (1.92 * ((i * 7) % 34)) / 33 + (artRand() - 0.5) * 0.12;
      const base = agyLocal(u, artRand() < 0.76 ? 1.0 : 0.0);
      const side = u < 0 ? -1 : 1;
      const dist = isMicro
        ? (0.02 + Math.pow(artRand(), 1.2) * 0.32)
        : (0.03 + Math.pow(artRand(), 1.4) * 0.20);
      const thrustAng = side < 0 ? (-1.16 + (artRand() - 0.5) * 0.36) : (1.16 + (artRand() - 0.5) * 0.36);
      const sx = base.x + side * dist * (0.50 + artRand() * 0.75);
      const sy = base.y + (artRand() - 0.5) * dist * 1.35 - 0.02;
      const len = isMicro
        ? (0.012 + Math.pow(artRand(), 1.8) * 0.038)
        : (0.026 + Math.pow(artRand(), 1.6) * 0.082);
      const wid = len * (0.14 + artRand() * 0.20);
      const ca = Math.cos(thrustAng), sa = Math.sin(thrustAng);
      const nx = -sa, ny = ca;
      const pts = [
        { x: sx - ca * len * 0.55, y: sy - sa * len * 0.55 },
        { x: sx + ca * len * 0.10 + nx * wid, y: sy + sa * len * 0.10 + ny * wid },
        { x: sx + ca * len * 0.65, y: sy + sa * len * 0.65 },
        { x: sx - ca * len * 0.12 - nx * wid * 0.48, y: sy - sa * len * 0.12 - ny * wid * 0.48 },
      ];
      const isLit = sx < akFaultX(sy) ? artRand() < 0.76 : artRand() < 0.34;
      AK_PLATES.push({
        pts,
        insetPts: null,
        cx: sx,
        cy: sy,
        area: isMicro ? 0.0005 : 0.0018,
        z: (artRand() - 0.35) * 0.16,
        isLit,
        bright: isLit ? (0.18 + artRand() * 0.26) : (0.52 + artRand() * 0.24),
        hasHatch: false,
        isMicro,
        fx: ca * side + (artRand() - 0.5) * 0.28,
        fy: sa * side - 0.20,
        phase: artRand() * Math.PI * 2,
        amp: isMicro ? (0.006 + artRand() * 0.011) : (0.004 + artRand() * 0.008),
        ox: 0, oy: 0, vx: 0, vy: 0,
      });
    }
  }

  // Ultra-Refined Restrained Twin-Channel 45deg/90deg Architectural Traces (unified theme colors, laser-fine weights!)
  const AK_TRACES = [];
  {
    const specs = [
      // Primary fault spine twin trace (restrained 0.64px pearl-lavender + 0.36px parallel echo)
      { back: false, z: 0.08, w: 0.64, a: 0.50, twin: 0.018, pulse: true, spd: 0.14, ticks: true, pts: [[-0.045, -1.10], [-0.045, -0.66], [-0.008, -0.623], [-0.008, -0.15], [0.020, -0.122], [0.020, 0.44], [-0.028, 0.488], [-0.028, 1.00]] },
      { back: true,  z: -0.04, w: 0.40, a: 0.24, twin: 0,     pulse: true, spd: 0.11, ticks: false, pts: [[0.036, -1.14], [0.036, -0.52], [0.094, -0.462], [0.094, 0.18], [0.046, 0.228], [0.046, 1.06]] },
      // Crown fracture foreground precision trace (clean periwinkle-pearl laser line)
      { back: false, z: 0.10, w: 0.68, a: 0.54, twin: -0.016, pulse: true, spd: 0.17, ticks: false, pts: [[-0.25, -0.63], [-0.115, -0.495], [-0.115, -0.22], [-0.205, -0.13], [-0.205, 0.11]] },
      // Right-flank monolithic vertical-stepped twin channel
      { back: false, z: 0.07, w: 0.56, a: 0.42, twin: 0.016, pulse: true, spd: 0.13, ticks: false, pts: [[0.58, -0.84], [0.58, -0.34], [0.36, -0.12], [0.36, 0.30], [0.49, 0.43], [0.49, 0.90]] },
      { back: true,  z: -0.05, w: 0.38, a: 0.22, twin: 0,     pulse: false, spd: 0, ticks: false, pts: [[0.67, -0.74], [0.67, -0.28], [0.45, -0.06], [0.45, 0.36], [0.57, 0.48], [0.57, 0.80]] },
      // Sweeping diagonal 45deg stepped vector weaving through the twilight mist
      { back: true,  z: -0.03, w: 0.44, a: 0.28, twin: 0,     pulse: true, spd: 0.12, ticks: false, pts: [[-0.76, 0.64], [-0.46, 0.34], [-0.22, 0.34], [0.06, 0.06], [0.28, 0.06], [0.66, -0.32]] },
      { back: false, z: 0.08, w: 0.50, a: 0.38, twin: 0,     pulse: true, spd: 0.16, ticks: false, pts: [[-0.58, 0.56], [-0.34, 0.32], [-0.34, 0.14], [-0.18, -0.02]] },
      // Quiet sakura-lavender deep back-traces echoing the sidebar's lower rose-violet tint
      { back: true,  z: -0.05, w: 0.38, a: 0.24, twin: 0,     pulse: true, spd: 0.10, ticks: false, pts: [[-0.54, -0.62], [-0.54, -0.30], [-0.32, -0.08], [-0.12, -0.08], [0.18, 0.22], [0.18, 0.72]] },
      { back: true,  z: -0.04, w: 0.36, a: 0.22, twin: 0,     pulse: false, spd: 0, ticks: false, pts: [[0.22, -0.70], [0.22, -0.44], [0.40, -0.26], [0.74, -0.26]] },
      // Subtle drafting balance hairlines with 45deg chamfer kicks
      { back: true,  z: -0.06, w: 0.36, a: 0.18, twin: 0,     pulse: false, spd: 0, ticks: false, pts: [[-0.68, -0.74], [-0.68, -0.22], [-0.48, -0.02], [-0.48, 0.48], [-0.64, 0.64]] },
      { back: false, z: 0.09, w: 0.50, a: 0.40, twin: 0,     pulse: false, spd: 0, ticks: false, pts: [[0.14, 0.42], [0.24, 0.52], [0.46, 0.52], [0.58, 0.64]] },
      { back: true,  z: -0.06, w: 0.35, a: 0.17, twin: 0,     pulse: false, spd: 0, ticks: false, pts: [[-0.78, -0.42], [-0.36, -0.42], [-0.28, -0.50]] },
      { back: true,  z: -0.06, w: 0.35, a: 0.17, twin: 0,     pulse: false, spd: 0, ticks: false, pts: [[0.18, 0.74], [0.44, 0.74], [0.56, 0.62]] },
    ];
    for (let i = 0; i < specs.length; i++) {
      const sp = specs[i];
      const segLens = [0];
      let total = 0;
      for (let k = 1; k < sp.pts.length; k++) {
        total += Math.hypot(sp.pts[k][0] - sp.pts[k - 1][0], sp.pts[k][1] - sp.pts[k - 1][1]);
        segLens.push(total);
      }
      AK_TRACES.push({
        back: sp.back, z: sp.z, w: sp.w, a: sp.a, twin: sp.twin,
        pulse: sp.pulse, spd: sp.spd, ticks: sp.ticks, phase: artRand(),
        pts: sp.pts, segLens, total: total || 1,
      });
    }
  }

  // Deep-field out-of-focus background crystal shards (optically blurred into the theme-unified twilight mist)
  const AK_BG_SHARDS = [];
  for (let i = 0; i < 16; i++) {
    const ang = artRand() * Math.PI * 2;
    const rad = 0.16 + artRand() * 0.72;
    const cx0 = Math.cos(ang) * rad * 0.80;
    const cy0 = Math.sin(ang) * rad * 1.06;
    const len = 0.08 + artRand() * 0.20;
    const wid = len * (0.26 + artRand() * 0.32);
    const rot = (artRand() - 0.5) * Math.PI;
    const ca = Math.cos(rot), sa = Math.sin(rot);
    AK_BG_SHARDS.push({
      pts: [
        [cx0 - ca * len * 0.5, cy0 - sa * len * 0.5],
        [cx0 + ca * len * 0.1 - sa * wid, cy0 + sa * len * 0.1 + ca * wid],
        [cx0 + ca * len * 0.6, cy0 + sa * len * 0.6],
        [cx0 - ca * len * 0.15 + sa * wid * 0.6, cy0 - sa * len * 0.15 - ca * wid * 0.6],
      ],
      cy: cy0,
      a: 0.07 + artRand() * 0.09,
    });
  }

  // Fine upward-drifting atmospheric stardust motes (restrained, theme-unified periwinkle -> sakura)
  const AK_DUST = [];
  for (let i = 0; i < 64; i++) {
    AK_DUST.push({
      x: (artRand() * 2 - 1) * 0.84,
      y: (artRand() * 2 - 1) * 1.15,
      z: (artRand() - 0.4) * 0.24,
      vy: -(0.012 + artRand() * 0.028),
      vx: (artRand() - 0.5) * 0.006,
      r: 0.40 + Math.pow(artRand(), 2.4) * 1.35,
      tw: artRand() * Math.PI * 2,
    });
  }

  // Pre-baked domain-warped twilight-periwinkle -> dusty-sakura mineral mist + soft DOF shards
  let akMistCanvas = null;
  let akMistKey = "";
  function buildAkMist(W, H, S, dpr) {
    const MW = Math.max(64, Math.round(W * 0.75));
    const MH = Math.max(64, Math.round(H * 0.75));
    if (!akMistCanvas) akMistCanvas = document.createElement("canvas");
    akMistCanvas.width = MW;
    akMistCanvas.height = MH;
    const mc = akMistCanvas.getContext("2d");
    const img = mc.createImageData(MW, MH);
    const d = img.data;
    const cxm = MW * 0.5, cym = MH * 0.5, sm = S * 0.75;

    for (let y = 0; y < MH; y++) {
      const ly = (y - cym) / sm;
      const baseCol = akThemeCol(ly, 0);
      for (let x = 0; x < MW; x++) {
        const lx = (x - cxm) / sm;
        const dA = Math.hypot(lx * 1.10, (ly + 0.03) * 0.78);
        const env = Math.exp(-dA * dA * 1.85);
        if (env < 0.025) continue;
        const wx = akFbm(lx * 2.15 + 3.4, ly * 2.15 - 1.8);
        const wy = akFbm(lx * 2.15 - 5.2, ly * 2.15 + 6.1);
        const n = akFbm(lx * 2.4 + wx * 1.2, ly * 2.4 + wy * 1.2);
        const cloud = Math.max(0, Math.min(1, (n + 0.32) * 1.40));
        const density = Math.pow(cloud, 2.3) * env;
        if (density < 0.015) continue;

        const faultGlow = Math.exp(-Math.pow((lx - akFaultX(ly)) / 0.26, 2));
        const col = lerpRgb(AK_SLATE, baseCol, 0.35 + faultGlow * 0.55);
        const o = (y * MW + x) * 4;
        d[o] = col[0];
        d[o + 1] = col[1];
        d[o + 2] = col[2];
        d[o + 3] = Math.round(Math.min(0.28, density * 0.40) * 255);
      }
    }
    mc.putImageData(img, 0, 0);

    // Soft multi-pass DOF background shards without ctx.filter (avoids Windows D3D11 software filter stall)
    const shardScales = [1.22, 1.0, 0.76];
    const shardWeights = [0.26, 0.44, 0.30];
    for (let i = 0; i < AK_BG_SHARDS.length; i++) {
      const sh = AK_BG_SHARDS[i];
      const col = akThemeCol(sh.cy, 0.1);
      let scx = 0, scy = 0;
      for (let k = 0; k < sh.pts.length; k++) { scx += sh.pts[k][0]; scy += sh.pts[k][1]; }
      scx /= sh.pts.length; scy /= sh.pts.length;
      for (let pass = 0; pass < 3; pass++) {
        const sc = shardScales[pass];
        mc.fillStyle = rgbaStr(col, sh.a * shardWeights[pass]);
        mc.beginPath();
        for (let k = 0; k < sh.pts.length; k++) {
          const px = cxm + (scx + (sh.pts[k][0] - scx) * sc) * sm;
          const py = cym + (scy + (sh.pts[k][1] - scy) * sc) * sm;
          if (k === 0) mc.moveTo(px, py);
          else mc.lineTo(px, py);
        }
        mc.closePath();
        mc.fill();
      }
    }
    void dpr;
  }

  let artParX = 0;
  let artParY = 0;
  let artFracturePos = 0;
  let artFractureVel = 0;
  let artLastClickRef = null;

  const SIDEBAR_NAV_SEL =
    '[role="navigation"].bg-sidebar, [role="navigation"][aria-label="Sidebar"], [role="navigation"][aria-label="侧边栏"], [role="navigation"][aria-label="側邊欄"], [role="navigation"][aria-label="サイドバー"], [role="navigation"][aria-label="사이드바"]';
  function findSidebarNav() {
    return document.querySelector(SIDEBAR_NAV_SEL) || document.querySelector('[role="navigation"]:has(.bg-sidebar)');
  }

  function syncSidebarArtBounds() {}

  function ensureSidebarArtMounted() {
    document.getElementById(SIDEBAR_ART_ID)?.remove();
  }
  function _unusedSyncSidebarArtBounds() {
    if (!artWrap || !artCanvas || !artCtx) return;
    const sb = findSidebarNav();
    if (!sb || !document.body.contains(sb)) return;
    const sbRect = sb.getBoundingClientRect();
    if (sbRect.width < 120 || sbRect.height < 260) return;

    const nonArtChildren = Array.from(sb.children).filter((el) => el.id !== SIDEBAR_ART_ID);
    const scrollBox = sb.querySelector(".overflow-y-auto") || nonArtChildren[3];
    const scrollRect = scrollBox ? scrollBox.getBoundingClientRect() : null;
    let lastItemBottom = 0;
    if (scrollBox && scrollRect) {
      const items = scrollBox.querySelectorAll("button, a");
      for (let i = 0; i < items.length; i++) {
        const r = items[i].getBoundingClientRect();
        if (r.height > 0 && r.bottom > lastItemBottom) {
          lastItemBottom = Math.min(r.bottom, scrollRect.bottom);
        }
      }
    }

    const ctrlEl = document.getElementById(SIDEBAR_CTRL_ID);
    const footerEl =
      (ctrlEl && ctrlEl.parentElement && ctrlEl.parentElement !== sb ? ctrlEl.parentElement : ctrlEl) ||
      nonArtChildren[nonArtChildren.length - 1] ||
      nonArtChildren[4];
    const footerTop = footerEl ? footerEl.getBoundingClientRect().top - sbRect.top : sbRect.height - 90;

    const rawOpenTop = lastItemBottom > 0 ? lastItemBottom - sbRect.top + 6 : Math.round(sbRect.height * 0.46);
    const rawSpan = footerTop - 4 - rawOpenTop;

    let bandTop, bandH, targetOpacity;
    if (rawSpan >= 230) {
      bandTop = Math.round(rawOpenTop);
      bandH = Math.round(rawSpan);
      targetOpacity = "1";
    } else {
      bandH = Math.min(300, Math.max(200, Math.round(footerTop - 165)));
      bandTop = Math.round(footerTop - 4 - bandH);
      targetOpacity = rawSpan < 120 ? "0.14" : "0.32";
    }

    const nextTopPx = bandTop + "px";
    const nextHPx = bandH + "px";
    if (artWrap.style.top !== nextTopPx) artWrap.style.top = nextTopPx;
    if (artWrap.style.height !== nextHPx) artWrap.style.height = nextHPx;
    if (artWrap.style.opacity !== targetOpacity) artWrap.style.opacity = targetOpacity;

    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    const wInt = Math.round(sbRect.width);
    const hInt = Math.round(bandH);
    const targetCW = Math.round(wInt * dpr);
    const targetCH = Math.round(hInt * dpr);
    if (artW !== wInt || artH !== hInt || artDpr !== dpr || artCanvas.width !== targetCW || artCanvas.height !== targetCH) {
      artW = wInt;
      artH = hInt;
      artDpr = dpr;
      artCanvas.width = targetCW;
      artCanvas.height = targetCH;
      artCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  function _unusedEnsureSidebarArtMounted() {
    if (instanceDisposed || window.__ghMountGen !== MOUNT_GEN || !BG_ENABLED || window.__ghSplashActive) return;
    const sb = findSidebarNav();
    if (!sb) return;
    let existing = document.getElementById(SIDEBAR_ART_ID);
    if (!existing || !sb.contains(existing)) {
      if (existing) existing.remove();
      artWrap = document.createElement("div");
      artWrap.id = SIDEBAR_ART_ID;
      artCanvas = document.createElement("canvas");
      artWrap.appendChild(artCanvas);
      sb.insertBefore(artWrap, sb.firstChild);
      artCtx = artCanvas.getContext("2d", { alpha: true });
    } else {
      artWrap = existing;
      artCanvas = existing.querySelector("canvas");
      if (artCanvas && !artCtx) artCtx = artCanvas.getContext("2d", { alpha: true });
    }
    syncSidebarArtBounds();
    if (!document.hidden && !artRaf) {
      artLastTs = 0;
      artRaf = requestAnimationFrame(renderSidebarArtFrame);
    }
  }

  function renderSidebarArtFrame(now) {
    if (instanceDisposed || window.__ghMountGen !== MOUNT_GEN || !BG_ENABLED) {
      artRaf = 0;
      return;
    }
    if (document.hidden) {
      artRaf = 0;
      return;
    }
    artRaf = requestAnimationFrame(renderSidebarArtFrame);
    if (window.__ghSplashActive) return;
    if (!artCtx || !artCanvas || artW < 80 || artH < 120) return;
    // Adaptive frame rate: ~15fps when idle, ~30fps when hovering/interacting, paused during sash drag
    if (sashDragActive) return;
    const minFrameMs = (artMouseActive || artSpinBoost > 0.05 || artWaves.length > 0) ? 33 : 66;
    if (artLastTs && now - artLastTs < minFrameMs) return;

    const dt = artLastTs ? Math.min(0.06, (now - artLastTs) / 1000) : 0.016;
    artLastTs = now;
    const t = now / 1000;
    artSpinBoost *= Math.exp(-dt * 1.9);
    const bloom = Math.min(1, artSpinBoost / 1.6);

    const W = artW;
    const H = artH;
    const cx = W * 0.5;
    const cy = H * 0.5;
    const S = Math.min(W * 0.65, H * 0.45);

    const pointerInside = artMouseActive && artMouseX >= 0 && artMouseX <= W && artMouseY >= 0 && artMouseY <= H;
    const damp = 1 - Math.exp(-dt * 5.0);
    artParX += ((pointerInside ? (artMouseX - cx) / (W * 0.5) : 0) - artParX) * damp;
    artParY += ((pointerInside ? (artMouseY - cy) / (H * 0.5) : 0) - artParY) * damp;
    artHoverGlow += ((pointerInside ? 1 : 0) - artHoverGlow) * damp;

    // Smooth critically-damped tectonic fracture separation on hover/click
    const targetFrac = artHoverGlow * 0.34 + bloom * 1.20;
    const ff = (targetFrac - artFracturePos) * 30 - artFractureVel * 8.8;
    artFractureVel += ff * dt;
    artFracturePos += artFractureVel * dt;

    const hov = artHoverGlow;
    const gl = 1 + hov * 0.24 + bloom * 0.40;

    function pXY(lx, ly, z) {
      const zs = (z || 0) * (1 + artFracturePos * 0.35);
      return {
        x: cx + lx * S + artParX * (zs * 102),
        y: cy + ly * S + artParY * (zs * 76),
      };
    }

    const c = artCtx;
    c.clearRect(0, 0, W, H);
    c.lineCap = "butt";
    c.lineJoin = "miter";

    // Helper: draw laser-fine twin-channel 45deg/90deg architectural traces with unified theme gradient
    function drawTraces(isBack) {
      for (let i = 0; i < AK_TRACES.length; i++) {
        const T = AK_TRACES[i];
        if (T.back !== isBack) continue;
        const scr = [];
        for (let k = 0; k < T.pts.length; k++) {
          scr.push(pXY(T.pts[k][0], T.pts[k][1], T.z));
        }
        const pStart = scr[0], pEnd = scr[scr.length - 1];
        const colA = akThemeCol(T.pts[0][1], isBack ? 0.12 : 0.42);
        const colB = akThemeCol(T.pts[T.pts.length - 1][1], isBack ? 0.12 : 0.42);
        const g = c.createLinearGradient(pStart.x, pStart.y, pEnd.x, pEnd.y);
        g.addColorStop(0, rgbaStr(colA, 0));
        g.addColorStop(0.16, rgbaStr(colA, T.a * gl));
        g.addColorStop(0.84, rgbaStr(colB, T.a * gl));
        g.addColorStop(1, rgbaStr(colB, 0));
        c.strokeStyle = g;
        c.lineWidth = T.w;
        c.beginPath();
        for (let k = 0; k < scr.length; k++) {
          if (k === 0) c.moveTo(scr[k].x, scr[k].y);
          else c.lineTo(scr[k].x, scr[k].y);
        }
        c.stroke();

        // Ultra-fine parallel twin rail (0.35px architectural double-channel precision)
        if (T.twin) {
          const ox = T.twin * S;
          const gt = c.createLinearGradient(pStart.x + ox, pStart.y, pEnd.x + ox, pEnd.y);
          gt.addColorStop(0, rgbaStr(colA, 0));
          gt.addColorStop(0.22, rgbaStr(colA, T.a * 0.42 * gl));
          gt.addColorStop(0.78, rgbaStr(colB, T.a * 0.42 * gl));
          gt.addColorStop(1, rgbaStr(colB, 0));
          c.strokeStyle = gt;
          c.lineWidth = 0.35;
          c.beginPath();
          for (let k = 0; k < scr.length; k++) {
            if (k === 0) c.moveTo(scr[k].x + ox, scr[k].y);
            else c.lineTo(scr[k].x + ox, scr[k].y);
          }
          c.stroke();
        }

        // Microscopic watchmaking calibration hash-ticks along a short span of the main fault spine
        if (T.ticks && scr.length >= 6) {
          c.strokeStyle = rgbaStr(AK_PEARL, 0.24 * gl);
          c.lineWidth = 0.38;
          c.beginPath();
          const a = scr[4], b = scr[5];
          for (let tk = 1; tk <= 7; tk++) {
            const ty = a.y + ((b.y - a.y) * tk) / 8;
            const tl = tk === 4 ? 4.2 : 2.0;
            c.moveTo(a.x + 2, ty);
            c.lineTo(a.x + 2 + tl, ty);
          }
          c.stroke();
        }

        // Tiny crisp hollow micro-diamond accent at one internal 45deg bend
        if (!isBack && T.w >= 0.55 && scr.length >= 4) {
          const jPt = scr[2];
          c.strokeStyle = rgbaStr(akThemeCol(T.pts[2][1], 0.55), 0.52 * gl);
          c.lineWidth = 0.45;
          c.beginPath();
          c.moveTo(jPt.x, jPt.y - 2.0); c.lineTo(jPt.x + 2.0, jPt.y);
          c.lineTo(jPt.x, jPt.y + 2.0); c.lineTo(jPt.x - 2.0, jPt.y);
          c.closePath();
          c.stroke();
        }

        // Serene, restrained luminous signal gliding along the 45deg/90deg channel
        if (T.pulse) {
          const ph = (t * T.spd * (1 + artSpinBoost * 0.65) + T.phase) % 1;
          const dist0 = Math.max(0, ph * T.total - 0.14);
          const dist1 = Math.min(T.total, ph * T.total + 0.03);
          if (dist1 > dist0) {
            const fade = Math.sin(ph * Math.PI);
            c.strokeStyle = rgbaStr(AK_PEARL, Math.min(0.88, (0.50 + bloom * 0.32) * fade));
            c.lineWidth = T.w + 0.35;
            c.beginPath();
            let started = false;
            for (let k = 1; k < T.pts.length; k++) {
              const s0 = T.segLens[k - 1], s1 = T.segLens[k];
              if (s1 < dist0 || s0 > dist1) continue;
              const segL = Math.max(1e-4, s1 - s0);
              const f0 = Math.max(0, (dist0 - s0) / segL);
              const f1 = Math.min(1, (dist1 - s0) / segL);
              const ax = scr[k - 1].x + (scr[k].x - scr[k - 1].x) * f0;
              const ay = scr[k - 1].y + (scr[k].y - scr[k - 1].y) * f0;
              const bx = scr[k - 1].x + (scr[k].x - scr[k - 1].x) * f1;
              const by = scr[k - 1].y + (scr[k].y - scr[k - 1].y) * f1;
              if (!started) { c.moveTo(ax, ay); started = true; }
              else c.lineTo(ax, ay);
              c.lineTo(bx, by);
            }
            c.stroke();
          }
        }
      }
    }

    // 1. Back-layer 45deg/90deg architectural traces (softly veiled behind the twilight mist)
    drawTraces(true);

    // 2. Pre-baked Theme-Unified Twilight Mineral Mist + Out-of-Focus Deep-Field Crystal Shards
    {
      const key = W + "x" + H + "@" + Math.round(S);
      if (akMistKey !== key) {
        buildAkMist(W, H, S, artDpr);
        akMistKey = key;
      }
      if (akMistCanvas) {
        c.save();
        const mx = -artParX * 7 + Math.sin(t * 0.24) * 2.5;
        const my = -artParY * 5 + Math.cos(t * 0.19) * 2.0;
        c.globalAlpha = Math.min(0.95, 0.80 + 0.06 * Math.sin(t * 0.42) + bloom * 0.12);
        c.drawImage(akMistCanvas, mx - 8, my - 8, W + 16, H + 16);
        c.restore();
      }
    }

    // 3. Restrained Theme-Unified Periwinkle-Lavender Seam Glow Behind the Tectonic Fault
    {
      const pCore = pXY(-0.02, -0.04, -0.02);
      const rg = c.createRadialGradient(pCore.x, pCore.y, 0, pCore.x, pCore.y, 0.58 * S);
      rg.addColorStop(0, rgbaStr(AK_LAV, 0.13 + artFracturePos * 0.07 + bloom * 0.10));
      rg.addColorStop(0.50, rgbaStr(AK_PERI, 0.045));
      rg.addColorStop(1, rgbaStr(AK_PERI, 0));
      c.fillStyle = rg;
      c.fillRect(0, 0, W, H);
    }

    // 4. Hero Antigravity A — Recursive BSP Chiseled Crystal Slabs & Micro-Splinter Cascade
    //    (Directional key-lit specular bevels + recessed inset terraces + selective 45deg micro-engraving)
    {
      const newestWave = artWaves.length ? artWaves[artWaves.length - 1] : null;
      let clickX = null, clickY = null;
      if (newestWave && newestWave !== artLastClickRef) {
        artLastClickRef = newestWave;
        clickX = newestWave.x;
        clickY = newestWave.y;
      }

      const kSpring = 22, kDamp = 6.2;
      for (let i = 0; i < AK_PLATES.length; i++) {
        const P = AK_PLATES[i];
        const levY = Math.sin(t * 0.48 + P.phase) * P.amp;
        const levX = Math.cos(t * 0.36 + P.phase) * P.amp * 0.55;
        const sep = artFracturePos * 0.040;
        const pc = pXY(P.cx + levX + P.fx * sep, P.cy + levY + P.fy * sep, P.z);

        let fx = -kSpring * P.ox - kDamp * P.vx;
        let fy = -kSpring * P.oy - kDamp * P.vy;
        let pGlow = 0;
        if (pointerInside) {
          const dx = pc.x + P.ox - artMouseX;
          const dy = pc.y + P.oy - artMouseY;
          const d2 = dx * dx + dy * dy;
          if (d2 < 5625 && d2 > 0.01) {
            const d = Math.sqrt(d2), inf = 1 - d / 75;
            fx += (dx / d) * 300 * inf * inf;
            fy += (dy / d) * 300 * inf * inf;
            pGlow = inf;
          }
        }
        if (clickX !== null) {
          const dx = pc.x + P.ox - clickX;
          const dy = pc.y + P.oy - clickY;
          const d = Math.sqrt(dx * dx + dy * dy) + 12;
          const imp = Math.min(170, 5000 / (d + 25));
          P.vx += (dx / d) * imp;
          P.vy += (dy / d) * imp;
        }
        P.vx += fx * dt; P.vy += fy * dt;
        P.ox += P.vx * dt; P.oy += P.vy * dt;

        const baseOffX = (levX + P.fx * sep) * S + P.ox;
        const baseOffY = (levY + P.fy * sep) * S + P.oy;
        const p0Ref = pXY(0, 0, P.z);

        const sPts = [];
        let minY = 1e9, maxY = -1e9, minX = 1e9, maxX = -1e9;
        c.beginPath();
        for (let k = 0; k < P.pts.length; k++) {
          const sx = p0Ref.x + P.pts[k].x * S + baseOffX;
          const sy = p0Ref.y + P.pts[k].y * S + baseOffY;
          sPts.push(sx, sy);
          if (sx < minX) minX = sx; if (sx > maxX) maxX = sx;
          if (sy < minY) minY = sy; if (sy > maxY) maxY = sy;
          if (k === 0) c.moveTo(sx, sy);
          else c.lineTo(sx, sy);
        }
        c.closePath();

        const tCol = akThemeCol(P.cy, 0);
        const hiCol = akThemeCol(P.cy, 0.58);

        if (P.isLit) {
          // Chiseled translucent frosted periwinkle-lavender-sakura quartz facet
          const g = c.createLinearGradient(minX, minY, maxX, maxY);
          g.addColorStop(0, rgbaStr(hiCol, Math.min(0.68, (P.bright * 1.35 + pGlow * 0.24 + bloom * 0.14) * gl)));
          g.addColorStop(0.58, rgbaStr(tCol, (P.bright * 0.68 + pGlow * 0.14) * gl));
          g.addColorStop(1, rgbaStr(AK_SLATE, P.bright * 0.24));
          c.fillStyle = g;
          c.fill();
        } else {
          // Deep twilight violet-obsidian shadow slab (unified with sidebar glass)
          const g = c.createLinearGradient(minX, minY, maxX, maxY);
          g.addColorStop(0, rgbaStr(AK_OBS_A, P.bright));
          g.addColorStop(1, rgbaStr(AK_OBS_B, Math.min(0.90, P.bright + 0.18)));
          c.fillStyle = g;
          c.fill();
        }

        // Pre-clipped 45deg micro-engraved hatching inside 3-4 larger slabs (zero c.clip() -> zero Windows Skia stencil stall!)
        if (P.hatchSegs) {
          const segs = P.hatchSegs;
          c.strokeStyle = rgbaStr(hiCol, (P.isLit ? 0.14 : 0.11) * gl);
          c.lineWidth = 0.35;
          c.beginPath();
          for (let j = 0; j < segs.length; j += 4) {
            c.moveTo(p0Ref.x + segs[j] * S + baseOffX, p0Ref.y + segs[j + 1] * S + baseOffY);
            c.lineTo(p0Ref.x + segs[j + 2] * S + baseOffX, p0Ref.y + segs[j + 3] * S + baseOffY);
          }
          c.stroke();
        }

        // Whisper-thin full base rim (never thick cartoon outlines!)
        c.beginPath();
        for (let k = 0; k < sPts.length; k += 2) {
          if (k === 0) c.moveTo(sPts[k], sPts[k + 1]);
          else c.lineTo(sPts[k], sPts[k + 1]);
        }
        c.closePath();
        c.lineWidth = P.isMicro ? 0.35 : 0.42;
        c.strokeStyle = rgbaStr(tCol, (P.isLit ? 0.28 : 0.24) * gl + pGlow * 0.30);
        c.stroke();

        // Directional top-left key-lit specular bevel highlight ONLY on lit crystal edges (real cut-quartz feel!)
        if (!P.isMicro) {
          const nPts = P.pts.length;
          c.lineWidth = 0.68;
          c.strokeStyle = rgbaStr(AK_PEARL, Math.min(0.90, ((P.isLit ? 0.56 : 0.38) + pGlow * 0.38 + bloom * 0.20) * gl));
          c.beginPath();
          for (let k = 0; k < nPts; k++) {
            const x1 = sPts[k * 2], y1 = sPts[k * 2 + 1];
            const nk = (k + 1) % nPts;
            const x2 = sPts[nk * 2], y2 = sPts[nk * 2 + 1];
            const ex = x2 - x1, ey = y2 - y1;
            const el = Math.hypot(ex, ey) || 1;
            // Outward normal for CW polygon in screen coords: (ey/el, -ex/el)
            const nx = ey / el, ny = -ex / el;
            // Key light from upper-left (-0.55, -0.84)
            if (nx * -0.55 + ny * -0.84 > 0.22) {
              c.moveTo(x1, y1);
              c.lineTo(x2, y2);
            }
          }
          c.stroke();
        }

        // Recessed inset terrace hairline frame on larger sculptural slabs (exquisite architectural micro-detail!)
        if (P.insetPts) {
          c.lineWidth = 0.36;
          c.strokeStyle = rgbaStr(hiCol, (P.isLit ? 0.20 : 0.16) * gl + pGlow * 0.22);
          c.beginPath();
          for (let k = 0; k < P.insetPts.length; k++) {
            const ix = p0Ref.x + P.insetPts[k].x * S + baseOffX;
            const iy = p0Ref.y + P.insetPts[k].y * S + baseOffY;
            if (k === 0) c.moveTo(ix, iy);
            else c.lineTo(ix, iy);
          }
          c.closePath();
          c.stroke();
        }
      }
    }

    // 5. Foreground Laser-Fine Stepped 45deg/90deg Architectural Traces
    drawTraces(false);

    // 6. Restrained Upward-Drifting Atmospheric Stardust (theme-unified periwinkle -> sakura)
    c.save();
    c.globalCompositeOperation = "lighter";
    {
      for (let i = 0; i < AK_DUST.length; i++) {
        const m = AK_DUST[i];
        m.y += m.vy * dt * (1 + artSpinBoost * 0.7);
        m.x += m.vx * dt;
        if (m.y < -1.18) { m.y = 1.18; m.x = (artRand() * 2 - 1) * 0.82; }
        const p = pXY(m.x, m.y, m.z);
        const tw = 0.45 + 0.55 * Math.sin(t * 1.2 + m.tw);
        const edgeFade = Math.sin(Math.max(0, Math.min(1, (m.y + 1.18) / 2.36)) * Math.PI);
        const a = (0.24 + bloom * 0.18) * tw * edgeFade;
        c.fillStyle = rgbaStr(akThemeCol(m.y, 0.45), a);
        c.fillRect(p.x - m.r * 0.5, p.y - m.r * 0.5, m.r, m.r);
      }
    }

    // 7. Restrained Click Feedback: Razor Pearl-Lavender Tectonic Fault Flash
    for (let i = artWaves.length - 1; i >= 0; i--) {
      const wv = artWaves[i];
      wv.r += wv.vr * dt * 1.15;
      wv.alpha -= dt * 1.45;
      if (wv.alpha <= 0) { artWaves.splice(i, 1); continue; }
      if (wv.col !== COL_SAPPHIRE) continue;
      const len = wv.r * 0.88;
      const g = c.createLinearGradient(wv.x - len * 0.6, wv.y + len * 0.8, wv.x + len * 0.6, wv.y - len * 0.8);
      g.addColorStop(0, rgbaStr(AK_PEARL, 0));
      g.addColorStop(0.5, rgbaStr(AK_PEARL, wv.alpha * 0.45));
      g.addColorStop(1, rgbaStr(AK_PEARL, 0));
      c.strokeStyle = g;
      c.lineWidth = 0.65;
      c.beginPath();
      c.moveTo(wv.x - len * 0.6, wv.y + len * 0.8);
      c.lineTo(wv.x + len * 0.6, wv.y - len * 0.8);
      c.stroke();
    }
    if (artBursts.length) artBursts.length = 0;
    c.restore();
  }

  const onArtPointerMove = (ev) => {
    if (!artCanvas) return;
    const rect = artCanvas.getBoundingClientRect();
    const nx = ev.clientX - rect.left;
    const ny = ev.clientY - rect.top;
    if (artMouseActive) {
      artMouseVx = Math.max(-60, Math.min(60, nx - artMouseX));
      artMouseVy = Math.max(-60, Math.min(60, ny - artMouseY));
    }
    artMouseX = nx;
    artMouseY = ny;
    artMouseActive = true;
  };
  const onArtPointerLeave = () => {
    artMouseActive = false;
  };
  const onArtPointerDown = (ev) => {
    if (!artCanvas || !artWrap) return;
    if (ev.target && ev.target.closest && ev.target.closest("button, a, input, [role='button']")) return;
    const rect = artCanvas.getBoundingClientRect();
    if (ev.clientX < rect.left || ev.clientX > rect.right || ev.clientY < rect.top || ev.clientY > rect.bottom) return;
    const lx = ev.clientX - rect.left;
    const ly = ev.clientY - rect.top;
    artSpinBoost = Math.min(4.5, artSpinBoost + 1.6);
    artWaves.push({ x: lx, y: ly, r: 6, vr: 145, alpha: 0.9, col: COL_SAPPHIRE });
    artWaves.push({ x: lx, y: ly, r: 2, vr: 95, alpha: 0.75, col: COL_AMBER });
    const palette = [COL_EMERALD, COL_SAPPHIRE, COL_AMBER, COL_CORAL, COL_SAKURA];
    for (let k = 0; k < 12; k++) {
      const ang = (k / 12) * Math.PI * 2 + (artRand() - 0.5) * 0.25;
      const spd = 40 + artRand() * 70;
      artBursts.push({
        x: lx,
        y: ly,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        r: 1.0 + artRand() * 1.4,
        alpha: 0.95,
        col: palette[k % palette.length],
      });
    }
  };
  const onArtVisibility = () => {
    if (!document.hidden && BG_ENABLED && !artRaf) {
      artLastTs = 0;
      artRaf = requestAnimationFrame(renderSidebarArtFrame);
    }
  };

  // Sidebar geometric canvas sculpture disabled for lighter CPU/GPU overhead
  document.getElementById(SIDEBAR_ART_ID)?.remove();

  // --- Antigravity Sidebar Wallpaper & Pet Toggles (above Settings; includes community contribution from @wangwei-028) ---
  let sidebarVisible = ${currentPrefs.petVisible ? "true" : "false"};
  let sidebarTogglePending = false;
  let sidebarBgEnabled = BG_ENABLED;
  let sidebarBgPending = false;

  // --- Instant Starlight Glass Tooltip for Sidebar Icons, Perched Radial Orbs & Effort Slider ---
  document.getElementById(HOVER_TIP_ID)?.remove();
  let hoverTipEl = null;
  let activeTipTarget = null;
  let hoverTipTimer = null;

  function ensureHoverTipEl() {
    if (hoverTipEl && document.body.contains(hoverTipEl)) return hoverTipEl;
    hoverTipEl = document.createElement("div");
    hoverTipEl.id = HOVER_TIP_ID;
    hoverTipEl.setAttribute("role", "tooltip");
    hoverTipEl.setAttribute("aria-hidden", "true");
    document.body.appendChild(hoverTipEl);
    return hoverTipEl;
  }

  function positionHoverTip(target) {
    if (!hoverTipEl || !target || !document.body.contains(target)) return;
    const r = target.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) {
      hideHoverTip();
      return;
    }
    const vw = Math.max(200, window.innerWidth || 1280);
    const vh = Math.max(200, window.innerHeight || 800);
    const tw = hoverTipEl.offsetWidth || 120;
    const th = hoverTipEl.offsetHeight || 26;
    let x = Math.round(r.left + r.width * 0.5 - tw * 0.5);
    x = Math.max(8, Math.min(vw - tw - 8, x));
    let y = Math.round(r.top - th - 8);
    if (y < 8) y = Math.min(vh - th - 8, Math.round(r.bottom + 8));
    hoverTipEl.style.left = x + "px";
    hoverTipEl.style.top = y + "px";
  }

  function hideHoverTip() {
    if (hoverTipTimer) {
      clearTimeout(hoverTipTimer);
      hoverTipTimer = null;
    }
    activeTipTarget = null;
    if (hoverTipEl) {
      hoverTipEl.classList.remove("gh-tip-show");
      hoverTipEl.setAttribute("aria-hidden", "true");
    }
  }

  function setGhTip(el, text) {
    if (!el) return;
    const clean = String(text || "").trim();
    if (!clean) return;
    el.dataset.ghTip = clean;
    el.setAttribute("aria-label", clean);
    if (el.hasAttribute("title")) el.removeAttribute("title");
    if (activeTipTarget === el && hoverTipEl && hoverTipEl.classList.contains("gh-tip-show")) {
      hoverTipEl.textContent = clean;
      positionHoverTip(el);
    }
  }

  function resolveGhTipTarget(node) {
    if (!node || !(node instanceof Element)) return null;
    const hit = node.closest(
      "#" +
        SIDEBAR_CTRL_ID +
        " button, #" +
        COMPOSER_PEEK_ID +
        " .gh-peek-orb, #" +
        COMPOSER_PEEK_ID +
        " .gh-peek-upd, #" +
        CODEX_SLIDER_ID
    );
    if (!hit) return null;
    if (!hit.dataset.ghTip && hit.getAttribute("title")) {
      setGhTip(hit, hit.getAttribute("title"));
    }
    return hit.dataset.ghTip ? hit : null;
  }

  function showHoverTipNow(target) {
    if (!target || !document.body.contains(target)) return;
    if (typeof codexSliderDragging !== "undefined" && codexSliderDragging) return;
    if (typeof peekIsSliding !== "undefined" && peekIsSliding) return;
    const txt = target.dataset.ghTip || "";
    if (!txt) return;
    const el = ensureHoverTipEl();
    activeTipTarget = target;
    el.textContent = txt;
    positionHoverTip(target);
    el.setAttribute("aria-hidden", "false");
    el.classList.add("gh-tip-show");
  }

  const onGhTipPointerOver = (ev) => {
    const target = resolveGhTipTarget(ev.target);
    if (!target) return;
    if (target === activeTipTarget) return;
    if (hoverTipTimer) clearTimeout(hoverTipTimer);
    hoverTipTimer = setTimeout(() => {
      hoverTipTimer = null;
      showHoverTipNow(target);
    }, 45);
  };

  const onGhTipPointerOut = (ev) => {
    if (!activeTipTarget && !hoverTipTimer) return;
    const fromTarget = resolveGhTipTarget(ev.target);
    if (!fromTarget) return;
    const rel = ev.relatedTarget;
    if (rel && rel instanceof Node && fromTarget.contains(rel)) return;
    hideHoverTip();
  };

  document.addEventListener("pointerover", onGhTipPointerOver, true);
  document.addEventListener("pointerout", onGhTipPointerOut, true);
  window.addEventListener("scroll", hideHoverTip, true);
  window.addEventListener("blur", hideHoverTip);

  function paintSidebarSwitch(track, knob, on) {
    if (!track || !knob) return;
    track.style.background = on
      ? "linear-gradient(90deg, rgba(114, 158, 255, 0.56), rgba(176, 148, 244, 0.52) 55%, rgba(238, 156, 210, 0.58))"
      : "rgba(156, 168, 204, 0.18)";
    track.style.boxShadow = on
      ? "inset 0 0 0 1px rgba(214, 228, 255, 0.28)"
      : "inset 0 0 0 1px rgba(156, 168, 204, 0.24)";
    knob.style.transform = on ? "translateX(10px)" : "translateX(0px)";
    knob.style.background = on ? "#f6f8ff" : "rgba(198, 208, 236, 0.68)";
  }

  function renderSidebarState(row) {
    if (!row) return;
    paintSidebarSwitch(row.querySelector("[data-gh-sw-track]"), row.querySelector("[data-gh-sw-knob]"), sidebarVisible);
    const baseColor = sidebarBgEnabled ? "rgba(238, 242, 255, 0.80)" : "var(--sidebar-foreground, currentColor)";
    const wpEl = row.querySelector('[data-gh-role="wallpaper"]');
    const tgEl = row.querySelector('[data-gh-role="toggle"]');
    if (tgEl) {
      if (!tgEl.matches(":hover")) {
        tgEl.style.color = baseColor;
        tgEl.style.opacity = sidebarVisible ? "1" : "0.72";
      } else {
        tgEl.style.opacity = "1";
      }
    }
    if (wpEl) {
      wpEl.innerHTML = sidebarBgEnabled
        ? '<svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.5" fill="currentColor" stroke="none"/><path d="M21 16l-5.2-5.2L6 20"/></svg>'
        : '<svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4h9.5A2.5 2.5 0 0 1 21 6.5V16"/><path d="M21 20H5.5A2.5 2.5 0 0 1 3 17.5v-11c0-.6.2-1.1.6-1.5"/><path d="M16.5 16.5L13.5 13.5 6 20"/><line x1="3" y1="3" x2="21" y2="21"/></svg>';
      if (!wpEl.matches(":hover")) {
        if (sidebarBgEnabled) {
          wpEl.style.color = "rgba(186, 206, 255, 0.82)";
          wpEl.style.opacity = "1";
        } else {
          wpEl.style.color = "var(--sidebar-foreground, currentColor)";
          wpEl.style.opacity = "0.68";
        }
      }
    }
    const perched = sidebarVisible && petDockMode === "composer";
    // Hide mat/blur/dim icons when wallpaper is disabled OR when perched on composer (halo provides them)
    ["mat", "blur", "dim"].forEach((role) => {
      const el = row.querySelector('[data-gh-role="' + role + '"]');
      if (el) el.style.display = (!sidebarBgEnabled || perched) ? "none" : "flex";
    });
    const dockBtn = row.querySelector('[data-gh-role="dock"]');
    if (dockBtn) {
      dockBtn.style.display = sidebarVisible ? "flex" : "none";
      const L = SIDEBAR_I18N[sidebarLang] || SIDEBAR_I18N["zh-CN"] || {};
      dockBtn.innerHTML = perched
        ? '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17L17 7"/><path d="M9 7h8v8"/></svg>'
        : '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="13" width="18" height="8" rx="3"/><path d="M12 3v7"/><path d="M9 7l3 3 3-3"/></svg>';
      setGhTip(
        dockBtn,
        perched
          ? (L.unperchTitle || "让哈基米从输入框跳回桌面")
          : (L.perchTitle || "让哈基米爬到输入框上趴着")
      );
      if (!dockBtn.matches(":hover")) {
        if (sidebarBgEnabled) {
          dockBtn.style.color = perched ? "rgba(246, 198, 236, 0.88)" : "rgba(243,244,246,0.52)";
          dockBtn.style.opacity = "1";
        } else {
          dockBtn.style.color = perched ? "#c026d3" : "var(--sidebar-foreground, currentColor)";
          dockBtn.style.opacity = perched ? "0.92" : "0.68";
        }
      }
    }
  }

  function isHorizontalFlexOrGrid(el) {
    if (!el || el === document.body || el === document.documentElement) return false;
    try {
      const cs = getComputedStyle(el);
      const disp = cs.display || "";
      if (disp.includes("flex")) {
        return !String(cs.flexDirection || "").startsWith("column");
      }
      if (disp.includes("grid")) {
        const cols = String(cs.gridTemplateColumns || "").trim().split(/\\s+/).filter(Boolean);
        return cols.length > 1;
      }
    } catch {}
    return false;
  }

  function ensureSidebarControl() {
    let existing = document.getElementById(SIDEBAR_CTRL_ID);
    if (existing && document.body.contains(existing)) {
      if (!isHorizontalFlexOrGrid(existing.parentElement)) {
        renderSidebarState(existing);
        return;
      }
      existing.remove();
    }
    const sidebarNav = findSidebarNav();
    const rootScope = sidebarNav || document;
    const settingsBtn =
      rootScope.querySelector('[data-testid="settings-button"]') ||
      Array.from(rootScope.querySelectorAll("button, a")).find((el) => {
        const txt = (el.textContent || "").trim();
        const lbl = (el.getAttribute("aria-label") || el.getAttribute("title") || "").trim();
        return /^(Settings|设置|設定|설정)$/i.test(txt) || /^(Settings|设置|設定|설정)$/i.test(lbl);
      });
    if (!settingsBtn || !settingsBtn.parentElement) return;

    // Walk up out of any horizontal flex/grid footer row (e.g. Windows Antigravity icon toolbar)
    // so the Hakimi row always sits cleanly on its own full-width line above Settings, matching macOS!
    let mountAnchor = settingsBtn;
    let mountParent = settingsBtn.parentElement;
    let steppedOutOfHorizontal = false;
    while (mountParent && mountParent !== sidebarNav && isHorizontalFlexOrGrid(mountParent) && mountParent.parentElement) {
      mountAnchor = mountParent;
      mountParent = mountParent.parentElement;
      steppedOutOfHorizontal = true;
    }

    let padL = "";
    let padR = "";
    if (steppedOutOfHorizontal) {
      try {
        const acs = getComputedStyle(mountAnchor);
        if (acs.paddingLeft && acs.paddingLeft !== "0px") padL = acs.paddingLeft;
        if (acs.paddingRight && acs.paddingRight !== "0px") padR = acs.paddingRight;
      } catch {}
    }

    const row = document.createElement("div");
    row.id = SIDEBAR_CTRL_ID;
    row.style.cssText =
      "display:flex;align-items:center;gap:1px;width:100%;flex:none;box-sizing:border-box;padding-top:6px;margin-top:4px;" +
      (padL ? "padding-left:" + padL + ";" : "") +
      (padR ? "padding-right:" + padR + ";" : "") +
      (steppedOutOfHorizontal ? "padding-bottom:2px;" : "");

    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.title = "显示 / 隐藏 哈基米桌宠";
    toggleBtn.style.cssText =
      "flex:1 1 auto;min-width:0;height:30px;display:flex;align-items:center;justify-content:space-between;gap:6px;padding:0 6px 0 8px;border-radius:6px;border:none;background:transparent;color:rgba(238,242,255,0.80);font-size:13px;font-weight:400;cursor:pointer;transition:background 0.14s ease,color 0.14s ease;";
    toggleBtn.innerHTML =
      '<span style="display:flex;align-items:center;gap:7px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' +
      '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" style="flex:none;"><rect x="3.5" y="3.5" width="9" height="9" transform="rotate(45 8 8)" stroke="rgba(164,202,255,0.72)" stroke-width="1"/><circle cx="8" cy="8" r="1.4" fill="rgba(238,218,172,0.88)"/><path d="M8 1V3.2M8 12.8V15M1 8H3.2M12.8 8H15" stroke="rgba(242,166,216,0.58)" stroke-width="0.9"/></svg>' +
      '<span>哈基米</span></span>' +
      '<span data-gh-sw-track style="flex:none;width:24px;height:14px;border-radius:999px;padding:2px;box-sizing:border-box;display:inline-flex;align-items:center;transition:background 0.16s ease,box-shadow 0.16s ease;">' +
      '<span data-gh-sw-knob style="width:10px;height:10px;border-radius:999px;transition:transform 0.16s ease,background 0.16s ease;"></span></span>';
    toggleBtn.addEventListener("mouseenter", () => {
      toggleBtn.style.background = sidebarBgEnabled ? "rgba(255, 255, 255, 0.06)" : "rgba(128, 136, 168, 0.12)";
      toggleBtn.style.color = sidebarBgEnabled ? "#ffffff" : "var(--sidebar-foreground, currentColor)";
      toggleBtn.style.opacity = "1";
    });
    toggleBtn.addEventListener("mouseleave", () => {
      toggleBtn.style.background = "transparent";
      toggleBtn.style.color = sidebarBgEnabled ? "rgba(238, 242, 255, 0.80)" : "var(--sidebar-foreground, currentColor)";
      toggleBtn.style.opacity = sidebarVisible ? "1" : "0.72";
    });
    const flashSidebarOfflineTip = (btn) => {
      try {
        const el = ensureHoverTipEl();
        activeTipTarget = btn;
        el.textContent = "哈基米后台服务未运行，请重新启动主题服务";
        positionHoverTip(btn);
        el.setAttribute("aria-hidden", "false");
        el.classList.add("gh-tip-show");
        if (hoverTipTimer) clearTimeout(hoverTipTimer);
        hoverTipTimer = setTimeout(() => {
          hoverTipTimer = null;
          if (activeTipTarget === btn) hideHoverTip();
        }, 2600);
      } catch {}
    };

    toggleBtn.addEventListener("click", () => {
      if (sidebarTogglePending) return;
      const prevVis = sidebarVisible;
      const nextVis = !prevVis;
      sidebarVisible = nextVis;
      sidebarTogglePending = true;
      if (!nextVis) renderComposerSnapPreview(false);
      renderSidebarState(row);
      ensureComposerPeek();
      fetch("http://127.0.0.1:${PORT}/api/pet-toggle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ visible: nextVis }),
      })
        .then((r) => r.json())
        .then((d) => {
          if (typeof d?.visible === "boolean") sidebarVisible = d.visible;
          if (typeof d?.dockMode === "string") petDockMode = d.dockMode;
          renderSidebarState(document.getElementById(SIDEBAR_CTRL_ID) || row);
          ensureComposerPeek();
        })
        .catch(() => {
          sidebarVisible = prevVis;
          renderSidebarState(document.getElementById(SIDEBAR_CTRL_ID) || row);
          ensureComposerPeek();
          flashSidebarOfflineTip(toggleBtn);
        })
        .finally(() => {
          sidebarTogglePending = false;
        });
    });

    const wpBtn = document.createElement("button");
    wpBtn.type = "button";
    wpBtn.dataset.ghRole = "wallpaper";
    wpBtn.title = "切换 主题壁纸 / 原版界面";
    wpBtn.style.cssText =
      "width:22px;height:30px;flex:none;display:flex;align-items:center;justify-content:center;border-radius:6px;border:none;background:transparent;color:rgba(186,206,255,0.82);cursor:pointer;transition:background 0.14s ease,color 0.14s ease,opacity 0.14s ease;";
    wpBtn.addEventListener("mouseenter", () => {
      wpBtn.style.background = sidebarBgEnabled ? "rgba(255, 255, 255, 0.06)" : "rgba(128, 136, 168, 0.12)";
      wpBtn.style.color = sidebarBgEnabled ? "#ffffff" : "var(--sidebar-foreground, currentColor)";
      wpBtn.style.opacity = "1";
    });
    wpBtn.addEventListener("mouseleave", () => {
      wpBtn.style.background = "transparent";
      if (sidebarBgEnabled) {
        wpBtn.style.color = "rgba(186, 206, 255, 0.82)";
        wpBtn.style.opacity = "1";
      } else {
        wpBtn.style.color = "var(--sidebar-foreground, currentColor)";
        wpBtn.style.opacity = "0.68";
      }
    });
    wpBtn.addEventListener("click", () => {
      if (sidebarBgPending) return;
      const prev = sidebarBgEnabled;
      sidebarBgEnabled = !prev;
      sidebarBgPending = true;
      renderSidebarState(row);
      fetch("http://127.0.0.1:${PORT}/api/wallpaper", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bgEnabled: sidebarBgEnabled }),
      })
        .then((r) => r.json())
        .then((d) => {
          if (typeof d?.bgEnabled === "boolean") sidebarBgEnabled = d.bgEnabled;
        })
        .catch(() => {
          sidebarBgEnabled = prev;
          flashSidebarOfflineTip(wpBtn);
        })
        .finally(() => {
          sidebarBgPending = false;
          renderSidebarState(document.getElementById(SIDEBAR_CTRL_ID));
        });
    });

    const dockBtn = document.createElement("button");
    dockBtn.type = "button";
    dockBtn.dataset.ghRole = "dock";
    dockBtn.style.cssText =
      "width:22px;height:30px;flex:none;display:flex;align-items:center;justify-content:center;border-radius:6px;border:none;background:transparent;color:rgba(243,244,246,0.52);cursor:pointer;transition:background 0.14s ease,color 0.14s ease,opacity 0.14s ease;";
    dockBtn.addEventListener("mouseenter", () => {
      dockBtn.style.background = sidebarBgEnabled ? "rgba(255, 255, 255, 0.06)" : "rgba(128, 136, 168, 0.12)";
      dockBtn.style.color = sidebarBgEnabled ? "#ffffff" : "var(--sidebar-foreground, currentColor)";
      dockBtn.style.opacity = "1";
    });
    dockBtn.addEventListener("mouseleave", () => {
      dockBtn.style.background = "transparent";
      const perched = sidebarVisible && petDockMode === "composer";
      if (sidebarBgEnabled) {
        dockBtn.style.color = perched ? "rgba(246, 198, 236, 0.88)" : "rgba(243,244,246,0.52)";
        dockBtn.style.opacity = "1";
      } else {
        dockBtn.style.color = perched ? "#c026d3" : "var(--sidebar-foreground, currentColor)";
        dockBtn.style.opacity = perched ? "0.92" : "0.68";
      }
    });
    dockBtn.addEventListener("click", () => {
      const currentlyPerched = sidebarVisible && petDockMode === "composer";
      const nextDock = currentlyPerched ? "desktop" : "composer";
      fetch("http://127.0.0.1:${PORT}/api/pet-dock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dockMode: nextDock }),
      })
        .then((r) => r.json())
        .then((d) => {
          if (typeof d?.visible === "boolean") sidebarVisible = d.visible;
          if (typeof d?.dockMode === "string") petDockMode = d.dockMode;
          renderSidebarState(row);
          ensureComposerPeek();
        })
        .catch(() => flashSidebarOfflineTip(dockBtn));
    });

    const dimBtn = document.createElement("button");
    dimBtn.type = "button";
    dimBtn.title = "切换背景亮度（极暗 / 偏暗 / 适中 / 较亮）";
    dimBtn.innerHTML =
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
    dimBtn.style.cssText =
      "width:23px;height:30px;flex:none;display:flex;align-items:center;justify-content:center;border-radius:6px;border:none;background:transparent;color:rgba(243,244,246,0.52);cursor:pointer;transition:background 0.14s ease,color 0.14s ease;";
    dimBtn.addEventListener("mouseenter", () => {
      dimBtn.style.background = "rgba(255, 255, 255, 0.06)";
      dimBtn.style.color = "#ffffff";
    });
    dimBtn.addEventListener("mouseleave", () => {
      dimBtn.style.background = "transparent";
      dimBtn.style.color = "rgba(243,244,246,0.52)";
    });
    dimBtn.addEventListener("click", () => {
      fetch("http://127.0.0.1:${PORT}/api/bg-dim", { method: "POST" }).catch(() => flashSidebarOfflineTip(dimBtn));
    });

    const blurBtn = document.createElement("button");
    blurBtn.type = "button";
    blurBtn.title = "切换背景模糊（清晰 / 微雾 / 柔和 / 深模糊）";
    blurBtn.innerHTML =
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/></svg>';
    blurBtn.style.cssText =
      "width:22px;height:30px;flex:none;display:flex;align-items:center;justify-content:center;border-radius:6px;border:none;background:transparent;color:rgba(243,244,246,0.52);cursor:pointer;transition:background 0.14s ease,color 0.14s ease;";
    blurBtn.addEventListener("mouseenter", () => {
      blurBtn.style.background = "rgba(255, 255, 255, 0.06)";
      blurBtn.style.color = "#ffffff";
    });
    blurBtn.addEventListener("mouseleave", () => {
      blurBtn.style.background = "transparent";
      blurBtn.style.color = "rgba(243,244,246,0.52)";
    });
    blurBtn.addEventListener("click", () => {
      fetch("http://127.0.0.1:${PORT}/api/bg-blur", { method: "POST" }).catch(() => flashSidebarOfflineTip(blurBtn));
    });

    let matClicks = 0;
    let matClickAt = 0;
    const matBtn = document.createElement("button");
    matBtn.type = "button";
    matBtn.title = "切换玻璃质感（晶曜 / 丝绒 / 极光）· 连点 5 下触发彩蛋";
    matBtn.innerHTML =
      '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 21 9 12 22 3 9 12 2"/><line x1="3" y1="9" x2="21" y2="9"/></svg>';
    matBtn.style.cssText =
      "width:22px;height:30px;flex:none;display:flex;align-items:center;justify-content:center;border-radius:6px;border:none;background:transparent;color:rgba(243,244,246,0.52);cursor:pointer;transition:background 0.14s ease,color 0.14s ease;";
    matBtn.addEventListener("mouseenter", () => {
      matBtn.style.background = "rgba(255, 255, 255, 0.06)";
      matBtn.style.color = "#ffffff";
    });
    matBtn.addEventListener("mouseleave", () => {
      matBtn.style.background = "transparent";
      matBtn.style.color = "rgba(243,244,246,0.52)";
    });
    matBtn.addEventListener("click", () => {
      const now = Date.now();
      if (now - matClickAt < 1400) matClicks += 1;
      else matClicks = 1;
      matClickAt = now;
      if (matClicks >= 5) {
        matClicks = 0;
        triggerThemeResonance("twinstar");
        fetch("http://127.0.0.1:${PORT}/api/easter-egg", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ eggId: "twinstar", themeFx: "twinstar", source: "agy" }),
        }).catch(() => {});
        return;
      }
      fetch("http://127.0.0.1:${PORT}/api/theme-preset", { method: "POST" }).catch(() => flashSidebarOfflineTip(matBtn));
    });

    row.style.flexWrap = "nowrap";
    row.style.rowGap = "4px";
    toggleBtn.dataset.ghRole = "toggle";
    matBtn.dataset.ghRole = "mat";
    blurBtn.dataset.ghRole = "blur";
    dimBtn.dataset.ghRole = "dim";

    const updBtn = document.createElement("button");
    updBtn.type = "button";
    updBtn.dataset.ghRole = "update";
    updBtn.style.cssText =
      "display:none;align-items:center;gap:3px;border:1px solid rgba(253,230,138,0.48);background:linear-gradient(135deg,rgba(96,165,250,0.22),rgba(245,166,216,0.24));color:#fde68a;cursor:pointer;padding:1.5px 6px;border-radius:999px;font-size:10px;line-height:1.25;white-space:nowrap;flex-shrink:0;transition:all 0.15s ease;";
    updBtn.addEventListener("click", () => {
      const st = sidebarUpdateState || {};
      if (st.installing || st.restarting) return;
      if (st.pendingRestart || st.stage === "ready_to_restart") {
        fetch("http://127.0.0.1:${PORT}/api/update/restart", { method: "POST" }).catch(() => {});
        return;
      }
      fetch("http://127.0.0.1:${PORT}/api/update/apply", { method: "POST" }).catch(() => {});
    });

    const themeLabel = document.createElement("button");
    themeLabel.type = "button";
    themeLabel.dataset.ghRole = "pick-wp";
    themeLabel.title = "选择本地壁纸（MP4/MOV/WEBM 或 JPG/PNG/WEBP）";
    themeLabel.style.cssText =
      "flex:1 1 auto;min-width:0;height:30px;display:flex;align-items:center;gap:7px;padding:0 6px 0 8px;border-radius:6px;border:none;background:transparent;color:rgba(238,242,255,0.80);font-size:13px;font-weight:400;cursor:pointer;transition:background 0.14s ease,color 0.14s ease;";
    themeLabel.innerHTML =
      '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" style="flex:none;"><rect x="3.5" y="3.5" width="9" height="9" transform="rotate(45 8 8)" stroke="rgba(164,202,255,0.72)" stroke-width="1"/><circle cx="8" cy="8" r="1.4" fill="rgba(238,218,172,0.88)"/><path d="M8 1V3.2M8 12.8V15M1 8H3.2M12.8 8H15" stroke="rgba(242,166,216,0.58)" stroke-width="0.9"/></svg>' +
      '<span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">主题外观</span>';
    themeLabel.addEventListener("mouseenter", () => {
      themeLabel.style.background = sidebarBgEnabled ? "rgba(255, 255, 255, 0.06)" : "rgba(128, 136, 168, 0.12)";
      themeLabel.style.color = sidebarBgEnabled ? "#ffffff" : "var(--sidebar-foreground, currentColor)";
    });
    themeLabel.addEventListener("mouseleave", () => {
      themeLabel.style.background = "transparent";
      themeLabel.style.color = sidebarBgEnabled ? "rgba(238, 242, 255, 0.80)" : "var(--sidebar-foreground, currentColor)";
    });
    themeLabel.addEventListener("click", () => {
      fetch("http://127.0.0.1:${PORT}/api/pick-wallpaper", { method: "POST" }).catch(() => flashSidebarOfflineTip(themeLabel));
    });

    const modeBtn = document.createElement("button");
    modeBtn.type = "button";
    modeBtn.dataset.ghRole = "bg-mode";
    modeBtn.title = HAS_BG_VIDEO ? "当前：4K动态视频（点击切 2K静态省电丝滑模式）" : "当前：2K静态壁纸（点击切 4K动态视频）";
    modeBtn.innerHTML = HAS_BG_VIDEO
      ? '<svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 4 20 12 6 20 6 4"/></svg>'
      : '<svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>';
    modeBtn.style.cssText =
      "width:22px;height:30px;flex:none;display:flex;align-items:center;justify-content:center;border-radius:6px;border:none;background:transparent;color:rgba(243,244,246,0.58);cursor:pointer;transition:background 0.14s ease,color 0.14s ease;";
    modeBtn.addEventListener("mouseenter", () => {
      modeBtn.style.background = "rgba(255, 255, 255, 0.06)";
      modeBtn.style.color = "#ffffff";
    });
    modeBtn.addEventListener("mouseleave", () => {
      modeBtn.style.background = "transparent";
      modeBtn.style.color = "rgba(243,244,246,0.58)";
    });
    modeBtn.addEventListener("click", () => {
      const nextMode = HAS_BG_VIDEO ? "image" : "video";
      fetch("http://127.0.0.1:${PORT}/api/wallpaper", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bgMode: nextMode }),
      }).catch(() => flashSidebarOfflineTip(modeBtn));
    });

    row.appendChild(themeLabel);
    row.appendChild(modeBtn);
    row.appendChild(wpBtn);
    row.appendChild(matBtn);
    row.appendChild(blurBtn);
    row.appendChild(dimBtn);
    row.appendChild(updBtn);
    mountParent.insertBefore(row, mountAnchor);
    renderSidebarState(row);
    applySidebarI18n(row);
    if (BG_ENABLED) syncSidebarArtBounds();
  }

  function applySidebarI18n(rowEl) {
    if (!rowEl) return;
    const L = SIDEBAR_I18N[sidebarLang] || SIDEBAR_I18N["zh-CN"] || {};
    const tg = rowEl.querySelector('[data-gh-role="toggle"]');
    const wp = rowEl.querySelector('[data-gh-role="wallpaper"]');
    const mt = rowEl.querySelector('[data-gh-role="mat"]');
    const bl = rowEl.querySelector('[data-gh-role="blur"]');
    const dm = rowEl.querySelector('[data-gh-role="dim"]');
    const up = rowEl.querySelector('[data-gh-role="update"]');
    const pw = rowEl.querySelector('[data-gh-role="pick-wp"]');
    if (pw) setGhTip(pw, "更换本地动态/静态壁纸（MP4 / MOV / JPG / PNG）");
    if (wp && L.wallpaperTitle) {
      setGhTip(wp, L.wallpaperTitle);
    }
    if (tg) {
      setGhTip(tg, L.toggleTitle || tg.dataset.ghTip || tg.title || "显示 / 隐藏 哈基米桌宠");
      if (!tg.__ghLabelNode) {
        const w = document.createTreeWalker(tg, NodeFilter.SHOW_TEXT);
        let n;
        while ((n = w.nextNode())) {
          if (n.nodeValue && n.nodeValue.trim()) { tg.__ghLabelNode = n; break; }
        }
      }
      if (tg.__ghLabelNode && L.hakimi) tg.__ghLabelNode.nodeValue = L.hakimi;
    }
    if (mt && L.matTitle) setGhTip(mt, L.matTitle);
    if (bl && L.blurTitle) setGhTip(bl, L.blurTitle);
    if (dm && L.dimTitle) setGhTip(dm, L.dimTitle);
    if (up) {
      const st = sidebarUpdateState || {};
      const isReadyRestart = Boolean(st.pendingRestart || st.stage === "ready_to_restart");
      const isRestarting = Boolean(st.restarting || st.stage === "restarting");
      const showUpd = Boolean(st.hasUpdate || st.installing || isReadyRestart || isRestarting);
      up.style.display = showUpd ? "inline-flex" : "none";
      rowEl.style.flexWrap = showUpd ? "wrap" : "nowrap";
      if (showUpd) {
        const rv = st.installedVersion || st.remoteVersion || "";
        const fmt = (tpl, vars) => String(tpl || "").replace(/\\{(\\w+)\\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : ""));
        if (isRestarting) {
          up.textContent = "↻ …";
          setGhTip(up, L.restartTitle ? fmt(L.restartTitle, { v: rv }) : "Restarting…");
          up.style.borderColor = "rgba(110,231,183,0.62)";
          up.style.background = "linear-gradient(135deg,rgba(16,185,129,0.28),rgba(96,165,250,0.26))";
          up.style.color = "#a7f3d0";
          up.disabled = true;
        } else if (isReadyRestart) {
          up.textContent = "↻ " + (L.restartShort ? fmt(L.restartShort, { v: rv }) : "重启 v" + rv);
          setGhTip(up, L.restartTitle ? fmt(L.restartTitle, { v: rv }) : "v" + rv);
          up.style.borderColor = "rgba(110,231,183,0.72)";
          up.style.background = "linear-gradient(135deg,rgba(16,185,129,0.30),rgba(96,165,250,0.26))";
          up.style.color = "#d1fae5";
          up.disabled = false;
        } else {
          up.textContent = (L.updateShort ? fmt(L.updateShort, { v: rv }) : "v" + rv) + (st.installing && typeof st.progressPct === "number" ? " " + st.progressPct + "%" : "");
          setGhTip(up, L.updateTitle ? fmt(L.updateTitle, { v: rv }) : "v" + rv);
          up.style.borderColor = "rgba(253,230,138,0.48)";
          up.style.background = "linear-gradient(135deg,rgba(96,165,250,0.22),rgba(245,166,216,0.24))";
          up.style.color = "#fde68a";
          up.disabled = Boolean(st.installing);
        }
      }
    }
  }

  // --- Unified Single-Cat Live Animated Composer Perch + Radial Hover Switch Halo (v10.63) ---
  let peekCloseTimer = null;
  let peekHopTimer = null;
  let peekBubTimer = null;
  let peekBlinkTimer = null;
  let peekClipRaf = 0;
  let peekLastHopAt = 0;
  let peekPatCount = 0;
  let peekCanvas = null;
  let peekCtx = null;
  let peekCvsW = 264;
  let peekCvsH = 156;
  let peekActiveClip = null;
  const peekImgCache = new Map();

  function getPeekMetrics() {
    const sz = Math.max(180, Math.min(340, Number(peekSizePx) || 240));
    const scale = sz / 480;
    const catW = Math.round(236 * scale);
    const catH = Math.round(212 * scale);
    const cvsW = Math.round(528 * scale);
    const cvsH = Math.round(311 * scale);
    const halfW = Math.round(catW * 0.5);
    const halfH = Math.round(catH * 0.5);
    const R = Math.max(halfW + 22, halfH + 24);
    return {
      catW,
      catH,
      cvsW,
      cvsH,
      halfW,
      orb1X: -Math.round(R * 0.90),
      orb1Y: -Math.round(R * 0.42),
      orb2X: -Math.round(R * 0.34),
      orb2Y: -Math.round(R * 0.94),
      orb3X: Math.round(R * 0.34),
      orb3Y: -Math.round(R * 0.94),
      orb4X: Math.round(R * 0.90),
      orb4Y: -Math.round(R * 0.42),
      bridgeW: catW + 108,
      bridgeH: catH + 70,
      bubY: catH + 14,
      bubOpenY: catH + 50,
    };
  }

  function applyPeekMetricsToEl(el, resizeCanvas = false) {
    if (!el) return;
    const m = getPeekMetrics();
    el.style.setProperty("--gh-peek-w", m.catW + "px");
    el.style.setProperty("--gh-peek-h", m.catH + "px");
    el.style.setProperty("--gh-peek-half", m.halfW + "px");
    el.style.setProperty("--gh-cvs-w", m.cvsW + "px");
    el.style.setProperty("--gh-cvs-h", m.cvsH + "px");
    el.style.setProperty("--gh-cvs-ml", -Math.round(m.cvsW * 0.5) + "px");
    el.style.setProperty("--gh-orb-1x", m.orb1X + "px");
    el.style.setProperty("--gh-orb-1y", m.orb1Y + "px");
    el.style.setProperty("--gh-orb-2x", m.orb2X + "px");
    el.style.setProperty("--gh-orb-2y", m.orb2Y + "px");
    el.style.setProperty("--gh-orb-3x", m.orb3X + "px");
    el.style.setProperty("--gh-orb-3y", m.orb3Y + "px");
    el.style.setProperty("--gh-orb-4x", m.orb4X + "px");
    el.style.setProperty("--gh-orb-4y", m.orb4Y + "px");
    el.style.setProperty("--gh-bridge-w", m.bridgeW + "px");
    el.style.setProperty("--gh-bridge-h", m.bridgeH + "px");
    el.style.setProperty("--gh-bub-y", m.bubY + "px");
    el.style.setProperty("--gh-bub-open-y", m.bubOpenY + "px");
    if (resizeCanvas && peekCanvas && peekCtx) {
      peekCvsW = m.cvsW;
      peekCvsH = m.cvsH;
      const bw = m.cvsW * 2;
      const bh = m.cvsH * 2;
      if (peekCanvas.width !== bw || peekCanvas.height !== bh) {
        peekCanvas.width = bw;
        peekCanvas.height = bh;
        peekCtx.setTransform(2, 0, 0, 2, 0, 0);
      }
      if (!peekActiveClip) drawPeekStill("rest.png");
    }
  }

  function loadPeekAsset(fileName, cb, onErr) {
    const cached = peekImgCache.get(fileName);
    if (cached && cached.complete && cached.naturalWidth > 0) {
      if (cb) cb(cached);
      return cached;
    }
    if (cached && cached.__failed) {
      if (onErr) onErr();
      return cached;
    }
    if (cached) {
      if (cb) cached.addEventListener("load", () => cb(cached), { once: true });
      if (onErr) cached.addEventListener("error", () => onErr(), { once: true });
      return cached;
    }
    const im = new Image();
    im.decoding = "async";
    if (cb) im.addEventListener("load", () => cb(im), { once: true });
    im.addEventListener("error", () => {
      im.__failed = true;
      if (onErr) onErr();
    }, { once: true });
    im.src = PEEK_SHEETS_BASE + fileName;
    peekImgCache.set(fileName, im);
    return im;
  }

  function drawPeekStill(fileName) {
    if (!peekCtx) return;
    const im = loadPeekAsset(fileName, (loaded) => {
      if (!peekActiveClip && peekCtx) {
        peekCtx.clearRect(0, 0, peekCvsW, peekCvsH);
        peekCtx.drawImage(loaded, 96, 4, 528, 311, 0, 0, peekCvsW, peekCvsH);
      }
    });
    if (im.complete && im.naturalWidth > 0) {
      peekCtx.clearRect(0, 0, peekCvsW, peekCvsH);
      peekCtx.drawImage(im, 96, 4, 528, 311, 0, 0, peekCvsW, peekCvsH);
    }
  }

  function stopPeekClip(restoreRest = true) {
    if (peekClipRaf) { cancelAnimationFrame(peekClipRaf); peekClipRaf = 0; }
    peekActiveClip = null;
    if (restoreRest) drawPeekStill("rest.png");
  }

  function playPeekClip(clipName, loop = false) {
    if (!peekCtx || !document.getElementById(COMPOSER_PEEK_ID)) return;
    const file = clipName + "_0.webp";
    const startWith = (sheet) => {
      if (!peekCtx || !document.getElementById(COMPOSER_PEEK_ID)) return;
      if (peekClipRaf) { cancelAnimationFrame(peekClipRaf); peekClipRaf = 0; }
      // Auto-detect Core HD (4800x2400, 8x6 @ 600x400, 48f) vs Ext106 (4050x2400, 9x8 @ 450x300, 72f)
      const isCompact = sheet.naturalWidth > 0 && sheet.naturalWidth <= 4200;
      const cols = isCompact ? 9 : 8;
      const totalFrames = isCompact ? 72 : 48;
      const fps = isCompact ? 9.1 : 12;
      const fw = isCompact ? 450 : 600;
      const fh = isCompact ? 300 : 400;
      const sxOff = isCompact ? 60 : 80;
      const syOff = isCompact ? 2 : 3;
      const sw = isCompact ? 330 : 440;
      const sh = isCompact ? 194 : 259;
      const clip = { name: clipName, sheet, loop, startedAt: performance.now(), lastIdx: -1 };
      peekActiveClip = clip;
      const step = (now) => {
        if (peekActiveClip !== clip || !peekCtx || !document.getElementById(COMPOSER_PEEK_ID)) {
          peekClipRaf = 0;
          return;
        }
        const elapsed = (now - clip.startedAt) / 1000;
        const rawIdx = Math.floor(elapsed * fps);
        if (!clip.loop && rawIdx >= totalFrames) {
          stopPeekClip(true);
          return;
        }
        const idx = rawIdx % totalFrames;
        if (idx !== clip.lastIdx) {
          clip.lastIdx = idx;
          const col = idx % cols;
          const row = (idx / cols) | 0;
          peekCtx.clearRect(0, 0, peekCvsW, peekCvsH);
          peekCtx.drawImage(sheet, col * fw + sxOff, row * fh + syOff, sw, sh, 0, 0, peekCvsW, peekCvsH);
        }
        peekClipRaf = requestAnimationFrame(step);
      };
      peekClipRaf = requestAnimationFrame(step);
    };
    const fallbackClip = clipName.startsWith("move_") ? "move_step" : "click_happy";
    const im = loadPeekAsset(file, startWith, () => {
      if (clipName !== fallbackClip) playPeekClip(fallbackClip, loop);
    });
    if (im.complete && im.naturalWidth > 0) startWith(im);
  }

  function applyPeekWorkState(state) {
    peekWorkState = state || "idle";
    if (!document.getElementById(COMPOSER_PEEK_ID)) return;
    const map = {
      think: { clip: "work_think", loop: true },
      tool: { clip: "work_tool", loop: true },
      wait: { clip: "work_wait", loop: true },
      result: { clip: "work_result", loop: true },
      success: { clip: "work_success", loop: false },
      error: { clip: "work_error", loop: false },
    };
    const cfg = map[peekWorkState];
    if (cfg) {
      if (!peekActiveClip || peekActiveClip.name !== cfg.clip) {
        playPeekClip(cfg.clip, cfg.loop);
      }
    } else if (peekActiveClip && peekActiveClip.name.startsWith("work_")) {
      stopPeekClip(true);
    }
  }

  function schedulePeekBlink() {
    if (peekBlinkTimer) clearTimeout(peekBlinkTimer);
    peekBlinkTimer = setTimeout(() => {
      if (!document.getElementById(COMPOSER_PEEK_ID)) return;
      if (!peekActiveClip && !document.hidden) {
        drawPeekStill("drowsy.png");
        setTimeout(() => { if (!peekActiveClip) drawPeekStill("sleep.png"); }, 55);
        setTimeout(() => { if (!peekActiveClip) drawPeekStill("drowsy.png"); }, 155);
        setTimeout(() => { if (!peekActiveClip) drawPeekStill("rest.png"); }, 220);
      }
      schedulePeekBlink();
    }, 3200 + Math.floor(Math.random() * 3200));
  }

  function showPeekBubble(text, ms = 2800) {
    const wrap = document.getElementById(COMPOSER_PEEK_ID);
    const bub = wrap ? wrap.querySelector(".gh-peek-bubble") : null;
    if (!bub || !text) return;
    bub.textContent = text;
    bub.classList.add("gh-bub-show");
    if (peekBubTimer) clearTimeout(peekBubTimer);
    peekBubTimer = setTimeout(() => {
      bub.classList.remove("gh-bub-show");
      peekBubTimer = null;
    }, ms);
  }

  function popOutComposerPet(openPanel = false, atCursor = false) {
    petDockMode = "desktop";
    sidebarVisible = true;
    cleanupComposerPeek();
    renderSidebarState(document.getElementById(SIDEBAR_CTRL_ID));
    fetch("http://127.0.0.1:${PORT}/api/pet-dock", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dockMode: "desktop", openPanel: Boolean(openPanel), atCursor: Boolean(atCursor) }),
    }).catch(() => {});
  }

  function findActiveComposer() {
    const list = document.querySelectorAll(".surface-composer");
    if (!list.length) return null;
    for (let i = 0; i < list.length; i++) {
      const el = list[i];
      const r = el.getBoundingClientRect();
      if (r.width > 120 && r.height > 20) return el;
    }
    return list[0];
  }

  let peekDismissedUpdateVer = "";
  let peekDismissedRestartVer = "";
  let peekAutoAnnouncedUpdateVer = "";
  let peekAutoAnnouncedRestartVer = "";

  function applyComposerPeekI18n() {
    const wrap = document.getElementById(COMPOSER_PEEK_ID);
    if (!wrap) return;
    const L = SIDEBAR_I18N[sidebarLang] || SIDEBAR_I18N["zh-CN"] || {};
    const cat = wrap.querySelector(".gh-peek-cat");
    const mt = wrap.querySelector('[data-gh-peek-role="mat"]');
    const bl = wrap.querySelector('[data-gh-peek-role="blur"]');
    const dm = wrap.querySelector('[data-gh-peek-role="dim"]');
    const sp = wrap.querySelector('[data-gh-peek-role="splash"]');
    const up = wrap.querySelector(".gh-peek-upd");
    const dlg = wrap.querySelector(".gh-peek-upd-dialog");
    if (cat) cat.title = L.peekToggleTitle || L.toggleTitle || "轻点摸头/看额度 · 悬停展开小开关 · 双击或上拖跳出 · 右键开面板";
    if (mt && L.matTitle) setGhTip(mt, L.matTitle);
    if (bl && L.blurTitle) setGhTip(bl, L.blurTitle);
    if (dm && L.dimTitle) setGhTip(dm, L.dimTitle);
    if (sp) {
      if (L.splashOrbTitle) setGhTip(sp, L.splashOrbTitle);
      sp.dataset.splashOff = splashMode === "off" ? "1" : "0";
    }
    const st = sidebarUpdateState || {};
    const isReadyRestart = Boolean(st.pendingRestart || st.stage === "ready_to_restart");
    const isRestarting = Boolean(st.restarting || st.stage === "restarting");
    const rv = st.installedVersion || st.remoteVersion || "";
    const fmt = (tpl, vars) => String(tpl || "").replace(/\\{(\\w+)\\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : ""));
    if (up) {
      const showUpd = Boolean((st.hasUpdate && !st.installing) || (isReadyRestart && !isRestarting));
      up.classList.toggle("gh-upd-show", showUpd);
      if (showUpd) {
        setGhTip(
          up,
          isReadyRestart
            ? (L.restartTitle ? fmt(L.restartTitle, { v: rv }) : "Restart v" + rv)
            : (L.updateTitle ? fmt(L.updateTitle, { v: rv }) : "v" + rv)
        );
        up.style.background = isReadyRestart
          ? "linear-gradient(135deg,#34d399,#60a5fa)"
          : "";
      }
    }
    if (dlg) {
      const shouldShowRestart = Boolean((isReadyRestart || isRestarting) && rv && (isRestarting || rv !== peekDismissedRestartVer));
      const shouldShowUpdate = Boolean((st.hasUpdate || st.installing) && rv && (st.installing || rv !== peekDismissedUpdateVer));
      const showDlg = shouldShowRestart || shouldShowUpdate;
      const wasShown = dlg.classList.contains("gh-upd-dlg-show");
      dlg.classList.toggle("gh-upd-dlg-show", showDlg);
      dlg.classList.toggle("gh-upd-dlg-ready", isReadyRestart || isRestarting);
      if (showDlg) {
        const titleEl = dlg.querySelector(".gh-peek-upd-title");
        const subEl = dlg.querySelector(".gh-peek-upd-sub");
        const actBtn = dlg.querySelector(".gh-peek-upd-act");
        const closeBtn = dlg.querySelector(".gh-peek-upd-close");
        const bar = dlg.querySelector(".gh-peek-upd-bar");
        const barFill = dlg.querySelector(".gh-peek-upd-bar-fill");
        const pct = typeof st.progressPct === "number" ? Math.max(0, Math.min(100, Math.round(st.progressPct))) : 0;
        if (closeBtn) closeBtn.title = L.updDlgClose || "稍后再提醒";
        if (isRestarting) {
          if (titleEl) titleEl.textContent = "✨ " + fmt(L.updDlgReadyTitle || "v{v} 已经装好啦✨", { v: rv });
          if (subEl) subEl.textContent = L.updDlgRestarting || "重启中…";
          if (actBtn) { actBtn.textContent = L.updDlgRestarting || "重启中…"; actBtn.disabled = true; }
          if (bar) bar.classList.remove("show");
        } else if (isReadyRestart) {
          if (titleEl) titleEl.textContent = "✨ " + fmt(L.updDlgReadyTitle || "v{v} 已经装好啦✨", { v: rv });
          if (subEl) subEl.textContent = L.updDlgReadySub || "点一下立即重启生效（不关窗口）";
          if (actBtn) { actBtn.textContent = "↻ " + (L.updDlgRestartBtn || "立即重启"); actBtn.disabled = false; }
          if (bar) bar.classList.remove("show");
          if (rv && rv !== peekAutoAnnouncedRestartVer) {
            peekAutoAnnouncedRestartVer = rv;
            nudgeComposerPeekHop();
            playPeekClip("click_happy", false);
          }
        } else if (st.installing) {
          if (titleEl) titleEl.textContent = "✨ " + fmt(L.updDlgTitle || "喵~ 发现新版本 v{v} 啦！", { v: rv });
          if (subEl) subEl.textContent = fmt(L.updDlgInstalling || "更新中 {pct}%", { pct });
          if (actBtn) { actBtn.textContent = fmt(L.updDlgInstalling || "更新中 {pct}%", { pct }); actBtn.disabled = true; }
          if (bar) bar.classList.add("show");
          if (barFill) barFill.style.width = Math.max(8, pct) + "%";
        } else {
          if (titleEl) titleEl.textContent = "✨ " + fmt(L.updDlgTitle || "喵~ 发现新版本 v{v} 啦！", { v: rv });
          if (subEl) subEl.textContent = st.error ? String(st.error) : (L.updDlgSub || "点按钮即可一键更新✦");
          if (actBtn) { actBtn.textContent = st.error ? (L.updDlgRetryBtn || "重试") : (L.updDlgBtn || "一键更新"); actBtn.disabled = false; }
          if (bar) bar.classList.remove("show");
          if (!wasShown && rv && rv !== peekAutoAnnouncedUpdateVer) {
            peekAutoAnnouncedUpdateVer = rv;
            nudgeComposerPeekHop();
            playPeekClip("click_happy", false);
          }
        }
      }
    }
  }

  function nudgeComposerPeekHop() {
    if (!sidebarVisible || petDockMode !== "composer") return;
    const now = Date.now();
    if (now - peekLastHopAt < 1300) return;
    const wrap = document.getElementById(COMPOSER_PEEK_ID);
    if (!wrap) return;
    peekLastHopAt = now;
    wrap.classList.remove("gh-peek-hop");
    void wrap.offsetWidth;
    wrap.classList.add("gh-peek-hop");
    if (peekHopTimer) clearTimeout(peekHopTimer);
    peekHopTimer = setTimeout(() => {
      wrap.classList.remove("gh-peek-hop");
      peekHopTimer = null;
    }, 460);
  }

  let peekDragWinCleanup = null;
  let peekIsSliding = false;
  let lastComposerRectSig = "";
  let lastComposerRectSentAt = 0;
  let lastAgyWinX = -99999;
  let lastAgyWinY = -99999;
  let lastAgyWinW = 0;
  let lastAgyWinH = 0;
  let lastAgyWinVis = false;
  let lastAgyWinFoc = false;
  let lastAgyWinSentAt = 0;

  function reportAgyWindowRect(force = false) {
    const ow = Math.round(Number(window.outerWidth) || Number(window.innerWidth) || 0);
    const oh = Math.round(Number(window.outerHeight) || Number(window.innerHeight) || 0);
    if (ow < 360 || oh < 260) return;
    const sx = Math.round(Number(window.screenX) || 0);
    const sy = Math.round(Number(window.screenY) || 0);
    const vis = !document.hidden;
    const foc = Boolean(document.hasFocus && document.hasFocus());
    const nowW = Date.now();
    if (
      !force &&
      sx === lastAgyWinX &&
      sy === lastAgyWinY &&
      ow === lastAgyWinW &&
      oh === lastAgyWinH &&
      vis === lastAgyWinVis &&
      foc === lastAgyWinFoc &&
      nowW - lastAgyWinSentAt < 12000
    ) {
      return;
    }
    lastAgyWinX = sx;
    lastAgyWinY = sy;
    lastAgyWinW = ow;
    lastAgyWinH = oh;
    lastAgyWinVis = vis;
    lastAgyWinFoc = foc;
    lastAgyWinSentAt = nowW;
    fetch("http://127.0.0.1:${PORT}/api/agy-window-rect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ x: sx, y: sy, w: ow, h: oh, visible: vis, focused: foc, windowId: WINDOW_ID }),
    }).catch(() => {});
  }
  const onAgyWinBoundsResize = () => reportAgyWindowRect(false);
  window.addEventListener("resize", onAgyWinBoundsResize);
  window.addEventListener("focus", onAgyWinBoundsResize);
  const agyWinBoundsInterval = setInterval(() => {
    if (!instanceDisposed) reportAgyWindowRect(false);
  }, 85);
  reportAgyWindowRect(true);

  function reportComposerRect(force = false) {
    const sc = findActiveComposer();
    if (!sc || document.hidden) {
      if (lastComposerRectSig !== "hidden") {
        lastComposerRectSig = "hidden";
        lastComposerRectSentAt = Date.now();
        fetch("http://127.0.0.1:${PORT}/api/composer-rect", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ visible: false }),
        }).catch(() => {});
      }
      return;
    }
    const r = sc.getBoundingClientRect();
    if (r.width < 120 || r.height < 20) return;
    const iw = Math.max(1, window.innerWidth || 1);
    const ih = Math.max(1, window.innerHeight || 1);
    const sx = Number(window.screenX) || 0;
    const sy = Number(window.screenY) || 0;
    const payload = {
      left: Math.round(sx + r.left),
      top: Math.round(sy + r.top),
      right: Math.round(sx + r.right),
      bottom: Math.round(sy + r.bottom),
      relLeft: Number((r.left / iw).toFixed(4)),
      relTop: Number((r.top / ih).toFixed(4)),
      relRight: Number((r.right / iw).toFixed(4)),
      relBottom: Number((r.bottom / ih).toFixed(4)),
      innerW: iw,
      innerH: ih,
      dpr: Number(window.devicePixelRatio) || 1,
      visible: true,
    };
    const nowRect = Date.now();
    const sig = [payload.left, payload.top, payload.right, payload.bottom, payload.relLeft, payload.relTop].join(",");
    if (!force && sig === lastComposerRectSig && nowRect - lastComposerRectSentAt < 10000) return;
    lastComposerRectSig = sig;
    lastComposerRectSentAt = nowRect;
    fetch("http://127.0.0.1:${PORT}/api/composer-rect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }).catch(() => {});
  }
  window.__ghReportComposerRectNow = () => {
    lastComposerRectSig = "";
    reportComposerRect(true);
  };

  function renderComposerSnapPreview(active, relPct) {
    const prevZone = document.getElementById(COMPOSER_SNAP_ID);
    const sc = findActiveComposer();
    if (!active || !sc) {
      if (prevZone) prevZone.remove();
      document.querySelectorAll(".surface-composer.gh-composer-snap-target").forEach((el) => {
        el.classList.remove("gh-composer-snap-target");
      });
      return;
    }
    const pct = Number.isFinite(Number(relPct)) ? Math.max(6, Math.min(94, Math.round(Number(relPct)))) : petPerchPct;
    sc.classList.add("gh-composer-snap-target");
    let zone = prevZone;
    if (!zone || zone.parentElement !== sc) {
      if (zone) zone.remove();
      zone = document.createElement("div");
      zone.id = COMPOSER_SNAP_ID;
      zone.innerHTML = '<div class="gh-snap-arc"></div><div class="gh-snap-pill"></div>';
      sc.appendChild(zone);
    }
    zone.style.setProperty("--gh-snap-pct", pct + "%");
    applyPeekMetricsToEl(zone, false);
    const L = SIDEBAR_I18N[sidebarLang] || SIDEBAR_I18N["zh-CN"] || {};
    const pill = zone.querySelector(".gh-snap-pill");
    if (pill) pill.textContent = L.snapHint || "✦ 松手吸附聊天框";
  }

  function cleanupComposerPeek() {
    renderComposerSnapPreview(false);
    if (typeof peekDragWinCleanup === "function") {
      try { peekDragWinCleanup(); } catch {}
      peekDragWinCleanup = null;
    }
    if (peekCloseTimer) { clearTimeout(peekCloseTimer); peekCloseTimer = null; }
    if (peekHopTimer) { clearTimeout(peekHopTimer); peekHopTimer = null; }
    if (peekBubTimer) { clearTimeout(peekBubTimer); peekBubTimer = null; }
    if (peekBlinkTimer) { clearTimeout(peekBlinkTimer); peekBlinkTimer = null; }
    stopPeekClip(false);
    peekCanvas = null;
    peekCtx = null;
    document.getElementById(COMPOSER_PEEK_ID)?.remove();
  }

  function ensureComposerPeek() {
    const existing = document.getElementById(COMPOSER_PEEK_ID);
    if (existing) cleanupComposerPeek();
    return;
  }
  function _unusedEnsureComposerPeek() {
    const existing = document.getElementById(COMPOSER_PEEK_ID);
    if (!sidebarVisible || petDockMode !== "composer") {
      if (existing) cleanupComposerPeek();
      return;
    }
    const composer = findActiveComposer();
    if (!composer) return;
    if (existing && existing.parentElement === composer) {
      existing.style.setProperty("--gh-perch-pct", petPerchPct + "%");
      applyPeekMetricsToEl(existing, true);
      return;
    }
    if (existing) cleanupComposerPeek();

    const wrap = document.createElement("div");
    wrap.id = COMPOSER_PEEK_ID;
    wrap.setAttribute("data-gh-composer-peek", "1");
    wrap.style.setProperty("--gh-perch-pct", petPerchPct + "%");
    applyPeekMetricsToEl(wrap, false);

    const openHalo = () => {
      if (peekCloseTimer) { clearTimeout(peekCloseTimer); peekCloseTimer = null; }
      wrap.classList.add("gh-peek-open");
    };
    const scheduleCloseHalo = () => {
      if (peekCloseTimer) clearTimeout(peekCloseTimer);
      peekCloseTimer = setTimeout(() => {
        wrap.classList.remove("gh-peek-open");
        peekCloseTimer = null;
      }, 240);
    };

    const bridge = document.createElement("div");
    bridge.className = "gh-peek-bridge";
    bridge.addEventListener("mouseenter", openHalo);
    bridge.addEventListener("mouseleave", scheduleCloseHalo);

    const glow = document.createElement("div");
    glow.className = "gh-peek-glow";

    const bubble = document.createElement("div");
    bubble.className = "gh-peek-bubble";

    const catBtn = document.createElement("button");
    catBtn.type = "button";
    catBtn.className = "gh-peek-cat";
    catBtn.setAttribute("aria-label", "Hakimi");

    const initM = getPeekMetrics();
    peekCvsW = initM.cvsW;
    peekCvsH = initM.cvsH;
    const cvs = document.createElement("canvas");
    cvs.className = "gh-peek-canvas";
    cvs.width = initM.cvsW * 2;
    cvs.height = initM.cvsH * 2;
    const ctx = cvs.getContext("2d", { alpha: true });
    if (ctx) ctx.setTransform(2, 0, 0, 2, 0, 0);
    peekCanvas = cvs;
    peekCtx = ctx;
    catBtn.appendChild(cvs);

    // Preload blink frames & draw resting frame
    loadPeekAsset("drowsy.png");
    loadPeekAsset("sleep.png");
    drawPeekStill("rest.png");
    schedulePeekBlink();
    if (peekWorkState && peekWorkState !== "idle") applyPeekWorkState(peekWorkState);

    // Horizontal drag = silky rail-slide along composer top edge; vertical pull-off (>48px up / >58px down) = pop out to desktop; tap = pat; dblclick = pop out; right-click = panel
    let dragStartX = 0;
    let dragStartY = 0;
    let isPointerDown = false;
    let didDragOut = false;
    let didSlide = false;
    let suppressClickUntil = 0;
    let lastClickAt = 0;
    let slideScRect = null;
    let slideMinC = 60;
    let slideMaxC = 200;
    let slideGrabOffX = 0;
    let slideCurC = 100;
    let slideTargetC = 100;
    let slideLiftY = 0;
    let slideTargetLiftY = 0;
    let slideTilt = 0;
    let slideRaf = 0;
    let slideLastMs = 0;
    let slideWalkStarted = false;

    const stopSlideLoop = () => {
      if (slideRaf) { cancelAnimationFrame(slideRaf); slideRaf = 0; }
      peekIsSliding = false;
      if (slideWalkStarted) {
        slideWalkStarted = false;
        if (peekActiveClip && peekActiveClip.name === "move_step") {
          if (peekWorkState && peekWorkState !== "idle") applyPeekWorkState(peekWorkState);
          else stopPeekClip(true);
        }
      }
    };

    const runSlideFrame = (now) => {
      if (!document.getElementById(COMPOSER_PEEK_ID)) {
        stopSlideLoop();
        return;
      }
      const dt = slideLastMs > 0 ? Math.min(0.05, Math.max(0.004, (now - slideLastMs) / 1000)) : 0.016;
      slideLastMs = now;
      const prevC = slideCurC;
      const k = 1 - Math.exp(-dt * 28);
      slideCurC += (slideTargetC - slideCurC) * k;
      slideLiftY += (slideTargetLiftY - slideLiftY) * (1 - Math.exp(-dt * 24));
      const vx = (slideCurC - prevC) / Math.max(0.006, dt);
      const targetTilt = isPointerDown ? Math.max(-9, Math.min(9, vx * 0.014)) : 0;
      slideTilt += (targetTilt - slideTilt) * (1 - Math.exp(-dt * 18));

      if (slideScRect && slideScRect.width > 80) {
        const nextPct = Math.max(6, Math.min(94, (slideCurC / slideScRect.width) * 100));
        petPerchPct = Number(nextPct.toFixed(2));
        wrap.style.setProperty("--gh-perch-pct", petPerchPct + "%");
      }

      if (Math.abs(slideTilt) > 0.08 || Math.abs(slideLiftY) > 0.25) {
        const stretchY = slideLiftY < -6 ? 1 + Math.min(0.09, (-slideLiftY - 6) * 0.0032) : 1;
        const squashX = slideLiftY < -6 ? 1 - Math.min(0.05, (-slideLiftY - 6) * 0.0018) : 1;
        catBtn.style.transform =
          "translate3d(0px," +
          slideLiftY.toFixed(1) +
          "px,0) rotate(" +
          slideTilt.toFixed(2) +
          "deg) scale(" +
          squashX.toFixed(3) +
          "," +
          stretchY.toFixed(3) +
          ")";
      } else {
        catBtn.style.transform = "";
      }

      if (isPointerDown && Math.abs(vx) > 90 && !slideWalkStarted && (!peekActiveClip || peekActiveClip.name === "move_step")) {
        slideWalkStarted = true;
        playPeekClip("move_step", true);
      }

      const settled =
        !isPointerDown &&
        Math.abs(slideTargetC - slideCurC) < 0.35 &&
        Math.abs(slideLiftY) < 0.35 &&
        Math.abs(slideTilt) < 0.12;
      if (settled) {
        slideCurC = slideTargetC;
        if (slideScRect && slideScRect.width > 80) {
          petPerchPct = Math.max(6, Math.min(94, Math.round((slideCurC / slideScRect.width) * 100)));
          wrap.style.setProperty("--gh-perch-pct", petPerchPct + "%");
        }
        catBtn.style.transform = "";
        stopSlideLoop();
        return;
      }
      slideRaf = requestAnimationFrame(runSlideFrame);
    };

    const detachWinDrag = () => {
      window.removeEventListener("pointermove", onWinDragMove, true);
      window.removeEventListener("pointerup", onWinDragEnd, true);
      window.removeEventListener("pointercancel", onWinDragEnd, true);
      window.removeEventListener("mousemove", onWinMouseMove, true);
      window.removeEventListener("mouseup", onWinDragEnd, true);
      peekDragWinCleanup = null;
    };
    const handleDragMove = (cx, cy) => {
      if (!isPointerDown) return;
      const dx = cx - dragStartX;
      const dy = cy - dragStartY;
      const dist = Math.hypot(dx, dy);
      if (dist <= 5) return;

      didSlide = true;
      peekIsSliding = true;
      wrap.classList.remove("gh-peek-open");
      wrap.classList.add("gh-peek-dragging");

      // Vertical pull-off out of the chat box rail -> pop straight out to desktop at cursor!
      const pullingOff = dy < -48 || dy > 58;
      if (pullingOff) {
        isPointerDown = false;
        didDragOut = true;
        suppressClickUntil = Date.now() + 260;
        detachWinDrag();
        stopSlideLoop();
        wrap.classList.remove("gh-peek-dragging", "gh-peek-pulling");
        catBtn.style.transform = "";
        popOutComposerPet(false, true);
        return;
      }

      // Smooth horizontal sliding along the composer top rail
      if (slideScRect && slideScRect.width > 80) {
        const rawC = cx - slideScRect.left - slideGrabOffX;
        slideTargetC = Math.max(slideMinC, Math.min(slideMaxC, rawC));
      }

      // Subtle vertical magnetic rubber-tug preview when lifting upward before pop-off threshold
      if (dy < -12) {
        wrap.classList.add("gh-peek-pulling");
        slideTargetLiftY = Math.max(-28, (dy + 12) * 0.62);
      } else {
        wrap.classList.remove("gh-peek-pulling");
        slideTargetLiftY = 0;
      }

      if (!slideRaf) {
        slideLastMs = performance.now();
        slideRaf = requestAnimationFrame(runSlideFrame);
      }
    };
    const onWinDragMove = (ev) => handleDragMove(ev.clientX, ev.clientY);
    const onWinMouseMove = (ev) => handleDragMove(ev.clientX, ev.clientY);
    const onWinDragEnd = () => {
      detachWinDrag();
      if (!isPointerDown) return;
      isPointerDown = false;
      wrap.classList.remove("gh-peek-dragging", "gh-peek-pulling");
      slideTargetLiftY = 0;
      if (didSlide) {
        suppressClickUntil = Date.now() + 220;
        didSlide = false;
        if (slideScRect && slideScRect.width > 80) {
          const finalPct = Math.max(6, Math.min(94, Math.round((slideTargetC / slideScRect.width) * 100)));
          petPerchPct = finalPct;
          fetch("http://127.0.0.1:${PORT}/api/pet-prefs", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ petPerchPct: finalPct }),
          }).catch(() => {});
        }
        if (!slideRaf) {
          slideLastMs = performance.now();
          slideRaf = requestAnimationFrame(runSlideFrame);
        }
      } else {
        catBtn.style.transform = "";
        stopSlideLoop();
      }
    };

    catBtn.addEventListener("dragstart", (e) => e.preventDefault());
    catBtn.addEventListener("mousedown", (e) => {
      if (e.button === 0) e.preventDefault();
    });
    catBtn.addEventListener("mouseenter", () => { if (!peekIsSliding) openHalo(); });
    catBtn.addEventListener("mouseleave", scheduleCloseHalo);
    catBtn.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      isPointerDown = true;
      didDragOut = false;
      didSlide = false;
      dragStartX = e.clientX;
      dragStartY = e.clientY;
      slideScRect = composer.getBoundingClientRect();
      const wrapR = wrap.getBoundingClientRect();
      const m = getPeekMetrics();
      const padEdge = 32 + m.halfW;
      slideMinC = Math.min(slideScRect.width * 0.5, padEdge);
      slideMaxC = Math.max(slideMinC, slideScRect.width - padEdge);
      slideCurC = (wrapR.left + wrapR.width * 0.5) - slideScRect.left;
      slideTargetC = slideCurC;
      slideGrabOffX = e.clientX - (slideScRect.left + slideCurC);
      slideLiftY = 0;
      slideTargetLiftY = 0;
      slideTilt = 0;
      detachWinDrag();
      window.addEventListener("pointermove", onWinDragMove, true);
      window.addEventListener("pointerup", onWinDragEnd, true);
      window.addEventListener("pointercancel", onWinDragEnd, true);
      window.addEventListener("mousemove", onWinMouseMove, true);
      window.addEventListener("mouseup", onWinDragEnd, true);
      peekDragWinCleanup = () => {
        detachWinDrag();
        stopSlideLoop();
      };
    });

    catBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (didDragOut || Date.now() < suppressClickUntil) { didDragOut = false; return; }
      const now = Date.now();
      if (now - lastClickAt < 320) {
        lastClickAt = 0;
        popOutComposerPet(false, true);
        return;
      }
      lastClickAt = now;
      nudgeComposerPeekHop();
      const patClips = ["click_happy", "click_shy", "click_wave", "click_tsundere"];
      playPeekClip(patClips[peekPatCount % patClips.length], false);
      const L = SIDEBAR_I18N[sidebarLang] || SIDEBAR_I18N["zh-CN"] || {};
      const lines = Array.isArray(L.peekPatLines) && L.peekPatLines.length
        ? L.peekPatLines
        : ["呼噜呼噜~ 趴在输入框陪你写代码♥"];
      let msg = "";
      if (peekPatCount % 2 === 0 && typeof peekQuotaRemain === "number") {
        msg = String(L.peekQuotaFmt || "⚡ 套餐剩余 {n}% · 摸头 +1 ♥").replace("{n}", String(peekQuotaRemain));
      } else {
        msg = lines[peekPatCount % lines.length];
      }
      peekPatCount += 1;
      showPeekBubble(msg, 2900);
      fetch("http://127.0.0.1:${PORT}/api/pet-prefs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ patsDelta: 1 }),
      }).catch(() => {});
    });

    catBtn.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      popOutComposerPet(true, true);
    });

    const pulseOrb = (btn) => {
      btn.classList.remove("gh-orb-pulse");
      void btn.offsetWidth;
      btn.classList.add("gh-orb-pulse");
      setTimeout(() => btn.classList.remove("gh-orb-pulse"), 440);
    };

    const makeOrb = (role, svgHtml, onClick) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "gh-peek-orb";
      btn.dataset.ghPeekRole = role;
      btn.innerHTML = svgHtml;
      btn.addEventListener("mousedown", (e) => e.preventDefault());
      btn.addEventListener("mouseenter", openHalo);
      btn.addEventListener("mouseleave", scheduleCloseHalo);
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        pulseOrb(btn);
        onClick();
      });
      return btn;
    };

    let peekMatClicks = 0;
    let peekMatClickAt = 0;
    const matOrb = makeOrb(
      "mat",
      '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 21 9 12 22 3 9 12 2"/><line x1="3" y1="9" x2="21" y2="9"/></svg>',
      () => {
        const now = Date.now();
        if (now - peekMatClickAt < 1400) peekMatClicks += 1;
        else peekMatClicks = 1;
        peekMatClickAt = now;
        if (peekMatClicks >= 5) {
          peekMatClicks = 0;
          triggerThemeResonance("twinstar");
          fetch("http://127.0.0.1:${PORT}/api/easter-egg", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ eggId: "twinstar", themeFx: "twinstar", source: "agy" }),
          }).catch(() => {});
          return;
        }
        fetch("http://127.0.0.1:${PORT}/api/theme-preset", { method: "POST" }).catch(() => {});
      }
    );

    const blurOrb = makeOrb(
      "blur",
      '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/></svg>',
      () => {
        fetch("http://127.0.0.1:${PORT}/api/bg-blur", { method: "POST" }).catch(() => {});
      }
    );

    const dimOrb = makeOrb(
      "dim",
      '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
      () => {
        fetch("http://127.0.0.1:${PORT}/api/bg-dim", { method: "POST" }).catch(() => {});
      }
    );

    const splashOrb = makeOrb(
      "splash",
      '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.5l2.4 7.1 7.1 2.4-7.1 2.4-2.4 7.1-2.4-7.1-7.1-2.4 7.1-2.4L12 2.5z"/></svg>',
      () => {
        const order = ["full", "fast", "off"];
        const nextM = order[(order.indexOf(splashMode) + 1) % order.length];
        splashMode = nextM;
        splashOrb.dataset.splashOff = nextM === "off" ? "1" : "0";
        const L = SIDEBAR_I18N[sidebarLang] || SIDEBAR_I18N["zh-CN"] || {};
        const msg =
          nextM === "full"
            ? (L.splashModeFull || "✦ 启动开屏：完整 5s")
            : nextM === "fast"
              ? (L.splashModeFast || "⚡ 启动开屏：极速 2.6s")
              : (L.splashModeOff || "🌙 启动开屏：已关闭");
        showPeekBubble(msg, 2400);
        fetch("http://127.0.0.1:${PORT}/api/pet-prefs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ splashMode: nextM }),
        }).catch(() => {});
      }
    );
    splashOrb.addEventListener("contextmenu", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      pulseOrb(splashOrb);
      fetch("http://127.0.0.1:${PORT}/api/splash-preview", { method: "POST" }).catch(() => {});
    });

    const updDot = document.createElement("button");
    updDot.type = "button";
    updDot.className = "gh-peek-upd";
    updDot.addEventListener("mousedown", (e) => e.preventDefault());
    updDot.addEventListener("mouseenter", openHalo);
    updDot.addEventListener("mouseleave", scheduleCloseHalo);
    updDot.addEventListener("click", (e) => {
      e.stopPropagation();
      const st = sidebarUpdateState || {};
      if (st.installing || st.restarting) return;
      const dlgEl = wrap.querySelector(".gh-peek-upd-dialog");
      if (dlgEl && !dlgEl.classList.contains("gh-upd-dlg-show")) {
        peekDismissedUpdateVer = "";
        peekDismissedRestartVer = "";
        applyComposerPeekI18n();
        return;
      }
      if (st.pendingRestart || st.stage === "ready_to_restart") {
        fetch("http://127.0.0.1:${PORT}/api/update/restart", { method: "POST" }).catch(() => {});
        return;
      }
      fetch("http://127.0.0.1:${PORT}/api/update/apply", { method: "POST" }).catch(() => {});
    });

    const updDialog = document.createElement("div");
    updDialog.className = "gh-peek-upd-dialog";
    updDialog.innerHTML =
      '<div class="gh-peek-upd-head"><span class="gh-peek-upd-title"></span><button type="button" class="gh-peek-upd-close" aria-label="Close">×</button></div>' +
      '<div class="gh-peek-upd-foot"><span class="gh-peek-upd-sub"></span><button type="button" class="gh-peek-upd-act"></button></div>' +
      '<div class="gh-peek-upd-bar"><div class="gh-peek-upd-bar-fill"></div></div>';
    updDialog.addEventListener("mousedown", (e) => e.stopPropagation());
    updDialog.addEventListener("click", (e) => e.stopPropagation());
    updDialog.querySelector(".gh-peek-upd-close")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const st = sidebarUpdateState || {};
      const rv = st.installedVersion || st.remoteVersion || "";
      if (st.pendingRestart || st.stage === "ready_to_restart") peekDismissedRestartVer = rv;
      else peekDismissedUpdateVer = rv;
      updDialog.classList.remove("gh-upd-dlg-show");
    });
    updDialog.querySelector(".gh-peek-upd-act")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const st = sidebarUpdateState || {};
      if (st.installing || st.restarting) return;
      if (st.pendingRestart || st.stage === "ready_to_restart") {
        fetch("http://127.0.0.1:${PORT}/api/update/restart", { method: "POST" }).catch(() => {});
        return;
      }
      fetch("http://127.0.0.1:${PORT}/api/update/apply", { method: "POST" }).catch(() => {});
    });

    wrap.appendChild(bridge);
    wrap.appendChild(catBtn);
    wrap.appendChild(glow);
    wrap.appendChild(bubble);
    wrap.appendChild(matOrb);
    wrap.appendChild(blurOrb);
    wrap.appendChild(dimOrb);
    wrap.appendChild(splashOrb);
    wrap.appendChild(updDot);
    wrap.appendChild(updDialog);
    composer.appendChild(wrap);
    applyComposerPeekI18n();
  }

  let sidebarEs = null;
  let sidebarEsReconnectTimer = null;
  let lastSnapCelebratedAt = 0;
  let agvPanelOpen = Boolean(window.__ghAgvPanelOpen);
  function applySyncedPetVisibility(d) {
    if (!d || typeof d !== "object") return;
    if (typeof d.visible === "boolean") sidebarVisible = d.visible;
    if (typeof d.dockMode === "string") petDockMode = d.dockMode;
    if (Number.isFinite(Number(d.perchPct))) {
      petPerchPct = Math.max(6, Math.min(94, Math.round(Number(d.perchPct))));
    }
    renderComposerSnapPreview(false);
    renderSidebarState(document.getElementById(SIDEBAR_CTRL_ID));
    ensureComposerPeek();
    if (d.snapped && sidebarVisible && petDockMode === "composer" && Date.now() - lastSnapCelebratedAt > 800) {
      lastSnapCelebratedAt = Date.now();
      nudgeComposerPeekHop();
      playPeekClip("click_happy", false);
      const L = SIDEBAR_I18N[sidebarLang] || SIDEBAR_I18N["zh-CN"] || {};
      showPeekBubble(L.snapLanded || "哒！稳稳吸上聊天框啦~ 悬停展开小开关✦", 2800);
    }
  }
  window.__ghSyncPetVisibility = applySyncedPetVisibility;

  function applySyncedPetDock(nextDock, nextPerchPct, snapped) {
    applySyncedPetVisibility({
      visible: true,
      dockMode: nextDock === "composer" || nextDock === "desktop" ? nextDock : petDockMode,
      perchPct: nextPerchPct,
      snapped: Boolean(snapped),
    });
  }
  window.__ghSyncPetDock = applySyncedPetDock;

  function connectSidebarEvents() {
    if (instanceDisposed) return;
    if (sidebarEsReconnectTimer) {
      clearTimeout(sidebarEsReconnectTimer);
      sidebarEsReconnectTimer = null;
    }
    if (sidebarEs) {
      try { sidebarEs.close(); } catch {}
      sidebarEs = null;
    }
    try {
      sidebarEs = new EventSource("http://127.0.0.1:${PORT}/api/events?client=workbench");
      sidebarEs.addEventListener("open", () => {
        lastComposerRectSig = "";
        reportComposerRect(true);
      });
      sidebarEs.addEventListener("request-composer-rect", () => {
        lastComposerRectSig = "";
        reportComposerRect(true);
      });
      sidebarEs.addEventListener("visibility", (ev) => {
        try {
          applySyncedPetVisibility(JSON.parse(ev.data));
        } catch {}
      });
      sidebarEs.addEventListener("composer-snap-hover", (ev) => {
        try {
          const d = JSON.parse(ev.data);
          renderComposerSnapPreview(Boolean(d?.active), d?.relPct);
        } catch {}
      });
      sidebarEs.addEventListener("splash", (ev) => {
        try {
          const d = JSON.parse(ev.data || "{}");
          if (typeof window.__ghPlaySplash === "function" && window.innerWidth >= 520 && window.innerHeight >= 320) {
            window.__ghPlaySplash({
              mode: d.mode === "fast" ? "fast" : "full",
              preset: d.preset || document.documentElement.dataset.ghPreset || "${safePreset}",
              language: d.language || sidebarLang || "zh-CN",
              soundEnabled: d.soundEnabled !== false,
              version: d.version || "${VERSION}",
              port: ${PORT},
            });
          }
        } catch {}
      });
      sidebarEs.addEventListener("work-state", (ev) => {
        try {
          const d = JSON.parse(ev.data);
          if (typeof d?.state === "string") applyPeekWorkState(d.state);
        } catch {}
      });
      sidebarEs.addEventListener("quota", (ev) => {
        try {
          const q = JSON.parse(ev.data);
          if (typeof q?.remainingPct === "number") peekQuotaRemain = Math.round(q.remainingPct);
        } catch {}
      });
      sidebarEs.addEventListener("prefs", (ev) => {
        try {
          const p = JSON.parse(ev.data);
          if (typeof p?.bgEnabled === "boolean" && !sidebarBgPending && p.bgEnabled !== sidebarBgEnabled) {
            sidebarBgEnabled = p.bgEnabled;
            renderSidebarState(document.getElementById(SIDEBAR_CTRL_ID));
          }
          if (typeof p?.bgDim === "number") {
            document.documentElement.style.setProperty("--gh-bg-dim", String(p.bgDim));
          }
          if (typeof p?.bgBlur === "number") {
            const b = p.bgBlur;
            const sc = b <= 0 ? 1 : b <= 6 ? 1.03 : b <= 14 ? 1.06 : 1.09;
            document.documentElement.style.setProperty("--gh-bg-blur", b + "px");
            document.documentElement.style.setProperty("--gh-bg-scale", String(sc));
            document.documentElement.dataset.ghBgBlur = b > 0 ? "1" : "0";
          }
          if (typeof p?.themePreset === "string") {
            document.documentElement.dataset.ghPreset = p.themePreset;
          }
          if (typeof p?.textureEnabled === "boolean") {
            document.documentElement.dataset.ghTexture = p.textureEnabled ? "1" : "0";
          }
          if (typeof p?.specularGlow === "boolean") {
            document.documentElement.dataset.ghSpecular = p.specularGlow ? "1" : "0";
            if (!p.specularGlow) clearSpecEl();
          }
          if (typeof p?.language === "string") {
            sidebarLang = p.language;
            applySidebarI18n(document.getElementById(SIDEBAR_CTRL_ID));
            renderSidebarState(document.getElementById(SIDEBAR_CTRL_ID));
            applyComposerPeekI18n();
            if (typeof syncCodexEffortSlider === "function") syncCodexEffortSlider();
          }
          if (typeof p?.splashMode === "string") {
            splashMode = p.splashMode;
            applyComposerPeekI18n();
          }
          if (typeof p?.codexEffortSlider === "boolean") {
            codexEffortSliderEnabled = p.codexEffortSlider;
            if (typeof syncCodexEffortSlider === "function") syncCodexEffortSlider();
          }
          if (typeof p?.petShadow === "boolean") {
            document.documentElement.dataset.ghPetShadow = p.petShadow ? "1" : "0";
          }
          if (Number.isFinite(Number(p?.sizePx))) {
            peekSizePx = Math.max(180, Math.min(340, Math.round(Number(p.sizePx))));
            applyPeekMetricsToEl(document.getElementById(COMPOSER_PEEK_ID), true);
          }
          let needVisRender = false;
          if (typeof p?.petVisible === "boolean" && !sidebarTogglePending && p.petVisible !== sidebarVisible) {
            sidebarVisible = p.petVisible;
            needVisRender = true;
          }
          if (typeof p?.petDockMode === "string") {
            if (p.petDockMode !== petDockMode) needVisRender = true;
            petDockMode = p.petDockMode;
            if (!peekIsSliding && Number.isFinite(Number(p?.petPerchPct))) {
              petPerchPct = Math.max(6, Math.min(94, Math.round(Number(p.petPerchPct))));
            }
          }
          if (needVisRender) {
            renderSidebarState(document.getElementById(SIDEBAR_CTRL_ID));
            ensureComposerPeek();
          }
        } catch {}
      });
      sidebarEs.addEventListener("update-status", (ev) => {
        try {
          const st = JSON.parse(ev.data);
          if (st && typeof st === "object") {
            sidebarUpdateState = st;
            applySidebarI18n(document.getElementById(SIDEBAR_CTRL_ID));
            applyComposerPeekI18n();
          }
        } catch {}
      });
      sidebarEs.addEventListener("easter-egg", (ev) => {
        try {
          const d = JSON.parse(ev.data);
          if (d?.themeFx) triggerThemeResonance(d.themeFx);
        } catch {}
      });
      sidebarEs.addEventListener("theme-fx", (ev) => {
        try {
          const d = JSON.parse(ev.data);
          if (d?.themeFx) triggerThemeResonance(d.themeFx);
        } catch {}
      });
      sidebarEs.addEventListener("pet-cmd", (ev) => {
        try {
          const d = JSON.parse(ev.data);
          if (d?.cmd === "uiState" && typeof d?.arg?.wandMode === "boolean") {
            agvWandActive = d.arg.wandMode;
          } else if (d?.cmd === "wand") {
            agvWandActive = typeof d?.arg === "boolean" ? d.arg : !agvWandActive;
          }
        } catch {}
      });
      sidebarEs.addEventListener("panel-state", (ev) => {
        try {
          const d = JSON.parse(ev.data);
          if (typeof d?.open === "boolean") {
            agvPanelOpen = d.open;
            window.__ghAgvPanelOpen = agvPanelOpen;
          }
        } catch {}
      });
      sidebarEs.addEventListener("panel-close", () => {
        agvPanelOpen = false;
        window.__ghAgvPanelOpen = false;
      });
      sidebarEs.onerror = () => {
        if (instanceDisposed) return;
        try { sidebarEs && sidebarEs.close(); } catch {}
        sidebarEs = null;
        if (sidebarEsReconnectTimer) clearTimeout(sidebarEsReconnectTimer);
        sidebarEsReconnectTimer = setTimeout(() => {
          sidebarEsReconnectTimer = null;
          if (!instanceDisposed) connectSidebarEvents();
        }, 2200);
      };
    } catch {}
  }
  connectSidebarEvents();

  // --- Antigravity Live AI Task Watcher (DOM -> companion /api/work-state) ---
  let wasRunning = false;
  let lastSentState = "";
  let lastSentAt = 0;
  let lastUserCancelAt = 0;

  const onCancelBtnInteract = (ev) => {
    const btn =
      ev.target && ev.target.closest
        ? ev.target.closest(
            '[data-testid="input-cancel-button"], button.agy-stop-button, button[aria-label*="Cancel ("]'
          )
        : null;
    if (btn) lastUserCancelAt = Date.now();
  };
  const onCancelKeyInteract = (ev) => {
    if (
      wasRunning &&
      ev.ctrlKey &&
      !ev.metaKey &&
      !ev.altKey &&
      (ev.key === "c" || ev.key === "C") &&
      !(window.getSelection && String(window.getSelection()))
    ) {
      lastUserCancelAt = Date.now();
    }
  };
  document.addEventListener("pointerdown", onCancelBtnInteract, true);
  document.addEventListener("keydown", onCancelKeyInteract, true);

  function pushDomWorkState(state, force = false) {
    const now = Date.now();
    if (!force && state === lastSentState && now - lastSentAt < 2500) return;
    lastSentState = state;
    lastSentAt = now;
    fetch("http://127.0.0.1:${PORT}/api/work-state", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ state, source: "dom", windowId: WINDOW_ID }),
    }).catch(() => {});
  }

  // --- Passive Antigravity Active Model, Thinking Effort & Plan Quota Sync (zero layout reflow; instant effort detection!) ---
  let lastQuotaSig = "";
  let lastQuotaScanAt = 0;
  let lastLive5hSig = "";
  let lastWeeklyRefetchAt = 0;
  let weeklySyncTimer = null;
  let lastFastModelKey = "";
  let pendingClickedEffort = "";
  let pendingEffortClickUntil = 0;
  let effortCheckTimer1 = null;
  let effortCheckTimer2 = null;

  function parseDomEffortToken(raw) {
    const k = String(raw || "").trim().toLowerCase();
    if (!k) return "";
    if (k === "minimal" || k === "none" || k === "off" || k === "low" || k === "极低" || k === "極低" || k === "低") return "low";
    if (k === "medium" || k === "standard" || k === "中" || k === "中等" || k === "标准" || k === "標準") return "medium";
    if (k === "high" || k === "thinking" || k === "高") return "high";
    if (k === "xhigh" || k === "extra" || k === "extra high" || k === "超高" || k === "极高" || k === "極高") return "xhigh";
    if (k === "max" || k === "ultra" || k === "最高" || k === "最大") return "max";
    return "";
  }

  function readActiveModelAndEffortDom() {
    const modelBtn =
      document.querySelector('[data-testid="model-selector-trigger"]') ||
      document.querySelector('button[aria-label^="Select model, current:"], button[aria-label^="选择模型"], button[aria-label^="選擇模型"]');
    if (!modelBtn) return { activeModel: "", thinkingEffort: "" };
    let activeModel = (modelBtn.getAttribute("data-model-label") || "").trim();
    if (!activeModel) {
      const aria = modelBtn.getAttribute("aria-label") || "";
      const m = aria.match(/current:\\s*([^.]+)/i);
      activeModel = (m ? m[1] : modelBtn.textContent || "").trim();
    }
    activeModel = activeModel.slice(0, 80);

    let thinkingEffort = "";
    const subSpans = modelBtn.querySelectorAll("span.opacity-70");
    for (const sp of subSpans) {
      const cleanedSpan = (sp.textContent || "").replace(/\\s*·\\s*.*$/, "").trim();
      const hit = parseDomEffortToken(cleanedSpan);
      if (hit) {
        thinkingEffort = hit;
        break;
      }
      const tailHit = cleanedSpan.match(/\\b(Minimal|Low|Medium|Standard|High|XHigh|Extra(?:\\s+High)?|Max)\\s*$/i);
      if (tailHit) {
        thinkingEffort = parseDomEffortToken(tailHit[1]);
        if (thinkingEffort) break;
      }
    }
    if (!thinkingEffort && activeModel) {
      const baseClean = activeModel.replace(/\\s*·\\s*[^·]+$/, "").trim();
      const paren = baseClean.match(/\\((minimal|low|medium|standard|high|xhigh|extra(?:\\s+high)?|max|ultra|thinking)(?:\\s+thinking)?\\)\\s*$/i);
      if (paren) thinkingEffort = parseDomEffortToken(paren[1]);
      else {
        const tail = baseClean.match(/\\b(Minimal|Low|Medium|Standard|High|XHigh|Extra(?:\\s+High)?|Max)\\s*$/i);
        if (tail) thinkingEffort = parseDomEffortToken(tail[1]);
      }
    }
    return { activeModel, thinkingEffort };
  }

  function checkModelSelectorFast() {
    const { activeModel, thinkingEffort } = readActiveModelAndEffortDom();
    const clickHint = Date.now() < pendingEffortClickUntil ? pendingClickedEffort : "";
    const eff = clickHint || thinkingEffort;
    const key = activeModel + "|" + eff;
    if (activeModel && key !== lastFastModelKey) {
      const hadPrev = Boolean(lastFastModelKey);
      lastFastModelKey = key;
      scanVisibleQuotaDom(hadPrev);
    }
  }

  const onModelEffortInteract = (ev) => {
    const t = ev.target && ev.target.closest ? ev.target : null;
    if (!t) return;
    if (ev.type === "keydown" && ev.key !== "Enter" && ev.key !== " ") return;
    const menuItem = t.closest('[role="menuitem"], [role="menuitemradio"], [data-testid^="model-selector-"]');
    const opt =
      t.closest('[data-testid="model-selector-effort-option"]') ||
      (menuItem && menuItem.querySelector ? menuItem.querySelector('[data-testid="model-selector-effort-option"]') : null);
    if (!opt && !menuItem && !t.closest('[role="menu"], [role="listbox"]')) return;
    if (opt) {
      const parsed = parseDomEffortToken(opt.getAttribute("data-effort") || opt.textContent || "");
      if (parsed) {
        pendingClickedEffort = parsed;
        pendingEffortClickUntil = Date.now() + 1600;
        if (typeof clearCodexPendingState === "function") clearCodexPendingState();
      }
    }
    if (effortCheckTimer1) clearTimeout(effortCheckTimer1);
    if (effortCheckTimer2) clearTimeout(effortCheckTimer2);
    effortCheckTimer1 = setTimeout(() => { checkModelSelectorFast(); syncCodexEffortSlider(); }, 40);
    effortCheckTimer2 = setTimeout(() => { checkModelSelectorFast(); syncCodexEffortSlider(); }, 160);
  };
  document.addEventListener("click", onModelEffortInteract, true);
  document.addEventListener("keydown", onModelEffortInteract, true);

  let cachedReduxStore = null;
  function getAntigravityReduxStore() {
    if (cachedReduxStore && typeof cachedReduxStore.getState === "function") return cachedReduxStore;
    const root = document.getElementById("root");
    if (!root) return null;
    const fk = Object.keys(root).find((k) => k.startsWith("__reactContainer$") || k.startsWith("__reactFiber$"));
    if (!fk || !root[fk]) return null;
    const stack = [root[fk]];
    let visited = 0;
    while (stack.length && visited < 1200) {
      const f = stack.pop();
      if (!f) continue;
      visited++;
      if (f.memoizedProps?.store && typeof f.memoizedProps.store.getState === "function") {
        cachedReduxStore = f.memoizedProps.store;
        return cachedReduxStore;
      }
      if (f.memoizedProps?.value?.store && typeof f.memoizedProps.value.store.getState === "function") {
        cachedReduxStore = f.memoizedProps.value.store;
        return cachedReduxStore;
      }
      if (f.sibling) stack.push(f.sibling);
      if (f.child) stack.push(f.child);
    }
    return null;
  }

  function formatDurationZhFromSec(epochSec) {
    const sec = Number(epochSec) || 0;
    if (sec <= 0) return "";
    const diffMs = sec * 1000 - Date.now();
    if (diffMs <= 0) return "";
    const totalMin = Math.max(1, Math.round(diffMs / 60000));
    const d = Math.floor(totalMin / 1440);
    const h = Math.floor((totalMin % 1440) / 60);
    const m = totalMin % 60;
    const p = [];
    if (d > 0) p.push(d + "天");
    if (h > 0) p.push(h + "小时");
    if (d === 0 && m > 0) p.push(m + "分");
    return p.length ? p.join("") + "后刷新" : "";
  }

  function normalizeResetStringZh(rawText) {
    return String(rawText || "")
      .replace(/\\s*days?/gi, "天")
      .replace(/\\s*hours?/gi, "小时")
      .replace(/\\s*minutes?/gi, "分")
      .replace(/(\\d+)\\s*d\\b/gi, "$1天")
      .replace(/(\\d+)\\s*h\\b/gi, "$1小时")
      .replace(/(\\d+)\\s*m\\b/gi, "$1分")
      .replace(/\\s*,\\s*/g, "")
      .replace(/\\s+/g, "")
      .trim() + "后刷新";
  }

  function scanVisibleQuotaDom(force = false) {
    try {
      const now = Date.now();
      if (!force && now - lastQuotaScanAt < 2500) return Promise.resolve(false);
      lastQuotaScanAt = now;

      const { activeModel, thinkingEffort: domEffort } = readActiveModelAndEffortDom();
      const explicitEffortClick = Boolean(now < pendingEffortClickUntil && pendingClickedEffort);
      const thinkingEffort = explicitEffortClick ? pendingClickedEffort : domEffort;
      if (explicitEffortClick) {
        pendingClickedEffort = "";
        pendingEffortClickUntil = 0;
      }
      if (activeModel) {
        lastFastModelKey = activeModel + "|" + thinkingEffort;
      }

      let planName = "";
      let credits = "";
      const models = [];
      const seenModels = new Set();
      const pushModelBucket = (group, win, pctVal, resetStr, resetEpochSec = 0) => {
        if (!Number.isFinite(pctVal)) return;
        const winLabel = win === "weekly" ? "周额度" : "5h额度";
        const label = group ? group + " · " + winLabel : winLabel;
        if (seenModels.has(label)) return;
        seenModels.add(label);
        models.push({
          name: label,
          group,
          window: win,
          pct: Math.max(0, Math.min(100, Math.round(pctVal))),
          reset: resetStr || "",
          resetEpochSec: resetEpochSec > 0 ? Math.round(resetEpochSec) : 0,
        });
      };

      // 1. Primary Live Memory Source: Antigravity Redux Store (modelQuotaApi + userStatus)
      const store = getAntigravityReduxStore();
      if (store) {
        const st = store.getState() || {};
        const tierName = st.userStatus?.userTier?.name || "";
        if (tierName) planName = String(tierName).trim();

        const availCred = Number(st.credits?.availableCredits ?? st.userStatus?.userTier?.availableCredits?.[0]?.creditAmount ?? 0);
        if (Number.isFinite(availCred) && availCred > 0) {
          credits = String(availCred);
        }

        // 1a. Live 5h buckets from userStatus.cascadeModelConfigData.clientModelConfigs (always present 24/7)
        const live5h = new Map();
        const cfgs = st.userStatus?.cascadeModelConfigData?.clientModelConfigs;
        if (Array.isArray(cfgs)) {
          for (let i = 0; i < cfgs.length; i++) {
            const c = cfgs[i];
            const qi = c?.quotaInfo;
            if (!qi || typeof qi.remainingFraction !== "number") continue;
            const lbl = String(c.label || "");
            const grp = /gemini/i.test(lbl) ? "Gemini" : /claude|gpt|opus|sonnet/i.test(lbl) ? "Claude/GPT" : "";
            if (!grp) continue;
            const ep = Number(qi.resetTime?.seconds) || 0;
            const pct = Math.round(qi.remainingFraction * 100);
            if (!live5h.has(grp) || pct < live5h.get(grp).pct) {
              live5h.set(grp, { pct, ep });
            }
          }
        }
        // Real-time consumption detector: whenever live 5h% changes (even mid-turn or in another tab),
        // schedule a silent Weekly refetch so Weekly quota tracks consumption alongside 5h!
        if (live5h.size > 0) {
          const next5hSig = Array.from(live5h.entries())
            .sort((a, b) => a[0].localeCompare(b[0]))
            .map(([g, info]) => g + ":" + info.pct)
            .join("|");
          if (lastLive5hSig && next5hSig !== lastLive5hSig && typeof scheduleSilentWeeklySync === "function") {
            scheduleSilentWeeklySync("5h-delta", 1500, true);
          }
          lastLive5hSig = next5hSig;
        }

        // 1b. Full Weekly + 5h summary from modelQuotaApi.queries (populated by View Usage / Settings -> Models)
        let bestQuery = null;
        const queries = st.modelQuotaApi?.queries || {};
        for (const qk of Object.keys(queries)) {
          const q = queries[qk];
          if (q?.data?.groups && Array.isArray(q.data.groups)) {
            if (!bestQuery || (q.fulfilledTimeStamp || 0) > (bestQuery.fulfilledTimeStamp || 0)) {
              bestQuery = q;
            }
          }
        }

        if (bestQuery?.data?.groups) {
          const queryAgeMs = now - (bestQuery.fulfilledTimeStamp || now);
          for (const g of bestQuery.data.groups) {
            const disp = String(g?.displayName || "");
            const grp = /gemini/i.test(disp) ? "Gemini" : /claude|gpt/i.test(disp) ? "Claude/GPT" : disp.slice(0, 20);
            const buckets = Array.isArray(g?.buckets) ? g.buckets : [];
            for (const b of buckets) {
              const win = b?.window === "5h" || /5h|five/i.test(String(b?.bucketId || b?.displayName || "")) ? "5h" : "weekly";
              const frac = typeof b?.remaining?.value === "number"
                ? b.remaining.value
                : typeof b?.remainingFraction === "number"
                  ? b.remainingFraction
                  : NaN;
              if (!Number.isFinite(frac)) continue;
              let pct = Math.round(frac * 100);
              let ep = Number(b?.resetTime?.seconds) || 0;
              // If userStatus has an even fresher 5h fraction after new turns, prefer the fresher 5h reading
              if (win === "5h" && queryAgeMs > 20000 && live5h.has(grp)) {
                pct = live5h.get(grp).pct;
                if (live5h.get(grp).ep > 0) ep = live5h.get(grp).ep;
              }
              pushModelBucket(grp, win, pct, formatDurationZhFromSec(ep), ep);
            }
          }
        } else if (live5h.size > 0) {
          for (const [grp, info] of live5h.entries()) {
            pushModelBucket(grp, "5h", info.pct, formatDurationZhFromSec(info.ep), info.ep);
          }
        }
      }

      // 2. DOM Fallback: supports BOTH v2.40+ Usage popover ("Weekly limit" / "5h limit" / "52% left" / "Resets in 1d 2h") AND classic Settings -> Models
      if (models.length < 2) {
        let fullTxt = "";
        const containers = document.querySelectorAll(
          '[role="dialog"], [role="menu"], [data-base-ui-portal], [data-floating-ui-portal], [data-radix-popper-content-wrapper]'
        );
        for (const box of containers) {
          const t = box.innerText || "";
          if (/Weekly\\s+limit|5h\\s+limit|Five\\s+Hour\\s+Limit|5-Hour\\s+Limit/i.test(t)) {
            fullTxt = t;
            break;
          }
        }
        if (fullTxt) {
          if (!planName) {
            const pm = fullTxt.match(/\\b(Google AI (?:Ultra|Pro|Plus)|Antigravity (?:Ultra|Pro|Plus)|Enterprise)\\b/i);
            if (pm) planName = pm[1];
          }
          const lines = fullTxt.split(/\\r?\\n/).map((s) => s.trim()).filter(Boolean);
          let curGroup = "";
          let curRow = null;
          const flushRow = () => {
            if (curRow && Number.isFinite(curRow.pct)) {
              pushModelBucket(curRow.group, curRow.window, curRow.pct, curRow.reset || "", 0);
            }
            curRow = null;
          };
          for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (/^Gemini\\s+Models?$/i.test(line)) { flushRow(); curGroup = "Gemini"; continue; }
            if (/^Claude\\s+and\\s+GPT\\s+models?$/i.test(line) || /^Claude\\b.*models?$/i.test(line)) {
              flushRow(); curGroup = "Claude/GPT"; continue;
            }
            if (/^Weekly\\s+limit(?:\\s+remaining)?/i.test(line)) {
              flushRow();
              const inlinePct = line.match(/(\\d{1,3})\\s*%/);
              curRow = { group: curGroup || "Gemini", window: "weekly", pct: inlinePct ? Number(inlinePct[1]) : NaN, reset: "" };
              continue;
            }
            if (/^(?:Five\\s+Hour|5[-\\s]?Hour|5h)\\s+limit(?:\\s+remaining)?/i.test(line)) {
              flushRow();
              const inlinePct = line.match(/(\\d{1,3})\\s*%/);
              curRow = { group: curGroup || "Gemini", window: "5h", pct: inlinePct ? Number(inlinePct[1]) : NaN, reset: "" };
              continue;
            }
            if (curRow) {
              const pctMatch = line.match(/^(\\d{1,3})\\s*%(?:\\s*left)?$/i);
              if (pctMatch && !Number.isFinite(curRow.pct)) {
                curRow.pct = Number(pctMatch[1]);
                continue;
              }
              const refMatch = line.match(/(?:fully\\s+)?(?:refresh|reset)(?:es|s)?\\s+in\\s+([^.。]+)/i);
              if (refMatch && !curRow.reset) {
                curRow.reset = normalizeResetStringZh(refMatch[1]);
                continue;
              }
            }
          }
          flushRow();
        }
      }

      const sigObj = {};
      if (activeModel) sigObj.activeModel = activeModel;
      if (thinkingEffort) sigObj.thinkingEffort = thinkingEffort;
      if (planName) sigObj.planName = planName;
      if (credits) sigObj.credits = credits;
      if (models.length > 0) sigObj.models = models;
      const sig = JSON.stringify(sigObj);
      if (sig === "{}" || (!force && sig === lastQuotaSig)) return Promise.resolve(false);
      lastQuotaSig = sig;
      return fetch("http://127.0.0.1:${PORT}/api/quota-snapshot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...sigObj, explicitEffortClick, windowId: WINDOW_ID }),
      }).then((r) => r.ok).catch(() => { lastQuotaSig = ""; return false; });
    } catch { return Promise.resolve(false); }
  }
  window.__ghScanQuotaNow = scanVisibleQuotaDom;

  // Ultra-fast invisible Weekly + 5h quota sync via RTK Query cache eviction + Model Selector -> View Usage
  let silentRefreshBusy = false;

  function getLatestModelQuotaFulfilledTs(store) {
    try {
      const qs = store?.getState()?.modelQuotaApi?.queries || {};
      let maxTs = 0;
      for (const k of Object.keys(qs)) {
        const q = qs[k];
        if (q?.status === "fulfilled" && q?.data?.groups && Number(q.fulfilledTimeStamp) > maxTs) {
          maxTs = Number(q.fulfilledTimeStamp);
        }
      }
      return maxTs;
    } catch {
      return 0;
    }
  }

  function evictStaleModelQuotaCache(store) {
    if (!store || typeof store.dispatch !== "function") return 0;
    try {
      const apiState = store.getState()?.modelQuotaApi;
      if (!apiState || typeof apiState !== "object") return 0;
      const reducerPath = apiState.config?.reducerPath || "modelQuotaApi";
      const qs = apiState.queries || {};
      const keysToEvict = Object.keys(qs).filter((k) => qs[k]?.data?.groups);
      if (apiState.provided && typeof apiState.provided === "object") {
        const tagTypes = Object.keys(apiState.provided);
        if (tagTypes.length > 0) {
          store.dispatch({ type: reducerPath + "/invalidateTags", payload: tagTypes });
        }
      }
      for (const queryCacheKey of keysToEvict) {
        store.dispatch({ type: reducerPath + "/queries/removeQueryResult", payload: { queryCacheKey } });
      }
      return keysToEvict.length;
    } catch {
      return 0;
    }
  }

  function hasVisibleBlockingOverlay() {
    const els = document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]');
    for (const el of els) {
      if (el.closest("#gemini-hakimi-pet-host, #gemini-hakimi-panel-host, #gh-file-ctx-menu")) continue;
      try {
        const cs = getComputedStyle(el);
        if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) <= 0.02) continue;
        const r = el.getBoundingClientRect();
        if (r.width > 4 && r.height > 4) return true;
      } catch {}
    }
    return false;
  }

  async function refreshAntigravityQuotaSilent(opts = {}) {
    const forceRefetch = opts?.forceRefetch !== false;
    const allowWhileRunning = Boolean(opts?.allowWhileRunning);
    const manual = Boolean(opts?.manual);
    if (instanceDisposed) return "disposed";
    if (!manual && window.__ghSplashActive) return "busy:splash";
    if (silentRefreshBusy) return "busy:inflight";
    if (hasVisibleBlockingOverlay()) {
      return "busy:overlay";
    }
    if (!manual) {
      if (document.hidden) return "hidden";
      if (window.__ghLastKeyAt && Date.now() - window.__ghLastKeyAt < 3200) return "typing";
      if (!allowWhileRunning && document.querySelector('[data-testid="input-cancel-button"], button.agy-stop-button')) {
        return "busy:running";
      }
    }
    const trigger =
      document.querySelector('[data-testid="model-selector-trigger"]') ||
      document.querySelector('button[aria-label^="Select model"], button[aria-label^="选择模型"], button[aria-label^="選擇模型"]');
    if (!trigger) return "no-trigger";
    if (trigger.disabled && !manual) return "busy:trigger-disabled";
    silentRefreshBusy = true;
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const prevFocus = document.activeElement;
    const store = getAntigravityReduxStore();
    const beforeTs = getLatestModelQuotaFulfilledTs(store);
    const hideStyle = document.createElement("style");
    hideStyle.id = "gh-silent-quota-sync";
    hideStyle.textContent =
      '[role="menu"], [role="dialog"], [data-base-ui-portal], [data-floating-ui-portal], [data-radix-popper-content-wrapper], [data-base-ui-backdrop] { opacity: 0 !important; pointer-events: none !important; transition: none !important; animation: none !important; }';
    document.head.appendChild(hideStyle);
    try {
      // Force RTK Query to fetch fresh Weekly + 5h data from backend instead of serving stale cached results
      if (forceRefetch && store && beforeTs > 0) {
        evictStaleModelQuotaCache(store);
      }

      // Find setIsOpen on Model Selector React context for instant zero-focus toggle
      let setIsOpen = null;
      const fk = Object.keys(trigger).find((k) => k.startsWith("__reactFiber$"));
      let cur = fk ? trigger[fk] : null;
      for (let d = 0; cur && d < 24; d++) {
        if (typeof cur.memoizedProps?.value?.setIsOpen === "function") {
          setIsOpen = cur.memoizedProps.value.setIsOpen;
          break;
        }
        cur = cur.return;
      }
      if (setIsOpen) setIsOpen(true);
      else if (!trigger.disabled) trigger.click();
      else return "busy:trigger-disabled";

      let usageItem = null;
      for (let i = 0; i < 10; i++) {
        await wait(24);
        const items = document.querySelectorAll('[role="menuitem"], [data-base-ui-portal] button, [role="menu"] button, [role="menu"] div');
        for (const it of items) {
          const txt = (it.textContent || "").trim();
          const tid = (it.getAttribute("data-testid") || "").trim();
          if (/^(?:View\\s+Usage|Usage|查看用量|用量|查看额度|查看額度|查看使用量|使用量|额度|額度|使用状況|사용량)$/i.test(txt) || /view[-_]?usage/i.test(tid)) {
            usageItem = it;
            break;
          }
        }
        if (usageItem) break;
      }
      let gotFresh = false;
      let curTs = beforeTs;
      if (usageItem) {
        usageItem.dispatchEvent(new PointerEvent("pointerenter", { bubbles: true }));
        usageItem.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
        usageItem.click();
        for (let i = 0; i < 40; i++) {
          await wait(60);
          curTs = getLatestModelQuotaFulfilledTs(store);
          if (curTs > beforeTs) {
            gotFresh = true;
            break;
          }
        }
      }
      if (!gotFresh) {
        // Fallback scan while popover DOM is still open if Redux key shape changed
        await scanVisibleQuotaDom(true);
      }
      if (setIsOpen) setIsOpen(false);
      else window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await wait(20);
      if (prevFocus && typeof prevFocus.focus === "function" && prevFocus !== document.body) {
        try { prevFocus.focus({ preventScroll: true }); } catch {}
      }
      if (gotFresh) {
        lastWeeklyRefetchAt = Date.now();
        await scanVisibleQuotaDom(true);
        return "synced:fresh";
      }
      return usageItem ? "stale:" + beforeTs + ":" + curTs : "no-usage-item";
    } catch (err) {
      return "err:" + String(err?.message || err).slice(0, 40);
    } finally {
      hideStyle.remove();
      document.getElementById("gh-silent-quota-sync")?.remove();
      silentRefreshBusy = false;
    }
  }
  window.__ghRefreshQuotaSilent = refreshAntigravityQuotaSilent;

  function scheduleSilentWeeklySync(reason = "auto", delayMs = 2000, allowWhileRunning = false) {
    const now = Date.now();
    const minGap = reason === "periodic" ? 150000 : 14000;
    const waitMs = Math.max(delayMs, lastWeeklyRefetchAt > 0 ? Math.max(0, minGap - (now - lastWeeklyRefetchAt)) : 0);
    if (weeklySyncTimer) clearTimeout(weeklySyncTimer);
    weeklySyncTimer = setTimeout(async () => {
      weeklySyncTimer = null;
      const res = await refreshAntigravityQuotaSilent({ forceRefetch: true, allowWhileRunning, manual: false });
      if ((res === "typing" || String(res).startsWith("busy")) && reason !== "periodic") {
        // Retry cleanly once user finishes typing / closes open menu
        weeklySyncTimer = setTimeout(() => {
          weeklySyncTimer = null;
          refreshAntigravityQuotaSilent({ forceRefetch: true, allowWhileRunning: false, manual: false }).catch(() => {});
        }, 4200);
      }
    }, waitMs);
  }

  // Quota auto-sync disabled in theme-only mode (no desktop pet quota bubble)
  let autoQuotaBootTimer = null;
  function triggerAutoQuotaBootCheck() {}
  const periodicWeeklyInterval = 0;

  // --- Thinking Effort Slider Pill (0ms React Fiber Context Switch, Optimistic UI Zero-Bounce) ---
  const CANONICAL_EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"];
  let codexSliderDragCleanup = null;
  let codexSliderDragging = false;
  let lastCodexSig = "";
  let codexPendingTierKey = "";
  let codexPendingModelGroup = "";
  let codexPendingUntil = 0;
  let codexPendingTimer = null;
  let codexSettleTimer = null;
  let measureCtx = null;
  const pinnedModelIconCache = new Map();

  function clearCodexPendingState() {
    codexPendingTierKey = "";
    codexPendingModelGroup = "";
    codexPendingUntil = 0;
    if (codexPendingTimer) {
      clearTimeout(codexPendingTimer);
      codexPendingTimer = null;
    }
  }

  function triggerCodexSettleFx(wrap) {
    if (!wrap) return;
    wrap.classList.remove("gh-ce-settle");
    void wrap.offsetWidth;
    wrap.classList.add("gh-ce-settle");
    if (codexSettleTimer) clearTimeout(codexSettleTimer);
    codexSettleTimer = setTimeout(() => {
      codexSettleTimer = null;
      wrap.classList.remove("gh-ce-settle");
    }, 400);
  }

  function measureTextWidthPx(text, fontCss) {
    try {
      if (!measureCtx) {
        const c = document.createElement("canvas");
        measureCtx = c.getContext("2d");
      }
      if (!measureCtx) return text.length * 8;
      measureCtx.font = fontCss || '500 13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      return Math.ceil(measureCtx.measureText(text).width);
    } catch {
      return text.length * 8;
    }
  }

  function clearModelTriggerEffortLock() {
    document.querySelectorAll('[data-testid="model-selector-trigger"][data-gh-effort-lock]').forEach((b) => {
      delete b.dataset.ghEffortLock;
      b.style.removeProperty("--gh-effort-suffix-w");
    });
  }

  function readModelEffortReactContext(btn) {
    if (!btn) return null;
    let fiberKey = "";
    const keys = Object.keys(btn);
    for (let i = 0; i < keys.length; i++) {
      if (keys[i].startsWith("__reactFiber$") || keys[i].startsWith("__reactInternalInstance$")) {
        fiberKey = keys[i];
        break;
      }
    }
    if (!fiberKey) return null;
    let cur = btn[fiberKey];
    let locked = Boolean(btn.disabled);
    let ctxVal = null;
    for (let d = 0; cur && d < 28; d++) {
      const mp = cur.memoizedProps;
      if (mp && typeof mp === "object") {
        if (mp.locked === true || mp.disabled === true) locked = true;
        const v = mp.value;
        if (
          v &&
          typeof v === "object" &&
          typeof v.setSelectedModel === "function" &&
          v.effortIndex &&
          typeof v.effortIndex.values === "function"
        ) {
          ctxVal = v;
          break;
        }
      }
      cur = cur.return;
    }
    if (!ctxVal || ctxVal.hideThinkingEffort || !ctxVal.selectedModel) return null;
    const sel = ctxVal.selectedModel;
    let tierMap = null;
    for (const m of ctxVal.effortIndex.values()) {
      if (!m || typeof m.entries !== "function") continue;
      for (const [, opt] of m.entries()) {
        if (
          opt &&
          ((sel.value !== undefined && opt.value === sel.value) ||
            (sel.modelId && opt.modelId === sel.modelId) ||
            (sel.label && opt.label === sel.label))
        ) {
          tierMap = m;
          break;
        }
      }
      if (tierMap) break;
    }
    if (!tierMap && sel.modelId && typeof ctxVal.effortIndex.get === "function") {
      const baseSlug = String(sel.modelId).replace(/-(?:minimal|low|medium|standard|high|xhigh|max)$/i, "");
      tierMap = ctxVal.effortIndex.get(baseSlug) || null;
    }
    if (!tierMap || typeof tierMap.entries !== "function") return null;

    const rawEntries = [];
    for (const [k, opt] of tierMap.entries()) {
      if (opt && typeof k === "string") {
        rawEntries.push({ key: k.toLowerCase(), rawKey: k, opt });
      }
    }
    if (rawEntries.length < 2) return null;
    rawEntries.sort((a, b) => {
      const ia = CANONICAL_EFFORTS.indexOf(a.key);
      const ib = CANONICAL_EFFORTS.indexOf(b.key);
      if (ia === -1 && ib === -1) return 0;
      if (ia === -1) return 1;
      if (ib === -1) return -1;
      return ia - ib;
    });

    let activeIdx = rawEntries.findIndex(
      (e) =>
        (sel.value !== undefined && e.opt.value === sel.value) ||
        (sel.modelId && e.opt.modelId === sel.modelId) ||
        (sel.label && e.opt.label === sel.label)
    );
    if (activeIdx < 0) activeIdx = 0;

    return {
      locked,
      tiers: rawEntries,
      activeIdx,
      setSelectedModel: ctxVal.setSelectedModel,
    };
  }

  function cleanupCodexEffortSlider() {
    if (typeof codexSliderDragCleanup === "function") {
      try { codexSliderDragCleanup(); } catch {}
      codexSliderDragCleanup = null;
    }
    codexSliderDragging = false;
    clearCodexPendingState();
    if (codexSettleTimer) {
      clearTimeout(codexSettleTimer);
      codexSettleTimer = null;
    }
    lastCodexSig = "";
    clearModelTriggerEffortLock();
    document.getElementById(CODEX_SLIDER_ID)?.remove();
  }

  function syncCodexEffortSlider() {
    if (!codexEffortSliderEnabled) {
      if (document.getElementById(CODEX_SLIDER_ID)) cleanupCodexEffortSlider();
      return;
    }
    const composer = findActiveComposer();
    const btn = composer
      ? composer.querySelector('[data-testid="model-selector-trigger"]') ||
        composer.querySelector('button[aria-label^="Select model"], button[aria-label^="选择模型"], button[aria-label^="選擇模型"]')
      : null;
    if (!btn) {
      if (document.getElementById(CODEX_SLIDER_ID)) cleanupCodexEffortSlider();
      return;
    }
    const state = readModelEffortReactContext(btn);
    if (!state) {
      clearModelTriggerEffortLock();
      const old = document.getElementById(CODEX_SLIDER_ID);
      if (old) old.style.display = "none";
      return;
    }

    // Pin model icon in Blink MemoryCache so switching tiers never flashes the remote <img>
    const iconImg = btn.querySelector('img[data-testid="model-selector-icon"]');
    if (iconImg && iconImg.src && !pinnedModelIconCache.has(iconImg.src)) {
      const pre = new Image();
      pre.decoding = "sync";
      pre.src = iconImg.src;
      pinnedModelIconCache.set(iconImg.src, pre);
    }

    // Walk upward until anchor.parentElement is the horizontal flex toolbar row (immune to Base-UI popover sentinels!)
    let anchor = btn;
    for (let step = 0; step < 6 && anchor && anchor.parentElement; step++) {
      const pcs = window.getComputedStyle(anchor.parentElement);
      if (
        (pcs.display === "flex" || pcs.display === "inline-flex") &&
        pcs.flexDirection !== "column" &&
        pcs.flexDirection !== "column-reverse"
      ) {
        break;
      }
      anchor = anchor.parentElement;
    }
    const rowParent = anchor ? anchor.parentElement : null;
    if (!rowParent) return;

    let wrap = document.getElementById(CODEX_SLIDER_ID);
    if (!wrap || wrap.parentElement !== rowParent) {
      if (wrap) cleanupCodexEffortSlider();
      wrap = document.createElement("div");
      wrap.id = CODEX_SLIDER_ID;
      wrap.className = "gh-codex-effort no-focus-agent-input";
      wrap.innerHTML =
        '<span class="gh-ce-icon"><svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2L14.6 9.4L22 12L14.6 14.6L12 22L9.4 14.6L2 12L9.4 9.4L12 2Z"/></svg></span>' +
        '<div class="gh-ce-rail-box"><div class="gh-ce-rail-bg"></div><div class="gh-ce-rail-fill"></div><div class="gh-ce-nodes"></div><div class="gh-ce-thumb"></div></div>' +
        '<span class="gh-ce-val"></span>';
      anchor.insertAdjacentElement("afterend", wrap);

      const railBox = wrap.querySelector(".gh-ce-rail-box");
      wrap.addEventListener("mousedown", (e) => {
        if (e.button === 0) {
          e.preventDefault();
          e.stopPropagation();
        }
      });
      wrap.addEventListener("click", (e) => e.stopPropagation());
      railBox.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        const curBtn =
          (findActiveComposer() || document).querySelector('[data-testid="model-selector-trigger"]') ||
          (findActiveComposer() || document).querySelector('button[aria-label^="Select model"], button[aria-label^="选择模型"], button[aria-label^="選擇模型"]');
        const live = readModelEffortReactContext(curBtn);
        if (!live || live.locked) return;

        codexSliderDragging = true;
        hideHoverTip();
        wrap.dataset.dragging = "1";
        const maxIdx = Math.max(1, live.tiers.length - 1);
        const startVisualTierKey = wrap.dataset.tier || (live.tiers[live.activeIdx] ? live.tiers[live.activeIdx].key : "");
        const tierGroupSig = live.tiers.map((t) => t.key).join(",");
        const Lcur = SIDEBAR_I18N[sidebarLang] || SIDEBAR_I18N["zh-CN"] || {};
        const tDict = Lcur.effortTiers || {};
        // Lock initial rail bounding box at pointerdown so horizontal geometry stays 100% stationary throughout drag!
        const startRect = railBox.getBoundingClientRect();

        const readRel = (clientX) => {
          if (startRect.width <= 4) return live.activeIdx / maxIdx;
          return Math.max(0, Math.min(1, (clientX - startRect.left) / startRect.width));
        };

        const applyScrub = (rel, snapVisual, commitModel) => {
          const nearest = Math.max(0, Math.min(maxIdx, Math.round(rel * maxIdx)));
          const tier = live.tiers[nearest];
          if (!tier) return;
          const pct = (snapVisual ? (nearest / maxIdx) : rel) * 100;
          wrap.style.setProperty("--gh-ce-pct", pct.toFixed(1) + "%");
          wrap.dataset.tier = tier.key;
          const valNode = wrap.querySelector(".gh-ce-val");
          if (valNode) valNode.textContent = tDict[tier.key] || tier.key.toUpperCase();
          const nodes = railBox.querySelectorAll(".gh-ce-node");
          for (let i = 0; i < nodes.length; i++) {
            nodes[i].classList.toggle("lit", i <= nearest);
          }
          if (commitModel) {
            const changedVisual = tier.key !== startVisualTierKey;
            const changedReact = nearest !== live.activeIdx;
            if (changedReact || codexPendingTierKey) {
              // Optimistic UI lock: keep visual position glued to user's target while React commits asynchronously (zero bounce-back!)
              codexPendingTierKey = tier.key;
              codexPendingModelGroup = tierGroupSig;
              codexPendingUntil = Date.now() + 1400;
              if (codexPendingTimer) clearTimeout(codexPendingTimer);
              codexPendingTimer = setTimeout(() => {
                codexPendingTimer = null;
                if (codexPendingTierKey && Date.now() >= codexPendingUntil) {
                  clearCodexPendingState();
                  lastCodexSig = "";
                  syncCodexEffortSlider();
                }
              }, 1450);
            }
            if (changedVisual || changedReact) {
              triggerCodexSettleFx(wrap);
            }
            if (changedReact) {
              live.activeIdx = nearest;
              try {
                live.setSelectedModel(tier.opt);
                pendingClickedEffort = tier.key;
                pendingEffortClickUntil = Date.now() + 2000;
                setTimeout(() => {
                  checkModelSelectorFast();
                  syncCodexEffortSlider();
                }, 24);
              } catch {}
            }
          }
        };

        // Preview smoothly during pointerdown & pointermove WITHOUT mutating React state mid-drag (zero icon re-render/flash!)
        applyScrub(readRel(e.clientX), false, false);

        const onMove = (ev) => {
          applyScrub(readRel(ev.clientX), false, false);
        };
        const onUp = (ev) => {
          window.removeEventListener("pointermove", onMove, true);
          window.removeEventListener("pointerup", onUp, true);
          window.removeEventListener("pointercancel", onUp, true);
          codexSliderDragCleanup = null;
          codexSliderDragging = false;
          delete wrap.dataset.dragging;
          // Commit once cleanly on release / click completion
          applyScrub(readRel(ev.clientX), true, true);
          lastCodexSig = "";
          syncCodexEffortSlider();
        };
        window.addEventListener("pointermove", onMove, true);
        window.addEventListener("pointerup", onUp, true);
        window.addEventListener("pointercancel", onUp, true);
        codexSliderDragCleanup = onUp;
      });
      lastCodexSig = "";
    }

    if (codexSliderDragging) return;

    const L = SIDEBAR_I18N[sidebarLang] || SIDEBAR_I18N["zh-CN"] || {};
    const tierDict = L.effortTiers || {};
    const tierKeysStr = state.tiers.map((t) => t.key).join(",");
    const realTier = state.tiers[state.activeIdx] || state.tiers[0];
    let displayIdx = state.activeIdx;
    if (codexPendingTierKey) {
      const nowPending = Date.now();
      const pendingIdx = state.tiers.findIndex((t) => t.key === codexPendingTierKey);
      if (realTier && realTier.key === codexPendingTierKey) {
        // React state confirmed the target tier -> release optimistic lock seamlessly
        clearCodexPendingState();
      } else if (
        pendingIdx >= 0 &&
        nowPending < codexPendingUntil &&
        (!codexPendingModelGroup || codexPendingModelGroup === tierKeysStr)
      ) {
        // Hold optimistic target position until React finishes committing
        displayIdx = pendingIdx;
      } else {
        // Switch failed/timed out or user changed model family -> revert cleanly to actual state
        clearCodexPendingState();
      }
    }
    const sig = [sidebarLang, tierKeysStr, displayIdx, state.locked ? 1 : 0].join("|");
    wrap.style.display = "inline-flex";
    if (sig === lastCodexSig) return;
    lastCodexSig = sig;

    const maxIdx = Math.max(1, state.tiers.length - 1);
    const pct = ((displayIdx / maxIdx) * 100).toFixed(1) + "%";
    const railW = state.tiers.length >= 4 ? "66px" : "50px";
    const activeTier = state.tiers[displayIdx] || state.tiers[0];

    // Lock fixed effort suffix width on [data-testid="model-selector-trigger"] & fixed readout width on .gh-ce-val
    const btnCs = window.getComputedStyle(btn);
    const btnFont = (btnCs.fontWeight || "500") + " " + (btnCs.fontSize || "14px") + " " + (btnCs.fontFamily || "sans-serif");
    const suffixNames = { minimal: " Minimal", low: " Low", medium: " Medium", high: " High", xhigh: " Extra High", max: " Max" };
    let maxSuffixPx = 36;
    let maxValPx = 18;
    const valFont = '500 11px -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "PingFang SC", sans-serif';
    for (let i = 0; i < state.tiers.length; i++) {
      const tk = state.tiers[i].key;
      const sTxt = suffixNames[tk] || (" " + tk);
      const sw = measureTextWidthPx(sTxt, btnFont) + 2;
      if (sw > maxSuffixPx) maxSuffixPx = sw;
      const vTxt = tierDict[tk] || tk.toUpperCase();
      const vw = measureTextWidthPx(vTxt, valFont) + 3;
      if (vw > maxValPx) maxValPx = vw;
    }
    btn.dataset.ghEffortLock = "1";
    btn.style.setProperty("--gh-effort-suffix-w", maxSuffixPx + "px");
    wrap.style.setProperty("--gh-ce-val-w", maxValPx + "px");

    wrap.style.setProperty("--gh-ce-w", railW);
    wrap.style.setProperty("--gh-ce-pct", pct);
    wrap.dataset.tier = activeTier ? activeTier.key : "medium";
    wrap.dataset.locked = state.locked ? "1" : "0";
    setGhTip(
      wrap,
      state.locked
        ? (L.effortLockedTitle || "当前对话运行中，思考强度已锁定")
        : (L.effortSliderTitle || "拖动或点击切换思考强度")
    );

    const valNode = wrap.querySelector(".gh-ce-val");
    if (valNode && activeTier) {
      valNode.textContent = tierDict[activeTier.key] || activeTier.key.toUpperCase();
    }

    const nodesBox = wrap.querySelector(".gh-ce-nodes");
    if (nodesBox) {
      let existingNodes = nodesBox.querySelectorAll(".gh-ce-node");
      if (existingNodes.length !== state.tiers.length) {
        nodesBox.innerHTML = "";
        for (let i = 0; i < state.tiers.length; i++) {
          const nd = document.createElement("span");
          nd.className = "gh-ce-node";
          nd.style.left = ((i / maxIdx) * 100).toFixed(1) + "%";
          nodesBox.appendChild(nd);
        }
        existingNodes = nodesBox.querySelectorAll(".gh-ce-node");
      }
      for (let i = 0; i < existingNodes.length; i++) {
        existingNodes[i].classList.toggle("lit", i <= displayIdx);
      }
    }
  }

  // --- Right-Click Conversation Outputs -> Reveal in File Explorer / Finder (#gh-file-ctx-menu) ---
  function looksLikeLocalPathCandidate(raw) {
    if (typeof raw !== "string") return false;
    const s = raw.trim();
    if (s.length < 2 || s.length > 800 || /[\\r\\n]/.test(s)) return false;
    if (/^file:\\/\\//i.test(s)) return true;
    if (/^(?:~\\/|~\\\\)/.test(s)) return true;
    if (/^[A-Za-z]:[\\\\/]/.test(s)) return true;
    if (/^\\/(?:Users|home|tmp|var|opt|etc|Volumes|Applications|private|mnt|root|srv| workspace)\\//i.test(s)) return true;
    return false;
  }

  function extractConversationOutputFilePath(startNode) {
    if (!startNode || !(startNode instanceof Element)) return "";
    // Never hijack Monaco editor, terminal, composer input, or our own menus/controls
    if (
      startNode.closest(
        '.monaco-editor, .xterm, textarea, input, [contenteditable="true"], .surface-composer, #' +
          FILE_CTX_MENU_ID +
          ", #" +
          SIDEBAR_CTRL_ID +
          ", #" +
          COMPOSER_PEEK_ID
      )
    ) {
      return "";
    }
    let el = startNode;
    for (let d = 0; el && el !== document.body && d < 7; d++, el = el.parentElement) {
      const dataFp =
        el.getAttribute("data-filepath") ||
        el.getAttribute("data-file-path") ||
        el.getAttribute("data-uri") ||
        el.getAttribute("data-path");
      if (dataFp && looksLikeLocalPathCandidate(dataFp)) return dataFp.trim();

      if (el.tagName === "A") {
        const href = el.getAttribute("href") || "";
        if (/^file:\\/\\//i.test(href)) return href.trim();
      }

      const titleAttr = el.getAttribute("title") || "";
      if (titleAttr && looksLikeLocalPathCandidate(titleAttr)) return titleAttr.trim();

      // Inside .context-scope-mention wrapper, inspect child button[title] or a[href]
      if (el.classList && el.classList.contains("context-scope-mention")) {
        const inner = el.querySelector("[title], a[href^='file:']");
        if (inner) {
          const cand = inner.getAttribute("title") || inner.getAttribute("href") || "";
          if (looksLikeLocalPathCandidate(cand)) return cand.trim();
        }
      }

      if (el.tagName === "CODE" && (!el.parentElement || el.parentElement.tagName !== "PRE")) {
        const txt = (el.textContent || "").trim();
        if (looksLikeLocalPathCandidate(txt)) return txt;
      }
    }
    return "";
  }

  function closeFileCtxMenu() {
    document.getElementById(FILE_CTX_MENU_ID)?.remove();
  }

  function onConversationOutputContextMenu(ev) {
    if (ev.shiftKey) return;
    const rawPath = extractConversationOutputFilePath(ev.target);
    if (!rawPath) {
      closeFileCtxMenu();
      return;
    }
    ev.preventDefault();
    ev.stopPropagation();
    closeFileCtxMenu();

    const L = SIDEBAR_I18N[sidebarLang] || SIDEBAR_I18N["zh-CN"] || {};
    const revealLabel =
      HOST_PLATFORM === "win32"
        ? (L.ctxRevealWin || "在文件资源管理器中显示")
        : HOST_PLATFORM === "darwin"
          ? (L.ctxRevealMac || "在访达中显示")
          : (L.ctxRevealLinux || "在文件管理器中显示");

    let cleanDisplay = rawPath.replace(/^file:\\/\\/\\/?/i, HOST_PLATFORM === "win32" ? "" : "/");
    try { cleanDisplay = decodeURIComponent(cleanDisplay); } catch {}
    cleanDisplay = cleanDisplay.replace(/#L\\d+(?:-L?\\d+)?$/i, "");
    const baseName = cleanDisplay.split(/[\\\\/]/).filter(Boolean).pop() || cleanDisplay;

    const menu = document.createElement("div");
    menu.id = FILE_CTX_MENU_ID;
    const head = document.createElement("div");
    head.className = "gh-fcm-head";
    head.textContent = baseName;
    head.title = cleanDisplay;
    menu.appendChild(head);

    const addItem = (ico, label, handler) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "gh-fcm-item";
      const sIco = document.createElement("span");
      sIco.className = "gh-fcm-ico";
      sIco.textContent = ico;
      const sTxt = document.createElement("span");
      sTxt.textContent = label;
      b.appendChild(sIco);
      b.appendChild(sTxt);
      b.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        handler(sTxt);
      });
      menu.appendChild(b);
    };

    const callExplorerApi = (action, labelNode) => {
      fetch("http://127.0.0.1:${PORT}/api/reveal-in-explorer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filePath: rawPath, action }),
      })
        .then((r) => r.json())
        .then((d) => {
          if (d && d.ok) {
            closeFileCtxMenu();
          } else if (labelNode) {
            labelNode.textContent = L.ctxMissing || "本地文件不存在或已被移动";
            setTimeout(closeFileCtxMenu, 1100);
          }
        })
        .catch(() => closeFileCtxMenu());
    };

    addItem("📂", revealLabel, (lbl) => callExplorerApi("reveal", lbl));
    addItem("🚀", L.ctxOpenDefault || "用系统默认应用打开", (lbl) => callExplorerApi("open", lbl));
    addItem("📋", L.ctxCopyPath || "复制完整文件路径", (lbl) => {
      const toCopy = cleanDisplay;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(toCopy).catch(() => {});
      }
      lbl.textContent = "✓ " + (L.ctxCopied || "已复制文件路径");
      setTimeout(closeFileCtxMenu, 450);
    });

    document.body.appendChild(menu);
    const mr = menu.getBoundingClientRect();
    const x = Math.max(8, Math.min(ev.clientX, (window.innerWidth || 1280) - mr.width - 10));
    const y = Math.max(8, Math.min(ev.clientY, (window.innerHeight || 800) - mr.height - 10));
    menu.style.left = x + "px";
    menu.style.top = y + "px";
  }

  const onFileCtxDismiss = (ev) => {
    const m = document.getElementById(FILE_CTX_MENU_ID);
    if (!m) return;
    if (ev && ev.type === "keydown") {
      if (ev.key === "Escape") closeFileCtxMenu();
      return;
    }
    if (ev && ev.target && m.contains(ev.target)) return;
    closeFileCtxMenu();
  };
  document.addEventListener("contextmenu", onConversationOutputContextMenu, true);
  document.addEventListener("pointerdown", onFileCtxDismiss, true);
  document.addEventListener("keydown", onFileCtxDismiss, true);
  window.addEventListener("scroll", closeFileCtxMenu, true);
  window.addEventListener("blur", closeFileCtxMenu);

  function detectTaskState() {
    if (instanceDisposed || window.__ghSplashActive) return;
    ensureSidebarControl();
    syncCodexEffortSlider();
    ensureSidebarArtMounted();
  }

  // --- Cross-Platform Embedded Floating Pet & Quick-Panel Host (fallback when native host disabled) ---
  let cleanupEmbeddedPet = null;
  let embeddedClosePanel = null;
  document.getElementById(PET_HOST_ID)?.remove();
  document.getElementById(PANEL_HOST_ID)?.remove();
  document.getElementById(DRAG_SHIELD_ID)?.remove();
  if (false && USE_EMBEDDED_PET) {

    const PET_ORIGIN = "http://127.0.0.1:${PORT}";
    const ASPECT = 1.5;
    const EXTRA_H = 104;
    const MIN_STAGE_W = 432;
    const PANEL_PAD_X = 28;
    const PANEL_PAD_T = 22;
    const PANEL_PAD_B = 34;
    const PANEL_W = 388 + PANEL_PAD_X * 2;
    const PANEL_H = 372 + PANEL_PAD_T + PANEL_PAD_B;
    const calcEmbW = (sz) => Math.max(MIN_STAGE_W, Math.round(sz * ASPECT) + 56);
    let petSizeH = INIT_PET_SIZE;
    let petW = calcEmbW(petSizeH);
    let petH = Math.round(petSizeH + EXTRA_H);
    const prevEmb = window.__ghSavedEmbPetState && typeof window.__ghSavedEmbPetState === "object" ? window.__ghSavedEmbPetState : null;
    let petX = Number.isFinite(prevEmb?.petX) ? prevEmb.petX : Math.max(12, window.innerWidth - petW - 14);
    let petY = Number.isFinite(prevEmb?.petY) ? prevEmb.petY : Math.max(12, window.innerHeight - petH - 28);
    let savedFullPos = (prevEmb?.savedFullPos && Number.isFinite(prevEmb.savedFullPos.x)) ? prevEmb.savedFullPos : { x: petX, y: petY };
    let savedEmbOrbPos = (prevEmb?.savedEmbOrbPos && Number.isFinite(prevEmb.savedEmbOrbPos.x)) ? prevEmb.savedEmbOrbPos : null;
    let floatOffX = 0;
    let floatOffY = 0;
    let embVisible = INIT_PET_VISIBLE;
    let embOrb = Boolean(prevEmb?.embOrb);
    let embPanelOpen = false;
    let embWand = false;
    let embDragging = false;
    let dragGrabX = 0;
    let dragGrabTopY = 0;
    let dragLastX = 0;
    let dragLastY = 0;
    let dragLastMoveMs = 0;
    let dragTargetX = petX;
    let dragTargetY = petY;
    let dragCurX = petX;
    let dragCurY = petY;
    let embDragRaf = 0;
    let embDragLastFrameMs = 0;
    let embDragVelX = 0;
    let embDragVelY = 0;
    let dragLastTiltAt = 0;
    let dragTiltZeroSent = true;
    let dragShakeDir = 0;
    let dragShakeFlips = 0;
    let dragShakeAt = 0;
    let dragDizzySent = false;
    let lastEdgeAt = 0;
    let embWasInside = false;
    let embLastProbeAt = 0;
    let embAlphaW = 0;
    let embAlphaH = 0;
    let embAlphaBits = null;
    let embCoastRaf = 0;
    let embStrolling = false;
    let embStrollVx = 0;
    let embStrollVy = 0;
    let embStrollSubX = petX;
    let embStrollSubY = petY;
    let embStrollLastMs = 0;
    let embStrollRaf = 0;
    let petInteractive = false;

    const petHost = document.createElement("div");
    petHost.id = PET_HOST_ID;
    petHost.style.cssText =
      "position:fixed;left:0;top:0;z-index:2147483644;pointer-events:none;will-change:transform;background:transparent;";
    const petFrame = document.createElement("iframe");
    petFrame.src = PET_ORIGIN + "/pet-window.html";
    petFrame.allow = "autoplay";
    petFrame.setAttribute("allowtransparency", "true");
    petFrame.style.cssText =
      "width:100%;height:100%;border:none;background:transparent;display:block;pointer-events:none;color-scheme:normal;";
    petHost.appendChild(petFrame);

    const panelHost = document.createElement("div");
    panelHost.id = PANEL_HOST_ID;
    panelHost.style.cssText =
      "position:fixed;left:0;top:0;width:" + PANEL_W + "px;height:" + PANEL_H + "px;z-index:2147483645;display:none;pointer-events:auto;background:transparent;";
    const panelFrame = document.createElement("iframe");
    panelFrame.src = PET_ORIGIN + "/pet-window.html?view=panel";
    panelFrame.allow = "autoplay";
    panelFrame.setAttribute("allowtransparency", "true");
    panelFrame.style.cssText =
      "width:100%;height:100%;border:none;background:transparent;display:block;pointer-events:auto;color-scheme:normal;";
    panelHost.appendChild(panelFrame);

    const dragShield = document.createElement("div");
    dragShield.id = DRAG_SHIELD_ID;
    dragShield.style.cssText =
      "position:fixed;inset:0;z-index:2147483647;display:none;cursor:grabbing;background:transparent;";

    document.body.appendChild(petHost);
    document.body.appendChild(panelHost);
    document.body.appendChild(dragShield);

    function sendToPet(call, arg) {
      try {
        if (petFrame.contentWindow) {
          petFrame.contentWindow.postMessage({ __ghPetHost: true, call, arg }, PET_ORIGIN);
        }
      } catch {}
    }

    function applyPetBox() {
      const w = embOrb ? 76 : petW;
      const h = embOrb ? 76 : petH;
      petHost.style.width = w + "px";
      petHost.style.height = h + "px";
      const rx = Math.round(petX + (embOrb ? 0 : floatOffX));
      const ry = Math.round(petY - (embOrb ? 0 : floatOffY));
      petHost.style.transform = "translate3d(" + rx + "px," + ry + "px,0)";
      petHost.style.display = embVisible || embOrb ? "block" : "none";
      if (embPanelOpen) positionEmbPanel();
    }

    function positionEmbPanel() {
      let px = Math.round(petX + (petW - PANEL_W) / 2);
      px = Math.max(8 - PANEL_PAD_X, Math.min(window.innerWidth - 8 - (PANEL_W - PANEL_PAD_X), px));
      let py = Math.round(petY - PANEL_H + PANEL_PAD_B);
      if (py + PANEL_PAD_T < 8) {
        const belowY = Math.round(petY + petH - PANEL_PAD_T);
        py = belowY + PANEL_H - PANEL_PAD_B <= window.innerHeight - 8 ? belowY : (8 - PANEL_PAD_T);
      }
      panelHost.style.transform = "translate3d(" + px + "px," + py + "px,0)";
    }

    function setEmbPanel(open) {
      const next = embOrb ? false : Boolean(open);
      embPanelOpen = next;
      agvPanelOpen = next;
      panelHost.style.display = next ? "block" : "none";
      if (next) positionEmbPanel();
      fetch(PET_ORIGIN + "/api/panel-state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ open: next }),
      }).catch(() => {});
    }
    embeddedClosePanel = () => { if (embPanelOpen) setEmbPanel(false); };

    function setPetInteractive(on) {
      const next = Boolean(on);
      if (next === petInteractive) return;
      petInteractive = next;
      petFrame.style.pointerEvents = next ? "auto" : "none";
    }

    function stopEmbStroll() {
      embStrolling = false;
      embStrollVx = 0;
      embStrollVy = 0;
      if (embStrollRaf) {
        cancelAnimationFrame(embStrollRaf);
        embStrollRaf = 0;
      }
    }

    function runEmbStroll(now) {
      if (!embStrolling || embDragging || embOrb || !embVisible) {
        embStrollRaf = 0;
        return;
      }
      const dtSec = embStrollLastMs > 0 ? Math.min(0.05, Math.max(0, (now - embStrollLastMs) / 1000)) : 0.016;
      embStrollLastMs = now;
      if (Math.abs(embStrollSubX - petX) > 3) embStrollSubX = petX;
      if (Math.abs(embStrollSubY - petY) > 3) embStrollSubY = petY;
      const minX = 12;
      const maxX = Math.max(minX, window.innerWidth - petW - 12);
      const minY = 12;
      const maxY = Math.max(minY, window.innerHeight - petH - 12);
      let rawX = embStrollSubX + embStrollVx * dtSec;
      let rawY = embStrollSubY + embStrollVy * dtSec;
      let hitH = "";
      let hitV = "";
      if (embStrollVx < 0 && rawX <= minX) {
        rawX = minX;
        hitH = "left";
      } else if (embStrollVx > 0 && rawX >= maxX) {
        rawX = maxX;
        hitH = "right";
      }
      if (embStrollVy < 0 && rawY <= minY) {
        rawY = minY;
        hitV = "top";
      } else if (embStrollVy > 0 && rawY >= maxY) {
        rawY = maxY;
        hitV = "bottom";
      }
      embStrollSubX = rawX;
      embStrollSubY = rawY;
      petX = Math.round(rawX);
      petY = Math.round(rawY);
      savedFullPos = { x: petX, y: petY };
      applyPetBox();
      const hitSide = hitH && hitV ? (hitH + "-" + hitV) : (hitH || hitV);
      if (hitSide) {
        stopEmbStroll();
        sendToPet("__petOnBoundary", hitSide);
        return;
      }
      embStrollRaf = requestAnimationFrame(runEmbStroll);
    }

    function decodeEmbAlphaHex(w, h, hex) {
      const total = w * h;
      if (!total || !hex || typeof hex !== "string") return;
      const arr = new Uint8Array(total);
      for (let i = 0; i < hex.length; i++) {
        const nib = parseInt(hex.charAt(i), 16) || 0;
        const base = i * 4;
        for (let b = 0; b < 4; b++) {
          if (base + b < total) arr[base + b] = (nib >> b) & 1;
        }
      }
      embAlphaW = w;
      embAlphaH = h;
      embAlphaBits = arr;
    }

    function checkEmbSyncAlpha(rx, ry) {
      const catW = Math.round(petSizeH * ASPECT);
      const catX0 = (petW - catW) / 2;
      const nx = (rx - catX0) / catW;
      const ny = (ry - 50) / petSizeH;
      if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return false;
      if (embAlphaBits && embAlphaW > 0 && embAlphaH > 0) {
        const fx = nx * embAlphaW - 0.5;
        const fy = ny * embAlphaH - 0.5;
        const x0 = Math.max(0, Math.min(embAlphaW - 1, Math.floor(fx)));
        const y0 = Math.max(0, Math.min(embAlphaH - 1, Math.floor(fy)));
        const x1 = Math.min(embAlphaW - 1, x0 + 1);
        const y1 = Math.min(embAlphaH - 1, y0 + 1);
        for (let py = y0; py <= y1; py++) {
          for (let px = x0; px <= x1; px++) {
            if (embAlphaBits[py * embAlphaW + px]) return true;
          }
        }
        return false;
      }
      return nx >= 0.35 && nx <= 0.65 && ny >= 0.22 && ny <= 0.96;
    }

    function stepEmbDragFollow(now) {
      if (!embDragging) {
        embDragRaf = 0;
        return;
      }
      const dt = embDragLastFrameMs > 0 ? Math.min(0.04, Math.max(0.004, (now - embDragLastFrameMs) / 1000)) : 0.016;
      embDragLastFrameMs = now;
      if (now - dragLastMoveMs > 28) {
        const decay = Math.exp(-dt * 16);
        embDragVelX *= decay;
        embDragVelY *= decay;
        if (Math.abs(embDragVelX) < 0.04) embDragVelX = 0;
        if (Math.abs(embDragVelY) < 0.04) embDragVelY = 0;
      }
      const movingTilt = Math.abs(embDragVelX) >= 0.14 || Math.abs(embDragVelY) >= 0.14;
      if (movingTilt && now - dragLastTiltAt >= 16) {
        dragLastTiltAt = now;
        dragTiltZeroSent = false;
        sendToPet("__petDragTilt", { vx: Number(embDragVelX.toFixed(2)), vy: Number(embDragVelY.toFixed(2)) });
      } else if (!movingTilt && !dragTiltZeroSent && now - dragLastTiltAt >= 16) {
        dragLastTiltAt = now;
        dragTiltZeroSent = true;
        sendToPet("__petDragTilt", { vx: 0, vy: 0 });
      }
      embDragRaf = requestAnimationFrame(stepEmbDragFollow);
    }

    let embDragNearComposer = false;
    let embDragSnapPct = 16;

    function endEmbDrag(notifyPet = true) {
      if (!embDragging) return;
      embDragging = false;
      dragShield.style.display = "none";
      if (embDragRaf) { cancelAnimationFrame(embDragRaf); embDragRaf = 0; }
      const rvx = Math.max(-18, Math.min(18, embDragVelX));
      const rvy = Math.max(-18, Math.min(18, embDragVelY));
      embDragVelX = 0;
      embDragVelY = 0;
      dragTiltZeroSent = true;
      if (embCoastRaf) { cancelAnimationFrame(embCoastRaf); embCoastRaf = 0; }
      if (embDragNearComposer) {
        const snapPct = embDragSnapPct;
        embDragNearComposer = false;
        renderComposerSnapPreview(false);
        sendToPet("__petSetSnapPreview", false);
        embVisible = false;
        applyPetBox();
        fetch(PET_ORIGIN + "/api/pet-dock", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ dockMode: "composer", snapped: true, perchPct: snapPct }),
        }).catch(() => {});
        return;
      }
      renderComposerSnapPreview(false);
      sendToPet("__petSetSnapPreview", false);
      if (notifyPet) {
        sendToPet("__petDragEnd", { vx: Number(rvx.toFixed(1)), vy: Number(rvy.toFixed(1)) });
        if (Math.abs(rvx) >= 1.6 && !embOrb) {
          let cvx = Math.max(-4.2, Math.min(4.2, rvx * 0.24));
          let subX = petX;
          let lastCoastMs = performance.now();
          const coastUntil = lastCoastMs + 135;
          const stepCoast = (now) => {
            if (embDragging || now >= coastUntil || Math.abs(cvx) < 0.18) {
              embCoastRaf = 0;
              return;
            }
            const dt = Math.min(0.04, Math.max(0.004, (now - lastCoastMs) / 1000));
            lastCoastMs = now;
            const stepScale = dt / 0.008;
            const padX = Math.round(petW * 0.14);
            const minX = -padX;
            const maxX = window.innerWidth - petW + padX;
            let rawX = subX + cvx * stepScale;
            if (rawX <= minX || rawX >= maxX) {
              rawX = Math.max(minX, Math.min(maxX, rawX));
              cvx = 0;
            }
            subX = rawX;
            cvx *= Math.exp(-dt * 18);
            const nx = Math.round(subX);
            if (nx !== petX) {
              petX = nx;
              savedFullPos = { x: petX, y: petY };
              embStrollSubX = petX;
              applyPetBox();
            }
            embCoastRaf = requestAnimationFrame(stepCoast);
          };
          embCoastRaf = requestAnimationFrame(stepCoast);
        }
      }
    }

    const onShieldMove = (ev) => {
      if (!embDragging) return;
      if ((ev.buttons & 1) === 0) {
        endEmbDrag(true);
        return;
      }
      const nowPerf = performance.now();
      const dtMove = dragLastMoveMs > 0 ? Math.min(0.04, Math.max(0.006, (nowPerf - dragLastMoveMs) / 1000)) : 0.008;
      dragLastMoveMs = nowPerf;
      const normScale = 0.008 / dtMove;
      const dx = Math.max(-26, Math.min(26, (ev.clientX - dragLastX) * normScale));
      const dy = Math.max(-26, Math.min(26, (ev.clientY - dragLastY) * normScale));
      dragLastX = ev.clientX;
      dragLastY = ev.clientY;
      embDragVelX = embDragVelX * 0.60 + dx * 0.40;
      embDragVelY = embDragVelY * 0.60 + dy * 0.40;
      const curW = embOrb ? 76 : petW;
      const curH = embOrb ? 76 : petH;
      const padX = embOrb ? 14 : Math.round(curW * 0.14);
      const minX = embOrb ? -14 : -padX;
      const maxX = embOrb ? Math.max(-14, window.innerWidth - curW + 14) : (window.innerWidth - curW + padX);
      const minY = embOrb ? -14 : -10;
      const maxY = embOrb ? Math.max(-14, window.innerHeight - curH + 14) : (window.innerHeight - curH + 10);
      const nx = Math.max(minX, Math.min(maxX, Math.round(ev.clientX - dragGrabX)));
      const ny = Math.max(minY, Math.min(maxY, Math.round(ev.clientY - dragGrabTopY)));
      if (nx !== petX || ny !== petY) {
        petX = nx;
        petY = ny;
        if (embOrb) savedEmbOrbPos = { x: nx, y: ny };
        else savedFullPos = { x: nx, y: ny };
        embStrollSubX = nx;
        embStrollSubY = ny;
        applyPetBox();
      }
      if (embOrb) return;
      const nowMs = Date.now();
      if (Math.abs(dx) >= 5) {
        const dir = dx > 0 ? 1 : -1;
        if (nowMs - dragShakeAt > 1500) {
          dragShakeFlips = 0;
          dragShakeAt = nowMs;
        }
        if (dragShakeDir !== 0 && dir !== dragShakeDir) {
          dragShakeFlips += 1;
          if (dragShakeFlips >= 5 && !dragDizzySent) {
            dragDizzySent = true;
            sendToPet("__petOnShakeDizzy");
          }
        }
        dragShakeDir = dir;
      }
      if (nowMs - lastEdgeAt > 2200) {
        let edgeHit = "";
        if (ny <= minY + 4) edgeHit = "top";
        else if (nx <= minX + 6) edgeHit = "left";
        else if (nx >= maxX - 6) edgeHit = "right";
        if (edgeHit) {
          lastEdgeAt = nowMs;
          sendToPet("__petOnEdge", edgeHit);
        }
      }
      const scEl = findActiveComposer();
      if (scEl && !embOrb) {
        const sr = scEl.getBoundingClientRect();
        const pcx = nx + petW * 0.5;
        const pcy = ny + petH * 0.62;
        const inZone =
          ((ev.clientX >= sr.left - 36 && ev.clientX <= sr.right + 36 && ev.clientY >= sr.top - 115 && ev.clientY <= sr.bottom + 36) ||
            (pcx >= sr.left - 36 && pcx <= sr.right + 36 && pcy >= sr.top - 95 && pcy <= sr.bottom + 36));
        if (inZone) {
          embDragSnapPct = Math.max(6, Math.min(94, Math.round(((ev.clientX - sr.left) / Math.max(80, sr.width)) * 100)));
          if (!embDragNearComposer) {
            embDragNearComposer = true;
            sendToPet("__petSetSnapPreview", true);
          }
          renderComposerSnapPreview(true, embDragSnapPct);
        } else if (embDragNearComposer) {
          embDragNearComposer = false;
          renderComposerSnapPreview(false);
          sendToPet("__petSetSnapPreview", false);
        }
      }
    };
    const onShieldUp = () => endEmbDrag(true);
    dragShield.addEventListener("pointermove", onShieldMove);
    dragShield.addEventListener("pointerup", onShieldUp);
    dragShield.addEventListener("mouseup", onShieldUp);

    const onHostHoverMove = (ev) => {
      if (embDragging || (!embVisible && !embOrb)) return;
      if (petInteractive && (ev.buttons & 1) !== 0) return;
      if (embOrb || embWand) {
        const w = embOrb ? 76 : petW;
        const h = embOrb ? 76 : petH;
        const wx = ev.clientX - petX;
        const wy = ev.clientY - petY;
        const over = embOrb
          ? ((wx - 38) * (wx - 38) + (wy - 38) * (wy - 38)) <= (22 * 22)
          : (wx >= 0 && wx <= w && wy >= 0 && wy <= h);
        setPetInteractive(over);
        if (embWand && !embOrb) {
          const near = wx >= -160 && wx <= w + 160 && wy >= -90 && wy <= h + 90;
          sendToPet("__petWandMove", { x: wx, y: wy, inside: over, near });
        }
        return;
      }
      const rx = ev.clientX - (petX + floatOffX);
      const ry = ev.clientY - (petY - floatOffY);
      if (rx < 0 || rx > petW || ry < 0 || ry > petH) {
        setPetInteractive(false);
        if (embWasInside) {
          embWasInside = false;
          sendToPet("__petNativeLeave");
        }
        return;
      }
      const firstIn = !embWasInside;
      embWasInside = true;
      if (firstIn) {
        setPetInteractive(checkEmbSyncAlpha(rx, ry));
      }
      const nowHoverMs = performance.now();
      if (nowHoverMs - embLastProbeAt >= 18) {
        embLastProbeAt = nowHoverMs;
        sendToPet("__petNativeProbe", { x: rx, y: ry });
      }
    };
    window.addEventListener("mousemove", onHostHoverMove, { passive: true });

    const onHostResize = () => {
      const padX = Math.round(petW * 0.25);
      petX = Math.max(-padX, Math.min(window.innerWidth - petW + padX, petX));
      petY = Math.max(-16, Math.min(window.innerHeight - petH + 24, petY));
      savedFullPos = { x: petX, y: petY };
      applyPetBox();
    };
    window.addEventListener("resize", onHostResize);
    window.addEventListener("blur", onShieldUp);

    const onPetMessage = (ev) => {
      if (ev.origin !== PET_ORIGIN) return;
      const d = ev.data;
      if (!d || d.__ghPet !== true || !d.payload) return;
      const msg = d.payload;
      const type = String(msg.type || "");
      if (type === "dragStart") {
        stopEmbStroll();
        if (embCoastRaf) { cancelAnimationFrame(embCoastRaf); embCoastRaf = 0; }
        floatOffX = 0;
        floatOffY = 0;
        embDragging = true;
        embDragVelX = 0;
        embDragVelY = 0;
        dragTiltZeroSent = true;
        setPetInteractive(true);
        const curW = embOrb ? 76 : petW;
        const curH = embOrb ? 76 : petH;
        dragGrabX = Number.isFinite(Number(msg.grabX)) ? Number(msg.grabX) : curW / 2;
        const rawGrabY = Number.isFinite(Number(msg.grabY)) ? Number(msg.grabY) : curH / 2;
        dragGrabTopY = curH - rawGrabY;
        dragTargetX = petX;
        dragTargetY = petY;
        dragCurX = petX;
        dragCurY = petY;
        dragLastX = petX + dragGrabX;
        dragLastY = petY + dragGrabTopY;
        dragLastMoveMs = performance.now();
        embDragLastFrameMs = dragLastMoveMs;
        dragShakeDir = 0;
        dragShakeFlips = 0;
        dragShakeAt = Date.now();
        dragDizzySent = false;
        dragShield.style.display = "block";
        if (embDragRaf) cancelAnimationFrame(embDragRaf);
        embDragRaf = requestAnimationFrame(stepEmbDragFollow);
      } else if (type === "dragRelease") {
        endEmbDrag(true);
      } else if (type === "dragCancel") {
        endEmbDrag(false);
      } else if (type === "alphaMask") {
        decodeEmbAlphaHex(Number(msg.w) || 0, Number(msg.h) || 0, msg.hex);
      } else if (type === "probeHit") {
        if (embWasInside && !embDragging && !embWand && !embOrb) {
          setPetInteractive(Boolean(msg.hit));
        }
      } else if (type === "setWand") {
        embWand = Boolean(msg.active);
        if (embWand) setPetInteractive(true);
        else if (!embDragging && !embOrb) setPetInteractive(false);
      } else if (type === "strollState") {
        const vx = Number(msg.vx) || 0;
        const vy = Number(msg.vy) || 0;
        if (msg.active && !embOrb && !embDragging && (Math.abs(vx) > 0.1 || Math.abs(vy) > 0.1)) {
          embStrolling = true;
          embStrollVx = vx;
          embStrollVy = vy;
          embStrollLastMs = performance.now();
          if (!embStrollRaf) embStrollRaf = requestAnimationFrame(runEmbStroll);
        } else {
          stopEmbStroll();
        }
      } else if (type === "floatOffset") {
        if (embOrb || embDragging) return;
        floatOffX = Number(msg.x) || 0;
        floatOffY = Number(msg.y) || 0;
        applyPetBox();
      } else if (type === "setSize") {
        const nextSz = Math.max(180, Math.min(340, Math.round(Number(msg.size) || 240)));
        if (nextSz === petSizeH) return;
        const oldW = petW;
        const oldH = petH;
        petSizeH = nextSz;
        petW = calcEmbW(petSizeH);
        petH = Math.round(petSizeH + EXTRA_H);
        petX = Math.round(petX + (oldW - petW) / 2);
        petY = Math.round(petY + (oldH - petH));
        onHostResize();
      } else if (type === "panelToggle") {
        setEmbPanel(!embPanelOpen);
      } else if (type === "panel") {
        setEmbPanel(Boolean(msg.open));
      } else if (type === "dock") {
        stopEmbStroll();
        floatOffX = 0;
        floatOffY = 0;
        const bx = petX;
        const by = petY;
        petX = Math.max(12, window.innerWidth - petW - 14);
        petY = Math.max(12, window.innerHeight - petH - 28);
        savedFullPos = { x: petX, y: petY };
        savedEmbOrbPos = null;
        embStrollSubX = petX;
        embStrollSubY = petY;
        applyPetBox();
        const dist = Math.round(Math.hypot(petX - bx, petY - by));
        sendToPet("__petOnDock", dist);
      } else if (type === "focusAgy") {
        window.focus();
      } else if (type === "hide") {
        stopEmbStroll();
        setEmbPanel(false);
        embVisible = false;
        if (msg.orb) {
          if (!embOrb) {
            savedFullPos = { x: petX, y: petY };
            embOrb = true;
            if (savedEmbOrbPos) {
              petX = Math.max(-14, Math.min(window.innerWidth - 62, savedEmbOrbPos.x));
              petY = Math.max(-14, Math.min(window.innerHeight - 62, savedEmbOrbPos.y));
            } else {
              petX = Math.max(-8, savedFullPos.x + petW - 72);
              petY = Math.max(-8, savedFullPos.y + petH - 72);
            }
          }
        } else {
          embOrb = false;
        }
        applyPetBox();
      } else if (type === "show") {
        embVisible = true;
        if (embOrb) {
          embOrb = false;
          petX = savedFullPos.x;
          petY = savedFullPos.y;
        }
        applyPetBox();
        if (msg.entrance) {
          fetch(PET_ORIGIN + "/api/pet-entrance", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ reason: "summon" }),
          }).catch(() => {});
        }
      } else if (type === "close" || type === "quit") {
        stopEmbStroll();
        setEmbPanel(false);
        embVisible = false;
        embOrb = Boolean(msg.orb);
        applyPetBox();
        fetch(PET_ORIGIN + "/api/pet-visibility", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ visible: false }),
        }).catch(() => {});
      }
    };
    window.addEventListener("message", onPetMessage);
    applyPetBox();

    cleanupEmbeddedPet = () => {
      window.__ghSavedEmbPetState = { petX, petY, savedFullPos, savedEmbOrbPos, embOrb };
      stopEmbStroll();
      if (embDragRaf) { cancelAnimationFrame(embDragRaf); embDragRaf = 0; }
      if (embCoastRaf) { cancelAnimationFrame(embCoastRaf); embCoastRaf = 0; }
      window.removeEventListener("message", onPetMessage);
      window.removeEventListener("mousemove", onHostHoverMove);
      window.removeEventListener("resize", onHostResize);
      window.removeEventListener("blur", onShieldUp);
      dragShield.removeEventListener("pointermove", onShieldMove);
      dragShield.removeEventListener("pointerup", onShieldUp);
      dragShield.removeEventListener("mouseup", onShieldUp);
      petHost.remove();
      panelHost.remove();
      dragShield.remove();
    };
  }

  // Click anywhere inside Antigravity cleanly dismisses the pet quick panel ONLY when the panel is actually open
  const onAgyPointerDown = (ev) => {
    if (!agvPanelOpen) return;
    if (
      ev.target &&
      ev.target.closest &&
      (ev.target.closest("#" + SIDEBAR_CTRL_ID) ||
        ev.target.closest("#" + PET_HOST_ID) ||
        ev.target.closest("#" + PANEL_HOST_ID))
    ) {
      return;
    }
    agvPanelOpen = false;
    window.__ghAgvPanelOpen = false;
    if (typeof embeddedClosePanel === "function") embeddedClosePanel();
    fetch("http://127.0.0.1:${PORT}/api/panel-close", { method: "POST" }).catch(() => {});
  };
  document.addEventListener("pointerdown", onAgyPointerDown, true);

  const taskWatchInterval = setInterval(detectTaskState, 700);
  if (!window.__ghSplashActive) detectTaskState();

  // Pre-mount empty click-through Shadow DOM splash host alongside initial theme mount (batches into single startup style pass -> 0ms replay!)
  if (!document.getElementById("gh-splash-host")) {
    try {
      const sh = document.createElement("div");
      sh.id = "gh-splash-host";
      sh.style.cssText =
        "position:fixed;inset:0;z-index:2147483640;display:block;overflow:hidden;contain:strict;pointer-events:none;margin:0;padding:0;border:0;background:transparent;";
      sh.attachShadow({ mode: "open" });
      document.documentElement.appendChild(sh);
    } catch {}
  }

  window.__ghOnSplashEnd = () => {
    if (instanceDisposed) return;
    try {
      if (bgVideo && bgVideo.paused && BG_ENABLED && HAS_BG_VIDEO) {
        bgVideo.play().catch(() => {});
      }
      updateBgFraming();
      if (BG_ENABLED) ensureSidebarArtMounted();
      detectTaskState();
      triggerAutoQuotaBootCheck(900);
    } catch {}
  };

  // --- Tectonic Crystal Monolith Live-Coding Choreography Splash (plays once per fresh Antigravity launch; replayable anytime) ---
  try {
${getSplashScriptSource()}
  } catch {}
  try {
    if (willPlayBootSplash && typeof window.__ghPlaySplash === "function") {
      window.__ghSplashPlayed = true;
      const bootSess = BOOT_SESSION_ID;
      window.__ghPlaySplash({
        mode: splashMode === "fast" ? "fast" : "full",
        preset: "${safePreset}",
        language: ${JSON.stringify(currentPrefs.language || "zh-CN")},
        soundEnabled: ${currentPrefs.soundEnabled !== false ? "true" : "false"},
        version: "${VERSION}",
        port: ${PORT},
        waitForBoot: true,
        holdForCover: Boolean(window.__ghHoldSplash),
        onVisibleStart: () => {
          try {
            if (bootSess && window.sessionStorage) {
              window.sessionStorage.setItem("__ghSplashSession", bootSess);
            }
          } catch {}
          if (bootSess) {
            fetch("http://127.0.0.1:${PORT}/api/splash-started", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ sessionId: bootSess }),
            }).catch(() => {});
          }
        },
      });
    } else if (willPlayBootSplash) {
      window.__ghSplashActive = false;
      window.__ghOnSplashEnd();
    }
  } catch {
    window.__ghSplashActive = false;
    try { window.__ghOnSplashEnd(); } catch {}
  }

  window.__geminiHakimiLoopVersion = TARGET_VERSION;
  window.__geminiHakimiLoopCleanup = () => {
    instanceDisposed = true;
    window.__ghSplashActive = false;
    delete window.__ghOnSplashEnd;
    if (typeof window.__ghDisposeSplash === "function") {
      try { window.__ghDisposeSplash(); } catch {}
    } else if (typeof window.__ghStopSplash === "function") {
      try { window.__ghStopSplash(); } catch {}
    }
    if (typeof cleanupEmbeddedPet === "function") cleanupEmbeddedPet();
    if (frameTimer) clearTimeout(frameTimer);
    if (frameRaf) cancelAnimationFrame(frameRaf);
    if (sashDragRaf) cancelAnimationFrame(sashDragRaf);
    delete document.documentElement.dataset.ghDragging;
    document.removeEventListener("pointerdown", onSashPointerDown, true);
    window.removeEventListener("pointerup", onSashPointerUp, true);
    window.removeEventListener("pointercancel", onSashPointerUp, true);
    window.removeEventListener("blur", onSashPointerUp);
    if (fxVeilTimer) clearTimeout(fxVeilTimer);
    if (specRaf) cancelAnimationFrame(specRaf);
    if (artRaf) cancelAnimationFrame(artRaf);
    clearSpecEl();
    clearInterval(frameInterval);
    clearInterval(taskWatchInterval);
    clearInterval(agyWinBoundsInterval);
    window.removeEventListener("resize", onAgyWinBoundsResize);
    window.removeEventListener("focus", onAgyWinBoundsResize);
    document.removeEventListener("contextmenu", onConversationOutputContextMenu, true);
    document.removeEventListener("pointerdown", onFileCtxDismiss, true);
    document.removeEventListener("keydown", onFileCtxDismiss, true);
    window.removeEventListener("scroll", closeFileCtxMenu, true);
    window.removeEventListener("blur", closeFileCtxMenu);
    closeFileCtxMenu();
    hideHoverTip();
    document.removeEventListener("pointerover", onGhTipPointerOver, true);
    document.removeEventListener("pointerout", onGhTipPointerOut, true);
    window.removeEventListener("scroll", hideHoverTip, true);
    window.removeEventListener("blur", hideHoverTip);
    document.getElementById(HOVER_TIP_ID)?.remove();
    cleanupCodexEffortSlider();
    document.removeEventListener("pointerdown", onAgyPointerDown, true);
    document.removeEventListener("pointerdown", onCancelBtnInteract, true);
    document.removeEventListener("keydown", onCancelKeyInteract, true);
    document.removeEventListener("click", onModelEffortInteract, true);
    document.removeEventListener("keydown", onModelEffortInteract, true);
    if (effortCheckTimer1) clearTimeout(effortCheckTimer1);
    if (effortCheckTimer2) clearTimeout(effortCheckTimer2);
    document.removeEventListener("pointermove", onSpecMove);
    document.removeEventListener("pointerleave", onSpecLeave);
    document.removeEventListener("keydown", onKonamiKey, true);
    document.removeEventListener("compositionstart", onComposerCameoInput, true);
    document.removeEventListener("compositionupdate", onComposerCameoInput, true);
    document.removeEventListener("compositionend", onComposerCameoInput, true);
    document.removeEventListener("beforeinput", onComposerCameoInput, true);
    document.removeEventListener("input", onComposerCameoInput, true);
    document.removeEventListener("paste", onComposerCameoInput, true);
    document.removeEventListener("focusin", onComposerCameoInput, true);
    document.removeEventListener("focusout", onComposerCameoInput, true);
    if (cameoSyncTimer) clearTimeout(cameoSyncTimer);
    if (cameoLateTimer) clearTimeout(cameoLateTimer);
    if (cameoObserver) cameoObserver.disconnect();
    document.removeEventListener("keydown", onSnowKeyDown, true);
    document.removeEventListener("input", onSnowInput, true);
    document.removeEventListener("compositionupdate", onSnowInput, true);
    if (window.__ghOrigCtx2DFill && typeof CanvasRenderingContext2D !== "undefined") {
      CanvasRenderingContext2D.prototype.fill = window.__ghOrigCtx2DFill;
    }
    if (window.__ghOrigCtx2DStroke && typeof CanvasRenderingContext2D !== "undefined") {
      CanvasRenderingContext2D.prototype.stroke = window.__ghOrigCtx2DStroke;
    }
    delete window.__ghSnowState;
    delete window.__ghSyncPetVisibility;
    delete window.__ghSyncPetDock;
    window.removeEventListener("pointermove", onArtPointerMove);
    window.removeEventListener("pointerleave", onArtPointerLeave);
    window.removeEventListener("pointerdown", onArtPointerDown, true);
    document.removeEventListener("visibilitychange", onArtVisibility);
    if (sidebarEsReconnectTimer) {
      clearTimeout(sidebarEsReconnectTimer);
      sidebarEsReconnectTimer = null;
    }
    if (sidebarEs) {
      try { sidebarEs.close(); } catch {}
      sidebarEs = null;
    }
    clearTimeout(tboTimer1);
    clearTimeout(tboTimer2);
    if (titleBarSyncTimer) clearTimeout(titleBarSyncTimer);
    rootThemeObserver.disconnect();
    try {
      if (colorSchemeMql && typeof colorSchemeMql.removeEventListener === "function") {
        colorSchemeMql.removeEventListener("change", onColorSchemeChange);
      }
    } catch {}
    mo.disconnect();
    if (ro) ro.disconnect();
    if (onBgVisibility) document.removeEventListener("visibilitychange", onBgVisibility);
    window.removeEventListener("resize", onWinResize);
    document.getElementById(SIDEBAR_ART_ID)?.remove();
    document.getElementById(SIDEBAR_CTRL_ID)?.remove();
    cleanupComposerPeek();
    document.getElementById(BG_LAYER_ID)?.remove();
    document.getElementById(SPARKLES_ID)?.remove();
    document.getElementById(FX_VEIL_ID)?.remove();
    document.getElementById(THEME_STYLE_ID)?.remove();
    document.getElementById(PEEK_STYLE_ID)?.remove();
    document.documentElement.style.removeProperty("--gh-bg-dim");
    document.documentElement.style.removeProperty("--gh-bg-blur");
    document.documentElement.style.removeProperty("--gh-bg-scale");
    document.documentElement.style.removeProperty("--gh-bg-w");
    document.documentElement.style.removeProperty("--gh-bg-pos");
    document.documentElement.style.removeProperty("--gh-bg-obj-pos");
    document.documentElement.style.removeProperty("--gh-bg-ear-safe");
    document.documentElement.style.removeProperty("--gh-bg-ear-mask");
    document.documentElement.style.removeProperty("--gh-hole-clip");
    delete document.documentElement.dataset.ghBrowserHole;
    delete document.documentElement.dataset.ghBg;
    delete document.documentElement.dataset.ghNativeTheme;
    delete document.documentElement.dataset.ghPreset;
    delete document.documentElement.dataset.ghTexture;
    delete document.documentElement.dataset.ghSpecular;
    delete document.documentElement.dataset.ghPetShadow;
    if (autoQuotaBootTimer) clearTimeout(autoQuotaBootTimer);
    if (weeklySyncTimer) clearTimeout(weeklySyncTimer);
    clearInterval(periodicWeeklyInterval);
    delete window.__ghRefreshQuotaSilent;
    delete window.__ghScanQuotaNow;
    delete window.__ghReportComposerRectNow;
    delete window.__ghSyncPetDock;
    delete window.__geminiHakimiLoopVersion;
  };

  return "mounted:" + TARGET_VERSION;
})();`;
}

let lastProcScanAt = 0;
const watchedPortDirs = new Set();

function registerDynamicDevToolsPortDir(userDataDir) {
  const dir = String(userDataDir || "").trim().replace(/^["']|["']$/g, "");
  if (!dir) return;
  const portFile = path.join(dir, "DevToolsActivePort");
  if (!DEVTOOLS_ACTIVE_PORT_FILES.includes(portFile)) {
    DEVTOOLS_ACTIVE_PORT_FILES.unshift(portFile);
  }
  watchDevToolsPortDir(dir);
}

function watchDevToolsPortDir(dir) {
  if (!dir || watchedPortDirs.has(dir)) return;
  try {
    if (!fs.existsSync(dir)) return;
    watchedPortDirs.add(dir);
    const w = fs.watch(dir, { persistent: false }, (_eventType, filename) => {
      if (!filename || String(filename).includes("DevToolsActivePort")) {
        scheduleNextTick(15);
      }
    });
    w.on("error", () => {});
  } catch {}
}

function extractUserDataDirFromCmd(cmd) {
  const s = String(cmd || "");
  const mEq = s.match(/--user-data-dir=(?:"([^"]+)"|'([^']+)'|(\S+))/i);
  if (mEq) return (mEq[1] || mEq[2] || mEq[3] || "").trim();
  const mSp = s.match(/--user-data-dir\s+(?:"([^"]+)"|'([^']+)'|(\S+))/i);
  if (mSp) return (mSp[1] || mSp[2] || mSp[3] || "").trim();
  return "";
}

async function getCandidatePorts() {
  const ports = new Set();

  for (const portFile of DEVTOOLS_ACTIVE_PORT_FILES) {
    try {
      if (fs.existsSync(portFile)) {
        const lines = fs.readFileSync(portFile, "utf8").trim().split(/\r?\n/);
        const p = Number(lines[0]);
        if (Number.isInteger(p) && p > 0) ports.add(p);
      }
    } catch {}
  }

  // Only spawn ps/lsof/powershell fallback when DevToolsActivePort wasn't found or CDP is currently disconnected
  const now = Date.now();
  const procScanThrottleMs = !cdpConnected ? 2500 : 6000;
  if ((ports.size === 0 || !cdpConnected) && now - lastProcScanAt > procScanThrottleMs) {
    lastProcScanAt = now;
    if (IS_MAC) {
      const pids = [];
      try {
        const { stdout } = await execFileAsync("/bin/ps", ["-awwx", "-o", "pid=,command="], {
          timeout: 3000,
          maxBuffer: 4 * 1024 * 1024,
          env: { ...process.env, LC_ALL: "en_US.UTF-8", LANG: "en_US.UTF-8" },
        });
        for (const line of stdout.split("\n")) {
          if (!line.includes(".app/Contents/MacOS/Antigravity") && !line.includes("/Antigravity.app/") && !line.includes("/哈基米.app/")) continue;
          const mPid = line.trim().match(/^(\d+)\s+(.*)$/);
          if (!mPid) continue;
          const pid = mPid[1];
          const cmd = mPid[2];
          const customDir = extractUserDataDirFromCmd(cmd);
          if (customDir) registerDynamicDevToolsPortDir(customDir);
          const mPort = cmd.match(/--remote-debugging-port=(\d+)/);
          if (mPort) {
            const p = Number(mPort[1]);
            if (p > 0) ports.add(p);
            if (/\/[^/\s]+\.app\/Contents\/MacOS\/Antigravity(?:\s|$)/.test(cmd)) {
              pids.push(pid);
            }
          }
        }
      } catch {}

      for (const pid of pids) {
        try {
          const { stdout } = await execFileAsync("/usr/sbin/lsof", ["-nP", "-a", "-p", pid, "-iTCP", "-sTCP:LISTEN"], {
            timeout: 2500,
          });
          for (const line of stdout.split("\n")) {
            const m = line.match(/(?:127\.0\.0\.1|\[::1\]|localhost):(\d+)\s+\(LISTEN\)/i);
            if (m) ports.add(Number(m[1]));
          }
        } catch {}
      }
    } else if (IS_WIN) {
      const pids = new Set();
      try {
        const { stdout } = await execFileAsync(
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "Get-CimInstance Win32_Process -Filter \"Name='Antigravity.exe'\" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress",
          ],
          { windowsHide: true, timeout: 4000 }
        );
        const raw = stdout.trim();
        if (raw) {
          const parsed = JSON.parse(raw);
          const arr = Array.isArray(parsed) ? parsed : [parsed];
          for (const item of arr) {
            const cmd = String(item?.CommandLine || "");
            const customDir = extractUserDataDirFromCmd(cmd);
            if (customDir) registerDynamicDevToolsPortDir(customDir);
            const mPort = cmd.match(/--remote-debugging-port=(\d+)/);
            if (mPort) {
              const p = Number(mPort[1]);
              if (p > 0) ports.add(p);
              if (item?.ProcessId) pids.add(String(item.ProcessId));
            }
          }
        }
      } catch {}

      if (pids.size > 0) {
        try {
          const { stdout } = await execFileAsync("netstat.exe", ["-ano", "-p", "tcp"], {
            windowsHide: true,
            timeout: 3000,
          });
          for (const line of stdout.split(/\r?\n/)) {
            // Locale-independent match: remote endpoint 0.0.0.0:0 or [::]:0 identifies LISTENING sockets on any OS language
            const m = line.match(/(?:127\.0\.0\.1|\[::1\]):(\d+)\s+(?:0\.0\.0\.0:0|\[::\]:0)\s+\S+\s+(\d+)/i);
            if (m && pids.has(m[2])) {
              ports.add(Number(m[1]));
            }
          }
        } catch {}
      }
    } else {
      try {
        const { stdout } = await execFileAsync("ps", ["-axww", "-o", "pid=,args="], {
          timeout: 3000,
          maxBuffer: 4 * 1024 * 1024,
        });
        for (const line of stdout.split("\n")) {
          if (!/antigravity/i.test(line)) continue;
          const customDir = extractUserDataDirFromCmd(line);
          if (customDir) registerDynamicDevToolsPortDir(customDir);
          const mPort = line.match(/--remote-debugging-port=(\d+)/);
          if (mPort) {
            const p = Number(mPort[1]);
            if (p > 0) ports.add(p);
          }
        }
      } catch {}
    }
  }

  return [...ports];
}

async function listTargets(port) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: controller.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function isCandidateWorkbenchTarget(t) {
  if (!t || t.type !== "page" || !t.webSocketDebuggerUrl) return false;
  const title = typeof t.title === "string" ? t.title : "";
  const urlStr = typeof t.url === "string" ? t.url : "";
  if (!urlStr) return false;
  if (title.startsWith("DevTools")) return false;
  if (/^(?:devtools|chrome-extension|chrome|edge|about|data|blob|view-source):/i.test(urlStr)) return false;
  if (urlStr.startsWith(`http://127.0.0.1:${PORT}`) || urlStr.startsWith(`http://localhost:${PORT}`)) return false;
  if (/^(?:vscode-file|file|app):/i.test(urlStr)) return true;
  try {
    const u = new URL(urlStr);
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    // Never match external websites (e.g. browser subagent visiting GitHub/Google pages titled "Antigravity")
    if (u.hostname !== "127.0.0.1" && u.hostname !== "localhost") return false;
    return true;
  } catch {
    return false;
  }
}

function findAppTargets(targets) {
  if (!Array.isArray(targets)) return [];
  const pages = targets.filter(isCandidateWorkbenchTarget);
  const agyTitled = pages.filter((t) => typeof t.title === "string" && t.title.includes("Antigravity"));
  const directLocal = pages.filter(
    (t) =>
      typeof t.url === "string" &&
      /^https?:\/\/(?:127\.0\.0\.1|localhost):/i.test(t.url) &&
      !agyTitled.includes(t)
  );
  const otherLocal = pages.filter((t) => !agyTitled.includes(t) && !directLocal.includes(t));
  return [...agyTitled, ...directLocal, ...otherLocal];
}

function findMainTarget(targets) {
  return findAppTargets(targets)[0] || null;
}

function cdpSend(wsUrl, requests) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 1;
    let settled = false;
    const pending = new Map();
    const finishReject = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      reject(err);
    };
    const timer = setTimeout(() => {
      finishReject(new Error("CDP timeout"));
    }, 4000);

    ws.addEventListener("open", () => {
      try {
        for (const req of requests) {
          const id = nextId++;
          pending.set(id, req.method);
          ws.send(JSON.stringify({ id, method: req.method, params: req.params || {} }));
        }
      } catch (err) {
        finishReject(err);
      }
    });

    const results = [];
    ws.addEventListener("message", (ev) => {
      if (settled) return;
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.id && pending.has(msg.id)) {
          pending.delete(msg.id);
          results.push(msg);
          if (pending.size === 0) {
            settled = true;
            clearTimeout(timer);
            try { ws.close(); } catch {}
            resolve(results);
          }
        }
      } catch {}
    });

    ws.addEventListener("error", (err) => {
      finishReject(err);
    });

    ws.addEventListener("close", () => {
      if (!settled) {
        finishReject(new Error("CDP socket closed before response"));
      }
    });
  });
}

const registeredVersions = new Map();
const verifiedTargetMap = new Map(); // wsUrl -> { verifiedAt }
const rejectedTargetMap = new Map(); // wsUrl -> rejectedAt
const nonAgyFirstSeenMap = new Map(); // wsUrl -> firstSeenAt
const browserSessionCache = new Map(); // port -> { id, fetchedAt }
const completedSplashSessions = new Set(); // browserSessionIds where boot splash visibly started
const splashHoldTargets = new Map(); // wsUrl -> { startedAt, port, browserSessionId }
let primaryEmbeddedWsUrl = "";

function markBrowserSessionSplashStarted(sessionId) {
  if (!sessionId) return;
  completedSplashSessions.add(sessionId);
  if (completedSplashSessions.size > 24) {
    const oldest = completedSplashSessions.values().next().value;
    completedSplashSessions.delete(oldest);
  }
}

async function fetchCdpBrowserSession(port) {
  const cached = browserSessionCache.get(port);
  const now = Date.now();
  if (cached && now - cached.fetchedAt < 30000) return cached.id;
  let sessionId = "";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 900);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: controller.signal });
    if (res.ok) {
      const info = await res.json();
      const ws = String(info?.webSocketDebuggerUrl || "");
      const m = ws.match(/\/devtools\/browser\/([^/?#]+)/i);
      if (m && m[1]) sessionId = `cdp:${m[1]}`;
    }
  } catch {
  } finally {
    clearTimeout(timer);
  }
  if (!sessionId) {
    for (const portFile of DEVTOOLS_ACTIVE_PORT_FILES) {
      try {
        if (!fs.existsSync(portFile)) continue;
        const lines = fs.readFileSync(portFile, "utf8").trim().split(/\r?\n/);
        if (Number(lines[0]) === Number(port) && lines[1]) {
          sessionId = `file:${lines[1].trim()}`;
          break;
        }
      } catch {}
    }
  }
  if (!sessionId) sessionId = `port:${port}`;
  browserSessionCache.set(port, { id: sessionId, fetchedAt: now });
  return sessionId;
}

async function isAgyLoadingCoverVisible(targets) {
  if (!Array.isArray(targets)) return false;
  const covers = targets.filter(
    (t) =>
      t &&
      t.type === "page" &&
      typeof t.url === "string" &&
      /agy-loading/i.test(t.url) &&
      typeof t.webSocketDebuggerUrl === "string"
  );
  if (covers.length === 0) return false;
  for (const cov of covers) {
    try {
      const resp = await cdpSend(cov.webSocketDebuggerUrl, [
        {
          method: "Runtime.evaluate",
          params: {
            expression: "Boolean(!document.hidden && document.visibilityState === 'visible' && window.innerWidth > 0 && window.innerHeight > 0)",
            returnByValue: true,
          },
        },
      ]);
      if (resp?.[0]?.result?.result?.value === true) return true;
    } catch {}
  }
  return false;
}

const WORKBENCH_PROBE_EXPR = `(() => ({
  ver: typeof window.__geminiHakimiLoopVersion === "string" ? window.__geminiHakimiLoopVersion : "",
  ready: Boolean(document.body && document.head),
  readyState: String(document.readyState || ""),
  perfMs: typeof performance !== "undefined" ? Math.round(performance.now()) : 0,
  hasStyle: Boolean(document.getElementById("gemini-hakimi-theme-style")),
  hasBg: Boolean(document.getElementById("gemini-hakimi-bg-layer")),
  hasVideo: Boolean(document.getElementById("gemini-hakimi-bg-video")),
  isAgy: Boolean(
    window.electronNative ||
    window.__geminiHakimiLoopVersion ||
    document.querySelector('.agy-shell, .agy-inset-shell, .monaco-workbench, [data-agy-theme], [role="navigation"].bg-sidebar, [role="navigation"][aria-label="Sidebar"], [role="navigation"][aria-label="侧边栏"], [role="navigation"][aria-label="側邊欄"], .surface-composer')
  )
}))()`;

// Single-WebSocket Probe + Immediate Mount (eliminates double TCP/WS handshake latency during startup!)
function cdpProbeAndMount(wsUrl, decidePlan) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let settled = false;
    let probeInfo = null;
    const finishReject = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      reject(err);
    };
    const finishResolve = (payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      resolve(payload);
    };
    const timer = setTimeout(() => {
      finishReject(new Error("CDP probe+mount timeout"));
    }, 4500);

    ws.addEventListener("open", () => {
      try {
        ws.send(
          JSON.stringify({
            id: 1,
            method: "Runtime.evaluate",
            params: { expression: WORKBENCH_PROBE_EXPR, returnByValue: true },
          })
        );
      } catch (err) {
        finishReject(err);
      }
    });

    ws.addEventListener("message", (ev) => {
      if (settled) return;
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.id === 1) {
          probeInfo = msg?.result?.result?.value || null;
          const plan = decidePlan(probeInfo);
          if (!plan || !plan.mount || !plan.script) {
            finishResolve({ info: probeInfo, mounted: false, val: null, plan });
            return;
          }
          ws.send(
            JSON.stringify({
              id: 2,
              method: "Runtime.evaluate",
              params: { expression: plan.script, returnByValue: true },
            })
          );
        } else if (msg.id === 2) {
          const val = msg?.result?.result?.value;
          finishResolve({ info: probeInfo, mounted: true, val });
        }
      } catch (err) {
        finishReject(err);
      }
    });

    ws.addEventListener("error", (err) => finishReject(err));
    ws.addEventListener("close", () => {
      if (!settled) finishReject(new Error("CDP socket closed before response"));
    });
  });
}

const cachedScriptsByMode = { embKey: "", embCode: "", natKey: "", natCode: "" };
function getCachedInjectionScript(assetVersion, hasBgVideo, allowEmb) {
  let splashMtime = 0;
  try {
    splashMtime = Math.round(fs.statSync(SPLASH_SCRIPT_PATH).mtimeMs);
  } catch {}
  const sig = [
    VERSION,
    assetVersion,
    hasBgVideo ? 1 : 0,
    currentPrefs.bgDim,
    currentPrefs.bgEnabled ? 1 : 0,
    currentPrefs.bgBlur,
    currentPrefs.themePreset,
    currentPrefs.textureEnabled ? 1 : 0,
    currentPrefs.specularGlow ? 1 : 0,
    currentPrefs.customWallpaper ? 1 : 0,
    currentPrefs.splashMode || "full",
    currentPrefs.codexEffortSlider !== false ? 1 : 0,
    currentPrefs.soundEnabled !== false ? 1 : 0,
    currentPrefs.language || "zh-CN",
    currentPrefs.petDockMode || "desktop",
    currentPrefs.petPerchPct || 16,
    currentPrefs.sizePx || 240,
    currentPrefs.petVisible !== false ? 1 : 0,
    splashMtime,
    allowEmb ? 1 : 0,
  ].join("|");
  if (allowEmb) {
    if (cachedScriptsByMode.embKey !== sig || !cachedScriptsByMode.embCode) {
      cachedScriptsByMode.embCode = buildInjectionScript(
        assetVersion,
        hasBgVideo,
        currentPrefs.bgDim,
        currentPrefs.bgEnabled,
        currentPrefs.bgBlur,
        currentPrefs.themePreset,
        currentPrefs.textureEnabled,
        currentPrefs.specularGlow,
        true
      );
      cachedScriptsByMode.embKey = sig;
    }
    return cachedScriptsByMode.embCode;
  }
  if (cachedScriptsByMode.natKey !== sig || !cachedScriptsByMode.natCode) {
    cachedScriptsByMode.natCode = buildInjectionScript(
      assetVersion,
      hasBgVideo,
      currentPrefs.bgDim,
      currentPrefs.bgEnabled,
      currentPrefs.bgBlur,
      currentPrefs.themePreset,
      currentPrefs.textureEnabled,
      currentPrefs.specularGlow,
      false
    );
    cachedScriptsByMode.natKey = sig;
  }
  return cachedScriptsByMode.natCode;
}

function prewarmInjectionCache() {
  try {
    const assetVersion = getAssetVersion();
    const hasBgVideo = currentPrefs.bgMode === "video" && fs.existsSync(BG_VIDEO_PATH);
    getCachedInjectionScript(assetVersion, hasBgVideo, USE_EMBEDDED_PET);
  } catch {}
}

let tickInFlight = false;
let nextTickTimer = null;
let pendingFastNudge = false;

function scheduleNextTick(delayMs) {
  const ms = Math.max(5, Math.round(Number(delayMs) || 350));
  if (tickInFlight) {
    if (ms <= 200) pendingFastNudge = true;
    return;
  }
  if (nextTickTimer) clearTimeout(nextTickTimer);
  nextTickTimer = setTimeout(() => {
    nextTickTimer = null;
    tick().catch(() => {});
  }, ms);
}

function setupDevToolsPortWatchers() {
  for (const portFile of DEVTOOLS_ACTIVE_PORT_FILES) {
    watchDevToolsPortDir(path.dirname(portFile));
  }
}

async function tick() {
  if (tickInFlight || uninstallingPauseTick) return;
  tickInFlight = true;
  pendingFastNudge = false;
  let sawBootingTarget = false;
  try {
    const ports = await getCandidatePorts();
    const assetVersion = getAssetVersion();
    const hasBgVideo = currentPrefs.bgMode === "video" && fs.existsSync(BG_VIDEO_PATH);
    const getScriptFor = (allowEmb) => getCachedInjectionScript(assetVersion, hasBgVideo, allowEmb);

    const now = Date.now();
    for (const port of ports) {
      const targets = await listTargets(port);
      if (Array.isArray(targets)) {
        // CDP server is alive on this port! If workbench page isn't ready yet, retry fast (120ms)!
        if (!cdpConnected) sawBootingTarget = true;
      }
      const appTargets = findAppTargets(targets);
      if (appTargets.length === 0) continue;

      const liveWsSet = new Set(appTargets.map((t) => t.webSocketDebuggerUrl));
      for (const k of registeredVersions.keys()) {
        if (!liveWsSet.has(k)) registeredVersions.delete(k);
      }
      for (const k of verifiedTargetMap.keys()) {
        if (!liveWsSet.has(k)) verifiedTargetMap.delete(k);
      }
      for (const [k, rejAt] of rejectedTargetMap.entries()) {
        if (!liveWsSet.has(k) || now - rejAt > 15000) rejectedTargetMap.delete(k);
      }
      for (const k of nonAgyFirstSeenMap.keys()) {
        if (!liveWsSet.has(k)) nonAgyFirstSeenMap.delete(k);
      }
      for (const k of splashHoldTargets.keys()) {
        if (!liveWsSet.has(k)) splashHoldTargets.delete(k);
      }

      const browserSessionId = await fetchCdpBrowserSession(port);
      const sessionSplashDone = completedSplashSessions.has(browserSessionId);

      // Only probe Antigravity's native agy-loading cover when a splash is held or this session hasn't splashed yet
      let coverVisible = false;
      let coverChecked = false;
      const ensureCoverChecked = async () => {
        if (coverChecked) return coverVisible;
        coverChecked = true;
        coverVisible = await isAgyLoadingCoverVisible(targets);
        return coverVisible;
      };

      if (splashHoldTargets.size > 0) {
        const stillCovered = await ensureCoverChecked();
        for (const [heldWs, entry] of [...splashHoldTargets.entries()]) {
          if (!stillCovered || now - entry.startedAt >= 8500) {
            splashHoldTargets.delete(heldWs);
            cdpSend(heldWs, [
              {
                method: "Runtime.evaluate",
                params: {
                  expression: "window.__ghHoldSplash = false; typeof window.__ghReleaseSplash === 'function' && window.__ghReleaseSplash();",
                },
              },
            ]).catch(() => {});
          }
        }
      }

      if (USE_EMBEDDED_PET && (!primaryEmbeddedWsUrl || !liveWsSet.has(primaryEmbeddedWsUrl) || rejectedTargetMap.has(primaryEmbeddedWsUrl))) {
        const firstVerified = appTargets.find((t) => verifiedTargetMap.has(t.webSocketDebuggerUrl));
        primaryEmbeddedWsUrl = (firstVerified || appTargets[0])?.webSocketDebuggerUrl || "";
      }

      let anySuccess = false;
      for (let idx = 0; idx < appTargets.length; idx++) {
        const wsUrl = appTargets[idx].webSocketDebuggerUrl;
        if (rejectedTargetMap.has(wsUrl)) continue;

        try {
          let chosenTargetKey = "";
          let willHoldSplashForTarget = false;
          // If this session has not played its boot splash yet and this target isn't verified-mounted,
          // check whether Antigravity's agy-loading overlay is currently covering the workbench!
          const preloadCover = !sessionSplashDone && !registeredVersions.has(wsUrl)
            ? await ensureCoverChecked()
            : coverVisible;

          const outcome = await cdpProbeAndMount(wsUrl, (info) => {
            if (!info || typeof info !== "object") {
              sawBootingTarget = true;
              return { mount: false };
            }
            if (!info.isAgy) {
              if (info.ready && info.readyState === "complete") {
                const firstSeen = nonAgyFirstSeenMap.get(wsUrl) || now;
                if (!nonAgyFirstSeenMap.has(wsUrl)) nonAgyFirstSeenMap.set(wsUrl, firstSeen);
                // Only reject genuine non-Antigravity localhost tabs after page finishes loading & settles,
                // never ban a booting Antigravity workbench during early hydration!
                if (info.perfMs >= 3000 || now - firstSeen >= 2500) {
                  rejectedTargetMap.set(wsUrl, now);
                  nonAgyFirstSeenMap.delete(wsUrl);
                  if (wsUrl === primaryEmbeddedWsUrl) primaryEmbeddedWsUrl = "";
                } else {
                  sawBootingTarget = true;
                }
              } else {
                sawBootingTarget = true;
              }
              return { mount: false };
            }
            nonAgyFirstSeenMap.delete(wsUrl);
            if (!info.ready) {
              sawBootingTarget = true;
              return { mount: false };
            }
            verifiedTargetMap.set(wsUrl, { verifiedAt: now });
            if (USE_EMBEDDED_PET && !primaryEmbeddedWsUrl) {
              primaryEmbeddedWsUrl = wsUrl;
            }
            const allowEmb = USE_EMBEDDED_PET && wsUrl === primaryEmbeddedWsUrl;
            chosenTargetKey = `${VERSION}:${assetVersion}:${allowEmb ? "emb" : "nat"}:${currentPrefs.bgEnabled ? "bg1" : "bg0"}:${currentPrefs.bgEnabled && hasBgVideo ? "v1" : "v0"}:${COMPANION_MTIME}`;
            const domIntact =
              (!currentPrefs.bgEnabled || (info.hasStyle && info.hasBg)) &&
              (!(currentPrefs.bgEnabled && hasBgVideo) || info.hasVideo);
            if (info.ver === chosenTargetKey && domIntact) {
              return { mount: false, alreadyMounted: true };
            }
            willHoldSplashForTarget = Boolean(preloadCover && !sessionSplashDone);
            const bootHints =
              `window.__ghBootSessionId=${JSON.stringify(browserSessionId)};` +
              `window.__ghHoldSplash=${willHoldSplashForTarget ? "true" : "false"};` +
              `window.__ghSessionSplashDone=${sessionSplashDone ? "true" : "false"};`;
            return { mount: true, script: bootHints + getScriptFor(allowEmb) };
          });

          if (outcome?.plan?.alreadyMounted && chosenTargetKey) {
            registeredVersions.set(wsUrl, chosenTargetKey);
            anySuccess = true;
            continue;
          }
          if (outcome?.mounted && chosenTargetKey) {
            if (outcome.val === "not-ready") {
              sawBootingTarget = true;
              continue;
            }
            registeredVersions.set(wsUrl, chosenTargetKey);
            anySuccess = true;
            if (willHoldSplashForTarget) {
              splashHoldTargets.set(wsUrl, { startedAt: now, port, browserSessionId });
            }
            if (outcome.val && outcome.val !== "already-mounted") {
              console.log(`[loop-companion] Injected into Antigravity CDP (${port}, target #${idx}): ${outcome.val}`);
            }
          }
        } catch {
          registeredVersions.delete(wsUrl);
          verifiedTargetMap.delete(wsUrl);
          splashHoldTargets.delete(wsUrl);
        }
      }
      if (anySuccess) {
        setCdpConnected(true);
        // CDP is live & theme mounted -> previous relaunch succeeded! Clear cooldowns so immediate user restarts attach fast.
        relaunchInFlightUntil = 0;
        lastAutoAttachRelaunchAt = 0;
        autoAttachNoCdpPid = "";
        autoAttachNoCdpSince = 0;
        cdpFlagUnreachablePid = "";
        cdpFlagUnreachableSince = 0;
        autoAttachTimestamps.length = 0;
        autoAttachAttemptsByPid.clear();
        if (!cdpStableSince) cdpStableSince = now;
        autoExitSawAgyRunning = true;
        autoExitAgyGoneSince = 0;
        if (!latestComposerRect) {
          probeComposerRectViaCdp().catch(() => {});
        }
        return;
      }
    }
    setCdpConnected(false);
    splashHoldTargets.clear();
    browserSessionCache.clear();
    if (process.platform === "darwin" && currentPrefs.boundToAgy) {
      probeMacAgyWindowSubprocess().catch(() => {});
    }
    const sharedScan = await maybeAutoAttachVanillaAntigravity();
    await maybeAutoExitWithAntigravity(sharedScan);
  } finally {
    tickInFlight = false;
    if (!uninstallingPauseTick) {
      const nextDelay = pendingFastNudge
        ? 25
        : splashHoldTargets.size > 0
          ? 100
          : cdpConnected
            ? 3000
            : sawBootingTarget
              ? 120
              : 380;
      scheduleNextTick(nextDelay);
    }
  }
}

// --- Auto-Attach Watchdog: silently relaunch vanilla (no-CDP) Antigravity when prefs.autoAttachTheme is ON ---
let autoAttachNoCdpPid = "";
let autoAttachNoCdpSince = 0;
let cdpFlagUnreachablePid = "";
let cdpFlagUnreachableSince = 0;
let lastAutoAttachScanAt = 0;
let lastAutoAttachRelaunchAt = 0;
let cdpStableSince = 0;
const autoAttachAttemptsByPid = new Map(); // pid -> { count, lastAt }
const autoAttachTimestamps = [];
// Antigravity 2.41.1+ spawns Node sidecars using `Antigravity.exe --import=...sidecar_sdk/register_loader.js`
// (via agy-node.cmd with ELECTRON_RUN_AS_NODE=1). Never mistake these headless sidecars for the main GUI window.
const AGY_NODE_SIDECAR_RE =
  /(?:^|\s)(?:--import(?:=|\s)|--require(?:=|\s)|-r\s|--eval(?:=|\s)|-e\s|--print(?:=|\s)|-p\s|--inspect(?:-[a-z]+)?(?:=|\s)|--ms-enable-electron-run-as-node|--node-ipc|--crashpad-handler)|sidecar_sdk|register_loader\.(?:m?js|cjs)|agy-node\.(?:cmd|bat|exe|sh)/i;

async function detectVanillaAntigravityMainPid() {
  if (IS_MAC) {
    try {
      const { stdout } = await execFileAsync("/bin/ps", ["-awwx", "-o", "pid=,command="], {
        timeout: 3000,
        maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, LC_ALL: "en_US.UTF-8", LANG: "en_US.UTF-8" },
      });
      let vanillaPid = "";
      let cdpPid = "";
      for (const line of stdout.split("\n")) {
        const m = line.trim().match(/^(\d+)\s+(.*)$/);
        if (!m) continue;
        const pid = m[1];
        const cmd = m[2];
        if (/Antigravity.*(?:ShipIt|Squirrel)/i.test(cmd)) return { updating: true, pid: "" };
        if (!/\/[^/\s]+\.app\/Contents\/MacOS\/Antigravity(?:\s|$)/.test(cmd)) continue;
        if (/--type=|relaunch-antigravity|--crashpad/i.test(cmd) || AGY_NODE_SIDECAR_RE.test(cmd)) continue;
        if (/antigravity:\/\//i.test(cmd)) return { oauthInFlight: true, pid: "" };
        if (/--remote-debugging-port=/.test(cmd)) {
          if (!cdpPid) cdpPid = pid;
          continue;
        }
        if (!vanillaPid) vanillaPid = pid;
      }
      if (cdpPid) return { hasCdpFlag: true, pid: cdpPid };
      return { pid: vanillaPid };
    } catch {
      return null;
    }
  }
  if (IS_WIN) {
    try {
      const { stdout } = await execFileAsync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "$all = @(Get-CimInstance Win32_Process -Filter \"Name='Antigravity.exe' OR Name='Update.exe' OR Name='language_server.exe' OR Name='cmd.exe'\" -ErrorAction SilentlyContinue | Select-Object Name,ProcessId,ParentProcessId,CommandLine); " +
            "$sidecarParents = @{}; " +
            "foreach ($p in $all) { " +
            "  if ($p.Name -eq 'language_server.exe' -or ($p.Name -eq 'cmd.exe' -and [string]$p.CommandLine -match 'agy-node|sidecar_sdk')) { $sidecarParents[[string]$p.ProcessId] = $true } " +
            "}; " +
            "$res = @($all | Where-Object { $_.Name -eq 'Update.exe' -or ($_.Name -eq 'Antigravity.exe' -and -not $sidecarParents[[string]$_.ParentProcessId]) } | Select-Object Name,ProcessId,CommandLine); " +
            "if ($res.Count -gt 0) { $res | ConvertTo-Json -Compress }",
        ],
        { windowsHide: true, timeout: 4000 }
      );
      const raw = stdout.trim();
      if (!raw) return { pid: "" };
      const parsed = JSON.parse(raw);
      const arr = Array.isArray(parsed) ? parsed : [parsed];
      let vanillaPid = "";
      let cdpPid = "";
      for (const item of arr) {
        const name = String(item?.Name || "").toLowerCase();
        const cmd = String(item?.CommandLine || "");
        if (name === "update.exe") {
          if (/antigravity/i.test(cmd)) return { updating: true, pid: "" };
          continue;
        }
        if (/antigravity:\/\//i.test(cmd)) return { oauthInFlight: true, pid: "" };
        if (/--type=|relaunch-antigravity|--squirrel|--crashpad/i.test(cmd) || AGY_NODE_SIDECAR_RE.test(cmd)) continue;
        if (/--remote-debugging-port=/.test(cmd)) {
          if (!cdpPid && item?.ProcessId) cdpPid = String(item.ProcessId);
          continue;
        }
        if (!vanillaPid && item?.ProcessId) vanillaPid = String(item.ProcessId);
      }
      if (cdpPid) return { hasCdpFlag: true, pid: cdpPid };
      return { pid: vanillaPid };
    } catch {
      return null;
    }
  }
  try {
    const { stdout } = await execFileAsync("ps", ["-axww", "-o", "pid=,args="], {
      timeout: 3000,
      maxBuffer: 4 * 1024 * 1024,
    });
    let vanillaPid = "";
    let cdpPid = "";
    for (const line of stdout.split("\n")) {
      const m = line.trim().match(/^(\d+)\s+(.*)$/);
      if (!m) continue;
      const pid = m[1];
      const cmd = m[2];
      if (!/(?:^|\/)antigravity(?:\s|$)/i.test(cmd)) continue;
      if (/antigravity:\/\//i.test(cmd)) return { oauthInFlight: true, pid: "" };
      if (/--type=|relaunch-antigravity|loop-companion|--crashpad/i.test(cmd) || AGY_NODE_SIDECAR_RE.test(cmd)) continue;
      if (/--remote-debugging-port=/.test(cmd)) {
        if (!cdpPid) cdpPid = pid;
        continue;
      }
      if (!vanillaPid) vanillaPid = pid;
    }
    if (cdpPid) return { hasCdpFlag: true, pid: cdpPid };
    return { pid: vanillaPid };
  } catch {
    return null;
  }
}

function recordAutoAttachAttempt(pid, now) {
  const prev = autoAttachAttemptsByPid.get(pid);
  autoAttachAttemptsByPid.set(pid, { count: (prev?.count || 0) + 1, lastAt: now });
  if (autoAttachAttemptsByPid.size > 24) {
    const oldest = autoAttachAttemptsByPid.keys().next().value;
    autoAttachAttemptsByPid.delete(oldest);
  }
}

async function maybeAutoAttachVanillaAntigravity() {
  if (cdpConnected) {
    autoAttachNoCdpPid = "";
    autoAttachNoCdpSince = 0;
    cdpFlagUnreachablePid = "";
    cdpFlagUnreachableSince = 0;
    if (!cdpStableSince) cdpStableSince = Date.now();
    return undefined;
  }
  cdpStableSince = 0;
  if (!currentPrefs.autoAttachTheme) {
    autoAttachNoCdpPid = "";
    autoAttachNoCdpSince = 0;
    cdpFlagUnreachablePid = "";
    cdpFlagUnreachableSince = 0;
    return undefined;
  }
  if (uninstallingPauseTick || updateRuntime.installing || updateRuntime.restarting) return undefined;
  const now = Date.now();
  // Cooldown only applies when a prior auto-attach has NOT yet connected to CDP (cleared immediately on CDP connect!)
  if (now < relaunchInFlightUntil || (lastAutoAttachRelaunchAt > 0 && now - lastAutoAttachRelaunchAt < 12000)) {
    return undefined;
  }
  if (now - lastAutoAttachScanAt < 650) return undefined;
  lastAutoAttachScanAt = now;

  while (autoAttachTimestamps.length > 0 && now - autoAttachTimestamps[0] > 5 * 60 * 1000) {
    autoAttachTimestamps.shift();
  }
  // Rate-limit only unrecovered/failed relaunches to avoid restart loops
  if (autoAttachTimestamps.length >= 5) return undefined;

  const scan = await detectVanillaAntigravityMainPid();
  if (!scan || scan.updating || scan.oauthInFlight || !scan.pid) {
    autoAttachNoCdpPid = "";
    autoAttachNoCdpSince = 0;
    cdpFlagUnreachablePid = "";
    cdpFlagUnreachableSince = 0;
    return scan;
  }

  // Case 1: Antigravity main process has --remote-debugging-port= flag, yet CDP stays unreachable >= 12s -> recover once!
  if (scan.hasCdpFlag) {
    autoAttachNoCdpPid = "";
    autoAttachNoCdpSince = 0;
    if (cdpFlagUnreachablePid !== scan.pid) {
      cdpFlagUnreachablePid = scan.pid;
      cdpFlagUnreachableSince = now;
      return scan;
    }
    const prevRec = autoAttachAttemptsByPid.get(`broken:${scan.pid}`);
    if (prevRec && prevRec.count >= 1) return scan;
    if (now - cdpFlagUnreachableSince >= 12000) {
      recordAutoAttachAttempt(`broken:${scan.pid}`, now);
      lastAutoAttachRelaunchAt = now;
      autoAttachTimestamps.push(now);
      cdpFlagUnreachablePid = "";
      cdpFlagUnreachableSince = 0;
      triggerThemedRelaunch(`auto-attach-broken-cdp:pid=${scan.pid}`);
    }
    return scan;
  }

  // Case 2: Vanilla Antigravity (no CDP flag) -> confirm across consecutive scans (>= 1500ms) & relaunch cleanly
  cdpFlagUnreachablePid = "";
  cdpFlagUnreachableSince = 0;
  const prevAttempt = autoAttachAttemptsByPid.get(scan.pid);
  if (prevAttempt && (prevAttempt.count >= 2 || now - prevAttempt.lastAt < 14000)) {
    return scan;
  }

  if (autoAttachNoCdpPid !== scan.pid) {
    autoAttachNoCdpPid = scan.pid;
    autoAttachNoCdpSince = now;
    return scan;
  }

  if (now - autoAttachNoCdpSince >= 1500) {
    recordAutoAttachAttempt(scan.pid, now);
    lastAutoAttachRelaunchAt = now;
    autoAttachTimestamps.push(now);
    autoAttachNoCdpPid = "";
    autoAttachNoCdpSince = 0;
    triggerThemedRelaunch(`auto-attach:pid=${scan.pid}`);
  }
  return scan;
}

// --- Auto-Exit Watchdog: cleanly shut down pet & companion after Antigravity stays closed for 8s ---
const AUTO_EXIT_GRACE_MS = 8000;
let autoExitSawAgyRunning = false;
let autoExitAgyGoneSince = 0;
let lastAutoExitScanAt = 0;

async function maybeAutoExitWithAntigravity(preScan) {
  if (!currentPrefs.autoExitWithAgy || cdpConnected) {
    autoExitAgyGoneSince = 0;
    return;
  }
  if (uninstallingPauseTick || updateRuntime.installing || updateRuntime.restarting) {
    autoExitAgyGoneSince = 0;
    return;
  }
  const now = Date.now();
  if (now < relaunchInFlightUntil) {
    autoExitAgyGoneSince = 0;
    return;
  }
  let scan = preScan;
  if (scan === undefined) {
    if (now - lastAutoExitScanAt < 1200) return;
    lastAutoExitScanAt = now;
    scan = await detectVanillaAntigravityMainPid();
  }
  if (!scan) return; // Process query failed/timed out -> never false-exit
  if (scan.updating || scan.oauthInFlight || scan.hasCdpFlag || scan.pid) {
    autoExitSawAgyRunning = true;
    autoExitAgyGoneSince = 0;
    return;
  }
  if (!autoExitSawAgyRunning) return;
  if (!autoExitAgyGoneSince) {
    autoExitAgyGoneSince = now;
    return;
  }
  if (now - autoExitAgyGoneSince >= AUTO_EXIT_GRACE_MS) {
    shutdownCompanionAndPet(`antigravity-exited-${Math.round((now - autoExitAgyGoneSince) / 1000)}s`);
  }
}

// --- Fallback Live Task Watcher via Antigravity transcript.jsonl (strictly fallback when CDP is disconnected) ---
let lastWatchedFile = "";
let lastWatchedStepKey = "";
let transcriptWasActive = false;
let transcriptSeeded = false;

function readLastJsonLine(filePath) {
  try {
    const stat = fs.statSync(filePath);
    const size = stat.size;
    if (size === 0) return { stat, entry: null };
    let readLen = Math.min(size, 24576);
    const fd = fs.openSync(filePath, "r");
    try {
      while (true) {
        const buf = Buffer.alloc(readLen);
        fs.readSync(fd, buf, 0, readLen, size - readLen);
        const lines = buf.toString("utf8").split(/\r?\n/);
        let lastNonEmpty = "";
        for (let i = lines.length - 1; i >= 0; i--) {
          const line = lines[i].trim();
          if (line) {
            lastNonEmpty = line;
            break;
          }
        }
        if (!lastNonEmpty) return { stat, entry: null };
        try {
          return { stat, entry: JSON.parse(lastNonEmpty) };
        } catch {
          if (readLen >= size || readLen >= 262144) {
            return { stat, entry: null };
          }
          readLen = Math.min(size, readLen * 2, 262144);
        }
      }
    } finally {
      try { fs.closeSync(fd); } catch {}
    }
  } catch {
    return { stat: null, entry: null };
  }
}

function pollTranscriptTaskState() {
  // When CDP is connected to verified Antigravity workbench window(s), DOM watcher is authoritative
  if (cdpConnected && verifiedTargetMap.size > 0) return;
  if (Date.now() - lastDomWorkAt < 12000) return;
  if (!fs.existsSync(BRAIN_DIR)) return;

  let newestFile = "";
  let newestMtime = 0;
  try {
    const dirs = fs.readdirSync(BRAIN_DIR);
    for (const d of dirs) {
      const tp = path.join(BRAIN_DIR, d, ".system_generated/logs/transcript.jsonl");
      try {
        const st = fs.statSync(tp);
        if (st.mtimeMs > newestMtime) {
          newestMtime = st.mtimeMs;
          newestFile = tp;
        }
      } catch {}
    }
  } catch {
    return;
  }

  if (!newestFile) return;
  const { entry } = readLastJsonLine(newestFile);
  const stepKey = entry ? `${newestFile}:${entry.step_index ?? ""}:${entry.status ?? ""}:${entry.type ?? ""}` : "";

  if (!transcriptSeeded) {
    transcriptSeeded = true;
    lastWatchedFile = newestFile;
    lastWatchedStepKey = stepKey;
    return;
  }

  const ageMs = Date.now() - newestMtime;
  if (ageMs > 25000) {
    transcriptWasActive = false;
    setWorkState("idle", "transcript");
    return;
  }
  if (!entry) return;

  const isNewStep = stepKey !== lastWatchedStepKey;
  if (newestFile !== lastWatchedFile) {
    lastWatchedFile = newestFile;
  }

  const type = String(entry.type || "");
  const status = String(entry.status || "");
  const toolCalls = Array.isArray(entry.tool_calls) ? entry.tool_calls : [];

  if (type === "USER_INPUT") {
    if (ageMs < 15000) {
      transcriptWasActive = true;
      setWorkState("think", "transcript");
    }
  } else if (type === "PLANNER_RESPONSE") {
    const hasAsk = toolCalls.some((t) => String(t?.name || "").includes("ask_question"));
    if (status === "RUNNING") {
      transcriptWasActive = true;
      setWorkState(hasAsk ? "wait" : toolCalls.length > 0 ? "tool" : "think", "transcript");
    } else if (hasAsk && transcriptWasActive && ageMs < 25000) {
      setWorkState("wait", "transcript");
    } else if (toolCalls.length > 0 && (isNewStep || transcriptWasActive) && ageMs < 8000) {
      transcriptWasActive = true;
      setWorkState("tool", "transcript");
    } else if (status === "DONE") {
      if (isNewStep && transcriptWasActive && ageMs < 12000) {
        transcriptWasActive = false;
        setWorkState("success", "transcript");
      } else if (ageMs > 6000) {
        transcriptWasActive = false;
        setWorkState("idle", "transcript");
      }
    }
  } else if (type === "GENERIC") {
    if ((status === "ERROR" || status === "INVALID") && isNewStep && transcriptWasActive && ageMs < 12000) {
      transcriptWasActive = false;
      setWorkState("error", "transcript");
    } else if (status === "RUNNING") {
      transcriptWasActive = true;
      setWorkState("tool", "transcript");
    } else if (status === "DONE" && transcriptWasActive && ageMs < 8000) {
      setWorkState("think", "transcript");
    } else if (ageMs > 8000) {
      transcriptWasActive = false;
      setWorkState("idle", "transcript");
    }
  }

  lastWatchedStepKey = stepKey;
}

createHttpServer();
setupDevToolsPortWatchers();
setImmediate(prewarmInjectionCache);
// Always launch floating-pet-win.exe on Windows in native mode even when petVisible is false,
// so the System Tray icon & 1-click theme reload remain accessible if Antigravity self-updates without CDP.
if (!USE_EMBEDDED_PET && IS_WIN) {
  ensureFloatingPetRunning().catch(() => {});
}
tick().catch(() => {});
// Transcript polling & automatic GitHub update checks disabled in theme-only mode (keeps local customizations intact and reduces background I/O)
