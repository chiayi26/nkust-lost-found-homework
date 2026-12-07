/* 單元測試：等價劃分與邊界值分析（白箱／黑箱併用）
 * 每個輸入欄位取「剛好合法」「剛好不合法」兩側的邊界值。 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { validateItemForm, detectSensitiveText, ITEM_LIMITS } from "../js/items.js";
import { validateClaimForm, CLAIM_LIMITS, applyTransition, ACTIONS, allowedActions, CLAIM_STATUS as S, ClaimError } from "../js/claims.js";
import { isValidEmail, safeReturnUrl, escapeHtml, toHalfWidth, todayStr } from "../js/utils.js";
import { freshStore, validItem, validClaim, admin, studentB } from "./helpers.js";

beforeEach(freshStore);

const rep = (ch, n) => ch.repeat(n);
const itemErr = (o, today = "2026-06-15") => validateItemForm(validItem(o), today).errors;
const claimErr = (o, opts) => validateClaimForm({ ...validClaim, ...o }, opts).errors;

/* ---------- 刊登表單 ---------- */
test("邊界值：公開描述 0 / 1 / 50 / 51 字", () => {
  assert.ok(itemErr({ publicDesc: "" }).publicDesc, "0 字不合法");
  assert.equal(itemErr({ publicDesc: "a" }).publicDesc, undefined, "1 字合法");
  assert.equal(itemErr({ publicDesc: rep("文", ITEM_LIMITS.publicDesc) }).publicDesc, undefined, "50 字合法");
  assert.ok(itemErr({ publicDesc: rep("文", ITEM_LIMITS.publicDesc + 1) }).publicDesc, "51 字不合法");
  assert.equal(itemErr({ publicDesc: "   " }).publicDesc !== undefined, true, "只有空白視為未填");
});

test("邊界值：物品名稱 20 / 21 字、地點 30 / 31 字", () => {
  assert.equal(itemErr({ name: rep("名", 20) }).name, undefined);
  assert.ok(itemErr({ name: rep("名", 21) }).name);
  assert.equal(itemErr({ location: rep("地", 30) }).location, undefined);
  assert.ok(itemErr({ location: rep("地", 31) }).location);
});

test("邊界值：拾獲日期 昨天 / 今天 / 明天 / 格式錯誤", () => {
  assert.equal(itemErr({ foundDate: "2026-06-14" }).foundDate, undefined, "昨天合法");
  assert.equal(itemErr({ foundDate: "2026-06-15" }).foundDate, undefined, "今天合法");
  assert.ok(itemErr({ foundDate: "2026-06-16" }).foundDate, "明天不合法");
  for (const bad of ["", "2026/06/14", "2026-6-14", "20260614", "abcd-ef-gh", "2026-13-40"]) assert.ok(itemErr({ foundDate: bad }).foundDate, bad);
});

test("等價劃分：類別、顏色、校區只接受清單內的值", () => {
  for (const c of ["3c", "wallet", "id", "clothes", "books", "key", "other"]) assert.equal(itemErr({ category: c }).category, undefined, c);
  for (const c of ["", "weapon", "3C", "<script>"]) assert.ok(itemErr({ category: c }).category, c);
  assert.ok(itemErr({ color: "彩虹色" }).color);
  for (const campus of ["建工校區", "燕巢校區", "第一校區", "楠梓校區", "旗津校區"]) assert.equal(itemErr({ campus }).campus, undefined, campus);
  for (const campus of ["", "其他大學", "高雄大學"]) assert.ok(itemErr({ campus }).campus, campus);
});

test("邊界值：驗證特徵 全空 / 一項有值 / 單項 200 / 201 字", () => {
  assert.ok(itemErr({ secret: { marks: "", contents: "", other: "" } }).secret);
  assert.equal(itemErr({ secret: { marks: "", contents: "", other: "x" } }).secret, undefined);
  assert.equal(itemErr({ secret: { marks: rep("字", 200), contents: "", other: "" } }).secret, undefined);
  assert.ok(itemErr({ secret: { marks: rep("字", 201), contents: "", other: "" } }).secret);
});

