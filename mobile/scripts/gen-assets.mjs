#!/usr/bin/env node
// 앱 아이콘 · 첫 화면 · 안드로이드 알림 아이콘을 다시 짓는다 — 원본을 바꿨을 때만 돌린다(산출물은 ios/ · android/ 에 담겨 있다).
//
//  원본(mobile/assets/)은 브랜드 키트 v1(#4526 «후광» — 공유 폴더 project/4526/brand/)에서 옮겨 왔다:
//   · icon-only.png · icon-foreground.png — 03-app-icon/lively-app-icon-square-1024.png(흰 바탕 · 알파 없음 — 앱 스토어 아이콘 조건)
//     안드로이드 적응형 아이콘의 앞 그림도 같은 그림이다 — 후광의 바깥 지름이 캔버스의 62% 라 런처가 깎는 안전 영역(66%) 안에 든다.
//   · icon-background.png — 흰 1024 · splash(-dark).png — 위 아이콘을 흰 바탕 2732 로 넓힌 것
//   · launch-logo(-dark).svg — 02-logo/lively-logo-signature-{color,dark}.svg(아이폰 첫 화면의 글자 로고)
//   · notification-icon-source.png — 01-symbol/lively-symbol-mono-white-1024.png(흰 실루엣 — 안드로이드 알림 작은 아이콘은 단색이어야 한다)
//  ⚠ 알림 아이콘은 macOS 의 sips 로 줄인다 — 맥에서 돌린다.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";

const root = new URL("..", import.meta.url).pathname;
const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, stdio: "inherit" });

run("npx", ["--yes", "@capacitor/assets@4.0.0", "generate",
  "--iconBackgroundColor", "#FFFFFF", "--iconBackgroundColorDark", "#FFFFFF",
  "--splashBackgroundColor", "#FFFFFF", "--splashBackgroundColorDark", "#FFFFFF"]);
//  덤으로 짓는 웹앱(PWA) 아이콘 · 매니페스트는 이 앱이 쓰지 않는다.
rmSync(new URL("../icons", import.meta.url), { recursive: true, force: true });
rmSync(new URL("../www/manifest.json", import.meta.url), { force: true });
//  아이폰의 첫 화면은 화면만 한 그림이 아니라 로고와 바탕색이다(LaunchMark · LaunchLetters · LaunchBackground, #6916) — 도구가 짓는 큰 그림은 쓰지 않는다.
rmSync(new URL("../ios/App/App/Assets.xcassets/Splash.imageset", import.meta.url), { recursive: true, force: true });
run("swift", ["scripts/gen-launch-mark.swift", "."]);

//  안드로이드 알림 작은 아이콘 24dp — 밀도별 픽셀.
for (const [dpi, px] of [["mdpi", 24], ["hdpi", 36], ["xhdpi", 48], ["xxhdpi", 72], ["xxxhdpi", 96]]) {
  const dir = `android/app/src/main/res/drawable-${dpi}`;
  mkdirSync(new URL(`../${dir}`, import.meta.url), { recursive: true });
  run("sips", ["-Z", String(px), "assets/notification-icon-source.png", "--out", `${dir}/ic_stat_lively.png`]);
}
console.log("아이콘 · 첫 화면 · 알림 아이콘을 다시 지었다 — git diff 로 바뀐 그림을 본다.");
