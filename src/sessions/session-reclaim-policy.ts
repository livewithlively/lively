// idle 세션 자동 회수(reaper) 정책(#1059 F) — idle TTL. **관리탭(DB)이 단일 창구, env 는 시드.**
//
// 왜 필요(#1059): 고객사 A 박스 다운의 만성 축은 claude 세션 누적 baseline(~8GB, 33개×242MB)이었다. admission
//  control(동시 세션 하드 상한)은 정당한 새 세션까지 막아 기각됐고(윤상민), 대신 **오래 idle 인 세션을 주기적으로
//  회수하되 desired-state 를 보존해 열 때 lazy resume**(E) 하는 게 근본 대책으로 채택됐다. 이 정책이 그 '오래'의 기준.
//
// 왜 DB 인가(storage-policy·session-memory-policy 와 동일 교리): 고객 박스는 우리가 SSH 로 못 들어간다 → env 전용이면
//  사실상 아무도 못 바꾼다. 관리탭에서 바꿀 수 있어야 실제로 쓰인다. 우선순위: **DB(관리탭) > env 시드 > 코드 기본값.**
//  ⚠ '이 항목을 안 건드린 저장'은 DB 원본을 그대로 둔다 — resolved 값을 되쓰면 env 시드가 DB 로 굳는다(#688 함정).
//
// 기본값 0 = **회수 끔**(무회귀·놀람 방지): 아무 세션도 자동으로 죽지 않는다. 운영자가 넉넉한 TTL(예: 고객사 A
//  16GB → 180~1440분)을 관리탭에서 걸어야 그때부터 그 시간 넘게 idle 인 세션이 회수된다. 회수돼도 desired-state
//  (org_session_state)는 보존되어 restorable 로 남고, 열면 lazy resume(E). **회수 불변식(정책 아님, reaper 하드코딩)**:
//  managed(상시)·attached>0(누가 보는 중)·busy(작업 중)·waiting(승인 대기)는 회수 안 함(#687 오kill 교훈).
//  단 attached(#2148 attach_idle_minutes)와 «스스로 증명하지 못하는» 작업 중·승인 대기(#3894 busy_idle_minutes)에는
//  켜면 상한이 선다 — 그 신호가 거짓으로 굳어도 회수가 영영 멈추지 않게 하는 안전망이다(둘 다 기본 0=끔).
//
// 관련: src/sessions/session-reaper.ts(이 정책으로 통합목록을 순회·회수) · src/sessions/session-memory-policy.ts(같은 seam 원형) ·
//  src/sessions/session-state.ts(회수해도 보존되는 desired-state).

import { tenantTtlCache } from "../org/tenant-ttl-cache.js";
import { definePolicy } from "../org/policies/knob.js";

