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

export type Evidence = { id: number; room: string; body: string; at: string; author?: string; revision?: string };
export function evidenceKey(rows: Evidence[]) {
  const ordered = rows.slice().sort((a,b) => a.id-b.id)
    .map(r => [r.id, r.room, r.body, r.at, r.author, r.revision]);
  return createHash("sha256").update(JSON.stringify(ordered)).digest("hex");
}

function suggestionBody(text: string) {
  return text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, "").trim();
}

/** 정상적인 빈 답만 다음 묶음으로 넘긴다. 오류나 출처가 불명확한 제안은 다시 확인한다. */
export function noSuggestion(text: string) {
  return /^\{\s*\}$/.test(suggestionBody(text));
}

/** 모델이 낸 번호를 원문과 대조하고 새 글이 근거에 들어간 경우만 허용한다. */
export function readSuggestion(text: string, rows: Evidence[], cursor: number) {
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
  if (sources.length !== ids.length || !sources.some(row => row.id > cursor)) return null;
  const quotes = sources.map(row =>
    `• ${row.room.slice(0, 55)} · ${row.at.slice(0, 16)}  “${row.body.replace(/\s+/g, " ").slice(0, 100)}”`);
  return {
    kind, revision: evidenceKey(sources),
    ids: sources.map(row => row.id).sort((a,b) => a-b),
    text: privateText([data.issue.trim(), data.next.trim(), "", "근거가 된 대화", ...quotes].join("\n")),
  };
}
