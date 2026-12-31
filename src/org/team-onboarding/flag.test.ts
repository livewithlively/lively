// 팀 랜딩 온보딩 — 워크스페이스 표시(#6584)의 판정. 계정 서버 · 환경을 갈아 끼워 잰다.
//  실행: npm run build && node --test dist/org/team-onboarding/flag.test.js
//
//  이게 틀리면: 그 랜딩으로 만들지 않은 워크스페이스에서 온보딩 전용 길(에이전트 스위치 · 바로 확정 · 조직 금고 토큰 · 첫 인사)이 열린다.
//
//  사양 엣지 표(행 = 시험 하나 이상)
//   F1 계정 서버가 team_onboarding:true 로 답할 때만 켜짐 — 글자 "true" · 1 · 칸 없음 · null · 배열은 꺼짐
//   F2 셀프호스트(계정 서버로 갈 재료 없음) → 꺼짐 · 묻지 않는다 · 재료를 읽다 던져도 꺼짐
//   F3 환경에 박힌 계정 서버 주소가 없거나 허브 주소와 다르면 → 꺼짐 · **그 주소에 묻지 않는다**(관리자가 허브 주소를 자기 서버로 바꿔 켜지 못한다)
//   F4 계정 서버에 못 물음(오류) → 꺼짐 · 몇 초만 기억한다(그동안 다시 두드리지 않는다 · 정확히 지나면 다시 묻는다) · 옛 계정 서버(404)는 보통의 거짓처럼
//   F9 같은 워크스페이스의 물음이 겹치면 한 번만 묻는다 · 다른 워크스페이스의 물음과는 섞이지 않는다 · 물음의 상한이 플랜 문과 같다(세션 시작이 오래 기다리지 않는다)
//   F10 화면이 읽는 표시(mark) — 못 물었으면 null · 전에 받은 답이 있으면 그 답 · 셀프호스트와 옛 계정 서버는 false(null 이면 화면이 헛되이 다시 묻는다)
//   F5 답을 워크스페이스마다 따로 기억한다 — 켜진 워크스페이스의 답이 다른 워크스페이스에 새지 않는다
//   F6 기억 시간의 경계 — 참은 길게 · 거짓은 짧게 · 정확히 끝나는 때부터 다시 묻는다
//   F7 박힌 주소 읽기 — 출처만 · 주소 꼴이 아니면 null
//   F8 코어에는 이 표시를 쓰는 길이 없다 — 런타임 설정 저장이 받는 칸에 없고, 표시 모듈은 DB 를 모른다
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  createTeamOnboardingFlag, pinnedCpOrigin, teamOnboardingOf, teamOnboardingOn, setTeamOnboardingFlagForTest,
  TEAM_ONBOARDING_ON_TTL_MS, TEAM_ONBOARDING_OFF_TTL_MS, TEAM_ONBOARDING_FAIL_TTL_MS, TEAM_ONBOARDING_TIMEOUT_MS, TEAM_ONBOARDING_PATH, TEAM_ONBOARDING_FIELD,
} from "./flag.js";
import { PLAN_TIMEOUT_MS } from "../../capabilities/delivery/plan-gate.js";

const CP = "https://cp.example.invalid";
function harness(o: { slug?: string; base?: string; pinned?: string | null; answer?: unknown } = {}) {
  let now = 1_000_000;
  const asked: Array<{ base: string; slug: string }> = [];
  let slug = o.slug ?? "acme", answer = o.answer;
  const base = o.base ?? CP;
  const f = createTeamOnboardingFlag({
    target: async () => (slug ? { base, secret: "s3cret", slug } : null),
    pinned: () => (o.pinned === undefined ? CP : o.pinned),
    ask: async (t) => { asked.push({ base: t.base, slug: t.slug }); if (answer instanceof Error) throw answer; return answer; },
    now: () => now,
  });
  return { f, asked, tick: (ms: number) => { now += ms; }, setSlug: (s: string) => { slug = s; }, setAnswer: (a: unknown) => { answer = a; } };
}

