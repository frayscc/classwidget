import {All, Controller, Get, Req, Res, Injectable} from "@nestjs/common";
import {randomUUID} from "node:crypto";
import {Readable} from "node:stream";
import type {IncomingMessage,ServerResponse,OutgoingHttpHeaders} from "node:http";
import {Runtime} from "./runtime.js";
import {digest} from "../../contracts/phase10/campus.mjs";
import type {Scope} from "./campus-state.js";
import {serveDesktopUpdate} from "./desktop-update.js";
import {SceneLibrary, SceneError} from "./scenes.js";
import {sceneBytes} from "../../contracts/phase10/scene-model.mjs";

class RequestFailure extends Error {
  constructor(readonly status:number, readonly code:string, readonly reason:string) {super(reason);}
}
function commandScope(req:IncomingMessage,chunks:Buffer[]):Scope|undefined {
  const {pathname:path,searchParams}=new URL(req.url ?? "/","http://localhost");
  const route=path.match(/^\/api\/v1\/(?:admin\/)?classes\/([^/]+)/);
  if (route) {
    try {
      const scope:Scope={classId:decodeURIComponent(route[1])};
      if (req.method==="GET") {
        const resource=path.slice(route[0].length);
        const date=searchParams.get("date"),from=searchParams.get("from"),to=searchParams.get("to");
        const iso=/^\d{4}-\d{2}-\d{2}$/;
        if (resource==="/duty/days" && from && to && iso.test(from) && iso.test(to))
          scope.window={from,to};
        if (resource==="/attendance" && (!date || iso.test(date)))
          scope.window={from:date ?? undefined,to:date ?? undefined,attendance:"day"};
        if (["/devices","/roster","/calendar","/timetable","/announcements","/countdowns","/duty/plan"].includes(resource))
          scope.window={};
      }
      // Limit batch loading to the named classrooms. The engine validates
      // every destination's assignment and the entire command before mutation.
      if (req.method==="POST" && path===route[0]+"/announcements") {
        const ids=JSON.parse(Buffer.concat(chunks).toString("utf8"))?.additionalClassIds;
        if (Array.isArray(ids) && ids.length<=99 && ids.every(id=>typeof id==="string" && /^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$/.test(id)))
          scope.additionalClassIds=ids;
      }
      return scope;
    } catch {return {};}
  }
  // A public exchange uses shared pairing, binding and class metadata only.
  if (path==="/api/v1/device/pairings/exchange") return {};
  const token=req.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token) return {};
  const scope:Scope={tokenHash:digest(token)};
  if (req.method==="GET" && path==="/api/v1/device/display") scope.window={attendance:"ranking"};
  if (req.method==="GET" && path==="/api/v1/device/context") scope.window={};
  if (req.method==="POST" && path==="/api/v1/device/applied") scope.window={};
  return scope;
}
// Narrow the transaction's candidate operation rows. Dispatch remains the
// authority for request validation and per-user/class idempotency.
function operationId(req:IncomingMessage,chunks:Buffer[]):string|undefined {
  try {
    const value=req.method==="GET"
      ? decodeURIComponent(new URL(req.url ?? "/","http://localhost").pathname.match(/\/operations\/([^/]+)$/)?.[1] ?? "")
      : chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8"))?.operationId : undefined;
    if (typeof value==="string" && /^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$/.test(value)) return value;
  } catch { /* Let dispatch report malformed paths and JSON. */ }
}
function sendError(res:ServerResponse,status:number,code:string,reason:string) {
  const requestId=randomUUID();
  res.writeHead(status,{"Cache-Control":"no-store","Content-Type":"application/json","X-Request-Id":requestId,
    ...(status===429?{"Retry-After":"60"}:{})});
  res.end(JSON.stringify({code,reason,requestId}));
}

@Injectable()
export class RateLimit {
  private buckets=new Map<string,{until:number;count:number}>();
  check(req:IncomingMessage) {
    const now=Date.now();
    if (this.buckets.size>4096) for (const [key,bucket] of this.buckets) if (bucket.until<=now) this.buckets.delete(key);
    const address=req.headers["x-cw-client-ip"] ?? req.socket.remoteAddress ?? "local";
    const path=req.url?.split("?")[0] ?? "";
    const sensitive=path.startsWith("/api/v1/auth/") || path.includes("/pairings") || path.startsWith("/api/v1/installation");
    const key=String(address)+"|"+(sensitive?"credential":"api");
    let bucket=this.buckets.get(key);
    if (!bucket || bucket.until<=now) {
      if (this.buckets.size>=8192) return false;
      bucket={until:now+60_000,count:0};
      this.buckets.set(key,bucket);
    }
    return ++bucket.count<=(sensitive?45:1200);
  }
}

@Controller()
export class CampusController {
  private scenes?:SceneLibrary;
  constructor(private runtime:Runtime,private limiter:RateLimit) {}

  @Get("health/live")
  live() { return {live:true}; }

  @Get("health/ready")
  async ready(@Res() res:ServerResponse) {
    const ready=await this.runtime.ready();
    res.writeHead(ready?200:503,{"Content-Type":"application/json"});
    res.end(JSON.stringify({ready}));
  }

