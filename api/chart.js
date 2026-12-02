// 주식 봉 데이터: 야후 파이낸스 (005930.KS, 086520.KQ, AAPL 같은 기호)
import { cors, relay } from "./_common.js";

const INTERVALS = new Set(["1m", "5m", "15m", "30m", "60m", "1d", "1wk"]);
const RANGES = new Set(["1d", "5d", "1mo", "60d", "730d", "10y", "max"]);

export default async function handler(req, res) {
  cors(req, res);
  const sym = String(req.query.symbol || ""), iv = String(req.query.interval || ""), rg = String(req.query.range || "");
  if (!/^[A-Za-z0-9.\-]{1,20}$/.test(sym) || !INTERVALS.has(iv) || !RANGES.has(rg)) {
    return res.status(400).json({ error: "bad request" });
  }
  await relay(res, `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}` +
    `?interval=${iv}&range=${rg}&includePrePost=false`, iv === "1d" || iv === "1wk" ? 30 : 10);
}
