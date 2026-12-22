// 앱 폴더의 화면 코드(apps/builtin/<앱>/ui/*.ts)를 시험에서 부르는 길(#6759). 지은 앱은 파일 하나로 묶여 있어 그 안의 모듈을 따로 부를 수 없다.
import path from "node:path";
import { build } from "esbuild";

const ROOT = path.join(import.meta.dirname, "..");
/** 앱이 쓰는 두 이름을 셸의 진짜 파일로 — 묶어서 돌리는 시험의 esbuild alias. */
export const LIVELY_NAMES = { "@lively/ui": path.join(ROOT, "web/app-kit.ts"), "@lively/shell": path.join(ROOT, "web/app-shell.ts") };

/** 앱 모듈 하나를 불러온다. names — 그 모듈이 `@lively/…` 에서 가져오는 것의 흉내({ "@lively/ui": "export const toast = …" }). */
export async function loadAppModule(rel, names = {}) {
  const { outputFiles } = await build({
    entryPoints: [path.join(ROOT, rel)], bundle: true, format: "esm", write: false, logLevel: "silent",
    plugins: [{ name: "lively-names", setup(b) {
      b.onResolve({ filter: /^@lively\// }, (a) => ({ path: a.path, namespace: "names" }));
      b.onLoad({ filter: /./, namespace: "names" }, (a) => ({ contents: names[a.path] ?? "" }));
    } }],
  });
  return import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
}