export interface SessionReclaimPolicy {
  /** idle(비작업·미접속) 지속이 이 분(minute)을 넘은 세션을 회수. 0 = 자동 회수 끔(기본, 무회귀). */
  idle_ttl_minutes: number;
  /**
   * #1220 압박 회수 — 메모리 **사용률(%)** 이 이 값 이상이면 평시 TTL 을 기다리지 않고 회수한다. 0 = 끔(기본).
   *
   * 왜 필요: 종전엔 압박이 임계에 닿으면 **earlyoom 이 먼저 개입**했는데, 그건 예고도 desired-state 보존 신호도
   *  없는 SIGTERM 이라 사용자 눈엔 세션이 그냥 사라진다(고객사 A 실측 2026-07-28: 마이크가 '주기적으로 회수된다'고
   *  신고했지만 F 는 꺼져 있었고 범인은 earlyoom 이었다). 게이트웨이가 **그 앞에서** 같은 일을 하면 회수는
   *  desired-state 를 보존해 restorable 로 남고(E), 링크를 열면 그 자리에서 복원된다 — 같은 메모리 확보를
   *  '복구 가능한 정상 경로'로 하는 것이다.
   *
   * idle_ttl_minutes 와 **독립**이다: 평시 회수는 끄고(0) 압박 때만 켜는 운영이 성립한다.
   */
  pressure_used_pct: number;
  /**
   * 압박 회수가 쓰는 **완화 idle 기준(분)**. 압박 상황에서도 "방금까지 쓰던 세션"은 건드리지 않기 위한 하한선.
   * 평시 TTL(idle_ttl_minutes)보다 짧게 잡는다(예: 평시 1440 · 압박 60).
   * ⚠ 이 값이 0 이어도 회수 안전 불변식(managed·접속중·작업중·복원가능)은 그대로 적용된다 — 정책이 못 푸는 하드락이다.
   */
  pressure_idle_minutes: number;
  /**
   * #1675 ⑤ **스왑 압박 회수** — 스왑 **사용률(%)** 이 이 값 이상이면 압박으로 본다. 0 = 끔(기본).
   *
   * 왜 축이 하나 더 필요한가(어니스트 2026-08-12 실측): 그 박스는 `pressure_used_pct=95` 로 켜져 있었는데
   *  **한 번도 발동하지 못했다.** 사고 당시 물리 메모리는 13.0/15.8GB(≈82%)로 임계에 한참 못 미쳤지만
   *  **스왑은 8,185/8,191MB — 99.9%로 사실상 고갈**이었다. 그 상태에서 전 시스템이 스와핑에 묶여
   *  Postgres 응답이 3초를 넘겼고 "DB 연결 불가"가 떴다. 즉 **이 박스가 벼랑에 있다는 사실은 물리 메모리
   *  지표에 나타나지 않았다** — 스왑에만 나타났다.
   *
   *  같은 통찰이 host-mem.ts 의 `parseProcMeminfoSwap` 주석에 이미 적혀 있었다("MemAvailable 이 넉넉해도
   *  스왑이 바닥이면 그 박스는 이미 벼랑이다"). 지표는 있었는데 **회수 판정이 그걸 안 봤다.**
   *
   * earlyoom 과의 경합에도 이쪽이 유리하다: earlyoom 은 통상 물리 가용률로 발동하므로, 스왑 축은 그와
   *  겹치지 않는 더 이른 신호다. 물리 축만으로 earlyoom 을 앞지르려면 임계를 계속 낮춰야 하는데
   *  그건 평시 오발동을 부른다.
   *
   * 스왑이 없는 박스(SwapTotal=0)·못 재는 플랫폼에서는 이 축이 자동으로 비활성이다.
   */
  pressure_swap_pct: number;
  /**
   * #2148 **attach 전용 TTL(분)** — 탭이 붙어 있어도(attached>0) 이 시간 넘게 입출력이 없으면 회수한다.
   *  0 = 종전 동작(attach 를 무기한 존중 = 회수 안전 불변식 ②).
   *
   * 왜 필요(2026-08-27 app.lvly.io 실측): attach 는 '지금 보는 중'을 뜻하지만 **그 신호가 거짓일 수 있다.**
   *  원격 tmux(매니지드)에서 attach 는 컨테이너 안 `docker exec` 으로 뜨는데, 웹 탭이 재연결할 때마다
   *  옛 클라이언트가 안 끊겨 세션 하나에 6~7개가 쌓였다. `session_attached` 가 영구히 >0 이 되어
   *  **유휴 6~8시간 세션이 어느 회수 경로로도 안 걷혔다.** 근본 수정은 그 유령을 끊는 것이고
   *  (terminal-pty detachGhostClients), 이 값은 **그게 또 새더라도 회수가 멈추지 않게 하는 안전망**이다.
   *
   * 같은 교리가 테넌트 축에는 이미 있다(#1445 `attach_idle_ttl_min` — "탭 방치가 곧 상시 가동이면 안 된다").
   *  세션 축만 예외로 남아 있었다.
   *
   * ⚠ idle_ttl_minutes 보다 **길게** 잡아라 — attach 는 그래도 사람이 붙어 있었다는 신호다.
   *  값이 그보다 짧으면 attach 가 오히려 빨리 걷히는 역전이 생긴다.
   */
  attach_idle_minutes: number;
  /**
   * #3894 **작업 중·승인 대기 보호의 상한(분)** — 그 보호가 «스스로 증명하지 못하는» 신호일 때, 사람이 이 시간 넘게
   *  안 봤으면 존중하지 않는다. 0 = 종전 동작(회수 안전 불변식 ③ 을 무기한 존중).
   *
   * 왜 필요(2026-09-11 lively-46e3 실측): ③ 에는 끝이 없었다. 승인 대기로 159~218분 방치된 세션 둘, pane 포그라운드가
   *  늘 «실행 중» 으로 읽혀 26시간째 `working` 인 AI 로그인 자리 셋이 어느 경로로도 안 걷혔다. `attach_idle_minutes` 가
   *  ② 에 붙인 것과 같은 안전망을 ③ 에 붙인다.
   *
   * ⚠ **상한이 걸리는 것과 안 걸리는 것**(판정은 session-reaper.ts pickReapCandidates ③):
   *  · 걸린다 — 승인·선택 대기(사람의 결정을 기다린다) · 셸 세션의 «실행 중»(pane 포그라운드가 셸이 아니라는 추정).
   *  · 안 걸린다 — 하네스가 **스스로 말하는** 작업 중(스피너·훅 보고·app-server 턴). 그건 지금 돌고 있다는 증거라
   *    사람이 몇 시간을 안 봐도 존중한다 — 크론·위탁 워커는 애초에 아무도 안 본다.
   * ⚠ 시계는 «사람 신호»(마지막 열람)다 — 셸 추정 작업은 관측할 때마다 lastActive 를 지금으로 밀어 올리므로
   *  그 값을 쓰면 상한이 영영 안 선다.
   *
   * ⚠ attach_idle_minutes 보다 **길게** 잡아라 — ③ 은 «일하는 중일 수도 있다» 는 신호라 ② 보다 오회수 비용이 크다.
   */
  busy_idle_minutes: number;
  /**
   * #2509 **전역 압박 회수에서 이 워크스페이스의 순번** — 낮을수록 먼저 걷힌다. 기본 100.
   *
   * 왜 필요한가: 압박 축은 **박스 전역**이라(물리·스왑은 워크스페이스마다 다르지 않다) 임계를 넘으면 회수가
   *  박스 단위로 한 번 돈다. 그때 «어느 워크스페이스 세션부터 걷나»라는 질문이 새로 생기는데, 종전 코드엔
   *  그 축이 아예 없었다(테넌트 안에서 오래된 순뿐). 답을 코드에 박지 않고 여기로 뺀다 — 실서비스 워크스페이스는
   *  200, 데모·개발용은 50 처럼 두면 압박 때 개발용이 먼저 걷힌다.
   *
   * ⚠ 이건 **참가 여부가 아니다.** 참가는 `pressure_used_pct`/`pressure_swap_pct` 가 정한다(둘 다 0 이면
   *  그 워크스페이스 세션은 후보에 아예 안 들어온다). 순번은 참가한 것들 사이의 순서일 뿐이다.
   *
   * 전부 같은 값(기본)이면 순수 RSS 내림차순 = #1220 교리 그대로다(무회귀).
   */
  pressure_priority: number;
  /**
   * #2509 **한 tick 에 이 워크스페이스에서 걷을 최대 세션 수**. 0 = 무제한(기본, 무회귀).
   *
   * 압박 회수는 되돌릴 수 없는 동작이라 폭발반경 상한이 있어야 한다. 임계·RSS 판정이 어떤 이유로든
   *  빗나가도(측정 실패로 목표 판정이 영영 안 서는 경우가 실제로 있다 — `rssMeasured=false`) 한 번에
   *  한 워크스페이스를 통째로 비우지는 않게 한다.
   * ⚠ 상한에 걸려 남긴 후보는 `skipReasons.cap` 으로 센다 — `target`(필요 없어서 남김)과 뜻이 정반대라
   *  같은 칸에 넣으면 «방어가 충분했다»와 «방어가 상한에 막혔다»가 로그에서 구분되지 않는다.
   */
  pressure_max_reap: number;
  /**
   * #2509 **임계보다 이만큼(%p) 더 내려갈 때까지 걷는다**(정지 조건의 여유). 0 = 종전 동작(기본, 무회귀).
   *
   * 왜 필요한가: 정지 조건이 «임계 바로 밑»이면 회수 직후 사용률이 임계에 붙어 있어 **다음 tick 이 또 발동한다.**
   *  그러면 세션이 몇 분 간격으로 계속 걷히는데 운영자 눈엔 '회수가 폭주한다'로 보인다. 히스테리시스를 준다.
   *
   * ⚠ 임계를 낮추는 것과 **다르다** — 발동은 원래 임계로 하고 정지만 더 내려간다. 그래서 평시 오발동은 안 는다.
   *  (임계 90·여유 5 → 90% 에서 발동해 85% 밑으로 내려갈 때까지 걷는다.)
   */
  pressure_release_margin_pct: number;
  /**
   * #4694 **복원은 같은 세션 id 로**(세션 컨테이너 배포 = 매니지드에서만 본다). false = 종전(새 id + 옛 행 이정표 superseded_by).
   *
   *  같은 id 로 되살리면 주소·장부 행·이름·핀·소속·아웃박스가 그대로 이어진다(종전 새 id 가 낳은 결함 계열 #2231·#2402·
   *  #3555·#3891 이 구조적으로 사라진다). 다만 매니지드에서는 **컨테이너 이름이 세션 id** 인 동안 같은 id 의 옛 컨테이너가
   *  브로커 철거와 겹친다 — 그 충돌은 #4693(T3) 의 «자리 이름»(확보마다 새 컨테이너 이름)이 푼다. T3 가 전 테넌트에 켜지고
   *  lively-46e3 실측을 통과해 **기본 켬**이다(상민님 2026-10-15). 끄는 수단: 워크스페이스 저장값 false(그 워크스페이스만) ·
   *  env LIVELY_SESSION_RESTORE_SAME_ID=0(게이트웨이 전체 — 브로커를 자리 이름 이전으로 되돌릴 때).
   *  셀프호스트(세션 컨테이너 없음)는 이 값과 무관하게 늘 같은 id 다 — 겹칠 컨테이너가 없다.
   *  ⚠ «강제로 되살리기»(상태 모름)는 이 값이 켜져도 새 id 다 — 옛 판이 살아 있을 수 있어, 옛 id 를 은퇴시켜 브로커가 걷게 한다.
   */
  restore_same_id: boolean;
  /**
   * #4695 T5 **하네스 종료 규칙 — 완료 뒤 끄기(분)**(N). 턴이 끝나고(질의 아님 · 백그라운드 작업·예약 깨움 없음) 사람이 이 시간 넘게 안 보면
   *  하네스를 끈다(tmux 종료 — 행은 남아 다시 열면 같은 대화로 이어진다). 0 = 끔. 기본 3.
   *  ⚠ 세션 컨테이너 배포(매니지드)에서만 본다 — 셀프호스트는 이 규칙을 돌리지 않는다(sessions/session-stop-rule.ts 머리말).
   *  짧을수록 메모리(세션당 예약 1GB)가 빨리 돌아오고, 다시 열 때 하네스 기동(운영 p50 약 5초)을 더 자주 기다린다(T2 #4692 §2-3 표).
   */
  stop_done_minutes: number;
  /**
   * #4695 T5 **하네스 종료 규칙 — 질의 뒤 끄기(분)**(M). 하네스가 사람에게 승인·선택을 묻는 채 이 시간 넘게 아무도 안 보면 끈다.
   *  끄기 전에 그 질문·선택지를 화면에서 읽어 남겨, 다시 열 때 대화창이 답을 기다리는 질문으로 보여 준다. 0 = 끔. 기본 60
   *  (T2 «승인 대기 상한 1시간» 결정 — 대기의 절반은 3분 안에 답이 나고 24% 가 1시간을 넘는다).
   */
  stop_asking_minutes: number;
  /**
   * #6174 **하네스 종료 규칙 — 오래 남은 «백그라운드» 세션을 다시 보는 간격(분)**. 마지막 턴 끝 보고가 «백그라운드 작업 있음» 인 세션은 위 N 으로는
   *  끄지 않는다(도는 일을 지킨다). 그런데 그 수는 턴이 끝날 때만 보고되어 작업이 끝난 뒤에도 옛 값으로 굳는다(실측 2026-12-13: 그런 세션 5개가
   *  최장 21일 남았고, 프로세스를 본 넷 중 셋은 도는 작업이 없었다). 아무도 안 본 지 이만큼 지나면: 그 컨테이너에 실제로 도는 작업이 없으면 끄고,
   *  있으면 그 세션에 확인 글을 보낸다(원격 PC 의 node_stop_stale_minutes 와 같은 규칙 — 대화 id 없는 세션은 여기선 옛 회수 시계가 맡는다).
   *  0 = 끔(그 세션은 남는다). 기본 1440(상민님 2026-12-13).
   */
  stop_stale_minutes: number;
  /**
   * #5043 **원격 PC(멤버 노드) 하네스 종료 규칙 — 켜기**. 위 N·M 규칙을 구성원이 연결한 컴퓨터의 세션에도 적용한다(sessions/node-stop-rule.ts).
   *  워크스페이스 기본값이고, 컴퓨터마다 따로 정할 수 있다(org_node.stop_rule — 비운 칸은 이 값을 따른다).
   *  기본 꺼짐 — 처음엔 컴퓨터별로 켜서 실측하고 넓힌다(상민님 2026-10-27 «이 맥미니 먼저 켜고 실측 → 다른 원격 PC 로»).
   */
  node_stop_enabled: boolean;
  /**
   * #5043 원격 PC — 완료 뒤 끄기(분). 매니지드(3)보다 넉넉하다: 매니지드의 3분은 세션마다 컨테이너 메모리 1GB 를 잡아 두는 비용 때문이고,
   *  원격 PC 는 «며칠씩 쌓이는 것» 이 문제다(실측 2026-10-27 맥미니: 이틀 넘게 논 세션 23개 · 스왑 20/21GB). 0 = 끔. 기본 30.
   */
  node_stop_done_minutes: number;
  /** #5043 원격 PC — 질의(승인·선택 대기) 뒤 끄기(분). 자리를 비운 사이 질문이 오래 남는 일이 PC 에서 더 흔하다. 0 = 끔. 기본 180. */
  node_stop_asking_minutes: number;
  /**
   * #5043 원격 PC — **상태 모름 안전망**(분). claude 의 턴 끝 보고에 예약 셈이 없거나(옛 훅) 마지막 보고가 «작업 중» 에서 멈춘 세션은 위 두 값으로는
   *  영영 안 꺼진다 — 매니지드는 그런 세션을 옛 회수 시계가 맡지만 원격 PC 엔 그 시계가 없다. 마지막 활동·안 보기 시작 뒤 이만큼 지나면 끈다
   *  (살아 있는 셸 작업·도는 턴·질문은 집행 직전에 다시 재서 지킨다). 0 = 끔. 기본 1440(24시간).
   */
  node_stop_unknown_minutes: number;
  /** #5623 — 원격 PC 에서 오래 남은 세션(백그라운드 보고가 굳음 · 대화 id 없음)을 다시 보는 간격(분). 0 = 끔(그 세션은 남는다). */
  node_stop_stale_minutes: number;
}

