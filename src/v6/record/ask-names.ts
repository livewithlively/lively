// 에이전트가 청한 말을 실제 도구 이름과 대상으로 맞춘다(#6666) — 순수하다.
//  에이전트는 자기에게 없는 도구의 이름을 볼 수 없다. 이름이 조금 다르다고 «줄 수 없는 권한» 이라 답하면, 허락 한 번이면 되는 일을 사람에게 «설정에서 넣어 주셔야 합니다» 라고
//  말하게 된다(2026-12-21 실제 슬랙 대화에서 그랬다).
//   · 하나로 정해지면 그 이름으로 청한다 — project_get · mcp__lively__project_get_v6 → project_get_v6, 대상 «#6647» → project:6647.
//   · 정해지지 않으면 청하지 않고 가까운 이름을 돌려준다. 짐작으로 고른 도구를 사람에게 허락해 달라고 하지 않는다.
//   · 있지만 이 길로 줄 수 없는 도구(관리 · 비밀번호 · 보내기)는 그대로 넘긴다 — 거절은 authorize 가 한다.
import { ANY, isBrowserCapability, openersOf, opensResource, parseResource, PUBLISH, type ResourceType } from "./access-spec.js";

/** 청할 수 있는 도구 하나 — about 은 하는 일 한 줄, reads 는 읽기만 하나. */
export interface AskableTool { name: string; title: string; about?: string; reads?: boolean }
export interface ToolName { name: string; title: string; about?: string }
export type ResolvedAsk = { ok: true; capability: string; resource: string } | { ok: false; message: string; tools: ToolName[] };
/** 가까운 이름을 이만큼까지 준다. */
const NEAR_MAX = 8;

const plain = (s: string): string => s.trim().replace(/^mcp__[a-z0-9-]+__/i, "").replace(/[\s-]+/g, "_").toLowerCase();
const nameIn = (asked: string, has: (n: string) => boolean): string | null => [asked, `${asked}_v6`, asked.replace(/_v\d+$/, "")].find((n) => n !== "" && has(n)) ?? null;

const wordsOf = (s: string): string[] => s.toLowerCase().split(/[^0-9a-z가-힣]+/u).filter((w) => w.length > 1 && !/^v\d+$/.test(w)).map((w) => (/^[a-z]{3,}s$/.test(w) ? w.slice(0, -1) : w));
/** 어느 도구에나 붙는 말 — 이것만 겹쳐서는 가까운 도구가 아니다. */
const COMMON = new Set(["get", "list", "read", "show", "view", "fetch", "조회", "읽기", "보기", "목록", "상세", "확인", "정보", "도구", "전체", "하기"]);
const WRITES_RE = /(수정|고치|바꾸|변경|생성|만들|추가|저장|적기|쓰기|기록|삭제|옮기|댓글|update|create|save|set|write|add|edit|move|link|comment)/i;
/** 하려는 일과 가까운 도구 — 무엇에 관한 일인지(이름 · 제목의 낱말)를 가장 무겁게, 설명에 나오는 것을 그다음으로 본다. 적거나 바꾼다는 말이 없으면 읽는 도구가 먼저다. 겹치는 것이 없으면 빈 목록. */
export function nearTools(asked: string, can: readonly AskableTool[]): AskableTool[] {
  const want = [...new Set(wordsOf(asked))], reading = !WRITES_RE.test(asked);
  //  «프로젝트를» 처럼 조사가 붙은 말도 «프로젝트» 와 맞춘다.
  const has = (own: ReadonlySet<string>, w: string): boolean => own.has(w) || [...own].some((x) => /[가-힣]/.test(x) && w.startsWith(x));
  const scored = can.map((t) => {
    const own = new Set([...wordsOf(t.name), ...wordsOf(t.title)]), about = new Set(wordsOf(t.about ?? ""));
    const topic = want.filter((w) => !COMMON.has(w)).reduce((n, w) => n + (has(own, w) ? 4 : has(about, w) ? 1 : 0), 0);
    return { t, topic, score: topic + want.filter((w) => COMMON.has(w) && has(own, w)).length + (reading && t.reads ? 4 : 0) };
  }).filter((x) => x.topic > 0);
  scored.sort((a, b) => b.score - a.score || a.t.name.length - b.t.name.length || a.t.name.localeCompare(b.t.name));
  return scored.slice(0, NEAR_MAX).map((x) => x.t);
}

