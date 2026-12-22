#!/usr/bin/env node
// 커스텀 앱 폴더를 설치할 수 있게 묶는다(#6759). 쓰는 법: node scripts/pack-lively-app.mjs <앱 폴더>
//  ui/index.html → dist/index.html    화면 입구 · `@lively/ui` · 스타일을 한 장에 담는다. 앱 주소가 없는 셀프호스팅은 한 장짜리 화면만 연다.
//  server/index.ts → dist/server.mjs  SDK 의 lively-server.mjs 가 띄운다. 서버가 있는 앱은 화면도 서버가 내므로 `/` 에 위의 한 장을 건다.
//  기본 앱도 폴더 모양이 같지만 이 도구를 쓰지 않는다 — 게이트웨이와 셸이 그 코드를 바로 부른다(build-apps.mjs · app-ui-build.mjs).
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const ROOT = path.join(import.meta.dirname, "..");
const KIT = path.join(ROOT, "web", "app-kit.ts");
/** 부품의 스타일 — 셸이 같은 순서로 싣는 것들. 어두운 화면 덮어쓰기는 앱 스타일 뒤에 온다. */
const KIT_CSS = ["01-base", "03-components", "26-docs-guide"], DARK_CSS = "90-dark";
const STYLE = /<link rel="stylesheet" href="\.\/main\.css">/, SCRIPT = /<script type="module">([\s\S]*?)<\/script>/;
const START = "node dist/lively-server.mjs dist/server.mjs";

/** minifyWhitespace — esbuild 가 파일마다 다는 경로 주석도 빠진다(만든 사람의 폴더 이름이 설치 파일에 남지 않게). */
const COMMON = { bundle: true, format: "esm", charset: "utf8", minifyWhitespace: true, logLevel: "silent" };
const names = { name: "lively-names", setup(b) {
  b.onResolve({ filter: /^@lively\/ui$/ }, () => ({ path: KIT }));
  b.onResolve({ filter: /^@lively\/shell$/ }, () => ({ errors: [{ text: "@lively/shell 은 기본 앱만 쓸 수 있습니다" }] }));
} };

/** 화면을 액자에 글로 실으면(srcdoc) `#…` 링크가 라이블리 자신의 주소로 풀려 액자 안에 라이블리가 또 뜬다. 앱의 제 주소를 옮기는 것으로 바꾼다. */
const HASH_LINKS = `addEventListener("click",(e)=>{const a=e.target.closest?.('a[href^="#"]');if(!a||a.target||e.defaultPrevented||e.button||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;e.preventDefault();location.hash=a.getAttribute("href")});`;

async function packScreen(dir) {
  const html = readFileSync(path.join(dir, "ui", "index.html"), "utf8");
  if (!STYLE.test(html) || !SCRIPT.test(html)) throw new Error('ui/index.html 에 <link rel="stylesheet" href="./main.css"> 와 <script type="module"> 이 하나씩 있어야 합니다');
  const { outputFiles, metafile } = await build({
    stdin: { contents: SCRIPT.exec(html)[1], resolveDir: path.join(dir, "ui"), sourcefile: "index.html", loader: "ts" },
    ...COMMON, platform: "browser", target: "es2022", outfile: "main.js", write: false, metafile: true, absWorkingDir: ROOT, plugins: [names],
  });
  const text = (ext) => outputFiles.find((f) => f.path.endsWith(ext))?.text ?? "";
  const kit = "web/app-kit.ts" in metafile.inputs, css = (f) => readFileSync(path.join(ROOT, "public", "styles", f + ".css"), "utf8");
  const style = [...(kit ? KIT_CSS.map(css) : []), text(".css"), ...(kit ? [css(DARK_CSS)] : [])].join("\n");
  const page = html.replace(STYLE, () => `<style>\n${style}</style>`).replace(SCRIPT, () => `<script type="module">\n${HASH_LINKS}\n${text(".js")}</script>`);   // 함수로 — 코드 안의 $& 를 바꾸지 않게
  const left = /<(?:script|link|img)\b[^>]*\b(?:src|href)="(?!data:|https?:)([^"]+)"/.exec(html.replace(STYLE, ""));
  if (left) throw new Error(`ui/index.html 이 파일을 따로 부릅니다(${left[1]}). 화면은 한 장이라 ui/main 에서 가져오세요`);
  return page;
}

const SERVER = `import { readFileSync } from "node:fs";
import createApp from "./server/index.js";
const page = readFileSync(new URL("./index.html", import.meta.url));
export default async (lively) => {
  const app = await createApp(lively);
  return { ...app, routes: [{ method: "GET", path: "/", handle: () => new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } }) }, ...(app.routes ?? [])] };
};
`;

/** 앱 폴더 안에 dist/ 를 짓는다. 폴더째로 설치하면 된다. */
export async function packApp(dir) {
  const manifest = JSON.parse(readFileSync(path.join(dir, "lively-app.json"), "utf8")), dist = path.join(dir, "dist");
  if (!manifest.ui?.pages?.some((p) => p.entry === "dist/index.html")) throw new Error(`lively-app.json 에 화면을 적으세요 — "ui": { "pages": [{ "key": "main", "title": ${JSON.stringify(manifest.title)}, "entry": "dist/index.html" }] }`);
  const server = existsSync(path.join(dir, "server"));
  if (server && manifest.web?.server?.start !== START) throw new Error(`lively-app.json 에 서버를 적으세요 — "web": { "server": { "start": "${START}" } }`);
  const page = await packScreen(dir);
  mkdirSync(dist, { recursive: true });
  writeFileSync(path.join(dist, "index.html"), page);
  if (!server) return ["index.html"];
  await build({ stdin: { contents: SERVER, resolveDir: dir, sourcefile: "server.mjs", loader: "ts" }, ...COMMON, packages: "external", platform: "node", target: "node22", outfile: path.join(dist, "server.mjs") });
  copyFileSync(path.join(ROOT, "public", "sdk", "lively-server.mjs"), path.join(dist, "lively-server.mjs"));
  return ["index.html", "server.mjs", "lively-server.mjs"];
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const dir = process.argv[2];
  if (!dir) { console.error("쓰는 법: node scripts/pack-lively-app.mjs <앱 폴더>"); process.exit(2); }
  try { console.log(`✓ ${path.join(dir, "dist")} — ${(await packApp(path.resolve(dir))).join(", ")}`); }
  catch (e) { console.error(`✖ ${e.message}`); process.exit(1); }
}
