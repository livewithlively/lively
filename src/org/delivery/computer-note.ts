import { namesTool } from "../../mcp/tool-names.js";

// AI가 처음부터 알고 있어야 하는, 지금 도는 자리의 메모리를 늘리는 법(#6705). 도구는 이름만 먼저 보인다. 적어 주지 않으면 메모리가 모자라
//  종료된 명령을 두고 «더 큰 환경이 필요하다»고 답하고 만다(2026-12-24 운영의 새 중앙 세션에서 실측).
//  세션에는 MCP 다리가 서버 안내문으로 싣는다(kit/cli/lively-mcp-gateway.mjs COMPUTER_NOTE — 같은 글로 시작한다). 시작 훅의 글은 길면 앞부분만 보여 닿지 않는다(#4503).
//  에이전트 실행에는 지시문이(v6/record/run-instructions), 그 밖의 작업에는 게이트웨이의 서버 안내문이(boot/mcp-transport) 싣는다.
export const MEMORY_NOTE = "명령이 메모리가 모자라 종료됐거나(종료 코드 137) 큰 빌드·시험·데이터 처리를 시작하려면, 더 큰 환경이 필요하다고 답하기 전에 "
  + "라이블리 MCP의 `session_resources`로 지금 도는 이 자리의 메모리와 CPU를 조회해 늘린다. 다시 띄우지 않고 바로 적용된다. 일이 끝나면 돌려준다.";

/** 작업에 싣는 서버 안내문. 셸이 없거나 그 도구를 쓸 수 없는 작업에는 싣지 않는다. */
export const jobNote = (o: { shell: boolean; off: boolean; ceiling: readonly string[] | null }): string | undefined =>
  o.shell && !o.off && (o.ceiling == null || namesTool(o.ceiling, "session_resources")) ? MEMORY_NOTE : undefined;
