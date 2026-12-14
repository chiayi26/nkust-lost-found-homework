import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { scoreMatch, recommendFor, syncMatchesForUser, keywordSet, MATCH_WEIGHTS, MATCH_THRESHOLD, MAX_MATCHES } from "../js/matching.js";
import { createLostReport } from "../js/lost.js";
import { createItem, getItemRecord, setItemHidden } from "../js/items.js";
import { createClaim, transition } from "../js/claims.js";
import { listForUser, unreadCount } from "../js/notifications.js";
import { load, save, KEYS } from "../js/storage.js";
import { daysAgo } from "../js/data.js";
import { freshStore, studentA, studentB, admin, validItem } from "./helpers.js";

beforeEach(freshStore);

const item = (o = {}) => ({ id: "x", name: "黑色短夾", category: "wallet", color: "黑色", campus: "建工校區", location: "圖書館附近", foundDate: "2026-06-11", publicDesc: "黑色短夾，於圖書館附近拾獲。", ...o });
const lost = (o = {}) => ({ name: "黑色錢包", category: "wallet", color: "黑色", campus: "建工校區", lostDate: "2026-06-10", location: "圖書館", description: "黑色短夾，在圖書館不見", ...o });
const pts = (r, key) => r.reasons.find((x) => x.key === key)?.points ?? 0;

test("權重總和為 100", () => {
  assert.equal(Object.values(MATCH_WEIGHTS).reduce((a, b) => a + b, 0), 100);
});

test("完全相符得高分，且每項都有原因", () => {
  const r = scoreMatch(lost(), item());
  assert.ok(r.score >= 90, String(r.score));
  assert.deepEqual(r.reasons.map((x) => x.key).sort(), ["campus", "category", "color", "date", "keyword"]);
  for (const x of r.reasons) assert.match(x.text, /\S/);
  assert.equal(r.notes.length, 0);
});

test("類別：相同 30、其中一方為「其他」15、不同 0（並說明未符合）", () => {
  assert.equal(pts(scoreMatch(lost(), item()), "category"), 30);
  assert.equal(pts(scoreMatch(lost({ category: "other" }), item()), "category"), 15);
  const diff = scoreMatch(lost({ category: "key" }), item());
  assert.equal(pts(diff, "category"), 0);
  assert.ok(diff.notes.some((n) => n.includes("類別不同")));
});

test("校區：相同 20、不確定 10、不同 0", () => {
  assert.equal(pts(scoreMatch(lost(), item()), "campus"), 20);
  assert.equal(pts(scoreMatch(lost({ campus: "不確定" }), item()), "campus"), 10);
  const diff = scoreMatch(lost({ campus: "旗津校區" }), item());
  assert.equal(pts(diff, "campus"), 0);
  assert.ok(diff.notes.some((n) => n.includes("校區不同")));
});

test("日期：當天到 3 天 20、4–7 天 15、8–14 天 10、15–30 天 5、超過或拾獲日早於遺失日 0", () => {
  const at = (found) => pts(scoreMatch(lost({ lostDate: "2026-06-10" }), item({ foundDate: found })), "date");
  assert.equal(at("2026-06-10"), 20);
  assert.equal(at("2026-06-13"), 20);
  assert.equal(at("2026-06-14"), 15);
  assert.equal(at("2026-06-17"), 15);
  assert.equal(at("2026-06-18"), 10);
  assert.equal(at("2026-06-24"), 10);
  assert.equal(at("2026-06-25"), 5);
  assert.equal(at("2026-07-10"), 5);
  assert.equal(at("2026-07-11"), 0);
  assert.equal(at("2026-06-09"), 5, "早 1 天：可能是日期記不清，給 5 分");
  assert.equal(at("2026-06-07"), 5, "早 3 天：仍在容許範圍");
  assert.equal(at("2026-06-06"), 0, "早 4 天：不給分");
  const early = scoreMatch(lost(), item({ foundDate: "2026-06-01" }));
  assert.ok(early.notes.some((n) => n.includes("早於")));
});

test("顏色：相同 15、多色或其他 6、不同 0", () => {
  assert.equal(pts(scoreMatch(lost(), item()), "color"), 15);
  assert.equal(pts(scoreMatch(lost({ color: "多色" }), item()), "color"), 6);
  assert.equal(pts(scoreMatch(lost(), item({ color: "其他" })), "color"), 6);
  assert.equal(pts(scoreMatch(lost({ color: "紅色" }), item()), "color"), 0);
});

