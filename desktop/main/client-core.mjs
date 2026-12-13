// 공유 클라이언트 코어(kit/client-core)를 싣는 자리 (#6197).
//
//  알림 판정·문구 · 계정 서버 계약은 데스크톱 앱 · 휴대폰 앱 · 서버 푸시가 **한 벌**을 쓴다(kit/client-core/notify.mjs 머리말).
//  그 파일은 레포의 kit/ 에 있는데, 이 앱이 설치본으로 묶일 때는 desktop/ 만 실린다. 그래서 두 자리 중 있는 곳에서 싣는다:
//   · 설치본 — electron-builder 가 kit/client-core 를 앱 안 `client-core/` 로 복사한다(package.json build.files 의 from/to).
//   · 레포(개발 · 시험) — `../../kit/client-core/` 를 그대로 읽는다. 윈도우 CI 의 kit·desktop 시험은 npm ci 없이 돌므로
//     패키지 이름(node_modules)으로는 못 찾는다 — 상대 경로라야 한다(.github/workflows/test.yml «kit·desktop 테스트»).
//  ⚠ 두 자리에 같은 파일이 있는 것이 아니다 — 레포에는 kit/ 한 벌뿐이고, 설치본에는 빌드가 복사한 한 벌뿐이다.

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PACKAGED = new URL("../client-core/", import.meta.url);
const REPO = new URL("../../kit/client-core/", import.meta.url);

/** 실제로 실을 폴더 — 설치본이면 앱 안, 아니면 레포의 kit. 둘 다 없으면 레포 쪽(그 import 가 실패하며 이유를 말한다). */
export const CLIENT_CORE_DIR = existsSync(fileURLToPath(new URL("notify.mjs", PACKAGED))) ? PACKAGED : REPO;

export const notifyCore = await import(new URL("notify.mjs", CLIENT_CORE_DIR).href);
export const accountCore = await import(new URL("account.mjs", CLIENT_CORE_DIR).href);
