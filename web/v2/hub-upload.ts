// v2/hub-upload.ts — 처음 설정(연결 화면)의 **파일 올리기 단계**가 쥐는 것: 고른 수와 «다 올라갔나»(#6015 후속, 2026-12-10 원준).
//
//  원준 «앱 받는 파이차트 뜨는 거에 동시에 굳이 파일 올리는 거 있을 필요 없을 것 같음. 파일 올리는 것도 앱에 들어가서 시작하는 게 좋을 것 같음».
//   종전엔 웹 모달(app-gate.ts)의 «받는 중» 장면이 올리기를 맡았다. 이제 앱의 처음 설정 첫 단계가 맡는다 — 올리기 자체는 종전과 같은 bg-upload 다.
//  ★ 이 값은 화면(apps/builtin/connect/ui/app.ts)이 아니라 **이 모듈**이 쥔다 — 사람이 다음 단계로 가거나 처음 설정을 끝내 화면이 걷힌 뒤에도 올리기는 이어지고,
//   다 올라간 순간 «끝» 을 서버에 남겨야 한다(정리 — 리브 2턴이 그 신호를 기다린다). 웹 모달이 destroy 뒤에도 듣던 것과 같은 까닭이다.
//  서버에 남기는 것(웹 모달이 남기던 것과 같은 칸 — 그래서 서버는 바뀌지 않는다):
//   · 진행(POST /api/ui/me/welcome/progress)의 uploaded · uploadDone — 다시 열어도 고른 수가 남는다. 다른 칸은 건드리지 않는다(lib/app-gate-rules.ts uploadProgress).
//   · 프로필(POST /api/ui/me/liv-profile { upload_done })— 처음 설정을 이미 끝냈으면 진행 저장은 거절된다. 정리가 기다리는 신호는 이쪽이다.
import { api } from '../core.js';
import { wsKey } from '../lib/net.js';
import { state } from '../lib/state.js';
import { bgUploadAdd, bgUploadOnChange, bgUploadState, uploadVerdict, type BgUploadItem } from './bg-upload.js';
import { laterUpload, readGateUpload, readPrior, uploadProgress, type GateUpload, type PriorProgress } from '../lib/app-gate-rules.js';

/** 서버에서 읽은 진행 — 올린 수를 얹어 다시 적을 때의 바탕. 진행이 없으면 null. */
let prior: PriorProgress | null = null;
/** 서버의 진행을 읽었나(«진행 없음» 이라는 답도 읽은 것이다). ★ 못 읽은 채로는 진행을 적지 않는다 — 바탕 없이 적으면
 *  더 나아간 사람의 장면 · 다른 칸을 덮는다(읽기가 한 번 실패했다고 자리를 잃게 하지 않는다). */
let known = false;
/** 이 값의 주인(워크스페이스 · 사람). 같은 문서에서 주인이 바뀌면 처음부터 다시 센다 — 남이 올린 수를 내 것으로 읽지 않는다. */
let owner = '';
const ownerNow = (): string => wsKey('lively-hub-upload') + ':' + String((state.me && state.me.userId) || '');
let up: GateUpload = { uploaded: 0, uploadDone: false };
/** 이 화면(문서)이 직접 줄 세운 수 — «다 올라갔나» 를 재는 근거(새로고침 전의 것은 이 문서가 모른다). */
let page = 0;
let watching = false;
const subs = new Set<() => void>();
const emit = (): void => { for (const fn of subs) { try { fn(); } catch (_) { /* 듣는 쪽 오류가 올리기를 멈추지 않게 */ } } };

/** 지금 아는 «올린 파일». */
export function hubUploadNow(): GateUpload { return up; }
/** 값이 바뀔 때(고름 · 올라감 · 다 올라감) 부른다. 돌려주는 것은 그만 듣기. */
export function hubUploadOnChange(fn: () => void): () => void { subs.add(fn); return () => { subs.delete(fn); }; }

