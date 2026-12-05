// 사람 얼굴이 바뀌었다는 알림(#5918) — 그 워크스페이스의 모든 활성 사람 구성원에게 «얼굴 명부를 다시 읽어라» 를 민다.
//
//  왜: 얼굴(이름 · 사진 · 글자 · 색)은 워크스페이스 전체가 같이 쓰는 값이다. 한 사람이 프로필을 고치면 다른 사람의 화면과
//   그 화면 안의 앱(lively.people)도 따라 바뀌어야 한다(원준 2026-12-04 «내가 프로필 바꾸면 저기서도 바꿔져야»).
//   종전엔 고친 사람 자기 화면만 바로 바뀌고, 다른 사람은 화면을 새로 불러야 했다.
//  무엇을 싣나: 아무것도(종류 «people» 뿐). 받는 화면이 /api/ui/dash/members 를 다시 읽는다 — 누가 무엇으로 바꿨는지를
//   버스에 실으면 그 값(사진 data URL 최대 256KB)을 사람 수만큼 복사해 밀게 된다.
//  워크스페이스는 이 요청의 것(hereSlug) — 매니지드 공유 게이트웨이에서 같은 아이디의 다른 워크스페이스로 새지 않는다(#4054).
import { itemsPool } from "../db/client.js";
import { logger } from "../log.js";
import { publishNotify } from "../v6/notify-bus.js";
import { hereSlug } from "../v6/notify-scope.js";

let seq = 0;

/** 받을 사람 — 이 워크스페이스의 활성 사람 구성원(에이전트는 화면이 없다). 시험이 바꿔 끼운다. */
export type PeopleAudience = () => Promise<string[]>;
const liveAudience: PeopleAudience = async () => {
  const r = await itemsPool.query<{ id: string }>("SELECT id FROM org_member WHERE state='active' AND kind='human'");
  return r.rows.map((x) => String(x.id));
};

/**
 * 얼굴이 바뀌었다고 모두에게 알린다. 실패해도 던지지 않는다(프로필 저장은 이미 끝났다 — 알림이 늦으면 다음에 화면을 열 때 맞는다).
 * @returns 민 스트림 수
 */
export async function announcePeopleChanged(why: string, audience: PeopleAudience = liveAudience): Promise<number> {
  try {
    const ws = hereSlug();
    const ids = await audience();
    const ts = Date.now();
    const key = `pp:${ts}:${++seq}`;
    let n = 0;
    for (const id of ids) n += publishNotify({ ws, member: id }, { type: "people", key, ts });
    return n;
  } catch (e) {
    logger.warn({ err: (e as Error)?.message, why }, "[people] 얼굴 변경 알림 실패");
    return 0;
  }
}

/** 프로필 고치기 입력에 얼굴(이름 · 별명 · 사진 · 글자 · 색)이 들어 있었나 — 개인 규칙(body_md)만 고친 저장은 알리지 않는다. */
export function touchesFace(input: Record<string, unknown> | null | undefined): boolean {
  if (!input) return false;
  return ["display_name", "nickname", "use_nickname", "avatar", "avatar_char", "avatar_color"].some((k) => input[k] !== undefined);
}
