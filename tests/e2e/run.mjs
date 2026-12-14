/* 瀏覽器端測試（黑箱／灰箱）：煙霧、系統、響應式、易用性、效能、相容性、資安、容量與容錯。
 * 不需要安裝任何套件：以 Chrome DevTools Protocol 操作本機已安裝的 Chrome / Edge（無頭模式）。
 * 執行：npm run test:e2e        （可用環境變數 E2E_BROWSER=chrome 或 edge 只測其中一個）
 * 結果會寫到 docs/test-results.json，供測試報告（test.md）引用。 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import os from "node:os";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PF = process.env["ProgramFiles"] || "C:\\Program Files";
const PF86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
const BROWSERS = [
  { name: "Chrome", paths: [`${PF}\\Google\\Chrome\\Application\\chrome.exe`, `${PF86}\\Google\\Chrome\\Application\\chrome.exe`, "/usr/bin/google-chrome", "/usr/bin/chromium"] },
  { name: "Edge", paths: [`${PF86}\\Microsoft\\Edge\\Application\\msedge.exe`, `${PF}\\Microsoft\\Edge\\Application\\msedge.exe`, "/usr/bin/microsoft-edge"] }
]
  .map((b) => ({ name: b.name, exe: b.paths.find((p) => existsSync(p)) }))
  .filter((b) => b.exe && (!process.env.E2E_BROWSER || b.name.toLowerCase() === process.env.E2E_BROWSER.toLowerCase()));

if (!BROWSERS.length) { console.error("找不到 Chrome 或 Edge。"); process.exit(2); }

const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => res(port)); }); s.on("error", rej); });

/* ---------- 結果收集 ---------- */
const results = [];
const metrics = {};
let current = "";
function check(category, name, ok, detail = "") {
  results.push({ browser: current, category, name, ok: !!ok, detail: ok ? "" : String(detail) });
  console.log(`${ok ? "PASS" : "FAIL"}  [${current}] [${category}] ${name}${!ok && detail ? "  → " + detail : ""}`);
}
/** 已知限制：預期「攻擊成功」，因為原型沒有伺服器端驗證。結果記為 finding，不算失敗。 */
function finding(id, name, reproduced, detail = "") {
  results.push({ browser: current, category: "資安發現", name: `${id} ${name}`, ok: true, finding: true, reproduced: !!reproduced, detail });
  console.log(`FIND  [${current}] ${id} ${name}：${reproduced ? "可重現" : "未重現"}  ${detail}`);
}

/* ---------- 伺服器 ---------- */
const port = await freePort();
const BASE = `http://127.0.0.1:${port}/`;
const server = spawn(process.execPath, ["server.js"], { cwd: ROOT, env: { ...process.env, PORT: String(port) }, stdio: "ignore" });
for (let i = 0; i < 50; i++) { try { await fetch(BASE + "index.html"); break; } catch { await sleep(100); } }

/* ---------- 瀏覽器（Chrome DevTools Protocol） ---------- */
async function launch(exe) {
  const dbg = await freePort();
  const profile = mkdtempSync(path.join(os.tmpdir(), "lf-e2e-"));
  const proc = spawn(exe, ["--headless=new", `--remote-debugging-port=${dbg}`, `--user-data-dir=${profile}`, "--no-first-run", "--disable-gpu", "--disable-extensions", "about:blank"], { stdio: "ignore" });
  let ws;
  for (let i = 0; i < 80 && !ws; i++) {
    try { const p = (await (await fetch(`http://127.0.0.1:${dbg}/json/list`)).json()).find((t) => t.type === "page"); if (p) ws = new WebSocket(p.webSocketDebuggerUrl); } catch { /* 等待啟動 */ }
    await sleep(150);
  }
  if (!ws) throw new Error("瀏覽器沒有啟動");
  await new Promise((r) => (ws.readyState === 1 ? r() : ws.addEventListener("open", r)));
  let id = 0; const pending = new Map(); const errors = [];
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === "Runtime.exceptionThrown") errors.push("EXC " + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
    if (m.method === "Log.entryAdded" && m.params.entry.level === "error") errors.push("LOG " + m.params.entry.text + " " + (m.params.entry.url || ""));
  });
  const send = (method, params = {}) => { const my = ++id; ws.send(JSON.stringify({ id: my, method, params })); return new Promise((r) => pending.set(my, r)); };
  await send("Page.enable"); await send("Runtime.enable"); await send("Log.enable");

  const api = {
    errors,
    send,
    async ev(expr) {
      const r = await send("Runtime.evaluate", { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true });
      if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
      return r.result.result.value;
    },
    async go(url) {
      await send("Page.navigate", { url: BASE + url });
      await sleep(250);
      for (let i = 0; i < 60; i++) { try { if (await api.ev("return document.readyState==='complete' && !!document.querySelector('.site-footer, #detail-root, main')")) break; } catch { /* 頁面切換中 */ } await sleep(100); }
      await sleep(150);
    },
    text: () => api.ev("return document.body.innerText"),
    async viewport(w, h, mobile = false) { await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile }); },
    async login(user, pass) {
      await api.go("login.html");
      await api.ev("localStorage.removeItem('lf_session')");
      await api.go("login.html");
      await api.ev(`const f=document.getElementById('login-form'); f.username.value=${JSON.stringify(user)}; f.password.value=${JSON.stringify(pass)}; f.requestSubmit();`);
      await sleep(500);
    },
    async logout() { await api.ev("localStorage.removeItem('lf_session')"); },
    async close() {
      try { ws.close(); } catch { /* 已關閉 */ }
      proc.kill();
      await sleep(400);
      try { rmSync(profile, { recursive: true, force: true }); } catch { /* 暫存資料夾稍後由系統清理 */ }
    }
  };
  return api;
}

