import { z } from "zod";
import type { Capability } from "./types.js";
import type { LivelyUser } from "../context.js";
import { capAllowed } from "./cap-permission.js";
import { HttpError } from "../http-error.js";
import { SETTING_FIELDS, SETTING_LAYERS } from "../agent-runtime/setting-fields.js";
import { PURPOSES, applyGuidePatch, guideFor, guidePatchShape, joinGuide, parseGuidePatch } from "../agent-runtime/guidance.js";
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

const fetchShape = { fields: z.boolean().optional().describe("설정 항목과 각 층에서 바꿀 수 있는 범위를 함께 받습니다.") };
const get: Capability = {
  name: "run_settings", title: "실행 안내문 조회", scope: "memory",
  description: "웍스에서 공통으로 쓰는 안내문과 시작 경로별 안내, 현재 판과 변경 가능 여부를 조회합니다.",
  input: fetchShape, strictInput: true, expose: { mcp: true, rest: [{ method: "GET", paths: ["/api/ui/run-settings"], parse: req => {
    const q = req.query ?? {};
    return parse(fetchShape, { ...q, fields: q.fields === "1" || q.fields === "true" ? true : q.fields === "0" || q.fields === "false" ? false : q.fields });
  } }] },
  handler: async (raw, user) => {
    requireMember(user);
    const { fields } = parse(fetchShape, raw);
    return { ...await readGuide(), editable: canEdit(user), ...(fields ? { layers: SETTING_LAYERS, fields: SETTING_FIELDS } : {}) };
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
const previewShape = { purpose: z.enum(PURPOSES), patch: z.object(guidePatchShape).strict().optional() };
const preview: Capability = {
  name: "run_settings_preview", title: "실행 안내문 미리보기", scope: "memory", mutates: false, strictInput: true,
  description: "시작 목적에 따라 공통 안내와 목적별 안내가 어떻게 실리는지 확인합니다. 역할과 지시, 권한 문구는 별도입니다.",
  input: previewShape, expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/run-settings/preview"], parse: req => parse(previewShape,req.body) }] },
  handler: async (raw,user) => {
    requireMember(user);
    const { purpose, patch } = parse(previewShape, raw);
    const current = await readGuide();
    const parts = guideFor(patch ? applyGuidePatch(current,parseGuidePatch(patch)) : current, purpose);
    return { revision: current.revision, purpose, parts, text: joinGuide(parts) };
  },
};
export const runSettingsCapabilities = [get, save, preview];
