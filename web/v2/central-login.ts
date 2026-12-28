// v2/central-login.ts — «중앙 컴퓨터에 로그인이 필요해요» 창과, 가져오기의 그 로그인 자리로 보내기 (#6237).
//
//  상민 2026-12-14: «AI 로그인은 PC 에 한 번 … 중앙컴퓨터로 세션 만들려 하면, 세션 만들 때 중앙컴퓨터 고르면 안내 보이고 서버에 AI 로그인하는
//   가져오기 화면으로 이동시키는 게 맞지 않음?» · «로그인 화면 보낼 때 UX 신경 써줘».
//  그래서:
//   ① 새 세션이 중앙 컴퓨터에서 열리려는데 중앙 컴퓨터에 그 AI 로그인이 없다 → 보내기 직전에 이 창을 띄운다
//      (실행 컴퓨터 칸은 미리 «중앙 컴퓨터 (로그인 필요)» 로 말해 둔다 — 누르고 나서야 알게 하지 않는다).
//   ② 창은 왜 필요한지 · 내 컴퓨터 로그인은 그대로라는 것 · 쓰던 글은 남는다는 것을 말한다. 고를 것은 셋이다 —
//      [중앙 컴퓨터에 로그인](주) · [🖥 그 AI 가 로그인된 내 컴퓨터에서 열기](있을 때만) · [취소].
//   ③ 로그인은 **새 탭**의 가져오기에서 한다(#/connect/_ai?login=<AI>&back=<지금 주소>) — 지금 탭(쓰던 글 · 고른 칸)은 그대로 둔다.
//      그 자리는 까닭을 말하고 그 AI 의 로그인을 곧바로 펼친다. 끝나면 «로그인을 마쳤어요» 창의 [확인] 이 이 탭으로 데려온다(apps/builtin/connect/ui/app.ts).
//   (#6324 · 원준 2026-12-18) 돌아가는 단추를 로그인 **전** 에는 두지 않는다 — 쓰던 글로 돌아가 [시키기] 를 누르면 같은 안내로 다시 온다.
//      마치면 단추를 찾게 하지 않고 창 하나로 알린 뒤 돌려보낸다. 돌아가는 곳은 **그 글을 쓰던 탭**이다(같은 주소의 첫 홈 탭이 아니다 — 홈 탭이 여럿일 수 있다).
//  (#5999 · 2026-12-15) Claude · ChatGPT 는 가져오기의 «AI 로그인» 창 하나로 선다 — 로그인 → (서버가 필요하다고 할 때만) 자료 정리 승인. 알림 ·
//   앱 연결 · 다른 화면의 [다시 로그인] 이 모두 이 주소로 온다(까닭 why · 끝나는 날 ends · 이어서 연결할 앱 app). 그 밖의 AI 는 종전 띠다.
import { closeOverlay, el, openOverlay } from '../core.js';
import { requestOpenRoute } from './ctx-registry.js';
import { josa } from '../lib/studio-flow.js';
import { TAKE_KEY } from '../lib/connect-shared.js';

/** 로그인 자리가 서는 가져오기 칸(주소의 둘째 마디) — AI 칸. */
export const CENTRAL_LOGIN_PANE = '_ai';
const AI_KEY_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const PC_ID_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
export type ImportLoginTarget = CentralLogin;
/** 돌아갈 주소로 받는 꼴 — 셸 주소(#/…)이고 가져오기 자신이 아닐 때만(돌아간 곳이 또 이 자리면 맴돈다). */
const backOk = (b: string): boolean => b.startsWith('#/') && !/^#\/connect(?:[/?]|$)/.test(b) && b.length <= 512;

/**
 * (#5999 · 2026-12-15 윤상민 «로그인 플로우를 가져오기 앱 내에 구현해놓고 필요할때마다 그 플로우를 유저가 타게») 왜 로그인하러 왔나 — 첫 줄의 말이 다르다.
 *  app 앱을 연결하려고 · soon 로그인이 곧 끝나서 · ended 이미 끝나서 모으기가 멈춰서 · distill 자료 정리를 하려고 ·
 *  pc 컴퓨터에는 로그인돼 있는데 여기서는 아니라서 · again 사람이 [다시 로그인] 을 눌러서.
 */
