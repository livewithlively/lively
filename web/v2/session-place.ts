// v2/session-place.ts — 세션이 도는 컴퓨터(#6706): 서버의 답(GET …/terminal/sessions/:id/place)을 화면의 말로 옮긴다.
//
// 여기는 순수 함수만 둔다(요청 · DOM 없음). 묻고 다시 붙는 일은 세션 화면이, 고르는 창은 node-pick.ts 가 한다.
//  ⚠ 서버의 코드(why · held.code · waiting)를 글자 그대로 내보내지 않는다. 모르는 코드는 뜻이 안전한 말로 접는다 —
//   서버가 새 까닭을 더한 날에도 화면에 코드가 뜨지 않게.
//  말: 세션 화면의 «옮기기» 는 프로젝트 옮기기라(session-chat.ts moveBtn) 여기서는 «바꾸다 · 이어가다» 로 쓴다.
//   컴퓨터 이름 뒤에는 받침 따라 갈리는 조사를 붙이지 않는다(에서 · 연결). 이름이 무엇이든 말이 되게.
'use strict';

import { computerLabel } from '../lib/node-platform.js';
import type { NodePickRow } from './node-pick.js';

export type PlaceRef = { kind: 'central' } | { kind: 'node'; id: string };
export interface PlaceChoice { place: PlaceRef; name: string; here: boolean; fit: boolean; why: string | null; cpus: number; memMb: number; asleep?: boolean }
/** up — 이어받는 중이지만(lost) 떠난 컴퓨터는 붙어 있다: 컴퓨터가 끊긴 것이 아니라 거기서 세션이 멈췄다(#6909).
 *  sealed — 아직 떠나기 전이지만 지금 컴퓨터의 입력은 막혔다. 이제 보낸 말은 바꾼 뒤에 답한다.
 *  held — 멈춘 까닭. there 는 받는 컴퓨터에서 막혔다는 뜻이고, 없으면 떠나는 컴퓨터의 일이다. */
export interface PlaceMove { id: string; stage: string; to: PlaceRef; toName: string; lost: boolean; up?: boolean; held: { code: string; detail?: unknown; there?: boolean } | null; beside?: boolean; sealed?: boolean }
export interface SessionPlace {
  place: PlaceRef; name: string;
  /** 이 판의 번호 — 다른 자리에서(또는 같은 자리에서 새로) 뜨면 바뀐다. */
  attempt: string;
  choices: PlaceChoice[];
  move: PlaceMove | null;
  last: { from: PlaceRef; fromName: string; lost: boolean; up?: boolean } | null;
  /** unsaved — 끝난 턴이 거듭 중앙에 저장되지 못했다. 그 까닭(없으면 저장되고 있다). */
  guard: { automatic: boolean; overdue: boolean; waiting: string | null; unsaved?: PlaceMove['held'] } | null;
  /** 마지막으로 고른 컴퓨터나 사양(respec)이 떠나지 못하고 접혔다. */
  failed?: { id?: string; respec?: boolean; to: PlaceRef; toName: string; detail: unknown };
}

/** 고르는 창과 세션 행이 쓰는 자리 글자 — '' = 중앙 · 노드 id. */
export const placeId = (p: PlaceRef): string => (p.kind === 'node' ? p.id : '');
const nameOf = (p: PlaceRef, name: string): string => computerLabel(placeId(p), name);

// ── 고르는 창의 줄 ───────────────────────────────────────────────────────────
const WHY = new Map([
  ['offline', '꺼져 있음'], ['connecting', '연결 중'], ['update', '라이블리 앱 업데이트 필요'], ['harness', '이 AI 가 없음'],
  ['login', 'AI 로그인 필요'], ['compute', '이번 주 컴퓨팅 크레딧 소진'], ['harness-unsupported', '이 AI 는 아직 지원하지 않음'], ['too-long', '대화가 너무 김'], ['cpus', 'CPU 부족'], ['memory', '메모리 부족'],
  ['preparing', '실행 공간 준비 중'], ['needs-consent', '실행 공간 준비 전'], ['needs-reboot', '컴퓨터 다시 시작 필요'],
  ['no-seat', '에이전트를 실행할 수 없음'], ['tools', '필요한 도구가 없음'], ['os', '운영체제가 다름'], ['not-isolated', '분리된 실행 공간이 없음'],
]);

