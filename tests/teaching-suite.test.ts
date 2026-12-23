import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { unzipSync } from "fflate";
import { hostInstance } from "./host-harness.ts";
import { resolvePalette } from "../shared/colors.ts";
import { palettes, semanticColors } from "../shared/design-tokens.ts";
import { compactDutyValue, dutyListLayout, layoutWideChips, resolveDutyView, wideMembersSummary } from "../src/duty/model.ts";
import { attendanceListLayout, platformRows, resolveAttendanceView, type AttendancePayload } from "../src/attendance/model.ts";
import { announcementPages, formatShortDate, resolveAnnouncements } from "../src/announcement/model.ts";
import { resolveTermWeeks } from "../src/school-calendar/model.ts";
import { resolveScheduleSettings, sampleData } from "../src/schedule/defaults.ts";

const readBundle = (id: string) => readFileSync(new URL(`../dist/widgets/${id}/index.js`, import.meta.url), "utf8");

test("unified manifest and packed .vitrine archive contain all 10 classroom widgets", () => {
  const manifest = JSON.parse(readFileSync(new URL("../vitrine.json", import.meta.url), "utf8"));
  assert.equal(manifest.id, "dev.classwidget.teaching");
  assert.equal(manifest.version, "0.11.1");
  assert.equal(manifest.widgets.length, 10);
  assert.deepEqual(
    manifest.widgets.map((w: any) => w.id),
    ["school-calendar", "countdown", "schedule", "duty", "attendance", "announcement", "flip-clock", "shortcuts", "weather", "scene"],
  );
  const expectedMax: Record<string, [number, number]> = {
    "school-calendar": [8, 6],
    countdown: [10, 6],
    schedule: [12, 18],
    duty: [16, 14],
    attendance: [16, 14],
    announcement: [18, 14],
    "flip-clock": [24, 10],
    shortcuts: [16, 12],
    weather: [10, 8],
    scene: [12, 12],
  };
  const seenSettings = new Set<string>();
  const seenPreviews = new Set<string>();
  for (const w of manifest.widgets) {
    assert.equal(w.interactive, w.id === "attendance" || w.id === "duty" || w.id === "shortcuts");
    assert.deepEqual(w.size.max, expectedMax[w.id], `size.max for ${w.id}`);
    assert.ok(!seenSettings.has(w.settings), `duplicate settings path: ${w.settings}`);
    assert.ok(!seenPreviews.has(w.preview), `duplicate preview path: ${w.preview}`);
    seenSettings.add(w.settings);
    seenPreviews.add(w.preview);
    assert.ok(existsSync(new URL(`../${w.entry}`, import.meta.url)), w.entry);
    assert.ok(existsSync(new URL(`../${w.settings}`, import.meta.url)), w.settings);
    assert.ok(existsSync(new URL(`../${w.preview}`, import.meta.url)), w.preview);
  }

  const archiveUrl = new URL("../teaching-0.11.1.vitrine", import.meta.url);
  assert.ok(existsSync(archiveUrl), "teaching-0.11.1.vitrine should be packed");
  const files = unzipSync(readFileSync(archiveUrl));
  const packedManifest = JSON.parse(Buffer.from(files["vitrine.json"]).toString("utf8"));
  assert.equal(packedManifest.widgets.length, 10);
  assert.equal(packedManifest.version,manifest.version);
  assert.equal(Buffer.from(files["README.md"]).toString("utf8"),
    readFileSync(new URL("../docs/phase21/client-guide.txt", import.meta.url),"utf8"));
  for (const w of packedManifest.widgets) {
    assert.ok(files[w.entry], `missing packed entry ${w.entry}`);
    assert.ok(files[w.settings], `missing packed settings ${w.settings}`);
    assert.ok(files[w.preview], `missing packed preview ${w.preview}`);
  }
  assert.ok(files["assets/icon.png"], "missing packed package icon");
  assert.ok(files["AI-Schedule-Prompt.txt"], "missing AI-Schedule-Prompt.txt");
  assert.ok(files["AI-Duty-Prompt.txt"], "missing AI-Duty-Prompt.txt");
  assert.ok(existsSync(new URL("../dist/AI-Duty-Prompt.txt", import.meta.url)), "dist/AI-Duty-Prompt.txt");
});

