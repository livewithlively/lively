// 외부 앱 연결 스킬(connect-skills.ts) 계약 — 원본 동기화 · 길 상태(판 없음) · 앱 등록 안내 · 잠금 · 배포 병합 · 유출 가드(#4970).
//  사양: 정책 P1~P11 · 엣지 E1~E18(아래 각 블록 머리에 표기). DB 없이 도는 순수 검증 —
//  잠금 거절(E11)은 핸들러가 DB 를 건드리기 **전에** 409 를 던지는지로 본다(DB 가 없어 그 뒤로 가면 다른 에러가 난다).
//  실행: npm run build && node dist/org/delivery/connect-skills.test.js
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CONNECT_SKILL_SOURCES } from "./connect-skills.sources.js";
import {
  CONNECT_COMMON_SOURCE, CONNECT_LEAD_SOURCE, CONNECT_NON_APP_SKILLS, CONNECT_SKILL_SPECS, REGISTRATION_SLOT, assembleConnectBody, connectSkills, connectSource, connectVariant,
  effectiveAsset, isLockedSkill, lockedSkillIds, withLockedAssets,
} from "./connect-skills.js";
import { APP_REGISTRATIONS, registrationMarkdown } from "../connect-registration.js";
import { DEFAULT_SKILLS } from "./default-content.js";
import { assetContentHash } from "../store/harness-assets.js";
import { joinAppTools } from "../../apps/builtin-tools.js";
import { registry } from "../../capabilities/index.js";
import { CAPTURE_TARGET_NAMES } from "../../capabilities/browser-capture.js";

// dist/org/delivery → ../../.. → repoRoot → src/org/delivery/connect-skills (seed-content.test.ts 와 같은 길)
const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SRC_DIR = path.join(REPO_ROOT, "src", "org", "delivery", "connect-skills");

await joinAppTools();   // 기본 앱의 도구까지(#6759)
let pass = 0;
const ok = (name: string) => { pass++; console.log(`ok  ${name}`); };

// ── E13 / P9 원본 동기화 — connect-skills.sources.ts == connect-skills/*.md (키·바이트) ──
{
  const files = fs.readdirSync(SRC_DIR).filter((f) => f.endsWith(".md")).sort();
  const fromFiles: Record<string, string> = {};
  for (const f of files) fromFiles[f.slice(0, -3)] = fs.readFileSync(path.join(SRC_DIR, f), "utf8");
  assert.ok(files.length > 0, "원본 폴더를 못 읽었다(경로 배선 확인)");
  assert.deepEqual(Object.keys(CONNECT_SKILL_SOURCES).sort(), Object.keys(fromFiles).sort(),
    "connect-skills.sources.ts 의 원본 목록이 connect-skills/*.md 와 다름 — 'node scripts/sync-connect-skills.mjs' 를 실행하세요");
  for (const k of Object.keys(fromFiles)) {
    assert.equal(CONNECT_SKILL_SOURCES[k], fromFiles[k], `원본 '${k}.md' 가 sources.ts 와 다름 — 'node scripts/sync-connect-skills.mjs' 를 실행하세요`);
  }
  ok(`E13 원본 ${files.length}개 == connect-skills.sources.ts`);
}

// ── E14 / P9 지시문 파일 이름 충돌 — claude.md·agents.md 는 대소문자를 안 가리는 파일시스템(macOS)에서 CLAUDE.md·AGENTS.md 로
//  읽혀, 이 폴더를 만지는 AI 세션에 스킬 본문이 지시문으로 주입된다(이 스킬을 쓰는 중 실제로 그렇게 읽혔다). ──
{
  const bad = fs.readdirSync(SRC_DIR).filter((f) => /^(claude|agents|gemini)\.md$/i.test(f));
  assert.deepEqual(bad, [], `지시문 파일과 이름이 겹치는 원본: ${bad.join(", ")} — 다른 키로 바꾸세요(예: claude-connector.md)`);
  ok("E14 원본 이름이 CLAUDE.md·AGENTS.md·GEMINI.md 와 겹치지 않음");
}

// ── P3·P4 카탈로그 — 스킬마다 원본 하나 · 판 파일(.managed·.selfhost)이 없다 · 고아 원본 없음 ──
//  (#4970 길) 스킬은 배포 방식으로 갈리지 않는다 — 갈림은 org_connect_status 의 길 상태다(상민님 2026-10-23).
{
  const ids = new Set<string>();
  const keys = [...CONNECT_SKILL_SPECS.map((s) => s.source), CONNECT_COMMON_SOURCE, CONNECT_LEAD_SOURCE];
  for (const spec of CONNECT_SKILL_SPECS) { assert.ok(!ids.has(spec.id), `스킬 id 중복: ${spec.id}`); ids.add(spec.id); }
  for (const key of keys) assert.ok(CONNECT_SKILL_SOURCES[key] !== undefined, `'${key}' 의 원본(${key}.md)이 없음`);
  const variants = Object.keys(CONNECT_SKILL_SOURCES).filter((k) => /\.(managed|selfhost)$/.test(k));
  assert.deepEqual(variants, [], `★ 판 파일이 남아 있다 — 배포 방식으로 가르지 않는다: ${variants.join(", ")}`);
  const orphan = Object.keys(CONNECT_SKILL_SOURCES).filter((k) => !keys.includes(k));
  assert.deepEqual(orphan, [], `어느 스킬도 쓰지 않는 원본: ${orphan.join(", ")}`);
  ok(`P3 카탈로그 ${CONNECT_SKILL_SPECS.length}종 — 원본 하나씩 · 판 파일 없음 · 고아 원본 없음`);
}

// ── E8 원본 해석 — 없으면 던진다(조용히 빈 본문을 내지 않는다) ──
{
  assert.throws(() => connectSource("no-such-app"), /no-such-app/);
  assert.equal(connectSource("a", { a: "A" }), "A");
  ok("E8 원본 해석 — 있으면 그것 · 없으면 던짐");
}

// ── E15 / P8 id 규칙 = 캡처 제외 규칙(capture-default-content.mjs isLockedConnectSkillId) · DEFAULT_SKILLS 와 겹치지 않음 ──
{
  const { isLockedConnectSkillId } = await import(pathToFileURL(path.join(REPO_ROOT, "scripts", "capture-default-content.mjs")).href) as { isLockedConnectSkillId: (id: string) => boolean };
  for (const id of lockedSkillIds()) {
    assert.ok(isLockedConnectSkillId(id), `잠긴 스킬 id '${id}' 를 캡처 스크립트가 제외하지 않음 — DEFAULT_SKILLS 로 되돌아온다`);
  }
  assert.ok(!isLockedConnectSkillId("liv"), "리브 점검 스킬은 잠긴 연결 스킬이 아니다");
  assert.ok(!isLockedConnectSkillId("liv-distill"), "liv-distill 은 잠긴 연결 스킬이 아니다");
  const leaked = DEFAULT_SKILLS.filter((s) => isLockedSkill(s.id)).map((s) => s.id);
  assert.deepEqual(leaked, [], `잠긴 스킬이 DEFAULT_SKILLS 에도 있음(이중 출처): ${leaked.join(", ")}`);
  ok("E15 잠긴 id 전부 캡처 제외 · 이웃 리브 스킬은 제외 안 됨 · DEFAULT_SKILLS 에 없음");
}

// ── E16 / P10 설명 길이 예산 — 스킬 설명은 모든 세션에 늘 깔린다 ──
{
  for (const s of CONNECT_SKILL_SPECS) {
    assert.ok(s.description.length <= 260, `'${s.id}' 설명이 ${s.description.length}자 — 260자 이하로`);
    assert.ok(s.summary.length > 0 && s.summary.length <= 60, `'${s.id}' summary 는 1~60자`);
  }
  const total = CONNECT_SKILL_SPECS.reduce((n, s) => n + s.description.length, 0);
  assert.ok(total <= 2200, `연결 스킬 설명 합계 ${total}자 — 2,200자 이하로(모든 세션 상시 비용)`);
  ok(`E16 설명 예산 — 스킬별 ≤260자 · 합계 ${total}자`);
}

// ── E6 / P2 판 선택 — managedMode 와 같은 술어 ──
{
  assert.equal(connectVariant({ LIVELY_TENANT_HEADER_SECRET: "x" } as NodeJS.ProcessEnv), "managed");
  assert.equal(connectVariant({} as NodeJS.ProcessEnv), "selfhost");
  assert.equal(connectVariant({ LIVELY_TENANT_HEADER_SECRET: "  " } as NodeJS.ProcessEnv), "selfhost", "공백 비밀은 매니지드가 아니다");
  ok("E6 판 선택 — 비밀 있음=managed · 없음/공백=selfhost");
}

