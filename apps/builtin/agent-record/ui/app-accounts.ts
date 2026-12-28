// app-accounts.ts — 「에이전트」 설정의 «바깥 앱 계정» 칸(#6818). 켜진 바깥 앱마다 이 에이전트가 어느 계정으로 쓰는지 보이고, 책임자와 관리자가 에이전트의 이름으로 연결하고 끊는다.
//  서버는 src/capabilities/agent-accounts.ts — 열쇠 값은 넣을 때 말고는 오가지 않는다. 볼 수 없는 사람(403)과 이 기능이 없는 서버(404)에서는 칸을 숨긴다.
//  로그인은 새 창에서 끝난다. 끝났다는 신호(BroadcastChannel)나 이 창으로 돌아온 때에 다시 읽는다.
import { api, CRED_KINDS, LOGIN_SERVICES, svcTokenForm } from '@lively/shell';
import { confirmDialog, el, overlay, replaceKids, svcTile, toast } from '@lively/ui';
import { ACCOUNTS_ABOUT, accountButtons, accountRows, dropAsk, loginAsk, type AppAccount } from './app-accounts-model.js';
import { dot, empty, errText, head, send, tile } from './atoms.js';

export function appAccountsTile(key: string, name: string): HTMLElement {
  const base = `/api/ui/record/agents/${encodeURIComponent(key)}/accounts`, slot = el('div', {}, el('p', { class: 'ag-mute' }, '읽는 중이에요.')) as HTMLElement;
  let stop: (() => void) | null = null;
  /** 로그인 창이 끝났는지 — 끝났다는 신호나 이 창으로 돌아온 때에 다시 읽는다. 다른 창에서 끝낸 뒤 늦게 돌아와도 되게 칸이 화면에 있는 동안 듣는다. */
  const listen = (): void => {
    stop?.();
    const again = (): void => { if (!box.isConnected) stop?.(); else void draw(); };
    let bc: BroadcastChannel | null = null;
    try { bc = new BroadcastChannel('lively-connect'); bc.onmessage = again; } catch { /* 없는 브라우저 — 돌아온 때로 안다 */ }
    window.addEventListener('focus', again);
    stop = () => { bc?.close(); window.removeEventListener('focus', again); stop = null; };
  };
  const login = async (x: AppAccount, app: string, b: HTMLButtonElement): Promise<void> => {
    const ask = loginAsk(app, name);
    if (!(await confirmDialog({ ...ask, confirmText: '로그인 창 열기', cancelText: '취소' }))) return;
    b.disabled = true;
    try {
      const r = await api(`${base}/connect`, { method: 'POST', body: JSON.stringify({ kind: x.kind, scope_key: x.scope_key }) }) as { authorized?: boolean; authorization_url?: string };
      if (r.authorized) { toast('이미 연결되어 있어요'); await draw(); return; }
      const url = String(r.authorization_url ?? '');
      if (!/^https?:\/\//.test(url)) throw new Error('로그인 주소를 받지 못했어요');
      listen();
      window.open(url, '_blank', 'noopener');
      toast('새 창에서 로그인을 마치면 여기가 바뀌어요');
      //  창이 막혔는지는 알 수 없다(noopener) — 다시 열 길을 그 줄 아래에 둔다. 목록을 다시 읽으면 사라진다.
      b.closest('.ag-out')?.after(el('p', { class: 'ag-mute' }, el('a', { href: url, target: '_blank', rel: 'noopener' }, '창이 열리지 않았으면 여기를 누르세요')));
    } catch (e) { toast('연결하지 못했어요. ' + errText(e), true); } finally { b.disabled = false; }
  };
  const typeKey = (x: AppAccount, app: string): void => {
    const body = el('div', {}) as HTMLElement, back = overlay(`${name}의 ${app} 토큰`, body) as HTMLElement;
    //  넣은 토큰이 통하지 않으면 그 자리에서 말한다 — 넣기는 했으므로 목록은 바뀐다.
    replaceKids(body, svcTokenForm(x.kind, (seen?: { ok?: boolean | null; message?: string }) => { back.remove(); if (seen?.ok === false) toast(`입력한 값을 저장했지만 확인하지 못했어요. ${seen.message ?? ''}`.trim(), true); void draw(); }, false, { path: `${base}/key`, scope_key: x.scope_key }));
  };
  const drop = (x: AppAccount, app: string, how: string | null): HTMLElement => {
    const b = el('button', { class: 'ag-btn', type: 'button', 'aria-label': `${app} ${how ? `${how} ` : ''}계정 끊기` }, '끊기') as HTMLButtonElement;
    b.addEventListener('click', async () => {
      const ask = dropAsk(x, app, name);
      if (await confirmDialog({ ...ask, danger: true, confirmText: '끊기', cancelText: '취소' })) void send(b, `${base}/disconnect`, { kind: x.kind, scope_key: x.scope_key }, '끊었어요', () => void draw());
    });
    return b;
  };
  const draw = async (): Promise<void> => {
    let d: { accounts?: AppAccount[]; encryption_ready?: boolean };
    try { d = await api(base); }
    catch (e) { if ([403, 404].includes(Number((e as { status?: number } | null)?.status))) box.hidden = true; else { box.hidden = false; replaceKids(slot, el('p', { class: 'ag-mute' }, errText(e))); } return; }
    box.hidden = false;
    const rows = accountRows(d.accounts ?? [], LOGIN_SERVICES, CRED_KINDS), ready = d.encryption_ready !== false;
    replaceKids(slot, ready ? null : el('p', { class: 'ag-mute' }, '이 워크스페이스는 계정을 암호로 저장할 준비가 되지 않아 연결할 수 없어요. 관리자가 서버에 CONNECTOR_SECRET_KEY를 정해야 해요.'),
      rows.length ? el('div', { class: 'ag-list' }, rows.map(({ x, key: mark, label, how, line }) => {
        const can = accountButtons(x), add = can.add ? el('button', { class: 'ag-btn', type: 'button', 'aria-label': `${label} ${can.add === '바꾸기' ? '토큰 바꾸기' : can.add}`, ...(ready ? {} : { disabled: 'true' }) }, can.add) as HTMLButtonElement : null;
        add?.addEventListener('click', () => { if (x.server) void login(x, label, add); else typeKey(x, label); });
        return el('div', { class: 'ag-li ag-out' }, svcTile(mark, label, line.tone !== 'off'), el('span', {}, el('strong', {}, how ? `${label} · ${how}` : label), el('small', {}, dot(line.tone), line.text)), el('div', { class: 'ag-out-b' }, can.drop ? drop(x, label, how) : null, add));
      })) : empty('켜 둔 바깥 앱이 없어요. 관리자가 [AI 도구]에서 켜면 여기에 보여요.'));
  };
  const box = tile('', head('바깥 앱 계정', 'link', ''), el('p', { class: 'ag-mute' }, ACCOUNTS_ABOUT), slot);
  box.hidden = true;   // 볼 수 있는 사람인지 알기 전에는 보이지 않는다
  void draw();
  return box;
}
