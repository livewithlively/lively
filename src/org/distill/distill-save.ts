//  증류 배치 세션의 지식 저장 규약(#6112 · #6113) — 순수 함수. knowledge_save(capabilities/knowledge/authoring.ts)가 부른다.
//   어느 세션에 거는지는 위탁 행에 적힌 규약이 정한다(node/task-rules.ts) — 헤드리스 증류 배치(distill_sources_headless)만이고,
//   사람 세션 · 상시 세션 주입판 · 다른 자동화(분류 · 관리)는 여기 규약을 받지 않는다.

/**
 * #6112 — 증류 배치는 이미 있는 지식을 전체 교체(replace)로 저장하지 못한다. 덧붙이기(append) · 부분 고치기(edit)만 받는다.
 *
 *  왜: 전체 교체면 모델이 기존 본문 전체를 다시 출력한다(출력 토큰 · 시간). 그리고 기존 본문에는 사람이 손수 쓴 절이나 다른 채널의
 *   논의가 담겨 있을 수 있다 — 2026-12-11 배치(작업 16042)는 갱신하려던 지식을 사람이 방금 다시 써 둔 것을 보고서야 멈췄다.
 *   프롬프트는 오래 «갈아엎지 말고 덧붙여라» 라고만 말했고 서버는 막지 않았다.
 *  돌려주는 문장은 그대로 오류 메시지가 된다 — 모델이 다음 호출을 바로 고칠 수 있게 방법을 적는다.
 */
export function distillReplaceRefusal(o: { label: string; name: string; version: number | null; lines: number | null }): string {
  const at = [o.version != null ? `판 ${o.version}` : "", o.lines != null ? `${o.lines}줄` : ""].filter(Boolean).join(" · ");
  return `${o.label}에서는 이미 있는 지식 '${o.name}'${at ? `(${at})` : ""} 을 전체 교체(mode 없이 · mode='replace')로 저장하지 않습니다 — 아무것도 저장하지 않았습니다. `
    + "기존 본문에는 다른 사람이 쓴 절이 있을 수 있어 통째로 다시 쓰지 않습니다. 같은 name 으로 다시 저장하되: "
    + "내용을 보탤 땐 mode='append'(body_md 는 끝에 덧붙일 조각만), 본문 일부를 고칠 땐 mode='edit' + edits=[{old, new}]"
    + "(old 는 지금 본문 그대로 — knowledge_get 으로 그 부분을 읽어 옮긴다. 여러 곳이면 edits 를 여러 개)로 보낸다. "
    + "derived_from(이번 자료 id)은 그대로 싣는다. 다른 주제의 새 지식을 만들려던 것이면 겹치지 않는 다른 name 으로 저장한다. "
    //  #6110 후속 — 거절 뒤 두 번째 시도가 가장 싼 길로 가게: 근거만 잇는 경우와 제목.
    + "내용이 이미 다 들어 있고 근거만 이으려면 mode='append' 에 출처 한 줄과 derived_from 만 싣는다. "
    + "제목도 바꾸려면 그 저장에 title 을 함께 싣는다(제목만이면 knowledge_set_title).";
}

const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/**
 * #6113 증류 배치 세션에 돌려줄 저장 응답 — 모델이 다음에 무엇을 할지 정하는 데 쓰는 칸만 남긴다.
 *
 *  응답은 대화에 쌓여 남은 왕복마다 다시 읽힌다(#2465 «캐리비용 = 항목 토큰 × 그 뒤에 남은 API 호출 수»). 종전 응답은 지식 행 전체
 *   (본문 전문 · 값 없는 메타 칸 31개 중 다수) · 분류 정의 전문 · 정상 연결된 링크 목록까지 실었다.
 *  남긴다: 저장된 이름 · 판 · 생애주기 / similar(유사 경고) · style(형식 위반) · capped(길이 조정) · gate(검토 대기) ·
 *   wikilink_warning(없는 지식을 가리킨 링크) / derived · warning(근거 자료 연결 결과 · 잠긴 자료 · 중복 증류 경고 — 다음 저장을 바꾼다) ·
 *   visibility · searchable · owner_agent(저장 결과가 달라졌다는 알림) / classification 은 «더 가까운 분류» 경고가 있을 때만 그 경고만.
 *  뺀다: 지식 행의 나머지(본문 · 값 없는 칸 · 시각들) · 분류 정의 전문 · 정상 연결된 링크 목록(wikilinks) · 덧붙이기 증분 안내(appended) ·
 *   시딩 경고(seed_warning — 레포 파일을 고치라는 안내라 증류 배치가 할 일이 아니다).
 *  모르는 칸은 뺀다 — 새 칸이 생기면 여기 목록에 넣어야 증류 배치에 간다(넣을지는 «다음 행동에 쓰이나» 로 정한다).
 */
const KEEP_TOP = ["similar", "similar_note", "style", "capped", "gate", "wikilink_warning", "derived", "warning", "visibility", "searchable", "owner_agent"] as const;
const KEEP_KNOWLEDGE = ["name", "version", "lifecycle"] as const;

export function slimDistillSaveResponse(out: unknown): unknown {
  const o = rec(out);
  if (!o) return out;
  const slim: Record<string, unknown> = {};
  const k = rec(o.knowledge);
  if (k) {
    const kk: Record<string, unknown> = {};
    for (const f of KEEP_KNOWLEDGE) if (k[f] !== undefined && k[f] !== null) kk[f] = k[f];
    slim.knowledge = kk;
  } else if ("knowledge" in o) {
    slim.knowledge = o.knowledge ?? null;   // 수정 제안(stage)은 null — «라이브 본문은 그대로» 라는 뜻이라 남긴다
  }
  for (const f of KEEP_TOP) if (o[f] !== undefined) slim[f] = o[f];
  const c = rec(o.classification);
  if (c && c.nearer) slim.classification = { nearer: c.nearer, ...(typeof c.note === "string" ? { note: c.note } : {}) };
  return slim;
}
