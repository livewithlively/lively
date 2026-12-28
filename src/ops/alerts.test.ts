// 경보 알림 테스트 (#813).
//
//  회귀 대상:
//   ① **웹훅 URL 유출** — URL 자체가 시크릿이다(그 URL만 알면 누구나 그 채널에 글을 쓴다). 페이로드·에러메시지·
//      로그 어디에도 나오면 안 된다. redactDeep 은 URL 패턴을 안 잡으므로 여기서 막지 못하면 그대로 샌다.
//   ② **min_severity 게이트** — '위험만' 으로 설정했는데 경고까지 오면 사람이 채널을 음소거한다(늑대소년).
//   ③ **페이로드 호환** — 슬랙(text)·디스코드(content)를 한 페이로드로 커버해야 채널마다 코드가 갈리지 않는다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { shouldSend, alertPayload, webhookReason, readWithFallback, lastKnownByKey, ALERT_KIND, ALERT_SCOPE } from "./alerts.js";
import type { BoxAlert } from "./box-watch.js";

const alert = (severity: BoxAlert["severity"]): BoxAlert => ({
  severity,
  title: `제목-${severity}`,
  text: "본문",
  detail: { usedPct: 97 },
});

// ── min_severity 게이트 ──
{
  // 기본(warn): 경고도 알린다.
  assert.equal(shouldSend("warn", "warn"), true);
  assert.equal(shouldSend("critical", "warn"), true);

  // '위험만': 경고는 **보내지 않는다**(늑대소년 방지 — 사람이 음소거하면 진짜 장애를 놓친다).
  assert.equal(shouldSend("warn", "critical"), false, "위험만 설정인데 경고가 가면 안 된다");
  assert.equal(shouldSend("critical", "critical"), true, "위험은 어떤 설정에서도 간다");

  // 해제(ok)의 발송 여부는 여기서 정하지 않는다 — box-watch 가 '알린 문제'에만 해제를 보낸다.
  assert.equal(shouldSend("ok", "critical"), true);
}

// ── 페이로드: 슬랙 + 디스코드 + 범용을 한 번에 ──
{
  const p = alertPayload(alert("critical"));
  assert.equal(typeof p.text, "string", "슬랙 incoming webhook 은 text 를 읽는다");
  assert.equal(typeof p.content, "string", "디스코드는 content 를 읽는다");
  assert.equal(p.text, p.content, "같은 내용이어야 채널마다 다르게 보이지 않는다");
  assert.match(String(p.text), /제목-critical/);
  assert.match(String(p.text), /🔴/, "위험은 한눈에 구분되어야");
  assert.equal(p.severity, "critical");
  assert.deepEqual(p.detail, { usedPct: 97 }, "범용 웹훅용 구조화 필드");

  assert.match(String(alertPayload(alert("warn")).text), /🟡/);
  assert.match(String(alertPayload(alert("ok")).text), /🟢/);
}

// ── ⚠ URL 유출 금지: 페이로드 어디에도 웹훅 주소가 실려선 안 된다 ──
//  (페이로드는 그 웹훅으로 가는 것이니 URL 을 담을 이유가 없다. 담으면 로그·에러·미러링으로 새어나간다.)
{
  const p = alertPayload(alert("critical"));
  const flat = JSON.stringify(p);
  assert.ok(!/hooks\.slack\.com|discord\.com\/api\/webhooks|https?:\/\//.test(flat),
    `페이로드에 URL 이 들어있다 — 웹훅 주소는 시크릿이다: ${flat}`);
}

// ── 좌표 상수 — member_secret(owner=gateway) 에 org_credential 과 같은 테이블을 쓴다(스키마 변경 없음) ──
{
  assert.match(ALERT_KIND, /^[a-z0-9_]{1,40}$/, "member_secret kind 형식(소문자·숫자·_)을 지켜야 저장이 거부되지 않는다");
  assert.ok(ALERT_SCOPE.length > 0);
}

