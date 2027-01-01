// v2/onboarding-ai.ts — 처음 설정 «AI 연결» 장면의 목록 (#4970 PR4 · 상민님 2026-10-23 «AI 연결 유도를 앱 연결 전에»).
//
//  화면 틀은 apps/builtin/connect/ui/app.ts(가져오기 화면)가 그리고, 여기는 **줄과 로그인 칸**만 다룬다.
//  · 목록은 서버가 정한다(/api/ui/me/ai-accounts: 로그인 여부 + 이 서버에서 띄울 수 있나 installed). installed 가 false 인 AI 는 안 보인다.
//  · 줄은 한 번 만들고 **그 자리에서** 고친다 — 다시 읽을 때마다 줄을 갈아 끼우면 로그인 칸이 옮겨지면서 터미널 액자(제미나이)가 새로 뜨고,
//    읽기가 한 번 실패하면 받은 주소·치던 코드까지 지워진다(격리 리뷰 2026-10-23 실측). 칸은 처음 붙인 줄에 그대로 둔다.
//  · 제미나이(프로브 하네스)는 목록이 «모름» 으로 준다 — 확인은 4초쯤 걸리고 매니지드에선 자리를 띄우므로, **사람이 그 줄의 로그인을 연
//    뒤에만** 묻고, 묻는 동안에도 나머지 줄은 먼저 그린다. 마지막으로 잰 답은 기억해 목록의 «모름» 으로 되돌리지 않는다.
//  (#5965 2026-12-09 원준)
//  · [연결]을 누르면 줄 아래에 **번호 붙은 안내** 가 펼쳐진다(ai-login-panel 의 guide) — 줄글 대신 할 일만 차례로.
//  · 로그인 뒤의 «자동 정리 승인»(#5167 headless) 칸은 이 목록에서 걷었다 — 다음 단계의 AI 세션이 대신 받는다. [내 설정 ▸ AI 계정](me-ai.ts)의
//    승인 칸은 그대로다. 그래서 «다 됐다» 는 로그인 하나다(aiStepReady).
//  · 이 화면에서 AI 하나를 막 연결하면 잠깐(AI_ADVANCE_MS) «연결됨» 을 보인 뒤 **한 번만** hooks.onConnected 를 부른다.
//    (#6065) 가져오기는 한 페이지라 넘길 단계가 없다 — 종전의 advanceHub(처음 설정 연결 화면의 2단계로 넘기기)는 걷었다.
//  (#6015 2026-12-09 원준 «지피티 그 방식으로 바꾸자»)
//  · 데스크톱 앱 안에서 ChatGPT 의 [연결]은 기기 코드가 아니라 **그 컴퓨터의 브라우저 로그인**으로 간다(서버가 그 줄에 appLogin 을 줄 때 —
//    ai-login-panel 의 runApp · lib/app-ai-login.ts). 그 길에서는 자료 정리용 승인도 이 자리에서 이어 받는다(허용을 두 번 묻는다).
//    웹 브라우저 · 구 앱 · 넘겨받지 않는 서버는 종전 그대로다.
import { api } from '../core.js';
import { aiLoginPanel, confirmSharedLogin, type AiLoginAccount, type AiLoginNext, type AiLoginPanel } from '../ai-login-panel.js';
import { AI_BRAND, AI_LOGO, AI_ORDER } from '../lib/ai-logos.js';

/** /api/ui/me/ai-accounts 의 한 줄 — 이 장면이 읽는 칸만. */
export interface AiAccountRow extends AiLoginAccount {
  /** Planned providers remain visible without starting an unsupported login. */
  soon?: boolean;
  disabled?: boolean;
  statusText?: string;
  canLogout?: boolean;
  loggedIn: boolean | null;
  /** 무엇으로 쟀나 — probe 면 목록이 로그인을 재지 않았다(모름으로 온다). */
  how?: string;
  /** 이 서버에서 띄울 수 있나. 없으면(옛 서버) 모름 — 보인다. */
  installed?: boolean | null;
  /** (#5031) 이 사람의 서버 개인 계정이 아직 없다 — [연결]이 계정부터 만든다. 없으면(옛 서버 · 계정 있음) 곧바로 로그인 칸. */
  pending?: boolean;
  /**
   * (#6237) 켜 둔 내 컴퓨터에서 이 AI 가 로그인돼 있나(서버가 노드 보고로 싣는다 — src/terminal/pc-login.ts). node 는 그 컴퓨터 이름.
   *  없으면 켜 둔 내 컴퓨터에 그 AI 가 없다(또는 옛 서버). loggedIn(위)은 그대로 **중앙 컴퓨터**의 로그인이다.
   */
  pc?: { loggedIn: boolean | null; node?: string } | null;
}

