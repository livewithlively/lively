// 배선 — 훅 보고를 받는 세 경로가 **저장하기 전에** «다른 하네스의 보고면 돌려보낸다» 판정을 지나는가 (#6123).
//
//  판정 자체(누가 다른 하네스인가)는 src/sessions/nested-harness.test.ts 가 값으로 잰다. 여기서는 그 판정이 **실제로 쓰이는지**를 잰다 —
//  격리 리뷰 지적: 판정 함수가 맞아도 라우트에서 그 줄이 빠지면 모든 시험이 초록인 채로 사고가 그대로 난다(false-green).
//  라우트(terminal/routes.ts)는 DB·tmux·노드 릴레이에 묶여 단위로 못 띄우므로, 그 처리기 본문에서 **순서**를 잰다:
//   G1 /claude-uuid  — foreignReportReply 가 setClaudeSessionId · setNodeSessionMap 보다 먼저, 걸리면 그 답을 보내고 끝낸다
//   G2 /active       — foreignReportReply 가 reportSessionActivity · 노드 릴레이 · 알림보다 먼저, 주인의 보고만(남은 403 그대로)
//   G3 /last-prompt  — foreignReportReply 가 setLastPrompt 보다 먼저
//   G4 세 처리기 모두 «걸리면 답하고 return» 꼴이다
//  빨강 입증: SRC_ROOT 로 옛 트리를 가리키면 G1~G4 가 빨개진다.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC_ROOT = process.env.SRC_ROOT || root;
const src = readFileSync(join(SRC_ROOT, "src/terminal/routes.ts"), "utf8");
let pass = 0, fail = 0;
const ok = (cond, name, detail) => {
  if (cond) { pass++; console.log(`ok  ${name}`); return; }
  fail++; console.error(`FAIL  ${name}${detail !== undefined ? " — " + JSON.stringify(detail) : ""}`);
};

