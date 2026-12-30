// 부족한 권한을 청하고 허용하는 규칙(#6666) — 무엇을 청할 수 있나 · 누가 정하나 · 얼마 동안인가. 순수하다(DB · 시계 없음).
//
//  말뜻
//   · 청하는 것은 «도구(capability) × 대상(resource) × 답을 볼 사람(audience)» 하나다. 셋 가운데 하나라도 다르면 다른 허용이다.
//   · 자료를 여는 것과 그 자료로 만든 답을 남에게 보이는 것은 따로 정한다. 그래서 자료 허용에는 «답을 누가 보는가» 가 늘 붙고, 답을 본인만 보는 허용으로 연 자료는
//     채널에 나가지 않는다(access.ts 가 그 실행의 output 을 좁힌다).
//   · 빌려주는 사람(lender) — 자료 · 개인 계정은 에이전트가 새 권한을 얻는 것이 아니라 그 사람의 열람권 · 계정을 그 일에만 빌리는 것이다. 그래서 요청한 본인만 정한다.
//
//  누가 정하나
//   tool            손발 하나 더              → 그 에이전트의 판정자(결정권 «권한» 의 승인 주체, 없으면 책임자)
//   act             본인과의 1:1 에서 그 사람 이름으로 적기 · 바꾸기 → 요청한 본인(«내 권한으로 읽게 하기» 는 읽는 것만의 동의다).
//                   대상이 'confirm:…' 이면 지우기 · 누가 보는지 바꾸기 같은 일 하나의 확인이다(confirm-tools) — 그 입력 그대로 한 번만 쓰고 끝난다
//   data            요청한 사람이 볼 수 있는 자료 하나 → 요청한 본인
//   personal        요청한 사람이 연결한 앱을 그 사람의 계정으로 읽기 → 요청한 본인
//   publish         그 자료로 만든 답을 이 자리에     → 자료를 빌려준 본인
//   external_write  바깥 앱의 새 자리에 쓰기         → 관리자
//   sponsor         앞에 사람이 없는 실행이 하려는 되돌릴 수 없는 일 하나 → 책임자. 실행은 기다리지 않고, 허용하면 서버가 그 입력 그대로 한 번 한다(#6818)
import { HttpError } from "../../http-error.js";
import { runModeOf, type ActorRef, type ApprovalChoice, type Audience, type Requester } from "../../agent-runtime/contract.js";

export type AccessKind = "tool" | "act" | "data" | "personal" | "external_write" | "publish" | "sponsor";
/** 대상을 따로 가리지 않는다. */
export const ANY = "*";
/** 개인 자료로 만든 답을 이 자리에 보이기 — 도구가 아니라 답 자체에 대한 허용이다. */
export const PUBLISH = "publish";
/** 받침에 맞는 조사 — 닫는 괄호 · 따옴표는 건너뛰고 본다. 한글로 끝나지 않으면 어느 쪽인지 알 수 없어 둘 다 적는다(«을(를)»). */
export function josa(word: string, withFinal: string, without: string): string {
  const last = word.replace(/[\s)\]}»›"'’”.,·…]+$/u, "").slice(-1), code = last ? last.charCodeAt(0) - 0xac00 : -1;
  return code < 0 || code > 11171 ? `${withFinal}(${without})` : code % 28 ? withFinal : without;
}

/** 에이전트가 권한을 청하는 도구. 실행 토큰의 상한에 늘 든다. */
export const ACCESS_TOOL = "access_request";
/** 도는 에이전트가 사람에게 고르기를 묻는 도구(agent-runtime 이 만든다). 권한을 넓히지 않아 상한에 늘 든다. */
export const CHOICE_TOOL = "conversation_ask";
/**
 * 어느 실행이나 갖는 도구 — 손발 설정과 상관없다. 사람에게 묻는 일이거나, 자기 실행의 CPU·메모리만 바꾸는 일이다(session_resources #6705 —
 *  자료를 읽거나 적지 않고, 다른 실행에 닿지 않으며, 한도는 실행기가 지킨다). 자기 실행이 도는 컴퓨터를 바꾸는 일도 같다(session_move #6706 —
 *  고를 수 있는 곳은 중앙과 책임자가 이 에이전트에 정해 둔 컴퓨터뿐이고, 신원과 권한은 그대로 간다).
 */
