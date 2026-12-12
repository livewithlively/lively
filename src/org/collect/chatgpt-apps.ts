// 구성원의 ChatGPT 계정에 연결된 앱 → 기록에 적을 앱 줄 (#5999 · 설계 #4213 T17 #4930 §3) — 순수 표와 판정. import 0.
//
// ── 왜 «id 표» 로 거르나 ───────────────────────────────────────────────────────
//  Codex 의 `app/installed` 는 그 계정에 설치된 앱을 **전부** 준다 — OpenAI 기본 앱(Sites · Pets · Hotline …)과 그 사람이 개인으로
//  붙인 소비자 앱까지. 기록 표(member_ai_connector)는 구성원 누구나 전원 것을 보고(capabilities/member-ai-connectors.ts 머리말),
//  «팀이 쓰는 앱» 셈에도 들어간다. 그래서 라이블리가 쓸 일이 있는 업무 앱만 적는다 — 표 밖은 버린다(지어내지 않는다).
//  Claude 쪽은 이름 앞머리(«claude.ai »)로 거르지만 ChatGPT 앱은 그런 앞머리가 없다. 그래서 **id** 로 맞춘다.
//
// ── 왜 이름을 표에서 주나(runtimeName 을 쓰지 않고) ─────────────────────────────
//  연결된 업무 앱의 runtimeName 은 잰 적이 없다(실측 2026-10-22 · 2026-12-13 — 잰 계정 모두 기본 앱뿐). id 로 맞추고 이름은
//  표의 것을 적으면 runtimeName 이 무엇이든 현황판의 앱 합치기(lower(app))가 Claude 줄과 선다 — Slack · Notion · Gmail ·
//  Google Drive 는 Claude 커넥터 이름(connector-names.ts)과 같은 글자다.
//
//  id 출처: 맥 codex-cli 0.163.0 `app/list`(디렉터리 5,013개, 2026-10-22 — 지식 chatgpt-apps-codex-measured-4930 §11).

export interface ChatgptWorkApp {
  /** 기록의 app 칸에 적는 이름 — Claude 커넥터 이름과 같은 글자(있는 앱은). */
  name: string;
  /** 앱 키 — 수집 단위·자료의 외부 시스템 키(web/lib/claude-connectors.ts 의 (b) 이름공간). */
  key: string;
}

/** ChatGPT 앱 id → 업무 앱. 표에 없는 id 는 기록하지 않는다(머리말). 앱을 더할 때는 `app/list` 로 id 를 재서 넣는다 — 지어내지 않는다. */
export const CHATGPT_WORK_APPS: Readonly<Record<string, ChatgptWorkApp>> = {
  asdk_app_69a1d78e929881919bba0dbda1f6436d: { name: "Slack", key: "slack" },
  asdk_app_69c18c28f1188191bf5b8445c4ab0a2e: { name: "Notion", key: "notion" },
  connector_2128aebfecb84f64a069897515042a44: { name: "Gmail", key: "gmail" },
  connector_5f3c8c41a1e54ad7a76272c89e2554fa: { name: "Google Drive", key: "gdrive" },
  connector_947e0d954944416db111db556030eea6: { name: "Google Calendar", key: "gcal" },
  connector_246af0940da3457da0e751171dc1ce60: { name: "Microsoft Teams", key: "microsoft-teams" },
  connector_76869538009648d5b282a4bb21c3d157: { name: "GitHub", key: "github" },
  asdk_app_69a089a326dc8191b32a3f2553f5be2c: { name: "Linear", key: "linear" },
  asdk_app_69431e6d26b88191b4029488aeb42f5b: { name: "ClickUp", key: "clickup" },
  asdk_app_6a83901dde988191b3f3cefdcc19acfa: { name: "Atlassian", key: "atlassian" },
  connector_68df038e0ba48191908c8434991bbac2: { name: "Figma", key: "figma" },
  asdk_app_695bfc98071c8191bac7bc479aa27de7: { name: "Box", key: "box" },
  asdk_app_69b31dc2110c8191b8b47dc98fe5a052: { name: "Dropbox", key: "dropbox" },
  asdk_app_69616780bd208191b4fb44ba44f72b61: { name: "Asana", key: "asana" },
  asdk_app_693ca6ce2db08191bb52d66743c65184: { name: "Airtable", key: "airtable" },
  asdk_app_697acb8e53d88191bf7a79e62012ae14: { name: "HubSpot", key: "hubspot" },
};

