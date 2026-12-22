// Device facts for Import. Missing probe data remains unknown.
import { computerDisplayNames } from './computer-name.js';
export interface ImportDevice {
  shared?: boolean; mine?: boolean; memberProfile?: boolean;
  remoteAi?: boolean; id: string; name: string; online: boolean; local: boolean; central: boolean;
  harnesses: string[] | null; logins: Record<string, boolean> | null;
  /** 중앙에 해 둔 내 로그인을 빌려 쓰는 AI(#6745 — 내 컴퓨터의 격리 실행). */
  lent?: string[];
  /** 연결 프로그램이 잰 내장 배터리(#6555) — 없으면 모름. 그림 종류는 lib/computer-kind.ts. */
  battery?: boolean;
}
export const CENTRAL_DEVICE = '@central';
export function readImportDevices(raw: unknown): ImportDevice[] {
  if (!Array.isArray(raw)) return [];
  const rows = readRows(raw);
  //  #6631 — 주소 꼴로 저장된 이름(«laibeulliui-Macmini.local»)은 기기 종류 이름으로 보인다(lib/computer-name.ts). 탭 · 더보기 · 로그인 칸 · 로그아웃 확인이 모두 이 이름을 쓴다.
  const names = computerDisplayNames(rows);
  return rows.map((d, i) => ({ ...d, name: names[i]! }));
}
function readRows(raw: any[]): ImportDevice[] {
  return raw.flatMap((n) => {
    if (!n || typeof n !== 'object' || typeof n.id !== 'string' || !n.id || n.id.startsWith('@')) return [];
    const logins: Record<string, boolean> = {};
    if (n.logins && typeof n.logins === 'object') for (const [k, v] of Object.entries(n.logins)) if (typeof v === 'boolean') logins[k] = v;
    return [{ ...(n.shared === true ? { shared: true, mine: n.mine === true } : {}),
      ...(n.memberProfile === true ? { memberProfile: true } : {}), ...(n.remoteAi === true ? { remoteAi: true } : {}), id: n.id, name: typeof n.name === 'string' ? n.name : n.id, online: n.online === true, local: false, central: false,
      harnesses: Array.isArray(n.harnesses) ? n.harnesses.filter((h: unknown): h is string => typeof h === 'string') : null,
      logins: n.logins && typeof n.logins === 'object' ? logins : null,
      ...(Array.isArray(n.lent) && n.lent.length ? { lent: n.lent.filter((k: unknown): k is string => typeof k === 'string') } : {}),
      ...(typeof n.hardware?.battery === 'boolean' ? { battery: n.hardware.battery } : {}) }];
  });
}
/** Current computer, at most two online others, central. A hidden selection replaces an other. */
export function visibleImportDevices(devices: readonly ImportDevice[], selected: string): ImportDevice[] {
  if (devices.length <= 4) return [...devices];
  const local = devices.find((d) => d.local), central = devices.find((d) => d.central);
  const others = devices.filter((d) => !d.local && !d.central && d.online).slice(0, 2);
  const picked = devices.find((d) => d.id === selected && !d.local && !d.central);
  if (picked && !others.includes(picked)) { if (others.length === 2) others.pop(); others.push(picked); }
  return [...(local ? [local] : []), ...others, ...(central ? [central] : [])];
}
export function deviceLogin(d: ImportDevice, key: string): boolean | null {
  if (!d.online || d.harnesses?.includes(key) === false) return null;
  return typeof d.logins?.[key] === 'boolean' ? d.logins[key]! : null;
}
