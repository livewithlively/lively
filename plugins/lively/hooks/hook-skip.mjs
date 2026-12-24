// 할 일이 없는 조직 훅을 띄우지 않는 판정(#6793) — run-custom 이 훅을 띄우기 직전에 묻는다.
//
//  왜: 훅 하나를 띄우는 데 0.13~0.3초가 든다(2026-12-24 격리 실행 실측). 도구 호출마다 도는 훅은 거의 늘 «할 일 없음» 으로 끝나는데
//   (일 0.02~0.04초), 띄우는 값 때문에 도구 호출 한 번에 1.1초가 붙었다. 그 «할 일 없음» 은 러너가 파일 몇 개와 글자만 보고 알 수 있다.
//
//  세 가지를 본다. 어느 쪽이든 **조금이라도 모르겠으면 띄운다** — 잘못 띄우면 느릴 뿐이고, 잘못 건너뛰면 할 일이 빠진다.
//
//  ① 머리말 조건 — 훅 본문의 주석 한 줄:   // lively-hook-when: prompt TRIGGER
//     «입력의 prompt 가 이 본문의 상수 TRIGGER 에 맞을 때만 필요하다». 정규식을 따로 적지 않고 **본문이 쓰는 그 상수**를 가리키게 해서
//     둘이 어긋날 수 없다. 상수는 한 줄짜리 `const TRIGGER = /…/i;` 여야 한다. 자리는 prompt · tool_input · last_assistant_message · cwd.
//     본문은 content_hash 로 지켜지므로 조건도 훅과 같은 만큼 믿는다 — 막는 훅(PreToolUse)에도 쓴다.
//
//  ② 쉬는 표 — 훅이 끝나며 LIVELY_HOOK_IDLE_FILE 에 적는 JSON:
//     { at, until, events: ["PostToolUse", …], paths: [[절대경로, mtimeMs, size] · 없는 파일은 [경로, null, null], …] }
//     «이 이벤트들에서 · until 까지 · 이 파일들이 이대로인 동안은 할 일이 없다». 열쇠가 훅 본문(content_hash)이라 같은 소스를 여러
//     이벤트로 건 훅(project-push 네 판 등)은 표 하나를 함께 쓴다 — 그래서 적용할 이벤트를 표가 밝힌다.
//     ⚠ 막는 훅에는 쓰지 않는다: 표는 아무 프로그램이나 쓸 수 있는 임시 파일이라, 그것으로 막기를 끌 수 있으면 안 된다.
//
//  ③ 환경값 — 훅 본문의 주석 한 줄:   // lively-hook-idle-env: LVLY_STORAGE_LOCALITY=colocated
//     «이 환경값이면 이 훅은 늘 할 일이 없다»(#6822). ②는 훅이 한 번 돌아야 생기고 대화마다 · 한 시간마다 다시 만든다 — 저장소가 같은
//     중앙 세션은 그 한 번 때문에 첫 지시가 4초 넘게 늦었다(2026-12-24 실측). 세션이 뜰 때 정해져 바뀌지 않는 값에만 쓴다.
//     값은 앞뒤 공백을 떼고 대소문자를 가리지 않는다. 막는 훅에는 쓰지 않는다 — 환경값으로 막기를 끌 수 있으면 안 된다.
import { lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";

export const IDLE_MAX_MS = 60 * 60_000;    // 이보다 먼 기한은 믿지 않는다(잘못 적힌 표가 훅을 오래 재우지 않게)
export const IDLE_MAX_PATHS = 400;
const IDLE_KEEP_MS = 24 * 60 * 60_000;
const IDLE_DIR = () => join(tmpdir(), "lively-hooks");   // 시드 훅들과 같은 per-user tmp
const OFF = () => String(process.env.LIVELY_HOOK_PRECHECK || "").trim() === "0";   // 이 머신만 되돌리기 — 늘 띄운다

const WHEN = /^[ \t]*(?:\/\/|\*)[^\n]*?\blively-hook-when\s*:\s*(prompt|tool_input|last_assistant_message|cwd)[ \t]+([A-Za-z_]\w*)[ \t]*(?:[—–-][^\n]*)?$/m;

/** 본문이 밝힌 조건 → { field, re }. 표시가 없거나 그 상수를 못 읽으면 null(= 조건 없음 = 띄운다). */
export function whenOf(source) {
  const src = String(source || "");
  const m = WHEN.exec(src);
  if (!m) return null;
  const lit = new RegExp(`^(?:export )?const ${m[2]} = (/(?:[^/\\\\\\[\\n]|\\\\.|\\[(?:[^\\]\\\\\\n]|\\\\.)*\\])+/)([a-z]*);`, "m").exec(src);
  if (!lit) return null;
  try { return { field: m[1], re: new RegExp(lit[1].slice(1, -1), lit[2].replace(/[gy]/g, "")) }; } catch { return null; }
}

function unwanted(source, input) {
  const w = whenOf(source);
  if (!w) return false;
  const v = input ? input[w.field] : undefined;
  if (v === undefined || v === null) return false;   // 그 자리를 안 주는 하네스 — 모르면 띄운다
  //  객체(tool_input)는 JSON 글로 본다. 글은 앞뒤 공백을 뗀 꼴도 본다(훅이 trim 한 뒤 `^` 로 맞춰 볼 수 있다).
  const texts = typeof v === "string" ? [v, v.trim()] : [JSON.stringify(v)];
  return !texts.some((t) => w.re.test(t));
}

//  주석 줄의 첫 말이어야 한다 — 쓰는 법을 옮겨 적은 주석(`// 예: // lively-hook-idle-env: …`)이 그 훅을 재우지 않게. 까닭은 띄어쓰기 + 줄표 뒤에.
const IDLE_ENV = /^[ \t]*(?:\/\/|\*)[ \t]*lively-hook-idle-env[ \t]*:[ \t]*([A-Z][A-Z0-9_]*)=([\w.-]+)(?:[ \t]+[—–-][^\n]*)?[ \t]*$/m;
function idleByEnv(source, env) {
  const m = IDLE_ENV.exec(String(source || ""));
  return !!m && String(env[m[1]] || "").trim().toLowerCase() === m[2].toLowerCase();
}

//  공용 임시 폴더에 남이 먼저 만들어 둔 자리면 쓰지 않는다 — 나눠 쓰는 답(turn-*)은 받을 폴더까지 정한다. 아직 없으면 우리가 만든다.
function dirIsMine() {
  try {
    const st = lstatSync(IDLE_DIR(), { throwIfNoEntry: false });
    return !st || (st.isDirectory() && (typeof process.getuid !== "function" || st.uid === process.getuid()));
  } catch { return false; }
}

/** 쉬는 표의 자리. 대화를 가를 수 없으면 null — 표를 쓰지 않는다. scope 는 훅이 보는 세상이 달라지는 값들(게이트웨이 · 워크스페이스 · 세션 · 모드). */
export function idleFileOf({ contentHash, event, input, scope = [] }) {
  if (OFF() || event === "PreToolUse" || !contentHash) return null;
  const sid = String((input && (input.session_id || input.sessionId)) || "").trim();
  if (!sid || !dirIsMine()) return null;
  const parts = [contentHash, sid, String((input && input.agent_id) || ""), ...scope.map((x) => String(x || ""))];
  return join(IDLE_DIR(), `idle-${createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32)}.json`);
}
export function prepareIdleDir() { try { mkdirSync(IDLE_DIR(), { recursive: true, mode: 0o700 }); } catch { /* 못 만들면 표가 안 남을 뿐이다 */ } }

function idleNow(file, event, now) {
  if (!file) return false;
  try {
    const own = lstatSync(file);   // 공용 임시폴더에 남이 심은 표 · 링크는 보지 않는다
    if (!own.isFile() || (typeof process.getuid === "function" && own.uid !== process.getuid())) return false;
    const t = JSON.parse(readFileSync(file, "utf8"));
    if (!t || !Array.isArray(t.events) || !t.events.includes(event)) return false;
    if (!(typeof t.at === "number" && typeof t.until === "number" && t.at <= now && now < t.until && t.until - t.at <= IDLE_MAX_MS)) return false;
    if (!Array.isArray(t.paths) || t.paths.length > IDLE_MAX_PATHS) return false;
    return t.paths.every((p) => {
      if (!Array.isArray(p) || typeof p[0] !== "string" || !p[0]) return false;
      const st = statSync(p[0], { throwIfNoEntry: false });   // 훅이 잰 것과 같은 자(링크를 따라간다)
      return p[1] === null ? !st : !!st && st.mtimeMs === p[1] && st.size === p[2];
    });
  } catch { return false; }
}

/** 지금 이 훅을 띄우지 않아도 되나. */
export function nothingToDo({ source, event, input, idleFile = null, now = Date.now(), env = process.env }) {
  if (OFF()) return false;
  try { return unwanted(source, input) || (event !== "PreToolUse" && (idleByEnv(source, env) || idleNow(idleFile, event, now))); } catch { return false; }
}

/** 하루 지난 표를 걷는다 — 세션 시작 때 한 번. */
export function sweepIdle(now = Date.now()) {
  try {
    for (const name of readdirSync(IDLE_DIR())) {
      if (!/^(?:idle|turn)-[0-9a-f]{32}\.json/.test(name)) continue;
      const p = join(IDLE_DIR(), name);
      try { if (now - lstatSync(p).mtimeMs > IDLE_KEEP_MS) rmSync(p, { force: true }); } catch { /* 다른 세션이 먼저 걷음 */ }
    }
  } catch { /* 폴더가 없다 */ }
}
