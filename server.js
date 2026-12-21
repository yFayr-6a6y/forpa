const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { URL } = require("url");

const PORT = Number(process.env.PORT || 8080);
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const DATA_FILE = path.join(ROOT, "data", "kp-data.json");

function loadData() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
  } catch {
    return { proposals: [] };
  }
}

let data = loadData();

function saveData() {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2), "utf8");
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function pad(value) {
  return String(value).padStart(2, "0");
}

function formatDate(iso, withSeconds = false) {
  if (!iso) return "";
  const date = new Date(iso);
  const result = `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return withSeconds ? `${result}:${pad(date.getSeconds())}` : result;
}

function formatDuration(totalSeconds) {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes} мин ${pad(seconds)} сек`;
}

function normalizeGoogleSlideUrl(rawUrl) {
  if (!rawUrl) return rawUrl;
  let url = String(rawUrl).trim();
  if (/iframe/i.test(url)) {
    const match = url.match(/src\s*=\s*["']([^"']+)["']/i);
    if (match) url = match[1];
  }
  url = url.replace(/&amp;/g, "&").trim();
  url = url.replace(/\/pubembed(\?|$)/, "/embed$1");
  url = url.replace(/\/pub(\?|$)/, "/embed$1");
  url = url.replace(/\/edit(\?|$|#)/, "/embed$1");
  url = url.replace(/\/preview(\?|$|#)/, "/embed$1");

  if (!url.includes("/embed")) {
    const match = url.match(/\/presentation\/d\/(?:e\/)?([a-zA-Z0-9_-]+)/);
    if (match) {
      const id = match[1];
      url = id.startsWith("2PACX")
        ? `https://docs.google.com/presentation/d/e/${id}/embed`
        : `https://docs.google.com/presentation/d/${id}/embed`;
    }
  }

  if (url.includes("/embed")) {
    if (!url.includes("?")) {
      url += "?start=false&loop=false&delayms=3000";
    } else if (!url.includes("start=")) {
      url += "&start=false&loop=false&delayms=3000";
    }
  }
  return url;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", chunk => {
      body += chunk;
      if (body.length > 1_000_000) req.destroy();
    });
    req.on("end", () => {
      if (!body) return resolve({});
      const contentType = req.headers["content-type"] || "";
      try {
        if (contentType.includes("application/json")) return resolve(JSON.parse(body));
        const params = new URLSearchParams(body);
        return resolve(Object.fromEntries(params.entries()));
      } catch (error) {
        reject(error);
      }
    });
  });
}

function parseCookies(req) {
  const cookies = {};
  for (const part of (req.headers.cookie || "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key) cookies[key] = decodeURIComponent(rest.join("="));
  }
  return cookies;
}

function sendJson(res, status, value) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
}

function sendHtml(res, html, status = 200) {
  res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" });
  res.end(html);
}

function findProposal(token) {
  return data.proposals.find(proposal => proposal.token === token);
}

function serveStatic(reqUrl, res) {
  const pathname = decodeURIComponent(reqUrl.pathname);
  const relative = pathname === "/" ? "index.html" : pathname.slice(1);
  const filePath = path.resolve(PUBLIC_DIR, relative);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) return false;
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) return false;
  const ext = path.extname(filePath).toLowerCase();
  const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".ttf": "font/ttf" };
  res.writeHead(200, { "Content-Type": (types[ext] || "application/octet-stream") + "; charset=utf-8" });
  fs.createReadStream(filePath).pipe(res);
  return true;
}

function viewerHtml(proposal, sessionId) {
  return `<!DOCTYPE html>
<html lang="ru"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Коммерческое предложение | N-Brand</title><link rel="icon" href="data:,"><style>*{margin:0;padding:0;box-sizing:border-box}body,html{width:100%;height:100%;overflow:hidden;background:#0b0d13}iframe{width:100%;height:100%;border:none}.session-status{position:fixed;bottom:16px;right:16px;background:rgba(24,28,39,.85);border:1px solid rgba(239,68,68,.25);padding:6px 12px;border-radius:20px;display:flex;align-items:center;gap:8px;font:11px sans-serif;color:#94a3b8;pointer-events:none}.pulse-dot{width:6px;height:6px;background:#e63946;border-radius:50%;animation:pulse 2s infinite}@keyframes pulse{50%{opacity:.4}}</style></head>
<body><iframe src="${escapeHtml(proposal.googleSlideUrl)}" allow="fullscreen" allowfullscreen></iframe><div class="session-status"><span class="pulse-dot"></span><span>Secure Session</span></div>
<script>
const sessionId=${JSON.stringify(sessionId)};let accumulatedSeconds=0;
setInterval(()=>{if(!document.hidden)accumulatedSeconds++},1000);
function flushSeconds(){if(!sessionId||accumulatedSeconds<=0)return;const seconds=accumulatedSeconds;accumulatedSeconds=0;fetch("/api/proposals/ping?sessionId="+sessionId+"&seconds="+seconds,{method:"POST"}).catch(()=>accumulatedSeconds+=seconds)}
setInterval(flushSeconds,3000);document.addEventListener("visibilitychange",()=>{if(document.hidden)flushSeconds()});window.addEventListener("beforeunload",()=>{if(sessionId&&accumulatedSeconds>0)navigator.sendBeacon("/api/proposals/ping?sessionId="+sessionId+"&seconds="+accumulatedSeconds)});
</script></body></html>`;
}

