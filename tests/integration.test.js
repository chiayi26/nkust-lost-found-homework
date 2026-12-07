/* 整合測試：多個模組（items / claims / notifications / storage / auth）串在一起，依使用案例走完整流程。
 * 重點不變式：無論流程走到哪一步，所有「公開出口」都不可含有驗證特徵或任何 Email。 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  createItem, listPublicItems, getPublicItem, searchPublicItems, derivePublicStatus, statusMap, getLatestPublicItems,
  listItemsByFinder, getItemSecret, setItemHidden, PUBLIC_STATUS
} from "../js/items.js";
import { createClaim, transition, supplement, listClaimsForUser, listAllClaims, countByStatus, CLAIM_STATUS as S } from "../js/claims.js";
import { listForUser, unreadCount, markAllRead } from "../js/notifications.js";
import { login, logout, currentUser } from "../js/auth.js";
import { load, KEYS, resetDemoData, setBackend, createMemoryStorage } from "../js/storage.js";
import { DEMO_USERS } from "../js/data.js";
import { freshStore, studentA, studentB, admin, visitor, validItem, validClaim } from "./helpers.js";

beforeEach(freshStore);

const SECRET = { marks: "傘柄纏有獨特的藍色膠帶ZQ7", contents: "傘套內有獨特的收據KX9", other: "序號尾碼WV3", finderEmail: "finder.secret@example.com" };
const CLAIM_EMAIL = "claimer.secret@example.com";

/** 公開出口：訪客、一般學生（非當事人）可能取得資料的所有函式輸出 */
function publicSurface(viewer = null) {
  const out = [
    listPublicItems(), getLatestPublicItems(50), statusMap(),
    searchPublicItems({}), searchPublicItems({ keyword: "傘" }), searchPublicItems({ category: "other" }),
    ...listPublicItems().map((i) => getPublicItem(i.id))
  ];
  if (viewer) out.push(listForUser(viewer.id).filter((n) => n.userId === viewer.id));
  return JSON.stringify(out);
}
const LEAKS = [SECRET.marks, SECRET.contents, SECRET.other, SECRET.finderEmail, CLAIM_EMAIL, "example.com"];
function assertNoLeak(label, viewer) {
  const s = publicSurface(viewer);
  for (const leak of LEAKS) assert.equal(s.includes(leak), false, `${label}：公開出口洩漏了「${leak}」`);
}

test("整合：刊登 → 認領 → 要求補充 → 補充 → 核准 → 現場領取，每一步都不洩漏驗證特徵", () => {
  // UC-02 刊登
  const posted = createItem(validItem({ name: "獨特雨傘", secret: { marks: SECRET.marks, contents: SECRET.contents, other: SECRET.other }, finderEmail: SECRET.finderEmail }), studentA);
  assert.equal(posted.ok, true);
  const id = posted.item.id;
  assertNoLeak("刊登後", studentB);
  assert.equal(derivePublicStatus(id), PUBLIC_STATUS.AVAILABLE);
  assert.ok(searchPublicItems({ keyword: "獨特雨傘" }).some((i) => i.id === id));
  assert.equal(searchPublicItems({ keyword: "ZQ7" }).length, 0);
  assert.equal(listItemsByFinder(studentA.id).some((i) => i.id === id), true);

  // UC-03 認領
  const c = createClaim(id, { ...validClaim, email: CLAIM_EMAIL, description: "藍色膠帶纏在傘柄上，傘套裡有一張收據。" }, studentB);
  assert.equal(c.ok, true, c.error);
  assert.equal(c.claim.status, S.PENDING);
  assert.equal(derivePublicStatus(id), PUBLIC_STATUS.PROCESSING);
  assertNoLeak("認領後", studentB);
  assert.equal(listForUser(studentB.id)[0].type, "SUBMITTED");
  assert.equal(unreadCount(studentB.id) >= 1, true);

  // UC-04 管理員審核：只有管理員能同時看到雙方資料
  const adminView = listAllClaims(admin).find((x) => x.id === c.claim.id);
  assert.equal(adminView.email, CLAIM_EMAIL);
  assert.equal(getItemSecret(id, admin).finderEmail, SECRET.finderEmail);
  assert.equal(getItemSecret(id, admin).marks, SECRET.marks);

  transition(c.claim.id, "request_info", admin, { note: "請描述傘套裡面有什麼" });
  assert.equal(derivePublicStatus(id), PUBLIC_STATUS.PROCESSING);
  assertNoLeak("要求補充後", studentB);
  assert.match(listForUser(studentB.id)[0].body, /請描述傘套裡面有什麼/);

  supplement(c.claim.id, studentB, "傘套裡面有一張收據，上面有金額。");
  assert.equal(listClaimsForUser(studentB.id)[0].status, S.PENDING);

  transition(c.claim.id, "approve", admin);
  assert.equal(derivePublicStatus(id), PUBLIC_STATUS.PROCESSING, "審核通過不等於已領回");
  assertNoLeak("核准後", studentB);

  transition(c.claim.id, "complete", admin, { onsiteVerified: true });
  assert.equal(derivePublicStatus(id), PUBLIC_STATUS.RETURNED);
  assertNoLeak("完成領取後", studentB);

  // 五種通知都產生過，且順序合理
  const types = listForUser(studentB.id).map((n) => n.type);
  for (const t of ["SUBMITTED", "NEED_INFO", "APPROVED", "COMPLETED"]) assert.ok(types.includes(t), t);
  assert.equal(listForUser(studentB.id).every((n) => !n.body.includes("example.com")), true, "通知內容不含 Email");

  // 歷程完整：申請 → 補充 → 重新送審 → 核准 → 完成
  const done = listAllClaims(admin).find((x) => x.id === c.claim.id);
  assert.deepEqual(done.history.map((h) => h.to), ["PENDING", "NEED_INFO", "PENDING", "APPROVED", "COMPLETED"]);
  assert.equal(countByStatus(admin).COMPLETED >= 2, true);
});