/**
 * (#6237 상민 2026-12-14 «AI 로그인은 PC 에 한 번 · 이미 로그인된 노드면 로그인 과정 없이») 이 AI 가 연결됐나 —
 *  중앙 컴퓨터(loggedIn) 또는 켜 둔 내 컴퓨터(pc.loggedIn) 가운데 하나라도 로그인돼 있으면.
 */
export function aiRowOn(a: { loggedIn: boolean | null; pc?: { loggedIn: boolean | null } | null }): boolean {
  return a.loggedIn === true || a.pc?.loggedIn === true;
}
/** (#6237) 연결된 자리 — 줄 아래 작은 글(내 컴퓨터 · 중앙 컴퓨터). 연결 전이면 빈 글. */
export function aiRowWhere(a: { loggedIn: boolean | null; pc?: { loggedIn: boolean | null } | null }): string {
  const pc = a.pc?.loggedIn === true, central = a.loggedIn === true;
  return pc && central ? '내 컴퓨터 · 중앙 컴퓨터' : pc ? '내 컴퓨터' : central ? '중앙 컴퓨터' : '';
}

export interface AiListHooks {
  /** Device-scoped lists supply their own rows and login panel. */
  loadRows?(): Promise<AiAccountRow[]>;
  createPanel?(a: AiAccountRow, reload: () => Promise<void>): AiLoginPanel;
  onPanel?(key: string): void;
  fixedCards?: boolean;
  probe?: boolean;
  /** 목록을 (다시) 그렸다 — 다 된(로그인한) AI 가 하나라도 있나(aiStepReady). */
  onRows(ready: boolean): void;
  /** 이 서버에서 띄울 AI 가 하나도 없다. */
  onEmpty(): void;
  /** 화면이 아직 살아 있나(떠난 뒤의 늦은 답은 칠하지 않는다). */
  alive(): boolean;
  /**
   * (#5965) 이 화면에서 AI 하나를 **막** 연결했다(그리기 시작할 때 이미 연결돼 있던 줄은 아니다) — «연결됨» 을 AI_ADVANCE_MS 보인 뒤
   *  목록이 살아 있는 동안 한 번만 부른다.
   */
  onConnected?(key: string): void;
  /** 연결된 AI 칸을 눌렀다(단추 밖) — 그 AI 의 계정 화면을 여는 자리. 없으면 아무것도 안 한다. */
  onOpen?(key: string): void;
  /**
   * (#5999) 사람이 그 AI 의 로그인 단추를 눌렀다([연결] · [중앙 컴퓨터에도 연결] — central). true 를 돌려주면 이 목록은 칸을 펴지 않는다 —
   *  화면이 제 로그인 창으로 받는다(가져오기 — apps/builtin/connect/ui/app.ts openFlow).
   *  direct는 기기 목록의 [연결]이다. 없으면 명시적으로 청한 공통 흐름이다.
   */
  onLogin?(key: string, central: boolean, direct?: boolean): boolean;
  /**
   * (#6324) 그 AI 의 로그인을 마친 뒤 같은 칸에서 이어 받을 것(이 PC 로그인 뒤 서버 로그인 · 자료 정리 승인) — 부른 쪽이 서버에 물어 정한다.
   *  없으면 로그인으로 끝난다. pc — 방금 마친 것이 이 PC 의 로그인 · peek — 시작할 때 미리 묻는다(«로그인은 두 번이에요»).
   */
  afterLogin?(key: string, o: { pc: boolean; peek?: boolean }): Promise<AiLoginNext>;
  esc(s: unknown): string;
  noneText: string;
}

/** central(#6237) — 지금 펼친 로그인 칸이 «중앙 컴퓨터에 로그인» 인가(내 컴퓨터가 이미 연결됐어도 중앙 로그인이 끝나야 칸을 걷는다). */
interface Item { a: AiAccountRow; wrap: HTMLElement; card: HTMLElement; act: HTMLElement; panel: AiLoginPanel | null; central?: boolean;
  /** (#5999) 이미 로그인돼 있는데 다시 로그인하는 칸 — «로그인됨» 이 와도 걷지 않는다(새로 된 때에만 · onDone). */
  again?: boolean; onDone?: (() => void) | null }

/** (#5965) 막 연결한 줄의 «연결됨» 을 보이는 시간 — 그다음 다음 단계로 넘긴다. */
export const AI_ADVANCE_MS = 1000;

/**
 * (순수) [다음]을 켤 수 있나 — 로그인을 마친 AI 가 하나라도 있으면 «다 됐다».
 *  (#5965) 종전(#5167)엔 클로드·코덱스는 자동 정리 승인까지 받아야 «다 됐다» 였다 — 그 승인은 이제 다음 단계의 AI 세션이 받는다(원준 2026-12-09
 *   «AI 계정 하나 연결되면 바로 다음 단계로»). 로그인 모름(null)은 로그인으로 접지 않는다.
 */
