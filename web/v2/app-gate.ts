// app-gate.ts — 앱 문(#5965 · 2026-12-07 셀프서브 온보딩): 워크스페이스 홈 위의 모달.
//
//  한 줄: **가입과 워크스페이스 만들기는 웹에서, 그 뒤는 데스크톱 앱에서 잇는다.**
//   · 브라우저에서 — 아직 앱을 거치지 않은 사람에게 홈 위로 모달을 띄우고 뒤 화면을 잠근다:
//       ① 동료 초대(관리자만 · 건너뛸 수 있다) → ② 앱 받기(받기를 눌러야 넘어간다) → ③ 설치 안내(받는 동안 — 이제 할 일 세 가지) →
//       [온보딩 이어서 하기] → 계정 서버의 «앱에서 열기» 화면(로그인까지 앱으로 넘긴다) → ④ 앱에서 이어 하기(서 있는 장면)
//     앱으로 한 번 들어오면 계정 서버가 문을 닫고(done), 이 화면은 그걸 보고 스스로 풀린다.
//   · 앱에서 — 웹에서 [온보딩 이어서 하기] 를 아직 안 눌렀으면 홈 위에 환영 모달(앱에서 이어서 정할 것)을 띄운다.
//     넘기면 처음 설정(#/welcome)의 다음 장면으로 간다.
//  ⚠ 환영 인사 다음에는 «이 다음에 무엇을 하나» 만 둔다 — 라이블리 설명(다섯 장 소개 카드)을 두지 않는다(2026-12-08 원준).
//   모달은 한 겹이다: 안에 자기 테두리 · 그림자를 가진 카드를 또 세우지 않는다(모달 안의 모달처럼 보였다).
//
//  판정은 lib/app-gate-rules.ts(순수), 문 상태는 서버(GET /api/ui/me/app-gate — 계정 서버의 멤버십 app_gate)가 준다.
//  ⚠ 이 잠금은 «앱을 쓰게 이끄는» 것이지 접근 통제가 아니다. 계정 서버는 웹 입장을 막지 않는다 — 사람은 이미 이 워크스페이스의 구성원이다.
//  ⚠ 못 읽으면 잠그지 않는다 — 계정 서버가 잠깐 죽었다고 화면이 통째로 막히면 안 된다.
import { api, el, state, toast } from '../core.js';
import { confirmDialog } from '../ui-primitives.js';
import { desktopDownloader, desktopOs } from './connect-own-ai.js';
import {
  gatePlan, gateProgress, nextGateStep, parseInviteEmails, readGateSaved, readPrior,
  type GatePlan, type GateState, type GateStep, type PriorProgress,
} from '../lib/app-gate-rules.js';

export interface AppGate {
  state: GateState;
  open_url: string | null;
  workspace: { id: string; name: string } | null;
  can_invite: boolean;
}
const NO_GATE: AppGate = { state: null, open_url: null, workspace: null, can_invite: false };

/** 문구 — 바꿀 말은 여기 한 곳에 모은다. */
export const AG_COPY = {
  inviteTitle: '함께 쓸 동료를 초대하세요',
  inviteBody: '이메일로 초대 메일을 보냅니다. 지금 건너뛰고 나중에 초대해도 됩니다.',
  inviteGo: '초대 메일 보내기', inviteSkip: '건너뛰기', inviteNext: '다음',
  getTitle: '앱을 받고 온보딩을 이어서 하세요',
  getBody: '라이블리는 데스크톱 앱에서 씁니다. 컴퓨터의 AI 도구와 파일을 잇는 일을 앱이 맡습니다. 받기를 누르면 설치하고 이어 가는 법을 바로 알려 드릴게요.',
  introTitle: '라이블리에 오신 것을 환영합니다',
  introWeb: '앱을 내려받고 있어요. 이렇게 이어 가세요.',
  introApp: '앱이 열렸어요. 이것만 정하면 바로 쓸 수 있어요.',
  introGo: '온보딩 이어서 하기', introAgain: '다시 받기',
  handTitle: '앱에서 이어서 하세요',
  handBody: '설치가 끝났으면 아래 버튼으로 라이블리 앱을 여세요. 로그인이 함께 넘어가고, 하던 자리부터 이어집니다.',
  handOpen: '라이블리 앱 열기', handAgain: '앱 다시 받기',
  handNote: '앱에서 한 번 열고 나면 이 브라우저에서도 워크스페이스를 쓸 수 있습니다.',
  unlocked: '앱에서 여셨네요. 이제 브라우저에서도 쓸 수 있습니다.',
} as const;