export const ALWAYS_TOOLS: readonly string[] = [ACCESS_TOOL, CHOICE_TOOL, "conversation_agent", "session_resources", "session_move"];

export const REASON_MAX = 500;
/** 한 실행이 한꺼번에 기다리게 할 수 있는 요청 수 — 사람에게 버튼을 쏟아내지 못하게. */
export const PENDING_MAX = 3;
/** 답을 기다리는 시간 · «이 대화에서» 의 끝. 하루면 다음 날 출근한 사람이 답할 수 있고, 잊힌 허용은 그날로 끝난다. */
export const REQUEST_TTL_MS = 24 * 3600e3;
/** 책임자에게 남긴 일은 이만큼 기다린다 — 기다리는 실행이 없고, 책임자가 며칠 자리를 비울 수 있다. 거절한 같은 일을 다시 청하지 않는 기간도 이것이다. */
export const SPONSOR_TTL_MS = 14 * 24 * 3600e3;
/** 한 에이전트가 책임자에게 쌓아 둘 수 있는 수 — 잘못 든 업무가 판정함을 채우지 못하게. */
export const SPONSOR_PENDING_MAX = 20;
export const GRANT_TTL_MS = 24 * 3600e3;

// ── 대상 ───────────────────────────────────────────────────────────────────────────────────
//  자료는 'knowledge:<이름>' · 'source:<번호>' · 'project:<번호>'(태스크도 같은 번호를 쓴다), 바깥 자리는 'bridge:<다리>/<채널>'.
export type ResourceType = "knowledge" | "source" | "project" | "bridge";
const RESOURCE_RE = /^(knowledge|source|project|bridge):(.{1,200})$/s;
export function parseResource(s: string): { type: ResourceType; id: string } | null {
  const m = RESOURCE_RE.exec(s);
  if (!m) return null;
  const type = m[1] as ResourceType, id = m[2].trim();
  if (!id || ((type === "source" || type === "project") && !/^[1-9]\d{0,14}$/.test(id)) || (type === "bridge" && !/^[a-z0-9][a-z0-9-]{0,39}\/[A-Z0-9]{6,20}$/.test(id))) return null;
  return { type, id };
}

/** 자료 하나를 여는 도구 — 그 도구의 입력에서 대상을 읽는 법. 여기 없는 도구에는 자료 허용을 줄 수 없다(목록 · 검색은 대상 하나로 좁혀지지 않는다). */
const OPENS: Readonly<Record<string, { type: ResourceType; arg: string }>> = {
  knowledge_get: { type: "knowledge", arg: "name" },
  source_get: { type: "source", arg: "id" },
  project_get_v6: { type: "project", arg: "id" },
  task_detail_v6: { type: "project", arg: "id" },
};
/** 이 호출이 여는 자료 — 자료 하나를 여는 도구가 아니거나 입력에서 대상을 읽지 못하면 null. */
export function resourceOfCall(tool: string, args: unknown): string | null {
  const o = OPENS[tool];
  if (!o) return null;
  const v = (args as Record<string, unknown> | null | undefined)?.[o.arg];
  if (typeof v !== "string" && typeof v !== "number") return null;
  const r = `${o.type}:${String(v).trim()}`;
  return parseResource(r) ? r : null;
}
export const opensResource = (tool: string): ResourceType | null => OPENS[tool]?.type ?? null;
/** 그 종류의 자료 하나를 여는 도구들. */
export const openersOf = (type: ResourceType): string[] => Object.keys(OPENS).filter((t) => OPENS[t]!.type === type);

// ── 개인 계정 · 브라우저 ───────────────────────────────────────────────────────────────────
/** 사람의 브라우저 — 그 사람이 라이블리에서 열어 둔 작업 세션이 있어야 움직인다. 세션 없이 도는 실행에는 허락해도 쓸 곳이 없어 청할 수 없다. */
export const isBrowserCapability = (capability: string): boolean => capability === "browser" || capability.startsWith("browser_");
/** 그 사람이 자기 계정으로 연결한 외부 앱의 도구 — 읽는 것만. 쓰기 · 보내기는 그 사람이 직접 한다. */
const PERSONAL_READ_RE = /^(google_(calendar_(events|list)|drive_(doc_export|file_meta|file_read|search)|gmail_(labels|message|search|thread))|slack_(read|search|list)_[a-z_]+|github_(get|list|search)_[a-z_]+|gitlab_(get|list|read|search)(_[a-z_]+)?|figma_(get|list)_[a-z_]+|zotero_(get|list|search)_[a-z_]+|onedrive_(search|folder_list|file_meta)|dropbox_(search|folder_list|folder_list_more|file_meta))$/;
export const isPersonalCapability = (capability: string): boolean => PERSONAL_READ_RE.test(capability);
/** 허용 하나가 여는 도구 이름. */
export const toolsOfCapability = (capability: string): readonly string[] => [capability];

