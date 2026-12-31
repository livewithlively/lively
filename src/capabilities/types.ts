// Capability 레지스트리 타입 (Stage① — DESIGN 단일 능력 계층).
// 하나의 op = 도메인 로직(handler) + 노출 선언(expose). 사람(web REST)/하네스(MCP)/CLI 가
// 같은 handler 를 공유해 co-exposed 표면에서 페이로드가 항상 동일함을 구조적으로 보장한다.
// 입력 검증은 어댑터 경계에서: MCP = zod(input shape), REST = mount.parse(기존 qstr/qint/qiso/qtype
// 검증을 그대로 수행 — 에러 메시지/상태코드 byte-compat 유지). handler 는 파싱된 입력을 신뢰한다.
import type express from "express";
import type { ZodRawShape } from "zod";
import type { LivelyUser } from "../context.js";
import type { Scope } from "./scopes.js";
import type { BatchSave } from "./knowledge/batch-save.js";

// 어댑터가 주입하는 호출 맥락 — audit.source('mcp'|'web') 구분 + 감사 보강(B23). handler 가 쓰기 fn 에 전달.
export interface CapabilityCtx {
  source?: string;
  actor?: string;           // 안정 식별자(userId 우선) — 감사 actor(사람 축, author_person)
  agent?: string;           // 작업자(AI) — 게이트웨이가 접속 신원(User-Agent)으로 식별한 하네스(프로젝트 #182). MCP 경로만 채움
  session?: string;         // 작업이 이뤄진 터미널 세션(tmux box) — 접속 헤더 x-lively-session 으로 식별(#852). 형식만 검증됨(권한은 소비처가)
  nested?: boolean;         // #6123 — 그 세션 안에서 띄운 안쪽 실행(x-lively-nested: 1). 세션 도구가 바깥 세션에 적용하지 않는다(nested-caller.ts). MCP 경로만 채움
  /** 같은 쓰기를 다시 보내는 경우에만 호출자가 지정한다. API와 MCP가 같은 번호를 사용한다. */
  requestKey?: unknown;
  tokenHashPrefix?: string; // DB 토큰 해시 prefix(회수 대상 즉시 특정 — 비밀 아님)
  ip?: string;              // 요청 IP
  readOnly?: boolean;       // 읽기전용 세션(#1007+) — 이 요청이 read-only 모드인가(x-lively-mode=readonly 파생). 쓰기 capability 의 강제는 어댑터가 한다. 쓰기 아닌 capability 의 쓰기 갈래는 핸들러가 이 값으로 막는다(file_url PUT #4673). me 가 반환.
  incognito?: boolean;      // 인코그니토 세션(#1007+) — 이 요청이 incognito 모드인가(x-lively-mode=incognito 파생). incognito = lively 툴 0개+전체 차단(읽기·쓰기 모두). 관측용.
  client?: string;          // 요청을 보낸 화면 — REST 어댑터만 채운다(x-lively-client 헤더, 웹 화면 api() 는 'web-ui'). 자기주장이라 권한 판정에 쓰지 않는다 — 서술 형식의 사람 판정(writing-style.ts isHumanWriter)처럼 «거부 대신 안내» 를 가르는 데만.
  // 맥락 가시성(#1291) — 이 요청의 **열람 신원**. 문자열=그 멤버로 필터, null=특권(admin·내부 경로, 필터 없음).
  //  actor 와 값은 같지만 의미가 다르다: actor 는 '누가 썼나'(감사), viewer 는 '누가 보나'(접근통제).
  //  admin 은 어댑터에서 null 로 정규화된다 — 그래서 핸들러는 admin 분기를 따로 쓰지 않는다.
  //  두 어댑터(capabilities/index.ts, web.ts)와 앱 화면 다리(app-tool-call.ts runAppTool)가 이 한 필드를 채우므로 MCP·REST·앱 화면이 같은 규칙을 탄다.
  viewer?: string | null;
  // 본인이 확인 단추를 누른 바로 그 호출인가(#6666 — LivelyUser.confirmed 그대로). «사람만» 하는 일(지식 · 자료 지우기 · 되살리기)이 source='mcp' 를 막을 때 이것은 통과시킨다:
  //  무엇을 하는지 본 사람이 그 일 하나를 정했다. 에이전트가 스스로 부른 호출에는 없다.
  confirmed?: boolean;
  /** 계정 서버(라이블리의 운영)가 직접 부른 호출인가(#6830 — tenant-context.calledByOperator). REST 어댑터만 채운다. AI 와 고객의 호출에는 없다. */
  operator?: boolean;
  /** 앱이 게이트웨이 안에서 배치의 글을 저장할 때(#6128). 바깥에서 온 요청에는 채우지 않는다. */
  batch?: BatchSave;
}