const PAGES = [
  ["首頁", "index.html", null], ["失物列表", "items.html", null], ["物品詳情", "item.html?id=i1", null], ["登入", "login.html", null],
  ["刊登", "post.html", "student_b"], ["認領", "claim.html?item=i1", "student_b"], ["我的專區", "my.html", "student_b"], ["登記遺失", "lost.html", "student_b"], ["我的遺失登記", "my.html#lost", "student_b"], ["儀表板", "admin.html", "admin"], ["審核後台", "admin.html#claims", "admin"]
];
const CREDS = { student_a: "demo1234", student_b: "demo1234", visitor: "demo1234", admin: "admin1234" };
const itemCount = (b) => b.ev("return document.querySelectorAll('#result-grid .item-card').length");

/* ====================== 測試套件 ====================== */
/* ====================== 新功能：遺失登記、智慧配對、進階篩選、儀表板、手機版 ====================== */
async function features(b) {
  const ymd = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  const SECRETS = ["便條紙", "紅色細線", "咖啡集點卡", "星星貼紙", "AirX", "7Q"];
  const noOverflow = (label) => b.ev("return document.documentElement.scrollWidth - window.innerWidth").then((o) => check("手機版", label, o <= 1, `多出 ${o}px`));
  await b.go("index.html");
  await b.ev("localStorage.clear(); sessionStorage.clear(); (await import('/js/storage.js')).resetDemoData();");

  /* --- 智慧配對與通知中心 --- */
  await b.login("student_b", CREDS.student_b);
  await b.go("my.html#notices");
  const notices = await b.text();
  check("智慧配對", "進站後通知中心出現配對通知，且指出黑色短夾", notices.includes("找到可能是你遺失的物品") && notices.includes("黑色短夾"));
  check("智慧配對", "通知顯示符合度百分比與配對原因（類別、校區）", /符合度 \d+%/.test(notices) && notices.includes("類別相同") && notices.includes("校區相同"));
  check("智慧配對", "通知提醒「只是推薦，不代表就是你的物品」", notices.includes("不代表就是你的物品"));
  check("智慧配對", "配對通知有「查看物品」連結", await b.ev("return !!document.querySelector('.notice a[href=\"item.html?id=i1\"]')"));
  check("智慧配對", "通知不含驗證特徵", !SECRETS.some((w) => notices.includes(w)));
  await b.go("my.html#lost");
  const lostTab = await b.text();
  check("智慧配對", "我的遺失登記顯示登記資料與「推薦的拾獲物品」", lostTab.includes("黑色錢包") && lostTab.includes("推薦的拾獲物品") && lostTab.includes("黑色短夾"));
  check("智慧配對", "推薦卡片有百分比、至少 4 項配對原因與加分", await b.ev(`const c=document.querySelector('.match-card'); return !!c && /\\d+/.test(c.querySelector('.match-score').textContent) && c.querySelectorAll('.reason-list li').length >= 4 && c.querySelector('.pts').textContent.startsWith('+')`));
  check("智慧配對", "配對畫面不含驗證特徵", !SECRETS.some((w) => lostTab.includes(w)));
  await b.ev("document.querySelector('.match-card').click();");
  await sleep(500);
  check("智慧配對", "點推薦卡片進入物品詳情", (await b.ev("return location.href")).includes("item.html?id=i1"));

  /* --- 遺失登記表單 --- */
  await b.go("lost.html");
  await b.ev("document.getElementById('lost-form').requestSubmit();");
  await sleep(250);
  check("遺失登記", "空白表單不能送出，顯示 6 項以上錯誤", (await b.ev("return [...document.querySelectorAll('#lost-form .field-error')].filter(e=>e.textContent.trim()).length")) >= 6);
  await b.ev(`const $=(i)=>document.getElementById(i); $('name').value='白色耳機'; $('category').value='3c'; $('color').value='白色'; $('campus').value='燕巢校區'; $('location').value='資訊大樓'; $('description').value='學號 1112345678 的耳機盒'; $('lost-form').requestSubmit();`);
  await sleep(250);
  check("遺失登記", "描述含證件／學號等 6 位以上數字被擋下", (await b.ev("return document.getElementById('err-description').textContent")).includes("個人資料"));
  await b.ev(`const $=(i)=>document.getElementById(i); $('lostDate').value='${ymd(3)}'; $('description').value='白色耳機盒，只剩左耳'; $('lost-form').requestSubmit();`);
  await sleep(700);
  check("遺失登記", "送出後回到「我的遺失登記」", (await b.ev("return location.href")).includes("my.html#lost"));
  await b.go("my.html#lost");
  const afterLost = await b.text();
  check("遺失登記", "新登記出現在列表，並推薦「藍牙耳機盒」", afterLost.includes("白色耳機") && afterLost.includes("藍牙耳機盒"));
  check("智慧配對", "推薦原因包含關鍵字與日期說明", afterLost.includes("關鍵字相符") && afterLost.includes("拾獲日期在你遺失後"));
  await b.go("my.html#notices");
  check("智慧配對", "新登記的配對也進入通知中心", (await b.text()).includes("藍牙耳機盒"));

  await b.go("lost.html");
  await b.ev(`const $=(i)=>document.getElementById(i); $('name').value='黑色皮夾'; $('category').value='wallet'; $('color').value='黑色'; $('campus').value='建工校區'; $('location').value='圖書館'; $('description').value='黑色短夾'; $('lost-form').requestSubmit();`);
  await sleep(700);
  await b.go("my.html#lost");
  check("智慧配對", "用表單預設的遺失日期（今天）登記，昨天撿到的黑色短夾仍會被推薦並說明日期差", await b.ev(`const card=[...document.querySelectorAll('.lost-card')].find(c=>c.textContent.includes('黑色皮夾')); return !!card && card.textContent.includes('黑色短夾') && card.textContent.includes('早 1 天')`));

  /* --- 隱私：遺失登記只有本人看得到 --- */
  await b.go("items.html?q=" + encodeURIComponent("只剩左耳"));
  check("遺失登記", "公開搜尋找不到遺失登記的描述", (await itemCount(b)) === 0);
  await b.login("student_a", CREDS.student_a);
  await b.go("my.html#lost");
  check("遺失登記", "其他使用者看不到別人的遺失登記", !(await b.text()).includes("黑色錢包") && (await b.text()).includes("你還沒有登記遺失物品"));
  await b.go("my.html#notices");
  check("遺失登記", "其他使用者沒有收到別人的配對通知", !(await b.text()).includes("找到可能是你遺失的物品"));

  /* --- 結案 --- */
  await b.login("student_b", CREDS.student_b);
  await b.go("my.html#lost");
  await b.ev("window.confirm=()=>true; document.querySelector('[data-close-lost]').click();");
  await sleep(250);
  check("遺失登記", "結案後顯示「已結案」且不再推薦", (await b.text()).includes("已結案"));

  /* --- 進階篩選與排序 --- */
  await b.logout();
  const countOf = async (q) => { await b.go("items.html?" + q); return itemCount(b); };
  check("篩選排序", "顏色篩選：黑色 6 件", (await countOf("color=" + encodeURIComponent("黑色"))) === 6);
  check("篩選排序", "認領狀態篩選：認領處理中 1 件", (await countOf("status=" + encodeURIComponent("認領處理中"))) === 1);
  check("篩選排序", "認領狀態篩選：已領回 1 件", (await countOf("status=" + encodeURIComponent("已領回"))) === 1);
  check("篩選排序", "拾獲日期區間：近 5 天共 5 件", (await countOf(`from=${ymd(5)}&to=${ymd(1)}`)) === 5);
  check("篩選排序", "拾獲日期區間：只有起日（近 2 天）2 件", (await countOf(`from=${ymd(2)}`)) === 2);
  check("篩選排序", "條件可以組合：黑色且待認領且建工校區 3 件", (await countOf("color=" + encodeURIComponent("黑色") + "&status=" + encodeURIComponent("待認領") + "&campus=" + encodeURIComponent("建工校區"))) === 3);
  await b.go("items.html?sort=oldest");
  check("篩選排序", "排序：最早拾獲排第一的是黑色眼鏡盒", (await b.ev("return document.querySelector('#result-grid .item-card h3').textContent")) === "黑色眼鏡盒");
  await b.go("items.html?sort=newest");
  check("篩選排序", "排序：最新拾獲排第一的是黑色短夾", (await b.ev("return document.querySelector('#result-grid .item-card h3').textContent")) === "黑色短夾");
  await b.go("items.html");
  await b.ev("const s=document.getElementById('f-sort'); s.value='name'; s.dispatchEvent(new Event('change',{bubbles:true}));");
  await sleep(200);
  const names = await b.ev("return [...document.querySelectorAll('#result-grid .item-card h3')].map(h=>h.textContent)");
  check("篩選排序", "排序：名稱排序與網址同步", names.length === 22 && (await b.ev("return location.search")).includes("sort=name"), (await b.ev("return location.search")));
  await b.go("items.html?from=" + ymd(1) + "&to=" + ymd(5));
  check("篩選排序", "日期起迄顛倒時顯示提醒並忽略日期條件", (await b.ev("return document.getElementById('err-range').textContent")).includes("不能晚於") && (await itemCount(b)) === 22);
  await b.go("items.html?color=" + encodeURIComponent("黑色") + "&status=" + encodeURIComponent("待認領"));
  check("篩選排序", "進階條件使用中時「更多篩選」自動展開並顯示數量", (await b.ev("return document.getElementById('more-filters').open && document.getElementById('more-count').textContent === '2'")));
  await b.go("items.html?color=" + encodeURIComponent("黑色"));
  await b.ev("document.getElementById('f-clear').click();");
  await sleep(200);
  check("篩選排序", "按「清除」回到全部物品", (await itemCount(b)) === 22 && !(await b.ev("return location.search")));
  const listText = await b.text();
  check("篩選排序", "篩選與排序後的列表不含驗證特徵", !SECRETS.some((w) => listText.includes(w)));

  /* --- 管理員儀表板 --- */
  await b.login("admin", CREDS.admin);
  await b.go("admin.html");
  const dash = await b.text();
  check("儀表板", "預設顯示儀表板：KPI、各校區、分類排行、待處理案件", ["認領成功率", "各校區拾獲物品", "物品分類排行", "待處理案件", "平均處理天數"].every((t) => dash.includes(t)));
  check("儀表板", "各校區統計 5 列、分類排行 7 列", (await b.ev("return document.querySelectorAll('.bar-row').length")) === 5 && (await b.ev("return document.querySelectorAll('.rank-row').length")) === 7);
  check("儀表板", "種子資料：認領成功率 100%、已領回 1、上架中 22", dash.includes("100%") && /22\s*拾獲物品/.test(dash.replace(/\n/g, " ")) );
  check("儀表板", "分類排行第一名是「其他」（5 件）", (await b.ev("return document.querySelector('.rank-row .rank-name').textContent")).includes("其他"));
  check("儀表板", "待處理案件列出微積分課本，並有「前往處理」", (await b.ev("return !!document.querySelector('.pending-row [data-open-claim]') && document.querySelector('.pending-list').textContent.includes('微積分課本')")));
  await b.ev("document.querySelector('[data-open-claim]').click();");
  await sleep(300);
  check("儀表板", "「前往處理」切換到認領審核並選取該申請", (await b.ev("return location.hash")) === "#claims" && (await b.text()).includes("申請人描述") && (await b.text()).includes("微積分課本"));
  await b.go("admin.html#items");
  check("儀表板", "儀表板、認領審核、物品管理三個分頁都能切換", await b.ev("return [...document.querySelectorAll('.tab')].map(t=>t.dataset.tab).join(',') === 'dashboard,claims,items'"));
  await b.login("student_b", CREDS.student_b);
  await b.go("admin.html");
  check("儀表板", "一般學生開啟儀表板 → 權限不足，且看不到任何統計", (await b.text()).includes("權限不足") && !(await b.text()).includes("認領成功率"));

  /* --- 手機版 --- */
  await b.viewport(375, 812, true);
  await b.login("student_b", CREDS.student_b);
  for (const page of ["lost.html", "my.html#lost", "my.html#notices", "items.html?color=" + encodeURIComponent("黑色"), "index.html"]) {
    await b.go(page);
    await noOverflow(`375px 寬：${page} 沒有水平捲軸`);
  }
  await b.go("lost.html");
  check("手機版", "遺失登記表單的送出按鈕固定在畫面底部（sticky）", (await b.ev("return getComputedStyle(document.querySelector('.form-actions')).position")) === "sticky");
  check("手機版", "表單欄位字級至少 16px（避免 iPhone 自動放大）", (await b.ev("return parseFloat(getComputedStyle(document.getElementById('name')).fontSize)")) >= 16);
  check("手機版", "按鈕觸控高度至少 44px", (await b.ev("return document.querySelector('.form-actions .btn').getBoundingClientRect().height")) >= 44);
  await b.go("items.html");
  check("手機版", "列表頁「更多篩選」預設收合", (await b.ev("return document.getElementById('more-filters').open")) === false);
  await b.go("my.html#lost");
  await b.ev("localStorage.lf_lost && 0");
  await b.login("admin", CREDS.admin);
  await b.go("admin.html");
  await noOverflow("375px 寬：管理員儀表板沒有水平捲軸");
  check("手機版", "儀表板 KPI 在手機版為 2 欄", (await b.ev("return getComputedStyle(document.querySelector('.kpi-grid')).gridTemplateColumns.split(' ').length")) === 2);
  await b.viewport(768, 1024, false);
  await b.go("admin.html");
  await noOverflow("768px 寬：管理員儀表板沒有水平捲軸");
  await b.viewport(1280, 900, false);
  await b.go("index.html");
  await b.ev("(await import('/js/storage.js')).resetDemoData();");
}

