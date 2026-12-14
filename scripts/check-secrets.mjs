/* 金鑰外洩檢查：掃描「會被提交到 GitHub」的檔案，找出資料庫連線字串裡的密碼、JWT、私密金鑰等機密。
 *
 * 用法：node scripts/check-secrets.mjs      （發現問題時結束碼為 1）
 *       npm run test:secrets
 *
 * 輸出只顯示檔名、行號與規則名稱，以及遮蔽後的片段，不會印出完整機密。
 * 這是啟發式檢查，能擋住常見的疏失，但不能保證沒有任何機密外洩。 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SELF_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.resolve(SELF_DIR, "..");

/** 佔位符：文件與 .env.example 可以用這些寫法示範格式，不算外洩 */
const PLACEHOLDER = /^(?:<[^>]*>|\[[^\]]*\]|\$\{?\w+\}?|\{\{[^}]*\}\}|\.{3}|…|x{3,}|\*{3,}|(?:YOUR|你的|請|自行)[\w\-\u4e00-\u9fff ]*|PASSWORD|password|changeme|change-me)$/i;

export const RULES = [
  {
    id: "db-url-password",
    label: "資料庫連線字串含密碼",
    re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^\s:@\/'"`]+:([^\s@\/'"`]+)@/g,
    secretGroup: 1,
    allowPlaceholder: true
  },
  { id: "jwt", label: "JWT 或 API 金鑰（eyJ 開頭）", re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  { id: "sb-secret-key", label: "Supabase secret key", re: /\bsb_secret_[A-Za-z0-9_-]{16,}/g },
  { id: "sb-access-token", label: "Supabase 個人存取權杖", re: /\bsbp_[a-f0-9]{40}\b/g },
  { id: "private-key", label: "私密金鑰", re: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/g },
  { id: "supabase-project-url", label: "Supabase 專案網址", re: /https?:\/\/[a-z0-9]{20}\.supabase\.co\b/g },
  {
    id: "env-assignment",
    label: "機密環境變數被填入了值",
    re: /^[ \t]*(?:export[ \t]+)?(?:DATABASE_URL(?:_TEST)?|SUPABASE_SERVICE_ROLE_KEY|SUPABASE_SECRET_KEY|ADMIN_PASSWORD|SESSION_SECRET)[ \t]*=[ \t]*(\S.*?)[ \t]*$/gm,
    secretGroup: 1,
    allowPlaceholder: true,
    skipUrls: true // 值是網址時交給「資料庫連線字串含密碼」規則判斷
  }
];

/** 瀏覽器端程式不可以出現的字樣：前端不可知道後端、資料庫或任何金鑰 */
export const FRONTEND_FORBIDDEN = [
  { id: "fe-supabase", label: "前端檔案出現 supabase 字樣", re: /supabase/i },
  { id: "fe-service-role", label: "前端檔案出現 service role 字樣", re: /service[_-]?role/i },
  { id: "fe-database-url", label: "前端檔案出現 DATABASE_URL", re: /DATABASE_URL/ },
  { id: "fe-process-env", label: "前端檔案出現 process.env", re: /process\.env/ }
];

const SKIP_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".woff", ".woff2", ".pdf", ".zip"]);
const MAX_BYTES = 1.5 * 1024 * 1024;

const norm = (p) => p.split(path.sep).join("/");

export function isFrontendFile(rel) {
  return /^(js|shared|css)\//.test(rel) || (/^[^/]+\.html$/.test(rel));
}

function mask(value) {
  return `（共 ${String(value).length} 字元，已完全遮蔽）`;
}

