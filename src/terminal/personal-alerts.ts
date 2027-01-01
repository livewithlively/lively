import { createHash } from "node:crypto";
import { maskSensitive, type MaskKind } from "../connectors/domain-wiki-md.js";
import { redactString } from "../org/ingest/redact.js";

const hidden = new Set<MaskKind>(["email", "phone", "rrn", "bizno"]);

/** 인용·질문·결과를 보낼 때 같은 기준으로 가린다. */
export function privateText(text: string) {
  return maskSensitive(redactString(text), hidden).text
    .replace(/LIV-[a-f0-9]{20}/gi, "[연결 코드]")
    .replace(/((?:인증|확인|로그인)\s*(?:번호|코드)\s*(?:는|은|:)?\s*)\d{4,8}\b/g, "$1[가림]")
    .replace(/<!(?:channel|here|everyone)(?:\|[^>]*)?>/gi, "[채널 호출]");
}

export const deliverables = {
  checklist: "바로 쓸 수 있는 점검표를 완성하세요. 항목마다 담당자, 마감, 근거를 적고 마지막에 팀에 보낼 확인 문구까지 작성하세요.",
  announcement: "팀에 바로 복사해서 쓸 공지문을 써 주세요. 변경 전후와 대상, 시점, 필요한 조치를 적으세요. 합의되지 않은 내용은 명확히 구분하고 공지문 아래에 근거를 정리하세요.",
  timeline: "서로 다른 일정을 날짜와 발언 순서대로 비교하세요. 어느 쪽이 확정됐는지 근거를 표시하고 불일치가 남으면 담당자에게 보낼 확인 문구를 완성하세요.",
  handoff: "다음 담당자가 바로 이어받을 수 있게 인계 내용을 완성하세요. 끝난 일, 남은 일, 담당자, 기한과 막힌 이유를 구분하고 관련 대화 근거를 붙이세요.",
} as const;
export type Deliverable = keyof typeof deliverables;
export function deliverable(value: unknown): Deliverable | null {
  if (value === undefined) return "checklist";
  return typeof value === "string" && Object.hasOwn(deliverables, value) ? value as Deliverable : null;
}

/** 개인용 리브의 규칙. 명령은 연결된 사람이 전용 채널에 직접 쓴 글에만 적용한다. */
export const defaultRule =
  "내가 바로 도울 일, 팀에서 빠뜨린 약속이나 담당자, 서로 어긋난 마감과 공지를 찾아줘.";

export function ruleCommand(question: string, savedRule?: string | null) {
  const line = question.trim();
  if (line === "알림 끄기") return { rule: null };
  if (line === "알림 켜기") return { rule: savedRule || defaultRule };
  if (line === "알림 초기화") return { rule: defaultRule };
  if (line === "알림 확인") return { show: true };
  const match = /^알림 설정(?:\s+([\s\S]+))?$/.exec(line);
  if (!match) return null;
  const rule = match[1]?.trim();
  if (!rule || rule.length > 400)
    return { error: "‘알림 설정 일정이 바뀌면 알려줘’처럼 400자 안으로 적어 주세요." };
  return { rule: privateText(rule) };
}

export type Evidence = { id: number; room: string; body: string; at: string; author?: string; mine?: boolean; revision?: string };
export function evidenceKey(rows: Evidence[]) {
  const ordered = rows.slice().sort((a,b) => a.id-b.id)
    .map(r => [r.id, r.room, r.body, r.at, r.author, r.revision, ...(r.mine ? [true] : [])]);
  return createHash("sha256").update(JSON.stringify(ordered)).digest("hex");
}

function suggestionBody(text: string) {
  return text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, "").trim();
}

/** 정상적인 빈 답만 다음 묶음으로 넘긴다. 오류나 출처가 불명확한 제안은 다시 확인한다. */
export function noSuggestion(text: string) {
  return /^\{\s*\}$/.test(suggestionBody(text));
}

/** 앞서 제안한 대화도 지금 읽을 수 있는 경우만 다시 비교한다. */
export function previousSources(groups: unknown): number[] {
  if (!Array.isArray(groups)) return [];
  const ids = groups.slice(0, 6).flatMap(g => Array.isArray(g) && g.length <= 4 ? g : []);
  return [...new Set(ids.filter(n => Number.isSafeInteger(n) && n > 0))];
}

