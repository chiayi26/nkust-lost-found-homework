import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { computeStats, OVERDUE_DAYS } from "../js/stats.js";
import { createClaim, transition } from "../js/claims.js";
import { setItemHidden } from "../js/items.js";
import { load, save, KEYS } from "../js/storage.js";
import { freshStore, studentB, admin, visitor, validClaim } from "./helpers.js";

beforeEach(freshStore);

test("只有管理員可以取得統計", () => {
  for (const who of [null, undefined, studentB, visitor, { role: "ADMIN" }]) assert.throws(() => computeStats(who), /權限不足/);
  assert.ok(computeStats(admin));
});

test("種子資料的統計數字", () => {
  const s = computeStats(admin);
  assert.equal(s.totalItems, 22);
  assert.deepEqual(s.byStatus, { available: 20, processing: 1, returned: 1 });
  assert.equal(s.claims.counts.ALL, 2);
  assert.equal(s.claims.counts.PENDING, 1);
  assert.equal(s.claims.counts.COMPLETED, 1);
  assert.equal(s.claims.decided, 1);
  assert.equal(s.claims.successRate, 100);
  assert.equal(s.returnRate, 4.5);
  assert.equal(s.lost.open, 1);
  assert.equal(s.pendingForAdmin, 1);
});

test("各校區統計：5 個校區都有、總和等於物品數、狀態加總正確", () => {
  const s = computeStats(admin);
  assert.deepEqual(s.byCampus.map((c) => c.campus), ["建工校區", "燕巢校區", "第一校區", "楠梓校區", "旗津校區"]);
  assert.equal(s.byCampus.reduce((n, c) => n + c.total, 0), s.totalItems);
  for (const c of s.byCampus) assert.equal(c.available + c.processing + c.returned, c.total, c.campus);
  assert.equal(s.byCampus.find((c) => c.campus === "第一校區").returned, 1, "保溫瓶已領回（第一校區）");
});

test("分類排行：由多到少、7 類都列出、名次連續", () => {
  const s = computeStats(admin);
  assert.equal(s.byCategory.length, 7);
  assert.deepEqual(s.byCategory.map((c) => c.rank), [1, 2, 3, 4, 5, 6, 7]);
  const counts = s.byCategory.map((c) => c.count);
  assert.deepEqual(counts, [...counts].sort((a, b) => b - a));
  assert.equal(s.byCategory.reduce((n, c) => n + c.count, 0), s.totalItems);
  assert.equal(s.byCategory[0].name, "其他");
  assert.equal(s.byCategory[0].count, 5);
  assert.equal(s.byCategory[1].name, "3C 產品", "3C 4 件排第二");
  assert.equal(s.byCategory[1].count, 4);
});

test("認領成功率 = 已完成領取 ÷（已完成領取 + 審核未通過）；沒有結案案件時為 null", () => {
  const c = createClaim("i1", validClaim, studentB);
  transition(c.claim.id, "reject", admin, { note: "描述不符" });
  let s = computeStats(admin);
  assert.equal(s.claims.decided, 2);
  assert.equal(s.claims.successRate, 50);
  const claims = load(KEYS.claims).filter((x) => x.status === "PENDING");
  save(KEYS.claims, claims);
  s = computeStats(admin);
  assert.equal(s.claims.decided, 0);
  assert.equal(s.claims.successRate, null);
});

test("待處理案件：包含待審核、已核准待領取、等待補充；管理員要處理的排前面；逾期標示", () => {
  const a = createClaim("i1", validClaim, studentB);
  const b = createClaim("i2", validClaim, studentB);
  const d = createClaim("i3", validClaim, studentB);
  transition(b.claim.id, "approve", admin);
  transition(d.claim.id, "request_info", admin, { note: "補充" });
  const s = computeStats(admin, new Date(Date.now() + (OVERDUE_DAYS + 1) * 86400000));
  const byId = Object.fromEntries(s.pending.map((p) => [p.claimId, p]));
  assert.equal(byId[a.claim.id].waitingFor, "admin");
  assert.equal(byId[b.claim.id].statusLabel, "審核通過");
  assert.equal(byId[d.claim.id].waitingFor, "claimant");
  assert.ok(s.pending.every((p) => p.overdue), "超過 3 天都逾期");
  const firstClaimant = s.pending.findIndex((p) => p.waitingFor === "claimant");
  const lastAdmin = s.pending.map((p) => p.waitingFor).lastIndexOf("admin");
  assert.ok(lastAdmin < firstClaimant, "管理員要處理的排在前面");
  const fresh = computeStats(admin);
  assert.ok(fresh.pending.every((p) => !p.overdue), "剛建立的不逾期");
  assert.equal(s.claims.counts.ALL, 5);
});

test("下架的物品不計入統計；平均處理天數", () => {
  setItemHidden("i1", true, admin);
  const s = computeStats(admin);
  assert.equal(s.totalItems, 21);
  assert.equal(s.hiddenItems, 1);
  assert.equal(s.claims.avgDaysToComplete, 2.3, "種子：申請後約 2.25 天完成領取，四捨五入到小數 1 位");
});