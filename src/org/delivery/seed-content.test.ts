// 프로비저닝 디폴트 콘텐츠(default-content.ts) 계약·불변식 — DB 없이 도는 순수 검증. (#713)
//  seedDefaultContent 의 idempotent 삽입은 DB 가 필요해 라이브 스모크로 따로 본다(scripts/…). 여기선
//  '시드 데이터 자체'의 무결성 + 코드가 전제하는 지식이 시드에 있는지(회귀 방지)만 본다.
//  실행: npm run build && node dist/org/delivery/seed-content.test.js
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_HOOKS, DEFAULT_SKILLS, DEFAULT_KNOWLEDGE } from "./default-content.js";
import { RETIRED_SEED_HOOKS } from "./seed-content.js";

// 시딩 지식 본문 SoT — src/org/delivery/seed-knowledge/(#846: DB 캡처가 아니라 파일이 원본). dist 에서 도는 이
//  테스트가 소스 파일을 읽어 default-content.ts(baked) 와 대조한다. dist/org/delivery → ../../.. → repoRoot → src/org/delivery.
const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SEED_DIR = path.join(REPO_ROOT, "src", "org", "delivery", "seed-knowledge");
// 시딩 훅 소스 SoT — kit/hooks/examples/<id>.org-hook.mjs (#905 P1-②: 지식과 같은 '파일이 원본' 모델).
const HOOK_EX_DIR = path.join(REPO_ROOT, "kit", "hooks", "examples");

let pass = 0;
const ok = (name: string) => { pass++; console.log(`ok  ${name}`); };

const HARNESSES = new Set(["claude", "codex", "openclaw", "opencode", "antigravity", "all"]);
const KINDS = new Set(["skill", "subagent", "command"]);
const INJECTIONS = new Set(["always", "recalled"]);

// ── 코드가 이름으로 knowledge_get 하는 지식이 시드에 반드시 있어야 한다(댕글링 방지의 핵심 회귀 가드). ──
//  근거: src/scheduler/index.ts(런북 2개 — 본문을 부트스트랩 프롬프트에 주입). 이 이름을 시드에서 빼면 고객
//  게이트웨이에서 그 포인터가 다시 댕글링이 된다 — 그때 이 테스트가 깨져 알려준다.
//  (project-closeout 은 #878 에서 지식→스킬로 이동해 여기서 빠졌다 — 스킬 무결성·유출가드는 위 스킬 섹션이 본다.)
{
  const CODE_REFERENCED = ["runbook-bootstrap-domains", "domainmap-is-bootstrap-runbook"];
  const names = new Set(DEFAULT_KNOWLEDGE.map((k) => k.name));
  for (const n of CODE_REFERENCED) assert.ok(names.has(n), `코드 참조 지식 '${n}' 이 시드에 없음 — 댕글링 포인터가 된다`);
  ok("코드가 전제하는 지식 2종이 모두 시드에 존재(도메인맵 is-부트스트랩 런북 2개)");
}

// ── 훅 무결성 ──
{
  const ids = new Set<string>();
  for (const h of DEFAULT_HOOKS) {
    assert.ok(h.id && !ids.has(h.id), `훅 id 누락/중복: ${h.id}`); ids.add(h.id);
    assert.ok(h.event, `훅 '${h.id}' event 누락`);
    assert.ok(h.source_code && h.source_code.trim().length > 0, `훅 '${h.id}' source_code 비어있음`);
    assert.ok(HARNESSES.has(h.harness), `훅 '${h.id}' harness 불량: ${h.harness}`);
    assert.equal(typeof h.enabled, "boolean", `훅 '${h.id}' enabled 타입`);
  }
  assert.ok(DEFAULT_HOOKS.length >= 6, `기대 훅 ≥6, 실제 ${DEFAULT_HOOKS.length}`);
  assert.ok(!ids.has("delegation-nudge"), "Lively 조직 선택 훅 delegation-nudge가 고객 기본 시드에 섞임");
  ok(`훅 ${DEFAULT_HOOKS.length}종 무결성(고유 id·event·source_code·harness)`);
}

