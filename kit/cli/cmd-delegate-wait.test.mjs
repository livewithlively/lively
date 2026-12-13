// #6174 — `lively delegate` 가 **끝나지 않던** 세 갈래. 2026-12-13 운영: 백그라운드로 건 이 명령 셋이 20일째 살아 그 세션 컨테이너를 붙잡았다.
//  셋 다 «노드에 배치되기 전에 실패·취소된 위탁» 이었고, 서버는 그때 `status:"failed"|"canceled"` 를 주면서 `done:false` 였다(그런 위탁 6,303건).
//  사양: 이 명령은 위탁이 끝나면 끝난다 — 서버가 done 을 안 실어도(옛 서버), 그 위탁이 없어도, 접속 열쇠가 죽어도, 게이트웨이가 오래 안 닿아도.
//  틀리면 티가 크다:
//   🔴 끝난 위탁을 계속 기다리면 — 그 명령을 건 세션이 «백그라운드 작업 있음» 으로 영영 남는다(이번 누수).
//   🔴 도는 위탁을 끝났다고 읽으면 — 결과를 못 받고 실패로 보고한다.
//   🔴 잠깐의 끊김에 그만두면 — 게이트웨이 롤(수십 초)마다 위탁 미러가 죽는다.
import { strict as assert } from "node:assert";
import test from "node:test";
import {
  followDelegateLogs, logsReplyDone, isTerminalDelegateError, offlineMaxMs, delegateFailureLine, DELEGATE_OFFLINE_MAX_MS, DELEGATE_GONE_STREAK,
  attemptMoved,
} from "./cmd-delegate.mjs";

/** 대본대로 답하는 가짜 서버 — 항목이 Error 면 던진다. 대본이 끝나면 시험이 무한 루프에 빠지지 않게 던진다. */
function harness(script, o = {}) {
  let nowMs = 1_000_000;
  const calls = [], notes = [], chunks = [], sleeps = [], restarts = [];
  const io = {
    api: async (path) => {
      calls.push(path);
      if (!script.length) throw Object.assign(new Error("대본 끝 — 루프가 멈추지 않았다"), { status: 404, scriptEnd: true });
      const x = script.shift();
      if (x instanceof Error) throw x;
      return x;
    },
    sleep: async (ms) => { sleeps.push(ms); nowMs += o.sleepAdvanceMs ?? ms; },
    now: () => nowMs,
    note: (m) => notes.push(m),
    chunk: (c) => chunks.push(c),
    restart: (at) => { restarts.push(at); if (o.dropOnRestart) chunks.length = 0; },
    ...(o.offlineMaxMs !== undefined ? { offlineMaxMs: o.offlineMaxMs } : {}),
  };
  return { io, calls, notes, chunks, sleeps, restarts };
}
const httpErr = (status) => Object.assign(new Error(`게이트웨이 오류 ${status}`), { status });
const netErr = () => new Error("fetch failed (ECONNREFUSED)");

