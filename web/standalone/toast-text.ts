// standalone/toast-text.ts — **사본**(#6919). 정본은 web/lib/toast-text.ts 다 — 단독 터미널 번들은 의존 0 이라 web/lib 를 못 싣는다. 한쪽만 고치지 마라(scripts/toast-text.test.mjs).
// lib/toast-text.ts — 알림(토스트) 글을 화면에 내기 전에 다듬는 순수 함수(#6919). DOM 을 모른다.
//  글은 부르는 곳 약 1,600곳에서 오고, 서버의 오류 글과 AI 가 쓴 부탁 글도 섞인다. 한곳에서 같은 꼴로 만든다.
//  ⚠ 단독 터미널 번들은 의존 0 이라 이 파일을 못 싣는다. web/standalone/toast-text.ts 가 사본이고, 두 파일이 같은지는 scripts/toast-text.test.mjs 가 본다.

/** ask — 사람이 해 줄 일이 있다(AI 의 부탁). 글로는 정하지 않고 부르는 곳이 준다. */
export type ToastKind = 'ok' | 'info' | 'ask' | 'error' | 'loading';

/** 브라우저가 네트워크 끊김에 붙이는 영어 글(크롬 · 사파리 · 파이어폭스). 사람에게는 우리말로 보인다. */
const NET_DOWN = /(?:TypeError:\s*)?(?:Failed to fetch|Load failed|NetworkError when attempting to fetch resource|Network request failed)\.?/g;
export const NET_DOWN_SAY = '서버에 연결하지 못했습니다. 네트워크를 확인하고 다시 시도하세요.';
/** 서버가 까닭을 말하지 않은 실패. lib/net.ts 등이 «요청 실패 (500)» 으로 던진다. */
const BARE_FAIL = /요청 실패 \(?(\d{3})\)?\.?/g;
const JOSA = '을|를|이|가|은|는|에|에서|에게|으로|로|와|과|의|도|만|부터|까지';

/** «을(를)» · «(으)로» 처럼 둘을 적어 둔 조사를 앞말의 받침에 맞춘다. 이름은 실행할 때 정해져 부르는 곳이 미리 고를 수 없다. */
const PAIR: Record<string, [string, string]> = { '을(를)': ['을', '를'], '은(는)': ['은', '는'], '이(가)': ['이', '가'], '과(와)': ['과', '와'], '와(과)': ['과', '와'], '(으)로': ['으로', '로'] };
function pickJosa(_m: string, ch: string, close: string, pair: string): string {
  const c = ch.charCodeAt(0);
  const jong = c >= 0xac00 && c <= 0xd7a3 ? (c - 0xac00) % 28 : /[178lr]/i.test(ch) ? 8 : /[036mn]/i.test(ch) ? 4 : 0;   // 8 = ㄹ 받침
  const [yes, no] = PAIR[pair];
  return ch + close + (jong && !(pair === '(으)로' && jong === 8) ? yes : no);
}

/** 글을 한 꼴로 — 영어 네트워크 오류 · 겹친 마침표 · 이름 뒤에 떨어진 조사(«[완료] 를» · «AI 가»). */
export function toastTidy(msg: unknown): string {
  return String(msg ?? '')
    .replace(NET_DOWN, NET_DOWN_SAY)
    .replace(BARE_FAIL, '서버가 요청을 처리하지 못했습니다. 오류 번호는 $1입니다.')
    .replace(/([^\s」\]'"’”)])([」\]'"’”)]*) ?(을\(를\)|은\(는\)|이\(가\)|과\(와\)|와\(과\)|\(으\)로)/g, pickJosa)
    .replace(new RegExp(`([\\]」]) (${JOSA})(?=[\\s.,]|$)`, 'g'), '$1$2')
    .replace(new RegExp(`\\bAI (${JOSA})(?=[\\s.,]|$)`, 'g'), 'AI$1')
    .replace(/([^.])\.\.(?!\.)/g, '$1.')
    .replace(/([!?…])\.(?!\.)/g, '$1')
    .replace(/^(.{4,80}?[.])\s+\1/, '$1')   // «저장하지 못했습니다. 저장하지 못했습니다. …» — 서버 글이 제목과 같은 말로 시작할 때
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
    .replace(/(니다|세요|[어아해돼에예]요|까요)$/, '$1.');   // 문장은 끝까지
}

/** 첫 문장은 제목, 나머지는 본문. 문장의 끝은 «다. · 요. · 까? · !» 처럼 한글이나 닫는 괄호 뒤의 마침 부호로만 본다(버전 · 주소 · 파일 이름의 점은 끝이 아니다). */
export function toastSplit(text: string): { title: string; body: string } {
  const m = /^([\s\S]*?[가-힣\])」”"'][.!?…])\s+(\S[\s\S]*)$/.exec(text);
  return m ? { title: m[1], body: m[2] } : { title: text, body: '' };
}

const DONE = /(?:했|됐|었|았|렸|겼|꿨|냈|췄|쳤|웠|뒀|졌|췄|켰|껐|뺐|셨|섰|갔|왔|났|폈|붙였|였)(?:습니다|어요)[.!]?$/;
const NOT_DONE = /못했|못 했|않았|않습니다|없었|아니었|실패|끊겼|끊어졌|멈췄|만료됐|거절|거부|취소됐|닫혔|사라졌/;
const FAILED = /못했(?:습니다|어요)[.!]?$/;
/** 끝낸 일을 알리는 글이면 체크, 안내면 i. 부르는 곳이 오류라고 하면 그것이 이긴다. */
export function toastKind(title: string, error?: boolean): ToastKind {
  if (error || FAILED.test(title.trim())) return 'error';   // 못 한 일은 부르는 곳이 표시를 빠뜨려도 오류로 보인다
  return DONE.test(title.trim()) && !NOT_DONE.test(title) ? 'ok' : 'info';
}

/** 떠 있는 시간(ms) — 짧은 글은 4초, 긴 글은 읽을 시간만큼(글자마다 70ms), 오류와 단추가 있는 알림은 더 오래. 12초를 넘지 않는다. */
export function toastLife(text: string, o: { error?: boolean; action?: boolean; ms?: number } = {}): number {
  const least = o.action ? 8000 : o.error ? 6000 : 4000;
  return Math.max(o.ms || 0, Math.min(12000, Math.max(least, 1500 + text.length * 70)));
}
