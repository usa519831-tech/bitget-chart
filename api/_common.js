// 깃허브 주소와 PC에서 연 차트만 이 함수들을 부를 수 있게 허락한다 (다른 사이트는 허락하지 않음)
const ALLOW = ["https://usa519831-tech.github.io", "http://localhost:8766", "http://127.0.0.1:8766"];

export function cors(req, res) {
  const origin = req.headers.origin || "";
  if (ALLOW.includes(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
}

export async function relay(res, url, cacheSeconds) {
  try {
    const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", `s-maxage=${cacheSeconds}`);
    res.status(r.status).send(await r.text());
  } catch (e) {
    res.status(502).json({ error: "upstream" });
  }
}