test("school-calendar and schedule accept host _teaching injection and preserve flat fallback", async () => {
  assert.deepEqual(
    resolveTermWeeks({
      currentWeek: 5,
      totalWeeks: 20,
      _teaching: { term: { currentWeek: 16, totalWeeks: 22 } },
    }).currentWeek,
    16,
  );
  assert.equal(resolveTermWeeks({ currentWeek: 5, totalWeeks: 20 }).currentWeek, 5);

  const calBundle = readBundle("school-calendar");
  const cal = await hostInstance(calBundle, {
    _teaching: { term: { configured: true, kind: "active", currentWeek: 18, totalWeeks: 21, parity: "even" } },
  }, { width: 280, height: 136 });
  assert.match(cal.text(), /第18周/);
  assert.match(cal.text(), /18\/21/);
  assert.deepEqual(cal.errors, []);

  const resolvedSched = resolveScheduleSettings({
    currentWeek: 15,
    firstWeekStart: "",
    lastWeek: 21,
    lastWeekEnd: "",
    dataJson: "",
    _teaching: {
      profileId: "p1",
      profileName: "高一3班",
      term: { firstWeekStart: "2026-08-31", lastWeek: 22, lastWeekEnd: "2027-01-31", fallbackCurrentWeek: 16 },
      data: sampleData,
    },
  });
  assert.equal(resolvedSched.firstWeekStart, "2026-08-31");
  assert.equal(resolvedSched.lastWeek, 22);
  assert.ok(resolvedSched.dataJson.includes("语文"));

  const schedBundle = readBundle("schedule");
  const sched = await hostInstance(schedBundle, {
    _teaching: {
      term: { firstWeekStart: "2026-08-31", lastWeek: 21, lastWeekEnd: "", fallbackCurrentWeek: 15 },
      data: sampleData,
    },
  }, { width: 424, height: 568 }, { time: new Date(2026, 11, 7, 8, 0).getTime() });
  assert.match(sched.text(), /^语文/);
  assert.deepEqual(sched.errors, []);
});

test("duty model and bundle handle unconfigured, rest day, active roles, overflow, and >=20 DIP", async () => {
  assert.equal(resolveDutyView({}).configured, false);
  assert.equal(compactDutyValue(["张三", "李四", "王五"]), "张三 等3人");
  assert.equal(wideMembersSummary(["1", "2", "3", "4", "5", "6", "7"]).overflow, 2);
  const lay = dutyListLayout({ width: 280, height: 280, padding: 20, count: 6, hasNext: true });
  assert.equal(lay.overflow, true);

  const bundle = readBundle("duty");
  const unset = await hostInstance(bundle, {}, { width: 280, height: 136 });
  assert.match(unset.text(), /未设置值日/);

  const rest = await hostInstance(bundle, {
    _teaching: { configured: true, isRestDay: true, next: { label: "周一", groupName: "第二组" } },
  }, { width: 280, height: 136 });
  assert.match(rest.text(), /今日休息/);
  assert.match(rest.text(), /下次: 周一 · 第二组/);

  const payload = {
    configured: true,
    isRestDay: false,
    today: {
      groupName: "第一组",
      isOverride: true,
      slots: [
        { area: "黑板", members: ["张三", "李四"] },
        { area: "讲台", members: ["王五"] },
        { area: "地面", members: ["赵六", "钱七"] },
        { area: "窗台", members: ["孙八"] },
        { area: "走廊", members: ["周九"] },
      ],
    },
    next: { label: "周二", groupName: "第二组" },
  };
  for (const size of [{ width: 136, height: 136 }, { width: 280, height: 136 }, { width: 280, height: 280 }, { width: 424, height: 280 }, { width: 424, height: 424 }]) {
    const h = await hostInstance(bundle, { _teaching: payload, theme: "dark", material: "tinted" }, size);
    assert.match(h.text(), /张三/);
    for (const s of h.styles()) if (typeof s.fontSize === "number") assert.ok(s.fontSize >= 20, `duty ${size.width}x${size.height}: ${s.fontSize}`);
    assert.deepEqual(h.errors, []);
  }
});

