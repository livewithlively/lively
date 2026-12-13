#!/usr/bin/env node
// 셸 스크립트를 한 파일로 묶는다 — mobile/src/shell/main.mjs(+ kit/client-core · Capacitor 플러그인 JS) → www/lively-shell.js.
//
//  이 한 파일이 iOS · 안드로이드 웹뷰의 모든 문서 시작 때 들어간다(네이티브 주입부는 이 파일을 넣기만 한다).
//  IIFE 로 묶는다 — 우리 웹 화면의 전역을 건드리지 않고, 모듈 로더가 없는 문서 시작 시점에도 돈다.
//  환경(계정 서버 주소 · 판 · 애플 푸시 환경)은 scripts/app-env.mjs 한 자리에서 읽어 박는다(capacitor.config.json 과 같은 값).
import { build } from "esbuild";
import { appEnv } from "./app-env.mjs";

const e = appEnv();
await build({
  entryPoints: [new URL("../src/shell/main.mjs", import.meta.url).pathname],
  outfile: new URL("../www/lively-shell.js", import.meta.url).pathname,
  bundle: true,
  format: "iife",
  platform: "browser",
  //  iOS 15 사파리(WKWebView) · 안드로이드 시스템 웹뷰 — ES2020 이면 둘 다 그대로 돈다.
  target: ["es2020", "safari15", "chrome100"],
  minify: true,
  legalComments: "none",
  define: { __LIVELY_ENV__: JSON.stringify(e) },
  banner: { js: `/* Lively app shell ${e.version} — 생성물이다. 고칠 곳: mobile/src/shell/ */` },
  logLevel: "warning",
});
console.log(`www/lively-shell.js — 계정 서버 ${e.cloudUrl} · 판 ${e.version} · 애플 푸시 ${e.pushEnv}`);