/** 사양 — 1024 · 1048576 은 «재지 않았다» 는 표시라 적지 않는다. */
const specOf = (c: PlaceChoice): string => [
  c.cpus > 0 && c.cpus < 1024 ? `CPU ${c.cpus}개` : '',
  c.memMb > 0 && c.memMb < 1048576 ? `메모리 ${Math.round(c.memMb / 102.4) / 10}GB` : '',
].filter(Boolean).join(' · ');

/** 지금 자리(고를 수 없다) → 바꿀 수 있는 컴퓨터 → 중앙 → 못 고르는 컴퓨터 순. 차례와 생김새는 nodePickRows 와 같다. */
export function placeRows(v: SessionPlace, now = '지금 이 세션이 있는 컴퓨터'): NodePickRow[] {
  const rank = (c: PlaceChoice): number => (c.here ? 0 : !c.fit ? 3 : c.place.kind === 'central' ? 2 : 1);
  return v.choices.slice().sort((a, b) => rank(a) - rank(b)).map((c) => {
    const id = placeId(c.place), ok = c.fit && !c.here;
    const tag = c.here ? now + (v.guard?.overdue ? ' · 연결 끊김' : c.asleep ? ' · 쉬는 중' : '')
      : ok ? (c.asleep ? '쉬는 중 · 고르면 켜집니다' : specOf(c) || (id ? '켜짐' : '서버'))
      : WHY.get(String(c.why)) ?? '지금은 고를 수 없음';
    return { v: id, name: (id ? '🖥 ' : '') + nameOf(c.place, c.name), tag, ok, off: !ok };
  });
}

/** [바꾸기] 를 세울까 — 다른 컴퓨터가 있고 바꾸는 중이 아니다. 고를 수 있는 것이 없어도 세운다(왜 못 고르는지 창이 말한다). */
export const canChangePlace = (v: SessionPlace | null): boolean => !!v && !v.move && v.choices.some((c) => !c.here);

/** 고르는 창 아래 글 — 바꾸면 무엇이 함께 가고 무엇이 남나. */
export function placeNote(v: SessionPlace): string {
  if (!v.choices.some((c) => c.fit && !c.here)) return '지금 바꿀 수 있는 컴퓨터가 없습니다.';
  const stuck = unsavedWhy(v);
  if (stuck && !v.guard?.overdue) return `${stuck} 최근에 한 일은 중앙 컴퓨터에 저장되지 않아서, 지금 컴퓨터가 끊기면 이어갈 수 없습니다.`;
  if (v.guard?.overdue) return '중앙 컴퓨터에 마지막으로 저장된 곳부터 이어 갑니다. 그 뒤에 한 일은 포함되지 않습니다.';
  return '대화와 프로젝트 폴더의 파일을 함께 옮깁니다. 두 컴퓨터에서 다르게 고친 파일은 덮어쓰지 않고 새 폴더에 따로 저장합니다. 다른 폴더의 파일은 지금 컴퓨터에 남습니다. AI가 답하는 중이면 끝난 뒤에 바꿉니다.';
}

// ── 머리줄 아래 한 줄 ─────────────────────────────────────────────────────────
/** beside — 양쪽에서 고친 파일 때문에 멈췄다. 받는 쪽의 것은 두고 이 대화의 것은 새 폴더에 두기로 하면 이어진다. */
export interface PlaceLine { head: string; text: string; act: 'cancel' | 'central' | 'close' | null; beside?: true }

