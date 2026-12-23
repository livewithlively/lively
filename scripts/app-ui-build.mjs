// 기본 앱의 화면(apps/builtin/<앱>/ui/main.ts)을 <앱>/ui/main.js · main.css 한 벌로 짓는다(#6759). build-web.mjs 가 부른다.
//  `@lively/ui` 와 `@lively/shell` 은 묶지 않고 셸의 app-kit.js · app-shell.js 로 잇는다 — 상대 경로라야 서빙할 때 다른 모듈과 같은 ?v= 가 붙고(src/web.ts), 값이 같아야 모듈이 한 벌만 뜬다.
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";

/** 화면 입구가 있는 기본 앱의 id. */
export const uiApps = (builtinDir) => readdirSync(builtinDir).filter((id) => existsSync(path.join(builtinDir, id, "ui", "main.ts")));

/** outDir = 지은 셸의 apps/ 자리(public/app/apps). */
export async function buildAppUi(builtinDir, outDir) {
  const ids = uiApps(builtinDir);
  if (!ids.length) return ids;
  await build({
    entryPoints: ids.map((id) => ({ in: path.join(builtinDir, id, "ui", "main.ts"), out: `${id}/ui/main` })),
    outdir: outDir, bundle: true, format: "esm", platform: "browser", target: "es2022", charset: "utf8", logLevel: "warning",
    plugins: [{ name: "lively-names", setup: (b) => b.onResolve({ filter: /^@lively\/(ui|shell)$/ }, ({ path: name }) => ({ path: name === "@lively/ui" ? "../../../app-kit.js" : "../../../app-shell.js", external: true })) }],
  });
  for (const id of ids) { const css = path.join(outDir, id, "ui", "main.css"); if (!existsSync(css)) writeFileSync(css, ""); }   // 스타일이 없는 앱도 불러오는 쪽은 같다
  return ids;
}
