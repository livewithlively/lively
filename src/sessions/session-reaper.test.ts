// idle 세션 회수 결정 로직 테스트 (#1059 F) — 정당 세션 오kill 금지 안전 불변식(#687 교훈)이 핵심.
//  주입 seam(deps)으로 tmux·DB 없이 결정만 검증한다. 엣지 표(스크래치패드 spec.md)의 모든 행 = 시나리오.
import assert from "node:assert/strict";
import { reapIdleSessions, reapPressureSessions, resetPressureSweepDebounce, liveJobsFromView, resolveLiveJobs, resolveJobVerdicts, resolveContainerJobVerdicts, containerLiveJobs, UNKNOWN_HOLD_TICKS, CONTAINER_PROBE_CONCURRENCY } from "./session-reaper.js";
import type { ProcEntry } from "./session-rss.js";
import { invalidateSessionReclaimPolicyCache, type SessionReclaimPolicy } from "./session-reclaim-policy.js";
import type { SessionInfo } from "../terminal/terminal-sessions.js";
import type { TenantContext } from "../org/tenant-context.js";

const NOW_SEC = 1_000_000;
const now = (): number => NOW_SEC * 1000;
const TTL = 60;                       // 분
const CUTOFF = NOW_SEC - TTL * 60;    // 996400 — idleSince ≤ cutoff 면 회수

function sess(over: Partial<SessionInfo> = {}): SessionInfo {
  return {
    id: "box-u-1", label: "l", harness: "claude", dir: "/d", autoApprove: false,
    owner: "u", owned: true, created: NOW_SEC, attached: false, invites: [], flags: {},
    agentState: "offline", lastActive: undefined, ...over,
  };
}

// ── 유휴 축 harness ──
//  ⚠ **압박 관련 주입이 하나도 없다**(#2509). 이 함수는 이제 `/proc` 을 아예 안 읽는다 — 그래서
//   "평시엔 점유를 재지 않는다" 같은 성질이 시험이 아니라 **타입으로** 보장된다(그런 seam 자체가 없다).
async function run(opts: {
  ttl?: number; live?: SessionInfo[]; states?: Array<{ id: string }>;
  managed?: Array<string | null>; reapThrows?: Set<string>;
  // #2148 attach 전용 TTL — 미지정이면 '그 필드가 아예 없는 구 정책'(=종전 동작: attach 무기한 존중)
  attachIdle?: number;
  // #3894 ③ 상한 — 미지정이면 '그 필드가 아예 없는 구 정책'(=종전 동작: ③ 무기한 존중)
  busyIdle?: number;
  // ⑥ 에 «작업이 도는 세션» 으로 답할 id(기본 없음)
  jobs?: ReadonlySet<string>;
  // #4697 T7 — 하네스 종료 규칙이 맡는 세션 판정. 안 주면 **기본 seam**(규칙 모듈)이 돈다 — 이 시험 면은 세션 컨테이너가 없어(셀프호스트) 빈 집합이다.
  stopRuleIds?: NonNullable<Parameters<typeof reapIdleSessions>[0]>["stopRuleIds"];
}): Promise<{ res: Awaited<ReturnType<typeof reapIdleSessions>>; reaped: string[] }> {
  const { ttl = TTL, live = [], states, managed = [], reapThrows = new Set<string>(), attachIdle, busyIdle, jobs = new Set<string>(), stopRuleIds } = opts;
  // ⑥(#2652) 기본 stub — **이 러너는 실제 tmux·/proc 를 만지지 않는다.** 안 주면 기본 구현이 진짜
  //  `tmux list-panes` 를 부르고, tmux 가 없는 면(CI 리눅스 러너)에선 «못 봤다»로 후보를 전부 보호해
  //  이 파일의 회수 단언이 통째로 뒤집힌다. ⑥ 자체의 검증은 아래 D1·D2·D7 이 seam 을 직접 주입해 한다.
  invalidateSessionReclaimPolicyCache(); // 시나리오마다 다른 ttl 을 쓰므로 30초 정책 캐시를 비운다(프로덕션은 tick 마다 갱신)
  const reaped: string[] = [];
  const res = await reapIdleSessions({
    loadPolicy: async () => ({
      idle_ttl_minutes: ttl,
      ...(attachIdle === undefined ? {} : { attach_idle_minutes: attachIdle }),
      ...(busyIdle === undefined ? {} : { busy_idle_minutes: busyIdle }),
    }),
    listLive: async () => live,
    listStates: async () => states ?? live.map((s) => ({ id: s.id })), // 기본: 라이브 전부 desired-state 있음
    listManaged: async () => managed.map((id) => ({ session_id: id })),
    reap: async (id: string) => { if (reapThrows.has(id)) throw new Error("boom"); reaped.push(id); },
    liveJobs: async (ids) => new Set([...ids].filter((id) => jobs.has(id))),
    ...(stopRuleIds ? { stopRuleIds } : {}),
    now,
  });
  return { res, reaped };
}

// #1 ttl=0(끔) — 낡고 idle 해도 회수 0
{
  const { res, reaped } = await run({ ttl: 0, live: [sess({ lastActive: 1 })] });
  assert.equal(res.enabled, false, "ttl=0 이면 disabled");
  assert.deepEqual(reaped, [], "회수 끔이면 아무것도 안 죽인다");
}

// #2 happy — 회수됨
{
  const { reaped } = await run({ live: [sess({ id: "box-u-old", lastActive: CUTOFF - 100 })] });
  assert.deepEqual(reaped, ["box-u-old"], "idle·복원가능·비managed·비attached·낡음 → 회수");
}

// #3 managed 제외 (불변식①)
{
  const { reaped } = await run({ live: [sess({ id: "box-u-m", lastActive: CUTOFF - 100 })], managed: ["box-u-m"] });
  assert.deepEqual(reaped, [], "managed 는 keep-alive 소유 → 회수 안 함");
}

// #4 desired-state 없음 → skip (불변식④ 회수 ⊆ 복원가능)
{
  const { reaped } = await run({ live: [sess({ id: "box-u-ns", lastActive: CUTOFF - 100 })], states: [] });
  assert.deepEqual(reaped, [], "복원 불가(레코드 없음) 세션은 회수하지 않는다");
}

// #5 attached → skip (불변식②)
{
  const { reaped } = await run({ live: [sess({ id: "box-u-a", lastActive: CUTOFF - 100, attached: true })] });
  assert.deepEqual(reaped, [], "누가 보는 중이면 회수 안 함");
}

// #6/#7 busy/waiting → skip (불변식③)
{
  const busy = await run({ live: [sess({ id: "box-u-b", lastActive: CUTOFF - 100, agentState: "busy" })] });
  assert.deepEqual(busy.reaped, [], "작업 중(busy) 회수 안 함");
  const waiting = await run({ live: [sess({ id: "box-u-w", lastActive: CUTOFF - 100, agentState: "waiting" })] });
  assert.deepEqual(waiting.reaped, [], "승인/선택 대기(waiting) 회수 안 함");
}

// #8 최근 lastActive → skip (불변식⑤)
{
  const { reaped } = await run({ live: [sess({ id: "box-u-r", lastActive: CUTOFF + 100 })] });
  assert.deepEqual(reaped, [], "TTL 이내(최근 작업)면 보존");
}

// #9 lastActive 없음 + created 최근 → skip (created 폴백)
{
  const { reaped } = await run({ live: [sess({ id: "box-u-cr", lastActive: undefined, created: CUTOFF + 100 })] });
  assert.deepEqual(reaped, [], "작업 이력 없으면 created 로 판정 — 최근 생성이면 보존");
}

// #10 lastActive 없음 + created 낡음 → 회수
{
  const { reaped } = await run({ live: [sess({ id: "box-u-co", lastActive: undefined, created: CUTOFF - 100 })] });
  assert.deepEqual(reaped, ["box-u-co"], "작업 이력 없고 오래 전 생성 → 회수");
}

// #11 lastActive·created 둘 다 0/부재 → skip (미상은 안전하게 보존)
{
  const { reaped } = await run({ live: [sess({ id: "box-u-z", lastActive: undefined, created: 0 })] });
  assert.deepEqual(reaped, [], "idle 기준 미상이면 보존(오kill 금지)");
}

// #12 경계: idleSince == cutoff → 회수(> cutoff 아님)
{
  const { reaped } = await run({ live: [sess({ id: "box-u-eq", lastActive: CUTOFF })] });
  assert.deepEqual(reaped, ["box-u-eq"], "정확히 TTL 경과(==cutoff) → 회수");
}

// #13 경계: idleSince == cutoff+1 → skip(막 TTL 안쪽)
{
  const { reaped } = await run({ live: [sess({ id: "box-u-p1", lastActive: CUTOFF + 1 })] });
  assert.deepEqual(reaped, [], "cutoff+1(막 TTL 안쪽) → 보존");
}

// #14 reap() 하나 throw → 그 세션만 skip, 나머지 계속
{
  const { res, reaped } = await run({
    live: [sess({ id: "box-u-t1", lastActive: CUTOFF - 100 }), sess({ id: "box-u-t2", lastActive: CUTOFF - 100 })],
    reapThrows: new Set(["box-u-t1"]),
  });
  assert.deepEqual(reaped, ["box-u-t2"], "한 세션 회수 실패가 다른 세션 회수를 막지 않는다");
  assert.ok(res.skipped >= 1, "실패는 skipped 로 집계");
}

// #15 혼합 다수 — 회수대상만 회수
{
  const live = [
    sess({ id: "reap-1", lastActive: CUTOFF - 100 }),
    sess({ id: "skip-managed", lastActive: CUTOFF - 100 }),
    sess({ id: "skip-attached", lastActive: CUTOFF - 100, attached: true }),
    sess({ id: "skip-busy", lastActive: CUTOFF - 100, agentState: "busy" }),
    sess({ id: "skip-recent", lastActive: CUTOFF + 500 }),
    sess({ id: "reap-2", lastActive: undefined, created: CUTOFF - 100 }),
    sess({ id: "skip-nostate", lastActive: CUTOFF - 100 }),
  ];
  const states = live.filter((s) => s.id !== "skip-nostate").map((s) => ({ id: s.id }));
  const { reaped } = await run({ live, states, managed: ["skip-managed"] });
  assert.deepEqual(reaped.sort(), ["reap-1", "reap-2"], "회수 대상 2개만 정확히 회수");
}

// 새 변수 엣지: managedIds 에 null/빈 session_id 섞여도 무해(필터링)
{
  const { reaped } = await run({ live: [sess({ id: "box-u-ok", lastActive: CUTOFF - 100 })], managed: [null, "", "other"] });
  assert.deepEqual(reaped, ["box-u-ok"], "null/빈 managed session_id 는 필터링돼 회수를 막지 않는다");
}

// ── lastAttached(마지막 열람)도 idle 판정에 들어간다 — 2026-07-28 실측 사고 회귀락 ──────────────
// 사고: VPN 이 끊겨 attached=0 이 된 순간, **42분 전까지 보고 있던 세션**이 회수됐다. 그 세션은 대화만 하고 있어
//  busy 로 관측된 적이 오래됐고(lastActive 149시간 전), 셸 세션은 busy 관측이 아예 없어 lastActive 가 영원히 없다
//  (셸 안에서 `lively run` 으로 AI 를 돌리는 실제 사용 패턴). attached 는 '지금 보는 중'만 말하므로, 네트워크가
//  잠깐 끊긴 것과 진짜 방치를 가르는 신호는 lastAttached 뿐이다.
{
  const { reaped } = await run({ live: [sess({ id: "seen-recently", lastActive: CUTOFF - 100, lastAttached: CUTOFF + 500 })] });
  assert.deepEqual(reaped, [], "작업은 낡았지만 방금까지 열람 중이었으면 보존한다(VPN 끊김 회수 사고)");
}
{
  // 셸 세션 패턴: lastActive 가 아예 없고 created 는 아주 낡음 — lastAttached 만이 보호 신호다.
  const { reaped } = await run({ live: [sess({ id: "shell-cli", harness: "shell", lastActive: undefined, created: CUTOFF - 100_000, lastAttached: CUTOFF + 500 })] });
  assert.deepEqual(reaped, [], "셸 세션(작업 기록 없음)도 방금 열람했으면 보존");
}
{
  // 반대 방향 — 세 축 전부 낡으면 회수해야 한다(브레이크가 기능을 죽이지 않는지).
  const { reaped } = await run({ live: [sess({ id: "truly-idle", lastActive: CUTOFF - 100, lastAttached: CUTOFF - 50, created: CUTOFF - 200 })] });
  assert.deepEqual(reaped, ["truly-idle"], "작업·열람·생성 전부 TTL 밖이면 회수한다");
}
{
  // lastAttached 만 있고 낡은 경우(탭을 닫은 지 오래) → 회수 대상.
  const { reaped } = await run({ live: [sess({ id: "closed-long-ago", lastActive: undefined, created: CUTOFF - 999, lastAttached: CUTOFF - 10 })] });
  assert.deepEqual(reaped, ["closed-long-ago"], "오래 전에 닫은 세션은 회수한다");
}

// ── 관측성: 이유별 skip 카운트가 정확해야 로그로 진단이 된다 ──────────────────────────
// 실측(2026-07-28): 고객사 A에서 F 를 켰는데 회수가 0건이었고 로그가 침묵해 원인을 박스에서 추측으로 팠다.
//  이 카운트(특히 noState)가 곧 "백필이 필요하다"는 신호다 — 값이 틀리면 진단이 엉뚱한 곳을 가리킨다.
{
  const live = [
    sess({ id: "reap-me", lastActive: CUTOFF - 100 }),
    sess({ id: "s-managed", lastActive: CUTOFF - 100 }),
    sess({ id: "s-attached", lastActive: CUTOFF - 100, attached: true }),
    sess({ id: "s-busy", lastActive: CUTOFF - 100, agentState: "busy" }),
    sess({ id: "s-nostate", lastActive: CUTOFF - 100 }),
    sess({ id: "s-recent", lastActive: CUTOFF + 500 }),
  ];
  const states = live.filter((s) => s.id !== "s-nostate").map((s) => ({ id: s.id }));
  const { res, reaped } = await run({ live, states, managed: ["s-managed"] });
  assert.deepEqual(reaped, ["reap-me"]);
  assert.deepEqual(res.skipReasons, { managed: 1, noState: 1, attached: 1, working: 1, recent: 1, failed: 0, target: 0, cap: 0, jobs: 0, unobserved: 0, stopRule: 0, jobsUnknown: 0 },
    "skip 사유별 카운트가 정확해야 한다(noState 가 크면 백필 필요 신호). target·cap 은 압박 회수 전용이라 평시엔 0"
    + " · jobs 는 ⑥ 전용(여기선 프로브 미주입 = 기본 구현이 tmux 를 못 봐 0)");
}