test("attendance model and bundle escalate semantic colors, keep >=20 DIP, and render rings cleanly", async () => {
  assert.equal(resolveAttendanceView({}).severity, "unset");
  assert.equal(resolveAttendanceView({ _teaching: { configured: true, expectedCount: 46, presentCount: 46 } }).severity, "ok");
  assert.equal(resolveAttendanceView({ _teaching: { configured: true, expectedCount: 46, presentCount: 45, leaveCount: 1 } }).severity, "warning");
  assert.equal(resolveAttendanceView({ _teaching: { configured: true, expectedCount: 46, presentCount: 44, leaveCount: 1, absentCount: 1 } }).severity, "danger");
  assert.equal(attendanceListLayout({ height: 280, padding: 20, count: 8, hasPills: true }).overflow, true);

  const bundle = readBundle("attendance");
  const unset = await hostInstance(bundle, {}, { width: 280, height: 136 });
  assert.match(unset.text(), /未设置考勤/);
  assert.equal(unset.circles().length, 1, "neutral track only when unconfigured");

  const danger = await hostInstance(bundle, {
    _teaching: {
      configured: true,
      expectedCount: 46,
      presentCount: 44,
      leaveCount: 1,
      absentCount: 1,
      entries: [
        { name: "张三", status: "leave", note: "病假" },
        { name: "李四", status: "absent", note: "" },
      ],
    },
  }, { width: 424, height: 280 });
  assert.match(danger.text(), /缺勤 1 人/);
  assert.match(danger.text(), /张三/);
  assert.equal(danger.circles()[1].props.stroke, palettes.light.danger);

  const colorful = await hostInstance(bundle, {
    material: "colorful",
    _teaching: { configured: true, expectedCount: 46, presentCount: 45, absentCount: 1 },
  }, { width: 280, height: 136 });
  assert.equal(colorful.background(), semanticColors.green[2]);
  assert.equal(colorful.circles()[1].props.stroke, "#FFFFFF");

  for (const size of [{ width: 136, height: 136 }, { width: 280, height: 136 }, { width: 280, height: 280 }, { width: 424, height: 136 }, { width: 424, height: 280 }]) {
    const h = await hostInstance(bundle, {
      _teaching: { configured: true, expectedCount: 46, presentCount: 45, leaveCount: 1, entries: [{ name: "张三", status: "leave", note: "事假" }] },
    }, size);
    for (const s of h.styles()) if (typeof s.fontSize === "number") assert.ok(s.fontSize >= 20, `attendance ${size.width}x${size.height}: ${s.fontSize}`);
    assert.deepEqual(h.errors, []);
  }
});

test("announcement model and bundle handle empty, pinnedOnly, overflow, and >=20 DIP", async () => {
  assert.equal(formatShortDate("2026-12-18"), "12月18日");
  assert.equal(resolveAnnouncements({ _teaching: { items: [{ title: "A", pinned: false }, { title: "B", pinned: true }] } }, true).length, 1);
  assert.ok(announcementPages(resolveAnnouncements({_teaching:{items:[{title:"公告", body:"正文".repeat(200)}]}},false),230,175,true,true).length>1);

  const bundle = readBundle("announcement");
  const empty = await hostInstance(bundle, {}, { width: 280, height: 208 });
  assert.match(empty.text(), /暂无公告/);

  const payload = {
    totalActive: 4,
    items: [
      { id: "1", title: "周五下午校运会彩排", body: "请15:00前在操场南侧指定区域集合", pinned: true, priority: "important", endDate: "2026-12-18" },
      { id: "2", title: "物理实验报告提交", body: "明天早读前交给课代表", pinned: false, priority: "normal", endDate: "2026-12-15" },
      { id: "3", title: "教室卫生大扫除", body: "放学后留10分钟整理桌面", pinned: false, priority: "normal", endDate: "2026-12-16" },
      { id: "4", title: "家长会回执单", body: "请本周内交齐", pinned: false, priority: "normal", endDate: "2026-12-20" },
    ],
  };
  for (const size of [{ width: 136, height: 136 }, { width: 280, height: 136 }, { width: 280, height: 208 }, { width: 424, height: 136 }, { width: 424, height: 280 }, { width: 568, height: 280 }]) {
    const h = await hostInstance(bundle, { _teaching: payload, theme: "dark" }, size);
    assert.match(h.text(), /周五下午校运会彩排/);
    for (const s of h.styles()) if (typeof s.fontSize === "number") assert.ok(s.fontSize >= 20, `announcement ${size.width}x${size.height}: ${s.fontSize}`);
    assert.deepEqual(h.errors, []);
  }

  const pinnedOnly = await hostInstance(bundle, {
    pinnedOnly: true,
    _teaching: { items: [{ id: "2", title: "普通通知", body: "内容", pinned: false }] },
  }, { width: 280, height: 208 });
  assert.match(pinnedOnly.text(), /暂无置顶公告/);
});

