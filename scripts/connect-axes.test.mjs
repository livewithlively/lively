// [외부 앱 연결] 목록의 «두 축» 잣대(apps/builtin/connect/ui/axes.ts) — 값으로 지킨다 (#3778, 원준 2026-09-20).
//
//  신고: «여기 페이지에서 노션~클릭업 등 외부 앱들 연결이 2종류인데 연결 됐는지 여부를 어떻게 표시할지
//   고민한 적 있지 않았나?» — 화면은 머리말에서 «연결이 두 가지» 라고 말해 놓고 카드는 한 축만 봤다.
//
//  2판 지시(원준 2026-09-20): «둘 중 하나만 연결된 상태의 «연결 중» 같은 중간 상태를 만들면 좋겠다.
//   덜 완료된 느낌을 주고, 안에 들어가면 남은 하나를 [연결하기] / [연결하지 않음] 중에 고르게 하고,
//   어느 쪽이든 정하면 밖에 «연결 완료»로 뜨게.»
//
//  사양(엣지 표 A1~D2)은 스크래치패드가 아니라 여기 단언 문구로 남는다. 화면이 지켜야 하는 약속 여섯:
//   ① 두 축의 근거는 서로 다르다 — 한쪽으로 다른 쪽을 추정하지 않는다.
//   ② 하나도 안 켰으면 «연결할 수 있는 앱», **하나만 켜고 나머지를 안 정했으면 «연결 중»**, 남은 게 없으면 «연결 완료».
//   ③ 자료 가져오기가 없는 앱은 «꺼짐» 이 아니라 «없어요» 다 — 켤 수도 없는 것을 껐다고 말하지 않는다.
//      그리고 **없는 축은 «남은 것»이 아니다**(축 하나뿐인 앱이 영영 «연결 중»에 머물면 안 된다).
//   ④ «안 쓴다»고 정한 축은 꺼진 것과 다른 말이다 — 정한 것은 미완이 아니므로 «연결 완료»로 간다.
//   ⑤ 정한 것이 **사실을 이기지 못한다** — 실제로 켜져 있거나 준비 중이면 그 사실이 먼저다.
//   ⑥ 준비 중은 묶음에선 이기고, 카드의 두 축은 사실 그대로다(쓰던 연결을 없는 척하지 않는다).
import { strict as assert } from "node:assert";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadAppModule } from "./app-ui-load.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let pass = 0;
const ok = (cond, what) => { assert.ok(cond, what); pass++; };
const eq = (got, want, what) => { assert.deepEqual(got, want, what); pass++; };

const { COLLECT_APPS, COLLECT_PRESET_APP, appAxes, collectTally, pendingAxes, skipKey } = await loadAppModule("apps/builtin/connect/ui/axes.ts");
const { catalogSoon } = await import(join(root, "public/app/lib/connect-shared.js"));

const on = (preset) => ({ preset_key: preset, enabled: true });
const off = (preset) => ({ preset_key: preset, enabled: false });
const tallyOf = (...rows) => collectTally(rows);

// 배선 — 관측 장치가 죽어 있으면 아래 단언은 통과하면서 아무것도 안 본다.
ok(typeof collectTally === "function" && typeof appAxes === "function"
  && typeof pendingAxes === "function" && typeof skipKey === "function",
  "W0 잣대 넷을 실제로 불러왔다");
ok(COLLECT_APPS.length >= 6 && Object.keys(COLLECT_PRESET_APP).length >= 8, "W1 표 둘이 비어 있지 않다");