// ── 접속 없이 도는 세션(크론·빌드) 보호 — 2026-07-28 상민님 지적 ──────────────────────────
// agentState 는 attached==0 이면 busy 여도 offline 이다(탭=온라인 규칙). 그 값만 보면 **아무도 안 붙은 채
//  크론이 claude 를 돌리는 세션이 '작업 중'으로 안 잡혀** 회수된다. lastActive 는 5분 폴링 스냅샷에 의존해
//  짧은 작업을 놓치므로 보호가 얇다 → attach 무관 신호(working)를 직접 본다.
{
  const { reaped } = await run({ live: [sess({ id: "cron-running", lastActive: CUTOFF - 100, attached: false, agentState: "offline", working: true })] });
  assert.deepEqual(reaped, [], "접속 없이 도는 세션(working)은 회수하지 않는다 — agentState 가 offline 이어도");
}
{
  // 반대: 안 도는 세션은 종전대로 회수(보호가 기능을 죽이지 않는지).
  const { reaped } = await run({ live: [sess({ id: "not-running", lastActive: CUTOFF - 100, working: false })] });
  assert.deepEqual(reaped, ["not-running"], "working=false 면 종전대로 회수");
}

// ── 평시 회수 순서 — 오래 idle 인 것부터(점유 무관) ────────────────────────────────
//  ⓘ 종전 P12 는 "평시엔 점유를 재지 않는다"를 rssCalls==0 으로 쟀다. 이제 유휴 축엔 **점유 seam 자체가 없어**
//   그 성질이 타입으로 보장된다 — 남은 것은 순서뿐이라 여기서 그것만 못 박는다.
const P_TTL = 1440;                                  // 평시 기준(분)
{
  const live = [
    sess({ id: "newer", lastActive: NOW_SEC - P_TTL * 60 - 100 }),
    sess({ id: "older", lastActive: NOW_SEC - P_TTL * 60 - 9000 }),
  ];
  const { reaped } = await run({ ttl: P_TTL, live });
  assert.deepEqual(reaped, ["older", "newer"], "평시는 오래 idle 인 것부터");
}

// ── 탭 없이 승인 대기 중인 세션 보호(#1221) ────────────────────────────────────────────
// working 을 넣을 때 busy 만 구제하고 waiting 은 남겨 뒀다: agentState 는 attached==0 이면 waiting 도 offline 으로
//  덮으므로, **탭을 닫아 둔 채 승인 다이얼로그가 떠 있는 세션**은 어떤 보호에도 안 걸려 회수 대상이었다.
//  그걸 죽이면 사람이 내리려던 결정이 통째로 사라진다(되돌릴 수 없다) — busy 와 같은 등급의 보호가 맞다.
{
  const { reaped } = await run({ live: [sess({ id: "await-approval", lastActive: CUTOFF - 100, attached: false, agentState: "offline", working: false, awaiting: true })] });
  assert.deepEqual(reaped, [], "탭 없이 승인 대기 중인 세션은 회수하지 않는다 — agentState 가 offline 이어도");
}

// ── #2148 세션 단위 attach TTL ────────────────────────────────────────────────
// attach 는 '지금 보는 중'을 뜻하지만 그 신호가 거짓일 수 있다 — 원격 tmux 에서 재연결 잔재가 쌓이면
//  attached>0 이 영구히 참이 되어 회수가 영영 멈춘다(2026-08-27 실측: 세션당 유령 6~7개).
//  아래 표는 스크래치패드 spec-attach.md 의 6~15행이다.
const ATT = 180;                       // attach TTL(분)
const ATT_CUT = NOW_SEC - ATT * 60;    // 이 시각 이하로 유휴면 attach 여도 회수 대상

// #6 attachTtl 미설정(구 정책) — 아무리 오래 유휴여도 종전대로 무기한 존중
{
  const { reaped, res } = await run({ live: [sess({ id: "ghost", attached: true, lastActive: 1 })] });
  assert.deepEqual(reaped, [], "attach TTL 이 없으면 attached 는 무기한 존중(무회귀)");
  assert.equal(res.skipReasons?.attached, 1);
}

// #7 attach TTL 미달 — 아직 존중
{
  const { reaped, res } = await run({ attachIdle: ATT, live: [sess({ id: "recent", attached: true, lastActive: ATT_CUT + 60 })] });
  assert.deepEqual(reaped, [], "attach TTL 미달이면 보류");
  assert.equal(res.skipReasons?.attached, 1);
}

// #8 attach TTL 초과 + 기본 TTL 도 초과 → 회수
{
  const { reaped } = await run({ attachIdle: ATT, live: [sess({ id: "stale", attached: true, lastActive: ATT_CUT - 60 })] });
  assert.deepEqual(reaped, ["stale"], "attach TTL 을 넘긴 attach 는 존중하지 않는다");
}

// #9 attach TTL 초과여도 **작업 중이면 보류** — attach TTL 은 ②의 예외를 열 뿐, ③은 못 연다
{
  const { reaped, res } = await run({ attachIdle: ATT, live: [sess({ id: "busy", attached: true, working: true, lastActive: ATT_CUT - 60 })] });
  assert.deepEqual(reaped, [], "작업 중은 attach TTL 과 무관하게 보호");
  assert.equal(res.skipReasons?.working, 1);
}

// #10 복원 불가(desired-state 없음)면 보류 — 회수 ⊆ 복원가능 불변식은 못 연다
{
  const { reaped, res } = await run({ attachIdle: ATT, states: [], live: [sess({ id: "nostate", attached: true, lastActive: ATT_CUT - 60 })] });
  assert.deepEqual(reaped, [], "복원 불가 세션은 attach TTL 과 무관하게 보호");
  assert.equal(res.skipReasons?.noState, 1);
}

// #11 managed(상시)면 보류
{
  const { reaped, res } = await run({ attachIdle: ATT, managed: ["mg"], live: [sess({ id: "mg", attached: true, lastActive: ATT_CUT - 60 })] });
  assert.deepEqual(reaped, [], "managed 는 attach TTL 과 무관하게 보호");
  assert.equal(res.skipReasons?.managed, 1);
}

// #12 ★ attach TTL 은 넘겼지만 **기본 TTL 미달** — attach TTL 은 ②를 열 뿐 ⑤를 대신하지 않는다
//  (attachTtl 을 기본 TTL 보다 짧게 잘못 잡았을 때의 역전을 여기서 못박는다)
{
  const shortAttach = 1;   // 1분 — 기본 TTL(60분)보다 짧다
  const { reaped, res } = await run({ attachIdle: shortAttach, live: [sess({ id: "fresh", attached: true, lastActive: NOW_SEC - 5 * 60 })] });
  assert.deepEqual(reaped, [], "기본 TTL 미달이면 attach TTL 을 넘겨도 회수하지 않는다");
  assert.equal(res.skipReasons?.recent, 1);
}

// #13 미접속 세션은 attach TTL 과 무관하게 종전대로 기본 TTL 로 판정
{
  const { reaped } = await run({ attachIdle: ATT, live: [sess({ id: "det", attached: false, lastActive: CUTOFF - 10 })] });
  assert.deepEqual(reaped, ["det"], "미접속은 종전대로 기본 TTL 로 회수");
}

// #14 경계 — 유휴가 정확히 attach TTL 이면 회수(이상이면 통과)
{
  const { reaped } = await run({ attachIdle: ATT, live: [sess({ id: "edge", attached: true, lastActive: ATT_CUT })] });
  assert.deepEqual(reaped, ["edge"], "유휴 == attach TTL 은 회수 대상(경계 포함)");
}

// #15 ★ 활동 신호가 하나도 없으면 보류 — 모르면 안 죽인다
//  (lastActive·lastAttached·created 가 전부 비면 유휴를 계산할 수 없다. 그때 attach 를 깨면
//   '방금 뜬 세션'을 걷을 수 있다.)
{
  const { reaped, res } = await run({ attachIdle: ATT, live: [sess({ id: "unknown", attached: true, created: 0, lastActive: undefined, lastAttached: undefined })] });
  assert.deepEqual(reaped, [], "활동 신호가 없으면 attach 를 깨지 않는다");
  assert.equal(res.skipReasons?.attached, 1);
}

// ── #3894 ③ 보호의 상한(busy_idle_minutes) ─────────────────────────────────────────────
// ③(작업 중·승인 대기)에는 끝이 없었다. 실측 2026-09-11 lively-46e3: 승인 대기로 159~218분 방치된 세션 둘,
//  26시간째 working 인 AI 로그인 자리 셋이 어느 경로로도 안 걷혔다. 표는 스크래치패드 spec.md 의 B1~B21 이다.
//  ★ 이 표의 심장은 B7·B8·B11(시계)과 B12(하네스가 말하는 작업은 안 건드린다)다 — 셸 추정 작업은 관측할 때마다
//   lastActive 를 지금으로 밀어 올리므로, idleSince 로 재는 구현은 B7·B8·B11 에서 빨간불이 나야 한다.
const BUSY = 240;                         // ③ 상한(분)
const BUSY_CUT = NOW_SEC - BUSY * 60;     // 이 시각 이하로 사람이 안 봤으면 ③ 을 존중하지 않는다
const ANCIENT = 1;                        // 아주 낡은 시각(epoch 1초)
/** 셸 세션의 pane 포그라운드 추정 작업(AI 로그인 자리 모양) — lastActive 는 방금 밀려 올라가 있다. */
const paneWork = (over: Partial<SessionInfo>): SessionInfo =>
  sess({ harness: "shell", agentState: "shell", working: true, lastActive: NOW_SEC, created: ANCIENT, ...over });
/** 탭 없이 승인 대기(하네스 보고 없음) — lastActive 는 대기가 시작된 뒤로 안 움직인다. */
const waitingSess = (over: Partial<SessionInfo>): SessionInfo =>
  sess({ agentState: "offline", working: false, awaiting: true, created: ANCIENT, ...over });

