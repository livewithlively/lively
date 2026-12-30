import { HttpError } from "../http-error.js";

/** 프로젝트 화면의 JSON 목록, 예전 한 명 표기와 외부 커넥터의 이름을 함께 읽는다. */
export function assigneeIds(value: string | null | undefined): string[] {
  const raw = value?.trim();
  if (!raw) return [];
  if (raw.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.every(v => typeof v === "string"))
        return [...new Set(parsed.map(v => v.trim()).filter(Boolean))];
    } catch { /* 대괄호로 시작하는 외부 이름 */ }
  }
  return [raw];
}

/** 외부 미러의 별도 담당 행과 예전 화면의 표기를 합친다. 주 담당의 순서는 그대로 둔다. */
export function taskParticipants(row: { assignee: string | null; assignees?: readonly string[] }): string[] {
  return [...new Set([...assigneeIds(row.assignee), ...(row.assignees ?? []).flatMap(assigneeIds)])];
}

interface Assignment {
  assignee?: string | null;
  assignees?: string[];
}

/** 화면의 단일 배열 표기도 그대로 저장한다. 선택을 보내지 않은 수정은 기존 담당을 건드리지 않는다. */
export function assignmentOf(input: Assignment): { ids: string[]; saved: string | null } | undefined {
  if (input.assignees === undefined) {
    if (input.assignee === undefined) return undefined;
    const saved = input.assignee?.trim() || null;
    return { ids: assigneeIds(saved), saved };
  }
  if (input.assignee !== undefined) throw new HttpError(400, "담당은 assignee 또는 assignees 중 한 곳에만 지정해 주세요.");
  if (!Array.isArray(input.assignees) || input.assignees.some(id =>
    typeof id !== "string" || !id.trim() || id.trim().startsWith("[") || /[\x00-\x1f]/.test(id)))
    throw new HttpError(400, "담당 구성원 목록을 확인해 주세요.");
  const ids = [...new Set(input.assignees.map(id => id.trim()))];
  return { ids, saved: ids.length > 1 ? JSON.stringify(ids) : ids[0] ?? null };
}
