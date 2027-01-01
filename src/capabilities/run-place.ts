// #6704 — 에이전트의 실행이 도는 컴퓨터를 보고(run_place) 바꾼다(run_move). 같은 대화가 다른 컴퓨터에서 이어진다. 세션은 세션 화면과 session_move 가 맡는다.
//  볼 수 있는 사람은 그 일을 맡긴 사람 · 에이전트의 책임자 · 관리자다(run_get 과 같은 자). 고를 수 있는 컴퓨터는 더 좁다 — 남의 개인 컴퓨터에서 셸을 돌리게 하지 않는다.
import { z } from "zod";
import type { Capability, CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "../http-error.js";
import { inId } from "../agent-runtime/plan.js";
import { parseRef } from "../agent-runtime/runs.js";
import { itemsPool } from "../db/client.js";
import { parseBody } from "./parse-body.js";
import { isAdmin } from "./principal.js";
import { isHumanSurface } from "./record-identity.js";

const refuse = (status: number, code: string, message: string): HttpError => new HttpError(status, message, { body: { code } });

/** 그 실행을 볼 수 있나 — 볼 수 있으면 실행 번호(r12). */
async function mineToMove(ref: string, user: LivelyUser): Promise<string> {
  if (user.appId || user.run) throw refuse(403, "person_only", "사람의 자격으로만 씁니다. 실행 중인 에이전트는 session_move 로 청합니다");
  const { source, id } = parseRef(ref), n = source === "conversation" ? inId("r", id) : null;
  if (n === null) throw refuse(409, "cannot_move", "에이전트의 실행만 컴퓨터를 바꿀 수 있습니다. 세션은 그 세션 화면에서 바꿉니다");
  const [r] = await (await import("../agent-runtime/store.js")).seenRuns(user.userId, { admin: isAdmin(user), open: false, limit: 1, id: n });
  if (!r) throw refuse(404, "no_such_run", "그 번호의 실행이 없거나 볼 수 없습니다");
  if (r.ended_at) throw refuse(409, "ended", "이미 끝난 실행입니다");
  return id;
}
/** 지금 자리와 이 사람이 고를 수 있는 자리. 어느 컴퓨터가 자리인지는 node/guest 의 runSeatOffered 가 정하고, 여기서는 그 가운데 함께 쓰는 것 · 본인의 것 · 에이전트에 정해 둔 것만 남긴다. */
async function placeFor(run: string, me: string) {
  const [{ placeStatus }, { homeNode }, { listNodes }] = await Promise.all([import("../agent-runtime/transfer-control.js"), import("../agent-runtime/run-live.js"), import("../node/store.js")]);
  const v = await placeStatus(run, null);
  if (!v) throw refuse(409, "not_started", "아직 시작하지 않았거나 컴퓨터를 바꿀 수 없는 실행입니다");
  const agent = (await itemsPool.query("SELECT COALESCE(agent->>'key', asked_agent) AS key FROM org_agent_run WHERE id=$1", [Number(run.slice(1))])).rows[0]?.key as string | null;
  const [home, nodes] = await Promise.all([homeNode(agent ?? null), listNodes()]), open = new Set(nodes.filter((n) => n.shared || n.owner_member === me || n.id === home).map((n) => n.id));
  return { ...v, choices: v.choices.filter((c) => c.here || c.place.kind === "central" || open.has(c.place.id)) };
}

const REF = z.string().min(3).max(200).describe("실행 번호 — run_list 가 준 «conversation:r3» 꼴");
const moveInput = {
  ref: REF,
  to: z.string().max(64).optional().describe("옮길 컴퓨터 — run_place 의 choices 가 준 노드 id. 중앙 컴퓨터면 central"),
  cancel: z.boolean().optional().describe("true 면 아직 떠나지 않은 이동을 그만둔다"),
};
const refOf = (req: { params?: unknown }): Record<string, unknown> => ({ ref: String((req.params as Record<string, string> | undefined)?.ref ?? "") });

export const runPlaceCapabilities: Capability[] = [{
  name: "run_place", title: "실행이 도는 컴퓨터 보기",
  description: "에이전트의 실행이 지금 어느 컴퓨터에서 도는지, 어느 컴퓨터로 바꿀 수 있는지(못 고르면 까닭), 바꾸는 중이면 어디까지 됐는지 본다. "
    + "{place, name, choices:[{place, name, here, fit, why, os, cpus, memMb}], move, last, guard}. 맡긴 사람 · 그 에이전트의 책임자 · 관리자만 본다.",
  scope: null, mutates: false, input: { ref: REF },
  expose: { mcp: true, rest: [{ method: "GET", paths: ["/api/ui/runs/:ref/place"], parse: refOf }] },
  handler: async (i: any, user: LivelyUser) => placeFor(await mineToMove(i.ref, user), user.userId),
}, {
  name: "run_move", title: "실행하는 컴퓨터 바꾸기",
  description: "에이전트의 실행을 다른 컴퓨터로 옮긴다. 같은 대화와 작업 폴더를 그대로 이어서 하고, 하던 도구가 끝난 다음에 옮긴다. 새 실행을 만들지 않는다. "
    + "AI 가 부르면 중앙 컴퓨터와 그 에이전트에 정해 둔 컴퓨터만 고를 수 있다. 다른 컴퓨터는 사람이 화면에서 고른다. reserved 는 옮기기로 했다는 뜻이고, 끝났는지는 run_place 로 본다.",
  scope: null, mutates: true, input: moveInput,
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/runs/:ref/place"], parse: (req) => ({ ...parseBody({ to: moveInput.to, cancel: moveInput.cancel })(req), ...refOf(req) }) }] },
  handler: async (i: any, user: LivelyUser, ctx?: CapabilityCtx) => {
    const run = await mineToMove(i.ref, user), [c, t] = await Promise.all([import("../agent-runtime/transfer-control.js"), import("../agent-runtime/transfer-texts.js")]);
    if (i.cancel === true) {
      const v = await c.cancelTransfer(run, null);
      if (v === "too-late") throw refuse(409, v, t.TOO_LATE);
      return { ok: v === "cancelled" };
    }
    const to = String(i.to ?? "").trim(), now = await placeFor(run, user.userId), central = to === "central" || to === "";
    if (i.to === undefined) throw refuse(400, "bad_input", "어느 컴퓨터에서 이어갈지(to)를 골라 주세요");
    //  지금 컴퓨터가 꺼져 있으면 옮기는 것이 아니라 중앙이 이어받는 것이다. 마지막 저장 지점에서 잇는다.
    if (central && now.place.kind === "node" && !(await import("../node/registry.js")).nodeOnline(now.place.id)) {
      const got = await (await import("../agent-runtime/execution-watch.js")).runs.recover(run);
      if (got === "started" || got === "soon") return { status: got === "soon" ? "recovering" : "reserved" };
      throw refuse(409, got, "중앙 컴퓨터에 저장된 내용이 없어 다른 컴퓨터에서 계속할 수 없습니다. 원래 컴퓨터가 다시 연결되면 이어집니다.");
    }
    const pick = now.choices.find((x) => (x.place.kind === "node" ? x.place.id === to : central));
    if (!pick) throw refuse(404, "no_such_node", "선택한 컴퓨터를 찾지 못했습니다. 화면을 새로고침한 뒤 다시 선택해 주세요.");
    if (!pick.fit) throw refuse(409, pick.why ?? "unfit", t.cannotPick(pick.why, central));
    const human = await isHumanSurface(user, ctx);
    if (!human && !pick.isolated) throw refuse(403, "human_only", "이 컴퓨터는 사람이 화면에서 골라야 합니다");
    const r = await c.requestTransfer(run, run, undefined, { reason: "맡긴 쪽이 컴퓨터를 골랐다", remaining: "하던 일을 이어서 한다", tools: [], chosen: true, destination: pick.place });
    if (!("plan" in r)) throw refuse(409, r.status, t.moveRefused(r.status));
    return { status: r.status, to: pick.name };
  },
}];