// B1 상한 필드 부재(구 정책) — 종전대로 무기한 존중
{
  const { reaped, res } = await run({ live: [waitingSess({ id: "b1", lastActive: ANCIENT, lastAttached: ANCIENT })] });
  assert.deepEqual(reaped, [], "B1 상한이 없으면 승인 대기는 무기한 존중(무회귀)");
  assert.equal(res.skipReasons?.working, 1);
}
// B2 상한 0 — 끔
{
  const { reaped, res } = await run({ busyIdle: 0, live: [paneWork({ id: "b2", lastAttached: ANCIENT })] });
  assert.deepEqual(reaped, [], "B2 상한 0 이면 셸 작업도 무기한 존중(무회귀)");
  assert.equal(res.skipReasons?.working, 1);
}
// B3 승인 대기 · 상한 안
{
  const { reaped, res } = await run({ busyIdle: BUSY, live: [waitingSess({ id: "b3", lastAttached: BUSY_CUT + 60 })] });
  assert.deepEqual(reaped, [], "B3 사람이 본 지 상한 안이면 승인 대기를 존중");
  assert.equal(res.skipReasons?.working, 1);
}
// B4 승인 대기 · 상한 밖
{
  const { reaped } = await run({ busyIdle: BUSY, live: [waitingSess({ id: "b4", lastAttached: BUSY_CUT - 60 })] });
  assert.deepEqual(reaped, ["b4"], "B4 상한을 넘겨 방치된 승인 대기는 회수 후보가 된다");
}
// B5·B6 경계 — 정확히 상한이면 회수, 1초 안쪽이면 존중
{
  const eq = await run({ busyIdle: BUSY, live: [waitingSess({ id: "b5", lastAttached: BUSY_CUT })] });
  assert.deepEqual(eq.reaped, ["b5"], "B5 방치 == 상한은 회수(경계 포함)");
  const in1 = await run({ busyIdle: BUSY, live: [waitingSess({ id: "b6", lastAttached: BUSY_CUT + 1 })] });
  assert.deepEqual(in1.reaped, [], "B6 상한 1초 안쪽은 존중");
}
// B7 ★ 셸 추정 작업 — lastActive 가 방금이어도 사람이 안 본 지 상한 밖이면 회수(AI 로그인 자리 c0d69d9d 모양)
{
  const { reaped } = await run({ busyIdle: BUSY, live: [paneWork({ id: "b7", lastAttached: BUSY_CUT - 60 })] });
  assert.deepEqual(reaped, ["b7"], "B7 셸 추정 작업은 스스로 민 lastActive 가 아니라 마지막 열람으로 잰다");
}
// B8 ★ 셸 추정 작업 · 한 번도 안 봤다 → 생성 시각으로 잰다(AI 로그인 자리 3b7968ea·7108971d 모양)
{
  const { reaped } = await run({ busyIdle: BUSY, live: [paneWork({ id: "b8", created: BUSY_CUT - 60 })] });
  assert.deepEqual(reaped, ["b8"], "B8 열람 기록이 없으면 생성 시각이 시계다");
}
// B9 셸 추정 작업 · 한 번도 안 봤지만 막 생겼다
{
  const { reaped, res } = await run({ busyIdle: BUSY, live: [paneWork({ id: "b9", created: BUSY_CUT + 60 })] });
  assert.deepEqual(reaped, [], "B9 생긴 지 상한 안이면 존중");
  assert.equal(res.skipReasons?.working, 1);
}
// B10 셸 추정 작업 · 탭 붙은 건 오래지만 화면을 최근에 봤다(lastViewed)
{
  const { reaped, res } = await run({ busyIdle: BUSY, live: [paneWork({ id: "b10", lastAttached: ANCIENT, lastViewed: BUSY_CUT + 60 })] });
  assert.deepEqual(reaped, [], "B10 화면 열람(lastViewed)도 사람 신호다");
  assert.equal(res.skipReasons?.working, 1);
}
// B11 ★ AI 가 없다고 판정된(exited) 세션의 working — 이것도 pane 추정뿐이다(39d499af 모양)
{
  const { reaped } = await run({ busyIdle: BUSY, live: [sess({ id: "b11", harness: "claude", agentState: "exited", working: true, lastActive: NOW_SEC, lastAttached: BUSY_CUT - 60, created: ANCIENT })] });
  assert.deepEqual(reaped, ["b11"], "B11 exited 의 working 은 셸 추정과 같은 시계로 잰다");
}
// B12 ★ 하네스가 말하는 작업 중 — 모든 시계가 아주 낡아도 상한과 무관하게 존중(크론·위탁 워커는 아무도 안 본다)
{
  const { reaped, res } = await run({ busyIdle: BUSY, live: [sess({ id: "b12", harness: "claude", agentState: "offline", working: true, lastActive: ANCIENT, lastAttached: ANCIENT, created: ANCIENT })] });
  assert.deepEqual(reaped, [], "B12 스피너·훅이 말하는 작업 중에는 상한이 안 선다");
  assert.equal(res.skipReasons?.working, 1);
}
// B13 하네스 작업 중 + 승인 대기 동시 — 작업 증거가 이긴다
{
  const { reaped, res } = await run({ busyIdle: BUSY, live: [sess({ id: "b13", agentState: "offline", working: true, awaiting: true, lastActive: ANCIENT, lastAttached: ANCIENT, created: ANCIENT })] });
  assert.deepEqual(reaped, [], "B13 작업 증거가 있으면 승인 대기가 겹쳐도 존중");
  assert.equal(res.skipReasons?.working, 1);
}
// B14 agentState=busy(working 필드 없는 구 행) — 하네스 작업으로 본다
{
  const { reaped, res } = await run({ busyIdle: BUSY, live: [sess({ id: "b14", agentState: "busy", working: undefined, lastActive: ANCIENT, created: ANCIENT })] });
  assert.deepEqual(reaped, [], "B14 agentState busy 는 상한과 무관하게 존중");
  assert.equal(res.skipReasons?.working, 1);
}
// B15 agentState=waiting(탭이 붙어 있다) — attach 상한·③ 상한 둘 다 넘으면 회수
{
  const { reaped } = await run({ attachIdle: ATT, busyIdle: BUSY, live: [sess({ id: "b15", attached: true, agentState: "waiting", lastActive: ANCIENT, lastAttached: ANCIENT, created: ANCIENT })] });
  assert.deepEqual(reaped, ["b15"], "B15 탭에 뜬 승인 대기도 두 상한을 다 넘으면 회수");
}
// B16 ★ 상한(1분)이 평시 TTL(60분)보다 짧게 잘못 잡혔다 — 상한은 ③ 을 열 뿐 ⑤ 를 대신하지 않는다
{
  const { reaped, res } = await run({ busyIdle: 1, live: [waitingSess({ id: "b16", lastAttached: NOW_SEC - 5 * 60 })] });
  assert.deepEqual(reaped, [], "B16 평시 TTL 미달이면 ③ 상한을 넘겨도 회수하지 않는다");
  assert.equal(res.skipReasons?.recent, 1);
  assert.equal(res.skipReasons?.working, 0);
}
// B17 시계가 전부 없다 — 모르면 안 죽인다
{
  const { reaped, res } = await run({ busyIdle: BUSY, live: [paneWork({ id: "b17", created: 0, lastAttached: undefined, lastViewed: undefined })] });
  assert.deepEqual(reaped, [], "B17 열람·생성 시각이 없으면 존중");
  assert.equal(res.skipReasons?.working, 1);
}
// B18 ★ 승인 대기가 막 시작됐다(lastActive 상한 안) — 사람이 오래 안 봤어도 존중(#1221 이 지키던 결정)
{
  const { reaped, res } = await run({ busyIdle: BUSY, live: [waitingSess({ id: "b18", lastActive: BUSY_CUT + 60, lastAttached: ANCIENT })] });
  assert.deepEqual(reaped, [], "B18 대기는 lastActive(일이 멈춘 시각)부터 잰다");
  assert.equal(res.skipReasons?.working, 1);
}
// B19 상한을 넘겨 온 세션이라도 ⑥(하네스가 띄운 작업)이 살아 있으면 존중
{
  const { reaped, res } = await run({ busyIdle: BUSY, jobs: new Set(["b19"]), live: [paneWork({ id: "b19", lastAttached: ANCIENT })] });
  assert.deepEqual(reaped, [], "B19 ⑥ 은 ③ 상한과 무관하게 그대로다");
  assert.equal(res.skipReasons?.jobs, 1);
}
// B21 상한을 넘긴 세션들의 순서 — 그 시계가 오래된 것부터(평시 순서 규약)
{
  const { reaped } = await run({
    busyIdle: BUSY,
    live: [
      paneWork({ id: "b21-newer", lastAttached: BUSY_CUT - 100 }),
      waitingSess({ id: "b21-older", lastAttached: BUSY_CUT - 9000 }),
    ],
  });
  assert.deepEqual(reaped, ["b21-older", "b21-newer"], "B21 사람이 안 본 지 오래된 것부터 걷는다");
}
// B27(#3894 적대검토 인접 결함) ★ 관측 못 한 행(observed:false)은 판정하지 않는다 — 보호 신호가 전부 기본값이다.
//  중계가 tmux 를 못 본 tick 엔 목록이 DB desired 행을 채운다. 그 행은 attached·working·awaiting 이 false 라, 판정하면
//  사람이 붙어 일하던 세션을 «아무도 없고 조용하다» 로 걷는다. 상한과 무관하게(켜져 있든 꺼져 있든) 남긴다.
{
  const live = [
    sess({ id: "b27-unobserved", observed: false, lastActive: CUTOFF - 100, created: ANCIENT }),
    sess({ id: "b27-observed", lastActive: CUTOFF - 100, created: ANCIENT }),
  ];
  const { reaped, res } = await run({ busyIdle: BUSY, live });
  assert.deepEqual(reaped, ["b27-observed"], "B27 관측 못 한 행은 걷지 않고, 관측된 행은 종전대로 걷는다");
  assert.equal(res.skipReasons?.unobserved, 1, "B27 남긴 사유가 unobserved 로 보인다(중계가 안 닿은 tick 의 관측창)");
  assert.equal(res.skipped, 1, "B27 skipped 합에도 들어간다");
}
// ── 목록이 출처를 실어 준 행(harnessWorking·paneWorking) — agentState 짐작보다 이게 정본이다 ──
//  적대검토가 잡은 자리: tmux `@box_harness` 가 빈 claude 세션은 AI 가 살아 있어도 exited·working 으로 보인다.
//  agentState 로만 가르면 그 AI 를 pane 추정으로 걷는다 — 목록이 옵션과 무관하게 잰 출처를 실으면 그걸 따른다.
// B22 ★ exited 로 보이지만 하네스가 작업 중이라고 말한다(옵션 빈 claude TUI) — 사람 신호가 아주 낡아도 존중
{
  const { reaped, res } = await run({ busyIdle: BUSY, live: [sess({ id: "b22", harness: "claude", agentState: "exited", working: true, harnessWorking: true, paneWorking: true, lastActive: NOW_SEC, lastAttached: ANCIENT, created: ANCIENT })] });
  assert.deepEqual(reaped, [], "B22 목록이 하네스 작업이라고 실었으면 agentState 가 exited 여도 상한이 안 선다");
  assert.equal(res.skipReasons?.working, 1);
}
// B23 셸 세션 안에서 `lively run` 으로 AI 를 돌린다 — 훅이 busy 를 보고하면 하네스 작업이다
{
  const { reaped, res } = await run({ busyIdle: BUSY, live: [paneWork({ id: "b23", harnessWorking: true, paneWorking: true, lastAttached: ANCIENT })] });
  assert.deepEqual(reaped, [], "B23 셸 안의 AI 가 스스로 말하면 존중");
  assert.equal(res.skipReasons?.working, 1);
}
// B24 목록이 실은 출처가 agentState 짐작을 이긴다 — offline 이어도 pane 추정뿐이라고 실었으면 상한이 선다
{
  const { reaped } = await run({ busyIdle: BUSY, live: [sess({ id: "b24", agentState: "offline", working: true, harnessWorking: false, paneWorking: true, lastActive: NOW_SEC, lastAttached: BUSY_CUT - 60, created: ANCIENT })] });
  assert.deepEqual(reaped, ["b24"], "B24 출처 필드가 있으면 그게 정본이다");
}
// B25 ★ 탭이 붙은(유령 포함) pane 추정 세션 — ② 가 스스로 민 lastActive 로 재면 ③ 까지 오지도 못한다(적대검토 지적)
{
  const on = await run({ attachIdle: ATT, busyIdle: BUSY, live: [paneWork({ id: "b25", attached: true, harnessWorking: false, paneWorking: true, lastAttached: ANCIENT })] });
  assert.deepEqual(on.reaped, ["b25"], "B25 상한이 켜져 있으면 ② 도 사람 신호로 잰다");
  const off = await run({ attachIdle: ATT, busyIdle: 0, live: [paneWork({ id: "b25-off", attached: true, harnessWorking: false, paneWorking: true, lastAttached: ANCIENT })] });
  assert.deepEqual(off.reaped, [], "B25 상한이 꺼져 있으면 ② 는 종전 그대로(무회귀)");
  assert.equal(off.res.skipReasons?.attached, 1, "B25 꺼져 있을 때 보류 사유도 종전 그대로 attached");
}
// B26 승인 대기인데 pane 추정이 lastActive 를 밀고 있다(app-server 대기 + 옵션 빈 pane 에서 뭔가 실행) — 그 값은 시계가 아니다
{
  const { reaped } = await run({ busyIdle: BUSY, live: [sess({ id: "b26", agentState: "waiting", working: false, awaiting: true, harnessWorking: false, paneWorking: true, lastActive: NOW_SEC, lastAttached: BUSY_CUT - 60, created: ANCIENT })] });
  assert.deepEqual(reaped, ["b26"], "B26 pane 추정이 민 lastActive 로는 승인 대기의 시계를 늘리지 않는다");
}

console.log("session-reaper(유휴 축): all passed");

// ══ 압박 축(전역) — reapPressureSessions ═══════════════════════════════════════════════
// 왜 이 축이 필요한가: 이 자리를 종전엔 earlyoom 이 맡았는데 그건 예고도 복원 신호도 없는 SIGTERM 이라
//  사용자 눈엔 세션이 그냥 사라진다. 게이트웨이가 **먼저** 같은 일을 하면 desired-state 가 보존돼 복원 가능하다.
// #2509 로 이 축은 **박스 전역**이 됐다 — 신호를 한 번 읽고 워크스페이스를 스스로 돈다. 그래서 표가 둘이다:
//  · P1~P13 — 종전 표 A(한 워크스페이스 안에서의 판정). 갈라도 그대로 성립해야 한다(무회귀).
//  · G1~G8  — 전역이 되면서 **새로 생긴** 질문(참가·순번·상한·여유·디바운스·컨텍스트).

const P_IDLE = 60;                                   // 압박 시 완화 기준(분)
const TWO_HOURS_AGO = NOW_SEC - 2 * 3600;            // 평시(1440분)로는 '최근' · 압박(60분)으로는 '낡음'
const pSess = (id: string): SessionInfo => sess({ id, lastActive: TWO_HOURS_AGO });

interface WsSpec {
  slug: string;
  policy?: Partial<SessionReclaimPolicy>;
  live?: SessionInfo[];
  states?: Array<{ id: string }>;
  managed?: Array<string | null>;
  rss?: Record<string, number>;
}

interface PressureOpts {
  /** 워크스페이스 목록. `null` = 레지스트리 없는 단일 테넌트 배포(종전 경로) — 그때는 `single` 을 쓴다. */
  workspaces?: WsSpec[] | null;
  single?: WsSpec;
  usedPct?: number; totalMb?: number;
  swapTotalMb?: number; swapFreeMb?: number;
  memThrows?: boolean; swapThrows?: boolean; procThrows?: boolean;
  reapThrows?: Set<string>;
  /** #4697 T7 — 하네스 종료 규칙이 맡는 세션(워크스페이스마다 불린다). 안 주면 기본 seam(셀프호스트 면 — 빈 집합). */
  stopRuleIds?: (live: ReadonlyArray<SessionInfo>, states: ReadonlyArray<unknown>, managedIds: ReadonlySet<string>, policy: SessionReclaimPolicy) => ReadonlySet<string>;
  /** ⑥ seam 이 받은 opts(축별 «판정 불가» 처분)를 적는 자리 */
  jobOpts?: Array<unknown>;
}

async function runPressure(opts: PressureOpts): Promise<{
  res: Awaited<ReturnType<typeof reapPressureSessions>>;
  reaped: string[]; liveCalls: string[]; procCalls: number;
}> {
  const { workspaces, single, usedPct = 0, totalMb = 1000, swapTotalMb = 0, swapFreeMb = 0,
    memThrows = false, swapThrows = false, procThrows = false, reapThrows = new Set<string>(), stopRuleIds, jobOpts } = opts;
  const single0: WsSpec = single ?? { slug: "(single)" };
  const list: WsSpec[] = workspaces === undefined || workspaces === null ? [single0] : workspaces;
  const bySlug = new Map(list.map((w) => [w.slug, w]));
  let current: WsSpec = list[0]!;
  const reaped: string[] = [];
  const liveCalls: string[] = [];
  let procCalls = 0;

  resetPressureSweepDebounce();   // 시나리오마다 새 tick 이다(프로덕션은 60초 잠금이 목적)

  const res = await reapPressureSessions({
    targets: async () => workspaces === null || workspaces === undefined
      ? null
      : list.map((w): TenantContext => ({ id: w.slug, slug: w.slug })),
    // ⚠ 실제 `withTenant` 는 테넌트 컨텍스트를 세워 정책 캐시(tenantTtlCache)가 워크스페이스마다 갈린다.
    //  여기 가짜 seam 은 컨텍스트를 안 세우므로 캐시 키가 전부 null 로 겹친다 — 첫 워크스페이스의 정책이
    //  30초 동안 나머지에 적용된다. 그래서 진입 때마다 비운다(**프로덕션 경로의 성질이 아니라 이 가짜의 성질**).
    within: async (t, fn) => {
      current = bySlug.get(t?.slug ?? single0.slug) ?? single0;
      invalidateSessionReclaimPolicyCache();
      return fn();
    },
    loadPolicy: async () => current.policy ?? {},
    listLive: async () => { liveCalls.push(current.slug); return current.live ?? []; },
    listStates: async () => current.states ?? (current.live ?? []).map((s) => ({ id: s.id })),
    listManaged: async () => (current.managed ?? []).map((id) => ({ session_id: id })),
    reap: async (id: string) => { if (reapThrows.has(id)) throw new Error("boom"); reaped.push(id); },
    now,
    memUsedPct: async () => { if (memThrows) throw new Error("meminfo 못 읽음"); return usedPct; },
    memTotal: () => totalMb,
    swapUsage: async () => { if (swapThrows) throw new Error("swap 못 읽음"); return swapTotalMb > 0 ? { totalMb: swapTotalMb, freeMb: swapFreeMb } : null; },
    procTable: async () => { procCalls++; if (procThrows) throw new Error("/proc 못 읽음"); return new Map(); },
    sessionRss: async () => new Map(Object.entries(current.rss ?? {})),
    liveJobs: async (_ids, _table, o) => { jobOpts?.push(o); return new Set<string>(); },   // ⑥ 기본 stub — 위 `run` 과 같은 이유(실 tmux 무접촉)
    ...(stopRuleIds ? { stopRuleIds: async (live, states, managedIds, policy) => stopRuleIds(live, states, managedIds, policy) } : {}),
  });
  return { res, reaped, liveCalls, procCalls };
}

