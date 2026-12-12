"use strict";
/* API Quota Bars — Flexbar plugin com.jun.apiquota
   Draws MiniMax 5h remaining % + reset countdown (live, pulses red
   under 20%), Gemini prepaid+credits and DeepSeek balance (pushed JSON
   values, amber dot when >7 days stale), Nous 7d tokens (elgo+zero
   total pushed by collector, elgo-local fallback)
   on a wide default display key. MiniMax weekly row removed 12 Dec 2026
   (effectively unlimited for Jun). Gemini has no pollable balance API;
   its figures are manually verified values pushed in data.json.
   Pattern replicated from com.jun.sysmon bars2 (plugin.draw base64). */
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { execFile } = require("child_process");
const { createCanvas, GlobalFonts } = require("@napi-rs/canvas");

const CID = "com.jun.apiquota.bars";
const REFRESH_MS = 60000;
const log = (...a) => console.log("[apiquota]", ...a);
const warn = (...a) => console.warn("[apiquota]", ...a);

const args = {};
for (const a of process.argv.slice(2)) {
  const m = a.match(/^--([^=]+)=(.*)$/);
  if (m) args[m[1]] = m[2];
}
const UUID = args.uid || "com.jun.apiquota";
const PORT = parseInt(args.port, 10);
const DIR = args.dir || path.join(__dirname, "..");
if (!PORT) { console.error("apiquota: missing --port"); process.exit(1); }

let font = "sans-serif";
try {
  const fams = new Set(GlobalFonts.families.map((f) => f.family));
  font = ["SF Pro Text", "SF Pro Display", "Helvetica Neue", "Arial"].find((f) => fams.has(f)) || "sans-serif";
} catch (e) { warn("font lookup failed", e.message); }

/* ---------- data ---------- */
const state = {
  mm5h: null,      // remaining %
  mmResetAt: null, // epoch ms when the 5h window resets
  nous7d: null,    // tokens shown (pushed elgo+zero total, else elgo local)
  nousLocal: null, // tokens (input+output, elgo Hermes, 7d)
  nousPushed: null, // elgo+zero total pushed by collector in data.json
  nousPushedAt: null,
  deepseekUsd: null,
  deepseekAt: null,
  geminiPrepaidAud: null,  // manually verified, pushed in data.json
  geminiCreditsAud: null,  // eligible GCP credits, ditto
  geminiAt: null,          // date those figures were verified
  updatedAt: null,
  error: null,
};

