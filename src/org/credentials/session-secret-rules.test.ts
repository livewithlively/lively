// 비밀값(#6811)의 규칙 — 무엇을 저장할 수 있고 무엇을 세션에 저절로 넣나. DB 없이 돈다.
//  사양(«입력 × 기대»):
//   이름  영문 · 숫자 · _ · 1~64자 · 첫 글자는 숫자가 아님          → 저장
//        그 밖(빈 글 · 숫자로 시작 · 한글 · 빈칸 · = · - · 65자 · 글이 아님) → 거절
//        세션이나 셸이 스스로 정하는 이름(대소문자 무관)              → 거절. 세션이 싣는다고 선언한 이름은 하나도 빠짐없이
//   값   비었거나 공백뿐 · NUL 이 있음 · 상한을 넘음                → 거절. 까닭에 값이 없다
//        상한과 같음 · 줄바꿈 · 따옴표 · 한글                     → 저장
//   종류  없음 · env → env · file → file · 그 밖 → 모름
//   AI 도구가 로그인 대신 쓰는 이름                             → 저장은 되고, 저절로 넣지는 않는다
//   저장한 뒤에 막은 이름                                     → 이름의 모양으로는 알아보고, 저절로 넣지는 않는다
import test from "node:test";
import assert from "node:assert/strict";
import { SESSION_SECRET_MAX, isSessionSecretName, sessionSecretAuto, sessionSecretNameProblem, sessionSecretType, sessionSecretValueProblem } from "./session-secret-rules.js";
import { declaredEnvNames } from "../../terminal/session-env-contract.js";

test("이름 — 환경변수로 쓸 수 있는 글자만, 64자까지", () => {
  for (const ok of ["NPM_TOKEN", "a", "_x", "Db2_Url", "A".repeat(64)]) assert.equal(sessionSecretNameProblem(ok), null, ok);
  for (const bad of ["", " ", "1A", "토큰", "A B", "A=B", "A-B", "A.B", "A\n", "A".repeat(65), undefined, null, 3, ["A"]]) {
    assert.match(sessionSecretNameProblem(bad) ?? "", /64자까지/, JSON.stringify(bad));
  }
});

test("이름 — 세션이나 셸이 정하는 것은 대소문자를 바꿔도 거절한다", () => {
  for (const bad of ["PATH", "path", "Home", "SHELL", "LANG", "LC_ALL", "LD_PRELOAD", "ld_library_path", "DYLD_INSERT_LIBRARIES", "NODE_OPTIONS", "BASH_ENV", "BASHOPTS", "ENV", "IFS", "_",
    "OPTIND", "UID", "EUID", "PPID", "GROUPS", "RANDOM", "SRANDOM", "SECONDS", "LINENO", "HISTCMD", "DIRSTACK", "FUNCNAME", "PIPESTATUS", "EPOCHSECONDS", "EPOCHREALTIME", "SHELLOPTS",
    "LIVELY_TOKEN", "LIVELY_ANYTHING", "LVLY_TENANT_SLUG", "CLAUDE_CONFIG_DIR", "CLAUDE_SECURESTORAGE_CONFIG_DIR", "CODEX_HOME", "TMUX", "TMUX_PANE", "PYTHONPATH"]) {
    assert.match(sessionSecretNameProblem(bad) ?? "", /세션이 쓰는 이름/, bad);
  }
  //  비슷하지만 남의 것이 아닌 이름은 막지 않는다.
  for (const ok of ["GITHUB_PATH", "MY_HOME", "LANGSMITH_KEY", "LDAP_PASSWORD", "NODE_AUTH_TOKEN", "LIVELYHOOD", "UID_MAP", "MY_BASH"]) assert.equal(sessionSecretNameProblem(ok), null, ok);
});

test("이름 — 세션이 싣는다고 선언한 이름은 저장할 수 없거나, 저절로 넣지 않는다", () => {
  //  빌드 도구의 캐시 자리와 색 설정은 사람이 바꿔도 세션이 깨지지 않는다.
  const harmless = /^(npm_config_|YARN_|PIP_|UV_|GO|COMPOSER_|NUGET_|MAVEN_|GRADLE_|CARGO_|COLORFGBG$|FORCE_COLOR$)/;
  const open = declaredEnvNames().filter((n) => !harmless.test(n) && !sessionSecretNameProblem(n) && sessionSecretAuto(n));
  assert.deepEqual(open, []);
  assert.ok(declaredEnvNames().length > 30, "선언된 이름을 실제로 읽었다");
});

test("값 — 비었거나, NUL 이 있거나, 상한을 넘으면 거절한다. 까닭에 값을 싣지 않는다", () => {
  for (const [type, max] of [["env", 8192], ["file", 65536]] as const) {
    assert.equal(SESSION_SECRET_MAX[type], max);
    assert.equal(sessionSecretValueProblem(type, "x".repeat(max)), null);
    assert.match(sessionSecretValueProblem(type, "x".repeat(max + 1)) ?? "", /너무 깁니다/);
    for (const v of ["a\nb", "'\"`$(id)", "한글 값"]) assert.equal(sessionSecretValueProblem(type, v), null, v);
    for (const v of ["", " \n\t", undefined, null, 7]) assert.match(sessionSecretValueProblem(type, v) ?? "", /비어/, JSON.stringify(v));
    const bad = sessionSecretValueProblem(type, "SECRET\0VALUE") ?? "";
    assert.ok(bad.includes("NUL") && !bad.includes("SECRET"), bad);
  }
});

test("종류 — 비었으면 환경변수, 모르는 것은 null", () => {
  assert.deepEqual([undefined, null, "", "env", "file", "FILE", "dir", 1].map(sessionSecretType), ["env", "env", "env", "env", "file", null, null, null]);
});

test("AI 도구의 로그인을 바꾸는 이름은 저장은 되고 저절로 넣지 않는다", () => {
  for (const n of ["ANTHROPIC_API_KEY", "anthropic_api_key", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "OPENAI_API_KEY", "OPENAI_BASE_URL", "CODEX_API_KEY"]) {
    assert.deepEqual([sessionSecretNameProblem(n), sessionSecretAuto(n)], [null, false], n);
  }
  for (const n of ["NPM_TOKEN", "GEMINI_API_KEY", "OPENAI_ORG"]) assert.equal(sessionSecretAuto(n), true, n);
});

test("저장한 뒤에 막은 이름은 알아보되 저절로 넣지 않는다", () => {
  for (const n of ["PATH", "uid", "LD_PRELOAD"]) assert.deepEqual([isSessionSecretName(n), sessionSecretAuto(n)], [true, false], n);
  for (const n of ["", "a\tb", "x".repeat(65), 3, undefined]) assert.equal(isSessionSecretName(n), false, JSON.stringify(n));
});