/** 한 워크스페이스짜리 시나리오(종전 표 A) — 압박 정책을 그 한 곳에 준다. */
const one = (policy: Partial<SessionReclaimPolicy>, live: SessionInfo[], over: Partial<WsSpec> = {}): WsSpec =>
  ({ slug: "w1", policy, live, ...over });

// ── 표 A(무회귀) — 갈라도 한 워크스페이스 안의 판정은 그대로여야 한다 ──────────────────

// P1 — 임계 0(끔) + 사용률 99: 불참. **그 워크스페이스의 tmux 를 조회조차 하지 않는다**(끔은 완전히 꺼진 것).
//  ⓘ 종전엔 "메모리를 조회조차 안 한다"였는데, 전역이 되면서 메모리는 어차피 박스에서 한 번 읽는다.
//   같은 뜻의 더 강한 성질이 **세션 목록을 안 읽는다**이다 — 95곳짜리 박스에서 이게 곧 비용이다.
{
  const { res, reaped, liveCalls } = await runPressure({
    workspaces: [one({ pressure_used_pct: 0, pressure_swap_pct: 0 }, [pSess("a")])], usedPct: 99,
  });
  assert.deepEqual(liveCalls, [], "임계 0 이면 그 워크스페이스 세션 목록을 조회하지 않는다");
  assert.equal(res.participating, 0, "불참");
  assert.equal(res.perWorkspace[0]?.why, "정책 꺼짐(임계 0)", "왜 불참인지가 결과에 남아야 한다");
  assert.deepEqual(reaped, [], "꺼져 있으면 아무것도 안 걷는다");
}

// P2 — 경계 바로 아래(임계 90 · 사용률 89): 미발동
{
  const { res, reaped, liveCalls } = await runPressure({
    workspaces: [one({ pressure_used_pct: 90, pressure_idle_minutes: P_IDLE }, [pSess("a")])], usedPct: 89,
  });
  assert.equal(res.participating, 0, "89 < 90 이면 압박 아님");
  assert.equal(res.perWorkspace[0]?.why, "임계 미달", "'꺼짐'과 '아직 안 넘음'은 다른 상태다");
  assert.deepEqual(liveCalls, [], "발동 안 했으면 세션 목록도 안 읽는다");
  assert.deepEqual(reaped, []);
}

// P3 — 경계 정확히(임계 90 · 사용률 90): 발동(>= 이다)
{
  const { res, reaped } = await runPressure({
    workspaces: [one({ pressure_used_pct: 90, pressure_idle_minutes: P_IDLE }, [pSess("a")], { rss: { a: 10 } })],
    usedPct: 90,
  });
  assert.equal(res.participating, 1, "사용률이 임계와 같으면 압박이다");
  assert.deepEqual(reaped, ["a"], "완화 기준(60분)으로 갈아타 회수");
}

// P4 — 평시 TTL(idle_ttl_minutes)과 **독립**이다: 평시가 꺼져 있어도 압박만으로 발동해야 한다
{
  const { res, reaped } = await runPressure({
    workspaces: [one({ idle_ttl_minutes: 0, pressure_used_pct: 90, pressure_idle_minutes: P_IDLE }, [pSess("a")], { rss: { a: 10 } })],
    usedPct: 95,
  });
  assert.equal(res.ran, true, "평시 회수가 꺼져 있어도 압박 회수는 돈다");
  assert.deepEqual(reaped, ["a"], "'평소엔 안 건드리고 위급할 때만' 이 성립해야 한다");
}

// P5 — 완화 기준보다 최근이면 압박이어도 보존(점유가 커도)
{
  const recent = sess({ id: "recent", lastActive: NOW_SEC - 10 * 60 });  // 10분 전 = 60분 기준으로 최근
  const { reaped } = await runPressure({
    workspaces: [one({ pressure_used_pct: 90, pressure_idle_minutes: P_IDLE }, [recent, pSess("old")], { rss: { recent: 500, old: 10 } })],
    usedPct: 95,
  });
  assert.deepEqual(reaped, ["old"], "압박이어도 방금 쓴 세션은 안 건드린다(점유가 커도)");
}

// P6 — 회수 순서 = 점유(RSS) 큰 것부터. 이게 이 기능의 핵심이다(작은 걸 죽이면 압박이 안 풀린다).
{
  const live = [pSess("a"), pSess("b"), pSess("c")];
  const { res, reaped, procCalls } = await runPressure({
    workspaces: [one({ pressure_used_pct: 90, pressure_idle_minutes: P_IDLE }, live, { rss: { a: 100, b: 400, c: 200 } })],
    usedPct: 99, totalMb: 100_000,   // 목표 도달 안 되게 큰 전체
  });
  assert.equal(procCalls, 1, "압박이면 점유를 잰다(배선 확인)");
  assert.deepEqual(reaped, ["b", "c", "a"], "점유 큰 순서로 걷는다");
  assert.equal(res.rssMeasured, true, "실제로 쟀으면 그렇게 보고한다(P8 의 대조군)");
}

// P7 — 목표(임계 밑)에 닿으면 멈추고 남은 후보는 둔다. 전체 1000MB·사용률 95·임계 90 → 50MB 넘게 되찾으면 끝.
{
  const live = [pSess("big"), pSess("mid"), pSess("small")];
  const { res, reaped } = await runPressure({
    workspaces: [one({ pressure_used_pct: 90, pressure_idle_minutes: P_IDLE }, live, { rss: { big: 400, mid: 200, small: 100 } })],
    usedPct: 95, totalMb: 1000,
  });
  assert.deepEqual(reaped, ["big"], "400MB 하나로 목표 달성 → 나머지는 살려둔다(필요한 만큼만)");
  assert.equal(res.reachedTarget, true, "목표 도달이 결과에 드러나야 한다");
  assert.equal(res.freedMb, 400, "되찾은 양 보고");
  assert.equal(res.skipReasons.target, 2, "몇 개를 남겼는지 보고(진단 가능해야 한다)");
}

// P8 — 점유를 못 재도 회수는 막히지 않는다. **다만 한 걸음(1건)씩만 걷는다**(#2652 로 바뀐 정책).
//  ⓘ 종전 이 자리는 «후보를 소진한다»(a·b 둘 다)였다. 그 동작이 실제로 무엇이었는지가 2026-09-03~04
//   맥미니에서 드러났다: /proc 가 없어 **늘** 못 재는 박스에서 압박이 걸릴 때마다 후보가 통째로 걷혔다
//   (13회 발동·30세션, 전부 rssMeasured=false·reachedTarget=false). 못 재면 정지 조건이 «구조적으로»
//   성립할 수 없으므로, 판정 근거가 없을 때 취할 수 있는 가장 작은 걸음으로 바꾼다 — 압박이 진짜면
//   다음 tick(≥60초)에 또 걷히고, 오판이면 피해가 1건에 그친다.
{
  const live = [pSess("a"), pSess("b")];
  const { res, reaped } = await runPressure({
    workspaces: [one({ pressure_used_pct: 90, pressure_idle_minutes: P_IDLE }, live, { rss: {} })],
    usedPct: 95, totalMb: 1000,
  });
  assert.deepEqual(reaped, ["a"], "측정 실패가 방어를 멈추면 안 된다(=0건이 아니다) — 그러나 소진하지도 않는다");
  assert.equal(res.skipReasons.cap, 1, "남은 후보는 '상한에 걸림'으로 센다 — 다음 tick 에 다시 판단한다");
  assert.equal(res.reachedTarget, false, "되찾은 양을 모르니 목표 도달로 치지 않는다");
  // 사고 중 운영자가 '측정을 못 했다'와 '안전한 후보가 없었다'를 가를 수 있어야 한다(둘 다 reachedTarget=false).
  assert.equal(res.rssMeasured, false, "점유를 못 쟀다는 사실이 결과에 남아야 한다");
}

// P9 — 압박에서도 안전 불변식은 절대 완화되지 않는다(#687 오kill 교훈)
{
  const live = [
    pSess("ok"),
    pSess("s-managed"),
    sess({ id: "s-attached", lastActive: TWO_HOURS_AGO, attached: true }),
    sess({ id: "s-working", lastActive: TWO_HOURS_AGO, working: true }),
    pSess("s-nostate"),
  ];
  const states = live.filter((s) => s.id !== "s-nostate").map((s) => ({ id: s.id }));
  const { reaped } = await runPressure({
    workspaces: [one({ pressure_used_pct: 90, pressure_idle_minutes: P_IDLE }, live, {
      states, managed: ["s-managed"],
      rss: { ok: 1, "s-managed": 999, "s-attached": 999, "s-working": 999, "s-nostate": 999 },
    })],
    usedPct: 99, totalMb: 100_000,
  });
  assert.deepEqual(reaped, ["ok"], "상시·접속중·작업중·복원불가는 압박이어도 회수 대상이 아니다(점유가 제일 커도)");
}

// B20(#3894) — 압박 축도 **같은 판정**을 쓴다: ③ 상한은 켜져 있을 때만, 스스로 증명 못 하는 보호에만 열린다.
//  사람이 안 본 지 상한 밖인 승인 대기는 걷히고, 상한 안인 승인 대기·하네스가 말하는 작업 중은 점유가 커도 남는다.
{
  const PB = 240;
  const live = [
    sess({ id: "wait-stale", awaiting: true, lastAttached: NOW_SEC - PB * 60 - 60, created: 1 }),
    sess({ id: "wait-fresh", awaiting: true, lastAttached: NOW_SEC - PB * 60 + 60, created: 1 }),
    sess({ id: "agent-busy", working: true, agentState: "offline", lastActive: 1, lastAttached: 1, created: 1 }),
  ];
  const { reaped } = await runPressure({
    workspaces: [one({ pressure_used_pct: 90, pressure_idle_minutes: P_IDLE, busy_idle_minutes: PB, pressure_max_reap: 10 }, live, {
      rss: { "wait-stale": 10, "wait-fresh": 999, "agent-busy": 999 },
    })],
    usedPct: 99, totalMb: 100_000,
  });
  assert.deepEqual(reaped, ["wait-stale"], "B20 압박에서도 ③ 상한은 유휴 축과 같은 판정이다");
}

// P10 — 메모리를 못 재면 물리 축은 발동하지 않는다(모르면 사용자 자산을 안 건드린다)
{
  const { res, reaped } = await runPressure({
    workspaces: [one({ pressure_used_pct: 90, pressure_idle_minutes: P_IDLE }, [pSess("a")], { rss: { a: 10 } })],
    memThrows: true,
  });
  assert.equal(res.ran, false, "두 축 다 못 읽으면 판정 근거가 없다 — 돌지 않는다");
  assert.deepEqual(reaped, [], "모르면 아무것도 안 걷는다");
}

// P11 — 전체 메모리가 0(못 잼): 0 나눗셈 없이 동작
{
  const live = [pSess("a"), pSess("b")];
  const { reaped } = await runPressure({
    workspaces: [one({ pressure_used_pct: 90, pressure_idle_minutes: P_IDLE }, live, { rss: { a: 400, b: 100 } })],
    usedPct: 95, totalMb: 0,
  });
  assert.deepEqual(reaped.sort(), ["a", "b"], "전체를 모르면 목표 판정을 못 하니 후보를 소진한다(NaN 으로 오작동 금지)");
}

// P13 — 정책에 압박 필드가 아예 없는 구 설정: 0 으로 채워져 미발동 = 종전 동작(무회귀)
{
  const { res, reaped, liveCalls } = await runPressure({
    workspaces: [one({ idle_ttl_minutes: P_TTL }, [pSess("a")])], usedPct: 99,   // pressure_* 미지정
  });
  assert.equal(res.participating, 0, "구 정책(필드 부재)은 압박 회수 끔으로 해석된다");
  assert.deepEqual(liveCalls, []);
  assert.deepEqual(reaped, [], "종전 동작 그대로");
}

// P14(#1675 ⑤) — 스왑 축은 물리 축과 **독립**이다. 물리 82% / 스왑 99.9% 가 어니스트 전면장애의 실측값이다.
{
  const { res, reaped } = await runPressure({
    workspaces: [one({ pressure_used_pct: 0, pressure_swap_pct: 90, pressure_idle_minutes: P_IDLE }, [pSess("a")], { rss: { a: 5 } })],
    usedPct: 82, totalMb: 16_000, swapTotalMb: 8_000, swapFreeMb: 8,
  });
  assert.equal(res.participating, 1, "물리 임계가 꺼져 있어도 스왑만으로 발동한다");
  assert.deepEqual(reaped, ["a"], "스왑이 벼랑이면 걷는다");
}

// P15 — 스왑이 없는 박스(SwapTotal=0)는 이 축이 자동 비활성. 0/0 을 100% 로 읽어 상시 발동하면 재앙이다.
{
  const { res, reaped } = await runPressure({
    workspaces: [one({ pressure_used_pct: 0, pressure_swap_pct: 90, pressure_idle_minutes: P_IDLE }, [pSess("a")])],
    usedPct: 10, swapTotalMb: 0,
  });
  assert.equal(res.participating, 0, "스왑 없는 박스에서 스왑 축은 성립하지 않는다");
  assert.deepEqual(reaped, []);
}

