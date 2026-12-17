/** `projects` 설정 → 프로젝트 경로(group/sub/project) 목록. 주소를 그대로 붙여넣어도 된다. */
export function parseProjectList(v: string | undefined, host?: string): string[] {
  const out = new Map<string, string>();
  const h = String(host ?? "").trim().toLowerCase();
  for (const tok of String(v ?? "").split(/[\s,]+/)) {
    const s = tok.trim();
    if (!s) continue;
    let path = s;
    if (/^https?:\/\//i.test(s)) {
      try { const u = new URL(s); path = u.pathname; } catch { continue; }
    } else if (h && s.toLowerCase().startsWith(h + "/")) {
      path = s.slice(h.length);
    }
    path = path.replace(/^\/+|\/+$/g, "").replace(/\/-\/.*$/, "").replace(/\.git$/, "");
    // 세그먼트마다 글자·숫자가 하나는 있어야 한다 — '..' 같은 경로 조각은 프로젝트가 아니다.
    if (!/^[\w.-]+(\/[\w.-]+)+$/.test(path) || path.split("/").some((seg) => !/[A-Za-z0-9_]/.test(seg))) continue;
    if (!out.has(path.toLowerCase())) out.set(path.toLowerCase(), path);
  }
  return [...out.values()];
}