export type SessionReclaimPolicyPatch = Partial<SessionReclaimPolicy>;

// 기본값 — 0 = 끔(무회귀). 운영자가 관리탭/env 로 박스 상황에 맞춰 켠다.
export const DEFAULT_SESSION_RECLAIM_POLICY: SessionReclaimPolicy = {
  idle_ttl_minutes: 0,
  pressure_used_pct: 0,      // 0 = 압박 회수 끔(무회귀)
  pressure_idle_minutes: 60, // 켰을 때의 기본 하한 — '한 시간 넘게 손 안 댄 세션'
  pressure_swap_pct: 0,      // #1675 ⑤ — 0 = 끔(무회귀). 켜는 값은 90 안팎을 권한다(그 아래는 평시에도 닿는 박스가 있다)
  attach_idle_minutes: 0,    // #2148 — 0 = 끔(무회귀). 셀프호스트 동작은 종전 그대로다.
  busy_idle_minutes: 0,      // #3894 — 0 = 끔(무회귀). 매니지드는 CP 캡(reclaim_busy_idle_min)이 켠다.
  // #2509 전역 압박 회수의 순서·상한·여유. 기본값은 **전부 «종전과 똑같이 동작»** 으로 잡는다:
  //  순번이 전부 같으면 순수 RSS 순(#1220 교리), 상한 0 = 무제한, 여유 0 = 임계 바로 밑에서 정지.
  //  운영자가 박스 사정에 맞춰 관리탭에서 조절한다.
  pressure_priority: 100,
  pressure_max_reap: 0,
  pressure_release_margin_pct: 0,
  restore_same_id: true,     // #4694 — 기본 켬(T3 자리 이름 전 테넌트 롤아웃 뒤 · 2026-10-15). 셀프호스트는 이 값과 무관하게 늘 같은 id
  stop_done_minutes: 3,      // #4695 T5 — 완료+안 봄 3분 뒤 하네스를 끈다(매니지드만 — 셀프호스트는 규칙 자체가 안 돈다)
  stop_asking_minutes: 60,   // #4695 T5 — 질의+안 봄 60분 뒤(T2 승인 대기 상한 1시간)
  stop_stale_minutes: 1440,  // #6174 — 오래 남은 «백그라운드» 세션 확인 24시간(원격 PC 와 같은 값)
  node_stop_enabled: false,  // #5043 — 원격 PC 규칙은 기본 꺼짐(컴퓨터별로 켜서 실측 → 넓힘)
  node_stop_done_minutes: 30,      // #5043 — 원격 PC 완료+안 봄 30분
  node_stop_asking_minutes: 180,   // #5043 — 원격 PC 질의+안 봄 3시간
  node_stop_unknown_minutes: 1440, // #5043 — 원격 PC 상태 모름 안전망 24시간
  node_stop_stale_minutes: 1440, // #5623 — 오래 남은 세션 확인 24시간
};

