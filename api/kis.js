// 한국투자증권 모의투자 API로 주식 현재가를 받는다. 약관상 본인만 볼 수 있어서 비밀번호를 아는 기기에만 준다.
// Vercel 환경변수 세 개: KIS_APP_KEY, KIS_APP_SECRET (모의투자용 앱키), KIS_VIEW_CODE (8자 이상, 직접 정한 비밀번호)
// 주소를 모의투자 서버로 고정해 두어서 실전 앱키를 넣으면 작동하지 않는다. 시세 조회만 하고 주문·계좌 기능은 없다.
// 요청: POST {k: 비밀번호의 해시, s: "005930" 또는 "AAPL", x: 거래소 짐작(NAS·NYS·AMS), m: 1 이면 오늘 최근 1분봉}
import { createHash, timingSafeEqual } from "node:crypto";
import { cors } from "./_common.js";

const env = process.env, BASE = env.KIS_TEST_BASE || "https://openapivts.koreainvestment.com:29443";
const KEY = (env.KIS_APP_KEY || "").trim(), SECRET = (env.KIS_APP_SECRET || "").trim(), CODE = (env.KIS_VIEW_CODE || "").trim();
const RURL = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL, RTOK = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;
const GAP = 1080;   // 모의투자는 1초에 한 번만 부를 수 있다
const sha = t => createHash("sha256").update(t).digest("hex"), sleep = ms => new Promise(f => setTimeout(f, ms));
const fail = (status, error, msg) => Object.assign(new Error(error), { status, error, msg });

async function redis(...cmd) {
  if (!RURL || !RTOK) return null;
  try {
    const r = await fetch(RURL, { method: "POST", headers: { Authorization: `Bearer ${RTOK}`, "Content-Type": "application/json" }, body: JSON.stringify(cmd), signal: AbortSignal.timeout(3000) });
    return (await r.json()).result ?? null;
  } catch { return null; }
}

// ----- 비밀번호 확인. 한 곳에서 15분 안에 10번 틀리면 막는다
const passed = new Map();   // 주소 → 마지막으로 통과한 시각
async function allow(req, k) {
  const ip = String(req.headers["x-real-ip"] || req.headers["x-forwarded-for"] || "").split(",")[0].trim(), bad = "kis:bad:" + sha(ip).slice(0, 24);
  const a = Buffer.from(sha("bitget-chart-kis:" + CODE.normalize("NFC"))), b = Buffer.from(String(k || ""));
  const ok = a.length === b.length && timingSafeEqual(a, b);
  if (ok && Date.now() - (passed.get(ip) || 0) < 600000) return;
  if (+(await redis("GET", bad)) >= 10) throw fail(429, "locked");
  if (ok) { if (passed.size > 100) passed.clear(); passed.set(ip, Date.now()); return; }
  if (await redis("INCR", bad) === 1) await redis("EXPIRE", bad, 900);
  await sleep(700); throw fail(401, "code");
}

// ----- 한투 호출은 한 줄로 세워서 간격을 둔다
let line = Promise.resolve(), waiting = 0, lastCall = 0;
function turn(f) {
  if (waiting >= 5) throw fail(503, "busy");
  waiting++;
  const p = line.then(async () => { const w = lastCall + GAP - Date.now(); if (w > 0) await sleep(w); try { return await f(); } finally { lastCall = Date.now(); waiting--; } });
  line = p.catch(() => {}); return p;
}
const ask = (path, o = {}) => fetch(BASE + path, { ...o, signal: AbortSignal.timeout(7000) }).catch(() => { throw fail(502, "upstream"); });