  @All("api/v1/{*path}")
  async api(@Req() req:IncomingMessage,@Res() res:ServerResponse) {
    if (!this.limiter.check(req)) return sendError(res,429,"RATE_LIMITED","RETRY_LATER");
    try {
      const setup=req.url?.split("?")[0]==="/api/v1/installation";
      if (!setup && !this.runtime.initialized) return sendError(res,503,"SETUP_REQUIRED","SETUP_REQUIRED");
      if (req.url?.startsWith("/api/v1/desktop-updates/")) {
        return await serveDesktopUpdate(req,res,this.runtime.config.releases);
      }
      const scene=req.url?.match(/^\/api\/v1\/scenes(?:\/([a-z0-9-]{1,64}))?$/);
      const limit=setup?4096:scene?sceneBytes:1_000_000;
      const chunks:Buffer[]=[];
      let size=0;
      if (Number(req.headers["content-length"])>limit) throw new RequestFailure(422,"INVALID_INPUT","BODY_TOO_LARGE");
      for await (const value of req) {
        const chunk=Buffer.from(value);
        size+=chunk.length;
        if (size>limit) throw new RequestFailure(422,"INVALID_INPUT","BODY_TOO_LARGE");
        chunks.push(chunk);
      }
      if (setup) {
        if (!this.runtime.config.dataDir) return sendError(res,404,"NOT_FOUND","NOT_FOUND");
        let status=200;
        if (req.method==="POST") {
          if (req.headers.origin!==this.runtime.config.origin) return sendError(res,403,"FORBIDDEN","INVALID_ORIGIN");
          if (req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase()!=="application/json")
            return sendError(res,415,"INVALID_INPUT","JSON_REQUIRED");
          let body:unknown;
          try {body=JSON.parse(Buffer.concat(chunks).toString("utf8"));} catch {return sendError(res,422,"INVALID_INPUT","INVALID_JSON");}
          status=this.runtime.initialize(body);
          if (status!==201) {
            const code=status===409?"SETUP_COMPLETE":status===403?"INVALID_SETUP_TOKEN":"INVALID_INPUT";
            return sendError(res,status,code,code);
          }
        } else if (req.method!=="GET") return sendError(res,405,"METHOD_NOT_ALLOWED","METHOD_NOT_ALLOWED");
        res.writeHead(status,{"Cache-Control":"no-store","Content-Type":"application/json; charset=utf-8"});
        res.end(JSON.stringify(this.runtime.installation()));
        return;
      }
      if (scene) {
        const dir=this.runtime.config.dataDir;
        if (!dir) return sendError(res,404,"NOT_FOUND","NOT_FOUND");
        const id=scene[1];
        const library=this.scenes??=new SceneLibrary(dir);
        const headers={"Content-Type":"application/json","Cache-Control":"no-store"};
        if (req.method==="GET") {
          const bytes=id?library.get(id):Buffer.from(JSON.stringify(library.list()));
          res.writeHead(200,{...headers,"Content-Length":bytes.length});
          res.end(bytes);
          return;
        }
        if (req.method!==(id?"DELETE":"POST")) return sendError(res,405,"METHOD_NOT_ALLOWED","METHOD_NOT_ALLOWED");
        if (!id && req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase()!=="application/json")
          return sendError(res,415,"INVALID_INPUT","JSON_REQUIRED");
        // Finish the authorization transaction before changing the file library.
        const status=await this.runtime.run(engine=>engine.authorizeSchoolAdmin(req),{});
        if (status!==200) throw new RequestFailure(status,"FORBIDDEN","ADMIN_REQUIRED");
        const result=id?library.remove(id):library.add(Buffer.concat(chunks));
        res.writeHead(id?204:201,headers);
        res.end(result?JSON.stringify(result):undefined);
        return;
      }
      const command=Object.assign(Readable.from(chunks),{url:req.url,headers:req.headers,method:req.method}) as IncomingMessage;
      const scope=commandScope(req,chunks);
      if (scope) scope.operationId=operationId(req,chunks);
      const output=await this.runtime.run(async engine=>{
        let status=503;
        let body:string|undefined;
        const headers:OutgoingHttpHeaders={};
        const capture={
          setHeader(name:string,value:string) {headers[name]=value;},
          writeHead(code:number,additional:OutgoingHttpHeaders) {status=code; Object.assign(headers,additional);},
          end(value?:string) {body=value;}
        };
        await engine.dispatch(command,capture as unknown as ServerResponse);
        if (status>=500) throw new RequestFailure(503,"TEMPORARY_FAILURE","REQUEST_ROLLED_BACK");
        return {status,headers,body};
      },scope);
      res.writeHead(output.status,output.headers);
      res.end(output.body);
    } catch (error) {
      if (res.destroyed) return;
      if (res.headersSent) {res.destroy();return;}
      if (error instanceof RequestFailure) return sendError(res,error.status,error.code,error.reason);
      if (error instanceof SceneError) return sendError(res,error.status,"BUSINESS_RULE",error.message);
      console.error("Campus request rolled back");
      sendError(res,503,"TEMPORARY_FAILURE","CAMPUS_UNAVAILABLE");
    }
  }
}
