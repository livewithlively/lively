// lib/team-boot-rules.ts — 앱이 켜질 때 팀 온보딩 창 자리를 미리 덮을까(#6783). DOM 을 모른다(표로 시험한다 — scripts/team-boot.test.mjs).
//  사연과 걷는 자리는 web/v2/team-boot.ts 머리말.

export const TEAM_BOOT_CLASS = 'team-boot';
/** 답이 영영 오지 않을 때 덮개를 걷는 상한. 화면을 불러오지 못한 것이 확실하면 그때 바로 걷는다(web/app-ui.ts).
 *  8초로 두었더니 느린 회선에서 덮개가 먼저 걷혀 빈 앱 화면이 드러났다(QA 실측 2026-12-25). 앞단이 답을 포기하는 30초의 두 배보다 길어야 한다 —
 *  끊긴 요청을 한 번 더 묻는 동안(apps/builtin/connect/ui/app.ts twice)에도 가린다. 45초로는 가져오기 뼈대가 드러났다(QA 실측 2026-12-25). */
export const TEAM_BOOT_MAX_MS = 75_000;

export interface TeamBootFacts {
  /** 데스크톱 앱 안인가 — 브라우저에는 온보딩 창이 서지 않는다(앱 받기 창으로 간다). */
  desktop: boolean;
  /** 이 기기에서 처음 설정을 끝냈나. */
  done: boolean;
  /** 워크스페이스를 바꿔 온 부팅인가 — 처음 설정으로 보내지 않는다. */
  switched: boolean;
  hash: string;
  me: { first_run?: unknown; team_first_run?: unknown; personal_first_run?: unknown } | null | undefined;
}

/** 이 사람의 처음 설정이 팀 온보딩일 수 있나 — 맞다(true) · 서버가 아직 모른다(null). 옛 서버(칸 없음)와 false 는 아니다. */
export const teamMaybe = (me: { team_first_run?: unknown } | null | undefined): boolean => me?.team_first_run === true || me?.team_first_run === null;

/** main.ts 가 처음 설정으로 보내는 판정과 같은 조건 + 그 처음 설정이 팀 온보딩일 때만(아직 모르면 덮고 기다린다). 주소에 갈 화면이 있으면 덮지 않는다. */
export function teamBootNow(f: TeamBootFacts): boolean {
  const at = f.hash.replace(/^#\/?/, '').split('?')[0];
  return f.desktop && !f.done && !f.switched && (at === '' || at === 'welcome') && f.me?.first_run === true && (teamMaybe(f.me) || f.me.personal_first_run === true);   // 개인용 리브(#6584)도 같은 창이 선다
}

/**
 * 처음 설정을 하는 중에 주소만 홈으로 바뀌었나 — 그러면 처음 설정으로 되돌린다(web/v2/main.ts onHash).
 *  (QA 실측 2026-12-25) 앱은 홈에서 처음 설정으로 들어오므로 뒤로 가기(마우스 옆 단추 등) 한 번이면 온보딩이 사라지고 홈이 드러났다.
 *  마치거나 미루고 나가는 길은 잠금부터 풀고 홈으로 간다(apps/builtin/connect/ui/app.ts finishOnce) — 잠긴 채 홈으로 오는 것은 뒤로 가기뿐이다.
 *  홈이 아닌 주소(알림이 연 화면 등)는 막지 않는다.
 */
export function setupHolds(f: { locked: boolean; from: string; to: string }): boolean {
  const at = (h: string): string => h.replace(/^#\/?/, '').split(/[?/]/)[0];
  return f.locked && at(f.from) === 'welcome' && at(f.to) === '';
}
