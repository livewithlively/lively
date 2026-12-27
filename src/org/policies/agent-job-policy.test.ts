// 작업 컨테이너 정책(#4490 앱 v2-11 · 보존 #4828) — 값 해석 · 범위 · 축 사이 관계 · env 시드 · 출처 · 고치기 검증. 사양 엣지 표 Q 의 모든 행.
//
//  왜 이 파일이 있나: 이 값들이 워크스페이스가 노드 자리를 얼마나 쓰는지 · 한 사람의 구독을 몇 갈래로 먹는지를 정한다.
//   «사람당 동시 ≤ 워크스페이스 동시» 가 깨지면 사람당 상한이 장식이 되고, 기본 실행 시간이 최대를 넘으면 기본값이 최대를 뚫는다.
//   그리고 관리자가 어긋난 조합을 적었을 때 **조용히 접어 저장하면** 나중에 동시 상한을 올려도 그 값이 되살아나지 않는다(Q7).
import assert from "node:assert/strict";
import {
  DEFAULT_AGENT_JOB_POLICY as D, AGENT_JOB_POLICY_RANGE as R, AGENT_JOB_SEAT_KEYS, AgentJobPolicyInputError, agentJobPolicyPatchError, agentJobPolicySource, nextAgentJobPolicyRow,
  normalizeAgentJobPolicy, resolveAgentJobPolicy,
} from "./agent-job-policy.js";
import { DEFAULT_AI_RUN_POLICY } from "./ai-run-policy.js";

let pass = 0;
const t = (name: string, fn: () => void): void => {
  try { fn(); } catch (e) { console.log(`not ok  ${name}`); throw e; }
  pass++;
  console.log(`ok  ${name}`);
};
const ENV = ["LIVELY_AGENT_JOB_MAX_RUNNING", "LIVELY_AGENT_JOB_MAX_RUNNING_PER_MEMBER", "LIVELY_AGENT_JOB_MAX_QUEUED", "LIVELY_AGENT_JOB_DEFAULT_TIMEOUT_MIN", "LIVELY_AGENT_JOB_MAX_TIMEOUT_MIN",
  "LIVELY_AGENT_JOB_KEEP_DAYS", "LIVELY_AGENT_JOB_MEMORY_MAX_MB"];
const withEnv = <T>(vals: Record<string, string>, fn: () => T): T => {
  const old = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  for (const k of ENV) delete process.env[k];
  Object.assign(process.env, vals);
  try { return fn(); } finally { for (const k of ENV) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } }
};

t("Q1 기본값 — 상민 2026-10-16 결정(한 사람당 2 · 대기 20 · 대기 30분 · 실행 15/60분 · 무응답 90초) + 동시 5 · 공용 시트 5(2026-12-21 결정 #6667) + 시작 상한 180초 · 보존 90일(2026-10-19 결정) · 작업 메모리 3072MB(2026-10-28 결정 #5082) · API 키 대화 기록 14일(#5101)", () => withEnv({}, () => {
  assert.deepEqual(resolveAgentJobPolicy({}), {
    max_running: 5, max_running_per_member: 2, max_running_per_service_seat: 5, max_queued: 20, queue_wait_min: 30,
    default_timeout_min: 15, max_timeout_min: 60, silent_sec: 90, start_timeout_sec: 180, keep_days: 90, transcript_keep_days: 14, memory_max_mb: 3072,
  });
  assert.deepEqual(resolveAgentJobPolicy(null), D);
}));

t("Q2 범위 — 정확히 경계는 그대로 · 밖이면 경계로 접고 · 숫자가 아니면 기본값(노브 clampInt 규칙)", () => withEnv({}, () => {
  for (const k of Object.keys(R) as Array<keyof typeof R>) {
    const [lo, hi] = R[k];
    //  사람당 동시는 축 사이 관계(≤ 워크스페이스 동시 5)가 뒤따라 접으므로 따로 본다(Q3).
    if (k === "max_running_per_member" || k === "max_running_per_service_seat") continue;   // #5081 공용 시트 상한도 같은 관계(Q10)
    assert.equal(normalizeAgentJobPolicy({ [k]: lo })[k], lo, `${k} 최소 ${lo}`);
    assert.equal(normalizeAgentJobPolicy({ [k]: lo - 1 })[k], lo, `${k} 최소 밑은 최소로`);
    if (k !== "default_timeout_min") assert.equal(normalizeAgentJobPolicy({ [k]: hi + 1 })[k], hi, `${k} 최대 위는 최대로`);
    assert.equal(normalizeAgentJobPolicy({ [k]: "abc" as unknown as number })[k], D[k], `${k} 숫자 아님은 기본값`);
    assert.equal(normalizeAgentJobPolicy({ [k]: Number.NaN })[k], D[k], `${k} NaN 은 기본값`);
  }
  assert.equal(normalizeAgentJobPolicy({ max_queued: 0 }).max_queued, 0, "대기열 0 = 대기열 없음(유효한 선택)");
}));

