// v2/browser-computer.ts — 이 컴퓨터를 브라우저 중계에 알리는 표시(#6211). 순수 판정만 둔다(DOM 없이 시험한다: scripts/browser-computer.test.mjs).
//
//  사람의 데스크톱 앱이 여러 컴퓨터(맥미니 · 맥북)에서 켜져 있으면 게이트웨이에 화면이 여럿 붙는다. 컴퓨터마다 브라우저 · 사이트 로그인이 따로라,
//  게이트웨이(src/browser/relay.ts)는 세션마다 «쓰는 컴퓨터» 를 기억하고 AI 는 컴퓨터를 이름으로 고른다. 그러려면 화면이 자기 컴퓨터를 알려야 한다:
//   · id — 이 앱(= 이 컴퓨터)의 고정 id. 화면을 다시 실어도 같아야 그 세션이 고른 컴퓨터로 곧바로 이어진다(화면 id 는 실을 때마다 바뀐다).
//     데스크톱 앱의 저장소(localStorage)는 그 컴퓨터의 앱 데이터 폴더에 있다 — 앱 한 벌 = 컴퓨터 하나.
//   · name — 사람이 읽는 이름(컴퓨터 이름). 암호 관리 열쇠 다리가 컴퓨터 이름을 준다(호스트 이름 — 서버의 [연결된 컴퓨터] 이름과 같다).
//   · node — 이 컴퓨터의 라이블리 노드 id(설정 다리 computer.state 가 준다). 이름이 없을 때 이름으로 쓴다.
//   · vault_key — 이 컴퓨터의 암호 관리 기기 열쇠 번호(공개 열쇠 지문 — 비밀 아님). 어느 로그인이 이 컴퓨터에만 있는지 서버가 맞춰 본다.

export const COMPUTER_STORE_KEY = 'lively.browser.computer';
/** 게이트웨이 COMPUTER_ID_RE(8~64자) 안에 드는 꼴 — 'c' + 난수. */
export const COMPUTER_ID_RE = /^c[A-Za-z0-9_-]{11,40}$/;

export interface ComputerMark { id: string; name?: string; node?: string; vault_key?: string }

/** 새 id — 'c' + 난수 16자(base36). */
export function newComputerId(rand: (n: number) => Uint8Array): string {
  return 'c' + Array.from(rand(16), (b) => (b % 36).toString(36)).join('');
}

/** 저장된 id 를 쓰고, 없거나 꼴이 틀리면 새로 짓는다 — save 면 저장해 두라는 뜻. */
export function computerIdFrom(stored: string | null | undefined, fresh: () => string): { id: string; save: boolean } {
  const s = typeof stored === 'string' ? stored.trim() : '';
  if (COMPUTER_ID_RE.test(s)) return { id: s, save: false };
  return { id: fresh(), save: true };
}

/** 스트림 주소에 붙일 쿼리 조각('&…' 로 시작 — 빈 값은 싣지 않는다). */
export function computerQuery(c: ComputerMark): string {
  const parts: Array<[string, string | undefined]> = [['computer', c.id], ['cname', c.name], ['node', c.node], ['vkey', c.vault_key]];
  return parts.filter(([, v]) => typeof v === 'string' && v !== '').map(([k, v]) => `&${k}=${encodeURIComponent(v as string)}`).join('');
}

/** 상태 보고에 실을 꼴 — 빈 칸은 뺀다. */
export function computerReport(c: ComputerMark): ComputerMark {
  return {
    id: c.id,
    ...(c.name ? { name: c.name } : {}),
    ...(c.node ? { node: c.node } : {}),
    ...(c.vault_key ? { vault_key: c.vault_key } : {}),
  };
}

/**
 * 다리가 준 값으로 표시를 고친다 — 바뀐 것이 있으면 true(상태를 다시 보고할 때).
 *  node: 설정 다리 computer.state().node.id · vault: 암호 관리 다리 identity() 의 { ok, key_id, label }.
 */
export function mergeComputer(c: ComputerMark, from: { node?: unknown; vault?: { ok?: unknown; key_id?: unknown; label?: unknown } | null }): boolean {
  let changed = false;
  const node = typeof from.node === 'string' && /^[a-z0-9][a-z0-9-]{1,63}$/.test(from.node) ? from.node : undefined;
  if (node && node !== c.node) { c.node = node; changed = true; }
  const v = from.vault;
  if (v && v.ok === true) {
    const key = typeof v.key_id === 'string' && /^[0-9a-f]{24}$/.test(v.key_id) ? v.key_id : undefined;
    if (key && key !== c.vault_key) { c.vault_key = key; changed = true; }
    const name = typeof v.label === 'string' ? v.label.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 60) : '';
    if (name && name !== c.name) { c.name = name; changed = true; }
  }
  return changed;
}