// ── 표 G — 전역이 되면서 새로 생긴 질문 ────────────────────────────────────────────────

// G1 ★ **참가는 그 워크스페이스의 동의다.** 압박은 박스 전역 신호지만, 임계를 안 켠 워크스페이스의 세션은
//  걷지 않는다 — 기본값 0=끔이 「무회귀·놀람 방지」라고 정책 파일이 반복해 못박은 그 약속이다.
//  (실측 2026-09-01 dev: 비-primary 95곳이 전부 `{}` — 이 배포가 그들에게 무해함이 여기서 증명된다.)
{
  const { res, reaped, liveCalls } = await runPressure({
    workspaces: [
      { slug: "on", policy: { pressure_swap_pct: 90, pressure_idle_minutes: P_IDLE }, live: [pSess("on-1")], rss: { "on-1": 10 } },
      { slug: "off", policy: {}, live: [pSess("off-1"), pSess("off-2")], rss: { "off-1": 9999, "off-2": 9999 } },
    ],
    usedPct: 10, totalMb: 100_000, swapTotalMb: 1000, swapFreeMb: 10,
  });
  assert.deepEqual(reaped, ["on-1"], "동의하지 않은 워크스페이스 세션은 점유가 제일 커도 안 걷는다");
  assert.deepEqual(liveCalls, ["on"], "불참 워크스페이스는 tmux 조회조차 하지 않는다");
  assert.equal(res.workspaces, 2);
  assert.equal(res.participating, 1, "불참 수가 결과에 남아야 한다 — 압박이 안 풀리면 고칠 곳이 그 정책이다");
}

// G2 ★ 순번(pressure_priority) — 낮을수록 먼저. **RSS 를 이긴다**(그게 순번의 존재 이유다).
{
  const pol = (priority: number): Partial<SessionReclaimPolicy> =>
    ({ pressure_used_pct: 90, pressure_idle_minutes: P_IDLE, pressure_priority: priority });
  const { reaped } = await runPressure({
    workspaces: [
      { slug: "prod", policy: pol(200), live: [pSess("prod-big")], rss: { "prod-big": 900 } },
      { slug: "dev", policy: pol(50), live: [pSess("dev-small")], rss: { "dev-small": 10 } },
    ],
    usedPct: 99, totalMb: 100_000,
  });
  assert.deepEqual(reaped, ["dev-small", "prod-big"], "순번이 낮은 워크스페이스부터 걷는다(RSS 가 작아도)");
}

// G3 — 순번이 같으면(기본 100) 순수 RSS 내림차순 = #1220 교리 그대로(무회귀).
{
  const pol: Partial<SessionReclaimPolicy> = { pressure_used_pct: 90, pressure_idle_minutes: P_IDLE };
  const { reaped } = await runPressure({
    workspaces: [
      { slug: "a", policy: pol, live: [pSess("a-small")], rss: { "a-small": 10 } },
      { slug: "b", policy: pol, live: [pSess("b-big")], rss: { "b-big": 900 } },
    ],
    usedPct: 99, totalMb: 100_000,
  });
  assert.deepEqual(reaped, ["b-big", "a-small"], "순번이 같으면 워크스페이스를 가로질러 RSS 순");
}

// G4 ★ **정지는 자기 워크스페이스 임계로 판정한다** — 남의 임계를 만족시키려고 동의 범위 밖까지 걷지 않는다.
//  전체 1000MB·사용률 95. loose(임계 94)는 6MB 만 되찾으면 해소 · strict(임계 90)는 50MB 넘게 필요.
//  RSS 순이면 loose 의 큰 세션이 먼저 걷히고, 그 한 건으로 loose 는 이미 해소된다 → loose 의 나머지는 남는다.
{
  const { res, reaped } = await runPressure({
    workspaces: [
      { slug: "loose", policy: { pressure_used_pct: 94, pressure_idle_minutes: P_IDLE, pressure_priority: 100 },
        live: [pSess("loose-big"), pSess("loose-2")], rss: { "loose-big": 30, "loose-2": 25 } },
      { slug: "strict", policy: { pressure_used_pct: 90, pressure_idle_minutes: P_IDLE, pressure_priority: 100 },
        live: [pSess("strict-1")], rss: { "strict-1": 28 } },
    ],
    usedPct: 95, totalMb: 1000,
  });
  assert.deepEqual(reaped, ["loose-big", "strict-1"],
    "loose 는 30MB 로 자기 임계(94)를 넘겨 해소 → 더 안 걷는다. strict 는 임계(90)가 아직이라 계속 걷는다");
  assert.equal(res.skipReasons.target, 1, "loose-2 는 '필요 없어서' 남았다(target)");
  //  ⚠ 목표에 닿은 후보에서 break 하면 뒤의 strict-1 을 못 본다 — 정렬이 임계 순이 아니기 때문이다.
  assert.ok(reaped.includes("strict-1"), "더 엄격한 임계를 가진 뒤쪽 후보를 건너뛰면 안 된다(break 금지)");
}

// G5 ★ 워크스페이스당 tick 상한(pressure_max_reap) — 폭발반경 제한. `target` 과 **다른 칸**으로 센다.
{
  const live = [pSess("s1"), pSess("s2"), pSess("s3")];
  const { res, reaped } = await runPressure({
    workspaces: [one({ pressure_used_pct: 90, pressure_idle_minutes: P_IDLE, pressure_max_reap: 2 }, live,
      { rss: { s1: 30, s2: 20, s3: 10 } })],
    usedPct: 99, totalMb: 100_000,   // 목표엔 절대 못 닿는다 → 멈추는 이유는 상한뿐
  });
  assert.deepEqual(reaped, ["s1", "s2"], "상한 2 를 넘겨 걷지 않는다");
  assert.equal(res.skipReasons.cap, 1, "상한에 막힌 수는 cap 으로 센다");
  assert.equal(res.skipReasons.target, 0, "'필요 없어서 남김'과 '상한에 막힘'은 정반대 뜻이라 섞이면 안 된다");
}

// G6 ★ 정지 여유(pressure_release_margin_pct) — 임계보다 더 내려갈 때까지 걷는다(재발동 방지).
//  전체 1000MB·사용률 95·임계 90 → 여유 0 이면 50MB 로 끝(P7). 여유 5 면 정지선 85 → 100MB 넘게 필요.
{
  const live = [pSess("big"), pSess("mid"), pSess("small")];
  const ws = (margin: number): WsSpec =>
    one({ pressure_used_pct: 90, pressure_idle_minutes: P_IDLE, pressure_release_margin_pct: margin }, live,
      { rss: { big: 60, mid: 50, small: 40 } });
  const noMargin = await runPressure({ workspaces: [ws(0)], usedPct: 95, totalMb: 1000 });
  assert.deepEqual(noMargin.reaped, ["big"], "여유 0 = 종전 동작(임계 바로 밑에서 정지)");
  const withMargin = await runPressure({ workspaces: [ws(5)], usedPct: 95, totalMb: 1000 });
  assert.deepEqual(withMargin.reaped, ["big", "mid"], "여유 5 면 정지선이 85 라 한 건 더 걷는다");
}

// G7 ★ **전역 디바운스** — 이 함수는 하우스키핑 타이머와 CP 의 테넌트별 틱 양쪽에서 불린다.
//  잠그지 않으면 #2509 가 고친 곱셈이 이름만 바꿔 되살아난다.
{
  const spec = (): PressureOpts => ({
    workspaces: [one({ pressure_used_pct: 90, pressure_idle_minutes: P_IDLE }, [pSess("a"), pSess("b")], { rss: { a: 1, b: 1 } })],
    usedPct: 99, totalMb: 100_000,
  });
  const first = await runPressure(spec());   // runPressure 가 디바운스를 비우고 시작한다
  assert.equal(first.res.ran, true);
  assert.equal(first.res.throttled, false);
  // 같은 창 안에서 또 부른다(디바운스를 비우지 않고).
  const second = await reapPressureSessions({
    targets: async () => null,
    memUsedPct: async () => 99,
    memTotal: () => 100_000,
    swapUsage: async () => null,
    listLive: async () => { throw new Error("디바운스가 열려 있으면 여기까지 온다"); },
    now,
  });
  assert.equal(second.ran, false, "간격 안의 두 번째 호출은 돌지 않는다");
  assert.equal(second.throttled, true, "왜 안 돌았는지가 결과에 남아야 한다(안 돈 것과 구분)");
}

// G8 — 레지스트리 없는 단일 테넌트 배포(targets=null): 컨텍스트를 만들지 않고 종전 그대로 1회.
{
  const { res, reaped } = await runPressure({
    workspaces: null,
    single: { slug: "(single)", policy: { pressure_used_pct: 90, pressure_idle_minutes: P_IDLE }, live: [pSess("a")], rss: { a: 10 } },
    usedPct: 95, totalMb: 100_000,
  });
  assert.equal(res.workspaces, 1, "순회 대상이 없으면 종전 경로 1회(무회귀가 기본값이다)");
  assert.deepEqual(reaped, ["a"]);
}

// G9 — 한 워크스페이스의 조회 실패가 나머지를 막지 않는다(#2479 순회와 같은 규율).
{
  let calls = 0;
  resetPressureSweepDebounce();
  const reaped: string[] = [];
  const res = await reapPressureSessions({
    targets: async () => [{ id: "bad", slug: "bad" }, { id: "good", slug: "good" }],
    within: async (t, fn) => { invalidateSessionReclaimPolicyCache(); calls++; if (t?.slug === "bad" && calls === 1) throw new Error("boom"); return fn(); },
    loadPolicy: async () => ({ pressure_used_pct: 90, pressure_idle_minutes: P_IDLE }),
    listLive: async () => [pSess("good-1")],
    listStates: async () => [{ id: "good-1" }],
    listManaged: async () => [],
    reap: async (id) => { reaped.push(id); },
    now,
    memUsedPct: async () => 95,
    memTotal: () => 100_000,
    swapUsage: async () => null,
    procTable: async () => new Map(),
    sessionRss: async () => new Map([["good-1", 10]]),
    liveJobs: async () => new Set<string>(),
  });
  assert.deepEqual(reaped, ["good-1"], "실패한 워크스페이스를 건너뛰고 나머지는 계속한다");
  assert.equal(res.perWorkspace.find((w) => w.slug === "bad")?.why, "조회 실패");
}

console.log("session-reaper(압박 축): all passed");

// G10 ★ 점유 측정 실패는 **워크스페이스마다** 갈린다 — 전역 요약만 보면 못 잰 쪽의 과다 회수를 놓친다.
//
//  ⓘ 처음엔 "못 잰 쪽이 후보를 소진한다"를 두 워크스페이스에 같은 순번으로 두고 재려 했는데 안 잡혔다.
//   `freedMb` 는 **박스 전역**이라 잰 쪽이 되찾은 60MB 가 못 잰 쪽의 목표까지 함께 풀어 버린다 —
//   그게 맞는 동작이다(메모리는 한 박스의 것이다). 과다 회수가 실제로 드러나는 배치는 **못 잰 쪽이 먼저
//   걷히는** 순번이다: 그때는 되찾은 양이 0 으로만 세어져 목표가 영영 안 서고 자기 후보를 다 소진한다.
{
  resetPressureSweepDebounce();
  const reaped: string[] = [];
  const rssBySlug: Record<string, Record<string, number>> = {
    measured: { "m-1": 60, "m-2": 50 },
    unmeasured: {},                                  // hidepid 박스 — 남의 uid /proc 를 못 읽는다
  };
  //  못 잰 쪽을 **먼저** 걷는 순번으로 둔다(50 < 200) — 잰 쪽의 회수가 목표를 풀어 주기 전에 지나간다.
  const prioBySlug: Record<string, number> = { unmeasured: 50, measured: 200 };
  let cur = "unmeasured";
  const res = await reapPressureSessions({
    targets: async () => [{ id: "measured", slug: "measured" }, { id: "unmeasured", slug: "unmeasured" }],
    within: async (t, fn) => { cur = t?.slug ?? cur; invalidateSessionReclaimPolicyCache(); return fn(); },
    loadPolicy: async () => ({ pressure_used_pct: 90, pressure_idle_minutes: P_IDLE, pressure_priority: prioBySlug[cur] }),
    listLive: async () => (cur === "measured" ? [pSess("m-1"), pSess("m-2")] : [pSess("u-1"), pSess("u-2")]),
    listStates: async () => (cur === "measured" ? [{ id: "m-1" }, { id: "m-2" }] : [{ id: "u-1" }, { id: "u-2" }]),
    listManaged: async () => [],
    reap: async (id) => { reaped.push(id); },
    now,
    memUsedPct: async () => 95, memTotal: () => 1000, swapUsage: async () => null,
    procTable: async () => new Map(),
    sessionRss: async () => new Map(Object.entries(rssBySlug[cur] ?? {})),
    liveJobs: async () => new Set<string>(),
  });
  assert.equal(res.rssMeasured, true, "전역 요약은 '한 곳이라도 쟀다'라 참이 된다 — 이것만 보면 아래를 놓친다");
  const byWs = new Map(res.perWorkspace.map((w) => [w.slug, w]));
  assert.equal(byWs.get("measured")?.rssMeasured, true);
  assert.equal(byWs.get("unmeasured")?.rssMeasured, false, "못 잰 워크스페이스가 결과에서 드러나야 한다");
  //  못 잰 쪽은 **1건만**(u-1) 걷고 u-2 는 상한에 걸린다(#2652). 그 뒤 m-1(60MB)로 목표(freed>50)에 닿아 m-2 는 남는다.
  //  ⓘ 종전엔 여기서 u-1·u-2 가 **둘 다** 걷혔다 — «못 잰 쪽만 후보를 소진한다»가 이 테스트가 드러낸 사실이었고,
  //   이제는 그 소진 자체를 정책으로 막는다. 워크스페이스별 관측(rssMeasured)이 필요하다는 원래 논지는 그대로다.
  assert.deepEqual(reaped, ["u-1", "m-1"], "못 잰 쪽은 한 걸음만 — 소진하지 않는다");
  assert.equal(byWs.get("unmeasured")?.reaped, 1);
  assert.equal(byWs.get("measured")?.reaped, 1);
  assert.equal(res.skipReasons.cap, 1, "u-2 는 '못 잰 곳의 암묵 상한'에 걸려 남았다");
  assert.equal(res.skipReasons.target, 1, "목표에 닿아 남긴 건 m-2 하나뿐이다");
}

