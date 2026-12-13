// 빌드 때 정하는 앱의 환경 — 어느 계정 서버를 싣나 · 어떤 판인가 · 애플 푸시가 어느 쪽인가.
//
//  운영 앱과 QA 앱은 **같은 코드**에서 이 값만 다르게 짓는다(capacitor.config.json · 셸 스크립트에 같은 값이 들어간다 —
//  gen-config.mjs 와 build-shell.mjs 가 이 함수 하나를 부른다. 두 자리가 따로 읽으면 웹뷰는 QA 를 싣는데 셸은 운영에 로그인하러 간다).
//   · LIVELY_CLOUD_URL    계정 서버 기계 주소(기본 https://app.lvly.io). 워크스페이스는 그 하위 도메인이다.
//   · LIVELY_ACCOUNT_URL  계정 화면 주소(기본 https://lvly.io). QA 처럼 주소를 나누지 않은 곳은 기계 주소와 같다(비우면 같게).
//   · LIVELY_APP_VERSION  앱 판(기본 package.json 의 version) — UA 꼬리 «LivelyMobile/<판>» 과 설치 등록에 실린다.
//   · LIVELY_PUSH_ENV     애플 푸시 환경 production | sandbox(기본 production). 개발 서명으로 기기에 직접 깐 앱만 sandbox 다.
//   · LIVELY_APP_SCHEME   계정 서버가 로그인 뒤 돌려보내는 앱 주소의 스킴(기본 lively). 계정 서버의 appLinkScheme() 과 같아야 한다 —
//                         QA 계정 서버는 cp.env LVLY_APP_LINK_SCHEME=lively-qa 로 돌려보낸다(lvly-cloud appgate.ts · qa/README.md).
//                         셸은 이 스킴의 주소만 받는다. 네이티브 설정엔 lively · lively-qa 둘 다 걸어 둔다(안 맞는 쪽은 셸이 무시한다).
//   · LIVELY_TARGET=qa    위 값을 QA 로 한 번에 — 계정 서버 https://qa.lvly.io(주소를 나누지 않았다: /login 이 제자리 200, 2026-12-14 실측) ·
//                         스킴 lively-qa · 애플 푸시 sandbox(시뮬레이터 · 개발 서명). 낱낱의 env 가 있으면 그것이 이긴다.
import { readFileSync } from "node:fs";

const DEFAULT_CLOUD = "https://app.lvly.io";
const DEFAULT_ACCOUNT = "https://lvly.io";

/** 주소 한 칸 — https 출처(경로 없이)만 받는다. 개발용 localhost·127.0.0.1 은 http 도. 아니면 던진다(틀린 주소로 앱을 굽지 않는다). */
export function originOf(raw, name) {
  let u;
  try { u = new URL(String(raw)); } catch { throw new Error(`${name} 가 주소가 아니다: ${raw}`); }
  const local = /^(localhost|127\.0\.0\.1)$/.test(u.hostname);
  if (u.protocol !== "https:" && !(local && u.protocol === "http:")) throw new Error(`${name} 는 https 여야 한다: ${raw}`);
  if ((u.pathname !== "/" && u.pathname !== "") || u.search || u.hash || u.username || u.password) throw new Error(`${name} 는 경로 없는 출처여야 한다: ${raw}`);
  return u.origin;
}

/** 이 빌드의 환경(순수 — env 와 package.json 판을 받아 정리한다). */
export function appEnv(env = process.env, pkgVersion = readPkgVersion()) {
  const preset = env.LIVELY_TARGET === "qa" ? QA : {};
  const pick = (k) => (env[k] || preset[k] || "");
  const cloudRaw = pick("LIVELY_CLOUD_URL");
  const cloudUrl = originOf(cloudRaw || DEFAULT_CLOUD, "LIVELY_CLOUD_URL");
  const accountUrl = originOf(pick("LIVELY_ACCOUNT_URL") || (cloudRaw ? cloudUrl : DEFAULT_ACCOUNT), "LIVELY_ACCOUNT_URL");
  const version = String(env.LIVELY_APP_VERSION || pkgVersion || "0.0.0").trim();
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`앱 판은 1.2.3 꼴이어야 한다: ${version}`);
  const pushEnv = pick("LIVELY_PUSH_ENV") === "sandbox" ? "sandbox" : "production";
  const scheme = String(pick("LIVELY_APP_SCHEME") || "lively").trim().toLowerCase();
  if (!APP_SCHEMES.includes(scheme)) throw new Error(`앱 주소 스킴은 ${APP_SCHEMES.join(" · ")} 중 하나여야 한다(네이티브 설정에 건 것만): ${scheme}`);
  return { cloudUrl, accountUrl, version, pushEnv, scheme };
}

/** QA 빌드의 값 — 계정 서버 https://qa.lvly.io(워크스페이스 <slug>.qa.lvly.io). */
const QA = { LIVELY_CLOUD_URL: "https://qa.lvly.io", LIVELY_ACCOUNT_URL: "https://qa.lvly.io", LIVELY_APP_SCHEME: "lively-qa", LIVELY_PUSH_ENV: "sandbox" };

/** 네이티브 설정(Info.plist CFBundleURLSchemes · AndroidManifest intent-filter)에 걸어 둔 스킴 — 이 밖의 스킴으로는 굽지 않는다(돌아올 길이 없다). */
export const APP_SCHEMES = ["lively", "lively-qa"];

function readPkgVersion() {
  try { return JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version; } catch { return null; }
}