// 같은 시간대를 쓰는 SQL의 at과 대조한다. "어제"나 "금요일"은 발언일 기준이다.
export function localTime(date = new Date()) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Seoul", year:"numeric", month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", hourCycle:"h23",
  }).format(date);
}

export const alertBatch = 24;

/** 뒤쪽 정정 사실을 같이 읽더라도 검토를 마친 범위까지만 넘긴다. */
export function alertWindow(rows: Evidence[], cursor: number) {
  const pending = [...new Set(rows.map(row => row.id).filter(id => id > cursor))].sort((a,b) => a-b);
  return pending.slice(0, alertBatch).at(-1) ?? cursor;
}

export function alertPrompt(cursor: number, rule: string, previous: number[], through?: number) {
  return [
    `새 대화(번호 ${cursor} 초과)를 이전 대화와 대조하세요. 사용자가 정한 알림 조건은 ${JSON.stringify(privateText(rule))}입니다.`,
    through == null ? "" : `이번에는 번호 ${cursor} 초과 ${through} 이하인 글이 적어도 하나는 근거에 포함돼야 합니다. 뒤에 온 정정, 해결, 취소도 함께 확인하세요.`,
    "사용자가 직접 도울 일과 팀 누구라도 놓칠 수 있는 실수를 함께 살피세요. 기한, 담당, 약속, 공지의 변경과 취소를 발언 순서대로 확인하세요.",
    "지금 알려야 결과가 달라지고 근거가 분명한 일만 고르세요. 해결됐거나, 담당자가 이미 처리 중이거나, 알고 미뤘거나, 답을 기다리기로 한 때가 지나지 않았다면 보내지 마세요.",
    previous.length ? `앞서 알린 근거는 대화 번호 ${previous.join(", ")}입니다. 같은 문제는 위험이 커지거나 기한이 닥치는 등 달라진 점이 있을 때만 그 변화를 밝혀 다시 알리세요.` : "",
    "조건을 충족하는 일 중 가장 중요한 한 건만 고르세요. 없으면 {}만 반환하세요. 인사 없이 무엇이 어긋났는지, 확인하지 못한 점, 단추를 누르면 무엇이 완성되는지 200자 안팎으로 쓰세요.",
    "점검표는 checklist, 공지문 작성은 announcement, 일정 비교는 timeline, 담당자 인계는 handoff 중 하나를 고르세요. 채널에 글을 보내거나 다른 시스템을 바꾸겠다고 약속하지 마세요.",
    '{"kind":"선택한 영문 값","issue":"무엇을 왜 확인해야 하는지","next":"완성할 결과물","sources":[근거가 된 id 숫자 1~4개]} 형식의 JSON만 반환하세요. 새 대화 번호가 하나 이상 필요해요. 비밀과 연락처는 쓰지 마세요.',
  ].filter(Boolean).join("\n");
}

/** 모델이 낸 번호를 원문과 대조하고 새 글이 근거에 들어간 경우만 허용한다. */
export function readSuggestion(text: string, rows: Evidence[], cursor: number, through = Number.MAX_SAFE_INTEGER) {
  let data: { kind?: unknown; issue?: unknown; next?: unknown; sources?: unknown };
  try {
    data = JSON.parse(suggestionBody(text));
  } catch {
    return null;
  }
  if (!data || typeof data.issue !== "string" || !data.issue.trim() || data.issue.length > 500 ||
      typeof data.next !== "string" || !data.next.trim() || data.next.length > 300 ||
      !Array.isArray(data.sources) || !data.sources.length || data.sources.length > 4)
    return null;
  const kind = deliverable(data.kind);
  if (!kind || !data.sources.every(n => Number.isSafeInteger(n) && n > 0)) return null;
  const ids = [...new Set(data.sources)];
  const sources = rows.filter(row => ids.includes(row.id));
  if (sources.length !== ids.length || !sources.some(row => row.id > cursor && row.id <= through)) return null;
  const quotes = sources.map(row =>
    `• ${row.room.slice(0, 55)} · ${row.at.slice(0, 16)}  “${row.body.replace(/\s+/g, " ").slice(0, 100)}”`);
  return {
    kind, revision: evidenceKey(sources),
    ids: sources.map(row => row.id).sort((a,b) => a-b),
    text: privateText([data.issue.trim(), data.next.trim(), "", "근거가 된 대화", ...quotes].join("\n")),
  };
}
