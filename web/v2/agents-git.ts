// v2/agents-git.ts — 「에이전트」 설정의 «코드 저장소 자격» 칸(#6666). 이 에이전트가 레포를 받고 올릴 때 쓰는 자격을 책임자와 관리자가 넣고 지운다.
//  에이전트는 셸을 쓰므로, 여기 넣은 자격은 이 에이전트에게 일을 맡길 수 있는 사람이 간접으로 쓰는 것과 같다. 그래서 내 토큰 대신 그 레포에만 되는 것을 넣게 안내한다.
//  토큰은 다시 보여 주지 않는다. 볼 수 없는 사람(403)과 이 기능이 없는 서버(404)에서는 칸을 숨긴다.
import { api, el, replaceKids, secretInput, secretRow, toast } from '../core.js';
import { confirmDialog, copyButton } from '../ui-primitives.js';
import { deployKeyHow, GIT_KIND_LABEL, gitAskError, gitHostOf, nodeGitNote, replaceNote, tokenHow, type GitCred, type GitKind } from '../lib/agents-git.js';
import { dayLabel } from '../lib/agents-model.js';
import { empty, errText, head, lab, sel, send, tile, who } from './agents-atoms.js';

export function gitTile(key: string, run?: Parameters<typeof nodeGitNote>[0]): HTMLElement {
  const base = `/api/ui/record/agents/${encodeURIComponent(key)}/git-credential`, slot = el('div', {}, el('p', { class: 'ag-mute' }, '읽는 중이에요.')) as HTMLElement;
  const row = (c: GitCred): HTMLElement => {
    const del = el('button', { class: 'ag-btn', type: 'button' }, '지우기') as HTMLButtonElement;
    del.addEventListener('click', async () => {
      if (!(await confirmDialog({ title: `${c.host} 자격을 지울까요?`, danger: true, confirmText: '지우기', cancelText: '취소', message: `다음 일부터 이 에이전트가 ${c.host}의 비공개 레포를 받거나 올리지 못해요. ${c.kind === 'ssh' ? '레포에 등록한 공개키' : '발급한 토큰'}도 그쪽에서 지워 주세요.` }))) return;
      void send(del, `${base}/delete`, { host: c.host }, '지웠어요', () => void draw());
    });
    const by = [GIT_KIND_LABEL[c.kind], c.label, c.created_by ? `${who(c.created_by)} 님이 넣음` : null, c.created_at ? dayLabel(c.created_at) : null, c.last_used_at ? `마지막으로 쓴 날 ${dayLabel(c.last_used_at)}` : null].filter(Boolean).join(' · ');
    return el('div', { class: 'ag-git' }, el('div', { class: 'ag-li' }, el('span', {}, el('strong', {}, c.host), el('small', {}, by)), del),
      c.kind === 'ssh' && c.ssh_public_key ? el('div', { class: 'ag-git-k' }, el('code', {}, c.ssh_public_key), copyButton(() => c.ssh_public_key, '공개키 복사'), el('p', { class: 'ag-mute' }, deployKeyHow(c.host))) : null);
  };
  const adder = (creds: GitCred[], ready: boolean): HTMLElement => {
    if (!ready) return el('p', { class: 'ag-mute' }, '이 워크스페이스는 자격을 암호로 저장할 준비가 되지 않아 넣을 수 없어요. 관리자가 서버에 CONNECTOR_SECRET_KEY를 정해야 해요.');
    const kind = sel([{ value: 'ssh', label: '레포 하나 — 키를 만들어 드려요' }, { value: 'https', label: '레포 여럿 — 토큰을 넣어요' }], 'ssh', '자격의 종류');
    const host = el('input', { class: 'ag-in', value: 'github.com', placeholder: 'github.com', 'aria-label': '저장소 주소' }) as HTMLInputElement;
    const name = el('input', { class: 'ag-in', placeholder: 'GitHub이면 비워 두세요', 'aria-label': '사용자 이름', autocomplete: 'off' }) as HTMLInputElement, token = secretInput({ placeholder: '토큰' }) as HTMLInputElement;
    const more = el('div', { class: 'ag-f-row' }, lab('사용자 이름(선택)', name), el('div', { class: 'ag-f' }, el('span', {}, '토큰'), secretRow(token))) as HTMLElement, note = el('p', { class: 'ag-mute' }) as HTMLElement;
    const add = el('button', { class: 'ag-btn primary', type: 'button' }) as HTMLButtonElement;
    const paint = (): void => {
      const https = kind.value === 'https', h = gitHostOf(host.value) ?? ''; more.hidden = !https;
      add.textContent = https ? '토큰 넣기' : '키 만들기';
      note.textContent = https ? tokenHow(h) : '키를 만들면 공개키를 보여 드려요. 그것을 레포에 등록하면 돼요. GitHub은 키 하나를 레포 하나에만 등록할 수 있어요.';
    };
    kind.addEventListener('change', paint); host.addEventListener('input', paint); paint();
    add.addEventListener('click', async () => {
      const k = kind.value as GitKind, bad = gitAskError(k, host.value, token.value);
      if (bad) { toast(bad, true); return; }
      const h = gitHostOf(host.value)!, old = creds.find((c) => c.host === h);
      if (old && !(await confirmDialog({ title: `${h}의 자격을 바꿀까요?`, danger: true, confirmText: '바꾸기', cancelText: '취소', message: replaceNote(old.kind) }))) return;
      void send(add, base, { kind: k, host: h, ...(k === 'https' ? { token: token.value.trim(), ...(name.value.trim() ? { username: name.value.trim() } : {}) } : {}) }, k === 'ssh' ? '키를 만들었어요. 공개키를 레포에 등록해 주세요' : '토큰을 넣었어요', () => void draw());
    });
    return el('div', { class: 'ag-acct-c' }, el('div', { class: 'ag-f-row' }, lab('자격의 종류', kind), lab('저장소 주소', host)), more, note, el('div', { class: 'ag-judge-f' }, add));
  };
  const draw = async (): Promise<void> => {
    let d: { credentials?: GitCred[]; encryption_ready?: boolean };
    try { d = await api(base); }
    catch (e) { if ([403, 404].includes(Number((e as { status?: number } | null)?.status))) box.hidden = true; else replaceKids(slot, el('p', { class: 'ag-mute' }, errText(e))); return; }
    const creds = d.credentials ?? []; box.hidden = false;
    replaceKids(slot, ...(creds.length ? creds.map(row) : [empty('넣은 자격이 없어요. 공개 레포는 자격 없이도 받을 수 있어요.')]), adder(creds, d.encryption_ready !== false));
  };
  const onNode = nodeGitNote(run);
  const box = tile('', head('코드 저장소 자격', 'cn-repo', ''),
    el('p', { class: 'ag-mute' }, '이 에이전트가 비공개 레포를 받고 고친 것을 올릴 때 써요. 이 에이전트에게 일을 맡길 수 있는 사람은 이 자격으로 되는 일을 모두 시킬 수 있어요. 그러니 내 계정의 토큰 대신, 필요한 레포에만 되는 것을 넣어 주세요. 앱이 부탁한 일에는 쓰이지 않아요.'),
    onNode ? el('p', { class: 'ag-mute' }, onNode) : null, slot);
  box.hidden = true;   // 볼 수 있는 사람인지 알기 전에는 보이지 않는다
  void draw();
  return box;
}
