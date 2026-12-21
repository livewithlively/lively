// computer-name.ts — 화면에 보일 컴퓨터 이름(#6631). 순수.
//
//  (#6631 원준 2026-12-20 «왜 기기 이름 안 나오고 기기 id 가 나오는 거야 · 보는 사람 헷갈리게»)
//   컴퓨터를 처음 연결할 때 라이블리 도구가 그 컴퓨터의 네트워크 이름(os.hostname)을 이름으로 저장한다(kit/cli/cmd-node.mjs).
//   맥은 그 값이 «laibeulliui-Macmini.local» 처럼 시스템 설정의 컴퓨터 이름(«라이블리의 Mac mini»)을 로마자로 바꾼 주소라,
//   사람 눈에는 기기 id 와 다를 바가 없다. 이름은 주인만 바꿀 수 있어서(기기 관리 › 이름 바꾸기) 공유받은 사람은 고칠 길도 없다.
//  그래서 이름이 그런 주소 꼴일 때만 화면에서 기기 종류 이름으로 보인다. 사람이 지은 이름(빈칸 · 한글이 든 이름)은 그대로다.

const NET_SUFFIX = /\.(local|lan|home|localdomain|internal)$/i;
//  맥 기본 이름의 기기 종류 — 붙여 쓴 꼴(MacBookPro) · 하이픈 꼴(MacBook-Pro) 모두. 긴 것부터 본다.
const APPLE_MODELS: ReadonlyArray<readonly [RegExp, string]> = [
  [/mac[-_]?book[-_]?pro/i, 'MacBook Pro'],
  [/mac[-_]?book[-_]?air/i, 'MacBook Air'],
  [/mac[-_]?book/i, 'MacBook'],
  [/mac[-_]?mini/i, 'Mac mini'],
  [/mac[-_]?studio/i, 'Mac Studio'],
  [/mac[-_]?pro/i, 'Mac Pro'],
  [/imac/i, 'iMac'],
];

/** 주소 꼴인가 — 빈칸 · 한글 없이 영문 · 숫자 · 하이픈 · 밑줄 · 점만 있고, 네트워크 꼬리(.local 등)가 있거나 id 와 같다. */
function looksLikeHostname(name: string, id: string): boolean {
  if (!/^[A-Za-z0-9._-]+$/.test(name)) return false;
  return NET_SUFFIX.test(name) || name.toLowerCase() === id.toLowerCase() || name.toLowerCase().replace(NET_SUFFIX, '') === id.toLowerCase();
}

/**
 * 화면에 보일 이름. name — 저장된 이름 · id — 기기 id.
 *  · 사람이 지은 이름은 그대로(«장원준의 MacBookPro» · «사무실 모니터 PC»).
 *  · 주소 꼴이면 맥 기기 종류(«Mac mini» · «MacBook Pro» …). 종류를 모르면 네트워크 꼬리만 뗀다(«DESKTOP-7Q2.local» → «DESKTOP-7Q2»).
 */
export function computerDisplayName(name: string, id: string): string {
  const raw = String(name || '').trim() || String(id || '');
  if (!looksLikeHostname(raw, String(id || ''))) return raw;
  const bare = raw.replace(NET_SUFFIX, '');
  for (const [re, label] of APPLE_MODELS) if (re.test(bare)) return label;
  return bare;
}

/**
 * 목록 전체의 이름 — 같은 종류 이름이 둘 이상 생기면(맥미니 두 대) 그 둘만 주소 꼴(꼬리 뗀 것)을 괄호로 덧붙여 가른다.
 *  사람이 지은 이름끼리 같은 것은 건드리지 않는다(사람이 그렇게 지었다).
 */
export function computerDisplayNames(rows: ReadonlyArray<{ id: string; name: string }>): string[] {
  const shown = rows.map((r) => computerDisplayName(r.name, r.id));
  const derived = rows.map((r, i) => shown[i] !== (String(r.name || '').trim() || r.id));
  return shown.map((s, i) => {
    if (!derived[i]) return s;
    const clash = shown.some((t, j) => j !== i && t === s);
    return clash ? `${s} (${String(rows[i]!.name || rows[i]!.id).trim().replace(NET_SUFFIX, '')})` : s;
  });
}
