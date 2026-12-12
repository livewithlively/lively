// v2/auto-folders.ts — 자동으로 가져올 폴더(#6065 · 2026-12-10 원준 «폴더 지정 · 새로 만들자 · 사용자 수준에서도 이해 가능하게»).
//
//  사람이 이 컴퓨터의 폴더 하나를 정해 두면, 데스크톱 앱이 켜져 있는 동안 그 폴더에 넣거나 고친 파일을 저절로 가져온다.
//   · 폴더 목록 · 고르기 창 · 폴더 지켜보기 · 파일 읽기는 데스크톱 앱(main)이 한다 — 웹 화면은 경로를 정하지 못한다(livelyDesktop.folders).
//     main 은 등록된 폴더 안의 파일만 읽어 준다(desktop/main/auto-folders.mjs).
//   · 올리기는 종전과 같은 백그라운드 올리기다(bg-upload — 개인 폴더 uploads/<폴더 이름>/…). 이미 올린 것(경로 · 크기 · 수정 시각)은
//     **읽기 전에** 거른다 — 그래서 고친 파일만 다시 올라가고, 앱을 다시 켜면 꺼져 있던 동안 바뀐 것을 따라잡는다.
//   · 한 번에 조금씩 읽는다(BATCH) — 앞 묶음이 다 올라간 뒤 다음 묶음을 읽는다(큰 폴더를 통째로 메모리에 올리지 않는다).
//  브라우저로 연 웹에는 이 길이 없다(autoFolders() 가 null) — 그 화면은 «앱에서 정할 수 있어요» 한 줄만 보인다.
import { wsKey } from '../lib/net.js';
import { state } from '../lib/state.js';
import { bgUploadKnown, bgUploadWhenIdle } from './bg-upload.js';
import { hubUploadAdd } from './hub-upload.js';

export interface AutoFolder { path: string; name: string; line?: string }
interface Bridge {
  list(ws: string): Promise<Array<{ path: string; name: string }>>;
  pick(ws: string): Promise<{ path: string; name: string } | null>;
  remove(ws: string, path: string): Promise<boolean>;
  scan(ws: string, path: string): Promise<{ files: Array<{ rel: string; size: number; mtime: number }>; truncated: boolean } | null>;
  read(ws: string, path: string, rel: string): Promise<ArrayBuffer | null>;
  onChange(cb: (e: { ws: string; path: string }) => void): () => void;
}
const BATCH = 20;

function bridge(): Bridge | null {
  const d = (window as unknown as { livelyDesktop?: { folders?: Bridge } }).livelyDesktop;
  return d && d.folders && typeof d.folders.list === 'function' ? d.folders : null;
}
/** 이 워크스페이스 · 사람의 열쇠 — 다른 워크스페이스에서 정한 폴더를 여기로 올리지 않는다. main 이 받는 꼴(영숫자 . _ : -)로 줄인다. */
function wsTag(): string {
  const raw = wsKey('af') + ':' + String((state.me && (state.me as { userId?: unknown }).userId) || '');
  return raw.replace(/[^A-Za-z0-9._:-]/g, '_').slice(0, 80);
}

const running = new Map<string, Promise<number>>();
const lines = new Map<string, string>();
const subs = new Set<() => void>();
const emit = (): void => { for (const fn of subs) { try { fn(); } catch (_) { /* 비치명 */ } } };

/** 폴더 하나를 따라잡는다 — 새 파일 · 고친 파일만 올린다. 돌려주는 값은 줄 세운 수. 같은 폴더를 겹쳐 돌리지 않는다(돌던 것이 끝나면 한 번 더). */
async function syncPath(b: Bridge, ws: string, path: string, name: string): Promise<number> {
  const scan = await b.scan(ws, path).catch(() => null);
  if (!scan) return 0;
  const want = scan.files.filter((f) => !bgUploadKnown(`${name}/${f.rel}`, f.size, f.mtime));
  let n = 0;
  for (let i = 0; i < want.length; i += BATCH) {
    const items: Array<{ file: File; rel: string }> = [];
    for (const f of want.slice(i, i + BATCH)) {
      const buf = await b.read(ws, path, f.rel).catch(() => null);
      if (!buf) continue;
      const base = f.rel.split('/').pop() || f.rel;
      items.push({ file: new File([buf], base, { lastModified: f.mtime }), rel: `${name}/${f.rel}` });
    }
    if (items.length) {
      n += hubUploadAdd(items);
      lines.set(path, `${(i + items.length).toLocaleString('ko-KR')}/${want.length.toLocaleString('ko-KR')}개 가져오는 중`); emit();
      await new Promise<void>((z) => bgUploadWhenIdle(z));
    }
  }
  lines.delete(path); emit();
  return n;
}
function runSync(b: Bridge, ws: string, f: { path: string; name: string }): Promise<number> {
  const cur = running.get(f.path);
  if (cur) return cur.then(() => runSync(b, ws, f));
  const p = syncPath(b, ws, f.path, f.name).finally(() => { running.delete(f.path); });
  running.set(f.path, p);
  return p;
}

export interface AutoFolders {
  list(): Promise<AutoFolder[]>;
  /** 이 컴퓨터의 폴더 고르기 창 — 고르면 목록에 오른다(아직 가져오지는 않는다). */
  pick(): Promise<AutoFolder | null>;
  remove(path: string): Promise<boolean>;
  /** 지금 따라잡는다(끝나기를 기다리지 않아도 된다). */
  sync(path: string): Promise<number>;
  /** 한 번만 가져온다 — 다 줄 세울 때까지 기다린다(부른 쪽이 그 뒤 목록에서 뺀다). */
  syncOnce(path: string): Promise<number>;
  /** 폴더 목록이나 진행이 바뀌었다. */
  onChange(fn: () => void): () => void;
}
export function autoFolders(): AutoFolders | null {
  const b = bridge();
  if (!b) return null;
  const find = async (path: string): Promise<{ path: string; name: string } | null> => (await b.list(wsTag()).catch(() => [])).find((x) => x.path === path) ?? null;
  return {
    async list() { return (await b.list(wsTag()).catch(() => [])).map((f) => ({ ...f, line: lines.get(f.path) })); },
    async pick() { const f = await b.pick(wsTag()); emit(); return f; },
    async remove(path) { const ok = await b.remove(wsTag(), path); emit(); return ok; },
    async sync(path) { const f = await find(path); return f ? runSync(b, wsTag(), f) : 0; },
    async syncOnce(path) { const f = await find(path); return f ? runSync(b, wsTag(), f) : 0; },
    onChange(fn) { subs.add(fn); return () => { subs.delete(fn); }; },
  };
}

let started = false;
/** 앱이 뜰 때 한 번 — 정해 둔 폴더를 모두 따라잡고, 그 뒤로 바뀔 때마다 그 폴더를 다시 따라잡는다. 웹이면 아무것도 안 한다. */
export function startAutoFolders(): void {
  const b = bridge();
  if (!b || started || !state.me) return;
  started = true;
  const ws = wsTag();
  void b.list(ws).then((fs) => { for (const f of fs) void runSync(b, ws, f); }).catch(() => { /* 비치명 */ });
  b.onChange((e) => {
    if (e.ws !== wsTag()) return;
    void b.list(e.ws).then((fs) => { const f = fs.find((x) => x.path === e.path); if (f) void runSync(b, e.ws, f); }).catch(() => { /* 비치명 */ });
  });
}
