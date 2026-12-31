// 기본 앱 안에서 따로 켜고 끄는 기능. 앱 속성이 이름과 상태를 보이고, 관리자가 끄거나 다시 켠다.
export interface ProductModule { id: string; title: string; enabled: boolean; can?: "enable" | "disable"; /** 끄면 멈추는 것. 끄기 전에 보여 준다. */ stops?: string; /** 지금 켤 수 없는 이유. */ needs?: string }

interface Spec { id: string; title: string; /** 켬·끔을 바꾸는 기능의 이름. 권한은 그 기능이 정한다. */ by: string; stops: string | null; /** 먼저 켜져 있어야 하는 기능. */ after?: { id: "agents"; reason: string } }
const screen = "org_app_set_enabled";
// stops가 없는 기능은 새로 끄지 않는다. 예전에 꺼 둔 값만 다시 켠다.
const specs: Readonly<Record<string, readonly Spec[]>> = {
  "company-brain": [
    { id: "sources", title: "자료", by: screen, stops: "모든 구성원이 자료 화면을 열 수 없습니다. 모은 자료는 그대로 있습니다." },
    { id: "taxonomy", title: "분류", by: screen, stops: "모든 구성원이 분류 화면을 열 수 없습니다. 카테고리는 그대로 있습니다." },
    { id: "distill", title: "수집 · 증류", by: screen, stops: "모든 구성원이 수집 · 증류 화면을 열 수 없고 증류, 카테고리 붙이기, 지식 관리 작업이 멈춥니다. 자료 수집은 계속됩니다." },
  ],
  "agent-record": [
    { id: "agents", title: "담당 에이전트와 업무", by: "org_agent_record_set", stops: null },
    { id: "ai-session", title: "세션 목록과 이력", by: screen, stops: null },
    { id: "archive", title: "지난 세션", by: screen, stops: "모든 구성원이 지난 세션 화면을 열 수 없습니다. 지난 대화는 그대로 있습니다." },
    { id: "automation", title: "자동화", by: screen, stops: "모든 구성원이 자동화 화면을 열 수 없습니다. 이미 예약한 작업은 계속 실행됩니다." },
  ],
  projects: [
    { id: "agile", title: "계획, 스크럼, 회고, 백로그", by: "org_agent_record_set", stops: "모든 구성원과 에이전트가 계획, 스크럼, 회고, 백로그 화면과 도구를 쓸 수 없습니다. 저장한 기록은 그대로 있습니다.",
      after: { id: "agents", reason: "에이전트 앱에서 담당 에이전트와 업무를 먼저 켜세요." } },
  ],
  browser: [
    { id: "passwords", title: "암호 관리", by: "org_vault_set", stops: "모든 구성원과 AI가 저장한 로그인을 쓸 수 없습니다. 저장한 로그인은 그대로 있습니다." },
  ],
};

/** state는 productStates의 판정, may는 이 사람이 그 기능을 쓸 수 있는지, agents는 담당 기능의 켬·끔. 앱을 끈 동안에는 안의 기능을 따로 바꾸지 않는다. */
export function productModules(key: string, state: { enabled: boolean; modules: Readonly<Record<string, boolean>> },
  may: (capability: string) => boolean, agents = true): ProductModule[] {
  return (specs[key] ?? []).map(({ id, title, by, stops, after }) => {
    const enabled = state.enabled && state.modules[id] !== false;
    const waits = !enabled && state.enabled && after && !agents ? after.reason : null;
    const can = !state.enabled || waits || !may(by) ? null : !enabled ? "enable" : stops ? "disable" : null;
    return { id, title, enabled, ...(can ? { can } : {}), ...(can === "disable" ? { stops: stops! } : {}), ...(waits ? { needs: waits } : {}) };
  });
}
