// run-store.ts — 가져오기의 «맡긴 차례» 를 이 기기에 적어 두는 꼴과, 되살릴 때의 검사(#6518). DOM · 저장소를 모른다(표로 시험한다).
//
//  신고(2026-12-17 윤상민): «가져오기에서 연결하다가 아직 연결 시작 안 한 앱이 남았는데 앱 새로고침 및 업데이트됐다고 재시작하기 떠서
//   재시작되니까 가져오기에 연결 화면도 닫히고 눌러서 연결 화면으로 가는 버튼도 사라져 있음».
//  원인: 차례(app.ts 의 RUN — 남은 앱 · 끝난 앱 · 맡겨 둔 도우미 · 창이 열려 있었나)는 **페이지 메모리에만** 있었다.
//   화면을 다시 세우는 데(탭을 오감 · 다른 화면에 갔다 옴)는 남지만, 페이지가 새로 실리면(업데이트 재시작 · 새로고침 · 낡은 화면 자가복구 gen-watch)
//   통째로 사라졌다. 그래서 연결 창도, 접힌 띠([열기] — 창으로 가는 단추)도, 남은 앱을 이어서 맡기는 일도 함께 없어졌다.
//  고침: 차례를 이 기기 · 이 워크스페이스의 저장소(deviceStore)에 적어 두고, 페이지가 새로 실린 뒤 가져오기가 처음 설 때 **한 번** 되살린다.
//   되살린 뒤의 일은 종전 길이 그대로 맡는다 — 도우미가 살아 있으면 그 세션으로 잇고, 닫혔으면 «도우미가 쉬고 있어요» 와 [이어서 하기],
//   지금 칸이 끝나면 남은 앱을 하나씩 맡긴다(app.ts 의 마운트 머리 · lookStopped · advance).
//  ★ 적지 않는 것:
//   · 허용 화면 주소(DirectNow.url — 일회용 state 가 든다). 주소 없이 되살린 «바로 연결» 칸은 directStale 이 그 칸을 새로 시작한다.
//   · 로그인만 하러 온 흐름(RUN.flow · loginQueue) — 주소(#/connect/_ai?login=…)가 새로 실릴 때 다시 세운다(종전 FL9).
//   · 지금 하는 중의 표시(다시 맡기는 중 RUN.resuming · 그 실패 까닭 restErr) — 페이지와 함께 끝난 일이다.
import type { AppAiProvider, HelperNote, PlanItem } from './hub-model.js';

/** 적어 둔 꼴의 판 — 꼴이 바뀌면 올린다(옛 판의 값은 되살리지 않는다). */
export const HUB_RUN_V = 1;
/** 이보다 오래된 차례는 되살리지 않는다 — 적은 때(가져오기가 마지막으로 그 차례를 그린 때)부터 하루. */
export const HUB_RUN_KEEP_MS = 24 * 60 * 60_000;
/** 같은 값이어도 이만큼 지나면 다시 적는다 — 적은 때(at)를 새로 해 둬야 오래 띄워 둔 가져오기의 차례가 KEEP 에 걸리지 않는다. */
export const HUB_RUN_TOUCH_MS = 60_000;
/** 되살린 뒤 창의 모양 — open(크게) · mini(맨 위 한 줄) · null(창 없음). 페이지가 내려갈 때의 모양 그대로다. */
export type HubRunView = 'open' | 'mini' | null;

/**
 * RUN(app.ts)의 칸 가운데 적어 두는 것 — packHubRun 이 쓰는 칸이다(승인 확인 approvalCheck 는 차례 칸의 열쇠 check 로 적는다).
 *  ★ RUN 에 칸을 더하면 이 목록이나 HUB_RUN_NOT_KEPT 에 넣는다 — «페이지가 새로 실려도 남아야 하나» 를 정하는 자리다(hub-run-store.test S12 가 지킨다).
 *   남아야 하면 여기 · HubRunLive · packHubRun · unpackHubRun 에 함께 더한다.
 */
