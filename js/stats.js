/* 管理員儀表板統計：各校區拾獲物品、認領成功率、分類排行、待處理案件。
 * 只有管理員可以取得（會讀到申請人資料與所有物品）。純計算，不寫入任何資料。 */
import { CAMPUSES, CATEGORIES, CLAIM_STATUS as S, CLAIM_STATUS_LABEL } from "./data.js";
import { listItemsForAdmin, PUBLIC_STATUS } from "./items.js";
import { listAllClaims } from "./claims.js";
import { listAllLostReports, LOST_STATUS } from "./lost.js";
import { listMatchRecords } from "./matching.js";

const DAY = 86400000;
/** 待處理案件停留超過這個天數，儀表板會標示為「逾期」 */
export const OVERDUE_DAYS = 3;

const round1 = (n) => Math.round(n * 10) / 10;

export function computeStats(actor, now = new Date()) {
  if (!actor || actor.role !== "admin") throw new Error("權限不足：只有管理員可以查看統計");

  const items = listItemsForAdmin(actor);
  const claims = listAllClaims(actor);
  const lost = listAllLostReports(actor);
  const live = items.filter((i) => !i.hidden);
  const nameOf = Object.fromEntries(items.map((i) => [i.id, i.name]));

  // 物品狀態
  const byStatus = { available: 0, processing: 0, returned: 0 };
  for (const i of live) {
    if (i.publicStatus === PUBLIC_STATUS.AVAILABLE) byStatus.available++;
    else if (i.publicStatus === PUBLIC_STATUS.PROCESSING) byStatus.processing++;
    else if (i.publicStatus === PUBLIC_STATUS.RETURNED) byStatus.returned++;
  }

  // 各校區
  const byCampus = CAMPUSES.map((campus) => {
    const mine = live.filter((i) => i.campus === campus);
    return {
      campus,
      total: mine.length,
      available: mine.filter((i) => i.publicStatus === PUBLIC_STATUS.AVAILABLE).length,
      processing: mine.filter((i) => i.publicStatus === PUBLIC_STATUS.PROCESSING).length,
      returned: mine.filter((i) => i.publicStatus === PUBLIC_STATUS.RETURNED).length
    };
  });

  // 分類排行（件數多到少，件數相同依類別順序）
  const byCategory = CATEGORIES.map((c, order) => ({ id: c.id, name: c.name, icon: c.icon, count: live.filter((i) => i.category === c.id).length, order }))
    .sort((a, b) => b.count - a.count || a.order - b.order)
    .map(({ order, ...rest }, idx) => ({ ...rest, rank: idx + 1 }));

  // 認領
  const claimCounts = { ALL: claims.length };
  for (const k of Object.keys(S)) claimCounts[k] = claims.filter((c) => c.status === k).length;
  const decided = claimCounts[S.COMPLETED] + claimCounts[S.REJECTED];
  const successRate = decided ? round1((claimCounts[S.COMPLETED] / decided) * 100) : null;
  const returnRate = live.length ? round1((byStatus.returned / live.length) * 100) : null;

  const durations = claims
    .filter((c) => c.status === S.COMPLETED)
    .map((c) => {
      const done = c.history.find((h) => h.to === S.COMPLETED);
      return done ? (new Date(done.at) - new Date(c.createdAt)) / DAY : null;
    })
    .filter((d) => d !== null && d >= 0);
  const avgDaysToComplete = durations.length ? round1(durations.reduce((a, b) => a + b, 0) / durations.length) : null;

  // 待處理案件：需要管理員行動的排前面，再依等待天數由久到近
  const WAITING = {
    [S.PENDING]: { who: "admin", label: "待管理員審核" },
    [S.APPROVED]: { who: "admin", label: "已核准，待現場領取" },
    [S.NEED_INFO]: { who: "claimant", label: "等待申請人補充" }
  };
  const pending = claims
    .filter((c) => WAITING[c.status])
    .map((c) => {
      const ageDays = Math.max(0, Math.floor((now - new Date(c.updatedAt)) / DAY));
      return {
        claimId: c.id,
        itemId: c.itemId,
        itemName: nameOf[c.itemId] || "（物品已移除）",
        applicant: c.applicantName,
        status: c.status,
        statusLabel: CLAIM_STATUS_LABEL[c.status],
        waitingFor: WAITING[c.status].who,
        waitingLabel: WAITING[c.status].label,
        ageDays,
        overdue: ageDays >= OVERDUE_DAYS
      };
    })
    .sort((a, b) => (a.waitingFor === b.waitingFor ? 0 : a.waitingFor === "admin" ? -1 : 1) || b.ageDays - a.ageDays);

  return {
    totalItems: live.length,
    hiddenItems: items.length - live.length,
    byStatus,
    byCampus,
    byCategory,
    claims: { counts: claimCounts, decided, successRate, avgDaysToComplete },
    returnRate,
    pending,
    pendingForAdmin: pending.filter((p) => p.waitingFor === "admin").length,
    overdue: pending.filter((p) => p.overdue).length,
    lost: {
      open: lost.filter((r) => r.status === LOST_STATUS.OPEN).length,
      closed: lost.filter((r) => r.status === LOST_STATUS.CLOSED).length,
      matchesNotified: listMatchRecords().length
    }
  };
}
