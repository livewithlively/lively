// 에이전트에게 딸린 자격(코드 저장소 #6667 · 바깥 앱 계정 #6818)을 다룰 수 있는 사람인가 — 화면에 로그인한 책임자 본인이나 관리자.
//  에이전트에게 일을 맡길 수 있는 사람이면 누구나 그 자격을 간접으로 쓰게 된다. 그래서 보는 것까지 사람이 화면에서만 한다. 세션의 AI · 앱 · 실행 중인 에이전트는 받지 않는다.
import type { CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import { itemsPool } from "../db/client.js";
import { agentRecordEnabled } from "../v6/record/enabled.js";
import { isAdmin } from "./principal.js";
import { isHumanSurface } from "./record-identity.js";
import { HttpError } from "./rest-util.js";

export interface OwnedAgent { id: number; key: string; name: string; stage: string; sponsor_member: string }

/** what — 받침으로 끝나는 이름(«코드 저장소 자격» · «바깥 앱 계정»). 거절하는 말에 쓴다. */
export async function agentForOwner(input: { agent?: unknown }, user: LivelyUser, ctx: CapabilityCtx | undefined, what: string): Promise<OwnedAgent> {
  if (!(await agentRecordEnabled())) throw new HttpError(404, "이 워크스페이스에는 에이전트 기록이 켜져 있지 않습니다", { body: { code: "not_enabled" } });
  if (!(await isHumanSurface(user, ctx))) throw new HttpError(403, `에이전트의 ${what}은 사람이 화면에서 다룹니다`, { body: { code: "human_only" } });
  const key = typeof input.agent === "string" ? input.agent.trim() : "", a = (await itemsPool.query(`SELECT id, key, name, stage, sponsor_member FROM agent WHERE key = $1`, [key])).rows[0] as OwnedAgent | undefined;
  if (!a) throw new HttpError(404, `에이전트 '${key}' 가 없습니다`);
  if (!isAdmin(user) && a.sponsor_member !== user.userId) throw new HttpError(403, `${what}은 이 에이전트의 책임자나 관리자가 다룹니다`, { body: { code: "not_sponsor" } });
  return a;
}
export const retiredRefusal = (a: OwnedAgent, what: string): HttpError => new HttpError(409, `«${a.name}» 는 물러난 에이전트라 ${what}을 넣지 않습니다`, { body: { code: "retired" } });
/** 넣는 사이에 물러났나 — 물러나는 트랜잭션이 이 줄을 쥐고 있으면 끝날 때까지 기다렸다가 본다(FOR SHARE). 그보다 늦게 물러나면 그쪽이 지운다(v6/record/service). */
export const retiredMeanwhile = async (a: OwnedAgent): Promise<boolean> => (await itemsPool.query(`SELECT stage FROM agent WHERE id = $1 FOR SHARE`, [a.id])).rows[0]?.stage === "retired";