test("registration instances filter names; duty header is always 值日 and leader uses color-only chip distinction", async ()=>{
  for(const registerMode of ["leave","late"]){
    const h=await hostInstance(readBundle("attendance"),{registerMode,_teaching:{
      configured:true,expectedCount:2,presentCount:1,leaveCount:1,lateCount:1,
      entries:[{name:"张三",status:"leave"},{name:"李四",status:"late"}]
    }},{width:280,height:136});
    assert.match(h.text(),registerMode==="leave"?/张三/:/李四/);
    assert.doesNotMatch(h.text(),registerMode==="leave"?/李四/:/张三/);
    assert.deepEqual(h.errors,[]);
  }
  const dutyBundle = readBundle("duty");
  const flexPayload = {
    configured:true,
    today:{
      groupName:"第一组",
      isOverride:true,
      flexible:true,
      leader:{actual:"李四"},
      slots:[{area:"组长分配",members:["张三","李四","王五","赵六","钱七","孙八"]}],
    },
  };
  for (const theme of ["light", "dark"]) {
    for (const material of ["neutral", "tinted", "colorful"]) {
      const expected = resolvePalette(theme === "dark", "orange", material);
      for (const size of [{width:136,height:136},{width:280,height:136},{width:424,height:424},{width:1114,height:974}]) {
        const h=await hostInstance(dutyBundle,{theme,material,_teaching:flexPayload},size);
        assert.match(h.text(),/^值日/);
        assert.doesNotMatch(h.text(),/组长|今日组长|小组长/);
        assert.match(h.text(),/李四/);
        if (size.width >= 210) {
          assert.match(h.text(),/第一组/);
          assert.match(h.text(),/临时/);
        }
        assert.ok(h.styles().some((s) => s.background === expected.chipAccentBg), `chipAccentBg missing ${theme}/${material}/${size.width}`);
        assert.ok(h.styles().some((s) => s.color === expected.chipAccentFg), `chipAccentFg missing ${theme}/${material}/${size.width}`);
        for (const s of h.styles()) if (typeof s.fontSize === "number") assert.ok(s.fontSize >= 20);
        assert.deepEqual(h.errors,[]);
      }
    }
  }
  // Role mode (showRoles: true, flexible: false) also highlights leader chip without "组长" text
  const rolePayload = {
    configured:true,
    today:{
      groupName:"第二组",
      flexible:false,
      leader:{actual:"王五"},
      slots:[{area:"黑板",members:["张三","王五"]},{area:"讲台",members:["李四"]}],
    },
  };
  const roleCard = await hostInstance(dutyBundle,{theme:"light",material:"colorful",_teaching:rolePayload},{width:424,height:280});
  const colPal = resolvePalette(false, "orange", "colorful");
  assert.match(roleCard.text(), /^值日/);
  assert.doesNotMatch(roleCard.text(), /组长/);
  assert.ok(roleCard.styles().some((s) => s.background === colPal.chipAccentBg && s.borderRadius === 8));
  assert.ok(roleCard.styles().some((s) => s.color === colPal.chipAccentFg));

  const wideWrap = layoutWideChips(["李四","张三","王五","赵六","钱七","孙八"], 230, 1);
  assert.ok(wideWrap.overflow > 0 && wideWrap.visible.length >= 1);
});

