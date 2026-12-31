#!/usr/bin/env node
// capacitor.config.json 을 짓는다 — 웹뷰가 자기 안에서 열 주소(allowNavigation)를 **공유 코어의 규칙에서** 뽑는다.
//
//  왜 손으로 적지 않나: 앱 안에서 열 주소의 규칙은 kit/client-core/app-links.mjs 하나다(셸이 알림을 눌렀을 때 · 로그아웃을 알아볼 때
//   같은 함수를 쓴다). 웹뷰 설정에 따로 적으면 둘이 갈라져 «웹뷰는 싣는데 셸은 막는다(또는 그 반대)» 가 생긴다.
//  운영값으로 지은 파일은 레포에 둔다(npx cap sync 를 그냥 돌려도 운영 앱이 된다). test/config.test.mjs 가 레포의 파일이
//   이 스크립트의 운영 결과와 같은지 본다 — 손으로 고치면 시험이 잡는다.
import { writeFileSync } from "node:fs";
import { inAppHosts } from "../../kit/client-core/app-links.mjs";
import { appEnv } from "./app-env.mjs";

/** 설정 한 벌(순수). */
export function capacitorConfig(e) {
  return {
    appId: "io.lvly.app",
    appName: "Lively",
    webDir: "www",
    //  UA 꼬리 — 계정 서버가 «앱 창에서 온 요청» 으로 알아본다(lvly-cloud appgate.isAppUserAgent). 데스크톱은 Electron/ 이다.
    appendUserAgent: `LivelyMobile/${e.version}`,
    server: {
      //  안드로이드 앱 자체 출처를 https://localhost 로 — 보안 출처라야 WebCrypto 등 웹 API 가 그대로 돈다.
      androidScheme: "https",
      allowNavigation: inAppHosts({ cloudUrl: e.cloudUrl, accountUrl: e.accountUrl }),
    },
    ios: {
      //  웹 화면이 viewport-fit=cover + env(safe-area-inset-*) 로 노치를 스스로 피한다(public/index.html) — 사파리와 같게 둔다.
      //   automatic 이면 웹뷰가 한 번 더 밀어 위아래 여백이 두 겹이 된다.
      contentInset: "never",
    },
    plugins: {
      //  앱이 열려 있을 때 온 푸시도 배너로(iOS). 안드로이드는 셸이 로컬 알림으로 같은 일을 한다.
      PushNotifications: { presentationOptions: ["banner", "sound", "list"] },
      LocalNotifications: { smallIcon: "ic_stat_lively", iconColor: "#16C79A" },
      //  웹 화면의 fetch · 쿠키는 브라우저 그대로 둔다(패치하면 웹이 사파리와 다르게 돈다).
      CapacitorHttp: { enabled: false },
      CapacitorCookies: { enabled: false },
      // 안드로이드에서는 문서가 뜨기 전부터 상태 표시줄·내비게이션·키보드를 웹뷰 바깥에 둔다.
      SystemBars: { insetsHandling: "native" },
    },
  };
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
  const e = appEnv();
  const out = new URL("../capacitor.config.json", import.meta.url);
  writeFileSync(out, JSON.stringify(capacitorConfig(e), null, 2) + "\n");
  console.log(`capacitor.config.json — 계정 서버 ${e.cloudUrl} · 계정 화면 ${e.accountUrl} · 판 ${e.version}`);
}
