import type {IncomingHttpHeaders, IncomingMessage, ServerResponse} from "node:http";
export interface School { schoolId: string; name: string; timeZone: string }
export type JsonRow = Record<string, unknown>;
export type CampusState = Record<string, Map<string, JsonRow>>;
export interface BrowserIdentity { kind: "teacher"; teacherId: string; classes: [string, string][] }
export interface DeviceIdentity { kind: "device"; classId: string; bindingId: string; generation: number }
export interface Signal { kind: string; classId: string; bindingId?: string; generation?: number }
export interface Engine {
  authorizeSchoolAdmin(req: {headers: IncomingHttpHeaders}): 200|401|403;
  dispatch(req: IncomingMessage, res: Pick<ServerResponse, "setHeader" | "writeHead" | "end">): Promise<void>;
  checkpoint(): CampusState;
  socketIdentity(req: {headers: IncomingHttpHeaders}, heartbeat?: boolean): BrowserIdentity | DeviceIdentity;
  disconnect(bindingId: string): void;
  resetPresence(): void;
  prune(): void;
  dueDutyClasses(): string[];
  settleDuty(classId: string): void;
}
export function digest(value:unknown):string;
export function createCampus(options: {
  school: School; snapshot: CampusState; allowedOrigin: string; persistent: true; now: () => number;
  defaults?: Record<string, number>;
  passwords: {hash(password: string): string; verify(password: string, stored?: string): boolean};
  notify?: (data: Signal) => void;
  audit?: (data: JsonRow) => void;
  log?: (...values: unknown[]) => void;
}): Engine;