console.log("session-reaper(압박 축 — 워크스페이스별 관측): all passed");

// ── ⑥ 하네스가 띄운 작업 보호(#2652) — 사양·엣지 표: 스크래치패드 spec.md 표 D ────────────────────
//  «작업 중»의 종전 정의(③)는 셋 다 «턴»에 묶여 있어서, AI 가 백그라운드로 걸어 둔 일은 어느 신호로도
//  안 잡혔다. 여기서 검증하는 건 **그 일이 도는 세션은 두 축 모두 안 걷는다**는 것.

// D1 — 유휴 축: 후보인데 작업이 돈다 → 안 걷고 사유 `jobs` 로 센다. 프로브엔 **후보만** 넘어간다.
{
  invalidateSessionReclaimPolicyCache();
  const reaped: string[] = [];
  const probed: string[][] = [];
  const res = await reapIdleSessions({
    loadPolicy: async () => ({ idle_ttl_minutes: TTL }),
    listLive: async () => [
      sess({ id: "box-bg", lastActive: CUTOFF - 100 }),      // 작업이 도는 세션
      sess({ id: "box-dead", lastActive: CUTOFF - 100 }),    // 정말 노는 세션
      sess({ id: "box-fresh", lastActive: NOW_SEC }),        // 후보가 아니다(최근)
    ],
    listStates: async () => [{ id: "box-bg" }, { id: "box-dead" }, { id: "box-fresh" }],
    listManaged: async () => [],
    reap: async (id) => { reaped.push(id); },
    liveJobs: async (ids) => { probed.push([...ids].sort()); return new Set(["box-bg"]); },
    now,
  });
  assert.deepEqual(reaped, ["box-dead"], "작업이 도는 세션은 남기고 나머지만 걷는다");
  assert.equal(res.skipReasons?.jobs, 1, "왜 안 걷었는지가 이유별 카운트에 남아야 한다");
  assert.deepEqual(probed, [["box-bg", "box-dead"]], "후보만 판정에 넘긴다(최근 세션까지 프로세스를 보지 않는다)");
}

// D2 — 유휴 축: 후보가 0건이면 작업 판정을 **아예 호출하지 않는다**(평시 비용 0 · S5)
{
  invalidateSessionReclaimPolicyCache();
  let calls = 0;
  await reapIdleSessions({
    loadPolicy: async () => ({ idle_ttl_minutes: TTL }),
    listLive: async () => [sess({ id: "box-fresh", lastActive: NOW_SEC })],
    listStates: async () => [{ id: "box-fresh" }],
    listManaged: async () => [],
    reap: async () => { throw new Error("여기 오면 안 된다"); },
    liveJobs: async () => { calls++; return new Set(); },
    now,
  });
  assert.equal(calls, 0, "평시(후보 0건)엔 프로세스 표를 뜨지 않는다 — 이 성질이 깨지면 5분마다 전 박스를 스캔한다");
}

// D7 — 작업 판정이 예외를 던지면 종전대로 진행한다(방어가 방어를 멈추면 안 된다)
{
  invalidateSessionReclaimPolicyCache();
  const reaped: string[] = [];
  await reapIdleSessions({
    loadPolicy: async () => ({ idle_ttl_minutes: TTL }),
    listLive: async () => [sess({ id: "box-old", lastActive: CUTOFF - 100 })],
    listStates: async () => [{ id: "box-old" }],
    listManaged: async () => [],
    reap: async (id) => { reaped.push(id); },
    liveJobs: async () => { throw new Error("/proc 못 읽음"); },
    now,
  });
  assert.deepEqual(reaped, ["box-old"], "판정 실패로 회수가 멈추면 baseline 관리가 통째로 죽는다");
}

// D8 — pane 을 못 봤다(tmux 비확답): 후보 **전부** 보호. "못 봤다"를 "작업 없다"로 읽으면 안 된다(S4).
//  C8 — 후보 밖 세션에서 작업이 돌아도 결과에 안 들어온다(후보만 판정한다).
{
  const ids = new Set(["box-a", "box-b"]);
  const table = new Map<number, ProcEntry>([
    [10, { ppid: 1, rssKb: 900, name: "sh", pgid: 10, tpgid: 11 }],
    [11, { ppid: 10, rssKb: 300_000, name: "claude", pgid: 11, tpgid: 11 }],
    [20, { ppid: 11, rssKb: 100, name: "zsh", pgid: 20, tpgid: -1 }],      // box-c 에서 도는 작업
  ]);
  const unseen = liveJobsFromView(ids, { ok: false, panes: new Map() }, table);
  assert.deepEqual([...unseen].sort(), ["box-a", "box-b"], "못 봤으면 전부 보호한다");
  const seen = liveJobsFromView(ids, { ok: true, panes: new Map([["box-a", [10]], ["box-c", [10]]]) }, table);
  assert.deepEqual([...seen], ["box-a"], "후보 밖(box-c)은 결과에 없다");
  assert.equal(liveJobsFromView(new Set(), { ok: false, panes: new Map() }, table).size, 0, "후보가 없으면 빈 집합");
}

// D3 — 압박 축: 작업이 도는 세션만 빼고 나머지는 걷는다(급성 압박이어도 ⑥ 는 지킨다)
{
  resetPressureSweepDebounce();
  invalidateSessionReclaimPolicyCache();
  const reaped: string[] = [];
  const res = await reapPressureSessions({
    targets: async () => null,
    within: async (_t, fn) => { invalidateSessionReclaimPolicyCache(); return fn(); },
    loadPolicy: async () => ({ pressure_used_pct: 90, pressure_idle_minutes: P_IDLE }),
    listLive: async () => [pSess("p-bg"), pSess("p-idle")],
    listStates: async () => [{ id: "p-bg" }, { id: "p-idle" }],
    listManaged: async () => [],
    reap: async (id) => { reaped.push(id); },
    liveJobs: async () => new Set(["p-bg"]),
    now,
    memUsedPct: async () => 95, memTotal: () => 100_000, swapUsage: async () => null,
    procTable: async () => new Map(),
    sessionRss: async () => new Map([["p-bg", 500], ["p-idle", 10]]),   // 작업 세션이 더 커도 안 걷는다
  });
  assert.deepEqual(reaped, ["p-idle"], "RSS 가 커도 작업이 돌면 안 걷는다 — 되찾는 메모리보다 잃는 일이 비싸다");
  assert.equal(res.skipReasons.jobs, 1);
}

// D4·D6 — 점유를 **못 잰** 워크스페이스의 상한: 운영자 값이 없으면 tick 당 1건, 있으면 그 값(S6)
//  경계값: 후보 3건 · 상한 미설정(0) → 1건. 상한 2 → 2건.
for (const [maxReap, expect] of [[0, ["u-1"]], [2, ["u-1", "u-2"]]] as Array<[number, string[]]>) {
  resetPressureSweepDebounce();
  invalidateSessionReclaimPolicyCache();
  const reaped: string[] = [];
  const res = await reapPressureSessions({
    targets: async () => null,
    within: async (_t, fn) => { invalidateSessionReclaimPolicyCache(); return fn(); },
    loadPolicy: async () => ({ pressure_used_pct: 90, pressure_idle_minutes: P_IDLE, pressure_max_reap: maxReap }),
    listLive: async () => [pSess("u-1"), pSess("u-2"), pSess("u-3")],
    listStates: async () => [{ id: "u-1" }, { id: "u-2" }, { id: "u-3" }],
    listManaged: async () => [],
    reap: async (id) => { reaped.push(id); },
    now,
    memUsedPct: async () => 95, memTotal: () => 1000, swapUsage: async () => null,
    procTable: async () => new Map(),
    sessionRss: async () => new Map(),                       // 못 잼 — 목표 판정이 구조적으로 불가능하다
    liveJobs: async () => new Set<string>(),                 // ⑥ stub — 실 tmux 무접촉(러너에 tmux 가 없으면 기본 구현이 전부 보호한다)
  });
  assert.deepEqual(reaped, expect,
    maxReap === 0
      ? "못 잰 워크스페이스는 한 걸음(1건)만 — 종전엔 후보를 전부 걷었다(#2652 실측 사고의 자리)"
      : "운영자가 정한 상한이 있으면 그 값이 이긴다");
  assert.equal(res.skipReasons.cap, 3 - expect.length, "남은 후보는 '상한에 걸림'으로 센다(target 과 뜻이 다르다)");
}

// D5 — 점유를 **잰** 워크스페이스는 종전 그대로: 목표에 닿을 때까지 걷고 거기서 멈춘다(무회귀)
{
  resetPressureSweepDebounce();
  invalidateSessionReclaimPolicyCache();
  const reaped: string[] = [];
  const res = await reapPressureSessions({
    targets: async () => null,
    within: async (_t, fn) => { invalidateSessionReclaimPolicyCache(); return fn(); },
    loadPolicy: async () => ({ pressure_used_pct: 90, pressure_idle_minutes: P_IDLE }),
    listLive: async () => [pSess("m-1"), pSess("m-2"), pSess("m-3")],
    listStates: async () => [{ id: "m-1" }, { id: "m-2" }, { id: "m-3" }],
    listManaged: async () => [],
    reap: async (id) => { reaped.push(id); },
    now,
    memUsedPct: async () => 95, memTotal: () => 1000, swapUsage: async () => null,   // 95% → 90% 미만까지 = 50MB 초과
    procTable: async () => new Map(),
    sessionRss: async () => new Map([["m-1", 60], ["m-2", 40], ["m-3", 10]]),
    liveJobs: async () => new Set<string>(),                 // ⑥ stub — 위와 같은 이유
  });
  assert.deepEqual(reaped, ["m-1"], "60MB 로 목표에 닿으면 거기서 멈춘다(상한 1건과 우연히 같아지지 않게 후보 3건으로 잰다)");
  assert.equal(res.skipReasons.target, 2, "남은 둘은 '필요 없어서' 남은 것이다(cap 이 아니다)");
  assert.equal(res.skipReasons.cap, 0, "잰 워크스페이스엔 암묵 상한이 걸리지 않는다");
}

console.log("session-reaper(⑥ 백그라운드 작업 보호 · 못 잰 곳 상한): all passed");

// ── F. 컨테이너 프로브 경로(#2652 후속) — 사양·엣지 표: 스크래치패드 spec2.md 표 F ────────────────
//  매니지드는 세션마다 컨테이너가 달라 게이트웨이의 프로세스 표에 그 pane pid 가 아예 없다.
//  그러면 ① 로컬 판정이 조용히 «작업 없음» 이 되므로, 판정조차 못 한 세션만 골라 ② 컨테이너 안에서 본다.

/** 매니지드 실측 모양(2026-09-04): sh(pane) → claude(하네스·제 그룹) → node·node(하네스 그룹 상속) */
const inContainer = (withJob: boolean): Map<number, ProcEntry> => {
  const t = new Map<number, ProcEntry>([
    [28, { ppid: 27, rssKb: 2_420, name: "sh", pgid: 28, tpgid: 0 }],
    [36, { ppid: 28, rssKb: 750_848, name: "claude", pgid: 36, tpgid: 0 }],
    [188, { ppid: 36, rssKb: 146_564, name: "node", pgid: 36, tpgid: 0 }],
  ]);
  if (withJob) t.set(900, { ppid: 36, rssKb: 1_200, name: "zsh", pgid: 900, tpgid: 0 });
  return t;
};
/** 게이트웨이 자신의 표 — 세션 프로세스가 **없다**(pid 28 은 이 표에 없다). */
const gwOnly = (): Map<number, ProcEntry> => new Map<number, ProcEntry>([
  [1, { ppid: 0, rssKb: 2_988, name: "tini", pgid: 1, tpgid: 0 }],
  [9, { ppid: 1, rssKb: 125_688, name: "node", pgid: 9, tpgid: 0 }],
]);
const view = (panes: Array<[string, number[]]>) => ({ ok: true, panes: new Map(panes) });

// F2 — 로컬 표에 없으면 컨테이너에서 떠 판정한다(작업 있음/없음 둘 다)
{
  const probed: string[] = [];
  const busy = await resolveLiveJobs(new Set(["box-m"]), view([["box-m", [28]]]), gwOnly(),
    async (sid) => { probed.push(sid); return inContainer(true); });
  assert.deepEqual([...busy], ["box-m"], "컨테이너 안에서 백그라운드 작업을 잡는다 — 매니지드에서 ⑥ 이 켜지는 자리");
  assert.deepEqual(probed, ["box-m"], "판정 못 한 세션만 프로브한다");
  const idle = await resolveLiveJobs(new Set(["box-m"]), view([["box-m", [28]]]), gwOnly(), async () => inContainer(false));
  assert.equal(idle.size, 0, "작업이 없으면 보호하지 않는다(과보호 금지)");
}

// F1 — 로컬 표로 판정된 세션은 프로브하지 않는다(셀프호스트 경로 무회귀)
{
  let calls = 0;
  const local = new Map<number, ProcEntry>([
    [10, { ppid: 1, rssKb: 900, name: "sh", pgid: 10, tpgid: 11 }],
    [11, { ppid: 10, rssKb: 300_000, name: "claude", pgid: 11, tpgid: 11 }],
  ]);
  const out = await resolveLiveJobs(new Set(["box-n"]), view([["box-n", [10]]]), local,
    async () => { calls++; return new Map(); });
  assert.equal(out.size, 0, "로컬 표로 '작업 없음'을 판정했다");
  assert.equal(calls, 0, "이미 판정된 세션에 컨테이너 프로브를 걸면 셀프호스트에 없던 왕복이 생긴다");
}

// F3 — 한 세션의 프로브 실패가 다른 세션 판정을 막지 않는다
{
  const out = await resolveLiveJobs(new Set(["box-bad", "box-ok"]),
    view([["box-bad", [28]], ["box-ok", [28]]]), gwOnly(),
    async (sid) => { if (sid === "box-bad") throw new Error("중계 타임아웃"); return inContainer(true); });
  assert.deepEqual([...out], ["box-ok"], "실패한 세션만 판정 불가로 두고 나머지는 계속한다");
}

// F4 — 중계가 없으면(셀프호스트) 빈 표가 오고, 그건 '판정 불가'다(보호하지 않는다)
{
  const out = await resolveLiveJobs(new Set(["box-o"]), view([["box-o", [28]]]), gwOnly(), async () => new Map());
  assert.equal(out.size, 0, "판정 불가에 보호를 주면 그 배포에서 회수가 통째로 멈춘다");
}

