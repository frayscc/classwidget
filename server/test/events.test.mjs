import "reflect-metadata";
import assert from "node:assert/strict";
import {once} from "node:events";
import {createServer} from "node:http";
import test from "node:test";
import WebSocket from "ws";
import {Events} from "../dist/events.js";

const identity={kind:"device",classId:"a",bindingId:"binding-test",generation:2};
const revoked={status:401,body:{code:"BINDING_REVOKED",reason:"BINDING_NOT_ACTIVE"}};
const changed=[{classId:"a",kind:"display"}];
const wait=(ws,event)=>once(ws,event,{signal:AbortSignal.timeout(4000)});

// A real client/server WebSocket pair, injecting faults on either side
// of the identity check, without changing the production Runtime.
async function fixture(t) {
  let mode="ok";
  const runtime={
    initialized:true,
    edge:{check:async()=>0},
    async run(execute){
      if(mode==="transaction") throw new Error("database busy");
      const result=await execute({
        checkpoint:()=>({classes:new Map([["a",{revisions:{displayRevision:17}}]])}),
        disconnect:()=>{},
        socketIdentity:()=>{
          if(mode==="auth") throw revoked;
          if(mode==="exception") throw new Error("interrupted");
          if(mode==="mismatch") return {...identity,generation:3};
          if(mode==="expired") throw {status:401,body:{code:"SESSION_EXPIRED"}};
          if(mode==="teacher") return {kind:"teacher",teacherId:"a",classes:[["a","subject"]]};
          return identity;
        }
      });
      if(mode==="commit") throw revoked; // not thrown by identity validation
      return result;
    },
    async deliver(){}
  };
  const events=new Events(runtime,{check:()=>true});
  const server=createServer();
  events.listen(server);
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(async()=>{
    mode="ok";
    await events.stop();
    await new Promise(resolve=>server.close(resolve));
  });
  function connect(){
    return new WebSocket("ws://127.0.0.1:"+server.address().port+"/api/v1/events","classwidget.v1");
  }
  async function open(teacher=false){
    mode=teacher?"teacher":"ok";
    const ws=connect(),messages=[];
    ws.on("message",raw=>messages.push(JSON.parse(raw.toString())));
    await wait(ws,"open");
    return {ws,messages};
  }
  return {open,connect,events,set:value=>mode=value};
}

async function subscribe(ws) {
  const response=wait(ws,"message");
  ws.send(JSON.stringify({type:"subscribe"}));
  assert.equal(JSON.parse((await response)[0]).type,"subscribed");
}

test("upgrade returns 503 on runtime failures, 401 only for explicit device revocation",async t=>{
  const {connect,set}=await fixture(t);
  for(const [mode,status] of [["transaction",503],["exception",503],["commit",503],["auth",401]]){
    set(mode);
    const ws=connect();
    const [,res]=await wait(ws,"unexpected-response");
    assert.equal(res.statusCode,status);
    res.resume();
  }
});
for (const phase of ["subscribe","pong","refresh"]) {
  test(phase+" closes temporarily on storage failure and permanently only on real revocation",async t=>{
    const {open,events,set}=await fixture(t);
    for(const mode of ["transaction","exception","commit","mismatch","auth"]){
      const {ws,messages}=await open();
      if (phase!=="subscribe") await subscribe(ws);
      messages.length=0;
      const close=wait(ws,"close");
      set(mode);
      if(phase==="subscribe") ws.send(JSON.stringify({type:"subscribe"}));
      else if(phase==="pong") ws.pong();
      else if(mode==="transaction" || mode==="commit") await assert.rejects(events.refresh(changed));
      else await events.refresh(changed);
      const [code]=await close;
      assert.equal(code,mode==="auth"?4403:1011,mode);
      assert.deepEqual(messages,mode==="auth"?[{type:"binding.revoked",bindingId:identity.bindingId,generation:2}]:[]);
      set("ok");
    }
    const {ws}=await open();
    await subscribe(ws);
    const delivery=wait(ws,"message");
    await events.refresh(changed);
    assert.equal(JSON.parse((await delivery)[0]).type,"display.changed");
  });
}
test("teacher authentication errors are distinct from temporary failures",async t=>{
  const {open,set}=await fixture(t);
  for(const mode of ["exception","expired"]){
    const {ws,messages}=await open(true);
    const close=wait(ws,"close");
    set(mode);
    ws.send(JSON.stringify({type:"subscribe",classIds:["a"]}));
    assert.equal((await close)[0],mode==="expired"?4401:1011);
    assert.deepEqual(messages,[]);
  }
});
