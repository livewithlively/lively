import type { Capability } from "../capabilities/types.js";
import { HttpError } from "../http-error.js";
import { appOfMcpServer, appOfToolName } from "../org/connect-tool-names.js";
import { EXT_PREFIX, TOOL_APP_META_KEY } from "../org/policies/tool-log.js";
import { PRODUCT_PACKAGES } from "./product-packages.js";
import { features as owners } from "./providers/definitions.js";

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
    if (product.install === "required") continue;
    groups.set(product.key, new Set());
  }
  groups.set("passwords", new Set());
  groups.set("previews", new Set());
  const bind = (key: string, name: string) => {
    const group = groups.get(key);
    if (!group || group.has(name) || recovery.has(name)) return;
    group.add(name);
    required.set(name, [...(required.get(name) ?? []), key]);
  };
  for (const spec of Object.values(owners)) {
    if (!spec.packageKey) {
      if ("dataOwner" in spec && spec.dataOwner === "core:runtime") for (const name of spec.features) {
        // 저장소 등록과 조회는 미리보기를 쓰지 않는 웍스에도 필요하다. 권한만 검사한다.
        if (/^(preview_env_|stack_profile_)/.test(name)) bind("previews", name);
      }
      continue;
    }
    for (const name of spec.features) {
      // 가져오기의 도구 중 개인·조직의 직접 서비스 호출만 켜기에 묶는다.
      // 공용 봇과 연결 관리, 자격 회수는 살아 있어야 한다. DB는 실제 소스마다 판정한다.
      if (spec.packageKey === "connect" && (name === "slack_bridge_call" || !appOfToolName(name))) continue;
      // 저장한 로그인을 찾고 저장하는 기능은 암호 관리만 본다(아래). 웹 브라우저를 꺼도 쓴다.
      if (name.startsWith("vault_")) continue;
      bind(spec.packageKey, name);
    }
  }
  // 브라우저가 켜져 있어도 사람의 로그인 정보를 다루는 기능에는 별도 동의와 웍스 설정이 필요하다.
  bind("passwords", "vault_list");
  bind("passwords", "vault_save_ask");
  bind("passwords", "browser_fill_secret");
  bind("passwords", "browser_capture_secret");
  function dependenciesFor(name: string): readonly string[] {
    if (name.startsWith(EXT_PREFIX)) {
      const end = name.indexOf("__", EXT_PREFIX.length);
      if (end > 0 && appOfMcpServer(name.slice(EXT_PREFIX.length, end))) return ["connect"];
    }
    return required.get(name) ?? [];
  }
  async function assertOn(id: string) {
    const enabled = await on(id).catch(error => {
      if (id !== "connect") throw error;
      throw new HttpError(503, "가져오기 앱의 상태를 확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요.");
    });
    if (!enabled) {
      const app = id === "connect" ? "가져오기 앱" : "필요한 앱";
      throw new HttpError(409, `${app}이 꺼져 있습니다. 웍스에서 앱을 켠 다음 다시 시도해 주세요.`);
    }
  }
  async function assertEnabled(name: string) {
    for (const id of dependenciesFor(name)) await assertOn(id);
  }
  return {
    /** 이 도구를 쓰려면 켜져 있어야 하는 앱. 담당별 선택(product-choices)도 이 판정을 쓴다. */
    needs: dependenciesFor,
    assertEnabled,
    connectOn: () => on("connect").catch(() => false),
    assertConnect: () => assertOn("connect"),
    register(add: Register) {
      // 서비스 도구는 웍스마다 다른 동적 등록이다. 같은 이름을 선언한 다른 앱을
      // 빌트인 덮어쓰기로 가리지 않도록 실제 등록 직전에 도구의 출처를 보고 거른다.
      for (const [key, names] of groups) if (key !== "connect") add([...names], () => on(key));
    },
    /** 오래 열린 연결도 처음부터 승인받았던 도구 중 현재 사용할 수 있는 것만 내보낸다. */
    async visibleTools<T>(tools: readonly T[]): Promise<T[]> {
      const needs = tools.map(tool => {
        const t = tool as { name?: unknown; _meta?: Record<string, unknown> } | null;
        if (typeof t?.name !== "string") return [];
        const ids = dependenciesFor(t.name);
        return typeof t._meta?.[TOOL_APP_META_KEY] === "string" ? ids.filter(id => id !== "connect") : ids;
      });
      const relevant = new Set(needs.flat());
      const disabled = new Set<string>();
      for (const id of relevant) if (!await on(id).catch(() => false)) disabled.add(id);
      return tools.filter((_, i) => !needs[i].some(id => disabled.has(id)));
    },
    protect(cap: Capability): Capability {
      if (!dependenciesFor(cap.name).length) return cap;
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
