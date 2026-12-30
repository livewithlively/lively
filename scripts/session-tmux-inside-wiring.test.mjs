// #2545 (3단계) — «새 세션은 자기 세션 컨테이너 안 tmux» 의 **배선**을 지킨다.
//
// 왜 소스 텍스트를 보나: 이 변경의 실패 모양은 판정 함수가 틀리는 것이 아니라 **순서가 틀리거나 아무도 안 부르는 것**이다.
//  생성 순서 역전(게이트웨이 DB 행 → 브로커 컨테이너 → 그 안에서 tmux)은 createSession 안의 줄 순서가 곧 사양이다.
//  순수 판정은 src/terminal/session-tmux.test.ts 가 잰다(2단계의 session-list-desired-fallback.test.mjs 와 같은 규율).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
let pass = 0;
const ok = (cond, name) => { assert.ok(cond, name); pass++; console.log(`ok  ${name}`); };

{
  const src = read("src/terminal/sessions.ts");
  const i = src.indexOf("export async function createSession(");
  assert.ok(i > 0, "createSession 을 찾지 못했습니다");
  const blk = src.slice(i, src.indexOf("\n}\n", i));
  // ── 스위치는 한 번, 격리(osUser) 안에서만 ──
  const sw = blk.indexOf("const inside = !!osUser && tmuxInSessionContainer(slug);");
  ok(sw > 0, "①-a createSession 이 tmuxInSessionContainer 로 새 경로를 판정한다");
  const branch = blk.indexOf("if (inside) {");
  ok(branch > sw, "①-b 새 경로 분기(if (inside))가 있다");
  const elseWrap = blk.indexOf("wrapAsMember(", branch);
  ok(elseWrap > branch, "①-c 셀프호스트 경로(wrapAsMember)는 그 분기의 else 로 남는다 — 매니지드의 옛 경로가 아니라 ensure 훅 없는 배포의 것(#2547)");
  // ── 순서: DB 행 → 컨테이너 → 판 명령(box-spawn) → new-session ──
  const up = blk.indexOf("upsertSessionState(", branch);
  const ens = blk.indexOf("ensureSessionContainerViaRelay(", branch);
  const prepare = blk.indexOf("await prepareMemberHome(user, memberAt);", branch);
  const pane = blk.indexOf("args.push(...sessionPaneArgv(target, isolatedLaunch));", branch);
  // 설정 사본 준비 안에서 실제로 판을 여는 호출까지 이어지는지 본다.
  const home = blk.indexOf("await openSessionHome(id, view, launchAt, async created => {", branch);
  const ns = blk.indexOf("return tmux(bindSessionHomeExit(args, launch, id, view, created));", branch);
  const recovery = blk.indexOf("}, sessionHomeRecovery(id));", branch);
  ok(blk.includes('const args = ["new-session", "-d", "-s", id];') && home > 0 && ns > home && recovery > ns,
    "②-d0 새 판을 여는 호출은 대화 설정 준비의 콜백 안에 있고 같은 실행의 종료 처리와 연결된다");
  ok(up > branch && up < elseWrap, "②-a 새 경로는 DB desired 행을 **먼저** 쓴다(장부가 처음부터 wanted 로 본다)");
  ok(ens > up && ens < elseWrap, "②-b 그 다음 브로커에 컨테이너를 확보한다(ensure 훅)");
  ok(ens < prepare && prepare < pane && pane < elseWrap, "②-c 컨테이너와 멤버 홈을 준비하고 그 안에서 box-spawn으로 판을 연다");
  ok(home > elseWrap && ns > pane, "②-d tmux new-session 은 컨테이너와 판 명령이 준비된 뒤에야 나간다");
  //  ⚠⚠ #3739 — 판 **앞**에 서는 전역 옵션(`set-option -g default-terminal`)은 **비치명**이어야 한다.
  //   매니지드에선 세션마다 tmux 서버가 자기 컨테이너 안에 따로 있어 «서버 전역» 이 갈 곳이 없고, 브로커가
  //   설계대로 absent 로 답한다(`can't find session: ? (session container (없음) is gone)`).
  //   그 실패를 던지면 **새 세션이 한 건도 안 열린다** — #3537 이 이 호출을 `tmuxQuiet` 에서 `tmuxBatch`
  //   (던진다)로 옮겨 실제로 그랬다(2026-09-08 매니지드 롤 뒤 전량 실패, `POST …/terminal/sessions` 로 재현).
  //   ⚠ 앵커는 두 모양을 **둘 다** 잡는다(홀로 선 argv · 목록에 묶인 argv) — 안 그러면 묶어 놓는 회귀가
  //    ②-e0 «argv 를 못 찾았다» 로 어긋나 «비치명인가» 라는 진짜 단언이 안 서 본 채 빨간불이 된다.
  const termDecl = /const (\w+)(?::[^=]+)?=\s*\[\s*\[?\s*"set-option",\s*"-g",\s*"default-terminal"/.exec(blk);
  ok(termDecl, "②-e0 pane TERM 전역 옵션 argv 를 찾았다 — 못 찾으면 아래 단언이 무의미하다");
  const termVar = termDecl ? termDecl[1] : "\u0000";
  const quietHit = new RegExp(`await tmux(?:Quiet|BatchQuiet)\\(\\s*${termVar}\\s*\\)`).exec(blk);
  ok(quietHit, "②-e 전역 옵션은 **삼키는** 호출로 나간다(매니지드 브로커의 설계된 거절이 세션 생성을 죽이지 않게)");
  ok(quietHit && quietHit.index < home && home < ns, "②-f 그 전역 옵션은 판 명령보다 **먼저** 나간다(새 pane 에만 적용된다)");
  // ── 실패 시 되돌린다 — 행만 남으면 화면에 유령 «중단됨» 이 뜬다 ──
  const rb = blk.slice(ens, prepare);
  //  #4694 — 지우는 자리는 dropOwnRow 한 곳이다: **이번 호출이 쓴 행**만 지운다(같은 id 복원의 행은 이 호출 전부터 있던 복원 좌표라 남긴다).
  ok(/await dropOwnRow\(\)/.test(rb), "③-a ensure 실패 시 방금 쓴 desired 행을 지운다(dropOwnRow)");
  ok(/const dropOwnRow = \(\): Promise<void> => \(mirrored && !reuseId \? deleteSessionState\(id\)/.test(blk),
    "③-a2 그 삭제는 이번 호출이 쓴 행(mirrored)이고 같은 id 재생성이 아닐 때만 — 되살리기 한 번 실패가 세션을 지우지 않게(#4694)");
  ok(/await dropOwnRow\(\);\s*await dropCarried\(\);\s*throw seatFailure\(e, onNode\(\)\);/.test(rb),
    "③-b ensure 실패는 되돌린 뒤 던진다 — 조용한 옛 경로 폴백이 없다(503 과 글은 session-tmux.test.ts ④)");
  const after = blk.slice(recovery, blk.indexOf("const meta = sessionMetaCmds(", recovery)).replace(/\/\/[^\n]*/g, "");
  ok(/^\}, sessionHomeRecovery\(id\)\);\s*\}\s*catch \(e\) \{\s*if \(inside\) await dropOwnRow\(\);\s*await dropCarried\(\);\s*throw e;/.test(after),
    "③-c 판 열기 실패에도 이번 호출이 쓴 행과 승계를 되돌리고 원래 오류를 던진다");
  // ── 새 경로에서만 빠지는 env: 공유 빌드 캐시(경로가 세션 컨테이너에 없다) ──
  ok(/if \(!inside\)[\s\S]{0,400}sessionCacheEnv\(|sessionCacheEnv\([\s\S]{0,600}if \(!inside\)/.test(blk), "④ 공유 캐시 env 는 옛 경로에만 실린다(컨테이너엔 그 경로가 없다)");
  // ── DB 미러가 두 번 쓰이지 않는다 ──
  ok(/if \(input\.kind !== "managed" && !mirrored\)|!mirrored && input\.kind !== "managed"/.test(blk), "⑤ 뒤쪽 미러는 새 경로에서 건너뛴다(이미 썼다)");
}

{
  const allow = JSON.parse(read("scripts/node-agent-allowed-modules.json"));
  ok(allow.includes("dist/terminal/session-tmux.js"), "⑥ 새 모듈은 노드 번들 허용목록에 있다(sessions.ts 가 import 한다)");
}

console.log(`\n${pass} assertions passed`);
