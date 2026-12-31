// app-ui.ts — 앱 화면의 입구 규약과, 기본 앱의 화면을 불러오는 하나뿐인 파일(#6759).
//  앱은 apps/builtin/<앱>/ui/main.ts 에서 mount 를 내보낸다. 셸(v2/main.ts)과 옛 화면(main.ts)은 그 앱을 열 때 비로소 파일을 받아 액자 없이 붙인다.
//  커스텀 앱은 같은 mount 를 제 ui/index.html 이 부른다.
import type { LivelyApp } from '../apps/sdk/lively-app.js';
import './app-kit.js';   // 앱을 열 때 한 번 더 다녀오지 않게 셸과 함께 받아 둔다. 안의 것은 셸이 이미 쓰는 것들이다
import { state } from './lib/state.js';
import { productOn, rendererOwner } from './lib/product-routes.js';
import { TEAM_BOOT_CLASS } from './lib/team-boot-rules.js';
import { errorNote } from './lib/widgets.js';
import type { V2Data } from './v2/views.js';
import { FILMS, openWelcomeFilm, type FilmSpec } from './v2/welcome-film.js';

/** 셸이 기본 앱에 더 주는 것. */
export interface ShellHost {
  /** 앱이 선 창의 지금 주소(#/learn/docs/wiki). 앱 안에서 바뀌는 주소는 앱이 hashchange 로 듣는다 — 셸은 같은 앱 안의 이동을 다시 그리지 않는다. */
  route(): string;
  /** 옛 화면(?ui=classic)인가. 그때는 칸을 채우지 않고 문서 흐름대로 선다. */
  classic: boolean;
  /** 제품 안내 영상. */
  films: { list: readonly FilmSpec[]; open(film: FilmSpec): void };
  /** 창 머리줄에 다는 [앱 속성] 단추. 옛 화면에는 없다. */
  props?(id: string, title: string): HTMLElement;
  /** 셸이 들고 있는 세션 · 프로젝트와 오른쪽 칸. 옛 화면에는 없다. */
  desk?: {
    /** 지금 판. 보관한 것과 휴지통에 든 것까지 있다. */
    data(): V2Data;
    /** 새 판이 올 때마다 부른다. asked — 새 판이 아니라 셸이 이 앱을 같은 창에서 다시 연 것(목록을 새로 읽을 때다). 돌려준 함수를 부르면 멈춘다. */
    onData(f: (asked: boolean) => void): () => void;
    /** 세션이나 프로젝트를 바꾼 뒤 부른다. 셸이 서버를 다시 읽어 사이드바와 이 화면에 새 판을 준다. sessions — 프로젝트 목록은 오래됐을 때만 다시 읽는다. */
    refresh(only?: 'sessions'): Promise<void>;
    /** 앱이 주소를 hashchange 없이(history.replaceState) 바꿨을 때 부른다. 창의 주소와 셸의 모양(사이드바 열)을 맞춘다. */
    setRoute(route: string): void;
    /** 이 창 말고 다른 곳(레일 · 탭 · 맨윗줄)을 누르지 못하게 한다. 이 창이 앞에 있는 동안만이다. */
    lock(on: boolean): void;
    /** 이 창을 연 창으로 돌아간다. 그 창이 없으면 false. */
    back(): boolean;
    /** AI 와 사람이 함께 쓰는 브라우저 칸을 세울 수 있나(데스크톱 앱의 본 창). */
    helperBrowser: boolean;
    aside: HTMLElement;
  };
}
/** 셸이 앱을 열 때 건네는 것. 나머지는 이 파일이 채운다. */
export type ShellGives = Pick<ShellHost, 'route' | 'classic' | 'props'> & { desk?: Omit<NonNullable<ShellHost['desk']>, 'onData'> };
/** 앱 화면이 받는 손잡이 — 커스텀 앱의 window.lively 가운데 기본 앱에도 이은 것과, 기본 앱에만 있는 shell. */
export type UiLively = Pick<LivelyApp, 'app'> & { shell?: ShellHost };

