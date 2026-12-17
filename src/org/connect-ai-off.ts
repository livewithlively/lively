// 구성원이 앱마다 «내 AI 계정으로 모으기» 를 끈 자리 — **순수부**(#5999 · 윤상민 2026-12-14 «클로드로 연결돼 있는데 해제 왜 못하냐»).
//
//  무엇인가: 가져오기의 `ai` 길(내 Claude 계정의 커넥터 · 내 ChatGPT 계정에 연결해 둔 앱)은 라이블리에 로그인 정보가 없다 — 그 사람의
//   AI 계정 안에 연결이 있다. 그래서 «연결 끊기» 가 지울 것이 없었고, 한번 이어지면 그 사람 계정으로 계속 모였다. 이 자리는 그 사람이
//   «이 앱은 이 제공자의 내 계정으로 모으지 마라» 를 적어 두는 칸이다(저장: member_connect_pref.ai_off — org/store/connect-pref.ts).
//   끄는 것은 **앞으로의 수집뿐**이다. AI 계정 안의 연결 · 이미 모은 자료 · 단위 · 읽은 위치 · 볼 수 있는 사람 줄은 건드리지 않는다.
//
//  ★ 앱 키가 둘이다. 가져오기의 앱 키(google)와 그 길이 모으는 것의 키(gmail — 수집 단위의 app · 커넥터 이름 표의 키)가 다르다.
//   그 대응은 **이 표 하나**(AI_ROUTE_APPS)다 — 길을 내는 쪽(capabilities/connect-status CONNECT_APPS)도, 끈 설정을 단위에 맞추는 쪽
//   (collect/unit-store planUnits · collect/unit-proof · terminal/collect-run)도 이 표를 읽는다. 두 벌이면 한쪽만 고쳐져, 화면은 «꺼 둠»
//   인데 그 사람 메일함은 계속 모인다.
//
//  DB · 로거를 끌어오지 않는다(시험이 이 파일만 불러온다).
import { COLLECT_PROVIDERS, isCollectProvider, type CollectProvider } from "./collect/run-provider.js";
import { connectorOfApp } from "./collect/connector-names.js";

/**
 * 가져오기의 앱 키 → 그 앱의 `ai` 길이 모으는 앱 키(제공자마다). 여기 없는 (앱, 제공자)에는 `ai` 길이 없다.
 *  · claude — 구성원 Claude 커넥터로 모으는 앱(수집은 슬랙 · 지메일 · 노션만 — collect-plan CLAUDE_COLLECT_APPS). 구글은 지메일만 모은다.
 *  · chatgpt — 구성원 ChatGPT 계정에 연결해 둔 앱의 길. 구글(지메일), 아웃룩, 원드라이브, 드롭박스에 제공한다: 슬랙 · 노션은 라이블리 앱 길이 기본이라 ChatGPT 길을
 *    더해도 얻는 것이 없고(상민 2026-12-14), 구글은 라이블리 앱이 준비 중인 워크스페이스에서 AI 계정 길이 유일한 길이다.
 *  · 아웃룩 · 원드라이브 · 드롭박스(#6546)는 두 제공자 모두 연결 확인까지만 하는 «연결 전용» 앱이다(connect-status CONNECT_APPS 의 connectionOnly).
 *    드롭박스의 키는 두 제공자 모두 dropbox 다 — Claude 의 Dropbox 커넥터 · ChatGPT 의 Dropbox 앱(collect/chatgpt-apps 표의 key).
 */
export const AI_ROUTE_APPS: Readonly<Record<string, Readonly<Partial<Record<CollectProvider, string>>>>> = Object.freeze({
  slack: Object.freeze({ claude: "slack" }),
  notion: Object.freeze({ claude: "notion" }),
  google: Object.freeze({ claude: "gmail", chatgpt: "gmail" }),
  outlook: Object.freeze({ claude: "outlook", chatgpt: "outlookmail" }),
  onedrive: Object.freeze({ claude: "onedrive", chatgpt: "sharepoint" }),
  dropbox: Object.freeze({ claude: "dropbox", chatgpt: "dropbox" }),
});

/** 그 앱의 그 제공자 `ai` 길이 모으는 앱 키 — 길이 없으면 null. */
export function aiRouteAppOf(app: string, provider: CollectProvider): string | null {
  return AI_ROUTE_APPS[String(app ?? "").trim().toLowerCase()]?.[provider] ?? null;
}

/**
 * 그 제공자의 `ai` 길이 지금 자료를 **모으는** 길인가. ChatGPT 길은 아직 연결까지만이다(모으기는 준비 중 — connect-routes chatgptRouteState 가
 *  collecting 을 내지 않는다). 화면의 같은 잣대는 web/lib/connect-routes-view.ts routeCollects 다 — 둘이 어긋나면 서버의 말(다시 켠 호출의 경고)과
 *  화면의 말이 갈린다(scripts/connect-routes-view.test N7 이 맞춘다). ChatGPT 로 모으기를 여는 날 여기도 함께 바꾼다.
 */
export const AI_ROUTE_COLLECTS: Readonly<Record<CollectProvider, boolean>> = Object.freeze({ claude: true, chatgpt: false });

/** 저장된 한 줄(member_connect_pref) — 그 사람이 그 앱에서 끈 제공자들. */
export interface AiOffRow { member_id: string; app: string; ai_off: readonly unknown[] | null }

/** 끈 것 한 쌍을 단위 쪽 말로 옮긴 것 — 그 사람의 그 제공자 계정으로 이 앱 키(단위의 app)를 모으지 않는다. */
export interface AiOffPair { member_id: string; provider: CollectProvider; unit_app: string }