// F5 — 후보가 없으면 아무것도 안 한다
{
  let calls = 0;
  const out = await resolveLiveJobs(new Set(), view([["box-p", [28]]]), gwOnly(), async () => { calls++; return new Map(); });
  assert.equal(out.size, 0);
  assert.equal(calls, 0);
}

// F6 — #4695 하네스 종료 규칙용 세 갈래(resolveJobVerdicts): 판정 불가를 «작업 없음» 과 가른다. 회수기(resolveLiveJobs)는 위 F3·F4 그대로다.
//  종료 규칙은 시계가 3분이라 판정 불가를 보호로 다룬다 — `nohup … &` 로 띄운 서버는 훅의 셈에 안 잡히고 이 판정이 유일한 보호다(격리 리뷰).
{
  const v = await resolveJobVerdicts(new Set(["box-throw", "box-empty", "box-nopane", "box-idle", "box-busy"]),
    view([["box-throw", [28]], ["box-empty", [28]], ["box-idle", [28]], ["box-busy", [28]]]), gwOnly(),
    async (sid) => {
      if (sid === "box-throw") throw new Error("중계 타임아웃");
      if (sid === "box-empty") return new Map();
      return inContainer(sid === "box-busy");
    });
  assert.deepEqual([...v.jobs], ["box-busy"], "작업 있음");
  assert.deepEqual([...v.unknown].sort(), ["box-empty", "box-nopane", "box-throw"], "프로브 실패 · 빈 표 · pane 없음 = 판정 불가");
  const blind = await resolveJobVerdicts(new Set(["box-a", "box-b"]), { ok: false, panes: new Map() }, gwOnly(), async () => inContainer(true));
  assert.deepEqual([blind.jobs.size, [...blind.unknown].sort()], [0, ["box-a", "box-b"]], "pane 목록을 못 봤으면 전부 판정 불가");
  const none = await resolveJobVerdicts(new Set(), view([]), gwOnly(), async () => inContainer(true));
  assert.deepEqual([none.jobs.size, none.unknown.size], [0, 0]);
}

// F7 — #4695 세션 컨테이너(매니지드)의 판정: 세션마다 그 세션을 지목해 pane pid 를 묻고, 그 컨테이너 안의 ps 표로만 본다.
//  실측(2026-10-15 lively-46e3): 지목 없는 `list-panes -a` 가 세션당 컨테이너의 tmux 에 안 닿아 후보 전부가 «판정 불가» 였다.
{
  const asked: string[] = [];
  const v = await resolveContainerJobVerdicts(new Set(["box-busy", "box-idle", "box-nopane", "box-throw", "box-empty"]),
    async (sid) => { asked.push(sid); return sid === "box-nopane" ? null : [28]; },
    async (sid) => {
      if (sid === "box-throw") throw new Error("중계 타임아웃");
      if (sid === "box-empty") return new Map();
      return inContainer(sid === "box-busy");
    });
  assert.deepEqual(asked.sort(), ["box-busy", "box-empty", "box-idle", "box-nopane", "box-throw"], "후보마다 그 세션을 지목해 pane 을 묻는다");
  assert.deepEqual([...v.jobs], ["box-busy"], "컨테이너 안의 표로 작업을 잡는다");
  assert.deepEqual([...v.unknown].sort(), ["box-empty", "box-nopane", "box-throw"], "pane 못 물음 · 프로브 실패 · 빈 표 = 판정 불가");
  //  게이트웨이 자기 표는 보지 않는다 — 컨테이너의 pane pid 28 이 게이트웨이의 다른 프로세스와 겹쳐도 엉뚱하게 «판정됨» 이 되지 않는다.
  const v2 = await resolveContainerJobVerdicts(new Set(["box-x"]), async () => [28], async () => inContainer(true));
  assert.deepEqual([...v2.jobs], ["box-x"]);
}

console.log("session-reaper(⑥ 컨테이너 프로브 경로 — 매니지드): all passed");

// ── H. ⑥ 퇴화 신호 가드(#2652 후속) ──────────────────────────────────────────────────────────
//  실측 2026-09-04 매니지드: `scanned=453 · reaped=0 · jobs=453` 이 2시간. 후보 **전부**를 보호하는 신호는
//  정보량이 0이고, 그 상태를 방치하면 회수가 통째로 멈춰 결국 earlyoom 이 보존 없이 죽인다(#1220).
//  그래서 «전부 + 후보 10개 이상» 이면 그 tick 은 ⑥ 없이 진행한다.

/** 유휴 후보 n개를 만드는 헬퍼(전부 TTL 초과). */
const manyIdle = (n: number): SessionInfo[] =>
  Array.from({ length: n }, (_, i) => sess({ id: `box-many-${i}`, lastActive: CUTOFF - 100 }));

// H1 — 후보 10개가 **전부** 걸리면: ⑥ 를 무시하고 전부 걷는다 · jobs 로 세지 않는다
{
  invalidateSessionReclaimPolicyCache();
  const live = manyIdle(10);
  const reaped: string[] = [];
  const res = await reapIdleSessions({
    loadPolicy: async () => ({ idle_ttl_minutes: TTL }),
    listLive: async () => live,
    listStates: async () => live.map((s) => ({ id: s.id })),
    listManaged: async () => [],
    reap: async (id: string) => { reaped.push(id); },
    liveJobs: async (ids) => new Set(ids),          // 전부 '작업 중' — 퇴화한 신호
    now,
  });
  assert.equal(reaped.length, 10, "신호가 퇴화하면 보호를 접는다 — 회수가 통째로 멈추는 게 더 나쁜 실패다");
  assert.equal(res.skipReasons?.jobs, 0, "무시한 tick 은 jobs 로 세지 않는다(보호한 게 아니다)");
}

// H2 — 경계값: 후보 9개가 전부 걸리면 **그대로 보호한다**(하한 미만은 정상으로 본다)
{
  invalidateSessionReclaimPolicyCache();
  const live = manyIdle(9);
  const reaped: string[] = [];
  const res = await reapIdleSessions({
    loadPolicy: async () => ({ idle_ttl_minutes: TTL }),
    listLive: async () => live,
    listStates: async () => live.map((s) => ({ id: s.id })),
    listManaged: async () => [],
    reap: async (id: string) => { reaped.push(id); },
    liveJobs: async (ids) => new Set(ids),
    now,
  });
  assert.deepEqual(reaped, [], "후보가 적을 땐 '전부 작업 중'이 흔히 참이다 — 그걸 고장으로 읽으면 정상 보호가 깨진다");
  assert.equal(res.skipReasons?.jobs, 9);
}

// H3 — 후보 20개 중 19개만 걸리면 퇴화가 아니다: 19개는 보호하고 1개만 걷는다
{
  invalidateSessionReclaimPolicyCache();
  const live = manyIdle(20);
  const reaped: string[] = [];
  const res = await reapIdleSessions({
    loadPolicy: async () => ({ idle_ttl_minutes: TTL }),
    listLive: async () => live,
    listStates: async () => live.map((s) => ({ id: s.id })),
    listManaged: async () => [],
    reap: async (id: string) => { reaped.push(id); },
    liveJobs: async (ids) => new Set([...ids].filter((x) => x !== "box-many-0")),
    now,
  });
  assert.deepEqual(reaped, ["box-many-0"], "하나라도 안 걸리면 신호가 살아 있다는 뜻 — 보호를 유지한다");
  assert.equal(res.skipReasons?.jobs, 19);
}

console.log("session-reaper(⑥ 퇴화 신호 가드): all passed");

// ── T7(#4697) — 하네스 종료 규칙이 맡는 세션에서 옛 시계(유휴·붙음·작업 상한·압박)는 손을 뗀다 ───────────────────────────
//  틀리면 티가 크다:
//   🔴 맡는 세션을 옛 시계가 걷으면 — 규칙이 상한 없이 지키는 것(보는 중 · 예약 깨움 대기 · 백그라운드)이 240·480·120분에 죽는다.
//   🔴 안 맡는 세션까지 손을 떼면 — grok·opencode·셸·옛 훅 세션을 아무도 안 끈다(옛 훅 claude 둘이 39시간 남은 실측 2026-10-16).
//   🔴 판정이 던졌는데 걷으면 — 모르는 채로 사람이 보던 세션을 죽인다(«모르면 안 죽인다»).

// T7-1 유휴 축: 맡는 세션은 10시간 놀아도 안 걷고 stopRule 로 센다 · 안 맡는 세션은 그대로 걷는다 · seam 재료가 그대로 간다
{
  const owned = sess({ id: "box-owned", lastActive: CUTOFF - 36_000 });
  const free = sess({ id: "box-free", lastActive: CUTOFF - 36_000 });
  const seen: Array<{ live: string[]; states: unknown[]; managed: string[]; done: unknown; asking: unknown }> = [];
  const { res, reaped } = await run({
    live: [owned, free],
    states: [{ id: "box-owned", kind: "human", claude_session_id: "c-1" } as { id: string }, { id: "box-free" }],
    managed: ["box-m"],
    stopRuleIds: async (live, states, managedIds, policy) => {
      seen.push({ live: live.map((s) => s.id), states: [...states], managed: [...managedIds], done: policy.stop_done_minutes, asking: policy.stop_asking_minutes });
      return new Set(["box-owned"]);
    },
  });
  assert.deepEqual(reaped, ["box-free"], "맡는 세션은 옛 시계가 안 걷는다 · 안 맡는 세션은 걷는다");
  assert.equal(res.skipReasons?.stopRule, 1);
  assert.equal(res.skipped, 1, "손 뗀 세션도 «건너뜀» 에 든다(scanned = 걷음 + 건너뜀)");
  assert.equal(seen.length, 2, "거르기 한 번 · 새로 읽은 목록으로 판정 한 번(#6820)");
  assert.deepEqual(seen[1]!.live, ["box-owned", "box-free"]);
  assert.deepEqual(seen[1]!.states, [{ id: "box-owned", kind: "human", claude_session_id: "c-1" }, { id: "box-free" }], "장부 행(종류·대화 id)을 그대로 넘긴다");
  assert.deepEqual(seen[1]!.managed, ["box-m"]);
  assert.deepEqual([seen[1]!.done, seen[1]!.asking], [3, 60], "정책은 이 워크스페이스의 정규화된 것(N·M 기본값 포함)");
}

// T7-2 붙음 상한(240)·작업 상한(480)도 맡는 세션엔 안 선다 — 보는 중·질의는 규칙이 판정한다
{
  const NOWS = NOW_SEC;
  const viewing = sess({ id: "box-view", attached: true, lastAttached: NOWS - 300 * 60, lastActive: NOWS - 300 * 60 });
  const asking = sess({ id: "box-ask", awaiting: true, agentState: "waiting", lastActive: NOWS - 600 * 60, lastViewed: NOWS - 600 * 60 } as Partial<SessionInfo>);
  const { res, reaped } = await run({
    ttl: 120, attachIdle: 240, busyIdle: 480, live: [viewing, asking],
    stopRuleIds: async () => new Set(["box-view", "box-ask"]),
  });
  assert.deepEqual(reaped, [], "규칙이 맡은 붙음·질의 세션을 옛 상한이 걷지 않는다");
  assert.equal(res.skipReasons?.stopRule, 2);
  //  같은 두 세션을 규칙이 안 맡으면(셀프호스트) 종전대로 옛 상한이 걷는다 — 무회귀.
  const before = await run({ ttl: 120, attachIdle: 240, busyIdle: 480, live: [viewing, asking], stopRuleIds: async () => new Set() });
  assert.deepEqual(before.reaped.sort(), ["box-ask", "box-view"]);
}

// T7-3 압박 축도 맡는 세션은 안 걷는다(그 워크스페이스의 판정으로) — 판정 seam 에 그 워크스페이스의 목록·장부 행·상시 id·정책이 그대로 간다
{
  const seen: Array<{ live: string[]; states: unknown[]; managed: string[]; done: unknown; pct: unknown }> = [];
  const { res, reaped } = await runPressure({
    workspaces: [one({ pressure_used_pct: 90, pressure_idle_minutes: P_IDLE, stop_done_minutes: 5 }, [pSess("p-owned"), pSess("p-free"), pSess("p-m")], {
      states: [{ id: "p-owned", kind: "human", claude_session_id: "c-1" } as { id: string }, { id: "p-free" }, { id: "p-m" }], managed: ["p-m"],
    })], usedPct: 95,
    stopRuleIds: (live, states, managedIds, policy) => {
      seen.push({ live: live.map((s) => s.id), states: [...states], managed: [...managedIds], done: policy.stop_done_minutes, pct: policy.pressure_used_pct });
      return new Set(["p-owned"]);
    },
  });
  assert.deepEqual(reaped, ["p-free"]);
  assert.equal(res.skipReasons.stopRule, 1);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0]!.live, ["p-owned", "p-free", "p-m"]);
  assert.deepEqual(seen[0]!.states, [{ id: "p-owned", kind: "human", claude_session_id: "c-1" }, { id: "p-free" }, { id: "p-m" }], "장부 행(종류·대화 id)을 그대로 넘긴다 — 비면 규칙이 지키는 세션이 «행 없음» 으로 옛 시계에 넘어간다");
  assert.deepEqual(seen[0]!.managed, ["p-m"]);
  assert.deepEqual([seen[0]!.done, seen[0]!.pct], [5, 90], "그 워크스페이스의 정규화된 정책");
}

// T7-4 판정이 던지면 그 판은 한 세션도 안 걷는다(모르면 안 죽인다) — 두 축 모두
{
  const { res, reaped } = await run({
    live: [sess({ id: "box-a", lastActive: CUTOFF - 999 })],
    stopRuleIds: async () => { throw new Error("규칙 모듈 판정 실패"); },
  });
  assert.deepEqual(reaped, []);
  assert.equal(res.skipReasons?.stopRule, 1);
  const p = await runPressure({
    workspaces: [one({ pressure_used_pct: 90, pressure_idle_minutes: P_IDLE }, [pSess("p-a")])], usedPct: 95,
    stopRuleIds: () => { throw new Error("규칙 모듈 판정 실패"); },
  });
  assert.deepEqual(p.reaped, []);
}