test("整合：兩人同時認領，管理員核准並完成其中一人，另一人自動被通知未通過", () => {
  const studentC = { id: "u_student_c", role: "student", name: "測試學生 C" };
  const first = createClaim("i1", validClaim, studentB);
  const second = createClaim("i1", { ...validClaim, applicantName: "測試學生 C", studentId: "DEMO0003" }, studentC);
  assert.equal(first.ok && second.ok, true);
  transition(first.claim.id, "approve", admin);
  assert.throws(() => transition(second.claim.id, "approve", admin), /另一筆審核通過/);
  transition(first.claim.id, "complete", admin, { onsiteVerified: true });
  const loser = listClaimsForUser(studentC.id)[0];
  assert.equal(loser.status, S.REJECTED);
  assert.match(loser.adminNote, /已由他人完成領取/);
  assert.equal(listForUser(studentC.id)[0].type, "REJECTED");
  assert.equal(createClaim("i1", validClaim, { id: "u_student_d", role: "student" }).code, "RETURNED");
});

test("整合：下架物品後，公開出口與搜尋都看不到，申請不可建立；重新上架恢復", () => {
  assert.equal(searchPublicItems({ keyword: "短夾" }).length, 1);
  setItemHidden("i1", true, admin);
  assert.equal(searchPublicItems({ keyword: "短夾" }).length, 0);
  assert.equal(getLatestPublicItems(50).some((i) => i.id === "i1"), false);
  assert.equal(createClaim("i1", validClaim, studentB).code, "NOT_FOUND");
  setItemHidden("i1", false, admin);
  assert.equal(createClaim("i1", validClaim, studentB).ok, true);
});

test("整合：拾獲者與校外人士的權限邊界（刊登、認領、審核）", () => {
  const own = createItem(validItem({ finderEmail: "" }), visitor);
  assert.equal(own.ok, true, "校外人士可以刊登");
  assert.equal(createClaim(own.item.id, { ...validClaim, studentId: "" }, visitor).code, "OWN_ITEM", "不能認領自己的物品");
  const viaStudent = createClaim(own.item.id, validClaim, studentB);
  assert.equal(viaStudent.ok, true);
  assert.throws(() => transition(viaStudent.claim.id, "approve", visitor), /只有管理員/);
  assert.throws(() => getItemSecret(own.item.id, visitor));
  assert.throws(() => listAllClaims(studentA));
});

