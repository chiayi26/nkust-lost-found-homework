/* 伺服器測試（灰箱）：靜態檔案伺服器的路徑安全、回應標頭、方法限制與簡易負載。
 * 在隨機連接埠啟動真正的 server.js，不需要瀏覽器。 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readdirSync, readFileSync } from "node:fs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let child, base;

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
    s.on("error", reject);
  });
}

before(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, PORT: String(port) }, stdio: "ignore" });
  for (let i = 0; i < 50; i++) {
    try { await fetch(base + "/index.html"); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error("伺服器沒有啟動");
});
after(() => child?.kill());

const get = (p, init) => fetch(base + p, { redirect: "manual", ...init });

test("煙霧測試：所有頁面、樣式、腳本與圖示都能取得", async () => {
  const pages = readdirSync(ROOT).filter((f) => f.endsWith(".html"));
  assert.ok(pages.length >= 8, "應有 8 個頁面");
  for (const p of pages) assert.equal((await get("/" + p)).status, 200, p);
  for (const p of ["/css/style.css", "/js/items.js", "/js/pages/admin.js", "/favicon.svg"]) assert.equal((await get(p)).status, 200, p);
  assert.equal((await get("/")).status, 200, "根路徑回傳首頁");
});

test("MIME 類型正確（ES Modules 需要 text/javascript）", async () => {
  assert.match((await get("/js/items.js")).headers.get("content-type"), /^text\/javascript/);
  assert.match((await get("/css/style.css")).headers.get("content-type"), /^text\/css/);
  assert.match((await get("/index.html")).headers.get("content-type"), /^text\/html; charset=utf-8/);
  assert.match((await get("/favicon.svg")).headers.get("content-type"), /^image\/svg\+xml/);
});

test("路徑穿越與隱藏檔：一律不回傳檔案內容", async () => {
  const attacks = [
    "/../server.js", "/..%2fserver.js", "/%2e%2e/server.js", "/%2e%2e%2f%2e%2e%2fWindows/win.ini",
    "/js/../../server.js", "/..\\server.js", "/.git/config", "/.gitignore", "/js/.hidden", "/%00index.html"
  ];
  for (const a of attacks) {
    const r = await get(a);
    const body = await r.text();
    assert.notEqual(r.status, 200, `${a} 不應回傳 200`);
    assert.doesNotMatch(body, /createServer|\[core\]|repositoryformatversion|for 16-bit app support/, a);
  }
});

test("只提供網站需要的檔案，不提供原始碼設定檔、測試、文件與其他非網站檔案", async () => {
  for (const p of ["/server.js", "/package.json", "/tests/auth.test.js", "/tests/helpers.js", "/docs/TESTING.md", "/README.md", "/hw3.md", "/node_modules/x.js"]) {
    assert.equal((await get(p)).status, 404, `${p} 應為 404`);
  }
});

test("不存在的路徑回傳 404 頁面，不洩漏伺服器路徑", async () => {
  const r = await get("/no-such-page.html");
  assert.equal(r.status, 404);
  const body = await r.text();
  assert.doesNotMatch(body, /Users|Campus|ENOENT|C:\\/);
});

test("只允許 GET 與 HEAD；惡意網址不會讓伺服器當機", async () => {
  assert.equal((await get("/index.html", { method: "POST", body: "x" })).status, 405);
  assert.equal((await get("/index.html", { method: "PUT", body: "x" })).status, 405);
  assert.equal((await get("/index.html", { method: "DELETE" })).status, 405);
  const head = await get("/index.html", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal((await head.text()).length, 0);
  assert.equal((await get("/%E0%A4%A")).status, 400);
  assert.equal((await get("/" + "a".repeat(5000))).status, 404);
  assert.equal((await get("/index.html")).status, 200, "攻擊後伺服器仍正常");
});

test("安全標頭：nosniff、禁止被嵌入 iframe、不外洩 Referrer、不快取", async () => {
  const h = (await get("/index.html")).headers;
  assert.equal(h.get("x-content-type-options"), "nosniff");
  assert.equal(h.get("x-frame-options"), "DENY");
  assert.equal(h.get("referrer-policy"), "no-referrer");
  assert.equal(h.get("cache-control"), "no-store");
  assert.equal(h.get("x-powered-by"), null, "不洩漏框架資訊");
});

test("每個 HTML 頁面都有 Content-Security-Policy，且沒有行內腳本", () => {
  for (const f of readdirSync(ROOT).filter((n) => n.endsWith(".html"))) {
    const html = readFileSync(path.join(ROOT, f), "utf8");
    assert.match(html, /Content-Security-Policy/, f);
    assert.match(html, /script-src 'self'/, f);
    assert.doesNotMatch(html.replace(/<script[^>]*\bsrc=[^>]*><\/script>/g, ""), /<script/i, `${f} 不應有行內腳本`);
    assert.doesNotMatch(html, /\son\w+\s*=/i, `${f} 不應有行內事件屬性`);
  }
});

test("負載測試（輕量）：300 個請求、30 個並行，全部成功且回應時間在合理範圍", async () => {
  const total = 300, concurrency = 30, times = [];
  let next = 0, failed = 0;
  async function worker() {
    while (next < total) {
      next++;
      const t = performance.now();
      try { const r = await fetch(base + "/index.html"); await r.arrayBuffer(); if (r.status !== 200) failed++; } catch { failed++; }
      times.push(performance.now() - t);
    }
  }
  const start = performance.now();
  await Promise.all(Array.from({ length: concurrency }, worker));
  const secs = (performance.now() - start) / 1000;
  times.sort((a, b) => a - b);
  const p95 = times[Math.floor(times.length * 0.95)];
  console.log(`  負載測試：${total} 請求 / ${secs.toFixed(2)} 秒 = ${(total / secs).toFixed(0)} req/s；平均 ${(times.reduce((a, b) => a + b, 0) / times.length).toFixed(1)} ms；p95 ${p95.toFixed(1)} ms；失敗 ${failed}`);
  assert.equal(failed, 0);
  assert.ok(p95 < 1000, `p95 ${p95} ms 太慢`);
});
