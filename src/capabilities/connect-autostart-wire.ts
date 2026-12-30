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
import { ensureHttpToolPresetGroup } from "../org/delivery/http-tool-preset-apply.js";
import { onAppConnected } from "../org/credentials/oauth-broker.js";
import { prepareTools } from "./connect-tools.js";
import { canManageWorkspace } from "./principal.js";
import { fileAppCollectCapabilities, githubCollectCapabilities, linearCollectCapabilities, outlookCollectCapabilities } from "./member-collect-apps.js";
import { slackCollectState, slackConnectCapabilities } from "./slack-connect.js";
import { googleCollectState, googleConnectCapabilities } from "./google-connect.js";
import {
  AUTOSTART_TIMEOUT_MS, autostartCollect, eligibleMember, googlePlan, memberAppPlan, slackPlan, withinTime, type AutostartApp, type AutostartDeps,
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
    plan: async (user, o) => memberAppPlan((await call(get, {}, user)) as { collector_id: number | null } | null, { mail, mailOk: o.mailOk }),
    enable: (user, input) => call(set, { ...input, only_if_new: true }, user),
  };
}

export function realAutostartDeps(): AutostartDeps {
  return {
    principal: async (memberId) => {
      const m = await getMember(memberId);
      //  웹 로그인이 받아 주는 사람과 같은 조건 — 활성인 사람 구성원만(auth/sessions.ts userFromSession).
      if (!m || !eligibleMember(m)) return null;
      return { userId: m.id, email: m.email ?? "", scopes: effectiveScopes(m).filter(isScope), ...grantsField(m), projects: ["*"], tokenSource: "session" };
    },
    canCollect: (user) => canManageWorkspace(user),
    visibilityOn: () => axisOn("source"),
    apps: {
      linear: memberApp(linearCollectCapabilities, "linear", false),
      github: memberApp(githubCollectCapabilities, "github", false),
      outlook: memberApp(outlookCollectCapabilities, "outlook", true),
      //  (#6921) 개인 파일도 메일과 같다 — 공개범위가 적용되는 워크스페이스에서만 저절로 켠다.
      onedrive: memberApp(fileAppCollectCapabilities.onedrive, "onedrive", true),
      dropbox: memberApp(fileAppCollectCapabilities.dropbox, "dropbox", true),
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
//  콜백 응답(사람이 보는 «연결됐어요» 화면 · 매니지드 중계)은 AUTOSTART_TIMEOUT_MS 까지만 기다린다 — 넘으면 켜기는 뒤에서 끝까지 가고
//  결과 로그도 그때 남는다(요청의 워크스페이스 맥락은 비동기 흐름을 따라 이어진다).
onAppConnected(async (app, memberId, chooseRepos) => {
  // 도구 준비는 수집 권한이나 기존 수집기의 켜짐 상태와 무관하다. 꺼 둔 도구는 그대로 둔다.
  const tools = prepareTools(app,
    (key) => ensureHttpToolPresetGroup(key, { actor: memberId, source: AUTOSTART_SOURCE }),
    (key, e) => logger.warn({ err: (e as Error)?.message, app, group: key }, "연결 뒤 도구 준비 실패"),
  );
  const collection = chooseRepos ? undefined : autostartCollect(app, memberId, realAutostartDeps())
    .then((r) => { logger.info({ app: r.app, member: r.member, outcome: r.outcome }, "연결 뒤 기본 수집 켜기"); })
    .catch((e) => { logger.warn({ err: (e as Error)?.message, app, member: memberId }, "연결 뒤 기본 수집 켜기 실패 — 연결은 저장됐습니다(화면의 토글로 켤 수 있습니다)"); });
  const work = Promise.all([collection, tools]);
  const r = await withinTime(work, AUTOSTART_TIMEOUT_MS);
  if (!r.done) logger.warn({ app, member: memberId, ms: AUTOSTART_TIMEOUT_MS }, "연결 뒤 기본 수집 켜기가 오래 걸려 응답을 먼저 보낸다(켜기는 계속된다)");
});
