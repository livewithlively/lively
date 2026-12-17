export interface GithubRepoRef { owner: string; repo: string; full: string }

/** `repos` 설정 → owner/repo 목록. 주소(https://github.com/o/r/issues/3)·`o/r.git`·`o/r` 을 다 받는다. 못 알아보면 버린다. */
export function parseRepoList(v: string | undefined): GithubRepoRef[] {
  const out = new Map<string, GithubRepoRef>();
  for (const tok of String(v ?? "").split(/[\s,]+/)) {
    const s = tok.trim();
    if (!s) continue;
    let path = s;
    if (/^https?:\/\//i.test(s)) {
      try { path = new URL(s).pathname; } catch { continue; }
    } else if (/^(www\.)?github\.com\//i.test(s)) {
      path = s.replace(/^(www\.)?github\.com/i, "");
    }
    // owner 는 영숫자·하이픈(GitHub 규칙), repo 는 점·밑줄도 되지만 점만으로 된 이름(../x 같은 경로 조각)은 아니다.
    const m = path.replace(/^\/+/, "").match(/^([A-Za-z0-9][A-Za-z0-9-]*)\/([\w.-]+?)(?:\.git)?(?:\/|$)/);
    if (!m || !/[A-Za-z0-9_]/.test(m[2])) continue;
    const full = `${m[1]}/${m[2]}`;
    if (!out.has(full.toLowerCase())) out.set(full.toLowerCase(), { owner: m[1], repo: m[2], full });
  }
  return [...out.values()];
}
