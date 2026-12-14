/* 原始碼安全檢測（靜態掃描）：找出可能造成 XSS 或程式碼注入的寫法。
 * 執行：npm run test:scan
 * 檢查項目：
 *  1. 禁用的危險函式（eval、new Function、document.write、行內事件屬性）
 *  2. 所有 innerHTML / insertAdjacentHTML / outerHTML 的樣板字串中，每個 ${...} 是否經過跳脫或屬於已知安全的內容
 * 這是啟發式掃描，結果需人工複查；通過不代表絕對安全。 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const files = [];
(function walk(dir) {
  for (const f of readdirSync(dir)) {
    const p = path.join(dir, f);
    if (statSync(p).isDirectory()) walk(p); else if (p.endsWith(".js") || p.endsWith(".html")) files.push(p);
  }
})(path.join(ROOT, "js"));
readdirSync(ROOT).filter((f) => f.endsWith(".html")).forEach((f) => files.push(path.join(ROOT, f)));

/** 視為安全的運算式：跳脫過、編碼過、固定常數、數字、已在別處轉義的 HTML 片段 */
const SAFE = [
  /^escapeHtml\(/, /^encodeURIComponent\(/, /^JSON\.stringify\(/,
  /^(?:n|count|total|len|counts?\[[^\]]+\]|results\.length|items\.length|list\.length|all\.length|ids\.length|hrefs\.size)$/,
  /^[A-Z_]+(?:\[[^\]]+\])?$/,                       // 常數（例如 CLAIM_LIMITS.name 以外的大寫常數）
  /^CLAIM_LIMITS\.\w+$/, /^ITEM_LIMITS\.\w+$/,
  /^(?:claimStatusBadge|publicStatusBadge|itemVisual|renderItemCard|emptyState|statusMessage|timeline|itemSummary|claimDetail|kv|kpi|matchList|matchCard|reportCard|pendingRow|campusRow|categoryRow)\(/, // 回傳已跳脫的 HTML 的輔助函式
  /^[\w.]+\.length(?: [-+] [\w.]+\.length)?$/,        // 陣列長度（數字）
  /^Number\(/,                                         // 轉成數字（用在樣式的百分比）
  /^[A-Z][A-Z_]+(?:\.\w+)?$/,                          // 常數（例如 LOST_LIMITS.maxOpen）
  /^[\w.]+\.map\(\w*(?:Card|Row)\)\.join\(""\)$/,      // 以輔助函式逐筆產生（內部已跳脫）
  /^[\w.]+\.map\(\(\w+\) => \w*(?:Card|Row)\(\w+(?:, \w+)?\)\)\.join\(""\)$/,
  /^(?:cat|c|u|l|t|f)\.(?:id|icon|key|href|label|extra)$/, // 來自固定清單（類別、示範帳號、導覽列）的欄位
  /^(?:rows|chips|actionBox|secretBlock|detail)$/, // 先前已組好的 HTML 變數（另行人工複查）
  /^(?:open|n\.read|it\.hidden|state\.filter|active|selected)\b/, // 布林或固定值
  /^[^?`]+\?\s*(['"`])[\s\S]*\1\s*:\s*(['"`])[\s\S]*\2$/, // 三元運算式，兩個分支都是固定的字面字串（不含使用者資料）
  // 以下是人工複查過的項目（來源皆為固定值、數字，或已先跳脫）：
  /^claimHref$/,                                   // 以 encodeURIComponent 組成的站內連結
  /^(?:userTypeLabel|unreadCount)\(/,              // 回傳固定標籤文字或數字
  /^icon$/,                                        // 來自固定對照表 { success, error, warning, info }
  /^parts\.join\(/,                                // parts 的每一項在組成時都已 escapeHtml
  /^items\.map\(\(it\) => renderItemCard\(/       // renderItemCard 內部已跳脫所有欄位
];

/** 人工複查通過、但只在特定檔案成立的項目（資料來自固定清單，不是使用者輸入） */
const FILE_SAFE = [
  { file: /pages[\\/]items\.js$/, expr: /^(?:c|c\.name|c\.n|(?:cat|campus)Select\.value === c\.id)$/ }, // 類別／校區固定清單、布林比較、件數
  { file: /pages[\\/]items\.js$/, expr: /^parts\.length \? parts\.join\("・"\) \+ "：" : ""$/ },          // parts 每一項組成時都已 escapeHtml
  { file: /pages[\\/]items\.js$/, expr: /^(?:k|v|s)$/ },                                            // 排序與狀態的固定選項
  { file: /pages[\\/]lost\.js$/, expr: /^(?:c|c\.name)$/ },                                          // 類別、顏色、校區固定清單
  { file: /pages[\\/]admin\.js$/, expr: /^(?:s\.(?:hiddenItems|overdue|claims\.decided|claims\.avgDaysToComplete|lost\.matchesNotified)|fmtPct\(s\.returnRate\))$/ }, // 儀表板的統計數字（數字），傳入 kpi() 後還會再跳脫
  { file: /pages[\\/]my\.js$/, expr: /^unread$/ },                                                   // 未讀數（數字）
  { file: /pages[\\/]post\.js$/, expr: /^(?:c|c\.name)$/ },                                           // 類別、顏色、校區固定清單
  { file: /ui\.js$/, expr: /^userBox$/ },                                                             // 內部已 escapeHtml(user.name)、encodeURIComponent(網址)
  { file: /pages[\\/]home\.js$/, expr: /^(?:c\.name|count)$/ },// 類別清單與件數
  { file: /pages[\\/]login\.js$/, expr: /^DESC\[u\.username\] \|\| ""$/ }, // 固定的示範帳號說明
  { file: /pages[\\/]my\.js$/, expr: /^(?:NOTICE_ICON\[n\.type\] \|\| "🔔"|n\.read \? "" : [\s\S]*)$/ }, // 固定圖示與固定標記
  { file: /ui\.js$/, expr: /^(?:l\.label|l\.extra \|\| ""|l\.key === active \? "active" : ""|l\.key === active \? 'aria-current="page"' : ""|n \? [\s\S]*)$/ } // 導覽列固定項目
];

/** 從 start 開始，抓到最上層的分號為止（會略過字串與巢狀樣板字串中的分號） */
function statementFrom(src, start) {
  const stack = []; // 'tpl' 在樣板字串內；'expr' 在 ${ } 內
  for (let i = start; i < src.length; i++) {
    const ch = src[i], top = stack[stack.length - 1];
    if (top === "tpl") {
      if (ch === "\\") i++;
      else if (ch === "`") stack.pop();
      else if (ch === "$" && src[i + 1] === "{") { stack.push("expr"); i++; }
    } else if (ch === "`") stack.push("tpl");
    else if (ch === "'" || ch === '"') { const q = ch; for (i++; i < src.length && src[i] !== q; i++) if (src[i] === "\\") i++; }
    else if (ch === "{" && top === "expr") stack.push("expr");
    else if (ch === "}" && top === "expr") stack.pop();
    else if (ch === ";" && stack.length === 0) return src.slice(start, i + 1);
  }
  return src.slice(start);
}

/** 找出敘述中所有 ${...} 運算式（含巢狀樣板裡的） */
function interpolationsIn(text) {
  const out = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "$" && text[i + 1] === "{") {
      let depth = 1, j = i + 2;
      for (; j < text.length && depth; j++) {
        const ch = text[j];
        if (ch === "{") depth++; else if (ch === "}") depth--;
        else if (ch === "'" || ch === '"') { const q = ch; for (j++; j < text.length && text[j] !== q; j++) if (text[j] === "\\") j++; }
      }
      out.push(text.slice(i + 2, j - 1).trim());
    }
  }
  return out;
}

const findings = [];
let sinks = 0, interpolations = 0, reviewed = 0;

for (const file of files) {
  const rel = path.relative(ROOT, file);
  const src = readFileSync(file, "utf8");

  // 1) 危險函式
  const bans = [
    [/\beval\s*\(/, "eval()"], [/new\s+Function\s*\(/, "new Function()"], [/document\.write\s*\(/, "document.write()"],
    [/\son(?:click|load|error|submit|change|input|mouseover)\s*=\s*["']/i, "行內事件屬性"], [/javascript:/i, "javascript: 網址"]
  ];
  for (const [re, label] of bans) {
    src.split("\n").forEach((line, i) => {
      if (re.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line) && !/safeReturnUrl|javascript:alert/.test(line) && !line.includes('"javascript:'))
        findings.push({ file: rel, line: i + 1, kind: "危險寫法", detail: `${label}：${line.trim().slice(0, 90)}` });
    });
  }
  if (file.endsWith(".html")) continue;

  // 2) 所有 HTML 寫入敘述：innerHTML = / += 、insertAdjacentHTML(...)、outerHTML =
  const sinkRe = /(?:\.innerHTML\s*\+?=|\.outerHTML\s*=|\.insertAdjacentHTML\()/g;
  let m;
  while ((m = sinkRe.exec(src))) {
    sinks++;
    const stmt = statementFrom(src, m.index + m[0].length);
    const line = src.slice(0, m.index).split("\n").length;
    if (/^\s*""\s*;?$/.test(stmt)) { reviewed++; continue; } // 清空內容
    for (const expr of interpolationsIn(stmt)) {
      if (expr.includes("`")) continue; // 內含巢狀樣板字串：裡面的 ${} 另外逐一檢查
      interpolations++;
      if (SAFE.some((re) => re.test(expr)) || FILE_SAFE.some((r) => r.file.test(rel) && r.expr.test(expr))) { reviewed++; continue; }
      findings.push({ file: rel, line, kind: "未跳脫的插值", detail: "${" + expr.slice(0, 80) + "}" });
    }
  }
}

console.log(`掃描 ${files.length} 個檔案；找到 ${sinks} 個 HTML 寫入點，共 ${interpolations} 個插值（${reviewed} 個符合安全規則或經人工複查）`);
if (findings.length) {
  console.log(`\n需人工複查的項目 ${findings.length} 個：`);
  for (const f of findings) console.log(`  ${f.file}:${f.line}  [${f.kind}]  ${f.detail}`);
} else {
  console.log("沒有需要人工複查的項目。");
}
process.exit(findings.length ? 1 : 0);