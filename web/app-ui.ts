// app-ui.ts — 앱 화면의 입구 규약과, 기본 앱의 화면을 불러오는 하나뿐인 파일(#6759).
//  앱은 apps/builtin/<앱>/ui/main.ts 에서 mount 를 내보낸다. 셸(v2/main.ts)과 옛 화면(main.ts)은 그 앱을 열 때 비로소 파일을 받아 액자 없이 붙인다.
//  커스텀 앱은 같은 mount 를 제 ui/index.html 이 부른다.
import type { LivelyApp } from '../apps/sdk/lively-app.js';
import './app-kit.js';   // 앱을 열 때 한 번 더 다녀오지 않게 셸과 함께 받아 둔다. 안의 부품은 셸이 이미 쓰는 것들이다
import { errorNote } from './lib/widgets.js';
import { FILMS, openWelcomeFilm, type FilmSpec } from './v2/welcome-film.js';

/** 셸이 기본 앱에 더 주는 것. */
export interface ShellHost {
  /** 앱이 선 창의 지금 주소(#/learn/docs/wiki). 앱 안에서 바뀌는 주소는 앱이 hashchange 로 듣는다 — 셸은 같은 앱 안의 이동을 다시 그리지 않는다. */
  route(): string;
  /** 옛 화면(?ui=classic)인가. 그때는 칸을 채우지 않고 문서 흐름대로 선다. */
  classic: boolean;
  /** 제품 안내 영상. */
  films: { list: readonly FilmSpec[]; open(film: FilmSpec): void };
}
/** 앱 화면이 받는 손잡이 — 커스텀 앱의 window.lively 가운데 기본 앱에도 이은 것과, 기본 앱에만 있는 shell. */
export type UiLively = Pick<LivelyApp, 'app'> & { shell?: ShellHost };

/** root 에 화면을 그리고, 앱이 걸어 둔 것(듣개 · 타이머)을 치우는 함수를 돌려준다. */
export type MountApp = (root: HTMLElement, lively: UiLively) => () => void;
export interface AppUi {
  mount: MountApp;
  /** 그 주소를 연 창의 이름. */
  titleOf(route: string): string;
}

/** 화면이 있는 기본 앱. */
const SCREENS = ['learn'];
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
const coming = new Map<string, Promise<AppUi>>();
const asked = new Set<string>();   // 받기 전에 창 이름을 물어본 앱
const watchers: Array<() => void> = [];
function load(id: string): Promise<AppUi> {
  let p = coming.get(id);
  if (!p) {
    p = Promise.all([import(builtFile(id, 'main.js')) as Promise<AppUi>, loadStyle(id)]).then(([ui]) => { ready.set(id, ui); if (asked.delete(id)) for (const f of watchers) f(); return ui; });
    coming.set(id, p);
    p.catch(() => coming.delete(id));   // 다음에 열 때 다시 받는다
  }
  return p;
}

/** 그 주소의 창 이름. 앱을 아직 받지 않았으면 받기 시작하고 null 을 준다 — 받으면 onAppScreenReady 로 알린다. */
export function appScreenTitle(id: string, route: string): string | null {
  const ui = ready.get(id);
  if (ui) return ui.titleOf(route);
  asked.add(id);
  load(id).catch(() => { /* 화면을 열 때 말한다 */ });
  return null;
}
export function onAppScreenReady(f: () => void): void { watchers.push(f); }

/** 앱 화면을 한가할 때 하나씩 미리 받는다 — 처음 여는 사람이 파일을 기다리지 않게. 셸이 뜬 뒤에 부른다. */
export async function warmAppScreens(): Promise<void> {
  for (const id of SCREENS) {
    await new Promise<void>((ok) => { if (typeof requestIdleCallback === 'function') requestIdleCallback(() => ok(), { timeout: 3000 }); else setTimeout(ok, 1000); });   // 사파리엔 앞의 것이 없다
    await load(id).catch(() => { /* 화면을 열 때 다시 받고, 거기서 말한다 */ });
  }
}

const standing = new WeakMap<HTMLElement, { id: string; first: ChildNode | null; off: () => void }>();
/** root 에 선 앱을 치운다. next 가 그 앱이면 둔다. */
export function leaveAppScreen(root: HTMLElement, next?: string): void {
  const at = standing.get(root);
  if (!at || at.id === next) return;
  standing.delete(root);
  at.off();
}

/** 그 앱이 root 에 지금 서 있나. 다른 화면이 그 칸을 썼으면 첫 요소가 달라진다. */
const isUp = (root: HTMLElement, id: string): boolean => { const at = standing.get(root); return at?.id === id && !!at.first && at.first === root.firstChild; };

/** root 에 앱을 연다. mine — 받는 사이 그 칸이 다른 화면의 것이 되지 않았나. 이미 그 앱이 서 있으면 둔다. */
export async function openAppScreen(root: HTMLElement, id: string, shell: Pick<ShellHost, 'route' | 'classic'>, mine: () => boolean): Promise<void> {
  if (isUp(root, id)) return;
  leaveAppScreen(root);
  root.replaceChildren();
  try {
    const ui = await load(id);
    if (!mine() || isUp(root, id)) return;   // 받는 사이 같은 앱을 또 열었으면 먼저 온 쪽이 이미 그렸다
    const off = ui.mount(root, { app: id, shell: { ...shell, films: { list: FILMS, open: openWelcomeFilm } } });
    standing.set(root, { id, first: root.firstChild, off });
  } catch (e) { if (mine()) root.replaceChildren(errorNote(e, '화면을 불러오지 못했습니다. 새로고침해 주세요')); }
}