// REST 마운트 1개 — paths 배열로 기존 alias(propose/confirm 이중 경로 등)를 표현.
// parse 가 req(query/params/body)를 handler 입력으로 변환하며, 검증 실패 시 HttpError throw.
export interface RestMount {
  method: "GET" | "POST" | "PUT";
  paths: string[];
  parse(req: express.Request): Record<string, unknown>;
}

/** MCP 결과 한 조각 — 글 또는 그림(#4993 브라우저 스크린샷). REST 는 이 모양을 쓰지 않고 handler 의 JSON 그대로다. */
export type McpContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export interface Capability {
  name: string;
  /** 바꾸기 전 이름들 — 목록에는 나오지 않지만, 그 이름으로 부르거나 적어 둔 설정도 이 도구의 것으로 듣는다(mcp/tool-names.ts). */
  formerly?: readonly string[];
  title: string;
  description: string;
  // 요청 principal 에게 요구하는 스코프. null = bearer 인증만(예: me).
  // admin = 전달/관리 표면(org-content 편집·발행·구성원/토큰), runtime = 멤버 머신에서 실행되는 것(훅·툴) 정의.
  // 허용 scope 의 단일 진실원천은 ./scopes.ts — web.ts mw() 가 여기서 fail-closed 게이트를 파생한다.
  scope: Scope | null;
  // 읽기전용 모드(#1007) 판정용 — 이 op 가 컨텍스트 스토어를 **변형(write)**하는가.
  //  보통은 생략한다: capMutates(index.ts)가 REST 마운트 method(POST=쓰기·GET=읽기)에서 자동 파생한다(코드베이스 관례).
  //  ⚠ 명시가 필요한 예외만 지정: (a) POST 인데 읽기(예: recall_route=라우팅 계산) → false,
  //   (b) REST 마운트가 없는 MCP 전용 읽기(파생 신호 부재 → fail-closed=쓰기로 오판) → false.
  //   신호가 전무하면 capMutates 는 **쓰기로 간주(fail-closed)** 한다 — 새 쓰기 툴이 실수로 읽기전용에서 새지 않게.
  mutates?: boolean;
  // MCP inputSchema(zod raw shape) — REST 는 이걸 안 쓰고 mount.parse 가 검증.
  //  ⚠ 규약(#1403): **expose.mcp 와 무관하게 mount.parse 가 싣는 필드를 그대로 선언한다.** input 은 MCP 표면이자
  //   핸들러 입력의 계약 선언이고(R53 이후 `z.infer<z.ZodObject<typeof xInput>>` 로 타입을 파생하는 게 표준),
  //   mcp:false 라고 비워 두면 나중에 mcp:true 로 여는 순간 전 필드가 조용히 strip 된다. 정말로 **입력을 안 받는**
  //   op 만 `{}` 가 정답이다. mcp-input-schema.test 의 R4 가 이 정합을 mcp 여부와 무관하게 검사한다.
  //  ⚠ 평평한 raw shape 만 쓸 수 있다 — z.discriminatedUnion 등 non-object 스키마를 넘기면 SDK(1.29)의
  //   normalizeObjectSchema 가 정규화하지 못해 **tools/list 에 빈 스키마**가 실리고 호출 때만 union 으로 검증한다
  //   (= "광고는 되는데 안 되는 툴" 재생산). action 별 조건부 필수 같은 건 필드 `.describe()` 로 표현하라.
  input: ZodRawShape;
  // 정의에 없는 입력 이름을 MCP 에서 거절한다. 기본(생략)은 종전 그대로다 — SDK 가 input 으로 만든 스키마는 모르는 이름을 조용히 버린다(zod 기본).
  //  옛 이름 · 오타가 버려진 채 «성공» 으로 끝나면 안 되는 도구만 켠다(#5827 에이전트 기록 — 입력 이름이 바뀐 뒤 옛 이름을 준 호출이 아무 일도 하지 않고 성공했다).
  //  켜면 도구 목록의 입력 스키마에 additionalProperties:false 가 실리고, 모르는 이름은 SDK 가 그 이름을 짚어 거절한다. REST 는 mount.parse 가 같은 판정을 맡는다.
  strictInput?: boolean;
  // 이 기능이 지금 이 워크스페이스에 있는가(#5827) — 있으면 그냥 돌아오고 없으면 던진다(404). REST 어댑터가 입력을 읽기 **전에** 부른다:
  //  워크스페이스 스위치로 꺼진 기능의 주소는 입력이 무엇이든 «없는 주소» 로 답한다(입력 꼴 오류 400 이 먼저 나가 «주소는 있다» 고 답하지 않게).
  //  ⚠ 경계는 여전히 핸들러다 — MCP 와 앱이 부르는 길은 이 문을 지나지 않는다. 이 문을 단 기능은 핸들러에서도 같은 판정을 한다(capabilities/record.ts).
  gate?: () => Promise<void>;
  expose: {
    mcp: boolean;
    rest: RestMount[] | false;
  };
  // MCP tool 의 _meta — 코드 기본값. registerMcpCapabilities 가 운영자 override(org_tool.always_load)와 하네스를 반영해
  //  최종 _meta 를 계산(resolveToolMeta)한 뒤 tools/list 에 싣는다(SDK registerTool config._meta → ListTools).
  //  예: { "anthropic/alwaysLoad": true } = Claude Code 가 이 툴을 deferred 안 시키고 상시 로드(v2.1.121+). 관리탭에서 per-tool 토글(#187).
  //  ⚠ anthropic/ 네임스페이스라 Claude 전용 — Codex 는 서버측 _meta deferral 미지원(전부 upfront 주입)이라 무효과.
  meta?: Record<string, unknown>;
  // MCP 결과를 글 한 덩어리(JSON) 대신 조각으로 낼 때(#4993 — 스크린샷은 그림으로 줘야 모델이 본다).
  //  handler 결과를 받아 조각 배열을 돌려주면 MCP 어댑터가 그대로 싣고, null 이면 종전대로 JSON 글이다.
  //  REST 는 이 훅을 타지 않는다 — 같은 handler 결과를 JSON 으로(그림은 base64 필드로) 그대로 낸다(표면 동일성 유지).
  mcpContent?: (out: unknown) => McpContent[] | null;
  // canonical JSON 반환. 도메인 에러는 plain Error throw —
  // REST 는 wrap() 의 한국어 부분문자열 매핑('없음'→404 등), MCP 는 SDK isError 로 변환된다.
  // 입력은 어댑터 경계에서 검증되므로 레지스트리 차원에선 넓게 받는다(각 op 파일에서 좁혀 캐스팅).
  // eslint 없음 — any 는 어댑터 경계 1곳으로 한정한다.
  //  ⚠ 그 '1곳'은 **이 선언뿐**이다(#1313 R53). 구현부는 any 를 쓰지 말고 좁혀 받는다 —
  //   input zod shape 을 명명 상수로 빼고 `type XInput = z.infer<z.ZodObject<typeof xInput>>` 로 파생,
  //   user 는 LivelyUser, ctx 는 `ctx?: CapabilityCtx`. (shape 추출은 등가 변환이라 표면 input 해시가 안 바뀐다.)
  // deno-lint-ignore no-explicit-any
  handler(input: any, user: LivelyUser, ctx?: CapabilityCtx): Promise<unknown>;
}
