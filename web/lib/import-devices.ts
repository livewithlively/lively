// Device facts for Import. Missing probe data remains unknown.
export interface ImportDevice {
  shared?: boolean; mine?: boolean; memberProfile?: boolean;
  remoteAi?: boolean; id: string; name: string; online: boolean; local: boolean; central: boolean;
  harnesses: string[] | null; logins: Record<string, boolean> | null;
  /** 연결 프로그램이 잰 내장 배터리(#6555) — 없으면 모름. 그림 종류는 lib/computer-kind.ts. */
  battery?: boolean;
}
export const CENTRAL_DEVICE = '@central';
export function readImportDevices(raw: unknown): ImportDevice[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((n) => {
    if (!n || typeof n !== 'object' || typeof n.id !== 'string' || !n.id || n.id.startsWith('@')) return [];
    const logins: Record<string, boolean> = {};
    if (n.logins && typeof n.logins === 'object') for (const [k, v] of Object.entries(n.logins)) if (typeof v === 'boolean') logins[k] = v;
    return [{ ...(n.shared === true ? { shared: true, mine: n.mine === true } : {}),
      ...(n.memberProfile === true ? { memberProfile: true } : {}), ...(n.remoteAi === true ? { remoteAi: true } : {}), id: n.id, name: typeof n.name === 'string' ? n.name : n.id, online: n.online === true, local: false, central: false,
      harnesses: Array.isArray(n.harnesses) ? n.harnesses.filter((h: unknown): h is string => typeof h === 'string') : null,
      logins: n.logins && typeof n.logins === 'object' ? logins : null,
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
