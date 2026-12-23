// 휴대폰 공유 창의 묶음 (#6565) — web/v2/share-entry.ts 에서 닿는 것만 public/app/share/ 에 담는다.
//  share-entry.js + 조각들 · share-<지문>.css · index.html. 왜 묶나는 share-entry.ts 머리말.
//  build-web.mjs 가 스왑 **직전**의 폴더에 부른다 — 모듈과 묶음이 늘 같은 세대로 함께 바뀐다(#1760).
import { build, transform } from "esbuild";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

/** index.html 이 싣는 우리 스타일시트 — 순서가 곧 계약이라 목록을 따로 두지 않고 거기서 읽는다. */
export function styleList(indexHtml) {
  return [...indexHtml.matchAll(/<link rel="stylesheet" href="\.\/(styles\/[^"]+\.css)">/g)].map((m) => m[1]);
}

/** @param {{ root: string, compiled: string, app: string }} o  compiled = tsc 산출 폴더 · app = 담을 public/app(스왑 전이면 .app-next) */
export async function buildShareSheet({ root, compiled, app }) {
  const out = path.join(app, "share");
  mkdirSync(out, { recursive: true });
  const r = await build({
    entryPoints: [path.join(compiled, "v2", "share-entry.js")],
    outdir: out,
    bundle: true,
    splitting: true,   // 나중에만 쓰는 것(파일 미리보기 · 압축 풀기 등)은 부를 때 받는다
    format: "esm",
    platform: "browser",
    target: ["es2022", "safari16"],
    minify: true,
    chunkNames: "chunk-[hash]",
    metafile: true,
    logLevel: "warning",
  });
  //  처음에 꼭 받는 조각을 문서가 미리 알린다 — 안 그러면 «받아 보니 또 받을 것» 으로 왕복이 쌓인다.
  const outputs = r.metafile.outputs;
  //  나중에 부르는 조각도 entryPoint 를 갖는다 — 시작점은 이름으로 고른다.
  const entry = Object.keys(outputs).find((k) => path.posix.basename(outputs[k].entryPoint || "") === "share-entry.js");
  const first = new Set();
  const walk = (k) => { for (const i of outputs[k].imports) if (i.kind === "import-statement" && outputs[i.path] && !first.has(i.path)) { first.add(i.path); walk(i.path); } };
  walk(entry);
  first.delete(entry);

  const pub = path.join(root, "public");
  const css = styleList(readFileSync(path.join(pub, "index.html"), "utf8"))
    .map((f) => readFileSync(path.join(pub, f), "utf8")).join("\n")
    .replace(/url\((['"]?)\.\.\/fonts\//g, "url($1../../fonts/");   // styles/ → app/share/ 로 한 칸 깊어졌다
  const min = await transform(css, { loader: "css", minify: true, target: ["safari16", "chrome111"], logLevel: "silent" });
  //  이름에 내용의 지문을 넣는다 — 자산 세대(src/web-assets.ts)는 app/ 의 css 를 세지 않아, 묶는 법만 바뀐 판에서는 ?v= 가 그대로다(안드로이드 웹뷰는 1년 쥔다).
  const sheet = `share-${createHash("sha256").update(min.code).digest("hex").slice(0, 8)}.css`;
  writeFileSync(path.join(out, sheet), min.code);

  const html = readFileSync(path.join(root, "web", "share-sheet.html"), "utf8");
  if (!html.includes("<!--PRELOAD-->\n")) throw new Error("web/share-sheet.html 에 <!--PRELOAD--> 줄이 없다");
  if (!html.includes('href="./app/share/share.css"')) throw new Error("web/share-sheet.html 에 share.css 를 싣는 줄이 없다");
  const links = [...first].map((k) => `<link rel="modulepreload" href="./app/share/${path.posix.basename(k)}">\n`).join("");
  writeFileSync(path.join(out, "index.html"), html.replace("<!--PRELOAD-->\n", links).replace("./app/share/share.css", "./app/share/" + sheet));
  return { js: 1 + first.size, bytes: [entry, ...first].reduce((n, k) => n + outputs[k].bytes, 0), css: Buffer.byteLength(min.code) };
}