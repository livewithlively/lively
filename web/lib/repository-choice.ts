export type CodeApp = 'github' | 'gitlab';
export type Choice = { id: string; default_branch?: string; hint?: string };
export type Listing = { host: string; transport?: string; options: Choice[]; truncated?: boolean; note?: string };
export type Registration = { name: string; clone_url?: string | null };
export type Collection = { enabled: boolean; scope: Record<string, string>; me_connected: boolean;
  /** (#6921) 토큰은 있는데 앱이 거절했거나(rejected) 아직 확인하지 못했다(unchecked). 쓸 수 있거나 토큰이 없으면 null. */
  me_token_check?: { state: string } | null };
export type RepoRow = { path: string; name: string; url: string; branch: string; hint?: string; registered: boolean; code: boolean; collect: boolean };

// 호스트와 전체 경로가 같으면 전송 방식이 달라도 같은 저장소다.
export function repoIdentity(url: string): string {
  const remote = url.trim().replace(/^git@([^:]+):/, 'ssh://git@$1/');
  try {
    const u = new URL(remote);
    const host = u.protocol === 'ssh:' && u.port === '22' ? u.hostname : u.host;
    return (host + u.pathname.replace(/\/+$/, '').replace(/\.git$/i, '')).toLowerCase();
  } catch { return ''; }
}

export function choices(app: CodeApp, list: Listing, state: Collection, existing: Registration[]) {
  const key = app === 'github' ? 'repos' : 'projects';
  const paths = new Map<string, string>();
  for (const token of (state.scope?.[key] || '').split(/[\s,]+/).filter(Boolean)) {
    let path = token.replace(/^https?:\/\//i, '').replace(/^\/+|\/+$/g, '');
    if (path.toLowerCase().startsWith(list.host.toLowerCase() + '/')) path = path.slice(list.host.length + 1);
    if (app === 'github') path = path.replace(/^www\.github\.com\//i, '').split('/').slice(0, 2).join('/');
    else path = path.split('/-/')[0];
    paths.set(path.replace(/\.git$/i, '').toLowerCase(), token);
  }
  let all = state.enabled && !paths.size;
  const taken = new Set(existing.map(r => r.name.toLowerCase()));
  const sources = new Map(existing.map(r => [repoIdentity(r.clone_url || ''), r.name]));
  const rows: RepoRow[] = [];
  const seen = new Set<string>();
  for (const option of list.options) {
    const path = option.id;
    const id = path.toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    const full = list.host + '/' + path;
    const registered = sources.get(full.toLowerCase());
    const base = path.split('/').pop()!.slice(0, 100);
    let name = registered || base;
    if (!registered) {
      const prefix = path.replaceAll('/', '-').slice(0, 100);
      if (taken.has(name.toLowerCase())) name = prefix;
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = prefix.slice(0, 100 - String(n).length - 1) + '-' + n;
      taken.add(name.toLowerCase());
    }
    const url = list.transport === 'ssh' && !list.host.includes(':') ? `git@${list.host}:${path}.git` : `https://${full}.git`;
    rows.push({ path, url, name, branch: option.default_branch || 'main', hint: option.hint,
      registered: !!registered, code: false, collect: state.enabled && (all || paths.has(id)) });
    paths.delete(id);
  }
  // 현재 목록에 안 보이는 기존 선택(권한 변경, 목록 잘림)은 그대로 둔다.
  const hidden = state.enabled ? [...paths.values()] : [];
  const selected = () => rows.filter(r => r.collect).map(r => r.path);
  let before = selected().join(' ');
  function change() {
    const next = selected();
    if (before === next.join(' ') || (list.truncated && all)) return null;
    const values = [...next, ...hidden];
    // 이 앱들은 빈 범위로 켜면 비공개까지 전부 읽는다. 선택 해제는 수집 중지다.
    return values.length ? { enabled: true, scope: { [key]: values.join(' ') } } : { enabled: false };
  }
  return { rows, hidden, get all() { return all; }, change, saved: () => { before = selected().join(' '); all = false; } };
}
