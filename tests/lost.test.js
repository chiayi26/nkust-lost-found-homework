import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  validateLostForm, createLostReport, listLostReportsForUser, closeLostReport, listAllLostReports, LOST_LIMITS, UNKNOWN_CAMPUS
} from "../js/lost.js";
import { searchPublicItems } from "../js/items.js";
import { freshStore, studentA, studentB, admin, visitor } from "./helpers.js";

beforeEach(freshStore);

const valid = (o = {}) => ({
  name: "藍色水壺", category: "other", color: "藍色", campus: "燕巢校區", lostDate: "2026-06-10",
  location: "資訊大樓", description: "藍色保溫水壺，瓶蓋有點刮痕", ...o
});
const errs = (o, today = "2026-06-15") => validateLostForm(valid(o), today).errors;

test("遺失登記驗證：必填、字數邊界、日期、清單值", () => {
  const blank = validateLostForm({});
  for (const f of ["name", "category", "color", "campus", "lostDate", "location", "description"]) assert.ok(blank.errors[f], f);
  assert.equal(validateLostForm(valid(), "2026-06-15").ok, true);
  assert.equal(errs({ name: "名".repeat(20) }).name, undefined);
  assert.ok(errs({ name: "名".repeat(21) }).name);
  assert.equal(errs({ location: "地".repeat(30) }).location, undefined);
  assert.ok(errs({ location: "地".repeat(31) }).location);
  assert.equal(errs({ description: "字".repeat(100) }).description, undefined);
  assert.ok(errs({ description: "字".repeat(101) }).description);
  assert.equal(errs({ lostDate: "2026-06-15" }).lostDate, undefined, "今天合法");
  assert.ok(errs({ lostDate: "2026-06-16" }).lostDate, "明天不合法");
  assert.ok(errs({ lostDate: "2026/06/10" }).lostDate);
  assert.ok(errs({ category: "weapon" }).category);
  assert.ok(errs({ color: "彩虹" }).color);
  assert.ok(errs({ campus: "別的大學" }).campus);
  assert.equal(errs({ campus: UNKNOWN_CAMPUS }).campus, undefined, "校區可選「不確定」");
});

test("遺失登記不可填證件號碼、電話或 Email", () => {
  assert.ok(errs({ description: "學號 1112345678 的錢包" }).description);
  assert.ok(errs({ name: "請打 0912345678" }).name);
  assert.ok(errs({ location: "a@b.co" }).location);
});

test("建立遺失登記：需登入學生；管理員不行；上限 5 筆進行中", () => {
  assert.equal(createLostReport(valid(), null).code, "NOT_LOGGED_IN");
  assert.equal(createLostReport(valid(), admin).code, "NOT_STUDENT");
  assert.ok(createLostReport({}, studentA).errors.name);
  for (let i = 0; i < LOST_LIMITS.maxOpen; i++) assert.equal(createLostReport(valid({ name: "物品" + i }), studentA).ok, true);
  assert.equal(createLostReport(valid(), studentA).code, "LIMIT");
  assert.equal(createLostReport(valid(), visitor).ok, true, "校外人士可以登記");
});

test("只有登記人本人可以結案，結案後不占上限", () => {
  const r = createLostReport(valid(), studentA).report;
  assert.equal(closeLostReport(r.id, studentB).ok, false);
  assert.equal(closeLostReport(r.id, null).ok, false);
  assert.equal(closeLostReport(r.id, studentA).ok, true);
  assert.equal(closeLostReport(r.id, studentA).ok, false, "不能重複結案");
  assert.equal(listLostReportsForUser(studentA.id)[0].status, "closed");
});

test("隱私：遺失登記只有本人與管理員讀得到，且不會出現在公開搜尋", () => {
  const r = createLostReport(valid({ description: "刮痕在瓶蓋內側獨特ZX9" }), studentA).report;
  assert.equal(listLostReportsForUser(studentB.id).some((x) => x.id === r.id), false);
  assert.equal(searchPublicItems({ keyword: "ZX9" }).length, 0);
  assert.throws(() => listAllLostReports(studentB));
  assert.throws(() => listAllLostReports(null));
  assert.ok(listAllLostReports(admin).some((x) => x.id === r.id));
});