function minimaxKey() {
  try {
    const env = fs.readFileSync(path.join(os.homedir(), ".hermes", ".env"), "utf8");
    const m = env.match(/^MINIMAX_API_KEY=(.+)$/m);
    return m ? m[1].trim().replace(/^["']|["']$/g, "") : null;
  } catch { return null; }
}

async function fetchMiniMax() {
  const key = minimaxKey();
  if (!key) throw new Error("no MINIMAX_API_KEY in ~/.hermes/.env");
  const res = await fetch("https://api.minimax.io/v1/coding_plan/remains", {
    headers: { Authorization: "Bearer " + key },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error("minimax http " + res.status);
  const j = await res.json();
  const gen = (j.model_remains || []).find((r) => r.model_name === "general") || (j.model_remains || [])[0];
  if (!gen) throw new Error("minimax: no model_remains");
  state.mm5h = gen.current_interval_remaining_percent;
  // Reset countdown: prefer absolute end_time (epoch ms), fall back to
  // remains_time (ms remaining) relative to now.
  if (typeof gen.end_time === "number" && gen.end_time > Date.now()) {
    state.mmResetAt = gen.end_time;
  } else if (typeof gen.remains_time === "number" && gen.remains_time > 0) {
    state.mmResetAt = Date.now() + gen.remains_time;
  } else {
    state.mmResetAt = null;
  }
}

function fetchNous() {
  return new Promise((resolve) => {
    const db = path.join(os.homedir(), ".hermes", "state.db");
    const sql = "select coalesce(sum(input_tokens+output_tokens),0) from session_model_usage " +
      "where billing_provider='nous' and last_seen > unixepoch()-7*86400;";
    execFile("/usr/bin/sqlite3", ["-readonly", db, sql], { timeout: 8000 }, (err, stdout) => {
      if (err) { warn("nous query failed", err.message); return resolve(); }
      const n = parseInt(String(stdout).trim(), 10);
      if (!Number.isNaN(n)) state.nousLocal = n;
      resolve();
    });
  });
}

function readPushed() {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(DIR, "data.json"), "utf8"));
    if (typeof j.deepseek_usd === "number") {
      state.deepseekUsd = j.deepseek_usd;
      state.deepseekAt = j.updated_at || null;
    }
    if (typeof j.gemini_prepaid_aud === "number") state.geminiPrepaidAud = j.gemini_prepaid_aud;
    if (typeof j.gemini_credits_aud === "number") state.geminiCreditsAud = j.gemini_credits_aud;
    if (j.gemini_as_of) state.geminiAt = j.gemini_as_of;
    if (typeof j.nous_7d_total === "number") {
      state.nousPushed = j.nous_7d_total;
      state.nousPushedAt = j.nous_updated_at || j.updated_at || null;
    }
  } catch { /* optional */ }
}

async function refreshData() {
  readPushed();
  const results = await Promise.allSettled([fetchMiniMax(), fetchNous()]);
  // Prefer the pushed elgo+zero Nous total while it is fresh (<48h,
  // collector runs daily); otherwise fall back to the elgo-local query.
  const pushedAge = state.nousPushedAt ? Date.now() - Date.parse(state.nousPushedAt) : Infinity;
  state.nous7d = (state.nousPushed != null && pushedAge < 48 * 3600e3)
    ? state.nousPushed : state.nousLocal;
  const failed = results.filter((r) => r.status === "rejected");
  state.error = failed.length ? String(failed[0].reason && failed[0].reason.message || failed[0].reason) : null;
  if (state.error) warn("refresh partial failure:", state.error);
  state.updatedAt = new Date();
  log("data mm5h=" + state.mm5h + " mmResetAt=" + state.mmResetAt +
      " nous7d=" + state.nous7d + " (pushed=" + state.nousPushed +
      " local=" + state.nousLocal + ")" +
      " deepseek=" + state.deepseekUsd +
      " gemini=A$" + state.geminiPrepaidAud + "+A$" + state.geminiCreditsAud +
      "cr asof " + state.geminiAt);
}

/* ---------- drawing ---------- */
function rr(ctx, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y); ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r); ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h); ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r); ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}
const clamp = (v) => Math.max(0, Math.min(100, v));
function quotaColor(remainingPct) {
  if (remainingPct == null) return "#6b7280";
  if (remainingPct < 20) return "#f87171";   // red
  if (remainingPct < 50) return "#fbbf24";   // amber
  return "#34d399";                          // green
}
function fmtTokens(n) {
  if (n == null) return "--";
  if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(1) + "k";
  return String(n);
}

function fmtCountdown(resetAt) {
  if (!resetAt) return "";
  const ms = resetAt - Date.now();
  if (ms <= 0) return "";
  const mins = Math.round(ms / 60000);
  return Math.floor(mins / 60) + ":" + String(mins % 60).padStart(2, "0");
}
function isStale(dateStr) {
  if (!dateStr) return false;
  const t = Date.parse(dateStr);
  return !Number.isNaN(t) && Date.now() - t > 7 * 86400e3;
}

