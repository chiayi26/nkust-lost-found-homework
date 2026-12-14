/* 智慧失物配對：依「類別、校區、日期、顏色、關鍵字」計算遺失登記與拾獲物品的符合度，並說明原因。
 *
 * 防冒領原則：配對只使用物品的「公開欄位」，絕不讀取非公開驗證特徵（lf_secrets）。
 * 否則分數會變成猜驗證特徵的工具。配對只是推薦，不代表認領成功，仍需提出申請、管理員審核與現場核對。 */
import { COLORS } from "./data.js";
import { load, save, KEYS } from "./storage.js";
import { listPublicItems, derivePublicStatus, categoryName, PUBLIC_STATUS } from "./items.js";
import { listOpenLostReports, UNKNOWN_CAMPUS } from "./lost.js";
import { createNotification, NOTIFY_TYPE } from "./notifications.js";
import { toHalfWidth } from "./utils.js";

/** 各項權重（總和 100）。門檻與數量也在這裡調整。 */
export const MATCH_WEIGHTS = Object.freeze({ category: 30, campus: 20, date: 20, color: 15, keyword: 15 });
export const MATCH_THRESHOLD = 50;
export const MAX_MATCHES = 5;
/** 使用者常常記不清楚確切的遺失日（表單預設也是今天），所以拾獲日比遺失日早 3 天以內仍列入參考；更早就不可能是這一件 */
export const DATE_TOLERANCE_DAYS = 3;

const STOP_WORDS = ["拾獲", "附近", "遺失", "不見", "物品", "一個", "一件", "一支", "一把", "一張", "大約", "可能", "前天", "昨天", "今天"];
const FUZZY_COLORS = ["多色", "其他"];

/** 文字轉成「二連詞」集合（中文不需要斷詞）。顏色與常用贅詞會先移除，避免重複計分。 */
export function keywordSet(text) {
  let s = toHalfWidth(text).toLowerCase();
  for (const w of [...COLORS, ...STOP_WORDS]) s = s.split(w.toLowerCase()).join(" ");
  const out = new Set();
  for (const run of s.match(/[\u4e00-\u9fff]+|[a-z0-9]+/g) || []) {
    if (/^[a-z0-9]+$/.test(run)) {
      if (run.length >= 2) out.add(run);
    } else {
      for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2));
    }
  }
  return out;
}

function dayNumber(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86400000);
}

/** 拾獲日在遺失日當天或之後越近，分數越高；拾獲日早於遺失日不給分 */
function dateScore(diff) {
  if (diff < 0) return 0;
  if (diff <= 3) return 1;
  if (diff <= 7) return 0.75;
  if (diff <= 14) return 0.5;
  if (diff <= 30) return 0.25;
  return 0;
}

/**
 * 計算單一遺失登記與單一公開物品的符合度。純函式，只看公開欄位。
 * 回傳 { score, reasons: [{key, points, text}], notes: [未符合的說明] }
 */