test("關鍵字：二連詞相符、顏色與贅詞不重複計分、3 組以上拿滿分", () => {
  const set = keywordSet("黑色短夾，於圖書館附近拾獲。");
  assert.ok(set.has("短夾") && set.has("圖書") && set.has("書館"));
  assert.equal(set.has("黑色"), false, "顏色不算關鍵字");
  assert.equal(set.has("拾獲"), false, "贅詞不算關鍵字");
  const r = scoreMatch(lost(), item());
  assert.equal(pts(r, "keyword"), 15);
  assert.match(r.reasons.find((x) => x.key === "keyword").text, /短夾/);
  const none = scoreMatch(lost({ name: "雨傘", description: "長柄傘", location: "體育館" }), item());
  assert.equal(pts(none, "keyword"), 0);
});

test("門檻：只有符合度 >= 50 才推薦，且依分數排序、最多 5 筆", () => {
  const report = { id: "r", ownerId: "someone", ...lost({ lostDate: daysAgo(2) }) };
  const recs = recommendFor(report);
  assert.ok(recs.length >= 1 && recs.length <= MAX_MATCHES);
  assert.equal(recs[0].item.id, "i1", "黑色短夾應排第一");
  assert.ok(recs.every((r) => r.score >= MATCH_THRESHOLD));
  assert.deepEqual(recs.map((r) => r.score), [...recs.map((r) => r.score)].sort((a, b) => b - a));
  const unrelated = recommendFor({ id: "r2", ownerId: "someone", ...lost({ category: "key", color: "紅色", campus: "旗津校區", name: "鑰匙", description: "紅色鑰匙", location: "海邊", lostDate: "2025-01-01" }) });
  assert.equal(unrelated.length, 0);
});

test("防冒領：配對只看公開欄位，驗證特徵相同也不會加分", () => {
  const secretWords = "獨特紅色細線與便條紙加油";
  const a = scoreMatch(lost({ name: "雨傘", category: "other", description: secretWords, location: "別處" }), item({ id: "x", name: "雨傘", category: "other" }));
  const b = scoreMatch(lost({ name: "雨傘", category: "other", description: "完全不同的描述", location: "別處" }), item({ id: "x", name: "雨傘", category: "other" }));
  // i1 的驗證特徵含「便條紙」「紅色細線」：登記人寫出這些字，不應讓 i1 的分數變高
  const base = scoreMatch(lost({ description: "黑色短夾" }), item({ id: "i1" }));
  const withSecret = scoreMatch(lost({ description: "黑色短夾 便條紙 紅色細線 加油" }), item({ id: "i1" }));
  assert.equal(withSecret.score, base.score);
  assert.equal(a.score, b.score);
});

test("不推薦已領回、已下架、自己拾獲的物品", () => {
  const owner = { id: "u_student_a", role: "student" };
  const mine = createItem(validItem({ name: "黑色長夾", category: "wallet", color: "黑色", campus: "建工校區", foundDate: daysAgo(1), publicDesc: "黑色長夾，於圖書館拾獲。", location: "圖書館" }), owner);
  assert.equal(mine.ok, true);
  const report = { id: "r", ownerId: owner.id, ...lost({ lostDate: daysAgo(2) }) };
  assert.equal(recommendFor(report).some((r) => r.item.id === mine.item.id), false, "不推薦自己拾獲的");
  const other = { ...report, ownerId: studentB.id };
  assert.equal(recommendFor(other).some((r) => r.item.id === mine.item.id), true);
  // 已領回
  const c = createClaim(mine.item.id, { applicantName: "B", studentId: "DEMO0002", email: "b@example.com", description: "黑色長夾，內有一張咖啡集點卡和一張發票。", agreeOnsite: true }, studentB);
  assert.equal(c.ok, true, JSON.stringify(c.errors));
  transition(c.claim.id, "approve", admin);
  transition(c.claim.id, "complete", admin, { onsiteVerified: true });
  assert.equal(recommendFor(other).some((r) => r.item.id === mine.item.id), false, "已領回不推薦");
  // 已下架
  assert.equal(recommendFor(other).some((r) => r.item.id === "i1"), true);
  setItemHidden("i1", true, admin);
  assert.equal(recommendFor(other).some((r) => r.item.id === "i1"), false, "已下架不推薦");
});

test("通知整合：配對後產生一則通知，包含配對原因與提醒，不含驗證特徵與 Email", () => {
  const before = unreadCount(studentB.id);
  const n = syncMatchesForUser(studentB.id); // 種子中學生 B 已有一筆遺失登記（黑色錢包）
  assert.ok(n >= 1);
  const notes = listForUser(studentB.id).filter((x) => x.type === "MATCH");
  assert.ok(notes.length >= 1);
  const first = notes.find((x) => x.itemId === "i1");
  assert.ok(first, "應通知黑色短夾");
  assert.match(first.title, /可能是你遺失/);
  assert.match(first.body, /符合度 \d+%/);
  assert.match(first.body, /類別相同/);
  assert.match(first.body, /不代表就是你的物品/);
  for (const secret of ["便條紙", "紅色細線", "咖啡集點卡", "@"]) assert.equal(first.body.includes(secret), false, secret);
  assert.equal(unreadCount(studentB.id), before + n);
});