export function aiStepReady(rows: ReadonlyArray<{ key: string; loggedIn: boolean | null; pc?: { loggedIn: boolean | null } | null }>): boolean {
  //  (#6237) 내 컴퓨터에만 로그인한 AI 도 «다 됐다»(aiRowOn 과 같은 규칙 — 시험이 이 몸통만 떼어 재므로 여기 그대로 적는다).
  return rows.some((a) => a.loggedIn === true || a.pc?.loggedIn === true);
}

/** (순수) 목록 응답 → 보일 줄. 순서는 [AI 계정 연결] 표와 같고, 설치가 확인된 «없음» 만 뺀다. */
export function visibleAiRows(accounts: readonly AiAccountRow[]): AiAccountRow[] {
  const byKey = new Map(accounts.map((a) => [a.key, a]));
  return AI_ORDER.map((k) => byKey.get(k)).filter((a): a is AiAccountRow => !!a && a.installed !== false);
}

type CentralOpen = { resume?: boolean; again?: boolean; onDone?: () => void; chain?: boolean; copyDeviceCode?: boolean };

export interface AiList {
  close?(): void;
  reload(): Promise<void>;
  /** (#6237) 그 AI 의 **중앙 컴퓨터** 로그인 칸을 편다(내 컴퓨터가 이미 연결돼 있어도). 펴지 못했으면(없는 AI · 이미 중앙 로그인) 거짓.
   *  resume(#5999) — 하던 로그인을 잇는다(화면을 새로 세웠다): 도는 로그인을 새로 띄우지 않아, 사람이 이미 연 주소 · 받은 코드가 그대로 산다.
   *  again — 이미 로그인돼 있어도 편다(곧 끝남 · 다시 로그인). onDone — 이 칸에서 로그인이 새로 됐다. */
  openCentral(key: string, o?: CentralOpen): boolean;
  focusAction?(key: string): void;
  /** (#6324) 그 AI 의 로그인 칸이 있으면(닫아 둔 것도) 다시 편다. */
  show?(key: string): void;
  /** (#6324) 로그인을 받는 중이거나 둘째 걸음을 받는 칸의 AI(없으면 null) — 부른 쪽이 판정 전에 목록을 한 번 다시 읽게(칸이 끝을 먼저 보게) 하고, 그 칸을 편다. */
  busy?(): string | null;
  /** 지금 그린 그 AI 의 줄 — 없으면 null. */
  row(key: string): AiAccountRow | null;
}
export function mountAiList(list: HTMLElement, hooks: AiListHooks): AiList {
  const { esc } = hooks;
  const items = new Map<string, Item>();
  /** 사람이 로그인 칸을 연 프로브 하네스 — 이것만 그 자리에서 묻는다. */
  const asked = new Set<string>();
  /** 프로브로 마지막에 잰 답 — 목록은 늘 «모름» 으로 주므로 이걸로 덮는다. */
  const probed = new Map<string, boolean>();
  const note = document.createElement('p');
  note.className = 'ob-q-help ob-ai-note';
  //  계정 만들기 안내·실패가 여기 뜬다 — 누른 [연결]이 막히면서 포커스가 사라지니 화면낭독기가 읽게 한다(#5031 격리 리뷰).
  note.setAttribute('role', 'status');
  note.setAttribute('aria-live', 'polite');
  note.hidden = true;

  const actHtml = (a: AiAccountRow): string => a.soon ? '<span class="ob-ai-soon">준비 중</span>' : aiRowOn(a)
    ? hooks.fixedCards && hooks.onOpen ? '<button type="button" class="ob-ai-ok cnh-account-open">계정 관리</button>' : '<span class="ob-ai-ok">✓ 연결됨</span>'
    : a.disabled ? '<span class="ob-ai-unavailable">연결할 수 없어요</span>' : `<button type="button" class="ob-btn ob-btn-pri ob-btn-inline ob-ai-go">${hooks.fixedCards ? a.installed === false ? '설치' : '로그인' : '연결'}</button>`;
  /** (#6237) 내 컴퓨터에만 연결된 줄인가(중앙 로그인 칸이 펼쳐져 있지 않을 때) — «연결됨» 아래에 [중앙 컴퓨터에도 연결](원할 때 · 상민 «원하면»). */
  const wantsCentral = (it: Item): boolean => it.a.pc?.loggedIn === true && it.a.loggedIn !== true && !it.panel;
  const paintCentralLink = (it: Item): void => {
    const more = wantsCentral(it);
    it.act.classList.toggle('ob-ai-act-2', more);
    let b = it.act.querySelector<HTMLButtonElement>('.ob-ai-central');
    if (!more) { b?.remove(); return; }
    if (!b) {
      b = document.createElement('button');
      b.type = 'button'; b.className = 'ob-linkbtn ob-ai-central'; b.textContent = '중앙 컴퓨터에도 연결';
      b.onclick = () => { if (!hooks.onLogin?.(it.a.key, true)) openCentral(it.a.key); };
      it.act.append(b);
    }
  };

  const wireGo = (it: Item): void => {
    const manage = it.act.querySelector<HTMLButtonElement>('.cnh-account-open');
    if (manage) manage.onclick = () => hooks.onOpen?.(it.a.key);
    const go = it.act.querySelector<HTMLButtonElement>('.ob-ai-go');
    if (!go) return;
    if (it.panel) { go.hidden = true; return; }   // 로그인 중 — 다시 시도는 칸 안의 [다시 시도]가 한다
    go.disabled = !!seating;
    go.onclick = () => { if (hooks.onLogin?.(it.a.key, false)) return; if (it.a.pending) seatThenOpen(it.a.key); else openLogin(it); };
  };
  /** (#6065) 안내는 한 번에 하나만 보인다 — 로고 칸이 가로 탭처럼 고른 AI 의 안내만 편다(원준 2026-12-11 «지피티 위에 클로드가 또 열린다»).
   *  다른 AI 의 로그인은 걷지 않고 숨긴다 — 설치 · 로그인은 뒤에서 이어지고, 그 칸을 누르면 그 안내가 다시 보인다. */
  let shown = '';
  const BUSY = '진행 중';
  const showPanel = (key: string): void => {
    shown = key;
    for (const [k, it] of items) {
      const on = !!it.panel && k === key;
      if (!on && it.panel?.dispose) {
        it.panel.dispose();
        it.panel.panel.remove();
        it.panel = null;
        it.act.innerHTML = actHtml(it.a); wireGo(it);
      }
      if (it.panel) it.panel.panel.hidden = !on;
      it.wrap.classList.toggle('ob-ai-open', on);
      it.wrap.classList.toggle('ob-ai-has', !!it.panel);
      //  숨은 안내가 있는 칸 — [연결] 대신 «진행 중» 을 보인다(눌러서 다시 펼친다).
      let busy = it.act.querySelector<HTMLElement>('.ob-ai-busy');
      if (it.panel && !on) { if (!busy) { busy = document.createElement('span'); busy.className = 'ob-ai-busy'; busy.textContent = BUSY; it.act.append(busy); } }
      else busy?.remove();
    }
    hooks.onPanel?.(key);
  };
  const wireCard = (it: Item): void => {
    //  칸 어디를 눌러도 반응한다(원준 2026-12-11 «AI 는 눌러도 아무 일도 없음»):
    //   안내가 있으면 그 안내로(탭) · 아직 연결 전이면 [연결] 과 같다 · 연결됐으면 그 AI 의 계정 화면(onOpen).
    it.card.addEventListener('click', (e) => {
      if ((e.target as HTMLElement | null)?.closest?.('button, a')) return;
      if (it.panel) { showPanel(it.a.key); return; }
      if (aiRowOn(it.a)) { hooks.onOpen?.(it.a.key); return; }
      it.act.querySelector<HTMLButtonElement>('.ob-ai-go:not(:disabled)')?.click();
    });
  };

  /** 그 줄의 로그인 칸을 연다. */
  const openLogin = (it: Item): void => {
    const go = it.act.querySelector<HTMLButtonElement>('.ob-ai-go');
    if (it.panel || !go || it.a.disabled) return;
    if (!confirmSharedLogin(it.a)) return;
    asked.add(it.a.key);
    //  headless(#6015) — 앱의 브라우저 로그인으로 갈 때는 자료 정리용도 이 자리에서 이어 받는다(다음 단계의 AI 세션은 그 승인을 기기 코드로만 받을 수 있다).
    const refresh = (): Promise<void> => { asked.add(it.a.key); return reload(); };
    const then = hooks.afterLogin ? (x: { pc: boolean; peek?: boolean }) => hooks.afterLogin!(it.a.key, x) : undefined;
    it.panel = hooks.createPanel ? hooks.createPanel(it.a, refresh) : aiLoginPanel(it.a, refresh, { guide: true, headless: true, then });
    it.wrap.append(it.panel.panel);   // 칸은 이 줄에 한 번 붙이고 다시 옮기지 않는다(액자가 새로 뜨지 않게)
    go.hidden = true;
    it.panel.run(true);
    showPanel(it.a.key);   // 사람이 눌렀다 = 지금 새로(지난 시도의 코드는 이미 죽었다 — #2232)
  };

  //  (#5031) 계정이 없는 줄의 [연결] — 서버 개인 계정을 만들고(그동안 안내 · 다른 [연결]은 막는다) 다 되면 목록을 다시 읽어 **누른 그 AI** 의
  //   로그인을 이어서 연다. 계정은 여기서만 만든다(사람이 서버 AI 를 고른 순간) — «PC에서 쓰는 AI로» 를 고를 사람은 아무것도 치르지 않는다.
  //   만들기는 20초 남짓이라 로그인 시작 요청 하나에 기다리게 두면 서버 상한(25초)에 걸려 «다시 눌러 주세요» 가 되기 쉽다 — 그래서 여기서 묻고 기다린다.
  const PREP_POLL_MS = 1500;   // 사람이 이 화면을 보며 기다린다(#6911 — 4초였다)
  let seating: Promise<void> | null = null;
  const setGoDisabled = (off: boolean): void => {
    for (const it of items.values()) { const go = it.act.querySelector<HTMLButtonElement>('.ob-ai-go'); if (go) go.disabled = off; }
  };
  //  못 시작한 채 기다리지 않는다(격리 리뷰 — 첫 요청이 502 한 번이면 묻기만 되풀이하며 «만들고 있어요» 에 갇혔다): 서버가 «만드는 중» 이라고
  //   답할 때까지는 시작 요청을 다시 보내고, 그래도 연속 SEAT_MISS_MAX 번 못 시작하면(끊김 · absent) 실패처럼 «다시 해 보기» 를 보인다.
  //   첫 요청은 retry — 사람이 직접 누른 것이라 방금 실패 뒤의 5분 막음도 푼다(로그인 시작 awaitMemberSeat 와 같은 정책).
  const SEAT_MISS_MAX = 13;
  const seatFail = (key: string, msg: string, central?: CentralOpen): void => {
    note.innerHTML = `${msg} 관리자에게 알려 주세요 — 그동안은 아래 «PC에서 쓰는 AI로» 를 쓰실 수 있어요. <button type="button" class="ob-linkbtn ob-ai-seat-retry">다시 해 보기</button>`;
    const again = note.querySelector<HTMLButtonElement>('.ob-ai-seat-retry')!;
    again.onclick = () => { seatThenOpen(key, central); };
    again.focus();
  };
  const seatThenOpen = (key: string, central?: CentralOpen): void => {
    if (seating) return;
    note.innerHTML = '이 서버에서 쓰실 개인 계정을 만들고 있어요 — 처음 한 번만, 보통 20초쯤(느리면 1~2분) 걸려요. 다 되면 바로 이어서 로그인을 열어 드릴게요.';
    note.hidden = false;
    seating = (async () => {
      let ask: { start?: boolean; retry?: boolean } = { start: true, retry: true };
      let misses = 0;
      for (;;) {
        if (!hooks.alive()) return;
        const st = await askSeat(ask);
        if (!hooks.alive()) return;
        if (st === 'ready' || st === 'none') break;
        if (st === 'failed') { seatFail(key, '이 서버에서 쓰실 개인 계정을 만들지 못했어요.', central); return; }
        if (st === 'preparing') { ask = {}; misses = 0; }          // 서버가 만들고 있다 — 이제 묻기만
        else {                                                      // 못 물었거나(끊김) · 아직 시작이 안 됐다(absent) — 다시 시작을 부탁한다
          ask = { start: true };
          if (++misses >= SEAT_MISS_MAX) { seatFail(key, '이 서버에서 쓰실 개인 계정 만들기를 시작하지 못했어요.', central); return; }
        }
        await new Promise((z) => setTimeout(z, PREP_POLL_MS));
      }
      await reload();
      const it = items.get(key);
      if (it && hooks.alive() && it.a.loggedIn !== true) { if (central) openCentral(key, central); else openLogin(it); }
    })().finally(() => { seating = null; if (hooks.alive()) setGoDisabled(false); });
    setGoDisabled(true);
  };

  //  아래 작은 줄 — 실제로 깔리는 도구(Claude → Claude Code · ChatGPT → Codex. 이름과 같으면 두 번 쓰지 않는다 — Gemini 밑에 Gemini) ·
  //   공용 계정 · (#6237) 연결된 자리(내 컴퓨터 · 중앙 컴퓨터). 줄을 고칠 때마다 다시 쓴다(update).
  const subOf = (a: AiAccountRow): string => {
    if (a.soon || hooks.fixedCards) return hooks.fixedCards && a.loggedIn && !a.soon ? '연결됨' : '';
    if (a.statusText !== undefined) return a.statusText;
    const brand = AI_BRAND[a.key] || a.label;
    return [a.label !== brand ? a.label : '', a.scope === 'shared' ? '이 서버 공용 계정' : '', aiRowWhere(a)].filter(Boolean).join(' · ');
  };
  /** (#6237) 줄 아래 작은 줄(도구 · 공용 · 연결된 자리)과 «연결됨» 아래의 [중앙 컴퓨터에도 연결]을 그린다. */
  const paintSub = (it: Item): void => {
    paintCentralLink(it);
    const txt = it.wrap.querySelector<HTMLElement>('.ob-ai-txt');
    if (!txt) return;
    let d = txt.querySelector<HTMLElement>('.ob-oc-d');
    const sub = subOf(it.a);
    if (!sub) { d?.remove(); return; }
    if (!d) { d = document.createElement('span'); d.className = 'ob-oc-d'; txt.querySelector('.ob-oc-t')?.after(d); }
    d.textContent = sub;
    d.title = it.a.pc?.loggedIn === true && it.a.pc?.node ? `내 컴퓨터(${it.a.pc.node})에 로그인돼 있어요.` : '';
  };
  const make = (a: AiAccountRow): Item => {
    const wrap = document.createElement('div');
    wrap.className = 'ob-ai-item';
    wrap.dataset.ai = a.key;
    const brand = AI_BRAND[a.key] || a.label;
    wrap.innerHTML = `<div class="ob-opt-card ob-ai-card">
        <span class="ob-oc-ic">${AI_LOGO[a.key] || ''}</span>
        <span class="ob-ai-txt"><span class="ob-oc-t">${esc(brand)}</span></span>
        <span class="ob-ai-act"></span>
      </div>`;
    const card = wrap.querySelector<HTMLElement>('.ob-ai-card')!;
    const act = wrap.querySelector<HTMLElement>('.ob-ai-act')!;
    const it: Item = { a, wrap, card, act, panel: null };
    wireCard(it);   // 작은 줄 · [중앙 컴퓨터에도 연결] 은 update 가 «연결됨» 을 그린 뒤에 그린다(먼저 붙이면 «연결됨» 이 안 그려진다)
    return it;
  };

  //  (#5965) 막 연결 → «연결됨» 을 잠깐 보이고 다음으로. 한 목록에 한 번만 — 사람이 단계 표시로 1단계에 돌아와 둘째 AI 를 이어도 다시 밀지 않는다.
  let advanced = false;
  const connected = (it: Item): void => {
    it.card.classList.add('ob-ai-just');
    setTimeout(() => { it.card.classList.remove('ob-ai-just'); }, AI_ADVANCE_MS * 3);   // 표시는 잠깐 — 돌아와 보면 다른 연결된 줄과 같다
    if (advanced) return;
    advanced = true;
    setTimeout(() => {
      if (!hooks.alive()) return;
      hooks.onConnected?.(it.a.key);
    }, AI_ADVANCE_MS);
  };

  /** 그 줄을 제자리에서 고친다 — 연결됐으면 칸을 걷는다(떨어진 칸은 폴링이 스스로 멈춘다). */
  const update = (it: Item, a: AiAccountRow): void => {
    const was = aiRowOn(it.a);
    const previousAction = actHtml(it.a);
    it.a = a;
    const on = aiRowOn(a);
    it.card.classList.toggle('ob-on', on);
    it.card.classList.toggle('ob-ai-preparing', !!a.soon);
    //  칸을 걷는 때 — 중앙 로그인 칸은 중앙 로그인이 끝났을 때(내 컴퓨터는 이미 연결돼 있을 수 있다), 그 밖의 칸은 이 AI 가 연결됐을 때.
    //  (#6324) 로그인은 끝났지만 그 칸이 둘째 걸음(서버 로그인 · 자료 정리 승인)을 받는 중이면 걷지 않는다 — 끝나면 칸이 다시 읽게 한다.
    //   칸이 끝을 알아채기 전에 목록이 먼저 봤으면 칸을 지금 마치게 한다(settle) — 둘째 걸음이 있으면 칸이 붙들고, 없으면 다음 읽기에서 걷힌다.
    const loggedNow = it.central ? a.loggedIn === true && !it.again : on;
    if (it.panel && loggedNow && it.panel.holding?.()) it.panel.settle?.();
    if (it.panel && !it.panel.holding?.() && loggedNow) {
      it.panel.dispose?.(); it.panel.panel.remove(); it.panel = null; it.central = false; it.onDone = null; it.wrap.classList.remove('ob-ai-open', 'ob-ai-has');
      //  보던 안내가 끝났으면 아직 도는 다른 AI 의 안내를 편다.
      if (shown === it.a.key) { const next = [...items.values()].find((x) => x.panel); showPanel(next ? next.a.key : ''); }
    }
    if (previousAction !== actHtml(a) || !it.act.firstElementChild) { it.act.innerHTML = actHtml(a); wireGo(it); }
    paintSub(it);
    if (on && !was) connected(it);
  };

  const ready = (): boolean => aiStepReady([...items.values()].map((it) => it.a));

  /**
   * (#6237) 그 AI 의 중앙 컴퓨터 로그인 칸을 편다 — 새 세션이 중앙에서 열리려다 로그인이 없어 넘어온 사람(가져오기 ?login=) ·
   *  줄의 [중앙 컴퓨터에도 연결]. 내 컴퓨터가 이미 연결된 줄이라 [연결] 단추가 없어도 편다. 서버 개인 계정이 아직 없으면 그것부터 만든다.
   */
  const openCentral = (key: string, o: CentralOpen = {}): boolean => {
    const it = items.get(key);
    if (!it || it.a.disabled || (it.a.loggedIn === true && !o.again)) return false;
    it.onDone = o.onDone ?? null;
    if (it.panel) { showPanel(key); return true; }
    if (it.a.pending) { seatThenOpen(key, o); return true; }
    if (!confirmSharedLogin(it.a)) return false;
    asked.add(key);
    it.central = true; it.again = o.again === true;
    //  (#6324) 가져오기의 큰 창이 연 로그인(o.chain false)은 그 창의 차례가 승인을 잇는다 — 이 칸에서 잇지 않는다.
    const then = o.chain === false || !hooks.afterLogin ? undefined : (x: { pc: boolean; peek?: boolean }) => hooks.afterLogin!(key, x);
    it.panel = aiLoginPanel(it.a, () => { asked.add(key); return reload(); }, { guide: true, central: true, then, copyDeviceCode: o.copyDeviceCode, onDone: () => { it.again = false; it.onDone?.(); } });
    it.wrap.append(it.panel.panel);
    const go = it.act.querySelector<HTMLButtonElement>('.ob-ai-go');
    if (go) go.hidden = true;
    it.panel.run(!o.resume);
    showPanel(key);
    paintSub(it);   // [중앙 컴퓨터에도 연결] 을 걷는다(칸이 이미 펼쳐졌다)
    return true;
  };

  const paint = (rows: AiAccountRow[]): void => {
    if (!rows.length) {
      items.clear();
      list.innerHTML = `<p class="ob-q-help">${esc(hooks.noneText)}</p>`;
      hooks.onEmpty();
      return;
    }
    const same = rows.length === items.size && rows.every((a) => items.has(a.key));
    if (!same) {
      //  줄의 모음이 바뀌었다(첫 그림 · 설치가 달라짐) — 그때만 새로 짠다. 로그인 중인 칸은 같은 열쇠의 새 줄로 옮긴다.
      const old = new Map(items); items.clear();
      for (const a of rows) {
        const prev = old.get(a.key);
        const it = make(a);
        if (prev?.panel) { it.panel = prev.panel; it.wrap.append(prev.panel.panel); }
        if (prev) it.a = prev.a;   // 옮긴 줄은 옛 상태에서 고친다 — 그 사이 막 연결됐으면 그것도 «막 연결» 이다
        items.set(a.key, it);
        update(it, a);
      }
      list.replaceChildren(...[...items.values()].map((it) => it.wrap), note);
      if (shown) showPanel(shown);
    } else {
      for (const a of rows) update(items.get(a.key)!, a);
    }
    hooks.onRows(ready());
  };

  /** 다시 읽기는 한 번에 하나 — 도중에 또 부르면 끝난 뒤 한 번 더 읽는다(낡은 답을 돌려주지 않는다). */
  let running: Promise<void> | null = null;
  let again = false;
  const once = async (): Promise<void> => {
    let acc: AiAccountRow[];
    try { acc = hooks.loadRows ? await hooks.loadRows() : (((await api('/api/ui/me/ai-accounts')) as { accounts?: AiAccountRow[] } | null)?.accounts) || []; }
    catch (e) {
      if (!hooks.alive()) return;
      const why = esc((e as Error)?.message || '');
      if (!items.size) {
        //  처음부터 못 읽었다 — 다시 읽을 길을 준다(«PC에서 쓰는 AI로» 만 남기지 않는다).
        list.innerHTML = `<p class="ob-q-help">AI 목록을 불러오지 못했어요. ${why}</p>
          <button type="button" class="ob-linkbtn ob-ai-retry">다시 불러오기</button>`;
        list.querySelector<HTMLButtonElement>('.ob-ai-retry')!.onclick = () => { void reload(); };
      } else {
        //  이미 그린 줄은 그대로 둔다 — 로그인 중인 칸(주소·코드)을 지우지 않는다.
        note.innerHTML = `상태를 새로 읽지 못했어요. ${why} <button type="button" class="ob-linkbtn ob-ai-retry">다시 불러오기</button>`;
        note.querySelector<HTMLButtonElement>('.ob-ai-retry')!.onclick = () => { void reload(); };
        note.hidden = false;
      }
      return;
    }
    if (!hooks.alive()) return;
    note.hidden = true;
    const rows = (hooks.fixedCards ? acc : visibleAiRows(acc)).map((a) => (a.loggedIn === null && probed.has(a.key) ? { ...a, loggedIn: probed.get(a.key)! } : a));
    paint(rows);   // 먼저 그린다 — 프로브(수 초)를 기다리느라 다른 줄의 «연결됨» 이 늦지 않게
    for (const a of rows) {
      if ((hooks.loadRows && !hooks.probe) || a.how !== 'probe' || !asked.has(a.key) || a.loggedIn === true) continue;
      try {
        const r = await api('/api/ui/me/ai-accounts/check', { method: 'POST', body: JSON.stringify({ harness: a.key }) }) as { loggedIn?: unknown } | null;
        if (r && typeof r.loggedIn === 'boolean') probed.set(a.key, r.loggedIn);
      } catch (_) { /* 모름 그대로 — 칸의 [상태 새로고침]이 다시 묻는다 */ }
      if (!hooks.alive()) return;
      const it = items.get(a.key);
      if (it && probed.has(a.key)) update(it, { ...it.a, loggedIn: probed.get(a.key)! });
      hooks.onRows(ready());
    }
  };
  const reload = (): Promise<void> => {
    if (running) { again = true; return running; }
    running = (async () => {
      do { again = false; await once(); } while (again && hooks.alive());
    })().finally(() => { running = null; });
    return running;
  };
  //  격리 박스(셀프호스트)에서 그 사람의 서버 계정을 **만드는 중**이면 몇 초마다 다시 묻고, 다 되면 그린다(서버 login-seat-prep 머리말).
  //   ⚠ 만드는 중엔 그리지 않는다 — 계정(useradd)은 만들기 초반에 생기고 구성원 몫 claude·codex 는 그 뒤에 깔려, 그 사이 목록·로그인이
  //    반쯤 된 홈을 본다(격리 리뷰). 격리 박스가 아니면 서버가 곧바로 none.
  //   처음에 못 물었으면(옛 서버 404 · 끊김) 그냥 그린다 — 처음 설정이 막히면 안 된다. 단 «준비하는 중» 을 본 뒤에 한 번 못 물은
  //   것(배포 중 5xx 한 번)은 그리지 않고 다시 묻는다 — 그리면 아직 준비 중인 목록이 «이 서버 공용 계정» 으로 되살아난다(격리 리뷰).
  //  (#5031) 장면을 열 때는 **묻기만** 한다(start:false) — 계정은 사람이 서버 AI 의 [연결]을 누를 때 만든다(seatThenOpen). 계정이 없으면(absent)
  //   목록을 곧바로 그린다 — 서버가 그 줄들을 «연결 전»(pending)으로 준다(공용 자격을 그 사람 것처럼 보이지 않는다). 누가 이미 만드는 중이면
  //   (웹 세션을 먼저 열었다 등) 종전처럼 다 될 때까지 기다린다. «다시 해 보기»(retry)는 사람이 누른 것이라 만든다.
  const askSeat = async (o: { start?: boolean; retry?: boolean } = {}): Promise<string> => {
    try { return String(((await api('/api/ui/me/ai-login/prepare', { method: 'POST', body: JSON.stringify({ retry: !!o.retry, start: !!o.start }) })) as { state?: unknown } | null)?.state ?? ''); }
    catch (_) { return ''; }
  };
  let sawPreparing = false;
  const prepare = async (retry = false): Promise<void> => {
    //  묻기 **전에도** 본다 — 장면을 떠난 뒤 이미 걸어 둔 다음 묻기(4초)가 한 번 더 나가지 않게(화면 시험 Q7).
    if (!hooks.alive()) return;
    const state = await askSeat({ retry, start: retry });
    if (!hooks.alive()) return;
    if (state === 'preparing' || (!state && sawPreparing)) {
      sawPreparing = true;
      list.innerHTML = `<p class="ob-q-help">이 서버에서 쓰실 개인 계정을 준비하고 있어요. 처음 한 번만 하면 되고, 다 되면 바로 이어져요.</p>`;
      setTimeout(() => { void prepare(); }, PREP_POLL_MS);
      return;
    }
    if (state === 'failed') {
      list.innerHTML = `<p class="ob-q-help">이 서버에서 쓰실 개인 계정을 만들지 못했어요. 관리자에게 알려 주세요 — 그동안은 아래 «PC에서 쓰는 AI로» 를 쓰실 수 있어요.</p>
        <button type="button" class="ob-linkbtn ob-ai-retry">다시 해 보기</button>`;
      list.querySelector<HTMLButtonElement>('.ob-ai-retry')!.onclick = () => { list.innerHTML = ''; void prepare(true); };
      return;
    }
    void reload();
  };
  if (hooks.loadRows) void reload(); else void prepare();
  return { reload, openCentral, close: () => showPanel(''), row: (key: string) => items.get(key)?.a ?? null,
    show: (key: string) => { if (items.get(key)?.panel) showPanel(key); },
    busy: () => [...items].find(([, x]) => !!x.panel?.holding?.())?.[0] ?? null,
    focusAction: (key) => items.get(key)?.act.querySelector<HTMLButtonElement>('.ob-ai-go:not([hidden]):not(:disabled)')?.focus(),
  };
}
