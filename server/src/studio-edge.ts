import {lookup} from "node:dns/promises";
import {isIP} from "node:net";
import type {IncomingMessage,ServerResponse} from "node:http";
import type {NestExpressApplication} from "@nestjs/platform-express";
import {statSync} from "node:fs";
import {join} from "node:path";

export class StudioEdge {
  private address?:string;
  private validUntil=0;
  private resolving?:Promise<string|undefined>;
  constructor(private origin:string, private proxy=process.env.CW_PROXY) {}
  private async resolveProxy() {
    if (Date.now()<this.validUntil) return this.address;
    if (!this.resolving) this.resolving=lookup(this.proxy!,{family:4,all:true})
      .then(rows=>{
        const peers=[...new Set(rows.map(entry=>entry.address))];
        this.address=peers.length===1?peers[0]:undefined;
        this.validUntil=Date.now()+5000;
        return this.address;
      }).catch(()=>undefined).finally(()=>{this.resolving=undefined;});
    return this.resolving;
  }
  async check(req:IncomingMessage):Promise<number> {
    if (!this.proxy) return 0; // legacy proxy or an isolated test server
    delete req.headers["x-cw-client-ip"];
    const remote=req.socket.remoteAddress?.replace(/^::ffff:/,"");
    if (remote==="127.0.0.1" && req.method==="GET" && ["/health/live","/health/ready"].includes(req.url??"")) return 0;
    if (!remote || remote!==await this.resolveProxy()) return 403;
    if (req.headers.host?.toLowerCase()!==new URL(this.origin).host) return 421;
    if (req.headers["x-forwarded-proto"]!=="https") return 403;
    const ip=req.headers["x-real-ip"];
    if (typeof ip==="string" && isIP(ip)) req.headers["x-cw-client-ip"]=ip;
    return 0;
  }
  attach(app:NestExpressApplication) {
    app.disable("x-powered-by");
    app.use((req:IncomingMessage,res:ServerResponse,next:()=>void)=>{
      res.setHeader("X-Content-Type-Options","nosniff");
      res.setHeader("Referrer-Policy","same-origin");
      res.setHeader("X-Frame-Options","DENY");
      void this.check(req).then(status=>{
        if (status) {res.writeHead(status); res.end();return;}
        if (req.url==="/" || req.url?.startsWith("/index.html")) res.setHeader("Cache-Control","no-cache");
        next();
      },()=>{res.writeHead(503);res.end();});
    });
    const root=process.env.CW_STUDIO_DIR;
    if (root) {
      if (!statSync(join(root,"index.html")).isFile()) throw Error("Missing Studio entry");
      app.useStaticAssets(root,{index:"index.html",dotfiles:"deny",redirect:false});
    }
  }
}
