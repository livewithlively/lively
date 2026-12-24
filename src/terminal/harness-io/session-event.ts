// 세션 상태 통로(SSE `/events`)로 화면에 보내는 사건의 어휘 — 하네스 무관. 흘리는 자리는 runtime-bus.ts 다.
export type SessionEvent =
  //  대화 파일이 자랐다 (#3699) — **내용이 아니라 사실만** 나른다. 대화의 정본은 파일이고, 화면은 이걸
  //   받으면 그 자리에서 한 번 읽는다(되묻기 → 통보). 두 곳에서 그리면 같은 말이 두 번 뜬다.
  | { t: "transcript.grew"; size: number; uuid?: string }
  //  그 통보가 **지금 실제로 오고 있나**(#3699). 화면은 이 값이 참일 때만 폴을 안전망 주기로 늦춘다 —
  //   못 미는 배포(노드 세션·못 읽는 하네스·중계 실패)에서 늦추면 대화가 그냥 느려진다.
  | { t: "transcript.watch"; live: boolean; reason?: string }
  //  아웃박스가 넣은 사람의 말이 **제출됐다**(#4794) — 입력칸을 볼 수 있으면(claude) 그 칸이 빈 것을 본 때, 못 보면 다 치고 Enter 를 누른 때.
  //   대화 기록의 에코보다 몇 초 이르다 — Claude Code 는 제출 훅을 다 돈 뒤에야 그 말을 기록에 적는다. 화면은 이걸 «보냈다» 로 읽어
  //   터미널로 넘긴다(web/session-chat.ts termWarm). head = 그 말의 머리(typedHead). ⚠ 배달 확정(delivered)은 여전히 에코다.
  | { t: "outbox.typed"; id: number; head: string };