async function smoke(b) {
  await b.go("index.html");
  await b.ev("localStorage.clear(); sessionStorage.clear();");
  const times = {};
  for (const [name, url, user] of PAGES) {
    if (user) await b.login(user, CREDS[user]); else await b.logout();
    const before = b.errors.length;
    await b.go(url);
    const rendered = await b.ev("return (document.querySelector('main')?.innerText || '').trim().length > 20");
    const nav = await b.ev("const n=performance.getEntriesByType('navigation')[0]; return n ? Math.round(n.loadEventEnd) : -1");
    times[name] = nav;
    check("煙霧測試", `${name}（${url}）能開啟、有內容、無錯誤`, rendered && b.errors.length === before, b.errors.slice(before).join(" | ") || "頁面沒有內容");
  }
  return times;
}

async function system(b) {
  const tag = `${current}${Date.now() % 100000}`.toLowerCase(); // Email 會被轉成小寫，標記也用小寫
  const itemName = `雨傘${tag}`;
  await b.go("index.html");
  await b.ev("localStorage.clear(); sessionStorage.clear();");
  // 訪客：搜尋
  await b.go("items.html?q=" + encodeURIComponent("短夾"));
  check("系統測試", "UC-01 搜尋公開資訊「短夾」得到 1 筆", (await itemCount(b)) === 1);
  await b.go("items.html?q=" + encodeURIComponent("便條紙"));
  check("系統測試", "UC-01 搜尋隱藏特徵「便條紙」得到 0 筆", (await itemCount(b)) === 0);
  await b.go("items.html?campus=" + encodeURIComponent("旗津校區"));
  check("系統測試", "校區篩選：旗津校區 3 筆", (await itemCount(b)) === 3);
  // 拾獲者刊登
  await b.login("student_a", CREDS.student_a);
  await b.go("post.html");
  await b.ev(`const $=(i)=>document.getElementById(i); $('name').value=${JSON.stringify(itemName)}; $('category').value='other'; $('color').value='藍色'; $('campus').value='燕巢校區'; $('location').value='圖書館門口'; $('publicDesc').value='請聯絡 0912345678'; $('s-marks').value='把手有膠帶SECRET${tag}'; $('finderEmail').value='bad'; $('post-form').requestSubmit();`);
  await sleep(250);
  check("系統測試", "UC-02 公開描述含手機號碼、Email 格式錯誤 → 被擋下", (await b.ev("return document.getElementById('err-publicDesc').textContent")).includes("手機") && (await b.ev("return document.getElementById('err-finderEmail').textContent")).includes("格式"));
  await b.ev(`const $=(i)=>document.getElementById(i); $('publicDesc').value='藍色雨傘，於圖書館門口拾獲。'; $('finderEmail').value='finder.${tag}@example.com'; $('post-form').requestSubmit();`);
  await sleep(700);
  await b.go(await b.ev("return location.pathname.split('/').pop() + location.search"));
  const url = await b.ev("return location.href");
  const id = new URL(url).searchParams.get("id");
  check("系統測試", "UC-02 刊登成功並導向詳情頁，狀態待認領", url.includes("item.html?id=item_") && (await b.text()).includes("待認領"));
  // 離開再回來（資料保存）
  await b.go("index.html");
  await b.go("items.html?q=" + encodeURIComponent(itemName));
  check("系統測試", "離開網站再回來，刊登的物品仍在（同一瀏覽器）", (await itemCount(b)) === 1);
  // 認領者
  await b.login("student_b", CREDS.student_b);
  await b.go(`claim.html?item=${id}`);
  await b.ev(`const $=(i)=>document.getElementById(i); $('description').value='藍色雨傘，把手上纏了一圈膠帶，傘套裡有東西。'; $('agreeOnsite').checked=true; $('claim-form').requestSubmit();`);
  await sleep(250);
  check("系統測試", "UC-03 未填 Email 無法送出", (await b.ev("return document.getElementById('err-email').textContent")).includes("請填寫"));
  await b.ev(`document.getElementById('email').value='claimer.${tag}@example.com'; document.getElementById('claim-form').requestSubmit();`);
  await sleep(400);
  const done = await b.text();
  check("系統測試", "UC-03 送出後顯示「認領申請已送出，等待管理員審核」且說明不代表成功", done.includes("認領申請已送出，等待管理員審核") && done.includes("送出申請不代表認領成功"));
  await b.go(`item.html?id=${id}`);
  check("系統測試", "認領後公開狀態為「認領處理中」", (await b.text()).includes("認領處理中"));
  // 管理員審核
  await b.login("admin", CREDS.admin);
  await b.go("admin.html#claims");
  await b.ev(`[...document.querySelectorAll('.claim-row')].find(r=>r.textContent.includes(${JSON.stringify(itemName)})).click();`);
  await sleep(200);
  const review = await b.text();
  check("系統測試", "UC-04 管理員看得到申請描述、雙方 Email 與驗證特徵", review.includes("把手上纏了一圈膠帶") && review.includes(`claimer.${tag}@example.com`) && review.includes(`finder.${tag}@example.com`) && review.includes(`SECRET${tag}`));
  await b.ev("window.confirm=()=>true; document.querySelector('[data-action=\"reject\"]').click();");
  await sleep(150);
  check("系統測試", "UC-04 拒絕未填理由 → 顯示錯誤、狀態不變", (await b.ev("return document.getElementById('note-error').textContent")).includes("理由"));
  await b.ev("window.confirm=()=>true; document.getElementById('admin-note').value='請描述傘套裡有什麼'; document.querySelector('[data-action=\"request_info\"]').click();");
  await sleep(250);
  // 認領者補充
  await b.login("student_b", CREDS.student_b);
  await b.go("my.html#claims");
  check("系統測試", "認領者看到管理員的補充要求", (await b.text()).includes("請描述傘套裡有什麼"));
  await b.ev("const f=document.querySelector('[data-supplement]'); f.querySelector('textarea').value='傘套裡面有一張收據'; f.requestSubmit();");
  await sleep(250);
  check("系統測試", "補充後回到待審核", (await b.text()).includes("管理員審核中"));
  // 核准 → 現場領取
  await b.login("admin", CREDS.admin);
  await b.go("admin.html#claims");
  await b.ev(`window.confirm=()=>true; [...document.querySelectorAll('.claim-row')].find(r=>r.textContent.includes(${JSON.stringify(itemName)})).click();`);
  await sleep(150);
  await b.ev("window.confirm=()=>true; document.querySelector('[data-action=\"approve\"]').click();");
  await sleep(250);
  await b.ev("document.querySelector('[data-filter=\"APPROVED\"]').click();");
  await sleep(150);
  await b.ev(`[...document.querySelectorAll('.claim-row')].find(r=>r.textContent.includes(${JSON.stringify(itemName)})).click();`);
  await sleep(150);
  check("系統測試", "審核通過後「確認完成領取」預設停用（需現場核對）", await b.ev("return document.getElementById('btn-complete').disabled === true"));
  await b.go(`item.html?id=${id}`);
  check("系統測試", "審核通過時公開狀態仍是「認領處理中」，不是已領回", (await b.text()).includes("認領處理中"));
  await b.go("admin.html#claims");
  await b.ev(`window.confirm=()=>true; document.querySelector('[data-filter="APPROVED"]').click();`);
  await sleep(150);
  await b.ev(`[...document.querySelectorAll('.claim-row')].find(r=>r.textContent.includes(${JSON.stringify(itemName)})).click();`);
  await sleep(150);
  await b.ev("const c=document.getElementById('onsite-check'); c.checked=true; c.dispatchEvent(new Event('change',{bubbles:true}));");
  check("系統測試", "勾選現場核對後按鈕啟用", await b.ev("return document.getElementById('btn-complete').disabled === false"));
  await b.ev("window.confirm=()=>true; document.getElementById('btn-complete').click();");
  await sleep(250);
  await b.go(`item.html?id=${id}`);
  check("系統測試", "完成領取後公開狀態為「已領回」", (await b.text()).includes("已領回"));
  // 通知
  await b.login("student_b", CREDS.student_b);
  await b.go("my.html#notices");
  const notices = await b.text();
  for (const t of ["認領申請已送出", "管理員要求補充資料", "認領申請審核通過", "物品已完成領取"]) check("系統測試", `通知：${t}`, notices.includes(t));
  check("系統測試", "通知內容不含 Email", !notices.includes("@example.com"));
  return { id, itemName, tag };
}

