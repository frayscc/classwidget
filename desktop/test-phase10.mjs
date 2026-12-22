// Isolated Windows host + real teaching bundle + contract 2.0 Mock or isolated NestJS/PostgreSQL.
import assert from "node:assert/strict";
import { promisify } from "node:util";
import { execFileSync, execFile, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createMock } from "../contracts/phase10/mock.mjs";

const processes = String(execFileSync("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-Command",
    "Get-Process ClassWidget,ClassWidgetDesktop,vitrine -ErrorAction SilentlyContinue | Select-Object -ExpandProperty ProcessName; exit 0",
], { windowsHide: true, timeout: 10000 }));
assert.equal(processes.trim(), "", "Exit the existing desktop host before this test. No processes were stopped.");
const exe = path.resolve(process.argv[2] ?? "desktop/target/debug/classwidget.exe");
const profile = await fs.mkdtemp(path.join(os.tmpdir(), "cw-phase10-"));
// Supply pre-existing widgets explicitly. First-run auto-seeding depends on
// whether the unlocked host has already installed the embedded package.
const fixture = (id, widget, x, y, w, h, settings = {}) => ({
    id, package: "dev.classwidget.teaching", widget, monitor: "primary", x, y, w, h, settings,
});
await fs.writeFile(path.join(profile, "layout.json"), JSON.stringify({version:1, instances:[
    fixture("notice", "announcement", 0, 10, 4, 4),
    fixture("roll", "attendance", 16, 0, 5, 5),
    fixture("late", "attendance", 16, 5, 5, 4, {registerMode:"late_rank"}),
    fixture("leave", "attendance", 16, 9, 5, 4, {registerMode:"leave_rank"}),
    fixture("calendar", "school-calendar", 0, 0, 4, 2),
    fixture("class-a", "schedule", 4, 0, 6, 14, {theme:"light"}),
    fixture("class-b", "schedule", 10, 0, 6, 14, {theme:"dark"}),
    fixture("duty", "duty", 0, 2, 4, 4),
    fixture("exam", "countdown", 0, 6, 4, 2, {theme:"light", eventName:"本地考试",targetDate:"2030-05-01"}),
    fixture("trip", "countdown", 0, 8, 4, 2, {theme:"dark", eventName:"本地春游",targetDate:"2030-04-01"}),
]}), {flag:"wx"});
const env = { ...process.env, CLASSWIDGET_DATA_DIR: profile, CLASSWIDGET_PHASE10_MOCK: "1" };
const seed = JSON.parse(await fs.readFile(new URL("../contracts/phase10/fixtures/campus.json", import.meta.url)));
const start = Date.now();
const studio = process.argv.includes("--studio");
const real = studio || process.argv.includes("--postgres");
const backend = real
    ? await (await import("./phase10-test-server.mjs")).localServer(seed.school, studio)
    : createMock({ now: () => Date.now() + 200 });
if (!real) {
    backend.server.listen(0, "127.0.0.1");
    await once(backend.server, "listening");
}
const port = backend.server.address().port;
const samples = [];
const timetableSamples = [];
let scheduleCount = 0;
const origin = "http://127.0.0.1:" + port;

// The teacher drives the API directly. The classroom connection can be cut without
// losing teacher/server state. Both HTTP and WS use the same classroom origin.
let disconnected = false;
let dropNextActionResponse = false;
let confirmationPosts=0;
const wires = new Set();
const proxy = net.createServer(client => {
    if (disconnected) { client.destroy(); return; }
    const upstream = net.connect(port, "127.0.0.1");
    wires.add(client);
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
    client.on("close", () => { wires.delete(client); upstream.destroy(); });
    upstream.on("close", () => client.destroy());
    let discardResponse = false;
    client.on("data", chunk => {
        if (dropNextActionResponse && /^POST \/api\/v1\/device\/(?:duty\/actions|attendance) /.test(chunk.toString("latin1"))) {
            dropNextActionResponse = false;
            discardResponse = true;
        }
        if (chunk.toString("latin1").startsWith("POST /api/v1/device/announcements/confirm ")) confirmationPosts++;
        upstream.write(chunk);
    });
    upstream.on("data", chunk => {
        if (discardResponse) client.destroy();
        else client.write(chunk);
    });
});
proxy.listen(0, "127.0.0.1");
await once(proxy, "listening");
const address = "http://127.0.0.1:" + proxy.address().port;

let host, endpoint, session, teacherA, teacherB;
const password = randomUUID();
const steps = [];
const mark = step => { steps.push(step); console.log("PASS " + step); };
function launch(args) {
    return spawn(exe, args, { env, stdio: "ignore", windowsHide: true });
}

async function waitFor(label, check, timeout = 20000) {
    for (const until = Date.now() + timeout; Date.now() < until;) {
        const result = await check();
        if (result) return result;
        await delay(125);
    }
    throw new Error("Timeout: " + label);
}

