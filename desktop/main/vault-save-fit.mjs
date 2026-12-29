// 암호 관리(#5918) 로그인 저장 창 — 창 높이를 내용에 맞춘다(원준 2026-12-07 «팝업에서 진짜 개쪼금 스크롤 할 여지가 있더라»).
//  렌더러(renderer/vault-save.js)가 잰 내용 높이를 메인이 받아(lively-vault-save:fit) 이 값으로 창 내용 높이를 정한다.
//  화면보다 크면 작업영역 안으로 자른다 — 그때만 창 안에서 내려 본다. 시험: vault-save-fit.test.mjs.
export const SAVE_WIN_MIN_H = 200;            // 이보다 작으면 단추가 잘린다
export const SAVE_WIN_SCREEN_MARGIN = 80;     // 작업영역에서 남길 여백(제목 줄 · 맥 시트 자리)
export const SAVE_WIN_FALLBACK_MAX = 900;     // 작업영역을 모를 때의 위 한도

/** 창 내용 높이(px) — h 가 말이 안 되면 null(창 크기를 건드리지 않는다). */
export function saveWindowHeight(h, areaHeight) {
  const n = typeof h === "number" || typeof h === "string" ? Number(h) : NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  const a = Number(areaHeight);
  const max = Number.isFinite(a) && a > 0 ? Math.max(SAVE_WIN_MIN_H, Math.floor(a - SAVE_WIN_SCREEN_MARGIN)) : SAVE_WIN_FALLBACK_MAX;
  return Math.min(Math.max(Math.ceil(n), SAVE_WIN_MIN_H), max);
}
