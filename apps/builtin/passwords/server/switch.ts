// 암호 관리의 워크스페이스 스위치를 묻는 자리. 값은 코어 설정 표에 있다(src/vault/enabled.ts).
import { lively } from "./lively.js";

/** 꺼진 워크스페이스에서 주소 · 도구가 돌려주는 말. */
const VAULT_OFF = "이 워크스페이스에는 암호 관리가 켜져 있지 않습니다";

/** 꺼진 워크스페이스에서는 이 기능이 없는 것과 같다(404). */
export async function requireVaultOn(): Promise<void> {
  if (!(await lively.vaultSwitch.on())) throw lively.error(404, VAULT_OFF, { code: "not_enabled" });
}