test("D1 배치 전에 실패한 위탁(옛 서버: status failed · done false)은 한 번 묻고 끝난다", async () => {
  const h = harness([{ status: "failed", pending: false, chunk: "", next: 0, done: false, exit: null }]);
  assert.deepEqual(await followDelegateLogs(12893, h.io), { exit: null });
  assert.deepEqual(h.calls, ["/api/ui/delegate/12893/logs?from=0"], "배선 — 그 위탁의 로그를 물었다");
});
test("D2 배치 전에 취소된 위탁도 끝난다 · 새 서버의 done:true 도 같다", async () => {
  assert.deepEqual(await followDelegateLogs(1, harness([{ status: "canceled", pending: false, chunk: "", next: 0, done: false, exit: null }]).io), { exit: null });
  assert.deepEqual(await followDelegateLogs(1, harness([{ status: "failed", pending: false, chunk: "", next: 0, done: true, exit: null }]).io), { exit: null });
});
test("D3 대기(queued) → 실행 → 끝 — 대기 동안은 계속 묻고, 끝의 종료 코드를 돌려준다", async () => {
  const h = harness([
    { status: "queued", pending: true, chunk: "", next: 0, done: false, exit: null },
    { status: "queued", pending: true, chunk: "", next: 0, done: false, exit: null },
    { status: "running", pending: false, chunk: "", next: 0, done: false, exit: null },
    { status: "running", pending: false, chunk: "a\n", next: 2, done: false, exit: null },
    { status: "done", pending: false, chunk: "b\n", next: 4, done: true, exit: 0 },
    { status: "done", pending: false, chunk: "", next: 4, done: true, exit: 0 },   // 끝난 뒤 남은 조각이 없는지 한 번 더 묻는다(#6174 후속 — B3)
  ]);
  assert.deepEqual(await followDelegateLogs(7, h.io), { exit: 0 });
  assert.deepEqual(h.chunks, ["a\n", "b\n"]);
  assert.deepEqual(h.calls.slice(-3), ["/api/ui/delegate/7/logs?from=0", "/api/ui/delegate/7/logs?from=2", "/api/ui/delegate/7/logs?from=4"], "읽은 자리부터 이어 묻는다");
  assert.deepEqual(h.notes, ["적합한 노드를 기다리는 중…", "워커에서 실행 중…"], "같은 안내를 판마다 되풀이하지 않는다");
});
test("D4 실행 중(running · done false)은 끝이 아니다 — 조각이 없어도 계속 묻는다", async () => {
  const h = harness([
    { status: "running", pending: false, chunk: "", next: 0, done: false, exit: null },
    { status: "running", pending: false, chunk: "", next: 0, done: false, exit: null },
    { status: "running", pending: false, chunk: "x", next: 1, done: true, exit: 3 },
    { status: "running", pending: false, chunk: "", next: 1, done: true, exit: 3 },   // 남은 조각 확인(B3)
  ]);
  assert.deepEqual(await followDelegateLogs(7, h.io), { exit: 3 });
  assert.equal(h.calls.length, 4);
});
test("D5 상태는 종결인데 읽을 조각이 아직 있으면(done 표시 없음) 조각을 받고 다음 판에 끝난다", async () => {
  const h = harness([
    { status: "failed", pending: false, chunk: "tail", next: 4, done: false, exit: null },
    { status: "failed", pending: false, chunk: "", next: 4, done: false, exit: null },
  ]);
  assert.deepEqual(await followDelegateLogs(7, h.io), { exit: null });
  assert.deepEqual(h.chunks, ["tail"]);
  assert.equal(h.calls[1], "/api/ui/delegate/7/logs?from=4");
});
test("D6 그 위탁이 없다(404) · 접속 열쇠가 죽었다(401·403) — 연달아 두 번 같은 답이면 그만둔다(세 번째는 묻지 않는다)", async () => {
  assert.equal(DELEGATE_GONE_STREAK, 2);
  for (const st of [404, 401, 403]) {
    const h = harness([httpErr(st), httpErr(st), { status: "done", done: true, exit: 0 }]);
    const r = await followDelegateLogs(7, h.io);
    assert.equal(r.gaveUp, "gone", String(st));
    assert.equal(r.error.status, st);
    assert.equal(h.calls.length, 2, `${st} — 두 번 묻고 끝`);
  }
});
test("D6b 한 번뿐인 404(게이트웨이를 갈아 끼우는 순간)는 다시 묻는다 — 돌아오면 정상으로 끝나고, 사이에 닿으면 셈을 다시 한다", async () => {
  const run = { status: "running", pending: false, chunk: "", next: 0, done: false, exit: null };
  const h = harness([httpErr(404), run, httpErr(404), run, httpErr(403), netErr(), httpErr(404), { ...run, done: true, exit: 0 }]);
  assert.deepEqual(await followDelegateLogs(7, h.io), { exit: 0 });
});
test("D6c 200 인데 본문이 비었거나 모양이 아니면 죽지 않고 다시 묻는다", async () => {
  const h = harness([null, "<html>", { status: "running", pending: false, chunk: "", next: 0, done: true, exit: 0 }]);
  assert.deepEqual(await followDelegateLogs(7, h.io), { exit: 0 });
  assert.equal(h.calls.length, 3);
});
test("D7 잠깐의 끊김(네트워크 · 5xx)은 다시 묻는다 — 돌아오면 정상으로 끝난다", async () => {
  const h = harness([netErr(), httpErr(502), httpErr(500), { status: "running", pending: false, chunk: "ok", next: 2, done: true, exit: 0 },
    { status: "running", pending: false, chunk: "", next: 2, done: true, exit: 0 }]);   // 남은 조각 확인(B3)
  assert.deepEqual(await followDelegateLogs(7, h.io), { exit: 0 });
  assert.equal(h.notes.filter((n) => n.startsWith("(재연결")).length, 3);
});
test("D8 경계 — 연달아 못 닿은 시간이 상한에 닿으면 그만둔다 · 그 직전까지는 계속 묻는다", async () => {
  //  한 번 실패할 때마다 시계가 2초 간다(sleep 2000). 상한 10초 = 첫 실패에서 10초째 실패(6번째)에 그만둔다.
  const h = harness([netErr(), netErr(), netErr(), netErr(), netErr(), netErr(), netErr()], { offlineMaxMs: 10_000 });
  const r = await followDelegateLogs(7, h.io);
  assert.equal(r.gaveUp, "offline");
  assert.equal(h.calls.length, 6, "0·2·4·6·8초의 실패는 다시 묻고, 10초째 실패에서 그만둔다");
});
test("D9 끊김 사이에 한 번이라도 닿으면 시계를 처음부터 다시 센다", async () => {
  const run = { status: "running", pending: false, chunk: "", next: 0, done: false, exit: null };
  const h = harness([netErr(), netErr(), netErr(), netErr(), run, netErr(), netErr(), netErr(), netErr(), { ...run, done: true, exit: 0 }], { offlineMaxMs: 10_000 });
  assert.deepEqual(await followDelegateLogs(7, h.io), { exit: 0 });
});
test("D10 상한 — 기본 30분 · env 의 양수 초만 받는다(0 · 음수 · 잡값은 기본)", () => {
  assert.equal(DELEGATE_OFFLINE_MAX_MS, 30 * 60_000);
  assert.equal(offlineMaxMs({}), DELEGATE_OFFLINE_MAX_MS);
  assert.equal(offlineMaxMs({ LIVELY_DELEGATE_OFFLINE_MAX_SEC: "90" }), 90_000);
  for (const v of ["0", "-5", "abc", ""]) assert.equal(offlineMaxMs({ LIVELY_DELEGATE_OFFLINE_MAX_SEC: v }), DELEGATE_OFFLINE_MAX_MS, v);
});
test("D11 판정 함수 — 끝남 · 소용없는 오류", () => {
  assert.equal(logsReplyDone({ status: "running", chunk: "", done: false }), false);
  assert.equal(logsReplyDone({ status: "queued", pending: true, chunk: "", done: false }), false);
  assert.equal(logsReplyDone({ status: "running", chunk: "", done: true }), true);
  assert.equal(logsReplyDone({ status: "done", chunk: "", done: false }), true);
  assert.equal(logsReplyDone({ status: "failed", chunk: "x", done: false }), false);
  assert.equal(logsReplyDone(undefined), false);
  assert.deepEqual([404, 401, 403, 500, 502, 409, undefined].map((s) => isTerminalDelegateError({ status: s })), [true, true, true, false, false, false, false]);
  assert.equal(isTerminalDelegateError(new Error("fetch failed")), false);
});
test("D12 실패 한 줄 — 취소는 취소라고 · 배치 안 된 위탁엔 «워커 세션» 안내를 붙이지 않는다", () => {
  assert.equal(delegateFailureLine({ id: 12894, status: "canceled", placed: false, error: null, exitCode: null }), "위탁 #12894 은 취소됐습니다");
  const unplaced = delegateFailureLine({ id: 12893, status: "failed", placed: false, error: "대기 시간 초과(10분) — 가용 노드 없음", exitCode: null });
  assert.equal(unplaced, "위탁 실패: 대기 시간 초과(10분) — 가용 노드 없음");
  assert.match(delegateFailureLine({ id: 1, status: "failed", placed: true, error: null, exitCode: 2 }), /exit 2.*워커 세션은 보존됨/);
});