/** `app/installed` 의 한 줄(실측 0.157.1 · 0.163.0 · 0.172.0 같은 모양). runtimeName 은 읽지 않는다(머리말). */
export interface ChatgptInstalledApp {
  id?: unknown;
  enabled?: unknown;
  callable?: unknown;
}

export interface ChatgptConnector {
  app: string;
  /** connected = 지금 부를 수 있다 · unknown = 설치는 돼 있는데 부를 수 없다(아래 판정). */
  status: "connected" | "unknown";
}

/**
 * (순수) `app/installed` 목록 → 기록에 적을 업무 앱 줄. 표 밖 앱은 버리고, 같은 앱이 두 번 오면 앞의 것을 쓴다.
 *  상태:
 *   · callable → connected.
 *   · 그 밖(enabled 인데 callable 아님 · enabled 아님) → **unknown**. «다시 로그인 필요»(needs-auth)로 적지 않는다 — 연결된 업무
 *     앱으로 그 모양을 잰 적이 없어서다. needs-auth 는 현황판이 «다시 연결하세요» 를 띄우는 값이라, 사용자가 앱별로 꺼 둔 것
 *     (enabled=false)까지 그렇게 읽히면 틀린 처방이 나간다. 모양을 재서 확정되면 그때 가른다.
 *   · 목록에 없음 → 여기서는 줄이 안 나오고, 저장이 removed 로 내린다(recordMemberAiConnectors).
 *  ⚠ «앱이 **전부** 꺼져 있다»(그 ChatGPT 워크스페이스가 Codex 앱을 꺼 둠)는 이 함수가 가르지 않는다 — 그건 목록이 아니라
 *    확인 실패(external-policy)라서 부르는 쪽(parseCodexProbeOutput)이 이 함수 앞에서 본다. chatgptAppsAllOff 참조.
 */
export function chatgptConnectorsOf(installed: ReadonlyArray<ChatgptInstalledApp> | null | undefined): ChatgptConnector[] {
  const out: ChatgptConnector[] = [];
  const seen = new Set<string>();
  for (const a of installed ?? []) {
    const id = typeof a?.id === "string" ? a.id : "";
    //  Object.hasOwn — id 가 «constructor» · «__proto__» 같은 글자여도 표의 것으로 읽지 않는다(외부에서 온 값이다).
    if (!id || !Object.hasOwn(CHATGPT_WORK_APPS, id)) continue;
    const { name } = CHATGPT_WORK_APPS[id];
    if (seen.has(name)) continue;
    seen.add(name);
    out.push({ app: name, status: a.callable === true ? "connected" : "unknown" });
  }
  return out;
}

/**
 * (순수) 설치된 앱이 **하나도 빠짐없이** 꺼져 있나 — 기본 앱까지 enabled=false 인 모양. 실측(0.157.1 · 0.172.0): `features.apps=false`
 *  면 `app/installed` 가 앱을 그대로 주되 전부 enabled·callable false 다. 확인 스크립트는 사용자 설정의 끄기를 덮어쓰고 재므로
 *  (-c features.apps=true), 그래도 전부 꺼져 있으면 사용자가 아니라 **계정 쪽**이 끈 것이다.
 *  빈 목록은 false — «전부 꺼짐» 이 아니라 «설치된 앱이 없다» 다(빈 전체 목록으로 읽는다).
 */
export function chatgptAppsAllOff(installed: ReadonlyArray<ChatgptInstalledApp>): boolean {
  return installed.length > 0 && installed.every((a) => a?.enabled !== true);
}
