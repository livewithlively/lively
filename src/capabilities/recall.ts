// recall_route — 컨텍스트 라우팅 엔드포인트(#637). 훅 전용(주입은 훅이 포맷) → REST 전용(mcp:false).
//  작업맥락(프롬프트 텍스트 + 최근 Read 파일경로)으로 (a) 도메인 HUB · (b) 파일→leaf 지식 포인터를 반환.
//  로직 전부는 v6/recall-router.ts(게임코드) — 훅은 transcript 파싱 + 이 엔드포인트 호출 + 포맷만(dumb).
//  scope=memory(knowledge-recall 훅이 쓰는 /knowledge/recall 과 동일 — 멤버 토큰이 이미 보유).
//  knowledge_recall(#5204) — 그 훅의 입구. 기준선 · 건수 · 질의는 서버가 정한다(v6/knowledge-chunk-search.ts).
//  knowledge_recall_result · org_recall_v2(_set) (#6183) — 자동 소환 v2 의 나중 전달과 워크스페이스 설정. 뜻은 v6/recall-v2*.ts 머리말.
import { z } from "zod";
import type { Capability, CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "./rest-util.js";
import { routeRecall } from "../v6/recall-router.js";
import { type RecallDiag, recallKnowledge } from "../v6/knowledge-chunk-search.js";
import { logKnowledgeSearch } from "../v6/knowledge-search-log-store.js";
import { isSessionCall } from "./knowledge/shared.js";
import {
  DELIVER_HOOK_ID, STOP_HOOK_ID, RECALL_V2_DEFAULT, RECALL_V2_MODES, RECALL_V2_READERS, type RecallV2Mode, type RecallV2Reader, deliverHookOn, recallV2Config, setRecallV2Config, validImmediateGap, validRate,
} from "../v6/recall-v2-config.js";
import { DELIVER_WAIT_MAX_MS, recallV2Deliver, startRecallV2, startRecallV2On } from "../v6/recall-v2.js";
import { markDelivered, recallV2GateStats, recallV2QualityStats, recallV2Stats, saveArm, saveV1Names } from "../v6/recall-v2-store.js";
import { IMMEDIATE_GAP_MAX } from "../v6/recall-v2-logic.js";
import { liveReaderDeps } from "../v6/recall-v2-reader.js";
import { liveDecisionBudget } from "../v6/recall-v2-budget.js";

const asStrArr = (v: unknown, cap: number): string[] | undefined =>
  Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, cap) as string[] : undefined;

const recallRoute: Capability = {
  name: "recall_route",
  mutates: false, // 읽기전용(#1007): POST 지만 순수 읽기(라우팅 계산) — 매 세션 recall 훅이 REST로 호출해 맥락 주입하므로 읽기전용서도 반드시 열려야 함.
  title: "컨텍스트 라우팅(recall)",
  description:
    "작업맥락(text=프롬프트, paths=최근 Read 파일 절대경로)으로 관련 도메인 HUB·leaf 지식을 라우팅해 " +
    "**포인터**(name+title, 본문 아님)로 반환한다. (a) text→도메인 term-index 리터럴 매칭→그 도메인 HUB, " +
    "(b) paths→code_unit 최장-조상-prefix 매칭→그 도메인 leaf. exclude(세션 dedup)·budget(hubs/leaves 캡). 훅 전용.",
  scope: "memory",
  input: {
    text: z.string().max(8000).optional(),
    paths: z.array(z.string().max(1024)).max(50).optional(),
    exclude: z.array(z.string().max(64)).max(500).optional(),
    budget: z.object({
      hubs: z.number().int().min(0).max(5).optional(),
      leaves: z.number().int().min(0).max(10).optional(),
    }).optional(),
    semantic: z.boolean().optional(),
  },
  expose: {
    mcp: false,
    rest: [{
      method: "POST",
      paths: ["/api/ui/recall/route"],
      parse: (req) => {
        const b = (req.body ?? {}) as Record<string, unknown>;
        const budget = (b.budget && typeof b.budget === "object") ? b.budget as Record<string, unknown> : undefined;
        return {
          text: typeof b.text === "string" ? b.text.slice(0, 8000) : undefined,
          paths: asStrArr(b.paths, 50),
          exclude: asStrArr(b.exclude, 500),
          budget: budget ? {
            hubs: typeof budget.hubs === "number" ? budget.hubs : undefined,
            leaves: typeof budget.leaves === "number" ? budget.leaves : undefined,
          } : undefined,
          semantic: b.semantic === true || b.semantic === "true",
        };
      },
    }],
  },
  // 공개범위(#1291) — 훅이 멤버 토큰으로 부르므로 게이트웨이가 신원을 안다. 그 신원으로 소환 결과를 거른다
  //  (여기가 안 막히면 잠긴 지식의 소환키가 남의 세션 첫머리에 그대로 깔린다).
  handler: async (input, user, ctx) => {
    if (!user?.userId) throw new HttpError(403, "지식을 읽을 구성원을 확인할 수 없습니다.");
    return routeRecall(input, ctx?.viewer ?? user.userId);
  },
};

