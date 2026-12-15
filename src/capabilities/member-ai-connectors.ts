// 구성원 AI 계정 커넥터 표면(#4213 T6 #4427) — «누가 자기 Claude 에 무엇을 연결했나» 보기 · 내 것 새로 확인 · 워크스페이스 정책.
//
//  · 보기는 구성원(context) — 리브의 연결 제안(«팀이 쓰는 앱 중 ○○님 Claude 에 빠진 것»)과 [가져오기] 현황판(T13)이
//    앱 × 구성원으로 읽는다. 담는 것은 앱 이름 · 상태 · 시각뿐이다(주소·계정 이메일은 재는 자리에서 버린다).
//  · 새로 확인은 **본인 것만**(memory — 같은 자리를 띄우는 collect_claude_run 과 같은 권한)이다 — 그 사람 홈에서 그 사람 Claude CLI 를 돌린다. 남의 것을 재는 길은 열지 않는다
//    (그 사람 계정을 들여다보는 일이라, 그 사람의 수집 실행(T11)이 자기 시작 때 재는 것으로 충분하다).
//  · 정책은 관리자 — 끄면 세션 안내문·claude 세션의 claude.ai 커넥터·codex 세션의 ChatGPT 앱(#6302)·구성원 AI 계정 수집이 함께 막힌다
//    (org/store/member-ai-connectors.ts · 판정 terminal/claude-ai-connectors-policy.ts).
//  · 제공자(#5999) — 보기 · 새로 확인은 provider 를 받는다. 생략하면 claude 이고 그 응답은 이 인자가 생기기 전과 같다(잠긴 연결 스킬
//    liv-connect-claude 와 화면이 인자 없이 부른다). chatgpt 는 출시 스위치가 켜진 워크스페이스에서만 답한다 — 꺼져 있으면 재지도
//    보여 주지도 않는다(skipped:'switch-off').
import { z } from "zod";
import type { Capability } from "./types.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "../http/rest-util.js";
import {
  chatgptCollectEnabled, listMemberAiConnectors, memberAiConnectorsPolicy, setMemberAiConnectorsAllowed, type AiConnectorProvider,
} from "../org/store/member-ai-connectors.js";
import { probeMemberAiConnectors } from "../terminal/member-ai-connector-probe.js";

const PROVIDERS = ["claude", "chatgpt"] as const satisfies readonly AiConnectorProvider[];

/**
 * 입력의 provider → 제공자. 비었으면 claude(종전 호출). 모르는 값은 400 — 조용히 claude 로 접으면 «chatgpt» 를 잘못 적은 호출이
 *  Claude 를 재고 Claude 기록을 ChatGPT 것처럼 돌려준다. MCP 는 스키마(z.enum)가, REST 는 마운트의 enum 검사가 먼저 거르지만
 *  핸들러를 바로 부르는 자리도 같은 판정을 받게 여기서 한 번 더 본다.
 */
export function aiConnectorProviderOf(v: unknown): AiConnectorProvider {
  if (v === undefined || v === null || v === "") return "claude";
  if ((PROVIDERS as readonly unknown[]).includes(v)) return v as AiConnectorProvider;
  throw new HttpError(400, `provider 은(는) ${PROVIDERS.join("|")} 중 하나여야 합니다`);
}

const listInput = {
  member_id: z.string().max(128).optional().describe("이 구성원만(member_id). 생략하면 기록이 있는 구성원 전부"),
  app: z.string().max(64).optional().describe("이 앱만 — «claude.ai » 뒤 이름(예 Slack · Notion · Gmail · Google Drive). 대소문자 무시"),
  include_removed: z.boolean().optional().describe("끊은 앱(status=removed)도 함께. 기본 false"),
  provider: z.enum(PROVIDERS).optional().describe("어느 계정의 커넥터인가 — claude(기본 · 생략) · chatgpt(구성원의 ChatGPT 계정에 연결된 앱 — 워크스페이스에서 켜졌을 때만)"),
};
type ListInput = z.infer<z.ZodObject<typeof listInput>>;