// T7-5 기본 seam(규칙 모듈)은 세션 컨테이너가 없는 배포(셀프호스트 — 이 시험 면)에서 아무것도 안 맡는다 → 종전 그대로 걷는다
//  ⓘ 매니지드였다면 규칙이 «끈다» 로 맡았을 세션이다(claude · 대화 id · 예약 칸 있는 턴 끝 보고 · 오래 놂) — 그래야 이 시험이 «배포를 가르는가» 를 본다.
{
  const { res, reaped } = await run({
    live: [sess({ id: "box-self", lastActive: CUTOFF - 999, agentState: "idle", lastReport: { phase: "idle", at: CUTOFF - 999, bg: 0, wake: 0, cron: 0 } } as Partial<SessionInfo>)],
    states: [{ id: "box-self", kind: "human", claude_session_id: "c-self" } as { id: string }],
  });
  assert.deepEqual(reaped, ["box-self"]);
  assert.equal(res.skipReasons?.stopRule, 0);
}

// T7-6 ⑥ 매니지드 판정(containerLiveJobs) — «작업 있음» 만 보호하고, 판정 불가는 회수기 규율대로 걷는다(S5)
{
  const asked: string[] = [];
  const { jobs, held } = await containerLiveJobs(new Set(["box-busy", "box-idle", "box-nopane", "box-throw", "box-empty"]),
    async (sid) => { asked.push(sid); return sid === "box-nopane" ? null : [28]; },
    async (sid) => {
      if (sid === "box-throw") throw new Error("중계 타임아웃");
      if (sid === "box-empty") return new Map();
      return inContainer(sid === "box-busy");
    });
  assert.deepEqual(asked.sort(), ["box-busy", "box-empty", "box-idle", "box-nopane", "box-throw"], "후보마다 그 세션을 지목해 묻는다");
  assert.deepEqual([...jobs], ["box-busy"], "판정 불가(pane 못 물음 · 프로브 실패 · 빈 표)는 보호하지 않는다 — 회수를 막지 않는다(S5)");
  assert.equal(held.size, 0, "보류 없이(압박 축)는 보류분도 없다");
}

// T7-7 (배선) 매니지드 ⑥ 의 갈래는 행동으로 본다 — session-reaper-managed.test.ts RM2(세션 컨테이너 env 를 켜고 지목 판정·보류를 확인).
//  종전 소스 문자열 검사는 구현 문자열을 얼리는 꼴이라 뺐다(격리 리뷰 B2 — 갈래를 `if (false)` 로 죽여도 초록이었다).

// T7-8 목록이 비었으면 판정 seam 을 부르지 않는다(새 헬퍼의 빈 입력 — 규칙 모듈을 괜히 적재하지 않는다)
{
  let calls = 0;
  const { res, reaped } = await run({ live: [], stopRuleIds: async () => { calls++; return new Set(); } });
  assert.deepEqual([calls, reaped.length, res.skipReasons?.stopRule], [0, 0, 0]);
}

// T7-9 화면 도장(lastViewed)도 «방금까지 보고 있었다» — 대화창으로 보던(tmux 에 안 붙은) 세션을 옛 시계가 걷지 않는다
{
  const viewed = sess({ id: "box-viewed", lastActive: CUTOFF - 36_000, lastViewed: NOW_SEC - 60 } as Partial<SessionInfo>);
  const stale = sess({ id: "box-stale", lastActive: CUTOFF - 36_000, lastViewed: CUTOFF - 60 } as Partial<SessionInfo>);
  const { res, reaped } = await run({ live: [viewed, stale], stopRuleIds: async () => new Set() });
  assert.deepEqual(reaped, ["box-stale"], "1분 전까지 보던 세션은 «최근» 이다 · TTL 넘게 안 본 세션은 걷는다");
  assert.equal(res.skipReasons?.recent, 1);
}

// T7-10 ⑥ 축별 처분 — 유휴 축은 «판정 불가» 보류를 청하고(holdUnknown) 압박 축은 안 청한다
{
  const idleOpts: unknown[] = [];
  invalidateSessionReclaimPolicyCache();
  await reapIdleSessions({
    loadPolicy: async () => ({ idle_ttl_minutes: TTL }), listLive: async () => [sess({ id: "box-i", lastActive: CUTOFF - 999 })],
    listStates: async () => [{ id: "box-i" }], listManaged: async () => [], reap: async () => {}, now,
    liveJobs: async (_ids, _t, o) => { idleOpts.push(o); return new Set(); }, stopRuleIds: async () => new Set(),
  });
  assert.deepEqual(idleOpts.map((o) => (o as { holdUnknown?: boolean }).holdUnknown), [true]);
  assert.ok((idleOpts[0] as { held?: unknown }).held instanceof Set, "보류분을 받을 자리(held)를 함께 넘긴다");
  const pOpts: unknown[] = [];
  await runPressure({ workspaces: [one({ pressure_used_pct: 90, pressure_idle_minutes: P_IDLE }, [pSess("p-x")])], usedPct: 95, jobOpts: pOpts });
  assert.deepEqual(pOpts.map((o) => (o as { holdUnknown?: boolean }).holdUnknown), [false]);
}

// T7-11 유휴 축의 «판정 불가» 보류 — 연달아 한도(UNKNOWN_HOLD_TICKS)번째에 접고 · 판정되면 연속이 끊기고 · 오래된 기록은 버린다
{
  assert.equal(UNKNOWN_HOLD_TICKS, 3);
  let nowMs = 1_000_000;
  const streak = new Map<string, { n: number; at: number }>();
  const hold = { key: (sid: string) => `t\u0000${sid}`, now: () => nowMs, limit: UNKNOWN_HOLD_TICKS, streak };
  const unknownFor = new Set(["box-u", "box-w"]);
  const tick = async (): Promise<string[]> => {
    const r = await containerLiveJobs(new Set(["box-u", "box-w", "box-n"]),
      async (sid) => (unknownFor.has(sid) ? null : [28]),        // 판정 불가 = pane 을 못 물음
      async () => inContainer(false), hold);
    assert.equal(r.jobs.size, 0, "보류분은 «작업 있음» 에 섞지 않는다");
    return [...r.held].sort();
  };
  assert.deepEqual(await tick(), ["box-u", "box-w"], "1번째 — 보류");
  nowMs += 300_000;
  assert.deepEqual(await tick(), ["box-u", "box-w"], "2번째 — 보류");
  unknownFor.delete("box-w");                                   // box-w 는 이번엔 판정됐다(작업 없음) — 연속이 끊긴다
  nowMs += 300_000;
  assert.deepEqual(await tick(), [], "3번째 — box-u 는 접고(작업 없음) · box-w 는 판정돼 보호 안 함");
  assert.equal(streak.has("t\u0000box-w"), false, "판정된 세션의 연속은 지운다");
  unknownFor.add("box-w");
  nowMs += 300_000;
  assert.deepEqual(await tick(), ["box-w"], "box-w 는 다시 1번째부터 · box-u 는 계속 접는다");
  nowMs += 61 * 60_000;                                         // 한 시간 넘게 안 갱신된 기록은 버린다
  streak.set("t\u0000box-old", { n: 2, at: 0 });
  await tick();
  assert.equal(streak.has("t\u0000box-old"), false);
  //  보류 없이(압박 축) — 판정 불가는 곧바로 «작업 없음»
  const p = await containerLiveJobs(new Set(["box-u"]), async () => null, async () => inContainer(false));
  assert.deepEqual([p.jobs.size, p.held.size], [0, 0]);
}

// T7-12~14 ★보류 × 퇴화 가드(재검토 차단) — 보류분은 가드가 세지 않고, 가드가 서도 걷지 않는다.
//  실제 containerLiveJobs 를 ⑥ seam 으로 물린다(기본 조립 liveJobSessions 의 매니지드 갈래와 같은 모양 — 그 갈래 자체는 RM3 가 env 로 본다).
async function holdRun(n: { jobs: number; unknown: number; none: number }): Promise<{ reaped: string[]; res: Awaited<ReturnType<typeof reapIdleSessions>> }> {
  const ids = [
    ...Array.from({ length: n.jobs }, (_, i) => `box-job-${i}`),
    ...Array.from({ length: n.unknown }, (_, i) => `box-unk-${i}`),
    ...Array.from({ length: n.none }, (_, i) => `box-none-${i}`),
  ];
  const hold = { key: (sid: string) => sid, now: () => 1, limit: UNKNOWN_HOLD_TICKS, streak: new Map<string, { n: number; at: number }>() };
  const reaped: string[] = [];
  invalidateSessionReclaimPolicyCache();
  const res = await reapIdleSessions({
    loadPolicy: async () => ({ idle_ttl_minutes: TTL }),
    listLive: async () => ids.map((id) => sess({ id, lastActive: CUTOFF - 36_000 })),
    listStates: async () => ids.map((id) => ({ id })), listManaged: async () => [],
    reap: async (id) => { reaped.push(id); }, now, stopRuleIds: async () => new Set(),
    liveJobs: async (cands, _t, o) => {
      const r = await containerLiveJobs(cands, async (sid) => (sid.startsWith("box-unk") ? null : [28]),
        async (sid) => inContainer(sid.startsWith("box-job")), o?.holdUnknown ? hold : undefined);
      for (const h of r.held) o?.held?.add(h);
      return r.jobs;
    },
  });
  return { reaped, res };
}
{
  //  T7-12 판정 불가 10개(대량 — 중계 장애의 모양) 첫 틱 → 하나도 안 걷는다(종전: 퇴화 가드가 «전부 작업 중» 으로 읽어 10개 다 걷었다)
  const a = await holdRun({ jobs: 0, unknown: 10, none: 0 });
  assert.deepEqual(a.reaped, [], "보류분은 퇴화 가드가 세지 않는다");
  assert.deepEqual([a.res.skipReasons?.jobsUnknown, a.res.skipReasons?.jobs], [10, 0]);
  assert.deepEqual([a.res.scanned, a.res.reaped.length, a.res.skipped], [10, 0, 10], "회계 — 스캔 = 걷음 + 건너뜀(보류분 포함)");
  //  T7-13 작업 확인 6 + 판정 불가 6 → 0건(작업 확인 6은 ⑥ 이 지키고, 판정 불가 6은 보류). 종전 재현: 12개 모두 걷혔다.
  const b = await holdRun({ jobs: 6, unknown: 6, none: 0 });
  assert.deepEqual(b.reaped, []);
  assert.deepEqual([b.res.skipReasons?.jobs, b.res.skipReasons?.jobsUnknown], [6, 6]);
  //  T7-14 판정 불가 11 + 작업 없음 확정 1 → 확정된 1만 걷는다 · 작업 확인 12개 전부(진짜 퇴화)면 가드는 종전대로 선다
  const c = await holdRun({ jobs: 0, unknown: 11, none: 1 });
  assert.deepEqual(c.reaped, ["box-none-0"]);
  const d = await holdRun({ jobs: 12, unknown: 0, none: 0 });
  assert.equal(d.reaped.length, 12, "보류분이 없는 진짜 퇴화(후보 전부 작업 확인)는 종전대로 ⑥ 을 무시한다");
  //  가드가 서면서 보류분도 있으면 — 정보 있는 후보(작업 10)는 종전 가드대로 걷고, 보류분(판정 불가 3)은 그대로 둔다
  const e = await holdRun({ jobs: 10, unknown: 3, none: 0 });
  assert.deepEqual(e.reaped.sort(), Array.from({ length: 10 }, (_, i) => `box-job-${i}`).sort(), "가드가 서도 보류분은 안 걷는다");
  assert.equal(e.res.skipReasons?.jobsUnknown, 3);
}

// T7-15 세션 컨테이너 프로브는 동시에 CONTAINER_PROBE_CONCURRENCY 개까지만(후보가 많아도 프로세스가 수백 뜨지 않게) — 그래도 전부 판정한다
{
  let inFlight = 0, peak = 0;
  const ids = new Set(Array.from({ length: 30 }, (_, i) => `box-c-${i}`));
  const r = await containerLiveJobs(ids, async () => [28], async (sid) => {
    inFlight++; peak = Math.max(peak, inFlight);
    await new Promise((res) => setTimeout(res, 5));
    inFlight--;
    return inContainer(Number(sid.split("-")[2]) % 10 === 7);   // 7 · 17 · 27
  });
  assert.ok(peak <= CONTAINER_PROBE_CONCURRENCY && peak > 1, `동시 프로브 ${peak}개`);
  assert.deepEqual([...r.jobs].sort(), ["box-c-17", "box-c-27", "box-c-7"], "줄을 세워도 전부 판정한다");
}

// #6820 정비가 함께 쓰는 목록(5초 안)은 거르는 데만 쓴다 — 걷을 것이 보이면 새로 읽은 목록으로 판정한다
{
  const sweep = async (recent: SessionInfo[], fresh: SessionInfo[]) => {
    invalidateSessionReclaimPolicyCache();
    const asked: string[] = [], reaped: string[] = [];
    const res = await reapIdleSessions({
      loadPolicy: async () => ({ idle_ttl_minutes: TTL }), listStates: async () => [{ id: "box-r" }], listManaged: async () => [], liveJobs: async () => new Set(),
      listLive: async (o) => { asked.push(o?.recent ? "함께" : "새로"); return o?.recent ? recent : fresh; },
      reap: async (id) => { reaped.push(id); }, now,
    });
    return { asked, reaped, skipped: res.skipped };
  };
  const old = [sess({ id: "box-r", lastActive: CUTOFF - 100 })], working = [sess({ id: "box-r", lastActive: NOW_SEC, working: true })];
  assert.deepEqual(await sweep(working, old), { asked: ["함께"], reaped: [], skipped: 1 }, "걷을 것이 없는데 목록을 또 읽었다");
  assert.deepEqual(await sweep(old, working), { asked: ["함께", "새로"], reaped: [], skipped: 1 }, "★ 묵은 목록만 믿고, 그사이 일을 시작한 세션을 걷었다(건너뛴 이유도 새 목록의 것만 센다)");
  assert.deepEqual(await sweep(old, []), { asked: ["함께", "새로"], reaped: [], skipped: 0 }, "★ 묵은 목록만 믿고, 이미 없는 세션을 걷었다");
  assert.deepEqual(await sweep(old, old), { asked: ["함께", "새로"], reaped: ["box-r"], skipped: 0 });
}

console.log("session-reaper(T7 #4697 — 하네스 종료 규칙과의 경계 · ⑥ 매니지드): all passed");