/** root 에 화면을 그리고, 앱이 걸어 둔 것(듣개 · 타이머)을 치우는 함수를 돌려준다. root 는 앱만 쓰는 자리라 통째로 갈아 그려도 된다. */
export type MountApp = (root: HTMLElement, lively: UiLively) => () => void;
/** 첫 화면을 다 그려야 다음 동작(예: 사용 가이드)을 진행할 수 있는 앱. */
export type AsyncMountApp = (root: HTMLElement, lively: UiLively) => Promise<() => void>;
/** 앱이 사이드바 칸에 내는 것. 틀(맨 위 줄 · 이름 · 발치)과, 줄이 많을 때 칸 높이에 맞춰 나누는 일은 셸이 한다. */
export interface AppSide {
  /** 이름 옆의 수. 아직 모르면 null. */
  count: number | null;
  /** 이름 줄 오른쪽의 단추. */
  acts: Array<HTMLElement | null>;
  /** 이름과 목록 사이에 늘 서는 줄. */
  top: HTMLElement[];
  /** 목록의 이름(화면 읽기). */
  label: string;
  /** 줄을 나눌 묶음의 차례 · 묶음마다 줄 수 · 고른 줄이 묶음의 몇 번째인가(1부터, 접힌 자리에 있어도 보인다). 나눌 것이 없으면 비운다. */
  order: string[]; sizes: Record<string, number>; forced: Record<string, number>;
  /** 묶음마다 보여 줄 줄 수를 받아 목록을 그린다. 높이를 재느라 여러 번 부른다. */
  build(rows: Record<string, number>): HTMLElement[];
  /** 발치에 「앱 찾기」 줄을 세운다. 값은 그 줄의 설명. 레일을 숨겨 같은 단추가 발치에 이미 있으면 셸이 세우지 않는다. */
  findApps?: string;
}
export interface AppUi {
  mount: MountApp | AsyncMountApp;
  /** 그 주소를 연 창의 이름. 주소마다 이름이 다른 앱만 낸다. */
  titleOf?(route: string): string;
  /** 제 사이드바가 있는 앱(lib/side-owner.ts)만 낸다. 셸이 사이드바를 그릴 때마다 부른다 — 화면(mount)이 서기 전에도 부른다. redraw — 줄이 바뀌었으니 다시 그리라고 셸에 알린다. */
  side?(redraw: () => void, data: V2Data): AppSide;
  /** 화면을 열지 않아도 도는 일. 셸의 본 창에서 한 번 부른다. */
  start?(): void;
  /** 셸이 이 앱에 묻는 것(askAppUi). */
  functions?: Partial<UiFunctions>;
}

/** 셸이 앱에 묻는 것 — 이름 · 값 · 답의 꼴. 답은 앱이 functions 로 낸다. */
export interface UiFunctions {
  /** 이 컴퓨터의 암호 관리 열쇠 번호와 이름. 데스크톱 앱이 아니면 null. saves — 로그인 저장 창이 있는 판인가. */
  vaultComputer(): Promise<{ ok: boolean; key_id?: string; label?: string; error?: string; saves: boolean } | null>;
  /** AI 가 부탁한 로그인 저장 창을 띄운다. id — 그 사이트를 연 탭 · connected — 이 컴퓨터가 [연결된 컴퓨터]에 있나. 값은 돌아오지 않는다. */
  saveLogin(a: { id: number; member: string; title: string; message: string; connected: boolean }): Promise<{ outcome: string; reason?: string | null; meta?: unknown; sig?: string; label?: string | null }>;
  /** 증류를 손으로 돌리기 직전의 확인(#5235). 실행 요청에 얹을 값을 주고, 사람이 멈췄으면 null. 무엇이 나갈지 읽지 못하면 던진다. */
  confirmDistillRun(jobId: string): Promise<{ lanes_only?: true } | null>;
  /** 처음 설정의 세 걸음(SETUP_STEPS)이 지금 어디까지 왔나. 못 읽었으면 null. */
  setupSteps(): Promise<Array<'done' | 'cur' | ''> | null>;
  /** 처음 설정을 마친 것으로 남긴다. 남기지 못하면 던진다. */
  finishSetup(): Promise<void>;
}
/** 그 물음에 답하는 앱. */
const ANSWERS: Record<keyof UiFunctions, string> = { vaultComputer: 'passwords', saveLogin: 'passwords', confirmDistillRun: 'distill', setupSteps: 'connect', finishSetup: 'connect' };

/** 빌드된 화면 파일의 키. 제품의 설치 목록은 /me에서 별도로 받는다. */
const SCREENS = ['company-brain', 'projects', 'agent-record', 'dashboard', 'connect', 'learn', 'builder',
  'passwords', 'distill', 'agile', 'archive', 'trash', 'sources', 'taxonomy', 'automation', 'previews'];