// ── A. 수집기 셈 (collectTally) ─────────────────────────────────────────────
{
  const t = tallyOf(on("slack"), off("slack"), on("notion"), on("notion"));
  eq(t.get("slack"), { on: 1, off: 1 }, "A1 슬랙 — 검색 수집기 켜짐 · 봇 수집기 꺼짐을 따로 센다");
  eq(t.get("notion"), { on: 2, off: 0 }, "A2 노션 — 워크스페이스 둘이면 켜진 수집기도 둘(«2곳»의 근거)");
  eq(t.get("github"), undefined, "A3 수집기가 없는 앱은 표에 아예 없다");

  // 구글만 프리셋이 여럿인데 화면 카드는 한 줄이다(#1881 G2).
  eq(tallyOf(on("gdrive")).get("google"), { on: 1, off: 0 }, "A4 gdrive 는 google 카드로 접힌다");
  eq(tallyOf(on("gmail"), off("gdrive")).get("google"), { on: 1, off: 1 }, "A5 gmail·gdrive 는 같은 google 칸에 합쳐진다");

  //  화면에 카드가 없는 수집기(도메인 위키 등)는 제 이름으로 센다 — 버리면 앱이 늘 때마다 그 카드가
  //  영영 «꺼짐» 이라고 말한다. 대신 **남의 칸을 켜지는 않는다**(그게 실제 위험이다).
  {
    const t2 = tallyOf(on("domain-wiki"), on("discord"));
    eq(t2.get("domain-wiki"), { on: 1, off: 0 }, "A6 모르는 프리셋도 제 이름으로 센다");
    for (const app of COLLECT_APPS) eq(t2.get(app), undefined, `A6b ${app} 칸은 켜지지 않는다(엉뚱한 칸 금지)`);
  }
  eq(collectTally(null).size, 0, "A7 못 읽었으면 빈 표다(화면이 안 깨진다)");
  eq(tallyOf({ preset_key: "slack" }).get("slack"), { on: 0, off: 1 }, "A8 enabled 가 없으면 꺼진 것으로 센다");
  eq(tallyOf({ preset_key: "" }, {}).size, 0, "A9 preset 이 빈 행은 센 표에 들어가지 않는다");
  //  사람마다 수집기가 하나인 앱(Zotero) — 남의 것이 켜져 있어도 내 라이브러리는 안 모인다. 내 것만 센다.
  {
    const z = (who, enabled = true) => ({ preset_key: "zotero", enabled, config: { token_source: `member:${who}` } });
    eq(collectTally([z("kim"), z("lee")], "lee").get("zotero"), { on: 1, off: 0 }, "A10 Zotero 는 내 수집기만 센다(남의 것으로 «켜짐» 금지)");
    eq(collectTally([z("kim")], "lee").get("zotero"), undefined, "A10b 남의 것만 있으면 내 칸은 없다");
    eq(collectTally([z("kim")]).get("zotero"), undefined, "A10c 나를 모르면 켜졌다고 말하지 않는다");
    //  A11(#5999) 구성원 토큰 수집기가 사람마다 하나인 앱 — 남의 연결로 도는 것은 안 세고, 워크스페이스의 것(봇)은 누구에게나 센다.
    const g = (m) => ({ preset_key: "github", enabled: true, config: { token_source: `member:${m}` } });
    eq(collectTally([g("kim"), g("lee")], "lee").get("github"), { on: 1, off: 0 }, "A11 깃허브는 내 연결로 도는 수집기만 센다");
    eq(collectTally([g("kim")], "lee").get("github"), undefined, "A11b 남의 것만 있으면 «켜짐» 이라 말하지 않는다");
    const bot = { preset_key: "slack", enabled: true, config: { token_source: "bot" } };
    const sk = { preset_key: "slack", enabled: true, config: { token_source: "member:kim" } };
    eq(collectTally([bot, sk], "lee").get("slack"), { on: 1, off: 0 }, "A11c 슬랙 봇 수집기는 누구에게나 세고, 남의 공개채널 수집기는 안 센다");
    eq(collectTally([{ preset_key: "clickup", enabled: true, config: { token_source: "member:kim" } }], "lee").get("clickup"), { on: 1, off: 0 }, "A11d 워크스페이스에 하나인 ClickUp 은 누구의 연결이든 센다");
    eq(collectTally([on("slack"), on("slack")], "lee").get("slack"), { on: 2, off: 0 }, "A10d 워크스페이스에 하나인 앱은 종전 그대로");
  }
}

// ── B. 두 축 판정 (appAxes) ────────────────────────────────────────────────
{
  const none = tallyOf();
  eq(appAxes("notion", "off", none), { use: "off", get: "off", getOn: 0 },
    "B1 노션 — 둘 다 안 켰다");
  eq(appAxes("notion", "off", tallyOf(on("notion"), on("notion"))), { use: "off", get: "on", getOn: 2 },
    "★B2 자격은 없는데 자료는 2곳에서 가져오는 중 — 카드가 그 사실을 말해야 한다(#2202 B1 이 목록에 남아 있던 자리)");
  eq(appAxes("github", "on", none), { use: "on", get: "off", getOn: 0 },
    "B3 GitHub — 계정은 연결했고 자료 가져오기는 아직");
  eq(appAxes("github", "on", tallyOf(on("github"))), { use: "on", get: "on", getOn: 1 },
    "B4 둘 다 켜짐(0→1 경계)");

  // ③ 없는 축은 «꺼짐» 이 아니다.
  eq(appAxes("prometheus", "on", none).get, "none", "★B5 자료 가져오기가 없는 앱은 «없어요»(끌 수 있는 것이 아니다)");
  eq(appAxes("claude-headless", "off", none).get, "none", "B6 헤드리스도 마찬가지");
  ok(COLLECT_APPS.includes("clickup") && !COLLECT_APPS.includes("prometheus"),
    "B7 명단은 «가진 앱» 을 적는다 — 없는 앱을 빼는 방식이 아니다");

  // 표가 낡아도 사실이 먼저 — 명단에 없는데 수집기가 돌면 «켜짐»(새로 들인 표가 만든 엣지).
  eq(appAxes("prometheus", "off", tallyOf(on("prometheus"))).get, "on",
    "B8 명단에 없어도 실제로 돌고 있으면 켜짐이다(표가 낡아도 거짓말하지 않는다)");

  // ④ 준비 중 앱의 축은 사실 그대로.
  eq(appAxes("google", "soon", none), { use: "soon", get: "off", getOn: 0 }, "B9 구글 — 준비 중");
  eq(appAxes("google", "on", tallyOf(on("gdrive"))), { use: "on", get: "on", getOn: 1 },
    "B10 준비 중이라도 이미 연결해 둔 사람에겐 켜진 그대로 보인다");
}