/** 서버의 진행을 읽어 바탕에 둔다. 돌려주는 것은 거기 적힌 올린 파일 — 못 읽었으면 null. */
async function readServer(): Promise<GateUpload | null> {
  try {
    const w = await api('/api/ui/me/welcome') as { progress?: unknown } | null;
    prior = readPrior(w?.progress); known = true;
    return readGateUpload(prior?.state);
  } catch (_) { return null; }
}
/** 서버의 진행을 읽어 맞춘다 — 웹에서 올렸거나 지난번에 올린 수가 여기서 온다. 못 읽으면 지금 값 그대로(끝내기 · 올리기를 막지 않는다). */
export async function hubUploadLoad(): Promise<GateUpload> {
  const me = ownerNow();
  if (me !== owner) { resetHubUpload(); owner = me; }
  const was = await readServer();
  if (was) up = laterUpload(up, was);
  return up;
}

/** 진행에 올린 수를 남긴다 — 차례대로 하나씩(뒤에 부른 것이 앞의 것을 덮지 않게), 적는 순간의 값으로. */
let saving: Promise<void> = Promise.resolve();
function save(): void {
  saving = saving.then(async () => {
    if (!known) await readServer();   // 처음 읽기가 실패했다 — 적기 전에 한 번 더 읽는다
    if (!known) return;               // 여전히 모른다 — 적지 않는다. 끝내기가 이 화면이 아는 값을 싣고, «다 올렸다» 는 프로필로 간다
    const body = uploadProgress(prior, up);
    prior = body;                     // 다음에 적을 때 방금 적은 것 위에 얹는다
    await api('/api/ui/me/welcome/progress', { method: 'POST', body: JSON.stringify(body) }).catch(() => { /* 비치명 */ });
  });
}
/** 고른 것이 다 올라갔으면 그 사실을 남긴다(한 번). */
function settle(): void {
  if (!page || up.uploadDone) return;
  if (uploadVerdict(bgUploadState(), page) !== 'done') return;
  up = { uploaded: up.uploaded, uploadDone: true };
  save();
  void api('/api/ui/me/liv-profile', { method: 'POST', body: JSON.stringify({ upload_done: true }) }).catch(() => { /* 비치명 */ });
}

/** 고른 파일을 올리기 시작한다(백그라운드). 돌려주는 값은 받은 수(새로 줄 선 것 + 이미 올려 건너뛴 것) — 0 이면 아무것도 하지 않았다. */
export function hubUploadAdd(items: BgUploadItem[]): number {
  if (!items.length) return 0;
  const r = bgUploadAdd(items);
  const n = r.added + r.skipped;   // 받은 것은 줄 서거나(added) 이미 올린 것(skipped)이다 — 0 일 수 없다
  page += n;
  up = { uploaded: up.uploaded + n, uploadDone: false };
  save();
  if (!watching) { watching = true; bgUploadOnChange(() => { settle(); emit(); }); }
  settle();
  emit();
  return n;
}

/** 올린 파일 창에서 지웠다 — 고른 수에서 뺀다. notSent 는 올리기 전에 뺀 수(bgUploadForget) — «다 올라갔나» 의 기준에서도 뺀다. */
export function hubUploadForget(removed: number, notSent: number): void {
  if (removed <= 0 && notSent <= 0) return;
  page = Math.max(0, page - Math.max(0, notSent));
  up = { uploaded: Math.max(0, up.uploaded - Math.max(0, removed)), uploadDone: up.uploadDone };
  //  진행에 적는 수는 늘 «더 큰 쪽» 이다(uploadProgress — 늦게 온 옛 값이 덮지 않게). 지운 것은 줄어야 하니 바탕부터 낮춘다.
  if (prior) prior = { scene: prior.scene, state: { ...prior.state, uploaded: up.uploaded, uploadDone: up.uploadDone } };
  save();
  settle();
  emit();
}

/** 한 줄 — 몇 개를 올리는 중인지 · 올렸는지 · 못 올린 것이 있는지. 올린 것이 없으면 빈 글. */
export function hubUploadLine(): string {
  if (!up.uploaded) return '';
  const s = bgUploadState();
  const n = up.uploaded.toLocaleString('ko-KR');
  if (s.running) return `${n}개 올리는 중`;
  if (s.failed > 0) return `${n}개 중 ${s.failed.toLocaleString('ko-KR')}개를 올리지 못했습니다. 화면 구석의 올리기 표시에서 다시 시도하세요.`;
  return `${n}개 올림`;
}

/** 읽어 둔 값을 버린다(시험 · 계정이 바뀜). 올리던 것은 bg-upload 가 계속 올린다. */
export function resetHubUpload(): void { prior = null; known = false; up = { uploaded: 0, uploadDone: false }; page = 0; owner = ''; }
