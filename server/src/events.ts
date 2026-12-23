import {Injectable} from "@nestjs/common";
import type {IncomingMessage,Server} from "node:http";
import WebSocket,{WebSocketServer} from "ws";
import type {BrowserIdentity,DeviceIdentity,Engine,Signal} from "../../contracts/phase10/campus.mjs";
import {validateEvent} from "../../contracts/phase10/validation.mjs";
import {Runtime} from "./runtime.js";
import {RateLimit} from "./http.js";

type Identity = BrowserIdentity | DeviceIdentity;
interface Subscription {
  req:IncomingMessage;
  identity:Identity;
  classes:Set<string>;
  subscribed:boolean;
  responded:boolean;
}
const send=(socket:WebSocket,message:object)=>{
  if (socket.readyState===WebSocket.OPEN) socket.send(JSON.stringify(message));
};
const canManage=(role:string)=>role==="homeroom" || role==="coHomeroom";

// A 4403 or a binding.revoked frame erases the classroom's local binding.
// Only classify explicit auth failures from socketIdentity, never a failed
// database transaction, an unavailable checkpoint or a transport exception.
class AccessDenied extends Error {
  constructor(readonly kind:Identity["kind"]) {super("WebSocket access denied");}
}
function identify(engine:Engine,req:IncomingMessage,heartbeat:boolean,previous?:Identity):Identity {
  let current:Identity;
  try {
    current=engine.socketIdentity(req,heartbeat);
  } catch(error) {
    const failure=error as {status?:number;body?:{code?:string;reason?:string}}|undefined;
    if (failure?.status===401 && failure.body?.code==="BINDING_REVOKED" && failure.body.reason==="BINDING_NOT_ACTIVE")
      throw new AccessDenied("device");
    if ((failure?.status===401 && failure.body?.code==="SESSION_EXPIRED") ||
        (failure?.status===403 && failure.body?.code==="FORBIDDEN")) throw new AccessDenied("teacher");
    throw error;
  }
  if (previous && (previous.kind==="device"
    ? current.kind!=="device" || current.bindingId!==previous.bindingId ||
      current.generation!==previous.generation || current.classId!==previous.classId
    : current.kind!=="teacher" || current.teacherId!==previous.teacherId)) {
    throw new Error("WebSocket identity changed");
  }
  return current;
}
function closeOnFailure(socket:WebSocket,sub:Subscription,error:unknown) {
  sub.subscribed=false;
  if (!(error instanceof AccessDenied) || error.kind!==sub.identity.kind) return socket.close(1011);
  if (sub.identity.kind==="device") {
    const {bindingId,generation}=sub.identity;
    send(socket,{type:"binding.revoked",bindingId,generation});
    socket.close(4403);
  } else socket.close(4401);
}

@Injectable()
export class Events {
  private readonly clients=new Map<WebSocket,Subscription>();
  private readonly ws=new WebSocketServer({noServer:true,maxPayload:8192,
    handleProtocols:protocols=>protocols.has("classwidget.v1")?"classwidget.v1":false});
  private timers:NodeJS.Timeout[]=[];
  private pending?:Promise<void>;
  private pruning?:Promise<void>;
  private stopping=false;

  constructor(private runtime:Runtime,private limiter:RateLimit) {}

  listen(server:Server) {
    server.on("upgrade",(req,socket,head)=>{
      void (async()=>{
        if (await this.runtime.edge.check(req) || !this.runtime.initialized) {
          socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");return;
        }
        if (req.url!=="/api/v1/events" || !req.headers["sec-websocket-protocol"]?.split(/,\s*/).includes("classwidget.v1")) {
          socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");return;
        }
        if (!this.limiter.check(req) || this.clients.size>=512) {
          socket.end("HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n");return;
        }
        const identity=await this.runtime.run(engine=>identify(engine,req,true),{});
        if (!socket.destroyed) this.ws.handleUpgrade(req,socket,head,ws=>this.accept(ws,req,identity));
      })().catch(error=>{
        const status=error instanceof AccessDenied
          ? (error.kind==="device"?"401 Unauthorized":"403 Forbidden")
          : "503 Service Unavailable";
        if (!socket.destroyed) socket.end("HTTP/1.1 "+status+"\r\nConnection: close\r\n\r\n");
      });
    });
    this.timers=[
      setInterval(()=>this.poll(),250),
      setInterval(()=>this.ping(),40_000),
      setInterval(()=>this.prune(),60_000)
    ];
  }