/**
 * 저장된 줄 → 단위 쪽 쌍. 모르는 제공자 · 그 제공자의 `ai` 길이 없는 앱은 버린다(맞출 단위가 없다 — 표에서 길이 빠진 뒤 남은 옛 줄).
 */
export function aiOffPairs(rows: readonly AiOffRow[]): AiOffPair[] {
  const out: AiOffPair[] = [];
  for (const r of rows) {
    for (const p of Array.isArray(r.ai_off) ? r.ai_off : []) {
      if (!isCollectProvider(p)) continue;
      const unitApp = aiRouteAppOf(String(r.app), p);
      if (unitApp) out.push({ member_id: String(r.member_id), provider: p, unit_app: unitApp });
    }
  }
  return out;
}

/** 커넥터 이름 비교 키 — 수집 단위의 규칙(unit-plan connectorKey)과 같다: 앞뒤 공백을 떼고 대소문자를 접는다. */
const nameKey = (s: string | null | undefined): string => String(s ?? "").trim().toLowerCase();
const appKey = (member: string, provider: CollectProvider, unitApp: string): string => `${member}\u0000${provider}\u0000a:${nameKey(unitApp)}`;
const connKey = (member: string, provider: CollectProvider, connector: string): string => `${member}\u0000${provider}\u0000c:${nameKey(connector)}`;

/** 끈 쌍의 색인. 키 모양을 아는 곳은 이 파일 하나다. */
export type AiOffIndex = ReadonlySet<string>;

/**
 * 쌍 → 색인. 단위는 **앱 키로도, 커넥터 이름으로도** 맞춘다 — 단위의 app 은 gmail 인데 connector 는 목록이 남긴 이름(«Gmail»)이고,
 *  둘 가운데 하나만 맞아도 그 사람이 끈 것이다(덜 맞춰 모으는 쪽보다 더 맞춰 안 모으는 쪽이 이 설정의 뜻에 맞다).
 */
export function aiOffIndex(pairs: readonly AiOffPair[]): Set<string> {
  const s = new Set<string>();
  for (const p of pairs) {
    s.add(appKey(p.member_id, p.provider, p.unit_app));
    s.add(connKey(p.member_id, p.provider, connectorOfApp(p.unit_app)));
  }
  return s;
}

/** 이 사람이 이 단위(app · connector)를 모으지 않기로 한 제공자들 — 제공자 순서대로(claude 먼저). 없으면 빈 배열. */
export function aiOffProvidersFor(idx: AiOffIndex, member: string, unit: { app: string; connector?: string | null }): CollectProvider[] {
  if (!idx.size) return [];
  return COLLECT_PROVIDERS.filter((p) =>
    idx.has(appKey(member, p, unit.app)) || (!!unit.connector && idx.has(connKey(member, p, unit.connector))));
}

/** 이 사람이 이 제공자로 이 앱 키(단위의 app — slack · gmail · notion)를 모으지 않기로 했나. */
export function aiOffHas(idx: AiOffIndex, member: string, provider: CollectProvider, unitApp: string): boolean {
  return idx.has(appKey(member, provider, unitApp));
}

const SQL_KEY = /^[a-z0-9_]+$/;

/**
 * SQL 조각 — «그 사람이 그 제공자로 그 단위 앱을 끈 줄이 있다»(EXISTS …). 확인 읽기 대기를 고르는 문장들이 쓴다(collect/unit-proof).
 *  표(AI_ROUTE_APPS)를 VALUES 로 싣는다 — 값은 코드의 상수뿐이고(사람 입력이 아니다) 글자 모양을 한 번 더 본다.
 *  member · unitApp · provider 는 부르는 쪽의 SQL 식(칸 이름 · `$n`)이다 — 사람 입력을 넣지 않는다.
 */
export function aiOffExistsSql(member: string, unitApp: string, provider: string): string {
  const rows: string[] = [];
  for (const [app, by] of Object.entries(AI_ROUTE_APPS)) {
    for (const p of COLLECT_PROVIDERS) {
      const u = by[p];
      if (!u) continue;
      if (!SQL_KEY.test(app) || !SQL_KEY.test(p) || !SQL_KEY.test(u)) throw new Error(`AI_ROUTE_APPS 의 키가 SQL 에 실을 수 없는 모양이다: ${app}/${p}/${u}`);
      rows.push(`('${app}','${p}','${u}')`);
    }
  }
  return `EXISTS (SELECT 1 FROM member_connect_pref cp JOIN (VALUES ${rows.join(", ")}) AS ar(app, provider, unit_app) ON ar.app = cp.app
            WHERE cp.member_id = ${member} AND ar.provider = ${provider}::text AND cp.ai_off @> ARRAY[ar.provider] AND ar.unit_app = ${unitApp})`;
}

/** 꺼 둔 사람 · 꺼 둔 앱으로 수집 실행을 띄우려 할 때의 말 — 도구 결과로 AI 가 읽는다. */
export function aiOffRunMessage(unitApp: string, provider: CollectProvider): string {
  const ai = provider === "chatgpt" ? "ChatGPT" : "Claude";
  return `이 사람은 내 ${ai} 계정으로 ${connectorOfApp(unitApp)} 자료를 모으는 것을 꺼 두었습니다 — 수집 실행을 띄우지 않았습니다. `
    + `대신 켜지 말고 그 사실을 알리세요. 사람이 다시 켜 달라고 하면 me_connect_route_set 으로 켭니다(라이블리 [가져오기] 의 그 앱에서도 켤 수 있습니다).`;
}