/** 그 경로를 등록한 처리기 본문 — 다음 app.<method>( 등록 직전까지. */
const handler = (path) => {
  const head = `app.post("/api/ui/terminal/sessions/:id/${path}"`;
  const i = src.indexOf(head);
  if (i < 0) return "";
  const rest = src.slice(i + head.length);
  const j = rest.search(/\n {2}app\.(get|post|put|delete|patch)\(/);
  return j < 0 ? rest : rest.slice(0, j);
};
const at = (body, needle) => body.indexOf(needle);
const guardFirst = (body, writes) => {
  const g = at(body, "foreignReportReply(");
  const ws = writes.map((w) => [w, at(body, w)]);
  return { g, ws, ok: g >= 0 && ws.every(([, k]) => k < 0 || g < k) && ws.some(([, k]) => k >= 0) };
};
const returnsEarly = (body) => /const (foreign\w*) = [^;]*foreignReportReply\([^;]*;\s*\n\s*if \(\1\) \{ res\.json\(\1\); return; \}/.test(body);

const cu = handler("claude-uuid");
const g1 = guardFirst(cu, ["setClaudeSessionId(", "setNodeSessionMap("]);
ok(g1.ok, "G1 /claude-uuid — 판정이 매핑 저장(setClaudeSessionId · setNodeSessionMap)보다 먼저", g1);

const act = handler("active");
const g2 = guardFirst(act, ["reportSessionActivity(", "turnNotify.report(", "relay"]);
ok(g2.ok, "G2 /active — 판정이 단계 저장 · 알림 · 노드 릴레이보다 먼저", g2);
ok(/st && st\.owner === me \? foreignReportReply\(/.test(act), "G2 /active — 주인의 보고만 가른다(남의 보고는 종전 403)");

const lp = handler("last-prompt");
const g3 = guardFirst(lp, ["setLastPrompt("]);
ok(g3.ok, "G3 /last-prompt — 판정이 마지막 말 저장(setLastPrompt)보다 먼저", g3);

ok(returnsEarly(cu) && returnsEarly(act) && returnsEarly(lp), "G4 세 처리기 모두 걸리면 그 답을 보내고 끝낸다", { cu: returnsEarly(cu), act: returnsEarly(act), lp: returnsEarly(lp) });

// ── #6123 2차 — (나) 이어받기가 «열려 있어요» 대신 그 세션을 연다 · (가)(라) 안쪽 실행 표식 ──
//   G5 이어받기 라우트: 판정이 «open» 이면 새로 띄우기(launchSession) 전에 그 세션이 이 사람의 것인지 재고, 아니면 종전 거절(fallback)을 던진다
//   G6 노드 답의 세션 id 는 박스 id 꼴일 때만 받는다(화면이 그 주소로 옮겨 가므로)
//   G7 MCP 의 x-lively-nested 표식이 세션 도구의 ctx 로 간다
//   G8 훅: 조직 훅에 안쪽 실행이면 세션 종류 nested 를 넘기고(run-custom) · 박스 보고는 안쪽 실행이면 건너뛴다(work-flag)
//   G9 화면: 이어받기 답이 mode=open 이면 그 세션으로 옮겨 간다(세션 화면 · 세션 기록 화면 두 입구)
const rd = (p) => readFileSync(join(SRC_ROOT, p), "utf8");
const slr = rd("src/sessions/session-log-routes.ts");
const iOpen = slr.indexOf('if (plan.kind === "open")');
const iLaunch = slr.indexOf("session = await launchSession(user, {", iOpen < 0 ? 0 : iOpen);
ok(iOpen > 0 && iLaunch > iOpen && /const decided = openLiveReply\(plan, await getSessionState\(plan\.sessionId\)/.test(slr.slice(iOpen, iLaunch))
  && /if \(!decided\.ok\) throw refusalError\(decided\.refusal\);\n\s*return decided\.body;/.test(slr.slice(iOpen, iLaunch)),
  "G5 이어받기 — open 이면 띄우기 전에 openLiveReply(주인 판정 — archived-resume.test O1~O4)로 답하거나 종전 거절", { iOpen, iLaunch });
ok(/typeof a\.running\.box === "string" && BOX_ID_RE\.test\(a\.running\.box\) \? \{ box: a\.running\.box \}/.test(slr), "G6 노드 답의 세션 id 는 박스 꼴일 때만");
ok(/const nested = nestedFromExtra\(extra\) \|\| undefined;/.test(rd("src/capabilities/index.ts")) && /\.\.\.\(nested \? \{ nested \} : \{\}\)/.test(rd("src/capabilities/index.ts")),
  "G7 x-lively-nested → 세션 도구의 ctx.nested");
const rc = rd("kit/hooks/run-custom.mjs");
ok(/env: orgHookEnv\(\{[\s\S]{0,1200}\}, NESTED \|\| UNATTENDED\)/.test(rc) && /NESTED = nestedRun\(\{ harnessId: harness\(HARNESS\)\.id, payload: input/.test(rc)
  && /if \(!nested\) try \{\n    const boxId = \(process\.env\.LIVELY_SESSION_ID/.test(rd("kit/hooks/work-flag.mjs")),
  "G8 조직 훅 env 는 안쪽 실행이면 nested · 박스 보고는 안쪽 실행이면 건너뛴다");
ok(/if \(r\?\.mode === 'open' && r\?\.open\?\.id\) liveAt = /.test(rd("web/session-chat.ts")) && /nextId = String\(r\?\.session\?\.id \|\| \(r\?\.mode === 'open' \? r\?\.open\?\.id : ''\)/.test(rd("web/session-chat.ts"))
  && /if \(r\?\.mode === 'open' && r\?\.open\?\.id\) \{\n      const liveId = String\(r\.open\.id\);/.test(rd("web/sessions.ts")),
  "G9 화면 — 이어받기 답이 open 이면 그 세션으로(두 입구 모두)");

//   G10 세션 도구 셋이 머리글 세션을 바꾸기 **전에** 안쪽·다른 하네스 판정(foreignSessionCaller)을 지난다(판정 값은 nested-caller.test.ts)
for (const [f, before] of [["src/capabilities/session-rename.ts", "return await relabelSession("], ["src/capabilities/session-task.ts", "let task:"], ["src/capabilities/session-project.ts", "return await setSessionProject("]]) {
  const src = rd(f);
  const g = src.indexOf("const foreign = await foreignSessionCaller(sid, ctx);");
  ok(g > 0 && src.indexOf(before) > g && /if \(foreign\) return \{ ok: true,/.test(src.slice(g, src.indexOf(before))), `G10 ${f} — 적용 전에 판정하고 걸리면 적용 없이 돌려준다`, { g });
}

console.log(`\nnested-harness-wiring: ${pass} ok · ${fail} fail`);
if (fail) process.exit(1);