export function scoreMatch(report, item) {
  const W = MATCH_WEIGHTS;
  const reasons = [];
  const notes = [];
  const add = (key, points, text) => { if (points > 0) reasons.push({ key, points, text }); };

  // 類別
  if (report.category === item.category) add("category", W.category, `類別相同（${categoryName(item.category)}）`);
  else if (report.category === "other" || item.category === "other") add("category", Math.round(W.category / 2), "類別相近（其中一方為「其他」）");
  else notes.push(`類別不同（你登記 ${categoryName(report.category)}，此物品為 ${categoryName(item.category)}）`);

  // 校區
  if (report.campus === item.campus) add("campus", W.campus, `校區相同（${item.campus}）`);
  else if (report.campus === UNKNOWN_CAMPUS) add("campus", Math.round(W.campus / 2), `你未指定校區，此物品在${item.campus}（部分符合）`);
  else notes.push(`校區不同（你登記 ${report.campus}，此物品在 ${item.campus}）`);

  // 日期
  const diff = dayNumber(item.foundDate) - dayNumber(report.lostDate);
  const ds = dateScore(diff);
  if (ds > 0) add("date", Math.round(W.date * ds), diff === 0 ? "拾獲日期就是你遺失的當天" : `拾獲日期在你遺失後 ${diff} 天`);
  else if (diff < 0 && diff >= -DATE_TOLERANCE_DAYS) add("date", Math.round(W.date * 0.25), `拾獲日期比你登記的遺失日早 ${-diff} 天（可能是日期記不清，僅供參考）`);
  else if (diff < 0) notes.push("此物品的拾獲日期早於你的遺失日期太多");
  else notes.push(`此物品在你遺失後 ${diff} 天才被拾獲，時間差距較大`);

  // 顏色
  if (report.color === item.color) add("color", W.color, `顏色相同（${item.color}）`);
  else if (FUZZY_COLORS.includes(report.color) || FUZZY_COLORS.includes(item.color)) add("color", Math.round(W.color * 0.4), `顏色可能相符（${report.color}／${item.color}）`);
  else notes.push(`顏色不同（你登記 ${report.color}，此物品為 ${item.color}）`);

  // 關鍵字（只比對公開的名稱、公開描述、地點）
  const a = keywordSet(`${report.name} ${report.description} ${report.location}`);
  const b = keywordSet(`${item.name} ${item.publicDesc} ${item.location}`);
  const shared = [...a].filter((w) => b.has(w));
  if (shared.length) add("keyword", Math.round(W.keyword * Math.min(1, shared.length / 3)), `關鍵字相符：${shared.slice(0, 4).join("、")}`);
  else notes.push("名稱、描述、地點沒有相同的關鍵字");

  const score = Math.min(100, reasons.reduce((n, r) => n + r.points, 0));
  return { score, reasons, notes };
}

/** 為一筆遺失登記找出推薦物品（分數由高到低，最多 MAX_MATCHES 筆） */
export function recommendFor(report) {
  const out = [];
  // 只讀取一次儲存資料（物品很多時，逐筆讀取會很慢）
  const claims = load(KEYS.claims, []);
  const finderOf = new Map(load(KEYS.items, []).map((i) => [i.id, i.finderId]));
  for (const item of listPublicItems()) {
    const status = derivePublicStatus(item.id, claims);
    if (status === PUBLIC_STATUS.RETURNED) continue; // 已領回的不推薦
    if (finderOf.get(item.id) === report.ownerId) continue; // 不推薦自己拾獲的物品
    // 物品比失主登記的遺失日早很多就被撿到，不可能是這一件：直接排除（容許 DATE_TOLERANCE_DAYS 天的誤差）
    if (dayNumber(item.foundDate) - dayNumber(report.lostDate) < -DATE_TOLERANCE_DAYS) continue;
    const r = scoreMatch(report, item);
    if (r.score >= MATCH_THRESHOLD) out.push({ item, status, ...r });
  }
  out.sort((x, y) => y.score - x.score || y.item.foundDate.localeCompare(x.item.foundDate));
  return out.slice(0, MAX_MATCHES);
}

/**
 * 為使用者的進行中遺失登記同步配對，對「新出現的配對」建立站內通知（同一組只通知一次）。
 * 每次載入頁面都會呼叫：不管是新登記遺失物，還是之後有人刊登了拾獲物品，都會在下次開啟網站時收到通知。
 */
export function syncMatchesForUser(userId) {
  const known = load(KEYS.matches, []);
  const seen = new Set(known.map((m) => `${m.lostId}|${m.itemId}`));
  let created = 0;
  for (const report of listOpenLostReports(userId)) {
    for (const rec of recommendFor(report)) {
      const key = `${report.id}|${rec.item.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      known.push({ lostId: report.id, itemId: rec.item.id, score: rec.score, notifiedAt: new Date().toISOString() });
      createNotification({
        userId,
        type: NOTIFY_TYPE.MATCH,
        itemId: rec.item.id,
        itemName: rec.item.name,
        note: `你登記的「${report.name}」符合度 ${rec.score}%（${rec.reasons.map((x) => x.text).join("、")}）`
      });
      created++;
    }
  }
  if (created) save(KEYS.matches, known);
  return created;
}

export function listMatchRecords() {
  return load(KEYS.matches, []);
}
