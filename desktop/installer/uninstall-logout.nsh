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
;  폴더째 지우는 것은 격리 실행이 쓰던 .lively\guest 하나뿐이다(#6707 — 아래 livelyLogoutDotLively).
;
; 건너뛰는 때 — 로그인을 지켜야 하는 두 경우:
;   · 업데이트·덮어 설치 — 새 설치기가 옛 설치본의 이 삭제기를 부를 때 늘 --updated 를 준다(app-builder-lib installUtil.nsh).
;   · 옛 설치본 정리 — 지금 쓰는 앱이 따로 있다. desktop/main/win-stale-install.mjs 가 --keep-login 을 준다.
;
; 실물 시험: scripts/windows-uninstall-logout.ci.mjs (CI test-windows-uninstall — 진짜 설치기를 만들어 설치·업데이트·삭제를 돈다).
;
; 시험용 번들(#6074 — uninstall-logout.qa.nsh 가 LIVELY_CHANNEL_HOME · LIVELY_CHANNEL_HOST 를 정하고 이 파일을 포함한다):
;  시험용 앱은 두 자리 중 하나를 쓴다(desktop/main/channel.mjs homeBoundElsewhere · channelHomeEnv).
;   · 운영 라이블리에 묶인 계정 → 따로 둔 홈 %USERPROFILE%\<LIVELY_CHANNEL_HOME>\.lively
;   · 그 밖(깨끗한 계정 · 이미 QA 에 묶인 계정) → 운영 앱과 같은 진짜 홈 %USERPROFILE%\.lively
;  그래서 삭제기는 따로 둔 홈은 늘, 진짜 홈은 **그 gateway-url 이 QA 서버(그 서버 · 그 아래 워크스페이스)일 때만** 로그아웃한다.
;  운영에 묶인 진짜 홈 · 운영 앱의 쿠키(%APPDATA%\lively-desktop)는 늘 남는다.
;  실물 시험: scripts/windows-qa-uninstall.ci.mjs (CI test-windows-qa-uninstall).

!macro customUnInstall
  Push $0
  Push $1
  Push $2
!ifdef LIVELY_CHANNEL_HOME
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  Push $R7
  Push $R8
!endif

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
    ; 컴퓨터를 켤 때 앱을 켜는 등록(#6707 — 격리 실행을 준비하면 켜진다). 두면 지워진 앱이 «시작 앱» 목록에 남는다.
    ;  값의 이름은 앱의 AppUserModelID 다(desktop/main/main.mjs setLoginItemSettings). 운영 앱과 시험용 앱은 이름이 다르다.
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${APP_ID}"
    ${if} $installMode == "all"
      SetShellVarContext all
    ${endIf}

    ; ② .lively — 앱과 같은 자리를 본다(desktop/main/main.mjs LIVELY_DIR = LIVELY_HOME 또는 홈).
    ReadEnvStr $1 LIVELY_HOME
!ifdef LIVELY_CHANNEL_HOME
    ; 시험용 번들 — LIVELY_HOME 이 있으면(시험 · 샌드박스) 그 하나만. 없으면 두 자리를 본다(머리말).
    ${if} $1 == ""
      ; ②-1 진짜 홈 — 이 서버에 묶였을 때만(깨끗한 계정에서 쓴 시험용 앱). CLI 는 홈을 돌리지 않고 부른다(앱이 그렇게 썼다).
      !insertmacro livelyRealHomeOnChannel
      ${if} $R8 == "1"
        StrCpy $1 "$PROFILE\.lively"
        !insertmacro livelyLogoutDotLively
      ${endIf}
      ; ②-2 따로 둔 홈(운영에 묶인 계정에서 쓴 시험용 앱). 아래 lively.cmd 는 LIVELY_HOME 이 없으면 %USERPROFILE%\.lively 의
      ;  CLI 를 띄우므로(kit/cli/bootstrap.ps1 의 심) 같은 홈을 이 삭제기의 환경에도 넣는다 — 안 넣으면 **운영** 로그인이 로그아웃된다.
      StrCpy $1 "$PROFILE\${LIVELY_CHANNEL_HOME}"
      System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("LIVELY_HOME", "$1")'
    ${endIf}
    StrCpy $1 "$1\.lively"
    !insertmacro livelyLogoutDotLively
!else
    ${if} $1 == ""
      StrCpy $1 "$PROFILE"
    ${endIf}
    StrCpy $1 "$1\.lively"
    !insertmacro livelyLogoutDotLively
!endif
  ${endIf}

!ifdef LIVELY_CHANNEL_HOME
  Pop $R8
  Pop $R7
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
!endif
  Pop $2
  Pop $1
  Pop $0
!macroend

; ── 위 customUnInstall 이 끼우는 매크로 ───────────────────────────────────────────────────────
;  NSIS 는 매크로 안의 !insertmacro 를 그 매크로가 끼워질 때(설치기 템플릿의 삭제 구역) 푼다 — 그때는 이 파일 전체가 읽힌 뒤라
;  정의가 아래에 있어도 된다. 위에 두지 않는 까닭: 삭제 판정(업데이트 · --keep-login)이 파일에서 첫 Delete 보다 앞에 오는지를
;  desktop-core.test.mjs S4 가 글자 자리로 본다.
; 한 자리의 로그인을 지운다 — $1 = 그 .lively 폴더. 운영 · 시험용 삭제기가 같은 것을 쓴다.
;  ⚠ 시험용 삭제기는 두 번 끼운다 — 라벨을 쓰지 않는다(LogicLib 만). $2 를 쓴다(customUnInstall 이 지켜 둔다).
!macro livelyLogoutDotLively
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

    ; 격리 실행(#6707) — 내려받은 리눅스와 그 안의 작업 디스크. 몇 GB 이고 그 안에 AI 로그인도 있어 앱 없이 남겨 두지 않는다.
    ;  앱이 닫혀도 실행기는 게스트를 켜 둔 채 앱을 기다린다(#6922). 앱의 설정(guest\settings.json)이 지워진 것을 보면 2초 안에 끄기 시작해 15초 안에 끝난다.
    ;  그동안 디스크와 프로그램이 잠겨 있어 기다리며 다시 지운다. 연결했던 폴더의 원본은 여기에 없다.
    ${if} ${FileExists} "$1\guest\*.*"
      StrCpy $2 0
      ${Do}
        RMDir /r "$1\guest"
        IntOp $2 $2 + 1
        ${IfNot} ${FileExists} "$1\guest\*.*"
        ${OrIf} $2 > 30
          ${ExitDo}
        ${EndIf}
        Sleep 1000
      ${Loop}
    ${endIf}
!macroend

!ifdef LIVELY_CHANNEL_HOME
!ifndef LIVELY_CHANNEL_HOST
  !error "LIVELY_CHANNEL_HOME 을 정한 삭제기는 LIVELY_CHANNEL_HOST(그 채널의 계정 서버 호스트)도 정해야 한다"
!endif
; $R8 ← "1": 진짜 홈(%USERPROFILE%\.lively)이 이 채널의 서버에 묶여 있다. 아니면 "0"(읽지 못함 · 주소 없음 포함).
;  gateway-url 첫 줄에서 «://» 뒤의 호스트를 뽑아(/ : ? # 공백 줄끝 앞까지) 채널 호스트와 같거나 «.채널 호스트» 로
;  끝나면 묶인 것이다 — 앱의 channel.mjs homeBoundElsewhere 와 같은 자다. 비교는 대소문자를 보지 않는다(LogicLib == 는 StrCmp).
;  $R1~$R8 을 쓴다(customUnInstall 이 지켜 둔다). 한 번만 끼운다.
!macro livelyRealHomeOnChannel
  StrCpy $R8 "0"
  StrCpy $R6 ""
  ClearErrors
  FileOpen $R7 "$PROFILE\.lively\gateway-url" r
  ${IfNot} ${Errors}
    FileRead $R7 $R6
    FileClose $R7
  ${EndIf}
  StrLen $R4 $R6
  ; 호스트가 시작하는 자리($R2) — «://» 바로 뒤
  StrCpy $R2 -1
  StrCpy $R3 0
  ${Do}
    ${If} $R3 >= $R4
      ${ExitDo}
    ${EndIf}
    StrCpy $R1 $R6 3 $R3
    ${If} $R1 == "://"
      IntOp $R2 $R3 + 3
      ${ExitDo}
    ${EndIf}
    IntOp $R3 $R3 + 1
  ${Loop}
  ; 호스트($R5)
  StrCpy $R5 ""
  ${If} $R2 >= 0
    StrCpy $R3 $R2
    ${Do}
      ${If} $R3 >= $R4
        ${ExitDo}
      ${EndIf}
      StrCpy $R1 $R6 1 $R3
      ${If} $R1 == "/"
      ${OrIf} $R1 == ":"
      ${OrIf} $R1 == "?"
      ${OrIf} $R1 == "#"
      ${OrIf} $R1 == " "
      ${OrIf} $R1 == "$\r"
      ${OrIf} $R1 == "$\n"
        ${ExitDo}
      ${EndIf}
      StrCpy $R5 "$R5$R1"
      IntOp $R3 $R3 + 1
    ${Loop}
  ${EndIf}
  ; 같은 호스트, 또는 «.채널 호스트» 로 끝나는 더 긴 호스트
  ${If} $R5 != ""
    ${If} $R5 == "${LIVELY_CHANNEL_HOST}"
      StrCpy $R8 "1"
    ${Else}
      StrLen $R3 $R5
      StrLen $R1 ".${LIVELY_CHANNEL_HOST}"
      IntOp $R3 $R3 - $R1
      ${If} $R3 > 0
        StrCpy $R1 $R5 "" $R3
        ${If} $R1 == ".${LIVELY_CHANNEL_HOST}"
          StrCpy $R8 "1"
        ${EndIf}
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend
!endif