// 관리탭·검증 노출 상수 — 0(끔) ~ 43200분(30일; 그 이상은 사실상 안 켠 것).
export const RECLAIM_TTL_MIN_MIN = 0;
export const RECLAIM_TTL_MIN_MAX = 43_200;
/**
 * #1675 ⑤ — **earlyoom 발동선**(사용률 %). `deploy/lib/common.sh` 의 `EARLYOOM_ARGS="-m 6 …"` 와 짝이다:
 *  earlyoom 은 `MemAvailable ≤ 6%` 에서 발동하므로 사용률로는 **94%** 다.
 *  (짝이 어긋나지 않게 `session-reclaim-earlyoom.test.ts` 가 두 파일의 값을 함께 못박는다.)
 */
export const EARLYOOM_TRIGGER_USED_PCT = 94;

// 압박 임계(%) — 0(끔) ~ 90.
//
// ⚠ 상한이 99 가 아니라 **90** 인 이유(어니스트 2026-08-12): 그 박스는 `pressure_used_pct=95` 로 켜져 있었는데
//  **한 번도 발동하지 못했다.** earlyoom 이 94% 에서 먼저 프로세스를 죽여버리기 때문이다 — 95 는 94 보다
//  늦으므로 그 설정은 처음부터 무의미했다. 슬랙 알림은 "메모리 압박 회수를 켜면 이 지경에 이르기 전에
//  게이트웨이가 먼저 정리합니다"라고 안내하는데 **그 약속이 지켜질 수 없는 값을 고를 수 있었다.**
//  그래서 '고를 수 없게' 만든다 — 관리탭이든 REST 든 94 이상은 들어올 수 없다.
//
// 왜 하필 90(= earlyoom −4%p)인가: 회수 tick 이 **5분 주기**(boot/housekeeping)라, 임계를 넘은 뒤 우리가
//  손을 쓰기까지 최대 5분이 뜬다. 그 사이 4%p(16GB 박스 기준 640MB)를 더 먹으면 earlyoom 이 이긴다.
//  만성 누적(이 기능이 겨냥하는 것)은 그 속도가 아니고, 그보다 빠른 급성 스파이크는 애초에 earlyoom 몫이다.
//  더 앞서고 싶으면 85 안팎으로 **낮추면** 된다 — 이 상한은 '늦게 잡는 것'만 막는다.
export const RECLAIM_PRESSURE_PCT_MIN = 0;
export const RECLAIM_PRESSURE_PCT_MAX = EARLYOOM_TRIGGER_USED_PCT - 4;