export const HUB_RUN_KEPT: readonly string[] = [
  'sessionId', 'plan', 'done', 'skipped', 'sent', 'sentAt', 'note', 'turned', 'halfAt', 'direct', 'closed', 'talk', 'say', 'what', 'own', 'said', 'seen', 'from', 'shut',
  'later', 'loginRun', 'manualSeat', 'relogged', 'approvalCheck', 'previousError', 'codeWait', 'codePicked', 'codeLater', 'codeOpened',
  'handed', 'told', 'noteOf',
];
/** RUN 의 칸 가운데 적지 않는 것과 그 까닭. */
export const HUB_RUN_NOT_KEPT: Readonly<Record<string, string>> = {
  flow: '로그인만 하러 온 흐름 — 주소(#/connect/_ai?login=…)가 새로 실릴 때 다시 세운다',
  loginQueue: '줄 선 로그인 흐름 — flow 와 같은 까닭',
  resuming: '다시 맡기는 중 — 페이지와 함께 끝난 일이다',
  restErr: '다시 맡기지 못한 까닭 — 페이지와 함께 끝난 일이다',
  //  (#6509 PR #2221 — 2026-12-17 이 커밋 때 main 에 아직 없다) [못 해요] 의 기다림 · 건너뛴 까닭. 그 PR 이 들어온 뒤 남길지 다시 정한다
  //   (안 남기면 다시 뜬 앱에서 건너뛴 줄의 까닭이 빠지고, 기다리던 [못 해요] 는 사람이 [건너뛰기] 를 누른다).
  declined: '(#6509) [못 해요] 를 받고 그 앱이 끝나기를 기다리는 표시 — 들어온 뒤 다시 정한다',
  why: '(#6509) 건너뛴 칸의 까닭 — 들어온 뒤 다시 정한다',
  //  (#6531) 고른 계정의 칸은 차례(plan)에 그대로 적힌다. 이 표시는 고른 직후 도우미가 뜨는 몇 초만 창을 지킨다 — 되살리면 세션 없는 지금 칸은
  //   첫 말로 다시 맡겨지고(아래 unpackHubRun 이 sent 를 되돌린다) 첫 말이 창을 스스로 세운다.
  asked: '(#6531) 계정을 고른 직후 도우미가 뜨는 동안 창을 지키는 표시 — 되살리면 지금 칸이 첫 말로 다시 맡겨져 창이 스스로 선다',
};
/** 화면이 든 차례 — app.ts 의 RUN 가운데 적어 두는 칸만(구조가 같으면 RUN 을 그대로 넘긴다). */
export interface HubRunLive {
  sessionId: string | null; plan: PlanItem[]; done: Set<string>; skipped: Set<string>; sent: string | null; sentAt: number; note: string;
  turned: Set<string>; halfAt: Map<string, number>;
  direct: { key: string; url: string; back: boolean; err: string; backAt: number; at: number; external?: boolean; swaps?: number } | null;
  closed: string | null; talk: boolean; say: string | null; what: string; own: boolean; said: HelperNote | null; seen: string | null; from: string | null;
  shut: { sid: string; hand: boolean } | null; later: Set<string>; loginRun: string; manualSeat: string | null; relogged: Set<string>;
  approvalCheck: { item: PlanItem; failed: boolean } | null; previousError?: string;
  /** (#6498) 코드 저장소 칸 — 저장소 고르기를 기다린다 · 골랐다 · 나중에 · 고르는 창을 한 번 열었다. */
  codeWait: Set<string>; codePicked: Set<string>; codeLater: Set<string>; codeOpened: Set<string>;
  /** (#6505) 도우미에게 말을 맡긴 칸 · 건너뛰었다고 이미 알린 칸 · 칸이 넘어갈 때의 한 줄(note)이 말하는 칸과 그때의 다음 칸. */
  handed: Set<string>; told: Set<string>; noteOf: { key: string; next: PlanItem | null } | null;
}
/** 적는 꼴(JSON) — 모음은 배열로, 허용 화면은 주소를 빼고, 승인 확인은 칸의 열쇠로. */
interface HubRunJson {
  sessionId: string | null; plan: PlanItem[]; done: string[]; skipped: string[]; sent: string | null; sentAt: number; note: string;
  turned: string[]; halfAt: Array<[string, number]>;
  direct: { key: string; back: boolean; err: string; backAt: number; external?: boolean; swaps?: number } | null;
  closed: string | null; talk: boolean; say: string | null; what: string; own: boolean; said: HelperNote | null; seen: string | null; from: string | null;
  shut: { sid: string; hand: boolean } | null; later: string[]; loginRun: string; manualSeat: string | null; relogged: string[];
  check: { key: string; failed: boolean } | null; previousError: string | null;
  codeWait: string[]; codePicked: string[]; codeLater: string[]; codeOpened: string[];
  handed: string[]; told: string[]; noteOf: { key: string; next: string | null } | null;
}
export interface HubRunSaved { v: number; at: number; who: string; view: HubRunView; run: HubRunJson }