// ── C. 상세의 «안 쓴다» 와 남은 축 (#3778) — 목록 묶음(listBucket)은 #4970 에 서버 길 상태로 바뀌어 걷었다 ──
{
  const none = tallyOf();
  const skip = (...ks) => new Set(ks);


  eq(appAxes("notion", "off", none, skip(skipKey("notion", "use"))).use, "skip",
    "C11 정한 축은 «꺼짐»이 아니라 «안 쓰기로 함»이다(화면이 다른 말을 해야 한다)");

  // ⚠ 정한 것이 사실을 이기면 안 된다.
  eq(appAxes("notion", "on", none, skip(skipKey("notion", "use"))).use, "on",
    "★C12 실제로 켜져 있으면 «안 쓴다» 표시가 이기지 못한다(화면이 거짓말하지 않는다)");
  eq(appAxes("notion", "off", tallyOf(on("notion")), skip(skipKey("notion", "get"))).get, "on",
    "C13 수집기가 돌고 있으면 마찬가지");
  eq(appAxes("google", "soon", none, skip(skipKey("google", "use"))).use, "soon",
    "C14 준비 중도 «안 쓴다»가 못 이긴다(못 켜는 것을 사람이 정한 것으로 바꾸지 않는다)");
  eq(appAxes("prometheus", "off", none, skip(skipKey("prometheus", "get"))).get, "none",
    "C15 없는 축은 «안 쓴다»로도 안 바뀐다(정할 것이 없다)");

  // 남은 것 열거 — 상세의 결정 줄이 이 목록으로 그려진다.
  eq(pendingAxes(appAxes("notion", "on", none)), ["get"], "C16 남은 축을 이름으로 준다");
  eq(pendingAxes(appAxes("notion", "off", none)), ["use", "get"], "C17 둘 다 안 정했으면 둘 다");
  eq(pendingAxes(appAxes("notion", "on", none, skip(skipKey("notion", "get")))), [], "C18 정하면 남은 것이 없다");
  eq(pendingAxes(appAxes("prometheus", "on", none)), [], "C19 없는 축은 남은 것에 안 들어간다");
  eq(skipKey("notion", "get"), "notion:get", "C20 저장 키 모양");
}

// ── D. 표 둘의 정합 ────────────────────────────────────────────────────────
{
  for (const app of COLLECT_APPS) {
    ok(Object.values(COLLECT_PRESET_APP).includes(app),
      `D1 «자료 가져오기가 있다»고 적은 앱 ${app} 은 프리셋 표로도 닿는다(둘이 어긋나면 영영 «꺼짐»)`);
  }
  ok(!COLLECT_PRESET_APP["prometheus"], "D2 축이 없는 앱은 프리셋 표에도 없다");
}

// ── E. 카탈로그 «준비 중» 을 서버가 걷는다 (#4211) ─────────────────────────
//  구글의 «준비 중» 이 화면에 박혀 있어서, 매니지드에 릴레이·클라이언트를 넣어도 코드 배포 전엔 못 열었다.
{
  const g = { soon: "구글 연결을 준비하고 있어요", soonUntilReady: true };
  eq(catalogSoon(g, { ready: true }), false, "E1 ★ 서버가 ready=true 면 준비 중이 아니다(코드 배포 없이 열린다)");
  eq(catalogSoon(g, { ready: false }), true, "E2 ready=false 면 준비 중 — 눌러도 안 되는 카드를 내밀지 않는다");
  eq(catalogSoon(g, {}), true, "E3 ★ ready 를 모르면(옛 게이트웨이) 표 그대로 준비 중 — 모르는 것을 «열렸다» 로 읽지 않는다");
  eq(catalogSoon(g, null), true, "E4 커넥터 줄이 없으면 준비 중");
  eq(catalogSoon(g, { ready: "true" }), true, "E5 문자열 'true' 는 참이 아니다(엄격)");
  eq(catalogSoon({ soon: "x" }, { ready: true }), true, "E6 soonUntilReady 가 아닌 앱은 서버가 뭐라 해도 표가 이긴다");
  eq(catalogSoon({}, { ready: false }), false, "E7 soon 이 없으면 준비 중이 아니다");
}

console.log(`connect-axes: ${pass} checks passed`);