// ── 다시 배치(#6174 후속) ─────────────────────────────────────────────────────────────────────────
//  시도마다 로그 파일은 0 바이트부터 새로 시작한다(서버가 stream.jsonl 을 지우고 새로 쓴다 · 다른 노드면 폴더도 다르다). 종전 CLI 는 앞 시도에서
//  센 from 을 그대로 들고 물어, 새 로그의 앞 from 바이트를 건너뛰었다(새 로그가 그보다 짧으면 한 줄도 못 받았다).
const LOGS = (id, from) => `/api/ui/delegate/${id}/logs?from=${from}`;
test("B0 attemptMoved — 시도가 바뀌었고 그 시도에서 읽은 바이트가 있을 때만", () => {
  assert.deepEqual(
    [[NaN, 1, 0], [1, 1, 500], [1, 2, 500], [1, 2, 0], [1, NaN, 500], [0, 1, 0]].map(([seen, now, from]) => attemptMoved(seen, now, from)),
    [false, false, true, false, false, false]);
});
test("B1 다시 배치되면 앞 오프셋으로 읽힌 조각은 버리고 0 부터 다시 받는다", async () => {
  const h = harness([
    { status: "running", pending: false, attempt: 1, chunk: "A".repeat(500), next: 500, done: false, exit: null },
    { status: "queued", pending: true, attempt: 1, chunk: "", next: 500, done: false, exit: null },
    { status: "running", pending: false, attempt: 2, chunk: "중간부터", next: 512, done: false, exit: null },   // 새 로그의 500 바이트째부터 — 버려야 한다
    { status: "running", pending: false, attempt: 2, chunk: "처음부터 전부", next: 700, done: false, exit: null },
    { status: "done", pending: false, attempt: 2, chunk: "", next: 700, done: true, exit: 0 },
  ]);
  assert.deepEqual(await followDelegateLogs(7, h.io), { exit: 0 });
  assert.deepEqual(h.calls, [LOGS(7, 0), LOGS(7, 500), LOGS(7, 500), LOGS(7, 0), LOGS(7, 700)], "시도가 바뀐 것을 본 다음 물음은 from=0");
  assert.deepEqual(h.chunks, ["A".repeat(500), "처음부터 전부"], "앞 오프셋으로 읽힌 조각은 받지 않았다");
  assert.deepEqual(h.restarts, [2], "읽다 만 줄 · 뽑아 둔 결과를 버리라는 신호 한 번");
  assert.ok(h.notes.some((n) => /다시 배치/.test(n)), "사람에게 알렸다");
});
test("B2 옛 서버(attempt 를 안 싣는다)에선 종전과 같다 — 0 으로 되돌리지 않는다", async () => {
  const h = harness([
    { status: "running", pending: false, chunk: "x".repeat(10), next: 10, done: false, exit: null },
    { status: "running", pending: false, chunk: "y".repeat(5), next: 15, done: false, exit: null },
    { status: "done", pending: false, chunk: "", next: 15, done: true, exit: 0 },
  ]);
  assert.deepEqual(await followDelegateLogs(8, h.io), { exit: 0 });
  assert.deepEqual(h.calls, [LOGS(8, 0), LOGS(8, 10), LOGS(8, 15)]);
  assert.deepEqual(h.restarts, []);
});
test("B3 끝났어도 방금 조각을 받았으면 한 번 더 묻는다 — 남은 꼬리(결과 줄)를 놓치지 않는다", async () => {
  const h = harness([
    { status: "done", pending: false, attempt: 1, chunk: "앞 256KB", next: 100, done: true, exit: 0 },
    { status: "done", pending: false, attempt: 1, chunk: "꼬리(결과 줄)", next: 130, done: true, exit: 0 },
    { status: "done", pending: false, attempt: 1, chunk: "", next: 130, done: true, exit: 0 },
  ]);
  assert.deepEqual(await followDelegateLogs(9, h.io), { exit: 0 });
  assert.deepEqual(h.calls, [LOGS(9, 0), LOGS(9, 100), LOGS(9, 130)]);
  assert.deepEqual(h.chunks, ["앞 256KB", "꼬리(결과 줄)"]);
  assert.deepEqual(h.sleeps, [], "조각을 받는 동안은 쉬지 않고 곧바로 다시 묻는다");
});
test("B4 끝났고 조각이 없으면 한 번 묻고 끝난다", async () => {
  const h = harness([{ status: "done", pending: false, attempt: 1, chunk: "", next: 0, done: true, exit: 3 }]);
  assert.deepEqual(await followDelegateLogs(10, h.io), { exit: 3 });
  assert.equal(h.calls.length, 1);
});
test("B5 시도가 바뀌었어도 읽은 것이 없으면(from 0) 그 조각을 그대로 받는다", async () => {
  const h = harness([
    { status: "queued", pending: true, attempt: 0, chunk: "", next: 0, done: false, exit: null },
    { status: "running", pending: false, attempt: 1, chunk: "첫 조각", next: 9, done: false, exit: null },
    { status: "done", pending: false, attempt: 1, chunk: "", next: 9, done: true, exit: 0 },
  ]);
  assert.deepEqual(await followDelegateLogs(11, h.io), { exit: 0 });
  assert.deepEqual(h.chunks, ["첫 조각"]);
  assert.deepEqual(h.restarts, []);
  assert.deepEqual(h.calls, [LOGS(11, 0), LOGS(11, 0), LOGS(11, 9)]);
});
test("B6 시도가 바뀐 응답에 done 이 함께 와도 그 자리에서 끝내지 않는다 — 0 부터 다시 받아 끝난다", async () => {
  const h = harness([
    { status: "running", pending: false, attempt: 1, chunk: "a".repeat(40), next: 40, done: false, exit: null },
    { status: "done", pending: false, attempt: 2, chunk: "", next: 20, done: true, exit: 0 },          // 새 로그(20바이트)가 앞 오프셋보다 짧다 — 종전엔 여기서 한 줄도 못 받고 끝났다
    { status: "done", pending: false, attempt: 2, chunk: "둘째 시도의 결과", next: 20, done: true, exit: 0 },
    { status: "done", pending: false, attempt: 2, chunk: "", next: 20, done: true, exit: 0 },
  ]);
  assert.deepEqual(await followDelegateLogs(12, h.io), { exit: 0 });
  assert.deepEqual(h.calls, [LOGS(12, 0), LOGS(12, 40), LOGS(12, 0), LOGS(12, 20)]);
  assert.deepEqual(h.chunks, ["a".repeat(40), "둘째 시도의 결과"]);
  assert.deepEqual(h.restarts, [2]);
});
test("B8 끝을 본 뒤 남은 조각을 묻다가 실패해도 — 끝난 위탁은 끝난 것이다(실패 · 못 닿음으로 바꾸지 않는다)", async () => {
  for (const fail of [netErr(), httpErr(404), httpErr(500)]) {
    const h = harness([{ status: "done", pending: false, attempt: 1, chunk: "결과", next: 6, done: true, exit: 0 }, fail]);
    assert.deepEqual(await followDelegateLogs(13, h.io), { exit: 0 }, String(fail.message));
    assert.deepEqual(h.chunks, ["결과"]);
    assert.deepEqual(h.sleeps, [], "다시 묻느라 기다리지 않는다");
  }
});
test("B9 끝났는데 읽은 자리가 나아가지 않는 조각(이상한 서버)에 붙들리지 않는다", async () => {
  const h = harness([{ status: "done", pending: false, attempt: 1, chunk: "같은 조각", next: 0, done: true, exit: 0 }]);
  assert.deepEqual(await followDelegateLogs(14, h.io), { exit: 0 });
  assert.equal(h.calls.length, 1);
});
test("B10 끝을 본 뒤 다시 배치되면 앞 시도의 끝을 버리고 새 시도를 따른다 — 새 시도 중의 끊김에 앞 시도의 결과로 끝내지 않는다", async () => {
  const h = harness([
    { status: "running", pending: false, attempt: 1, chunk: "결과1", next: 6, done: true, exit: 1 },
    { status: "running", pending: false, attempt: 2, chunk: "x", next: 1, done: false, exit: null },   // 다시 배치 — 버리고 0 부터
    netErr(),
    { status: "running", pending: false, attempt: 2, chunk: "둘째", next: 6, done: false, exit: null },
    { status: "done", pending: false, attempt: 2, chunk: "", next: 6, done: true, exit: 0 },
  ]);
  assert.deepEqual(await followDelegateLogs(15, h.io), { exit: 0 });
  assert.deepEqual(h.chunks, ["결과1", "둘째"]);
  assert.deepEqual(h.restarts, [2]);
});
test("B11 끝을 본 뒤 조각 없는 답이 오면(끝 표시가 빠졌어도) 기다리지 않고 본 끝으로 끝낸다", async () => {
  const h = harness([
    { status: "running", pending: false, attempt: 1, chunk: "결과", next: 6, done: true, exit: 0 },
    { status: "running", pending: false, attempt: 1, chunk: "", next: 6, done: false, exit: null },   // 그새 노드가 끊겼다 — 서버는 «모름»
  ]);
  assert.deepEqual(await followDelegateLogs(16, h.io), { exit: 0 });
  assert.equal(h.calls.length, 2);
  assert.deepEqual(h.sleeps, []);
});
