// 앱 정기 작업 설정(앱 v2 #121) — org_app_job_set. 앱 매니페스트가 깐 정기 작업의 켜고 끔 · 지금 한 번과, 누가 하는지를 정한다.
//  앱 서버가 하는 작업(app_server_job)은 실행 신원(run_as)을, 에이전트가 하는 작업(agent_headless)은 맡을 에이전트(agent)를 정한다(#6933).
//  무엇을 언제 하는지는 앱이 정하므로 받지 않는다.
//  왜 따로인가: cron_set · cron_delete · cron_run_now 는 잡 id 꼴(ID_RE)이 콜론을 받지 않아 앱 잡(app:<앱>:<key>)을 다루지 못하고, scope 가 memory 라
//   일반 구성원도 부른다 — «이 잡을 누구 이름으로 돌릴지» 는 관리자만 정해야 한다(남의 이름으로 작업을 거는 일). 그래서 admin 도구 하나를 둔다.
//  둘 다 잡의 params 에 두고, 앱 재설치(apps/deploy.ts)가 그 값 · 켜고 끔을 지킨다.
import { z } from "zod";
import type { Capability } from "./types.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "./rest-util.js";
import { assertMayAsk, assertMayRun } from "./cron.js";
import { getCronJobState, updateCronJob } from "../org/cron-store.js";
import { runCronById } from "../scheduler/index.js";
import { runAsOf } from "../scheduler/actions/app-server-job.js";
import { getApp } from "../org/store/apps.js";
import { getMember } from "../org/store/members.js";
import { runAsGate } from "../apps/app-run-as.js";
import { agentRecordEnabled } from "../v6/record/enabled.js";

const appJobSetInput = {
  app_id: z.string().min(1).max(100).describe("앱 id"),
  job: z.string().min(1).max(64).describe("매니페스트 jobs[].key"),
  run_as: z.string().max(200).optional().describe("앱 서버가 하는 잡(run.kind server)을 누구로 돌릴지 — 구성원 id. 빈 글이면 기본(앱 책임자 → 설치한 사람 → 잡을 만든 사람)으로 되돌린다"),
  agent: z.string().trim().min(1).max(64).optional().describe("에이전트가 하는 잡(run.prompt)을 맡을 에이전트의 key"),
  enabled: z.boolean().optional().describe("켜고 끔 — 앱을 다시 설치해도 이 값은 그대로다"),
  run_now: z.boolean().optional().describe("true 면 정한 때와 상관없이 지금 한 번 돌리고 결과를 함께 준다"),
};
type AppJobSetInput = z.infer<z.ZodObject<typeof appJobSetInput>>;

