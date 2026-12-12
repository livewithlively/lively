; 시험용 번들(QA)의 삭제기 (#6074) — 운영과 같은 «앱 삭제 = 로그아웃» 절차를 쓰되, **QA 앱이 쓴 자리만** 본다
;  (따로 둔 홈은 늘 · 진짜 홈은 QA 서버에 묶였을 때만 — uninstall-logout.nsh 머리말).
;
; 시험용 앱은 CLI 의 홈을 사용자 홈 아래 이 폴더로 돌려 쓴다(desktop/main/channel.mjs — 값은 electron-builder.qa.cjs 의
;  채널 칸 `home` 과 같은 글자여야 한다. channel.test.mjs Q2 가 둘을 대 본다). 이 표시가 없으면 삭제기는 운영 앱의
;  %USERPROFILE%\.lively 에서 로그아웃하고 토큰을 지운다 — 시험용 앱을 지웠는데 운영 앱이 로그아웃된다.
; 쿠키 폴더는 따로 정하지 않는다 — 설치기의 APP_PACKAGE_NAME 이 이미 시험용 번들의 이름(lively-desktop-qa)이다.
;
; ⚠ 포함 경로는 PROJECT_DIR(= desktop/ — app-builder-lib NsisTarget 이 정한다)로 적는다. NSIS 의 상대 경로 !include 는
;  이 파일의 자리가 아니라 설치기 템플릿의 자리를 기준으로 찾는다.
!define LIVELY_CHANNEL_HOME ".lively-qa-home"
; 이 채널의 계정 서버 호스트 — electron-builder.qa.cjs 채널 칸 cloudUrl 의 호스트와 같은 글자(channel.test.mjs Q2 가 대 본다).
;  깨끗한 계정의 시험용 앱은 진짜 홈(%USERPROFILE%\.lively)을 쓴다 — 삭제기는 그 gateway-url 이 이 서버 · 그 아래 워크스페이스일 때만 그 로그인을 지운다.
!define LIVELY_CHANNEL_HOST "qa.lvly.io"
!include "${PROJECT_DIR}\installer\uninstall-logout.nsh"
