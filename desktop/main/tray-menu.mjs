// 트레이 메뉴 모델 (#1541 T2) — **상태 → 메뉴 항목**의 순수 변환. Electron 의 Menu 는 이 모델을 그리기만 한다.
//
// 왜 갈라놓나: 트레이는 이 앱의 주 표면이다(창은 닫혀 있는 게 기본). 그런데 Electron 메뉴는 띄우지 않으면
//  검증할 수 없어서, 로직이 그 안에 있으면 "노드가 도는데 '노드 시작' 이 보인다" 같은 결함이 조용히 남는다.
//
// ⚠ 이 앱은 **상시성의 주체가 아니다.** 노드를 살려 두는 건 OS 데몬(launchd·systemd·작업 스케줄러)이고
//  앱은 그 데몬을 켜고 끄는 리모컨이다 — 그래서 '앱 종료' 가 노드를 끄지 않는다는 걸 메뉴가 말해 준다.
import { appReady, nodeStateOf, signedInOf } from "./web-shell.mjs";

/**
 * 상태 뱃지 문구 — 가장 급한 것부터: 로그인 → 이 컴퓨터 설정(CLI·키트) → 노드.
 *  ★ 로그인과 이 컴퓨터 설정은 **다른 축**이다(#5965 2026-12-07 «창은 하나»). 계정으로 로그인한 사람은 CLI 가 없어도
 *   로그인된 사람이다 — 그 사람에게 «로그인 필요» · «CLI 없음» 이라 말하지 않고 «이 컴퓨터 설정 전» 이라 말한다.
 */
export function statusLabel(st) {
  // 판정은 web-shell.nodeStateOf 한 자리(#2215). 호출부(main)가 state.nodeState 를 채워 주지만,
  //  안 채워도 **같은 함수로 파생**한다 — 두 벌이 될 수 없게 하면서 호출부 순서에 기대지 않는다.
  const s0 = st || {}, s = { ...s0, nodeState: s0.nodeState || nodeStateOf(s0) };
  // 로그인이 먼저다 — 토큰이 있어도 게이트웨이가 거부했으면(만료·회수) 로그인이 필요한 상태다. '실행 중' 뒤에 숨기면 화면이 거짓말한다.
  if (!signedInOf(s)) return s.tokenRejected ? "로그인 만료 — 다시 로그인 필요" : "로그인 필요";
  // ⚠ '있다'와 '쓸 수 있다'는 다르다. 앱보다 먼저 깔아 둔 구 CLI 는 `--json-events` 를 조용히 무시해
  //  앱이 아무 말도 못 듣는다 — 그걸 '설치 완료' 로 그리면 화면이 거짓말을 한다.
  if (s.cliFound && s.cliOutdated) return "라이블리 CLI 업데이트 필요";
  // 못 띄우는 CLI 는 **없는 것보다 나쁘다** — 있는 줄 알고 화면이 아무 말도 안 하게 된다.
  if (s.cliFound && s.cliBroken) return "라이블리 CLI 를 실행할 수 없음";
  // 계정으로는 로그인돼 있는데 이 컴퓨터의 연결(토큰)이 거부됐다 — 설정을 다시 하면 풀린다.
  if (s.tokenRejected) return "이 컴퓨터 연결 만료 — 다시 설정 필요";
  if (!s.cliFound || !s.loggedIn || !s.kitInstalled) return "이 컴퓨터 설정 전";
  // 프로세스는 도는데 게이트웨이엔 안 붙어 있음(#1541 실측: 절전 뒤 좀비 3시간·나흘) — '실행 중' 이라 하면 거짓말이다.
  // #1849 — **원인을 아는 끊김**은 "다시 시작 필요" 라고 하면 안 된다: 자는 PC 는 재시작해도 또 잔다.
  //  잠자기로 추정되면 그 사실을 먼저 말한다(자세한 문구는 창에서).
  //  판정은 web-shell.nodeStateOf 한 자리(#2215) — 여기선 문구만 고른다.
  if (s.nodeState === "zombie" && s.nodeSleepNote) return "노드 연결 끊김 — 이 PC 가 잠자기에 듭니다";
  if (s.nodeState === "zombie") return "노드 연결 끊김 — 다시 시작 필요";
  if (s.nodeState === "running") return s.nodeDaemon ? "노드 실행 중 (자동 시작 켜짐)" : "노드 실행 중 (이 세션만)";
  // 못 잰 것을 «정지됨» 이라 하지 않는다 — 그 거짓말이 이 이슈의 신고 내용이었다.
  if (s.nodeState === "unknown") return "노드 상태 확인 중";
  return s.nodeState === "stopped" ? "노드 정지됨" : "노드 미등록";
}

