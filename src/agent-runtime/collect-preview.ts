// 수집 대상은 접속한 구성원의 설정으로만 계산한다. 실제 연결을 열거나 확인 대기를 저장하지 않는다.
import type { LivelyUser } from "../context.js";
import type { Simulation } from "../capabilities/run-settings.js";
import { HttpError } from "../http-error.js";
import { memberGate } from "../org/bridge/core.js";
import { COLLECT_APPS, collectsApp, collectPrompt } from "../org/collect/collect-plan.js";
import { scheduleOff } from "../org/collect/collect-schedule.js";
import { planWithProvider } from "../org/collect/run-provider.js";
import { previewDirectRun } from "../terminal/direct-collect-run.js";
import { listMemberAiConnectors } from "../org/store/member-ai-connectors.js";
import { previewCollectPlan } from "../terminal/collect-run.js";
import { collectJob, newCollectRunId } from "../terminal/collect-run-script.js";
import { collectOpening } from "./collect-opening.js";
import type { Guide } from "./guidance.js";
import { unavailable } from "./launch-preview.js";
import { effectiveSettings } from "./settings.js";
import { evaluateSettings } from "./settings-evaluation.js";
import { settingsRevision } from "./settings-report.js";

type Input = NonNullable<Simulation["collect"]>;

export async function previewCollect(user: LivelyUser, guide: Guide, input: Input) {
  const { mode, app, provider = "claude", scheduled = false, due_only } = input;
  if (await memberGate(user.userId)) return unavailable("활성 구성원의 계정으로만 수집을 실행할 수 있습니다.");
  if (mode !== "collect" && (scheduled || due_only)) return unavailable("예약과 수집 시각은 담당 단위를 수집할 때만 지정할 수 있습니다.");
  if (scheduled && (app || due_only !== undefined)) return unavailable("정기 수집은 모든 앱을 대상으로 하며 읽을 시각을 따로 지정할 수 없습니다.");
  if (scheduled && scheduleOff()) return unavailable("이 웍스의 정기 수집이 꺼져 있습니다.");
  if (mode === "listing" && !app) return unavailable("목록을 확인할 앱을 선택해 주세요.");
  if (provider === "chatgpt" && mode === "probe") return unavailable("챗지피티에서는 목록 확인이나 수집을 선택해 주세요.");
  if (app && !collectsApp(provider, app)) return unavailable("이 계정으로 수집할 수 있는 앱을 선택해 주세요.");

  let planned: Awaited<ReturnType<typeof previewCollectPlan>>;
  try {
    planned = await previewCollectPlan(user, {
      mode, app, provider, trigger: scheduled ? "schedule" : null, dueOnly: due_only,
      apps: mode === "probe" && app ? [COLLECT_APPS[provider][app]] : undefined,
    });
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    if (error.status === 409) return unavailable("가져오기에서 이 앱과 수집 경로가 켜져 있는지 확인해 주세요.");
    if (error.status === 403 || error.status === 404) return unavailable("이 웍스에서 선택한 계정이나 수집 방식을 쓸 수 없습니다.");
    return unavailable("수집 설정을 확인할 수 없습니다. 잠시 뒤 다시 확인해 주세요.");
  }

  if (!planned.ok) {
    if (planned.blocked === "no-units") return unavailable("지금 조건에 맞는 담당 수집 단위가 없습니다.");
    const busy = unavailable("진행 중인 수집이 끝난 뒤 다시 확인해 주세요.");
    return { ...busy, decision: { ...busy.decision, duplicate: true } };
  }
  const [observed] = await listMemberAiConnectors({ memberId: user.userId, provider });
  const connected = new Set(observed?.connectors.filter(c => c.status === "connected").map(c => c.app));
  if (!observed?.scan?.ok || observed.member_id !== user.userId || !connected.size || planned.apps?.some(a => !connected.has(a))) {
    return unavailable("선택한 앱이 본인 계정에 연결됐는지 확인할 수 없습니다. 가져오기에서 연결을 확인해 주세요.");
  }
  const limitations = ["마지막으로 확인한 연결 상태를 사용합니다. 로그인과 읽기 권한은 실제 수집할 때 확인합니다."];
  if (scheduled) limitations.push("실제 수집 시각은 예약 대기열과 일일 실행 한도에 따라 달라집니다.");
  const common = {
    source: "collect", identity: "member", tools: [], duplicate: false, limitations,
    recipient: mode === "probe" ? "내 연결 점검 결과" : mode === "listing" ? "내 수집 대상 목록" : "컴퍼니 브레인의 원문과 수집 기록",
  };

  if (planned.direct) {
    if (!planned.plan) return unavailable("직접 수집할 대상을 확인할 수 없습니다.");
    const issue = await previewDirectRun(user, planWithProvider(planned.plan, provider));
    if (issue) return unavailable(issue);
    limitations.push("구성원의 실행 홈에 접근할 수 있는지는 실제 수집할 때 확인합니다.");
    const settings = effectiveSettings({
      product: { identity: "member", readOnly: true },
      workspace: { tools: [], shell: [], apps: [...(planned.apps ?? [])] },
      trigger: { purpose: "collect", trigger: scheduled ? "schedule" : "manual", source: "collect:" + mode },
    });
    limitations.push("연결한 앱의 읽기 도구를 직접 사용합니다. 대화나 모델 실행을 시작하지 않습니다.");
    return { text: "", parts: [], excluded: [], decision: {
      ...common, ok: true, session_required: false, settings: evaluateSettings(settings),
      revision: settingsRevision(settings), cost: "모델을 호출하지 않습니다.",
    }};
  }

  // 실행 번호와 홈 경로는 파일을 쓰는 실행기에만 필요하다. 모델·횟수·시간은 실경로의 기본값을 따른다.
  const raw = collectJob({
    runId: newCollectRunId(new Date(), "sample"), home: "", prompt: planned.prompt,
    apps: planned.apps, maxTurns: planned.maxTurns,
  });
  const { job, report, opening, settings } = collectOpening(raw, mode, guide, scheduled);
  // 동적 인자에는 비공개 채널·메일함·페이지와 확인 읽기 주소가 들어간다. 고정 지시만 공유한다.
  const text = mode === "collect" ? [opening.text, collectPrompt([]).prompt].filter(Boolean).join("\n\n") : job.prompt;
  if (mode === "collect") limitations.push("수집 대상별 주소와 읽기 범위는 안내문에서 생략했습니다.");
  return { parts: opening.parts, excluded: opening.excluded, text, decision: {
    ...common, ok: true, session_required: true, cost: "본인의 클로드 구독 사용량",
    settings: evaluateSettings(settings, { account: "subscription", prompt: text }),
    revision: report.settingsRevision, guide_revision: guide.revision,
  }};
}