/**
 * 스왑 축 임계 상한(%) — 물리 축과 달리 **99 까지 허용한다.**
 *
 * 왜 여기엔 earlyoom 여유가 필요 없나: 우리 earlyoom 은 `-s 100,100` 으로 깔린다(= **스왑 조건을 끈다**).
 *  earlyoom 의 발동식은 `MemAvailable% ≤ -m` **AND** `SwapFree% ≤ -s` 인데, `-s 100` 이면 그 항이 항상 참이라
 *  실질 발동축은 물리 메모리 하나뿐이다(#1220 이 `-s 6` → `-s 100,100` 으로 바꾼 이유가 그것이다:
 *  스왑 8G 를 깐 뒤로 스왑이 다 찰 때까지 방어가 잠들어 있었다).
 *
 * → **스왑 축은 earlyoom 과 아예 경합하지 않는다.** 어니스트 사고 시점의 값(물리 82% / 스왑 99.9%)이 정확히
 *  그 사각지대였다: 물리 축으로는 어떤 임계를 골라도 안 걸렸고, earlyoom 도 스왑을 안 봤다. 이 축만이 그 상태를
 *  '벼랑'으로 읽는다. 그래서 늦게 잡을 걱정 없이 원하는 값을 그대로 쓸 수 있다(권장 90 안팎).
 */