t("Q3 읽을 때의 불변식 — 사람당 동시 ≤ 워크스페이스 동시 · 기본 시간 ≤ 최대 시간", () => withEnv({}, () => {
  const a = resolveAgentJobPolicy({ max_running: 3, max_running_per_member: 7 });
  assert.equal(a.max_running_per_member, 3);
  const b = resolveAgentJobPolicy({ default_timeout_min: 90, max_timeout_min: 30 });
  assert.equal(b.default_timeout_min, 30);
  const c = resolveAgentJobPolicy({ max_running: 5, max_running_per_member: 4, default_timeout_min: 10, max_timeout_min: 20 });
  assert.equal(c.max_running_per_member, 4, "지키는 값은 그대로");
  assert.equal(c.default_timeout_min, 10);
}));

t("Q4 env 시드 — DB 에 키가 없을 때만 · DB 가 이긴다 · 범위 밖 시드는 경계로 · 숫자 아닌 시드는 기본으로", () => {
  withEnv({ LIVELY_AGENT_JOB_MAX_RUNNING: "5" }, () => {
    assert.equal(resolveAgentJobPolicy({}).max_running, 5);
    assert.equal(resolveAgentJobPolicy({ max_running: 3 }).max_running, 3);
  });
  withEnv({ LIVELY_AGENT_JOB_MAX_RUNNING: "999" }, () => assert.equal(resolveAgentJobPolicy({}).max_running, R.max_running[1]));
  withEnv({ LIVELY_AGENT_JOB_MAX_RUNNING: "많이" }, () => assert.equal(resolveAgentJobPolicy({}).max_running, D.max_running));
});

t("Q5 출처 — 관리 설정 · env 시드 · 코드 기본값", () => {
  withEnv({}, () => {
    assert.equal(agentJobPolicySource({}), "default");
    assert.equal(agentJobPolicySource({ max_queued: 5 }), "db");
  });
  withEnv({ LIVELY_AGENT_JOB_MAX_QUEUED: "50" }, () => assert.equal(agentJobPolicySource({}), "env"));
});

t("Q6 고치기 검증 — 지키는 조합은 통과(안 적은 칸은 지금 쓰는 값으로 견준다)", () => withEnv({}, () => {
  assert.equal(agentJobPolicyPatchError({}), null);
  assert.equal(agentJobPolicyPatchError({ max_running: 6, max_running_per_member: 6 }), null, "같아도 된다");
  assert.equal(agentJobPolicyPatchError({ max_running: 4 }), null);
  assert.equal(agentJobPolicyPatchError({ max_timeout_min: 120, default_timeout_min: 120 }), null);
}));

t("Q7 고치기 검증 — 어긋난 조합은 거절한다(조용히 접어 저장하지 않는다)", () => withEnv({}, () => {
  //  사람당 6 만 적으면 지금 동시 상한(5)을 넘는다 → 거절. 접어서 5 로 저장하면 나중에 동시를 올려도 6 이 안 돌아온다.
  assert.match(agentJobPolicyPatchError({ max_running_per_member: 6 }) ?? "", /max_running_per_member\(6\).*max_running\(5\)/);
  assert.equal(agentJobPolicyPatchError({ max_running_per_member: 5 }), null, "기본 동시와 같으면 된다(경계)");
  assert.match(agentJobPolicyPatchError({ max_running: 3, max_running_per_member: 4 }) ?? "", /이하/);
  assert.match(agentJobPolicyPatchError({ default_timeout_min: 90 }) ?? "", /default_timeout_min\(90\).*max_timeout_min\(60\)/);
  //  env 시드가 동시 상한을 올려 두었으면 그 값으로 견준다.
  withEnv({ LIVELY_AGENT_JOB_MAX_RUNNING: "8" }, () => assert.equal(agentJobPolicyPatchError({ max_running_per_member: 6 }), null));
}));

