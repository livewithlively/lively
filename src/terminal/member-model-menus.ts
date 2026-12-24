// #5962 중앙(이 프로세스가 세션을 띄우는 자리)의 모델 목록 — 그 멤버 홈의 codex 가 받아 둔 models_cache.json(harness-models.ts 머리말).
//
//  세션이 실제로 쓰는 홈과 같은 자리를 읽는다(sessions.ts 의 codex 설정 자리와 같은 규칙): 격리면 `<MEMBER_HOME_BASE>/<osUser>` 를
//   멤버 경계 너머로(memberShOut — 왕복 0.5~1초), 아니면 이 프로세스의 자리(CODEX_HOME → 홈). 노드 에이전트 안에서 불리면 그 PC 다.
//  기억 규칙(지난 값을 바로 주며 갱신 · 읽기 하나만 · timeout 뒤 지난 값)은 harness-models makeMenuMemo — 거기서 시험한다.
//  fresh 는 기억을 건너뛴다 — 화면이 방금 생긴 모델을 보여 줬는데 낡은 기억으로 거절하면 안 된다(카탈로그에 없는 모델일 때만).
import fsp from "node:fs/promises";
import { makeMenuMemo, readModelMenus, type ModelMenus } from "./harness-models.js";
import { memberShOut } from "./terminal-member-fs.js";
import { MEMBER_HOME_BASE } from "./terminal-transcript.js";
import { perTenantState } from "../org/tenant-context.js";

const q = (s: string): string => `'${s.replace(/'/g, "'\\''")}'`;

const menus = perTenantState(() => makeMenuMemo((osUser) => {   // 격리 계정 이름은 워크스페이스마다 겹친다
  //  격리 멤버면 그 홈. 아니면 이 프로세스의 자리 — 세션은 이 프로세스의 환경을 물려받고, 노드 에이전트의 보고(hello)도 같은 자리를 읽는다.
  const read = osUser
    ? (f: string) => memberShOut(osUser, `cat ${q(f)} 2>/dev/null || true`).then((s) => s || null)
    : (f: string) => fsp.readFile(f, "utf8").catch(() => null);
  return readModelMenus(read, osUser ? `${MEMBER_HOME_BASE}/${osUser}` : undefined);
}));

/** 그 홈의 하네스별 모델 목록 — osUser 가 있으면 그 멤버 홈(중계), 없으면 이 프로세스의 자리. 못 읽으면 null(카탈로그로). */
export function memberModelMenus(osUser: string | null, o: { fresh?: boolean } = {}): Promise<ModelMenus | null> {
  return menus()(osUser || "", o);
}
