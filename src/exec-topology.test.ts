// 실행 토폴로지 — 사양 기반 시험 (사양 출처: #2599 T2 사양서 §1~§5·§7 / 프로젝트 #2599 본문 + 태스크 #2603 + T0 조사 `exec-topology-branch-map-2601`)
//
//  ── 이 파일이 지키는 불변식 ────────────────────────────────────────────────
//  ① **한 벌의 앎**: 프로세스가 «자기 세션이 어디서 도는지»를 여섯 축(세션호스트·tmux 자리·격리·attach·저장·노드
//     인증값)으로 한 번에 답한다. 축마다 판정 규칙이 있고, 그 규칙은 서로 독립이다(§2).
//  ② **표면 다섯이 표를 채운다**: 셀프호스트 primary / registry secondary / 리눅스 격리 / 매니지드 / 멤버 노드 —
//     이 다섯의 축별 값이 §1 표와 한 칸도 어긋나면 안 된다.
//  ③ **엣지가 곧 사양이다**: 노드 토큰 «공백 하나»는 있음 · 워크스페이스 모드는 대소문자·공백 무시 ·
//     중계 설정이 «공백뿐»이면 없음 · 격리 킬스위치는 «정확히 off» 만 끔(secure-by-default) ·
//     워커 풀 값 표의 모든 칸.
//  ④ **컨텍스트를 잃으면 조용히 폴백하지 않고 오류로 드러난다**: 중계 명령에 `{slug}` 가 있는데 워크스페이스가
//     없으면 던진다(§3 마지막 줄). 로컬 tmux 로 접으면 남의 세션이 목록에 보인다.
//  ⑤ **확정되면 프로세스 수명 동안 안 변한다**(§4). 같은 질문에 두 답이 나오는 창을 없애는 것이 존재 이유다.
//  ⑥ **노드 등록 모순의 «선결 조건»만 소유한다**(§5, 2026-09-03 개정). 증거 규칙도 사유 문구도 #2592 가 이미
//     한 벌로 갖고 있어, 토폴로지가 두 번째를 만들면 그것이 곧 «두 벌»이다. 여기서 답하는 것은
//     «이 배포에서 그 모순이 애초에 성립할 수 있나» 하나다.
//  ⑦ **무회귀**(§7): 설정 없는 배포는 종전과 100% 같고, 매니지드 argv·registry 소켓 이름·킬스위치 의미·
//     wrapper 기본 경로 문자열이 바이트 단위로 같다.
//
//  ⚠ §6(구조 불변식 — 설정값 직독 파일이 하나뿐 · import 0개)은 **다른 시험 파일이 담당**한다. 여기서 다루지 않는다.
//
//  ── 시험 방식 ──────────────────────────────────────────────────────────────
//  기본은 `computeExecTopology(env)` 에 env 를 직접 준다(프로세스 env 오염 없음 · 순수 함수 계약도 함께 검증).
//  process.env 를 흔드는 것은 env 인자가 없는 표면(`tmuxArgvFor`·`onNode`·`execTopology`)과 §4 수명 시험뿐이며,
//  `withEnv` 가 토폴로지 관련 키 **전부**를 깨끗이 비운 뒤 반드시 원복한다. 확정 상태도 매번 되돌린다.
import assert from "node:assert/strict";
import test from "node:test";
import {
  computeExecTopology,
  execTopology,
  freezeExecTopology,
  selfNodePossible,
  onNode,
  parseWorkerK,
  tmuxArgvFor,
  unfreezeExecTopology,
  parseTmuxRoute,
  parseSessionHarnesses,
  parseMuxPin,
  parseAgentJobs,
  parseAgentJobsPort,
  MUX_PIN_DEFAULT,
  nodeMuxGenerationsApply,
  type ExecTopology,
} from "./exec-topology.js";

// ── 도구 ────────────────────────────────────────────────────────────────────

/** 토폴로지가 보는 설정값 전부. withEnv 는 여기 있는 키를 «주지 않으면 미설정» 으로 만든다(주변 환경 차단). */
const TOPO_KEYS = [
  "LIVELY_NODE_TOKEN",
  "LIVELY_TMUX_EXEC",
  "LIVELY_TENANCY_MODE",
  "LIVELY_SESSION_ENSURE",
  "LIVELY_SESSION_EXEC",
  "LIVELY_MEMBER_EXEC",
  "LIVELY_SESSION_SPAWN",
  "LIVELY_MEMBER_ISOLATION",
  "LIVELY_BOX_SPAWN",
  "LIVELY_BOX_CGSPAWN",
  "LIVELY_ATTACH_WORKER_K",
  "LIVELY_TMUX_ROUTE", "LVLY_TMUX_SOCK_TEMPLATE",   // #2600 T3-a — 허브 env(URL·비밀)는 토폴로지가 더는 안 읽는다
  "LIVELY_SESSION_HARNESSES",   // #4067 — 세션 이미지의 하네스 목록
  "LIVELY_AGENT_JOBS", "LIVELY_AGENT_JOBS_PORT",   // #5082 — 브로커 없는 박스의 에이전트 작업 실행면 · 판이 부를 루프백 포트
] as const;