/** 버전 한 줄 — 앱과 키트를 **따로** 적는다(갱신 주기가 다르다). 못 읽은 축은 '알 수 없음'으로 남긴다. */
export function versionLabel(st) {
  const s = st || {};
  const kit = s.kitVersion ? `키트 ${s.kitVersion}` : "키트 미설치";
  return `앱 ${s.appVersion || "알 수 없음"} · ${kit}`;
}

/**
 * 트레이 메뉴 항목 모델. `{id, label, enabled, type?, checked?}`.
 * 실행 중(busy)이면 상태를 바꾸는 항목을 전부 잠근다 — 설치 도중 '노드 시작' 을 누르면 CLI 두 개가 겹친다.
 */
export function trayMenuModel(st) {
  const s0 = st || {}, s = { ...s0, nodeState: s0.nodeState || nodeStateOf(s0) };   // #2215 — statusLabel 과 같은 규율
  const busy = !!s.busy;
  const items = [{ id: "status", label: statusLabel(s), enabled: false }, { type: "separator" }];
  // 받아 둔 업데이트가 있으면 **가장 위**에 — 트레이만 보는 사람에게 유일한 입구다. 창을 안 열면 자동으로도
  //  적용되지만(update-policy shouldAutoApplyUpdate), 지금 당장 하고 싶을 때 누른다. 작업 중엔 잠근다(작업이 끊긴다).
  if (s.updateReady) {
    items.push({ id: "apply-update", label: `업데이트 적용 — 앱 다시 시작 (${s.updateReady})`, enabled: !busy });
    items.push({ type: "separator" });
  }
  // 다른 자리에 옛 설치본이 남아 있으면(Windows, win-stale-install.mjs) — 옛 바로가기가 옛 버전을 연다. 사람이 누를 때만.
  if (s.staleVersions) {
    items.push({ id: "cleanup-stale", label: `이전 버전 정리… (${s.staleVersions})`, enabled: !busy });
    items.push({ type: "separator" });
  }

  const signedIn = signedInOf(s);   // 로그인됐나 — 판정은 web-shell.signedInOf 한 자리
  const ready = appReady(s);       // 이 컴퓨터 설정이 갖춰졌나 — 판정은 web-shell.appReady 한 자리(여기서 식을 다시 적지 않는다)
  if (!signedIn) {
    // 로그인 안 된 사람이 할 일은 하나다 — 로그인 창(main 이 연다). 설치·노드 항목은 로그인 뒤에 뜻이 생긴다.
    items.push({ id: "signin", label: s.tokenRejected ? "다시 로그인…" : "로그인…", enabled: !busy });
  } else if (!ready) {
    items.push({
      id: "setup",
      // 문구가 곧 진단이다 — '오래됨'과 '못 띄움'은 사람이 할 일이 다르다(전자는 갱신, 후자는 재설치).
      //  누르면 워크스페이스 화면의 «이 컴퓨터 설정» 칸이 열린다(main onMenu) — 트레이가 곧장 설치를 돌리지 않는다.
      label: s.cliBroken ? "라이블리 다시 설치…"
        : s.cliOutdated ? "라이블리 업데이트…"
          : s.tokenRejected ? "이 컴퓨터 다시 연결…"
            : "이 컴퓨터 설정…",
      enabled: !busy,
    });
  } else if (s.nodeState === "zombie") {
    // 좀비 — 다시 시작(node-start 는 옛 인스턴스를 회수하고 새로 띄운다)이 첫 항목, 정지는 그 아래
    items.push({ id: "node-start", label: "노드 다시 시작", enabled: !busy });
    items.push({ id: "node-stop", label: "노드 정지", enabled: !busy });
  } else if (s.nodeState === "running") {
    items.push({ id: "node-stop", label: "노드 정지", enabled: !busy });
  } else {
    items.push({ id: "node-start", label: "노드 시작", enabled: !busy });
  }
  // 자동 시작은 **노드가 등록된 뒤에만** 의미가 있다(등록 전엔 켤 대상이 없다).
  items.push({ id: "node-autostart", label: "노드를 PC 켤 때 자동 시작", type: "checkbox", checked: !!s.nodeDaemon, enabled: !busy && !!s.nodeRegistered });
  // ⚠ 위와 **다른 축**이다. 노드는 OS 데몬이 살리므로 앱이 없어도 돈다 — 이건 리모컨(앱)을 띄울지다.
  //  Linux 는 Electron 이 로그인 항목을 지원하지 않는다 → null 이면 항목 자체를 안 보여준다(있는 척 금지).
  if (s.appAutoLaunch !== null && s.appAutoLaunch !== undefined) {
    items.push({ id: "app-autolaunch", label: "이 앱도 로그인할 때 시작", type: "checkbox", checked: !!s.appAutoLaunch, enabled: !busy });
  }
  items.push({ type: "separator" });
  // 창은 하나다 — 로그인됐으면 워크스페이스 화면(web-shell), 아니면 로그인 창. '설치·노드 설정' 은 그 화면의
  //  «이 컴퓨터 설정» 칸(노드·점검·도구 연결)을 여는 문이다 — 따로 뜨는 설정 창은 없다(#5965 2026-12-07).
  //  설정 전이면 위의 '이 컴퓨터 설정…' 이 같은 칸을 열므로 여기엔 갖춰진 뒤에만 둔다(같은 문을 두 번 그리지 않는다).
  items.push({ id: "open", label: signedIn ? "라이블리 열기" : "창 열기" });
  if (signedIn && ready) items.push({ id: "settings", label: "설치·노드 설정…" });
  const guestAction = {
    recovering:"이전 가상 머신을 확인하고 있습니다", preparing:"격리 실행 준비 취소", cancelling:"격리 실행 준비를 취소하고 있습니다",
    ready:"격리 실행 허용 해제", draining:"실행 중인 작업을 확인하고 있습니다",
    unconfirmed:"가상 머신 종료 다시 확인",
  }[s.guestPhase];
  // 연결을 끊은 뒤에도 준비 취소·회수 확인은 가능하다.
  if (guestAction) {
    items.push({id:"guest-revoke",label:guestAction,enabled:!["cancelling","draining","recovering"].includes(s.guestPhase)});
  } else if (signedIn && ready && ["win32","darwin"].includes(process.platform)) {
    items.push({ id:"guest-readiness", label:"격리 실행 지원 확인…", enabled:!busy });
  }
  items.push({ id: "open-web", label: "브라우저에서 열기", enabled: !!s.gatewayUrl });
  items.push({ id: "logs", label: "로그 폴더 열기" });
  items.push({ type: "separator" });
  // 버전은 **누를 수 없는 정보 항목**이다 — 제보할 때 가장 먼저 묻는 값인데 어디에도 안 보였다.
  //  앱과 키트는 갱신 주기가 달라 따로 적는다(하나로 합치면 어느 쪽이 낡았는지 못 가린다).
  items.push({ id: "version", label: versionLabel(s), enabled: false });
  items.push({ type: "separator" });
  // 문구가 곧 계약이다 — 앱을 꺼도 노드는 산다(상시성은 OS 데몬이 갖는다).
  items.push({ id: "quit", label: s.nodeDaemon ? "앱 종료 (노드는 계속 실행)" : "앱 종료" });
  return items;
}
