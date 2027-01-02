// delivery ▸ me-skills — 구성원이 직접 받은 스킬(#7117). 계정에 저장해 그 사람의 모든 컴퓨터에 설치한다.
//  컴퓨터 쪽 짝은 kit/hooks/my-skills.mjs 다(plan → files · upload → state). 나머지는 [전체 설정 ▸ 내 스킬] 화면이 부른다.
//  팀원에게 보이는 것은 주인이 공유한 스킬의 내용과 공유할 때 적은 설명뿐이다. 메모와 컴퓨터 이름은 내보내지 않는다.
import { z } from "zod";
import type { Capability, CapabilityCtx } from "../types.js";
import type { LivelyUser } from "../../context.js";
import { HttpError } from "../rest-util.js";
import { assertAssetId } from "../../org/asset-id.js";
import { assertNoHardSecrets } from "../../org/ingest/redact.js";
import { isLockedSkill, lockedSkillMessage } from "../../org/delivery/connect-skills.js";
import { getMember, getOrgHarnessAsset, listMembers, upsertOrgHarnessAsset } from "../../org/store.js";
import { memberName } from "../../v6/comment-notify.js";
import * as store from "../../org/store/member-skills.js";
import { parseSkillFiles, skillText, splitSkill } from "../../org/skill-bundle.js";
import { gateHarnessAssetRisk } from "./harness-assets.js";
import { restRead, str, wctx } from "./shared.js";

/** 구성원 본인만. 앱과 에이전트 실행은 그 사람의 이름으로 오더라도 스킬을 읽거나 바꾸지 못한다. */
function me(user: LivelyUser): string {
  if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
  if (user.appId || user.appServer || (user as { run?: unknown }).run) throw new HttpError(403, "구성원 본인만 쓸 수 있습니다");
  return user.userId;
}
const machine = (v: unknown): string => {
  const s = str(v ?? "", "machine_id", 64).trim();
  if (!s) throw new HttpError(400, "machine_id 가 필요합니다");
  return s;
};
const missing = (): HttpError => new HttpError(404, "스킬이 없습니다. 이미 지웠을 수 있습니다.");
const text = (v: unknown, name: string, max: number): string => { const s = str(v ?? "", name, max).trim(); assertNoHardSecrets(s, name); return s; };
/** 배포 중이라 표가 아직 없으면 빈 것으로 읽는다. */
const orEmpty = <T>(p: Promise<T>, empty: T): Promise<T> => p.catch((e: { code?: string }) => { if (e?.code === "42P01") return empty; throw e; });
const live = async (member: string, id: string) => { const s = await store.getMemberSkill(member, id); return s && !s.deleted_at ? s : null; };
async function shared(owner: string, id: string) {
  const s = await live(owner, id);
  if (!s?.shared_at || (await getMember(owner))?.state !== "active") throw new HttpError(404, "공유가 끝난 스킬입니다.");
  return s;
}
const ITEM_STATE = new Set(["ok", "diff", "blocked"]);

