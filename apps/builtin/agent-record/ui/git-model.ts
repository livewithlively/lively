// git-model.ts — 「에이전트」 설정의 «코드 저장소 자격»(#6666) 에서 쓰는 셈과 글. 화면은 git.ts.
export type GitKind = 'ssh' | 'https';
export interface GitCred { host: string; kind: GitKind; label?: string | null; username?: string | null; ssh_public_key?: string | null; created_by?: string | null; created_at?: string | null; /** 실행에 마지막으로 실린 때 */ last_used_at?: string | null }

/**
 * 저장소 주소에서 호스트만 — 레포 주소를 통째로 붙여 넣어도 된다(https · ssh · git@). 읽지 못하면 null.
 *  자격은 호스트마다 하나라 레포 이름은 버린다. 주소에 든 사용자 이름과 비밀번호도 버린다(칸이나 알림에 되비치지 않게).
 */
export function gitHostOf(raw: string): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return 'github.com';
  const rest = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#]/)[0]!, host = rest.slice(rest.lastIndexOf('@') + 1).split(':')[0]!.toLowerCase().replace(/\.$/, '');
  return host.length <= 253 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(host) ? host : null;
}
/** 저장하기 전에 볼 것 — 문제가 있으면 할 말, 없으면 null. */
export const gitAskError = (kind: GitKind, host: string, token: string): string | null =>
  (gitHostOf(host) === null ? '저장소 주소를 확인해 주세요. 예: github.com' : kind === 'https' && !token.trim() ? '토큰을 입력해 주세요' : null);

export const GIT_KIND_LABEL: Readonly<Record<GitKind, string>> = { ssh: 'SSH 키', https: '토큰' };
/** 사람이 연결한 컴퓨터에서 도는 에이전트에는 여기 넣은 자격이 실리지 않는다 — 그 컴퓨터에 있는 것을 쓴다. 그런 에이전트가 아니면 null. */
export function nodeGitNote(run: { node?: string | null; nodes?: ReadonlyArray<{ id: string; name?: string | null }> } | null | undefined): string | null {
  if (!run?.node) return null;
  return `지금은 ${run.nodes?.find((n) => n.id === run.node)?.name || run.node} 컴퓨터에서 실행하는 에이전트예요. 그동안은 그 컴퓨터에 저장된 Git 인증 정보를 쓰고, 여기에 입력한 것은 쓰지 않아요.`;
}
/** 있던 자격을 바꾸기 전에 할 말. */
export const replaceNote = (old: GitKind): string => `지금 있는 ${old === 'ssh' ? 'SSH 키는' : '토큰은'} 지워지고 새것만 남아요. 저장소 주소마다 자격은 하나예요.`;
/** 공개키를 어디에 등록하나 — 아는 곳이면 메뉴 이름까지. 배포 키는 읽기만 되는 것이 기본이라 올리기는 따로 켠다. */
export function deployKeyHow(host: string): string {
  if (host === 'github.com') return '이 공개키를 그 저장소의 Settings에서 [Deploy keys]에 등록하세요. 올리기도 시키려면 [Allow write access]를 켜세요.';
  if (/(^|\.)gitlab\./.test(host)) return '이 공개키를 그 저장소의 Settings에서 [Repository], [Deploy keys]를 차례로 열어 등록하세요. 올리기도 시키려면 쓰기 권한을 켜세요.';
  return '이 공개키를 그 레포의 배포 키로 등록하세요. 올리기도 시키려면 쓰기를 허용하세요.';
}
/** 토큰을 어떻게 만드나 — 필요한 레포만 고른 것. */
export const tokenHow = (host: string): string => (host === 'github.com'
  ? 'GitHub의 Fine-grained token을 새로 만들고, 필요한 레포만 고른 뒤 Contents와 Pull requests를 읽기 · 쓰기로 켜세요.'
  : '필요한 저장소에만 되는 토큰을 새로 만들어 입력하세요.') + ' 내 계정의 모든 레포에 되는 토큰은 넣지 마세요.';
