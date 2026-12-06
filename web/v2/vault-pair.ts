// 암호 관리(#5918) — 다른 컴퓨터 승인 · 믿는 컴퓨터끼리의 동기화를 **나르는** 화면 쪽.
//  원준 2026-12-06 «다른 컴퓨터 접근 … 계정은 ㅇㅇ 코드 보고 확인 가능한 방식으로» · «우리 서버에 개인 비번 안오는 방식으로».
//  이 화면이 다루는 것: 승인 상태 · 두 컴퓨터의 공개 열쇠 · CPace 값(Y · 확인값) · 잠긴 꾸러미 · 잠긴 우편. 번호와 값은 오지 않는다 —
//   번호는 데스크톱 앱의 창(renderer/vault-pair.html)에만 보이고 · 들어오며, 잠그고 여는 것은 앱의 메인(desktop/main/vault-pair-desk.mjs)이 한다.
import { localVault, registerLocalMeta, vapi, type LocalMeta } from './vault-api.js';

export interface PairDevice { key_id: string; label: string; enc_pub: string; sign_pub: string }
export type PairState = 'waiting' | 'offered' | 'answered' | 'done' | 'aborted' | 'expired';
export interface PairView {
  id: string; state: PairState; expires_at: string; reason: string | null;
  new_device: PairDevice | null; old_device: PairDevice | null;
  y_a?: string; bundle?: unknown; y_b?: string; mac_b?: string;
}
/** 진행 — 화면이 그대로 보인다. */
export type PairStep =
  | { kind: 'wait_old' }        // B: 원래 컴퓨터가 [네, 저예요] 하기를 기다림
  | { kind: 'enter' }           // B: 앱 창에 번호를 넣을 차례
  | { kind: 'wait_bundle' }     // B: 원래 컴퓨터가 번호를 확인하고 꾸러미를 보내기를 기다림
  | { kind: 'show' }            // A: 앱 창에 번호가 떴다 — 새 컴퓨터에 넣기를 기다림
  | { kind: 'sending' };        // A: 확인됨 — 꾸러미를 보내는 중
export type PairResult = { ok: true; count: number } | { ok: false; why: 'declined' | 'wrong' | 'expired' | 'aborted' | 'error'; error?: string };

export const WRONG_REASON = 'wrong';
const POLL_MS = 2000;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const ended = (p: PairView): boolean => p.state === 'aborted' || p.state === 'expired';
const endWhy = (p: PairView): 'expired' | 'wrong' | 'aborted' => (p.state === 'expired' ? 'expired' : p.reason === WRONG_REASON ? 'wrong' : 'aborted');
const endOf = (p: PairView): PairResult => ({ ok: false, why: endWhy(p) });
const errOf = (e: unknown): PairResult => ({ ok: false, why: 'error', error: (e as Error)?.message || String(e) });
const path = (id: string, tail = ''): string => `/api/ui/vault/pair/${encodeURIComponent(id)}${tail}`;

/** 이 앱이 다른 컴퓨터 승인을 할 수 있는 판인가(새 앱 · 이 컴퓨터 저장이 되는 앱). */
export const canPair = (): boolean => !!localVault()?.pair;

async function poll(id: string, until: (p: PairView) => boolean, stop: () => boolean, alive?: () => Promise<boolean>): Promise<PairView | null> {
  for (;;) {
    if (stop()) return null;
    const { pair } = (await vapi(path(id))) as { pair: PairView };
    if (until(pair) || ended(pair) || pair.state === 'done') return pair;
    if (alive && !(await alive())) return null;
    await sleep(POLL_MS);
  }
}
const abort = (id: string, reason: string): Promise<unknown> => vapi(path(id, '/abort'), 'POST', { reason }).catch(() => undefined);

/** 잠긴 우편을 서버에 올린다 — 한 번에 100개 · 약 600KB 까지씩. */
async function postMail(boxes: unknown[]): Promise<void> {
  let chunk: unknown[] = [], size = 0;
  const flush = async (): Promise<void> => { if (chunk.length) await vapi('/api/ui/vault/mail', 'POST', { boxes: chunk }); chunk = []; size = 0; };
  for (const b of boxes) {
    const n = JSON.stringify(b).length;
    if (chunk.length >= 100 || (chunk.length && size + n > 600_000)) await flush();
    chunk.push(b); size += n;
  }
  await flush();
}
async function registerAll(metas: Array<{ meta: LocalMeta; sig: string }>): Promise<number> {
  let n = 0;
  for (const { meta, sig } of metas) { try { await registerLocalMeta(meta, sig); n++; } catch { /* 다음 동기화 · 화면 열 때(syncLocal) 다시 */ } }
  return n;
}