// 자동 소환(#5204) — 사람 프롬프트에 넣을 지식을 고른다. 훅 전용(주입 형식은 훅이 만든다) → REST 전용. 프롬프트가 쿼리 문자열에 다 안 들어가서 POST 다.
import { memoryHits } from "./knowledge/memory.js";

const knowledgeRecall: Capability = {
  name: "knowledge_recall",
  mutates: false, // 읽기전용: POST 지만 순수 읽기 — recall_route 와 같다.
  title: "지식 자동 소환",
  description:
    "사람 프롬프트(text)와 앞 턴 사람 말(prev)로 그 프롬프트에 넣을 지식을 고른다. 기준선 · 건수 · 질의는 서버가 정한다. 조각으로 찾으면 맞은 절의 줄(line) · 경로(section) · 글(snippet)이 실린다. 훅 전용.",
  scope: "memory",
  input: {
    text: z.string().min(1).max(8000),
    prev: z.string().max(2000).optional(),
    //  #6183 v2 — 직전 대화의 끝부분(읽는 모델이 본다 · 기록에 남지 않는다)과 «첫 도구 호출 때 받을 수 있다» 는 표시.
    ctx: z.string().max(4000).optional(),
    defer: z.boolean().optional(),
  },
  expose: {
    mcp: false,
    rest: [{
      method: "POST",
      paths: ["/api/ui/knowledge/recall"],
      parse: (req) => {
        const b = (req.body ?? {}) as Record<string, unknown>;
        return {
          text: typeof b.text === "string" ? b.text.slice(0, 8000) : "", prev: typeof b.prev === "string" ? b.prev.slice(0, 2000) : undefined,
          ctx: typeof b.ctx === "string" ? b.ctx.slice(-4000) : undefined, defer: b.defer === true ? true : undefined,
        };
      },
    }],
  },
  handler: async (input, user, ctx) => {
    const t0 = Date.now();
    const { text, prev, ctx: convo, defer } = input as { text: string; prev?: string; ctx?: string; defer?: boolean };
    // 응답 직전에만 더한다. 과거 요청과 읽는 모델의 후보 목록·기록에 개인 기억을 남기지 않는다.
    const includeMemories = async (rows: unknown[]) => {
      const memories = await memoryHits(user, ctx, { q: text, recall: true, limit: 2 }).catch(() => []);
      return memories.length ? [...memories, ...rows] : rows;
    };
    //  v2(#6183) — 워크스페이스 설정을 본다. 사람 구성원의 요청만(앱 토큰은 그 앱 사용자의 것이라 넣지 않는다).
    if (!user?.userId) throw new HttpError(403, "지식을 읽을 구성원을 확인할 수 없습니다.");
    const member = user.appId ? null : user.userId;
    const session = user.sessionCredential?.sessionId ?? ctx?.session ?? null;
    const cfg = member ? await recallV2Config() : RECALL_V2_DEFAULT;
    //  AI 크레딧(#6493) — 우리 키를 써도 되나를 첫 단계와 나란히 미리 물어 둔다(읽는 모델을 고를 때 기억에서 바로 읽힌다). 기다리지 않는다.
    //   우리 키를 쓰지 않는 읽는 방식(본인 구독 · 없음)은 묻지 않는다 — 표본 비교 · 판정은 뒤에서 돌아 기다리게 하지 않는다.
    if (member && cfg.mode !== "off" && cfg.reader !== "subscription" && cfg.reader !== "none") {
      void import("./delivery/ai-credit.js").then((m) => m.liveAiCredit.check()).catch(() => { /* 고를 때 다시 묻는다 */ });
    }
    //  공개범위의 신원 — 디스패처가 viewer 를 안 실었으면 요청한 사람으로 좁힌다(null 은 특권 = 거르지 않음이라 열린 쪽으로 실패하면 안 된다).
    const v2Base = { text, prev: prev ?? null, ctx: convo ?? "", member: member ?? "", session, viewer: ctx?.viewer ?? user.userId, cfg };
    //  on — 뒤에서 고르고 첫 도구 호출 때 넘긴다. 그 사람에게 전달 훅이 돌 때만이다(훅이 꺼져 있으면 아무도 결과를 안 가져가 소환이 통째로 사라진다).
    //   줄을 못 열면(표가 아직 없는 DB 등) 지금 소환으로 간다.
    if (member && cfg.mode === "on" && defer && await deliverHookOn(member).catch(() => false)) {
      try {
        //  두 단계(2026-12-14) — 첫 단계 상위 2건은 지금 넣고, 읽는 모델이 고른 나머지는 첫 도구 결과 뒤나 턴 끝에 넣는다.
        //   reader=decision 이 제때 고르면 고른 것을 지금 다 넣는다(pending:false — 훅이 안내 없이 넣고 나중 전달을 걸지 않는다).
        const { id, immediate, pending, fallback } = await startRecallV2On({ ...v2Base, mode: "on" });
        //  첫 단계를 못 세운 워크스페이스(조각 색인이 덜 참 · 임베딩 꺼짐) — 이 요청은 지금 소환을 넣는다. 넣은 이름을 그 줄에 남긴다(견주기 · 넣은 것).
        if (fallback === "v1") {
          const diag: RecallDiag = {};
          const entries = await recallKnowledge({ text, prev }, v2Base.viewer, diag);
          const names = entries.map((e) => e.name);
          if (isSessionCall(user, ctx)) void logKnowledgeSearch({ tool: "recall", member, session, route: diag.route, versions:entries.map(e=>e.version), names, n: entries.length, ms: Date.now() - t0 });
          void saveV1Names(id, names).then(() => markDelivered(id, member, names, "prompt"))
            .then(() => saveArm(id, "v1", { role: "baseline", status: "ok", picked: names, ms: Date.now() - t0 })).catch(() => { /* 기록만 빠진다 */ });
          const { route: _r, ...why } = diag;
          return { entries: await includeMemories(entries), ...why, v2: "on" };
        }
        if (isSessionCall(user, ctx)) void logKnowledgeSearch({ tool: "recall", member, session, route: "v2", versions:immediate.map(e=>e.version), names: immediate.map((e) => e.name), n: immediate.length, ms: Date.now() - t0 });
        //  견주기(2026-12-14 상민 «2번») — 같은 요청에 지금 소환이 넣었을 것을 뒤에서 계산해 회수 기록에만 남긴다(넣지 않는다 · 찾기 기록에도 안 남긴다).
        //   응답을 기다리게 하지 않는다. 같은 요청 쌍으로 v1 · v2 를 판정 모델로 견주는 재료다.
        const tv1 = Date.now();
        void recallKnowledge({ text, prev }, v2Base.viewer, {})
          .then(async (v1) => {
            const ms = Date.now() - tv1, names = v1.map((e) => e.name);
            await saveV1Names(id, names);
            await saveArm(id, "v1", { role: "baseline", status: "ok", picked: names, ms });   // 세 방식 나란히 기록(#6183) — 지금 소환의 시간까지
          })
          .catch(() => { /* 견주기 재료만 빠진다 */ });
        //  v2 — 훅이 다음 요청에서 직전 대화 끝부분을 만들지 정하는 표시(꺼진 워크스페이스에서는 대화 기록을 읽지 않는다).
        return { entries: await includeMemories(immediate), recall_id: id, pending, v2: "on" };
      } catch (e) { console.warn(`[recall-v2] 줄을 열지 못해 지금 소환으로: ${(e as Error)?.message}`); }
    }
    const diag: RecallDiag = {};
    const entries = await recallKnowledge({ text, prev }, v2Base.viewer, diag);
    //  프롬프트 원문은 남기지 않는다(knowledge-search-log-store 머리말) — 몇 건이 무엇이 나왔는지만 있으면 잴 수 있다.
    if (isSessionCall(user, ctx)) void logKnowledgeSearch({ tool: "recall", member: user.userId, session, route: diag.route, versions:entries.map(e=>e.version), names: entries.map((e) => e.name), n: entries.length, ms: Date.now() - t0 });
    //  shadow(또는 나중 전달을 못 받는 경우의 on) — 지금 소환을 넣고 v2 는 뒤에서 기록만. 응답을 기다리게 하지 않는다.
    const shadow = !!member && cfg.mode !== "off";
    if (shadow) {
      const v1ms = Date.now() - t0, names = entries.map((e) => e.name);
      void startRecallV2({ ...v2Base, mode: "shadow", v1Names: names })
        .then((id) => saveArm(id, "v1", { role: "baseline", status: "ok", picked: names, ms: v1ms }))
        .catch(() => { /* 기록만 빠진다 */ });
    }
    const { route: _route, ...why } = diag;
    return { entries: await includeMemories(entries), ...why, ...(shadow ? { v2: "shadow" } : {}) };
  },
};

