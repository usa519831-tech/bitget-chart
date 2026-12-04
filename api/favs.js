// 즐겨찾기 동기화: 휴대폰과 PC가 같은 '동기화 코드'를 쓰면 같은 목록을 본다.
// ?kind=lines 는 같은 코드로 추세선(종목별 선 + 추세선 설정)을 맞춘다.
// 코드는 브라우저에서 SHA-256으로 바꿔 id로만 보내므로 서버에는 코드 자체가 남지 않는다.
// 저장은 Vercel에 연결한 Upstash Redis (환경변수 KV_REST_API_URL / KV_REST_API_TOKEN).
import { cors } from "./_common.js";

const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

async function redis(cmd) {
  const r = await fetch(URL_, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(cmd),
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}

async function readBody(req) {
  if (typeof req.body === "string") return req.body;
  if (req.body && typeof req.body === "object") return JSON.stringify(req.body);
  let s = "";
  for await (const chunk of req) { s += chunk; if (s.length > 200000) break; }
  return s;
}

export default async function handler(req, res) {
  cors(req, res);
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Methods", "GET, POST");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    return res.status(204).end();
  }
  if (!URL_ || !TOKEN) return res.status(503).json({ error: "storage not connected" });
  const id = String(req.query.id || "");
  if (!/^[a-f0-9]{64}$/.test(id)) return res.status(400).json({ error: "bad id" });
  const lines = req.query.kind === "lines";
  const key = (lines ? "lines:" : "favs:") + id;
  const isObj = v => v && typeof v === "object" && !Array.isArray(v);
  try {
    if (req.method === "GET") {
      const v = await redis(["GET", key]);
      return res.status(200).json(v ? JSON.parse(v) : lines ? { lines: {}, opt: {}, t: 0 } : { favs: [], t: 0 });
    }
    if (req.method === "POST") {
      const raw = await readBody(req);
      if (raw.length > (lines ? 150000 : 16000)) return res.status(413).json({ error: "too large" });
      const d = JSON.parse(raw);
      if (lines) {
        if (!isObj(d.lines) || !isObj(d.opt) || typeof d.t !== "number") return res.status(400).json({ error: "bad body" });
        await redis(["SET", key, JSON.stringify({ lines: d.lines, opt: d.opt, t: d.t })]);
        return res.status(200).json({ ok: true });
      }
      if (!Array.isArray(d.favs) || d.favs.length > 100 || typeof d.t !== "number") {
        return res.status(400).json({ error: "bad body" });
      }
      await redis(["SET", key, JSON.stringify({ favs: d.favs, t: d.t })]);
      return res.status(200).json({ ok: true });
    }
    return res.status(405).json({ error: "method" });
  } catch (e) {
    return res.status(500).json({ error: "storage" });
  }
}