/** 적어 둘 것이 없나 — 차례도 · 말만 맡긴 창도 · 맡겨 둔 세션도 없다(이때는 저장소를 비운다). */
export function hubRunEmpty(r: Pick<HubRunLive, 'plan' | 'sessionId' | 'talk'>): boolean {
  return r.plan.length === 0 && !r.sessionId && !r.talk;
}

/** (순수) 화면이 든 차례 → 적는 꼴. 적어 둘 것이 없으면 null. */
export function packHubRun(r: HubRunLive, o: { who: string; view: HubRunView; now: number }): HubRunSaved | null {
  if (hubRunEmpty(r)) return null;
  const d = r.direct;
  return {
    v: HUB_RUN_V, at: o.now, who: o.who, view: o.view,
    run: {
      sessionId: r.sessionId, plan: r.plan.map((i) => ({ ...i })), done: [...r.done], skipped: [...r.skipped], sent: r.sent, sentAt: r.sentAt, note: r.note,
      turned: [...r.turned], halfAt: [...r.halfAt.entries()],
      //  허용 화면 주소는 적지 않는다(일회용 state) — 받은 때(at)도 함께 버린다(주소 없는 자리는 되살릴 때 그 칸을 새로 시작한다).
      direct: d ? { key: d.key, back: d.back, err: d.err, backAt: d.backAt, ...(d.external ? { external: true } : {}), ...(d.swaps ? { swaps: d.swaps } : {}) } : null,
      closed: r.closed, talk: r.talk, say: r.say, what: r.what, own: r.own, said: r.said ? { ...r.said } : null, seen: r.seen, from: r.from,
      shut: r.shut ? { sid: r.shut.sid, hand: r.shut.hand } : null, later: [...r.later], loginRun: r.loginRun, manualSeat: r.manualSeat, relogged: [...r.relogged],
      check: r.approvalCheck ? { key: r.approvalCheck.item.key, failed: r.approvalCheck.failed } : null,
      previousError: r.previousError ?? null,
      codeWait: [...r.codeWait], codePicked: [...r.codePicked], codeLater: [...r.codeLater], codeOpened: [...r.codeOpened],
      //  한 줄의 다음 칸은 열쇠로 적는다(칸을 두 벌 적지 않는다) — 되살릴 때 차례의 그 칸으로 다시 잇는다.
      handed: [...r.handed], told: [...r.told], noteOf: r.noteOf ? { key: r.noteOf.key, next: r.noteOf.next ? r.noteOf.next.key : null } : null,
    },
  };
}

/* ── 되살릴 때의 검사 — 이 기기의 저장소라도 옛 판 · 다른 판의 화면 · 손댄 값일 수 있다. 꼴이 하나라도 틀리면 통째로 버린다(반쪽 차례를 세우지 않는다). ── */
const STEP_KINDS: ReadonlySet<string> = new Set(['login', 'seat', 'app', 'db', 'git', 'agent']);   // agent — (#6584) 팀 랜딩 온보딩의 «슬랙 AI 팀원» 칸
const PROVIDERS: ReadonlySet<string> = new Set<AppAiProvider>(['claude', 'chatgpt']);
const PLAN_MAX = 64;
/** 없앤 칸 — «AI 계정에 슬랙 연결»(2026-12-24 원준 «앱 설치만 하면 되게»). 그 칸이 있던 판에서 적은 차례는 그 칸만 빼고 되살린다. */
const GONE_STEP = 'ailink:slack';
const KEY_MAX = 200;
const TEXT_MAX = 8000;
type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => !!x && typeof x === 'object' && !Array.isArray(x);
const isStr = (x: unknown, max = KEY_MAX): x is string => typeof x === 'string' && x.length <= max;
const isKey = (x: unknown): x is string => isStr(x) && x.length > 0;
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const strOrNull = (x: unknown, max = KEY_MAX): x is string | null => x === null || isStr(x, max);
const keyOrNull = (x: unknown): x is string | null => x === null || isKey(x);
const optBool = (x: unknown): boolean => x === undefined || typeof x === 'boolean';
/** 열쇠 목록 — 배열이고 열쇠 꼴이 아닌 것이 없을 때만. */
const keyList = (x: unknown): string[] | null => (Array.isArray(x) && x.length <= PLAN_MAX * 4 && x.every(isKey) ? x as string[] : null);

