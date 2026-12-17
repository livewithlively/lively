// 수집, 수집 단위 탐색, 범위 선택은 모두 같은 설치의 저장소만 본다.
// /user/repos 는 사용자가 연결한 다른 조직의 저장소까지 반환할 수 있다.
type GithubRepo = { full_name: string; private?: boolean; default_branch?: string };
export async function installationRepos(id: string, token: string, fetchFn: typeof fetch = fetch): Promise<GithubRepo[]> {
  if (!/^[1-9][0-9]*$/.test(id)) throw new Error("깃허브 설치 번호를 확인해 주세요.");
  const rows: GithubRepo[] = [];
  for (let page = 1; page <= 200; page++) {
    const res = await fetchFn(`https://api.github.com/user/installations/${id}/repositories?per_page=100&page=${page}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "lively-gateway" },
      redirect: "error", signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`GitHub 저장소 목록 ${res.status}${res.status === 401 ? " Bad credentials" : ""}`);
    const data = await res.json() as { repositories?: GithubRepo[] };
    if (!Array.isArray(data.repositories) || data.repositories.some(r => !r?.full_name)) {
      throw new Error("깃허브 설치의 저장소 목록을 읽지 못했습니다.");
    }
    rows.push(...data.repositories);
    if (data.repositories.length < 100) return rows;
  }
  throw new Error("깃허브 설치의 저장소 목록을 끝까지 확인하지 못했습니다.");
}
