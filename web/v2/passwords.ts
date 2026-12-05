// 암호 관리(#5918) — 셸이 직접 그리는 내장 앱(#/passwords). 사이트 로그인 칸(아이디 · 비밀번호 · 일회용 번호 씨앗)을 두고,
//  AI 는 이름만 보고 «넣어 줘» 를 부탁한다(vault_list · browser_fill_secret). 값은 이 컴퓨터의 열쇠로만 열린다(desktop/main/vault-device.mjs).
//
//  화면 셋(한 화면의 보기): [칸] 내 것 · 팀 공용 · [기록] AI 가 쓴 기록 · [기기] 값을 받을 컴퓨터.
//  읽기와 쓰기를 가른다: 목록 줄은 읽기만(이름 · 사이트 · 아이디 · 들어 있는 칸 · AI 규칙), 고치기는 [고치기] 창에서.
//  ⚠ 모든 요청은 사람 문(src/vault/gate.ts)을 지난다 — 웹 로그인 세션이거나, 등록된 이 컴퓨터의 서명(x-lively-vault-sig)이 실린 것만.
//   데스크톱 앱이면 화면이 메인에 서명을 받아 싣는다(vapi). 서명 열쇠는 메인 밖으로 나오지 않는다.
import { api, el, loadPeopleAvatars, personDisplayName, relTime, secretInput, toast } from '../core.js';
import { confirmDialog, copyText, field, overlay } from '../ui-primitives.js';

type Field = 'username' | 'password' | 'otp';
type Policy = 'always' | 'ask' | 'never';
interface Item {
  id: string; owner: string; title: string; hosts: string[]; ai_policy: Policy; note: string | null; fields: Field[];
  username: string | null; updated_at: string | null; last_used_at: string | null; updated_by: string | null;
}
interface Device { id: string; key_id: string; label: string; created_at: string | null; last_seen_at: string | null; revoked_at: string | null }
interface Team { id: number; name: string }
interface VState { me: string; via: string; this_device: string | null; teams: Team[]; items: Item[]; devices: Device[] }
interface Use { id: number; item_id: string; item_title: string | null; member_id: string; session_id: string | null; field: Field; host: string | null; outcome: string; reason: string | null; at: string | null }

const POLICY_LABEL: Record<Policy, string> = { always: '항상', ask: '매번 묻기', never: '안 됨' };
const POLICY_HELP: Record<Policy, string> = {
  always: 'AI 가 부탁하면 바로 넣습니다(칸에 적힌 사이트에서만).',
  ask: '넣기 전에 데스크톱 앱이 묻습니다 — [넣기]를 눌러야 넣습니다.',
  never: 'AI 는 이 칸을 쓸 수 없습니다. 사람이 직접 넣습니다.',
};
const FIELD_LABEL: Record<Field, string> = { username: '아이디', password: '비밀번호', otp: '일회용 번호' };
const OUTCOME_LABEL: Record<string, string> = { sent: '보냄', filled: '넣음', declined: '사람이 거절', refused: '막힘', failed: '실패' };

interface BrowserVault {
  identity: () => Promise<{ ok: boolean; key_id?: string; enc_pub?: string; sign_pub?: string; label?: string; error?: string }>;
  sign: (a: Record<string, unknown>) => Promise<{ ok: boolean; sig?: string; key_id?: string; error?: string }>;
}
const vaultBridge = (): BrowserVault | null =>
  ((window as unknown as { livelyDesktop?: { browserVault?: BrowserVault | null } }).livelyDesktop?.browserVault) || null;

