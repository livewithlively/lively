// 시작하기의 걸음을 어디까지 마쳤나(#6917). 이 브라우저에만 남긴다. 서버에 보내지 않는다.
//  저장하지 못하는 환경(사생활 보호 창 등)에서는 화면이 열려 있는 동안만 기억한다.
const KEY = 'lively_guide_done_v1';
let mem: Set<string> | null = null;

function load(): Set<string> {
  if (mem) return mem;
  mem = new Set();
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '[]');
    if (Array.isArray(raw)) for (const x of raw) if (typeof x === 'string') mem.add(x);
  } catch { /* 저장소를 못 읽으면 빈 채로 시작한다 */ }
  return mem;
}
function save(): void {
  try { localStorage.setItem(KEY, JSON.stringify([...load()])); } catch { /* 못 쓰면 이번 화면에서만 기억한다 */ }
}

export const isDone = (id: string): boolean => load().has(id);
export function setDone(id: string, on: boolean): void {
  const s = load();
  if (on) s.add(id); else s.delete(id);
  save();
}
/** 그 가운데 마친 수. */
export const doneCount = (ids: readonly string[]): number => ids.filter(isDone).length;
/** 아직 마치지 않은 첫 걸음. 다 마쳤으면 null. */
export const firstUndone = (ids: readonly string[]): string | null => ids.find((id) => !isDone(id)) ?? null;