test("邊界值：敏感數字 5 位 / 6 位連續數字、中間有空白", () => {
  assert.equal(detectSensitiveText("編號 12345").length, 0, "5 位不擋");
  assert.ok(detectSensitiveText("編號 123456").length, "6 位擋下");
  assert.equal(detectSensitiveText("12 34 56").length, 0, "分段數字不視為連續");
  assert.ok(detectSensitiveText("１２３４５６").length, "全形數字也要擋");
  assert.ok(detectSensitiveText("0912-345-678").length);
  assert.ok(detectSensitiveText("0912 345 678").length);
  assert.ok(detectSensitiveText("a@b.co").length);
  assert.equal(detectSensitiveText("信箱在 a at b dot co").length, 0, "刻意改寫的寫法無法偵測（已知限制）");
});

/* ---------- 認領表單 ---------- */
test("邊界值：認領特徵描述 14 / 15 / 500 / 501 字", () => {
  assert.ok(claimErr({ description: rep("字", CLAIM_LIMITS.descMin - 1) }).description);
  assert.equal(claimErr({ description: rep("字", CLAIM_LIMITS.descMin) }).description, undefined);
  assert.equal(claimErr({ description: rep("字", CLAIM_LIMITS.descMax) }).description, undefined);
  assert.ok(claimErr({ description: rep("字", CLAIM_LIMITS.descMax + 1) }).description);
  assert.ok(claimErr({ description: " ".repeat(20) }).description, "全空白視為未填");
});

test("邊界值：學號 3 / 4 / 12 / 13 碼與非法字元（高科大學生）", () => {
  assert.ok(claimErr({ studentId: "ABC" }).studentId);
  assert.equal(claimErr({ studentId: "ABCD" }).studentId, undefined);
  assert.equal(claimErr({ studentId: "A".repeat(12) }).studentId, undefined);
  assert.ok(claimErr({ studentId: "A".repeat(13) }).studentId);
  for (const bad of ["AB-123", "AB 123", "中文學號12", "<b>12</b>"]) assert.ok(claimErr({ studentId: bad }).studentId, bad);
  assert.equal(claimErr({ studentId: "demo0002" }).studentId, undefined, "小寫會轉大寫");
});

test("等價劃分：校外人士學號 空白合法、有填仍檢查格式", () => {
  assert.equal(claimErr({ studentId: "" }, { requireStudentId: false }).studentId, undefined);
  assert.ok(claimErr({ studentId: "!!" }, { requireStudentId: false }).studentId);
  assert.ok(claimErr({ studentId: "" }, { requireStudentId: true }).studentId);
});

test("邊界值：姓名 20 / 21 字、其他聯絡方式 50 / 51 字、其他資訊 500 / 501 字", () => {
  assert.equal(claimErr({ applicantName: rep("名", 20) }).applicantName, undefined);
  assert.ok(claimErr({ applicantName: rep("名", 21) }).applicantName);
  assert.equal(claimErr({ contact: rep("a", 50) }).contact, undefined);
  assert.ok(claimErr({ contact: rep("a", 51) }).contact);
  assert.equal(claimErr({ extraInfo: rep("a", 500) }).extraInfo, undefined);
  assert.ok(claimErr({ extraInfo: rep("a", 501) }).extraInfo);
});

/* ---------- Email、網址、跳脫 ---------- */
test("等價劃分與邊界值：Email 格式與長度 100 / 101", () => {
  for (const ok of ["a@b.co", "name.last+tag@example.com", "x_y-z@sub.domain.tw", "A@B.COM"]) assert.equal(isValidEmail(ok), true, ok);
  for (const bad of ["", "abc", "a@b", "@b.com", "a@.com", "a b@c.com", "a@@c.com", "a@b.c", "<x>@c.com", "a'@b.com"]) {
    assert.equal(isValidEmail(bad), false, JSON.stringify(bad));
  }
  assert.equal(isValidEmail("  a@b.com\n"), true, "前後空白會先被去除");
  const local = (n) => "a".repeat(n - "@b.co".length) + "@b.co";
  assert.equal(isValidEmail(local(100)), true, "剛好 100 字");
  assert.equal(isValidEmail(local(101)), false, "101 字");
});

