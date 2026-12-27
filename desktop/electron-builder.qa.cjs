// 시험용 번들(QA) 빌드 설정 (#6074) — 운영 앱 **옆에** 깔리고 시험 서버하고만 말하는 앱을 같은 소스에서 낸다.
//   npx electron-builder --mac|--win --publish never --config electron-builder.qa.cjs
//   (.github/workflows/desktop-qa.yml 이 이렇게 부른다. 운영 번들은 종전대로 package.json 의 build 로 낸다.)
//
// 운영 설정(package.json build)을 **빌드할 때 읽어** 물려받는다 — 묶는 파일 · 서명 설정이 한 벌이다.
//  `node win-signing.mjs configure` 가 package.json 에 끼우는 서명 설정(win.azureSignOptions · signExts)도 이 길로 온다.
//
// 운영과 달라야 하는 것(전부 «옆에 깔려도 안 섞이게»):
//  · appId · productName      설치 등록 · 앱 파일 이름 · 삭제기 이름(Windows), 번들 식별자(맥), 알림 묶음
//  · extraMetadata.name       Electron 의 앱 이름 = 앱 데이터 폴더(쿠키 · 개인 로그인) · 키체인 항목 · Windows 설치 폴더.
//                             운영은 package.json 의 name(lively-desktop)이다 — 같으면 두 앱이 로그인을 나눠 쓴다.
//  · extraMetadata.lively     **채널 칸** — 앱이 뜰 때 읽는다(main/channel.mjs). 시험 서버 주소 · 앱 주소 스킴 · CLI 홈이 여기서 나온다.
//                             값이 하나라도 꼴에 안 맞으면 앱은 통째로 운영 값으로 뜬다(channel.test.mjs Q1 이 이 칸을 그 판정에 넣어 본다).
//  · icon                     연보라(운영은 민트) — 독 · 작업 표시줄에서 두 앱을 가려 보게(tools-gen-icon.mjs 가 둘 다 그린다 · #6846)
//  · protocols                설치본이 OS 에 등록하는 앱 주소 스킴 — 채널 칸의 scheme 과 같은 값
//  · nsis.include             삭제기가 운영 로그인(~/.lively)이 아니라 QA 홈을 보게(installer/uninstall-logout.qa.nsh)
//  · publish: null            자동 업데이트 없음(app-update.yml · latest*.yml 이 안 생긴다) — 새 번들은 다시 받아 깐다
//  · 산출물                   release-qa/ 에, 버전 없는 고정 이름으로(사전 릴리스 desktop-qa 의 같은 주소를 덮어쓴다)
//                             맥은 dmg 하나(zip 은 자동 업데이트 재료라 필요 없다) · 리눅스는 내지 않는다
const { linux: _linux, ...base } = require("./package.json").build;

const lively = {
  channel: "qa",
  cloudUrl: "https://qa.lvly.io",
  scheme: "lively-qa",
  appId: "io.lvly.desktop.qa",
  label: "QA",
  home: ".lively-qa-home",
};

module.exports = {
  ...base,
  appId: lively.appId,
  productName: "Lively QA",
  icon: "build/icon-qa.png",
  directories: { ...base.directories, output: "release-qa" },
  extraMetadata: { name: "lively-desktop-qa", lively },
  protocols: [{ name: "Lively QA", schemes: [lively.scheme] }],
  publish: null,
  mac: { ...base.mac, target: [{ target: "dmg", arch: ["universal"] }] },
  dmg: { ...base.dmg, artifactName: "Lively-QA-universal.${ext}" },
  win: { ...base.win, target: ["nsis"] },
  nsis: { ...base.nsis, artifactName: "Lively-QA-Setup.${ext}", include: "installer/uninstall-logout.qa.nsh" },
};