async function sha256Hex(text: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 사람 문을 지나는 요청 — 데스크톱 앱이면 이 컴퓨터의 서명을 싣는다(경로는 쿼리 없이 · 본문은 보내는 글 그대로). */
async function vapi(path: string, method: 'GET' | 'POST' = 'GET', body?: unknown): Promise<any> {
  const text = method === 'GET' ? '' : JSON.stringify(body ?? {});
  const headers: Record<string, string> = {};
  const v = vaultBridge();
  if (v) {
    try {
      const ts = Date.now();
      const r = await v.sign({ kind: 'request', method, path: path.replace(/\?.*$/, ''), ts, body_sha: await sha256Hex(text) });
      if (r?.ok && r.sig && r.key_id) headers['x-lively-vault-sig'] = `${r.key_id}.${ts}.${r.sig}`;
    } catch { /* 서명 없이 — 웹 로그인 세션이면 그대로 지난다 */ }
  }
  return api(path, method === 'GET' ? { headers } : { method, headers, body: text });
}

const ui = { view: 'items' as 'items' | 'uses' | 'devices', q: '' };

/** DOM 의 append · replaceChildren 은 null 을 글자 «null» 로 넣는다(el() 과 달리) — 빈 자리는 여기서 뺀다. */
const kids = (...xs: Array<Node | string | null | undefined | false>): Array<Node | string> =>
  xs.filter((x): x is Node | string => x !== null && x !== undefined && x !== false);

export async function renderPasswords(host: HTMLElement): Promise<void> {
  host.replaceChildren(el('div', { class: 'pw-page' }, el('p', { class: 'pw-muted', text: '불러오는 중…' })));
  let st: VState;
  try { st = await vapi('/api/ui/vault/state'); }
  catch (e) {
    const msg = (e as Error)?.message || String(e);
    host.replaceChildren(el('div', { class: 'pw-page' }, head(), el('div', { class: 'pw-empty' },
      el('p', { text: msg }),
      el('p', { class: 'pw-muted', text: '암호 관리는 사람만 엽니다 — 웹에 로그인한 화면이나, 이 컴퓨터를 등록한 데스크톱 앱에서 여세요.' }),
      vaultBridge() ? registerButton(null, () => renderPasswords(host)) : null)));
    return;
  }
  void loadPeopleAvatars();
  const page = el('div', { class: 'pw-page' });
  const tabs = el('div', { class: 'pw-tabs', role: 'tablist', 'aria-label': '암호 관리 보기' });
  const body = el('div', { class: 'pw-body' });
  const views: Array<[typeof ui.view, string]> = [['items', `칸 ${st.items.length}`], ['uses', '기록'], ['devices', `기기 ${st.devices.filter((d) => !d.revoked_at).length}`]];
  for (const [k, label] of views) {
    const b = el('button', { class: 'pw-tab' + (ui.view === k ? ' on' : ''), role: 'tab', 'aria-selected': String(ui.view === k), text: label });
    b.addEventListener('click', () => { ui.view = k; void renderPasswords(host); });
    tabs.append(b);
  }
  page.append(...kids(head(), deviceBanner(st, () => renderPasswords(host)), tabs, body));
  host.replaceChildren(page);
  const again = () => renderPasswords(host);
  if (ui.view === 'items') renderItems(body, st, again);
  else if (ui.view === 'uses') await renderUses(body, st);
  else renderDevices(body, st, again);
}

function head(): HTMLElement {
  return el('div', { class: 'pw-head' },
    el('h1', { class: 'pw-title', text: '암호 관리' }),
    el('p', { class: 'pw-muted', text: 'AI 는 칸 이름만 보고 로그인 값을 넣어 달라고 합니다. 값은 등록한 이 컴퓨터 안에서만 열리고, 칸에 적은 사이트에만 들어갑니다.' }));
}

/** 이 컴퓨터가 아직 등록 전이면 맨 위에 한 줄 — 등록해야 AI 가 넣을 수 있다. */
function deviceBanner(st: VState, again: () => void): HTMLElement | null {
  const active = st.devices.filter((d) => !d.revoked_at);
  if (!vaultBridge()) {
    return active.length ? null : el('div', { class: 'pw-banner' }, el('span', { text: '값을 받을 컴퓨터가 없습니다 — 라이블리 데스크톱 앱의 [암호 관리] ▸ [기기]에서 그 컴퓨터를 등록하세요.' }));
  }
  if (st.this_device) return null;
  return el('div', { class: 'pw-banner' },
    el('span', { text: '이 컴퓨터는 아직 등록 전입니다 — 등록해야 AI 가 이 컴퓨터의 웹 칸에서 값을 넣을 수 있습니다.' }),
    registerButton(st.me, again));
}

function registerButton(me: string | null, again: () => void): HTMLElement {
  const b = el('button', { class: 'btn btn-primary btn-sm', text: '이 컴퓨터 등록' }) as HTMLButtonElement;
  b.addEventListener('click', async () => {
    const v = vaultBridge();
    if (!v) return;
    b.disabled = true;
    try {
      const id = await v.identity();
      if (!id?.ok) throw new Error(id?.error || '이 컴퓨터의 열쇠를 만들지 못했습니다');
      const member = me || (await api('/api/ui/me/whoami').catch(() => null))?.member_id || '';
      if (!member) throw new Error('내 계정을 알지 못했습니다 — 다시 로그인해 주세요');
      const ts = Date.now();
      const s = await v.sign({ kind: 'register', member, ts });
      if (!s?.ok || !s.sig) throw new Error(s?.error || '서명하지 못했습니다');
      const r = await vapi('/api/ui/vault/devices', 'POST', { label: id.label, enc_pub: id.enc_pub, sign_pub: id.sign_pub, ts, proof: s.sig });
      toast(r?.existed ? '이미 등록된 컴퓨터입니다' : '이 컴퓨터를 등록했습니다');
      again();
    } catch (e) { toast((e as Error)?.message || String(e), true); b.disabled = false; }
  });
  return b;
}

// ── 칸 ─────────────────────────────────────────────────────────────────────────────

function renderItems(body: HTMLElement, st: VState, again: () => void): void {
  const search = el('input', { type: 'search', class: 'pw-search', placeholder: '이름 · 사이트 · 아이디로 찾기', 'aria-label': '칸 찾기', value: ui.q }) as HTMLInputElement;
  const add = el('button', { class: 'btn btn-primary btn-sm', text: '새 칸' });
  add.addEventListener('click', () => openEditor(st, null, again));
  const list = el('div', { class: 'pw-list' });
  const paint = (): void => {
    const q = ui.q.trim().toLowerCase();
    const hit = (i: Item) => !q || i.title.toLowerCase().includes(q) || i.hosts.some((h) => h.includes(q)) || String(i.username || '').toLowerCase().includes(q);
    const groups: Array<[string, Item[]]> = [['나', st.items.filter((i) => i.owner === `member:${st.me}` && hit(i))]];
    for (const t of st.teams) groups.push([`팀 ${t.name}`, st.items.filter((i) => i.owner === `team:${t.id}` && hit(i))]);
    list.replaceChildren();
    if (!st.items.length) {
      list.append(el('div', { class: 'pw-empty' },
        el('p', { text: '아직 칸이 없습니다.' }),
        el('p', { class: 'pw-muted', text: '[새 칸]으로 사이트 로그인을 넣어 두면, AI 가 로그인 화면에서 이름으로 넣어 달라고 부탁합니다. 넣을지는 칸마다 정합니다(항상 · 매번 묻기 · 안 됨).' })));
      return;
    }
    for (const [label, items] of groups) {
      if (!items.length && label !== '나') continue;
      list.append(el('h2', { class: 'pw-group', text: `${label} · ${items.length}` }));
      if (!items.length) { list.append(el('p', { class: 'pw-muted pw-pad', text: q ? '찾는 칸이 없습니다.' : '내 칸이 없습니다.' })); continue; }
      for (const it of items) list.append(itemRow(it, st, again));
    }
  };
  search.addEventListener('input', () => { ui.q = search.value; paint(); });
  body.replaceChildren(el('div', { class: 'pw-tools' }, search, add), list);
  paint();
}

function itemRow(it: Item, st: VState, again: () => void): HTMLElement {
  const row = el('button', { class: 'pw-row', type: 'button', 'aria-label': `${it.title} 열기` },
    el('span', { class: 'pw-row-main' },
      el('span', { class: 'pw-row-title', text: it.title }),
      el('span', { class: 'pw-row-sub', text: [it.hosts.join(' · '), it.username || ''].filter(Boolean).join('  —  ') })),
    el('span', { class: 'pw-row-fields', text: it.fields.map((f) => FIELD_LABEL[f]).join(' · ') }),
    el('span', { class: 'pw-pill pw-pol-' + it.ai_policy, title: POLICY_HELP[it.ai_policy], text: 'AI ' + POLICY_LABEL[it.ai_policy] }),
    el('span', { class: 'pw-row-when', text: it.last_used_at ? `${relTime(it.last_used_at)} 사용` : '' }));
  row.addEventListener('click', () => openDetail(it, st, again));
  return row;
}

/** 칸 하나 — 읽기 창. 값은 [보기]를 눌러야 받아 오고(사람 문), 잠시 뒤 다시 가린다. */
function openDetail(it: Item, st: VState, again: () => void): void {
  const lines = el('div', { class: 'pw-detail' });
  const valueLine = (f: Field): HTMLElement => {
    const out = el('code', { class: 'pw-val', text: f === 'username' ? (it.username || '') : '••••••••' });
    const show = el('button', { class: 'btn btn-ghost btn-sm', text: f === 'otp' ? '지금 번호' : '보기' }) as HTMLButtonElement;
    const copy = el('button', { class: 'btn btn-ghost btn-sm', text: '복사' });
    const reveal = async (): Promise<string | null> => {
      try { const r = await vapi(`/api/ui/vault/items/${encodeURIComponent(it.id)}/reveal`, 'POST', { field: f }); return String(r?.value ?? ''); }
      catch (e) { toast((e as Error)?.message || String(e), true); return null; }
    };
    const showLabel = f === 'otp' ? '지금 번호' : '보기';
    let hideTimer: ReturnType<typeof setTimeout> | null = null;
    const mask = (): void => {
      if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
      out.textContent = '••••••••'; show.textContent = showLabel;
    };
    show.addEventListener('click', async () => {
      if (hideTimer) { mask(); return; }   // 보이는 중이면 [가리기]
      const v = await reveal();
      if (v === null) return;
      out.textContent = v; show.textContent = '가리기';
      hideTimer = setTimeout(() => { if (out.isConnected) mask(); }, 20_000);   // 20초 뒤 저절로 가린다
    });
    copy.addEventListener('click', async () => {
      const v = f === 'username' && it.username ? it.username : await reveal();
      if (v === null) return;
      toast((await copyText(v)) ? `${FIELD_LABEL[f]} 복사됨` : '복사하지 못했습니다', !v);
    });
    return el('div', { class: 'pw-kv' }, el('span', { class: 'pw-k', text: FIELD_LABEL[f] }), out, f === 'username' ? null : show, copy);
  };
  const owner = it.owner.startsWith('team:') ? `팀 ${st.teams.find((t) => `team:${t.id}` === it.owner)?.name || it.owner}` : '나';
  lines.append(...kids(
    el('div', { class: 'pw-kv' }, el('span', { class: 'pw-k', text: '사이트' }), el('span', { text: it.hosts.join(' · ') })),
    el('div', { class: 'pw-kv' }, el('span', { class: 'pw-k', text: '누구 것' }), el('span', { text: owner })),
    el('div', { class: 'pw-kv' }, el('span', { class: 'pw-k', text: 'AI 규칙' }), el('span', { text: `${POLICY_LABEL[it.ai_policy]} — ${POLICY_HELP[it.ai_policy]}` })),
    ...it.fields.map(valueLine),
    it.note ? el('div', { class: 'pw-kv' }, el('span', { class: 'pw-k', text: '메모' }), el('span', { text: it.note })) : null,
    el('div', { class: 'pw-kv' }, el('span', { class: 'pw-k', text: '고친 때' }), el('span', { text: it.updated_at ? `${relTime(it.updated_at)} · ${personDisplayName(it.updated_by || '') || it.updated_by || ''}` : '' }))));
  const edit = el('button', { class: 'btn btn-primary btn-sm', text: '고치기' });
  const del = el('button', { class: 'btn btn-ghost btn-sm pw-danger', text: '지우기' });
  const ov = overlay(it.title, lines, el('div', { class: 'pw-actions' }, edit, del));
  edit.addEventListener('click', () => { ov.remove(); openEditor(st, it, again); });
  del.addEventListener('click', async () => {
    if (!(await confirmDialog({ title: `«${it.title}» 칸을 지울까요?`, message: '값은 되돌릴 수 없습니다. AI 가 쓴 기록은 남습니다.', confirmText: '지우기', danger: true }))) return;
    try { await vapi(`/api/ui/vault/items/${encodeURIComponent(it.id)}/delete`, 'POST', {}); ov.remove(); toast('지웠습니다'); again(); }
    catch (e) { toast((e as Error)?.message || String(e), true); }
  });
}

/** 만들기 · 고치기 창. 고칠 때 비밀번호 · 씨앗 칸을 비워 두면 그대로 둔다(지우려면 [지우기] 표시). */
function openEditor(st: VState, it: Item | null, again: () => void): void {
  const title = el('input', { class: 'pw-in', value: it?.title || '', placeholder: '예: 깃허브 회사 계정', maxlength: '120' }) as HTMLInputElement;
  const hosts = el('input', { class: 'pw-in', value: it?.hosts.join(', ') || '', placeholder: '예: github.com  (아래 주소까지: .google.com)' }) as HTMLInputElement;
  const user = el('input', { class: 'pw-in', value: it?.username || '', autocomplete: 'off', spellcheck: 'false', placeholder: '아이디 · 이메일' }) as HTMLInputElement;
  const pass = secretInput({ class: 'pw-in', placeholder: it?.fields.includes('password') ? '비워 두면 그대로' : '비밀번호' });
  const otp = secretInput({ class: 'pw-in', placeholder: it?.fields.includes('otp') ? '비워 두면 그대로' : 'base32 글 또는 otpauth:// 주소(선택)' });
  const note = el('textarea', { class: 'pw-in', rows: '2', placeholder: '메모(선택) — AI 에게는 보이지 않습니다' }) as HTMLTextAreaElement;
  note.value = it?.note || '';
  const clearPass = el('label', { class: 'pw-check' }, el('input', { type: 'checkbox' }), el('span', { text: '비밀번호 지우기' }));
  const clearOtp = el('label', { class: 'pw-check' }, el('input', { type: 'checkbox' }), el('span', { text: '일회용 번호 지우기' }));
  let policy: Policy = it?.ai_policy || 'ask';
  const pol = el('div', { class: 'pw-radio', role: 'radiogroup', 'aria-label': 'AI 규칙' });
  const paintPol = (): void => {
    pol.replaceChildren(...(['always', 'ask', 'never'] as Policy[]).map((p) => {
      const b = el('button', { type: 'button', class: 'pw-opt' + (p === policy ? ' on' : ''), role: 'radio', 'aria-checked': String(p === policy) },
        el('b', { text: POLICY_LABEL[p] }), el('span', { text: POLICY_HELP[p] }));
      b.addEventListener('click', () => { policy = p; paintPol(); });
      return b;
    }));
  };
  paintPol();
  const scope = el('select', { class: 'pw-in' }, el('option', { value: 'me', text: '나만' }),
    ...st.teams.map((t) => el('option', { value: `team:${t.id}`, text: `팀 ${t.name} — 팀원 모두(그들의 AI 도 각자의 컴퓨터로)` }))) as HTMLSelectElement;
  const save = el('button', { class: 'btn btn-primary btn-sm', text: it ? '저장' : '만들기' }) as HTMLButtonElement;
  const ov = overlay(it ? `«${it.title}» 고치기` : '새 칸',
    field('이름', title), field('사이트', hosts),
    it ? null : field('누구 것', scope),
    field('아이디', user), field('비밀번호', pass), it?.fields.includes('password') ? clearPass : null,
    field('일회용 번호 씨앗', otp), it?.fields.includes('otp') ? clearOtp : null,
    field('AI 규칙', pol), field('메모', note),
    el('p', { class: 'pw-muted', text: '사이트는 https 주소(기본 포트)에서만 넣습니다. 앞에 점(.)을 붙이면 그 아래 주소까지 넣습니다(예: .google.com → accounts.google.com). 그 아래에 누구나 글 · 페이지를 올리는 주소가 있는 사이트라면 점 없이 로그인 주소를 정확히 적으세요.' }),
    el('div', { class: 'pw-actions' }, save));
  save.addEventListener('click', async () => {
    const b: Record<string, unknown> = { title: title.value, hosts: hosts.value, username: user.value, note: note.value, ai_policy: policy };
    if (pass.value) b.password = pass.value; else if ((clearPass.querySelector('input') as HTMLInputElement).checked) b.password = null;
    if (otp.value) b.otp = otp.value; else if ((clearOtp.querySelector('input') as HTMLInputElement).checked) b.otp = null;
    if (!it) b.scope = scope.value;
    save.disabled = true;
    try {
      if (it) await vapi(`/api/ui/vault/items/${encodeURIComponent(it.id)}`, 'POST', b);
      else await vapi('/api/ui/vault/items', 'POST', b);
      pass.value = ''; otp.value = '';
      ov.remove(); toast(it ? '저장했습니다' : '만들었습니다'); again();
    } catch (e) { toast((e as Error)?.message || String(e), true); save.disabled = false; }
  });
  setTimeout(() => title.focus(), 0);
}

// ── 기록 ────────────────────────────────────────────────────────────────────────────

async function renderUses(body: HTMLElement, st: VState): Promise<void> {
  body.replaceChildren(el('p', { class: 'pw-muted', text: '불러오는 중…' }));
  let uses: Use[] = [];
  try { uses = (await vapi('/api/ui/vault/uses?limit=300')).uses || []; }
  catch (e) { body.replaceChildren(el('p', { class: 'pw-muted', text: (e as Error)?.message || String(e) })); return; }
  if (!uses.length) { body.replaceChildren(el('div', { class: 'pw-empty' }, el('p', { text: 'AI 가 아직 칸을 쓴 적이 없습니다.' }))); return; }
  const tbl = el('table', { class: 'pw-uses' },
    el('thead', {}, el('tr', {}, ...['때', '칸', '넣으려던 것', '누구의 AI', '사이트', '결과'].map((h) => el('th', { text: h })))),
    el('tbody', {}, ...uses.map((u) => el('tr', { class: 'pw-out-' + u.outcome },
      el('td', { text: u.at ? relTime(u.at) : '' , title: u.at || '' }),
      el('td', { text: u.item_title || '(지운 칸)' }),
      el('td', { text: FIELD_LABEL[u.field] || u.field }),
      el('td', { text: u.member_id === st.me ? '나' : (personDisplayName(u.member_id) || u.member_id) }),
      el('td', { text: u.host || '' }),
      el('td', { title: u.reason || '', text: (OUTCOME_LABEL[u.outcome] || u.outcome) + (u.reason && u.outcome !== 'filled' ? ` — ${u.reason}` : '') })))));
  body.replaceChildren(el('p', { class: 'pw-muted', text: '값은 기록에 남지 않습니다. 90일이 지난 기록은 지웁니다.' }), tbl);
}

// ── 기기 ────────────────────────────────────────────────────────────────────────────

function renderDevices(body: HTMLElement, st: VState, again: () => void): void {
  const rows = st.devices.map((d) => {
    const mine = st.this_device === d.key_id;
    const cut = el('button', { class: 'btn btn-ghost btn-sm pw-danger', text: '끊기' });
    cut.addEventListener('click', async () => {
      if (!(await confirmDialog({ title: `«${d.label}» 를 끊을까요?`, message: '그 컴퓨터로는 더 이상 값을 보내지 않습니다. 다시 쓰려면 그 컴퓨터에서 다시 등록합니다.', confirmText: '끊기', danger: true }))) return;
      try { await vapi(`/api/ui/vault/devices/${encodeURIComponent(d.id)}/revoke`, 'POST', {}); toast('끊었습니다'); again(); }
      catch (e) { toast((e as Error)?.message || String(e), true); }
    });
    return el('div', { class: 'pw-dev' + (d.revoked_at ? ' off' : '') },
      el('span', { class: 'pw-row-main' },
        el('span', { class: 'pw-row-title', text: d.label + (mine ? ' (이 컴퓨터)' : '') }),
        el('span', { class: 'pw-row-sub', text: `등록 ${d.created_at ? relTime(d.created_at) : ''}` + (d.last_seen_at ? ` · 마지막 ${relTime(d.last_seen_at)}` : '') + (d.revoked_at ? ` · 끊음 ${relTime(d.revoked_at)}` : '') })),
      d.revoked_at ? null : cut);
  });
  body.replaceChildren(...kids(
    el('p', { class: 'pw-muted', text: '값은 여기 있는 컴퓨터 앞으로만 잠가 보냅니다. 열쇠는 각 컴퓨터의 키체인에 있습니다. 모르는 컴퓨터가 보이면 바로 끊으세요.' }),
    vaultBridge() && !st.this_device ? el('div', { class: 'pw-tools' }, registerButton(st.me, again)) : null,
    rows.length ? el('div', { class: 'pw-list' }, ...rows) : el('div', { class: 'pw-empty' }, el('p', { text: '등록한 컴퓨터가 없습니다.' }))));
}