function lineOf(text, index) {
  let n = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

/** 掃描一段文字，回傳發現的問題。frontend 為 true 時再套用前端禁用字樣。 */
export function scanText(text, file = "(text)", { frontend = false } = {}) {
  const findings = [];
  for (const rule of RULES) {
    rule.re.lastIndex = 0;
    let m;
    while ((m = rule.re.exec(text))) {
      if (rule.secretGroup) {
        let secret = m[rule.secretGroup].replace(/^["']|["']$/g, "");
        if (rule.skipUrls && /^[a-z][a-z0-9+.-]*:\/\//i.test(secret)) continue;
        if (rule.allowPlaceholder && PLACEHOLDER.test(secret)) continue;
        findings.push({ file, line: lineOf(text, m.index), rule: rule.id, label: rule.label, preview: mask(secret) });
      } else {
        findings.push({ file, line: lineOf(text, m.index), rule: rule.id, label: rule.label, preview: mask(m[0]) });
      }
      if (m[0].length === 0) rule.re.lastIndex++;
    }
  }
  if (frontend) {
    for (const rule of FRONTEND_FORBIDDEN) {
      const m = rule.re.exec(text);
      if (m) findings.push({ file, line: lineOf(text, m.index), rule: rule.id, label: rule.label, preview: mask(m[0]) });
    }
  }
  return findings;
}

function walk(root) {
  const out = [];
  (function visit(dir) {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === ".git") continue;
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) visit(full);
      else if (!/^\.env(\..+)?$/.test(name) || name === ".env.example") out.push(norm(path.relative(root, full)));
    }
  })(root);
  return out;
}

/** 可能被提交的檔案：已追蹤、已暫存，以及尚未加入但沒有被 .gitignore 排除的新檔案。
 * 沒有 git 時改為走訪資料夾（略過 node_modules、.git 與本機 .env）。 */
export function listFiles(root = DEFAULT_ROOT) {
  let files;
  let source = "git";
  try {
    files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      .split("\0").filter(Boolean);
    files = [...new Set(files)];
  } catch {
    files = walk(root);
    source = "folder";
  }
  files = files.filter((f) => existsSync(path.join(root, f)));
  return { files, source };
}

/** 檢查 .env 相關檔案的處理是否正確 */
export function checkEnvFiles(root = DEFAULT_ROOT, files = listFiles(root).files) {
  const problems = [];
  const tracked = files.filter((f) => /(^|\/)\.env(\..+)?$/.test(f) && !/(^|\/)\.env\.example$/.test(f));
  for (const f of tracked) problems.push({ file: f, line: 0, rule: "env-tracked", label: "本機環境檔被納入版本控制", preview: "" });
  try {
    execFileSync("git", ["rev-parse", "--git-dir"], { cwd: root, stdio: "ignore" });
  } catch {
    return problems; // 沒有 git，無法檢查忽略規則
  }
  const ignored = (p) => {
    try { execFileSync("git", ["check-ignore", "-q", p], { cwd: root, stdio: "ignore" }); return true; } catch { return false; }
  };
  for (const p of [".env", ".env.local", ".env.production", ".env.test", "secrets/key.pem", "db.key"]) {
    if (!ignored(p)) problems.push({ file: ".gitignore", line: 0, rule: "env-not-ignored", label: `.gitignore 沒有忽略 ${p}`, preview: "" });
  }
  if (ignored(".env.example")) problems.push({ file: ".gitignore", line: 0, rule: "example-ignored", label: ".env.example 不應被忽略（它是要提交的範本）", preview: "" });
  return problems;
}

/** 掃描整個專案，回傳所有問題與掃描的檔案數 */
export function scan(root = DEFAULT_ROOT) {
  const { files, source } = listFiles(root);
  const findings = [];
  let scanned = 0;
  for (const rel of files) {
    const full = path.join(root, rel);
    if (SKIP_EXT.has(path.extname(rel).toLowerCase())) continue;
    let size;
    try { size = statSync(full).size; } catch { continue; }
    if (size > MAX_BYTES) continue;
    let text;
    try { text = readFileSync(full, "utf8"); } catch { continue; }
    scanned++;
    findings.push(...scanText(text, rel, { frontend: isFrontendFile(rel) }));
  }
  findings.push(...checkEnvFiles(root, files));
  return { findings, scanned, source, files };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { findings, scanned, source } = scan(DEFAULT_ROOT);
  console.log(`金鑰外洩檢查：掃描 ${scanned} 個檔案（來源：${source === "git" ? "git 追蹤清單" : "資料夾走訪，沒有 git"}）`);
  if (findings.length) {
    console.log(`\n發現 ${findings.length} 個問題（內容已遮蔽）：`);
    for (const f of findings) console.log(`  ${f.file}${f.line ? ":" + f.line : ""}  [${f.rule}] ${f.label}${f.preview ? "  " + f.preview : ""}`);
    console.log("\n請移除機密、改放進 .env 或 Render 的環境變數。如果機密已經提交過，請立刻到來源服務更換（重設密碼或金鑰），並告知開發者處理 Git 歷史。");
    process.exit(1);
  }
  console.log("沒有發現機密外洩。");
}