test("duty _dutySkip keypad and skip_rank leaderboard render cleanly across sizes", async () => {
  const bundle = readBundle("duty");
  const baseSettings = {
    _teaching: {
      configured: true,
      today: { groupName: "第一组", leader: { actual: "张三" }, slots: [{ area: "值日", members: ["张三", "李四"] }] },
      skipRanking: [{ name: "王五", count: 4 }, { name: "赵六", count: 2 }],
    },
  };
  for (const theme of ["light", "dark"]) {
    for (const width of [136, 280, 424]) {
      const card = await hostInstance(bundle, { ...baseSettings, theme, _dutySkip: { digits: "02", feedback: "" } }, { width, height: 136 });
      assert.match(card.text(), /逃值日 02/);
      assert.match(card.text(), width < 320 ? /✓/ : /确认/);
      assert.match(card.text(), /1234567890/);
      assert.doesNotMatch(card.text(), /第一组/);
      for (const s of card.styles()) if (typeof s.fontSize === "number") assert.ok(s.fontSize >= 20);
      assert.deepEqual(card.errors, []);
    }
  }
  const idle = await hostInstance(bundle, { ...baseSettings, _dutySkip: { digits: "", feedback: "" } }, { width: 280, height: 136 });
  assert.match(idle.text(), /逃值日 输入学号/);
  await idle.event("settings", baseSettings);
  assert.doesNotMatch(idle.text(), /输入学号|✓|×/);
  assert.match(idle.text(), /张三/);
  assert.deepEqual(idle.storage, {});

  const emptyRank = await hostInstance(bundle, { displayMode: "skip_rank", _teaching: { configured: true, skipRanking: [] } }, { width: 280, height: 136 });
  assert.match(emptyRank.text(), /逃值日榜/);
  assert.match(emptyRank.text(), /暂无逃值日记录/);

  for (const size of [{ width: 136, height: 136 }, { width: 280, height: 136 }, { width: 424, height: 280 }, { width: 1114, height: 974 }]) {
    const rankCard = await hostInstance(bundle, { ...baseSettings, displayMode: "skip_rank" }, size);
    assert.match(rankCard.text(), /逃值日榜/);
    assert.match(rankCard.text(), /王五/);
    assert.match(rankCard.text(), /4次/);
    for (const s of rankCard.styles()) if (typeof s.fontSize === "number") assert.ok(s.fontSize >= 20);
    assert.deepEqual(rankCard.errors, []);
  }
});

test("attendance late_rank/leave_rank leaderboards and large responsive grids render >=20 DIP", async () => {
  const bundle = readBundle("attendance");
  const payload = {
    configured: true,
    expectedCount: 45,
    presentCount: 42,
    leaveCount: 2,
    lateCount: 1,
    entries: [
      { name: "张三", status: "leave", note: "事假" },
      { name: "李四", status: "leave", note: "病假" },
      { name: "王五", status: "late", note: "" },
    ],
    rankings: {
      daysCount: 30,
      late: [{ name: "王五", count: 5 }, { name: "赵六", count: 2 }],
      leave: [{ name: "张三", count: 4 }, { name: "李四", count: 1 }],
    },
  };
  for (const mode of ["leave_rank", "late_rank"]) {
    for (const size of [{ width: 136, height: 136 }, { width: 280, height: 136 }, { width: 424, height: 280 }, { width: 1114, height: 974 }]) {
      const h = await hostInstance(bundle, { registerMode: mode, _teaching: payload }, size);
      assert.match(h.text(), mode === "late_rank" ? /迟到榜/ : /请假榜/);
      assert.match(h.text(), mode === "late_rank" ? /王五/ : /张三/);
      if (size.width >= 210) assert.match(h.text(), /近30天/);
      for (const s of h.styles()) if (typeof s.fontSize === "number") assert.ok(s.fontSize >= 20);
      assert.deepEqual(h.errors, []);
    }
    const empty = await hostInstance(bundle, { registerMode: mode, _teaching: { rankings: { daysCount: 0, late: [], leave: [] } } }, { width: 280, height: 136 });
    assert.match(empty.text(), mode === "late_rank" ? /暂无迟到记录/ : /暂无请假记录/);
  }
  for (const size of [{ width: 568, height: 280 }, { width: 1114, height: 974 }]) {
    const large = await hostInstance(bundle, { registerMode: "summary", _teaching: payload }, size);
    assert.match(large.text(), /今日考勤/);
    assert.match(large.text(), /张三/);
    for (const s of large.styles()) if (typeof s.fontSize === "number") assert.ok(s.fontSize >= 20);
    assert.deepEqual(large.errors, []);
  }
});

