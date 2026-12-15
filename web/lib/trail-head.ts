/**
 * 얇은 판(발자취) 응답의 «앞이 잘렸나» 와 그때의 «처음» 제목 (#6308).
 *
 *  종전엔 X-Log-From>0 만 보았다. 그런데 서버가 옛 대화를 빼거나 앞을 잘라 이어 붙여도 그 값은 지금 대화 창의 시작이라 0 이었고,
 *  콘솔의 «처음 시킨 것» 이 남은 기록의 첫 말을 세션의 첫 지시로 보였다(실측 2026-12-15: «안녕»). 그래서 서버가 판정을 따로 준다.
 *  · X-Log-Head-Cut: 1 | 0 — 있으면 이것이 정본이다. 없으면(그 헤더를 모르는 옛 서버) 종전대로 from>0.
 *  · X-Log-Head-Title: URI 인코딩한 제목 — 앞이 잘렸을 때만 뜻이 있다(서버는 그 대화를 볼 수 있을 때만 싣는다). 깨진 값은 버린다.
 */
export function trailHeadOf(get: (name: string) => string | null): { headCut: boolean; headTitle?: string | null } {
  const mark = get('X-Log-Head-Cut');
  if (mark === '0') return { headCut: false, headTitle: null };
  if (mark !== '1') {
    const from = Number(get('X-Log-From'));
    return { headCut: Number.isFinite(from) && from > 0 };
  }
  const raw = get('X-Log-Head-Title');
  let headTitle: string | null = null;
  if (raw) {
    try { headTitle = decodeURIComponent(raw).trim() || null; }
    catch { /* 서버가 첫 지시를 보증할 수 없는 경우와 동일하게 다룬다. */ }
  }
  return { headCut: true, headTitle };
}
