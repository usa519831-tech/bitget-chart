// 주식 검색: 네이버 증권 자동완성 (국내·미국, 한글·영문 이름과 종목코드)
import { cors, relay } from "./_common.js";

export default async function handler(req, res) {
  cors(req, res);
  const q = String(req.query.q || "").slice(0, 40);
  if (!q) return res.status(400).json({ error: "q" });
  await relay(res, "https://ac.stock.naver.com/ac?target=stock&q=" + encodeURIComponent(q), 300);
}
