// 개인용 가입에서 Slack의 채널 이름 확인과 본문 수집 동의를 나눈다.
// AI의 연결 도우미에 자료 수집 범위를 넘기지 않는다.
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { itemsPool } from "../db/client.js";
import { memberUser } from "../org/collect/collect-schedule.js";
import { perTenantState } from "../org/tenant-context.js";
import { axisOn } from "../v6/visibility-axes.js";

type Provider = "claude" | "chatgpt";
import { roomChoices, validSelection, type Room } from "../org/collect/personal-scope.js";
type Review = {
  member: string; provider: Provider; channel?: string; id: string; started: number;
  phase: "checking" | "listing" | "choose" | "saving" | "error";
  direct?: boolean; loginAgain?: boolean; since?: Date; rooms?: Room[]; error?: string;
};
const review = perTenantState((): { current?: Review } => ({}));
const limit = 15 * 60_000;
const retry = "채널 목록을 새로 확인해 주세요. 확인한 계정이나 채널이 바뀌었거나 시간이 지났어요.";
const noRooms = "읽을 수 있는 업무 채널을 찾지 못했어요. 선택한 AI의 슬랙 연결과 회사의 접근 권한을 확인해 주세요.";
const noPrivacy = "이 공간에서 자료를 나만 볼 수 있도록 설정할 수 없어 가져오기를 멈췄어요.";
const same = (r: Review | undefined, member: string, provider: Provider): r is Review =>
  !!r && r.member === member && r.provider === provider && Date.now() - r.started < limit;

async function units(member: string) {
  const {loadUnits} = await import("../org/collect/unit-store.js");
  return loadUnits(itemsPool,
    "u.app='slack' AND u.route='member_ai' AND EXISTS(SELECT 1 FROM collect_unit_member mine WHERE mine.member_id=$1 AND mine.unit_id=u.id)",
    [member]);
}

export function forgetRoomReview(member: string) {
  const state = review();
  if (state.current?.member === member && state.current.phase !== "saving") state.current = undefined;
}

async function check(r: Review) {
  const {provider,member} = r;
  const valid = () => review().current === r && same(r,member,provider);
  const fail = (error: string) => { r.phase = "error"; r.error = error; };
  const {probeMemberAiConnectors} = await import("./member-ai-connector-probe.js");
  const user = memberUser(member);
  const answer = await probeMemberAiConnectors(user,{provider});
  if (!valid()) return;
  if (answer.skipped && answer.skipped !== "recent") return fail("개인 AI 계정의 연결 상태를 확인할 수 없어요. AI 계정 연결을 다시 확인해 주세요.");
  if (!answer.record.scan?.ok || answer.record.provider !== provider ||
      !answer.record.connectors.some(c=>c.app.toLowerCase()==="slack" && c.status==="connected")) {
    const e = answer.record.scan?.error;
    if (e === "external-policy") return fail("회사에서 ChatGPT의 앱 연결을 제한하고 있어요. 회사의 AI 관리자에게 슬랙 앱 연결이 허용되는지 확인해 주세요.");
    if (e === "not-logged-in" || e === "login-expired" || e === "not-chatgpt-login") {
      r.loginAgain=true;
      return fail("AI 로그인을 확인하지 못해 슬랙 대화를 가져오지 않았어요.");
    }
    return fail("AI 계정에서 슬랙 연결을 확인하지 못했어요. 설정에서 Slack을 연결한 뒤 다시 확인해 주세요.");
  }
  if (!(await axisOn("source",{fresh:true}))) return fail(noPrivacy);
  r.phase = "listing";
  const {startCollectRun,readCollectRun} = await import("./collect-run.js");
  r.since = new Date((await itemsPool.query("SELECT now() AS t")).rows[0].t);
  if (!valid()) return;
  const run = await startCollectRun(user,{ provider, app:"slack", mode:"listing", channelsOnly:true });
  r.direct = run.model === "direct";
  while (valid()) {
    await wait(2500);
    const result = await readCollectRun(user,run.runId);
    if (result.state==="running" || result.ingest?.state==="running") continue;
    if (result.ingest?.state !== "done" || result.ingest.mode !== "listing" || !Number(result.ingest.listed)) return fail(noRooms);
    const choices = roomChoices(await units(member),member,provider,r.since!);
    if (!choices.length) return fail(noRooms);
    r.rooms=choices;
    r.phase="choose";
    return;
  }
}

export function roomProgress(member:string, provider:Provider, channel?:string, start=false) {
  const state = review();
  if (start && state.current?.phase !== "saving" &&
      (!same(state.current,member,provider) || state.current.channel !== channel || !["checking","listing"].includes(state.current.phase))) {
    const r:Review = { member,provider,channel,id:randomUUID(),started:Date.now(),phase:"checking" };
    state.current = r;
    void check(r).catch((e) => {
      r.phase = "error";
      r.error = e?.status === 409 ? "이미 자료를 가져오고 있어요. 잠시 뒤 채널 목록을 다시 확인해 주세요."
        : "채널 목록을 가져오지 못했어요. AI 설정에서 슬랙 연결을 확인한 뒤 다시 눌러 주세요.";
    });
  }
  const r=state.current;
  if (!same(r,member,provider) || r.channel !== channel) return {phase:"idle" as const};
  return { phase:r.phase, review:r.id, direct:r.direct, loginAgain:r.loginAgain, error:r.error,
    rooms:r.rooms?.map(({id,name,private:secret})=>({id,name,private:secret})) };
}

export async function saveRooms(member:string, provider:Provider, choice:unknown, ids:unknown, owner:()=>Promise<boolean>, channel?:string) {
  const state=review(), r=state.current;
  if (!same(r,member,provider) || r.channel !== channel || r.id !== choice || !r.since || r.phase !== "choose" || !r.rooms) return retry;
  r.phase="saving";
  try {
    if (!(await axisOn("source",{fresh:true}))) return noPrivacy;
    if (!validSelection(ids,r.rooms,r.rooms) || !(await owner())) return retry;
    const {commitRooms}=await import("../org/collect/personal-room-store.js");
    const ok=await commitRooms(member,{provider, channel, ids, shown:r.rooms, since:r.since, expires:r.started+limit, direct:r.direct===true});
    if (!ok) return retry;
    state.current=undefined;
    // 먼저 읽기를 요청하되, 다른 읽기가 돌고 있으면 주기 확인이 이어받는다.
    void import("./collect-run.js").then(({startCollectRun}) =>
      startCollectRun(memberUser(member), {provider, mode:"collect", app:"slack", dueOnly:true})).catch(() => undefined);
    return null;
  } catch {
    return "선택한 채널을 저장하지 못했어요. 목록을 새로 확인한 뒤 다시 시도해 주세요.";
  } finally {
    if (state.current===r) r.phase="choose";
  }
}