async function rpc(kind, data, epoch = session) {
    const bytes = Buffer.from(JSON.stringify({
        nonce: endpoint.nonce, session: epoch,
        op: data === undefined ? { kind } : { kind, data },
    }));
    const frame = Buffer.alloc(bytes.length + 4);
    frame.writeUInt32LE(bytes.length);
    bytes.copy(frame, 4);
    return new Promise((resolve, reject) => {
        const socket = net.connect(endpoint.port, "127.0.0.1");
        let response = Buffer.alloc(0);
        socket.setTimeout(30000, () => socket.destroy(new Error("Host IPC timeout")));
        socket.once("connect", () => socket.write(frame));
        socket.once("error", reject);
        socket.on("data", chunk => {
            response = Buffer.concat([response, chunk]);
            if (response.length >= 4 && response.length >= 4 + response.readUInt32LE()) {
                socket.end();
                resolve(JSON.parse(response.subarray(4)));
            }
        });
    });
}

async function ok(kind, data, epoch = session) {
    const result = await rpc(kind, data, epoch);
    assert(!result.error, kind + " rejected: " + (result.error ?? ""));
    return result.ok;
}

const campus = (action, fields = {}) => ok("Campus", { action, ...fields });
const refused = async (action, fields = {}, epoch = session) =>
    assert((await rpc("Campus", { action, ...fields }, epoch)).error, action + " was accepted");