const memberAiConnectorsList: Capability = {
  name: "member_ai_connectors",
  title: "구성원 Claude 커넥터 보기",
  description:
    "구성원마다 자기 Claude 계정에 연결해 둔 앱(claude.ai 커넥터 — Slack·Notion·Gmail 등)과 상태를 준다(#4213 T6). " +
    "connectors[].status = connected · needs-auth(그 앱 다시 로그인 필요) · failed · pending · unknown · removed(끊음). " +
    "scan = 마지막 확인 — null 이면 아직 확인한 적 없음, ok=false 면 확인은 했지만 목록을 못 얻음" +
    "(error: not-logged-in · not-claude-ai-login · no-cli · timeout · no-capacity …), origin = probe(새로 확인) · collect(수집 실행 시작 때). " +
    "policy.state = allowed · blocked · unknown(정책을 못 읽음 — 집행 자리는 막음으로 본다). blocked 면 이 워크스페이스는 구성원 Claude 커넥터를 쓰지 않는다" +
    "(세션에 claude.ai 커넥터가 안 실리고 그 경로 수집도 안 돈다). " +
    "새로 재려면 본인이 member_ai_connectors_refresh. 비활성 구성원은 빠진다. context 권한(구성원 기본). " +
    "provider 를 생략하면 claude 다. provider:'chatgpt' 는 구성원의 ChatGPT 계정에 연결된 앱(Codex 로 잰 것 — 앱 이름은 Slack · Notion · Gmail 처럼 앞머리 없이)이고 " +
    "chatgpt 는 워크스페이스에서 켜졌을 때만 답한다 — 꺼져 있으면 members 가 비고 skipped:'switch-off' 가 온다. " +
    "REST 등가: GET /api/ui/member-ai-connectors?member_id=&app=&include_removed=1&provider=.",
  scope: "context",
  input: listInput,
  mutates: false,
  expose: {
    mcp: true,
    rest: [{ method: "GET", paths: ["/api/ui/member-ai-connectors"], parse: (req) => {
      const q = (req.query ?? {}) as Record<string, unknown>;
      const s = (v: unknown, n: number): string | undefined => (v == null || v === "" ? undefined : String(v).slice(0, n));
      //  provider 는 보냈을 때만 싣는다(생략한 요청의 입력이 종전과 같게). 모르는 값은 여기서 400.
      const provider = q.provider == null || q.provider === "" ? undefined : aiConnectorProviderOf(q.provider);
      return {
        member_id: s(q.member_id, 128), app: s(q.app, 64),
        include_removed: q.include_removed === "1" || q.include_removed === "true" ? true : undefined,
        ...(provider ? { provider } : {}),
      };
    } }],
  },
  handler: async (input: ListInput) => {
    const provider = aiConnectorProviderOf(input.provider);
    //  ChatGPT 길이 열리지 않은 워크스페이스는 chatgpt 기록을 보여 주지 않는다 — 켰다가 다시 끈 워크스페이스에 남은 줄도 «꺼진 동안은 없는 것» 이다.
    //   기록 표는 읽지 않는다(정책만 읽는다).
    if (provider === "chatgpt" && !(await chatgptCollectEnabled())) {
      const state = await memberAiConnectorsPolicy();
      return { policy: { allowed: state === "allowed", state }, members: [], skipped: "switch-off" as const };
    }
    const [state, members] = await Promise.all([
      memberAiConnectorsPolicy(),
      listMemberAiConnectors({ memberId: input.member_id, app: input.app, provider, includeRemoved: input.include_removed === true }),
    ]);
    //  state 는 세 갈래(allowed · blocked · unknown=못 읽음). allowed 는 «확인된 허용» 일 때만 true 다(fail-closed).
    return { policy: { allowed: state === "allowed", state }, members };
  },
};

