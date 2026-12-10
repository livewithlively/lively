// lib/person-name.ts — **사람 이름을 어떻게 부르나**의 단일 판정 (#1813).
//  화면은 전부 이 함수를 부른다. 테스트는 빌드 산출물(public/app/lib/person-name.js)을 잰다 —
//  러너가 web/ 를 수집하지 않아서다(scripts/person-name.test.mjs).
//
//  왜 필요한가: 종전엔 규칙이 두 갈래로 흩어져 있었다.
//   · 사이드바·레일·워크스페이스 사람 목록·프로필 창 → `display_name || email || id`
//   · 활동 로그·알림 위젯                              → `nickname || display_name`
//  그래서 온보딩의 「어떻게 불러 드릴까요」 답을 nickname 에 넣었더니, 정작 그 사람이 자기 이름을
//  보는 자리(사이드바)에는 이메일 앞부분이 그대로 떠 있었다(원준님 실측 2026-08-26).
//
//  이제 규칙은 하나다 — **닉네임을 쓰겠다고 켠 사람만 닉네임으로 불린다.**
//   ① use_nickname 이 켜져 있고 nickname 이 있으면 → nickname
//   ② 아니면 display_name
//   ③ 그것도 없으면 email → id (빈 이름을 화면에 내지 않는다)
//
//  ⚠ 켜고 끄는 자리는 프로필 한 곳이다(내 설정 ▸ 프로필의 「이 닉네임을 내 이름으로 사용」).
//   저장 쪽(upsertMember)이 **닉네임이 비면 플래그를 끈다** — 켜 둔 채 닉네임만 지우면 이름이 사라진 것처럼 보인다.

/** 이름을 가진 최소 형태 — 멤버 레코드든 API 응답이든 이 네 칸만 있으면 된다. */
export interface NamedPerson {
  display_name?: string | null;
  nickname?: string | null;
  use_nickname?: boolean | null;
  email?: string | null;
  id?: string | null;
  userId?: string | null;
  member_id?: string | null;
}

/** 화면에 쓸 이름 하나. 어느 자리에서든 이 함수만 부른다. */
export function personName(p: NamedPerson | null | undefined): string {
  if (!p) return '';
  const nick = String(p.nickname ?? '').trim();
  if (p.use_nickname && nick) return nick;
  const dn = String(p.display_name ?? '').trim();
  if (dn) return dn;
  const email = String(p.email ?? '').trim();
  if (email) return email;
  return String(p.id ?? p.userId ?? p.member_id ?? '').trim();
}

/**
 * 개인 워크스페이스 타일에 글자를 딸 이름 — 워크스페이스 이름(«lively.agent.3의 워크스페이스»)이 아니라 그 사람의 이름이다.
 *  레일 아래 내 아바타와 같은 글자가 되게 한다(2026-12-09 원준 — «L워» 로 그려졌다). 이름이 비면 아이디, 그것도 없으면 워크스페이스 이름.
 */
export function personalTileName(me: (NamedPerson & { userId?: string | null }) | null | undefined, wsName: string): string {
  return personName(me) || String(me?.userId ?? '').trim() || wsName;
}
