/** 개인용 리브의 규칙. 명령은 연결된 사람이 전용 채널에 직접 쓴 글에만 적용한다. */
export const defaultRule =
  "내가 바로 도울 일, 팀에서 빠뜨린 약속이나 담당자, 서로 어긋난 마감과 공지를 찾아줘.";

export function ruleCommand(question: string) {
  const line = question.trim();
  if (line === "알림 끄기") return { rule: null };
  if (line === "알림 켜기") return { rule: defaultRule };
  if (line === "알림 확인") return { show: true };
  const match = /^알림 설정(?:\s+([\s\S]+))?$/.exec(line);
  if (!match) return null;
  const rule = match[1]?.trim();
  if (!rule || rule.length > 400)
    return { error: "‘알림 설정 일정이 바뀌면 알려줘’처럼 400자 안으로 적어 주세요." };
  return { rule };
}

export type Evidence = { id: number; room: string; body: string; at: string };

/** 모델이 낸 번호를 원문과 대조하고 새 글이 근거에 들어간 경우만 허용한다. */
export function readSuggestion(text: string, rows: Evidence[], cursor: number) {
  let data: { issue?: unknown; next?: unknown; sources?: unknown };
  try {
    data = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    return null;
  }
  if (!data || typeof data.issue !== "string" || !data.issue.trim() || data.issue.length > 500 ||
      typeof data.next !== "string" || !data.next.trim() || data.next.length > 300 ||
      !Array.isArray(data.sources) || !data.sources.length || data.sources.length > 4)
    return null;
  const ids = [...new Set(data.sources)];
  const sources = rows.filter(row => ids.includes(row.id));
  if (sources.length !== ids.length || !sources.some(row => row.id > cursor)) return null;
  const quotes = sources.map(row =>
    `• ${row.room.slice(0, 55)} · ${row.at.slice(0, 16)}  “${row.body.replace(/\s+/g, " ").slice(0, 100)}”`);
  return {
    ids: sources.map(row => row.id).sort((a,b) => a-b),
    text: [data.issue.trim(), data.next.trim(), "", "근거가 된 대화", ...quotes].join("\n"),
  };
}