const refreshInput = {
  provider: z.enum(PROVIDERS).optional().describe("어느 계정을 잴까 — claude(기본 · 생략) · chatgpt(내 ChatGPT 계정에 연결된 앱 — 워크스페이스에서 켜졌을 때만)"),
};
type RefreshInput = z.infer<z.ZodObject<typeof refreshInput>>;

const memberAiConnectorsRefresh: Capability = {
  name: "member_ai_connectors_refresh",
  title: "내 Claude 커넥터 새로 확인",
  description:
    "내 Claude 계정에 연결된 앱을 지금 다시 잰다 — 내 홈에서 공식 CLI(`claude auth status` 다음 `claude mcp list`)를 돌린다" +
    "(매니지드는 내 하네스 자리 컨테이너를 잠깐 띄운다 — 수 초~수십 초). claude.ai 에서 앱을 막 연결했거나 끊었으면 이걸로 반영한다" +
    "(이미 떠 있는 세션에는 새 커넥터가 안 실린다 — 새 세션부터). 본인 것만. " +
    "정책이 꺼져 있으면 재지 않고(skipped:'policy-off' · 못 읽으면 'policy-unknown'), 15초 안에 다시 부르면 방금 값을 준다(skipped:'recent'). " +
    "실패는 오류가 아니라 record.scan.ok=false 와 사유로 돌아온다 — 원래 있던 앱이 한 번에 전부 사라져 보이면 error:'unconfirmed-empty' " +
    "(로그인 풀림과 모양이 같아 한 번 더 확인해야 반영한다). memory 권한(구성원 기본 — 수집 실행과 같은 자리). " +
    "provider 를 생략하면 claude 다. provider:'chatgpt' 는 내 ChatGPT 계정에 연결된 앱을 내 홈의 Codex 에 물어 잰다(모델을 부르지 않는다 · 10초쯤). " +
    "chatgpt 는 워크스페이스에서 켜졌을 때만 잰다 — 꺼져 있으면 skipped:'switch-off', 내 전용 홈이 없는 자리(그 Codex 로그인이 누구 것인지 모른다)면 skipped:'shared-home' 이고 둘 다 아무것도 띄우지 않는다. " +
    "chatgpt 의 사유에는 not-chatgpt-login · api-key-login · login-expired · external-policy(그 ChatGPT 워크스페이스가 Codex 앱을 꺼 둠)가 더 있다. 15초 규칙은 제공자마다 따로 센다. " +
    "REST 등가: POST /api/ui/me/ai-connectors/refresh {provider?}.",
  scope: "memory",
  input: refreshInput,
  mutates: true,
  expose: {
    mcp: true,
    rest: [{ method: "POST", paths: ["/api/ui/me/ai-connectors/refresh"], parse: (req) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      //  보냈을 때만 싣는다 — 화면은 빈 본문으로 부른다(그 입력이 종전의 `{}` 와 같게). 모르는 값은 여기서 400.
      return b.provider == null || b.provider === "" ? {} : { provider: aiConnectorProviderOf(b.provider) };
    } }],
  },
  handler: async (input: RefreshInput, user: LivelyUser) => {
    const r = await probeMemberAiConnectors(user, { provider: aiConnectorProviderOf(input.provider) });
    return { ok: true, probed: r.probed, skipped: r.skipped, record: r.record };
  },
};

const policyInput = {
  allowed: z.boolean().describe("true = 쓴다(기본) · false = 막는다"),
};
type PolicyInput = z.infer<z.ZodObject<typeof policyInput>>;

