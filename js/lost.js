/* 遺失物品登記（失主端）
 * 隱私：遺失登記的描述可能含有識別細節，只有登記人本人與管理員讀得到，不會出現在任何公開頁面。 */
import { CATEGORIES, CAMPUSES, COLORS } from "./data.js";
import { load, save, KEYS, genId } from "./storage.js";
import { todayStr, clean } from "./utils.js";
import { detectSensitiveText } from "./items.js";

export const UNKNOWN_CAMPUS = "不確定";
export const LOST_LIMITS = Object.freeze({ name: 20, location: 30, description: 100, maxOpen: 5 });
export const LOST_STATUS = Object.freeze({ OPEN: "open", CLOSED: "closed" });

function allReports() {
  return load(KEYS.lost, []);
}

export function validateLostForm(data = {}, today = todayStr()) {
  const v = {
    name: clean(data.name),
    category: clean(data.category),
    color: clean(data.color),
    campus: clean(data.campus),
    lostDate: clean(data.lostDate),
    location: clean(data.location),
    description: clean(data.description)
  };
  const errors = {};

  if (!v.name) errors.name = "請填寫物品名稱";
  else if (v.name.length > LOST_LIMITS.name) errors.name = `物品名稱最多 ${LOST_LIMITS.name} 字`;

  if (!CATEGORIES.some((c) => c.id === v.category)) errors.category = "請選擇物品類別";
  if (!COLORS.includes(v.color)) errors.color = "請選擇大致顏色";
  if (v.campus !== UNKNOWN_CAMPUS && !CAMPUSES.includes(v.campus)) errors.campus = "請選擇遺失校區，不確定可選「不確定」";

  if (!/^\d{4}-\d{2}-\d{2}$/.test(v.lostDate) || Number.isNaN(new Date(v.lostDate).getTime())) {
    errors.lostDate = "請選擇遺失日期";
  } else if (v.lostDate > today) {
    errors.lostDate = "遺失日期不能是未來日期";
  }

  if (!v.location) errors.location = "請填寫大致遺失地點";
  else if (v.location.length > LOST_LIMITS.location) errors.location = `地點最多 ${LOST_LIMITS.location} 字`;

  if (!v.description) errors.description = "請簡單描述物品，系統會用它幫你配對";
  else if (v.description.length > LOST_LIMITS.description) errors.description = `描述最多 ${LOST_LIMITS.description} 字`;

  for (const field of ["name", "location", "description"]) {
    if (errors[field]) continue;
    const found = detectSensitiveText(v[field]);
    if (found.length) errors[field] = `請勿填寫個人資料或證件號碼：${found.join("、")}`;
  }

  return { ok: Object.keys(errors).length === 0, errors, value: v };
}

export function listLostReportsForUser(userId) {
  return allReports()
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => r.ownerId === userId)
    .sort((a, b) => b.r.createdAt.localeCompare(a.r.createdAt) || b.i - a.i)
    .map(({ r }) => r);
}

export function listOpenLostReports(userId) {
  return listLostReportsForUser(userId).filter((r) => r.status === LOST_STATUS.OPEN);
}

export function getLostReport(id) {
  return allReports().find((r) => r.id === id) || null;
}

export function createLostReport(data, user) {
  if (!user) return { ok: false, error: "請先登入後再登記遺失物品", code: "NOT_LOGGED_IN" };
  if (user.role !== "student") return { ok: false, error: "管理員帳號不能登記遺失物品", code: "NOT_STUDENT" };
  if (listOpenLostReports(user.id).length >= LOST_LIMITS.maxOpen) {
    return { ok: false, error: `進行中的遺失登記最多 ${LOST_LIMITS.maxOpen} 筆，請先把已找到的結案`, code: "LIMIT" };
  }
  const { ok, errors, value } = validateLostForm(data);
  if (!ok) return { ok: false, errors };

  const report = {
    id: genId("l"),
    ownerId: user.id,
    ...value,
    status: LOST_STATUS.OPEN,
    createdAt: new Date().toISOString(),
    closedAt: null
  };
  const list = allReports();
  list.push(report);
  save(KEYS.lost, list);
  return { ok: true, report };
}

/** 只有登記人本人可以結案（找到了或不找了） */
export function closeLostReport(id, user) {
  const list = allReports();
  const r = list.find((x) => x.id === id);
  if (!r) return { ok: false, error: "找不到這筆遺失登記" };
  if (!user || r.ownerId !== user.id) return { ok: false, error: "只有登記人本人可以結案" };
  if (r.status === LOST_STATUS.CLOSED) return { ok: false, error: "這筆登記已經結案" };
  r.status = LOST_STATUS.CLOSED;
  r.closedAt = new Date().toISOString();
  save(KEYS.lost, list);
  return { ok: true, report: r };
}

/** 管理員：統計用，取得所有遺失登記 */
export function listAllLostReports(actor) {
  if (!actor || actor.role !== "admin") throw new Error("權限不足：只有管理員可以查看所有遺失登記");
  return allReports();
}
