// connect-autostart-wire.ts — «연결을 허용하면 기본 범위로 수집을 켠다» 의 실제 의존과 등록(#5999). 판정 · 흐름은 connect-autostart.ts.
//  이 모듈을 불러오면(capabilities/index.ts) 자격 계층의 고리(onAppConnected)에 걸린다. 켜기는 각 앱의 `_set` 기능을 그 사람의
//  주체로 부른다 — 사람이 상세 화면의 토글을 누를 때와 같은 처리다(수집기 꼴 · 단위 관리 · 기본 증류기 준비가 한 곳에서 정해진다).
import type { LivelyUser } from "../context.js";
import type { Capability } from "./types.js";
import { logger } from "../log.js";
import { isScope } from "../auth/scopes.js";
import { effectiveScopes, grantsField } from "../auth/permissions.js";
import { getMember } from "../org/store/members.js";
import { axisOn } from "../v6/visibility-axes.js";
import { onAppConnected } from "../org/credentials/oauth-broker.js";
import { canManageWorkspace } from "./principal.js";
import { githubCollectCapabilities, linearCollectCapabilities, outlookCollectCapabilities } from "./member-collect-apps.js";
import { slackCollectState, slackConnectCapabilities } from "./slack-connect.js";
import { googleCollectState, googleConnectCapabilities } from "./google-connect.js";
import {
  autostartCollect, googlePlan, memberAppPlan, slackPlan, type AutostartApp, type AutostartDeps,
} from "./connect-autostart.js";

/** 감사 · 수집기 기록에 남는 출처 — «연결하면서 저절로 켜졌다» 를 토글(web · mcp)과 구분한다. */
export const AUTOSTART_SOURCE = "connect-autostart";

function cap(list: readonly Capability[], name: string): Capability {
  const c = list.find((x) => x.name === name);
  if (!c) throw new Error(`기능 ${name} 이 없습니다(연결 뒤 기본 수집 켜기 배선)`);
  return c;
}
const call = (c: Capability, input: Record<string, unknown>, user: LivelyUser): Promise<unknown> => c.handler(input, user, { source: AUTOSTART_SOURCE });

/** 구성원 토큰 앱(리니어 · 깃허브 · 아웃룩) — 상태 기능으로 내 수집기 유무를 보고 `_set` 으로 켠다. */
function memberApp(list: readonly Capability[], system: string, mail: boolean): AutostartApp {
  const get = cap(list, `org_${system}_collect`);
  const set = cap(list, `org_${system}_collect_set`);
  return {
    plan: async (user, o) => memberAppPlan((await call(get, {}, user)) as { collector_id: number | null }, { mail, mailOk: o.mailOk }),
    enable: (user, input) => call(set, input, user),
  };
}

export function realAutostartDeps(): AutostartDeps {
  return {
    principal: async (memberId) => {
      const m = await getMember(memberId);
      if (!m) return null;
      return { userId: m.id, email: m.email ?? "", scopes: effectiveScopes(m).filter(isScope), ...grantsField(m), projects: ["*"], tokenSource: "session" };
    },
    canCollect: (user) => canManageWorkspace(user),
    visibilityOn: () => axisOn("source"),
    apps: {
      linear: memberApp(linearCollectCapabilities, "linear", false),
      github: memberApp(githubCollectCapabilities, "github", false),
      outlook: memberApp(outlookCollectCapabilities, "outlook", true),
      slack: {
        plan: async (user) => slackPlan(await slackCollectState(user.userId)),
        enable: (user, input) => call(cap(slackConnectCapabilities, "org_slack_collect_set"), input, user),
      },
      google: {
        plan: async (user, o) => googlePlan(await googleCollectState(user.userId), o),
        enable: (user, input) => call(cap(googleConnectCapabilities, "org_google_collect_set"), input, user),
      },
    },
  };
}

// 등록 — 연결이 저장된 직후 한 번. 결과는 로그 한 줄로 남긴다(켰다 · 그대로 뒀다 · 권한 없음 …).
onAppConnected(async (app, memberId) => {
  const r = await autostartCollect(app, memberId, realAutostartDeps());
  logger.info({ app: r.app, member: r.member, outcome: r.outcome }, "연결 뒤 기본 수집 켜기");
});