const memberAiConnectorsPolicySet: Capability = {
  name: "member_ai_connectors_policy_set",
  title: "구성원 Claude 커넥터 정책 바꾸기",
  description:
    "이 워크스페이스가 구성원 Claude 커넥터(구성원이 자기 Claude 계정에 연결한 앱)를 쓰나. " +
    "allowed:true(기본) — 세션 안내문이 «같은 서비스면 조직 연결(ext__) 먼저, 라이블리에 없으면 본인 Claude 커넥터 1순위» 다. " +
    "allowed:false — 안내문이 «ext__ 만» 으로 바뀌고, 라이블리가 띄우는 claude 세션에 claude.ai 커넥터를 · codex 세션에 ChatGPT 에 연결한 앱(codex_apps)을 싣지 않으며, 구성원 AI 계정 수집이 돌지 않는다" +
    "(구성원 자기 PC 의 CLI 에는 안내문만 닿는다). 바꾼 값은 **새 세션부터** 적용된다. 관리자. " +
    "REST 등가: POST /api/ui/member-ai-connectors/policy {allowed}.",
  scope: "admin",
  input: policyInput,
  expose: {
    mcp: true,
    rest: [{ method: "POST", paths: ["/api/ui/member-ai-connectors/policy"], parse: (req) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      if (typeof b.allowed !== "boolean") throw new HttpError(400, "allowed 는 true 또는 false 여야 합니다");
      return { allowed: b.allowed };
    } }],
  },
  handler: async (input: PolicyInput, user: LivelyUser, ctx) => {
    const changed = await setMemberAiConnectorsAllowed(input.allowed === true, {
      actor: user?.userId || user?.email || "unknown", source: ctx?.source ?? "web",
    });
    const state = await memberAiConnectorsPolicy();
    return { ok: true, changed, policy: { allowed: state === "allowed", state } };
  },
};

const sessionLoginInput = {
  allowed: z.boolean().describe("true = Claude 세션 로그인으로 자료 정리까지 돌린다(기본) · false = 자료 정리 승인이 있어야 돈다(종전)"),
};
type SessionLoginInput = z.infer<z.ZodObject<typeof sessionLoginInput>>;

const contextJobSessionLoginSet: Capability = {
  name: "org_context_job_session_login_set",
  title: "자료 정리를 Claude 세션 로그인으로 돌리기(관리자)",
  description:
    "사람 없이 도는 작업(증류·분류·관리)을 실행 계정의 Claude **세션 로그인**으로 돌려도 되나. " +
    "allowed:true(기본) — 자료 정리 승인(사람 없이 도는 작업 연결)이 없어도 그 사람이 Claude 에 로그인해 두었으면 그 로그인에서 몇 시간짜리 접근 토큰만 빌려 돈다" +
    "(갱신 토큰은 옮기지 않는다 · 승인이 있으면 늘 그것이 먼저다). 구성원은 AI 로그인을 한 번만 하면 된다. " +
    "allowed:false — 종전대로 자료 정리 승인이 있어야 돈다. 바꾼 값은 다음 실행부터 적용된다. 관리자. " +
    "REST 등가: POST /api/ui/org/context-job/session-login {allowed}.",
  scope: "admin",
  input: sessionLoginInput,
  mutates: true,
  expose: {
    mcp: true,
    rest: [{ method: "POST", paths: ["/api/ui/org/context-job/session-login"], parse: (req) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      if (typeof b.allowed !== "boolean") throw new HttpError(400, "allowed 는 true 또는 false 여야 합니다");
      return { allowed: b.allowed };
    } }],
  },
  handler: async (input: SessionLoginInput, user: LivelyUser, ctx) => {
    const { setSessionLoginLeaseAllowed } = await import("../node/sandbox-credentials.js");
    const changed = await setSessionLoginLeaseAllowed(input.allowed === true, {
      actor: user?.userId || user?.email || "unknown", source: ctx?.source ?? "web",
    });
    return { ok: true, changed, allowed: input.allowed === true };
  },
};

export const memberAiConnectorCapabilities: Capability[] = [memberAiConnectorsList, memberAiConnectorsRefresh, memberAiConnectorsPolicySet, contextJobSessionLoginSet];