test("登入後導回網址只接受站內頁面（等價劃分）", () => {
  for (const ok of ["index.html", "claim.html?item=i1", "item.html?id=item_abc123", "my.html#claims"]) assert.equal(safeReturnUrl(ok), ok, ok);
  for (const bad of ["", null, undefined, 5, "http://evil.example", "https://evil.example/a.html", "//evil.example", "javascript:alert(1)",
    "data:text/html,<script>1</script>", "../admin.html", "/admin.html", "admin.html\\..\\x", "a.html?x=<script>", "claim.html?item=1&r=http://e"]) {
    assert.equal(safeReturnUrl(bad), null, String(bad));
  }
});

test("escapeHtml 對所有會破壞 HTML 的字元都有跳脫", () => {
  assert.equal(escapeHtml(`<>&"'\``), "&lt;&gt;&amp;&quot;&#39;&#96;");
  assert.equal(escapeHtml(null), "");
  assert.equal(escapeHtml(undefined), "");
  assert.equal(escapeHtml(0), "0");
  assert.equal(toHalfWidth("ＡＢＣ１２３"), "ABC123");
  assert.match(todayStr(new Date(2026, 0, 5)), /^2026-01-05$/);
});

/* ---------- 邏輯覆蓋與路徑分析：認領狀態機 ---------- */
const claimIn = (status) => ({ id: "c", itemId: "i1", claimantId: studentB.id, status, adminNote: "", supplements: [], history: [] });
const NOTE = { note: "說明", onsiteVerified: true };

test("路徑覆蓋：5 種狀態 × 4 種管理員動作的全部 20 種組合，只有允許的轉換成功", () => {
  const expected = {
    PENDING: { request_info: "NEED_INFO", approve: "APPROVED", reject: "REJECTED" },
    NEED_INFO: {},
    APPROVED: { reject: "REJECTED", complete: "COMPLETED" },
    REJECTED: {},
    COMPLETED: {}
  };
  let allowed = 0, blocked = 0;
  for (const status of Object.keys(S)) {
    for (const action of Object.keys(ACTIONS)) {
      const want = expected[status][action];
      if (want) {
        assert.equal(applyTransition(claimIn(status), action, admin, NOTE).status, want, `${status} + ${action}`);
        allowed++;
      } else {
        assert.throws(() => applyTransition(claimIn(status), action, admin, NOTE), ClaimError, `${status} + ${action} 應被擋下`);
        blocked++;
      }
    }
    assert.deepEqual(allowedActions(status).sort(), Object.keys(expected[status]).sort(), `${status} 的可用動作`);
  }
  assert.equal(allowed, 5);
  assert.equal(blocked, 15);
});

test("條件覆蓋：完成領取的兩個條件（狀態為審核通過、現場核對為 true）四種組合", () => {
  assert.equal(applyTransition(claimIn("APPROVED"), "complete", admin, { onsiteVerified: true }).status, "COMPLETED");
  for (const onsite of [false, undefined, "true", 1, null]) {
    assert.throws(() => applyTransition(claimIn("APPROVED"), "complete", admin, { onsiteVerified: onsite }), /現場核對/, String(onsite));
  }
  assert.throws(() => applyTransition(claimIn("PENDING"), "complete", admin, { onsiteVerified: true }), /不能執行/);
  assert.throws(() => applyTransition(claimIn("PENDING"), "complete", admin, { onsiteVerified: false }));
});

test("邊界值：管理員說明 300 / 301 字；拒絕與要求補充必須有說明", () => {
  assert.equal(applyTransition(claimIn("PENDING"), "reject", admin, { note: rep("字", 300) }).status, "REJECTED");
  assert.throws(() => applyTransition(claimIn("PENDING"), "reject", admin, { note: rep("字", 301) }), /最多/);
  assert.throws(() => applyTransition(claimIn("PENDING"), "reject", admin, { note: "   " }), /理由/);
  assert.equal(applyTransition(claimIn("PENDING"), "approve", admin, {}).status, "APPROVED", "核准不需要說明");
});

test("角色等價劃分：只有 role 為 admin 的人能審核（含偽造欄位）", () => {
  for (const actor of [null, undefined, {}, { role: "student" }, { role: "ADMIN" }, { role: "admin ", id: "x" }, { id: "u_admin" }, { isAdmin: true }]) {
    assert.throws(() => applyTransition(claimIn("PENDING"), "approve", actor, {}), ClaimError, JSON.stringify(actor));
  }
});
