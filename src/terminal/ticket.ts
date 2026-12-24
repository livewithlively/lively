// 터미널 입장표 — 웹소켓 연결은 커스텀 헤더를 싣지 못해, 화면이 먼저 받아 둔 HttpOnly 쿠키로 누구인지 안다.
//  메모리에만 둔다. 서버가 다시 뜨면 비고, 화면이 새로 받는다. 구성원 id 는 워크스페이스마다 겹치므로 받은 워크스페이스에서만 통한다.
import crypto from "node:crypto";
import { registryModeActive } from "../org/tenancy/state.js";
import { currentTenant } from "../org/tenant-context.js";
import type { TicketLookup } from "./terminal-pty.js";

export const TICKET_COOKIE = "lively_term";
export const TICKET_TTL_MS = 12 * 60 * 60 * 1000; // 12h
const tickets = new Map<string, { userId: string; tenant: string | null; exp: number }>();

export function issueTicket(userId: string): string {
  const t = crypto.randomBytes(18).toString("hex");
  tickets.set(t, { userId, tenant: currentTenant()?.id ?? null, exp: Date.now() + TICKET_TTL_MS });
  return t;
}
/** 소켓의 워크스페이스 문맥 안에서 부른다. 셀프호스트 다중 워크스페이스는 그 문맥을 세션에서 되찾아 받은 곳과 다를 수 있고, 구성원 명부가 하나라 견주지 않는다. */
export const lookupTicket: TicketLookup = (cookieHeader) => {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0 || part.slice(0, eq).trim() !== TICKET_COOKIE) continue;
    const key = part.slice(eq + 1).trim();
    const rec = tickets.get(key);
    if (rec && rec.exp > Date.now()) return registryModeActive() || rec.tenant === (currentTenant()?.id ?? null) ? { userId: rec.userId } : null;
    if (rec) tickets.delete(key);
  }
  return null;
};
