// Published events require an actual target. The desktop's unset local
// widget state is intentionally not a valid class announcement.
import {parseTarget} from "../../src/countdown/model.ts";
import {countdownProgress} from "../../src/countdown/progress.ts";

export function validateCountdown(event) {
  if (!event || typeof event !== "object") return "请填写倒计时";
  const {eventName, targetDate, targetTime, startDate} = event;
  if (typeof eventName !== "string" || !eventName.trim() || eventName.length > 80 ||
      /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(eventName)) {
    return "请填写不超过 80 字的单行事件名称";
  }
  if (eventName.trim() !== eventName) return "请去除事件名称首尾的空格";
  if (!targetDate) return "请选择目标日期";
  const target = parseTarget(targetDate, targetTime);
  if (typeof target === "string") return target;
  if (typeof startDate !== "string") return "请检查圆环起始日期";
  // Reuse the same interval check as the native widget. Passing the target
  // as 'now' makes validation independent of the time of publication.
  const ring = countdownProgress(new Date(target.timestamp), startDate, targetDate, targetTime);
  return ring.error || null;
}
