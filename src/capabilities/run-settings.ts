import { z } from "zod";
import { signalSample } from "../agent-runtime/work-trigger.js";
import { requestPreferences, sessionPreferences, sessionAssetChoices, interactiveHarness, delegateOptions, changeAssets, changePreferences } from "../agent-runtime/entry-settings.js";
import type { Capability } from "./types.js";
import type { LivelyUser } from "../context.js";
import { capAllowed } from "./cap-permission.js";
import { HttpError } from "../http-error.js";
import { applySoftCaps, softCapHint, SOFT_CAPS } from "./soft-cap.js";
import { projectNameFromHuman } from "../v6/project-name.js";
import { SETTING_LAYERS } from "../agent-runtime/setting-fields.js";
import { PURPOSES, applyGuidePatch, explainGuide, guidePatchShape, parseGuidePatch } from "../agent-runtime/guidance.js";
import { readGuide, updateGuide } from "../agent-runtime/guide-store.js";

const canEdit = (user: LivelyUser) => !!user.userId && !user.appId && !user.appServer && user.toolCeiling == null && capAllowed(user, save);
function requireMember(user: LivelyUser) {
  if (!user.userId || user.appId || user.toolCeiling != null || user.appServer) throw new HttpError(403, "실행 안내문은 구성원 본인만 조회할 수 있습니다.");
}
function parse<T extends z.ZodRawShape>(shape: T, raw: unknown) {
  const value = z.object(shape).strict().safeParse(raw);
  if (!value.success) throw new HttpError(400, "안내문 입력을 확인해 주세요.");
  return value.data;
}