// 자동 소환 v2 나중 전달(#6183) — on 일 때 훅이 첫 도구 호출에서 가져간다. 그 요청을 한 구성원만 · 한 번만(두 번째부터는 빈 목록).
//  POST 인 까닭: 넘긴 시각을 적는다(읽기전용 세션에서도 돌아야 하므로 mutates:false — knowledge_recall 과 같다).
const knowledgeRecallResult: Capability = {
  name: "knowledge_recall_result",
  mutates: false,
  title: "지식 자동 소환 — 나중 전달",
  description: "자동 소환 v2 가 뒤에서 고른 지식을 가져간다(status: pending · done · failed · gone). 그 요청을 한 구성원만 읽고, 한 번 넘기면 다시 주지 않는다. 훅 전용.",
  scope: "memory",
  input: {
    id: z.number().int().positive(),
    via: z.enum(["tool", "stop"]).optional(),            // 넣는 자리 — 첫 도구 결과 뒤 · 턴 끝(기록용)
    wait_ms: z.number().int().min(0).max(DELIVER_WAIT_MAX_MS).optional(),   // 아직 고르는 중이면 기다려 볼 시간(턴 끝 훅)
  },
  expose: {
    mcp: false,
    rest: [{
      method: "POST",
      paths: ["/api/ui/knowledge/recall/result"],
      parse: (req) => {
        const b = (req.body ?? {}) as Record<string, unknown>;
        return {
          id: Number(b.id), via: b.via === "tool" || b.via === "stop" ? b.via : undefined,
          wait_ms: Number.isFinite(Number(b.wait_ms)) ? Math.max(0, Math.min(DELIVER_WAIT_MAX_MS, Math.round(Number(b.wait_ms)))) : undefined,
        };
      },
    }],
  },
  handler: async (input, user, ctx) => {
    const id = Number((input as { id: number }).id);
    if (!user?.userId || user.appId || !Number.isSafeInteger(id) || id < 1) return { status: "gone", entries: [] };
    const { via, wait_ms } = input as { via?: "tool" | "stop"; wait_ms?: number };
    return recallV2Deliver(id, user.userId, ctx?.viewer ?? user.userId, { via, waitMs: wait_ms, session: user.sessionCredential?.sessionId ?? ctx?.session ?? null });   // viewer 가 없으면 요청한 사람으로 좁힌다(null 은 특권)
  },
};

