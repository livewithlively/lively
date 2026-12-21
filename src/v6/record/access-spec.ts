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
//   data            요청한 사람이 볼 수 있는 자료 하나 → 요청한 본인
//   personal        요청한 사람의 계정 · 브라우저     → 요청한 본인
//   publish         그 자료로 만든 답을 이 자리에     → 자료를 빌려준 본인
//   external_write  바깥 앱의 새 자리에 쓰기         → 관리자
import type { ActorRef, ApprovalChoice, Audience } from "../../agent-runtime/contract.js";

export type AccessKind = "tool" | "data" | "personal" | "external_write" | "publish";
/** 대상을 따로 가리지 않는다. */
export const ANY = "*";
/** 개인 자료로 만든 답을 이 자리에 보이기 — 도구가 아니라 답 자체에 대한 허용이다. */
export const PUBLISH = "publish";
/** 에이전트가 권한을 청하는 도구. 실행 토큰의 상한에 늘 든다. */
/** 받침에 맞는 조사 — 닫는 괄호 · 따옴표는 건너뛰고 본다. 한글로 끝나지 않으면 어느 쪽인지 알 수 없어 둘 다 적는다(«을(를)»). */
export function josa(word: string, withFinal: string, without: string): string {
  const last = word.replace(/[\s)\]}»›"'’”.,·…]+$/u, "").slice(-1), code = last ? last.charCodeAt(0) - 0xac00 : -1;
  return code < 0 || code > 11171 ? `${withFinal}(${without})` : code % 28 ? withFinal : without;
}

export const ACCESS_TOOL = "access_request";
/** 도는 에이전트가 사람에게 고르기를 묻는 도구(agent-runtime 이 만든다). 권한을 넓히지 않아 상한에 늘 든다. */
export const CHOICE_TOOL = "conversation_ask";
/** 어느 실행이나 갖는 도구 — 사람에게 묻는 일이라 손발 설정과 상관없다. */
export const ALWAYS_TOOLS: readonly string[] = [ACCESS_TOOL, CHOICE_TOOL];

export const REASON_MAX = 500;
/** 한 실행이 한꺼번에 기다리게 할 수 있는 요청 수 — 사람에게 버튼을 쏟아내지 못하게. */
export const PENDING_MAX = 3;
/** 답을 기다리는 시간 · «이 대화에서» 의 끝. 하루면 다음 날 출근한 사람이 답할 수 있고, 잊힌 허용은 그날로 끝난다. */
export const REQUEST_TTL_MS = 24 * 3600e3;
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

// ── 개인 계정 · 브라우저 ───────────────────────────────────────────────────────────────────
/** 그 사람의 브라우저로 일하기 — 한 번의 허용이 여는 도구들. 비밀번호를 다루는 도구(…_secret) · 파일 올리기 · 임의 코드 실행은 넣지 않는다. */
const BROWSER_TOOLS: readonly string[] = ["browser_status", "browser_tabs", "browser_navigate", "browser_read", "browser_text", "browser_screenshot", "browser_act", "browser_fill", "browser_dialog"];
/** 그 사람이 자기 계정으로 연결한 외부 앱의 도구 — 읽는 것만. 쓰기 · 보내기는 그 사람이 직접 한다. */
const PERSONAL_READ_RE = /^(google_(calendar_(events|list)|drive_(doc_export|file_meta|file_read|search)|gmail_(labels|message|search|thread))|slack_(read|search|list)_[a-z_]+|github_(get|list|search)_[a-z_]+|gitlab_(get|list|read|search)(_[a-z_]+)?|figma_(get|list)_[a-z_]+|zotero_(get|list|search)_[a-z_]+)$/;
export const isPersonalCapability = (capability: string): boolean => capability === "browser" || PERSONAL_READ_RE.test(capability);
/** 허용 하나가 여는 도구 이름. */
export const toolsOfCapability = (capability: string): readonly string[] => (capability === "browser" ? BROWSER_TOOLS : [capability]);

// ── 판정 ───────────────────────────────────────────────────────────────────────────────────
/**
 * 청한 것이 어느 종류인가. known 은 손발로 고를 수 있는 도구인가(agent-run.agentToolNames).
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
export const isLent = (kind: AccessKind): boolean => kind === "data" || kind === "personal" || kind === "publish";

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

/** 이유 글을 한 줄로 — 사람이 보는 승인 화면에 그대로 나간다. 줄바꿈으로 다른 버튼 · 안내인 척하지 못하게 접고, 채널 알림을 걷는다. */
export function cleanReason(raw: unknown): string {
  return String(raw ?? "").replace(/<!(channel|here|everyone)[^>]*>|@(channel|here|everyone)\b/gi, "").replace(/[`*_~]/g, "").replace(/\s+/g, " ").trim().slice(0, REASON_MAX);
}