// ── #905 P1-② 시딩 훅 SoT 동기화 가드 — default-content.ts 의 훅 소스 == kit/hooks/examples/<id>.org-hook.mjs. ──
//  왜: 훅 본문의 SoT 가 여태 **라이브 DB** 였다(capture-default-content.mjs 가 org_hook 을 스냅샷). 그래서 훅 로직이
//   코드리뷰·레포 diff 를 안 거치고 바뀌고, dev 박스에서 만진 상태가 고객 디폴트로 샜다(SEED_DISABLED 가 그 흉터).
//   예제 파일이 있는 훅은 **레포 파일을 SoT** 로 뒤집는다 — 여기서 바이트 일치를 강제하므로, 옛 capture 가 DB
//   본문으로 되돌리거나 default-content.ts 를 손으로 고치면 이 테스트가 깨져 알려준다.
//   고치는 법: kit/hooks/examples/<id>.org-hook.mjs 편집 후 `node scripts/sync-seed-hooks.mjs`.
//  예제 파일이 없는 훅은 아직 DB 캡처본이 SoT — 대상 아님(파일을 만들면 자동 편입된다).
{
  let checked = 0;
  for (const h of DEFAULT_HOOKS) {
    const f = path.join(HOOK_EX_DIR, `${h.id}.org-hook.mjs`);
    if (!fs.existsSync(f)) continue;
    assert.equal(h.source_code, fs.readFileSync(f, "utf8"),
      `훅 '${h.id}' 소스가 kit/hooks/examples/${h.id}.org-hook.mjs 와 다름 — 'node scripts/sync-seed-hooks.mjs' 를 실행하세요(default-content.ts 를 직접 고치지 말 것)`);
    checked++;
  }
  assert.ok(checked >= 3, `예제 파일 기반 훅이 최소 3종이어야 함(project-pull·project-pull-turn·knowledge-recall), 실제 ${checked}`);
  ok(`시딩 훅 ${checked}종이 kit/hooks/examples/ SoT 와 바이트 일치(하드에딧·DB 재오염 가드)`);
}

