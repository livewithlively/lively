// 가져오기에서 처음 등록할 때만 쓴다. 금고의 일반 저장·교체·검증에서는 수집을 시작하지 않는다.
export const tokenImports: Readonly<Record<string, { app: string; detail: string }>> = {
  clickup_token: { app: 'clickup', detail: '첫 번째 클릭업 워크스페이스에서 볼 수 있는 모든 목록의 작업과 댓글을 워크스페이스의 프로젝트로 가져와요.' },
  zotero_token: { app: 'zotero', detail: '개인·그룹 라이브러리의 논문과 주석을 가져와요. 공개범위 설정에 따라 팀에 보일 수 있어요.' },
  github_pat: { app: 'github', detail: '비공개를 포함해 접근 가능한 저장소의 이슈와 코드 검토 대화를 가져와요. 팀에 보일 수 있어요.' },
  gitlab_pat: { app: 'gitlab', detail: '비공개를 포함해 접근 가능한 프로젝트의 이슈와 코드 검토 대화를 가져와요. 팀에 보일 수 있어요.' },
  figma_token: { app: 'figma', detail: '입력한 파일의 댓글을 가져와요. 팀에 보일 수 있어요. 비워 두면 연결만 해요.' },
};

type Verdict = { ok: boolean | null; supported: boolean };
type Request = (path: string, options?: { method: string; body: string }) => Promise<any>;

export async function startTokenImport(api: Request, app: string, verified: Verdict | undefined, host: string, file: string): Promise<string> {
  const base = '/api/ui/org/' + app + '/collect';
  const skipped = '토큰은 저장했어요. 연결을 확인하지 못해 수집은 켜지 않았어요.';
  const git = app === 'github' || app === 'gitlab';
  const scope: Record<string, string> = {};
  if (git && host && host.toLowerCase() !== app + '.com') return '회사 서버는 앱 상세에서 수집 범위를 확인한 뒤 켜 주세요.';
  if (git && verified?.supported === false && verified.ok === null) {
    // 저장소 앱은 연결 확인 대신 실제 수집 경로로 내 목록을 읽을 수 있는지 확인한다.
    const list = await api(base + '/options');
    if (list?.freeform !== false || !Array.isArray(list.options) || !list.options.length) return skipped;
  } else if (verified?.ok !== true || verified.supported !== true) return skipped;
  if (app === 'zotero') {
    // 키의 소유자 확인에 성공해도 라이브러리 읽기 권한은 없을 수 있다.
    const list = await api(base + '/options');
    if (list?.freeform !== false || !Array.isArray(list.options) || !list.options.length)
      return '키는 저장했어요. 읽을 수 있는 라이브러리를 확인하지 못해 수집은 켜지 않았어요.';
  }
  if (app === 'figma') {
    if (!file) return '연결했어요. 파일이나 팀을 고르면 댓글을 가져올 수 있어요.';
    const key = /^[A-Za-z0-9]{10,64}$/.test(file) ? file :
      file.match(/^https:\/\/(?:[a-z0-9-]+\.)*figma\.com\/(?:design|file|board|slides|proto)\/([A-Za-z0-9]{10,64})(?:[/?#]|$)/i)?.[1];
    if (!key) return '연결했어요. 앱 상세에서 피그마 파일 링크를 확인해 주세요.';
    scope.file_keys = key;
  }
  const r = await api(base, { method: 'POST', body: JSON.stringify({ enabled: true, only_if_new: true, scope }) });
  if (r?.kept) return '기존 수집 설정을 그대로 유지했어요.';
  if (!r?.ok || !r.enabled) return '토큰은 저장했어요. 앱 상세에서 수집 범위를 확인해 주세요.';
  if (r.distiller?.error) return '수집을 켰지만 지식 정리 규칙을 만들지 못했어요.';
  if (r.distiller?.job_plan?.uncovered) return '수집을 켰어요. 지식 정리 예약이 없어요.';
  return '수집을 켰어요.';
}