export const RECLAIM_SWAP_PCT_MAX = 99;

/**
 * #2509 전역 압박 회수 순번 범위 — 낮을수록 먼저 걷힌다. 기본 100 을 가운데 두어 **양쪽으로** 조절할 수 있게
 *  0~1000 을 연다(더 먼저 걷힐 것 · 더 나중에 걷힐 것 둘 다 표현돼야 순번이 쓸모가 있다).
 */
export const RECLAIM_PRIORITY_MIN = 0;
export const RECLAIM_PRIORITY_MAX = 1_000;

/** #2509 워크스페이스당 tick 회수 상한 — 0=무제한. 상한 1000 은 사실상 무제한과 같다(그 위는 값의 의미가 없다). */
export const RECLAIM_MAX_REAP_MIN = 0;
export const RECLAIM_MAX_REAP_MAX = 1_000;

/**
 * #2509 정지 여유(%p) 상한 — 임계에서 이만큼을 뺀 값이 실제 정지선이다.
 *
 * ⚠ 상한이 **50** 인 이유: 여유가 임계보다 커지면 정지선이 음수가 되어 «후보를 전부 걷을 때까지 안 멈춘다»가
 *  된다. 권장 임계대(물리 85~90 · 스왑 90 안팎)에서 50 이면 정지선이 35~40% — 그보다 더 걷게 두는 설정은
 *  압박 회수가 아니라 그냥 전량 회수라, 실수로 그렇게 되지 않게 여기서 막는다(코드도 정지선을 1% 로 하한한다).
 */