// ── E7 / P3·P4 합치기 — 본문 = 원본(앱 등록 자리를 안내로 채워) + 공통, 제목 하나로 시작 ──
{
  let withReg = 0;
  for (const spec of CONNECT_SKILL_SPECS) {
    const body = assembleConnectBody(spec);
    assert.ok(body.startsWith("# "), `'${spec.id}' 본문은 제목(# )으로 시작해야 함`);
    assert.equal((body.match(/^# /gm) ?? []).length, 1, `'${spec.id}' 본문에 제목(# )이 하나여야 함 — 공통 부분·안내가 제목을 또 달았는지 확인`);
    assert.ok(body.trimEnd().endsWith(connectSource(CONNECT_COMMON_SOURCE).trim()), `'${spec.id}' 본문 끝에 공통 부분이 없음`);
    assert.ok(!body.includes(REGISTRATION_SLOT), `'${spec.id}' 본문에 앱 등록 자리가 그대로 남았다`);
    if (APP_REGISTRATIONS[spec.source]) {
      withReg++;
      assert.ok(body.includes(registrationMarkdown(spec.source)), `★ '${spec.id}' 본문에 앱 등록 안내(화면과 같은 글)가 없다`);
    }
  }
  assert.equal(withReg, Object.keys(APP_REGISTRATIONS).length, "앱 등록 안내가 있는 앱마다 그 스킬에 들어갔다");
  //  자리와 안내가 어긋나면 내려보내기 전에 던진다(조용히 안내 없는 본문을 내지 않는다).
  const fakeSpec = { ...CONNECT_SKILL_SPECS.find((s) => s.source === "gitlab")! };
  assert.throws(() => assembleConnectBody(fakeSpec, { gitlab: `# g\n${REGISTRATION_SLOT}`, _common: "c" }), /앱 등록 자리/, "안내 없는 앱에 자리");
  const slackSpec = CONNECT_SKILL_SPECS.find((s) => s.source === "slack")!;
  assert.throws(() => assembleConnectBody(slackSpec, { slack: "# s\n자리 없음", _common: "c" }), /앱 등록 자리/, "안내 있는 앱에 자리 없음");
  ok(`E7 합치기 — 원본+공통 · 앱 등록 안내 ${withReg}종이 자리에 들어감 · 어긋나면 던짐`);
}

// ── B1~B7 (#5965) 연결은 AI 가 브라우저로 대신 한다 — 머리 한 줄 · 공통 절 · 링크를 건네는 문장 · 도구 이름 · 비밀 값 ──
//  원준 2026-12-09 «연결 버튼 누르면 … 우측 창에 웹브라우저 띄워서 최대한 내 개입 없이». 종전 본문은 «링크를 주고 [허용]을 눌러 달라» 뿐이었다.
{
  const lead = connectSource(CONNECT_LEAD_SOURCE).trim();
  const common = connectSource(CONNECT_COMMON_SOURCE);
  // B1 본문마다 — 첫 줄 제목 · 빈 줄 · 머리 한 줄
  for (const spec of CONNECT_SKILL_SPECS) {
    const lines = assembleConnectBody(spec).split("\n");
    assert.ok(lines[0]!.startsWith("# "), `B1 '${spec.id}' 첫 줄이 제목이 아니다`);
    assert.equal(lines[1], "", `B1 '${spec.id}' 제목 아래가 빈 줄이 아니다`);
    assert.equal(lines[2], lead, `★ B1 '${spec.id}' 제목 바로 아래에 머리 한 줄이 없다`);
    assert.equal(lines[3], "", `B1 '${spec.id}' 머리 한 줄 아래가 빈 줄이 아니다`);
    assert.equal(assembleConnectBody(spec).split(lead).length, 2, `B1 '${spec.id}' 머리 한 줄이 한 번만 있어야 한다`);
  }
  assert.match(lead, /browser_status/, "B1 머리 한 줄이 브라우저가 있는지 재는 도구를 말한다");
  assert.equal(lead.split("\n").length, 1, "B1 머리는 한 줄이다");
  // B2 머리 원본이 없으면 던진다
  const slack = CONNECT_SKILL_SPECS.find((s) => s.source === "slack")!;
  const noLead: Record<string, string> = { ...CONNECT_SKILL_SOURCES }; delete noLead[CONNECT_LEAD_SOURCE];
  assert.throws(() => assembleConnectBody(slack, noLead), /_lead/, "B2 머리 원본이 없는데 본문이 나왔다");
  // B3 제목 없는 원본 — 머리가 맨 앞
  const gitlab = CONNECT_SKILL_SPECS.find((s) => s.source === "gitlab")!;
  assert.ok(assembleConnectBody(gitlab, { gitlab: "제목 없는 본문", _common: "c", _lead: "> L" }).startsWith("> L\n\n제목 없는 본문"), "B3 제목 없는 원본은 머리가 맨 앞");
  assert.ok(assembleConnectBody(gitlab, { gitlab: "# g\n\n본문", _common: "c", _lead: "> L" }).startsWith("# g\n\n> L\n\n본문"), "B3 제목 있는 원본은 제목 아래");
  // B4 공통 절 — «지키는 것» 보다 앞 · 다섯 도구
  const at = common.indexOf("### 브라우저로 대신 한다");
  assert.ok(at >= 0, "★ B4 공통 부분에 «브라우저로 대신 한다» 절이 없다");
  assert.ok(at < common.indexOf("### 지키는 것"), "B4 «브라우저로 대신 한다» 가 «지키는 것» 보다 앞이어야 한다");
  const sect = common.slice(at, common.indexOf("### 지키는 것"));
  for (const tool of ["browser_status", "browser_navigate", "browser_read", "browser_handoff", "browser_act"]) {
    assert.ok(sect.includes("`" + tool + "`"), `B4 «브라우저로 대신 한다» 가 ${tool} 를 말하지 않는다`);
  }
  assert.match(sect, /connected/, "B4 브라우저가 없을 때(connected 아님)의 길을 말한다");
  // B5 본문이 말하는 browser_* · vault_* 도구는 레지스트리에 있다
  const named = new Set<string>();
  for (const sk of connectSkills()) for (const m of sk.body.matchAll(/`((?:browser|vault)_[a-z_]+)`/g)) named.add(m[1]!);
  const gone = [...named].filter((n) => !registry.get(n));
  assert.deepEqual(gone, [], `B5 연결 스킬이 없는 브라우저 · 암호 관리 도구를 말한다: ${gone.join(", ")}`);
  assert.ok(named.size >= 6, `B5 도구 이름을 찾았다(배선) — ${named.size}개`);
  // B6 링크를 건네는 문장 — 같은 줄에 «브라우저가 있으면» 이 먼저
  let handed = 0;
  for (const spec of CONNECT_SKILL_SPECS) {
    for (const line of connectSource(spec.source).split("\n")) {
      if (!line.includes("링크를 주고 말한다")) continue;
      handed++;
      const b = line.indexOf("브라우저가 있으면");
      assert.ok(b >= 0 && b < line.indexOf("링크를 주고 말한다"), `★ B6 '${spec.id}' 가 브라우저 길 없이 링크부터 건넨다: ${line.slice(0, 80)}`);
    }
  }
  assert.equal(handed, 6, `B6 링크를 건네는 문장 6곳(slack·linear·github·google·notion·outlook) — ${handed}곳`);
  // B7 비밀 값 — 읽어 옮기지 않는다 · 종전 규칙 6 그대로
  assert.match(sect, /비밀 값은 읽지 않는다/, "B7 브라우저 절이 비밀 값을 읽지 말라고 한다");
  assert.match(common, /6\. \*\*비밀 값\(Client Secret·토큰·키\)은 화면에서 받는다\.\*\*/, "B7 종전 규칙 6 이 그대로 있다");
  assert.match(common, /브라우저를 쓸 수 있는데 링크를 건네고/, "B7 «하지 말 것» 에 링크 건네기가 있다");
  ok(`B1~B7 브라우저로 대신 한다 — 머리 한 줄 13종 · 공통 절 · 도구 ${named.size}개 · 링크 문장 ${handed}곳 · 비밀 값`);
}

// ── S1~S7 (#5965) 사람 몫은 로그인뿐 — 자료 정리 승인 · 로그인 아닌 화면 · 토큰은 보지 않고 저장 · [허용] 뒤 ──
//  S1 입구 스킬이 «자료 정리 승인» 을 알아듣고(설명 · 첫 문단) 그 절차를 갖는다 — state → start → 브라우저 → paste → state
//  S2 그 절차가 «비밀 값은 읽지 않는다» 의 예외인 까닭(일회용 · 서버만 가진 검증값 · 몇 분)을 말하고, 예외를 그 절차에만 묶는다
//  S3 공통 규칙 — 사람 몫은 로그인뿐 · 로그인이 아닌 화면은 넘기지 않는다 · «하지 말 것» 에 로그인 아닌 일 넘기기
//  S4 슬랙 — 워크스페이스 주소를 묻는 화면은 로그인이 아니다 → 이메일 로그인 화면(slack.com/signin)에서 로그인만 넘긴다
//  S5 토큰 앱 다섯 — browser_capture_secret 으로 저장(등록부 · 칸 허용 목록과 같은 이름) · 사람에게 시키는 줄은 «브라우저가 없으면» 아래에만
//  S6 사람에게 링크 · 단추를 건네는 줄은 모두 브라우저가 없을 때의 갈래다(브라우저가 있으면 링크를 대화에 붙이지 않는다)
//  S7 [허용] 뒤 — 상태 도구로 확인하고 about:blank · 라이블리 로그인 화면이 보여도 로그인을 부탁하지 않는다
{
  const srcOf = (k: string) => connectSource(k);
  const router = srcOf("_router");
  const common = srcOf("_common");
  // S1
  const routerSpec = CONNECT_SKILL_SPECS.find((sp) => sp.id === "liv-connect")!;
  assert.match(routerSpec.description, /자료 정리 승인/, "★ S1 입구 스킬 설명이 «자료 정리 승인» 을 모른다 — 그 요청이 이 스킬로 오지 않는다");
  const firstPara = router.split("\n\n")[1] ?? "";
  assert.match(firstPara, /`자료 정리 승인`/, "S1 첫 문단이 «자료 정리 승인» 요청을 그 절로 보낸다");
  const seatAt = router.indexOf("## 자료 정리 승인");
  assert.ok(seatAt >= 0, "★ S1 입구 스킬에 «자료 정리 승인» 절이 없다");
  const seat = router.slice(seatAt, router.indexOf("\n## ", seatAt + 5));
  const order = ['me_headless_login { action:"state"', "browser_status", 'me_headless_login { action:"start"', "browser_navigate", "browser_handoff", 'me_headless_login { action:"paste"', "about:blank"];
  let last = -1;
  for (const step of order) {
    const i = seat.indexOf(step, last + 1);
    assert.ok(i > last, `★ S1 자료 정리 승인 절차 순서가 어긋났다 — ${step}`);
    last = i;
  }
  assert.match(seat, /승인 화면이 나오면 다시 넘겨 «\[허용\]을 누른 뒤 가져오기에서 \[완료\]/);
  assert.ok(registry.get("me_headless_login")?.expose.mcp, "S1 me_headless_login 이 MCP 로 등록돼 있다");
  assert.match(seat, /인증 코드 · 다음 내용을 Claude Code 앱에 붙여넣으세요/, "S1 결과 화면을 알아볼 글");
  assert.match(seat, /코드를 대화에 쓰지 않는다/, "S1 코드는 대화에 쓰지 않는다");
  assert.match(seat, /브라우저가 없으면/, "S1 브라우저가 없을 때의 길");
  // S2
  assert.match(seat, /비밀 값은 읽지 않는다.{0,20}유일한 예외/, "★ S2 왜 이 코드만 읽어도 되는지(공통 규칙의 예외)를 말하지 않는다");
  for (const why of [/한 번만 쓰이/, /라이블리 서버만 가진 검증값/, /다른 곳에서는 쓸 수 없/, /몇 분 안에 만료/]) assert.match(seat, why, `S2 예외의 까닭 ${why}`);
  assert.match(seat, /이 절차 밖의 토큰 · 키에는 이 예외를 쓰지 않는다/, "S2 예외는 이 절차에만");
  assert.match(common, /예외는 하나뿐이다 — `liv-connect` 의 «자료 정리 승인»/, "S2 공통 규칙 쪽도 예외가 하나뿐이라고 말한다");
  // S3
  const sect = common.slice(common.indexOf("### 브라우저로 대신 한다"), common.indexOf("### 지키는 것"));
  assert.match(sect, /로그인과 사람이 결정할 동의 화면을 넘긴다/, "★ S3 공통 규칙에 로그인과 권한 동의 넘김이 없다");
  assert.match(sect, /넘기기 전에 정말 로그인 화면인지 본다/, "S3 넘기기 전에 로그인 화면인지 본다");
  assert.match(sect, /워크스페이스 주소/, "S3 로그인이 아닌 화면의 예(워크스페이스 주소)");
  assert.match(common, /로그인이 아닌 일\(워크스페이스 주소 넣기 · 토큰 만들기와 복사/, "S3 «하지 말 것» 에 로그인 아닌 일 넘기기");
  //  옛 문장 — 사람에게 로그인이 아닌 일을 넘기던 자리. 다시 들어오면 빨간불.
  const removed: Array<[string, string]> = [
    ["_common", "값을 복사해 라이블리에 넣는 것만 사람에게 넘긴다"],
    ["_common", "그래도 안 되면 지금 화면을 한 줄로 말하고 `browser_handoff` 로 넘긴다"],
    ["_router", "사람의 몫은 키를 발급해 화면에 넣는 것뿐이다"],
    ["slack", "비공개 채널은 목록에 없으니 사람이 이름을 말해야 한다"],
    ["outlook", "계정 종류를 묻는다"],
    ["figma", "사람에게 모을 파일의 링크를 받는다"],
    ["zotero", "그 8자(또는 주소 그대로)를 받는다"],
    ["google", "폴더 id 는 드라이브 폴더 주소 `…/folders/<id>` 의 끝부분이다."],
  ];
  for (const [k, text] of removed) assert.ok(!srcOf(k).includes(text), `★ S3 '${k}' 에 사람에게 로그인 아닌 일을 넘기던 문장이 남았다: ${text}`);
  // S4
  const slackSrc = srcOf("slack");
  assert.match(slackSrc, /워크스페이스의 Slack URL을 입력하세요/, "S4 슬랙이 띄우는 그 화면을 알아본다");
  assert.match(slackSrc, /이것은 로그인이 아니다 — 사람에게 넘기지 않는다/, "★ S4 워크스페이스 주소 화면을 사람에게 넘긴다");
  assert.match(slackSrc, /browser_navigate \{ url:"https:\/\/slack\.com\/signin" \}/, "★ S4 이메일 로그인 화면(slack.com/signin)을 열지 않는다");
  assert.ok(slackSrc.indexOf("slack.com/signin") < slackSrc.indexOf("`authorization_url` 로 돌아간다"), "S4 로그인 뒤 허용 주소로 돌아간다");
  //  S4b (원준 2026-12-13) 처음부터 로그인 화면 — authorization_url 을 먼저 열면 «Slack URL 입력» 화면이 뜬다.
  assert.match(slackSrc, /처음부터 `browser_navigate \{ url:"https:\/\/slack\.com\/signin" \}`/, "★ S4b 슬랙은 처음부터 로그인 화면을 열지 않는다");
  //  S4c (원준 2026-12-13 «여기 창 뜬 다음에 내가 고르게») 동의 화면의 워크스페이스는 사람이 고르고 [허용]도 사람이 누른다.
  assert.doesNotMatch(slackSrc, /워크스페이스는 당신이 고른다/, "★ S4c 슬랙 동의 화면의 워크스페이스를 아직 AI 가 고른다");
  assert.doesNotMatch(slackSrc, /멈추거나 묻지 않고 \[허용\]을 누른다/, "★ S4c 슬랙 동의 화면의 [허용]을 아직 AI 가 누른다");
  const consent = slackSrc.split("\n").find((l) => l.includes("동의 화면은 사람이 고르고 누른다")) ?? "";
  assert.match(consent, /browser_handoff/, "★ S4c 슬랙 동의 화면을 사람에게 넘기지 않는다");
  //  S4d 노션 — 워크스페이스 · 페이지 고르기를 사람에게 넘긴다(AI 가 «모두가 봐도 되는 페이지» 를 골라 체크하던 자리)
  const notionSrc = srcOf("notion");
  assert.doesNotMatch(notionSrc, /당신이 읽어 «모두가 봐도 되는 페이지» 로 보이는 것을 고르고/, "★ S4d 노션 페이지를 아직 AI 가 고른다");
  assert.match(notionSrc, /워크스페이스 · 페이지 고르기 — \*\*사람이 고른다\*\*/, "★ S4d 노션 워크스페이스 · 페이지를 사람이 고르지 않는다");
  const npick = notionSrc.split("\n").find((l) => l.includes("두 장을 한 번에 묶어")) ?? "";
  assert.match(npick, /browser_handoff/, "S4d 노션 고르기를 browser_handoff 로 넘긴다");
  //  S4e 공통 — 고르는 동의 화면은 사람에게 · «하지 말 것» 에 AI 가 골라 누르기
  assert.match(sect, /^4\. \*\*고르는 동의 화면은 사람에게 넘긴다\.\*\*/m, "★ S4e 공통 규칙 4 가 고르는 동의 화면을 사람에게 넘기지 않는다");
  assert.match(common.slice(common.indexOf("### 하지 말 것")), /외부 동의 화면에서 연결할 워크스페이스 · 읽을 페이지 · 저장소를 당신이 골라 \[허용\]을 누르는 것/, "S4e «하지 말 것»");
  // S5
  const tokenApps: Array<[string, string]> = [["clickup", "clickup_token"], ["figma", "figma_token"], ["gitlab", "gitlab_pat"], ["zotero", "zotero_token"], ["github", "github_pat"]];
  const cap = registry.get("browser_capture_secret");
  assert.ok(cap?.expose.mcp, "★ S5 browser_capture_secret 이 MCP 로 등록돼 있지 않다");
  assert.match(sect, /`browser_capture_secret \{ target \}`/, "S5 공통 규칙이 토큰 저장 도구를 말한다");
  for (const [app, kind] of tokenApps) {
    const src = srcOf(app);
    const named = `browser_capture_secret { target:"${kind}" }`;
    assert.ok(src.includes(named), `★ S5 '${app}' 가 ${named} 로 저장하지 않는다`);
    assert.ok((CAPTURE_TARGET_NAMES as readonly string[]).includes(kind), `S5 '${kind}' 가 저장 도구의 칸 허용 목록에 없다`);
    const ask = src.indexOf("사람에게: «");
    if (ask >= 0) {
      const noBrowser = src.lastIndexOf("브라우저가 없으면", ask);
      assert.ok(noBrowser >= 0 && noBrowser > src.lastIndexOf("브라우저가 있으면", ask), `★ S5 '${app}' 가 브라우저 갈래 밖에서 사람에게 토큰을 만들라고 한다`);
    }
    assert.ok(src.indexOf(named) < (ask >= 0 ? ask : Infinity), `S5 '${app}' 저장 도구 갈래가 사람 갈래보다 먼저`);
  }
  // S6
  const askRe = /«[^»]*(열어 주세요|눌러 주세요|만들어 주세요|붙여 넣어 주세요|붙여 주세요)/;
  let asks = 0;
  for (const spec of CONNECT_SKILL_SPECS) {
    let branch: "has" | "none" | null = null;
    for (const line of srcOf(spec.source).split("\n")) {
      if (/^#/.test(line)) { branch = null; continue; }
      const m = askRe.exec(line);
      if (!m) {
        if (/^(- )?브라우저가 있으면/.test(line)) branch = "has";
        else if (/브라우저가 없(으면|을 때)/.test(line)) branch = "none";
        continue;
      }
      if (line.includes("browser_handoff")) continue;   // 로그인만 넘기는 한 줄 — 사람 몫
      asks++;
      const sameLineNone = Math.max(line.indexOf("없으면"), line.indexOf("브라우저가 없")) ;
      const fine = branch === "none" || (sameLineNone >= 0 && sameLineNone < m.index);
      assert.ok(fine, `★ S6 '${spec.id}' 가 브라우저 갈래 밖에서 사람에게 링크 · 단추를 건넨다: ${line.slice(0, 90)}`);
    }
  }
  assert.ok(asks >= 10, `S6 사람에게 건네는 줄을 찾았다(배선) — ${asks}줄`);
  // S7
  const after = sect.split("\n").find((l) => l.startsWith("5. **잰 뒤에 말한다.**")) ?? "";
  assert.match(after, /상태 도구로 확인한 뒤에만 연결됐다고 한다/, "S7 [허용] 뒤 상태 도구로 확인");
  assert.match(after, /라이블리 로그인 화면이 보여도 사람에게 로그인을 부탁하지 않는다/, "★ S7 [허용] 뒤 라이블리 로그인 화면을 사람에게 넘긴다");
  const blank = after.indexOf('browser_navigate { url:"about:blank" }');
  assert.ok(blank > after.indexOf("상태 도구로 확인"), "★ S7 [허용] 뒤 확인하고 about:blank 로 비우지 않는다");
  ok(`S1~S7 사람 몫은 로그인뿐 — 자료 정리 승인 · 슬랙 이메일 로그인 · 토큰 앱 ${tokenApps.length}개 저장 도구 · 사람에게 건네는 줄 ${asks}줄 전부 브라우저 없는 갈래`);
}

// ── S10 (#5999 2026-12-12 스킬 검토) 지금 코드와 맞지 않던 지시를 다시 들이지 않는다 ──
//  S10a 수집기는 사람마다 하나 — «부른 사람의 연결로 바꾼다 · 워크스페이스에 하나» 경고는 클릭업에만 남는다
//  S10b 새 메일 수집은 «나만» — 구글 · 아웃룩이 «모두에게 보인다» 를 기본으로 말하지 않는다
//  S10c 내 수집기는 앱 상태 도구에서 — `org_collectors` 전체 목록에서 고르게 하지 않는다(남의 것이 섞인다)
//  S10d DB 조회 권한은 더한다 — access_set 이 통째로 바꾼다는 것과 기존 대상을 싣는 꼴
//  S10e git HTTPS 는 git 인증 칸 — capture 토큰(수집용 금고)으로 가지 않는다
//  S10f 공통 — capture 는 로그인 뒤 토큰 화면에서만 · [못 해요](declined) · 화면이 넣은 «[완료]를 눌렀어요» 말에 할 일
{
  const md = (f: string): string => fs.readFileSync(path.join(SRC_DIR, f), "utf8");
  const apps = ["slack", "linear", "github", "gitlab", "figma", "google", "outlook", "zotero", "notion"];
  for (const a of apps) {
    assert.doesNotMatch(md(`${a}.md`), /부른 사람의 (구글 )?연결|부른 사람의 메일함|수집기는 워크스페이스에 하나/, `★ S10a ${a} 에 낡은 «부른 사람의 연결로 바꾼다» 경고가 남았다(수집기는 사람마다 하나)`);
  }
  assert.match(md("clickup.md"), /부른 사람의 연결/, "S10a 클릭업은 워크스페이스에 하나라 경고가 남아야 한다");
  for (const a of ["google", "outlook"]) {
    assert.match(md(`${a}.md`), /메일함 주인만 본다\(나만\)/, `★ S10b ${a} — 새 메일 수집이 «나만» 이라고 말하지 않는다`);
    assert.doesNotMatch(md(`${a}.md`), /구성원 \*\*모두에게 보인다\*\*\(공개범위 규칙을 따로 정하지 않았다면\)/, `S10b ${a} 가 아직 «모두에게 보인다» 를 기본으로 말한다`);
  }
  assert.doesNotMatch(md("google.md"), /`org_collectors` 에서 그 수집기 id 를 찾아/, "★ S10c 구글이 내 수집기를 전체 목록에서 찾게 한다");
  assert.match(md("google.md"), /`org_google_collect` 의 `collectors\[\]\.collector_id`/, "S10c 구글 — 내 수집기 자리");
  assert.doesNotMatch(md("slack.md"), /preset `slack` 의 두 줄/, "S10c 슬랙이 전체 목록에서 수집기 두 줄을 찾게 한다");
  assert.match(md("db.md"), /org_db_source_access_set \{ name, members:\[…기존 members, 이 사람\], teams:\[…기존 teams\] \}/, "★ S10d DB 조회 권한을 이 사람만 보내 기존 대상을 지운다");
  assert.match(md("db.md"), /대상 전체를 통째로 바꾼다/, "S10d 통째로 바뀐다는 사실");
  assert.doesNotMatch(md("git.md"), /그 앱 스킬의 개인 토큰 절차\(`browser_capture_secret/, "★ S10e git HTTPS 를 수집용 토큰으로 푼다(git 받아오기에 안 쓰인다)");
  const common = md("_common.md");
  assert.match(common, /\*\*로그인 화면에서 먼저 부르지 않는다\*\*/, "★ S10f capture 를 로그인 화면에서 먼저 불러 암호 관리 넣기가 막힌다");
  assert.match(common, /`declined: true` 면 사람이 \[못 해요\]를 누르고 무엇이 막혔는지 골랐다/, "S10f [못 해요]에 할 일이 없다");
  //  (#6509 · 상민 2026-12-17 «못해요 누르니까 유저가 무슨 문제 겪는지 확인도 안 하고 그냥 끝내버리는 게 맞냐») 까닭마다 할 일 ·
  //   까닭이 없으면 먼저 묻기 · 건너뛸 때는 한 줄로 끝내고 다음 일을 사람에게 떠넘기지 않기(다음 앱은 가져오기 화면이 이어 맡긴다)
  for (const r of ["later", "forgot", "no_account", "broken", "other"]) assert.match(common, new RegExp("     - `" + r + "`\\("), `★ S10f [못 해요] 까닭 ${r} 에 할 일이 없다`);
  assert.match(common, /`reason` 이 없으면 무엇이 막혔는지부터 `session_ask_choice` 로 묻는다/, "★ S10f 까닭 없는 [못 해요] 를 묻지도 않고 끝낸다");
  assert.match(common, /`later`\(다음에 할게요\): 묻지 않는다/, "S10f «다음에 할게요» 에 또 묻는다");
  assert.match(common, /다음 앱은 가져오기 화면이 저절로 이어서 맡긴다/, "★ S10f 건너뛴 뒤 사람에게 다음 일을 떠넘긴다(차례가 멈춘다)");
  assert.match(common, /`no_account`\(계정이 없어요\): 계정을 대신 만들지 않는다/, "S10f 계정 없음에 AI 가 가입을 대신한다");
  assert.match(common, /«\[완료\]를 눌렀어요 — …» 라는 말이 들어오면 사람이 넘긴 일을 마친 것이다/, "S10f 화면이 넣은 깨우는 말에 할 일이 없다");
  //  S10g 공통 «지키는 것» 6 — 브라우저가 없을 때 토큰 · 키는 [가져오기] 화면 칸이 먼저, 대화는 사람이 원할 때만(경고 뒤)
  for (const [f, pane] of [["clickup.md", "clickup"], ["figma.md", "figma"], ["gitlab.md", "gitlab"], ["zotero.md", "zotero"], ["github.md", "github"]] as const) {
    const t = md(f);
    assert.doesNotMatch(t, /넣기 — 공통 규칙 6의 경고를 먼저 하고:/, `★ S10g ${f} — 브라우저가 없을 때 곧바로 대화로 토큰을 받는다(화면 칸이 먼저)`);
    assert.match(t, new RegExp(`화면의 [^ ]+ 칸에 넣게 안내한다\\(공통 «지키는 것» 6 — 주소는 \`whoami\` 의 \`org\\.gateway_url\` 뒤에 \`/ui/#/connect/${pane}\`\\)\\. 사람이 대화에 붙이겠다고 하면 그 경고를 먼저 하고`), `S10g ${f} — 화면 칸 주소 · 대화는 원할 때만`);
  }
  //  S10h 공통 «지키는 것» 9 — 앱 절차가 범위를 «바꿀지 묻는다» · «제안하고 확인받는다» 로 묻지 않는다(고르고 알린다)
  for (const f of ["slack.md", "linear.md", "github.md", "google.md", "figma.md", "gitlab.md", "clickup.md", "zotero.md", "notion.md"]) {
    assert.doesNotMatch(md(f), /바꿀지 묻는다|바꾸고 싶은지 묻는다|제안하고 확인받는다|확인을 받으면 `org_|사람이 확인하면\(«전부»|사람에게 한 번 묻는다|제안하고 고르게 한다/, `★ S10h ${f} — 공통 규칙 9(고르고 알린다)와 어긋나는 물음이 남았다`);
  }
  //  S10i 공통 «짧게 알린다» — 턴을 끝내는 마지막 말이 가져오기 창에 «도우미의 말» 로 보인다
  assert.match(common, /턴을 끝낼 때의 마지막 말은 가져오기 창에 «도우미의 말» 로 그대로 보인다/, "S10i 마지막 말이 창에 보인다는 규칙이 없다");
  ok("S10 지금 코드와 맞지 않던 지시(낡은 경고 · 메일 공개범위 · 목록에서 고르기 · DB 덮어쓰기 · git HTTPS · capture 순서 · 못 해요 · 토큰은 화면 칸 먼저 · 고르고 알린다 · 마지막 말)를 다시 들이지 않는다");
}

// ── S11 (#5999 2026-12-12 상민 «기본 범위로 바로 수집 켜기로 가») 허용이 끝나면 수집은 저절로 켜진다 ──
//  서버가 허용 직후 기본 범위로 켠다(capabilities/connect-autostart.ts). 스킬이 그 뒤에 `_set` 을 다시 부르면 사람이 좁혀 둔 범위를
//  덮을 수 있고, 저절로 안 켜진 경우(꺼 둔 적 · 메일 공개범위 · 토큰 앱)는 종전 절차로 가야 한다.
{
  const common = fs.readFileSync(path.join(SRC_DIR, "_common.md"), "utf8");
  const keep = common.slice(common.indexOf("### 지키는 것"), common.indexOf("### 연결 뒤"));
  const rule = keep.split("\n").find((l) => /^11\. \*\*허용이 끝나면 수집은 저절로 켜진다\.\*\*/.test(l)) ?? "";
  assert.ok(rule, "★ S11 «지키는 것» 에 «허용이 끝나면 수집은 저절로 켜진다» 가 없다");
  for (const app of ["슬랙", "리니어", "깃허브", "구글", "아웃룩", "노션"]) assert.ok(rule.includes(app), `S11 ${app} 이 빠졌다`);
  assert.match(rule, /`collecting` 이면 켜려고 `_set` 을 다시 부르지 않는다/, "★ S11 켜진 뒤 `_set` 을 다시 부르지 말라는 말이 없다");
  assert.match(rule, /`set_scope` 로 남아 있으면 저절로 켜지지 않은 것이다/, "S11 저절로 안 켜진 경우의 길이 없다");
  assert.match(rule, /수집을 켤 권한이 있고 그 앱 수집기가 처음일 때뿐이다/, "★ S11 권한이 없거나 수집기가 이미 있는 사람에게도 저절로 켜진다고 읽힌다");
  assert.match(rule, /이 연결이 볼 수 있는 것 전부\(비공개 포함\)/, "★ S11 켜진 범위가 전체(비공개 포함)라는 것을 사람에게 알리라는 말이 없다");
  ok("S11 허용이 끝나면 수집은 저절로 켜진다 — 켜진 뒤 다시 켜지 않고, 안 켜졌으면 앱 절차대로");
}

// ── S12 (#5999 2026-12-13 상민) Claude 커넥터 길도 토큰 길처럼 AI 가 Claude 웹에서 직접 붙인다 ──
//  S12a 유일한 길이면 «못 해요» 로 끝내지 않고 Claude 웹에서 붙인다 — 원칙에 있다
//  S12b ★ 절차 — 커넥터 화면 주소 · 세 사정(빠졌을 때 · 다시 로그인 · 다른 계정) · 단추는 읽어서 찾는다
//  S12c ★ 다른 계정(지메일 메일함 ≠ 라이블리 이메일) — 바꾸기 전에 한 번 묻고 · 연결 해제 뒤 라이블리 계정 이메일로 다시 연결 · 목록을 다시 훑는다
//  S12d 허용 뒤 창이 닫혀 탭이 비는 것은 실패가 아니다 — 다시 열어 확인한다
//  S12e 길 상태 `reconnect` · 목록의 needs-auth 가 2로 이어진다 · 브라우저가 없을 때의 안내는 남아 있다
{
  const c = fs.readFileSync(path.join(SRC_DIR, "claude-connector.md"), "utf8");
  assert.match(c, /\*\*이 길이 유일한 길이면 여기서 끝까지 붙인다\.\*\*[^\n]*«못 해요»로 끝내지 않는다[^\n]*Claude 웹을 열어 당신이 커넥터를 붙인다/, "★ S12a 유일한 길일 때 끝까지 붙인다는 원칙이 없다");
  const sec = c.slice(c.indexOf("## 2. Claude 웹에서 커넥터 붙이기"), c.indexOf("## 3. "));
  assert.ok(sec.length > 200, "★ S12b «Claude 웹에서 커넥터 붙이기» 절이 없다");
  assert.match(sec, /브라우저가 있으면 \*\*당신이 한다\*\*/);
  assert.match(sec, /browser_navigate \{ url:"https:\/\/claude\.ai\/customize\/connectors" \}/, "S12b 커넥터 화면 주소");
  for (const w of ["**빠졌을 때**", "**다시 로그인**", "**다른 계정**"]) assert.ok(sec.includes(w), `★ S12b 사정 ${w} 가 없다`);
  assert.match(sec, /이름을 외워 누르지 말고 `browser_read \{ query:"…" \}` 로 찾아 누른다/, "S12b 단추는 읽어서 찾는다");
  const other = sec.slice(sec.indexOf("**다른 계정**"), sec.indexOf("3. ○○ 로그인 화면"));
  assert.match(other, /\*\*사람 확인이 먼저다\*\*\(공통 규칙 9 «묻지 않는다»의 예외\)/, "★ S12c 다른 계정으로 바꾸기 전에 묻지 않는다(그 사람의 Claude 커넥터를 바꾸는 일이다)");
  assert.match(other, /대화에 쓰지 말고 `session_ask_choice` 로 건다/, "★ S12c 묻는 방법이 없다 — 대화에 쓰면 가져오기 창의 사람은 못 본다");
  assert.match(other, /턴을 끝내고 그 답을 기다린다 — 답이 올 때까지 \[연결 해제\]를 누르지 않는다/, "S12c 답을 기다리지 않고 끊을 수 있다");
  assert.match(other, /`ingest\.refused` 는 개수다[^\n]*지어내지 말고, 커넥터 도구로 읽어 오지도 않는다/, "★ S12c 서버가 주지 않는 주소를 AI 가 말하게 된다");
  assert.doesNotMatch(other, /○○@/, "S12c 알 수 없는 주소를 문구에 넣는다");
  assert.match(other, /«그대로 둠»이면 이 길은 여기서 끝낸다/);
  assert.match(other, /\[연결 해제\][^\n]*다시 \[연결\][^\n]*\*\*라이블리 계정 이메일\*\*\(`whoami` 의 `email`\)/, "S12c 연결 해제 → 라이블리 계정 이메일로 다시 연결");
  assert.match(c, /목록 실행의 `ingest\.refused`\(개수\)가 1 이상이면 그 사실을 말하고, 2의 «다른 계정»으로 바꿔 연결한 뒤 목록을 다시 훑는다/, "★ S12c 지메일이 거절되면 말하고 끝난다(다시 붙이지 않는다)");
  assert.match(c, /또 거절되면 한 번만 더 해 보고, 그래도 안 되면 멈추고 사실대로 말한다/, "S12c 되풀이 상한이 없다");
  assert.match(c, /이 길이 `off` 가 아니고\(관리자가 막았으면 0절의 `off` 처리대로 말하고 돌아간다\)/, "★ S12a 관리자가 막은 길(off)까지 붙이라고 읽힌다");
  assert.match(c, /- `connect` → 2\(Claude 웹에서 커넥터 붙이기\)의 «빠졌을 때»부터\./, "S12e 길 상태 connect 의 참조가 낡았다");
  assert.doesNotMatch(c, /2\(Claude 에서 연결\)/, "S12e 옛 절 이름 참조가 남았다");
  assert.match(sec, /창이 스스로 닫혀 탭이 비거나[^\n]*실패가 아니라 연결 창이 닫힌 것이다[^\n]*다시 열어/, "S12d 창이 닫히는 것을 실패로 읽는다");
  assert.match(c, /- `reconnect` → [^\n]*2의 «다시 로그인»으로 간다/, "S12e 길 상태 reconnect 가 2로 이어지지 않는다");
  assert.match(c, /목록에 없거나 `needs-auth` · `failed` 면 2로 가서 붙인다/, "S12e 목록의 상태가 2로 이어지지 않는다");
  assert.match(sec, /브라우저가 없으면 한 걸음씩 안내한다/, "S12e 브라우저가 없을 때의 안내가 사라졌다");
  assert.doesNotMatch(c, /## 2\. 빠진 앱 — Claude 에서 연결/, "옛 절 제목이 남았다");
  ok("S12 Claude 커넥터 길 — 유일한 길이면 끝까지 · Claude 웹에서 직접 붙이기 · 다른 계정은 묻고 바꾼다");
}

// ── S13 (#5999 2026-12-14 상민 실사용) 자료 정리 승인 — 승인 주소는 받은 그대로 연다 ──
//  실사용: 승인 주소 열기가 막히자 AI 가 Claude 로그인 화면을 따로 열어 사람에게 넘겼고, 로그인 뒤 승인 화면이 «state 매개변수 누락» 으로 떴다.
//  S13a ★ 받은 url 을 그대로 연다 — 줄이거나 다른 주소 안에 끼워 넣지 않는다 · 로그인 주소를 따로 열지 않는다
//  S13b ★ 여는 것이 실패 · 거절되면 같은 url 로 한 번만 다시 · 그래도 안 되면 7(사람이 직접)
//  S13c ★ 로그인 뒤 승인 화면이 아니면 그 url 을 그대로 다시 연다(새로 start 하지 않는다)
{
  const r = fs.readFileSync(path.join(SRC_DIR, "_router.md"), "utf8");
  const sec = r.slice(r.indexOf("## 자료 정리 승인"), r.indexOf("## 1. 지금 상태를 한 번에 본다"));
  assert.ok(sec.length > 400, "«자료 정리 승인» 절을 못 찾았다");
  assert.match(sec, /\*\*받은 `url` 을 글자 하나 바꾸지 않고 그대로\*\* `browser_navigate` 로 열고/, "★ S13a 승인 주소를 그대로 열라는 말이 없다");
  assert.match(sec, /줄이거나, 일부만 쓰거나, 다른 주소 안에 끼워 넣지 않는다[^\n]*«state 매개변수가 없다» 오류로 뜬 적이 있다/, "★ S13a 주소를 다른 주소에 끼워 넣지 말라는 말 · 그 결과(state 오류)가 없다");
  assert.match(sec, /Claude 의 로그인 주소 · 홈 주소를 따로 열지도 않는다/, "S13a 로그인 주소를 따로 여는 길이 남았다");
  assert.match(sec, /실패하거나 거절되면 \*\*같은 `url` 로 한 번만\*\* 다시 연다\. 그래도 안 되면 다른 주소로 돌아가지 말고 7로 간다 — 브라우저가 있어도 열 수 없을 때는 사람이 그 주소를 직접 연다\(이 경우에만 주소를 대화에 준다\)/, "★ S13b 열기가 막혔을 때의 길이 없다(AI 가 다른 주소를 지어 낸다)");
  assert.match(sec, /승인 화면이 아니면\([^)]*«state» 오류\)[^\n]*\*\*3에서 받은 그 `url` 을 그대로 다시\*\* `browser_navigate` 로 연다\(새로 `start` 하지 않는다/, "★ S13c 로그인 뒤 승인 화면이 아닐 때의 길이 없다");
  //  격리 리뷰: 7절 머리말이 «브라우저가 없으면» 뿐이면 AI 가 건너뛴다 · «주소가 끝났다» 를 알아볼 칸 · 다시 열기의 한도 · 잘린 주소(state 없음)
  assert.match(sec, /\n7\. 브라우저가 없으면\(또는 있어도 그 주소를 열 수 없으면\) — 3의 `url` 을 주고/, "★ S13b 7절이 «브라우저가 있는데 못 여는» 경우를 받지 않는다");
  assert.match(sec, /`url` 에 `state=` 가 보이지 않으면 주소가 잘린 것이다 — 열지 말고[^\n]*restart:true[^\n]*또 없으면 그 사실을 말하고 멈춘다/, "★ S13d 잘린 주소를 그대로 연다");
  assert.match(sec, /이 다시 열기는 한 번만 한다[^\n]*`pending` 이 false 이거나 `url` 이 없거나 `error` 가 오면 그 주소는 끝난 것이니 3부터 한 번 더 하고, 그래도 안 되면 멈추고/, "★ S13c 다시 열기의 한도 · 주소가 끝난 것을 알아볼 칸이 없다");
  ok("S13 자료 정리 승인 — 승인 주소는 받은 그대로 · 막히면 같은 주소로 한 번 · 로그인 뒤 그 주소로 다시");
}



// ── S14 (#5999 2026-12-15 상민 «유저한테 도우미세션은 없는거임 ; 가져오기화면에서 보여야지») 어디를 보라고 할 때는 «가져오기» ──
//  운영 실측(같은 날): 로그인을 넘긴 도우미가 «데스크톱 앱에서 이 세션을 열고 오른쪽 사이드바 [웹]을 봐 주세요» 라고 했다 — 사람에게 없는 화면이다.
//   넘기기 도구의 설명이 «그 세션 화면» 이라 적고 있어서, 스킬이 다르게 말하지 않으면 그 말이 그대로 나간다.
{
  const common = fs.readFileSync(path.join(SRC_DIR, "_common.md"), "utf8");
  const sect = common.slice(common.indexOf("### 브라우저로 대신 한다"), common.indexOf("### 지키는 것"));
  const rule = sect.split("\n").find((l) => /어디를 보라고 할 때는 «가져오기» 라고 한다/.test(l)) ?? "";
  assert.ok(rule, "★ S14 어디를 보라고 할지 규칙이 없다 — 도구 설명의 «세션 화면 · [웹]» 이 그대로 나간다");
  assert.match(rule, /«라이블리 liv-connect 스킬로 …» 로 시작했으면 가져오기 화면이 맡긴 연결/, "★ S14 일반 세션(사이드바 [웹]이 맞다)과 가르는 조건이 없다");
  assert.match(rule, /`visible_to_human: false`/, "S14 사람이 아직 안 볼 때의 말이 없다");
  //  화면이 실제로 그 말로 시작하나 — 맡기는 말이 바뀌면 위 조건이 조용히 죽는다.
  const view = fs.readFileSync(path.join(SRC_DIR, "../../../../apps/builtin/connect/ui/hub-model.ts"), "utf8");
  assert.match(view, /라이블리 liv-connect 스킬로/, "★ S14 가져오기가 맡기는 말이 «라이블리 liv-connect 스킬로» 로 시작하지 않는다");
  assert.match(common.slice(common.indexOf("### 하지 말 것")), /«이 세션을 열고» · «오른쪽 사이드바의 \[웹\]을» 이라고 안내하는 것/, "★ S14 «하지 말 것» 에 없다");
  ok("S14 가져오기가 맡긴 연결은 «가져오기를 열면» 이라고 안내한다(세션 · 사이드바를 말하지 않는다)");
}

// ── S9 (#5999 2026-12-12 상민 «영어 쓰지 말라») 사람에게 보이는 글은 진행 메모까지 한국어 ──
//  가져오기 창이 AI 의 글을 사람에게 보여 준다 — «State: connect. Start.» 같은 영어 메모가 그대로 나갔다(리니어 실측).
{
  const common = fs.readFileSync(path.join(SRC_DIR, "_common.md"), "utf8");
  const keep = common.slice(common.indexOf("### 지키는 것"), common.indexOf("### 연결 뒤"));
  assert.match(keep, /10\. \*\*사람에게 보이는 글은 모두 한국어로 쓴다\.\*\*/, "★ S9 «지키는 것» 에 한국어 규칙이 없다");
  assert.match(keep, /진행 메모/, "S9 진행 메모(혼잣말)까지 덮는다");
  const dont = common.slice(common.indexOf("### 하지 말 것"));
  assert.match(dont, /영어로 쓰는 것 — 첫 문장뿐 아니라 중간의 진행 메모도/, "★ S9 «하지 말 것» 이 첫 문장만 막는다");
  assert.doesNotMatch(dont, /- 첫 문장을 영어로 시작하는 것\./, "S9 옛 줄이 남았다");
  //  (운영 실측 2026-12-13) 입구 스킬을 읽자마자 «App named → go to liv-connect-clickup directly.» 라고 썼다 — 규칙이 맨 아래(공통)에만 있어서다.
  //   입구 스킬 맨 위(첫 문단 바로 아래)에도 한 줄 둔다.
  const router = fs.readFileSync(path.join(SRC_DIR, "_router.md"), "utf8");
  const top = router.split("\n").slice(0, 6).join("\n");   // 제목 · 첫 문단 바로 아래
  assert.match(top, /\*\*쓰는 글은 전부 한국어다\*\*/, "★ S9 입구 스킬 맨 위에 한국어 규칙이 없다(스킬을 넘기는 한 줄이 영어로 나간다)");
  assert.match(top, /스킬을 넘길 때의 한 줄/, "S9 스킬을 넘기는 한 줄까지 덮는다");
  ok("S9 사람에게 보이는 글은 진행 메모까지 한국어");
}

// ── S8 (#5965 2026-12-09 원준 «로그인 말고는 시키지 마라») 모을 범위는 AI 가 고르고 알린다 ──
//  처음 설정은 한 앱이 연결되면 곧바로 다음 앱 말이 들어간다 — «이 세 채널로 켤까요?» 에 답할 틈이 없다(가짜 도구 시험에서 슬랙 뒤 실제로 이렇게 물었다).
//  S8a 공통 «지키는 것» 에 그 규칙 — 앱 절차의 «제안하고 확인받는다 · 이대로 모을까요?» 도 묻지 않는다 · 묻는 것은 셋(비공개 전부 · 남는 흔적 · 계정 여럿)
//  S8b «브라우저로 대신 한다» 3 이 더는 «제안한 뒤 확인만 받는다» 라고 하지 않는다
//  S8c «하지 말 것» 에 범위를 사람에게 고르게 하는 것
//  S8d 공통이 앱 절차보다 먼저다(머리말) · 모든 앱 스킬 본문 끝에 이 규칙이 붙는다
{
  const common = connectSource(CONNECT_COMMON_SOURCE);
  const lines = common.split("\n");
  const at = lines.findIndex((l) => /^9\. \*\*모을 범위는 당신이 고르고 알린다\.\*\*/.test(l));
  assert.ok(at >= 0, "★ S8a 공통 «지키는 것» 에 «모을 범위는 당신이 고르고 알린다» 가 없다 — AI 가 범위를 사람에게 묻는다");
  const rule = lines[at]!;
  assert.match(rule, /당신이 골라 켠다/, "S8a 고른 뒤 켠다");
  assert.match(rule, /고른 것 · 뺀 것과 이유/, "S8a 한 줄로 고른 것 · 뺀 것을 알린다");
  assert.match(rule, /«제안하고 확인받는다» · «이대로 모을까요\?»/, "S8a 앱 절차의 확인 문구도 묻지 않는다고 짚는다");
  const asks: string[] = [];
  for (let i = at + 1; i < lines.length && /^ {3}- /.test(lines[i]!); i++) asks.push(lines[i]!);
  assert.equal(asks.length, 3, `★ S8a 묻는 경우는 셋이다 — ${asks.length}`);
  assert.ok(asks.some((l) => /비공개까지 전부/.test(l)) && asks.some((l) => /봇 초대/.test(l)) && asks.some((l) => /여럿인데 어느 것인지 알 수 없을 때/.test(l)), "S8a 셋 — 비공개 전부 · 흔적 · 계정 여럿");
  const sect = common.slice(common.indexOf("### 브라우저로 대신 한다"), common.indexOf("### 지키는 것"));
  assert.ok(sect.length > 0, "S8b 절을 찾았다(배선)");
  assert.doesNotMatch(sect, /제안한 뒤 확인만 받는다/, "★ S8b «브라우저로 대신 한다» 가 아직 고를 것을 확인받게 한다");
  assert.match(sect, /고를 것도 당신이 고른다/, "S8b 고를 것도 AI 가 고른다");
  const dont = common.slice(common.indexOf("### 하지 말 것"));
  assert.match(dont, /^- 모을 범위를 사람에게 고르게 하는 것/m, "★ S8c «하지 말 것» 에 범위를 사람에게 고르게 하는 것이 없다");
  assert.match(common, /앱 절차와 부딪히면 이 규칙이 먼저다/, "S8d 공통이 앱 절차보다 먼저다");
  let apps = 0;
  for (const spec of CONNECT_SKILL_SPECS) {
    if (!/^liv-connect-/.test(spec.id)) continue;
    apps++;
    assert.ok(assembleConnectBody(spec).includes(rule), `★ S8d '${spec.id}' 본문에 범위 규칙이 붙지 않는다`);
  }
  assert.ok(apps >= 9, `S8d 앱 스킬을 셌다(배선) — ${apps}`);
  ok(`S8 모을 범위는 AI 가 고르고 알린다 — 묻는 경우 셋 · 앱 스킬 ${apps}개 본문에 붙음`);
}

// ── S14 (#5999 2026-12-14 상민 «구글 같은 애가 클로드 커넥터로 되는 것처럼 챗지피티도») ChatGPT 길의 스킬과 첫 수집 ──
//  S14a 목록 — liv-connect-chatgpt 가 잠긴 스킬 목록 · 생성물에 있고 앱 스킬이 아니다(상태 도구의 앱 목록과 짝이 없다)
//  S14b 수집 가능 여부, 본인 메일함과 공개범위, 제공자별 목록·수집 호출
//  S14c ★ 주소는 서버가 준 것만 — 그 길의 ai_connect_url 을 연다 · 본문에 chatgpt.com 의 속 주소가 박혀 있지 않다 · 없을 때의 길
//  S14d 확인 — refresh {provider:"chatgpt"} · 건너뜀 둘 · 사유 일곱을 사람 말로
//  S14e 붙이기 — 단추는 읽어서 찾는다 · 구글 계정은 라이블리 계정 이메일 · 창이 닫히는 것은 실패가 아니다 · 읽기 밖 권한은 사람에게
//  S14f ★ 구글 스킬이 넘긴다 · 입구 스킬이 provider chatgpt 를 안다 · Claude 스킬 원본은 이 길을 모른 채 그대로다
//  S14g 0절 — provider 가 chatgpt 인 ai 길만 이 스킬의 것 · 길이 없으면 돌아간다 · needs chatgpt_login
{
  const spec = CONNECT_SKILL_SPECS.find((s) => s.id === "liv-connect-chatgpt");
  assert.ok(spec, "★ S14a 잠긴 스킬 목록에 liv-connect-chatgpt 가 없다");
  assert.equal(spec!.source, "chatgpt-connector");
  assert.ok(isLockedSkill("liv-connect-chatgpt") && lockedSkillIds().includes("liv-connect-chatgpt"), "S14a 잠긴 id 가 아니다");
  assert.ok(CONNECT_NON_APP_SKILLS.has("liv-connect-chatgpt"), "S14a 앱 스킬로 세어진다 — 상태 도구의 앱 목록과 어긋난다");
  assert.ok(typeof CONNECT_SKILL_SOURCES["chatgpt-connector"] === "string" && CONNECT_SKILL_SOURCES["chatgpt-connector"]!.length > 500, "★ S14a 생성물에 원본이 없다(sync 를 빠뜨렸다)");
  assert.match(spec!.description, /서버가 수집을 허용하면/, "S14a 설명에 수집 전제 조건이 없다");
  const c = fs.readFileSync(path.join(SRC_DIR, "chatgpt-connector.md"), "utf8");
  const sec = (from: string, to: string | null): string => { const i = c.indexOf(from); assert.ok(i >= 0, `절 «${from}» 이 없다`); return c.slice(i, to ? c.indexOf(to, i + from.length) : undefined); };

  // S14b
  const end = sec("## 3. 끝", null);
  assert.match(end, /`connected` 로 확인됐을 때만 연결됐다고 말한다/);
  assert.match(end, /`ai_collect:true`가 없거나[^\n]*연결까지 확인했다고 알리고 끝낸다/);
  assert.match(end, /`collect_claude_run \{ provider:"chatgpt", mode:"listing", app:"gmail" \}`/);
  assert.match(end, /`visibility_enforced:true`이고[^\n]*`whoami`의 이메일과 `ref`가 일치/);
  assert.match(end, /`collect_unit_update \{ id, state:"active", visibility:"me" \}`/);
  assert.match(end, /`collect_claude_run \{ provider:"chatgpt", mode:"collect", app:"gmail" \}`/);
  //  (#6533) 슬랙 — 라이블리 앱이 이미 모으면 겹쳐 모으지 않는다 · 목록 · 공개범위는 서버 제안대로 · 첫 수집
  const slackPart = end.slice(end.indexOf("- **슬랙**"), end.indexOf("- 확인되지 않았으면"));
  assert.match(slackPart, /라이블리 앱 길이 `collecting` 이면 같은 대화를 두 길로 모으지 않는다/, "★ S14b 슬랙을 두 길로 겹쳐 모은다");
  assert.match(slackPart, /`collect_claude_run \{ provider:"chatgpt", mode:"listing", app:"slack" \}`/);
  assert.match(slackPart, /`collect_claude_run \{ provider:"chatgpt", mode:"collect", app:"slack" \}`/);
  assert.match(slackPart, /공개 채널 = 모두 · 비공개 채널 = 볼 수 있는 사람만 · DM = 나만/, "★ S14b 비공개 대화의 공개범위 안내가 없다");
  assert.match(slackPart, /`active` 이거나 `excluded` 인 곳, 라이블리 수집기가 맡은 곳은 그대로 둔다/);
  const rule = sec("## 원칙", "## 1. ");
  assert.match(rule, /라이블리 수집 실행으로만 읽는다/);

  // S14c
  assert.match(rule, /\*\*주소는 서버가 준 것만 연다\.\*\*[^\n]*`ai_connect_url`[^\n]*지어내거나 기억으로 만들지 않는다/, "★ S14c 원칙에 «주소는 서버가 준 것만» 이 없다");
  const attach = sec("## 2. ChatGPT 웹에서 앱 붙이기", "## 3. ");
  assert.match(attach, /1\. `browser_navigate` 로 0의 그 길에 실린 `ai_connect_url` 을 연다/, "★ S14c 붙이기의 첫 걸음이 서버가 준 주소를 열지 않는다");
  assert.doesNotMatch(c, /https:\/\/chatgpt\.com\/[A-Za-z0-9#?]/, "★ S14c 본문에 chatgpt.com 의 속 주소가 박혀 있다 — 잰 적 없는 주소를 스킬이 연다");
  assert.match(attach, /\*\*주소가 없을 때\*\*[^\n]*주소를 만들지 않는다[^\n]*`browser_navigate \{ url:"https:\/\/chatgpt\.com" \}`[^\n]*`browser_read` 로 찾아/, "S14c 주소 칸이 없을 때의 길이 없다");

  // S14d
  const check = sec("## 1. ChatGPT 에 연결된 앱을 확인한다", "## 2. ");
  assert.match(check, /`member_ai_connectors_refresh \{ provider:"chatgpt" \}`/, "★ S14d 확인 도구에 provider 가 없다 — Claude 를 잰다");
  for (const w of ['`skipped:"switch-off"`', '`skipped:"shared-home"`', "`not-logged-in`", "`not-chatgpt-login`", "`api-key-login`", "`login-expired`", "`external-policy`", "`timeout`", "`probe-output`"]) {
    assert.ok(check.includes(w), `S14d ${w} 를 사람 말로 옮기는 줄이 없다`);
  }
  assert.match(check, /`not-logged-in` · `not-chatgpt-login` · `api-key-login` = [^\n]*«라이블리 \[가져오기\]의 AI 계정에서 ChatGPT 로그인을 해 주세요\.»/, "S14d 로그인 사유의 할 일이 없다");
  assert.match(check, /`external-policy` = 그 ChatGPT 워크스페이스가 앱 사용을 막아 두었다/);

  // S14e
  assert.match(rule, /이름을 외워 누르지 말고 `browser_read \{ query:"…" \}` 로 찾아 누른다/, "★ S14e 단추 이름을 외워 누른다(화면을 잰 적이 없다)");
  assert.match(attach, /브라우저가 있으면 \*\*당신이 한다\*\*/);
  assert.match(attach, /구글 계정 고르기가 나오면 \*\*라이블리 계정 이메일\*\*\(`whoami` 의 `email`\)을 고른다/, "S14e 구글 계정을 고르는 기준이 없다");
  assert.match(attach, /창이 스스로 닫혀 탭이 비거나[^\n]*실패가 아니라 연결 창이 닫힌 것이다[^\n]*`browser_navigate \{ url:"about:blank" \}`[^\n]*1\(«ChatGPT 에 연결된 앱을 확인한다»\)을 다시/, "S14e 창이 닫히는 것을 실패로 읽는다 · 다시 확인하지 않는다");
  //  격리 리뷰: 이 허용은 사람의 메일함을 ChatGPT(OpenAI)에 여는 일이다 — 공통 규칙(앱 이름이 라이블리가 아니면 누르지 않는다) 그대로 사람이 누른다.
  assert.match(attach, /허용 화면은 \*\*사람이 누른다\*\* — 당신은 누르지 않는다\.[^\n]*`browser_handoff` 로 넘긴다/, "★ S14e 구글 허용을 AI 가 누른다(사람의 메일함을 ChatGPT 에 여는 일이다)");
  assert.match(attach, /\*\*읽기 밖의 권한\*\*\(메일 보내기 · 지우기 · 설정 바꾸기\)이 목록에 있으면 그 사실을 그 한 줄에 함께 말한다/, "S14e 읽기 밖 권한을 알리지 않는다");
  assert.doesNotMatch(attach, /\[허용\]\(Allow · 계속\)을 누른다/, "★ S14e AI 가 허용을 누르는 문장이 남았다");
  assert.match(rule, /\*\*ChatGPT 웹에서는 이 앱을 붙이는 일만 한다\.\*\*[^\n]*다른 앱을 연결하거나 끊지 않고[^\n]*결제를 건드리지 않고[^\n]*메시지를 보내지 않는다/, "★ S14e ChatGPT 웹에서 연결 말고 다른 일을 막는 문장이 없다");
  assert.match(fs.readFileSync(path.join(SRC_DIR, "claude-connector.md"), "utf8"), /\*\*`provider` 칸이 없는\*\* `ai` 길의 `state` 를 본다[^\n]*`provider:"chatgpt"` 인 `ai` 길은 이 스킬의 것이 아니다/, "S14f Claude 스킬이 ChatGPT 길을 제 길로 집을 수 있다");
  assert.match(attach, /ChatGPT 로그인 화면이면 «라이블리에 로그인해 둔 그 ChatGPT 계정으로 로그인해 주세요» 한 줄로 `browser_handoff`/);
  assert.match(attach, /브라우저가 없으면 한 걸음씩 안내한다/);

  // S14f
  const g = fs.readFileSync(path.join(SRC_DIR, "google.md"), "utf8");
  const pick = g.slice(g.indexOf("## 길 고르기"), g.indexOf("## 라이블리 앱"));
  assert.match(pick, /`provider:"chatgpt"` 면[^\n]*요청에 «ChatGPT 로 연결» 이 있거나[^\n]*`liv-connect-chatgpt` 스킬로 넘긴다/, "★ S14f 구글 스킬의 «길 고르기» 가 ChatGPT 길로 넘기지 않는다");
  assert.match(pick, /`ai_collect:true`가 있으면 지메일 수집도 지원한다/, "S14f 구글 스킬이 수집 가능 조건을 놓쳤다");
  assert.match(pick, /`ai` → `liv-connect-claude` 스킬로 넘긴다/, "S14f 대조 — Claude 길 줄이 사라졌다");
  const slackSkill = fs.readFileSync(path.join(SRC_DIR, "slack.md"), "utf8");
  const slackPick = slackSkill.slice(slackSkill.indexOf("## 길 고르기"), slackSkill.indexOf("## 라이블리 앱"));
  assert.match(slackPick, /`provider:"chatgpt"` 면[^\n]*요청에 «ChatGPT 로 연결» 이 있거나[^\n]*`liv-connect-chatgpt` 스킬로 넘긴다/, "★ S14f 슬랙 스킬의 «길 고르기» 가 ChatGPT 길로 넘기지 않는다");
  assert.match(slackPick, /사람이 고른 길이 없으면 서버의 `recommended` 를 따른다/, "S14f 슬랙 스킬이 ChatGPT 길을 먼저 권할 수 있다");
  const router = fs.readFileSync(path.join(SRC_DIR, "_router.md"), "utf8");
  assert.match(router, /`ai` 길에 `provider:"chatgpt"` 가 있으면[^\n]*지메일과 슬랙은 `ai_collect:true`[^\n]*`liv-connect-chatgpt`/, "S14f 입구 스킬이 provider chatgpt 를 모른다");
  const claude = fs.readFileSync(path.join(SRC_DIR, "claude-connector.md"), "utf8");
  //  Claude 스킬은 ChatGPT 길을 다루지 않는다 — 그 말이 나오는 곳은 «그 길은 내 것이 아니다» 라고 제 길을 한정하는 0절의 한 줄뿐이다(격리 리뷰).
  const gptLines = claude.split("\n").filter((l) => /chatgpt|ChatGPT/.test(l));
  assert.equal(gptLines.length, 1, "S14f Claude 커넥터 스킬이 ChatGPT 길을 다룬다(그 길은 liv-connect-chatgpt 의 것이다)");
  assert.match(gptLines[0]!, /\*\*`provider` 칸이 없는\*\* `ai` 길의 `state` 를 본다/, "S14f ChatGPT 가 나오는 줄이 길을 한정하는 줄이 아니다");

  // S14g
  const zero = sec("## 0. 길 상태", "## 원칙");
  assert.match(zero, /`kind:"ai"` 이고 `provider:"chatgpt"` 인 길을 찾는다/, "S14g 0절이 ChatGPT 길을 찾지 않는다");
  assert.match(zero, /`provider` 가 없는 `ai` 길은 Claude 커넥터 길이라 이 스킬의 것이 아니다/, "★ S14g Claude 길의 상태를 ChatGPT 길로 읽을 수 있다");
  assert.match(zero, /- 그런 길이 없다 → [^\n]*앱 스킬의 다른 길로 돌아간다/, "S14g 길이 없는 워크스페이스에서 멈출 곳이 없다");
  assert.match(zero, /`needs:"chatgpt_login"` 이 있으면 먼저 ChatGPT 로그인이다/);
  const body = assembleConnectBody(spec!);
  assert.match(body, /^# liv-connect-chatgpt — /, "S14 제목");
  ok("S14 ChatGPT 연결 및 자료 공개범위를 확인한 첫 수집");
}

// ── E19 (#4970 길) 앱 스킬은 길 상태로 고른다 — «길 고르기» · recommended · 옛 next= 갈림 없음 ──
{
  for (const spec of CONNECT_SKILL_SPECS) {
    if (!/^liv-connect-/.test(spec.id) || CONNECT_NON_APP_SKILLS.has(spec.id)) continue;
    const body = assembleConnectBody(spec);
    assert.match(body, /^## 길 고르기$/m, `'${spec.id}' 에 «길 고르기» 절이 없다`);
    assert.ok(body.includes("`routes`") || body.includes("길은 개인 토큰(`token`) 하나"), `'${spec.id}' 가 길 목록을 안 읽는다`);
    assert.doesNotMatch(body, /`next=/, `★ '${spec.id}' 에 옛 next= 갈림이 남았다`);
    assert.doesNotMatch(body, /라이블리 클라우드라|회사가 직접 설치한 라이블리라/, `'${spec.id}' 가 배포 방식으로 안내를 가른다`);
  }
  const router = assembleConnectBody(CONNECT_SKILL_SPECS.find((s) => s.id === "liv-connect")!);
  assert.match(router, /`recommended`/, "입구 스킬이 권하는 길을 읽는다");
  assert.match(router, /driver:"http"/, "목록에 없는 앱 — 범용 수집기(키로 읽기)");
  assert.match(router, /driver:"webhook"/, "목록에 없는 앱 — 밀어 넣기(웹훅)");
  assert.match(router, /\/hooks\/collector\//, "웹훅 받는 주소");
  const claude = assembleConnectBody(CONNECT_SKILL_SPECS.find((s) => s.id === "liv-connect-claude")!);
  assert.match(claude, /## 0\. 길 상태/, "Claude 커넥터 스킬이 ai 길 상태로 시작한다");
  ok("E19 길 상태 — 앱 스킬 «길 고르기» · 옛 next= 없음 · 입구 스킬 범용 HTTP·웹훅 · Claude 커넥터 0절");
}

// ── E20 (#4970 리뷰) 스킬 본문이 부르라는 도구는 레지스트리에 있다 — 산문을 고쳐도 없는 도구를 부르게 하지 않는다 ──
{
  const names = new Set<string>();
  for (const sk of connectSkills()) {
    for (const m of sk.body.matchAll(/`([a-z][a-z0-9_]+) \{/g)) names.add(m[1]!);   // 부르는 모양: `org_x_set { … }`
    for (const m of sk.body.matchAll(/`(org_[a-z0-9_]+)`/g)) names.add(m[1]!);      // 이름만: `org_connect_status`
  }
  //  (#5999) DB 조회 도구(db_schema · db_query)는 레지스트리 밖(src/tools/db.ts)에 등록된다 — 그 파일에 그 이름으로 있는지를 직접 본다.
  const dbTools = fs.readFileSync(path.join(REPO_ROOT, "src", "tools", "db.ts"), "utf8");
  const outside = (n: string): boolean => /^db_[a-z_]+$/.test(n) && dbTools.includes(`name: "${n}"`);
  const missing = [...names].filter((n) => !registry.get(n) && !outside(n));
  assert.deepEqual(missing, [], `연결 스킬이 없는 도구를 부르라고 한다: ${missing.join(", ")}`);
  assert.ok(names.size >= 20, `도구 이름을 충분히 찾았다(배선) — ${names.size}개`);
  ok(`E20 스킬이 부르는 도구 ${names.size}개 전부 레지스트리에 있다`);
}

// ── E18 / P11 content_hash — 내려가는 필드의 해시와 같다 ──
{
  for (const s of connectSkills()) {
    assert.equal(s.content_hash, assetContentHash({ kind: s.kind, harness: s.harness, description: s.description, body: s.body, frontmatter: s.frontmatter }),
      `'${s.id}' content_hash 가 assetContentHash 와 다름 — materializer 변경감지가 어긋난다`);
  }
  ok("E18 content_hash == assetContentHash");
}

// ── E17 / P10 유출 가드 — 모든 고객 박스에 배포된다(seed-content.test.ts 의 LEAK·MD_ASSET_LEAK 과 같은 잣대 + 이슈 번호) ──
{
  const LEAK: Array<{ re: RegExp; why: string }> = [
    { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, why: "개인키" },
    { re: /\bAKIA[0-9A-Z]{16}\b/, why: "AWS 액세스키" },
    { re: /\bsk-[A-Za-z0-9]{20,}\b/, why: "API 시크릿키" },
    { re: /lvly\.io/, why: "라이블리 내부 호스트" },
    { re: /\/Users\/[a-z]/, why: "맥 절대경로" },
    { re: /\/home\/[a-z][a-z0-9]+\//, why: "리눅스 홈 절대경로" },
    { re: /\[\[/, why: "위키 내부 링크([[…]])" },
    { re: /src\/org\/delivery/, why: "배포 메커니즘 자기참조(내부 경로)" },
    { re: /#\d{3,5}\b/, why: "내부 이슈 번호" },
  ];
  for (const s of connectSkills()) {
    const text = `${s.body}\n${s.description}\n${s.summary}\n${s.label}`;
    for (const { re, why } of LEAK) assert.ok(!re.test(text), `연결 스킬 '${s.id}' 에 ${why} 로 보이는 것이 있음`);
  }
  ok("E17 유출 가드 — 0건");
}

// ── E1~E5 / P1·P7 배포 병합 — DB 의 잠긴 행은 빼고 코드 판을 항상, 정확히 한 번 싣는다 ──
{
  const expectBody = (id: string) => connectSkills().find((s) => s.id === id)!.body;
  // E1 DB 행 0건(시딩 실패)
  const e1 = withLockedAssets([], {});
  assert.deepEqual(e1.map((a) => a.id).sort(), lockedSkillIds().sort(), "E1 DB 가 비어도 잠긴 스킬 전부");
  // E2 고친 본문이 든 잠긴 행 · E3 조직 스킬과 섞임
  const dbRows = [
    { id: "my-skill", kind: "skill", harness: "all", body: "조직 스킬" },
    { id: "liv-connect-slack", kind: "skill", harness: "all", body: "누가 SQL 로 고친 본문" },
  ];
  const merged = withLockedAssets(dbRows, {});
  assert.equal(merged.filter((a) => a.id === "my-skill").length, 1, "E3 조직 스킬은 그대로 한 번");
  assert.equal((merged.find((a) => a.id === "my-skill") as { body: string }).body, "조직 스킬");
  for (const id of lockedSkillIds()) assert.equal(merged.filter((a) => a.id === id).length, 1, `E2 잠긴 스킬 '${id}' 는 정확히 한 번`);
  assert.equal((merged.find((a) => a.id === "liv-connect-slack") as { body: string }).body, expectBody("liv-connect-slack"), "E2 코드 판 본문이 나간다");
  // E4 kind 필터 · E5 harness 필터
  assert.equal(withLockedAssets([], { kind: "subagent" }).length, 0, "E4 kind=subagent 에는 싣지 않음");
  assert.equal(withLockedAssets([], { kind: "skill" }).length, lockedSkillIds().length, "E4 kind=skill 에는 전부");
  assert.equal(withLockedAssets([], { harness: "codex" }).length, lockedSkillIds().length, "E5 harness=codex 에도 전부(all 스킬)");
  assert.equal(withLockedAssets([], { harness: "all" }).length, lockedSkillIds().length, "E5 harness=all 경계");
  ok("E1~E5 배포 병합 — DB 없어도 · 고친 행 교체 · 중복 없음 · 필터");
}

// ── E9·E10·E12 / P5 유효 행 ──
{
  const tampered = { id: "liv-connect", body: "옛 본문", description: "옛 설명", content_hash: "x", enabled: false, target_members: ["a"] };
  const eff = effectiveAsset(tampered) as typeof tampered & { summary: string; label: string };
  assert.notEqual(eff.body, "옛 본문", "E9 코드 본문으로 보인다");
  assert.equal(eff.enabled, true, "E9 항상 켜짐");
  assert.equal(eff.target_members, null, "E9 대상 전원");
  assert.ok(eff.summary.length > 0 && eff.label.length > 0);
  assert.equal(tampered.body, "옛 본문", "E9 입력 행 자체는 바꾸지 않는다(비파괴)");
  const plain = { id: "my-skill", body: "b", description: "d", content_hash: "h" };
  assert.equal(effectiveAsset(plain), plain, "E10 잠기지 않은 행은 같은 객체");
  for (const id of [null, undefined, ""]) assert.equal(isLockedSkill(id), false, `E12 ${JSON.stringify(id)} 는 잠긴 것이 아니다`);
  ok("E9·E10·E12 유효 행 — 잠긴 스킬은 코드 본문·켜짐·전원, 나머지·빈 id 는 그대로");
}

// ── E11 / P6 잠금 거절 — 다섯 경로 모두 DB 를 건드리기 전에 409 ──
{
  const admin = { userId: "__connect_skills_test__", email: "t@example.invalid", scopes: ["admin", "runtime", "memory"], projects: ["*"], tokenSource: "db" } as never;
  const call = async (name: string, input: Record<string, unknown>) => {
    const cap = registry.get(name);
    assert.ok(cap, `capability '${name}' 가 registry 에 없다(배선 확인)`);
    return cap!.handler(input, admin, { source: "mcp" } as never);
  };
  const is409 = (e: unknown) => (e as { status?: number })?.status === 409 && /외부 앱 연결 스킬/.test(String((e as Error).message));
  await assert.rejects(call("org_harness_asset_upsert", { id: "liv-connect-slack", body: "고친 본문" }), is409, "upsert");
  await assert.rejects(call("org_harness_asset_upsert", { id: "liv-connect", enabled: false }), is409, "upsert(끄기만)");
  await assert.rejects(call("org_harness_asset_remove", { id: "liv-connect-notion" }), is409, "remove");
  await assert.rejects(call("org_harness_asset_adopt", { draft_id: "draft-abc-x", new_id: "liv-connect-github" }), is409, "adopt new_id");
  await assert.rejects(call("org_asset_pref_set", { target_kind: "harness_asset", ref_id: "liv-connect-figma", member_id: "someone", state: false }), is409, "관리자 개인설정");
  await assert.rejects(call("me_asset_pref_set", { target_kind: "harness_asset", ref_id: "liv-connect-google", state: false }), is409, "구성원 개인설정");
  ok("E11 잠금 거절 — upsert·끄기·remove·adopt·관리자/구성원 개인설정 전부 409");
}

// ── (#5999 · 2026-12-14) 본인이 꺼 둔 `ai` 길 — off_reason 을 가르는 스킬마다 member 갈래가 있다 ──
//  엣지 표
//   M1 off_reason 을 말하는 스킬은 빠짐없이 member 를 말한다(한 스킬만 빠지면 그 앱에서 AI 가 꺼 둔 길을 «관리자가 껐다» 로 말하거나 권한다)
//   M2 그 갈래는 «대신 켜지 않는다» 와 켜는 도구(me_connect_route_set — 등록된 도구)를 함께 말한다
//   M3 ChatGPT 스킬은 provider:"chatgpt" 로 켜라고 말한다(없으면 Claude 길이 켜진다) · Claude 스킬은 provider 를 싣지 않는다
//   M4 종전 갈래(blocked · unknown)의 문장은 그대로 남아 있다(덧붙였지 지우지 않았다)
//   M5 수집 실행의 거절(409 «꺼 두었습니다»)을 Claude 스킬이 안다
//   M6 켠 뒤에는 도구가 돌려주는 경고(warning)대로 사람에게 «다시 켰다» 고 알린다
{
  const WITH = ["_router", "claude-connector", "chatgpt-connector", "google", "notion", "slack"];
  const said = Object.entries(CONNECT_SKILL_SOURCES).filter(([, src]) => src.includes("off_reason")).map(([k]) => k).sort();
  assert.deepEqual(said, [...WITH].sort(), "M1 off_reason 을 말하는 스킬 목록이 바뀌었다 — 새 스킬에도 member 갈래를 넣는다");
  for (const k of WITH) {
    const src = CONNECT_SKILL_SOURCES[k]!;
    assert.ok(/`member` 면|`off_reason=member` 면/.test(src), `M1 ${k}: member 갈래가 없다`);
    assert.ok(/대신 켜지 (않|말)/.test(src), `M2 ${k}: «대신 켜지 않는다» 가 없다`);
    assert.ok(src.includes("me_connect_route_set"), `M2 ${k}: 켜는 도구 이름이 없다`);
    assert.ok(/직접 꺼 둔 길/.test(src), `M2 ${k}: 누가 껐는지(이 사람이 직접)를 말하지 않는다`);
  }
  assert.ok(registry.get("me_connect_route_set"), "M2 스킬이 부르라는 도구가 등록돼 있다");
  assert.ok(CONNECT_SKILL_SOURCES["chatgpt-connector"]!.includes('me_connect_route_set { app, provider:"chatgpt", enabled:true }'), "M3 ChatGPT 길은 provider 를 실어 켠다");
  assert.ok(CONNECT_SKILL_SOURCES["claude-connector"]!.includes("me_connect_route_set { app, enabled:true }"), "M3 Claude 길은 provider 없이 켠다");
  for (const k of ["claude-connector", "chatgpt-connector"]) {
    assert.ok(CONNECT_SKILL_SOURCES[k]!.includes("`off_reason` 이 `blocked` 면 이 워크스페이스는 관리자 설정으로 이 길을 쓰지 않는다") && CONNECT_SKILL_SOURCES[k]!.includes("`unknown` 이면 설정을 지금 못 읽은 것이다"), `M4 ${k}`);
  }
  for (const k of ["google", "notion", "slack"]) assert.ok(CONNECT_SKILL_SOURCES[k]!.includes("`off_reason=blocked` 면 이 워크스페이스는 구성원 Claude 커넥터를 쓰지 않게 해 두었다"), `M4 ${k}`);
  assert.ok(CONNECT_SKILL_SOURCES["_router"]!.includes("`off_reason` 이 `blocked` 면 관리자 설정 · `unknown` 이면 설정을 지금 못 읽었다"), "M4 _router");
  assert.ok(/409 에 «꺼 두었습니다» 가 실려 오면/.test(CONNECT_SKILL_SOURCES["claude-connector"]!), "M5");
  //  M6 (#5999 · 2026-12-14 윤상민) 켠 뒤에는 도구의 경고(warning)대로 사람에게 «다시 켰다» 고 알린다 — 켜는 법을 말하는 스킬마다.
  for (const k of WITH) {
    const src = CONNECT_SKILL_SOURCES[k]!;
    assert.ok(/켜면 도구가 `warning` 을 돌려준다/.test(src) && /«꺼 두셨던 길을 다시 켰어요» 라고 사람에게 반드시 알린다/.test(src), `M6 ${k}: 켠 뒤 알리라는 말이 없다`);
    assert.ok(src.indexOf("me_connect_route_set") < src.indexOf("켜면 도구가 `warning` 을 돌려준다"), `M6 ${k}: 알리라는 말이 켜는 도구 뒤에 있다`);
  }
  ok("M1~M6 본인이 꺼 둔 ai 길 — off_reason 을 가르는 스킬마다 member 갈래 · 대신 켜지 않는다 · 켜는 도구 · 켠 뒤 알린다");
}

// ── S15 (상민 2026-12-17 «PostgreSQL 에서 여기서 멈출게요 눌렀는데 도우미가 끝나 버림 · 뒤에 앱 많이 남았는데» · «선택지는 항상 사람에게 표시») ──
//  가져오기가 맡긴 연결의 턴은 셋 중 하나로만 끝낸다 — 요청 카드 · 로그인 넘김 · session_connect_step(done/skipped).
//  S15a ★ 공통 규칙에 그 절이 있고 세 갈래 · 도구 이름 · «이 앱은 건너뛰고 다음 앱으로» · 짧은 글도 카드(allow_other)를 말한다
//  S15b ★ [못 해요] · 막힘(7) · 권한(7) · 나중(8) · 연결 뒤(done)가 그 도구로 이어진다
//  S15c ★ DB — 직접 운영하는 서버의 접속 정보를 대화로 묻지 않고 카드로 받는다 · 닿지 못할 때 «멈춘다» 대신 «건너뛰기» 카드 · skipped
//  S15d 스킬이 부르라는 도구가 MCP 로 등록돼 있다(session_connect_step) · 앱 맥락에서는 막혀 있다
{
  const common = fs.readFileSync(path.join(SRC_DIR, "_common.md"), "utf8");
  const at = common.indexOf("### 가져오기가 맡긴 연결의 끝");
  assert.ok(at >= 0 && at < common.indexOf("### 지키는 것"), "★ S15a 공통 규칙에 «가져오기가 맡긴 연결의 끝» 절이 없다 — 도우미가 말로만 멈추고 끝낸다");
  const sec = common.slice(at, common.indexOf("### 지키는 것"));
  assert.match(sec, /턴을 끝낼 수 있는 때는 셋뿐이다/);
  assert.match(sec, /요청 카드를 걸고 끝낸다[^\n]*`session_ask_choice`[^\n]*`allow_other:true`[^\n]*`session_ask_secret`[^\n]*`session_ask_upload`/, "★ S15a 묻는 길(카드 셋)이 없다");
  assert.match(sec, /`browser_handoff` 로 \[완료\]를 기다린다/);
  assert.match(sec, /`session_connect_step` 으로 알린다[^\n]*outcome:"done"[^\n]*outcome:"skipped", why:/, "★ S15a 이 앱을 끝내는 신호가 없다");
  assert.match(sec, /남은 다음 앱을 곧바로 맡긴다/);
  assert.match(sec, /«이 앱은 건너뛰고 다음 앱으로» 로 쓴다[^\n]*«여기서 멈출게요»/, "★ S15a «여기서 멈출게요» 같은 차례 전체 멈춤 선택지를 막지 않는다");
  assert.match(sec, /턴 끝 훅이 한 번 붙들고/, "S15a 훅이 붙든다는 사실");
  assert.match(common, /\*\*고를 것만이 아니라 알려 줄 것도 카드로 받는다\.\*\*[^\n]*«직접 적기»\(`allow_other:true`\)/, "★ S15a 짧은 글을 대화로 묻는 길이 남았다");
  // S15b
  assert.match(sec, /\[못 해요\]를 눌렀거나[^\n]*outcome:"skipped"/, "★ S15b [못 해요] 뒤에 칸을 끝내지 않는다");
  assert.match(common, /7\. \*\*막히면 두 번까지\.\*\*[^\n]*«멈춘다» 는 이 앱을 건너뛴다는 뜻이다/, "S15b 막힘 뒤에 칸을 끝내지 않는다");
  assert.match(common, /다음 앱으로 넘어가는 것은 `session_connect_step \{ outcome:"skipped" \}` 다/, "S15b 권한이 막힐 때");
  assert.match(common, /8\. \*\*«나중에 할게요»는 다시 꺼내지 않는다\.\*\*[^\n]*이어서 `session_connect_step \{ outcome:"skipped" \}`/, "S15b 나중에 할게요");
  assert.match(common, /1\. \*\*첫 수집을 확인한다\.\*\*[^\n]*`session_connect_step \{ outcome:"done" \}` 을 부른다/, "S15b 연결을 마친 뒤 done 이 없다");
  // S15c
  const db = fs.readFileSync(path.join(SRC_DIR, "db.md"), "utf8");
  assert.doesNotMatch(db, /호스트 · 포트 · 데이터베이스 · 사용자 이름을 한 번에 묻는다/, "★ S15c 직접 운영 서버의 접속 정보를 대화로 묻던 줄이 남았다(MySQL 실측)");
  assert.match(db, /직접 운영하는 PostgreSQL · MySQL · MariaDB: 볼 화면이 없다 — 접속 주소 한 줄을 \*\*요청 카드로\*\* 받는다/, "★ S15c 직접 운영 서버의 접속 주소를 카드로 받지 않는다");
  assert.match(db, /session_ask_choice \{ question:"<서비스> 접속 주소를 알려 주세요\(비밀번호는 빼고요\)"[^\n]*allow_other:true \}/);
  assert.doesNotMatch(db, /Publicly accessible» 이 No 면 라이블리 클라우드가 닿지 못한다 — 그 사실을 말하고 멈춘다/, "★ S15c RDS 가 닿지 못할 때 «멈춘다» 가 남았다(PostgreSQL 실측)");
  const unreach = db.split("\n").find((l) => l.startsWith("- **닿지 못할 때**")) ?? "";
  assert.ok(unreach, "★ S15c «닿지 못할 때» 갈래가 없다");
  assert.match(unreach, /«이 앱은 건너뛰고 다음 앱으로»\(id `skip`\)/);
  assert.match(unreach, /`session_connect_step \{ outcome:"skipped", why \}`/);
  assert.match(unreach, /«여기서 멈출게요» 같은 선택지를 쓰지 않는다/);
  assert.doesNotMatch(db, /그대로 전하고 멈춘다/, "S15c 사설 주소에서 «멈춘다» 가 남았다");
  // S15d
  const tool = registry.get("session_connect_step");
  assert.ok(tool?.expose.mcp, "★ S15d 스킬이 부르라는 session_connect_step 이 MCP 도구로 없다");
  assert.equal(tool?.scope ?? null, null, "S15d 도우미(구성원)가 부를 수 있어야 한다(로그인만)");
  ok("S15 가져오기가 맡긴 연결의 끝 — 카드로 묻고 · 이 앱을 끝내면 session_connect_step · DB 는 접속 주소를 카드로 · 닿지 못하면 건너뛰기");
}

// ── S16 (#6546) 드롭박스 연결 스킬 — 원드라이브와 같은 «연결 전용» 앱. Claude 의 Dropbox 커넥터 · ChatGPT 의 Dropbox 앱에 연결만 하고 확인하면 끝 ──
//  엣지 표
//   S16a 카탈로그 — 원드라이브 바로 뒤 · id · 원본 · 이름 · 한 줄 · 설명(트리거 둘) · 앱 스킬 목록에 든다
//   S16b 본문 — «길 고르기» · «확인» 두 절 · Claude 는 liv-connect-claude 로 Dropbox 커넥터 · ChatGPT 는 liv-connect-chatgpt 로 Dropbox 앱 ·
//         계정 선택 · 권한 허용은 browser_handoff · 팀 관리자가 막았거나 Claude 조직 관리자 허용이 필요하면 알리고 멈춘다 · 연결만 확인하고 끝
//   S16c 본문에 마이크로소프트 말이 섞이지 않는다(드롭박스는 Microsoft 365 가 아니다) · 수집 도구를 부르라고 하지 않는다
//   S16d 길 스킬 · 입구 — Claude 스킬 0절과 2절 3번 · ChatGPT 스킬 첫 문단과 0절 · 입구의 connection_only 줄에 드롭박스가 있다 ·
//         Claude 스킬은 여전히 ChatGPT 를 한 줄에서만 말한다(S14f) · 드롭박스 문장에 Microsoft 365 를 섞지 않는다
{
  const ids = CONNECT_SKILL_SPECS.map((x) => x.id);
  const spec = CONNECT_SKILL_SPECS.find((x) => x.id === "liv-connect-dropbox");
  assert.ok(spec, "★ S16a 카탈로그에 liv-connect-dropbox 가 없다");
  assert.equal(ids.indexOf("liv-connect-dropbox"), ids.indexOf("liv-connect-onedrive") + 1, "S16a 원드라이브 바로 뒤");
  assert.deepEqual({ source: spec!.source, label: spec!.label, summary: spec!.summary, description: spec!.description }, {
    source: "dropbox", label: "드롭박스 연결",
    summary: "드롭박스를 라이블리나 내 AI 계정에 연결합니다.",
    description: "드롭박스(Dropbox)를 라이블리에 연결해 파일을 모으거나, Claude의 Dropbox 커넥터 · ChatGPT의 Dropbox 앱에 연결한다. 트리거 «드롭박스 연결» / «Dropbox 연결».",
  }, "S16a 카탈로그 줄");
  assert.ok(!CONNECT_NON_APP_SKILLS.has("liv-connect-dropbox"), "S16a 앱 스킬이다");
  const appSkills = CONNECT_SKILL_SPECS.filter((x) => /^liv-connect-/.test(x.id) && !CONNECT_NON_APP_SKILLS.has(x.id)).map((x) => x.id.slice("liv-connect-".length));
  assert.deepEqual(appSkills, ["slack", "notion", "linear", "github", "gitlab", "google", "outlook", "onedrive", "dropbox", "clickup", "figma", "zotero"], "S16a 앱 스킬 12종");

  // S16b
  const src = fs.readFileSync(path.join(SRC_DIR, "dropbox.md"), "utf8");
  assert.equal(CONNECT_SKILL_SOURCES.dropbox, src, "S16b 생성물이 원본과 같다(sync)");
  assert.deepEqual(src.match(/^## .+$/gm), ["## 길 고르기", "## 라이블리 앱", "## AI 계정으로 연결했을 때 확인"], "S16b 절 셋(#6921 라이블리 앱)");
  const pick = src.slice(src.indexOf("## 길 고르기"), src.indexOf("## 라이블리 앱"));
  const check = src.slice(src.indexOf("## AI 계정으로 연결했을 때 확인"));
  assert.match(pick, /`org_connect_status` 의 `dropbox` 줄의 `routes`/, "S16b 서버의 드롭박스 줄을 읽는다");
  assert.match(pick, /Claude는 `liv-connect-claude` 로 Claude의 Dropbox 커넥터를 연결한다/, "★ S16b Claude 길");
  assert.match(pick, /ChatGPT는 `liv-connect-chatgpt` 로 ChatGPT의 Dropbox 앱을 연결한다/, "★ S16b ChatGPT 길");
  assert.match(pick, /드롭박스 계정 선택과 권한 허용은 `browser_handoff` 로 사람에게 맡긴다/, "★ S16b 계정 선택 · 허용은 사람에게");
  assert.match(pick, /드롭박스 팀 관리자가[^\n]*막았[^\n]*알리고 멈춘다/, "★ S16b 드롭박스 팀 관리자가 막았을 때");
  assert.match(pick, /Claude 조직[^\n]*관리자[^\n]*허용[^\n]*알리고 멈춘다/, "★ S16b Claude 조직 관리자 허용이 필요할 때");
  assert.match(check, /`member_ai_connectors_refresh`[^\n]*`org_connect_status` 의 같은 길이 `connected` 인지 확인한다/, "S16b 연결 확인");
  assert.match(check, /연결만 확인했다고 알리고 끝낸다/, "★ S16b 연결 확인으로 끝낸다");
  assert.match(check, /파일 접근[^\n]*따로 확인/, "S16b 파일 접근은 따로");
  assert.match(check, /자동 수집, 자료 정리, 앱 등록을 시작하지 않는다/, "★ S16b 수집 · 자료 정리 · 앱 등록을 시작하지 않는다");
  // S16c
  assert.doesNotMatch(src, /Microsoft|마이크로소프트|SharePoint|셰어포인트|원드라이브/, "★ S16c 드롭박스 스킬에 마이크로소프트 말이 섞였다");
  assert.doesNotMatch(src, /collect_claude_run|collect_units|org_collector_upsert|org_distiller/, "★ S16c 수집 · 증류 도구를 부르라고 한다");
  assert.match(assembleConnectBody(spec!), /^# liv-connect-dropbox — 드롭박스 연결$/m, "S16b 제목");

  // S16d
  const claude = fs.readFileSync(path.join(SRC_DIR, "claude-connector.md"), "utf8");
  const zero = claude.slice(claude.indexOf("## 0. 길 상태"), claude.indexOf("## 원칙"));
  const dropLine = zero.split("\n").find((l) => /드롭박스/.test(l)) ?? "";
  assert.match(dropLine, /\*\*드롭박스\*\*의 `connection_only:true` 길은 Dropbox 커넥터를 쓴다/, "★ S16d Claude 스킬 0절에 드롭박스 문단이 없다");
  assert.doesNotMatch(dropLine, /Microsoft|마이크로소프트/, "★ S16d 드롭박스 문단에 Microsoft 365 가 섞였다");
  assert.match(dropLine, /드롭박스 계정 선택과 권한 허용은 `browser_handoff` 로 사람에게 맡긴다/);
  const attach = claude.slice(claude.indexOf("## 2. Claude 웹에서 커넥터 붙이기"), claude.indexOf("## 3. "));
  assert.match(attach, /^3\. [^\n]*Microsoft 365는 계정 선택과 허용도 사람에게 넘긴다[^\n]*Dropbox는[^\n]*드롭박스 계정 선택과 허용도 사람에게 넘긴다/m, "★ S16d Claude 스킬 2절 3번에 드롭박스가 없다");
  assert.equal(claude.split("\n").filter((l) => /chatgpt|ChatGPT/.test(l)).length, 1, "S16d Claude 스킬은 ChatGPT 를 한 줄에서만 말한다(S14f)");
  const gpt = fs.readFileSync(path.join(SRC_DIR, "chatgpt-connector.md"), "utf8");
  const lead = gpt.split("\n").find((l) => l.startsWith("이 사람의 **ChatGPT 계정에 앱(")) ?? "";
  assert.match(lead, /앱\(지메일, 슬랙, 아웃룩 메일, 회사·학교 원드라이브, 드롭박스\)/, "★ S16d ChatGPT 스킬 첫 문단의 앱 목록에 드롭박스가 없다");
  const gzero = gpt.slice(gpt.indexOf("## 0. 길 상태"), gpt.indexOf("## 원칙"));
  const gDrop = gzero.split("\n").find((l) => /드롭박스/.test(l)) ?? "";
  assert.match(gDrop, /드롭박스는 Dropbox\(`dropbox`\)로 확인한다/, "★ S16d ChatGPT 스킬 0절에 드롭박스가 없다");
  assert.match(gDrop, /드롭박스 계정 선택과 권한 허용은 `browser_handoff` 로 사람에게 맡기고/);
  assert.match(gDrop, /드롭박스 팀 관리자가[^\n]*막았으면 알리고 멈춘다/);
  assert.doesNotMatch(gDrop, /Microsoft|마이크로소프트/, "★ S16d 드롭박스 문장에 마이크로소프트 말이 섞였다");
  const router = fs.readFileSync(path.join(SRC_DIR, "_router.md"), "utf8");
  assert.match(router, /^- 아웃룩·원드라이브·드롭박스의 `connection_only:true` 길은 지정한 제공자의 연결만 확인하고 끝낸다/m, "★ S16d 입구 스킬의 connection_only 줄에 드롭박스가 없다");
  ok("S16 드롭박스 연결 스킬 — 카탈로그 · 길 고르기 · 확인 · 계정 선택은 사람에게 · 관리자가 막으면 멈춤 · 마이크로소프트 말 없음 · 길 스킬과 입구에 드롭박스");
}

// ── S18 (#6921) 아웃룩의 Claude 길은 메일을 모은다 — ChatGPT 길과 원드라이브 · 드롭박스는 연결 확인까지 그대로 ──
//   S18a 아웃룩 스킬 — 연결 전용인 길만 상태 확인으로 끝내고, Claude 길에 그 칸이 없으면 첫 수집까지 간다
//   S18b Claude 스킬 0절 — 갈림은 connection_only 칸이다 · 모으는 것은 메일뿐(일정 · 원드라이브 파일은 아니다)
//   S18c ★ 처음 수집을 앱을 정해 따로 돌린다(앱 없는 실행에는 아웃룩이 실리지 않는다) · 목록 실행의 앱에 outlook 이 있다
//   S18d 메일함 주소가 라이블리 계정과 같을 때만 · 다른 계정으로 바꾸면 원드라이브 연결도 함께 끊긴다고 알린다
//   S18f ★ 다른 메일함은 `ingest.mailbox` 로 안다(refused 는 안 온다) · 주소를 모르는 것을 «다른 계정» 이라 하지 않는다 · 멈춤과 건너뜀을 알린다
//   S18e ChatGPT 스킬은 아웃룩을 모은다고 하지 않는다 · 입구의 연결 전용 줄에 아웃룩의 갈림이 있다
{
  const read = (f: string) => fs.readFileSync(path.join(SRC_DIR, f), "utf8");
  const ol = read("outlook.md"), c = read("claude-connector.md"), gpt = read("chatgpt-connector.md"), router = read("_router.md");
  assert.match(ol, /`connection_only:true` 인 길은 같은 제공자의 상태만 확인하고 끝낸다\. Claude 길에 그 칸이 없으면 `liv-connect-claude` 절차로[^\n]*첫 수집까지/, "★ S18a");
  const zero = c.slice(c.indexOf("## 0. 길 상태"), c.indexOf("## 원칙"));
  assert.match(zero, /아웃룩 길에 `connection_only` 가 없으면 Microsoft 365로 \*\*메일을 모으는 길\*\*이다[^\n]*3부터 이어 간다[^\n]*일정과 원드라이브 파일은 모으지 않는다/, "★ S18b");
  assert.match(c, /mode:"listing", app:"slack"\|"gmail"\|"notion"\|"outlook"/, "S18c 목록 실행");
  assert.match(c.slice(c.indexOf("## 5. 처음 수집")), /아웃룩은 `collect_claude_run \{ mode:"collect", app:"outlook" \}` 로 따로 돌린다/, "★ S18c 아웃룩의 첫 수집이 시작되지 않는다");
  assert.match(c, /지메일과 아웃룩은 메일함이 \*\*라이블리 계정 이메일과 같은 주소일 때만\*\*/, "★ S18d");
  assert.match(c, /아웃룩은 `ingest\.mailbox` 가 `"other"`/, "★ S18f 다른 계정의 갈림");
  assert.match(c.slice(c.indexOf("## 3."), c.indexOf("## 4.")), /`ingest\.mailbox` 로 온다: `"other"` 면[^\n]*라이블리 이메일과 달라서[^\n]*`"unknown"` 이면[^\n]*다른 계정이라고 말하지 않고/, "★ S18f 목록 실행");
  assert.match(c.slice(c.indexOf("## 5. 처음 수집")), /`ingest\.mailbox` 를 먼저 본다[^\n]*`ingest\.stuck` 이 1 이상이면[^\n]*연결을 마쳤다고 하지 않는다[^\n]*`ingest\.skipped`/, "★ S18f 멈춤 · 건너뜀");
  assert.match(c, /`trouble` 이 있으면[^\n]*`trouble\.text` 를 그대로 알린다/, "★ S18f 연결 상태의 까닭");
  assert.match(c, /Microsoft 365 연결을 끊으면 원드라이브 연결도 함께 끊긴다/, "S18d 함께 끊기는 연결을 알리지 않는다");
  assert.doesNotMatch(gpt, /아웃룩[^.\n]*(모은다|모읍니다|수집한다)/, "★ S18e ChatGPT 로 아웃룩을 모은다고 말한다");
  assert.match(router, /아웃룩의 Claude 길에 이 칸이 없으면[^\n]*첫 수집까지/, "★ S18e 입구 스킬이 아웃룩의 수집을 막는다");
  const spec = CONNECT_SKILL_SPECS.find((x) => x.id === "liv-connect-claude")!;
  assert.ok(spec.summary.includes("아웃룩") && spec.description.includes("아웃룩"), "S18 목록의 설명에 아웃룩이 없다");
  ok("S18 아웃룩 — Claude 길은 첫 수집까지 · ChatGPT 길은 연결 확인까지");
}

// ── S17 (#6584 · 대표 결정 2026-12-18) 슬랙에서 답하는 AI 팀원 — 팀 랜딩 온보딩에서만 ──
//  사양 엣지 표
//   S17a ★ 절이 슬랙 스킬에 있고, 맨 앞에서 «연결 상태에 team_onboarding 칸이 있을 때만» 이라고 가른다 — 칸이 없으면 따르지도 꺼내지도 않는다
//   S17b ★ 걸음의 차례 — 앱 만들기 화면 → 워크스페이스는 사람 → [Create] 는 AI → 앱 수준 토큰 저장 → 설치 [허용] 은 사람 → 봇 토큰 저장 →
//        바깥 사람 안내와 동의 → 채널 고르기와 초대(이름을 대고 확인) → 온보딩 도구 → 다리 연결 확인 → «불러 보세요»
//   S17c ★ 토큰은 browser_capture_secret 으로만 — 값을 읽으라거나 대화 · org_credential_set 으로 넣으라는 말이 없다
//   S17d 동의 없이 도구를 부르지 않는다(동의 걸음이 도구 걸음 앞 · 거절이면 건너뜀) · 사람이 할 수 없는 때(끝남 · 관리자 아님 · 브라우저 없음)의 끝
//   S17e 실패하면 같은 입력으로 다시 · 인사가 올라갔는지 모르면 기다렸다 한 번 더 · 답할 실행 계정이 없으면 사실대로 알리고 끝낸다
//   S17f ★ 온보딩 도구와 슬랙 다리 토큰 칸은 이 절에만 나온다 — 다른 연결 스킬 · 공통 규칙 · 입구 스킬은 말하지 않는다
{
  const slack = fs.readFileSync(path.join(SRC_DIR, "slack.md"), "utf8");
  const at = slack.indexOf("\n## 슬랙에서 답하는 AI 팀원");
  assert.ok(at > 0, "★ S17a 슬랙 스킬에 «슬랙에서 답하는 AI 팀원» 절이 없다");
  const sec = slack.slice(at);
  assert.ok(sec.length > 1500 && !/\n## /.test(sec.slice(4)), "S17a 절이 슬랙 스킬의 마지막 절이다(절을 통째로 읽었다 — 배선)");
  assert.ok(slack.indexOf("### 확인") < at && slack.indexOf("### 모을 채널") < at, "S17a 수집 절차(모을 채널 · 확인) 뒤에 온다");
  const head = sec.split("\n").filter((l) => l.trim())[1]!;
  assert.match(head, /^\*\*이 절은 `org_connect_status` 응답 맨 위에 `team_onboarding` 칸이 있을 때만 있다\.\*\*/, "★ S17a 절의 첫 문장이 표시로 가르지 않는다");
  assert.match(head, /그 칸이 없으면 이 절은 없는 것이다 — 따르지 않고, 사람에게 꺼내지도 권하지도 않는다/, "★ S17a 표시가 없을 때 꺼내지 말라는 말이 없다");
  //  절 밖(앞의 수집 절차)에서는 이 절을 가리키지 않는다 — 표시가 없는 워크스페이스에서 «이어서 AI 팀원도 만들까요» 가 나오지 않게.
  assert.doesNotMatch(slack.slice(0, at), /AI 팀원|team_onboarding|Lively Bridge|리브/, "★ S17a 절 밖에서 AI 팀원을 꺼낸다");

  assert.match(sec, /team_onboarding\.slack_app\.unified[^\n]*with_data:true/, "통합 설치의 두 권한을 함께 요청하는 조건이 없다");
  assert.match(sec, /채널 이름을 대고 한 번 확인받은 뒤[^\n]*`\/invite @Lively`/, "공용 앱 초대 확인이 없다");
  const order = [
    "`team_onboarding.slack_app.create_url`", "워크스페이스는 사람이 고른다", "[Create] 는 당신이 누른다", 'browser_capture_secret { target:"slack_bridge_app" }',
    "설치의 [허용] 도 당신이 누른다", 'browser_capture_secret { target:"slack_bridge_bot" }', "바깥 사람 요청을 알리고 동의를 한 번 받는다",
    "채널을 고르고 봇을 초대한다", "`org_team_onboarding_run {", "`status.connected`", "@리브 로 불러 보세요. 가입하지 않은 팀원도",
  ];
  let last = -1;
  for (const mark of order) {
    const i = sec.indexOf(mark);
    assert.ok(i >= 0, `★ S17b 걸음이 없다: ${mark}`);
    assert.ok(i > last, `★ S17b 걸음의 차례가 어긋났다: ${mark}`);
    last = i;
  }
  assert.match(sec, /2\. \*\*워크스페이스는 사람이 고른다\.\*\*[^\n]*`browser_handoff`/, "S17b 워크스페이스 고르기는 넘긴다");
  //  (#6584 5판 08 · 원준 2026-12-21) 설치의 [허용] 은 AI 가 누른다 — 어디에 설치할지는 2에서 사람이 골랐다. 누르기 전에 앱 이름과 워크스페이스를 읽어 확인하고,
  //   다른 워크스페이스가 골라져 있거나 · 앱 이름이 다르거나 · 관리자 승인이 필요하면 누르지 않는다.
  assert.match(sec, /2\. \*\*워크스페이스는 사람이 고른다\.\*\*[^\n]*`browser_handoff`[^\n]*설치하는 것까지 제가 이어서 할게요/, "★ S17b 워크스페이스를 고를 때 «설치는 이어서 한다» 를 알리지 않는다");
  //  (#6584 · 원준 2026-12-22 «슬랙 앱 추가만 하는 걸로») 공용 앱은 채널 고르기 · 초대 · 채널 인사가 없다 — 도구를 채널 없이 부른다. 동의(7)는 그대로다.
  assert.match(sec, /\*\*라이블리 슬랙 앱\(공용 앱\)은 앱 추가로 끝난다\.\*\* 채널을 고르게 하지 않고, 채널에 초대하지 않고, 채널에 인사를 올리지 않는다\. 8 · 9를 하지 않는다\./, "★ S17c 공용 앱에서도 채널을 고르게 한다");
  assert.match(sec, /slack_app\.installed`가 true면[^\n]*7을 한 뒤 곧바로 10으로 간다/, "★ S17c 설치 뒤 동의(7)를 건너뛴다");
  assert.match(sec, /10\. \*\*온보딩 도구를 부른다\.\*\* 공용 앱이면 `org_team_onboarding_run \{ external_ack:true \}` — `channel` 과 `examples` 를 넣지 않는다/, "★ S17c 공용 앱에 채널을 넣는다");
  assert.match(sec, /8\. \*\*\(개별 앱만\) 채널을 고르고 봇을 초대한다/, "S17c 채널 초대는 개별 앱만");
  const install = sec.slice(sec.indexOf("5. **설치의 [허용] 도 당신이 누른다.**"), sec.indexOf("6. **봇 토큰을 저장한다.**"));
  assert.match(install, /`browser_read` 로 읽어 두 가지를 확인한다: 설치하는 앱의 이름이 «리브» 이고, 설치되는 워크스페이스가 2에서 사람이 고른 그 워크스페이스다/, "★ S17b 누르기 전에 앱 이름 · 워크스페이스를 확인하지 않는다");
  assert.match(install, /\[허용\]\(Allow\)을 `browser_act` 로 누른다/, "S17b 설치 허용을 AI 가 누르지 않는다");
  assert.match(install, /다른 곳이 골라져 있으면 누르지 않는다 — `browser_handoff` 로 넘긴다/, "★ S17b 다른 워크스페이스여도 누른다");
  assert.match(install, /앱 이름이 «리브» 가 아니거나[^\n]*누르지 않고[^\n]*`browser_handoff`/, "★ S17b 다른 앱이어도 누른다");
  assert.match(install, /그 밖의 권한\(관리자 · 삭제\)이 보이면 누르지 않고 넘긴다/, "★ S17b 절차에 없는 권한이어도 누른다");
  assert.match(install, /«관리자 승인이 필요합니다» 가 나오면[^\n]*`outcome:"skipped"`[^\n]*승인 요청을 당신이 보내지 않는다/, "★ S17b 관리자 승인 요청을 AI 가 보낸다");
  assert.match(sec, /3\. \*\*\[Create\] 는 당신이 누른다\.\*\*[^\n]*`browser_act`/, "S17b [Create] 는 AI 가 누른다");
  assert.match(sec, /`connections:write`/, "S17b 앱 수준 토큰의 권한");
  assert.match(sec, /채널 이름을 대고 한 번 확인받은 뒤[^\n]*`\/invite @리브`/, "★ S17b 초대 전에 채널 이름을 대고 확인받지 않는다");

  assert.match(sec, /토큰 값은 읽지 않고, 대화 · 진행 메모 · 도구 입력 어디에도 쓰지 않는다\. 저장은 `browser_capture_secret` 만 쓴다/, "★ S17c 토큰을 싣지 말라는 말이 없다");
  assert.match(sec, /토큰이 화면에 나오면 `browser_read` · `browser_text` · 스크린샷을 부르지 않고 곧바로 `browser_capture_secret/, "S17c 토큰이 나온 화면을 읽지 않는다");
  assert.doesNotMatch(sec, /org_credential_set|me_credential_set|session_ask_secret|붙여 넣|복사해/, "★ S17c 토큰을 다른 길(붙여 넣기 · 자격 도구)로 넣게 한다");
  assert.doesNotMatch(sec, /xapp-[A-Za-z0-9]|xoxb-[A-Za-z0-9]/, "S17c 토큰 모양의 예시가 없다");

  const consent = sec.indexOf("바깥 사람 요청을 알리고 동의를 한 번 받는다"), tool = sec.indexOf("`org_team_onboarding_run {");
  assert.ok(sec.slice(consent, tool).includes("`session_ask_choice`") && sec.slice(consent, tool).includes("동의 없이 다음 걸음으로 가지 않는다"), "★ S17d 동의를 카드로 받지 않거나, 동의 없이 넘어갈 수 있다");
  assert.match(sec.slice(consent, tool), /가입하지 않은 같은 슬랙의 사람[^\n]*회사 자료가 그 사람에게 닿을 수 있어요/, "S17d 안내가 무엇이 닿는지 말한다");
  assert.match(sec.slice(consent, tool), /`later` 면 `outcome:"skipped"` 로 끝낸다/);
  assert.match(sec, /external_ack:true/);
  assert.ok(sec.indexOf("external_ack:true") > consent, "★ S17d 동의 걸음 앞에서 동의했다고 적는다");
  assert.match(sec, /`team_onboarding\.done` 이 true 면 이미 끝났다/); assert.match(sec, /`team_onboarding\.can_run` 이 false 면 이 사람은 할 수 없다/);
  assert.match(sec, /`browser_status` 의 `connected` 가 false 면 이 절은 할 수 없다/);
  assert.equal((sec.match(/session_connect_step \{ app:"슬랙 AI 팀원"/g) ?? []).length >= 3, true, "S17d 칸의 끝은 그 칸 이름으로 알린다");

  assert.match(sec, /\*\*같은 입력으로 다시\*\* 부른다 — 끝난 걸음은 건너뛰고 이어 간다/, "S17e 실패하면 다시 부른다");
  assert.match(sec, /`unknown` 이면 2분 뒤 한 번 더 부른다/, "S17e 인사가 올라갔는지 모를 때");
  assert.match(sec, /«워크스페이스 API 키» 때문에 실패하면 당신이 풀 수 없다\. 사실대로 알린다/, "S17e 답할 실행 계정이 없을 때");

  for (const [key, text] of Object.entries(CONNECT_SKILL_SOURCES)) {
    if (key === "slack") continue;
    assert.doesNotMatch(text, /org_team_onboarding_run|slack_bridge_app|slack_bridge_bot|team_onboarding/, `★ S17f '${key}' 가 팀 랜딩 온보딩의 도구 · 칸을 말한다`);
  }
  assert.ok(registry.get("org_team_onboarding_run") && registry.get("org_bridges") && registry.get("session_ask_choice"), "S17f 절이 부르는 도구가 등록부에 있다");
  assert.ok(CAPTURE_TARGET_NAMES.includes("slack_bridge_app") && CAPTURE_TARGET_NAMES.includes("slack_bridge_bot"), "S17f 절이 말하는 저장 칸이 있다");
  ok("S17 슬랙에서 답하는 AI 팀원 — 표시가 있을 때만 · 걸음의 차례 · 토큰은 저장 도구로만 · 동의 뒤에만 · 실패하면 다시 · 이 절 밖에서는 말하지 않는다");
}

console.log(`\n${pass} passed`);
