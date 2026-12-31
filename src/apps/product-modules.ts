// 기본 앱 안에서 따로 켜고 끄는 기능. 앱 속성이 이름과 상태를 보이고, 관리자가 꺼 둔 기능을 다시 켠다.
export interface ProductModule { id: string; title: string; enabled: boolean; can?: "enable" | "disable" }

interface Spec { id: string; title: string; /** 켬·끔을 바꾸는 기능의 이름. 권한은 그 기능이 정한다. */ by: string; /** 새로 끄지 않는다. 예전에 꺼 둔 값만 다시 켠다. */ keep?: true }
const specs: Readonly<Record<string, readonly Spec[]>> = {
  "agent-record": [{ id: "agents", title: "담당 에이전트와 업무", by: "org_agent_record_set", keep: true }],
};

/** state는 productStates의 판정, may는 이 사람이 그 기능을 쓸 수 있는지. 앱을 끈 동안에는 안의 기능을 따로 바꾸지 않는다. */
export function productModules(key: string, state: { enabled: boolean; modules: Readonly<Record<string, boolean>> },
  may: (capability: string) => boolean): ProductModule[] {
  return (specs[key] ?? []).map(({ id, title, by, keep }) => {
    const enabled = state.enabled && state.modules[id] !== false;
    const can = !state.enabled || !may(by) ? null : !enabled ? "enable" : keep ? null : "disable";
    return { id, title, enabled, ...(can ? { can } : {}) };
  });
}