// ----- 접근토큰은 하루짜리라 저장해 두고 쓴다 (새로 받을 때마다 한투가 알림을 보낸다)
let tok = null, tokBad = 0, tokErr = null, tokJob = null;
const TKEY = "kis:tok:" + sha(KEY + SECRET).slice(0, 24);
async function token() {
  if (tok && tok.until > Date.now()) return tok.v;
  const v = await redis("GET", TKEY);
  if (v) { try { const t = JSON.parse(v); if (t.until > Date.now() && t.v !== tok?.dead) { tok = t; return t.v; } } catch {} }
  if (Date.now() - tokBad < 61000) throw tokErr;   // 토큰은 1분에 한 번만 받을 수 있다
  const r = await ask("/oauth2/tokenP", { method: "POST", headers: { "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify({ grant_type: "client_credentials", appkey: KEY, appsecret: SECRET }) });
  const j = await r.json().catch(() => ({}));
  if (!j.access_token) { tokBad = Date.now(); throw tokErr = fail(502, "key", String(j.error_description || j.msg1 || r.status).slice(0, 120)); }
  tok = { v: j.access_token, until: Date.now() + Math.max(600, (+j.expires_in || 86400) - 1200) * 1000 };
  await redis("SET", TKEY, JSON.stringify(tok), "EX", Math.floor((tok.until - Date.now()) / 1000));
  return tok.v;
}
async function kis(path, tr, params) {
  for (let n = 0; ; n++) {
    const j = await turn(async () => {
      const t = await (tokJob ||= token().finally(() => { tokJob = null; }));
      const r = await ask(`${path}?${new URLSearchParams(params)}`, { headers: { "Content-Type": "application/json; charset=utf-8", authorization: "Bearer " + t, appkey: KEY, appsecret: SECRET, tr_id: tr, custtype: "P" } });
      return r.json().catch(() => ({}));
    });
    if (j.rt_cd === "0") return j;
    const c = j.msg_cd || j.error_code || "";
    if (n < 1 && (c === "EGW00121" || c === "EGW00123")) { const dead = tok?.v; tok = { v: "", until: 0, dead }; await redis("DEL", TKEY); continue; }   // 토큰 만료
    if (c === "EGW00201") { if (n < 2) continue; throw fail(503, "busy"); }   // 1초 한도
    throw fail(502, "kis", String(j.msg1 || j.error_description || "응답 없음").trim().slice(0, 120));
  }
}

// ----- 시세
const n = v => { const x = parseFloat(v); return isFinite(x) ? x : 0; };
const kst = (ms = Date.now()) => new Date(ms + 9 * 3600000).toISOString();   // 한국시간 글자
async function korea(s) {
  const o = (await kis("/uapi/domestic-stock/v1/quotations/inquire-price", "FHKST01010100", { FID_COND_MRKT_DIV_CODE: "J", FID_INPUT_ISCD: s })).output || {}, p = n(o.stck_prpr);
  if (!p) throw fail(404, "none");
  const b = n(o.stck_sdpr); return { p, pct: b ? (p / b - 1) * 100 : n(o.prdy_ctrt), v: n(o.acml_vol), o: n(o.stck_oprc), h: n(o.stck_hgpr), l: n(o.stck_lwpr) };
}
async function minutes(s) {   // 최근 30분. [시작 시각(초), 시, 고, 저, 종, 거래량]
  const now = kst(), hm = now.slice(11, 19).replace(/:/g, ""), day = now.slice(0, 10);
  const j = await kis("/uapi/domestic-stock/v1/quotations/inquire-time-itemchartprice", "FHKST03010200",
    { FID_COND_MRKT_DIV_CODE: "J", FID_INPUT_ISCD: s, FID_INPUT_HOUR_1: hm > "153000" ? "153000" : hm, FID_PW_DATA_INCU_YN: "N", FID_ETC_CLS_CODE: "" });
  return { bars: (j.output2 || []).filter(b => b.stck_bsop_date === day.replace(/-/g, "") && /^\d{6}$/.test(b.stck_cntg_hour) && n(b.stck_prpr))
    .map(b => { const h = b.stck_cntg_hour; return [Date.parse(`${day}T${h.slice(0, 2)}:${h.slice(2, 4)}:00+09:00`) / 1000, n(b.stck_oprc), n(b.stck_hgpr), n(b.stck_lwpr), n(b.stck_prpr), n(b.cntg_vol)]; }).sort((a, b) => a[0] - b[0]) };
}
const EX = ["NAS", "NYS", "AMS"], where = new Map();   // 종목 → 거래소
async function us(s, hint) {
  const known = where.get(s), list = known ? [known] : [...new Set([EX.includes(hint) ? hint : "NAS", ...EX])];
  for (const x of list) {
    const o = (await kis("/uapi/overseas-price/v1/quotations/price", "HHDFS00000300", { AUTH: "", EXCD: x, SYMB: s.replace(/-/g, "/") })).output || {}, p = n(o.last);
    if (p) { where.set(s, x); const b = n(o.base); return { p, pct: b ? (p / b - 1) * 100 : n(o.rate), v: n(o.tvol), x }; }
  }
  throw fail(404, "none");
}

const cache = new Map(), jobs = new Map();   // 여러 기기가 같은 종목을 물으면 한 번만 부른다
async function once(key, ms, f) {
  const c = cache.get(key); if (c && Date.now() - c.t * 1000 < ms) return c;
  if (!jobs.has(key)) jobs.set(key, f().then(v => { const r = { ...v, t: Date.now() / 1000 }; if (cache.size > 300) cache.clear(); cache.set(key, r); return r; }).finally(() => jobs.delete(key)));
  return jobs.get(key);
}

export default async function handler(req, res) {
  cors(req, res); res.setHeader("Cache-Control", "no-store");
  try {
    if (req.method !== "POST") throw fail(405, "method");
    if (!KEY || !SECRET || CODE.length < 8) throw fail(503, "setup", [!KEY && "KIS_APP_KEY", !SECRET && "KIS_APP_SECRET", CODE.length < 8 && "KIS_VIEW_CODE"].filter(Boolean).join(", "));
    let d = req.body; if (d === undefined) { d = ""; for await (const c of req) { d += c; if (d.length > 500) break; } }
    if (typeof d === "string" && d.length < 500) { try { d = JSON.parse(d); } catch { d = null; } }
    if (!d || typeof d !== "object") throw fail(400, "bad");
    await allow(req, d.k);
    const s = String(d.s || "");
    if (/^\d[0-9A-Z]{5}$/.test(s)) return res.status(200).json(d.m ? await once("m" + s, 20000, () => minutes(s)) : await once(s, 1000, () => korea(s)));
    if (/^[A-Z][A-Z0-9\-]{0,9}$/.test(s) && !d.m) return res.status(200).json(await once(s, 1000, () => us(s, d.x)));
    throw fail(400, "bad");
  } catch (e) {
    return res.status(e.status || 500).json({ error: e.error || "server", ...(e.msg ? { msg: e.msg } : {}) });
  }
}