const enabled = (id: string): boolean => SCREENS.includes(id) && productOn(state.me, id);
/** 지은 앱 파일의 주소. 이 파일과 같은 ?v= 를 단다. 경로를 import 안에 글자로 적지 않는다 — 셸 코드만 묶어 돌리는 시험에는 지은 앱이 없어 묶기가 멈춘다. */
const builtFile = (id: string, name: string): string => new URL(`./apps/${id}/ui/${name}${new URL(import.meta.url).search}`, import.meta.url).href;

/** 앱 스타일. 어두운 화면 덮어쓰기(90-dark.css)보다 앞에 놓는다. */
function loadStyle(id: string): Promise<void> {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = builtFile(id, 'main.css');
  return new Promise((ok, fail) => {
    link.onload = () => ok();
    link.onerror = () => { link.remove(); fail(new Error('화면 파일을 받지 못했습니다')); };
    const dark = document.querySelector('link[href*="90-dark.css"]');
    if (dark) dark.before(link); else document.head.append(link);
  });
}

const ready = new Map<string, AppUi>();
const asked = new Set<string>();   // 받기 전에 창 이름을 물어본 앱
const watchers: Array<() => void> = [];
let mainWindow = false;   // 셸의 본 창인가(warmAppScreens 를 부른 창)
const begin = (ui: AppUi): void => { try { ui.start?.(); } catch (e) { console.error(e); } };
/** 앱마다 한 번만 받는다. 받지 못하면 다음에 부를 때 다시 받는다. */
function once<T>(get: (id: string) => Promise<T>): (id: string) => Promise<T> {
  const coming = new Map<string, Promise<T>>();
  return (id) => {
    let p = coming.get(id);
    if (!p) { p = get(id); coming.set(id, p); p.catch(() => coming.delete(id)); }
    return p;
  };
}
const loadCode = once(async (id) => {
  const ui = await import(builtFile(id, 'main.js')) as AppUi;
  ready.set(id, ui);
  if (mainWindow && enabled(id)) begin(ui);
  if (asked.delete(id)) for (const f of watchers) f();
  return ui;
});
const loadStyleOnce = once(loadStyle);
/** 화면을 그리는 데 필요한 것. 화면 없이 도는 일(start · functions)은 코드만 있으면 된다. */
const load = async (id: string): Promise<AppUi> => { const [ui] = await Promise.all([loadCode(id), loadStyleOnce(id)]); drawable.add(id); return ui; };
const drawable = new Set<string>();   // 코드와 스타일을 다 받은 앱

const sideWaits = new Map<string, () => void>();
const sideFailed = new Set<string>();
/** 앱의 사이드바. 앱을 아직 받지 않았으면 받기 시작하고 null 을, 받지 못했으면 'failed' 를 준다. 받거나 처음 실패하면 redraw 를 부른다. */
export function appScreenSide(id: string, redraw: () => void, data: V2Data): AppSide | 'failed' | null {
  if (!enabled(id)) return null;
  if (drawable.has(id)) return ready.get(id)?.side?.(redraw, data) ?? null;
  const again = (): void => sideWaits.get(id)?.();
  if (!sideWaits.has(id)) {
    load(id).then(again, () => { if (!sideFailed.has(id)) { sideFailed.add(id); again(); } }).finally(() => sideWaits.delete(id));
  }
  sideWaits.set(id, redraw);
  return sideFailed.has(id) ? 'failed' : null;
}

/** 그 주소의 창 이름. 앱을 아직 받지 않았으면 받기 시작하고 null 을 준다 — 받으면 onAppScreenReady 로 알린다. */
export function appScreenTitle(id: string, route: string): string | null {
  if (!enabled(id)) return null;
  const ui = ready.get(id);
  if (ui) return ui.titleOf?.(route) ?? null;
  asked.add(id);
  loadCode(id).catch(() => { /* 화면을 열 때 말한다 */ });
  return null;
}
export function onAppScreenReady(f: () => void): void { watchers.push(f); }

/** 앱에 묻는다. 아직 받지 않은 앱이면 받아서 묻고, 받지 못하면 던진다. */
export async function askAppUi<K extends keyof UiFunctions>(name: K, ...a: Parameters<UiFunctions[K]>): Promise<Awaited<ReturnType<UiFunctions[K]>>> {
  if (!enabled(ANSWERS[name])) throw new Error('이 워크스페이스에서 사용할 수 없는 기능입니다.');
  const answer = (await loadCode(ANSWERS[name])).functions?.[name] as ((...x: Parameters<UiFunctions[K]>) => ReturnType<UiFunctions[K]>) | undefined;
  if (!answer) throw new Error(`앱이 ${name} 에 답하지 않습니다`);
  return await answer(...a);
}

