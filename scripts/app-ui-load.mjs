// 앱 폴더의 화면 코드(apps/builtin/<앱>/ui/*.ts)를 시험에서 부르는 길(#6759). 지은 앱은 파일 하나로 묶여 있어 그 안의 모듈을 따로 부를 수 없다.
import path from "node:path";
import { build } from "esbuild";

const ROOT = path.join(import.meta.dirname, "..");
/** 앱이 쓰는 두 이름을 셸의 진짜 파일로 — 묶어서 돌리는 시험의 esbuild alias. */
export const livelyNames = (root) => ({ "@lively/ui": path.join(root, "web/app-kit.ts"), "@lively/shell": path.join(root, "web/app-shell.ts") });
export const LIVELY_NAMES = livelyNames(ROOT);
/** 같은 것을 esbuild 명령줄 인자로. root — 다른 트리를 물릴 때(SRC_ROOT). */
export const livelyAlias = (root = ROOT) => [`--alias:@lively/ui=${path.join(root, "web/app-kit.ts")}`, `--alias:@lively/shell=${path.join(root, "web/app-shell.ts")}`];
/** 앱빌더의 스타일 — 셸 스타일 폴더(public/styles)에서 본 자리. */
export const BUILDER_CSS = "../../apps/builtin/builder/ui/builder.css";
/** 가져오기의 스타일 — 같은 자리에서 본 경로. */
export const CONNECT_CSS = "../../apps/builtin/connect/ui/connect.css";

/** 앱 모듈 하나를 불러온다. names — 그 모듈이 `@lively/…` 에서 가져오는 것의 흉내({ "@lively/ui": "export const toast = …" }). 저장소 파일을 그대로 써도 된다("export * from './web/lib/…'"). */
export async function loadAppModule(rel, names = {}) {
  const { outputFiles } = await build({
    entryPoints: [path.join(ROOT, rel)], bundle: true, format: "esm", write: false, logLevel: "silent",
    plugins: [{ name: "lively-names", setup(b) {
      b.onResolve({ filter: /^@lively\// }, (a) => ({ path: a.path, namespace: "names" }));
      b.onLoad({ filter: /./, namespace: "names" }, (a) => ({ contents: names[a.path] ?? "", resolveDir: ROOT }));
    } }],
  });
  return import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
}