test("announcement displays all available items up to [18, 14]", async () => {
  const bundle = readBundle("announcement");
  const payload = {
    totalActive: 2,
    items: [
      { id: "1", title: "期末考试安排", body: "下周一至周三进行期末考试，请提前准备文具与准考证。", pinned: true, priority: "urgent", endDate: "2026-12-30" },
      { id: "2", title: "卫生检查", body: "周五下午大扫除", pinned: false, priority: "normal", endDate: "2026-12-18" },
    ],
  };
  for (const size of [{ width: 424, height: 190 }, { width: 280, height: 568 }, { width: 1254, height: 974 }]) {
    const h = await hostInstance(bundle, { _teaching: payload }, size);
    assert.match(h.text(), /期末考试安排/);
    for (const s of h.styles()) if (typeof s.fontSize === "number") assert.ok(s.fontSize >= 20);
    assert.deepEqual(h.errors, []);
  }
});

test("attendance privacy toggle hides roster names, and narrow cards prioritise recent entries", async () => {
  const payload = {
    configured: true, expectedCount: 40, presentCount: 36, leaveCount: 4,
    entries: ["学生甲","学生乙","学生丙","学生丁"].map(name => ({ name, status: "leave" })),
  };
  const bundle = readBundle("attendance");
  for (const theme of ["light","dark"]) {
    for (const size of [{width:136,height:136}, {width:280,height:136}, {width:424,height:280}]) {
      for (const showNames of [true,false]) {
        const widget = await hostInstance(bundle, { theme, registerMode: "leave", showNames, _teaching: payload }, size);
        assert.match(widget.text(), /请假 4人/);
        if (showNames) assert.match(widget.text(), /学生丁/);
        else assert.doesNotMatch(widget.text(), /学生/);
        assert.deepEqual(widget.errors, []);
        for (const style of widget.styles()) if (typeof style.fontSize === "number") assert.ok(style.fontSize >= 20);
      }
    }
  }
});

test("in-card registration draws the keypad only with transient host state", async () => {
  for (const theme of ["light","dark"]) {
    for (const width of [135,136,277,280,418]) {
      const bundle=readBundle("attendance");
      const size={width,height:136};
      const locked=await hostInstance(bundle,{theme},size);
      assert.doesNotMatch(locked.text(), /确认|✓|×/);
      const card=await hostInstance(bundle,{theme,_rollCall:{digits:"01",late:true,feedback:""}},size);
      assert.match(card.text(), /迟到 01/);
      assert.match(card.text(),width<320?/✓/:/确认/);
      assert.match(card.text(), /1234567890/);
      assert.doesNotMatch(card.text(), /未设置考勤/);
      assert.deepEqual(card.errors,[]);
      for (const style of card.styles()) if (typeof style.fontSize==="number") assert.ok(style.fontSize>=20);
    }
  }
});

test("attendance exits entry on host revocation without retaining digits", async () => {
  const widget = await hostInstance(readBundle("attendance"),{}, {width:277,height:135});
  const settings={registerMode:"leave",_teaching:{configured:true,expectedCount:30,presentCount:29,leaveCount:1,entries:[{status:"leave",name:"小张"}]}};
  await widget.event("settings",settings);
  assert.match(widget.text(),/小张/);
  for(const digits of ["","0","01"]){
    await widget.event("settings",{...settings,_rollCall:{digits,feedback:"",late:false}});
    assert.match(widget.text(),/✓/);
    assert.doesNotMatch(widget.text(),/小张/);
  }
  assert.match(widget.text(),/请假 01/);
  await widget.event("settings",settings);
  assert.doesNotMatch(widget.text(),/01|✓|×/);
  assert.match(widget.text(),/小张/);
  assert.deepEqual(widget.storage,{});
  assert.deepEqual(widget.errors,[]);
});


