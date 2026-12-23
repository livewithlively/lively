// 셸이 앱마다 물어보는 두 가지 선언 — 앱 아이콘(icon)과 «제 머리줄이 있나»(web.own_header). 셸은 앱의 이름을 모르고 이 답만 본다(#6760).
//  워크스페이스가 고쳐 쓰는 기본 앱(overrides_builtin)은 제 판의 매니페스트로 돈다. 그 판이 갈라진 뒤에 릴리스가 더한 선언은 거기 없으므로,
//   기본 앱이면 릴리스 폴더의 매니페스트를 받침으로 본다. 커스텀 앱은 받침이 없다.
import { readFileSync } from "node:fs";
import path from "node:path";
import { logger } from "../log.js";
import { builtinAppDir } from "./builtin-root.js";
import { appIconSpecOf, type AppIconSpec } from "./manifest.js";
import { isBuiltinSource } from "./store-ddl.js";

export interface DeclaredApp { id: string; source: unknown; manifest: unknown }

const released = new Map<string, unknown>();   // 폴더 → 매니페스트. 릴리스 폴더는 도는 동안 바뀌지 않는다
function releasedManifest(app: DeclaredApp): unknown {
  if (!isBuiltinSource(app.source)) return null;
  const from = (app.source as { builtin_id?: unknown }).builtin_id;
  const dir = builtinAppDir(typeof from === "string" && /^[a-z0-9-]+$/.test(from) ? from : app.id);
  if (!released.has(dir)) {
    let m: unknown = null;
    try { m = JSON.parse(readFileSync(path.join(dir, "lively-app.json"), "utf8")); } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") logger.warn({ err, dir }, "기본 앱의 매니페스트를 읽지 못했다");   // 없는 것은 정상이다(제품에서 뺀 앱)
      if (code && code !== "ENOENT") return null;   // 잠깐의 읽기 실패는 기억하지 않는다 — 다음에 다시 읽는다
    }
    released.set(dir, m);
  }
  return released.get(dir);
}

/** 이 앱의 아이콘 — 제 판의 선언이 먼저다(구성원이 앱빌더에서 고른 그림). 없으면 null(셸의 기본 그림). */
export function appIconOf(app: DeclaredApp): AppIconSpec | null {
  return appIconSpecOf(app.manifest) ?? appIconSpecOf(releasedManifest(app));
}

/** 제 머리줄이 있는 앱인가 — 크게 보기에서 셸의 머리줄을 접어 달라고 할 수 있다. **기본 앱의 선언만** 받는다: 셸의 머리줄은 이 화면이
 *   앱이라는 표시라, 구성원이 만든 앱이 스스로 치우게 두지 않는다. */
export function ownHeaderOf(app: DeclaredApp): boolean {
  return (releasedManifest(app) as { web?: { own_header?: unknown } } | null)?.web?.own_header === true;
}
