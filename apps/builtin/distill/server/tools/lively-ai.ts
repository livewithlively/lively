// 누가 증류하나(#6128) — 라이블리 AI와 연결한 AI 계정 가운데 고르고, 이번 주에 쓴 크레딧과 쉬는 까닭을 본다.
import type { Capability } from "../../../../../src/capabilities/types.js";
import type { LivelyUser } from "../../../../../src/context.js";
import { z } from "zod";
import { actorOf, audit, itemsPool, lively, restOnly, restWork } from "../core.js";
import { getDistiller, listDistillers } from "../distill/distiller.js";
import { asBy, askUse, BY, byOf, choice, forgetRest, setWorkspaceBy, useNow } from "../lively-ai/use.js";

async function view(): Promise<Record<string, unknown>> {
  const [c, { base, from, ...use }, duties] = await Promise.all([choice(), useNow(), listDistillers()]);
  if (base) c.base = base;   // 방금 들은 값이 적어 둔 값보다 새것이다
  return {
    workspace: c.workspace, base: c.base ?? "account", from: c.workspace === null ? from : null, others: byOf(c, null), use,
    duties: duties.map((d) => ({ id: Number(d.id), key: d.key, chosen: c.duties.get(Number(d.id)) ?? null, by: byOf(c, d.id) })),
  };
}

export const livelyAiCapabilities: Capability[] = [
  restWork("org_distill_by_get", "누가 증류하나 보기",
    "증류 업무마다 누가 증류하는지와, 라이블리 AI를 지금 쓸 수 있는지를 본다. 값은 lively(라이블리 AI — 라이블리가 모델을 정해 돌리고 쓴 만큼 AI 크레딧에서 뺀다)와 account(워크스페이스에 연결한 AI 계정)다. " +
    "workspace = 워크스페이스 설정(정하지 않았으면 null 이고 base 를 따른다) · base = 아무것도 정하지 않았을 때 증류하는 쪽 · from = base 가 라이블리 AI로 바뀔 날(정해지지 않았으면 null. 연결한 AI 계정을 계속 쓰려면 그 전에 워크스페이스를 account 로 정한다) · duties[].chosen = 업무에 따로 정한 값(null 이면 워크스페이스 설정을 따른다) · duties[].by = 실제로 증류하는 쪽 · others = 맡은 업무가 없는 자료를 증류하는 쪽. " +
    "use.state 가 open 이면 쓸 수 있고, blocked 면 use.message 의 까닭으로 use.until 까지 쉬고, none 이면 이 워크스페이스에서는 쓸 수 없고, unknown 이면 확인하지 못한 것이다. open 이 아니면 lively 로 정한 업무는 쉬고 자료는 기다린다(AI 계정으로 넘어가지 않는다). " +
    "use.used 와 use.limit 은 이번 주에 증류가 쓴 크레딧과 쓸 수 있는 크레딧이다(limit 이 null 이면 한도가 없다 · priced 가 false 면 세기만 하고 빼지 않는다). 바꾸기는 org_distill_by_set.",
    [{ method: "GET", paths: ["/api/ui/org/distillers/by"], parse: () => ({}) }], view),
  restOnly("org_distill_by_set", "누가 증류하나 정하기",
    "증류를 라이블리 AI로 돌릴지(lively), 연결한 AI 계정으로 돌릴지(account) 정한다. duty 를 비우면 워크스페이스 설정이고, 주면 그 업무만 따로 정한다. by=null 이면 정한 값을 지운다(업무는 워크스페이스 설정을 따르고, 워크스페이스는 기본값을 따른다 — org_distill_by_get 의 base). " +
    "다음 배치부터 적용되고, 이미 도는 배치는 그대로 끝난다. ⚠ 라이블리 AI로 돌리면 자료의 본문이 라이블리 서버를 거쳐 모델로 가고 AI 크레딧을 쓴다 — 사람이 정한 뒤에 부른다. 라이블리 AI를 쓸 수 없는 워크스페이스에서는 409.",
    [{ method: "POST", paths: ["/api/ui/org/distillers/by"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const by = input.by === null ? null : asBy(input.by);
      if (by === null && input.by !== null) throw lively.error(400, `by 는 ${BY.join(" · ")} 가운데 하나이거나 null 입니다`);
      if (by === "lively") {
        const { state, message } = await askUse();
        if (state === "none") throw lively.error(409, message!);
        if (state === "unknown") throw lively.error(503, `${message}. 잠시 뒤 다시 정해 주세요`);
      }
      const ref = String(input.duty ?? "").trim(), before = await choice(), who = actorOf(user);
      if (!ref) {
        await setWorkspaceBy(by, who);
        await audit("org_distill_setting", "1", "update", { distill_by: before.workspace }, { distill_by: by }, who, "web");
      } else {
        const d = await getDistiller(ref);
        if (!d) throw lively.error(404, `증류 업무 '${ref}' 이(가) 없습니다`);
        await itemsPool.query(`UPDATE org_distiller SET distill_by = $2, updated_at = now() WHERE id = $1`, [d.id, by]);
        await audit("org_distiller", String(d.id), "update", { distill_by: before.duties.get(Number(d.id)) ?? null }, { distill_by: by }, who, "web");
      }
      if (by === "lively") await forgetRest();
      return view();
    }, {
      by: z.enum(BY).nullable().describe("lively = 라이블리 AI · account = 연결한 AI 계정 · null = 정한 값 지우기"),
      duty: z.string().optional().describe("증류 업무의 key 나 id. 비우면 워크스페이스 설정"),
    }),
];