/**
 * B(새 컴퓨터) — 승인을 부탁하고, 원래 컴퓨터가 받으면 앱 창에서 번호를 넣고, 꾸러미를 받아 넣는다.
 *  cancel() 하면 서버의 요청을 끝내고 앱 창을 닫는다.
 */
export function pairAsNew(member: string, onStep: (s: PairStep) => void): { cancel: () => void; done: Promise<PairResult> } {
  let stopped = false, id = '';
  const v = localVault();
  const cancel = (): void => {
    stopped = true;
    if (id) { void abort(id, '새 컴퓨터에서 그만둠'); void v?.pair?.({ op: 'cancel', pair_id: id }); }
  };
  const done = (async (): Promise<PairResult> => {
    if (!v?.pair) return { ok: false, why: 'error', error: '이 데스크톱 앱은 다른 컴퓨터 승인이 들어가기 전 판입니다 — 새 버전으로 다시 시작하세요.' };
    try {
      const { pair } = (await vapi('/api/ui/vault/pair/start', 'POST', {})) as { pair: PairView };
      id = pair.id;
      onStep({ kind: 'wait_old' });
      const offered = await poll(id, (p) => p.state === 'offered' && !!p.y_a && !!p.old_device, () => stopped);
      if (!offered) return { ok: false, why: 'declined' };
      if (offered.state !== 'offered') return endOf(offered);
      onStep({ kind: 'enter' });
      const e = await v.pair({ op: 'enter', pair_id: id, member, peer: offered.old_device, y_a: offered.y_a, expires_at: offered.expires_at });
      if (!e?.ok) { await abort(id, e?.declined ? '새 컴퓨터에서 그만둠' : '새 컴퓨터에서 번호를 넣지 못함'); return e?.declined ? { ok: false, why: 'declined' } : { ok: false, why: 'error', error: e?.error }; }
      await vapi(path(id, '/answer'), 'POST', { y_b: e.y_b, mac_b: e.mac_b });
      onStep({ kind: 'wait_bundle' });
      const fin = await poll(id, (p) => p.state === 'done' && !!p.bundle, () => stopped);
      if (!fin) return { ok: false, why: 'declined' };
      if (fin.state !== 'done' || !fin.bundle) {
        //  앱 창은 닫지 않고 왜 멈췄는지 보인다(사람이 [확인]으로 닫는다 — 닫히면 앱이 들고 있던 계산도 버린다).
        void v.pair({ op: 'status', pair_id: id, code: endWhy(fin) });
        return endOf(fin);
      }
      const got = await v.pair({ op: 'receive', pair_id: id, member, bundle: fin.bundle });
      //  못 넣었어도 서버의 꾸러미는 지운다(잠겨 있지만 남겨 둘 까닭이 없다 — 다시 하려면 처음부터).
      if (!got?.ok) { await vapi(path(id, '/finish'), 'POST', {}).catch(() => undefined); return { ok: false, why: 'error', error: got?.error }; }
      await registerAll(got.metas || []);
      //  received — 끝난 승인의 꾸러미를 다 넣었다: 서버가 «이 컴퓨터가 우편을 놓쳤다» 표시를 지운다(꾸러미로 따라잡았다).
      //  못 넣은 칸이 있으면(이 컴퓨터가 꽉 참 · 시계가 앞선 것 등) 표시를 남긴다 — 다시 가져오기를 계속 권한다.
      await vapi(path(id, '/finish'), 'POST', { received: !(Number(got.skipped) > 0) }).catch(() => undefined);
      return { ok: true, count: Number(got.count) || 0 };
    } catch (err) {
      if (id && !stopped) {
        await abort(id, '새 컴퓨터에서 오류');
        await vapi(path(id, '/finish'), 'POST', {}).catch(() => undefined);   // 꾸러미까지 왔다면 서버에서 지운다
        void v.pair({ op: 'status', pair_id: id, code: 'failed' });
      }
      return errOf(err);
    }
  })();
  return { cancel, done };
}

