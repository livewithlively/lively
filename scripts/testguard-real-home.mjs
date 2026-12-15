// 테스트 러너 전역 가드 — `npm test` 가 **실행한 사람의 진짜 설정**을 바꾸면 잡아내고 되돌린다.
//
// 왜 이게 필요한가 — 같은 사고가 세 번 났다. 매번 원인 경로는 달랐고, 매번 그 경로만 닫았다:
//   #1593(PR #80)  `lively.mjs` 가 claude 를 부를 때 HOME 을 안 넘김 → ~/.claude.json 의 MCP command 가
//                  삭제된 임시 HOME 을 가리켜 lively MCP 가 통째로 죽음. → lively.mjs 호출부에 HOME 주입.
//   #1786(PR #220) 테스트가 `CLAUDE_CONFIG_DIR` 를 상속시켜 설치기가 **실 프로필** settings.json 에
//                  임시 훅 경로 20개를 배선 → 윈도우 훅 전멸. → claudeConfigDir() 정본화.
//   2026-08-20     `user-uninstall.test.mjs` 가 `bash register-clients.sh` 를 HOME 만 바꿔 호출.
//                  claude CLI 는 윈도우에서 USERPROFILE 을 보므로 격리가 무효 → 실 ~/.claude.json 의
//                  lively 항목이 `localhost:8080` + `Bearer dummy`(테스트 픽스처)로 덮임.
//
// 세 사고 모두 앞선 지식이 근본 해법을 **"관례를 두는 것"** 이라 적고 관례로 남겼다. 관례는 새 테스트를
//  쓰는 사람이 안 지킨다(실측: `...process.env` 를 자식에 넘기는 테스트 38개 중 sandboxEnv 사용은 8개).
//  그래서 이 파일은 관례가 아니라 **강제**다 — 어느 경로로 오염되든(env 상속·PATH·직접 쓰기) 결과만 본다.
//
// ⚠ 파일 **전체**를 비교하면 안 된다(2026-08-20 실측으로 배웠다). `~/.claude.json` 은 **하네스 자신이
//  세션 중 수시로 갱신한다** — promptQueueUseCount·tipsHistory·cachedGrowthBookFeaturesAt·projects…
//  100초짜리 전체 테스트를 돌리면 그 갱신이 끼어들어 무고한 빨간불이 뜨고, 더 나쁘게는 **가드가 하네스의
//  정상 갱신을 되돌린다**. 그래서 JSON 설정은 **테스트가 건드릴 이유가 없는 키**(mcpServers·hooks…)만
//  보고, 그 키만 부분 원복한다. 사고 세 건의 표적이 정확히 그 키들이었다.
//
// ⚠ TOML · 마크다운 설정도 전체를 비교하면 안 된다(2026-12-15 실측, #6296). 라이블리는 세션 폴더를 처음 열 때마다
//  `~/.codex/config.toml` 끝에 신뢰 항목(`[projects."<폴더>"]` — src/terminal/harness-trust.ts)을 적는다. 여러 세션이
//  함께 쓰는 맥미니에서 6초짜리 시험이 도는 사이 다른 세션이 그 줄을 적었고, 가드가 **그 세션의 신뢰 항목을 지웠다**.
//  설치기는 이 파일들에서 `lively-managed` 표식 블록 안만 쓴다(바깥은 «한 바이트도 안 건드린다» — kit/adapters/codex/README.md).
//  그래서 가드도 **블록만** 보고 블록만 되돌린다. 블록 바깥은 세션 · 하네스 · 사람의 몫이다.
//
// 설계 원칙
//  · **경로가 아니라 결과를 본다.** 다음 사고는 또 다른 경로로 온다. 무엇이 건드렸는지는 몰라도
//    "이 키가 달라졌다"는 사실은 언제나 같다.
//  · **되돌린다.** 탐지만 하면 사람이 손으로 복구해야 한다(#1593·#1786 둘 다 그랬다).
//  · **자동 갱신되는 것은 건드리지 않는다.** 자격증명(.credentials.json)은 하네스가 토큰을 갱신하므로
//    원복하면 로그인을 깨뜨린다 — 감시 대상에서 뺀다(잃을 위험 > 얻을 보호).
//
// ⚠ 이건 개별 테스트의 격리(kit/testlib/os-sandbox.mjs 의 sandboxEnv)를 대체하지 않는다. 그건 첫 겹,
//  이건 마지막 겹이다. 첫 겹이 뚫렸을 때 사람의 환경이 깨진 채 남지 않게 하는 것이 이 파일의 몫이다.
import { readFileSync, writeFileSync, existsSync, statSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";

// 원복을 위해 내용을 들고 있는다. 설정 파일은 작다 — 이 상한을 넘으면 감시만 하고 원복은 못 한다.
const MAX_RESTORE_BYTES = 8 * 1024 * 1024;

/**
 * 감시 대상. `keys` 가 있으면 **그 최상위 키만** 보고 그 키만 부분 원복한다(나머지는 하네스 것).
 * `blocks` 면 **lively-managed 표식 블록만** 보고 블록만 부분 원복한다(바깥은 세션 · 하네스 · 사람 것 — 머리말 #6296).
 * `json` 이면 파일 전체를 **JSON 내용으로** 본다(서식·끝 줄바꿈·키 순서 무시) — 원복은 원래 바이트 그대로.
 *  라이블리 자신이 세션마다 같은 내용을 다른 서식으로 다시 쓰는 파일에 쓴다(아래 hooks-config.json).
 * 셋 다 없으면 파일 전체를 바이트로 본다 — 라이블리 설치 · 로그인 말고는 아무도 쓰지 않는 파일에만 쓴다.
 *
 * 경로 정본은 kit/hooks/harness-registry.mjs 의 HARNESS[*].home/configFile 이다(여기선 그 결과만 나열 —
 *  이 파일은 발행 번들 밖 러너 전용이라 정적 import 를 걸지 않는다. 레지스트리가 바뀌면 여기도 맞춘다).
 * ⚠ 사용자 env 로 위치가 바뀌는 하네스(claude=CLAUDE_CONFIG_DIR · opencode=XDG_CONFIG_HOME · grok=GROK_HOME)는
 *  **실행 환경의 그 값**도 함께 본다. 테스트가 그 변수를 상속시켜 뚫는 게 정확히 #1786 의 경로였다.
 */
export function watchedTargets(env = process.env, home = homedir()) {
  const xdg = String(env.XDG_CONFIG_HOME || "").trim() || join(home, ".config");
  // claude 설정 JSON 이 표적으로 삼는 키 — 세 사고가 전부 이 둘이었다.
  //  mcpServers: MCP 등록(#1593·2026-08-20) · hooks: 훅 배선(#1786) · permissions: 자동승인 규칙.
  const CLAUDE_JSON_KEYS = ["mcpServers"];
  const CLAUDE_SETTINGS_KEYS = ["hooks", "permissions"];
  const t = [
    { path: join(home, ".claude.json"), keys: CLAUDE_JSON_KEYS },
    { path: join(home, ".claude", "settings.json"), keys: CLAUDE_SETTINGS_KEYS },
    { path: join(home, ".claude", "settings.local.json"), keys: CLAUDE_SETTINGS_KEYS },
    // 설치기가 표식 블록 안만 쓰는 파일 — 블록만 본다. codex config.toml 바깥엔 세션이 신뢰 항목 · 업데이트 검사 줄을 적고
    //  codex 자신도 쓴다. AGENTS.md 바깥은 사람의 지침이다.
    { path: join(home, ".codex", "config.toml"), blocks: true },
    { path: join(home, ".codex", "AGENTS.md"), blocks: true },
    { path: join(home, ".grok", "config.toml"), blocks: true },
    // 안티그래비티 settings.json — 설치기는 permissions(자동 승인 규칙)만 쓴다. trustedWorkspaces 는 세션이 폴더마다 더한다.
    { path: join(home, ".gemini", "antigravity-cli", "settings.json"), keys: ["permissions"] },
    // 아래는 라이블리 설치 말고는 아무도 쓰지 않는 설정·배선 파일 — 전체 비교.
    { path: join(xdg, "opencode", "opencode.json") },
    { path: join(home, ".gemini", "config", "hooks.json") },
    { path: join(home, ".gemini", "config", "plugins", "lively", "mcp_config.json") },
    // cursor(#4927) — hooks.json·mcp.json 은 ~/.cursor 고정(사용자와 공유 — 우리가 쓰는 키만 본다). cli-config.json 은
    //  CLI 가 스스로 다시 쓰므로(기본값 채움·모르는 키 제거 — 실측) permissions 만 본다(아래 env 변형 자리도 같이).
    { path: join(home, ".cursor", "hooks.json"), keys: ["hooks"] },
    { path: join(home, ".cursor", "mcp.json"), keys: ["mcpServers"] },
    { path: join(home, ".cursor", "cli-config.json"), keys: ["permissions"] },
    { path: join(home, ".lively", "token") },
    { path: join(home, ".lively", "gateway-url") },
    { path: join(home, ".lively", "mcp-servers.json") },
    // hooks-config.json 은 라이블리 세션 시작 훅(session-preload refreshRuntimeConfig)이 **세션마다** 게이트웨이 값으로 다시 쓴다(끝 줄바꿈 없음).
    //  설치기·자가 업데이트(user-install — 발행 묶음 사본)는 끝 줄바꿈을 붙인다. 그래서 테스트가 도는 사이 그 기계에서 세션이 하나
    //  열리면 같은 설정인데 바이트가 달라져 «테스트 격리 실패» 로 잡혔고, 가드가 **그 세션의 쓰기를 되돌렸다**(2026-11-26 실측 — 쓴 프로세스는
    //  `claude` 세션의 session-preload 였고 시험 자식이 아니었다). 내용(JSON)으로만 본다 — 새는 시험은 늘 다른 값을 쓰므로 그대로 잡힌다.
    { path: join(home, ".lively", "hooks-config.json"), json: true },
    { path: join(home, ".lively", "kit-version") },
  ];
  const ccd = String(env.CLAUDE_CONFIG_DIR || "").trim();
  if (ccd) t.push(
    { path: join(ccd, ".claude.json"), keys: CLAUDE_JSON_KEYS },
    { path: join(ccd, "settings.json"), keys: CLAUDE_SETTINGS_KEYS },
  );
  // grok — GROK_HOME 이 있으면 그 자리도 본다(기본 자리는 위에서 늘 본다). 러너는 시험 자식에게 GROK_HOME 을 물려주지 않으므로
  //  (test-runner-env.mjs, #5029) 새는 시험은 ~/.grok 에 쓴다 — 종전처럼 env 자리 하나만 보면 그 경우를 놓친다(CCD 와 같은 꼴).
  const grokHome = String(env.GROK_HOME || "").trim();
  if (grokHome) t.push({ path: join(grokHome, "config.toml"), blocks: true });
  // cursor(#4927) — cli-config.json 만 CURSOR_CONFIG_DIR > $XDG_CONFIG_HOME/cursor 로 옮겨 간다(번들 실측 — 플랫폼 무관).
  const ccfg = String(env.CURSOR_CONFIG_DIR || "").trim();
  if (ccfg) t.push({ path: join(ccfg, "cli-config.json"), keys: ["permissions"] });
  if (String(env.XDG_CONFIG_HOME || "").trim()) t.push({ path: join(xdg, "cursor", "cli-config.json"), keys: ["permissions"] });
  // 같은 파일을 두 번 보지 않는다(CCD 가 ~/.claude 인 흔한 배치).
  const seen = new Set();
  return t.filter(({ path }) => !seen.has(path) && seen.add(path));
}

// JSON 내용의 정규형 — 객체 키를 정렬해 서식·키 순서와 무관하게 같은 내용이면 같은 문자열이 된다.
const canonical = (v) => Array.isArray(v) ? v.map(canonical)
  : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v;

// 표식 블록 — `>>> lively-managed` 가 든 줄부터 다음 `<<< lively-managed` 가 든 줄까지(두 줄 포함). 설치기 · 제거기가 쓰는 표식이다
//  (kit/setup/user-install.mjs CDX_BEGIN · AG_BEGIN, kit/adapters/grok/uninstall.mjs GRK_BEGIN — 옛 이름 변형도 이 두 낱말을 품는다).
//  줄 첫머리의 `#`(TOML) · `<!--`(마크다운) 바로 뒤에 오는 모양만 표식이다 — 설명글 속 낱말이 블록을 열면 닫히지 않은 블록으로
//  읽혀 전체 비교로 폴백하고, 그날의 사고(다른 세션의 신뢰 항목 삭제)가 그대로 난다(격리 리뷰 실측).
const BLOCK_BEGIN = /^[ \t]*(?:#|<!--)[ \t]*>>> lively-managed\b/;
const BLOCK_END = /^[ \t]*(?:#|<!--)[ \t]*<<< lively-managed\b/;

// 글을 바깥 글 조각과 블록 조각으로 나눈다. 블록은 끝 줄의 줄바꿈을 뗀 본문(block)과 그 줄바꿈(eol)으로 든다 —
//  끝 줄바꿈 유무는 블록 내용이 아니다(파일 끝의 블록 뒤에 다른 세션이 한 줄을 붙이면 END 줄에 줄바꿈이 생긴다).
//  닫히지 않은 블록이 있으면 null — 형태가 깨졌으니 부르는 쪽이 전체 비교로 폴백한다(JSON 파싱 실패와 같은 규칙).
//  ⚠ 그 폴백은 종전 동작이다 — 스냅샷 때부터 깨져 있거나 시험이 깨뜨리면 그 파일은 통째로 비교 · 원복되어 그 사이 다른 세션이 적은 것도 되돌아간다.
function splitManagedBlocks(text) {
  const segs = [];
  let open = null;
  for (const line of text.split(/(?<=\n)/)) {
    if (open !== null) {
      open += line;
      if (BLOCK_END.test(line)) {
        const eol = /\r?\n$/.exec(open)?.[0] ?? "";
        segs.push({ block: open.slice(0, open.length - eol.length), eol });
        open = null;
      }
    } else if (BLOCK_BEGIN.test(line)) {
      open = line;
    } else if (segs.length && segs[segs.length - 1].text !== undefined) {
      segs[segs.length - 1].text += line;
    } else {
      segs.push({ text: line });
    }
  }
  return open === null ? segs : null;
}

// 지금 글의 블록만 `want`(스냅샷의 블록 본문들)로 바꾼 글. 바깥 글은 그대로 둔다.
//  블록 수가 같으면 제자리에서 하나씩 바꾼다(순서 · 사이 글 보존). 다르면 지금 블록을 다 빼고 첫 블록 자리에,
//  블록이 없었으면 파일 끝에 넣는다(설치기도 끝에 붙인다). 지금 글이 깨져 있으면 null.
function withManagedBlocks(text, want) {
  const segs = splitManagedBlocks(text);
  if (!segs) return null;
  const have = segs.filter((s) => s.block !== undefined).length;
  if (have === want.length) {
    let i = 0;
    return segs.map((s) => (s.block === undefined ? s.text : want[i++] + s.eol)).join("");
  }
  const nl = text.includes("\r\n") ? "\r\n" : "\n";        // 그 파일의 줄바꿈으로 잇는다(섞지 않는다)
  let out = "", placed = false;
  for (const s of segs) {
    if (s.block === undefined) { out += s.text; continue; }
    if (!placed) { out += want.map((b) => b + nl).join(""); placed = true; }
  }
  if (!placed && want.length) out += (out && !out.endsWith("\n") ? nl : "") + want.map((b) => b + nl).join("");
  return out;
}

// 스냅샷의 블록 바깥 줄(빈 줄 · 줄 끝 공백 무시)이 지금 바깥에 다 남아 있지 않으면 참. 바깥이 늘기만 했으면(세션이 적은 신뢰 항목 ·
//  업데이트 검사 줄) 거짓이다. 설치기는 바깥을 안 건드리므로, 블록이 바뀐 판에 바깥 줄까지 사라졌으면 시험이 파일을 통째로
//  덮어썼을 수 있다 — 누가 지웠는지 가드는 모른다. 그때는 블록만 되돌리고 «원복함» 이라 하지 않는다(격리 리뷰).
function outsideShrank(beforeText, nowText) {
  const lines = (t) => (splitManagedBlocks(t) ?? []).filter((s) => s.text !== undefined)
    .flatMap((s) => s.text.split(/\r?\n/)).map((l) => l.trimEnd()).filter(Boolean);
  const left = new Map();
  for (const l of lines(nowText)) left.set(l, (left.get(l) || 0) + 1);
  for (const l of lines(beforeText)) {
    const n = left.get(l) || 0;
    if (!n) return true;
    left.set(l, n - 1);
  }
  return false;
}

// 감시 대상의 상태. keys 가 있으면 그 키들만 뽑아 정규화한 문자열로 본다. blocks 면 표식 블록 본문 목록으로 본다(원복용 바이트도 든다).
//  json 이면 문서 전체의 정규형으로 본다(원복용 바이트도 든다).
//  없으면 exists:false 로 **없다는 사실도 기록**한다(테스트가 없던 파일을 새로 만드는 것도 오염이다).
function readState({ path: p, keys, json, blocks }) {
  try {
    if (!existsSync(p)) return { exists: false };
    const size = statSync(p).size;
    if (size > MAX_RESTORE_BYTES) return { exists: true, size, big: true };
    const data = readFileSync(p);
    if (blocks) {
      const segs = splitManagedBlocks(data.toString("utf8"));
      if (!segs) return { exists: true, size, data };
      const list = segs.filter((s) => s.block !== undefined).map((s) => s.block);
      return { exists: true, size, data, blocks: list, view: JSON.stringify(list) };
    }
    if (json) {
      // 파싱 실패(잘린 파일 등)면 바이트 비교로 안전 폴백 — 부분 감시와 같은 규칙.
      try { return { exists: true, size, data, view: JSON.stringify(canonical(JSON.parse(data.toString("utf8")))) }; }
      catch { return { exists: true, size, data }; }
    }
    if (!keys) return { exists: true, size, data };
    // 부분 감시 — 파싱 실패(잘린 파일 등)면 전체 비교로 안전 폴백.
    try {
      const o = JSON.parse(data.toString("utf8"));
      const picked = {};
      for (const k of keys) if (Object.prototype.hasOwnProperty.call(o, k)) picked[k] = o[k];
      return { exists: true, size, keys, picked, view: JSON.stringify(picked) };
    } catch { return { exists: true, size, data }; }
  } catch (e) {
    // 읽기 실패(권한 등)는 감시 포기 — 가드가 테스트를 깨뜨리면 안 된다.
    return { unreadable: String(e?.message || e) };
  }
}

export function snapshotRealHome(env = process.env, home = homedir()) {
  const snap = new Map();
  for (const t of watchedTargets(env, home)) snap.set(t.path, { target: t, state: readState(t) });
  return snap;
}

const same = (a, b) => {
  if (a.unreadable || b.unreadable) return true;          // 감시 포기한 항목은 판정하지 않는다
  // 블록 감시 — 없던 파일이 블록 없이 생긴 것은 변경이 아니다(세션이 신뢰 항목만 적어 config.toml 을 처음 만든 경우).
  if (!a.exists && b.exists && b.blocks?.length === 0) return true;
  if (a.exists !== b.exists) return false;
  if (!a.exists) return true;
  if (a.big || b.big) return a.size === b.size;           // 큰 파일은 크기로만(원복 불가 — 아래서 표시)
  if (a.view !== undefined || b.view !== undefined) return a.view === b.view;
  if (!a.data || !b.data) return false;                   // 한쪽만 부분뷰 → 형태가 바뀐 것
  return Buffer.compare(a.data, b.data) === 0;
};

/**
 * 스냅샷 이후 바뀐 감시 대상을 찾아 **되돌린다**.
 * 부분 감시(keys)면 **그 키만** 되돌리고 나머지는 현재 파일 것을 그대로 둔다 — 하네스가 그 사이
 * 정상 갱신한 내용을 가드가 지우지 않게.
 * @returns {Array<{path:string, change:string, restored:boolean, why?:string, keys?:string[]}>}
 */
export function verifyRealHome(snap, { restore = true } = {}) {
  const changes = [];
  for (const [p, { target, state: before }] of snap) {
    const after = readState(target);
    if (same(before, after)) continue;

    const change = !before.exists ? "생성됨" : !after.exists ? "삭제됨" : "수정됨";
    const rec = { path: p, change, restored: false };
    if (target.keys) rec.keys = target.keys;
    if (target.blocks) rec.blocks = true;

    if (!restore) { changes.push(rec); continue; }
    if (before.big || after.big) {
      rec.why = `${MAX_RESTORE_BYTES} 바이트 초과 — 내용을 들고 있지 않아 원복 불가`;
      changes.push(rec);
      continue;
    }
    if (!before.exists) {
      // 테스트가 새로 만든 파일 — 지우는 게 원상복구지만, 가드가 사람 파일을 지우지는 않는다
      //  (그 사이 사람이 만들었을 수도 있다). 알리기만 한다.
      rec.why = "스냅샷 시점엔 없던 파일 — 가드는 삭제하지 않는다(직접 확인 필요)";
      changes.push(rec);
      continue;
    }
    try {
      mkdirSync(dirname(p), { recursive: true });
      if (before.picked && after.exists && !after.data) {
        // 부분 원복 — 현재 파일을 읽어 감시 키만 스냅샷 값으로 되돌린다.
        const cur = JSON.parse(readFileSync(p, "utf8"));
        for (const k of target.keys) {
          if (Object.prototype.hasOwnProperty.call(before.picked, k)) cur[k] = before.picked[k];
          else delete cur[k];                              // 스냅샷 때 없던 키는 지운다(테스트가 만든 것)
        }
        writeFileSync(p, JSON.stringify(cur, null, 2) + "\n");
      } else if (before.blocks && after.blocks) {
        // 블록 부분 원복 — 지금 파일의 블록만 스냅샷 블록으로 바꾼다. 바깥(그 사이 세션이 적은 신뢰 항목 등)은 그대로.
        //  바깥 줄까지 사라졌거나(통째로 덮어씀 — outsideShrank) 읽은 뒤 누가 블록을 깨뜨렸으면(null) 스냅샷 바이트 전체로 되돌리고 알린다.
        const now = readFileSync(p, "utf8");
        const next = outsideShrank(before.data.toString("utf8"), now) ? null : withManagedBlocks(now, before.blocks);
        if (next === null) rec.why = "블록 바깥 줄이 사라졌거나 블록이 깨져 파일 전체를 스냅샷으로 되돌렸다 — 그 사이 다른 세션이 적은 것도 함께 되돌아갔을 수 있다";
        writeFileSync(p, next ?? before.data);
      } else if (before.data) {
        writeFileSync(p, before.data);
      } else {
        rec.why = "스냅샷에 원복할 내용이 없다";
        changes.push(rec);
        continue;
      }
      rec.restored = true;
    } catch (e) {
      rec.why = `원복 실패: ${String(e?.message || e)}`;
    }
    changes.push(rec);
  }
  return changes;
}

// 사람이 읽을 보고문 — 러너가 실패 보고에 그대로 싣는다.
export function formatChanges(changes) {
  const lines = [
    "",
    "✗ 테스트가 **실행한 사람의 실제 설정**을 건드렸습니다 (테스트 격리 실패).",
    "  테스트는 mkdtemp 샌드박스 안에서만 써야 합니다. 자식 프로세스를 띄울 때",
    "  kit/testlib/os-sandbox.mjs 의 sandboxEnv({home,tmp}) 로 HOME·USERPROFILE·TMPDIR 를 함께 돌리고,",
    "  CLAUDE_CONFIG_DIR 도 샌드박스 안 값으로 **명시**하세요(상속시키면 실 프로필이 이깁니다 — #1786).",
    "",
  ];
  for (const c of changes) {
    const scope = c.keys ? ` [${c.keys.join("·")}]` : c.blocks ? " [lively-managed 블록]" : "";
    lines.push(`  · ${c.path}${scope} — ${c.change}${c.restored ? " → 원복함" : ""}`);
    if (c.why) lines.push(`      ⚠ ${c.why}`);
  }
  lines.push("");
  return lines.join("\n");
}
