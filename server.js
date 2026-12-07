/* 零套件靜態檔案伺服器（ES Modules 不能用 file:// 開啟，所以需要本機伺服器）
 * 啟動：npm start  →  http://localhost:3000
 * 部署（例如 Render）會透過環境變數 PORT 指定連接埠；伺服器監聽 0.0.0.0 才能被外部連線。
 * 手機在同一個區網測試：用 http://電腦IP:3000 開啟。 */
import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const HOST = "0.0.0.0";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".md": "text/plain; charset=utf-8"
};

/** 所有回應都帶的安全標頭：禁止猜測類型、禁止被嵌入 iframe（防點擊劫持）、不外洩來源網址 */
const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer"
};

/** 只提供網站需要的檔案：根目錄的 .html、favicon.svg，以及 css/、js/ 底下的檔案。
 * 其他檔案（server.js、package.json、tests/、docs/、README 等）一律不公開。 */
const PUBLIC_PATH = /^\/(?:[A-Za-z0-9_-]+\.html|favicon\.svg|(?:css|js)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.(?:css|js))$/;

function send(res, status, body, type = "text/plain; charset=utf-8") {
  res.writeHead(status, { "Content-Type": type, ...SECURITY_HEADERS });
  res.end(body);
}

function notFound(res) {
  send(res, 404, "<!doctype html><meta charset=utf-8><title>404</title><p>找不到頁面。<a href='/index.html'>回首頁</a></p>", "text/html; charset=utf-8");
}

const server = http.createServer(async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "Method Not Allowed");

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
  } catch {
    return send(res, 400, "Bad Request");
  }
  if (pathname.endsWith("/")) pathname += "index.html";

  const filePath = path.normalize(path.join(ROOT, pathname));
  // 防止路徑穿越，並拒絕存取隱藏檔（例如 .git）
  if (!filePath.startsWith(ROOT + path.sep) || pathname.split("/").some((seg) => seg.startsWith("."))) {
    return send(res, 403, "Forbidden");
  }
  // 白名單：不在網站檔案範圍內的一律當作不存在，不透露檔案是否存在
  if (!PUBLIC_PATH.test(pathname)) return notFound(res);

  try {
    const data = await readFile(filePath);
    const type = MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream";
    res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store", ...SECURITY_HEADERS });
    res.end(req.method === "HEAD" ? undefined : data);
  } catch {
    notFound(res);
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Server listening on ${HOST}:${PORT}`);
  console.log(`高科大智慧失物招領平台（課堂展示原型）已啟動：http://localhost:${PORT}`);
  console.log("按 Ctrl + C 停止伺服器");
});