const SHAPE: Readonly<Record<ResourceType, string>> = { knowledge: "knowledge:<이름>", source: "source:<번호>", project: "project:<번호>", bridge: "bridge:<다리>/<채널>" };
/** 적은 대상을 아는 꼴로 — «project:#12» · «task:12» · 그 도구가 여는 종류의 «#12» · «12» · 지식 이름만. 알아볼 수 없으면 null. */
function targetOf(raw: string, opens: ResourceType | null): { type: ResourceType; id: string } | null {
  const tidy = raw.replace(/^(project|task|source)\s*:\s*#?/i, (_m, t: string) => `${t.toLowerCase() === "task" ? "project" : t.toLowerCase()}:`);
  const r = parseResource(tidy);
  if (r || !opens) return r;
  if (opens === "knowledge") return raw.includes(":") ? null : parseResource(`knowledge:${raw}`);
  const n = /^#?(\d+)$/.exec(raw);
  return n ? parseResource(`${opens}:${n[1]}`) : null;
}

export function resolveAsk(capability: string, resource: string, can: readonly AskableTool[], exists: (tool: string) => boolean): ResolvedAsk {
  const names = new Map(can.map((t) => [t.name, t])), asked = plain(capability), raw = resource.trim() === ANY ? "" : resource.trim();
  const again = (message: string, tools: readonly AskableTool[]): ResolvedAsk => ({ ok: false, message, tools: tools.map((t) => ({ name: t.name, title: t.title, ...(t.about ? { about: t.about } : {}) })) });
  //  전부를 줄 때는 이름과 제목만 — 백 개 넘는 설명은 고르는 데 방해가 된다.
  const all = can.map(({ name, title }) => ({ name, title })), listed = (xs: readonly string[]): AskableTool[] => xs.flatMap((n) => (names.has(n) ? [names.get(n)!] : []));
  if (!asked) return again("청할 수 있는 도구다. 맞는 이름을 capability 에 적어 다시 청한다", all);
  if (asked === PUBLISH || isBrowserCapability(asked)) return { ok: true, capability: asked, resource: ANY };
  const name = nameIn(asked, (n) => names.has(n));
  if (!name) {
    const real = nameIn(asked, exists);
    if (real) return { ok: true, capability: real, resource: raw || ANY };
    const near = nearTools(capability, can);
    return again(near.length ? `«${capability.trim()}» 이라는 도구는 없다. 가까운 것은 아래와 같다. 맞는 것이 있으면 그 이름으로 다시 청하고, 없으면 할 수 없는 일이라고 답한다` : `«${capability.trim()}» 이라는 도구는 없다. 청할 수 있는 것은 아래가 전부다. 맞는 것이 없으면 할 수 없는 일이라고 답한다`, near.length ? near : all);
  }
  if (!raw) return { ok: true, capability: name, resource: ANY };
  if (name === "bridge_post") return { ok: true, capability: name, resource: raw };
  const opens = opensResource(name), r = targetOf(raw, opens);
  if (opens && r?.type === opens) return { ok: true, capability: name, resource: `${r.type}:${r.id}` };
  const openers = r && r.type !== "bridge" ? openersOf(r.type).filter((n) => names.has(n)) : [];
  if (opens) return again(openers.length ? `${name} 의 대상은 ${SHAPE[opens]} 다. ${r!.type}:${r!.id} 은 ${openers.join(" · ")} 로 청한다` : `${name} 의 대상은 ${SHAPE[opens]} 꼴로 적는다`, listed(openers.length ? openers : [name]));
  //  대상 하나로 좁힐 수 없는 도구 — 적은 대상을 말없이 버리면, 좁게 청한 것을 사람이 넓게 허락하게 된다.
  return again(`${name} 은 자료 하나로 좁혀 청할 수 없다. ${openers.length ? `그 자료를 읽는 것이면 ${openers.join(" · ")} 로 청한다. ` : ""}이 도구가 꼭 필요하면 resource 를 비우고, 어디에 쓰려는지를 reason 에 적어 다시 청한다`, listed([...openers, name]));
}
