import "reflect-metadata";
import {Module} from "@nestjs/common";
import {NestFactory} from "@nestjs/core";
import type {NestExpressApplication} from "@nestjs/platform-express";
import type {Server} from "node:http";
import {pathToFileURL} from "node:url";
import {Runtime} from "./runtime.js";
import {CampusController,RateLimit} from "./http.js";
import {Events} from "./events.js";

@Module({controllers:[CampusController],providers:[Runtime,RateLimit,Events]})
class CampusModule {}

export async function startCampus() {
  const app=await NestFactory.create<NestExpressApplication>(CampusModule,{bodyParser:false,logger:["error","warn"],abortOnError:false});
  const runtime=app.get(Runtime);
  const events=app.get(Events);
  const server=app.getHttpServer() as Server;
  try {
    runtime.edge.attach(app);
    await runtime.start();
    server.requestTimeout=15_000;
    server.headersTimeout=10_000;
    events.listen(server);
    await app.listen(runtime.config.port,runtime.config.host);
  } catch (error) {
    await events.stop();
    await app.close();
    await runtime.stop();
    throw error;
  }
  return {server,runtime,stop:async()=>{
    await events.stop();
    await app.close();
    await runtime.stop();
  }};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const running=await startCampus();
  console.log("ClassWidget campus HTTP ready");
  for (const signal of ["SIGTERM","SIGINT"] as const) process.once(signal,()=>{void running.stop();});
}