const actorOf = (u: LivelyUser): string => u?.userId || u?.email || "unknown";

// 자동 소환 v2 상태 · 설정(#6183) — 관리자. 뜻은 v6/recall-v2-config.ts 머리말.
const orgRecallV2: Capability = {
  name: "org_recall_v2",
  mutates: false,
  title: "자동 소환 v2 — 상태",
  description: "자동 소환 v2 설정(mode: off · shadow · on / reader: auto · api_key · subscription · none · decision — 매니지드 기본 on · decision, 셀프호스트 기본 off), "
    + "읽는 모델을 지금 부를 수 있는지(API 키 · 게이트웨이의 claude 실행 파일 · 결정모델 OpenRouter 키 — *_source: workspace 는 이 워크스페이스가 등록, platform 은 매니지드 «우리 키»), "
    + "최근 며칠(days, 기본 7)의 회수 기록 요약(요청 수 · 읽는 모델 실패 · 지연 · 고른 수 · 지금 소환과 겹친 수), "
    + "gate — 요청 즉시 넣기의 통과율 · 줄당 건수 · 읽는 모델 동의율(즉시 넣은 것 중 읽는 모델도 65 이상 준 몫)과 "
    + "문턱(immediate_gap)별 곡선(줄당 즉시 건수 · 동의율 = 정밀도 대용 · 재현율 = 앞 2건 중 읽는 모델이 고른 것을 즉시 넣는 몫), "
    + "budget — 결정모델 OpenRouter 예산(잔액 · 키 월 한도 · 하루 쓰는 양 · 며칠 남았나 · level: ok · low · empty · unknown · none — 10분 기억).",
  scope: "admin",
  input: { days: z.number().int().min(1).max(90).optional() },
  expose: {
    mcp: true,
    rest: [{ method: "GET", paths: ["/api/ui/org/recall-v2"], parse: (req) => ({ days: req.query?.days != null ? Number(req.query.days) : undefined }) }],
  },
  handler: async (input) => {
    const days = Number((input as { days?: number }).days ?? 7);
    const [config, stats, gate, quality, deps, budget] = await Promise.all([
      //  예산은 1초만 기다린다 — 못 읽으면 직전 판정(없으면 «확인 중»)을 싣고 읽기는 뒤에서 마저 한다(상태 화면이 OpenRouter 를 기다리지 않게).
      recallV2Config(), recallV2Stats(days), recallV2GateStats(days), recallV2QualityStats(days), liveReaderDeps(), liveDecisionBudget({ maxWaitMs: 1000 }).catch(() => null),
    ]);
    //  peek — 상태 화면은 «우리 키» 하루 상한을 세지 않는다. 어디 것인지(workspace · platform «우리 키»)를 함께 보인다.
    const srcOf = (v: unknown): "workspace" | "platform" | null =>
      !v ? null : typeof v === "string" ? "workspace" : (v as { source?: string }).source === "platform" ? "platform" : "workspace";
    const apiKeySource = srcOf(await deps.apiKey({ peek: true }).catch(() => null));
    const decisionKeySource = srcOf(await deps.decisionKey?.({ peek: true }).catch(() => null));
    const apiKey = !!apiKeySource, decisionKey = !!decisionKeySource;
    const { getOrgHook } = await import("../org/store/hooks.js");
    const hook = await getOrgHook(DELIVER_HOOK_ID).catch(() => null);
    const stopHook = await getOrgHook(STOP_HOOK_ID).catch(() => null);
    const deliverHook = hook?.enabled === true;
    //  on 인데 전달 훅이 꺼져 있으면 v2 는 지금 소환으로 돌아간다(입구가 그렇게 고른다) — 관리자가 알아보게 말한다.
    const warnings = [
      config.mode === "on" && !deliverHook ? "mode=on 인데 전달 훅(knowledge-recall-deliver)이 꺼져 있어 v2 대신 지금 소환이 들어갑니다 — org_recall_v2_set {mode:\"on\"} 을 다시 부르면 켭니다" : null,
      //  결정모델을 골랐는데 키가 없으면 auto 차례(API 키 → 본인 구독)로 읽는다 — 느린 두 단계 전달이 된다.
      config.reader === "decision" && !decisionKey ? "reader=decision 인데 결정모델 키(관리탭 ▸ 자격 «OpenRouter API 키» · openrouter_api_key)가 없어 API 키 · 본인 구독으로 읽습니다" : null,
    ].filter((x): x is string => !!x);
    const warning = warnings.length ? warnings.join(" / ") : undefined;
    //  gate — 즉시 넣기의 실제 모양(on) · 문턱 곡선(읽는 모델 점수 기준 동의율 = 정밀도 대용 · 재현율). 문턱(immediate_gap)을 고를 때 본다.
    return {
      config,
      reader: { api_key: apiKey, api_key_source: apiKeySource, claude_bin: deps.claudeBin() ? true : false, decision: decisionKey, decision_key_source: decisionKeySource },
      deliver_hook: deliverHook, stop_hook: stopHook?.enabled === true, ...(warning ? { warning } : {}), stats, gate, quality, budget,
    };
  },
};

