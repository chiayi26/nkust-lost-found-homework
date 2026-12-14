import { mountLayout, guardPage, showFieldErrors, setFlash, toast } from "../ui.js";
import { createLostReport, validateLostForm, LOST_LIMITS, UNKNOWN_CAMPUS } from "../lost.js";
import { syncMatchesForUser } from "../matching.js";
import { CATEGORIES, CAMPUSES, COLORS } from "../data.js";
import { todayStr } from "../utils.js";

mountLayout("lost");
const user = guardPage();

if (user) {
  const form = document.getElementById("lost-form");
  const $ = (id) => document.getElementById(id);

  $("category").insertAdjacentHTML("beforeend", CATEGORIES.map((c) => `<option value="${c.id}">${c.icon} ${c.name}</option>`).join(""));
  $("color").insertAdjacentHTML("beforeend", COLORS.map((c) => `<option>${c}</option>`).join(""));
  $("campus").insertAdjacentHTML("beforeend", [...CAMPUSES, UNKNOWN_CAMPUS].map((c) => `<option>${c}</option>`).join(""));
  $("lostDate").max = todayStr();
  $("lostDate").value = todayStr();

  const collect = () => ({
    name: $("name").value,
    category: $("category").value,
    color: $("color").value,
    campus: $("campus").value,
    lostDate: $("lostDate").value,
    location: $("location").value,
    description: $("description").value
  });

  $("description").addEventListener("input", () => {
    const len = $("description").value.trim().length;
    $("desc-counter").textContent = `${len} / ${LOST_LIMITS.description}`;
    $("desc-counter").classList.toggle("over", len > LOST_LIMITS.description);
  });

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const data = collect();
    const check = validateLostForm(data);
    showFieldErrors(form, check.errors);
    if (!check.ok) {
      toast("有欄位尚未完成或格式不正確，請檢查紅色提示", "error");
      return;
    }
    try {
      const r = createLostReport(data, user);
      if (!r.ok) {
        showFieldErrors(form, r.errors || {});
        toast(r.error || "登記失敗，請檢查欄位", "error");
        return;
      }
      const found = syncMatchesForUser(user.id);
      setFlash(found ? `登記成功，已找到 ${found} 件可能符合的物品，請查看通知` : "登記成功，之後有人撿到類似的物品會通知你", "success");
      location.href = "my.html#lost";
    } catch (err) {
      toast(err.message, "error");
    }
  });
}