/** 셸의 본 창이 뜬 뒤에 부른다. 앱 화면을 한가할 때 하나씩 미리 받고(처음 여는 사람이 파일을 기다리지 않게), 화면 없이 도는 일을 시작한다. */
export async function warmAppScreens(): Promise<void> {
  if (!mainWindow) { mainWindow = true; for (const [id, ui] of ready) if (enabled(id)) begin(ui); }
  for (const id of SCREENS) {
    if (!enabled(id)) continue;
    await new Promise<void>((ok) => { if (typeof requestIdleCallback === 'function') requestIdleCallback(() => ok(), { timeout: 3000 }); else setTimeout(ok, 1000); });   // 사파리엔 앞의 것이 없다
    await warm(id);
  }
}

/** 받지 못하면 이 창에 돌아올 때 다시 받는다 — 화면 없이 도는 일이 끝까지 시작되지 않은 채로 남지 않게. */
const warm = (id: string): Promise<unknown> => !enabled(id) ? Promise.resolve() :
  load(id).catch(() => { window.addEventListener('focus', () => { void warm(id); }, { once: true }); });

const standing = new WeakMap<HTMLElement, { id: string; box: HTMLElement; off: () => void; onData: Set<(asked: boolean) => void> }>();
/** root 에 선 앱을 치운다. next 가 그 앱이면 둔다. */
export function leaveAppScreen(root: HTMLElement, next?: string): void {
  const at = standing.get(root);
  if (!at || at.id === next) return;
  standing.delete(root);
  at.off();
}

/** 그 앱이 root 에 지금 서 있나. 다른 화면이 그 칸을 썼으면 앱의 자리(box)가 빠져 있다. */
export const appScreenUp = (root: HTMLElement, id: string): boolean => { const at = standing.get(root); return at?.id === id && at.box === root.firstChild; };

/** 세션 · 프로젝트의 새 판이 왔다고 root 에 선 앱에 알린다. */
export function tellAppScreen(root: HTMLElement, asked = false): void { for (const f of standing.get(root)?.onData ?? []) f(asked); }

/** root 에 앱을 연다. mine — 받는 사이 그 칸이 다른 화면의 것이 되지 않았나. 이미 그 앱이 서 있으면 다시 세우지 않고 다시 열었다고 알린다. */
export async function openAppScreen(root: HTMLElement, id: string, shell: ShellGives, mine: () => boolean): Promise<void> {
  if (!enabled(id)) {
    if (mine()) {
      leaveAppScreen(root);
      root.replaceChildren(errorNote(new Error('이 워크스페이스에서 사용할 수 없는 기능입니다.'), '화면을 열 수 없습니다.'));
    }
    return;
  }
  if (appScreenUp(root, id)) { tellAppScreen(root, true); return; }
  leaveAppScreen(root);
  root.replaceChildren();
  try {
    const ui = await load(id);
    if (!mine() || appScreenUp(root, id)) return;   // 받는 사이 같은 앱을 또 열었으면 먼저 온 쪽이 이미 그렸다
    if (!enabled(id)) throw new Error('이 워크스페이스에서 사용할 수 없는 기능입니다.');
    const box = document.createElement('div');
    box.style.display = 'contents';   // 모양은 앱이 칸에 바로 선 것과 같다. 앱이 제 화면을 통째로 갈아 그려도 자리는 남는다
    root.replaceChildren(box);
    const onData = new Set<(asked: boolean) => void>();
    const desk = shell.desk && { ...shell.desk, onData: (f: (asked: boolean) => void) => { onData.add(f); return () => { onData.delete(f); }; } };
    const app = Array.isArray(state.me?.product_apps) ? rendererOwner(id, shell.route()) : id;
    const mounted = ui.mount(box, { app, shell: { ...shell, desk, films: { list: FILMS, open: openWelcomeFilm } } });
    const off = typeof mounted === 'function' ? mounted : await mounted;
    if (!mine() || root.firstChild !== box) { off(); return; }
    standing.set(root, { id, box, off, onData });
  } catch (e) { if (mine()) { root.replaceChildren(errorNote(e, '화면을 불러오지 못했습니다. 새로고침해 주세요')); document.body.classList.remove(TEAM_BOOT_CLASS); } }
}
