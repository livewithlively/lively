// 다리 — 라이블리 링크의 미리보기 카드를 만들어 슬랙에 단다. 판정과 카드 모양은 unfurl-plan.ts.
import { itemsPool, one } from "../../../db/client.js";
import { canSeeKnowledge, canSeeProjectRowVis, projectVisOutside, PUBLIC_VIEWER } from "../../../v6/visibility.js";
import { slackCall, slackError, slackOk, type SlackApiDeps } from "./api.js";
import { cardOf, type CardSource, type LinkTarget, type UnfurlPlan } from "./unfurl-plan.js";

const LEVEL_LABEL: Record<string, string> = { project: "프로젝트", task: "태스크", subtask: "서브태스크" };
const dayOf = (v: unknown): string => new Intl.DateTimeFormat("en-CA", { timeZone: process.env.TZ || "Asia/Seoul" }).format(new Date(v as string));

/** 전원 공개인 것만 준다 — 닫혔거나 없거나 지운 것은 null. 공개 여부는 내용을 읽은 **뒤에** 본다: 먼저 보면 그 사이 닫힌 내용이 실린다.
 *  대상을 정한 지식은 리스트로 열렸어도 뺀다 — 프로젝트 축이 꺼지면 그 리스트가 모두에게 열린 것으로 판정된다. */
export async function publicCardSource(t: LinkTarget): Promise<CardSource | null> {
  if (t.kind === "knowledge") {
    const k = await one(itemsPool, `SELECT name, title, summary, body_md, updated_at FROM knowledge WHERE name = $1 AND lifecycle = 'active' AND visibility IS DISTINCT FROM 'members'`, [t.name]);
    return k && await canSeeKnowledge(t.name, PUBLIC_VIEWER) ? { title: k.title || k.name, body: k.summary || k.body_md, label: `라이블리 지식 · ${dayOf(k.updated_at)} 수정` } : null;
  }
  const p = await one(itemsPool, `
    SELECT p.level, p.name, p.description, p.updated_at
      FROM project p LEFT JOIN project par ON par.id = p.parent_id LEFT JOIN project top ON top.id = par.parent_id
     WHERE p.id = $1 AND p.trashed_at IS NULL AND par.trashed_at IS NULL AND top.trashed_at IS NULL`, [t.id]);
  return p && await canSeeProjectRowVis(t.id, await projectVisOutside()) ? { title: p.name, body: p.description ?? "", label: `라이블리 ${LEVEL_LABEL[p.level] ?? "프로젝트"} #${t.id} · ${dayOf(p.updated_at)} 수정` } : null;
}

/** 단 카드 수. 0 이면 보일 수 있는 것이 없어 슬랙을 부르지 않았다. 슬랙이 거절하면 던진다. */
export async function postUnfurls(plan: Exclude<UnfurlPlan, { skip: string }>, botToken: string, api: SlackApiDeps): Promise<number> {
  const unfurls: Record<string, unknown> = {};
  for (const l of plan.links) {
    const src = await publicCardSource(l.target);
    if (src) unfurls[l.url] = cardOf(l.url, src);
  }
  const n = Object.keys(unfurls).length;
  if (!n) return 0;
  const res = await slackCall(botToken, "chat.unfurl", { channel: plan.channel, ts: plan.ts, unfurls }, { json: true }, api);
  if (!slackOk(res)) throw new Error(`chat.unfurl 실패: ${slackError(res)}${slackError(res) === "missing_scope" ? " — 봇에 links:write 를 더하고 다시 설치하세요" : ""}`);
  return n;
}
