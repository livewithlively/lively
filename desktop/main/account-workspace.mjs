// 계정 서버가 확인한 워크스페이스 입장만 앱 창으로 보낸다.
// 일반 외부 링크와 계정 서버의 다른 경로는 기존 브라우저 규칙을 따른다.
export function workspaceEnterRequest(raw, cloudOrigin) {
  let u;
  try { u = new URL(String(raw || "")); } catch { return null; }
  if (u.origin !== cloudOrigin || u.username || u.password || u.hash) return null;
  const m = /^\/ws\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/enter$/i.exec(u.pathname);
  if (!m) return null;
  const to = u.searchParams.get("to");
  return { id: m[1], hash: to && to.length <= 500 && /^#\/[A-Za-z0-9_./?:=&%+-]+$/.test(to) ? to : null };
}

export function workspaceExchange(raw, cloudOrigin) {
  let u, cloud;
  try { u = new URL(String(raw || "")); cloud = new URL(cloudOrigin); } catch { return null; }
  if (u.protocol !== cloud.protocol || u.username || u.password || u.pathname !== "/api/ui/session/exchange" || !u.searchParams.get("code")) return null;
  // 운영: 테넌트는 <slug>.app.lvly.io. 개발: 같은 로컬 호스트의 별도 포트 허용.
  const local = cloud.hostname === "localhost" || cloud.hostname === "127.0.0.1";
  if (local ? u.hostname !== cloud.hostname :
    (u.port !== cloud.port || !u.hostname.endsWith(`.${cloud.hostname}`) ||
      !/^[a-z0-9][a-z0-9-]{0,62}$/.test(u.hostname.slice(0, -(cloud.hostname.length + 1))))) return null;
  return { exchangeUrl: u.href, gatewayUrl: u.origin, uiUrl: `${u.origin}/ui/` };
}

export function accountHomeNavigation(raw, cloudOrigin) {
  try {
    const u = new URL(String(raw || ""));
    return u.origin === cloudOrigin && !u.username && !u.password && u.pathname === "/home";
  } catch { return false; }
}

/**
 * 워크스페이스 창이 **계정 서버의 로그인 화면**에 다다랐나 — 계정 세션이 죽었다는 신호다(만료 · 웹에서 로그아웃).
 *  앱에는 그 화면을 쓰지 않는다(로그인은 브라우저에서 한다 — #5965 2026-12-07). main 은 이걸 보고 세션을 다시 확인한 뒤 로그인 창으로 바꾼다.
 */
export function accountLoginNavigation(raw, cloudOrigin) {
  try {
    const u = new URL(String(raw || ""));
    return u.origin === cloudOrigin && !u.username && !u.password && u.pathname === "/login";
  } catch { return false; }
}

const WS_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const wsId = (v) => (typeof v === "string" && WS_ID.test(v) ? v.toLowerCase() : null);

/**
 * **순수** — 로그인 뒤 어느 워크스페이스를 열지. 차례: 지정한 곳(wanted) → 지난번에 쓰던 곳(last) → 하나뿐인 곳 →
 *  여럿이면 계정 서버가 «마지막에 들어간 곳» 으로 적어 둔 곳(recent) → 없음(null — 워크스페이스가 없거나 목록을 못 물었다).
 *
 *  · list 는 계정 서버가 준 내 워크스페이스 목록이다. **모르면 null**(못 물었다) — 그땐 지난번 곳을 그대로 믿는다(틀렸으면 입장이 거절한다).
 *  · 목록을 아는데 지난번 곳이 거기 없으면(그 팀에서 빠졌다 · 다른 계정으로 바꿨다) 지난번 곳을 쓰지 않는다 — 남의 워크스페이스를 두드리지 않는다.
 *  · 여럿이면 `last_entered_at`(계정 서버가 입장 때마다 적는 시각 — lvly-cloud workspace_members)이 가장 늦은 곳, 그 기록이 하나도 없으면
 *    목록의 첫째. 2026-12-10 까지는 여기서 null 을 주고 계정 서버의 계정 홈(웹 화면 `/home`)을 창에 띄워 고르게 했다. 그 화면이 없어졌다 —
 *    계정 서버도 로그인 뒤 같은 규칙으로 보낸다(lvly-cloud signup.afterPasswordLogin). 다른 곳으로 옮기는 길은 워크스페이스 안의 전환 목록에 있다.
 *  · 꼴이 UUID 가 아닌 값은 없는 것으로 친다(파일 · 서버 응답이 깨졌어도 주소에 아무 글이나 싣지 않는다).
 * @param {{ wanted?:string|null, last?:string|null, list?:Array<{id:string, last_entered_at?:string|null}>|null }} o
 * @returns {{ id:string, from:"wanted"|"last"|"only"|"recent" } | null}
 */
export function pickWorkspace({ wanted = null, last = null, list = null } = {}) {
  const w = wsId(wanted);
  if (w) return { id: w, from: "wanted" };
  const rows = Array.isArray(list) ? list.map((x) => ({ id: wsId(x && x.id), at: enteredAt(x && x.last_entered_at) })).filter((r) => r.id) : null;
  const ids = rows ? [...new Set(rows.map((r) => r.id))] : null;
  const l = wsId(last);
  if (l && (!ids || ids.includes(l))) return { id: l, from: "last" };
  if (!ids || ids.length === 0) return null;
  if (ids.length === 1) return { id: ids[0], from: "only" };
  let best = rows[0];
  for (const r of rows) if (r.at > best.at) best = r;
  return { id: best.id, from: "recent" };
}

/** 입장 시각(ISO 글) → 밀리초. 없거나 읽을 수 없으면 -Infinity(기록 없음 — 어떤 기록보다 앞선다). */
function enteredAt(v) {
  if (typeof v !== "string" || !v) return -Infinity;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : -Infinity;
}

/** 지난번에 쓰던 워크스페이스 파일의 글 → { id, gateway } 또는 null. 손상된 파일은 «없음» 이다(비밀 없음 — id 와 주소뿐). */
export function parseLastWorkspace(text) {
  try {
    const j = JSON.parse(String(text || ""));
    const id = wsId(j && j.id);
    if (!id) return null;
    const gw = typeof j.gateway === "string" && /^https?:\/\/[^\s"'`;|&$()<>\\]+$/i.test(j.gateway) ? j.gateway.replace(/\/+$/, "") : null;
    return { id, gateway: gw };
  } catch { return null; }
}
