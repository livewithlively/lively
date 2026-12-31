// 저장하지 않고 한 배치를 돌려 본다(#6128) — 연결한 AI 계정으로 증류한 결과와 견주려고. 실제로 도는 길과 같은 함수를 쓰고 저장만 하지 않는다.
//  이 자료에서 이미 나온 지식은 보통 감춘다. 안 그러면 지난번에 만든 지식을 찾아 «이미 있다» 고만 답한다. 있던 지식에 이어 적는지 보려면 감추지 않고 돌린다(exclude_derived=false).
import { lively } from "../core.js";
import type { DistillerRow } from "../distill/distiller.js";
import { answer } from "./answer.js";
import { wire } from "./batch.js";
import type { Answer, Ask } from "./contract.js";
import { problemsOf, type Scope } from "./documents.js";
import { audienceOf, fit, madeFrom, pack, readSources, type Row } from "./pack.js";
import { talk } from "./talk.js";

/** 시험할 자료를 읽는다. 실제 배치처럼 볼 수 있는 사람이 같은 자료끼리만 돌린다. */
export async function trialRows(ids: readonly number[]): Promise<Row[]> {
  const rows = await readSources(ids);
  if (rows.length && audienceOf(rows) === null) throw lively.error(400, "볼 수 있는 사람이 다른 자료는 한 번에 시험할 수 없습니다. 나눠서 돌리세요");
  return fit(rows);
}

/** 서버가 무엇을 물었고, 저장 전 확인에서 무엇이 걸렸나 — 글이 왜 그렇게 나왔고 어디서 오래 걸렸는지 결과만 보고 알게 한다. */
function whatOf(a: Ask, r: Answer | undefined): unknown {
  if (a.kind === "check") return a.items.map((it, i) => ({ name: it?.name ?? null, title: it && "title" in it ? it.title : null, problems: (r && "checks" in r ? r.checks[i]?.problems : undefined)?.map((p) => `${p.code}: ${p.message.slice(0, 200)}`) ?? [] }));
  return a.kind === "search" ? a.queries : a.kind === "read" ? a.names : a.kind === "file" ? a.source : undefined;
}

export async function tryBatch(run: string, duty: DistillerRow | null, rows: readonly Row[], hideMade: boolean): Promise<Record<string, unknown>> {
  const ids = rows.map((r) => r.id), hide = hideMade ? await madeFrom(ids) : new Set<string>(), body = await pack(duty, rows, hide), began = Date.now();
  const scope: Scope = { ids, member: "system", viewer: duty?.requester?.trim() ?? "", duty: body.duty, hide, offered: new Set(body.known.map((k) => k.name)) };
  const looked: Array<{ at: number; kind: string; what: unknown }> = [], pace: number[] = [], since = (): number => Date.now() - began;
  let steps = 0;
  const end = await talk({ run, purpose: "trial", ...body }, null, {
    ...wire(new AbortController().signal),
    answer: async (asks) => {
      const at = since(), out = await answer(asks, scope);
      for (const a of asks) looked.push({ at, kind: a.kind, what: whatOf(a, out.find((x) => x.id === a.id)) });
      return out;
    },
    keep: async (k) => { steps = k.step; pace.push(since()); },
  });
  if (end.end !== "done") throw new Error(end.end === "too_big" ? "자료가 많아 한 번에 보낼 수 없습니다. 줄여서 다시 돌리세요" : end.message);
  const items = [];
  for (const it of end.reply.items) { items.push({ ...it, problems: await problemsOf(it, scope) }); scope.offered.add(it.name); }
  return { by: "lively", saved: 0, sources: ids, context: body.sources.filter((s) => s.context).map((s) => s.id), known: body.known, hidden: [...hide], steps, /** 걸음마다 끝난 때(ms) */ pace, ms: since(), looked, items, broken: end.reply.broken, skipped: end.reply.skipped, left: end.reply.left, missed: end.reply.missed, used: end.reply.used };
}