test("F1 계정 서버가 team_onboarding:true 로 답할 때만 켜짐", async () => {
  assert.equal(teamOnboardingOf({ plan: null, team_onboarding: true }), true);
  for (const bad of [{ team_onboarding: "true" }, { team_onboarding: 1 }, { team_onboarding: {} }, { team_onboarding: false }, { team_onboarding: null }, { plan: null }, {}, null, undefined, "true", [true], [{ team_onboarding: true }]]) {
    assert.equal(teamOnboardingOf(bad), false, `F1 ${JSON.stringify(bad)} 는 꺼짐`);
  }
  const on = harness({ answer: { plan: null, team_onboarding: true } });
  assert.equal(await on.f.on(), true);
  assert.deepEqual(on.asked, [{ base: CP, slug: "acme" }], "F1 이 워크스페이스의 이름으로 박힌 계정 서버에 물었다(배선)");
  assert.equal(await harness({ answer: { plan: null } }).f.on(), false, "F1 옛 계정 서버(칸 없음)");
  assert.equal(await harness({ answer: { team_onboarding: "true" } }).f.on(), false, "F1 글자 true");
  assert.equal(TEAM_ONBOARDING_PATH, "/api/tenant/plan"); assert.equal(TEAM_ONBOARDING_FIELD, "team_onboarding");
});

test("F2 셀프호스트 — 꺼짐 · 묻지 않는다", async () => {
  const h = harness({ slug: "", answer: { team_onboarding: true } });
  assert.equal(await h.f.on(), false);
  assert.equal(h.asked.length, 0);
  let asked = 0;
  const thrown = createTeamOnboardingFlag({ target: async () => { throw new Error("노브가 깨졌다"); }, pinned: () => CP, ask: async () => { asked++; return { team_onboarding: true }; }, now: () => 0 });
  assert.equal(await thrown.on(), false, "F2 재료를 읽다 던져도 꺼짐");
  assert.equal(asked, 0);
});

test("F3 박힌 계정 서버 주소와 허브 주소가 다르면 꺼짐 — 그 주소에 묻지 않는다", async () => {
  //  관리자가 런타임 설정의 허브 주소(workspace_hub_url)를 자기 서버로 바꾸고 «참» 을 답하게 한 경우
  const evil = harness({ base: "https://evil.example.invalid", answer: { team_onboarding: true } });
  assert.equal(await evil.f.on(), false, "★ F3 다른 서버의 답을 믿었다");
  assert.equal(evil.asked.length, 0, "★ F3 다른 서버에 물었다");
  const noPin = harness({ pinned: null, answer: { team_onboarding: true } });
  assert.equal(await noPin.f.on(), false, "F3 박힌 주소가 없는 배포");
  assert.equal(noPin.asked.length, 0);
  for (const base of ["http://cp.example.invalid", "https://cp.example.invalid:8443", "https://sub.cp.example.invalid", "https://example.invalid"]) {
    const h = harness({ base, answer: { team_onboarding: true } });
    assert.equal(await h.f.on(), false, `F3 ${base} 는 같은 출처가 아니다`);
    assert.equal(h.asked.length, 0);
  }
});

test("F4 못 물으면 꺼짐 — 몇 초만 기억하고 다시 묻는다", async () => {
  const h = harness({ answer: new Error("ECONNREFUSED") });
  assert.equal(await h.f.on(), false);
  h.setAnswer({ team_onboarding: true });
  assert.equal(await h.f.on(), false, "F4 못 물은 직후 — 다시 두드리지 않는다");
  assert.equal(h.asked.length, 1, "★ F4 계정 서버가 죽었는데 부를 때마다 두드린다(세션 시작마다 기다린다)");
  h.tick(TEAM_ONBOARDING_FAIL_TTL_MS - 1);
  assert.equal(await h.f.on(), false); assert.equal(h.asked.length, 1);
  h.tick(1);
  assert.equal(await h.f.on(), true, "★ F4 정확히 그 몇 초가 지났는데 다시 묻지 않는다(대상 워크스페이스가 닫힌 채 남는다)");
  assert.equal(h.asked.length, 2);
  assert.ok(TEAM_ONBOARDING_FAIL_TTL_MS < TEAM_ONBOARDING_OFF_TTL_MS, "F4 못 물은 것은 거짓보다 짧게 기억한다");
  const old = harness({ answer: Object.assign(new Error("404"), { status: 404 }) });
  assert.equal(await old.f.on(), false, "F4 이 창구를 모르는 옛 계정 서버");
  old.setAnswer({ team_onboarding: true }); old.tick(TEAM_ONBOARDING_FAIL_TTL_MS);
  assert.equal(await old.f.on(), false, "F4 옛 계정 서버의 답은 보통의 거짓처럼 기억한다"); assert.equal(old.asked.length, 1);
});