// ── 실패 사유는 '이 화면의 말'이어야 하고, **URL 을 되돌려주면 안 된다** ──
//  SSRF 가드는 MCP 프록시와 코드를 공유해 메시지가 그 맥락으로 쓰여 있다 — 웹훅 관리자에겐 무슨 소린지 모른다.
{
  const scheme = webhookReason("허용되지 않은 scheme: http: — 원격 MCP 는 https 전용(내부 http 는 allowed_internal_hosts 등록 필요)");
  assert.ok(!/MCP/.test(scheme), "'원격 MCP' 같은 남의 맥락 용어가 관리자에게 보이면 안 된다");
  assert.match(scheme, /https/, "무엇이 문제인지");
  assert.match(scheme, /내부 서버/, "사내 주소는 어떻게 쓰는지");

  const priv = webhookReason("차단된 host(사설/메타데이터 IP): 10.0.0.5");
  assert.match(priv, /10\.0\.0\.5/, "어느 host 가 막혔는지는 알려줘야 고칠 수 있다");
  assert.match(priv, /연결해도 되는 내부 서버/, "어떻게 해결하는지");

  assert.match(webhookReason("게이트웨이 자기 자신 프록시 금지(confused-deputy): gw.example.com"), /자기 자신/);

  // ⚠ 알 수 없는 실패는 원문을 그대로 주지 않는다 — URL·토큰이 섞여 나올 여지를 남기지 않는다.
  const unknown = webhookReason("connect ETIMEDOUT https://hooks.slack.com/services/T0/B0/SUPERSECRET");
  assert.ok(!/SUPERSECRET/.test(unknown), "알 수 없는 에러의 원문을 그대로 주면 웹훅 토큰이 샌다");
  assert.ok(!/https?:\/\//.test(unknown), "실패 사유에 URL 이 들어가면 안 된다");
}

// ── DB 가 죽어도 경보가 나간다: 마지막으로 읽은 설정으로 대신한다 ──
//  웹훅 URL 은 DB 에 있다. 조회 실패를 그대로 «못 보냄» 으로 끝내면 정작 DB 장애 경보가 조용히 사라진다.
{
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  assert.deepEqual(await readWithFallback(async () => "new", "old", 50), { ok: true, value: "new", stale: false }, "조회가 되면 새 값");
  assert.deepEqual(await readWithFallback(async () => { throw new Error("ECONNREFUSED"); }, "old", 50),
    { ok: true, value: "old", stale: true }, "조회 실패면 읽어 둔 값으로 대신한다");
  assert.deepEqual(await readWithFallback(() => { throw new Error("sync"); }, "old", 50),
    { ok: true, value: "old", stale: true }, "동기 throw 도 같은 실패로 본다");

  const noCache = await readWithFallback(async () => { throw new Error("ECONNREFUSED"); }, undefined, 50);
  assert.equal(noCache.ok, false, "읽어 둔 값이 없으면 실패를 그대로 알린다(지어낸 값으로 보내지 않는다)");

  assert.deepEqual(await readWithFallback(() => sleep(300).then(() => "late"), "old", 30),
    { ok: true, value: "old", stale: true }, "늦는 조회는 기다리지 않고 읽어 둔 값으로 보낸다");

  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => unhandled.push(e);
  process.on("unhandledRejection", onUnhandled);
  await readWithFallback(() => sleep(20).then(() => { throw new Error("late fail"); }), "old", 5);
  await sleep(60);
  process.off("unhandledRejection", onUnhandled);
  assert.equal(unhandled.length, 0, "시간 제한으로 버린 조회가 나중에 실패해도 unhandled rejection 이 아니다");
  assert.deepEqual(await readWithFallback(() => sleep(60).then(() => "late"), undefined, 10),
    { ok: true, value: "late", stale: false }, "대신할 값이 없으면 시간 제한 없이 끝까지 기다린다");
  assert.deepEqual(await readWithFallback(async () => null, { url: "x" }, 50), { ok: true, value: null, stale: false },
    "«설정 없음» 도 정상 조회 결과다 — 캐시로 덮지 않는다");
}

// ── 캐시가 바뀐·지운 웹훅으로 보내지 않는다 ──
//  저장·삭제 직후 DB 가 죽으면 캐시가 곧 진실이 된다. 옛 URL 이 남으면 관리자가 치운 채널로 장애 경보가 간다.
{
  let dbUp = true;
  let stored: string | null = "https://hooks.example/OLD";
  let tenant = "a";
  const lk = lastKnownByKey(async () => { if (!dbUp) throw new Error("ECONNREFUSED"); return stored; }, () => tenant, 20);

  assert.deepEqual(await lk.read(), { ok: true, value: "https://hooks.example/OLD", stale: false });
  dbUp = false;
  assert.deepEqual(await lk.read(), { ok: true, value: "https://hooks.example/OLD", stale: true }, "DB 가 죽으면 읽어 둔 값");

  lk.forget();
  assert.equal((await lk.read()).ok, false, "잊은 뒤에는 옛 값으로 대신하지 않는다(저장 직후 장애)");

  dbUp = true; stored = "https://hooks.example/NEW";
  await lk.read();
  lk.remember(null);
  dbUp = false;
  assert.deepEqual(await lk.read(), { ok: true, value: null, stale: true }, "지운 채널은 장애 중에도 «설정 없음» 으로 남는다");

  tenant = "b";
  assert.equal((await lk.read()).ok, false, "다른 워크스페이스의 캐시를 빌려 쓰지 않는다");
}

// ── 늦게 끝난 조회가 지운·바꾼 웹훅을 되살리지 않는다 ──
//  주기 갱신(box-watch 의 onDbOk)은 저장·삭제와 따로 돈다. 그 조회가 삭제·주소 변경 **전에** 옛 행을 읽고 **뒤에** 끝나면
//  옛 URL 을 다시 캐시하고, 다음 갱신 전에 DB 가 죽으면 장애 내내 관리자가 치운 채널로 경보가 간다.
{
  const OLD = "https://hooks.example/OLD";
  const NEW = "https://hooks.example/NEW";
  const db: Record<string, string | null> = { a: OLD, b: "https://hooks.example/B" };
  let tenant = "a";
  let dbUp = true;
  let gate: { started: () => void; wait: Promise<void> } | null = null;
  const lk = lastKnownByKey(async () => {
    const seen = db[tenant];                // 조회가 시작될 때의 DB 내용(그 워크스페이스)
    const g = gate; gate = null;
    if (g) { g.started(); await g.wait; }
    if (!dbUp) throw new Error("ECONNREFUSED");
    return seen;
  }, () => tenant, 1_000);
  /** 다음 조회를 붙잡는다 — begun: 그 조회가 행을 읽었다 · release: 끝내게 한다(시간 제한 안에). */
  const holdNext = () => {
    let release!: () => void;
    let started!: () => void;
    const wait = new Promise<void>((r) => { release = r; });
    const begun = new Promise<void>((r) => { started = r; });
    gate = { started, wait };
    return { release, begun };
  };

  // ① 삭제(removeAlertChannel: DELETE → remember(설정 없음)) 전에 시작한 조회
  await lk.read();
  let h = holdNext();
  let prime = lk.read();
  await h.begun;
  db.a = null; lk.remember(null);
  h.release();
  assert.deepEqual(await prime, { ok: true, value: OLD, stale: false }, "끼어든 조회의 호출자는 읽은 값을 그대로 받는다");
  dbUp = false;
  assert.deepEqual(await lk.read(), { ok: true, value: null, stale: true }, "삭제 전에 시작한 조회가 늦게 끝나도 지운 채널을 되살리지 않는다");

  // ② 주소 변경(saveAlertChannel: 잊기 → 쓰기 → 잊기 → 읽기) — 첫 잊기 전에 시작한 조회
  dbUp = true; db.a = OLD; await lk.read();
  h = holdNext();
  prime = lk.read();
  await h.begun;
  lk.forget(); db.a = NEW; lk.forget();
  assert.deepEqual(await lk.read(), { ok: true, value: NEW, stale: false });
  h.release(); await prime;
  dbUp = false;
  assert.deepEqual(await lk.read(), { ok: true, value: NEW, stale: true }, "주소를 바꾸기 전에 시작한 조회가 늦게 끝나도 옛 주소를 다시 캐시하지 않는다");

  // ③ 주소 변경 — 첫 잊기와 쓰기 사이에 시작한 조회(아직 옛 행을 본다). 쓰기 뒤의 잊기가 이걸 버린다.
  dbUp = true; db.a = OLD; await lk.read();
  lk.forget();
  h = holdNext();
  prime = lk.read();
  await h.begun;
  db.a = NEW; lk.forget();
  assert.deepEqual(await lk.read(), { ok: true, value: NEW, stale: false });
  h.release(); await prime;
  dbUp = false;
  assert.deepEqual(await lk.read(), { ok: true, value: NEW, stale: true }, "쓰기 전에 시작한 조회가 쓰기 뒤에 끝나도 옛 주소를 다시 캐시하지 않는다");

  // ④ 다른 워크스페이스의 잊기·확정은 이 워크스페이스의 조회 결과를 버리게 하지 않는다
  dbUp = true; db.a = OLD;
  h = holdNext();
  prime = lk.read();
  await h.begun;
  tenant = "b"; lk.remember(null); lk.forget(); tenant = "a";
  h.release(); await prime;
  dbUp = false;
  assert.deepEqual(await lk.read(), { ok: true, value: OLD, stale: true }, "다른 워크스페이스의 저장·삭제가 이 워크스페이스의 캐시 갱신을 막지 않는다");

  // ⑤ 배선 — 주소를 바꾸는 저장은 쓰기 **뒤에도**(다시 읽기 전에) 잊어야 위 ③ 의 조회를 버린다. 두 잊기 모두 주소를 바꿀 때만.
  const src = readFileSync(new URL("./alerts.ts", import.meta.url).pathname.replace("/dist/", "/src/"), "utf8");
  const save = src.slice(src.indexOf("export async function saveAlertChannel"), src.indexOf("export async function removeAlertChannel"));
  const write = save.indexOf("await setMemberSecret(");
  assert.ok(write > 0, "saveAlertChannel 본문을 찾지 못했다");
  assert.match(save.slice(0, write), /if \(url\) channel\.forget\(\);/, "주소를 바꾸는 저장은 쓰기 전에 잊는다");
  assert.match(save.slice(write), /if \(url\) channel\.forget\(\);\s*(\/\/[^\n]*\n\s*)*await channel\.read\(\);/, "주소를 바꾸는 저장은 쓰기 뒤, 다시 읽기 전에 잊는다");
  assert.ok(!/^\s*channel\.forget\(\);/m.test(save), "주소를 안 바꾸는 저장(기준·이름만)은 잊지 않는다");
}

console.log("alerts.test.ts ok — min_severity 게이트 · 슬랙/디스코드 동시 호환 페이로드 · 웹훅 URL 미노출 · 실패사유 번역+무유출");