test("同一組配對只通知一次；新刊登的拾獲物品會在下次同步時通知", () => {
  syncMatchesForUser(studentB.id);
  const count = listForUser(studentB.id).filter((x) => x.type === "MATCH").length;
  assert.equal(syncMatchesForUser(studentB.id), 0);
  assert.equal(listForUser(studentB.id).filter((x) => x.type === "MATCH").length, count);
  const posted = createItem(validItem({ name: "黑色皮夾", category: "wallet", color: "黑色", campus: "建工校區", foundDate: daysAgo(1), publicDesc: "黑色皮夾，於圖書館附近拾獲。", location: "圖書館附近" }), studentA);
  assert.equal(posted.ok, true);
  assert.equal(syncMatchesForUser(studentB.id), 1);
  assert.equal(listForUser(studentB.id).filter((x) => x.type === "MATCH").length, count + 1);
});

test("沒有遺失登記或已結案的使用者不會收到配對通知", () => {
  assert.equal(syncMatchesForUser(studentA.id), 0);
  const lostList = load(KEYS.lost);
  lostList[0].status = "closed";
  save(KEYS.lost, lostList);
  assert.equal(syncMatchesForUser(studentB.id), 0);
  assert.equal(getItemRecord("i1").id, "i1");
});
test("效能：2000 筆物品、5 筆遺失登記的配對在 1 秒內完成", () => {
  const items = Array.from({ length: 2000 }, (_, i) => ({
    id: "p" + i, name: "物品" + i, category: ["3c", "wallet", "id", "other"][i % 4], color: ["黑色", "白色", "藍色"][i % 3],
    campus: ["建工校區", "燕巢校區"][i % 2], location: "地點" + (i % 50), foundDate: daysAgo(i % 10), publicDesc: "描述" + i,
    photo: null, finderId: "u_student_a", hidden: false, createdAt: new Date().toISOString()
  }));
  save(KEYS.items, items);
  const t = performance.now();
  for (let i = 0; i < 5; i++) recommendFor({ id: "r" + i, ownerId: "u_student_b", name: "黑色錢包", category: "wallet", color: "黑色", campus: "建工校區", lostDate: daysAgo(3), location: "地點1", description: "黑色皮夾" });
  const ms = performance.now() - t;
  assert.ok(ms < 1000, `5 筆配對花了 ${Math.round(ms)} ms`);
});
test("使用者用表單預設的「今天」登記遺失，昨天或前幾天撿到的相符物品仍會被推薦", () => {
  const base = { id: "r", ownerId: "someone", name: "黑色錢包", category: "wallet", color: "黑色", campus: "建工校區", location: "圖書館", description: "黑色短夾" };
  const today = recommendFor({ ...base, lostDate: daysAgo(0) });
  assert.equal(today[0]?.item.id, "i1", "遺失日是今天，黑色短夾（昨天拾獲）要被推薦");
  assert.ok(today[0].reasons.some((r) => r.key === "date" && r.text.includes("早 1 天")), "並說明日期差一天");
  assert.ok(today[0].score >= 80, String(today[0].score));
  // 容許誤差之外（早 4 天以上）才排除
  assert.equal(recommendFor({ ...base, name: "耳機", category: "3c", color: "白色", campus: "燕巢校區", description: "耳機盒", location: "資訊大樓", lostDate: daysAgo(0) }).some((r) => r.item.id === "i2"), true, "早 2 天可以");
  assert.equal(recommendFor({ ...base, name: "耳機", category: "3c", color: "白色", campus: "燕巢校區", description: "耳機盒", location: "資訊大樓", lostDate: daysAgo(-3) }).some((r) => r.item.id === "i2"), false, "早 5 天不行");
});

test("拾獲日期比遺失日期早太多的物品不會被推薦，即使其他條件都符合", () => {
  // 「其他」類別（15）＋同校區（20）＋同顏色（15）＋關鍵字「眼鏡」已達門檻，但物品在遺失日之前就被撿到
  const report = { id: "r", ownerId: "someone", name: "眼鏡", category: "wallet", color: "黑色", campus: "建工校區", lostDate: daysAgo(2), location: "圖書館", description: "黑框眼鏡" };
  const early = { id: "i22", name: "黑色眼鏡盒", category: "other", color: "黑色", campus: "建工校區", location: "工學院中庭", foundDate: daysAgo(23), publicDesc: "黑色眼鏡盒" };
  assert.ok(scoreMatch(report, early).score >= MATCH_THRESHOLD, "單看分數會達到門檻");
  assert.equal(recommendFor(report).some((r) => r.item.id === "i22"), false, "但不會被推薦");
  assert.equal(recommendFor({ ...report, lostDate: daysAgo(30) }).some((r) => r.item.id === "i22"), true, "遺失日改成更早，同一件物品就可以被推薦");
});