/** «이제 할 일» 한 줄 — 제목과 설명. */
export interface NextStep { t: string; d: string }
/**
 * 환영 인사 다음에 보일 «이제 할 일» — 브라우저(받는 동안)와 앱(열린 뒤)이 다르다. 운영체제마다 설치 파일이 다르다.
 *  워크스페이스 이름이 있으면 «로그인 없이 그 워크스페이스로» 라고 이름을 적는다.
 */
export function nextSteps(where: 'web' | 'app', os: 'mac' | 'win' | 'linux' | null, wsName?: string | null): NextStep[] {
  if (where === 'app') {
    return [
      { t: '부를 이름 정하기', d: '라이블리가 나를 어떻게 부를지 정합니다.' },
      { t: '파일 올리기 (선택)', d: '회사 문서를 먼저 올려 두면 라이블리가 읽고 정리해 둡니다.' },
      { t: 'AI 계정 · 쓰던 앱 연결', d: '일을 맡길 AI 계정과 슬랙 · 노션 같은 앱을 연결합니다.' },
    ];
  }
  const open = os === 'mac'
    ? '다운로드 폴더의 설치 파일(.dmg)을 열고, 라이블리를 «응용 프로그램» 폴더로 끌어다 놓으세요.'
    : os === 'win'
      ? '다운로드 폴더의 Lively-Setup.exe 를 두 번 눌러 설치하세요.'
      : '새 창으로 열린 받는 곳에서 이 컴퓨터에 맞는 설치 파일을 받아 설치하세요.';
  const ws = typeof wsName === 'string' && wsName.trim() ? `«${wsName.trim()}»` : '이 워크스페이스';
  return [
    { t: '내려받은 파일 열기', d: open },
    { t: '[온보딩 이어서 하기] 누르기', d: `설치가 끝나면 아래 단추를 누르세요. 라이블리 앱이 열리고, 로그인 없이 ${ws}로 들어갑니다.` },
    { t: '앱에서 연결하기', d: 'AI 계정과 쓰던 앱(슬랙 · 노션 · 구글 드라이브 등)을 연결하면 바로 쓸 수 있어요.' },
  ];
}