const dual: AttendancePayload = {
  platform: true, configured: true, expectedCount: 49,
  morning: { marked: true, presentCount: 48, leaveCount: 1, lateCount: 1,
    entries: [{name: "甲同学", status: "leave"}, {name: "乙同学", status: "late"}] },
  afternoon: {marked: true, presentCount: 49, leaveCount: 0, lateCount: 0, entries: []},
  rankings: {daysCount: 90, leave: [{name:"甲同学", count:1}], late:[{name:"乙同学",count:2}]},
};

test("platform summary never infers attendance from partial or stale data", () => {
  assert.deepEqual(platformRows(dual, "summary", true).map(row => row.value), ["48/49", "49/49"]);
  assert.equal(platformRows(dual, "summary", true)[1].detail, "全勤");
  assert.equal(platformRows({...dual, morning:undefined}, "summary", true)[0].value, "未登记");
  assert.equal(platformRows({...dual, morning:{ ...dual.morning!, lateCount:0 }}, "summary", true)[0].value, "待同步");
  for (const row of platformRows({...dual, expired:true}, "summary", true)) {
    assert.equal(row.value, "待同步");
    assert.equal(row.names, "");
    assert.equal(row.progress, undefined);
  }
});

test("native attendance bundle separates both halves, card types, privacy and offline states", async () => {
  for (const theme of ["light","dark"]) for (const registerMode of ["summary","late","leave","leave_rank","late_rank"]) {
    const settings = {theme,registerMode,_teaching:dual};
    const widget = await hostInstance(readBundle("attendance"), settings, {width:418,height:277});
    if (!registerMode.endsWith("_rank")) assert.match(widget.text(), /上午.*下午/s);
    if (registerMode.startsWith("leave")) {
      assert.match(widget.text(), /甲同学/);
      assert.doesNotMatch(widget.text(), /乙同学/);
    } else if (registerMode.startsWith("late")) {
      assert.match(widget.text(), /乙同学/);
      assert.doesNotMatch(widget.text(), /甲同学/);
    } else assert.match(widget.text(), /48.49.*49.49.*全勤/s);
    await widget.event("settings", {...settings,showNames:false,showProgress:false,showStatusText:false});
    assert.doesNotMatch(widget.text(), /同学|全勤|应到/);
    await widget.event("settings", {...settings,_teaching:{...dual,offline:true,expired:true}});
    assert.match(widget.text(), /待同步/);
    assert.doesNotMatch(widget.text(), /同学|全勤|到齐/);
    for (const style of widget.styles()) if (typeof style.fontSize === "number") assert.ok(style.fontSize >= 20);
    assert.deepEqual(widget.errors, []);
  }
});

test("native platform keypad switches half day and forgets input on lock", async () => {
  const widget = await hostInstance(readBundle("attendance"), {_teaching:dual}, {width:277,height:135});
  for (const [period, label] of [["morning","上午"],["afternoon","下午"],["allDay","全天"]]) {
    await widget.event("settings",{_teaching:dual,_rollCall:{digits:"0007",late:false,period,feedback:""}});
    assert.match(widget.text(),new RegExp(label+".*请假.*0007.*×","s"));
  }
  await widget.event("settings",{_teaching:dual});
  assert.doesNotMatch(widget.text(),/0007|×|✓/);
  assert.deepEqual(widget.storage,{});
  assert.deepEqual(widget.errors,[]);
});

test("attendance keypad previews only the current match and clears it on input, feedback or lock", async () => {
  for (const width of [135, 277, 418]) {
    const widget = await hostInstance(readBundle("attendance"), {}, {width,height:135});
    const hit = { period:"morning",digits:"07",previewName:"张明",late:false,feedback:"" };
    await widget.event("settings", {_rollCall:hit});
    assert.match(widget.text(), /07 张明/);
    for (const value of [{...hit,digits:""}, {...hit,previewName:"",digits:"08"}, {...hit,feedback:"提交中"}, undefined]) {
      await widget.event("settings", value ? {_rollCall:value} : {});
      assert.doesNotMatch(widget.text(), /张明/);
    }
    assert.deepEqual(widget.storage,{});
    assert.deepEqual(widget.errors,[]);
  }
});
