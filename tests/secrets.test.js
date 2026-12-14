/* 金鑰外洩防護測試。
 * 1) 證明偵測器真的抓得到（用執行時組出來的假機密，避免這個檔案本身含有機密形狀的文字）
 * 2) 證明偵測器不會誤報佔位符
 * 3) 掃描真實專案：被提交的檔案不可含機密，前端不可知道後端與資料庫 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { scanText, scan, listFiles, checkEnvFiles, isFrontendFile, DEFAULT_ROOT } from "../scripts/check-secrets.mjs";

const j = (...parts) => parts.join("");
const FAKE_PW = j("S3cr", "etPw", "9x");
const FAKE_DB_URL = j("postgre", "sql://postgres.abcdefghijkl", ":", FAKE_PW, "@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres");
const FAKE_JWT = j("ey", "Jhbgcio", "iJIUzI1NiJ9", ".", "ey", "Jzdwii", "OiIxMjM0NTY3ODkwIn0", ".", "abcdefghijklmnopqrst");
const FAKE_SB_SECRET = j("sb_", "secret_", "A".repeat(24));
const FAKE_PAT = j("sb", "p_", "0123456789abcdef".repeat(3).slice(0, 40));
const FAKE_PEM = j("-----BEGIN ", "PRIVATE KEY-----");
const FAKE_URL = j("https://", "abcdefghijklmnopqrst", ".supabase.co");

const rules = (text, opts) => scanText(text, "x.txt", opts).map((f) => f.rule);

test("偵測：資料庫連線字串含真實密碼，且輸出不會印出完整密碼", () => {
  const found = scanText(`DATABASE_URL=${FAKE_DB_URL}`, ".env.sample");
  assert.ok(found.some((f) => f.rule === "db-url-password"));
  const printed = JSON.stringify(found);
  assert.equal(printed.includes(FAKE_PW), false, "輸出不可包含完整密碼");
  assert.equal(scanText(`const u = "${FAKE_DB_URL}";`, "a.js").length >= 1, true);
});

test("不誤報：連線字串使用佔位符時視為安全", () => {
  for (const pw of ["[YOUR-PASSWORD]", "PASSWORD", "<password>", "${DB_PASSWORD}", "你的密碼", "xxxxxxxx"]) {
    const text = `postgresql://postgres.<project-ref>:${pw}@aws-0-<region>.pooler.supabase.com:5432/postgres`;
    assert.deepEqual(rules(text), [], `佔位符 ${pw} 不應被抓`);
  }
  assert.deepEqual(rules("postgresql://localhost:5432/dev"), [], "沒有密碼的連線字串");
});

test("偵測：JWT、Supabase secret key、個人存取權杖、私密金鑰、專案網址", () => {
  assert.ok(rules(`token = "${FAKE_JWT}"`).includes("jwt"));
  assert.ok(rules(`key: ${FAKE_SB_SECRET}`).includes("sb-secret-key"));
  assert.ok(rules(`pat ${FAKE_PAT}`).includes("sb-access-token"));
  assert.ok(rules(FAKE_PEM).includes("private-key"));
  assert.ok(rules(`fetch("${FAKE_URL}/rest/v1")`).includes("supabase-project-url"));
  assert.deepEqual(rules("https://<project-ref>.supabase.co 是範例網址"), []);
});

test("環境變數：填了值要抓，留空、佔位符與網址（交給連線字串規則）不抓", () => {
  assert.ok(rules(`ADMIN_PASSWORD=${j("Tr0ub", "4dor&3")}`).includes("env-assignment"));
  assert.ok(rules(`export SUPABASE_SERVICE_ROLE_KEY="${j("not", "-a-real-key-value")}"`).includes("env-assignment"));
  assert.ok(rules(`SESSION_SECRET=${j("abc", "123def456")}`).includes("env-assignment"));
  for (const ok of ["ADMIN_PASSWORD=", "ADMIN_PASSWORD=<請輸入>", "DATABASE_URL=", "ADMIN_PASSWORD=你的強密碼", "DATABASE_URL=${DATABASE_URL}"]) {
    assert.deepEqual(rules(ok), [], ok);
  }
  assert.deepEqual(rules("DATABASE_URL=postgresql://USER:PASSWORD@HOST:5432/postgres"), []);
  assert.ok(rules(`DATABASE_URL=${FAKE_DB_URL}`).includes("db-url-password"));
});

test("前端檔案不可知道後端與資料庫；後端檔案不受這條限制", () => {
  const front = (t) => rules(t, { frontend: true });
  assert.ok(front("const client = createSupabaseClient()").includes("fe-supabase"));
  assert.ok(front("const k = 'service_role'").includes("fe-service-role"));
  assert.ok(front("const k = 'SERVICE-ROLE'").includes("fe-service-role"));
  assert.ok(front("const u = process.env.DATABASE_URL").includes("fe-database-url"));
  assert.ok(front("x = process.env.PORT").includes("fe-process-env"));
  assert.deepEqual(front("fetch('/api/items')"), []);
  assert.deepEqual(rules("import { createClient } from 'supabase-js'"), [], "後端檔案可以提到 supabase");
  for (const f of ["js/ui.js", "js/pages/admin.js", "index.html", "css/style.css", "shared/rules.js"]) assert.equal(isFrontendFile(f), true, f);
  for (const f of ["server.js", "api/db.js", "scripts/check-secrets.mjs", "README.md", "tests/a.test.js", "docs/SETUP.md"]) assert.equal(isFrontendFile(f), false, f);
});

test("真實專案：被提交的所有檔案沒有任何機密，前端沒有後端字樣", () => {
  const { findings, scanned, files } = scan(DEFAULT_ROOT);
  assert.ok(scanned > 40, `應掃描到所有檔案，實際只有 ${scanned}`);
  for (const must of ["js/ui.js", "js/pages/admin.js", "index.html", "server.js", "README.md"]) {
    assert.ok(files.includes(must), `掃描清單應包含 ${must}`);
  }
  assert.deepEqual(findings, [], `發現問題：${findings.map((f) => `${f.file}:${f.line} ${f.rule}`).join("; ")}`);
});

test(".gitignore：.env 與金鑰檔被忽略、沒有 .env 被追蹤", () => {
  assert.deepEqual(checkEnvFiles(DEFAULT_ROOT, listFiles(DEFAULT_ROOT).files), []);
  const fake = checkEnvFiles(DEFAULT_ROOT, ["package.json", ".env", "api/.env.production", ".env.example"]);
  assert.deepEqual(fake.map((f) => f.file).sort(), [".env", "api/.env.production"], "追蹤到 .env 要被抓到");
});
