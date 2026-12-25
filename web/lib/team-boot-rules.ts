// lib/team-boot-rules.ts — 앱이 켜질 때 팀 온보딩 창 자리를 미리 덮을까(#6783). DOM 을 모른다(표로 시험한다 — scripts/team-boot.test.mjs).
//  사연과 걷는 자리는 web/v2/team-boot.ts 머리말.

export const TEAM_BOOT_CLASS = 'team-boot';
/** 답이 영영 오지 않을 때 덮개를 걷는 상한. 화면을 불러오지 못한 것이 확실하면 그때 바로 걷는다(web/app-ui.ts).
 *  8초로 두었더니 느린 회선에서 덮개가 먼저 걷혀 빈 앱 화면이 드러났다(QA 실측 2026-12-25). 앞단이 답을 포기하는 30초보다 길어야 한다 — 한 번 끊겼다 다시 붙는 동안에도 가린다. */
export const TEAM_BOOT_MAX_MS = 45_000;

export interface TeamBootFacts {
  /** 데스크톱 앱 안인가 — 브라우저에는 온보딩 창이 서지 않는다(앱 받기 창으로 간다). */
  desktop: boolean;
  /** 이 기기에서 처음 설정을 끝냈나. */
  done: boolean;
  /** 워크스페이스를 바꿔 온 부팅인가 — 처음 설정으로 보내지 않는다. */
  switched: boolean;
  hash: string;
  me: { first_run?: unknown; team_first_run?: unknown } | null | undefined;
}

/** main.ts 가 처음 설정으로 보내는 판정과 같은 조건 + 그 처음 설정이 팀 온보딩일 때만. 주소에 갈 화면이 있으면 덮지 않는다. */
export function teamBootNow(f: TeamBootFacts): boolean {
  const at = f.hash.replace(/^#\/?/, '').split('?')[0];
  return f.desktop && !f.done && !f.switched && (at === '' || at === 'welcome') && f.me?.first_run === true && f.me.team_first_run === true;
}