t("Q8 보존 일수(#4828) — 0 은 무기한(유효한 선택) · 범위 0~3650 · env 시드 · 다른 축과 엮이지 않는다", () => withEnv({}, () => {
  assert.equal(normalizeAgentJobPolicy({ keep_days: 0 }).keep_days, 0, "0 = 지우지 않는다");
  assert.deepEqual([R.keep_days[0], R.keep_days[1]], [0, 3650]);
  assert.equal(normalizeAgentJobPolicy({ keep_days: 7 }).keep_days, 7);
  withEnv({ LIVELY_AGENT_JOB_KEEP_DAYS: "30" }, () => {
    assert.equal(resolveAgentJobPolicy({}).keep_days, 30, "env 시드");
    assert.equal(resolveAgentJobPolicy({ keep_days: 0 }).keep_days, 0, "DB 의 0(무기한)이 env 를 이긴다");
  });
  assert.equal(agentJobPolicyPatchError({ keep_days: 3650 }), null, "다른 축과 관계가 없다");
}));

t("Q9 작업 메모리 상한(#5082) — 0 은 상한 없음(유효한 선택) · 범위 0~65536 · env 시드 · DB 가 이긴다 · 다른 축과 엮이지 않는다", () => withEnv({}, () => {
  assert.equal(normalizeAgentJobPolicy({ memory_max_mb: 0 }).memory_max_mb, 0, "0 = 상한 없음");
  assert.deepEqual([R.memory_max_mb[0], R.memory_max_mb[1]], [0, 65536]);
  assert.equal(normalizeAgentJobPolicy({ memory_max_mb: 2048 }).memory_max_mb, 2048);
  assert.equal(normalizeAgentJobPolicy({ memory_max_mb: 65536 }).memory_max_mb, 65536, "최대 그대로");
  assert.equal(normalizeAgentJobPolicy({ memory_max_mb: 65537 }).memory_max_mb, 65536, "최대 위는 최대로");
  withEnv({ LIVELY_AGENT_JOB_MEMORY_MAX_MB: "4096" }, () => {
    assert.equal(resolveAgentJobPolicy({}).memory_max_mb, 4096, "env 시드");
    assert.equal(resolveAgentJobPolicy({ memory_max_mb: 0 }).memory_max_mb, 0, "DB 의 0(상한 없음)이 env 를 이긴다");
  });
  assert.equal(agentJobPolicyPatchError({ memory_max_mb: 0 }), null, "다른 축과 관계가 없다");
  assert.equal(agentJobPolicySource({ memory_max_mb: 1024 }), "db", "관리자가 적은 값은 관리 설정 출처");
}));

t("Q11 모델 호출 동시 상한 — 에이전트가 상한까지 돌아도 서로의 호출을 밀어내지 않는다(에이전트 동시 상한의 두 배 이상)", () => {
  assert.ok(DEFAULT_AI_RUN_POLICY.max_inflight >= D.max_running * 2, `모델 호출 ${DEFAULT_AI_RUN_POLICY.max_inflight} · 에이전트 ${D.max_running}`);
});

t("Q10 공용 시트 상한(#5081) — 기본 5(워크스페이스 동시와 같다) · 범위 1~20 · ≤ 워크스페이스 동시(읽을 때 접고 · 고칠 때 거절) · 같아도 된다(경계)", () => withEnv({}, () => {
  assert.equal(D.max_running_per_service_seat, D.max_running, "공용 구독으로 도는 에이전트만 더 적은 자리에서 막히지 않는다");
  assert.deepEqual(R.max_running_per_service_seat, [1, 20]);
  assert.equal(resolveAgentJobPolicy({ max_running: 3, max_running_per_service_seat: 7 }).max_running_per_service_seat, 3, "읽을 때 워크스페이스 동시로 접는다");
  assert.equal(resolveAgentJobPolicy({ max_running: 20, max_running_per_service_seat: 21 }).max_running_per_service_seat, 20, "범위 위는 최대로");
  assert.equal(resolveAgentJobPolicy({ max_running_per_service_seat: 0 }).max_running_per_service_seat, 1, "범위 밑은 최소로");
  assert.match(agentJobPolicyPatchError({ max_running_per_service_seat: 6 }) ?? "", /max_running_per_service_seat\(6\).*max_running\(5\)/, "기본 동시 5 보다 크면 거절");
  assert.equal(agentJobPolicyPatchError({ max_running: 4, max_running_per_service_seat: 4 }), null, "같으면 된다(경계)");
  assert.match(agentJobPolicyPatchError({ max_running: 4, max_running_per_service_seat: 5 }) ?? "", /이하/, "하나 넘으면 거절(경계)");
  //  이 칸이 생기기 전에 동시 1 로 적어 둔 워크스페이스 — 다른 칸을 고쳐도 «기본 5 > 1» 로 거절하지 않는다(안 적었으면 읽을 때 접는다)
  assert.equal(agentJobPolicyPatchError({ max_running: 1, max_running_per_member: 1 }), null, "공용 시트 칸을 안 적었으면 견주지 않는다");
  assert.equal(agentJobPolicyPatchError({ max_running: 1, max_running_per_member: 1, keep_days: 30 }), null, "다른 칸 고치기");
  assert.equal(resolveAgentJobPolicy({ max_running: 1, max_running_per_member: 1 }).max_running_per_service_seat, 1, "읽을 때 동시 1 로 접는다");
  assert.match(agentJobPolicyPatchError({ max_running: 1, max_running_per_member: 1, max_running_per_service_seat: 2 }) ?? "", /max_running_per_service_seat\(2\)/, "적었으면 견준다");
  withEnv({ LIVELY_AGENT_JOB_MAX_RUNNING_PER_SERVICE_SEAT: "6", LIVELY_AGENT_JOB_MAX_RUNNING: "8" }, () => assert.equal(resolveAgentJobPolicy({}).max_running_per_service_seat, 6, "env 시드"));
}));

