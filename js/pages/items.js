import { mountLayout, renderItemCard, emptyState, escapeHtml, params } from "../ui.js";
import { searchPublicItems, statusMap, categoryName, SORT_OPTIONS, PUBLIC_STATUS } from "../items.js";
import { CATEGORIES, CAMPUSES, COLORS } from "../data.js";

mountLayout("items");

const form = document.getElementById("filter-form");
const $ = (id) => document.getElementById(id);
const qInput = $("f-q");
const catSelect = $("f-category");
const campusSelect = $("f-campus");
const colorSelect = $("f-color");
const fromInput = $("f-from");
const toInput = $("f-to");
const statusSelect = $("f-status");
const sortSelect = $("f-sort");
const chips = $("cat-chips");
const campusChips = $("campus-chips");
const grid = $("result-grid");
const countEl = $("result-count");
const moreBox = $("more-filters");

catSelect.insertAdjacentHTML("beforeend", CATEGORIES.map((c) => `<option value="${c.id}">${c.icon} ${c.name}</option>`).join(""));
campusSelect.insertAdjacentHTML("beforeend", CAMPUSES.map((c) => `<option value="${c}">${c}</option>`).join(""));
colorSelect.insertAdjacentHTML("beforeend", COLORS.map((c) => `<option value="${c}">${c}</option>`).join(""));
statusSelect.insertAdjacentHTML("beforeend", Object.values(PUBLIC_STATUS).map((s) => `<option value="${s}">${s}</option>`).join(""));
sortSelect.innerHTML = Object.entries(SORT_OPTIONS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("");

// 從網址帶入條件（首頁搜尋框、類別入口、分享連結）
const p = params();
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
qInput.value = p.get("q") || "";
if (CATEGORIES.some((c) => c.id === p.get("category"))) catSelect.value = p.get("category");
if (CAMPUSES.includes(p.get("campus"))) campusSelect.value = p.get("campus");
if (COLORS.includes(p.get("color"))) colorSelect.value = p.get("color");
if (DATE_RE.test(p.get("from") || "")) fromInput.value = p.get("from");
if (DATE_RE.test(p.get("to") || "")) toInput.value = p.get("to");
if (Object.values(PUBLIC_STATUS).includes(p.get("status"))) statusSelect.value = p.get("status");
if (Object.keys(SORT_OPTIONS).includes(p.get("sort"))) sortSelect.value = p.get("sort");

const filters = () => ({
  keyword: qInput.value,
  category: catSelect.value,
  campus: campusSelect.value,
  color: colorSelect.value,
  dateFrom: fromInput.value,
  dateTo: toInput.value,
  status: statusSelect.value,
  sort: sortSelect.value
});

function renderChips() {
  const all = [{ id: "", name: "全部", icon: "✨" }, ...CATEGORIES];
  chips.innerHTML = all.map((c) =>
    `<button type="button" class="chip-btn ${catSelect.value === c.id ? "active" : ""}" data-cat="${c.id}" aria-pressed="${catSelect.value === c.id}">${c.icon} ${c.name}</button>`
  ).join("");
}

/** 校區快速篩選：件數依目前其他條件計算（只用公開資料） */
function renderCampusChips() {
  const base = { ...filters(), campus: "" };
  const counts = {};
  for (const it of searchPublicItems(base)) counts[it.campus] = (counts[it.campus] || 0) + 1;
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const all = [{ id: "", name: "全部校區", n: total }, ...CAMPUSES.map((c) => ({ id: c, name: c, n: counts[c] || 0 }))];
  campusChips.innerHTML = all.map((c) =>
    `<button type="button" class="chip-btn ${campusSelect.value === c.id ? "active" : ""}" data-campus="${escapeHtml(c.id)}" aria-pressed="${campusSelect.value === c.id}">🏫 ${escapeHtml(c.name)}（${c.n}）</button>`
  ).join("");
}

function syncUrl() {
  const f = filters();
  const q = new URLSearchParams();
  if (f.keyword.trim()) q.set("q", f.keyword.trim());
  if (f.category) q.set("category", f.category);
  if (f.campus) q.set("campus", f.campus);
  if (f.color) q.set("color", f.color);
  if (f.dateFrom) q.set("from", f.dateFrom);
  if (f.dateTo) q.set("to", f.dateTo);
  if (f.status) q.set("status", f.status);
  if (f.sort !== "newest") q.set("sort", f.sort);
  const s = q.toString();
  history.replaceState(null, "", s ? `items.html?${s}` : "items.html");
}

/** 「更多篩選」裡有幾個條件正在使用中 */
function updateMoreBadge() {
  const n = [colorSelect.value, fromInput.value, toInput.value, statusSelect.value].filter(Boolean).length;
  $("more-count").textContent = n;
  $("more-count").hidden = n === 0;
  if (n) moreBox.open = true;
}

function render() {
  // 日期區間：起不可晚於迄
  const bad = fromInput.value && toInput.value && fromInput.value > toInput.value;
  $("err-range").textContent = bad ? "拾獲日期的「起」不能晚於「迄」，已暫時忽略日期條件" : "";
  const f = filters();
  if (bad) { f.dateFrom = ""; f.dateTo = ""; }

  const results = searchPublicItems(f);
  const statuses = statusMap();
  const parts = [];
  if (f.keyword.trim()) parts.push(`關鍵字「${escapeHtml(f.keyword.trim())}」`);
  if (f.category) parts.push(escapeHtml(categoryName(f.category)));
  if (f.campus) parts.push(escapeHtml(f.campus));
  if (f.color) parts.push(escapeHtml(f.color));
  if (f.dateFrom || f.dateTo) parts.push(`${escapeHtml(f.dateFrom || "不限")} ～ ${escapeHtml(f.dateTo || "不限")}`);
  if (f.status) parts.push(escapeHtml(f.status));
  countEl.innerHTML = `${parts.length ? parts.join("・") + "：" : ""}共 <strong>${results.length}</strong> 件物品`;
  grid.innerHTML = results.length
    ? results.map((it) => renderItemCard(it, statuses[it.id])).join("")
    : emptyState("🔍", "找不到符合條件的物品", "試試放寬篩選條件，或登記遺失物品，之後有人撿到類似的會通知你。", '<a class="btn btn-accent" href="lost.html">登記遺失物品</a>');
  renderChips();
  renderCampusChips();
  updateMoreBadge();
  syncUrl();
}

let timer;
qInput.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(render, 200); });
for (const el of [catSelect, campusSelect, colorSelect, fromInput, toInput, statusSelect, sortSelect]) el.addEventListener("change", render);
form.addEventListener("submit", (e) => { e.preventDefault(); render(); });
$("f-clear").addEventListener("click", () => {
  form.reset();
  sortSelect.value = "newest";
  render();
  qInput.focus();
});
campusChips.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-campus]");
  if (!btn) return;
  campusSelect.value = btn.dataset.campus;
  render();
});
chips.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-cat]");
  if (!btn) return;
  catSelect.value = btn.dataset.cat;
  render();
});

// 電腦版預設展開「更多篩選」；手機版收合，有條件時才展開
moreBox.open = window.matchMedia("(min-width: 861px)").matches;
render();