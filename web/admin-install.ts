// admin-install.ts — 설치 한 줄·유지보수 명령 (#1313 R37, admin.ts 에서 verbatim 분리).
//  ⚠ 사용 가이드(web/learn.ts)가 installCmd·deployCommands 를 admin.js 에서 import 한다 — learn.ts 를 건드리지
//   않으려고 admin.ts 가 이 모듈을 그대로 재수출한다(소비자 import 문 무변경 계약).
// 설치 한 줄 명령(OS별) — #864 부터 **lively CLI 부트스트랩**이다. 사용 가이드(web/learn.ts)가 쓴다.
//
//  ⚠ 이 줄에는 토큰이 없다. 종전엔 여기서 장기 토큰을 명령줄에 리터럴로 박았고, 그게 그대로
//  ~/.zsh_history 에 영구히 남았다(화면공유·클립보드 매니저 노출). 이제 이 줄은 CLI 를 깔기만 하고,
//  토큰은 CLI 의 `lively login` 이 /dev/tty **가림 입력**으로 받는다(어디에도 안 남음).
//  부트스트랩은 TTY 가 있으면 곧장 `lively setup`(로그인+설치)으로 인계하므로 사용자는 여전히 **한 번만 복사**한다.
//
//  또 하나의 이득: 설치 로직이 CLI(Node) 한 곳으로 모여 mac/win 이 **같은 코드**를 돈다.
//  (종전 PowerShell 판은 1,400자짜리 한 줄이라 사실상 아무도 검증하지 못했다 — 그래서 계속 '미검증' 이었다.)
function installCmd(gw, os) {
  if (os === 'windows') return `irm ${gw}/cli.ps1 | iex`;
  return `curl -fsSL ${gw}/cli | sh`;
}

// 유지보수 명령 — #864 부터 **OS 무관**이다(lively CLI 가 mac/win 을 흡수). gw/os 는 부트스트랩 폴백 안내에만 쓴다.
//  종전엔 여기 OS별로 갈라진 1,400자 PowerShell 과 sed 범벅 bash 가 각각 들어 있었다.
function deployCommands(gw, os) {
  // `lively` 가 아직 없는 경우(자동 업데이트 전) 어떻게 되찾는지 — 모든 note 의 공통 꼬리.
  const boot = os === 'windows' ? `irm ${gw}/cli.ps1 | iex` : `curl -fsSL ${gw}/cli | sh`;
  const ifMissing = `\n\n※ 'lively: command not found' 가 나오면 — 새 터미널을 열어 보고(설치 직후엔 PATH 가 현 창에 아직 없습니다), 그래도 없으면 아래로 CLI 를 먼저 설치하세요:\n    ${boot}`;
  return [
    { kind: 'install', title: '설치' }, // 설치 블록은 learn.ts 가 직접 렌더(단계 UI)
    {
      kind: 'update',
      title: '업데이트 (보통은 불필요 — 자동입니다)',
      note: '키트는 세션을 켤 때마다 자동으로 최신과 맞춰집니다(백그라운드 설치 → 다음 세션부터 적용). '
        + '이 명령은 ① 자동 업데이트를 껐거나 ② 지금 당장 맞춰야 하거나 '
        + '③ 관리자가 새 MCP 서버를 추가했을 때 씁니다 — ③ 은 자동 업데이트가 할 수 없는 유일한 일입니다'
        + '(백그라운드에서 MCP 재등록을 하다 실패하면 등록이 사라질 수 있어 일부러 빼 뒀습니다).' + ifMissing,
      cmd: 'lively update',
    },
    {
      kind: 'uninstall',
      title: '제거',
      note: '설치 파일을 영구 제거합니다(lively 영역만 — tmux 훅·셸 별칭 등 본인 설정은 그대로 보존). '
        + '미리 보려면 `lively uninstall --dry-run`. '
        + '완전 차단하려면 관리자가 [구성원 ▸ 접속 토큰] 에서 그 토큰의 접속을 해제해야 합니다.' + ifMissing,
      cmd: 'lively uninstall',
    },
  ];
}

export {
  deployCommands,
  installCmd,
};