// 결정모델 예산(#6183, 2026-12-15) — 관리 평면(CP)이 15분마다 운영 워크스페이스의 이것을 읽어 모니터링 채널에 알린다(lvly-cloud recallbudget.ts).
//  판정 · 문턱은 v6/recall-v2-budget.ts 한 곳. MCP 에는 싣지 않는다(사람은 org_recall_v2 의 budget 으로 본다).
const orgRecallV2Budget: Capability = {
  name: "org_recall_v2_budget",
  mutates: false,
  title: "자동 소환 v2 — 결정모델 예산",
  description: "결정모델 OpenRouter 예산 — 계정 잔액 · 키 월 한도와 남은 한도 · 하루 쓰는 양 · 며칠 남았나 · 판정(level: ok · low · empty · unknown · none · reasons). "
    + "10분 기억한다(fresh 면 다시 읽는다). «우리 키» 를 빌려 쓰는 워크스페이스는 none. 관리자만.",
  scope: "admin",
  input: { fresh: z.boolean().optional() },
  expose: {
    mcp: false,
    rest: [{ method: "GET", paths: ["/api/ui/org/recall-v2/budget"], parse: (req) => ({ fresh: req.query?.fresh === "1" || req.query?.fresh === "true" }) }],
  },
  handler: async (input) => liveDecisionBudget({ fresh: (input as { fresh?: boolean })?.fresh === true }),
};