const inDesktopApp = (): boolean => { try { return !!(window as unknown as { livelyDesktop?: unknown }).livelyDesktop; } catch (_) { return false; } };
const withTimeout = <T,>(p: Promise<T>, ms: number, fallback: T): Promise<T> =>
  Promise.race([p.catch(() => fallback), new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);

/** 문 상태를 읽는다. 계정 체계를 쓰지 않는 워크스페이스(셀프호스트)는 묻지 않는다. **던지지 않는다.** */
export async function fetchAppGate(): Promise<AppGate> {
  const hub = (state.me as { workspace?: { hub_url?: string | null } } | null)?.workspace?.hub_url;
  if (!hub) return NO_GATE;
  try {
    const r = (await api('/api/ui/me/app-gate')) as Partial<AppGate> | null;
    if (!r || (r.state !== 'pending' && r.state !== 'done')) return NO_GATE;
    return {
      state: r.state,
      open_url: typeof r.open_url === 'string' ? r.open_url : null,
      workspace: r.workspace && typeof r.workspace.id === 'string' ? { id: r.workspace.id, name: String(r.workspace.name ?? '') } : null,
      can_invite: r.can_invite === true,
    };
  } catch (_) { return NO_GATE; }
}

/** 부팅 때 읽은 처음 설정의 진행 — 자리를 남길 때 그 위에 얹는다(더 나아간 사람의 자리를 덮지 않게). */
let prior: PriorProgress | null = null;

/** 부팅 때 한 번 — 문 상태와 판정 재료를 모아 «무엇을 띄울까» 를 정한다. 기다리는 한도를 넘으면 아무것도 띄우지 않는다. */
export async function planAppGate(waitMs = 3500): Promise<{ gate: AppGate; plan: GatePlan }> {
  const none = { gate: NO_GATE, plan: { mode: 'none' } as GatePlan };
  return withTimeout((async () => {
    const gate = await fetchAppGate();
    if (gate.state == null) return none;
    const desk = inDesktopApp();
    if (!desk && gate.state !== 'pending') return { gate, plan: { mode: 'none' } as GatePlan };
    const firstRun = (state.me as { first_run?: boolean } | null)?.first_run === true;
    if (desk && !firstRun) return { gate, plan: { mode: 'none' } as GatePlan };
    const w = await (api('/api/ui/me/welcome').catch(() => null) as Promise<{ progress?: unknown } | null>);
    prior = readPrior(w?.progress);
    const plan = gatePlan({ state: gate.state, inDesktop: desk, firstRun, canInvite: gate.can_invite, saved: readGateSaved(prior?.state.gate) });
    return { gate, plan };
  })(), waitMs, none);
}

/** 하다 만 자리를 서버에 남긴다 — 앱에서 같은 자리부터 잇는다. 실패해도 삼킨다(화면은 그대로 간다). */
function saveGate(step: GateStep, keepalive = false): Promise<unknown> {
  return api('/api/ui/me/welcome/progress', Object.assign(
    { method: 'POST', body: JSON.stringify(gateProgress(step, prior)) }, keepalive ? { keepalive: true } : {})).catch(() => { /* 비치명 */ });
}

interface Shell { /** 뒤 화면(셸)을 잠그거나 푼다. */ lock(on: boolean): void }

/**
 * 모달을 세운다. plan.mode 가 none 이면 아무것도 하지 않는다.
 *  onAppIntroDone — 앱에서 소개를 넘겼을 때(부르는 쪽이 처음 설정의 다음 장면으로 보낸다).
 */
export function startAppGate(o: {
  gate: AppGate; plan: GatePlan; shell: Shell; onAppIntroDone?: () => void; onUnlock?: () => void;
  /** 주소를 옮기는 법 — 기본은 이 탭을 그 주소로 보낸다. */
  go?: (url: string) => void;
}): { destroy(): void } | null {
  if (o.plan.mode === 'none') return null;
  const goTo = o.go ?? ((u: string): void => { location.href = u; });
  const web = o.plan.mode === 'web-lock';
  const back = el('div', { class: 'apg-back', 'data-in': web ? 'web' : 'app', role: 'dialog', 'aria-modal': 'true' }) as HTMLElement;
  const card = el('div', { class: 'apg-card' }) as HTMLElement;
  back.appendChild(card);
  document.body.appendChild(back);
  o.shell.lock(true);

  let step: GateStep = web ? (o.plan as { step: GateStep }).step : 'intro';
  let poll: ReturnType<typeof setInterval> | null = null;
  let gone = false;
  const doGet = desktopDownloader();   // 받기 주소를 지금 물어 둔다 — 누른 순간에 물으면 사용자 제스처가 풀려 막힌다

  //  Esc · 바깥 누르기로 닫히지 않는다 — «그 화면에서는 워크스페이스를 조작할 수 없다». Tab 은 모달 안에서 돈다.
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Tab') return;
    if (document.querySelector('.ov-back')) return;   // 이 위에 확인창이 떠 있다 — 초점은 그 창의 것이다
    const f = Array.from(back.querySelectorAll<HTMLElement>('button, [href], input, textarea, select, [tabindex]:not([tabindex="-1"])')).filter((x) => !x.hasAttribute('disabled') && x.offsetParent !== null);
    if (!f.length) { e.preventDefault(); return; }
    const first = f[0]!, last = f[f.length - 1]!;
    if (!back.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  document.addEventListener('keydown', onKey, true);

  const destroy = (): void => {
    if (gone) return; gone = true;
    if (poll) clearInterval(poll);
    document.removeEventListener('keydown', onKey, true);
    back.remove();
    o.shell.lock(false);
  };

  const steps = (): HTMLElement | null => {
    if (!web) return null;
    const names: Array<[GateStep, string]> = o.gate.can_invite
      ? [['invite', '동료 초대'], ['get', '앱 받기'], ['intro', '설치'], ['handoff', '앱에서 이어 하기']]
      : [['get', '앱 받기'], ['intro', '설치'], ['handoff', '앱에서 이어 하기']];
    const at = names.findIndex(([k]) => k === step);
    return el('ol', { class: 'apg-steps', 'aria-label': '진행' }, ...names.map(([, t], i) =>
      el('li', { class: i < at ? 'apg-done' : i === at ? 'apg-on' : '', ...(i === at ? { 'aria-current': 'step' } : {}) }, el('span', { class: 'apg-n', text: i < at ? '✓' : String(i + 1) }), el('span', { text: t }))));
  };
  const head = (title: string, body: string): HTMLElement[] => [
    el('h2', { class: 'apg-title', id: 'apg-title', text: title }) as HTMLElement,
    el('p', { class: 'apg-body', text: body }) as HTMLElement,
  ];
  const go = (next: GateStep): void => { step = next; void saveGate(step); paint(); };

  function paintInvite(): HTMLElement[] {
    const ws = o.gate.workspace;
    const box = el('textarea', { class: 'apg-emails', rows: '3', placeholder: 'name@company.com, name2@company.com', 'aria-label': '초대할 이메일 주소' }) as HTMLTextAreaElement;
    const note = el('p', { class: 'apg-note', 'aria-live': 'polite' }) as HTMLElement;
    const sent = el('ul', { class: 'apg-sent' }) as HTMLElement;
    const send = el('button', { class: 'btn btn-primary', type: 'button', text: AG_COPY.inviteGo }) as HTMLButtonElement;
    const skip = el('button', { class: 'btn btn-ghost', type: 'button', text: AG_COPY.inviteSkip }) as HTMLButtonElement;
    let sentAny = false; let confirmed = false;
    skip.onclick = () => go(nextGateStep('invite'));
    send.onclick = async () => {
      const p = parseInviteEmails(box.value, (state.me as { email?: string } | null)?.email);
      if (p.bad.length) { note.textContent = '이메일 형식이 아니에요: ' + p.bad.join(', '); return; }
      if (p.self && !p.ok.length) { note.textContent = '내 주소는 넣을 수 없어요.'; return; }
      if (!p.ok.length) { note.textContent = '이메일을 넣어 주세요.'; box.focus(); return; }
      if (!ws) { note.textContent = '워크스페이스 정보를 읽지 못했어요. 건너뛰고 나중에 초대해 주세요.'; return; }
      //  개인 → 팀은 되돌릴 수 없다 — 첫 초대 한 번만 확인한다(구성원 창 ws-people.ts 의 확인과 같은 글 · 원준 2026-09-09).
      if (!confirmed) {
        const kind = await api('/api/ui/me/workspaces/people?slug=' + encodeURIComponent(ws.id)).then((d: any) => d?.kind_effective).catch(() => null);
        if (kind === 'personal') {
          const ok = await confirmDialog({
            title: `'${ws.name}' 에 다른 사람을 초대하면 팀 워크스페이스가 됩니다`,
            lines: [
              `${p.ok.join(', ')} 님이 초대를 수락하면 이 워크스페이스는 팀 워크스페이스가 되고, 여기 있는 자료·프로젝트를 초대받은 사람이 볼 수 있습니다.`,
              '한 번 공유하면 그분이 본 것은 되돌릴 수 없어요.',
            ],
            confirmText: '초대 메일 보내기', cancelText: '그만두기', danger: true });
          if (!ok) return;
        }
        confirmed = true;
      }
      send.disabled = true; skip.disabled = true; note.textContent = '보내는 중…';
      const failed: string[] = [];
      for (const email of p.ok) {
        try {
          const r: any = await api('/api/ui/me/workspaces/invite', { method: 'POST', body: JSON.stringify({ slug: ws.id, email, role: 'member' }) });
          const mailed = r?.invite?.delivery === 'email';
          //  메일이 못 나갔으면 링크를 그대로 보여 준다 — «보냈어요» 라고 말하지 않는다(우리가 안 보냈다).
          sent.appendChild(el('li', {}, el('b', { text: email }), el('span', { text: mailed ? ' — 초대 메일을 보냈어요' : ' — 메일을 보내지 못했어요. 아래 링크를 직접 전해 주세요' }),
            !mailed && r?.invite?.url ? el('code', { class: 'apg-link', text: String(r.invite.url) }) : null));
          sentAny = true;
        } catch (e: any) { failed.push(`${email} — ${e?.message || e}`); }
      }
      send.disabled = false; skip.disabled = false;
      if (sentAny) { box.value = failed.length ? p.ok.filter((m) => failed.some((f) => f.startsWith(m + ' '))).join(', ') : ''; skip.textContent = AG_COPY.inviteNext; skip.className = 'btn btn-primary'; send.className = 'btn btn-ghost'; }
      note.textContent = failed.length ? '못 보냈어요: ' + failed.join(' · ') : '';
    };
    return [...head(AG_COPY.inviteTitle, AG_COPY.inviteBody), box, note, sent, el('div', { class: 'apg-acts' }, skip, send) as HTMLElement];
  }

  function paintGet(): HTMLElement[] {
    const os = desktopOs();
    const label = os === 'mac' ? '앱 받기 (Mac)' : os === 'win' ? '앱 받기 (Windows)' : '앱 받는 곳 열기';
    const get = el('button', { class: 'btn btn-primary apg-get', type: 'button', text: label }) as HTMLButtonElement;
    //  받기를 **눌러야** 다음으로 간다 — 건너뛰는 길을 두지 않는다(앱 없이 이어 할 수 있는 다음 장면이 없다).
    get.onclick = () => { doGet(); go(nextGateStep('get')); };
    const warn = os === 'mac' || os === 'win' ? null
      : el('p', { class: 'apg-warn', text: '이 기기에는 앱을 설치할 수 없어요. Mac 또는 Windows 컴퓨터에서 이 주소를 다시 열어 주세요.' });
    return [...head(AG_COPY.getTitle, AG_COPY.getBody), warn as HTMLElement, el('div', { class: 'apg-acts' }, get) as HTMLElement].filter(Boolean);
  }

  /** 환영 인사 + «이제 할 일». 브라우저에선 받는 동안의 설치 안내, 앱에선 이어서 정할 것. 둘 다 한 겹 — 목록일 뿐 카드가 아니다. */
  function paintIntro(): HTMLElement[] {
    const finish = async (): Promise<void> => {
      if (!web) { await saveGate('handoff'); destroy(); o.onAppIntroDone?.(); return; }
      step = 'handoff';
      await saveGate('handoff', true);   // 곧 이 화면을 떠난다 — 끝까지 가게 keepalive
      paint();
      if (o.gate.open_url) goTo(o.gate.open_url);
    };
    const list = el('ol', { class: 'apg-next' }, ...nextSteps(web ? 'web' : 'app', desktopOs(), o.gate.workspace?.name).map((x, i) =>
      el('li', {}, el('span', { class: 'apg-next-n', 'aria-hidden': 'true', text: String(i + 1) }),
        el('div', {}, el('b', { class: 'apg-next-t', text: x.t }), el('p', { class: 'apg-next-d', text: x.d }))))) as HTMLElement;
    const goBtn = el('button', { class: 'btn btn-primary', type: 'button', text: AG_COPY.introGo, onclick: () => { void finish(); } }) as HTMLButtonElement;
    const acts = web
      ? el('div', { class: 'apg-acts' }, el('button', { class: 'btn btn-ghost', type: 'button', text: AG_COPY.introAgain, onclick: () => doGet() }), goBtn)
      : el('div', { class: 'apg-acts' }, goBtn);
    return [...head(AG_COPY.introTitle, web ? AG_COPY.introWeb : AG_COPY.introApp), list, acts as HTMLElement];
  }

  function paintHandoff(): HTMLElement[] {
    const open = el('a', { class: 'btn btn-primary', href: o.gate.open_url || '#', text: AG_COPY.handOpen }) as HTMLAnchorElement;
    if (!o.gate.open_url) open.setAttribute('aria-disabled', 'true');
    const again = el('button', { class: 'btn btn-ghost', type: 'button', text: AG_COPY.handAgain, onclick: () => doGet() }) as HTMLButtonElement;
    return [...head(AG_COPY.handTitle, AG_COPY.handBody), el('div', { class: 'apg-acts' }, again, open) as HTMLElement, el('p', { class: 'apg-note', text: AG_COPY.handNote }) as HTMLElement];
  }

  function paint(): void {
    card.replaceChildren();
    card.dataset.step = step;
    const s = steps(); if (s) card.appendChild(s);
    const body = step === 'invite' ? paintInvite() : step === 'get' ? paintGet() : step === 'intro' ? paintIntro() : paintHandoff();
    for (const n of body) if (n) card.appendChild(n);
    back.setAttribute('aria-labelledby', 'apg-title');
    (card.querySelector('.btn-primary') as HTMLElement | null)?.focus({ preventScroll: true });
  }
  paint();

  //  앱으로 한 번 들어오면 계정 서버가 문을 닫는다 — 그걸 보고 스스로 풀린다(브라우저를 새로 고치지 않아도).
  if (web) {
    poll = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      void fetchAppGate().then((g) => { if (!gone && g.state === 'done') { destroy(); toast(AG_COPY.unlocked); o.onUnlock?.(); } });
    }, 8000);
  }
  return { destroy };
}
