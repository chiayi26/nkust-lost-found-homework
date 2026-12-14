import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  toPublicItem, getItemRecord, getLatestPublicItems, searchPublicItems, derivePublicStatus, PUBLIC_STATUS,
  detectSensitiveText, validateItemForm, createItem, getItemSecret, setItemHidden, listPublicItems
} from "../js/items.js";
import { load, KEYS } from "../js/storage.js";
import { escapeHtml } from "../js/utils.js";
import { freshStore, studentA, studentB, admin, validItem } from "./helpers.js";

beforeEach(freshStore);

test("toPublicItem 不輸出 secret 與 finderId", () => {
  const pub = toPublicItem({ ...getItemRecord("i1"), secret: { marks: "x" } });
  assert.equal("secret" in pub, false);
  assert.equal("finderId" in pub, false);
  assert.equal(pub.name, "黑色短夾");
});

test("toPublicItem 會丟棄不是 data:image 的照片", () => {
  assert.equal(toPublicItem({ id: "x", photo: "javascript:alert(1)" }).photo, null);
});

test("escapeHtml 會轉義 HTML 特殊字元", () => {
  assert.equal(escapeHtml('<script>alert("x")</script>'), "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
});

test("最新物品依拾獲日期排序並限制筆數", () => {
  const latest = getLatestPublicItems(3);
  assert.deepEqual(latest.map((i) => i.id), ["i1", "i2", "i3"]);
});

test("用非公開驗證特徵的文字搜尋，結果為 0 筆", () => {
  for (const kw of ["便條紙", "星星貼紙", "小貓", "薄荷糖", "紫色書籤", "魚形吊飾", "AirX", "7Q"]) {
    assert.equal(searchPublicItems({ keyword: kw }).length, 0, `「${kw}」不應搜尋到結果`);
  }
});

test("依名稱、地點、類別名稱搜尋公開欄位", () => {
  assert.deepEqual(searchPublicItems({ keyword: "短夾" }).map((i) => i.id), ["i1"]);
  assert.deepEqual(searchPublicItems({ keyword: "圖書館" }).map((i) => i.id), ["i1"]);
  assert.equal(searchPublicItems({ keyword: "3C" }).length, 4);
});

test("類別、校區與關鍵字可以組合，英文不分大小寫", () => {
  assert.deepEqual(searchPublicItems({ category: "3c", campus: "建工校區" }).map((i) => i.id), ["i8"]);
  assert.deepEqual(searchPublicItems({ category: "3c", keyword: "耳機" }).map((i) => i.id), ["i2"]);
  assert.equal(searchPublicItems({ keyword: "3c" }).length, 4);
  assert.equal(searchPublicItems({ category: "wallet", keyword: "耳機" }).length, 0);
});

test("已下架物品不出現在公開列表與搜尋", () => {
  setItemHidden("i1", true, admin);
  assert.equal(searchPublicItems({ keyword: "短夾" }).length, 0);
  assert.equal(listPublicItems().some((i) => i.id === "i1"), false);
});

test("derivePublicStatus：待認領、認領處理中、已領回", () => {
  assert.equal(derivePublicStatus("i1"), PUBLIC_STATUS.AVAILABLE);
  assert.equal(derivePublicStatus("i5"), PUBLIC_STATUS.PROCESSING); // 種子：待審核申請
  assert.equal(derivePublicStatus("i7"), PUBLIC_STATUS.RETURNED); // 種子：已完成領取
  assert.equal(derivePublicStatus("i1", [{ itemId: "i1", status: "REJECTED" }]), PUBLIC_STATUS.AVAILABLE);
  assert.equal(derivePublicStatus("i1", [{ itemId: "i1", status: "APPROVED" }]), PUBLIC_STATUS.PROCESSING);
});

test("detectSensitiveText 偵測號碼、Email、手機（含全形）", () => {
  assert.ok(detectSensitiveText("學號 1112345678").length);
  assert.ok(detectSensitiveText("聯絡 demo@example.com").length);
  assert.ok(detectSensitiveText("電話 0912-345-678").length);
  assert.ok(detectSensitiveText("卡號１２３４５６７８").length);
  assert.equal(detectSensitiveText("黑色短夾，於圖書館附近拾獲。").length, 0);
});

test("刊登驗證：缺必填、超過字數、含個資、未來日期、缺驗證特徵", () => {
  const blank = validateItemForm({});
  for (const f of ["name", "category", "color", "campus", "location", "foundDate", "publicDesc", "secret"]) {
    assert.ok(blank.errors[f], `應檢查 ${f}`);
  }
  assert.ok(validateItemForm(validItem({ publicDesc: "很".repeat(51) })).errors.publicDesc);
  assert.ok(validateItemForm(validItem({ publicDesc: "請打 0912345678" })).errors.publicDesc);
  assert.ok(validateItemForm(validItem({ publicDesc: "寄到 demo@example.com" })).errors.publicDesc);
  assert.ok(validateItemForm(validItem({ foundDate: "2026-06-02" }), "2026-06-01").errors.foundDate);
  assert.ok(validateItemForm(validItem({ secret: { marks: "", contents: " ", other: "" } })).errors.secret);
  assert.equal(validateItemForm(validItem()).ok, true);
});

test("敏感類別上傳照片必須勾選確認", () => {
  const photo = "data:image/jpeg;base64,AAAA";
  assert.ok(validateItemForm(validItem({ category: "wallet", photo })).errors.photo);
  assert.equal(validateItemForm(validItem({ category: "wallet", photo, photoConfirmed: true })).ok, true);
  assert.equal(validateItemForm(validItem({ category: "other", photo })).ok, true);
});

test("合法資料可以建立物品，驗證特徵只存在 lf_secrets", () => {
  assert.equal(createItem(validItem(), null).ok, false);
  const r = createItem(validItem(), studentB);
  assert.equal(r.ok, true);
  assert.equal("secret" in r.item, false);
  const stored = load(KEYS.items).find((i) => i.id === r.item.id);
  assert.equal(stored.finderId, studentB.id);
  assert.equal("secret" in stored, false);
  assert.equal(load(KEYS.secrets)[r.item.id].marks, "傘柄有藍色膠帶");
  assert.equal(searchPublicItems({ keyword: "藍色膠帶" }).length, 0);
});

test("只有管理員可以讀取驗證特徵與下架物品", () => {
  assert.throws(() => getItemSecret("i1", studentA));
  assert.throws(() => getItemSecret("i1", null));
  assert.throws(() => setItemHidden("i1", true, studentA));
  assert.ok(getItemSecret("i1", admin).marks.includes("便條紙"));
});

test("五個校區都有物品，且依校區篩選只回傳該校區", () => {
  const campuses = ["第一校區", "建工校區", "燕巢校區", "楠梓校區", "旗津校區"];
  let total = 0;
  for (const campus of campuses) {
    const r = searchPublicItems({ campus });
    assert.ok(r.length >= 3, `${campus} 至少 3 筆`);
    assert.ok(r.every((i) => i.campus === campus));
    total += r.length;
  }
  assert.equal(total, listPublicItems().length);
  assert.equal(searchPublicItems({ campus: "旗津校區", category: "3c" }).length, 1);
});

test("校外人士可以刊登拾獲物品，但仍必須選擇高科大校區", async () => {
  const { visitor } = await import("./helpers.js");
  assert.equal(createItem(validItem(), visitor).ok, true);
  const bad = validateItemForm(validItem({ campus: "其他大學" }));
  assert.ok(bad.errors.campus);
  assert.throws(() => getItemSecret("i1", visitor));
});

test("拾獲者 Email：選填、格式檢查，存在非公開資料，只有管理員讀得到，搜尋不到", () => {
  assert.ok(validateItemForm(validItem({ finderEmail: "not-an-email" })).errors.finderEmail);
  assert.equal(validateItemForm(validItem({ finderEmail: "" })).ok, true);
  const r = createItem(validItem({ finderEmail: "Finder@Example.com" }), studentB);
  assert.equal(r.ok, true);
  assert.equal(JSON.stringify(r.item).includes("example.com"), false);
  assert.equal(load(KEYS.items).some((i) => JSON.stringify(i).includes("example.com")), false);
  assert.equal(getItemSecret(r.item.id, admin).finderEmail, "finder@example.com");
  assert.throws(() => getItemSecret(r.item.id, studentA));
  assert.equal(searchPublicItems({ keyword: "finder@example.com" }).length, 0);
});

test("公開欄位仍然不能填 Email", () => {
  assert.ok(validateItemForm(validItem({ publicDesc: "請寫信給 me@example.com" })).errors.publicDesc);
});
/* ---------- 進階篩選與排序 ---------- */
const ids = (list) => list.map((i) => i.id);

test("顏色篩選：黑色 6 件；與類別、校區可組合", () => {
  assert.equal(searchPublicItems({ color: "黑色" }).length, 6);
  assert.deepEqual(ids(searchPublicItems({ color: "黑色", campus: "建工校區", category: "3c" })), ["i8"]);
  assert.equal(searchPublicItems({ color: "不存在的顏色" }).length, 0);
});

test("拾獲日期區間：含起訖當天；只填起或只填迄；格式錯誤會被忽略", async () => {
  const { daysAgo } = await import("../js/data.js");
  assert.deepEqual(ids(searchPublicItems({ dateFrom: daysAgo(3), dateTo: daysAgo(1) })), ["i1", "i2", "i3"]);
  assert.deepEqual(ids(searchPublicItems({ dateFrom: daysAgo(2) })), ["i1", "i2"]);
  assert.equal(searchPublicItems({ dateTo: daysAgo(23) }).length, 1, "只有 23 天前的黑色眼鏡盒");
  assert.equal(searchPublicItems({ dateTo: daysAgo(22) }).length, 2, "迄日當天（22 天前）也包含在內");
  assert.equal(searchPublicItems({ dateFrom: daysAgo(1), dateTo: daysAgo(1) }).length, 1, "起訖同一天");
  assert.equal(searchPublicItems({ dateFrom: daysAgo(1), dateTo: daysAgo(5) }).length, 0, "起日晚於迄日沒有結果");
  assert.equal(searchPublicItems({ dateFrom: "2026/01/01", dateTo: "abc" }).length, 22, "格式錯誤的日期條件被忽略");
});

test("認領狀態篩選：待認領 20、認領處理中 1、已領回 1；無效狀態被忽略", () => {
  assert.equal(searchPublicItems({ status: "待認領" }).length, 20);
  assert.deepEqual(ids(searchPublicItems({ status: "認領處理中" })), ["i5"]);
  assert.deepEqual(ids(searchPublicItems({ status: "已領回" })), ["i7"]);
  assert.equal(searchPublicItems({ status: "亂填" }).length, 22);
});

test("認領狀態會隨審核流程改變篩選結果", async () => {
  const { createClaim, transition } = await import("../js/claims.js");
  const { validClaim } = await import("./helpers.js");
  const c = createClaim("i1", validClaim, studentB);
  assert.equal(searchPublicItems({ status: "認領處理中" }).some((i) => i.id === "i1"), true);
  transition(c.claim.id, "reject", admin, { note: "不符" });
  assert.equal(searchPublicItems({ status: "待認領" }).some((i) => i.id === "i1"), true, "被拒絕後回到待認領");
});

test("排序：最新、最早、名稱；同條件下結果數量一致", () => {
  const newest = searchPublicItems({ sort: "newest" });
  const oldest = searchPublicItems({ sort: "oldest" });
  const byName = searchPublicItems({ sort: "name" });
  assert.equal(newest[0].id, "i1");
  assert.equal(oldest[0].id, "i22");
  assert.deepEqual(ids(oldest), [...ids(newest)].reverse());
  assert.equal(byName.length, 22);
  const names = byName.map((i) => i.name);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, "zh-Hant")));
  assert.deepEqual(ids(searchPublicItems({ sort: "不存在" })), ids(newest), "無效排序改用最新");
});

test("篩選與排序不會洩漏或比對驗證特徵", () => {
  for (const kw of ["便條紙", "AirX", "紅色細線"]) {
    assert.equal(searchPublicItems({ keyword: kw, color: "黑色", sort: "name", status: "待認領" }).length, 0);
  }
  assert.ok(searchPublicItems({ sort: "name" }).every((i) => !("secret" in i) && !("finderId" in i)));
});