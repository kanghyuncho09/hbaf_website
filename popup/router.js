// 팝업 배치 페이지 (/popup): 팀 비밀번호를 넣은 사람만 보고 같이 수정한다. 사이트 로그인과는 별개.
const express = require("express");
const path = require("path");
const crypto = require("crypto");

const COOKIE = "hbaf_popup";
const MAX_FAILS = 20;
const WINDOW = 10 * 60 * 1000;

const lockPage = (message) => `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>팝업 배치 · 잠금</title><style>
body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#f4f1ea;font-family:'Malgun Gothic','Apple SD Gothic Neo',sans-serif}
form{background:#fff;border-radius:16px;padding:28px;width:min(320px,88vw);box-shadow:0 8px 28px rgba(0,0,0,.08)}
h1{font-size:18px;margin:0 0 14px}input,button{width:100%;box-sizing:border-box;font-size:16px;border-radius:10px;padding:12px}
input{border:1px solid #d9d2bf;margin-bottom:10px}button{border:0;background:#ffc400;font-weight:700;cursor:pointer}
p{color:#c0281a;font-size:13px;margin:10px 0 0}</style></head><body>
<form method="post" action="/popup/unlock"><h1>팝업 배치 (비밀번호)</h1>
<input type="password" name="password" placeholder="비밀번호" autofocus required><button>열기</button>${message ? `<p>${message}</p>` : ""}</form></body></html>`;

// 저장 내용 검사: 화면에 그대로 쓰이는 값이라 형식과 개수를 제한한다
function validLayout(text) {
  if (typeof text !== "string" || text.length > 90000) return false;
  try {
    const { s, f } = JSON.parse(text);
    const color = (c) => /^#[0-9a-f]{6}$/i.test(c);
    const num = (v) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) < 100;
    const count = (v, max) => Number.isInteger(v) && v >= 1 && v <= max;
    return (
      Array.isArray(s) && s.length <= 200 && Array.isArray(f) && f.length <= 50 &&
      s.every((o) =>
        Number.isInteger(o.id) && (o.type === "box" || o.type === "cyl") &&
        typeof o.name === "string" && o.name.length <= 80 && color(o.c) &&
        ["x", "y", "z", "w", "d", "h"].every((k) => num(o[k])) && Number.isFinite(o.ang) && Math.abs(o.ang) <= 360 &&
        (!o.pack || (o.unit && ["w", "d", "h"].every((k) => num(o.unit[k])) && count(o.cols, 20) &&
          Array.isArray(o.levels) && o.levels.length >= 1 && o.levels.length <= 8 && o.levels.every((n) => count(n, 12))))
      ) &&
      f.every((o) => Number.isInteger(o.id) && color(o.c) && Array.isArray(o.pts) && o.pts.length <= 200 &&
        o.pts.every((p) => Array.isArray(p) && num(p[0]) && num(p[1])))
    );
  } catch (e) {
    return false;
  }
}

module.exports = function popupRouter({ db, secret }) {
  const PASSWORD = process.env.POPUP_PASSWORD || "hbaf";
  const token = crypto.createHmac("sha256", secret).update(`popup:${PASSWORD}`).digest("base64url");
  const fails = new Map();
  db.ensureFile("popup-layout", { version: 0, json: null });

  const router = express.Router();
  const unlocked = (req) => (req.headers.cookie || "").split(";").some((c) => c.trim() === `${COOKIE}=${token}`);
  const guard = (req, res, next) => (unlocked(req) ? next() : res.status(401).json({ error: "locked" }));

  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  router.get("/", (req, res) => {
    if (!unlocked(req)) return res.send(lockPage());
    res.sendFile(path.join(__dirname, "app.html"), { cacheControl: false });
  });

  router.post("/unlock", express.urlencoded({ extended: false }), (req, res) => {
    const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress).split(",").pop().trim();
    const now = Date.now();
    const rec = fails.get(ip);
    const count = rec && now - rec.since < WINDOW ? rec.count : 0;
    if (count >= MAX_FAILS) return res.status(429).send(lockPage("시도가 너무 많습니다. 10분 뒤에 다시 해주세요."));
    if (String(req.body.password || "").trim().toLowerCase() !== PASSWORD.toLowerCase()) {
      fails.set(ip, { count: count + 1, since: count ? rec.since : now });
      return res.status(401).send(lockPage("비밀번호가 맞지 않습니다."));
    }
    fails.delete(ip);
    const secure = req.secure || req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
    res.set("Set-Cookie", `${COOKIE}=${token}; Path=/popup; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}${secure}`);
    res.redirect(303, "/popup");
  });

  router.get("/popcorn.svg", guard, (req, res) => res.sendFile(path.join(__dirname, "popcorn.svg")));
  router.get("/api/layout", guard, (req, res) => res.json(db.readJSON("popup-layout")));

  router.put("/api/layout", guard, (req, res) => {
    const { baseVersion, json } = req.body || {};
    const current = db.readJSON("popup-layout");
    if (baseVersion !== current.version) return res.status(409).json(current);
    if (!validLayout(json)) return res.status(400).json({ error: "저장할 수 없는 내용입니다." });
    const next = { version: current.version + 1, json, savedAt: new Date().toISOString() };
    db.writeJSON("popup-layout", next);
    res.json({ version: next.version });
  });

  return router;
};