// ── 판정 ───────────────────────────────────────────────────────────────────────────────────
/**
 * 청한 것이 어느 종류인가. known 은 손발로 고를 수 있는 도구인가(agent-tools.agentToolNames).
 *  «안 되는 것» 은 null 이다 — 관리 도구 · 비밀번호 · 권한 바꾸기는 이 길로 열리지 않는다(그 일은 사람이 화면에서 한다).
 */
export function kindOfAccess(capability: string, resource: string, known: (tool: string) => boolean): AccessKind | null {
  if (capability === PUBLISH) return resource === ANY ? "publish" : null;
  if (isPersonalCapability(capability)) return resource === ANY ? "personal" : null;
  if (capability === "bridge_post") return parseResource(resource)?.type === "bridge" ? "external_write" : resource === ANY ? "tool" : null;
  if (!known(capability)) return null;
  if (resource === ANY) return "tool";
  const type = opensResource(capability), r = parseResource(resource);
  return type && r && r.type === type ? "data" : null;
}

/** 빌려주는 허용인가 — 요청한 본인만 정하고, 본인 확인이 끝난 구성원이어야 한다. */
export const isLent = (kind: AccessKind): boolean => kind === "act" || kind === "data" || kind === "personal" || kind === "publish";

/**
 * 보여 줄 수 있는 선택지. 정식 변경 절차가 없는 것(남의 열람권 · 계정)은 «계속» 이 없다 — 영구 토큰이나 영구 열람권은 이 길로 주지 않는다.
 *  다른 조직 사람이 보는 자리에 자료를 여는 것과 답을 공개하는 것은 한 번씩만 정한다.
 */
export function choicesOf(kind: AccessKind, o: { conversation: boolean; external: boolean; standing: boolean }): ApprovalChoice[] {
  const out: ApprovalChoice[] = ["once"];
  if (o.conversation && kind !== "publish" && !(isLent(kind) && o.external)) out.push("conversation");
  if ((kind === "tool" || kind === "external_write") && o.standing) out.push("always");
  return [...out, "deny"];
}

// ── 본인에게 확인받기 ───────────────────────────────────────────────────────────────────────
/**
 * 이 실행이 지우기 · 누가 보는지 바꾸기를 본인에게 확인받을 수 있는 자리인가 — 그 사람이면 id, 아니면 null.
 *  본인 확인이 끝난 구성원과의 1:1 대화뿐이다. 여럿이 보는 자리에서는 묻지 않는다: 확인하는 글에 비공개 자료의 이름이 실리고, 되돌리기 어려운 일은 부탁한 사람만 보는 데서 정한다.
 */
export const confirmerOf = (run: { requester: Requester; requesterMember: string | null; audience: Audience }): string | null =>
  run.requesterMember && runModeOf(run.requester, run.audience) === "personal" ? run.requesterMember : null;
/** 앞에 사람이 없는 실행인가 — 정해 둔 업무 · 신호 · 깨우기 · 앱의 부탁. 되돌릴 수 없는 일은 물을 사람이 없어, 책임자에게 남기고 넘어간다(access.askSponsor). */
export const unattended = (r: Pick<Requester, "trigger">): boolean => r.trigger !== "message";
export const DM_ONLY = "지우기와 누가 보는지 바꾸기는 부탁한 분과의 1:1 대화에서만 합니다. 거기서 확인 단추를 눌러야 하기 때문입니다. 지금 여기서는 하지 말고, 이 에이전트에게 1:1 대화로 다시 부탁해 달라고 답하세요";
/** 확인을 청했다 — 아직 하지 않았다. 오류가 아니라 «여기서 멈추고 기다린다» 는 답이라, 도구를 싣는 쪽이 이것을 결과로 돌려준다(confirmAsked). */
export class ConfirmAsked extends HttpError {
  constructor(answer: Record<string, unknown>) { super(409, "확인을 청했습니다. 아직 하지 않았습니다", { body: { code: "confirm_first", ...answer } }); }
}
export const confirmAsked = (e: unknown): Record<string, unknown> | null => (e instanceof ConfirmAsked ? e.body ?? {} : null);

