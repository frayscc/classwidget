import {readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {createCampus} from "./campus.mjs";
export {digest} from "./campus.mjs";
const seed=JSON.parse(readFileSync(new URL("./fixtures/campus.json",import.meta.url)));
export const createMock=(options={})=>createCampus({school:seed.school,seed,now:()=>Date.parse(seed.clock),...options});

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const port=Number(process.env.CW_MOCK_PORT ?? 4100);
  const fixedClock=Date.parse(process.env.CW_MOCK_CLOCK ?? seed.clock);
  if (!Number.isFinite(fixedClock)) throw Error("CW_MOCK_CLOCK must be an ISO timestamp");
  const started=Date.now();
  const mock=createMock({now:()=>fixedClock+Date.now()-started,allowedOrigin:process.env.CW_MOCK_ORIGIN,
    defaults:JSON.parse(process.env.CW_MOCK_DEFAULTS ?? "{}")});
  mock.server.listen(port,"127.0.0.1",()=>console.log("ClassWidget mock at http://127.0.0.1:"+mock.server.address().port+"/api/v1"));
}