export const RECLAIM_RELEASE_MARGIN_MIN = 0;
export const RECLAIM_RELEASE_MARGIN_MAX = 50;

// 노브 선언(#1313 R47) — 범위·env 시드는 이 표가 전부. 클램프/시드/우선순위 골격은 knob.ts 가 맡는다.
//  loose: R47 이전 이 모듈의 숫자 해석(Number(v) 직행)을 그대로 보존(byte-compat). 새 정책은 쓰지 마라 — knob.ts 참조.
const policy = definePolicy<SessionReclaimPolicy>({
  defaults: DEFAULT_SESSION_RECLAIM_POLICY,
  fields: {
    idle_ttl_minutes: { env: "LIVELY_SESSION_IDLE_TTL_MIN", min: RECLAIM_TTL_MIN_MIN, max: RECLAIM_TTL_MIN_MAX, loose: true },
    pressure_used_pct: { env: "LIVELY_SESSION_PRESSURE_PCT", min: RECLAIM_PRESSURE_PCT_MIN, max: RECLAIM_PRESSURE_PCT_MAX, loose: true },
    pressure_idle_minutes: { env: "LIVELY_SESSION_PRESSURE_IDLE_MIN", min: RECLAIM_TTL_MIN_MIN, max: RECLAIM_TTL_MIN_MAX, loose: true },
    // #1675 ⑤ — 신규 노브라 loose 를 쓰지 않는다(knob.ts 의 방어적 해석이 정본). 0 은 '끔'이라는 의미 있는 선택이라
    //  null/"" 이 0 으로 뒤집히면 안 된다.
    pressure_swap_pct: { env: "LIVELY_SESSION_PRESSURE_SWAP_PCT", min: RECLAIM_PRESSURE_PCT_MIN, max: RECLAIM_SWAP_PCT_MAX },
    // #2148 — 신규 노브라 loose 를 쓰지 않는다(0='끔'이 의미 있는 선택이므로 null/"" 이 0 으로 뒤집히면 안 된다).
    attach_idle_minutes: { env: "LIVELY_SESSION_ATTACH_IDLE_MIN", min: RECLAIM_TTL_MIN_MIN, max: RECLAIM_TTL_MIN_MAX },
    // #3894 — attach 와 같은 규약(신규 노브라 loose 금지 · 0='끔'이 의미 있는 선택).
    busy_idle_minutes: { env: "LIVELY_SESSION_BUSY_IDLE_MIN", min: RECLAIM_TTL_MIN_MIN, max: RECLAIM_TTL_MIN_MAX },
    // #2509 — 전역 압박 회수의 순서·상한·여유. env 시드는 **박스 전체 기본값**의 자리다: 이 파일의 시드는
    //  프로세스 전역이라 모든 워크스페이스의 base 가 되고, 관리탭 저장이 그 위를 워크스페이스별로 덮는다.
    //  (95곳짜리 박스에서 «전부 이렇게, 몇 곳만 다르게»를 표현하는 유일한 방법이 이 층이다.)
    pressure_priority: { env: "LIVELY_SESSION_PRESSURE_PRIORITY", min: RECLAIM_PRIORITY_MIN, max: RECLAIM_PRIORITY_MAX },
    pressure_max_reap: { env: "LIVELY_SESSION_PRESSURE_MAX_REAP", min: RECLAIM_MAX_REAP_MIN, max: RECLAIM_MAX_REAP_MAX },
    pressure_release_margin_pct: { env: "LIVELY_SESSION_PRESSURE_RELEASE_MARGIN_PCT", min: RECLAIM_RELEASE_MARGIN_MIN, max: RECLAIM_RELEASE_MARGIN_MAX },
    // #4694 — env 시드는 매니지드 게이트웨이 전체를 한 번에 **끄는** 자리(기본 켬 — 0|false|off|no 면 끔), 관리탭·org_runtime_update 는 워크스페이스별.
    restore_same_id: { kind: "bool", env: "LIVELY_SESSION_RESTORE_SAME_ID" },
    // #4695 T5 — 신규 노브라 loose 금지(0='끔'이 의미 있는 선택). env 시드는 게이트웨이 전체 기본값의 자리, 관리탭은 워크스페이스별.
    stop_done_minutes: { env: "LIVELY_SESSION_STOP_DONE_MIN", min: RECLAIM_TTL_MIN_MIN, max: RECLAIM_TTL_MIN_MAX },
    stop_asking_minutes: { env: "LIVELY_SESSION_STOP_ASKING_MIN", min: RECLAIM_TTL_MIN_MIN, max: RECLAIM_TTL_MIN_MAX },
    stop_stale_minutes: { env: "LIVELY_SESSION_STOP_STALE_MIN", min: RECLAIM_TTL_MIN_MIN, max: RECLAIM_TTL_MIN_MAX },
    // #5043 — 원격 PC 규칙. 같은 규약(신규 노브라 loose 금지). env 는 게이트웨이 전체 기본값, 관리탭은 워크스페이스별, 컴퓨터별 값은 org_node.stop_rule.
    node_stop_enabled: { kind: "bool", env: "LIVELY_NODE_STOP_ENABLED" },
    node_stop_done_minutes: { env: "LIVELY_NODE_STOP_DONE_MIN", min: RECLAIM_TTL_MIN_MIN, max: RECLAIM_TTL_MIN_MAX },
    node_stop_asking_minutes: { env: "LIVELY_NODE_STOP_ASKING_MIN", min: RECLAIM_TTL_MIN_MIN, max: RECLAIM_TTL_MIN_MAX },
    node_stop_unknown_minutes: { env: "LIVELY_NODE_STOP_UNKNOWN_MIN", min: RECLAIM_TTL_MIN_MIN, max: RECLAIM_TTL_MIN_MAX },
    node_stop_stale_minutes: { env: "LIVELY_NODE_STOP_STALE_MIN", min: RECLAIM_TTL_MIN_MIN, max: RECLAIM_TTL_MIN_MAX },
  },
});

