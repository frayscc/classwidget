# 01 复审 · A1 后续修复

基线 c49b022b86ce12f9538091971711651fc1a6fb26。01 复跑 check 与 16 测试通过，上一轮三项回归通过。允许 05 以 v2 做界面原型，真实同步接入前修复以下问题。04 在原工作树继续，勿重构契约。

## 同一展示版本返回两份不同排班

独立 HTTP 回环复现，沿用 mock.test.mjs 前部工具函数。以下可直接放入测试文件，末尾的断言为期望值，旧实现实际是两次 3。首个 GET 读到 2026-12-23 和 12-30 第 3 组计划组长欧阳明，撤销后两天均为重华。mock.mjs action 中 !correction 阻断了展示更新，只广播班级事件。设备无法据版本判断此改变。

```js
test("01: undo last day and compare future display",async t=>{
 const f=await mock(t),u=await f.login("homeroom"),{identity}=await f.pair(u);
 const plan=structuredClone(seed.plans.weekly);plan.groups[2].leadership={policy:"least"};await published(f,u,CLASS,plan);
 const day=async()=> (await f.call("GET",CLASS+"/duty/days?from="+DAY+"&to="+DAY,200,undefined,u)).json.days[0];
 const show=async()=>{let d=(await f.call("GET","/device/display",200,undefined,identity)).json; return d;};
 const d=await day();
 let r=await f.call("POST",CLASS+"/duty/actions",200,op({date:DAY,guard:d.guard,type:"confirm",groupId:d.group.groupId,actualStudentId:d.actualStudentId}),u);
 f.advance(86400000);const before=await show();
 await f.call("POST",CLASS+"/duty/corrections",200,op({date:DAY,guard:(await day()).guard,type:"undoService",eventId:r.json.eventId,reason:"review"}),u);
 const after=await show();
 assert.notEqual(before.days[6].plannedName,after.days[6].plannedName);
 assert.ok(after.displayRevision>before.displayRevision);
})
```

确保同周期跨日补录、撤销导致展示变化时提高 displayRevision 并通知受影响绑定，目标版本和应用回执分开。重放不重复推进，旧周期更正不污染新周期，异班不受影响。保留封存安排。补充回归并执行 npm run check、npm test。只提交 contracts/phase10 和 docs/phase10，报告 SHA 和结果后停止。