function planItemOf(x: unknown): PlanItem | null {
  if (!isObj(x) || !isKey(x.key) || !isStr(x.kind) || !STEP_KINDS.has(x.kind) || !isStr(x.label, TEXT_MAX) || !isStr(x.icon)) return null;
  if ((x.from !== undefined && !isStr(x.from)) || (x.way !== undefined && x.way !== 'direct') || (x.ai !== undefined && !isStr(x.ai))) return null;
  if (!optBool(x.pc) || !optBool(x.again) || !optBool(x.checkOnly) || !optBool(x.connectionOnly) || !optBool(x.askVia) || !optBool(x.ownRoute) || !optBool(x.slackFirst)) return null;
  if (x.via !== undefined && !(isObj(x.via) && isStr(x.via.provider) && PROVIDERS.has(x.via.provider) && isKey(x.via.tileKey))) return null;
  return x as unknown as PlanItem;
}
function saidOf(x: unknown): HelperNote | null | undefined {
  if (x === null) return null;
  if (!isObj(x) || !isStr(x.text, TEXT_MAX) || !isStr(x.at) || typeof x.waiting !== 'boolean') return undefined;
  if (!optBool(x.subscriptionError) || (x.retryWith !== undefined && x.retryWith !== 'codex')) return undefined;
  return x as unknown as HelperNote;
}

/** 되살린 차례 — RUN 에 그대로 얹는 칸들(허용 화면은 주소 없이 · 승인 확인은 차례의 그 칸 객체로 다시 잇는다). */
export type HubRunRestored = Omit<HubRunLive, 'previousError'> & { previousError: string | undefined };

/**
 * (순수) 저장소의 글 → 되살릴 차례. 되살리지 않으면 null:
 *  비었다 · JSON 이 아니다 · 판이 다르다 · 다른 사람(who — 주소의 호스트 + 사람)의 것 · 적은 지 HUB_RUN_KEEP_MS 를 넘었다(시계가 거꾸로 간 것도 같은 폭) ·
 *  꼴이 하나라도 틀리다 · 차례도 창도 세션도 없다.
 *  ★ 첫 말이 세션에 닿았는지 모르는 칸 — 맡긴 세션이 없는데(sessionId null) 지금 칸이 세션에 맡기는 칸이고 그 칸에 이미 말을 넣었다고 적혀 있으면
 *   (첫 맡기기 도중에 페이지가 내려갔다) 그 말은 «아직 안 넣음» 으로 되돌린다. 그대로 두면 다음 칸으로 넘어갈 수도 · 그 칸을 다시 맡길 수도 없어
 *   창도 띠도 서지 않는 막다른 차례가 된다(advance 는 «이미 넣은 칸» 을 다시 보내지 않는다).
 */