test("F9 겹친 물음은 한 번만 — 물음의 상한은 플랜 문과 같다", async () => {
  let asks = 0; let release: (v: unknown) => void = () => {};
  let slug = "acme";
  const f = createTeamOnboardingFlag({
    target: async () => ({ base: CP, secret: "s", slug }), pinned: () => CP, now: () => 0,
    ask: () => { asks++; return new Promise((r) => { release = r; }); },
  });
  const a = f.on(), b = f.on(), c = f.on();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(asks, 1, "★ F9 같은 워크스페이스의 물음 셋이 계정 서버를 세 번 불렀다");
  release({ team_onboarding: true });
  assert.deepEqual(await Promise.all([a, b, c]), [true, true, true], "F9 한 답을 나눠 쓴다");
  //  다른 워크스페이스의 물음은 따로 간다 — 앞 워크스페이스의 답을 받지 않는다.
  slug = "other";
  const o = f.on();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(asks, 2, "F9 다른 워크스페이스는 따로 묻는다");
  release({});
  assert.equal(await o, false, "★ F9 다른 워크스페이스가 앞 워크스페이스의 답을 받았다");
  assert.ok(TEAM_ONBOARDING_TIMEOUT_MS <= PLAN_TIMEOUT_MS, "★ F9 물음의 상한이 플랜 문보다 길다(세션 시작이 더 오래 기다린다)");
});

test("F10 못 물은 것은 «대상 아님» 이 아니다 — 화면에는 null, 받은 적 있는 답은 그대로", async () => {
  const h = harness({ answer: new Error("ETIMEDOUT") });
  assert.equal(await h.f.mark(), null, "★ F10 못 물은 것을 «대상 아님» 으로 알렸다(팀 가입자가 가져오기 화면으로 빠진다)");
  assert.equal(await h.f.on(), false, "★ F10 못 물었는데 문이 열렸다");
  h.tick(TEAM_ONBOARDING_FAIL_TTL_MS); h.setAnswer({ team_onboarding: true });
  assert.equal(await h.f.mark(), true);
  h.tick(TEAM_ONBOARDING_ON_TTL_MS); h.setAnswer(new Error("ETIMEDOUT"));
  assert.equal(await h.f.mark(), true, "★ F10 온보딩 도중에 한 번 못 물었다고 대상에서 빠졌다");
  assert.equal(await h.f.on(), true);
  const off = harness({ answer: {} });
  assert.equal(await off.f.mark(), false); off.tick(TEAM_ONBOARDING_OFF_TTL_MS); off.setAnswer(new Error("x"));
  assert.equal(await off.f.mark(), false, "F10 대상이 아니라는 답도 그대로다");
  assert.equal(await harness({ slug: "" }).f.mark(), false, "F10 셀프호스트");
  assert.equal(await harness({ answer: Object.assign(new Error("404"), { status: 404 }) }).f.mark(), false, "F10 옛 계정 서버");
});

test("F5 워크스페이스마다 따로 기억한다", async () => {
  const h = harness({ slug: "team-ws", answer: { team_onboarding: true } });
  assert.equal(await h.f.on(), true);
  h.setSlug("other-ws"); h.setAnswer({ plan: null });
  assert.equal(await h.f.on(), false, "★ F5 켜진 워크스페이스의 답이 다른 워크스페이스에 샜다");
  h.setSlug("team-ws");
  assert.equal(await h.f.on(), true, "F5 원래 워크스페이스는 기억한 답");
  assert.deepEqual(h.asked.map((a) => a.slug), ["team-ws", "other-ws"]);
});