export const meSkillsCapabilities: Capability[] = [
  restRead("me_skills_plan", "이 컴퓨터에 설치할 내 스킬(세션훅)",
    "세션훅(my-skills)이 이 컴퓨터에서 무엇을 설치하고 끄고 지울지 받는다. 파일 내용은 me_skills_files 로 따로 받는다.",
    [{ method: "GET", paths: ["/api/ui/me/skills/plan"], parse: (req) => ({ machine_id: req.query?.machine_id }) }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const member = me(user), mid = machine(input.machine_id);
      return { member, skills: (await store.listMemberSkills(member)).map((s) => ({
        id: s.id, hash: s.content_hash, on: s.enabled && !s.off_machines.includes(mid), deleted_at: s.deleted_at, ...(s.resolve[mid] ? { use: s.resolve[mid] } : {}) })) };
    }, false, { machine_id: z.string() }),

  restRead("me_skills_files", "내 스킬 파일 받기(세션훅)", "세션훅이 설치할 스킬 하나의 파일을 받는다.",
    [{ method: "GET", paths: ["/api/ui/me/skills/files"], parse: (req) => ({ id: req.query?.id }) }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const s = await live(me(user), assertAssetId(input.id));
      if (!s) throw missing();
      return { id: s.id, hash: s.content_hash, files: s.files };
    }, false, { id: z.string() }),

  restRead("me_skills_upload", "내 스킬 저장(세션훅)",
    "세션훅이 이 컴퓨터에서 새로 받았거나 고친 스킬을 계정에 저장한다. base 는 고치기 전 내용의 지문이며, 그사이 다른 컴퓨터가 바꿨으면 409 로 거절한다.",
    [{ method: "POST", paths: ["/api/ui/me/skills/upload"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const member = me(user), id = assertAssetId(input.id), files = parseSkillFiles(input.files);
      const hash = await store.saveMemberSkill(member, id, { files, base: typeof input.base === "string" ? input.base : null, noMode: input.no_mode === true, machine: machine(input.machine_id), host: str(input.host ?? "", "host", 200).trim() || null });
      return { id, hash };
    }),

  restRead("me_skills_state", "내 스킬 설치 상태(세션훅)",
    "세션훅이 이 컴퓨터의 설치 상태를 알린다. removed = 사람이 이 컴퓨터에서 폴더를 지운 스킬, restored = 꺼 둔 뒤 사람이 다시 받은 스킬, used = 고른 대로 바꾼 스킬.",
    [{ method: "POST", paths: ["/api/ui/me/skills/state"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const member = me(user), mid = machine(input.machine_id);
      const ids = (v: unknown): string[] => (Array.isArray(v) ? v.slice(0, store.MEMBER_SKILL_MAX).map(assertAssetId) : []);
      const raw = input.items && typeof input.items === "object" && !Array.isArray(input.items) ? Object.entries(input.items as Record<string, Record<string, unknown>>) : [];
      if (raw.length > 500) throw new HttpError(400, "항목이 너무 많습니다(500 초과)");
      const items: Record<string, store.DeviceItem> = {};
      for (const [id, v] of raw) {
        if (!ITEM_STATE.has(String(v?.s))) continue;
        items[assertAssetId(id)] = { s: v.s as store.DeviceItem["s"], ...(typeof v.why === "string" && /^[a-z]{1,16}$/.test(v.why) ? { why: v.why } : {}) };
      }
      for (const id of ids(input.removed)) await store.setSkillMachineOff(member, id, mid, true);
      for (const id of ids(input.restored)) { await store.setSkillMachineOff(member, id, mid, false); await store.setSkillEnabled(member, id, true); }
      await store.clearSkillResolve(member, mid, [...Object.keys(items).filter((id) => items[id].s === "ok"), ...ids(input.used)]);   // 고른 대로 맞췄다
      await store.saveSkillDevice(member, mid, str(input.host ?? "", "host", 200).trim() || null, items);
      return { ok: true };
    }),

  restRead("me_skills", "내가 받은 스킬과 팀원이 공유한 스킬", "[내 스킬] 화면에 쓸 목록. 메모는 본인 것만 나온다.",
    [{ method: "GET", paths: ["/api/ui/me/skills"], parse: () => ({}) }],
    async (_input: unknown, user: LivelyUser) => {
      const member = me(user);
      const [all, devices, pool, people] = await Promise.all([
        orEmpty(store.listMemberSkills(member), []), orEmpty(store.listSkillDevices(member), []), orEmpty(store.listSharedSkills(), []), listMembers()]);
      const mine = all.filter((s) => !s.deleted_at), names = new Map(people.map((p) => [p.id, memberName(p)]));
      const active = new Set(people.filter((p) => p.state === "active").map((p) => p.id));
      const taken = (s: store.MemberSkill) => mine.find((m) => m.id === s.id);
      return {
        skills: mine.map((s) => ({
          id: s.id, description: s.description, memo: s.memo, enabled: s.enabled, off_machines: s.off_machines, resolve: s.resolve, origin_machine: s.origin_machine, origin_host: s.origin_host,
          created_at: s.created_at, updated_at: s.updated_at, shared_at: s.shared_at, shared_note: s.shared_note, paths: s.paths,
          source: s.source_member ? { member: s.source_member, name: names.get(s.source_member) ?? null } : null })),
        devices,
        shared: pool.filter((s) => active.has(s.member_id)).map((s) => {
          const t = taken(s), own = s.member_id === member, from = !!t && t.source_member === s.member_id;
          return { owner: s.member_id, owner_name: names.get(s.member_id) ?? s.member_id, id: s.id, description: s.description, note: s.shared_note, shared_at: s.shared_at, paths: s.paths,
            state: own ? "own" : from ? (t.source_hash === s.content_hash ? "taken" : "update") : t ? "name" : "new" };
        }),
      };
    }),

  restRead("me_skill_file", "스킬 파일 내용", "내가 받은 스킬이나 팀원이 공유한 스킬의 파일 하나를 글로 읽는다.",
    [{ method: "GET", paths: ["/api/ui/me/skills/file"], parse: (req) => ({ id: req.query?.id, path: req.query?.path, owner: req.query?.owner }) }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const member = me(user), id = assertAssetId(input.id), owner = typeof input.owner === "string" && input.owner ? input.owner : member;
      const s = owner === member ? await live(member, id) : await shared(owner, id);
      const f = s?.files.find((x) => x.path === input.path);
      if (!f) throw missing();
      return { path: f.path, text: skillText(f) };
    }, false, { id: z.string(), path: z.string(), owner: z.string().optional() }),

  restRead("me_skill_update", "내가 받은 스킬 바꾸기",
    "메모 · 켜기와 끄기 · 컴퓨터별 켜기와 끄기 · 공유와 공유 중단 · 지우기 · 내용이 다른 컴퓨터에서 쓸 쪽 고르기.",
    [{ method: "POST", paths: ["/api/ui/me/skills/update"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const member = me(user), id = assertAssetId(input.id), done: boolean[] = [];
      if (input.memo !== undefined) done.push(await store.setSkillMemo(member, id, text(input.memo, "memo", 2000)));
      if (typeof input.enabled === "boolean") done.push(await store.setSkillEnabled(member, id, input.enabled));
      if (typeof input.machine_on === "boolean") done.push(await store.setSkillMachineOff(member, id, machine(input.machine_id), !input.machine_on));
      if (input.use === "account" || input.use === "computer") done.push(await store.setSkillResolve(member, id, machine(input.machine_id), input.use));
      if (typeof input.shared === "boolean") done.push(await store.setSkillShared(member, id, input.shared ? text(input.note, "note", 300) : null));
      if (input.deleted === true) done.push(await store.deleteMemberSkill(member, id));
      if (!done.length) throw new HttpError(400, "바꿀 내용이 없습니다");
      if (done.includes(false)) throw missing();
      return { ok: true };
    }),

  restRead("me_skill_take", "팀원이 공유한 스킬 받기",
    "팀원이 공유한 스킬을 내 계정에 복사한다. 이미 받은 것이면 지금 내용으로 업데이트한다. 같은 이름의 다른 스킬이 있거나 내가 고쳤으면 409 이며 replace=true 로 바꾼다.",
    [{ method: "POST", paths: ["/api/ui/me/skills/take"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser) => {
      const member = me(user), id = assertAssetId(input.id), owner = str(input.owner, "owner", 200);
      if (owner === member) throw new HttpError(400, "내가 공유한 스킬입니다.");
      const s = await shared(owner, id), cur = await live(member, id);
      if (cur && input.replace !== true && cur.content_hash !== s.content_hash) {
        if (cur.source_member !== owner) throw new HttpError(409, "이름이 같은 스킬이 이미 있습니다.", { body: { code: "skill_name" } });
        if (cur.content_hash !== cur.source_hash) throw new HttpError(409, "받은 뒤에 내가 고친 스킬입니다.", { body: { code: "skill_edited" } });
      }
      await store.saveMemberSkill(member, id, { files: s.files, base: cur?.content_hash ?? null, source: { member: owner, note: s.shared_note } });
      return { ok: true };
    }),

  { name: "me_skill_promote", title: "팀 스킬로 올리기", scope: "runtime", input: {}, 
    description: "내가 받은 스킬이나 팀원이 공유한 스킬을 모든 구성원에게 설치되는 팀 스킬로 올린다(runtime). 같은 이름의 팀 스킬이 있으면 409 이며 replace=true 로 바꾼다.",
    expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/org/skills/promote"], parse: (req) => req.body ?? {} }] },
    handler: async (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => {
      const member = me(user), id = assertAssetId(input.id), owner = typeof input.owner === "string" && input.owner ? input.owner : member;
      if (isLockedSkill(id)) throw new HttpError(409, lockedSkillMessage(id));
      const s = owner === member ? await live(member, id) : await shared(owner, id);
      if (!s) throw missing();
      const before = await getOrgHarnessAsset(id);
      if (before && input.replace !== true) throw new HttpError(409, "이름이 같은 팀 스킬이 이미 있습니다.", { body: { code: "team_skill_name" } });
      const part = splitSkill(s.files), extra = part.files.map(skillText).filter((t): t is string => t !== null);
      await gateHarnessAssetRisk(id, { description: part.description, body: [part.body, ...extra].join("\n"), frontmatter: part.frontmatter }, null, undefined, wctx(user, ctx));
      await upsertOrgHarnessAsset({ id, kind: "skill", harness: "all", description: part.description, body: part.body, frontmatter: part.frontmatter, files: part.files, enabled: true,
        ...(s.shared_note ? { summary: s.shared_note } : {}), ...(before ? {} : { target_members: null }) }, wctx(user, ctx));
      return { ok: true };
    } },
];