// ── 공유폴더 pull 훅의 '쓰기 자격 게이트' 존재 강제 — 이게 빠지면 사용자 폴더가 조용히 파괴된다(#905 P1-②). ──
//  배경: pull 훅은 **찾은 폴더에 서버 파일을 덮어쓰고 stdout 을 안 낸다**(무음). 그래서 '여기 써도 되는가' 판정이
//   생명이다. #3787 에서 그 판정의 **권위가 로컬 마커 → 서버**로 옮겨졌다(마커는 오프라인 폴백 캐시로 강등):
//   종전 폴백(경로 모양 추측 livelyOwnedDir)은 노드의 자리 `<shared root>/project/<id>` 에서 **항상 거짓**이라
//   로컬 세션의 동기화가 통째로 죽어 있었다. 여기서 강제하는 것은 **게이트의 존재**이지 그 구현이 아니다.
//  누가 게이트를 지우면 여기서 걸린다. 실제 동작 증명은 project-pull-gate.test.mjs 가 훅을 돌려서 한다.
{
  for (const id of ["project-pull", "project-pull-turn"]) {
    const h = DEFAULT_HOOKS.find((x) => x.id === id);
    assert.ok(h, `pull 훅 '${id}' 이 시드에 없음`);
    const src = h!.source_code;
    // ① 권위 조회 — 서버에 '이 노드에서 어디에 무슨 모드로' 를 묻는다.
    assert.ok(/async function askServer\(/.test(src) && /await askServer\(/.test(src),
      `훅 '${id}' 이 서버 권위(askServer)를 묻지 않음 — 판정 근거가 사라지면 아무 폴더에나 쓰게 된다(#3787)`);
    // ② 오프라인 폴백 — 마커 캐시. 서버가 안 잡힐 때도 **추측이 아니라 서버가 저술한 값**으로만 판정한다.
    assert.ok(/function fromCache\(/.test(src) && /\?\?\s*fromCache\(/.test(src),
      `훅 '${id}' 에 마커 캐시 폴백(fromCache)이 없음 — 서버가 안 잡히면 판정 근거가 없어진다`);
    // ③ 실제로 걸리나 — 모드가 none·미지이면 조기 return.
    assert.ok(/mode === "none"\)\s*return/.test(src),
      `훅 '${id}' 이 모드 none 에서 조기 return 하지 않음 — 게이트가 선언만 되고 안 걸림`);
    // ④ 구 work.mjs 마커 무회귀 폴백 — 그 설치의 동기화가 조용히 끊기면 안 된다.
    assert.ok(/function legacyWorkDir\(/.test(src),
      `훅 '${id}' 에 구 work.mjs 마커 폴백(legacyWorkDir)이 없음 — sync 키 없는 기존 설치의 동기화가 끊긴다`);
  }
  ok("pull 훅 2종에 쓰기 자격 게이트(서버 권위 + 캐시 폴백 + none 조기return + 구 마커 무회귀) 존재");
}

// ── #3787 — cwd 싱크 3종은 **기본 설치에서 켜져 있어야** 한다. ──
//  「프로젝트 세션이면 그 프로젝트 자료가 cwd 에 있다」는 실행 위치와 무관하게 성립해야 하는 계약이고,
//  기본 꺼짐이면 로컬 노드 세션에선 그 계약이 거짓이 된다(자료도 안 오고, 만든 것도 안 올라간다).
//  매니지드(colocated)는 셋 다 즉시 no-op 이라 비용이 안 붙는다 — 켜 두는 쪽의 손해가 없다.
{
  for (const id of ["project-pull", "project-pull-turn", "project-pull-tool",
    "project-push", "project-push-tool", "project-push-turn"]) {
    const h = DEFAULT_HOOKS.find((x) => x.id === id);
    assert.ok(h, `동기화 훅 '${id}' 이 시드에 없음`);
    assert.equal(h!.enabled, true, `동기화 훅 '${id}' 이 기본 꺼짐 — 로컬 노드 세션에서 cwd 싱크 계약이 깨진다(#3787)`);
  }
  // push 는 두 이벤트에 걸린다 — Stop 만이면 턴 하나가 통째로 싱크 지연이고, PostToolUse 만이면 Bash 밖 변경을 놓친다.
  // #3787 — pull 계기가 SessionStart·UserPromptSubmit 뿐이면 **사람 지시 없이 오래 도는 세션**은 턴 내내 새
  //  자료를 못 받는다. 그 구멍을 PostToolUse 판이 막는다(같은 소스, 최소 간격만 다름).
  const pullTool = DEFAULT_HOOKS.find((x) => x.id === "project-pull-tool")!;
  const pullTurn = DEFAULT_HOOKS.find((x) => x.id === "project-pull-turn")!;
  assert.equal(pullTool.event, "PostToolUse", "project-pull-tool 은 PostToolUse 여야 한다");
  assert.equal(pullTool.source_code, pullTurn.source_code, "pull 두 판은 **같은 소스**여야 한다(복제하면 반드시 갈라진다)");
  assert.ok(/PULL_MIN_INTERVAL_MS/.test(pullTool.source_code), "PostToolUse 판의 자기제한이 소스에 없다 — 도구마다 네트워크를 탄다");

  const tool = DEFAULT_HOOKS.find((x) => x.id === "project-push-tool")!;
  assert.equal(tool.event, "PostToolUse", "project-push-tool 은 PostToolUse 여야 한다");
  // #3787 — 매처를 도구 이름으로 좁히면 «도구를 안 쓰는 변경»(터미널 드롭·탐색기·다른 앱의 저장)이 통째로 빠진다.
  //  선검사가 네트워크 앞에서 끝나므로(로컬 walk 0.02~0.13ms, 무변경이면 왕복 0) 넓혀도 비용이 거의 없다.
  assert.equal(tool.matcher, ".*", "project-push-tool 매처가 좁다 — 파일은 어떤 도구를 쓰는 턴에도 바뀐다");

  // up-sync 계기 전수 — **하나라도 빠지면 그만큼 파일이 늦게 간다.** Stop·PostToolUse 만이던 동안, 사람이
  //  파일을 넣고 바로 지시를 치면 그 변경이 턴 하나를 통째로 기다렸다(2026-09-14 원준님 실측).
  const upEvents = new Set(DEFAULT_HOOKS.filter((x) => /^project-push/.test(x.id) && x.enabled).map((x) => x.event));
  //  SessionStart 판(project-push-start)은 뺐다(#6822) — 세션이 닫힌 사이의 변경은 첫 지시 판이 같은 길로 올린다. 그래서 지시 판이 빠지면 안 된다.
  //   지시 이벤트가 없는 하네스(antigravity)는 도구 판 · 턴 끝 판이 올린다.
  for (const ev of ["Stop", "PostToolUse", "UserPromptSubmit"]) {
    assert.ok(upEvents.has(ev), `up-sync 가 ${ev} 에 안 걸려 있다 — 그 계기의 변경은 다음 턴까지 안 올라간다`);
  }
  //  같은 소스 한 파일이어야 한다 — 복제하면 반드시 갈라진다(push 는 팀 문서를 지우고 덮을 수 있는 훅이다).
  for (const id of ["project-push-tool", "project-push-turn"]) {
    assert.equal(DEFAULT_HOOKS.find((x) => x.id === id)!.source_code,
      DEFAULT_HOOKS.find((x) => x.id === "project-push")!.source_code, `${id} 가 project-push 와 다른 소스다`);
  }
  assert.equal(DEFAULT_HOOKS.find((x) => x.id === "project-push")!.event, "Stop", "project-push 는 Stop 이어야 한다(놓친 것 쓸어담는 그물)");
  ok("cwd 싱크 훅 4종이 기본 켜짐 + push 가 Stop·PostToolUse 양쪽에 걸림(#3787)");
}

// ── #6822 — 기본 훅에서 뺀 것이 되돌아오지 않는다 · 시드 스킬이 없는 훅을 짝으로 가리키지 않는다. ──
//  되돌아오는 길은 둘이다: 우리 조직 DB 를 통째로 뜨는 capture(그 훅이 우리에겐 남아 있다) · 예제 파일을 다시 넣는 것.
{
  const ids = new Set(DEFAULT_HOOKS.map((h) => h.id));
  assert.equal(RETIRED_SEED_HOOKS.length, 6, "은퇴 시드 훅 목록이 줄었다 — 지우면 옛 판이 심은 행을 거둘 자리가 사라진다");
  for (const id of RETIRED_SEED_HOOKS) {
    assert.ok(!ids.has(id), `은퇴한 훅 '${id}' 이 기본 훅에 있다 — 심고 거두기를 되풀이한다`);
    assert.ok(!fs.existsSync(path.join(HOOK_EX_DIR, `${id}.org-hook.mjs`)), `은퇴한 훅 '${id}' 의 예제 파일이 남아 있다`);
  }
  for (const s of DEFAULT_SKILLS) if (s.paired_hook_id) assert.ok(ids.has(s.paired_hook_id), `스킬 '${s.id}' 이 시드에 없는 훅 '${s.paired_hook_id}' 을 짝으로 가리킨다`);
  ok(`은퇴 시드 훅 ${RETIRED_SEED_HOOKS.length}종이 기본 훅에 없음 + 시드 스킬의 짝이 모두 시드에 있음(#6822)`);
}

// ── #5197 — 자동 소환의 주입 기록은 압축 때 비워진다. 그 판이 빠지면 압축으로 사라진 지식이 그 대화에 다시는 안 온다. ──
//  PreCompact 여야 한다: 주입이 되는 세 하네스(claude·codex·cursor)에 다 있는 이벤트다(cursor 엔 PostCompact 가 없다).
{
  const recall = DEFAULT_HOOKS.find((x) => x.id === "knowledge-recall")!;
  const compact = DEFAULT_HOOKS.find((x) => x.id === "knowledge-recall-compact");
  assert.ok(compact, "압축 판 knowledge-recall-compact 가 시드에 없음");
  assert.equal(compact!.event, "PreCompact", "압축 판은 PreCompact 여야 한다");
  assert.equal(compact!.source_code, recall.source_code, "두 판은 **같은 소스**여야 한다 — 복제하면 기록 열쇠가 갈라져 비우기가 조용히 빗나간다");
  assert.equal(compact!.harness, recall.harness, "두 판의 하네스가 다르면 주입만 되고 안 비워지는 하네스가 생긴다");
  assert.equal(compact!.enabled, true, "압축 판이 기본 꺼짐이면 압축 뒤 재주입이 사라진다");
  // 소환 블록은 프로젝트 규칙 앞에 나와야 한다. 러너가 출력을 sort·id 순으로 잇고, 합친 출력이 길면 하네스가 앞부분만 보여 준다
  //  (claude 는 1만 자를 넘으면 앞 2KB 미리보기, cursor 어댑터는 앞 9,500자). 뒤에 붙으면 첫 턴 소환이 통째로 묻히는데,
  //  기록에는 «넣음» 으로 남아 그 대화에 다시 오지 않는다(실측: 잘린 52건 중 소환이 묻힌 18건, 16건이 첫 사람 턴).
  const agents = DEFAULT_HOOKS.find((x) => x.id === "project-agents-inject")!;
  assert.ok(recall.sort < agents.sort || (recall.sort === agents.sort && recall.id < agents.id),
    `knowledge-recall(sort ${recall.sort}) 이 project-agents-inject(sort ${agents.sort}) 뒤에 나온다 — 긴 AGENTS.md 에 묻힌다`);
  ok("자동 소환 압축 판이 PreCompact · 같은 소스 · 같은 하네스 · 기본 켜짐 + 소환 블록이 프로젝트 규칙 앞(#5197)");
}

// ── #5611 — 대화 캡처는 세션이 내려갈 때(SessionEnd)도 돈다. 그 판이 빠지면 Stop 이 안 뜬 턴 끝(사람이 끊음 · 사용 한도)이
//  보관·자동 끔 뒤 중앙 기록에 영영 안 들어가, 꺼진 노드 세션 대화창이 마지막 질문 앞에서 끝난다(빈 채로 남기도 한다). ──
{
  const turn = DEFAULT_HOOKS.find((x) => x.id === "session-log-capture")!;
  const end = DEFAULT_HOOKS.find((x) => x.id === "session-log-capture-end");
  assert.ok(end, "SessionEnd 판 session-log-capture-end 가 시드에 없음");
  assert.equal(end!.event, "SessionEnd", "내려갈 때 판은 SessionEnd 여야 한다(tmux 를 내려도 뜨는 이벤트)");
  assert.equal(end!.source_code, turn.source_code, "두 판은 **같은 소스**여야 한다 — 복제하면 정책·모드 판정이 갈라진다");
  assert.ok(end!.source_code.includes('"SessionEnd"'), "소스가 SessionEnd 입력을 알아봐야 한다(앞에서 붙잡지 않고 뒤의 판에 맡긴다)");
  assert.equal(end!.harness, turn.harness, "두 판의 하네스가 다르면 내려갈 때 안 올라가는 하네스가 생긴다");
  assert.equal(end!.enabled, turn.enabled, "새 설치의 켜짐 여부가 턴 끝 판과 같아야 한다");
  assert.ok(end!.timeout_sec <= 9, `러너의 SessionEnd 상한(10초) 안이어야 한다 — ${end!.timeout_sec}초`);
  assert.ok(DEFAULT_HOOKS.indexOf(end!) > DEFAULT_HOOKS.indexOf(turn), "본 판이 먼저 심겨야(승격까지 끝나야) 새 판이 그 켜짐을 따른다");
  const seedSrc = fs.readFileSync(path.join(REPO_ROOT, "src", "org", "delivery", "seed-content.ts"), "utf8");   // dist 에서 돌아도 원본을 읽는다
  assert.match(seedSrc, /SEED_ENABLED_FOLLOWS[^=]*=\s*\{[^}]*"session-log-capture-end":\s*"session-log-capture"/,
    "처음 심을 때 켜짐을 턴 끝 판에서 따라야 한다 — 운영자가 끈 조직에 내려갈 때 판만 켜진 채 심기면 대화가 올라간다");
  ok("대화 캡처 SessionEnd 판 — 같은 소스 · 같은 하네스 · 상한 안 · 처음 켜짐은 턴 끝 판을 따른다(#5611)");
}

// ── 자동 소환 v2 나중 전달 훅(#6183, 2026-12-14) — 매니지드는 v2 가 기본 on 이라 시딩이 이 훅 둘을 켠다. ──
//  규칙(켜는 조건)은 recall-v2-config promoteDeliverHooks 의 PG 시험(recall-v2.pg-test V23)이 본다. 여기는 «시딩이 그것을 부르나» 와
//  «시드 정의는 꺼짐 그대로(셀프호스트 기본)» 를 잠근다 — 정의를 켜짐으로 바꾸면 구축형 박스의 도구 호출마다 쓸모없는 훅이 돈다.
{
  for (const id of ["knowledge-recall-deliver", "knowledge-recall-stop"]) {
    const h = DEFAULT_HOOKS.find((x) => x.id === id);
    assert.ok(h, `시드 훅 '${id}' 이 없음`);
    assert.equal(h!.enabled, false, `'${id}' 의 시드 정의는 꺼짐이어야 한다(셀프호스트 기본) — 매니지드는 시딩이 켠다`);
    assert.equal(h!.harness, "all", `'${id}' 을 코덱스에서도 받을 수 있어야 한다`);
  }
  const seedSrc = fs.readFileSync(path.join(REPO_ROOT, "src", "org", "delivery", "seed-content.ts"), "utf8");
  const loopEnd = seedSrc.indexOf("디폴트 훅 시딩 실패(건너뜀)");
  const call = seedSrc.indexOf("promoteDeliverHooks()");
  assert.ok(loopEnd > 0 && call > loopEnd, "시딩이 시드 훅 행을 만든 뒤 promoteDeliverHooks() 를 불러야 한다 — 그래야 매니지드 워크스페이스의 나중 전달 훅이 켜진다");
  ok("자동 소환 v2 나중 전달 훅 — 시드 정의는 꺼짐 · 시딩이 훅 행을 만든 뒤 매니지드 켜기를 부른다(#6183)");
}

// ── 앞뒤가 있는 시드 훅 짝은 sort 가 **엄격히** 달라야 한다 — 러너는 같은 sort 를 동시에 돌린다. ──
//  같으면 둘이 겹쳐 돌아, 같은 동기화 원장을 다시 쓰는 짝은 한쪽 기록이 덮이고(push-tool/pull-tool),
//  프로젝트가 붙기 전에 받고·규칙을 싣는 짝은 첫 지시 턴을 빈손으로 지나간다(auto-bind 뒤의 둘).
{
  const PAIRS: Array<[later: string, earlier: string, event: string]> = [
    ["project-push-tool", "project-pull-tool", "PostToolUse"],
    ["project-pull-turn", "project-auto-bind", "UserPromptSubmit"],
    ["project-agents-inject", "project-auto-bind", "UserPromptSubmit"],
    ["project-push-turn", "project-pull-turn", "UserPromptSubmit"],
  ];
  const hookOf = (id: string, event: string) => {
    const h = DEFAULT_HOOKS.find((x) => x.id === id);
    assert.ok(h, `시드 훅 '${id}' 이 없음`);
    assert.equal(h!.event, event, `시드 훅 '${id}' 은 ${event} 여야 한다`);
    return h!;
  };
  for (const [later, earlier, event] of PAIRS) {
    const a = hookOf(later, event), b = hookOf(earlier, event);
    assert.ok(a.sort > b.sort, `${event}: '${later}'(sort ${a.sort}) 가 '${earlier}'(sort ${b.sort}) 보다 엄격히 뒤여야 한다 — 같으면 동시에 돈다`);
  }
  ok("앞뒤가 있는 시드 훅 짝 4쌍의 sort 가 엄격히 오름차순(같은 sort 동시 실행에 겹치지 않음)");
  //  #6793 — 본문에 `lively-hook-order: free` 를 밝힌 시드 훅은 러너가 묶음 차례 밖에서(뜨자마자) 돌린다. 앞뒤가 있는 짝에 들면 안 되고,
  //   그 표식을 다는 훅은 이 목록뿐이다 — 자료 동기화·프로젝트 붙이기·이름짓기 안내(앞 훅이 적어 둔 것을 읽는다)에 잘못 달리면 차례가 깨진다.
  const FREE_RE = /lively-hook-order\s*:\s*free\b/;
  const freeIds = DEFAULT_HOOKS.filter((h) => FREE_RE.test(h.source_code)).map((h) => h.id).sort();
  assert.deepEqual(freeIds, ["knowledge-recall", "knowledge-recall-compact", "knowledge-recall-deliver", "knowledge-recall-stop", "session-apps-inject"],
    `차례 없는 시드 훅 목록이 바뀌었다 — 앞 훅의 결과에 기대지 않는지 확인하고 이 목록을 고친다: ${freeIds.join(", ")}`);
  for (const [later, earlier] of PAIRS) {
    assert.ok(!freeIds.includes(later) && !freeIds.includes(earlier), `앞뒤 짝(${earlier} → ${later})의 훅이 차례 없는 표식을 달았다`);
  }
  ok("차례 없는 시드 훅(lively-hook-order: free)은 정해진 다섯뿐이고 앞뒤 짝에 들지 않는다");
}

// ── 스킬 무결성 + 짝훅 참조 해결(paired_hook_id → 실제 시드 훅) ──
{
  const ids = new Set<string>();
  const hookIds = new Set(DEFAULT_HOOKS.map((h) => h.id));
  for (const s of DEFAULT_SKILLS) {
    assert.ok(s.id && !ids.has(s.id), `스킬 id 누락/중복: ${s.id}`); ids.add(s.id);
    assert.ok(KINDS.has(s.kind), `스킬 '${s.id}' kind 불량: ${s.kind}`);
    assert.ok(s.body && s.body.trim().length > 0, `스킬 '${s.id}' body 비어있음`);
    assert.ok(HARNESSES.has(s.harness), `스킬 '${s.id}' harness 불량: ${s.harness}`);
    if (s.paired_hook_id) {
      assert.ok(hookIds.has(s.paired_hook_id), `스킬 '${s.id}' 짝훅 '${s.paired_hook_id}' 이 시드 훅에 없음 — enforcement 훅 유실`);
    }
  }
  assert.ok(DEFAULT_SKILLS.length >= 12, `기대 스킬 ≥12, 실제 ${DEFAULT_SKILLS.length}`);
  ok(`스킬 ${DEFAULT_SKILLS.length}종 무결성(고유 id·kind·body·짝훅 참조 해결)`);
}

// ── 지식 무결성 ──
{
  const names = new Set<string>();
  for (const k of DEFAULT_KNOWLEDGE) {
    assert.ok(k.name && !names.has(k.name), `지식 name 누락/중복: ${k.name}`); names.add(k.name);
    assert.ok(k.body_md && k.body_md.trim().length > 0, `지식 '${k.name}' body_md 비어있음`);
    assert.ok(INJECTIONS.has(k.injection), `지식 '${k.name}' injection 불량: ${k.injection}`);
    assert.equal(k.lifecycle, "active", `지식 '${k.name}' lifecycle 은 active 여야 시드된다`);
  }
  ok(`지식 ${DEFAULT_KNOWLEDGE.length}종 무결성(고유 name·body·injection·active)`);
}

// ── 배포 안전성 회귀 가드 — 훅·스킬 본문에 하드코딩 시크릿·라이블리 내부 호스트·절대경로가 새지 않았는지. ──
//  디폴트는 모든 고객 박스에 배포되므로, 라이블리 전용 자산이 섞이면 유출·파손. 게이트웨이 주소·토큰은
//  멤버 env(LIVELY_TOKEN/gateway-url)에서 읽어야 하며 본문에 리터럴로 박히면 안 된다.
{
  const LEAK = [
    { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, why: "개인키" },
    { re: /\bAKIA[0-9A-Z]{16}\b/, why: "AWS 액세스키" },
    { re: /\bsk-[A-Za-z0-9]{20,}\b/, why: "API 시크릿키" },
    { re: /lvly\.io/, why: "라이블리 내부 호스트" },
    { re: /@snu\.ac\.kr/, why: "개인 이메일" },
    { re: /\/Users\/[a-z]/, why: "맥 절대경로" },
    { re: /\/home\/[a-z][a-z0-9]+\//, why: "리눅스 홈 절대경로" },
  ];
  // #878 스킬(고객이 보는 마크다운 본문·설명)에 지식 KN_LEAK 과 동형의 구조적 트립와이어 — 내부 링크·시딩
  //  자기참조·메타블록. closeout 이 지식→스킬로 이동하며 스킬 본문 SoT 가 DB 캡처가 됐는데(각색 파일 레이어
  //  없음), 종전 스킬 스캔은 시크릿·경로만 봐서 [[내부링크]]·메타블록을 놓쳤다(지식은 KN_LEAK 이 봤다). 그
  //  구멍을 메운다. 훅(JS 소스)은 별개라 미적용([[·"고객 박스" 가 코드엔 정당히 나올 수 있다).
  //  ⚠ exempt: llm-wiki-init-* 스킬은 위키링크 문법([[…]]) 자체를 가르치는 게 목적이라 [[ 는 정당한 교육
  //   콘텐츠다(고객이 자기 위키에서 쓸 문법 예시 — 우리 내부 지식으로의 댕글링이 아니다). 그 스킬에서만 [[ 룰을
  //   면제한다. 자기참조·메타블록 룰은 그 스킬에도 그대로 적용된다.
  const MD_ASSET_LEAK: Array<{ re: RegExp; why: string; exempt?: (id: string) => boolean }> = [
    { re: /\[\[/, why: "위키 내부 링크([[…]]) — 고객 박스엔 대상이 없어 댕글링", exempt: (id) => /^llm-wiki-/.test(id) },
    { re: /src\/org\/delivery\/(seed-knowledge|default-content)/, why: "시딩 메커니즘 자기참조(내부 경로)" },
    { re: /고객 박스에도 시딩|이 (루틴|지식|스킬)은 .*고객 박스/, why: "시딩 메타블록(우리 내부 운영 설명)" },
  ];
  const scan = (label: string, id: string, text: string) => {
    for (const { re, why } of LEAK) assert.ok(!re.test(text), `${label} '${id}' 에 ${why} 로 보이는 리터럴이 있음 — 디폴트 배포 부적합`);
  };
  for (const h of DEFAULT_HOOKS) scan("훅", h.id, h.source_code);
  for (const s of DEFAULT_SKILLS) {
    const text = s.body + " " + (s.description ?? "") + " " + JSON.stringify(s.frontmatter);
    scan("스킬", s.id, text);
    for (const { re, why, exempt } of MD_ASSET_LEAK) {
      if (exempt && exempt(s.id)) continue;
      assert.ok(!re.test(text), `스킬 '${s.id}' 에 ${why} 로 보이는 것이 있음 — 고객 배포 부적합(스킬 본문·설명은 고객 맥락으로 각색)`);
    }
  }
  ok("배포 안전성 — 훅·스킬 본문에 시크릿·내부호스트·절대경로 없음 + 스킬 구조 트립와이어([[·자기참조·메타블록)");
}

// ── #846 시딩 지식 SoT 동기화 가드 — default-content.ts 의 지식 본문·메타 == seed-knowledge/ 파일. ──
//  왜: 지식 시딩본은 dev WIKI DB 를 그대로 캡처하면 내부 사고·[[링크]]·타 고객사명이 새어 나가(v0.1.148~150
//  실측 유출) 고객 맥락으로 각색해야 한다. 그 각색본의 SoT 를 seed-knowledge/<name>.md 로 옮겨 capture(DB)가
//  덮지 못하게 했다. default-content.ts(baked·런타임 시드)는 그 파일에서 재생성되며, 여기서 둘이 바이트
//  일치함을 강제한다 — default-content.ts 를 손으로 고치거나 옛 capture 로 DB 본문을 도로 굳히면 이 테스트가
//  깨진다. 고치는 법: seed-knowledge/<name>.md 편집 후 `node scripts/sync-seed-knowledge.mjs`.
{
  const meta: Array<Record<string, any>> = JSON.parse(fs.readFileSync(path.join(SEED_DIR, "manifest.json"), "utf8"));
  const seedNames = meta.map((m) => m.name).sort();
  const dcNames = DEFAULT_KNOWLEDGE.map((k) => k.name).sort();
  assert.deepEqual(seedNames, dcNames, "manifest.json 의 지식 이름이 DEFAULT_KNOWLEDGE 와 불일치 — 한쪽만 추가/삭제됨");
  for (const m of meta) {
    const k = DEFAULT_KNOWLEDGE.find((x) => x.name === m.name)!;
    const body = fs.readFileSync(path.join(SEED_DIR, `${m.name}.md`), "utf8");
    assert.equal(k.body_md, body, `'${m.name}' 본문이 seed-knowledge/${m.name}.md 와 다름 — 'node scripts/sync-seed-knowledge.mjs' 를 실행하세요(default-content.ts 를 직접 고치지 말 것)`);
    for (const f of ["title", "injection", "provenance", "lifecycle", "is_wiki", "type"] as const) {
      assert.equal((k as any)[f], m[f], `'${m.name}' 의 ${f} 가 manifest.json 과 다름 — sync 필요`);
    }
  }
  ok(`시딩 지식 ${meta.length}종이 seed-knowledge/ SoT 와 일치(본문·메타 바이트 대조 — 하드에딧·DB 재오염 가드)`);
}

// ── #846 배포 안전성 — 시딩 지식 본문·제목에 '고객 박스로 새면 안 되는 내부 흔적'이 없는지. ──
//  구조적 트립와이어: [[내부 링크]](고객 박스엔 대상 지식이 없어 댕글링) · 시딩 메커니즘 자기참조 ·
//  메타블록 · 시크릿/내부호스트/절대경로. (closeout 회귀는 [[]]+메타블록으로, domainmap 유출은 [[]]로
//  여기서 걸렸을 것이다.) ⚠ 한계: 타 고객사명·사내 인물 같은 '평문 이름' 유출은 정규식으로 못 잡는다 —
//  그건 seed-knowledge/*.md 를 사람이 각색할 때 + knowledge_save 의 seed_warning 리마인더가 막는 몫이다.
{
  const KN_LEAK = [
    { re: /\[\[/, why: "위키 내부 링크([[…]]) — 고객 박스엔 대상이 없어 댕글링" },
    { re: /src\/org\/delivery\/(seed-knowledge|default-content)/, why: "시딩 메커니즘 자기참조(내부 경로)" },
    { re: /고객 박스에도 시딩|이 (루틴|지식)은 .*고객 박스/, why: "시딩 메타블록(우리 내부 운영 설명)" },
    { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, why: "개인키" },
    { re: /\bAKIA[0-9A-Z]{16}\b/, why: "AWS 액세스키" },
    { re: /lvly\.io/, why: "라이블리 내부 호스트" },
    { re: /@snu\.ac\.kr/, why: "개인 이메일" },
    { re: /\/Users\/[a-z]/, why: "맥 절대경로" },
  ];
  for (const k of DEFAULT_KNOWLEDGE) {
    for (const { re, why } of KN_LEAK) {
      assert.ok(!re.test(k.body_md), `시딩 지식 '${k.name}' 본문에 ${why} 로 보이는 것이 있음 — 고객 배포 부적합(seed-knowledge/${k.name}.md 각색)`);
      assert.ok(!re.test(k.title ?? ""), `시딩 지식 '${k.name}' 제목에 ${why} 로 보이는 것이 있음`);
    }
  }
  ok("배포 안전성 — 시딩 지식 본문·제목에 내부 링크·시딩메타·시크릿·내부호스트·절대경로 없음");
}

console.log(`\n${pass} passed`);
