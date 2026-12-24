// admin-storage-kit.ts: 전체 설정 [서버] 화면의 조각들이 함께 쓰는 것(#6702). 상태 한 벌 받기, 정책 저장, 값의 출처.
//  상태 · 종료 규칙 · 저장 공간 · 경보가 전부 같은 GET /api/ui/org/storage 한 벌을 읽고, 저장은 전부
//  POST /api/ui/org/runtime-config 로 간다(서버가 정책마다 병합한다. 안 보낸 칸은 그대로 남는다).
import { api, el } from './core.js';
import { failed, isDirty, loading, type Kid } from './settings-ui.js';

/** 화면 조각 하나. again 은 이 조각만 새 상태로 다시 그린다(저장한 뒤 · 새로고침). */
export type Part = (host: HTMLElement, st: any, data: any, again: () => Promise<void>) => void;

export const boxes = (...kids: Kid[]): HTMLElement => el('div', { class: 'st-x-e-s' }, ...kids) as HTMLElement;

/** 상태 한 벌을 받아 조각들을 차례로 세운다. 조각마다 자리가 따로라 저장도 따로 센다. */
export async function storagePanel(host: HTMLElement, data: any, parts: readonly Part[]): Promise<void> {
  host.replaceChildren(loading());
  const get = (): Promise<any> => api('/api/ui/org/storage');
  let st: any;
  try { st = await get(); }
  catch (e) { host.replaceChildren(failed(e, '서버 상태를 불러오지 못했습니다', () => void storagePanel(host, data, parts))); return; }
  const seats = parts.map(() => el('div') as HTMLElement);
  host.replaceChildren(boxes(...seats));
  parts.forEach((p, i) => {
    //  새 상태가 오는 사이에 고치기 시작했으면 그리지 않는다. 적던 값이 사라진다.
    const again = async (): Promise<void> => { const s = await get(); if (!isDirty(seats[i])) p(seats[i], s, data, again); };
    p(seats[i], st, data, again);
  });
}

type Val = string | boolean;
/** 서버 값과 기본값으로 칸을 채운다. 숫자는 글자로 둔다(지우고 다시 적는 동안 0 으로 바뀌지 않게). */
export const fill = <T extends Record<string, number | boolean>>(got: any, base: T): { [K in keyof T]: Val } =>
  Object.fromEntries(Object.entries(base).map(([k, d]) => { const v = got?.[k] ?? d; return [k, typeof d === 'boolean' ? v !== false && !!v : String(v)]; })) as { [K in keyof T]: Val };
/** 고친 칸만 보낼 꼴로. 빈 숫자 칸은 0 이다. */
export const sent = (patch: Record<string, unknown>, base: Record<string, unknown>): Record<string, number | boolean> | null => {
  const l = Object.entries(patch).filter(([k]) => k in base).map(([k, v]) => [k, typeof v === 'boolean' ? v : Number(v) || 0] as const);
  return l.length ? Object.fromEntries(l) : null;
};
/** 정책을 저장한다. 고친 것이 없는 정책(null)은 싣지 않는다. */
export async function savePolicies(body: Record<string, unknown>): Promise<void> {
  const b = Object.fromEntries(Object.entries(body).filter(([, v]) => v != null));
  if (Object.keys(b).length) await api('/api/ui/org/runtime-config', { method: 'POST', body: JSON.stringify(b) });
}
/** 값이 어디서 왔나. 관리 화면에서 저장한 값이면 말하지 않는다. */
export const origin = (source: unknown): string | undefined => (source === 'env' ? '설치할 때 정한 값' : source === 'default' ? '기본값' : undefined);

// #4780: 저장 공간이 위험한가(= 새 세션과 코드 복사를 막나)는 사용률과 남은 공간 둘 다로 정한다(서버 ops/health.ts levelFor).
//  상태 화면의 알림과 경보 화면의 설명이 같은 기준을 말하도록 여기 한 곳에서 문장을 만든다. 여유 0 은 사용률만, 위험 0 은 남은 공간만(#5564).
export function blockRule(p: any): string {
  const pct = p?.disk_critical_pct ?? 95, gb = p?.disk_critical_free_gb ?? 5;
  if (!(pct > 0)) return `남은 공간이 ${gb}GB보다 적을 때`;
  return gb > 0 ? `${pct}% 이상 쓰고 남은 공간이 ${gb}GB보다 적을 때` : `${pct}% 이상 쓸 때`;
}
