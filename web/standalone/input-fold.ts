// web/standalone/input-fold.ts — 폰 세션 화면에서 **Claude Code 의 빈 입력칸**을 찾는 순수 판정(#5820).
//
//  원준 2026-11-27 «여기에 쓰고 보내기 텍스트박스 위에 빨갛게 표현한 저 부분이 왜 필요한 건지 모르겠음 — 모바일 뷰에 한해서»
//   → 2026-11-29 «그 아래 상태줄은 자르지 말고 그 윗부분만 딱 자르면 되잖아».
//  폰엔 화면 아래 글 상자(#mdock .mcomp)가 따로 있어, 터미널 안 Claude Code 의 입력칸(가로줄 · ❯ 줄 · 가로줄)은 늘 비어 있는
//  네 줄이다. 그 칸만 접고(화면 밖으로 밀고) 그 아래 상태 줄(«bypass permissions on · esc to interrupt» 등)은 남긴다.
//  접는 장치는 terminal.ts(«입력칸 접기» 절) — 이 파일은 «어디가 그 칸인가» 만 판정한다(DOM · xterm 없이 줄 글자만).
//
//  판정(맨 아래에서 위로):
//   · 아래 가로줄 — 화면 끝에서 STATUS_MAX 줄 안. 그 아래 줄들이 상태 줄이다(0줄이어도 된다).
//   · 그 위 프롬프트 줄들 — 맨 윗줄이 «❯» 또는 «>» 로 시작하고, 나머지(이어진 줄)도 전부 비어 있어야 한다.
//     ⚠ 글이 들어 있으면 접지 않는다 — 사람이 터미널에 직접 친 글 · 붙여 넣은 글을 가리면 안 된다.
//   · 그 위 가로줄.
//   · 그 위 한 줄이 비어 있으면 그 줄도 접는다(Claude Code 가 칸 위에 두는 빈 줄).
//  가로줄 = 공백을 뺀 글자가 전부 ─ 또는 ━ 이고 8칸 이상. Codex 처럼 이 모양이 아닌 하네스는 null — 아무것도 안 접는다.
export interface InputBox {
  /** 접을 첫 줄(빈 줄 또는 위 가로줄) — 넘겨받은 줄 배열의 인덱스 */
  top: number;
  /** 접을 마지막 줄(아래 가로줄) */
  bottom: number;
  /** 아래 가로줄 밑의 줄 수(상태 줄 · 화면 끝까지) */
  below: number;
}
const STATUS_MAX = 6;   // 상태 줄로 칠 수 있는 최대 줄 수 — 이보다 위에 있는 가로줄은 입력칸이 아니다(본문 속 표 · 구분선)
const PROMPT_MAX = 6;   // 빈 입력칸의 줄 수 상한(이어진 빈 줄 포함)
const isRule = (s: string): boolean => { const t = String(s || '').replace(/\s+/g, ''); return t.length >= 8 && /^[─━]+$/.test(t); };
const PROMPT_HEAD = /^\s*[❯>](\s|$)/;

export function findInputBox(lines: readonly string[]): InputBox | null {
  const n = lines.length;
  if (n < 4) return null;
  let bottom = -1;
  for (let i = n - 1; i >= Math.max(0, n - 1 - STATUS_MAX); i--) if (isRule(lines[i])) { bottom = i; break; }
  if (bottom < 2) return null;
  let head = -1;
  for (let i = bottom - 1; i >= Math.max(0, bottom - PROMPT_MAX); i--) {
    const s = String(lines[i] || '');
    if (isRule(s)) break;
    if (PROMPT_HEAD.test(s)) { head = i; break; }
  }
  if (head < 1 || !isRule(lines[head - 1])) return null;
  //  빈 칸인가 — 프롬프트 표지(❯/>)를 떼고 나머지가 전부 공백이어야 한다.
  for (let i = head; i < bottom; i++) {
    const rest = i === head ? String(lines[i] || '').replace(PROMPT_HEAD, '') : String(lines[i] || '');
    if (rest.trim()) return null;
  }
  let top = head - 1;
  if (top >= 1 && !String(lines[top - 1] || '').trim()) top -= 1;
  return { top, bottom, below: n - 1 - bottom };
}

/** 256색 팔레트 번호 → CSS 색. 0~15 는 테마의 ANSI 색(없으면 null — 기본 글자색을 쓴다). */
export function paletteColor(i: number, theme: Record<string, string | undefined> | null | undefined): string | null {
  const ANSI = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
    'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'];
  if (i < 16) return (theme && theme[ANSI[i]]) || null;
  const hex = (v: number): string => v.toString(16).padStart(2, '0');
  if (i < 232) {
    const L = [0, 95, 135, 175, 215, 255];
    const k = i - 16;
    return '#' + hex(L[Math.floor(k / 36)]) + hex(L[Math.floor(k / 6) % 6]) + hex(L[k % 6]);
  }
  const g = 8 + 10 * (i - 232);
  return '#' + hex(g) + hex(g) + hex(g);
}
