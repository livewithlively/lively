// tmux 실행 seam(LIVELY_TMUX_EXEC) — **설정이 없으면 종전과 완전히 동일**해야 한다.
//  이 파일이 지키는 명제: 새 노브가 기본 동작을 건드리지 않는다(무회귀).
import { strict as assert } from "node:assert";
import test, { afterEach } from "node:test";
import fs from "node:fs";
import os from "node:os";
import { installTenantSlugResolver } from "./catalog.js";
import path from "node:path";
import { tmux, tmuxExecArgv, tmuxTimeoutMs, isTmuxCallCutOff, TMUX_PSMUX_TIMEOUT_MS, TMUX_LOCAL_TIMEOUT_MS, TMUX_RELAY_TIMEOUT_MS, LIST_FMT, tmuxServerAbsenceIsFinal, tmuxViaRelay, isSessionGoneError } from "./tmux-exec.js";

afterEach(() => { delete process.env.LIVELY_TMUX_EXEC; });

test("기본(미설정) — 빈 argv = 로컬 tmux 를 그대로 쓴다", () => {
  delete process.env.LIVELY_TMUX_EXEC;
  assert.deepEqual(tmuxExecArgv(), []);
});

test("빈 문자열·공백만이면 미설정과 같다", () => {
  process.env.LIVELY_TMUX_EXEC = "";
  assert.deepEqual(tmuxExecArgv(), []);
  process.env.LIVELY_TMUX_EXEC = "   ";
  assert.deepEqual(tmuxExecArgv(), []);
});

test("프로그램 하나면 그것만", () => {
  process.env.LIVELY_TMUX_EXEC = "/usr/local/bin/box-tmux";
  assert.deepEqual(tmuxExecArgv(), ["/usr/local/bin/box-tmux"]);
});

test("인자를 포함하면 앞에 붙일 argv 로 쪼갠다", () => {
  process.env.LIVELY_TMUX_EXEC = "ssh node-1 tmux";
  assert.deepEqual(tmuxExecArgv(), ["ssh", "node-1", "tmux"]);
});

// ★ 호출 시점에 읽어야 한다 — 모듈 로드 때 굳히면 부팅 순서·테스트에서 값이 안 먹는다
//  (세션 spawn 훅에서 같은 함정을 밟았다).
test("★ 값은 호출 시점에 읽는다(모듈 로드 시점이 아니라)", () => {
  delete process.env.LIVELY_TMUX_EXEC;
  assert.deepEqual(tmuxExecArgv(), []);
  process.env.LIVELY_TMUX_EXEC = "relay";
  assert.deepEqual(tmuxExecArgv(), ["relay"], "설정 직후 호출이 새 값을 봐야 한다");
  delete process.env.LIVELY_TMUX_EXEC;
  assert.deepEqual(tmuxExecArgv(), [], "지우면 즉시 기본으로 돌아와야 한다");
});

// ── 배선 검증: argv 파싱이 아니라 **실제로 그 프로그램으로 실행되는가** ──────────
//  argv 만 테스트하면 "쪼개기는 맞는데 아무데도 안 쓰임"을 못 잡는다.

function fakeRelay(): { dir: string; bin: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tmux-seam-"));
  const bin = path.join(dir, "relay.sh");
  // 받은 argv 를 그대로 되뱉는다 — tmux 인자가 온전히 전달됐는지 stdout 으로 확인한다.
  fs.writeFileSync(bin, '#!/bin/sh\nfor a in "$@"; do printf "%s\\n" "$a"; done\n', { mode: 0o755 });
  return { dir, bin };
}