// ── 답을 볼 사람 ───────────────────────────────────────────────────────────────────────────
/** 같은 범위인가를 재는 열쇠 — 자리 · 보는 사람 · 바깥 사람이 있는지까지 같아야 같다. */
export const audienceKey = (a: Audience): string => [a.scope, a.placeKey, a.memberId ?? "", a.hasExternal ? "ext" : "in"].join("|");
/** 그 구성원 한 사람만 보는 범위. 이 자리를 어디로 보낼지(그 사람의 DM …)는 메신저가 정한다. */
export const onlyMember = (memberId: string): Audience => ({ scope: "person", placeKey: `member:${memberId}`, memberId, hasExternal: false });
export const isOnlyMember = (a: Audience, memberId: string): boolean => a.scope === "person" && !a.hasExternal && a.memberId === memberId;
/** want 가 place 안에서 정할 수 있는 범위인가 — 같은 자리이거나, 요청한 본인 한 사람. 다른 자리를 끼워 넣지 못하게 한다. */
export const withinPlace = (want: Audience, place: Audience, requesterMember: string | null): boolean =>
  audienceKey(want) === audienceKey(place) || (!!requesterMember && isOnlyMember(want, requesterMember));

/** 사람에게 보일 «답을 누가 보나». */
export function audienceText(a: Audience, requesterMember: string | null): string {
  if (requesterMember && isOnlyMember(a, requesterMember)) return "답은 본인만 봅니다";
  const base = a.scope === "channel" ? "이 채널에 있는 사람이 모두 답을 봅니다" : a.scope === "group" ? "이 대화에 있는 사람이 모두 답을 봅니다" : "이 대화의 상대만 답을 봅니다";
  return a.hasExternal ? `${base}. 다른 조직 사람도 있습니다` : base;
}

// ── 요청자 ─────────────────────────────────────────────────────────────────────────────────
/** 같은 요청자인가를 재는 열쇠 — 서비스와 그 안의 식별자다. 이름 · 이메일은 보지 않는다. */
export const actorKey = (a: Pick<ActorRef, "system" | "externalId">): string => JSON.stringify([a.system, a.externalId]);
/** 본인 확인이 끝난 사람 구성원이면 그 id. 이메일만 맞았거나(matched) 봇 · 자동화면 null — 개인 권한과 판정은 이 값이 있을 때만이다. */
export const provenMember = (a: ActorRef): string | null =>
  a.kind === "person" && a.standing === "member" && a.assurance === "proven" && a.memberId ? a.memberId : null;

/**
 * 승인 화면에 나갈 한 줄 — 에이전트가 적었거나 남이 지은 제목이다. 줄바꿈으로 다른 버튼 · 안내인 척하지 못하게 접고, 메신저가 부름 · 이름 붙인 링크로 읽는 꺾쇠 묶음과
 *  채널 알림을 걷는다. 남는 꺾쇠는 닮은 글자로 바꾼다(뜻은 그대로 읽힌다).
 */
