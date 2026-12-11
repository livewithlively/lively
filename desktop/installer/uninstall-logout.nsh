; 앱을 지우면 이 PC 의 라이블리 로그인도 지운다 — 앱의 [로그아웃]과 같은 정리 (#6004, 2026-12-11 원준 결정 «앱 삭제 = 로그아웃»).
;
; 왜: 앱을 지우고 다시 깔았더니 **전에 쓰던 계정의 워크스페이스가 그대로 열렸다**(실기기 2026-12-11 — 다른 계정으로
;  처음 설정을 마쳤는데도). 로그인이 앱 설치 폴더 밖 두 자리에 남기 때문이다. 앱은 둘 중 하나만 있어도 로그인된 것으로
;  본다(desktop/main/web-shell.mjs signedInOf).
;   ① 앱 로그인 쿠키 — %APPDATA%\<앱 이름>\Network\Cookies. 앱 이름은 package.json 의 name 이다(productName 이 없어서
;      Electron 이 name 을 쓴다 — 맥에서도 ~/Library/Application Support/lively-desktop). 설치기의 APP_PACKAGE_NAME 이 그 값이다.
;   ② 워크스페이스 토큰 — %USERPROFILE%\.lively\token («이 컴퓨터 설정»이 쓴다 · CLI 와 AI 도구가 같이 쓴다).
;  토큰만 지우면 안 된다 — 이 PC 의 컴퓨터 연결(노드)은 토큰과 별개라 옛 워크스페이스에 계속 붙어 돈다(#2215).
;  그래서 CLI 가 있으면 앱 [로그아웃]처럼 `lively logout` 에 맡긴다(서버 토큰 회수 → 노드 접속정보 삭제 → 백그라운드 중지 → 토큰 삭제).
;
; 지우지 않는 것 — 앱 [로그아웃]이 지우지 않는 것은 여기서도 남긴다: 이 컴퓨터에만 둔 개인 로그인(vault-local.json)과
;  기기 열쇠, 자동 폴더 설정, .lively\gateway-url, CLI 자체. 완전 제거는 `lively uninstall` 이다.
;
; 건너뛰는 때 — 로그인을 지켜야 하는 두 경우:
;   · 업데이트·덮어 설치 — 새 설치기가 옛 설치본의 이 삭제기를 부를 때 늘 --updated 를 준다(app-builder-lib installUtil.nsh).
;   · 옛 설치본 정리 — 지금 쓰는 앱이 따로 있다. desktop/main/win-stale-install.mjs 가 --keep-login 을 준다.
;
; 실물 시험: scripts/windows-uninstall-logout.ci.mjs (CI test-windows-uninstall — 진짜 설치기를 만들어 설치·업데이트·삭제를 돈다).

!macro customUnInstall
  Push $0
  Push $1
  Push $2

  StrCpy $0 "1"
  ${if} ${isUpdated}
    StrCpy $0 "0"
  ${endIf}
  ClearErrors
  ${GetParameters} $1
  ${GetOptions} $1 "--keep-login" $2
  ${ifNot} ${Errors}
    StrCpy $0 "0"
  ${endIf}

  ${if} $0 == "1"
    ; ① 앱 로그인 쿠키. 삭제기가 먼저 앱을 닫게 하므로(CHECK_APP_RUNNING) 파일이 잠겨 있지 않다.
    ${if} $installMode == "all"
      SetShellVarContext current
    ${endIf}
    Delete "$APPDATA\${APP_PACKAGE_NAME}\Network\Cookies"
    Delete "$APPDATA\${APP_PACKAGE_NAME}\Network\Cookies-journal"
    ${if} $installMode == "all"
      SetShellVarContext all
    ${endIf}

    ; ② .lively — 앱과 같은 자리를 본다(desktop/main/main.mjs LIVELY_DIR = LIVELY_HOME 또는 홈).
    ;  시험용 번들(#6074 — uninstall-logout.qa.nsh 가 LIVELY_CHANNEL_HOME 을 정한다)은 앱이 CLI 홈을 돌려 쓴다
    ;  (desktop/main/channel.mjs channelHomeEnv). 삭제기도 그 홈만 본다 — 운영 앱의 %USERPROFILE%\.lively 를 건드리지 않는다.
    ;  아래 lively.cmd 는 LIVELY_HOME 이 없으면 %USERPROFILE%\.lively 의 CLI 를 띄우므로(kit/cli/bootstrap.ps1 의 심),
    ;  같은 홈을 이 삭제기의 환경에도 넣는다 — 안 넣으면 시험용 앱을 지울 때 **운영** 로그인이 로그아웃된다.
    ReadEnvStr $1 LIVELY_HOME
    ${if} $1 == ""
!ifdef LIVELY_CHANNEL_HOME
      StrCpy $1 "$PROFILE\${LIVELY_CHANNEL_HOME}"
      System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("LIVELY_HOME", "$1")'
!else
      StrCpy $1 "$PROFILE"
!endif
    ${endIf}
    StrCpy $1 "$1\.lively"

    ; CLI 로그아웃은 서버 호출이 15초 제한이다(kit/cli/lively.mjs api). 그래도 멈추면 60초에서 끊고 아래에서 토큰을 지운다.
    ;  .cmd 는 cmd.exe 로 띄운다 — /s 가 바깥 따옴표 한 겹을 벗겨 경로에 빈칸이 있어도 그대로 넘어간다.
    ${if} ${FileExists} "$1\token"
    ${andIf} ${FileExists} "$1\bin\lively.cmd"
      nsExec::ExecToLog /TIMEOUT=60000 '"$SYSDIR\cmd.exe" /d /s /c ""$1\bin\lively.cmd" logout"'
      Pop $2
      DetailPrint "lively logout: $2"
    ${endIf}

    ; CLI 가 없거나 끝내지 못했어도 로그인은 남기지 않는다(앱 [로그아웃]의 CLI 없는 길과 같다).
    Delete "$1\token"
    Delete "$1\desktop-last-workspace.json"
  ${endIf}

  Pop $2
  Pop $1
  Pop $0
!macroend