test("F5b 개인용 리브 표시(#6584) — 워크스페이스마다 따로 · 팀이면 거짓 · 못 물으면 받은 답 그대로", async () => {
  const h = harness({ slug: "a-ws", answer: { plan: null, personal_onboarding: true } });
  assert.deepEqual([await h.f.mark(), await h.f.personal()], [false, true]);
  h.setSlug("b-ws"); h.setAnswer({ plan: null });
  assert.equal(await h.f.personal(), false, "★ 다른 워크스페이스에 개인용 표시가 샜다");
  h.setSlug("a-ws"); h.setAnswer(new Error("끊김")); h.tick(TEAM_ONBOARDING_OFF_TTL_MS);
  assert.equal(await h.f.personal(), true, "못 물었다고 받은 표시를 지웠다");
  h.setSlug("c-ws"); h.setAnswer({ team_onboarding: true, personal_onboarding: true });
  assert.equal(await h.f.personal(), false, "팀 온보딩 워크스페이스는 개인용이 아니다");
  h.setSlug("d-ws"); h.setAnswer({ personal_onboarding: "true" });
  assert.equal(await h.f.personal(), false, "정확히 true 일 때만 켜진다");
});

test("F6 기억 시간의 경계 — 참은 길게 · 거짓은 짧게", async () => {
  const on = harness({ answer: { team_onboarding: true } });
  await on.f.on(); on.setAnswer({}); on.tick(TEAM_ONBOARDING_ON_TTL_MS - 1);
  assert.equal(await on.f.on(), true, "F6 끝나기 1ms 전은 기억한 답"); assert.equal(on.asked.length, 1);
  on.tick(1);
  assert.equal(await on.f.on(), false, "F6 정확히 끝나는 때부터 다시 묻는다"); assert.equal(on.asked.length, 2);
  const off = harness({ answer: {} });
  await off.f.on(); off.setAnswer({ team_onboarding: true }); off.tick(TEAM_ONBOARDING_OFF_TTL_MS - 1);
  assert.equal(await off.f.on(), false); assert.equal(off.asked.length, 1);
  off.tick(1);
  assert.equal(await off.f.on(), true); assert.equal(off.asked.length, 2);
  assert.ok(TEAM_ONBOARDING_OFF_TTL_MS < TEAM_ONBOARDING_ON_TTL_MS);
});

test("F7 박힌 주소 읽기", () => {
  assert.equal(pinnedCpOrigin({ LIVELY_LOGIN_REDIRECT_URL: "https://app.lvly.io/home?x=1" } as NodeJS.ProcessEnv), "https://app.lvly.io");
  assert.equal(pinnedCpOrigin({ LIVELY_LOGIN_REDIRECT_URL: " https://qa.lvly.io " } as NodeJS.ProcessEnv), "https://qa.lvly.io");
  for (const bad of ["", "app.lvly.io", "javascript:alert(1)", "ftp://x.example"]) {
    assert.equal(pinnedCpOrigin({ LIVELY_LOGIN_REDIRECT_URL: bad } as NodeJS.ProcessEnv), null, `F7 '${bad}'`);
  }
  assert.equal(pinnedCpOrigin({} as NodeJS.ProcessEnv), null);
});

test("F8 코어에는 표시를 쓰는 길이 없다", async () => {
  //  진짜 판정 — 이 시험 프로세스는 셀프호스트 꼴(공유 비밀 · 테넌트 문맥 없음)이라 꺼짐이다.
  setTeamOnboardingFlagForTest(null);
  assert.equal(await teamOnboardingOn(), false);
  const src = (p: string): string => readFileSync(new URL(`../../../src/${p}`, import.meta.url), "utf8");
  //  런타임 설정 저장이 받는 칸에 표시 · 진행 기록이 없다(관리자 REST · 세션 도구로 켤 수 없다).
  assert.ok(src("capabilities/delivery/runtime-config.ts").length > 1000, "F8 읽은 파일이 비지 않았다(배선)");
  assert.ok(!/team_onboarding/.test(src("capabilities/delivery/runtime-config.ts")), "★ F8 org_runtime_update 가 team_onboarding 을 받는다");
  assert.ok(!/team_onboarding/.test(src("org/store/runtime-config.ts")), "★ F8 런타임 설정 저장소가 team_onboarding 을 쓴다");
  //  표시 모듈은 DB 를 모른다 — 값의 자리는 계정 서버다.
  assert.ok(!/itemsPool|db\/client/.test(src("org/team-onboarding/flag.ts")), "★ F8 표시가 DB 에서 읽힌다");
});