/** A(원래 컴퓨터) — 사람이 [네, 저예요]. 앱 창에 번호를 띄우고, 새 컴퓨터가 넣으면 확인해서 꾸러미를 보낸다. */
export async function approveAsOld(member: string, pair: PairView, onStep: (s: PairStep) => void): Promise<PairResult> {
  const v = localVault();
  if (!v?.pair) return { ok: false, why: 'error', error: '이 데스크톱 앱은 다른 컴퓨터 승인이 들어가기 전 판입니다 — 새 버전으로 다시 시작하세요.' };
  if (!pair.new_device) return { ok: false, why: 'error', error: '새 컴퓨터의 연결이 끊겼습니다 — 새 컴퓨터에서 처음부터 다시 하세요.' };
  let opened = false;
  try {
    const a = await v.pair({ op: 'approve', pair_id: pair.id, member, peer: pair.new_device, expires_at: pair.expires_at });
    if (!a?.ok) return { ok: false, why: 'error', error: a?.error };
    opened = true;
    await vapi(path(pair.id, '/offer'), 'POST', { y_a: a.y_a });
    onStep({ kind: 'show' });
    const alive = async (): Promise<boolean> => !!(await v.pair!({ op: 'alive', pair_id: pair.id }).catch(() => null))?.open;
    const ans = await poll(pair.id, (p) => p.state === 'answered' && !!p.y_b, () => false, alive);
    if (!ans) { await abort(pair.id, '원래 컴퓨터에서 그만둠'); return { ok: false, why: 'declined' }; }
    if (ans.state !== 'answered') { void v.pair({ op: 'status', pair_id: pair.id, code: endWhy(ans) }); return endOf(ans); }
    const r = await v.pair({ op: 'answer', pair_id: pair.id, member, y_b: ans.y_b, mac_b: ans.mac_b });
    if (r?.wrong) { await abort(pair.id, WRONG_REASON); return { ok: false, why: 'wrong' }; }
    if (!r?.ok) { await abort(pair.id, '원래 컴퓨터에서 오류'); return { ok: false, why: 'error', error: r?.error }; }
    onStep({ kind: 'sending' });
    await vapi(path(pair.id, '/bundle'), 'POST', { bundle: r.bundle });
    //  다른 믿는 컴퓨터들에게 «새 컴퓨터» 알림 — 올린 뒤에만 앱의 «보낼 것» 에서 지운다. 실패하면 남아 다음 동기화(syncVaultMail)가 다시 보낸다.
    if (Array.isArray(r.announce) && r.announce.length) {
      try { await postMail(r.announce); await v.sync?.({ op: 'sent', token: r.announce_token }); } catch { /* 다음 동기화에 다시 */ }
    }
    void v.pair({ op: 'status', pair_id: pair.id, code: 'sent' });
    return { ok: true, count: Number(r.count) || 0 };
  } catch (err) {
    await abort(pair.id, '원래 컴퓨터에서 오류');
    if (opened) void v.pair({ op: 'status', pair_id: pair.id, code: 'failed' });
    return errOf(err);
  }
}

/** A — 사람이 [아니요]. 새 컴퓨터는 «승인이 멈췄습니다» 를 본다. */
export const declinePair = (id: string): Promise<unknown> => abort(id, '원래 컴퓨터에서 [아니요]');

export interface SyncResult { applied: number; removed: number; peers: number; waiting: Array<{ id: string; label: string }>; behind: boolean }
const syncing = new Map<string, Promise<SyncResult | null>>();   // 사람마다 한 번에 하나
/**
 * 믿는 컴퓨터끼리 한 번 주고받는다 — 받은 우편 → 앱(열고 나중 것만 적용 · 보낼 것 잠그기) → 보낼 우편 올리기 → 받은 우편 지우기 → 받은 칸의 메타 올리기.
 *  이 컴퓨터가 연결돼 있지 않거나(403) 꺼진 워크스페이스(404)면 null. 한 번에 하나만 돈다.
 */
export function syncVaultMail(member: string): Promise<SyncResult | null> {
  const running = syncing.get(member);
  if (running) return running;
  const v = localVault();
  if (!v?.sync || !member) return Promise.resolve(null);
  const job = (async (): Promise<SyncResult | null> => {
    let box: { mail: Array<{ id: string; box: unknown; at?: string }>; active_keys: string[]; waiting?: Array<{ id: string; label: string }>; behind?: boolean };
    try { box = await vapi('/api/ui/vault/mail'); } catch { return null; }
    const r = await v.sync!({ op: 'sync', member, inbox: box.mail || [], active: box.active_keys || [] });
    if (!r?.ok) return null;
    if (Array.isArray(r.outbox) && r.outbox.length) {
      try { await postMail(r.outbox); await v.sync!({ op: 'sent', token: r.token }); } catch { /* 보낼 바뀜은 앱에 남는다 — 다음에 다시 */ }
    } else {
      await v.sync!({ op: 'sent', token: r.token });
    }
    if (Array.isArray(r.done) && r.done.length) {
      for (let i = 0; i < r.done.length; i += 200) await vapi('/api/ui/vault/mail/ack', 'POST', { ids: r.done.slice(i, i + 200) }).catch(() => undefined);
    }
    const applied = await registerAll(Array.isArray(r.metas) ? r.metas : []);
    return { applied, removed: Array.isArray(r.removed) ? r.removed.length : 0, peers: Number(r.peers_added) || 0, waiting: Array.isArray(box.waiting) ? box.waiting : [], behind: box.behind === true };
  })().finally(() => { syncing.delete(member); });
  syncing.set(member, job);
  return job;
}
