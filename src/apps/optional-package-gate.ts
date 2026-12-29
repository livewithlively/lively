import type { Capability } from "../capabilities/types.js";
import { HttpError } from "../http-error.js";
import { PRODUCT_PACKAGES } from "./product-packages.js";
import owners from "./feature-owners.json" with { type: "json" };

type Switch = (id: string) => Promise<boolean>;
type Register = (names: readonly string[], on: () => Promise<boolean>) => void;

// 입력 규격 검사는 전달만 하는 관문 안쪽의 실제 필드 사용을 읽어야 한다.
// 호출 가능한 우회 경로는 내보내지 않고 검사할 본문만 돌려준다.
type Handler = (...args: never[]) => unknown;
const protectedHandlers = new WeakMap<Handler, Handler>();
export function inputHandlerSource(fn: Handler): string {
  return (protectedHandlers.get(fn) ?? fn).toString();
}

/** 설치·복구 권한은 각 기존 관리 기능이 확인한다. 이 기능들은 끈 뒤에도 열 수 있어야 한다. */
const recovery = new Set(["org_app_set_enabled", "org_vault_set"]);

/** 목록과 호출은 같은 기능 소유권을 따른다. 설정값은 토큰이나 세션에 저장하지 않는다. */
export function createOptionalAppGate(on: Switch) {
  const required = new Map<string, string[]>(), groups = new Map<string, Set<string>>();
  for (const product of PRODUCT_PACKAGES) {
    if (product.install !== "optional") continue;
    groups.set(product.key, new Set());
  }
  const bind = (key: string, name: string) => {
    const group = groups.get(key);
    if (!group || group.has(name) || recovery.has(name)) return;
    group.add(name);
    required.set(name, [...(required.get(name) ?? []), key]);
  };
  for (const spec of Object.values(owners)) {
    if (spec.packageKey) for (const name of spec.features) bind(spec.packageKey, name);
  }
  // 사용자 로그인 정보를 다루는 브라우저 도구만 두 앱을 함께 요구한다.
  bind("passwords", "browser_fill_secret");
  bind("passwords", "browser_capture_secret");
  async function assertEnabled(name: string) {
    for (const id of required.get(name) ?? []) {
      if (!(await on(id))) throw new HttpError(409, "필요한 앱이 꺼져 있습니다. 웍스에서 앱을 켠 다음 다시 시도해 주세요.");
    }
  }
  return {
    assertEnabled,
    register(add: Register) {
      for (const [key, names] of groups) add([...names], () => on(key));
    },
    /** 오래 열린 연결도 처음부터 승인받았던 도구 중 현재 사용할 수 있는 것만 내보낸다. */
    async visibleTools<T>(tools: readonly T[]): Promise<T[]> {
      const names = tools.map(tool => (tool as { name?: unknown } | null)?.name);
      const relevant = new Set(names.flatMap(name => typeof name === "string" ? required.get(name) ?? [] : []));
      const disabled = new Set<string>();
      for (const id of relevant) if (!await on(id).catch(() => false)) disabled.add(id);
      return tools.filter((_, i) => {
        const name = names[i];
        return typeof name !== "string" || !required.get(name)?.some(id => disabled.has(id));
      });
    },
    protect(cap: Capability): Capability {
      const dependencies = required.get(cap.name);
      if (!dependencies) return cap;
      const handler: Capability["handler"] = async (input, user, ctx) => {
        await assertEnabled(cap.name);
        return cap.handler(input, user, ctx);
      };
      protectedHandlers.set(handler, protectedHandlers.get(cap.handler) ?? cap.handler);
      return { ...cap, handler };
    },
  };
}

export const optionalAppGate = createOptionalAppGate(async id => {
  if (id === "passwords") return (await import("../vault/enabled.js")).vaultAvailable();
  return (await import("./builtin-servers.js")).appIsOn(id);
});
