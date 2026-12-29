// 미국 주식 조건 검색용.
// ?list=1            시가총액 상위 1000개 (네이버 증권: 한글 이름, 가격, 전일 대비, 거래대금)
// ?bars=AAPL,MSFT&tf=1D   여러 종목의 최근 봉을 한 번에 (야후 파이낸스, 차트와 같은 봉 묶기)
import { cors } from "./_common.js";

const UA = { headers: { "User-Agent": "Mozilla/5.0" } };
// 화면 봉 → [야후 봉, 받을 기간, 몇 개씩 묶을지]. 3일봉은 묶는 시작점이 차트와 같아야 해서 10년치를 받는다
const TF = { "1m": ["1m", "1d"], "5m": ["5m", "5d"], "15m": ["15m", "1mo"], "30m": ["30m", "1mo"], "1H": ["60m", "3mo"], "3H": ["60m", "6mo", 3],
             "4H": ["60m", "1y", 4], "1D": ["1d", "2y"], "3D": ["1d", "10y", 3], "1W": ["1d", "5y", "w"],
             "1DC": ["1d", "2y"] };   // 1DC: 50일선·100일선용 일봉. 종가만 2년치를 준다
const SEC = { "1m": 60, "5m": 300, "15m": 900, "30m": 1800, "60m": 3600 };
const week = day => Math.floor((day + 3) / 7);   // 월요일에 시작하는 주 번호
const num = s => parseFloat(String(s ?? "").replace(/,/g, "")) || 0;

async function list() {
  const want = [["NASDAQ", 10], ["NYSE", 10], ["AMEX", 2]].flatMap(([e, n]) => Array.from({ length: n }, (_, i) => [e, i + 1]));
  const pages = await Promise.all(want.map(async ([e, p]) => {
    const r = await fetch(`https://api.stock.naver.com/stock/exchange/${e}/marketValue?page=${p}&pageSize=100`, UA);
    if (!r.ok) throw new Error("list " + r.status);
    return (await r.json()).stocks || [];
  }));
  const seen = new Set();
  return pages.flat().filter(x => num(x.closePrice) > 0 && !seen.has(x.symbolCode) && seen.add(x.symbolCode)).map(x => {
    const px = num(x.closePrice);
    return { y: x.symbolCode.replace(/[. ]/g, "-"), code: x.symbolCode, name: x.stockName || x.symbolCode, market: x.stockExchangeType?.nameKor || "",
             px, pct: num(x.fluctuationsRatio), value: Math.round(px * num(x.accumulatedTradingVolume)), cap: num(x.marketValue) };
  }).sort((a, b) => b.cap - a.cap).slice(0, 1000);
}

async function bars(sym, tf) {
  const [iv, range, n] = TF[tf];
  const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=${iv}&range=${range}&includePrePost=false`, UA);
  const d = (await r.json()).chart?.result?.[0];
  if (!d) return null;
  const q = d.indicators.quote[0], off = d.meta.gmtoffset || 0, out = [];
  let cur = null, cnt = 0;
  // 장이 끝난 뒤 몇 시간 동안 그날 일봉의 종가가 비어 온다. 차트처럼 따로 온 마지막 가격으로 채운다
  const e = q.close.length - 1, mp = d.meta.regularMarketPrice;
  if (iv === "1d" && e >= 0 && q.close[e] == null && q.open[e] != null && d.meta.regularMarketTime >= d.timestamp[e] && mp > 0) {
    q.close[e] = mp; q.high[e] = Math.max(q.high[e] ?? mp, mp, q.open[e]); q.low[e] = Math.min(q.low[e] ?? mp, mp, q.open[e]);
  }
  (d.timestamp || []).forEach((t, i) => {
    if (q.close[i] == null || q.open[i] == null) return;
    const day = Math.floor((t + off) / 86400);
    if (!n || !cur || cnt === n || (iv === "60m" && day !== cur.day) || (n === "w" && week(day) !== week(cur.day))) { cur = { t, day, o: q.open[i], h: q.high[i], l: q.low[i], c: q.close[i] }; out.push(cur); cnt = 1; return; }
    cur.h = Math.max(cur.h, q.high[i]); cur.l = Math.min(cur.l, q.low[i]); cur.c = q.close[i]; cnt++;
  });
  if (!out.length) return null;
  // 마지막 봉이 아직 진행 중인지
  const now = Date.now() / 1000, end = d.meta.currentTradingPeriod?.regular?.end || 0, last = out[out.length - 1];
  const today = now < end && last.day === Math.floor((end + off) / 86400);
  const friClose = (last.day - (last.day + 4) % 7 + 5) * 86400 + 16 * 3600 - off;   // 그 주 금요일 장 마감
  const live = n === "w" ? now < friClose : iv === "1d" ? today || (!!n && cnt < n) : today && now < last.t + SEC[iv] * (n || 1);
  const s = out.slice(tf === "1DC" ? -520 : -250), f = v => +v.toPrecision(8);
  if (tf === "1DC") return { t: s.map(x => x.t), c: s.map(x => f(x.c)), live };
  return { t: s.map(x => x.t), o: s.map(x => f(x.o)), h: s.map(x => f(x.h)), l: s.map(x => f(x.l)), c: s.map(x => f(x.c)), live };
}

export default async function handler(req, res) {
  cors(req, res);
  try {
    if (req.query.list) {
      const items = await list();
      res.setHeader("Cache-Control", "s-maxage=60, stale-while-revalidate=600");
      return res.status(200).json({ items });
    }
    const syms = String(req.query.bars || "").split(","), tf = String(req.query.tf || "");
    if (!Object.hasOwn(TF, tf) || syms.length > 20 || !syms.every(s => /^[A-Z0-9\-]{1,12}$/.test(s))) return res.status(400).json({ error: "bad request" });
    const out = {};
    await Promise.all(syms.map(async s => { try { const b = await bars(s, tf); if (b) out[s] = b; } catch {} }));
    // 하나도 못 받았으면 저장해 두지 않는다
    res.setHeader("Cache-Control", Object.keys(out).length === syms.length ? "s-maxage=60" : "no-store");
    return res.status(200).json(out);
  } catch (e) {
    return res.status(502).json({ error: "upstream" });
  }
}