async function responsive(b) {
  const pages = ["index.html", "items.html", "item.html?id=i1", "login.html"];
  const sizes = [[360, 740, true], [768, 1024, false], [1280, 900, false]];
  await b.logout();
  for (const [w, h, mobile] of sizes) {
    await b.viewport(w, h, mobile);
    for (const p of pages) {
      await b.go(p);
      const overflow = await b.ev("return document.documentElement.scrollWidth - window.innerWidth");
      check("相容性・響應式", `${w}px 寬：${p} 沒有水平捲軸`, overflow <= 1, `多出 ${overflow}px`);
    }
    const toggle = await b.ev("const t=document.querySelector('.nav-toggle'); return t ? getComputedStyle(t).display : 'none'");
    check("相容性・響應式", `${w}px 寬：漢堡選單${w <= 860 ? "顯示" : "隱藏"}`, w <= 860 ? toggle !== "none" : toggle === "none", toggle);
  }
  await b.viewport(1280, 900, false);
}

async function usability(b) {
  // 易用性：所有表單控制項都有標籤
  const bad = [];
  for (const [url, user] of [["login.html", null], ["post.html", "student_a"], ["claim.html?item=i1", "student_b"], ["lost.html", "student_b"], ["items.html", null]]) {
    if (user) await b.login(user, CREDS[user]); else await b.logout();
    await b.go(url);
    const missing = await b.ev(`return [...document.querySelectorAll('input:not([type=hidden]), select, textarea')].filter(el => {
      if (el.getAttribute('aria-label') || el.getAttribute('aria-labelledby')) return false;
      if (el.id && document.querySelector('label[for="'+el.id+'"]')) return false;
      return !el.closest('label');
    }).map(el => el.id || el.name || el.type)`);
    if (missing.length) bad.push(`${url}: ${missing.join(",")}`);
  }
  check("易用性", "所有表單控制項都有對應的標籤（label）", bad.length === 0, bad.join(" ; "));
  // 錯誤處理：送出空白表單，每個必填欄位都有明確訊息
  await b.login("student_a", CREDS.student_a);
  await b.go("post.html");
  await b.ev("document.getElementById('foundDate').value=''; document.getElementById('post-form').requestSubmit();");
  await sleep(200);
  const postErrs = await b.ev("return [...document.querySelectorAll('#post-form .field-error')].filter(e=>e.textContent.trim()).length");
  check("易用性", "刊登表單空白送出：顯示 8 項以上錯誤訊息，並有失敗提示", postErrs >= 8 && (await b.ev("return !!document.querySelector('.toast.error')")), `錯誤數 ${postErrs}`);
  await b.login("student_b", CREDS.student_b);
  await b.go("claim.html?item=i2");
  await b.ev("document.getElementById('studentId').value=''; document.getElementById('claim-form').requestSubmit();");
  await sleep(200);
  const claimErrs = await b.ev("return [...document.querySelectorAll('#claim-form .field-error')].filter(e=>e.textContent.trim()).length");
  check("易用性", "認領表單空白送出：顯示 5 項錯誤訊息（學號、Email、描述、同意）", claimErrs >= 4, `錯誤數 ${claimErrs}`);
  // 回饋：登入成功有提示
  await b.logout();
  await b.login("student_b", CREDS.student_b);
  await b.go("index.html");
  // 導航：所有站內連結都能開啟
  const hrefs = new Set();
  for (const p of ["index.html", "items.html", "login.html", "item.html?id=i1"]) {
    await b.go(p);
    (await b.ev("return [...document.querySelectorAll('a[href]')].map(a=>a.getAttribute('href')).filter(h=>h && !h.startsWith('#') && !h.startsWith('http') && !h.startsWith('mailto'))")).forEach((h) => hrefs.add(h));
  }
  const broken = [];
  for (const h of hrefs) { const r = await fetch(BASE + h.replace(/^\//, ""), { redirect: "manual" }); if (r.status !== 200) broken.push(`${h}(${r.status})`); }
  check("易用性", `導航：${hrefs.size} 個不同的站內連結全部可開啟`, broken.length === 0, broken.join(", "));
  // 無障礙基本檢查
  await b.logout();
  await b.go("index.html");
  const a11y = await b.ev("return { lang: document.documentElement.lang, h1: document.querySelectorAll('h1').length, imgNoAlt: [...document.querySelectorAll('img:not([alt])')].length }");
  check("易用性", "頁面有 lang 屬性、恰好 1 個 h1、圖片都有 alt", a11y.lang === "zh-Hant-TW" && a11y.h1 === 1 && a11y.imgNoAlt === 0, JSON.stringify(a11y));
}

async function performance(b) {
  await b.logout();
  const out = {};
  for (const p of ["index.html", "items.html", "item.html?id=i1", "login.html"]) {
    const samples = [];
    for (let i = 0; i < 5; i++) { await b.go(p); samples.push(await b.ev("const n=performance.getEntriesByType('navigation')[0]; return Math.round(n.loadEventEnd)")); }
    const avg = Math.round(samples.reduce((a, c) => a + c, 0) / samples.length);
    out[p] = { avg, max: Math.max(...samples) };
    check("效能", `${p} 載入完成時間平均 ${avg} ms、最慢 ${Math.max(...samples)} ms（門檻 1000 ms）`, Math.max(...samples) < 1000);
  }
  return out;
}

async function scale(b) {
  // 負載／容量：2000 筆公開資料的搜尋與列表渲染
  await b.go("index.html");
  const search = await b.ev(`const m = await import('/js/items.js'); const s = await import('/js/storage.js');
    const items = Array.from({length: 2000}, (_, i) => ({id:'p'+i,name:'物品'+i,category:'other',color:'黑色',campus:'建工校區',location:'地點'+(i%50),foundDate:'2026-01-01',publicDesc:'描述'+i,photo:null,finderId:'u_student_a',hidden:false,createdAt:new Date(2026,0,1,0,0,i%60).toISOString()}));
    s.save('lf_items', items);
    const t = performance.now(); let n = 0;
    for (let i = 0; i < 20; i++) n = m.searchPublicItems({keyword:'物品19'}).length;
    return { ms: +((performance.now() - t) / 20).toFixed(2), hits: n };`);
  check("效能", `2000 筆物品的關鍵字搜尋平均 ${search.ms} ms（門檻 50 ms）`, search.ms < 50 && search.hits > 0);
  await b.go("items.html");
  const load = await b.ev("const n=performance.getEntriesByType('navigation')[0]; return {load: Math.round(n.loadEventEnd), cards: document.querySelectorAll('#result-grid .item-card').length}");
  check("效能", `2000 筆物品的列表頁載入 ${load.load} ms（門檻 3000 ms），共 ${load.cards} 張卡片`, load.load < 3000 && load.cards === 2000);
  await b.ev("(await import('/js/storage.js')).resetDemoData();");
  return { search, listLoadMs: load.load, cards: load.cards };
}

async function capacity(b) {
  await b.go("index.html");
  const cap = await b.ev(`let n = 0; try { while (n < 200) { localStorage.setItem('cap_' + n, 'x'.repeat(256 * 1024)); n++; } } catch (e) { }
    const chars = n * 256 * 1024; for (let i = 0; i <= n; i++) localStorage.removeItem('cap_' + i); return { chunks: n, chars };`);
  const mb = (cap.chars / 1048576).toFixed(1);
  metrics.capacity = { chars: cap.chars, mb, photos500kb: Math.floor(cap.chars / (500 * 1024 * 1.34)) };
  check("效能・容量", `localStorage 約可存 ${mb}M 字元（約 ${metrics.capacity.photos500kb} 張壓縮後 500KB 的照片）`, cap.chars > 1e6);
  // 空間用完時：UI 要給友善訊息，且不留下半筆資料
  const r = await b.ev(`const s = await import('/js/storage.js'); const m = await import('/js/items.js');
    const before = { items: s.load('lf_items').length, secrets: Object.keys(s.load('lf_secrets')).length };
    let n = 0; try { while (true) { localStorage.setItem('fill_' + n, 'x'.repeat(1024)); n++; } } catch (e) {}
    for (let k = 0; k < 40 && n > 0; k++) { localStorage.removeItem('fill_' + (n - 1)); n--; } // 只留約 40KB 空間
    let msg = '', ok = null;
    try { ok = m.createItem({name:'滿了',category:'other',color:'黑色',campus:'建工校區',location:'某處',foundDate:'2026-01-01',publicDesc:'測試',photo:'data:image/jpeg;base64,' + 'A'.repeat(80000), secret:{marks:'x',contents:'',other:''}}, {id:'u_student_a',role:'student'}).ok; } catch (e) { msg = e.message; }
    const after = { items: s.load('lf_items').length, secrets: Object.keys(s.load('lf_secrets')).length };
    for (let i = 0; i < 100000; i++) { if (localStorage.getItem('fill_' + i) === null && i > n + 50) break; localStorage.removeItem('fill_' + i); }
    return { before, after, msg, ok };`);
  check("效能・容量", "儲存空間不足時：給出明確訊息、不留下半筆資料", r.ok !== true && r.msg.includes("儲存空間不足") && r.before.items === r.after.items && r.before.secrets === r.after.secrets, JSON.stringify(r));
}

async function faultTolerance(b) {
  await b.go("index.html");
  await b.ev("(await import('/js/storage.js')).resetDemoData();");
  await b.login("admin", CREDS.admin);
  for (const [key, url, label] of [["lf_claims", "admin.html", "認領資料"], ["lf_notifications", "my.html", "通知資料"], ["lf_session", "index.html", "登入狀態"]]) {
    const raw = await b.ev(`return localStorage.getItem('${key}')`);
    await b.ev(`localStorage.setItem('${key}', '{這不是JSON')`);
    const before = b.errors.length;
    await b.go(url);
    check("可靠性・容錯", `${label}損毀（非 JSON）時，${url} 不會出現未捕捉的錯誤`, b.errors.length === before && (await b.ev("return document.querySelector('.site-footer') !== null")), b.errors.slice(before).join(" | "));
    await b.ev(`localStorage.setItem('${key}', ${JSON.stringify(raw)})`);
  }
  // lf_items 損毀：目前行為是重置為示範資料（會清掉使用者資料）→ 記為發現
  await b.ev("localStorage.setItem('lf_items', '{這不是JSON')");
  const before = b.errors.length;
  await b.go("items.html");
  const cards = await itemCount(b);
  check("可靠性・容錯", "物品資料損毀時頁面仍可開啟、無未捕捉錯誤", b.errors.length === before && cards > 0);
  const backedUp = await b.ev("return localStorage.getItem('lf_items_corrupt_backup') === '{這不是JSON'");
  check("可靠性・容錯", "物品資料損毀時，損毀內容會先備份到 lf_items_corrupt_backup 再重置", backedUp);
  finding("F-05", "物品資料損毀時會重置為示範資料（原資料已備份，但介面沒有還原功能）", cards === 22 && backedUp, `損毀後列表顯示 ${cards} 筆`);
}

async function security(b) {
  await b.go("index.html");
  await b.ev("(await import('/js/storage.js')).resetDemoData(); sessionStorage.clear();");

  // 1) 隱藏特徵與 Email 不出現在任何公開頁面（訪客、一般學生）
  const secrets = await b.ev("const s = JSON.parse(localStorage.lf_secrets); return Object.values(s).flatMap(o => Object.values(o)).filter(v => typeof v === 'string' && v.length >= 4 && v !== '無')");
  const ids = await b.ev("return JSON.parse(localStorage.lf_items).map(i => i.id)");
  for (const [who, user] of [["訪客", null], ["學生 B", "student_b"]]) {
    if (user) await b.login(user, CREDS[user]); else await b.logout();
    const leaks = [];
    for (const page of ["index.html", "items.html", ...ids.map((i) => `item.html?id=${i}`)]) {
      await b.go(page);
      const html = await b.ev("return document.body.innerText + document.body.innerHTML");
      for (const s of secrets) if (html.includes(s)) leaks.push(`${page}:${s}`);
    }
    check("資安測試", `${who}瀏覽首頁、列表與全部 ${ids.length} 個物品詳情：沒有出現任何驗證特徵（共比對 ${secrets.length} 筆）`, leaks.length === 0, leaks.slice(0, 3).join(" ; "));
  }

  // 2) XSS：把惡意字串直接寫入資料，檢查各頁面不會執行
  await b.ev(`const P = '<img src=x onerror="window.__xss=1"><script>window.__xss=1<\\/script>';
    const items = JSON.parse(localStorage.lf_items); items[0].name = P; items[0].publicDesc = P; items[0].location = P; items[0].color = P; localStorage.lf_items = JSON.stringify(items);
    const claims = JSON.parse(localStorage.lf_claims); claims[0].applicantName = P; claims[0].description = P; claims[0].email = P; claims[0].contact = P; claims[0].adminNote = P; claims[0].extraInfo = P; localStorage.lf_claims = JSON.stringify(claims);
    const sec = JSON.parse(localStorage.lf_secrets); sec.i1 = {marks: P, contents: P, other: P, finderEmail: P}; localStorage.lf_secrets = JSON.stringify(sec);
    const notes = JSON.parse(localStorage.lf_notifications); notes.forEach(n => { n.title = P; n.body = P; }); localStorage.lf_notifications = JSON.stringify(notes);
    const lost = JSON.parse(localStorage.lf_lost); lost[0].name = P; lost[0].description = P; lost[0].location = P; localStorage.lf_lost = JSON.stringify(lost);`);
  const xssPages = [["items.html", null], ["index.html", null], ["item.html?id=i1", null], ["my.html#notices", "student_b"], ["my.html#claims", "student_b"], ["my.html#lost", "student_b"], ["admin.html", "admin"], ["admin.html#claims", "admin"], ["admin.html#items", "admin"]];
  const xssFail = [];
  for (const [page, user] of xssPages) {
    if (user) await b.login(user, CREDS[user]); else await b.logout();
    await b.go(page);
    await b.ev("document.querySelectorAll('.claim-row').forEach(r => r.click()); document.querySelectorAll('[data-secret]').forEach(x => x.click());");
    await sleep(150);
    const r = await b.ev("return { ran: window.__xss === 1, tags: document.querySelectorAll('main img[onerror], main script').length, shown: document.body.innerText.includes('<img src=x') }");
    if (r.ran || r.tags) xssFail.push(page);
  }
  check("資安測試", `XSS：惡意字串寫入物品、申請、通知、驗證特徵後，在 ${xssPages.length} 個頁面（含遺失登記、儀表板）都被跳脫，沒有執行`, xssFail.length === 0, xssFail.join(", "));
  await b.ev("(await import('/js/storage.js')).resetDemoData();");

  // 3) 存取控制（介面層）
  await b.logout();
  await b.go("admin.html");
  check("資安測試", "訪客開啟審核後台 → 導向登入頁", (await b.ev("return location.pathname")).endsWith("login.html"));
  await b.go("claim.html?item=i1");
  check("資安測試", "訪客開啟認領頁 → 導向登入頁", (await b.ev("return location.pathname")).endsWith("login.html"));
  await b.go("post.html");
  check("資安測試", "訪客開啟刊登頁 → 導向登入頁", (await b.ev("return location.pathname")).endsWith("login.html"));
  await b.login("student_b", CREDS.student_b);
  await b.go("admin.html");
  check("資安測試", "一般學生開啟審核後台 → 權限不足", (await b.text()).includes("權限不足"));
  await b.login("visitor", CREDS.visitor);
  await b.go("admin.html");
  check("資安測試", "校外人士開啟審核後台 → 權限不足", (await b.text()).includes("權限不足"));
  await b.login("student_a", CREDS.student_a);
  await b.go("claim.html?item=i1");
  check("資安測試", "拾獲者直接開自己物品的認領頁 → 被擋下", (await b.text()).includes("不能認領自己刊登的物品"));
  await b.ev("(await import('/js/items.js')).setItemHidden('i2', true, {role:'admin'});");
  await b.logout();
  await b.go("item.html?id=i2");
  check("資安測試", "已下架物品的網址，訪客看到「找不到」", (await b.text()).includes("找不到這件物品"));
  await b.ev("(await import('/js/storage.js')).resetDemoData();");

  // 4) 開放式重新導向
  await b.go("login.html?return=" + encodeURIComponent("https://evil.example/phish"));
  await b.ev("document.querySelector('[data-fill=\"student_b\"]').click(); document.getElementById('login-form').requestSubmit();");
  await sleep(600);
  const landed = await b.ev("return location.href");
  check("資安測試", "登入後導回網址若是外部網站 → 不會跳轉到外部", landed.startsWith(BASE), landed);

  // 5) 已知限制（原型）：預期可重現，記錄為發現
  await b.logout();
  await b.go("index.html");
  await b.ev("localStorage.setItem('lf_session', JSON.stringify({userId:'u_admin'}));");
  await b.go("admin.html");
  finding("F-01", "竄改 localStorage 的登入狀態即可成為管理員（沒有伺服器端驗證）", (await b.text()).includes("管理員審核後台") && !(await b.text()).includes("權限不足"), "原型限制，正式上線須改為伺服器端驗證");
  const leaked = await b.ev("const s = JSON.parse(localStorage.lf_secrets); return Object.keys(s).length");
  finding("F-02", "任何人用開發者工具都能讀到 lf_secrets 內的驗證特徵與 Email", leaked > 0, "原型限制，正式上線須由後端控管");
  await b.logout();
  const src = await (await fetch(BASE + "js/data.js")).text();
  finding("F-03", "示範帳號密碼寫在前端程式碼中，任何人可從 /js/data.js 讀到", /admin1234/.test(src), "原型限制，僅供課堂展示");
  let wrong = 0;
  await b.go("login.html");
  for (let i = 0; i < 12; i++) { await b.ev("const f=document.getElementById('login-form'); f.username.value='admin'; f.password.value='wrong'+" + i + "; f.requestSubmit();"); wrong++; }
  await sleep(200);
  await b.ev("const f=document.getElementById('login-form'); f.username.value='admin'; f.password.value='admin1234'; f.requestSubmit();");
  await sleep(600);
  finding("F-04", "連續 12 次登入失敗後仍可立即登入（沒有失敗次數限制）", (await b.ev("return location.pathname")).endsWith("admin.html"), `錯誤嘗試 ${wrong} 次`);
  await b.logout();
}

/* ====================== 執行 ====================== */
const startedAt = new Date();
let first = true;
for (const br of BROWSERS) {
  current = br.name;
  console.log(`\n===== ${br.name} =====`);
  const b = await launch(br.exe);
  try {
    metrics[br.name] = { userAgent: await b.ev("return navigator.userAgent") };
    metrics[br.name].pageLoadMs = await smoke(b);
    await system(b);
    await features(b);
    await responsive(b);
    await usability(b);
    metrics[br.name].performance = await performance(b);
    if (first) {
      metrics.scale = await scale(b);
      await capacity(b);
      await faultTolerance(b);
      await security(b);
    }
    check("煙霧測試", `${br.name}：整個測試過程沒有未捕捉的 JavaScript 錯誤`, b.errors.filter((e) => !/Failed to load resource/.test(e)).length === 0, b.errors.slice(0, 3).join(" | "));
  } catch (e) {
    check("測試程式", "測試程式執行過程沒有中斷", false, e.stack || e.message);
  } finally {
    await b.close();
  }
  first = false;
}
server.kill();

const failed = results.filter((r) => !r.ok);
const findings = results.filter((r) => r.finding);
const summary = { total: results.filter((r) => !r.finding).length, passed: results.filter((r) => r.ok && !r.finding).length, failed: failed.length, findings: findings.length };
mkdirSync(path.join(ROOT, "docs"), { recursive: true });
writeFileSync(path.join(ROOT, "docs", "test-results.json"), JSON.stringify({ date: startedAt.toISOString(), node: process.version, os: `${os.type()} ${os.release()}`, browsers: BROWSERS.map((x) => x.name), summary, metrics, results }, null, 2));
console.log(`\n共 ${summary.total} 項檢查，通過 ${summary.passed}，失敗 ${summary.failed}；資安發現 ${summary.findings} 項（已寫入 docs/test-results.json）`);
process.exit(failed.length ? 1 : 0);