const sessionId = z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9._-]+$/);
const agentId=z.string().trim().min(1).max(40);
const workKey=z.string().trim().min(1).max(80);
const fetchShape = { session_id:sessionId.optional(), agent_key:agentId.optional(),duty:workKey.optional(),trigger:workKey.optional(),fields: z.boolean().optional().describe("설정 항목과 각 층에서 바꿀 수 있는 범위를 함께 받습니다.") };
const get: Capability = {
  name: "run_settings", title: "실행 안내문 조회", scope: "memory",
  description: "공통 안내문과 현재 판을 조회합니다. session_id 또는 agent_key와 선택한 duty·trigger로 저장된 설정과 변경 범위를 확인합니다. fields를 켜면 일곱 층의 규칙과 항목별 저장 요청을 함께 받습니다.",
  input: fetchShape, strictInput: true, expose: { mcp: true, rest: [{ method: "GET", paths: ["/api/ui/run-settings"], parse: req => {
    const q = req.query ?? {};
    return parse(fetchShape, { ...q, fields: q.fields === "1" || q.fields === "true" ? true : q.fields === "0" || q.fields === "false" ? false : q.fields });
  } }] },
  handler: async (raw, user, ctx) => {
    requireMember(user);
    const { fields, session_id, agent_key, duty, trigger } = parse(fetchShape,raw);
    if ((session_id && agent_key) || (!agent_key && (duty || trigger))) {
      throw new HttpError(400,"대화 설정은 세션 번호로, 업무와 호출 설정은 담당 에이전트 번호로 조회해 주세요.");
    }
    const session = session_id ? (await (await import("../agent-runtime/session-settings.js")).currentSessionSettings(user,session_id)).view : null;
    const work=agent_key ? await (await import("../agent-runtime/settings-work.js")).storedWorkSettings(user,ctx,{agent_key,duty,trigger}) : null;
    const editable=canEdit(user);
    const result={...await readGuide(),...(session ? {session}:{}),...(work ? {work}:{}),editable};
    if(!fields) return result;
    const {settingsControls}=await import("../agent-runtime/settings-controls.js");
    const selected=user.sessionCredential ? await (await import("../agent-runtime/session-assets.js")).sessionToolFilter(user) : ()=>true;
    const controls=settingsControls({
      workspace:editable && selected(save.name),
      ...(!work && !session ? {create:!user.entrustedBy && !user.run && capAllowed(user,create) && selected(create.name)} : {}),
      ...(session ? {session:{editable:session.editable && capAllowed(user,changeSession) && selected(changeSession.name),assets:session.assets_editable}} : {}),
      ...(work ? {work:work.editable}:{}),
    });
    return {...result,layers:SETTING_LAYERS,fields:controls};
  },
};
const save: Capability = {
  name: "run_settings_set", title: "실행 안내문 저장", scope: "admin",
  description: "현재 판을 확인하고 웍스 공통 안내나 특정 실행 목적의 안내를 저장합니다. 생략하면 유지하고 빈 글은 해당 문구를 끕니다.",
  input: guidePatchShape, strictInput: true, expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/run-settings"], parse: req => parseGuidePatch(req.body) }] },
  handler: async (raw, user) => {
    if (!canEdit(user)) throw new HttpError(403, "웍스의 실행 안내문을 바꿀 권한이 없습니다.");
    return { ...await updateGuide(parseGuidePatch(raw), user.userId), editable: true };
  },
};
const simulation = z.object({
  trigger:workKey.optional(), sample:signalSample.optional(), delegate:delegateOptions.optional(),
  session_id:sessionId.optional(), agent_key:agentId.optional(),
  duty:workKey.optional(), harness:interactiveHarness.optional(),
  read_only:z.boolean().optional(), model:z.string().trim().min(1).max(128).optional(), effort:z.string().trim().min(1).max(20).optional(),
  prompt:z.string().max(20000).refine(x=>!x.includes("\0")).optional(),
  request_settings:requestPreferences.optional(), session_settings:changePreferences.optional(),
  session_assets:changeAssets.optional(), event_id:z.string().trim().min(1).max(240).optional(),
}).strict();
export type Simulation = z.infer<typeof simulation>;
const previewShape = { purpose: z.enum(PURPOSES), patch: z.object(guidePatchShape).strict().optional(), simulation:simulation.optional() };
const preview: Capability = {
  name: "run_settings_preview", title: "실행 안내문 미리보기", scope: "memory", mutates: false, strictInput: true,
  description: "실행 목적별 안내문을 확인합니다. simulation을 지정하면 실제 권한으로 대화·담당 업무·위탁의 입력과 수신처, 실행 제한을 검사합니다. 실행하거나 저장하지 않습니다.",
  input: previewShape, expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/run-settings/preview"], parse: req => parse(previewShape,req.body) }] },
  handler: async (raw,user,ctx) => {
    requireMember(user);
    const { purpose, patch, simulation } = parse(previewShape, raw);
    const current = await readGuide();
    const guide = patch ? applyGuidePatch(current,parseGuidePatch(patch)) : current;
    const result = simulation ? await (await import("../agent-runtime/launch-preview.js")).previewLaunch(user,guide,purpose,simulation,ctx?.session)
      : explainGuide(guide,purpose);
    return { revision:current.revision, purpose, ...result };
  },
};
const changeShape = {
  session_id:sessionId, revision:z.string().regex(/^(0|[1-9][0-9]{0,17})$/),
  session_assets:changeAssets.optional(), session_settings:changePreferences.optional(),
};
const changeSession:Capability = {
  name:"session_assets_set", title:"대화 실행 설정 변경", scope:"memory", mutates:true, strictInput:true,
  description:"본인 대화의 앱과 도구, 스킬, 명령, 하위 에이전트, 훅, 메모와 기본 답변 방식을 바꿉니다. run_settings에 session_id를 지정해 받은 session.revision을 사용합니다. 생략하면 유지하고, 빈 목록은 해당 종류를 모두 끄고, null은 상위 설정을 따릅니다.",
  input:changeShape, expose:{mcp:true,rest:[{method:"POST",paths:["/api/ui/terminal/session-assets"],parse:r=>parse(changeShape,r.body)}]},
  handler:async (raw,user)=>{
    const {updateSessionSettings}=await import("../agent-runtime/session-settings.js");
    return updateSessionSettings(user,parse(changeShape,raw));
  },
};
const recordId=z.number().int().positive().safe();
const createShape = {
  projectId:recordId.optional(), taskId:recordId.optional(), taskIds:z.array(recordId).min(1).max(30).optional(),
  restrictRead:z.boolean().optional(), invites:z.array(z.string().trim().min(1).max(128)).max(256).optional(),
  harness:interactiveHarness,
  label:z.string().optional().describe(softCapHint(SOFT_CAPS.session_create.label)), rootKey:z.string().max(128).optional(), subpath:z.string().max(4096).optional(),
  projectName:z.string().optional().describe(softCapHint(SOFT_CAPS.session_create.projectName)), node:z.string().trim().min(1).max(128).optional(),
  flags:z.object({"--model":z.string().max(128).optional(),"--effort":z.string().max(20).optional()}).strict().optional(),
  initialPrompt:z.string().max(20000).optional(), agent_key:agentId.optional(),
  readOnly:z.boolean().optional(), session_assets:sessionAssetChoices.optional(),
  session_settings:sessionPreferences.optional(), request_settings:requestPreferences.optional(),
};
const create:Capability = {
  name:"session_create",title:"새 대화 열기",scope:"memory",mutates:true,strictInput:true,
  description:"담당 에이전트와 사용할 앱·도구를 정해 본인 권한으로 새 대화를 엽니다. 담당을 생략하면 웍스 기본 담당을 따릅니다. projectId가 있으면 프로젝트 폴더에 열고 taskId 또는 taskIds 순서로 과업을 맡깁니다. initialPrompt는 새 대화에 한 번만 전합니다.",
  // 엄격한 요청을 읽은 뒤 화면의 일반·프로젝트 생성기와 같은 권한 및 실행 판정을 쓴다.
  input:createShape,expose:{mcp:true,rest:[{method:"POST",paths:["/api/ui/sessions/create"],parse:r=>parse(createShape,r.body)}]},
  handler:async (raw,user,ctx)=>{
    if (!user.userId || user.appId || user.appServer || user.entrustedBy || user.run || user.toolCeiling!=null) {
      throw new HttpError(403,"본인 권한으로만 새 대화를 열 수 있습니다.");
    }
    const input=parse(createShape,raw);
    const projectName=input.projectName;
    const report=applySoftCaps("session_create",input,SOFT_CAPS.session_create);
    if (projectName && projectName !== input.projectName) input.projectName=projectNameFromHuman(projectName);
    const parent=user.sessionCredential?.sessionId ?? ctx?.session;
    const headers=parent ? {"x-lively-session":parent} : {};
    const {projectId,...body}=input;
    if (projectId) {
      if (body.rootKey!==undefined || body.projectName!==undefined) throw new HttpError(400,"프로젝트에 등록된 작업 폴더와 이름을 사용합니다. 개인 폴더와 프로젝트 이름을 빼 주세요.");
      if (body.taskId && body.taskIds) throw new HttpError(400,"과업 번호 한 개와 과업 목록 중 하나만 입력해 주세요.");
      const {launchProjectSession}=await import("../project/project-routes.js");
      return {...await launchProjectSession(user,projectId,{...body,purpose:"work"},headers),...report};
    }
    if (body.taskId || body.taskIds || body.restrictRead!==undefined) throw new HttpError(400,"과업이나 프로젝트 읽기 범위를 지정하려면 프로젝트 번호를 입력해 주세요.");
    const {createMemberSession}=await import("../terminal/routes.js");
    return {...await createMemberSession({auth:{extra:user},headers,body:{...body,purpose:"work"}}),...report};
  },
};
export const runSettingsCapabilities = [get, save, preview, changeSession, create];