const op = data => ({ operationId: randomUUID(), ...data });
async function call(method, resource, expected, body, identity) {
    const response = await fetch(origin + "/api/v1" + resource, {
        method,
        headers: { Origin: backend.origin ?? origin, ...identity, ...(body ? { "Content-Type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const result = await response.json();
    assert.equal(response.status, expected, method + " " + resource + " [" + (result.reason ?? result.code ?? "") + "]");
    return { result, response };
}

async function login(key) {
    const { username, password } = key === "admin" ? backend.admin : seed.credentials[key];
    const { result, response } = await call("POST", "/auth/login", 200, {
        schoolId: seed.school.schoolId, username, password,
    });
    return { Cookie: response.headers.get("set-cookie").split(";")[0], "X-CSRF-Token": result.csrfToken };
}

async function startHost() {
    const before = endpoint?.nonce;
    host = launch(["--background"]);
    await waitFor("host ready", async () => {
        try {
            endpoint = JSON.parse(await fs.readFile(path.join(profile, "security-session.json"), "utf8"));
            return endpoint.nonce !== before && (await ok("Status", undefined, null)).configured !== undefined;
        } catch { return false; }
    }, 30000);
    assert.equal((await ok("Status", undefined, null)).unlocked, false);
}

async function unlock() {
    session = (await ok("Unlock", password, null)).session;
}

async function stopHost() {
    if (!host || host.exitCode !== null) return;
    if (!(await ok("Status", undefined, null)).unlocked) await unlock();
    const quit = launch(["--quit"]);
    assert.equal((await once(quit, "exit"))[0], 0);
    await waitFor("graceful exit", () => host.exitCode !== null);
}

const devices = async (id, teacher) =>
    (await call("GET", "/classes/" + id + "/devices", 200, undefined, teacher)).result.devices;
const status = () => campus("status");
const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
async function pair(classId, teacher, name) {
    const p = await campus("pair", { name });
    await refused("exchange");
    const base = "/classes/" + classId + "/pairings";
    const lookup = (await call("POST", base + "/lookup", 200, { code: p.pairCode }, teacher)).result;
    assert.equal(lookup.deviceName, name);
    await call("POST", base + "/approve", 200, op({ code: p.pairCode, expectedDeviceName: name }), teacher);
    const offer = await campus("exchange");
    assert.equal(offer.offeredId, classId);
    assert(!offer.bound);
    assert((await campus("accept")).bound);
}

try {
    await startHost();
    await refused("saveServer", { address }, null);
    await ok("Initialize", { password, confirmation: password }, null);
    await unlock();
    assert.equal((await status()).mode, "未连接班级");
    await campus("detect", { address });
    await campus("saveServer", { address: address + "/api/v1" });
    mark("standalone startup, Classroom Lock and connection detection");

    let classA = "class-a", classB = "class-b", admin;
    if (real) {
        admin = await login("admin");
        async function createClass(index, key) {
            const { name, students } = seed.classes[index];
            const { result: { classId } } = await call("POST", "/admin/classes", 201, op({ name }), admin);
            const { username, password } = seed.credentials[key];
            const { result: { teacherId, activationCode } } = await call("POST", "/admin/teachers", 201,
                op({ name: "虚构老师" + index, username }), admin);
            await call("PUT", "/admin/classes/" + classId + "/members/" + teacherId, 200,
                op({ role: "homeroom" }), admin);
            await call("POST", "/auth/activate", 200, { schoolId: seed.school.schoolId, username, password, activationCode });
            const teacher = await login(key);
            await call("PUT", "/classes/" + classId + "/roster", 200,
                op({ rosterRevision: 0, students }), teacher);
            return [classId, teacher];
        }
        [classA, teacherA] = await createClass(0, "homeroom");
        [classB, teacherB] = await createClass(1, "crossClass");
        mark("PostgreSQL migration, bootstrap, two classes, invitation, activation and enrollment");
    } else {
        [teacherA, teacherB] = await Promise.all([login("homeroom"), login("crossClass")]);
    }
    await campus("pair", { name: "测试取消配对" });
    await campus("cancelPair");
    await refused("exchange");
    await pair(classA, teacherA, "隔离测试教室");
    const first = await waitFor("first receipt", async () => {
        const [d] = await devices(classA, teacherA);
        return d?.appliedRevision !== null && (await status()).realtime && d;
    });
    const cacheFile = path.join(profile, "campus-device.bin");
    const encrypted = await fs.readFile(cacheFile);
    assert(!encrypted.includes(Buffer.from(first.bindingId)));
    assert(!encrypted.includes(Buffer.from("deviceToken")));
    mark("pair approval, explicit class acceptance, DPAPI cache and first receipt");

    function classPlan(date) {
        const plan = structuredClone(real ? seed.plans.alternating : seed.plans.weekly);
        plan.groups.forEach((group, i) => {
            group.name = "演练组 " + (i + 1);
            if (group.members.length) group.leadership = { policy: "fixed", captainId: group.members[0].studentId };
        });
        return { plan, effectiveFrom: date };
    }

    const A = "/classes/" + classA;
    let termId = "term-a";
    const publishedDate = today();
    const localDay = new Date(publishedDate + "T00:00:00Z");
    const weekday = localDay.getUTCDay();
    const monday = new Date(+localDay - ((weekday + 6) % 7) * 86400000).toISOString().slice(0, 10);
    const calendar = (await call("GET", A + "/calendar", 200, undefined, teacherA)).result;
    const weekend = weekday === 0 || weekday === 6;
    const terms = structuredClone(calendar.terms);
    let term = terms.find(t => t.firstMonday <= publishedDate
        && +localDay < +new Date(t.firstMonday + "T00:00:00Z") + t.weeks * 7 * 86400000);
    const newTerm = !term;
    if (newTerm) {
        // Start one week before today to exercise the even-week groups on real services.
        const opening = real ? new Date(Date.parse(monday) - 7 * 86400000).toISOString().slice(0, 10) : monday;
        term = { termId: "phase10-term", name: "隔离验证学期", firstMonday: opening, weeks: 4, exceptions: [] };
        terms.push(term);
    }
    termId = term.termId;
    if (weekend) {
        term.exceptions.push({ type: "makeup", date: publishedDate, sourceWeekday: 1, sourceParity: "odd" });
    }
    if (real && newTerm) {
        assert.equal((await status()).calendarInstances,0);
        const school = (await call("PUT","/admin/calendar",200,op({
            schoolCalendarRevision:0,terms,notes:[{date:publishedDate,text:"仅限网页的学校备注"}]
        }),admin)).result;
        const pending = (await call("GET", A + "/calendar",200,undefined,teacherA)).result;
        assert.equal(pending.calendarRevision,calendar.calendarRevision);
        assert.deepEqual(pending.schoolPreview.conflicts,[]);
        await call("PUT", A + "/calendar",200,op({
            calendarRevision:calendar.calendarRevision,adoptSchoolRevision:school.schoolCalendarRevision,
            terms:pending.schoolPreview.terms,notes:pending.schoolPreview.notes
        }),teacherA);
        mark("school template preview, class adoption and calendar sync without timetable");
    } else if (newTerm || weekend) {
        await call("PUT", A + "/calendar", 200, op({ calendarRevision: calendar.calendarRevision, terms }), teacherA);
    }
    const peer = async () => (await call("GET", "/classes/" + classB + "/duty/plan", 200, undefined, teacherB)).result;
    const untouched = await peer();
    // A bound classroom follows the first publication with no local write or
    // manual selection. The old display API stays on schema 2 for older apps.
    const timetablePath = A + "/timetable";
    const current = (await call("GET", timetablePath, 200, undefined, teacherA)).result;
    assert.equal(current.data, null);
    assert.equal((await status()).timetableRevision, null);
    const localFile = path.join(profile, "teaching-data.json");
    const layoutFile = path.join(profile, "layout.json");
    const localBefore = await fs.readFile(localFile, "utf8");
    const layoutBefore = await fs.readFile(layoutFile, "utf8");
    scheduleCount = JSON.parse(layoutBefore).instances.filter(i => i.widget === "schedule").length;
    assert.equal(scheduleCount, 2, "Expected both light and dark Schedule widgets");
    await waitFor("calendar without timetable", async () => {
        const s = await status();
        return s.calendarRevision === current.calendarRevision && s.calendarInstances === 1;
    });
    assert.equal((await status()).countdownRevision, null);
    const event = (id,eventName,days,targetTime = "") => ({
        id,eventName,enabled:true,targetTime,startDate:publishedDate,showTargetDate:true,showDays:true,showProgress:id !== "exam",
        targetDate:new Date(+localDay + days * 86400000).toISOString().slice(0,10)
    });
    const exam = event("exam","虚构期中测验",10,"08:30");
    const trip = event("trip","虚构班级春游",5);
    const hidden = {...event("hidden","不下发的私有草稿",1),enabled:false};
    let clocks = (await call("GET", A + "/countdowns", 200, undefined, teacherA)).result;
    async function pushEvents(events) {
        clocks = (await call("PUT", A + "/countdowns", 200, op({
            countdownRevision:clocks.countdownRevision, events
        }), teacherA)).result;
        await waitFor("countdown applied", async () => {
            const s = await status();
            return s.countdownRevision === clocks.countdownRevision && s.receipt === clocks.displayRevision
                && s.countdownEvents === events.filter(e => e.enabled).length && s.countdownInstances === 2;
        });
    }
    await pushEvents([exam,hidden,trip]);
    assert.equal((await status()).timetableRevision, null);
    assert(!(await fs.readFile(cacheFile)).includes(Buffer.from(exam.eventName)));
    const linkFields = async (instance,event) => {
        const s = await status();
        return {scope:s.countdownScope,revision:s.countdownRevision,instance,event,previous:s.countdownLinks[instance]??null};
    };
    assert.deepEqual((await status()).countdownLinks,{});
    const target = await linkFields("exam","exam");
    await refused("linkCountdown",target,null);
    await refused("linkCountdown",{...target,instance:"duty"});
    await refused("linkCountdown",{...target,event:"hidden"});
    await campus("linkCountdown",target);
    await refused("linkCountdown",target);
    await campus("linkCountdown",await linkFields("exam",null));
    assert.deepEqual((await status()).countdownLinks,{});
    await campus("linkCountdown",target);
    await pushEvents([]);
    assert.deepEqual((await status()).countdownLinks,{});
    await pushEvents([exam,trip]);
    assert.deepEqual((await status()).countdownLinks,{});
    await refused("linkCountdown",target);
    await campus("linkCountdown",await linkFields("exam","exam"));
    await campus("linkCountdown",await linkFields("trip","trip"));
    const links = {exam:"exam",trip:"trip"};
    await pushEvents([trip,exam]);
    assert.deepEqual((await status()).countdownLinks,links);
    assert.deepEqual((await call("GET", "/classes/" + classB + "/countdowns", 200, undefined, teacherB)).result.events,[]);
    assert.equal(await fs.readFile(localFile, "utf8"), localBefore);
    assert.equal(await fs.readFile(layoutFile, "utf8"), layoutBefore);
    mark("calendar independent of timetable, two countdown widgets, hidden events, withdrawal and reorder");
    await refused("thumbnails", { ids: ["exam"] }, null);
    const thumbnails = await campus("thumbnails", { ids: ["exam", "trip", "missing-instance"] });
    assert.deepEqual(Object.keys(thumbnails).sort(), ["exam", "trip"]);
    for (const encoded of Object.values(thumbnails)) {
        const frame = Buffer.from(encoded, "base64");
        assert.equal(frame.length, 248 * 140 * 4);
        assert(new Set(frame).size > 8, "expected painted thumbnail, not an empty well");
    }
    assert.notEqual(thumbnails.exam, thumbnails.trip);
    mark("native unlocked management thumbnails share desktop colors, isolate instance IDs, and reject unauthenticated reads");
    const notices = A + "/announcements";
    const board = async () => (await call("GET", notices, 200, undefined, teacherA)).result;
    const writeNotice = async body => {
        const next = (await call("POST", notices, 200, op(body), teacherA)).result;
        await waitFor("widget applied announcement", async () => {
            const s=await status();
            return s.announcementInstances===1 && s.announcementRevision===next.announcementRevision
                && s.receipt===next.displayRevision;
        });
        assert.equal((await board()).devices[0].appliedRevision, next.announcementRevision);
        return next.items[0];
    };
    const message = {title:"隔离班级提醒",body:"今天放学前请交读书笔记。", priority:"normal",
        pinned:false, startDate:publishedDate, endDate:publishedDate};
    const normal = await writeNotice({action:"create", ...message});
    assert.deepEqual((await status()).shownAlerts,{});
    assert(!(await fs.readFile(cacheFile)).includes(Buffer.from(message.body)));
    let edited;
    async function banner(action) {
        await promisify(execFile)("powershell.exe",["-NoProfile","-NonInteractive","-File",
            fileURLToPath(new URL("./test-announcement.ps1",import.meta.url)),
            String(host.pid), action],{windowsHide:true,timeout:25000});
    }
    if ((await status()).isolatedWindows) {
        const updateNotice = (item, patch) => writeNotice({action:"update", ...message, id:item.id, revision:item.revision, ...patch});
        const urgent = await updateNotice(normal,{priority:"important"});
        await waitFor("first important banner",async () => (await status()).shownAlerts[urgent.id]===urgent.contentRevision);
        await banner("close");
        await delay(500);
        assert.deepEqual((await board()).devices[0].confirmations,[]);
        const pinned=await writeNotice({action:"pin",id:urgent.id,revision:urgent.revision,pinned:true});
        assert.equal(pinned.contentRevision,urgent.contentRevision);
        await banner("absent");
        edited=await updateNotice(pinned,{priority:"important",body:"请于下午四点前交读书笔记。"});
        await waitFor("updated important banner",async () => (await status()).shownAlerts[edited.id]===edited.contentRevision);
        const checkSession=await status();
        assert(checkSession.online && checkSession.realtime,checkSession.status);
        await ok("Lock",undefined,null);
        if (process.argv.includes("--banner-timeout")) {
            await banner("timeout");
            assert.deepEqual((await board()).devices[0].confirmations,[]);
            await banner("tray");
            mark("automatic timeout without confirmation, locked tray keyboard reopening");
        }
        assert.equal(confirmationPosts,0);
        await banner("confirm");
        await waitFor("public device confirmation",async () => (await board()).devices[0].confirmations
            .some(c=>c.id===edited.id && c.contentRevision===edited.contentRevision));
        assert.equal((await ok("Status",undefined,null)).unlocked,false);
        await unlock();
        await waitFor("protected confirmation",async () => (await status()).confirmedAlerts[edited.id]===edited.contentRevision);
        assert.equal(confirmationPosts,1);
        const other=await writeNotice({action:"create",...message,priority:"important",title:"稍后撤下"});
        await waitFor("withdrawal fixture",async () => (await status()).shownAlerts[other.id]===other.contentRevision);
        await writeNotice({action:"withdraw",id:other.id,revision:other.revision});
        await banner("absent");
        assert.equal((await status()).shownAlerts[other.id],undefined);
        assert.equal(await fs.readFile(localFile,"utf8"),localBefore);
        mark("announcement card receipt, non-activating banner close, pin deduplication, edited notice confirmed while locked, withdrawal");
    } else if (process.argv.includes("--banner-timeout")) { throw Error("Requires isolated debug build"); }
    const week = subject => Object.fromEntries([1, 2, 3, 4, 5].map(day =>
        [day, [{ id: "1", subject, start: "08:00", end: "08:45" }]]));
    const data = { version: 1, odd: week("虚构单周课"), even: week("虚构双周课"),
        exceptions: [{ date: publishedDate, patches: [{ id: "1", subject: "虚构临时调课" }] }] };
    let published = (await call("PUT", timetablePath, 200, op({ timetableRevision: current.timetableRevision,
        calendarRevision: current.calendarRevision, data, versions: [] }), teacherA)).result;
    await waitFor("timetable receipt and active host schedule", async () => {
        const s = await status();
        return s.timetableRevision === published.timetableRevision && s.timetableInstances === scheduleCount
            && s.timetableCalendarRevision === current.calendarRevision && s.receipt === published.displayRevision;
    });
    assert.equal(await fs.readFile(localFile, "utf8"), localBefore);
    assert.equal(await fs.readFile(layoutFile, "utf8"), layoutBefore);
    assert(!(await fs.readFile(cacheFile)).includes(Buffer.from("虚构临时调课")));
    assert.equal((await call("GET", "/classes/" + classB + "/timetable", 200, undefined, teacherB)).result.data, null);
    mark("published timetable applied to existing Schedule widgets, local data and other class preserved");
    if (process.argv.includes("--timetable-samples")) {
        for (let n = 1; n <= 30; n++) {
            const next = structuredClone(data);
            next.exceptions[0].patches[0].subject = "临时调课 " + n;
            const sent = Date.now();
            published = (await call("PUT", timetablePath, 200, op({
                timetableRevision:published.timetableRevision, calendarRevision:published.calendarRevision,
                data:next, versions:[],
            }), teacherA)).result;
            await waitFor("timetable WS and receipt", async () =>
                (await devices(classA, teacherA))[0]?.appliedRevision === published.displayRevision);
            const elapsed = Date.now() - sent;
            assert(elapsed < 10000);
            const hostStatus = await status();
            assert.equal(hostStatus.timetableRevision, published.timetableRevision);
            assert.equal(hostStatus.timetableInstances, scheduleCount);
            timetableSamples.push(elapsed);
        }
        const times = timetableSamples.toSorted((a, b) => a - b);
        mark("30 timetable publications with device receipts, p50 " + times[14] + " ms, p95 " + times[28] + " ms");
        assert.equal(await fs.readFile(localFile, "utf8"), localBefore);
        assert.equal(await fs.readFile(layoutFile, "utf8"), layoutBefore);
    }
    for (let n = 0; n < (real && !process.argv.includes("--quick") ? 30 : 1); n++) {
        const { rosterRevision, calendarRevision, planRevision } =
            (await call("GET", A + "/duty/plan", 200, undefined, teacherA)).result.revisions;
        const next = classPlan(publishedDate);
        for (const group of next.plan.groups) group.name += "-" + (n + 1);
        const sent = Date.now();
        const target = (await call("PUT", A + "/duty/plan", 200, op({
            ...next, guard: { rosterRevision, calendarRevision, planRevision },
        }), teacherA)).result.revisions.displayRevision;
        await waitFor("WS-triggered application", async () => (await devices(classA, teacherA))[0]?.appliedRevision === target);
        const elapsed = Date.now() - sent;
        assert(elapsed < 10000, "Expected WS invalidation before the 60 second audit");
        if (real && newTerm) {
            const expectedIndex = weekend ? 0 : weekday + 4;
            assert.equal((await status()).group, next.plan.groups[expectedIndex].name);
        }
        assert.deepEqual(await peer(), untouched);
        samples.push(elapsed);
        console.log("sample", n + 1, elapsed);
    }
    const ordered = samples.toSorted((a, b) => a - b);
    const percentile = p => ordered[Math.ceil(p * samples.length) - 1];
    assert.deepEqual(await devices(classB, teacherB), []);
    mark("teacher publish, WS retrieval and device receipts (" + samples.length +
        " samples, p50 " + percentile(0.5) + " ms, p95 " + percentile(0.95) + " ms)");

    if ((await status()).canConfirm) {
        const request = await campus("prepareDuty");
        await ok("Lock", undefined, null);
        await refused("commitDuty", { ticket: request.ticket });
        await unlock();
        await refused("commitDuty", { ticket: request.ticket });
        const next = await campus("prepareDuty");
        dropNextActionResponse = true;
        const result = await campus("commitDuty", { ticket: next.ticket });
        assert.equal(result.message, "正在核对原操作结果");
        await waitFor("lost action response reconciled", async () => (await status()).operation === "原操作已确认成功");
        mark("same-epoch duty confirmation and reconciliation after a lost response");
    } else {
        throw new Error("Mock did not schedule a duty group for the isolated calendar.");
    }

    const discard = await campus("prepareDuty", { number: "01" });
    assert(discard.prompt.includes("学号 01"));
    assert(discard.prompt.includes("暂时无法核实"));
    let result = await campus("commitDuty", { ticket: discard.ticket });
    assert(result.ticket, "Expected a server-side leave-verification challenge");
    result = await campus("commitDuty", { ticket: result.ticket });
    assert.equal(result.message, "办理成功");
    const records = (await call("GET", A + "/duty/records?termId=" + termId, 200, undefined, teacherA)).result.items;
    assert.equal(records.length, 2);
    mark("leading-zero identity, unknown leave challenge and durable server facts");
    let web;
    if (studio) {
        const {published:changed,countdowns,noticeState} = web = await backend.verifyStudio(seed.credentials.homeroom, (await status()).group, path.join(profile, "studio.png"));
        assert(changed.timetableRevision > published.timetableRevision);
        assert([changed.data.odd, changed.data.even].some(week => week[1][0].subject === "隔离课堂"));
        await waitFor("Studio timetable publication to host", async () => {
            const s = await status();
            return s.timetableRevision === changed.timetableRevision && s.receipt === noticeState.displayRevision && s.announcementRevision===noticeState.announcementRevision
                && s.timetableInstances === scheduleCount;
        });
        published = changed;
        assert.equal(countdowns.events[0].eventName,"隔离倒计时测试");
        assert((await status()).countdownRevision === countdowns.countdownRevision);
        assert.equal((await status()).countdownInstances, 2);
        assert.deepEqual((await status()).countdownLinks,links);
        clocks = countdowns;
        assert.equal((await board()).devices[0].appliedRevision,noticeState.announcementRevision);
        mark("Edge timetable, countdown and announcement edits, publication, real host application and receipt");
        mark("Edge Studio login, WS subscription, matching classroom group, confirmed service and device applied");
    }

    const local = path.join(profile, "teaching-data.json");
    // Seed a disposable local roster through the same test profile. The host's
    // preview reads the persisted local v1 format and never writes it.
    const v1 = JSON.parse(await fs.readFile(local, "utf8"));
    const cloudRoster = (await call("GET", A + "/roster", 200, undefined, teacherA)).result.students;
    v1.attendance.roster = cloudRoster.filter(s => s.active).map(s => ({ id: s.number, name: s.name }));
    v1.attendance.revision++;
    v1.attendance.records[publishedDate] = { date: publishedDate, marked: true, entries: [
        { name: "李明(07)", status: "leave", note: "虚构备注不得上传" },
    ] };
    await fs.writeFile(local, JSON.stringify(v1));
    await campus("refresh");
    const seven = cloudRoster.find(student=>student.number==="07").studentId;
    const check = await call("GET", A + "/duty/leave?date=" + publishedDate + "&studentId=" + encodeURIComponent(seven), 200, undefined, teacherA);
    assert.equal(check.result.state,"unknown");
    assert.equal((await status()).attendanceTarget,null);
    assert.equal((await call("GET", A + "/duty/records?termId=" + termId, 200, undefined, teacherA)).result.items.length,2);
    mark("local leave history does not become a classroom leave source");

    v1.attendance.roster = [{ id: "01", name: "李明" }, { id: "07", name: "李明" }];
    v1.duty.leaderCounts = { "李明(01)": 4, "李明(07)": 0 };
    v1.duty.leaderCountsInitialized = true;
    // Exercise the calendar wire format using the isolated host's local v1 file.
    // Stage these exceptions without overwriting the class's existing calendar.
    v1.term = { ...v1.term, firstWeekStart: "2026-12-14", lastWeek: 2, lastWeekEnd: "" };
    v1.schedule.activeProfileId = "test-calendar";
    v1.schedule.profiles = [{ id: "test-calendar", name: "校历迁移测试", data: {
        exceptions: [
            { date: "2026-12-18", holiday: true },
            { date: "2026-12-19", weekday: 1, parity: "even" },
        ],
    } }];
    await fs.writeFile(local, JSON.stringify(v1));
    const categories = ["students", "balances", "terms"];
    const preview = await campus("preview", { categories });
    assert.match(preview.preview, /2 名学生/);
    assert.deepEqual((await call("GET", A + "/imports", 200, undefined, teacherA)).result.imports, []);
    const changed = structuredClone(v1);
    changed.duty.leaderCounts["李明(01)"]++;
    await fs.writeFile(local, JSON.stringify(changed));
    await refused("stage");
    await fs.writeFile(local, JSON.stringify(v1));
    await campus("preview", { categories });
    const stage = await campus("stage");
    const staged = (await call("GET", A + "/imports/" + stage.staged, 200, undefined, teacherA)).result;
    assert.deepEqual(staged.package.students.map(row => row.number), ["01", "07"]);
    assert.deepEqual(Object.keys(staged.package).sort(), ["balances", "schemaVersion", "students", "terms"]);
    assert.deepEqual(staged.package.terms[0].exceptions, [
        { type: "cancel", date: "2026-12-18" },
        { type: "makeup", date: "2026-12-19", sourceWeekday: 1, sourceParity: "even" },
    ]);
    mark("calendar staging preserves cancellation and Saturday makeup for even Monday");
    assert.equal(await fs.readFile(local, "utf8"), JSON.stringify(v1));
    assert(staged.package.balances.some(row => row.count === 0));
    const guard = (await call("GET", A + "/duty/plan", 200, undefined, teacherA)).result.revisions;
    const mapping = staged.package.students.map(row => ({
        sourceStudentId: row.sourceStudentId, kind: "existing",
        studentId: cloudRoster.find(student => student.number === row.number).studentId,
    }));
    const conflict = (await call("POST", A + "/imports/preview", 200, op({
        importId: stage.staged, guard, mapping, categories: ["balances"],
    }), teacherA)).result;
    assert(conflict.issues.some(issue => issue.code === "TARGET_BALANCE_EXISTS"));
    const checkedImport = (await call("POST", A + "/imports/preview", 200, op({
        importId: stage.staged, guard, mapping, categories: ["roster"],
    }), teacherA)).result;
    assert(checkedImport.canCommit, JSON.stringify(checkedImport.issues));
    await campus("verify");
    await call("POST", A + "/imports/" + stage.staged + "/commit", 200, op({
        previewId: checkedImport.previewId, sourceDigest: staged.sourceDigest, guard,
    }), teacherA);
    assert.equal(await fs.readFile(local, "utf8"), JSON.stringify(v1));
    mark("local preview, changed-source rejection, whitelist staging, re-verification and Studio commit");

    const attendanceUrl = A + "/attendance";
    const attendance = async () => (await call("GET", attendanceUrl, 200, undefined, teacherA)).result;
    const register = async (number,period,status,target) => campus("registerAttendance",{number,period,status,target});
    const appliedAttendance = async revision => waitFor("applied attendance " + revision,async () => {
        const s = await status();
        return s.attendanceRevision === revision && s.attendanceInstances === 3
            && s.receipt === s.revision && s.attendanceTarget;
    });
    const before = await attendance();
    assert.equal(before.enabled, false);
    assert.equal((await status()).attendanceRevision, null);
    const {date,rosterRevision,attendanceRevision} = before;
    if (studio) {
        const save = await web.verifyAttendance();
        assert.equal(save.morning.entries[0].number,"07");
    } else {
        const enabled = (await call("POST",attendanceUrl,200,op({date,rosterRevision,attendanceRevision,type:"enable"}),teacherA)).result;
        const target = await appliedAttendance(enabled.attendanceRevision);
        await register("07","morning","leave",target);
    }
    const firstMark = await attendance();
    assert(firstMark.morning.marked && !firstMark.afternoon.marked);
    assert.equal(firstMark.morning.leaveCount,1);
    const initialTarget = await appliedAttendance(firstMark.attendanceRevision);
    const challenge = await campus("prepareDuty",{number:"07"});
    assert(challenge.prompt.includes("上午已请假"));
    const leaveChallenge = await campus("commitDuty", { ticket: challenge.ticket });
    assert(leaveChallenge.ticket);
    await ok("Lock", undefined, null);
    await refused("commitDuty", { ticket: leaveChallenge.ticket });
    await unlock();
    await refused("commitDuty", { ticket: leaveChallenge.ticket });
    const pending = await campus("prepareDuty",{number:"02"});
    assert(pending.prompt.includes("暂时无法核实"));
    const oldEpoch = session;
    const late = {number:"01",period:"afternoon",status:"late",target:initialTarget};
    await ok("Lock",undefined,null);
    await refused("registerAttendance",late,oldEpoch);
    await unlock();
    await refused("registerAttendance",late,oldEpoch);
    const denied = await rpc("SaveAttendance",{expected_revision:v1.attendance.revision,edit:{op:"deleteDaily",payload:publishedDate}});
    assert(denied.error?.includes("本地记录只读"));
    await refused("registerAttendance",{...late,period:"allDay"});
    await refused("registerAttendance",{...late,number:"1"});
    await refused("registerAttendance",{...late,number:"07",period:"allDay",status:"leave"});
    assert.equal((await attendance()).attendanceRevision,firstMark.attendanceRevision);
    await campus("registerAttendance",late);
    const currentTarget = await appliedAttendance(firstMark.attendanceRevision+1);
    await refused("registerAttendance",{...late,number:"02"});
    await refused("registerAttendance",{...late,target:currentTarget});
    const clear = await campus("prepareDuty",{number:"02"});
    assert(clear.prompt.includes("今日请假已核验"));
    dropNextActionResponse = true;
    const whole = {number:"02",period:"allDay",status:"leave",target:currentTarget};
    await refused("registerAttendance",whole);
    await waitFor("lost attendance response reconciled",async () => (await status()).operation === "原操作已确认成功");
    const finalTarget = await appliedAttendance(firstMark.attendanceRevision+2);
    const both = await attendance();
    assert.equal(both.morning.leaveCount,2);
    assert.equal(both.afternoon.leaveCount,1);
    assert.equal(both.afternoon.lateCount,1);
    assert.equal(both.afternoon.presentCount,both.expectedCount-1);
    assert.equal(both.afternoon.entries.find(e=>e.status==="late").number,"01");
    assert((await campus("prepareDuty",{number:"02"})).prompt.includes("上午、下午已请假"));
    assert.equal(await fs.readFile(local,"utf8"),JSON.stringify(v1));
    if (studio) await web.verifyAttendanceReturn();
    mark("two-period attendance, protected host registration, daily leave guard, duplicates, conflict, lost response and original local history");
    if (studio) mark("Edge activation, morning leave, three applied Windows attendance cards and live WebSocket return after device registration");

    disconnected = true;
    for (const wire of wires) wire.destroy();
    const cached = await waitFor("offline cache", async () => {
        const v = await status();
        return v.mode === "正在显示离线缓存" && v;
    });
    await refused("prepareDuty", { number: "07" });
    await refused("registerAttendance",{...late,target:finalTarget,number:"03"});
    await stopHost();
    await startHost();
    await unlock();
    const restored = await status();
    assert.equal(restored.mode, "正在显示离线缓存");
    assert.equal(restored.revision, cached.revision);
    assert.equal(restored.group, cached.group);
    assert.equal(restored.announcementRevision, cached.announcementRevision);
    assert.equal(restored.attendanceRevision, cached.attendanceRevision);
    assert.equal(restored.attendanceTarget,null);
    await waitFor("offline attendance restored",async () => (await status()).attendanceInstances === 3);
    await refused("registerAttendance",{...late,target:finalTarget,number:"03"});
    if(edited){
        assert.equal(restored.confirmedAlerts[edited.id],edited.contentRevision);
        await banner("absent");
    }
    assert.equal(restored.timetableRevision, published.timetableRevision);
    assert.equal(restored.countdownRevision, clocks.countdownRevision);
    assert.deepEqual(restored.countdownLinks,links);
    await refused("linkCountdown",await linkFields("exam",null));
    assert.equal(restored.calendarRevision, current.calendarRevision);
    await waitFor("offline calendar and countdowns", async () => {
        const s = await status();
        return s.calendarInstances === 1 && s.countdownInstances === 2;
    });
    await waitFor("offline timetable restored", async () => (await status()).timetableInstances === scheduleCount);
    mark("read-only offline mode and restart restore the last applied class data");

    disconnected = false;
    await waitFor("reconnect", async () => { const v = await status(); return v.online && v.realtime; });
    await call("POST", A + "/devices/" + first.deviceId + "/revoke", 200, op({}), teacherA);
    await waitFor("revocation", async () => !(await status()).bound);
    assert.equal((await status()).revision, null);
    await waitFor("timetable removed on revocation", async () => (await status()).timetableInstances === 0);
    assert.equal((await status()).timetableRevision, null);
    await waitFor("calendar and countdowns removed on revocation", async () => {
        const s = await status();
        return s.calendarInstances === 0 && s.countdownInstances === 0;
    });
    assert.equal((await status()).announcementRevision,null);
    assert.equal((await status()).attendanceRevision,null);
    await waitFor("attendance reverted on revocation",async () => (await status()).attendanceInstances === 0);
    await refused("registerAttendance",{...late,target:finalTarget,number:"03"});
    assert.deepEqual((await status()).confirmedAlerts,{});
    await pair(classB, teacherB, "隔离测试换班");
    await waitFor("new class binding", async () => (await status()).group === "排班尚未发布");
    assert.equal((await status()).timetableRevision, null);
    assert.equal((await status()).countdownRevision,null);
    assert.equal((await status()).countdownInstances,0);
    assert.deepEqual((await status()).countdownLinks,{});
    await refused("linkCountdown",target);
    assert.deepEqual(await devices(classA, teacherA), []);
    if (real) {
        const B = "/classes/" + classB;
        const before = (await call("GET", B + "/calendar", 200, undefined, teacherB)).result;
        assert.deepEqual(before.terms, []);
        await campus("preview", { categories: ["terms"] });
        const calendarStage = await campus("stage");
        const source = (await call("GET", B + "/imports/" + calendarStage.staged, 200, undefined, teacherB)).result;
        const target = (await peer()).revisions;
        const review = (await call("POST", B + "/imports/preview", 200, op({
            importId: calendarStage.staged, guard: target, mapping: [], categories: ["calendar"],
        }), teacherB)).result;
        assert(review.canCommit, JSON.stringify(review.issues));
        await campus("verify");
        await call("POST", B + "/imports/" + calendarStage.staged + "/commit", 200, op({
            previewId: review.previewId, sourceDigest: source.sourceDigest, guard: target,
        }), teacherB);
        const after = (await call("GET", B + "/calendar", 200, undefined, teacherB)).result;
        assert.deepEqual(after.terms, staged.package.terms);
        assert.deepEqual((await call("GET", A + "/calendar", 200, undefined, teacherA)).result.terms, terms);
        mark("verified calendar-only import into empty calendar, original class unchanged");
    }
    await campus("disconnect");
    assert.equal((await status()).mode, "未连接班级");
    mark("reconnect reconciliation, revocation, re-pair to another class and local exit");
} finally {
    await stopHost().catch(error => console.error("Isolated host normal shutdown:", error.message));
    for (const wire of wires) wire.destroy();
    await new Promise(resolve => proxy.close(resolve));
    await backend.close();
    await fs.writeFile(path.join(profile, "phase10-report.json"), JSON.stringify({
        steps, samples, timetableSamples, scheduleCount, milliseconds: Date.now() - start,
        environment: real ? "Windows host / loopback NestJS + PostgreSQL, fictional data" : "Windows host / loopback Mock, fictional data",
    }, null, 2));
    console.log("Evidence: " + path.join(profile, "phase10-report.json"));
}
