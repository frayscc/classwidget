import {createRequire} from "node:module";
import {execFileSync} from "node:child_process";
import {mkdtemp, rm} from "node:fs/promises";
import {once} from "node:events";
import {createServer} from "node:net";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomUUID} from "node:crypto";
import {pathToFileURL, fileURLToPath} from "node:url";
import {startCampus} from "../server/dist/main.js";

async function browserPort() {
    // Some Windows machines allocate ephemeral ports such as 1723, blocked by Edge.
    for (let i = 0; i < 20; i++) {
        try {
            return await localPort(32000 + Math.floor(Math.random() * 20000));
        } catch (error) {
            if (!["EADDRINUSE","EACCES"].includes(error.code)) throw error;
        }
    }
    throw Error("No local Studio preview port available");
}

async function localPort(requested = 0) {
    const probe = createServer();
    probe.listen(requested, "127.0.0.1");
    await once(probe, "listening");
    const {port} = probe.address();
    await new Promise(resolve => probe.close(resolve));
    return port;
}

// Use only the isolated Postgres installed with the server test dependencies.
export async function localServer(school, withStudio) {
    const require = createRequire(new URL("../server/package.json", import.meta.url));
    const {default: EmbeddedPostgres} = await import(pathToFileURL(require.resolve("embedded-postgres")));
    const port = await localPort();
    const databaseDir = await mkdtemp(join(tmpdir(), "cw-desktop-pg-"));
    const password = randomUUID();
    const pg = new EmbeddedPostgres({
        databaseDir, port, user: "postgres", password,
        authMethod: "scram-sha-256", persistent: true,
        initdbFlags: ["--locale=C", "--encoding=UTF8"],
        postgresFlags: ["-c", "listen_addresses=127.0.0.1"],
        onLog() {}, onError(message) { console.error(String(message)); },
    });
    let started = false;
    let app, frontend, browser;
    async function close() {
        try {
            await browser?.close();
            await frontend?.close();
            await app?.stop();
        }
        finally {
            if (started) await pg.stop();
            await rm(databaseDir, {recursive: true, force: true});
        }
    }
    try {
        await pg.initialise();
        await pg.start();
        started = true;
        await pg.createDatabase("campus");
        for (const key of Object.keys(process.env)) if (key.startsWith("CW_")) delete process.env[key];
        const uiPort = withStudio ? await browserPort() : null;
        const origin = withStudio ? "http://127.0.0.1:" + uiPort : "https://classwidget.test";
        const admin = {username: "admin", password: randomUUID()};
        Object.assign(process.env, {
            CW_DB_PORT: String(port), CW_DB_HOST: "127.0.0.1", CW_DB_NAME: "campus",
            CW_DB_USER: "postgres", CW_DB_PASSWORD: password, CW_LISTEN: "127.0.0.1",
            CW_PORT: "0", CW_ORIGIN: origin, CW_ISOLATED_TEST: "1", CW_SCHOOL_ID: school.schoolId,
            CW_SCHOOL_NAME: school.name, CW_BOOTSTRAP_USER: admin.username,
        });
        for (const task of ["migrate", "bootstrap"]) {
            execFileSync(process.execPath, ["dist/cli.js", task], {
                cwd: new URL("../server/", import.meta.url), windowsHide: true,
                input: task === "bootstrap" ? admin.password : "",
            });
        }
        app = await startCampus();
        async function verifyStudio({username, password}, group, screenshot) {
            const studio = createRequire(new URL("../studio/package.json", import.meta.url));
            const {preview} = await import(pathToFileURL(studio.resolve("vite")));
            frontend = await preview({
                root: fileURLToPath(new URL("../studio", import.meta.url)), configFile: false,
                preview: {host: "127.0.0.1", port: uiPort, strictPort: true,
                    proxy: {"/api/v1": {target: "http://127.0.0.1:" + app.server.address().port, ws: true}}},
            });
            const {chromium} = studio("playwright");
            browser = await chromium.launch({channel: "msedge", headless: true});
            const page = await browser.newPage({viewport: {width:1366,height:768}});
            page.setDefaultTimeout(12000);
            let subscribed = false;
            page.on("websocket", link => link.on("framereceived", ({payload}) => {
                if (JSON.parse(String(payload)).type === "subscribed") subscribed = true;
            }));
            await page.goto(origin);
            await page.getByLabel("学校 ID").fill(school.schoolId);
            await page.getByLabel("教师账号").fill(username);
            await page.getByLabel("密码", {exact:true}).fill(password);
            await page.getByRole("button", {name:"登录", exact:true}).click();
            await page.getByText(group, {exact:true}).first().waitFor();
            await page.getByText("本组已确认", {exact:true}).waitFor();
            await page.locator(".badge").filter({hasText:"设备已应用"}).first().waitFor();
            await page.screenshot({path:screenshot});
            if (!subscribed) throw Error("Studio WS subscription missing");
            await page.getByRole("button", {name:"课程表", exact:true}).click();
            const subject = page.getByLabel("周一 第 1 节 科目", {exact:true});
            await subject.fill("隔离课堂");
            await page.getByRole("button", {name:"检查并发布", exact:true}).click();
            const updated = page.waitForResponse(r => r.request().method() === "PUT" && r.url().endsWith("/timetable"));
            await page.getByRole("button", {name:"确认发布", exact:true}).click();
            const response = await updated;
            if (!response.ok()) throw Error("Studio timetable publication rejected");
            const published = await response.json();
            await page.getByText("当前已发布", {exact:true}).waitFor();
            await page.screenshot({path:screenshot.replace(/studio\.png$/, "studio-timetable.png")});
            const click = name => page.getByRole("button", {name, exact:true}).click();
            await click("倒计时");
            await click("编辑 虚构班级春游");
            await page.getByLabel("事件名称", {exact:true}).fill("隔离倒计时测试");
            await click("加入草稿");
            await click("检查并发布");
            const pushed = page.waitForResponse(r => r.request().method() === "PUT" && r.url().endsWith("/countdowns"));
            await click("确认发布");
            const events = await pushed;
            if (!events.ok()) throw Error("Studio countdown publication rejected");
            const countdowns = await events.json();
            await page.getByRole("button", {name:"编辑 隔离倒计时测试",exact:true}).waitFor();
            await page.screenshot({path:screenshot.replace(/studio\.png$/, "studio-countdowns.png")});
            await click("班级通知");
            await click("新建通知");
            await page.getByLabel("通知标题",{exact:true}).fill("演练阅读日");
            await page.getByLabel("通知正文",{exact:true}).fill("请带好图书和读书笔记。");
            await click("核对并发送");
            const sent = page.waitForResponse(r => r.request().method()==="POST" && r.url().endsWith("/announcements"));
            await click("确认发送");
            const responseNotice=await sent;
            if (!responseNotice.ok()) throw Error("Studio notice publication rejected");
            const noticeState=await responseNotice.json();
            await page.getByRole("button",{name:"查看 演练阅读日",exact:true}).waitFor();
            await page.screenshot({path:screenshot.replace(/studio\.png$/, "studio-announcements.png")});
            async function verifyAttendance() {
                await click("考勤管理");
                await click("启用平台考勤");
                await page.getByRole("checkbox",{name:"已核对班级名单"}).check();
                const post = () => page.waitForResponse(r => r.request().method()==="POST" && r.url().endsWith("/attendance"));
                const enabling = post();
                await click("确认启用");
                if (!(await enabling).ok()) throw Error("Attendance activation rejected");
                await click("上午");
                await click("请假");
                const number = page.getByLabel("学号或姓名",{exact:true});
                await number.fill("07");
                const save = post();
                await number.press("Enter");
                const response = await save;
                if (!response.ok()) throw Error("Studio morning leave rejected");
                return response.json();
            }
            async function verifyAttendanceReturn() {
                // Wait on the already-open page: no refresh, no fixture writes.
                const row = page.locator(".at-half").filter({hasText:"下午"});
                await row.locator(".badge").filter({hasText:"迟到"}).first().waitFor();
                await row.locator(".badge").filter({hasText:"请假"}).first().waitFor();
                await page.locator(".top-sync").filter({hasText:"设备已应用"}).waitFor();
                await page.screenshot({path:screenshot.replace(/studio\.png$/, "studio-attendance.png")});
                await browser.close();
                browser = null;
            }
            return {published,countdowns,noticeState,verifyAttendance,verifyAttendanceReturn};
        }
        return {server: app.server, origin, close, admin, verifyStudio};
    } catch (error) {
        await close();
        throw error;
    }
}
