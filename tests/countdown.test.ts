import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { countdown, parseTarget, eventTitle, layoutFor } from "../src/countdown/model.ts";

test("civil days, today and past are independent of time of day", () => {
  assert.equal(countdown(new Date(2026, 11, 10, 23, 59), "2026-12-11").value, "1");
  assert.equal(countdown(new Date(2026, 11, 11, 0, 0), "2026-12-11").value, "今天");
  assert.equal(countdown(new Date(2026, 11, 11, 23, 59), "2026-12-11").value, "今天");
  assert.equal(countdown(new Date(2026, 11, 12), "2026-12-11").value, "已结束");
  assert.equal(countdown(new Date(2026, 11, 10), "2027-06-26").days, 198);
  assert.equal(countdown(new Date(2028, 1, 28, 23), "2028-03-01").days, 2);
  assert.equal(countdown(new Date(2026, 11, 31, 23), "2027-01-01").days, 1);
});
test("strict parsing rejects invalid dates without rollover, NaN or UTC date parsing", () => {
  for (const date of ["2027-02-29", "2026-04-31", "2026-00-01", "2026-13-01", "2026-12-00", "2026-12-32", "0000-01-01", "1899-01-01", "2026-2-1", "2026-12-11T00:00Z", null, {}, 0]) {
    assert.equal(countdown(new Date(), date).kind, "invalid", String(date));
  }
  for (const time of ["24:00", "12:60", "9:00", "09:00:00", null, 0]) assert.equal(countdown(new Date(), "2027-01-01", time).kind, "invalid");
  assert.equal(countdown(new Date(), "").kind, "unset");
  assert.equal(typeof parseTarget("2028-02-29", "09:30"), "object");
  assert.equal(typeof parseTarget("9999-12-31", ""), "object");
  assert.equal(eventTitle("   "), "倒计时");
  assert.equal(eventTitle(" 期末考试 "), "期末考试");
});
test("optional local target time has minute precision and an exact ended boundary", () => {
  const today = new Date(2026, 11, 10, 9, 0);
  const target = countdown(today, "2026-12-10", "09:30");
  assert.equal(target.value, "今天"); assert.equal(target.detail, "剩余 0小时30分钟");
  assert.equal(countdown(new Date(2026, 11, 10, 9, 29, 59), "2026-12-10", "09:30").detail, "剩余 0小时1分钟");
  assert.equal(countdown(new Date(2026, 11, 10, 9, 30), "2026-12-10", "09:30").value, "已结束");
  assert.equal(countdown(today, "2026-12-11", "00:00").days, 1);
});
test("small, medium, large and narrow tall reorganize content", () => {
  assert.equal(layoutFor(136, 136), "small"); assert.equal(layoutFor(280, 136), "medium");
  assert.equal(layoutFor(280, 280), "large"); assert.equal(layoutFor(136, 208), "tall");
});
test("local civil boundaries across time zones, spring DST and fall DST", () => {
  const model = new URL("../src/countdown/model.ts", import.meta.url).href;
  for (const zone of ["Asia/Shanghai", "America/New_York", "Pacific/Kiritimati", "America/Sao_Paulo"]) {
    const script = `import assert from 'node:assert/strict'; import { countdown, parseTarget } from ${JSON.stringify(model)};
      assert.equal(countdown(new Date(2026,2,7,23,59),'2026-03-09').days,2);
      assert.equal(countdown(new Date(2026,9,31,23,59),'2026-11-02').days,2);
      assert.equal(countdown(new Date(2026,11,31,23,59),'2027-01-01').days,1);
      assert.equal(countdown(new Date(2027,0,1,0,0),'2027-01-01').value,'今天');
      if (${JSON.stringify(zone)} === 'America/New_York') assert.equal(typeof parseTarget('2026-03-08','02:30'),'string');
      if (${JSON.stringify(zone)} === 'America/Sao_Paulo') {
        assert.equal(typeof parseTarget('2018-11-04',''),'object');
        assert.equal(typeof parseTarget('2018-11-04','00:30'),'string');
      }`;
    const result = spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", script], { env: { ...process.env, TZ: zone }, encoding: "utf8" });
    assert.equal(result.status, 0, `${zone}: ${result.stderr}`);
  }
});