export function plainText(raw: unknown, max: number): string {
  return String(raw ?? "").replace(/<(?:[@#!]|https?:|mailto:|tel:)[^<>]*>/gi, " ").replace(/@(channel|here|everyone)\b/gi, "").replace(/</g, "‹").replace(/>/g, "›").replace(/\s+/g, " ").trim().slice(0, max);
}
/**
 * 승인 · 확인 글에 적는 이름(문서 · 프로젝트 · 폴더 · 사람) — 글자 그대로 둔다. 지울 것을 이름으로 알아보는 자리라, 꺾쇠를 걷거나 바꾸면 사람이 보는 이름이 실제와 달라진다.
 *  부름 · 링크로 읽히지 않게 푸는 일은 그리는 쪽이 한다(메신저 #6668 · 화면은 글자로만 그린다). 여기서는 한 줄로 접고, 글의 방향을 뒤집는 글자를 빼고, 길면 줄였다고 밝힌다.
 */
export function nameText(raw: unknown, max: number): string {
  const s = String(raw ?? "").replace(/[\u202A-\u202E\u2066-\u2069]/g, "").replace(/[\p{Cc}\s]+/gu, " ").trim(), chars = [...s];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : s;
}
/** 이유 글을 한 줄로 — 굵게 · 코드 같은 꾸밈도 걷는다. */
export const cleanReason = (raw: unknown): string => plainText(String(raw ?? "").replace(/[`*_~]/g, ""), REASON_MAX);
/** 다른 사람에게 묻는 이유를 싣지 않을 때의 글 — 그 실행이 그 사람만 보는 것을 들고 있으면, 이유 글에 그 내용이 실려 나갈 수 있다. */
export const REASON_WITHHELD = "그 사람만 보는 내용이 섞일 수 있어 이유를 싣지 않았습니다. 필요하면 부탁한 분에게 물어봐 주세요";

// ── 빌려준 자료 하나 ────────────────────────────────────────────────────────────────────────
//  빌려준 것은 그 자료 하나다. 응답에 딸려 오는 이웃(연결된 글 · 출처 · 하위 글 · 필요 지식 · 세션 …)은 빌려준 사람의 권한으로 걸러진 것이라, 그대로 주면 에이전트가 못 보는
//   다른 자료의 이름까지 나간다. 그래서 «남길 칸» 만 적는다 — 새 칸이 생기면 빠지는 쪽이다. true 는 통째로, 목록이면 그 안의 그 칸만([칸, 목록] 은 한 겹 더 안쪽).
type Keep = true | ReadonlyArray<string | readonly [string, Keep]>;
const WORK = ["id", "level", "name", "description", "status", "status_category", "priority", "assignee", "start_date", "due_date", "created_at", "updated_at", "completed_at", "field_values"];
const LENT_VIEW: Readonly<Record<string, Keep>> = {
  knowledge_get: [["knowledge", ["name", "title", "body_md", "type", "summary", "lifecycle", "as_of", "occurred_at", "external_system", "external_url", "created_at", "updated_at", "version", "visibility", "fields"]], "body_range"],
  source_get: [["source", ["id", "name", "title", "kind", "body_md", "body", "summary", "author", "external_system", "external_url", "occurred_at", "occurred_at_local", "created_at", "updated_at", "lifecycle"]], "body_range"],
  //  태스크마다 그 일을 하는 세션의 이름 · 주인이 붙어 온다 — 태스크 자체의 칸만 남긴다.
  project_get_v6: [["project", [...WORK, ["tasks", WORK], "tags", "fields", "time"]]],
  task_detail_v6: [["task", WORK], "tags", "time", "checklists", "feed", "fields", "field_values"],
  //  본인이 확인한 일의 응답 — 무엇을 했는지만 남긴다. 지우거나 되살린 글의 본문이 에이전트에게 딸려 오지 않게.
  project_trash_v6: [["project", ["id", "name", "trashed_at"]], "sessions"],
  task_delete_v6: ["deleted", "id", ["task", ["id", "name", "level"]]],
  content_restore: ["restored", "entity", "key", ["item", ["id", "name", "title"]]],
  project_set_access_v6: [["project", ["id", "name", "invite_only", "draft"]], "member_ids"],
};
function kept(v: unknown, keep: Keep): unknown {
  if (keep === true || !v || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map((x) => kept(x, keep));
  const o = v as Record<string, unknown>, out: Record<string, unknown> = {};
  for (const k of keep) { const [name, inner] = typeof k === "string" ? [k, true as const] : k; if (name in o) out[name] = kept(o[name], inner); }
  return out;
}
/** 본인이 빌려준 자료를 열었거나 본인이 확인한 호출인가 — 부른 주체와 쓴 주체가 다르거나, 허용 하나로만 사는 좁은 토큰이다. */
export const lentCall = (caller: { run?: { run: string; grant?: string } } | null | undefined, used: unknown): boolean => !!caller?.run && (used !== caller || !!caller.run.grant);
export const lentView = (tool: string, out: unknown): unknown => kept(out, LENT_VIEW[tool] ?? true);