/** 앞의 둘만 적고 나머지는 센다. */
const some = (list: string[]): string => list.slice(0, 2).join(', ') + (list.length > 2 ? ` 외 ${list.length - 2}개` : '');
const cut = (s: string, n: number): string => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const listOf = (detail: unknown, key: string): string[] => {
  const l = detail && typeof detail === 'object' ? (detail as Record<string, unknown>)[key] : null;
  return Array.isArray(l) ? [...new Set(l.filter((x): x is string => typeof x === 'string' && !!x.trim()))] : [];
};
/** 서버는 작업을 «/bin/zsh(pgid 900)» 꼴로 준다 — 사람이 아는 이름만 남긴다. */
const jobsOf = (detail: unknown): string[] => [...new Set(listOf(detail, 'jobs')
  .map((j) => cut(j.replace(/\s*\(pgid \d+\)$/, '').replace(/^\/.*\//, ''), 40)))];

/** 파일이 갈려 멈췄나 — 이름까지 말한다. 저장하다 갈린 것(files)과 놓다가 갈린 것(file-conflict)은 사람에게 같은 일이다. */
function conflictText(held: PlaceMove['held']): string {
  const files = listOf(held?.detail, 'conflicts').map((f) => cut(f, 60));
  if (held?.code !== 'file-conflict' && !files.length) return '';
  return '두 컴퓨터에서 다르게 바뀐 파일이 있습니다' + (files.length ? `: ${some(files)}.` : '.');
}

/** 폴더를 보내거나 받지 못한 까닭 — 무엇을 줄이거나 고치거나 끝내야 하는지 말한다. at 은 그 일이 난 컴퓨터, over 는 더 해 보지 않는다는 뜻이다. 모르는 까닭이면 빈 글이다. */
function filesWhy(detail: unknown, at = '지금 컴퓨터', over = false): string {
  const d = (detail && typeof detail === 'object' ? detail : {}) as { code?: unknown; path?: unknown };
  const repo = typeof d.path === 'string' && d.path ? cut(d.path, 60) : '', again = over ? '했습니다.' : '해 다시 시도하고 있습니다.';
  switch (d.code) {
    case 'too-large': return repo ? `${repo} 저장소가 너무 커서 컴퓨터를 바꿀 수 없습니다.` : '프로젝트 폴더가 너무 커서 컴퓨터를 바꿀 수 없습니다.';
    case 'too-many-files': return '프로젝트 폴더에 파일이 너무 많아 컴퓨터를 바꿀 수 없습니다.';
    case 'git-operation': return (repo ? `${repo} 저장소에서 병합이나 리베이스를 하던 중입니다.` : '병합이나 리베이스를 하던 저장소가 있습니다.') + (over ? '' : ' 그 일을 끝내면 이어 갑니다.');
    case 'root-repo': return '작업 폴더 자체가 git 저장소라 컴퓨터를 바꿀 수 없습니다.';
    case 'broken-repo': return `${repo || '지금 일하는'} 저장소의 git 정보가 망가져 컴퓨터를 바꿀 수 없습니다. AI에게 이 저장소를 고쳐 달라고 해 주세요.`;
    case 'git-failed': return `${repo ? repo + ' 저장소를' : '프로젝트 폴더에 있는 저장소를'} git으로 읽지 못${again}`;
    case 'unsafe-path': return `다른 컴퓨터에서 만들 수 없는 이름의 파일이 있습니다${repo && `: ${repo}`}. 이름을 바꿔 주세요.`;
    case 'changed-while-reading': return `파일을 읽는 사이 내용이 바뀌어 보내지 못${again}`;
    case 'no-git': return `${at}에 git이 없어 저장소를 옮길 수 없습니다. git을 설치하거나 분리된 공간에서 세션을 열어 주세요.`;
    case 'repo-access': return `${repo || '저장소'}를 받을 git 권한이 없습니다. 프로필에서 git 계정을 연결해 주세요.`;
    default: return '';
  }
}

/** 끝난 턴이 거듭 저장되지 않는 까닭 — 기다려도 풀리지 않아 사람이 알아야 하는 것만 말한다. */
function unsavedWhy(v: SessionPlace): string {
  const u = v.guard?.unsaved;
  if (u?.code === 'too-long') return '대화가 너무 길어 컴퓨터를 바꿀 수 없습니다.';
  if (u?.code === 'side-files-too-large') return '대화에 첨부한 파일이 너무 커서 컴퓨터를 바꿀 수 없습니다.';
  return u?.code === 'files' ? filesWhy(u.detail) : '';
}

/** AI가 켜 둔 작업 — 이름을 아는 것은 적는다. */
const jobsText = (detail: unknown): string => { const jobs = jobsOf(detail); return `AI가 켜 둔 작업${jobs.length ? `(${some(jobs)})` : ''}이`; };

/** 떠날 컴퓨터가 끊겼다. 그 컴퓨터가 더 쓰지 못하게 되는 때(1분 남짓)까지 돌아오지 않으면 중앙에 저장된 곳부터 고른 컴퓨터에서 잇는다. */
function cutText(v: SessionPlace, from: string, to: string): string {
  const w = v.guard?.waiting, back = `다시 연결되면 ${to}에서 이어 갑니다.`;
  return `${from} 연결이 끊겼습니다. ` + (w === 'unconfirmed' ? '중앙 컴퓨터에 저장된 내용이 없어서, ' + back : w === 'behind' ? `최근에 한 일이 중앙 컴퓨터에 저장되지 않아서, ${back} 저장된 곳부터 바로 이어 가려면 취소한 뒤 다시 골라 주세요.`
    : v.guard?.automatic ? `잠시 뒤에도 연결되지 않으면 마지막으로 저장된 곳부터 ${to}에서 이어 갑니다.${sayThere(false)}` : back);
}
/** 받는 컴퓨터에서 막힌 까닭. 모르는 것이면 빈 글이다. */
function thereText(held: PlaceMove['held'], to: string): string {
  const code = held?.code ?? '';
  return conflictText(held) || (code === 'files' ? filesWhy(held?.detail, to) || `${to}에서 파일을 받지 못해 다시 시도하고 있습니다.`
    : code === 'unreachable' ? `${to}에서 응답이 없어 다시 시도하고 있습니다.`
    : code === 'no-room' ? `${to}에 메모리가 부족해 기다리고 있습니다.`
    : /^(start-|harness-exited$|place-transcript$)/.test(code) ? `${to}에서 세션을 열지 못해 다시 시도하고 있습니다.` : '');
}
/** 아직 떠나기 전 — 지금 컴퓨터에서 턴이 끝나고 저장되기를 기다린다. */
function waitingText(m: PlaceMove, from: string, to: string): string {
  if (m.held?.there) return thereText(m.held, to) || `준비가 끝나면 ${to}에서 이어 갑니다.`;
  switch (m.held?.code) {
    case undefined: case 'changed': return `AI가 답을 마치면 ${to}에서 이어 갑니다.`;
    case 'not-settled': return ((m.held?.detail as { code?: unknown } | null | undefined)?.code === 'effects' ? '끝났는지 확인하지 못한 작업이 있습니다. AI가 답을 한 번 마치면' : 'AI가 답을 마치면') + ` ${to}에서 이어 갑니다.`;
    case 'jobs': return `${jobsText(m.held.detail)} 끝나면 ${to}에서 이어 갑니다.`;
    case 'booked': return `AI가 예약해 둔 일이 있습니다. 그 일을 마치거나 예약을 없애면 ${to}에서 이어 갑니다.`;
    case 'unreachable': return `지금은 ${from}에서 응답이 없습니다.`;
    case 'too-long': return '대화가 너무 길어 컴퓨터를 바꿀 수 없습니다.';
    case 'not-kept': return '기록을 남기지 않는 세션이라 컴퓨터를 바꿀 수 없습니다.';
    case 'unrecorded': return `아직 저장된 대화가 없습니다. AI가 답을 한 번 마치면 ${to}에서 이어 갑니다.`;
    case 'old-node': return `${from}의 라이블리가 새 버전으로 바뀌면 ${to}에서 이어 갑니다.`;
    case 'files': return conflictText(m.held) || filesWhy(m.held?.detail) || '프로젝트 폴더의 파일을 보내지 못해 다시 시도하고 있습니다.';
    default: return conflictText(m.held) || `준비가 끝나면 ${to}에서 이어 갑니다.`;
  }
}
/** 이미 떠났다 — 새 자리에서 여는 중이거나 막혔다. */
function openingText(m: PlaceMove, to: string): string {
  const stuck = thereText(m.held, to);
  //  서버는 1분쯤 해 보고 다른 자리에서 연다 — 중앙, 중앙이 안 되면 원래 컴퓨터. 끊긴 컴퓨터로는 돌아갈 수 없다.
  if (stuck) return stuck + (m.lost ? '' : ` 계속 안 되면 ${m.to.kind === 'node' ? '중앙' : '원래'} 컴퓨터에서 이어 갑니다.`);
  if (m.held) return `조금 더 걸리고 있습니다. 끝나면 ${to}에서 이어 갑니다.`;
  return m.lost ? `${to}에서 이어받고 있습니다.` : `곧 ${to}에서 이어 갑니다.`;
}

/** 등록 에이전트의 실행이 도는 컴퓨터 한 줄 — 하던 도구가 끝난 사이에 멈추고 옮긴다. 세션과 달리 쉬는 때가 없어 늘 지금 자리를 말한다. */
export function runPlaceLine(v: SessionPlace): { text: string; act: PlaceLine['act'] } {
  const from = nameOf(v.place, v.name), m = v.move;
  if (m) {
    const to = nameOf(m.to, m.toName);
    if (m.lost) return { text: `${lostHead(from, m.up)} ${openingText(m, to)}`, act: null };
    if (m.stage === 'reserved') return { text: m.held?.code === 'cut-off' ? cutText(v, from, to) : m.held?.code === 'unsaved' ? `답을 받으면 ${to}에서 계속합니다.` : `실행 중인 도구가 끝나면 ${to}에서 계속합니다.`, act: 'cancel' };
    return { text: openingText(m, to), act: null };
  }
  const line = placeLine(v);
  return line ? { text: `${line.head} ${line.text}`, act: line.act } : { text: `실행 중인 컴퓨터: ${from}${v.failed ? ` · ${filesWhy(v.failed.detail, undefined, true) || ((v.failed.detail as { code?: string } | null)?.code === 'expired' ? '' : '작업 폴더의 파일을 보내지 못해 ') + '컴퓨터를 바꾸지 못했습니다.'}` : ''}`, act: null };
}

/** 이어받는 까닭 — 컴퓨터가 끊겼거나, 컴퓨터는 붙어 있는데 세션이 멈췄다. */
const lostHead = (from: string, up?: boolean): string => (up ? `${from}에서 세션이 멈췄습니다.` : `${from} 연결이 끊겼습니다.`);
/** 세션이 있는 컴퓨터가 끊겼다. 중앙이 이어받을 세션이면 그 까닭과 단추가 있는 placeLine 의 줄이 앞선다. */
export const offLine = (node: string, name: string): PlaceLine =>
  ({ head: `${computerLabel(node, name)} 연결이 끊겼습니다.`, text: '다시 연결되면 그대로 이어집니다.', act: null });

/** 가는 곳이 지금 그 컴퓨터면 바꾸는 것이 아니라 같은 자리에서 새로 여는 것이다(사양을 바꿨다 · 고른 자리에서 못 열어 돌아온다). */
const reopens = (v: SessionPlace, to: PlaceRef): boolean => placeId(to) === placeId(v.place);
/** 바꾸는 중에 보낸 말은 어디서 답하나 — 이제 지금 컴퓨터로는 가지 않는다. */
const sayThere = (again: boolean): string => (again ? ' 지금 보낸 말은 다시 연 뒤에 답합니다.' : ' 지금 보낸 말도 거기서 답합니다.');
/** 바꾸는 중에 보낸 말풍선 아래의 글. */
export const movingSaid = (v: SessionPlace | null): string => (v?.move && reopens(v, v.move.to) ? '세션을 다시 열고 있습니다. 열리면 이 말을 전달합니다.' : '컴퓨터를 바꾸고 있습니다. 끝나면 이 말을 전달합니다.');

/** 붙어 있던 컴퓨터가 끊겨도 이만큼은 말하지 않는다. 서버를 새로 올리거나 와이파이가 바뀌면 몇 초 끊겼다 붙는데, 그때마다 안내가 떴다 사라졌다(#6909). */
export const OFF_QUIET_MS = 20_000;
/** 끊겼다고 말할 때인가. seenOn — 이 화면이 붙어 있는 것을 본 적이 있다. 처음부터 꺼져 있었으면 곧바로 말한다. */
export const offSettled = (seenOn: boolean, offAt: number, now: number): boolean => !seenOn || now - offAt >= OFF_QUIET_MS;

/** 막 끊겨 곧 다시 붙을 컴퓨터(서버의 node.settling) — 끊긴 탓에 화면이 바뀌었을 때만 까닭으로 세운다. */
export const rejoinLine = (node: string, name: string): PlaceLine =>
  ({ head: `${computerLabel(node, name)}에 다시 연결하고 있습니다.`, text: '연결되면 그대로 이어집니다.', act: null });

/** 폰 머리줄의 짧은 연결 상태. 터미널이 말한 것만 줄인다 — 다시 붙기를 그만둔 뒤에도 «다시 연결 중» 이라고 했다(#6909). */
export const phoneTermErr = (text: string): string => (/끊김|끊겼|연결되지 않/.test(text) ? '연결 끊김 · 다시 연결 중' : /재연결|다시 연결하는 중/.test(text) ? '다시 연결 중' : /^서버가 준비 중/.test(text) ? '서버 준비 중' : text);

/** 지금 알릴 것 한 줄 — 바꾸는 중이거나 그 컴퓨터가 끊겼을 때만. 없으면 null. */
export function placeLine(v: SessionPlace | null): PlaceLine | null {
  if (!v) return null;
  const from = nameOf(v.place, v.name), m = v.move, g = v.guard;
  const off = offLine(placeId(v.place), v.name), cutOff = off.head;
  if (m) {
    const to = nameOf(m.to, m.toName);
    if (m.lost) return { head: lostHead(from, m.up), text: openingText(m, to), act: null };
    const again = reopens(v, m.to), what = again ? '세션을 다시 열' : '컴퓨터를 바꾸';
    const apart = m.held?.code === 'file-conflict' && !m.beside ? { beside: true as const } : {};
    const ask = apart.beside ? ` ${to}에 있는 것은 그대로 두고, 이 대화의 파일은 새 폴더에 저장할 수 있습니다.` : '';
    const wait = what + '려고 기다리고 있습니다.', busy = what + '고 있습니다.';
    if (m.stage !== 'reserved') return { head: busy, text: openingText(m, to) + (m.held ? ask : sayThere(again)), act: null, ...apart };
    //  입력을 막아 둔 채 다시 해 보는 동안이다. 대화가 바뀌었다거나 보내던 말이 있었다는 까닭은 곧 풀린다.
    const passing = m.sealed && !/^(files|file-conflict|cut-off|unreachable)$/.test(m.held?.code ?? '') && !m.held?.there;
    return { head: m.sealed ? busy : wait, text: m.held?.code === 'cut-off' ? cutText(v, from, to) : passing ? openingText(m, to) + (m.held ? '' : sayThere(again)) : waitingText(m, from, to) + ask, act: 'cancel', ...apart };
  }
  if (v.place.kind !== 'node' || !g?.overdue) return null;
  switch (g.waiting) {
    case 'idle': return { ...off, act: 'central' };
    case 'unconfirmed': return { head: cutOff, text: '중앙 컴퓨터에 저장된 내용이 없어서, 다시 연결돼야 이어갈 수 있습니다.', act: null };
    case 'behind': return { head: cutOff, text: '최근에 한 일은 중앙 컴퓨터에 저장되지 않았습니다. 다시 연결되면 그대로 이어집니다. 지금 이어 가면 저장된 곳부터 다시 합니다.', act: 'central' };
    case 'login': return { head: cutOff, text: '중앙 컴퓨터에 AI 로그인이 없어 이어가지 못합니다. 로그인하거나 다시 연결되면 이어집니다.', act: 'central' };
    case 'unavailable': return { head: cutOff, text: '지금은 중앙 컴퓨터에서 이어갈 수 없습니다. 다시 연결되면 그대로 이어집니다.', act: null };
    default: return { head: cutOff, text: takeoverDue(v) ? '곧 중앙 컴퓨터에서 이어 갑니다.' : '다시 연결되면 이어 갑니다.', act: null };
  }
}

/**
 * 쓰지 않아 꺼 둔 격리 실행이 끼어 있으면 켜질 때까지 몇 초에서 1분을 기다린다 — 그동안의 줄. 없으면 null.
 *  떠나는 쪽이 꺼져 있어도 켜야 파일을 가져온다.
 */
export function wakeLine(v: SessionPlace | null, node: string): PlaceLine | null {
  const to = v?.choices.find((c) => placeId(c.place) === node);
  if (!to || !v!.choices.some((c) => c.asleep && (c.here || c === to))) return null;
  return { head: '컴퓨터를 켜고 있습니다.', text: `켜지는 대로 ${nameOf(to.place, to.name)}에서 이어 갑니다.`, act: null };
}
/** 쉬는 세션의 컴퓨터를 막 골랐다 — 서버의 답을 기다리는 동안의 줄. 서버는 고른 순간부터 지금 컴퓨터로 말을 보내지 않는다. */
export function pickedLine(v: SessionPlace | null, node: string): PlaceLine | null {
  const to = v?.choices.find((c) => placeId(c.place) === node);
  return to ? { head: '컴퓨터를 바꾸고 있습니다.', text: `곧 ${nameOf(to.place, to.name)}에서 이어 갑니다.${sayThere(false)}`, act: null } : null;
}
/** 기다렸는데 끝내 못 바꿨다 — 알림은 기다리는 사이 지나가 버려 줄에 남긴다. */
export const failLine = (why: string): PlaceLine => ({ head: '컴퓨터를 바꾸지 못했습니다.', text: why, act: 'close' });
/** 고른 것이 떠나지 못하고 접혔다 — 서버가 남긴 까닭. 지금은 원래 자리에서 그대로 돈다. */
export function foldedLine(v: SessionPlace | null): PlaceLine | null {
  if (!v?.failed || v.move) return null;
  const held = v.failed.detail as PlaceMove['held'];
  const head = v.failed.respec ? '사양을 바꾸지 못했습니다.' : '컴퓨터를 바꾸지 못했습니다.';
  if (held?.code === 'too-long') return { ...failLine('대화가 너무 길어 저장할 수 없습니다.'), head };
  if (held?.code === 'not-kept') return { ...failLine('기록을 남기지 않는 세션입니다.'), head };
  const at = held?.there ? nameOf(v.failed.to, v.failed.toName) : nameOf(v.place, v.name);
  const why = held?.code === 'jobs' ? `${jobsText(held.detail)} 끝나지 않았습니다.` : held?.code === 'booked' ? 'AI가 예약해 둔 일이 남아 있습니다.'
    : conflictText(held) || (held?.code === 'files' ? filesWhy(held.detail, at, true) || (held.there ? `${at}에서 파일을 받지 못했습니다.` : '프로젝트 폴더의 파일을 보내지 못했습니다.')
      : held?.code === 'unreachable' ? `${at}에서 응답이 없었습니다.` : held?.code === 'no-room' ? `${at}에 메모리가 부족했습니다.` : '');
  return { ...failLine(`${why ? why + ' ' : ''}다시 고르면 처음부터 다시 옮깁니다.`), head };
}

/** 끊긴 컴퓨터의 세션을 중앙이 곧 이어받나 — 아직 못 한 까닭(waiting)이 적혀 있지 않다. */
export const takeoverDue = (v: SessionPlace | null): boolean =>
  !!v && v.place.kind === 'node' && !v.move && !!v.guard?.overdue && v.guard.automatic && !v.guard.waiting;

/** 바꾸기가 끝났을 때 알릴 말. asked = 사람이 고른 자리(처음 본 이동). 자리가 그대로면 '' — 알릴 것이 없다. */
export function placeDone(v: SessionPlace, asked: PlaceMove | null): string {
  const now = nameOf(v.place, v.name);
  if (v.last?.lost) return `${nameOf(v.last.from, v.last.fromName)}${v.last.up ? '에서 세션이 멈춰' : ' 연결이 끊겨'} ${now}에서 이어 갑니다.`;
  if (asked && placeId(asked.to) !== placeId(v.place)) return `${nameOf(asked.to, asked.toName)}에서 열지 못해 ${now}에서 이어 갑니다.`;
  return v.last && placeId(v.last.from) === placeId(v.place) ? '' : `${now}에서 이어 갑니다.`;
}

/**
 * 세션 행이 말하는 자리(at)와 **다른 컴퓨터**에서 도나 — 행이 한 박자 늦었을 때만 참이다.
 *  게이트웨이 박스가 노드로도 등록된 배포는 행에 그 좌표가 남는데 서버의 답은 «중앙» 이다. 같은 컴퓨터라 고를 자리 목록에도 없다 — 다른 자리로 읽지 않는다.
 */
export function placeElsewhere(v: SessionPlace, at: string): boolean {
  const here = placeId(v.place);
  return here !== at && (!!here || v.choices.some((c) => placeId(c.place) === at));
}

/** 서버가 «지금 컴퓨터를 바꾸는 중이라 되살리지 않는다» 고 답했나(POST …/restore 의 409). 오류가 아니라 기다리라는 말이다. */
export function moveInProgress(e: unknown): boolean {
  const x = e as { status?: unknown; body?: { moving?: unknown } | null } | null | undefined;
  return Number(x?.status) === 409 && x?.body?.moving === true;
}
