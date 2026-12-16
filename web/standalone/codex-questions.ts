// Codex 0.172.0 · 0.177.4의 request_user_input_async. 본문의 «? 질문 / • 답»은
// 답변 후에도 남는다. 아래쪽 대기열과 단축키 안내가 함께 보일 때만 입력을 연결한다.
export const QUESTION_LEFT = '\x1b[1;2D';
export const QUESTION_RIGHT = '\x1b[1;2C';

export interface ChoiceRow {
  number: number;
  label: string;
  row: number;
  height: number;
}
export type CodexQuestion =
  | { kind: 'pending'; count: number }
  | { kind: 'open'; previous: boolean; next: boolean; choices: ChoiceRow[]; prompt: string };

export function codexQuestion(lines: readonly string[]): CodexQuestion | null {
  let start = lines.length - 1;
  while (start >= 0 && !/^\s*• Queued follow-up inputs\s*$/.test(lines[start])) start--;
  if (start < 0) return null;
  const body = lines.slice(start + 1).map(s => s.trimEnd());
  const waiting = body.findIndex(s => /^\s*⇧←\s+to answer$/.test(s));
  if (waiting > 0) {
    // 대기 중 잠시 «? 1 question · 11s»처럼 초가 붙는다. 숫자가 바뀌어도 같은 질문이다.
    const count = /^\s*\? (\d+) questions?(?:\s+·\s+\d+s)?$/.exec(body[waiting - 1]);
    // 커서가 붙은 번호 메뉴(승인·신뢰 창)와 구별한다.
    if (Number(count?.[1]) > 0 && body.slice(waiting + 1).some(s => /^›(?!\s*\d+[.)]\s)/.test(s))) {
      return { kind: 'pending', count: Number(count[1]) };
    }
    return null;
  }

  // 좁은 화면에선 아래 안내가 여러 줄로 나뉜다. 이 아래에 다른 입력창이 뜨면 과거 기록이다.
  const footer = body.findIndex(s => /^\s*enter submit\b/.test(s));
  if (footer < 0) return null;
  const keys = body.slice(footer).join(' ').trim().replace(/\s+/g, ' ');
  if (!/^enter submit ⌃\] skip ⇧→ (main prompt|prev question)( ⇧← next question)?$/.test(keys)) return null;

  const choices: ChoiceRow[] = [];
  let cursor = false;
  let first = footer;
  for (let i = 0; i < footer; i++) {
    const m = /^  (› |  )([1-9])\. (.+)$/.exec(body[i]);
    if (m && Number(m[2]) === choices.length + 1) {
      if (!choices.length) first = i;
      choices.push({ number: +m[2], label: m[3], row: start + 1 + i, height: 1 });
      if (m[1] === '› ') cursor = true;
    } else if (choices.length && /^ {7}\S/.test(body[i])) {
      const last = choices[choices.length - 1];
      last.label += ' ' + body[i].trim();
      last.height++;
    }
  }
  return {
    kind: 'open', previous: keys.includes('prev question'), next: keys.includes('next question'),
    choices: cursor ? choices : [], prompt: body.slice(0, first).join('\n').trim(),
  };
}

export function questionShortcut(e: KeyboardEvent, q: CodexQuestion | null): string | null {
  if (!q || !e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.isComposing || e.keyCode === 229) return null;
  if (e.key === 'ArrowLeft' && (q.kind === 'pending' || q.next)) return QUESTION_LEFT;
  if (e.key === 'ArrowRight' && q.kind === 'open') return QUESTION_RIGHT;
  return null;
}