export function unpackHubRun(raw: string | null | undefined, o: { who: string; now: number }): { view: HubRunView; run: HubRunRestored } | null {
  if (!raw) return null;
  let s: unknown;
  try { s = JSON.parse(raw); } catch (_) { return null; }
  if (!isObj(s) || s.v !== HUB_RUN_V || s.who !== o.who || !isNum(s.at) || Math.abs(o.now - s.at) >= HUB_RUN_KEEP_MS) return null;
  const view = s.view;
  if (view !== 'open' && view !== 'mini' && view !== null) return null;
  const r = s.run;
  if (!isObj(r) || !Array.isArray(r.plan) || r.plan.length > PLAN_MAX) return null;
  const plan: PlanItem[] = [];
  const rawPlan = r.plan.filter((x) => !(isObj(x) && x.key === GONE_STEP));
  for (const x of rawPlan) { const it = planItemOf(x); if (!it || plan.some((p) => p.key === it.key)) return null; plan.push(it); }
  const done = keyList(r.done), skipped = keyList(r.skipped), turned = keyList(r.turned), later = keyList(r.later), relogged = keyList(r.relogged);
  const codeWait = keyList(r.codeWait), codePicked = keyList(r.codePicked), codeLater = keyList(r.codeLater), codeOpened = keyList(r.codeOpened);
  const handed = keyList(r.handed), told = keyList(r.told);
  if (!done || !skipped || !turned || !later || !relogged || !codeWait || !codePicked || !codeLater || !codeOpened || !handed || !told) return null;
  let noteOf: HubRunLive['noteOf'] = null;
  if (r.noteOf !== null) {
    if (!isObj(r.noteOf) || !isKey(r.noteOf.key) || !keyOrNull(r.noteOf.next)) return null;
    const nextKey = r.noteOf.next;
    noteOf = { key: r.noteOf.key, next: nextKey === null ? null : plan.find((i) => i.key === nextKey) ?? null };
  }
  if (!keyOrNull(r.sessionId) || !strOrNull(r.sent) || !isNum(r.sentAt) || r.sentAt < 0 || !isStr(r.note, TEXT_MAX)) return null;
  if (!Array.isArray(r.halfAt) || !r.halfAt.every((e) => Array.isArray(e) && e.length === 2 && isKey(e[0]) && isNum(e[1]))) return null;
  let direct: HubRunLive['direct'] = null;
  if (r.direct !== null) {
    const d = r.direct;
    if (!isObj(d) || !isKey(d.key) || typeof d.back !== 'boolean' || !isStr(d.err, TEXT_MAX) || !isNum(d.backAt) || !optBool(d.external) || (d.swaps !== undefined && !isNum(d.swaps))) return null;
    direct = { key: d.key, url: '', back: d.back, err: d.err, backAt: d.backAt, at: 0, ...(d.external ? { external: true } : {}), ...(isNum(d.swaps) && d.swaps > 0 ? { swaps: d.swaps } : {}) };
  }
  if (!keyOrNull(r.closed) || typeof r.talk !== 'boolean' || !strOrNull(r.say, TEXT_MAX) || !isStr(r.what, TEXT_MAX) || typeof r.own !== 'boolean') return null;
  const said = saidOf(r.said);
  if (said === undefined || !keyOrNull(r.seen) || !keyOrNull(r.from)) return null;
  let shut: HubRunLive['shut'] = null;
  if (r.shut !== null) { if (!isObj(r.shut) || !isKey(r.shut.sid) || typeof r.shut.hand !== 'boolean') return null; shut = { sid: r.shut.sid, hand: r.shut.hand }; }
  if (!isStr(r.loginRun) || !keyOrNull(r.manualSeat) || !strOrNull(r.previousError)) return null;
  let approvalCheck: HubRunLive['approvalCheck'] = null;
  if (r.check !== null) {
    if (!isObj(r.check) || !isKey(r.check.key) || typeof r.check.failed !== 'boolean') return null;
    //  확인하던 칸은 차례의 **그 객체**여야 한다(화면이 칸을 객체로 견준다 — skipCur · checkApproval). 차례에 없으면 확인을 걷는다.
    const item = plan.find((i) => i.key === (r.check as Obj).key);
    approvalCheck = item ? { item, failed: r.check.failed } : null;
  }
  const sessionId = r.sessionId as string | null;
  if (plan.length === 0 && !sessionId && !r.talk) return null;
  let sent = r.sent === GONE_STEP ? null : r.sent as string | null;
  const doneSet = new Set(done), skippedSet = new Set(skipped);
  const manualSeat = r.manualSeat as string | null;
  if (!sessionId && !approvalCheck) {
    const cur = plan.find((i) => !doneSet.has(i.key) && !skippedSet.has(i.key));
    //  세션에 맡기는 칸 — «바로 연결»(허용 화면) · AI 로그인 · 사람이 직접 하는 승인은 세션 없이 돈다.
    const viaSession = !!cur && cur.way !== 'direct' && cur.kind !== 'login' && !(cur.kind === 'seat' && manualSeat === cur.key);
    if (viaSession && sent === cur!.key) sent = null;
  }
  return {
    view,
    run: {
      sessionId, plan, done: doneSet, skipped: skippedSet, sent, sentAt: r.sentAt as number, note: r.note as string,
      turned: new Set(turned), halfAt: new Map(r.halfAt as Array<[string, number]>), direct,
      closed: r.closed as string | null, talk: r.talk as boolean, say: r.say as string | null, what: r.what as string, own: r.own as boolean,
      said, seen: r.seen as string | null, from: r.from as string | null, shut, later: new Set(later), loginRun: r.loginRun as string, manualSeat,
      relogged: new Set(relogged), approvalCheck, previousError: (r.previousError as string | null) ?? undefined,
      codeWait: new Set(codeWait), codePicked: new Set(codePicked), codeLater: new Set(codeLater), codeOpened: new Set(codeOpened),
      handed: new Set(handed), told: new Set(told), noteOf,
    },
  };
}