const orgRecallV2Set: Capability = {
  name: "org_recall_v2_set",
  mutates: true,
  title: "자동 소환 v2 — 설정",
  description: "자동 소환 v2 를 바꾼다(정하지 않은 칸은 배포 기본값 — 매니지드 on · decision, 셀프호스트 off · auto). mode: off(지금 소환 그대로) · shadow(지금 소환을 넣고 v2 는 뒤에서 기록만) · on(v2 가 고른 것을 첫 도구 호출 때 넣는다). "
    + "reader: auto(워크스페이스 API 키 → 없으면 요청한 구성원 본인의 Claude 구독) · api_key · subscription · none(읽는 모델 없이 첫 단계 상위 2건) · "
    + "decision(결정모델 Microsoft Decision-1.1 + OpenAI luna 를 워크스페이스 OpenRouter 키로 — 0.7초 안팎이라 on 이면 요청 시점에 고른 것을 바로 넣는다 · 키가 없으면 auto 차례). "
    + "immediate_gap: on 의 요청 즉시 넣기 문턱 — 후보 벡터 점수 중앙값보다 이만큼 튀어야 즉시 넣는다(0~0.2, 기본 0.025 · 낮추면 더 많이 · 높이면 더 깐깐하게, org_recall_v2 의 gate.curve 로 고른다). "
    + "compare_rate · judge_rate: 세 방식 나란히 기록 — 요청 가운데 이 몫은 아직 안 돈 다른 읽는 방식(Haiku · 결정모델)도 돌려 기록만 하고(넣지 않는다), 이 몫은 판정 모델(Sonnet)이 후보를 채점한다(0~1 · 매니지드 기본 0.1 · 0.02 · 결과는 knowledge_recall_quality). 준 칸만 바뀐다. 관리자만.",
  scope: "admin",
  input: {
    mode: z.enum(RECALL_V2_MODES).optional(), reader: z.enum(RECALL_V2_READERS).optional(), immediate_gap: z.number().min(0).max(IMMEDIATE_GAP_MAX).optional(),
    compare_rate: z.number().min(0).max(1).optional(), judge_rate: z.number().min(0).max(1).optional(),
  },
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/org/recall-v2"], parse: (req) => req.body ?? {} }] },
  handler: async (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => {
    if (user?.appId) throw new HttpError(403, "앱의 자격으로는 자동 소환 설정을 바꿀 수 없습니다 — 관리자가 바꿉니다");
    const mode = input?.mode, reader = input?.reader, gap = input?.immediate_gap, cmp = input?.compare_rate, jdg = input?.judge_rate;
    if (mode !== undefined && !(RECALL_V2_MODES as readonly unknown[]).includes(mode)) throw new HttpError(400, `mode 는 ${RECALL_V2_MODES.join(" · ")} 중 하나입니다`);
    if (reader !== undefined && !(RECALL_V2_READERS as readonly unknown[]).includes(reader)) throw new HttpError(400, `reader 는 ${RECALL_V2_READERS.join(" · ")} 중 하나입니다`);
    if (gap !== undefined && !validImmediateGap(gap)) throw new HttpError(400, `immediate_gap 은 0 이상 ${IMMEDIATE_GAP_MAX} 이하의 숫자입니다`);
    for (const [k, v] of [["compare_rate", cmp], ["judge_rate", jdg]] as const) if (v !== undefined && !validRate(v)) throw new HttpError(400, `${k} 는 0 이상 1 이하의 숫자입니다`);
    if (mode === undefined && reader === undefined && gap === undefined && cmp === undefined && jdg === undefined) throw new HttpError(400, "mode · reader · immediate_gap · compare_rate · judge_rate 중 하나는 줘야 합니다");
    return setRecallV2Config({ mode: mode as RecallV2Mode | undefined, reader: reader as RecallV2Reader | undefined, immediate_gap: gap as number | undefined, compare_rate: cmp as number | undefined, judge_rate: jdg as number | undefined }, actorOf(user), ctx?.source ?? "web",
      { tokenHashPrefix: ctx?.tokenHashPrefix ?? null, ip: ctx?.ip ?? null });
  },
};

// 자동 소환 품질(#6183, 2026-12-14 상민 «세 방식 나란히 기록하고 품질 관리하는 애는 에이전트로») — 방식별 시간 · 비용 · 품질.
//  이름이 knowledge_ 로 시작하는 까닭: 에이전트 손발 허용 목록(v6/record/agent-run AGENT_TOOL_FAMILIES)이 이름 묶음으로 고른다 — 품질 관리 에이전트가 쓴다.
//  관리자 도구가 아니다: 품질 관리 에이전트(관리자 도구를 받지 못한다)와 구성원이 읽는다. 숫자만 돌려준다 — 지식 이름 · 요청 글은 없다.
const recallQuality: Capability = {
  name: "knowledge_recall_quality",
  mutates: false,
  title: "지식 자동 소환 — 방식별 품질 · 시간 · 비용",
  description: "자동 소환의 세 방식(v1 = 지금 소환 · haiku = 읽는 모델 · decision = 결정모델)을 최근 며칠(days, 기본 7) 회수 기록으로 견준다. "
    + "방식마다 rows · ok_rate · picked_avg · ms_p50/ms_p95 · cost_usd(합) · cost_per_row, 판정 모델(Sonnet)이 채점한 표본의 precision · recall · irrelevant_rate(무관률) · miss_rate(놓침률)(점수 65 이상 = 쓸모), "
    + "방식 쌍의 평균 자카드(agreement), 판정 비용(judge_cost_usd). role: primary = 그 요청이 넣는 데 쓴 방식, compare = 표본으로 더 돌려 기록만 한 방식. "
    + "설정(mode · reader · compare_rate · judge_rate)을 함께 준다. 숫자만 — 지식 이름 · 요청 글은 돌려주지 않는다.",
  scope: "memory",
  input: { days: z.number().int().min(1).max(90).optional() },
  expose: {
    mcp: true,
    rest: [{ method: "GET", paths: ["/api/ui/recall/quality"], parse: (req) => ({ days: req.query?.days != null ? Number(req.query.days) : undefined }) }],
  },
  handler: async (input) => {
    const days = Number((input as { days?: number }).days ?? 7);
    const [config, quality] = await Promise.all([recallV2Config(), recallV2QualityStats(days)]);
    return { config: { mode: config.mode, reader: config.reader, compare_rate: config.compare_rate, judge_rate: config.judge_rate }, ...quality };
  },
};

export const recallCapabilities: Capability[] = [recallRoute, knowledgeRecall, knowledgeRecallResult, orgRecallV2, orgRecallV2Budget, orgRecallV2Set, recallQuality];