function statsHtml(proposal) {
  const sessions = proposal.sessions || [];
  const totalSeconds = sessions.reduce((sum, session) => sum + (session.totalDurationSeconds || 0), 0);
  const rows = sessions.map((session, index) => `<tr><td>${index + 1}</td><td>${escapeHtml(formatDate(session.openedAt, true))}</td><td>${escapeHtml(formatDate(session.lastPingAt, true))}</td><td><span class="duration-tag">${session.totalDurationSeconds || 0} сек</span></td></tr>`).join("");
  return `<!DOCTYPE html><html lang="ru"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>NBRAND | Статистика документа</title><link rel="icon" href="data:,"><style>
@font-face{font-family:"GRTSK Giga";src:url("/fonts/Grtsk-Giga-Bold.ttf")}@font-face{font-family:"GRTSK Tera";src:url("/fonts/Grtsk-Tera-Regular.ttf")} :root{--bg:#0A0A0A;--surface:#1A1D24;--accent:#A81312;--border:#43464B;--muted:#8E929A}*{box-sizing:border-box;margin:0;padding:0}body{background:var(--bg);color:#E5E4E2;font-family:"GRTSK Tera",sans-serif;min-height:100vh;padding:48px 24px}.container{max-width:1040px;margin:auto}.header{display:flex;justify-content:space-between;align-items:center;margin-bottom:36px}.header h1{font-family:"GRTSK Giga";font-size:24px;text-transform:uppercase}.header p{color:var(--muted);margin-top:6px}.btn-back{text-decoration:none;background:#14171E;border:1px solid var(--border);color:#E5E4E2;padding:10px 18px;border-radius:8px}.metrics-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:20px;margin-bottom:32px}.metric-card{background:var(--surface);border:1px solid var(--border);border-left:4px solid var(--accent);border-radius:12px;padding:24px}.metric-label{font-size:11px;text-transform:uppercase;color:var(--muted);margin-bottom:8px}.metric-num{font-family:"GRTSK Giga";font-size:28px;color:white}.card{background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:32px}.card-title{font-family:"GRTSK Giga";font-size:18px;margin-bottom:20px;text-transform:uppercase}table{width:100%;border-collapse:collapse}th{text-align:left;padding:14px 16px;font-size:11px;color:var(--muted);text-transform:uppercase;border-bottom:1px solid var(--border)}td{padding:16px;border-bottom:1px solid rgba(67,70,75,.35);font-size:13px}.duration-tag{display:inline-block;padding:4px 10px;border-radius:6px;background:rgba(125,10,9,.2);color:white;border:1px solid var(--accent)}
@media(max-width:680px){body{padding:24px 12px}.header{gap:16px}.metrics-grid{grid-template-columns:1fr}table{display:block;overflow-x:auto}}
</style></head><body><div class="container"><div class="header"><div><h1>Клиент: <span style="color:var(--accent)">${escapeHtml(proposal.clientName)}</span></h1><p>Документ: <b style="color:white">${escapeHtml(proposal.documentName)}</b></p></div><a class="btn-back" href="/">← Все ссылки</a></div><div class="metrics-grid"><div class="metric-card"><div class="metric-label">Всего просмотров</div><div class="metric-num">${sessions.length}</div></div><div class="metric-card"><div class="metric-label">Суммарное время внимания</div><div class="metric-num">${formatDuration(totalSeconds)}</div></div><div class="metric-card"><div class="metric-label">Дата генерации ссылки</div><div class="metric-num" style="font-size:18px">${escapeHtml(formatDate(proposal.createdAt))}</div></div></div><div class="card"><div class="card-title">История сессий просмотра</div>${sessions.length ? `<table><thead><tr><th>#</th><th>Начало просмотра</th><th>Последний сигнал активности</th><th>Длительность</th></tr></thead><tbody>${rows}</tbody></table>` : '<div style="text-align:center;color:var(--muted);padding:32px">Клиент ещё не переходил по сформированной ссылке.</div>'}</div></div></body></html>`;
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  if (req.method === "GET" && reqUrl.pathname === "/api/proposals") {
    const proposals = [...data.proposals]
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .map(proposal => ({
        token: proposal.token,
        clientName: proposal.clientName,
        documentName: proposal.documentName,
        createdAt: formatDate(proposal.createdAt),
        totalOpenCount: proposal.sessions.length
      }));
    return sendJson(res, 200, proposals);
  }

  if (req.method === "POST" && reqUrl.pathname === "/api/proposals") {
    try {
      const body = await readJsonBody(req);
      const params = new URL(req.url, `http://${req.headers.host || "localhost"}`).searchParams;
      const clientName = (body.clientName || params.get("clientName") || "").trim();
      const documentName = (body.documentName || params.get("documentName") || "").trim() || "Коммерческое предложение";
      const googleSlideUrl = body.googleSlideUrl || params.get("googleSlideUrl") || "";
      if (!clientName || !googleSlideUrl) return sendJson(res, 400, { error: "clientName and googleSlideUrl are required" });
      const proposal = {
        token: crypto.randomUUID(),
        clientName,
        documentName,
        googleSlideUrl: normalizeGoogleSlideUrl(googleSlideUrl),
        createdAt: new Date().toISOString(),
        sessions: []
      };
      data.proposals.push(proposal);
      saveData();
      return sendJson(res, 200, proposal);
    } catch {
      return sendJson(res, 400, { error: "Invalid request" });
    }
  }

  if (req.method === "GET" && reqUrl.pathname === "/api/proposals/" + reqUrl.pathname.split("/")[3] + "/stats") {
    const token = reqUrl.pathname.split("/")[3];
    const proposal = findProposal(token);
    if (!proposal) return sendJson(res, 404, { error: "Document not found" });
    const totalSeconds = proposal.sessions.reduce((sum, session) => sum + (session.totalDurationSeconds || 0), 0);
    return sendJson(res, 200, {
      clientName: proposal.clientName,
      documentName: proposal.documentName,
      createdAt: formatDate(proposal.createdAt),
      totalOpenCount: proposal.sessions.length,
      totalTimeSeconds: totalSeconds,
      sessionsHistory: proposal.sessions
    });
  }

  if (req.method === "POST" && reqUrl.pathname === "/api/proposals/ping") {
    const sessionId = reqUrl.searchParams.get("sessionId");
    const seconds = Math.max(0, Number(reqUrl.searchParams.get("seconds") || 1));
    for (const proposal of data.proposals) {
      const session = proposal.sessions.find(item => item.id === sessionId);
      if (session) {
        session.totalDurationSeconds = (session.totalDurationSeconds || 0) + seconds;
        session.lastPingAt = new Date().toISOString();
        saveData();
        return sendJson(res, 200, {});
      }
    }
    return sendJson(res, 404, { error: "Session not found" });
  }

  const viewerMatch = reqUrl.pathname.match(/^\/kp\/([^/]+)$/);
  if (req.method === "GET" && viewerMatch) {
    const token = decodeURIComponent(viewerMatch[1]);
    if (token.includes(".")) {
      if (serveStatic(reqUrl, res)) return;
      res.writeHead(302, { Location: "/" }); return res.end();
    }
    const proposal = findProposal(token);
    if (!proposal) return sendHtml(res, "<h1>Документ не найден</h1>", 404);
    const cookies = parseCookies(req);
    const sessionCookie = cookies[`kp_session_${token}`];
    const timeCookie = Number(cookies[`kp_time_${token}`] || 0);
    let sessionId = sessionCookie;
    if (!sessionId || !timeCookie || Date.now() - timeCookie >= 2000) {
      sessionId = crypto.randomUUID();
      proposal.sessions.push({ id: sessionId, openedAt: new Date().toISOString(), lastPingAt: new Date().toISOString(), totalDurationSeconds: 0 });
      saveData();
      res.setHeader("Set-Cookie", [
        `kp_session_${token}=${encodeURIComponent(sessionId)}; Path=/; HttpOnly; SameSite=Lax`,
        `kp_time_${token}=${Date.now()}; Path=/; HttpOnly; SameSite=Lax`
      ]);
    }
    return sendHtml(res, viewerHtml(proposal, sessionId));
  }

  const statsMatch = reqUrl.pathname.match(/^\/kp\/([^/]+)\/stats$/);
  if (req.method === "GET" && statsMatch) {
    const proposal = findProposal(decodeURIComponent(statsMatch[1]));
    if (!proposal) return sendHtml(res, "<h1>Документ не найден</h1>", 404);
    return sendHtml(res, statsHtml(proposal));
  }

  if (req.method === "GET" && serveStatic(reqUrl, res)) return;
  sendHtml(res, "<h1>Страница не найдена</h1>", 404);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`NBRAND Tracker is running at http://localhost:${PORT}`);
});