let pulsePhase = 0; // advances on each redraw while MM quota is low
function render(width) {
  const W = Math.max(240, Math.round(width || 720));
  const H = 60;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");
  rr(ctx, 1, 1, W - 2, H - 2, 12);
  ctx.fillStyle = "#000000";
  ctx.fill();

  const geminiTotal = (state.geminiPrepaidAud || 0) + (state.geminiCreditsAud || 0);
  const rows = [
    { label: "MM 5h", pct: state.mm5h, pulse: state.mm5h != null && state.mm5h < 20,
      text: state.mm5h == null ? "--"
        : Math.round(state.mm5h) + "%" + (fmtCountdown(state.mmResetAt) ? " \u00b7 " + fmtCountdown(state.mmResetAt) : " left") },
    // Gemini: no pollable balance API. Prepaid + eligible GCP credits,
    // manually verified figures pushed in data.json; bar scaled to A$40.
    { label: "Gemini",
      pct: state.geminiPrepaidAud == null && state.geminiCreditsAud == null ? null : clamp(geminiTotal / 40 * 100),
      text: state.geminiPrepaidAud == null ? "--"
        : "A$" + state.geminiPrepaidAud.toFixed(2) + "+" + (state.geminiCreditsAud || 0).toFixed(2) + "cr",
      neutral: true, stale: isStale(state.geminiAt) },
    // Nous free tier has no published hard cap in our data; scale bar to 50M tok/7d for shape only.
    { label: "Nous 7d", pct: state.nous7d == null ? null : clamp(state.nous7d / 50e6 * 100),
      text: fmtTokens(state.nous7d) + " tok", neutral: true },
    { label: "DeepSeek", pct: state.deepseekUsd == null ? null : clamp(state.deepseekUsd / 20 * 100),
      text: state.deepseekUsd == null ? "--" : "$" + state.deepseekUsd.toFixed(2),
      neutral: true, stale: isStale(state.deepseekAt) },
  ];

  const labelW = 72, valueW = 118;
  const barX = 14 + labelW;
  const barW = Math.max(40, W - barX - valueW - 14);
  const rowH = 13, top = (H - rowH * rows.length) / 2;
  ctx.textBaseline = "middle";
  rows.forEach((row, i) => {
    const cy = top + rowH * i + rowH / 2;
    ctx.font = `600 11px "${font}"`;
    ctx.textAlign = "left";
    ctx.fillStyle = "#8b95a5";
    ctx.fillText(row.label, 14, cy);
    if (row.stale) { // amber dot: snapshot figure is >7 days old
      ctx.beginPath();
      ctx.arc(barX - 7, cy, 3, 0, Math.PI * 2);
      ctx.fillStyle = "#fbbf24";
      ctx.fill();
    }
    rr(ctx, barX, cy - 3.5, barW, 7, 3.5);
    ctx.fillStyle = "rgba(255,255,255,0.08)";
    ctx.fill();
    if (row.pct != null) {
      const fillW = Math.max(7, barW * clamp(row.pct) / 100);
      const color = row.neutral ? "#38bdf8" : quotaColor(row.pct);
      ctx.save();
      if (row.pulse) ctx.globalAlpha = 0.4 + 0.6 * Math.abs(Math.sin(pulsePhase));
      ctx.shadowColor = color;
      ctx.shadowBlur = 5;
      rr(ctx, barX, cy - 3.5, fillW, 7, 3.5);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.restore();
    }
    ctx.textAlign = "right";
    ctx.fillStyle = "#f3f4f6";
    ctx.fillText(row.text, W - 14, cy);
  });
  return canvas.toDataURL("image/png");
}

/* ---------- transport (replicated from SysMon SDK bundle) ---------- */
let ws = null;
const pending = new Map();
const handlers = {};
let reconnectTimer = null;