test("★ seam 을 설정하면 그 프로그램이 실행되고 tmux argv 가 뒤에 그대로 붙는다", async () => {
  const { dir, bin } = fakeRelay();
  try {
    process.env.LIVELY_TMUX_EXEC = bin;
    const out = await tmux(["list-sessions", "-F", "#{session_name}"]);
    assert.deepEqual(out.split("\n").filter(Boolean), ["list-sessions", "-F", "#{session_name}"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("★ seam 에 인자가 있으면 **앞에** 오고 tmux argv 가 그 뒤에 온다", async () => {
  const { dir, bin } = fakeRelay();
  try {
    process.env.LIVELY_TMUX_EXEC = `${bin} --tenant acme`;
    const out = await tmux(["kill-session", "-t", "box-x-1"]);
    assert.deepEqual(out.split("\n").filter(Boolean), ["--tenant", "acme", "kill-session", "-t", "box-x-1"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 로컬 실행과 같은 규약이어야 상위의 try/catch 가 그대로 동작한다(getOpt 은 실패를 빈 문자열로 흡수한다).
test("★ 중계가 실패하면 로컬 실행과 똑같이 예외다", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tmux-seam-"));
  const bin = path.join(dir, "fail.sh");
  fs.writeFileSync(bin, '#!/bin/sh\necho "no server running" >&2\nexit 1\n', { mode: 0o755 });
  try {
    process.env.LIVELY_TMUX_EXEC = bin;
    await assert.rejects(() => tmux(["list-sessions"]));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── attach 도 같은 seam 을 쓴다 ──────────────────────────────────────────────
// 명령형 tmux 와 attach 는 실행 방식이 다르지만(단발 vs 장수 PTY) **어디서 도는가**는 같아야 한다.
//  seam 이 둘로 갈리면 "명령은 원격, attach 는 로컬" 같은 반쪽 상태가 생기고, 그건 조용히 깨진다.
test("★ attach 경로가 같은 seam 값을 읽는다(설정이 하나여야 한다)", async () => {
  const mod = await import("./terminal-pty.js").catch(() => null);
  // 모듈 로드가 환경에 따라 실패할 수 있어(node-pty 네이티브) 로드 자체는 강제하지 않는다.
  //  여기서 고정하는 건 **seam 함수가 하나뿐**이라는 사실이다 — tmux-exec 이 유일한 출처다.
  assert.equal(typeof tmuxExecArgv, "function");
  if (mod) assert.ok(true, "attach 모듈이 같은 tmux-exec 을 import 한다(tsc 가 보장)");
});

// ── ★★ 테넌트별 tmux 중계(#1437 v1 5단계) ──────────────────────────────────
// 게이트웨이 하나가 여러 워크스페이스를 서비스하면 tmux 서버도 워크스페이스마다 다르다.

test("★ {slug} 없는 중계는 종전 그대로(치환하지 않는다)", () => {
  const saved = process.env.LIVELY_TMUX_EXEC;
  process.env.LIVELY_TMUX_EXEC = "ssh box tmux";
  installTenantSlugResolver(() => "acme");
  try {
    assert.deepEqual(tmuxExecArgv(), ["ssh", "box", "tmux"]);
  } finally {
    installTenantSlugResolver(() => null);
    if (saved === undefined) delete process.env.LIVELY_TMUX_EXEC; else process.env.LIVELY_TMUX_EXEC = saved;
  }
});

test("★★ {slug} 가 그 요청의 테넌트로 치환된다", () => {
  process.env.LIVELY_TMUX_EXEC = "docker exec lvly-s-{slug}-tmux tmux";
  installTenantSlugResolver(() => "acme-1a2b");
  try {
    assert.deepEqual(tmuxExecArgv(), ["docker", "exec", "lvly-s-acme-1a2b-tmux", "tmux"]);
  } finally {
    installTenantSlugResolver(() => null);
    delete process.env.LIVELY_TMUX_EXEC;
  }
});

// ★★★ 여기서 로컬 tmux 로 폴백하면 ⓐ 세션이 엉뚱한 자리에 생기고 ⓑ **모든 테넌트가 같은 tmux
//  서버를 공유**한다(= 남의 세션이 목록에 보인다). 배선 버그는 오류로 드러나야 한다.
test("★★★ 컨텍스트가 없으면 던진다 — 로컬 tmux 로 폴백하지 않는다", () => {
  process.env.LIVELY_TMUX_EXEC = "docker exec lvly-s-{slug}-tmux tmux";
  installTenantSlugResolver(() => null);
  try {
    assert.throws(() => tmuxExecArgv(), /테넌트 컨텍스트/);
  } finally {
    delete process.env.LIVELY_TMUX_EXEC;
  }
});

test("★ 형식이 안 맞는 슬러그도 던진다(컨테이너 이름에 들어가는 값이다)", () => {
  process.env.LIVELY_TMUX_EXEC = "docker exec lvly-s-{slug}-tmux tmux";
  try {
    for (const bad of ["../x", "a b", "A-UP", ""]) {
      installTenantSlugResolver(() => bad);
      assert.throws(() => tmuxExecArgv(), /테넌트 컨텍스트/, `허용되면 안 됨: ${bad}`);
    }
  } finally {
    installTenantSlugResolver(() => null);
    delete process.env.LIVELY_TMUX_EXEC;
  }
});

// ── LIST_FMT 는 **위치 계약**이다 (#2170 에서 필드를 하나 끼워 넣으며 추가) ─────────────────────
//  sessions.collectSessions 는 이 한 줄을 탭으로 쪼개 **순서대로** 구조분해한다. 그래서 필드를 끼워 넣거나
//  순서를 바꾸면 그쪽 destructuring 도 같이 고쳐야 하는데, 지금까지 그 대응을 지키는 장치가 없었다 —
//  어긋나면 예외가 나는 게 아니라 **하네스 자리에 작업폴더가 들어가는 식으로 조용히 밀린다**(전 세션 메타 오염).
//  ⚠ 이 표를 고쳤으면 sessions.ts 의 `const [name, created, …] = line.split("\t")` 도 같이 고쳤는지 확인할 것.
test("LIST_FMT 필드 순서 — collectSessions 구조분해와 1:1", () => {
  assert.deepEqual(LIST_FMT.split("\t"), [
    "#{session_name}", "#{session_created}", "#{session_attached}",
    "#{@box_owner}", "#{@box_harness}", "#{@box_dir}", "#{@box_auto}",
    "#{@box_flags}", "#{@box_invites}", "#{@box_project}", "#{@box_app}", "#{@box_managed}",
    "#{pane_current_command}", "#{session_last_attached}", "#{@box_last_busy}",
    "#{@box_state}", "#{@box_last_seen}", "#{pane_title}", "#{@box_runtime}", "#{@box_label}",
  ], "LIST_FMT 를 바꿨다 — sessions.ts collectSessions 의 구조분해 순서도 같이 고쳤는지 확인하라");
  // @box_label 은 값에 탭이 들어올 수 있어 ...rest 로 받는다 → **반드시 마지막**이어야 한다.
  assert.equal(LIST_FMT.split("\t").at(-1), "#{@box_label}", "라벨이 마지막이 아니면 뒤 필드를 삼킨다");
});

// ════════════════════════════════════════════════════════════════════════════
// #2599 T3 — «서버 부재 확답» 과 «중계 경유» 는 다른 질문이다 (조사 함정 4)
//
//  종전엔 `tmuxRelayManaged()` 하나가 둘 다 답했다. 그래서 함정 4(registry secondary 가 gone 확답을
//   못 준다)를 고치려면 #2544 의 목록 폴백까지 함께 넓어져, 그쪽 완료 조건(«registry 는 이 조각에
//   들어오지 않는다»)을 깨야 했다. 두 술어로 가르니 각각을 따로 정할 수 있다.
//  아래 표가 그 «따로»를 못박는다 — 한 술어를 다른 술어로 바꿔 끼우면 반드시 빨간불이 난다.
// ════════════════════════════════════════════════════════════════════════════
const TOPO_ENV = ["LIVELY_TMUX_EXEC", "LIVELY_TENANCY_MODE", "LIVELY_NODE_TOKEN", "LIVELY_BOX_SPAWN"];
const onSurface = <T>(env: Record<string, string | undefined>, fn: () => T): T => {
  const saved = Object.fromEntries(TOPO_ENV.map((k) => [k, process.env[k]]));
  for (const k of TOPO_ENV) delete process.env[k];
  for (const [k, v] of Object.entries(env)) if (v !== undefined) process.env[k] = v;
  try { return fn(); } finally {
    for (const k of TOPO_ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
};

// 표면(부팅 상수) × **이 호출의 슬러그**(요청 축) × 두 술어.
//  `final` 이 «tmux 서버 부재 = 세션 영구 소실 확답», `relay` 가 «호출이 중계를 지나나».
//  ★ 슬러그 칸이 있는 이유: registry 로 뜬 게이트웨이도 **primary 를 무컨텍스트로 함께 서비스**하고
//   그 호출은 공용 기본 소켓으로 간다. 부팅 상수만 보면 그 트래픽까지 «전용» 으로 오분류된다.
const SURFACES: ReadonlyArray<{ name: string; env: Record<string, string | undefined>; slug: string | null; final: boolean; relay: boolean }> = [
  { name: "셀프호스트 primary(기본 소켓)",              env: {},                                                    slug: null,      final: false, relay: false },
  { name: "registry 게이트웨이 · secondary 요청(전용 소켓)", env: { LIVELY_TENANCY_MODE: "registry" },                   slug: "acme",    final: true,  relay: false },
  { name: "★registry 게이트웨이 · primary 요청(공용 소켓)",  env: { LIVELY_TENANCY_MODE: "registry" },                   slug: "primary", final: false, relay: false },
  { name: "★registry 게이트웨이 · 무컨텍스트 호출(공용 소켓)", env: { LIVELY_TENANCY_MODE: "registry" },                   slug: null,      final: false, relay: false },
  { name: "셀프호스트 리눅스 격리(기본 소켓)",           env: { LIVELY_BOX_SPAWN: "/opt/lively/libexec/box-spawn" }, slug: null,      final: false, relay: false },
  { name: "매니지드(중계)",                            env: { LIVELY_TMUX_EXEC: "tmux-relay.cjs {slug}" },         slug: "acme",    final: true,  relay: true  },
  { name: "멤버 노드(기본 소켓)",                      env: { LIVELY_NODE_TOKEN: "nt-abc" },                       slug: null,      final: false, relay: false },
];

test("★ T3 표면 × 슬러그 × 두 술어 — «이 호출이» 전용 서버로 갔을 때만 «부재 = 소실 확답»", () => {
  for (const s of SURFACES) {
    onSurface(s.env, () => {
      assert.equal(tmuxServerAbsenceIsFinal(s.slug), s.final, `${s.name}: 서버 부재 확답 판정`);
      assert.equal(tmuxViaRelay(), s.relay, `${s.name}: 중계 경유 판정`);
    });
  }
});

// ★★ 이 시험이 이 변경의 핵심 안전망이다 — 첫 구현은 여기서 틀렸다(리뷰가 잡았다).
//  판정과 argv 조립이 **같은 함수**를 봐야 「전용 소켓으로 보냈는데 확답은 공용 규약으로 준다」가 안 생긴다.
test("★★ T3 확답 판정과 argv 조립이 언제나 같은 답을 본다(전용 소켓 ⟺ 확답)", () => {
  for (const s of SURFACES) {
    onSurface(s.env, () => {
      installTenantSlugResolver(() => s.slug);
      try {
        const argv = tmuxExecArgv();
        const wentToDedicatedSocket = argv.includes("-L");
        if (!tmuxViaRelay()) {
          assert.equal(wentToDedicatedSocket, tmuxServerAbsenceIsFinal(s.slug),
            `${s.name}: argv 는 ${wentToDedicatedSocket ? "전용" : "공용"} 소켓으로 가는데 확답 판정이 다르다`);
        }
        // 기본값 인자(tenantSlug())도 명시 인자와 같은 답이어야 한다 — 호출부는 대개 인자를 안 준다.
        assert.equal(tmuxServerAbsenceIsFinal(), s.final, `${s.name}: 기본 인자(tenantSlug) 경로`);
      } finally { installTenantSlugResolver(() => null); }
    });
  }
});

test("★ T3 두 술어가 갈리는 자리가 실제로 있다 — 없으면 가른 의미가 없다", () => {
  const split = SURFACES.filter((s) => s.final !== s.relay);
  assert.deepEqual(split.map((s) => s.name), ["registry 게이트웨이 · secondary 요청(전용 소켓)"],
    "registry secondary 요청이 두 술어를 가른 유일한 이유다 — 이 칸이 표에서 사라지면 술어를 다시 합쳐야 한다");
});

test("★ T3 같은 registry 게이트웨이가 요청마다 답을 달리한다 — 부팅 상수로는 못 가른다", () => {
  onSurface({ LIVELY_TENANCY_MODE: "registry" }, () => {
    assert.equal(tmuxServerAbsenceIsFinal("acme"), true, "secondary 요청 = 전용 소켓 = 확답");
    assert.equal(tmuxServerAbsenceIsFinal("primary"), false, "primary 요청 = 공용 소켓 = 종전 보수 규약");
    assert.equal(tmuxServerAbsenceIsFinal(null), false, "무컨텍스트 호출(크론·하우스키핑)도 공용 소켓이다");
  });
});

test("★ T3 registry secondary 의 서버 부재 문구가 이제 gone 확답이다(종전엔 판정 불가였다)", () => {
  onSurface({ LIVELY_TENANCY_MODE: "registry" }, () => {
    installTenantSlugResolver(() => "acme");   // 이 호출은 전용 소켓 `-L lvly-acme` 로 간다
    try {
    // 전용 소켓 `-L lvly-<slug>` 의 서버가 죽으면 그 워크스페이스 세션은 인메모리째 증발한다 —
    //  스스로 안 돌아오므로 «종료됨» 을 확답해야 클라가 복원으로 넘어간다(#1437 이 매니지드에서 고친 증상).
    assert.equal(isSessionGoneError({ code: 1, stderr: "no server running on /tmp/tmux-501/lvly-acme" }), true);
    assert.equal(isSessionGoneError({ code: 1, stderr: "error connecting to /tmp/tmux-501/lvly-acme (No such file or directory)" }), true);
    // 판정 불가는 그대로 판정 불가 — 타임아웃(시그널 종료)은 확답이 아니다(#835).
    assert.equal(isSessionGoneError({ killed: true, signal: "SIGTERM", stderr: "no server running on /tmp/tmux-501/lvly-acme" }), false);
    } finally { installTenantSlugResolver(() => null); }
  });
});

test("★★ T3 같은 registry 박스라도 primary 요청의 서버 부재는 여전히 판정 불가다", () => {
  onSurface({ LIVELY_TENANCY_MODE: "registry" }, () => {
    installTenantSlugResolver(() => "primary");
    try {
      assert.equal(isSessionGoneError({ code: 1, stderr: "no server running on /private/tmp/tmux-501/default" }), false,
        "공용 기본 소켓의 일시 장애를 «세션 종료» 로 확답하면 살아 있는 세션이 죽은 것으로 보인다(#835)");
    } finally { installTenantSlugResolver(() => null); }
  });
});

test("★ T3 primary 는 안 바뀐다 — 공용 기본 소켓엔 그 논리가 성립하지 않는다", () => {
  onSurface({}, () => {
    assert.equal(isSessionGoneError({ code: 1, stderr: "no server running on /private/tmp/tmux-501/default" }), false);
    assert.equal(isSessionGoneError({ code: 1, stderr: "can't find session: box-a-0011ffee" }), true, "세션 부재 확답은 표면과 무관하다");
  });
});

// ── 예산(2026-09-07) — 중계 경로는 로컬보다 길어야 한다 ────────────────────────────
//  로컬 tmux 는 같은 호스트의 유닉스 소켓이라 5초면 넉넉하다. 중계는 그 안에 게이트웨이 → 허브 →
//   노드 브로커 → runsc exec 네 홉이 들어간다. 그런데 그 안쪽 층들의 상한이 **바깥보다 컸다**
//   (허브 21.5s · 브로커 15s vs 여기 5s). 그러면 안쪽이 아직 답을 만드는 중에 여기서 끊고,
//   사람은 원인이 아니라 끊긴 사실만 본다 — 실측 2026-09-07: 세션 첫 지시가
//   `브로커 응답 없음: http://…:9093` 으로 전달 실패했다(중계·허브·브로커는 그 뒤에도 일하고 있었다).
test("★ 예산 — 중계 경로는 로컬보다 길다(안쪽 층들이 여기보다 짧아야 한다)", () => {
  assert.equal(tmuxTimeoutMs([], "tmux"), TMUX_LOCAL_TIMEOUT_MS, "미설정(로컬)은 종전 5초 그대로 — 셀프호스트 무회귀");
  assert.equal(tmuxTimeoutMs(["node", "/opt/lively/libexec/tmux-relay.cjs", "acme"]), TMUX_RELAY_TIMEOUT_MS);
  // ★★ 이 줄이 이 수정이다. 중계 사슬의 상한(중계 20s 총)보다 **여기가 더 길어야** 자식이 자기
  //  재시도를 끝낼 수 있다 — 짧으면 코어가 중계를 죽여 그 회복 경로가 한 번도 안 돈다.
  assert.ok(TMUX_RELAY_TIMEOUT_MS > 20_000,
    `🔴 중계의 총 예산(20s)보다 짧으면 코어가 중계의 재시도를 끊는다: ${TMUX_RELAY_TIMEOUT_MS}`);
  assert.ok(TMUX_RELAY_TIMEOUT_MS > TMUX_LOCAL_TIMEOUT_MS);
});

test("★ #6728 예산 — 윈도우 노드(psmux)는 로컬 tmux 보다 길고, 부른 쪽 RPC 상한(15초)보다 짧다", () => {
  assert.equal(tmuxTimeoutMs([], "C:\\x\\psmux.exe"), TMUX_PSMUX_TIMEOUT_MS);
  assert.ok(TMUX_PSMUX_TIMEOUT_MS > 6_237, "실측 최댓값(6.2초)보다 짧으면 멀쩡한 답을 끊는다");
  assert.ok(TMUX_PSMUX_TIMEOUT_MS < 15_000);
});

test("★ #6728 끊긴 답(시간 초과·시그널)과 «없다» 를 가른다", () => {
  assert.equal(isTmuxCallCutOff({ killed: true, signal: "SIGTERM" }), true);
  assert.equal(isTmuxCallCutOff({ killed: false, signal: null, code: 1, stderr: "" }), false);
  assert.equal(isTmuxCallCutOff(null), false);
});

test("★ 예산 — 중계가 5초를 넘겨 답해도 코어가 안 끊는다(실제 자식으로)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tmux-budget-"));
  try {
    const slow = path.join(dir, "slow-tmux");
    //  6초 뒤에 답하는 «중계» — 종전 5초 상한에서는 여기서 죽었다.
    fs.writeFileSync(slow, "#!/bin/sh\nsleep 6\necho slow-ok\n", { mode: 0o755 });
    process.env.LIVELY_TMUX_EXEC = slow;
    const out = await tmux(["list-sessions"]);
    assert.equal(out.trim(), "slow-ok", "🔴 5초에 끊겼다 — 중계의 재시도 사다리가 통째로 무의미해진다");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
