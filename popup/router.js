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
  // 프로젝트 목록. 처음 한 번은 예전 단일 배치(popup-layout)를 1번 프로젝트로 옮긴다.
  if (!db.fileExists("popup-projects")) {
    const old = db.fileExists("popup-layout") ? db.readJSON("popup-layout") : { version: 0, json: null };
    db.writeJSON("popup-projects", [{ id: 1, name: "인천점 팝업", w: 3600, d: 4800, template: "incheon", ...old }]);
  }
  const list = () => db.readJSON("popup-projects");
  const meta = ({ json, ...rest }) => rest;
  const cleanInfo = (body) => {
    const name = String((body && body.name) || "").trim().slice(0, 40);
    const w = Math.round(Number(body && body.w));
    const d = Math.round(Number(body && body.d));
    const size = (v) => Number.isFinite(v) && v >= 1000 && v <= 30000;
    return name && size(w) && size(d) ? { name, w, d } : null;
  };
  const BAD_INFO = { error: "이름과 크기(1,000~30,000mm)를 확인해주세요." };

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
  router.get("/api/projects", guard, (req, res) => res.json(list().filter((p) => !p.deleted).map(meta)));

  router.post("/api/projects", guard, (req, res) => {
    const info = cleanInfo(req.body);
    const all = list();
    if (!info || all.length >= 200) return res.status(400).json(BAD_INFO);
    const project = { id: all.reduce((m, p) => Math.max(m, p.id), 0) + 1, ...info, template: null, version: 0, json: null };
    db.writeJSON("popup-projects", [...all, project]);
    res.status(201).json(meta(project));
  });

  // /api/layout 은 배포 전에 열어둔 화면이 쓰는 옛 주소 (1번 프로젝트)
  const paths = ["/api/projects/:id", "/api/layout"];
  const find = (all, req) => all.find((p) => p.id === Number(req.params.id || 1) && !p.deleted);
  const GONE = { error: "없는 프로젝트입니다." };

  router.get(paths, guard, (req, res) => {
    const p = find(list(), req);
    return p ? res.json(p) : res.status(404).json(GONE);
  });

  router.put(paths, guard, (req, res) => {
    const { baseVersion, json } = req.body || {};
    const all = list();
    const p = find(all, req);
    if (!p) return res.status(404).json(GONE);
    if (baseVersion !== p.version) return res.status(409).json(p);
    if (!validLayout(json)) return res.status(400).json({ error: "저장할 수 없는 내용입니다." });
    Object.assign(p, { version: p.version + 1, json, savedAt: new Date().toISOString() });
    db.writeJSON("popup-projects", all);
    res.json({ version: p.version });
  });

  router.patch("/api/projects/:id", guard, (req, res) => {
    const info = cleanInfo(req.body);
    const all = list();
    const p = find(all, req);
    if (!p) return res.status(404).json(GONE);
    if (!info) return res.status(400).json(BAD_INFO);
    Object.assign(p, info);
    db.writeJSON("popup-projects", all);
    res.json(meta(p));
  });

  // 삭제는 목록에서 숨기기만 한다 (실수로 지워도 데이터는 남는다)
  router.delete("/api/projects/:id", guard, (req, res) => {
    const all = list();
    const p = find(all, req);
    if (!p) return res.status(404).json(GONE);
    if (all.filter((x) => !x.deleted).length <= 1) return res.status(400).json({ error: "마지막 프로젝트는 삭제할 수 없습니다." });
    p.deleted = true;
    db.writeJSON("popup-projects", all);
    res.json({ ok: true });
  });

  return router;
};
