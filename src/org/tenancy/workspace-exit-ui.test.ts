// 워크스페이스 목록에서 떠나는 문 — 줄의 **점 세 개** 메뉴에서 고르고, 확인창에서 정한다.
//
// #1875 D5″(2026-08-28)에는 줄마다 ✕ 를 두고 확인을 그 줄 아래에 펼쳤다. #7109(2027-01-02)에서 원준이
//  「점 세 개 버튼 하나」 안을 고르고, 줄 아래에 펼치는 회색 판을 걷으라고 했다. 자리만 바뀌었고 갈래의 규칙은 그대로다.
//  실제로 눌러 보는 시험은 scripts/ws-row-menu-runtime.test.mjs 에 있다.
//
// ── 왜 소스를 읽어 못박나 ───────────────────────────────────────────────────
// web/ 은 dist 로 컴파일되지 않아 유닛으로 몰 수 없다(레포 선례: managed-workspace-surface.test.ts,
//  session-privacy-invite-only.test.ts E12~E17). 그래서 «빠지면 조용히 기능이 사라지는» 구조만 고정한다.
//
// ── 엣지 표(무엇이 빠지면 무엇이 조용히 깨지나) ─────────────────────────────
//   E1 줄에 점 세 개가 있다               → 없으면 초대도 나가기도 할 수 없다
//   E2 primary 에는 나가기가 없다         → 그리면 «박스를 나가는» 누를 수 없는 문이 생긴다
//   E3 갈래가 **어드민 수**로 갈린다      → 인원만 보면 유일 어드민이 그냥 나가진다(주인 없는 팀)
//   E4 유일 어드민에게 **넘길 사람 고르기**가 뜬다 → 없으면 8/27 의 '막고 준비 중' 으로 되돌아간다
//   E5 넘길 사람 목록에서 **나를 뺀다**    → 나를 고르면 서버가 400 — 고를 수 없는 걸 그리는 것
//   E6 확인창이 **워크스페이스 이름**을 말한다 → 줄에서 떨어져 뜨므로 이름이 없으면 어느 곳인지 모른다
//   E7 묻기 전에는 나가지 않는다           → 메뉴를 잘못 누른 것만으로 나가진다
//   E8 ★떠나는 문이 **한 곳**이다          → 옛 문(설정 판·팝오버 줄)이 남으면 셋이 된다
//   E9 설정 부제가 판 안의 사실과 맞는다   → 안 맞으면 열었을 때 없는 것을 약속한 셈
//   E10 워크스페이스 0개 상태를 말한다     → 빈 목록이면 사람은 «고장났다»로 읽는다
//   E11 나간 뒤 목록을 다시 읽는다         → 안 읽으면 방금 나온 곳이 목록에 남아 있다
import { strict as assert } from "node:assert";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

function repoRoot(): string {
  let d = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) { if (existsSync(path.join(d, "package.json"))) return d; d = path.dirname(d); }
  throw new Error("레포 뿌리를 찾지 못했다");
}
const ROOT = repoRoot();
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8");
const RAIL = read("web/v2/rail.ts");
const CSS = read("public/styles/47-v2-rail.css");
/** 주석은 빼고 본다 — 왜 그렇게 했는지는 주석에 남아야 하고, 그 문장까지 금지하면 «이유를 지워야 통과하는» 테스트가 된다. */
const CODE = RAIL.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");

/** exitWorkspace 의 몸통. */
function exitBody(): string {
  const at = RAIL.indexOf("async function exitWorkspace(");
  assert.ok(at > 0, "exitWorkspace 가 없다");
  return RAIL.slice(at, RAIL.indexOf("\n}", at));
}

test("★ E1/E2 점 세 개가 줄에 있고, primary 에는 나가기가 없다", () => {
  assert.match(CODE, /\n\s*rowMoreBtn\(w\)\)/, "★ 줄에 점 세 개가 없다 — 초대도 나가기도 할 수 없다");
  const at = RAIL.indexOf("function wsRowActions(");
  assert.ok(at > 0, "wsRowActions 가 없다");
  const body = RAIL.slice(at, RAIL.indexOf("\n}", at));
  assert.match(body, /const isPrimary = [^;\n]*w\.is_primary[^;\n]*w\.slug === 'primary'/, "primary 를 가리지 않는다");
  assert.match(body, /if \(!isPrimary && axis\) rows\.push\([\s\S]{0,200}워크스페이스 나가기/,
    "★ primary 에 나가기를 그린다 — 박스 그 자체라 나갈 수도 지울 수도 없다(누를 수 없는 문)");
  assert.match(CSS, /\.v2-wspop-more\b/, "점 세 개의 규격이 CSS 에 없다");
});