/** 시험용 env 한 벌 — 적지 않은 키는 «미설정»이다. */
const E = (over: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => ({ ...over });

/** process.env 를 이 한 벌로 갈아끼우고 **반드시 원복**한다(같은 파일 안 다음 시험 오염 방지). */
const withEnv = (over: Record<string, string | undefined>, fn: () => void): void => {
  const keep: Record<string, string | undefined> = {};
  for (const k of TOPO_KEYS) {
    keep[k] = process.env[k];
    const v = over[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    fn();
  } finally {
    unfreezeExecTopology();
    for (const k of TOPO_KEYS) {
      const prev = keep[k];
      if (prev === undefined) delete process.env[k];
      else process.env[k] = prev;
    }
  }
};

/** §1 표의 네 칸만 뽑는다(hooks·토큰·K 는 별도 시험). attachTransport 는 #2599 T3 에서 제거됐다 — §2-4 참조. */
const axes = (t: ExecTopology) => ({
  sessionHost: t.sessionHost,
  tmux: t.tmux,
  isolation: t.isolation,
  storage: t.storage,
});

/** tmux 자리가 «어느 소켓인가» 를 유니온 좁히기로 읽는다. null = 기본 소켓, 문자열 = 이름 템플릿(전용 소켓). */
const socketOf = (t: ExecTopology): string | null => {
  assert.equal(t.tmux.kind, "socket", "tmux 자리가 소켓이어야 한다");
  return t.tmux.kind === "socket" ? t.tmux.socket : "<소켓이 아님>";
};

const MANAGED = {
  LIVELY_TMUX_EXEC: "docker exec lvly-tmux-{slug} tmux",
  LIVELY_SESSION_ENSURE: "/opt/lively/libexec/session-ensure",
  LIVELY_SESSION_EXEC: "node /opt/lively/libexec/session-exec-relay.cjs {slug}",
  LIVELY_MEMBER_EXEC: "node /opt/lively/libexec/member-exec-relay.cjs {slug}",
};

// ════════════════════════════════════════════════════════════════════════════
// §1. 표면 다섯 — 각 축이 어떤 값이어야 하나 (표 한 줄 = 시험 하나)
// ════════════════════════════════════════════════════════════════════════════

test("§1-1 셀프호스트 primary(아무 설정 없음) — 같은 호스트·기본 소켓·OS 계정·이 프로세스 안·저장 있다", () => {
  assert.deepEqual(axes(computeExecTopology(E())), {
    sessionHost: "local",
    tmux: { kind: "socket", socket: null },
    isolation: "os-user",
    storage: "colocated",
  });
});

test("§1-2 셀프호스트 registry secondary(워크스페이스 모드=registry) — 워크스페이스 전용 소켓만 달라진다", () => {
  const t = computeExecTopology(E({ LIVELY_TENANCY_MODE: "registry" }));
  assert.equal(t.sessionHost, "local");
  assert.notEqual(socketOf(t), null, "registry 는 기본 소켓이 아니라 워크스페이스 전용 소켓이다");
  assert.equal(t.isolation, "os-user");
  assert.equal(t.storage, "colocated");
});

test("§1-3 셀프호스트 리눅스 격리(멤버 uid 강하 wrapper 경로) — 축은 primary 와 같고 wrapper 경로만 실린다", () => {
  const t = computeExecTopology(E({ LIVELY_BOX_SPAWN: "/usr/local/libexec/box-spawn" }));
  assert.deepEqual(axes(t), {
    sessionHost: "local",
    tmux: { kind: "socket", socket: null },
    isolation: "os-user",
    storage: "colocated",
  });
  assert.equal(t.hooks.boxSpawn, "/usr/local/libexec/box-spawn");
});

test("§1-4 매니지드(tmux 중계+세션 확보 훅+세션 경계 중계+멤버 파일 중계) — 중계 너머·중계 명령·컨테이너·이 프로세스 안(워커 미설정)·저장 없다", () => {
  const t = computeExecTopology(E(MANAGED));
  assert.equal(t.sessionHost, "relay");
  assert.equal(t.tmux.kind, "exec");
  assert.equal(t.isolation, "container");
  assert.equal(t.storage, "detached");
});

test("§1-5 멤버 노드(노드 토큰) — 노드·기본 소켓·OS 계정·노드 중계·저장 있다", () => {
  const t = computeExecTopology(E({ LIVELY_NODE_TOKEN: "nt-abc123" }));
  assert.deepEqual(axes(t), {
    sessionHost: "node",
    tmux: { kind: "socket", socket: null },
    isolation: "os-user",
    storage: "colocated",
  });
  assert.equal(t.nodeToken, "nt-abc123", "노드 인증값은 그대로 실려야 한다");
});

// ════════════════════════════════════════════════════════════════════════════
// §2-1. 세션 호스트
// ════════════════════════════════════════════════════════════════════════════

test("§2-1 노드 인증값이 있으면 노드 — 다른 어떤 설정보다 우선한다(중계가 설정돼 있어도)", () => {
  const t = computeExecTopology(E({ ...MANAGED, LIVELY_TMUX_EXEC: "ssh box tmux", LIVELY_NODE_TOKEN: "nt-1" }));
  assert.equal(t.sessionHost, "node", "「내가 노드다」가 더 강한 사실이다");
});

test("§2-1 노드가 아니고 tmux 중계가 설정됐으면 중계 너머", () => {
  assert.equal(computeExecTopology(E({ LIVELY_TMUX_EXEC: "ssh box tmux" })).sessionHost, "relay");
});

test("§2-1 노드도 중계도 아니면 같은 호스트", () => {
  assert.equal(computeExecTopology(E()).sessionHost, "local");
  assert.equal(computeExecTopology(E({ LIVELY_TENANCY_MODE: "registry" })).sessionHost, "local");
  assert.equal(computeExecTopology(E({ LIVELY_MEMBER_EXEC: "relay" })).sessionHost, "local");
});

test("★ §2-1 노드 인증값이 «공백 하나» 여도 있음으로 본다 — 여기서 트림하면 극단값에서 동작이 갈린다", () => {
  const t = computeExecTopology(E({ LIVELY_NODE_TOKEN: " " }));
  assert.equal(t.sessionHost, "node");
});

test("§2-1 노드 인증값이 빈 문자열이면 «없음» — 중계/로컬 판정으로 내려간다", () => {
  assert.equal(computeExecTopology(E({ LIVELY_NODE_TOKEN: "" })).sessionHost, "local");
  assert.equal(computeExecTopology(E({ LIVELY_NODE_TOKEN: "", LIVELY_TMUX_EXEC: "ssh box tmux" })).sessionHost, "relay");
});

// ════════════════════════════════════════════════════════════════════════════
// §2-2. tmux 자리
// ════════════════════════════════════════════════════════════════════════════

test("§2-2 tmux 중계가 설정됐으면 중계 자리 — 워크스페이스 모드보다 우선한다", () => {
  const t = computeExecTopology(E({ LIVELY_TMUX_EXEC: "ssh box tmux", LIVELY_TENANCY_MODE: "registry" }));
  assert.equal(t.tmux.kind, "exec");
});

test("§2-2 중계 명령의 앞뒤 공백은 무시한다 — 값이 있으면 중계 자리다", () => {
  const t = computeExecTopology(E({ LIVELY_TMUX_EXEC: "  ssh box tmux  " }));
  assert.equal(t.tmux.kind, "exec");
  assert.equal(t.sessionHost, "relay");
  if (t.tmux.kind === "exec") assert.equal(t.tmux.command.trim(), "ssh box tmux");
});

test("★ §2-2 중계 설정이 «공백뿐» 이면 없음 — 소켓으로 내려가고 세션 호스트도 같은 호스트다", () => {
  for (const blank of [" ", "   ", "\t", "\n", " \t\n "]) {
    const t = computeExecTopology(E({ LIVELY_TMUX_EXEC: blank }));
    assert.equal(t.tmux.kind, "socket", `공백뿐인 중계는 없음이어야 한다: ${JSON.stringify(blank)}`);
    assert.equal(socketOf(t), null, "중계도 registry 도 없으면 기본 소켓");
    assert.equal(t.sessionHost, "local", `공백뿐인 중계로 «중계 너머» 가 되면 안 된다: ${JSON.stringify(blank)}`);
  }
});

test("★ §2-2 중계가 공백뿐이고 워크스페이스 모드가 registry 면 워크스페이스 전용 소켓으로 간다", () => {
  const t = computeExecTopology(E({ LIVELY_TMUX_EXEC: "   ", LIVELY_TENANCY_MODE: "registry" }));
  assert.equal(t.tmux.kind, "socket");
  assert.notEqual(socketOf(t), null);
});

test("★ §2-2 워크스페이스 모드 비교는 대소문자·앞뒤 공백을 무시한다", () => {
  for (const mode of ["registry", "REGISTRY", "Registry", "ReGiStRy", " registry ", "\tregistry\n", "  REGISTRY  "]) {
    const t = computeExecTopology(E({ LIVELY_TENANCY_MODE: mode }));
    assert.notEqual(socketOf(t), null, `registry 로 읽혀야 한다: ${JSON.stringify(mode)}`);
  }
});

test("§2-2 registry 가 아닌 모드 값·미설정은 기본 소켓", () => {
  for (const mode of [undefined, "", "single", "primary", "registryx", "xregistry", "reg istry", "registries"]) {
    const t = computeExecTopology(E({ LIVELY_TENANCY_MODE: mode }));
    assert.equal(socketOf(t), null, `기본 소켓이어야 한다: ${JSON.stringify(mode)}`);
  }
});

test("§2-2 축 독립 — 노드여도 tmux 중계가 설정됐으면 tmux 자리는 중계다", () => {
  const t = computeExecTopology(E({ LIVELY_NODE_TOKEN: "nt-1", LIVELY_TMUX_EXEC: "ssh box tmux" }));
  assert.equal(t.sessionHost, "node");
  assert.equal(t.tmux.kind, "exec");
});

// ════════════════════════════════════════════════════════════════════════════
// §2-3. 격리 방식 — secure-by-default
// ════════════════════════════════════════════════════════════════════════════

test("§2-3 킬스위치가 정확히 off 면 안 가름 — 세션 컨테이너 확보 훅이 있어도 그렇다", () => {
  assert.equal(computeExecTopology(E({ LIVELY_MEMBER_ISOLATION: "off" })).isolation, "none");
  assert.equal(
    computeExecTopology(E({ ...MANAGED, LIVELY_MEMBER_ISOLATION: "off" })).isolation,
    "none",
    "킬스위치가 컨테이너 훅을 이긴다",
  );
});

test("★ §2-3 킬스위치가 off 가 아닌 값·미설정은 전부 «켠 것» — 훅이 없으면 OS 계정", () => {
  for (const v of [undefined, "", " ", "os", "on", "true", "1", "container", "none", "no", "disabled"]) {
    const t = computeExecTopology(E({ LIVELY_MEMBER_ISOLATION: v }));
    assert.notEqual(t.isolation, "none", `secure-by-default: 끄면 안 된다: ${JSON.stringify(v)}`);
    assert.equal(t.isolation, "os-user", `훅이 없으니 OS 계정: ${JSON.stringify(v)}`);
  }
});

test("★ §2-3 킬스위치는 «정확히» off — 대소문자·앞뒤 공백이 다르면 끄지 않는다", () => {
  for (const v of ["OFF", "Off", "oFF", " off", "off ", " off ", "off\n", "\toff"]) {
    assert.equal(
      computeExecTopology(E({ LIVELY_MEMBER_ISOLATION: v })).isolation,
      "os-user",
      `「정확히 off」가 아니면 켠 것이다: ${JSON.stringify(v)}`,
    );
  }
});

test("§2-3 킬스위치가 안 걸렸고 세션 컨테이너 확보 훅이 있으면 컨테이너", () => {
  assert.equal(computeExecTopology(E({ LIVELY_SESSION_ENSURE: "/opt/lively/libexec/session-ensure" })).isolation, "container");
});

test("§2-3 세션 컨테이너 확보 훅이 빈 문자열이면 «없음» — OS 계정", () => {
  assert.equal(computeExecTopology(E({ LIVELY_SESSION_ENSURE: "" })).isolation, "os-user");
});

// ════════════════════════════════════════════════════════════════════════════
// §2-4. attach 워커 풀 설정값 표
//  ⚠ 종전에 여기 있던 `attachTransport`(inproc|worker-fd|node-relay) 는 #2599 T3 에서 **제거**됐다.
//   그 셋을 실제로 고르는 자리(`terminal-pty-upgrade`)에서 node-relay 는 요청의 `?node=` 로 갈리는데,
//   프로세스 한 벌로 얼린 값은 그 분기를 대표하지 못한다(게이트웨이에서는 영영 node-relay 가 아니다).
//   프로세스 축의 노브인 `attachWorkerK` 만 남는다 — 아래가 그 표다.
// ════════════════════════════════════════════════════════════════════════════

test("§2-4 노드여도 워커 풀 K 는 그대로 실린다 — 두 값은 서로 파생되지 않는다", () => {
  const t = computeExecTopology(E({ LIVELY_NODE_TOKEN: "nt-1", LIVELY_ATTACH_WORKER_K: "4" }));
  assert.equal(t.sessionHost, "node");
  assert.equal(t.attachWorkerK, 4, "노드라고 K 를 지우지 않는다(누가 읽을지는 읽는 쪽이 정한다)");
});

test("§2-4 워커 풀이 켜지면 K 가 양수다 — 표면과 무관하다", () => {
  assert.equal(computeExecTopology(E({ LIVELY_ATTACH_WORKER_K: "4" })).attachWorkerK, 4);
  assert.equal(computeExecTopology(E({ ...MANAGED, LIVELY_ATTACH_WORKER_K: "2" })).attachWorkerK, 2);
  assert.equal(computeExecTopology(E({ LIVELY_ATTACH_WORKER_K: "inf" })).attachWorkerK, Infinity);
});

test("§2-4 워커 풀이 꺼져 있으면 K=0(= attach 는 게이트웨이 안)", () => {
  for (const v of [undefined, "", "0", "off", "false", "no", "-1", "abc"]) {
    assert.equal(
      computeExecTopology(E({ LIVELY_ATTACH_WORKER_K: v })).attachWorkerK,
      0,
      `꺼진 값이다: ${JSON.stringify(v)}`,
    );
  }
});

test("§2-4 attachWorkerK 는 파싱 결과를 그대로 실어 나른다", () => {
  assert.equal(computeExecTopology(E({ LIVELY_ATTACH_WORKER_K: " 3 " })).attachWorkerK, 3);
  assert.equal(computeExecTopology(E({ LIVELY_ATTACH_WORKER_K: "2.7" })).attachWorkerK, 2);
  assert.equal(computeExecTopology(E()).attachWorkerK, 0);
});

test("§2-4 워커 풀 표 — 미설정·빈값·0·off·false·no 는 꺼짐(0)", () => {
  for (const raw of [undefined, "", "0", "off", "false", "no"]) {
    assert.equal(parseWorkerK(raw), 0, `꺼짐이어야 한다: ${JSON.stringify(raw)}`);
  }
});

test("§2-4 워커 풀 표 — inf·infinity·∞·all 은 무제한(네 철자가 같은 값이고, 어떤 유한 설정보다 크다)", () => {
  const unlimited = parseWorkerK("inf");
  for (const raw of ["inf", "infinity", "∞", "all"]) {
    assert.equal(parseWorkerK(raw), unlimited, `무제한 철자는 모두 같은 값: ${raw}`);
  }
  assert.ok(unlimited > 0, "무제한은 «켜짐» 이어야 한다");
  assert.ok(unlimited > parseWorkerK("1000000"), "무제한은 어떤 유한 상한보다 커야 한다(워커 1개에 전부)");
});

test("§2-4 워커 풀 표 — 양의 정수 문자열은 그 수", () => {
  assert.equal(parseWorkerK("1"), 1);
  assert.equal(parseWorkerK("4"), 4);
  assert.equal(parseWorkerK("64"), 64);
  assert.equal(parseWorkerK("1000000"), 1000000);
});

test("§2-4 워커 풀 표 — 소수는 내림한 정수(2.7→2, 0.5→0=꺼짐)", () => {
  assert.equal(parseWorkerK("2.7"), 2);
  assert.equal(parseWorkerK("1.9"), 1);
  assert.equal(parseWorkerK("8.0"), 8);
  assert.equal(parseWorkerK("0.5"), 0, "내림하면 0 — 곧 꺼짐이다");
});

test("§2-4 워커 풀 표 — 음수·숫자가 아닌 문자열은 꺼짐", () => {
  for (const raw of ["-1", "-4", "-2.7", "-0.5", "abc", "쓰레기", "x4", "NaN", "??", "-"]) {
    assert.equal(parseWorkerK(raw), 0, `꺼짐이어야 한다: ${JSON.stringify(raw)}`);
  }
});

test("§2-4 워커 풀 표 — 숫자로 «시작만» 하는 쓰레기도 숫자가 아닌 문자열이다(부분 파싱 금지)", () => {
  for (const raw of ["4x", "12abc", "3 4", "2,7"]) {
    assert.equal(parseWorkerK(raw), 0, `숫자가 아니니 꺼짐이어야 한다: ${JSON.stringify(raw)}`);
  }
});

test("★ §2-4 워커 풀 표 — 앞뒤 공백·대문자는 무시하고 위 규칙대로 읽는다", () => {
  const unlimited = parseWorkerK("inf");
  assert.equal(parseWorkerK(" 4 "), 4);
  assert.equal(parseWorkerK("\t8\n"), 8);
  assert.equal(parseWorkerK(" 2.7 "), 2);
  assert.equal(parseWorkerK("OFF"), 0);
  assert.equal(parseWorkerK(" Off "), 0);
  assert.equal(parseWorkerK("FALSE"), 0);
  assert.equal(parseWorkerK(" No "), 0);
  assert.equal(parseWorkerK("  "), 0, "공백뿐이면 빈값과 같다");
  assert.equal(parseWorkerK(" INF "), unlimited);
  assert.equal(parseWorkerK("Infinity"), unlimited);
  assert.equal(parseWorkerK("ALL"), unlimited);
});

// ════════════════════════════════════════════════════════════════════════════
// §2-5. 저장 지역성
// ════════════════════════════════════════════════════════════════════════════

test("§2-5 멤버 파일 op 중계가 설정됐으면 저장이 이 호스트에 없다", () => {
  assert.equal(computeExecTopology(E({ LIVELY_MEMBER_EXEC: "node relay.cjs acme" })).storage, "detached");
});

test("§2-5 멤버 파일 op 중계가 없으면 저장은 있다", () => {
  assert.equal(computeExecTopology(E()).storage, "colocated");
  assert.equal(computeExecTopology(E({ LIVELY_MEMBER_EXEC: "" })).storage, "colocated");
});

test("★ §2-5 멤버 파일 op 중계가 «공백뿐» 이면 없음 — 저장은 있다", () => {
  for (const blank of [" ", "   ", "\t", "\n"]) {
    assert.equal(
      computeExecTopology(E({ LIVELY_MEMBER_EXEC: blank })).storage,
      "colocated",
      `공백뿐인 중계는 없음이어야 한다: ${JSON.stringify(blank)}`,
    );
  }
});

test("§2-5 멤버 파일 op 중계의 앞뒤 공백은 무시 — 값이 있으면 없다", () => {
  assert.equal(computeExecTopology(E({ LIVELY_MEMBER_EXEC: "  node relay.cjs acme  " })).storage, "detached");
});

// ════════════════════════════════════════════════════════════════════════════
// §3. tmux 명령 접두사 — 부팅 상수(자리) × 테넌트 컨텍스트(워크스페이스). 표 7행 전부.
//     (env 인자가 없는 표면이라 process.env 를 흔든다 — withEnv 가 원복·확정해제까지 한다.)
// ════════════════════════════════════════════════════════════════════════════

const TMUX = "/usr/bin/tmux";

test("§3-1 기본 소켓 + 워크스페이스 무엇이든 → 빈 조각(접두사 없이 tmux 를 그냥 부른다)", () => {
  withEnv({}, () => {
    for (const slug of [null, "primary", "acme", "other-tenant"]) {
      assert.deepEqual(tmuxArgvFor(slug, TMUX), [], `기본 소켓은 접두사가 없다: ${String(slug)}`);
    }
  });
});

test("§3-2 워크스페이스 전용 소켓 + 컨텍스트 밖(없음) → 빈 조각", () => {
  withEnv({ LIVELY_TENANCY_MODE: "registry" }, () => {
    assert.deepEqual(tmuxArgvFor(null, TMUX), []);
  });
});

test("★ §3-3 워크스페이스 전용 소켓 + primary → 빈 조각 (primary 는 기본 소켓을 쓴다 — 기존 세션 무회귀)", () => {
  withEnv({ LIVELY_TENANCY_MODE: "registry" }, () => {
    assert.deepEqual(tmuxArgvFor("primary", TMUX), []);
  });
});

test("★ §3-4 워크스페이스 전용 소켓 + 그 밖(acme) → `<tmux> -L lvly-acme`", () => {
  withEnv({ LIVELY_TENANCY_MODE: "registry" }, () => {
    assert.deepEqual(tmuxArgvFor("acme", TMUX), [TMUX, "-L", "lvly-acme"]);
    assert.deepEqual(tmuxArgvFor("zeta", "tmux"), ["tmux", "-L", "lvly-zeta"]);
  });
});

test("§3-5 중계(자리표시 없음) + 워크스페이스 무엇이든 → 중계 명령을 공백으로 쪼갠 것", () => {
  withEnv({ LIVELY_TMUX_EXEC: "ssh lvly-box tmux" }, () => {
    for (const slug of [null, "primary", "acme"]) {
      assert.deepEqual(tmuxArgvFor(slug, TMUX), ["ssh", "lvly-box", "tmux"], `자리표시가 없으면 그대로다: ${String(slug)}`);
    }
  });
});

test("§3-5 중계 명령의 앞뒤 공백은 argv 에 빈 조각을 남기지 않는다", () => {
  withEnv({ LIVELY_TMUX_EXEC: "  ssh lvly-box tmux  " }, () => {
    assert.deepEqual(tmuxArgvFor("acme", TMUX), ["ssh", "lvly-box", "tmux"]);
  });
});

test("★ §3-6 중계(자리표시 있음) + 워크스페이스 있음 → 자리표시를 워크스페이스로 바꾼 뒤 공백으로 쪼갠다", () => {
  withEnv({ LIVELY_TMUX_EXEC: "docker exec lvly-tmux-{slug} tmux" }, () => {
    assert.deepEqual(tmuxArgvFor("acme", TMUX), ["docker", "exec", "lvly-tmux-acme", "tmux"]);
  });
});

test("§3-6 중계(자리표시 있음) + primary 도 치환된다 — 소켓 쪽의 primary 예외는 여기 적용되지 않는다", () => {
  withEnv({ LIVELY_TMUX_EXEC: "docker exec lvly-tmux-{slug} tmux" }, () => {
    assert.deepEqual(tmuxArgvFor("primary", TMUX), ["docker", "exec", "lvly-tmux-primary", "tmux"]);
  });
});

test("★★ §3-7 중계(자리표시 있음) + 워크스페이스 **없음** → 오류를 던진다 (조용한 폴백은 남의 세션을 노출한다)", () => {
  withEnv({ LIVELY_TMUX_EXEC: "docker exec lvly-tmux-{slug} tmux" }, () => {
    assert.throws(
      () => tmuxArgvFor(null, TMUX),
      (e: unknown) => e instanceof Error && e.message.trim().length > 0,
      "컨텍스트를 잃은 것은 배선 버그다 — 로컬 tmux 로 접으면 안 된다",
    );
  });
});

test("★ §3 자리표시가 명령에 두 번 나오면 첫 번째만 바뀐다(종전 동작 보존)", () => {
  withEnv({ LIVELY_TMUX_EXEC: "relay {slug} --peer {slug}" }, () => {
    assert.deepEqual(tmuxArgvFor("acme", TMUX), ["relay", "acme", "--peer", "{slug}"]);
  });
});

test("§3 중계 자리에서는 tmux 바이너리 경로가 접두사에 끼어들지 않는다", () => {
  withEnv({ LIVELY_TMUX_EXEC: "ssh lvly-box tmux" }, () => {
    assert.equal(tmuxArgvFor("acme", "/nonexistent/tmux").includes("/nonexistent/tmux"), false);
  });
});

// ════════════════════════════════════════════════════════════════════════════
// §4. 언제 정해지고, 언제까지 안 변하나 (여기만 process.env 를 흔든다 — 반드시 원복 + 확정 해제)
// ════════════════════════════════════════════════════════════════════════════

test("§4 확정하지 않은 프로세스에서는 물을 때마다 지금 설정에서 파생한다", () => {
  withEnv({}, () => {
    unfreezeExecTopology();
    assert.equal(execTopology().sessionHost, "local");
    process.env.LIVELY_NODE_TOKEN = "nt-1";
    assert.equal(execTopology().sessionHost, "node", "확정 전이면 지금 설정을 따라간다");
    delete process.env.LIVELY_NODE_TOKEN;
    assert.equal(execTopology().sessionHost, "local");
  });
});

test("★ §4 확정하면 프로세스 수명 동안 답이 안 변한다 — 뒤에 설정값이 바뀌어도 그렇다", () => {
  withEnv({}, () => {
    unfreezeExecTopology();
    const frozen = freezeExecTopology();
    assert.equal(frozen.sessionHost, "local");
    process.env.LIVELY_NODE_TOKEN = "nt-1";
    process.env.LIVELY_TMUX_EXEC = "ssh box tmux";
    process.env.LIVELY_MEMBER_EXEC = "relay";
    process.env.LIVELY_ATTACH_WORKER_K = "4";
    assert.equal(execTopology().sessionHost, "local", "확정 뒤 env 변경은 답을 바꾸지 못한다");
    assert.equal(execTopology().tmux.kind, "socket");
    assert.equal(execTopology().storage, "colocated");
    assert.equal(execTopology().attachWorkerK, 0);
  });
});

test("★ §4 확정을 되돌리면 다시 지금 설정에서 파생한다(시험이 표면을 갈아가며 잰다)", () => {
  withEnv({}, () => {
    unfreezeExecTopology();
    freezeExecTopology();
    process.env.LIVELY_NODE_TOKEN = "nt-1";
    assert.equal(execTopology().sessionHost, "local", "아직 확정 상태다");
    unfreezeExecTopology();
    assert.equal(execTopology().sessionHost, "node", "확정 해제 뒤에는 다시 변한다");
  });
});

test("§4 freezeExecTopology 는 확정한 값을 돌려주고, 명시 env 로도 확정할 수 있다", () => {
  withEnv({}, () => {
    unfreezeExecTopology();
    const frozen = freezeExecTopology(E({ ...MANAGED }));
    assert.equal(frozen.sessionHost, "relay");
    assert.equal(frozen.storage, "detached");
    assert.deepEqual(execTopology(), frozen, "확정 뒤 execTopology() 는 확정한 그 값이다");
  });
});

test("★ §4 computeExecTopology 는 순수 — 확정 상태와 무관하게 준 env 로만 파생한다", () => {
  withEnv({}, () => {
    unfreezeExecTopology();
    freezeExecTopology(E({ LIVELY_NODE_TOKEN: "nt-1" }));
    assert.equal(execTopology().sessionHost, "node");
    assert.equal(computeExecTopology(E()).sessionHost, "local", "준 env 만 본다 — 확정값을 돌려주면 안 된다");
    assert.equal(computeExecTopology(E({ LIVELY_TMUX_EXEC: "ssh box tmux" })).sessionHost, "relay");
  });
});

test("§4 확정은 onNode()·tmuxArgvFor() 에도 함께 적용된다 — 표면마다 답이 갈리면 안 된다", () => {
  withEnv({ LIVELY_TENANCY_MODE: "registry" }, () => {
    unfreezeExecTopology();
    assert.equal(onNode(), false);
    assert.deepEqual(tmuxArgvFor("acme", TMUX), [TMUX, "-L", "lvly-acme"]);
    freezeExecTopology();
    process.env.LIVELY_NODE_TOKEN = "nt-1";
    delete process.env.LIVELY_TENANCY_MODE;
    assert.equal(onNode(), false, "확정 뒤 노드 토큰이 생겨도 답은 그대로다");
    assert.deepEqual(tmuxArgvFor("acme", TMUX), [TMUX, "-L", "lvly-acme"], "확정 뒤 모드가 사라져도 자리는 그대로다");
  });
});

test("§4 부팅 순서 — 확정 뒤에 워크스페이스 모드를 써 넣어도 tmux 자리는 안 변한다(확정은 그 단계 뒤여야 한다)", () => {
  withEnv({}, () => {
    unfreezeExecTopology();
    freezeExecTopology();
    process.env.LIVELY_TENANCY_MODE = "registry";
    assert.equal(execTopology().tmux.kind, "socket");
    assert.deepEqual(tmuxArgvFor("acme", TMUX), [], "확정 시점에 registry 가 아니었으면 기본 소켓 그대로다");
  });
});

test("§4 onNode() 는 노드 인증값의 유무를 그대로 답한다(공백 하나도 있음)", () => {
  withEnv({}, () => {
    unfreezeExecTopology();
    assert.equal(onNode(), false);
  });
  withEnv({ LIVELY_NODE_TOKEN: "nt-1" }, () => {
    unfreezeExecTopology();
    assert.equal(onNode(), true);
  });
  withEnv({ LIVELY_NODE_TOKEN: " " }, () => {
    unfreezeExecTopology();
    assert.equal(onNode(), true, "공백 하나여도 노드다");
  });
  withEnv({ LIVELY_NODE_TOKEN: "" }, () => {
    unfreezeExecTopology();
    assert.equal(onNode(), false, "빈 문자열은 없음이다");
  });
});

test("§4 computeExecTopology() 를 인자 없이 부르면 지금 process.env 에서 파생한다", () => {
  withEnv({ LIVELY_NODE_TOKEN: "nt-1" }, () => {
    unfreezeExecTopology();
    assert.equal(computeExecTopology().sessionHost, "node");
  });
});

// ════════════════════════════════════════════════════════════════════════════
// §5. 노드 등록 모순 — 토폴로지는 **선결 조건**만 답한다 (2026-09-03 개정: #2592 가 판정·사유를 소유)
// ════════════════════════════════════════════════════════════════════════════

const LOCAL_T = computeExecTopology(E());
const RELAY_T = computeExecTopology(E({ LIVELY_TMUX_EXEC: "ssh box tmux" }));
const NODE_T = computeExecTopology(E({ LIVELY_NODE_TOKEN: "nt-1" }));

test("★ §5 같은 호스트 → 그 모순이 성립할 수 있다(증거를 잴 가치가 있는 자리다)", () => {
  assert.equal(selfNodePossible(LOCAL_T), true);
});

test("★ §5 중계 너머(매니지드) → 성립할 수 없다 — 게이트웨이의 tmux 가 이 호스트에 없다", () => {
  assert.equal(selfNodePossible(RELAY_T), false, "노드가 공유할 tmux 자체가 이 호스트에 없다");
});

test("★ §5 이 프로세스가 노드 → 성립할 수 없다", () => {
  assert.equal(selfNodePossible(NODE_T), false);
});

test("§5 토폴로지를 안 주면 이 프로세스의 토폴로지로 답한다", () => {
  withEnv({}, () => {
    unfreezeExecTopology();
    assert.equal(selfNodePossible(), true, "설정 없는 배포는 같은 호스트다");
  });
  withEnv({ LIVELY_NODE_TOKEN: "nt-1" }, () => {
    unfreezeExecTopology();
    assert.equal(selfNodePossible(), false);
  });
  withEnv({ LIVELY_TMUX_EXEC: "ssh box tmux" }, () => {
    unfreezeExecTopology();
    assert.equal(selfNodePossible(), false);
  });
  unfreezeExecTopology();
});

// ════════════════════════════════════════════════════════════════════════════

test("★ §2 훅 넷 중 **세션 그릇 확장점만** 트림하지 않는다 — 종전 판정의 비대칭을 그대로 보존한다", () => {
  // 종전 `sessionSpawnPath()` 는 `process.env.LIVELY_SESSION_SPAWN || ""` 였고 트림이 없었다.
  //  나머지 셋(ensure·exec·member)은 종전에도 `.trim()` 을 거쳤다. 이 비대칭은 «무회귀» 의 결과지
  //  실수가 아니다 — 그걸 시험으로 적어 두지 않으면 다음 사람이 «일관성» 이라며 트림을 붙인다.
  const t = computeExecTopology(E({
    LIVELY_SESSION_SPAWN: " ", LIVELY_SESSION_ENSURE: " ", LIVELY_SESSION_EXEC: " ", LIVELY_MEMBER_EXEC: " ",
  }));
  assert.equal(t.hooks.sessionSpawn, " ", "세션 그릇 확장점은 공백을 그대로 싣는다(종전과 같다)");
  assert.equal(t.hooks.sessionEnsure, "", "나머지 셋은 공백뿐이면 «없음»");
  assert.equal(t.hooks.sessionExec, "");
  assert.equal(t.hooks.memberExec, "");
  assert.equal(t.isolation, "os-user", "공백뿐인 ensure 훅은 컨테이너로 안 친다");
  assert.equal(t.storage, "colocated", "공백뿐인 멤버 중계는 «파일이 여기 없다» 로 안 친다");
});

test("§4 확정을 두 번 하면 **나중 값**이 이긴다(머리말이 그렇게 약속한다)", () => {
  try {
    freezeExecTopology(E({}));
    assert.equal(execTopology().sessionHost, "local");
    freezeExecTopology(E({ LIVELY_NODE_TOKEN: "nt-1" }));
    assert.equal(execTopology().sessionHost, "node", "두 번째 확정이 이겨야 한다");
    assert.equal(onNode(), true);
  } finally { unfreezeExecTopology(); }
});

test("★ §2 «매니지드인가»는 **두 질문**이다 — 격리 기제(container)와 세션의 자리(relay)는 서로 파생되지 않는다", () => {
  // 오늘의 매니지드가 둘을 함께 켤 뿐이다. 한쪽만 켠 배포도 성립하고, 그때 두 축은 각자 답해야 한다.
  //  이 시험이 없으면 다음 사람이 «어차피 같이 켜지니까» 하며 한 축을 다른 축에서 파생시킨다.
  const ensureOnly = computeExecTopology(E({ LIVELY_SESSION_ENSURE: "ensure {slug}" }));
  assert.equal(ensureOnly.isolation, "container", "컨테이너로 가른다");
  assert.equal(ensureOnly.sessionHost, "local", "그런데 tmux 는 이 호스트에 있다 — 중계가 아니다");

  const relayOnly = computeExecTopology(E({ LIVELY_TMUX_EXEC: "relay {slug}" }));
  assert.equal(relayOnly.sessionHost, "relay", "tmux 가 중계 너머다");
  assert.equal(relayOnly.isolation, "os-user", "그런데 컨테이너로 가르지는 않는다");
});

test("★ §4 확정된 토폴로지는 **같은 객체**를 돌려준다(미확정은 매번 새 객체) — 참조 비교가 갈리면 안 된다", () => {
  try {
    const frozen = freezeExecTopology(E({}));
    assert.equal(execTopology(), frozen, "확정 뒤에는 참조까지 같아야 한다");
    assert.equal(execTopology(), execTopology());
    unfreezeExecTopology();
    assert.notEqual(execTopology(), execTopology(), "미확정은 매번 파생이라 참조가 다르다(캐싱 금지 신호)");
  } finally { unfreezeExecTopology(); }
});

test("★ §7 설정이 없는 배포의 기본값", () => {
  assert.deepEqual(computeExecTopology(E()), {
    sessionHost: "local",
    tmux: { kind: "socket", socket: null },
    isolation: "os-user",
    storage: "colocated",
    hooks: {
      sessionEnsure: "",
      sessionExec: "",
      memberExec: "",
      sessionSpawn: "",
      boxSpawn: "/opt/lively/libexec/box-spawn",
      boxCgspawn: "/opt/lively/libexec/box-cgspawn",
    },
    nodeToken: "",
    attachWorkerK: 0,
    //  #2600 T2 (d) d2 — 새 축 둘. 설정 없음 = 꺼짐·길 없음(셀프호스트엔 브로커가 없다).
    //  #3797 T7 — 목록 범위. 기본은 `cluster`(종전 동작) — 세션 호스트 env 만 `node` 로 좁힌다.
    tmuxListScope: "cluster",
    tmuxRoute: "off",
    broker: null,
    //  #4067 — 세션 이미지 하네스 목록. 설정 없음 = 모름(호출부가 실물을 본다).
    sessionHarnesses: null,
    //  #4931 — 노드 tmux 세대 스위치. 설정 없음 = 기본값 auto(2단계 — MUX_PIN_DEFAULT · 쓰는 자리는 노드뿐).
    muxPin: "auto",
    //  #5082 — 브로커 없는 박스의 에이전트 작업 실행면. 설정 없음 = 꺼짐(종전 — 접수 501) · 판이 부를 루프백 포트는 고정 진입점 8080.
    agentJobs: "auto",
    agentJobsPort: 8080,
  });
});

test("§7 에이전트 작업 실행면 스위치(#5082 A1·A2) — 정확히 `host` · `docker` 만 켠다(앞뒤 공백만 벗긴다)", () => {
  for (const [raw, want] of [["host", "host"], [" host ", "host"], ["\thost\n", "host"], ["Host", "off"], ["HOST", "off"], ["hosts", "off"], ["host1", "off"], ["on", "off"], ["1", "off"], ["true", "off"], ["", "off"], ["   ", "off"], [undefined, "auto"], ["off", "off"], ["auto", "off"],
    ["docker", "docker"], [" docker\t", "docker"], ["Docker", "off"], ["dockerd", "off"], ["host,docker", "off"]] as const) {
    assert.equal(parseAgentJobs(raw), want, JSON.stringify(raw));
    assert.equal(computeExecTopology(E(raw === undefined ? {} : { LIVELY_AGENT_JOBS: raw })).agentJobs, want, `토폴로지 ${JSON.stringify(raw)}`);
  }
});

test("§7 판이 부를 루프백 포트(#5082 A3·A4) — 1~65535 정수만 그 값 · 그 밖은 8080", () => {
  for (const [raw, want] of [["1", 1], ["65535", 65535], ["18080", 18080], [" 9000 ", 9000], ["0", 8080], ["65536", 8080], ["99999", 8080], ["80a", 8080], ["-1", 8080], ["8080.5", 8080], ["1e3", 8080], ["0x50", 8080], ["", 8080], [undefined, 8080]] as const) {
    assert.equal(parseAgentJobsPort(raw), want, JSON.stringify(raw));
    assert.equal(computeExecTopology(E(raw === undefined ? {} : { LIVELY_AGENT_JOBS_PORT: raw })).agentJobsPort, want, `토폴로지 ${JSON.stringify(raw)}`);
  }
});

test("§7 실행면 스위치는 다른 축을 바꾸지 않는다(#5082) — 매니지드 env 에 얹어도 값만 실리고 나머지가 같다", () => {
  const base = computeExecTopology(E(MANAGED));
  const withHost = computeExecTopology(E({ ...MANAGED, LIVELY_AGENT_JOBS: "host", LIVELY_AGENT_JOBS_PORT: "9001" }));
  assert.equal(withHost.agentJobs, "host", "값은 그대로 싣는다 — 매니지드에서 안 쓰는 것은 실행면 고르기(agent-jobs/surface)의 몫이다");
  assert.equal(withHost.agentJobsPort, 9001);
  assert.deepEqual({ ...withHost, agentJobs: base.agentJobs, agentJobsPort: base.agentJobsPort }, base);
});

test("★ §7 멤버 uid 강하 wrapper·cgroup wrapper 의 기본 설치 경로 문자열이 같다", () => {
  const hooks = computeExecTopology(E()).hooks;
  assert.equal(hooks.boxSpawn, "/opt/lively/libexec/box-spawn");
  assert.equal(hooks.boxCgspawn, "/opt/lively/libexec/box-cgspawn");
});

test("§7 wrapper 경로는 설정으로 덮어쓸 수 있다", () => {
  const hooks = computeExecTopology(E({
    LIVELY_BOX_SPAWN: "/usr/local/libexec/box-spawn",
    LIVELY_BOX_CGSPAWN: "/usr/local/libexec/box-cgspawn",
  })).hooks;
  assert.equal(hooks.boxSpawn, "/usr/local/libexec/box-spawn");
  assert.equal(hooks.boxCgspawn, "/usr/local/libexec/box-cgspawn");
});

test("§7 훅 문자열은 설정값을 그대로 실어 나른다(«» = 없음)", () => {
  const hooks = computeExecTopology(E({ ...MANAGED, LIVELY_SESSION_SPAWN: "/opt/lively/libexec/session-spawn" })).hooks;
  assert.equal(hooks.sessionEnsure, MANAGED.LIVELY_SESSION_ENSURE);
  assert.equal(hooks.sessionExec, MANAGED.LIVELY_SESSION_EXEC);
  assert.equal(hooks.memberExec, MANAGED.LIVELY_MEMBER_EXEC);
  assert.equal(hooks.sessionSpawn, "/opt/lively/libexec/session-spawn");
});

test("★ §7 매니지드의 tmux 중계 argv 조립 결과가 같다", () => {
  withEnv(MANAGED, () => {
    assert.deepEqual(tmuxArgvFor("acme", TMUX), ["docker", "exec", "lvly-tmux-acme", "tmux"]);
  });
});

test("★ §7 registry secondary 의 소켓 이름이 같다 — `-L lvly-<워크스페이스>`", () => {
  withEnv({ LIVELY_TENANCY_MODE: "registry" }, () => {
    assert.deepEqual(tmuxArgvFor("acme", TMUX), [TMUX, "-L", "lvly-acme"]);
    assert.deepEqual(tmuxArgvFor("primary", TMUX), [], "primary 만은 기본 소켓 그대로다");
  });
});

test("★ §7 격리 킬스위치의 의미가 같다 — off 만 끄고 나머지는 전부 켠다", () => {
  assert.equal(computeExecTopology(E({ LIVELY_MEMBER_ISOLATION: "off" })).isolation, "none");
  for (const v of [undefined, "", "on", "os", "1", "OFF"]) {
    assert.notEqual(computeExecTopology(E({ LIVELY_MEMBER_ISOLATION: v })).isolation, "none");
  }
});


// ── #2600 T2 (d) d2 — tmuxRoute(플래그) · broker(브로커에 닿는 길) ────────────────────────────
//  spec-d2.md S14·S15·S17 의 토폴로지 몫. 전송 규칙은 `tenant-image/tmux-relay.cjs` 의 transport() 와 같아야 한다(두 벌 방지).

test("§d2-1 tmuxRoute — 정확히 on·1·true(트림)만 켠다 · 그 밖은 전부 꺼짐(기본 off)", () => {
  for (const v of ["on", "1", "true", "  on  ", "true\n"]) assert.equal(computeExecTopology(E({ ...MANAGED, LIVELY_TMUX_ROUTE: v })).tmuxRoute, "on", JSON.stringify(v));
  for (const v of [undefined, "", "off", "0", "false", "On", "TRUE", "yes", "enabled", " o n"]) {
    assert.equal(computeExecTopology(E({ ...MANAGED, LIVELY_TMUX_ROUTE: v })).tmuxRoute, "off", `🔴 ${JSON.stringify(v)} 이 새 경로를 켰다`);
  }
  assert.equal(computeExecTopology(E({})).tmuxRoute, "off", "설정 없음 = 꺼짐");
});

// ── #2600 T3-a — d3 그림자 대조(shadow)는 걷었다: 그 값들은 이제 off 다 ─────────────────────────────
test("§T3a-1 ★ `shadow`·`shadow:<n>` 은 off — 걷힌 그림자 대조가 되살아나지 않는다(배포 설정에 남은 옛 값도 무해)", () => {
  for (const v of ["shadow", " shadow ", "shadow:25", "shadow:1", "shadow:100", "shadow:0", "Shadow", "shadow: 25"]) {
    assert.deepEqual(parseTmuxRoute(v), { mode: "off" }, `🔴 ${JSON.stringify(v)} 이 off 가 아니다`);
    assert.equal(computeExecTopology(E({ ...MANAGED, LIVELY_TMUX_ROUTE: v })).tmuxRoute, "off", `🔴 ${JSON.stringify(v)} 이 토폴로지에서 off 가 아니다`);
  }
});

test("§T3a-2 on·off 는 그대로 — 세션 호스트가 쓰는 코어 경로 스위치는 안 바뀌고 · 표본 비율 칸은 없다", () => {
  assert.deepEqual(parseTmuxRoute("on"), { mode: "on" });
  assert.deepEqual(parseTmuxRoute(undefined), { mode: "off" });
  const t = computeExecTopology(E({ ...MANAGED, LIVELY_TMUX_ROUTE: "on" }));
  assert.equal(t.tmuxRoute, "on");
  assert.equal("tmuxShadowSample" in t, false, "🔴 걷힌 표본 비율 칸이 토폴로지에 남아 있다");
});

test("★ §T7-1 tmuxListScope — **정확히** `node` 만 좁힌다 · 그 밖은 전부 cluster(게이트웨이 무회귀)", () => {
  //  관대하게 읽으면 게이트웨이가 조용히 노드 범위로 좁아져 다른 노드 세션이 목록에서 사라진다.
  const scope = (v: string | undefined): string => computeExecTopology(E({ LIVELY_TMUX_LIST_SCOPE: v })).tmuxListScope;
  assert.equal(scope("node"), "node");
  assert.equal(scope(" NODE "), "node", "트림·대소문자는 관대하게(값 자체는 우리가 쓴다)");
  assert.equal(scope(undefined), "cluster");
  assert.equal(scope(""), "cluster");
  assert.equal(scope("cluster"), "cluster");
  assert.equal(scope("nodes"), "cluster", "비슷한 값은 «좁힘» 이 아니다");
});

test("§d2-2 broker — 중계 배포에서만 있다: 셀프호스트는 허브 env 가 있어도 null", () => {
  assert.equal(computeExecTopology(E({})).broker, null);
  assert.equal(computeExecTopology(E({ LVLY_HUB_URL: "http://h:9093", LVLY_HUB_SECRET: "s" })).broker, null, "중계가 없으면 브로커도 없다");
  assert.equal(computeExecTopology(E({ LIVELY_TENANCY_MODE: "registry" })).broker, null, "registry 전용 소켓은 브로커가 아니다");
});

test("§d2-3 broker — 소켓 템플릿 하나 · 기본값은 tmux-relay.cjs 의 것 · 앞뒤 공백은 벗긴다", () => {
  assert.deepEqual(computeExecTopology(E(MANAGED)).broker, { kind: "socket", template: "/lvly/tenants/{slug}/sock/session.sock" });
  assert.deepEqual(computeExecTopology(E({ ...MANAGED, LVLY_TMUX_SOCK_TEMPLATE: " /run/lvly-t/{slug}/sock/session.sock " })).broker,
    { kind: "socket", template: "/run/lvly-t/{slug}/sock/session.sock" });
});

// ── #2600 T3-a — 허브 전송은 걷었다: 허브 env 는 토폴로지의 브로커를 바꾸지 않는다 ─────────────────────
//  코어 경로로 허브를 부르던 것은 게이트웨이의 그림자 대조뿐이었다(세션 호스트는 소켓). 중앙 게이트웨이에서 `on` 을 켜면
//   없는 소켓으로 가서 «못 봤다» 로 드러난다 — 허브로 조용히 새지 않는다(tmux-route-seam [R7]).
test("§T3a-3 ★ broker — 허브 env(URL+비밀)가 있어도 소켓이다 · 소켓 템플릿과 함께여도 · 반쪽(URL 만)도", () => {
  const SOCKET_DEFAULT = { kind: "socket", template: "/lvly/tenants/{slug}/sock/session.sock" };
  assert.deepEqual(computeExecTopology(E({ ...MANAGED, LVLY_HUB_URL: " http://10.0.0.1:9093 ", LVLY_HUB_SECRET: " sec " })).broker,
    SOCKET_DEFAULT, "🔴 허브 env 가 브로커를 허브로 바꿨다 — 걷힌 허브 전송이 살아 있다");
  assert.deepEqual(computeExecTopology(E({ ...MANAGED, LVLY_HUB_URL: "http://h:9093", LVLY_HUB_SECRET: "s", LVLY_TMUX_SOCK_TEMPLATE: "/x/{slug}.sock" })).broker,
    { kind: "socket", template: "/x/{slug}.sock" }, "🔴 소켓 템플릿이 있어도 허브가 이겼다");
  assert.deepEqual(computeExecTopology(E({ ...MANAGED, LVLY_HUB_URL: "http://h:9093" })).broker, SOCKET_DEFAULT);
});

test("§d2-4 새 필드가 종전 필드를 흔들지 않는다 — 같은 env 의 sessionHost·tmux·isolation·storage·attachWorkerK 가 그대로", () => {
  const a = computeExecTopology(E({ ...MANAGED, LIVELY_ATTACH_WORKER_K: "4" }));
  const b = computeExecTopology(E({ ...MANAGED, LIVELY_ATTACH_WORKER_K: "4", LIVELY_TMUX_ROUTE: "on", LVLY_HUB_URL: "http://h:9093", LVLY_HUB_SECRET: "s" }));
  for (const k of ["sessionHost", "tmux", "isolation", "storage", "hooks", "nodeToken", "attachWorkerK"] as const) assert.deepEqual(b[k], a[k], k);
});

// ── #4067 세션 이미지 하네스 목록(K32) — «설치돼 있나» 를 세션 컨테이너 없이 답하는 근거 ─────────────────
test("★ K32 LIVELY_SESSION_HARNESSES — 부재·빈·공백은 모름(null) · 칸 하나라도 형식 밖이면 통째로 모름 · 중복은 한 번", () => {
  const table: Array<[string | undefined, readonly string[] | null]> = [
    [undefined, null],
    ["", null],
    ["   ", null],
    [",,", null],
    ["claude", ["claude"]],
    [" claude , codex,antigravity,grok ", ["claude", "codex", "antigravity", "grok"]],
    ["claude,,codex,", ["claude", "codex"]],
    ["claude,claude,codex", ["claude", "codex"]],
    ["claude,Codex", null],
    ["claude,co dex", null],
    ["claude,../x", null],
    ["claude,$(id)", null],
    ["claude,-codex", null],
    ["claude," + "a".repeat(33), null],
    ["a".repeat(32), ["a".repeat(32)]],
  ];
  for (const [raw, want] of table) {
    assert.deepEqual(parseSessionHarnesses(raw), want, JSON.stringify(raw));
    assert.deepEqual(computeExecTopology(E({ LIVELY_SESSION_HARNESSES: raw })).sessionHarnesses, want, `토폴로지: ${JSON.stringify(raw)}`);
  }
  const v = parseSessionHarnesses("claude,codex")!;
  assert.ok(Object.isFrozen(v), "읽는 쪽이 목록을 바꾸지 못한다");
});

test("K32 목록은 다른 축을 바꾸지 않는다 — 매니지드 env 에 얹어도 나머지 값이 같다", () => {
  const managed = { LIVELY_SESSION_ENSURE: "ensure {slug}", LIVELY_TMUX_EXEC: "relay {slug}", LIVELY_MEMBER_EXEC: "mx", LIVELY_SESSION_EXEC: "sx {slug}" };
  const a = computeExecTopology(E(managed));
  const b = computeExecTopology(E({ ...managed, LIVELY_SESSION_HARNESSES: "claude,codex" }));
  assert.deepEqual({ ...b, sessionHarnesses: null }, a);
  assert.deepEqual(b.sessionHarnesses, ["claude", "codex"]);
});

test("K33 LIVELY_MUX_PIN — 정확히 auto·bin·off 만 그 값, 나머지(빈 값·대소문자·오타)는 기본값 auto (#4931 2단계)", () => {
  assert.equal(MUX_PIN_DEFAULT, "auto", "2단계 — 세대를 아는 번들(1단계)이 되돌림의 바닥으로 깔린 뒤 기본값을 켰다");
  const table: Array<[string | undefined, string]> = [
    [undefined, "auto"], ["", "auto"], ["auto", "auto"], [" auto ", "auto"], ["off", "off"], [" off\n", "off"], ["bin", "bin"], ["\tbin\n", "bin"],
    ["AUTO", "auto"], ["Auto", "auto"], ["on", "auto"], ["true", "auto"], ["1", "auto"], ["BIN", "auto"], ["pinned", "auto"],
    //  끄는 값도 **정확히** off 만 — 대소문자를 봐주지 않는다(같은 파일의 다른 스위치와 같은 규율 · 키트는 이 셋만 env 파일에 쓴다).
    ["OFF", "auto"], ["Off", "auto"], ["0", "auto"], ["false", "auto"],
  ];
  for (const [raw, want] of table) {
    assert.equal(parseMuxPin(raw), want, JSON.stringify(raw));
    assert.equal(computeExecTopology(E({ LIVELY_MUX_PIN: raw })).muxPin, want, `토폴로지: ${JSON.stringify(raw)}`);
  }
});

test("K34 LIVELY_MUX_PIN 은 다른 축을 바꾸지 않는다 — 노드 env 에 얹어도 나머지 값이 같다 (#4931)", () => {
  const node = { LIVELY_NODE_TOKEN: "lvk_x" };
  const a = computeExecTopology(E(node));
  const b = computeExecTopology(E({ ...node, LIVELY_MUX_PIN: "off" }));
  assert.deepEqual({ ...b, muxPin: MUX_PIN_DEFAULT }, a);
  assert.equal(b.muxPin, "off");
});

test("K35 노드 tmux 세대를 쓸 수 있는 자리 — 노드 · 기본 소켓 배치 · 비윈도우만 (#4931)", () => {
  const node = computeExecTopology(E({ LIVELY_NODE_TOKEN: "lvk_x" }));
  assert.equal(nodeMuxGenerationsApply(node, "darwin"), true, "멤버 PC 노드(맥)");
  assert.equal(nodeMuxGenerationsApply(node, "linux"), true, "멤버 PC 노드(리눅스)");
  assert.equal(nodeMuxGenerationsApply(node, "win32"), false, "윈도우(psmux)는 다음 단계");
  assert.equal(nodeMuxGenerationsApply(computeExecTopology(E()), "darwin"), false, "게이트웨이(셀프호스트)");
  assert.equal(nodeMuxGenerationsApply(computeExecTopology(E({ LIVELY_TMUX_EXEC: "relay {slug}" })), "linux"), false, "매니지드 게이트웨이(중계)");
  assert.equal(nodeMuxGenerationsApply(computeExecTopology(E({ LIVELY_NODE_TOKEN: "lvk_x", LIVELY_TMUX_EXEC: "relay {slug}" })), "linux"), false,
    "세션 호스트(노드 박스) — 노드지만 tmux 가 중계 너머");
  assert.equal(nodeMuxGenerationsApply(computeExecTopology(E({ LIVELY_NODE_TOKEN: "lvk_x", LIVELY_TENANCY_MODE: "registry" })), "linux"), false,
    "registry 전용 소켓 배치 — 이미 소켓이 정해진 자리");
});