test("整合：登入 → 取得使用者 → 建立資料 → 登出，session 不影響資料", () => {
  assert.equal(currentUser(), null);
  assert.equal(login("student_b", "demo1234").ok, true);
  const me = currentUser();
  assert.equal(me.id, studentB.id);
  const r = createClaim("i1", validClaim, me);
  assert.equal(r.ok, true);
  logout();
  assert.equal(currentUser(), null);
  assert.equal(load(KEYS.claims).some((x) => x.id === r.claim.id), true, "登出後資料仍在");
  assert.equal(DEMO_USERS.every((u) => typeof u.password === "string"), true);
});

test("整合：資料持久化——重新讀取儲存層後資料不變，重置才會恢復種子", () => {
  const r = createItem(validItem({ name: "持久化測試物品" }), studentA);
  assert.equal(r.ok, true);
  const again = load(KEYS.items).find((i) => i.id === r.item.id);
  assert.equal(again.name, "持久化測試物品");
  assert.equal(listPublicItems().length, 23);
  resetDemoData();
  assert.equal(listPublicItems().length, 22);
  assert.equal(getPublicItem(r.item.id), null);
});

test("回歸測試：種子資料的公開狀態與統計不變（待認領 20、處理中 1、已領回 1）", () => {
  const counts = Object.values(statusMap()).reduce((m, s) => ((m[s] = (m[s] || 0) + 1), m), {});
  assert.deepEqual(counts, { [PUBLIC_STATUS.AVAILABLE]: 20, [PUBLIC_STATUS.PROCESSING]: 1, [PUBLIC_STATUS.RETURNED]: 1 });
  assert.equal(countByStatus(admin).ALL, 2);
  markAllRead(studentB.id);
  assert.equal(unreadCount(studentB.id), 0);
});

test("故障容錯：儲存層資料損毀（非 JSON）時不會丟出例外，改用預設值", () => {
  setBackend({ getItem: () => "{這不是 JSON", setItem() {}, removeItem() {} });
  assert.deepEqual(load(KEYS.claims, []), []);
  assert.equal(load(KEYS.items), null);
  assert.equal(currentUser(), null, "session 損毀時視為未登入");
  freshStore();
});
/** 有容量上限的儲存（模擬瀏覽器 localStorage 約 5MB 的配額） */
function quotaBackend(limitChars) {
  const map = new Map();
  const used = (skip) => [...map].reduce((n, [k, v]) => n + (k === skip ? 0 : k.length + v.length), 0);
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem(k, v) { if (used(k) + k.length + String(v).length > limitChars) throw new Error("QuotaExceededError"); map.set(k, String(v)); },
    removeItem: (k) => map.delete(k)
  };
}

test("容量測試：儲存空間不足時，刊登要嘛整筆成功，要嘛整筆失敗，不會留下只有公開資料的半筆物品", () => {
  // 先量出種子資料需要的空間，再試 0～1200 字元的額外空間，涵蓋「公開資料寫得進去、驗證特徵寫不進去」的所有情況
  const probe = quotaBackend(Infinity);
  setBackend(probe);
  resetDemoData();
  const seedSize = [...probe.map].reduce((n, [k, v]) => n + k.length + v.length, 0);

  let tried = 0, succeeded = 0, failed = 0;
  for (let extra = 0; extra <= 1200; extra += 7) {
    setBackend(quotaBackend(seedSize + extra));
    resetDemoData();
    const before = { items: load(KEYS.items).length, secrets: Object.keys(load(KEYS.secrets)).length };
    let threw = false;
    try { createItem(validItem({ name: "容量測試" + extra }), studentA); } catch { threw = true; }
    const after = { items: load(KEYS.items).length, secrets: Object.keys(load(KEYS.secrets)).length };
    tried++;
    if (threw) {
      failed++;
      assert.deepEqual(after, before, `額外空間 ${extra}：失敗後資料量應與失敗前相同`);
    } else {
      succeeded++;
      assert.deepEqual(after, { items: before.items + 1, secrets: before.secrets + 1 }, `額外空間 ${extra}：成功時兩份資料都要新增`);
    }
  }
  assert.ok(tried > 100 && succeeded > 0 && failed > 0, `應同時涵蓋成功與失敗（成功 ${succeeded}、失敗 ${failed}）`);
  freshStore();
});