// lib/team-boot-rules.ts — 앱이 켜질 때 팀 온보딩 창 자리를 미리 덮을까(#6783). DOM 을 모른다(표로 시험한다 — scripts/team-boot.test.mjs).
//  사연과 걷는 자리는 web/v2/team-boot.ts 머리말.

export const TEAM_BOOT_CLASS = 'team-boot';
/** 온보딩 창이 끝내 서지 못했을 때 덮개를 걷는 상한 — 그 뒤에는 종전처럼 뒤 화면(까닭이 적혀 있다)이 보인다. */
export const TEAM_BOOT_MAX_MS = 8_000;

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