export type LoginWhy = 'app' | 'soon' | 'ended' | 'distill' | 'pc' | 'again';
const LOGIN_WHYS: ReadonlySet<string> = new Set<LoginWhy>(['app', 'soon', 'ended', 'distill', 'pc', 'again']);
/** 어느 AI 인지 모르는 쪽이 보내는 값(정리가 멈췄다는 알림 등) — 가져오기가 고른다: 승인이 필요한 AI → 쓰고 있는 AI → Claude. */
export const LOGIN_AUTO = 'auto';
/** 주소로 들어온 로그인 — ai 어느 AI(claude · codex · LOGIN_AUTO) · back 끝난 뒤 돌아갈 화면 · why 까닭 · ends 로그인이 끝나는(끝난) 날 YYYY-MM-DD · app 끝난 뒤 이어서 연결할 앱. 모르는 값은 싣지 않는다. */
export interface CentralLogin { pc?: string; ai: string; back: string | null; why?: LoginWhy; ends?: string; app?: string }
/** 끝나는 날 — YYYY-MM-DD 또는 그것으로 시작하는 시각(ISO). 시각이면 이 기기의 날짜로 읽는다. 날짜가 아니면 null. */
function endsDay(raw: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(T.*)?$/.exec(raw.trim());
  if (!m) return null;
  const d = m[4] ? new Date(raw.trim()) : new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (isNaN(d.getTime()) || (!m[4] && (d.getMonth() + 1 !== Number(m[2]) || d.getDate() !== Number(m[3])))) return null;
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * (순수) 가져오기의 로그인 자리 주소 — `#/connect/_ai?login=<AI>[&why=<까닭>][&ends=<날짜>][&app=<앱>][&back=<돌아갈 주소>]`. 알림 · 다른 화면이 이 주소로 보낸다.
 *  받을 꼴이 아닌 값은 싣지 않는다.
 */
export function centralLoginHref(ai: string, back?: string | null, o: string | { why?: string | null; ends?: string | null; app?: string | null } = {}): string {
  const q = new URLSearchParams({ login: ai });
  if (typeof o === 'string') { q.set('pc', o); o = {}; }
  if (o.why && LOGIN_WHYS.has(o.why)) q.set('why', o.why);
  const ends = o.ends ? endsDay(o.ends) : null;
  if (ends) q.set('ends', ends);
  if (o.app && TAKE_KEY.test(o.app)) q.set('app', o.app);
  if (back && backOk(back)) q.set('back', back);
  return '#/connect/' + CENTRAL_LOGIN_PANE + '?' + q.toString();
}
/** (순수) 주소를 읽는다 — login 이 하네스 키 꼴이 아니면 null. 나머지는 모르는 값이면 버린다(까닭 없이 같은 흐름이 선다). */
export function readCentralLogin(params: URLSearchParams): CentralLogin | null {
  const ai = String(params.get('login') || '');
  const pc = params.get('pc');
  if (!AI_KEY_RE.test(ai) || (pc !== null && !PC_ID_RE.test(pc))) return null;
  const b = String(params.get('back') || '');
  if (pc !== null) return { ai, back: backOk(b) ? b : null, pc };
  const why = String(params.get('why') || ''), app = String(params.get('app') || ''), ends = endsDay(String(params.get('ends') || ''));
  return { ai, back: backOk(b) ? b : null, ...(LOGIN_WHYS.has(why) ? { why: why as LoginWhy } : {}), ...(ends ? { ends } : {}), ...(TAKE_KEY.test(app) ? { app } : {}) };
}
/**
 * (#5999) **사람이 방금 이 화면에서 누른** 이동의 표시 — 주소만 보고는 단추로 온 것과 링크 · 알림 · 뒤로 가기로 온 것을 가를 수 없다.
 *  openCentralLogin(단추)만 남기고, 가져오기가 한 번 꺼내 쓴다(takeLoginPress). 이 페이지의 메모리에만 있어 바깥에서 온 주소에는 절대 없다.
 *  표시가 없으면: 이미 로그인된 사람의 연결을 저절로 시작하지 않고, 방금 마친 다시 로그인을 또 시키지 않는다(apps/builtin/connect/ui/app.ts openFlow).
 */
let pressed: { key: string; at: number } | null = null;
const PRESS_MS = 30_000;
const pressKey = (o: CentralLogin): string => [o.ai, o.why ?? '', o.app ?? '', o.back ?? ''].join('|');
export function takeLoginPress(o: CentralLogin): boolean {
  const p = pressed;
  if (!p || p.key !== pressKey(o)) return false;
  pressed = null;
  return Date.now() - p.at < PRESS_MS;
}
/** 가져오기의 중앙 로그인 자리를 새 탭으로 연다(같은 주소의 탭이 이미 있으면 그 탭으로). 지금 탭은 그대로다.
 *  fromHere — (#6324) 그 탭이 **지금 탭에서 열렸다** 고 셸에 적는다(tabs.openFromCurrent). 마치면 이 탭으로 돌아온다 — 주소로 찾으면 홈 탭이 여럿일 때 쓰던 글이 없는 탭으로 간다. */
export function openCentralLogin(ai: string, back?: string | null, o: { why?: string | null; ends?: string | null; app?: string | null } = {}, fromHere = false): void {
  const href = centralLoginHref(ai, back, o);
  const to = readCentralLogin(new URLSearchParams(href.slice(href.indexOf('?') + 1)));
  pressed = to ? { key: pressKey(to), at: Date.now() } : null;
  requestOpenRoute(href, true, fromHere);
}
/** 새 세션의 [시키기] 가 보내는 로그인 자리 — 중앙이든 그 PC 든 지금 탭(쓰던 글)에서 열렸다고 적는다. */
export function openImportLogin(ai: string, back?: string | null, pc?: string): void {
  if (!pc) return openCentralLogin(ai, back, {}, true);
  requestOpenRoute(centralLoginHref(ai, back, pc), true, true);
}

/**
 * AI 이름 + 목적격 조사(을/를). 공용 josa 는 영문 끝 글자를 낱자 소리로 어림한다 — AI 이름은 낱말로 읽으므로 둘이 틀린다
 *  (Grok = 그록 → 을 · 공용은 «케이» 로 읽어 를 / Cursor = 커서 → 를 · 공용은 «알» 로 읽어 을). 아는 이름은 읽는 소리로 적어 두고, 모르는 이름만 공용 규칙.
 */
const AI_OBJ: Readonly<Record<string, string>> = { Claude: '를', ChatGPT: '를', Gemini: '를', Cursor: '를', Grok: '을', Codex: '를', 'Claude Code': '를' };
export function aiObj(label: string): string { return Object.hasOwn(AI_OBJ, label) ? label + AI_OBJ[label] : josa(label, '을'); }

export type CentralChoice = 'login' | 'alt' | null;
/** (순수) 창의 글 — 시험이 문구를 이 함수로 본다. */
export function centralLoginCopy(label: string, alt: string | null, pc?: string, inside = false): { title: string; msg: string; line: string; login: string; alt: string | null } {
  //  (#6707) 내 컴퓨터의 격리 실행 — 라이블리에 연결한 계정을 빌려 쓴다(#6745).
  if (inside) return {
    title: `${label} 로그인이 한 번 필요합니다`,
    msg: `이 컴퓨터의 분리된 공간에서는 라이블리에 연결한 ${label} 계정으로 일합니다. 한 번 로그인하면 중앙 컴퓨터에서도 함께 씁니다.`,
    line: '이 컴퓨터에 해 둔 로그인은 그대로입니다. 로그인을 마치면 쓰던 글로 돌아옵니다.',
    login: '로그인',
    alt,
  };
  if (pc) return {
    title: `${pc}에서 ${label} 로그인이 필요합니다`,
    //  (원준 2026-12-18 «가져오기에서 … 카드로 이동해요 ~ 돌아와요 → ‹PC›에서 Claude에 로그인해주세요») 할 일 하나만 말한다.
    msg: `${pc}에서 ${label}에 로그인해주세요.`,
    line: '쓰던 글은 여기에 그대로 남아 있습니다.',
    login: '가져오기에서 로그인',
    alt: null,
  };
  return {
    title: `중앙 컴퓨터에 ${label} 로그인이 필요합니다`,
    msg: `이 세션은 중앙 컴퓨터에서 열립니다. 중앙 컴퓨터에서 ${aiObj(label)} 쓰려면 ${label} 계정을 한 번 연결해야 합니다.`,
    line: '내 컴퓨터의 로그인은 그대로입니다. 로그인을 마치면 쓰던 글로 돌아옵니다.',
    login: '중앙 컴퓨터에 로그인',
    alt: alt ? `🖥 ${alt} 에서 열기` : null,
  };
}

/**
 * 창 — label: 사람 말 AI 이름(Claude · ChatGPT). alt: 그 AI 가 로그인된 내 컴퓨터 이름(있을 때만 버튼).
 *  답: 'login' 로그인하러 간다 · 'alt' 내 컴퓨터에서 연다 · null 취소(Esc · 바깥 누름 포함). 창을 닫는 그 순간 답한다.
 */
export function askImportLogin(o: { label: string; alt?: string | null; pc?: string; inside?: boolean }): Promise<CentralChoice> {
  const c = centralLoginCopy(o.label, o.alt || null, o.pc, o.inside);
  return new Promise((resolve) => {
    let done = false;
    const opener = document.activeElement as HTMLElement | null;
    const finish = (v: CentralChoice): void => {
      if (done) return; done = true;
      closeOverlay(back); document.removeEventListener('keydown', onKey);
      //  취소면 부른 자리(입력 칸)로 초점을 돌려준다 — 바로 다른 컴퓨터를 고르거나 고쳐 쓸 수 있게.
      if (v === null && opener && document.contains(opener)) opener.focus();
      resolve(v);
    };
    const cancel = el('button', { class: 'btn btn-ghost', type: 'button', text: '취소', onclick: () => finish(null) }) as HTMLButtonElement;
    const alt = c.alt ? el('button', { class: 'btn', type: 'button', 'data-act': 'alt', text: c.alt, onclick: () => finish('alt') }) as HTMLButtonElement : null;
    const go = el('button', { class: 'btn btn-primary', type: 'button', 'data-act': 'login', text: c.login, onclick: () => finish('login') }) as HTMLButtonElement;
    const box = el('div', { class: 'ov-box ov-confirm cl-box', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'clTitle' },
      el('div', { class: 'ov-head' }, el('h3', { id: 'clTitle', text: c.title })),
      el('div', { class: 'ov-confirm-body' },
        el('p', { class: 'ov-confirm-msg', text: c.msg }),
        el('p', { class: 'ov-confirm-line', text: c.line })),
      el('div', { class: 'ov-confirm-acts' }, cancel, alt, go)) as HTMLElement;
    const back = el('div', { class: 'ov-back ov-confirm-back' }, box) as HTMLElement;
    back.addEventListener('click', (e) => { if (e.target === back) finish(null); });
    const onKey = (ev: KeyboardEvent): void => { if (ev.key === 'Escape') finish(null); };
    document.addEventListener('keydown', onKey);
    openOverlay(back);
    document.body.append(back);
    go.focus();
  });
}


/**
 * 로그인을 마치고 돌아갈 곳의 이름(순수) — 홈(#/)이면 «홈 화면», 그 밖(프로젝트 · 설정 · 알림에서 온 로그인)은 «원래 화면».
 *  (원준 2026-12-18 «쓰던 글로 돌아갈게요. 글은 그대로 있으니 다시 보내 주세요 — 이런 말 쓰지 마라 · 홈 화면으로 돌아갑니다. 이렇게 바꿔»)
 *  가는 곳을 말한다 — 글을 다시 보내라고 시키지 않는다. 띠 · 단추 · 창이 모두 이 이름을 쓴다.
 */
export function backPlace(back: string | null | undefined): string {
  return typeof back === 'string' && /^#?\/?(\?.*)?$/.test(back) ? '홈 화면' : '원래 화면';
}
/**
 * (#6324 · 원준 2026-12-18 «로그인 마쳤으면 로그인 마쳤다는 팝업 띄우고 그거 확인 누르면 홈으로 자동으로 보내면 되지») 다 마쳤다는 창의 글(순수).
 *  pc — 그 컴퓨터 이름(없으면 중앙 컴퓨터) · back — 돌아갈 주소(backPlace).
 */
export function loginDoneCopy(label: string, o: { pc?: string | null; back?: string | null }): { title: string; msg: string; ok: string } {
  return {
    title: o.pc ? `${o.pc}에서 ${label} 로그인을 마쳤습니다` : `중앙 컴퓨터에 ${label} 로그인을 마쳤습니다`,
    msg: `${backPlace(o.back)}으로 돌아갑니다.`,
    ok: '확인',
  };
}
/**
 * 다 마쳤다는 창 — 단추는 [확인] 하나다. 닫는 길(확인 · Esc · 바깥 누름)은 모두 같은 답이다: 돌아간다.
 *  가져오기의 띠에서 돌아가는 단추를 뺐으니, 닫는 길마다 다른 답을 주면 Esc 로 닫은 사람이 돌아갈 길 없이 남는다.
 */
export function showLoginDone(o: { title: string; msg: string; ok: string }): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (): void => {
      if (done) return; done = true;
      closeOverlay(back); document.removeEventListener('keydown', onKey);
      resolve();
    };
    const ok = el('button', { class: 'btn btn-primary', type: 'button', 'data-act': 'done-ok', text: o.ok, onclick: finish }) as HTMLButtonElement;
    const box = el('div', { class: 'ov-box ov-confirm cl-box cl-done', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'clDoneTitle' },
      el('div', { class: 'ov-head' }, el('h3', { id: 'clDoneTitle', text: '✓ ' + o.title })),
      el('div', { class: 'ov-confirm-body' }, el('p', { class: 'ov-confirm-msg', text: o.msg })),
      el('div', { class: 'ov-confirm-acts' }, ok)) as HTMLElement;
    const back = el('div', { class: 'ov-back ov-confirm-back' }, box) as HTMLElement;
    back.addEventListener('click', (e) => { if (e.target === back) finish(); });
    const onKey = (ev: KeyboardEvent): void => { if (ev.key === 'Escape') finish(); };
    document.addEventListener('keydown', onKey);
    openOverlay(back);
    document.body.append(back);
    ok.focus();
  });
}

export { askImportLogin as askCentralLogin };