test("★★ E3/E4/E5 갈래는 어드민 수 — 유일 어드민에겐 넘길 사람을 고르게 한다", () => {
  const body = exitBody();
  //  ⚠ "문자열이 있다" 로는 부족하다 — 갈래의 **조건 자체**를 한 덩어리로 본다.
  assert.match(body, /const soleAdmin = !alone && w\.role === 'owner' && \(w\.owner_count \?\? 1\) < 2;/,
    "★ 유일 어드민 판정이 owner_count 에서 안 나온다 — 인원만 보면 유일 어드민이 그냥 나가진다");
  assert.match(body, /const heir = soleAdmin \? heirPicker\(w\) : null;/, "★ 유일 어드민에게 넘길 사람을 안 묻는다");
  assert.match(body, /confirmDialog\(alone\s*\?[\s\S]*?워크스페이스 삭제[\s\S]*?: heir\s*\?[\s\S]*?hold: heir\.hold[\s\S]*?:[\s\S]*?에서 나갈까요/,
    "★ 세 갈래가 이 순서로 갈리지 않거나(혼자 → 유일 어드민 → 그 밖), 고르기 전에 확인 단추를 안 막는다");
  assert.match(body, /if \(alone\) await archiveWorkspace\(w\.slug\); else await leaveWorkspace\(w\.slug, heir\?\.value\(\)\)/,
    "고른 사람을 서버로 안 넘긴다");

  const tAt = RAIL.indexOf("function heirPicker(");
  assert.ok(tAt > 0, "heirPicker 가 없다 — 8/27 의 '막고 준비 중' 으로 되돌아갔다");
  const t = RAIL.slice(tAt, RAIL.indexOf("\nasync function afterExit", tAt));
  //  ⚠ «나» 를 가리키는 키가 배포마다 다르다 — 셀프호스트는 core member_id, 매니지드는 CP 계정 이메일.
  //   member_id 비교만 하면 매니지드에서 내가 후보에 남는다(고르면 400). 서버가 실어 주는 is_me 를 먼저 본다.
  assert.match(t, /filter\(\(m\) => \(typeof m\.is_me === 'boolean' \? !m\.is_me : m\.member_id !== me\)\)/,
    "★ 넘길 사람 목록에서 나를 빼지 않는다(또는 매니지드에서 못 뺀다) — 고르면 서버가 400 을 낸다");
  assert.match(t, /ready\(false\)/, "★ 고르기 전에도 확인 단추가 눌린다");
});

test("★ E6/E7 확인창이 어느 워크스페이스인지 말하고, 묻기 전에는 나가지 않는다", () => {
  const body = exitBody();
  assert.equal((body.match(/message: `\$\{w\.name\}/g) || []).length, 3,
    "★ 세 확인창 가운데 워크스페이스 이름을 안 적은 것이 있다 — 줄에서 떨어져 뜨므로 어느 곳인지 모른다");
  const ask = body.indexOf("await confirmDialog("), no = body.indexOf("if (!ok) return;"), go = body.indexOf("archiveWorkspace(");
  assert.ok(ask > 0 && ask < no && no < go, "★ 묻거나 취소를 보기 전에 나간다");
  assert.doesNotMatch(CODE, /v2-wspop-exit/, "걷어 낸 줄 아래의 확인 판이 남아 있다");
});

test("★★ E8 떠나는 문은 한 곳이다 — 옛 문이 남아 있지 않다", () => {
  assert.doesNotMatch(CODE, /function exitRow\(/,
    "★ 설정 판의 옛 «보관/나가기» 줄이 남아 있다 — 같은 일을 하는 문이 둘이 된다");
  assert.doesNotMatch(CODE, /row\('archive', '워크스페이스 나가기'/,
    "★ 팝오버의 옛 「워크스페이스 나가기」 줄이 남아 있다 — 문이 셋이 된다");
});

test("E9 설정 입구가 떠나는 문을 약속하지 않는다(#2188 모달로 이관 뒤에도)", () => {
  //  종전엔 설정 판 부제(settingsSub)가 '보관/나가기' 를 말하는지 봤다. #2188 에서 판이 설정 **모달**
  //   (ws-settings.ts)로 통째로 옮겨 갔다 — 자리는 바뀌어도 명제는 같다: 떠나는 문은 줄의 점 세 개 메뉴 하나이고,
  //   설정 입구·모달이 그 문을 다시 열면(문이 둘이면) 어느 것이 진짜인지 사라진다.
  const at = CODE.indexOf("'워크스페이스 설정'");
  assert.ok(at > 0, "설정 입구가 없다 — 모달로 들어갈 문이 사라졌다");
  assert.doesNotMatch(CODE.slice(at, at + 240), /보관|나가기/,
    "★설정 입구 부제가 '보관/나가기' 를 약속한다 — 그 문은 줄의 점 세 개 메뉴다");
  const MODAL = read("web/v2/ws-settings.ts").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
  assert.doesNotMatch(MODAL, /archiveWorkspace|leaveWorkspace/,
    "★설정 모달이 떠나는 문(보관·나가기)을 다시 열었다 — #1875 D5″ 의 «문은 하나» 가 깨진다");
});

test("E10/E11 0개 상태를 말하고, 나간 뒤 목록을 다시 읽는다", () => {
  assert.match(CODE, /rows\.length \? null : hint\(/,
    "★ 워크스페이스가 하나도 없을 때 아무 말도 안 한다 — 빈 목록은 «고장났다»로 읽힌다");
  const at = RAIL.indexOf("async function afterExit(");
  assert.ok(at > 0, "afterExit 이 없다");
  const body = RAIL.slice(at, at + 400);
  assert.match(body, /await refreshSpaces\(\)/,
    "★ 나간 뒤 목록을 다시 안 읽는다 — 방금 나온 워크스페이스가 그대로 남아 있다");
  assert.match(body, /if \(slug === activeWorkspaceSlug\(\)\) switchWorkspace\('primary'\)/,
    "지금 보고 있던 곳을 나갔는데 그 자리에 그대로 있는다");
});