function send(type, payload) {
  const uuid = crypto.randomUUID();
  ws.send(JSON.stringify({ pluginID: UUID, type, payload, timestamp: Date.now(), uuid }));
  return uuid;
}
function call(type, payload, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    if (!ws || ws.readyState !== 1) return reject(new Error("ws not open"));
    const uuid = send(type, payload);
    const timer = timeoutMs > 0 ? setTimeout(() => {
      pending.delete(uuid);
      reject(new Error("timeout: " + type));
    }, timeoutMs) : null;
    pending.set(uuid, { resolve, reject, timer });
  });
}
function connect() {
  const url = `ws://localhost:${PORT}`;
  ws = new WebSocket(url);
  ws.addEventListener("open", () => {
    log("connected to", url, "sending init");
    send("startup", { pluginID: UUID });
  });
  ws.addEventListener("message", async (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (pending.has(msg.uuid)) {
      const p = pending.get(msg.uuid);
      pending.delete(msg.uuid);
      if (p.timer) clearTimeout(p.timer);
      return msg.status === "success" ? p.resolve(msg.payload) : p.reject(new Error(msg.error || "request failed"));
    }
    const h = handlers[msg.type];
    if (h) {
      try {
        const result = await h(msg.payload);
        ws.send(JSON.stringify({ pluginID: UUID, type: "response", payload: result, timestamp: Date.now(), uuid: msg.uuid, status: "success" }));
      } catch (e) { warn("handler error", msg.type, e.message); }
    }
  });
  const retry = () => {
    if (reconnectTimer) return;
    warn("connection closed, retrying in 5s");
    reconnectTimer = setTimeout(() => { reconnectTimer = null; connect(); }, 5000);
  };
  ws.addEventListener("close", retry);
  ws.addEventListener("error", (e) => warn("ws error", e.message || ""));
}

/* ---------- key lifecycle ---------- */
const active = new Map(); // serial -> {key, timer}
const lastKeyFile = path.join(__dirname, "last-key.json");

async function drawKey(serial, key) {
  pulsePhase += Math.PI / 2;
  const width = key.width || (key.style && key.style.width) || 720;
  const base64 = render(width);
  await call("draw", { serialNumber: serial, type: "base64", key, base64 });
}

function startKey(serial, key) {
  stopKey(serial);
  try { fs.writeFileSync(lastKeyFile, JSON.stringify({ serial, key })); } catch {}
  log("drawing", key.cid, "on", serial, "width", key.width || (key.style && key.style.width));
  const tick = async () => {
    await refreshData();
    try { await drawKey(serial, key); }
    catch (e) {
      warn("draw failed:", e.message);
      if (/not alive/i.test(e.message)) stopKey(serial);
    }
  };
  tick();
  // 1s redraw-only pulse while MiniMax quota is low (<20%); the 60s
  // tick above remains the only data refresh.
  const pulse = setInterval(async () => {
    if (state.mm5h == null || state.mm5h >= 20) return;
    try { await drawKey(serial, key); }
    catch (e) { if (/not alive/i.test(e.message)) stopKey(serial); }
  }, 1000);
  active.set(serial, { key, timer: setInterval(tick, REFRESH_MS), pulse });
}
function stopKey(serial) {
  const a = active.get(serial);
  if (a) { clearInterval(a.timer); clearInterval(a.pulse); active.delete(serial); log("stopped for", serial); }
}

handlers["plugin.alive"] = (payload) => {
  const keys = (payload && payload.keys) || [];
  log("alive", payload && payload.serialNumber, keys.map((k) => k.cid).join(",") || "(no keys)");
  for (const k of keys) if (k.cid === CID) startKey(payload.serialNumber, k);
};
handlers["device.status"] = (payload) => {
  for (const d of payload || []) {
    if (d.status === "disconnected") stopKey(d.serialNumber);
  }
};
handlers["plugin.data"] = (payload) => log("data", JSON.stringify(payload).slice(0, 400));

// Restore last key so bars reappear after FlexDesigner/plugin restart
// without waiting for an alive event (same trick as SysMon).
try {
  const saved = JSON.parse(fs.readFileSync(lastKeyFile, "utf8"));
  if (saved && saved.serial && saved.key && saved.key.cid === CID) {
    log("restored last key for", saved.serial);
    // Delay until ws is open; startKey's first draw retries next tick if it fails.
    setTimeout(() => { if (!active.has(saved.serial)) startKey(saved.serial, saved.key); }, 3000);
  }
} catch {}

connect();
log("plugin started, font", font);