/** 잡값 방어 — 관리탭 입력이든 env 든 범위를 벗어나면 시드/기본값으로. */
export function normalizeSessionReclaimPolicy(raw: unknown): SessionReclaimPolicy {
  return policy.normalize(raw);
}

/** DB 원본(JSONB) → 유효 정책. DB 우선, 비면 env 시드, 그 다음 기본값. */
export function resolveSessionReclaimPolicy(dbRaw: unknown): SessionReclaimPolicy {
  return policy.resolve(dbRaw);
}

/** 유효 정책의 출처(관리 UI 안내) — 관리탭 저장값인지, .env 시드인지, 코드 기본값인지. */
export function sessionReclaimPolicySource(dbRaw: unknown): "db" | "env" | "default" {
  return policy.source(dbRaw);
}

// ── 캐시 ──
// reaper 는 주기(수 분)로만 조회하나, storage/session-memory 와 동형으로 짧은 캐시 + DB 실패 시 폴백(회수 판정이
//  정책 조회로 막히지 않게 — 못 읽으면 마지막 값→기본값(0=끔)으로, 절대 throw 하지 않는다).
// ★ **테넌트별** 캐시다 — 전역 한 칸이면 중앙 게이트웨이에서 먼저 읽은 테넌트의 값이 TTL 동안
//  다른 테넌트에도 적용된다(실측 2026-08-27: 갓 만든 테넌트의 기본값 0/0 이 정상 테넌트 1536 을 덮어
//  세션 컨테이너 격리가 조용히 꺼졌다). 근거·전말은 org/tenant-ttl-cache.ts 머리말이 정본이다.
const cache = tenantTtlCache<SessionReclaimPolicy>(30_000, () => normalizeSessionReclaimPolicy(null));

export async function effectiveSessionReclaimPolicy(
  load: () => Promise<SessionReclaimPolicy>,
  ttlMs = 30_000,
  now: () => number = Date.now,
): Promise<SessionReclaimPolicy> {
  // ttlMs·now 는 종전 시그니처 그대로 **캐시에 넘긴다** — 새 캐시를 만들면 그게 곧 캐시를 없앤 것이다.
  return cache.get(load, ttlMs, now);
}

/** 관리탭에서 정책을 저장한 직후 호출 — 다음 회수 tick 이 즉시 새 값을 보게. */
export function invalidateSessionReclaimPolicyCache(): void {
  cache.invalidate();
}