// ── 고치기(#6830) — 저장된 값 + 입력 → 저장할 값 ──
const SEATS = { max_running: 8, max_running_per_member: 3, max_running_per_service_seat: 8 };
t("Q12 준 칸만 바뀐다 · null 은 그 칸만 비운다 · 빈 입력은 아무것도 바꾸지 않는다 · 저장된 잡값은 옮기지 않는다", () => withEnv({}, () => {
  assert.deepEqual(nextAgentJobPolicyRow({ max_queued: 7 }, { max_running: 9 }, false), { max_running: 9, max_queued: 7 });
  assert.deepEqual(nextAgentJobPolicyRow({ ...SEATS, keep_days: 30 }, { max_running_per_member: null }, false), { max_running: 8, max_running_per_service_seat: 8, keep_days: 30 });
  assert.deepEqual(nextAgentJobPolicyRow(SEATS, {}, false), SEATS); assert.deepEqual(nextAgentJobPolicyRow(SEATS, {}, true), SEATS);
  assert.deepEqual(nextAgentJobPolicyRow({ max_queued: "7", zzz: 1 }, { keep_days: 0 }, false), { keep_days: 0 });
}));
t("Q13 ★ 되돌리기 — 스스로 정하는 곳은 모두 비우고, 라이블리가 정하는 곳은 동시 실행 수를 남긴다", () => withEnv({}, () => {
  assert.deepEqual(nextAgentJobPolicyRow({ ...SEATS, keep_days: 30 }, { reset: true }, false), {});
  assert.deepEqual(nextAgentJobPolicyRow({ ...SEATS, keep_days: 30 }, { reset: true, max_running: 20 }, true), SEATS, "함께 보낸 값은 보지 않는다");
  assert.deepEqual([...AGENT_JOB_SEAT_KEYS].sort(), Object.keys(SEATS).sort(), "동시에 몇 개까지 도나를 정하는 칸은 이 셋이다");
}));
t("Q14 틀린 입력은 거절한다 — 범위 밖 · 소수 · 글자 · 비우고 나서 어긋난 관계. 경계는 받는다", () => withEnv({}, () => {
  for (const v of [0, 21, 2.5, "5", "", NaN, true, {}]) assert.throws(() => nextAgentJobPolicyRow({}, { max_running: v }, false), AgentJobPolicyInputError, JSON.stringify(v));
  assert.throws(() => nextAgentJobPolicyRow(SEATS, { max_running: null }, false), /max_running_per_member|max_running_per_service_seat/, "전체를 비우면 기본 5 인데 공용 시트 8 이 남는다");
  assert.throws(() => nextAgentJobPolicyRow({}, { max_running: 1 }, false), AgentJobPolicyInputError, "계정당 기본 2 > 1");
  assert.deepEqual(nextAgentJobPolicyRow({}, { max_running: 1, max_running_per_member: 1 }, false), { max_running: 1, max_running_per_member: 1 });
  assert.deepEqual(nextAgentJobPolicyRow({}, { max_running: 20 }, false), { max_running: 20 });
}));

console.log(`# ${pass} pass`);