  private accept(socket:WebSocket,req:IncomingMessage,identity:Identity) {
    const sub:Subscription={req,identity,classes:new Set(),subscribed:false,responded:true};
    this.clients.set(socket,sub);
    socket.on("error",()=>{});
    socket.on("pong",()=>{
      sub.responded=true;
      if (sub.identity.kind==="device") void this.runtime.run(engine=>identify(engine,req,true,sub.identity),{})
        .catch(error=>closeOnFailure(socket,sub,error));
    });
    socket.on("message",raw=>{
      void (async()=>{
        let data:unknown;
        try {data=JSON.parse(raw.toString());} catch {}
        if (!validateEvent("subscribe")(data)) return send(socket,{type:"subscription.error",code:"INVALID_INPUT"});
        const command=data as {classIds?:string[]};
        const current=await this.runtime.run(engine=>identify(engine,req,true,sub.identity),{});
        if (current.kind==="device") {
          if (command.classIds!==undefined) return send(socket,{type:"subscription.error",code:"FORBIDDEN"});
          send(socket,{type:"subscribed",bindingId:current.bindingId,generation:current.generation});
        } else {
          const access=new Set(current.classes.map(([id])=>id));
          if (!command.classIds || command.classIds.some(id=>!access.has(id))) return send(socket,{type:"subscription.error",code:"FORBIDDEN"});
          sub.classes=new Set(command.classIds);
          send(socket,{type:"subscribed",classIds:[...sub.classes]});
        }
        sub.identity=current;
        sub.subscribed=true;
      })().catch(error=>closeOnFailure(socket,sub,error));
    });
    socket.on("close",()=>{
      this.clients.delete(socket);
      if (this.stopping || sub.identity.kind!=="device") return;
      const {bindingId}=sub.identity;
      if ([...this.clients.values()].some(client=>client.identity.kind==="device" && client.identity.bindingId===bindingId)) return;
      void this.runtime.run(engine=>engine.disconnect(bindingId),{}).catch(()=>console.error("Device disconnect update deferred"));
    });
  }

  private ping() {
    for (const [socket,sub] of this.clients) {
      if (!sub.responded) {socket.terminate();continue;}
      sub.responded=false;
      socket.ping();
    }
    // Sessions and assignments also expire while no events are being published.
    void this.refresh([]).catch(()=>{});
  }

  private prune() {
    if (this.pruning || !this.runtime.initialized) return;
    this.pruning=this.runtime.run(engine=>engine.prune(),{expireBefore:this.runtime.clock()}).then(async()=>{
      await this.runtime.settleDuties();
      await this.runtime.store.pruneSent();
    }).catch(()=>console.error("Campus expiry maintenance deferred")).finally(()=>{this.pruning=undefined;});
  }

  private poll() {
    if (this.pending) return;
    this.pending=this.flush().catch(()=>console.error("Campus event delivery deferred"))
      .finally(()=>{this.pending=undefined;});
  }
  private async flush() {
    if (!this.runtime.initialized) return;
    await this.runtime.deliver(async signals=>{
      if (this.clients.size) await this.refresh(signals);
    });
  }

  private async refresh(events:Signal[]) {
    if (!this.clients.size) return;
    const deliveries=await this.runtime.run(engine=>{
      const {classes}=engine.checkpoint();
      return [...this.clients].map(([socket,sub])=>{
        try {
          const current=identify(engine,sub.req,false,sub.identity);
          return {socket,sub,current,classes};
        } catch (error) {
          return {socket,sub,current:undefined,classes,error};
        }
      });
    },{}).catch(error=>{
      // No authorization snapshot. Deliver nothing, keep the outbox for
      // retry and let clients reconnect without revoking their local keys.
      for (const socket of this.clients.keys()) socket.close(1011);
      throw error;
    });
    for (const {socket,sub,current,classes,error} of deliveries) {
      if (!current) {
        closeOnFailure(socket,sub,error);
        continue;
      }
      if (!sub.subscribed) continue;
      const latest=new Map(events.filter(e=>e.kind!=="revoked").map(e=>[e.classId+"|"+e.kind,e]));
      if (current.kind==="teacher") {
        const roles=new Map(current.classes);
        for (const id of sub.classes) if (!roles.has(id)) {
          sub.classes.delete(id);
          send(socket,{type:"class.accessRevoked",classId:id});
        }
        for (const e of latest.values()) {
          if (!sub.classes.has(e.classId)) continue;
          const revisions=classes.get(e.classId)?.revisions as Record<string,number>|undefined;
          if (!revisions) continue;
          if (e.kind!=="devices") send(socket,{type:"class.changed",classId:e.classId,revisions});
          else if (canManage(roles.get(e.classId) ?? "")) send(socket,{type:"devices.changed",classId:e.classId,displayRevision:revisions.displayRevision});
        }
      } else if (latest.has(current.classId+"|display")) {
        const revisions=classes.get(current.classId)?.revisions as Record<string,number>|undefined;
        if (revisions) send(socket,{type:"display.changed",bindingId:current.bindingId,generation:current.generation,
          displayRevision:revisions.displayRevision});
      }
    }
  }

  async stop() {
    this.stopping=true;
    for (const timer of this.timers) clearInterval(timer);
    for (const socket of this.clients.keys()) socket.terminate();
    await Promise.allSettled([this.pending,this.pruning]);
  }
}