const appJobSet: Capability = {
  name: "org_app_job_set",
  title: "앱 정기 작업 설정",
  description:
    "앱 매니페스트가 깐 정기 작업을 누가 할지와 켜고 끔을 정하고, 지금 한 번 돌린다. " +
    "run_as — 앱 서버가 하는 작업을 누구로 돌릴지(구성원 id · 빈 글이면 기본: 앱 책임자 → 설치한 사람). 작업은 그 구성원 ∩ 그 구성원의 앱 동의로 돌고, 동의가 없거나 예전 범위면 돌리지 않는다(skipped · 까닭). " +
    "agent — 에이전트가 하는 작업을 맡을 에이전트의 key. 정하거나 켠 관리자의 이름으로 그 에이전트에게 맡긴다. 맡을 에이전트를 정하지 못해 꺼 둔 작업은 정한 뒤에 켤 수 있다. " +
    "enabled — 켜고 끔. run_now — 지금 한 번. 인자 없이 부르면 지금 상태(누가 · 정한 때 · 마지막 실행)만 본다. 무엇을 언제 할지는 앱이 정한다. 관리자 전용.",
  scope: "admin",
  input: appJobSetInput,
  expose: {
    mcp: true,
    rest: [{ method: "POST", paths: ["/api/ui/apps/:app_id/jobs/:job"], parse: (req) => {
      const b = (req.body ?? {}) as Record<string, unknown>;
      return {
        app_id: req.params?.app_id, job: req.params?.job,
        ...(b.run_as !== undefined ? { run_as: b.run_as } : {}), ...(b.agent !== undefined ? { agent: b.agent } : {}), ...(b.enabled !== undefined ? { enabled: b.enabled } : {}), ...(b.run_now !== undefined ? { run_now: b.run_now } : {}),
      };
    } }],
  },
  handler: async (input: AppJobSetInput, user: LivelyUser, ctx) => {
    const appId = String(input.app_id).trim();
    const key = String(input.job).trim();
    const id = `app:${appId}:${key}`;
    const row = await getCronJobState(id);
    const byAgent = row?.action === "agent_headless";
    if (!row || (!byAgent && row.action !== "app_server_job")) {
      throw new HttpError(404, `앱 '${appId}' 의 정기 작업 '${key}' 이 없습니다 — 매니페스트의 jobs[].key 를 적으세요`);
    }
    if (byAgent && input.run_as !== undefined) throw new HttpError(400, "에이전트가 하는 작업입니다. 구성원(run_as) 대신 맡을 에이전트(agent)를 정하세요");
    if (!byAgent && input.agent !== undefined) throw new HttpError(400, "앱 서버가 하는 작업입니다. 에이전트(agent) 대신 실행할 구성원(run_as)을 정하세요");
    const warnings: string[] = [];
    const params: Record<string, unknown> = { ...(row.params ?? {}) };
    const assigning = byAgent && (input.agent !== undefined || input.enabled === true);
    if (assigning) {
      const agent = input.agent ?? (typeof params.agent_key === "string" ? params.agent_key : "");
      if (agent && !(await assertMayAsk(agent, user.userId))) throw new HttpError(400, `에이전트 '${agent}' 가 없습니다`);
      if (agent) { params.agent_key = agent; delete params.needs_agent; }
      params.requester = user.userId;   // 정하거나 켠 관리자가 맡긴다. 앱을 설치한 사람은 그 에이전트에게 요청하지 못할 수 있다
    }
    if (params.needs_agent === true && (input.enabled || input.run_now) && await agentRecordEnabled()) {
      throw new HttpError(400, "이 작업을 맡을 에이전트가 없습니다. 맡을 에이전트를 정한 뒤 켜거나 실행하세요");
    }
    if (input.run_as !== undefined) {
      const want = input.run_as.trim();
      if (want) {
        const m = await getMember(want);
        if (!m || m.state !== "active") throw new HttpError(400, `활성 구성원이 아닙니다: ${want}`);
        const gate = await runAsGate(appId, m.id);
        if (gate) warnings.push(`지금은 이 구성원으로 돌지 않습니다 — ${gate}`);
        if ((m.scopes ?? []).includes("admin")) warnings.push("관리자 권한 구성원입니다 — 작업은 그 사람 ∩ 앱 동의로 돌지만, 되도록 앱에 필요한 권한만 가진 구성원을 고르세요");
        params.run_as = m.id;
      } else {
        delete params.run_as;
      }
    }
    let checked = row;
    const assigned = assigning || input.run_as !== undefined;
    if (byAgent && input.run_now === true) await assertMayRun({ ...row, params }, user, ctx);
    if (assigned || input.enabled !== undefined) {
      //  담당이 없어 멈춰 둔 작업에 담당만 정했으면 이제는 관리자가 아직 켜지 않은 작업이다.
      const settled = input.enabled !== undefined || (row.params?.needs_agent === true && params.needs_agent === undefined);
      checked = await updateCronJob({
        id, label: null, action: null, params: assigned ? JSON.stringify(params) : null, interval_sec: null,
        cron_provided: false, cron_expr: null, enabled: input.enabled ?? null, note: null, run_once: null, actor: user.userId, settled,
      }, row);
    }
    const ran = input.run_now === true ? await runCronById(id, undefined, checked) : null;
    const after = (await getCronJobState(id)) ?? row;
    const app = await getApp(appId);
    const who = byAgent ? null : runAsOf(after.params ?? {}, app, { created_by: after.created_by });
    return {
      id, enabled: after.enabled, schedule: after.cron_expr, route: after.params?.route ?? null,
      run_as: who ? { member: who.member, via: who.via } : null,
      ...(byAgent ? { agent: after.params?.agent_key ?? null } : {}),
      last_run: after.last_run_at ? { at: after.last_run_at, status: after.last_status, summary: after.last_summary } : null,
      ...(warnings.length ? { warnings } : {}),
      ...(ran ? { run: ran } : {}),
    };
  },
};

export const appScheduleCapabilities: Capability[] = [appJobSet];
