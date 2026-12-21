// 범용 수집기(HTTP · RSS)가 밖으로 나가는 문(#1419 T2 · #6677) — 두 드라이버가 이 함수로만 나간다.
//
//  왜 필요한가: 범용 수집기는 사람이 적은 주소로 **서버가 직접 나간다**. 서버는 내부망 안에 있어서, 기본은 내부 주소를 막는다.
//   판정 · 연결 고정 · 리다이렉트 재검사는 net/public-fetch.ts 가 한다. 여기서는 «사내망 주소 허용» 스위치와 안내 문구만 정한다.
//
//  ⚠ «사내망 주소 허용» 은 **자가호스팅에서만** 뜻이 있다. 거기서는 서버가 그 회사 안에 있으니 사내망이 곧 그 회사 것이다.
//   매니지드에서는 서버가 라이블리 것이라 고객의 사내망에는 어차피 닿지 않고, 켜면 라이블리 내부가 열린다. 그래서 설정이 켜져 있어도 안 듣는다.
import { fetchPublic, PublicFetchError, type PublicFetchDeps, type PublicFetchInit } from "../../net/public-fetch.js";
import { managedMode } from "../../org/tenancy/state.js";

export interface PrivateNetworkSwitch { allowPrivateNetwork?: boolean }

/** 이 수집기가 사설 · 내부 주소로 나가도 되는가(순수). */
export function privateNetworkAllowed(cfg: PrivateNetworkSwitch, managed: boolean = managedMode()): boolean {
  return cfg.allowPrivateNetwork === true && !managed;
}

/**
 * 이 설정(driver_config)을 저장하지 않을 까닭(순수). 괜찮으면 null.
 *  실행할 때도 막지만, 켜진 채 저장되면 켜져 있다고 믿게 된다 — 저장에서 바로 말한다.
 */
export function privateNetworkRefusal(driverConfig: unknown, managed: boolean = managedMode()): string | null {
  const on = !!(driverConfig as PrivateNetworkSwitch | null | undefined)?.allowPrivateNetwork;
  return on && managed ? "이 라이블리에서는 사내망 주소를 허용할 수 없습니다. 인터넷에서 열리는 주소만 가져올 수 있습니다." : null;
}

/** 내부 주소라 막혔을 때 사람에게 할 말(순수). 매니지드에는 켤 스위치가 없으므로 켜라고 하지 않는다. */
export function blockedMessage(address: string | undefined, managed: boolean): string {
  const what = `사설 · 내부 주소${address ? `(${address})` : ""}`;
  return managed
    ? `${what}로는 접속하지 않습니다. 인터넷에서 열리는 주소를 적어 주세요.`
    : `${what}로는 기본 차단됩니다. 사내 API · 피드를 붙이려면 이 수집 방식의 ‘사내망 주소 허용’을 켜세요. 신뢰하는 주소에만 쓰세요.`;
}

export async function collectorFetch(
  url: string, init: Omit<PublicFetchInit, "allowPrivate" | "checkUrl">, cfg: PrivateNetworkSwitch, deps?: PublicFetchDeps,
): Promise<Response> {
  const managed = managedMode();
  try {
    return (await fetchPublic(url, { ...init, allowPrivate: privateNetworkAllowed(cfg, managed) }, deps)).res;
  } catch (e) {
    if (e instanceof PublicFetchError && e.code === "forbidden-address") throw new Error(blockedMessage(e.address, managed));
    throw e;
  }
}
