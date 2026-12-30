// v6 source(자료) capability — #290. raw 입력층(회의 전사록·이메일·슬랙·외부 미러). knowledge(지식)와 분리.
//  ★별도 테이블이라 recall(knowledge_search)에 안 섞인다. 정제하면 knowledge_save 로 지식을 만들고 source_link_knowledge 로 인용.
//  scope='memory'(조직 지식과 동일 축). 전부 expose.mcp:true(자동등록) + REST(웹 자료 탭 /api/ui/sources).
import { z } from "zod";
import { HttpError, clampPage } from "./rest-util.js";
import type { Capability, CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import { listSourcesPage, getSource, upsertSource, deleteSource, listUndistilledSources, listSourceTree, listSourceUploaders, canSeeSource, listTrashedFileSources } from "../v6/source-store.js";
import { SOURCE_GROUP_FILTERS } from "../v6/source-group.js";
import { withLocalTime, withReading } from "../v6/source-reading.js";
import { linkKnowledgeSource, unlinkKnowledgeSource } from "../v6/knowledge-store.js";
import { canSeeKnowledge, type Viewer } from "../v6/visibility.js";
import { sessionTaskRules } from "../node/task-rules.js";
// #1442 소프트캡 — 짧은 메타 필드의 길이 초과가 원문(body_md) 전체를 튕기지 않게 한다.
import { SOFT_CAPS, applySoftCaps, softCapHint } from "./soft-cap.js";
import { personalRootMember } from "../ingest/local-file-core.js";   // 순수 — 휴지통 목록의 «내 개인 폴더» 판정(#3778)
import { SOURCE_KINDS } from "../v6/source-kinds.js";
import { readScopeFor, outsideReadScope } from "../v6/read-scope.js";   // #5100 앱 맥락 범위
import { appContextDeniedError } from "../apps/app-context.js";

// 공개범위(#1291) — 안 보이는 자료는 고칠 수도, 지울 수도, 원본을 받을 수도 없다. 문구는 없는 자료와 동일(존재 은닉).
//  지식(assertKnowledgeWritable)과 같은 규율: id 를 아는 것만으로 비가시 본문을 덮어쓰거나 파일로 빼내지 못하게.
async function assertSourceVisible(id: unknown, viewer: Viewer): Promise<void> {
  if (viewer === null || id == null) return;
  if (!(await canSeeSource(Number(id), viewer))) throw new HttpError(404, `자료 #${Number(id)} 없음`);
}

// 앱 맥락 범위(#5100) 밖 자료를 번호로 열었나 — 지식(knowledge/shared.ts assertKnowledgeInAppContext)과 같은 규율:
//  공개범위로는 보이는데 이 앱이 선언한 자료 종류 밖이면 거절(403)하고 기록한다. 공개범위로도 안 보이면 종전대로 «없음».
async function assertSourceInAppContext(id: number, viewer: Viewer, user: LivelyUser, ctx: CapabilityCtx | undefined, tool: string): Promise<void> {
  const scope = await readScopeFor(viewer);
  if (!scope) return;
  if (await canSeeSource(id, viewer)) return;
  if (!(await outsideReadScope(() => canSeeSource(id, viewer)))) return;   // 범위 없이 보였나만 본다(내용은 읽지 않는다)
  throw appContextDeniedError({ appId: scope.appId, actor: user?.userId ?? null, tool, target: `source:${id}`, source: ctx?.source,
    message: `자료 #${id} 은(는) 이 앱이 읽을 수 있는 맥락 범위(매니페스트 context.source_kinds) 밖입니다` });
}

//  표준 자료 종류 — 정본은 잎 모듈(v6/source-kinds.ts · 앱 매니페스트의 맥락 범위와 같은 목록, #5100). 종전 import 자리를 위해 다시 내보낸다.
export { SOURCE_KINDS };

const sourceListInput = {
  kind: z.enum(SOURCE_KINDS).optional(),
  provenance: z.enum(["authored", "observed"]).optional(),
  q: z.string().optional(),
  sort: z.enum(['newest', 'oldest', 'title']).optional().describe('목록 정렬: 최신순(기본), 오래된순, 이름순'),
  system: z.string().optional().describe("출처(#2423) — external_system('slack'·'github'·'local'·'discord'·'linear'·'figma'…) 또는 'authored'(사람이 직접 적어 둔 것)"),
  container: z.string().optional().describe("그 출처 안의 자리 — 슬랙 채널·깃허브 저장소·내 컴퓨터 최상위 폴더(fields.container_name)"),
  author: z.string().optional().describe("쓴 사람·올린 사람(fields.author_name)"),
  root: z.enum(["personal", "project"]).optional().describe("올린 자리(fields.root) — personal=개인 폴더 · project=프로젝트 폴더 (#2423)"),
  group: z.enum(SOURCE_GROUP_FILTERS).optional().describe("들어온 길(#4233): uploaded=사람이 올린 파일 · collected=연결한 앱에서 가져온 것 · made_ai=AI 세션이 만든 파일 · made_note=직접 적은 글 · made=made_ai+made_note. 자료 한 건은 넷 중 하나에만 든다."),
  fold: z.boolean().optional().describe("답글 접기(#2423 v3.1) — 부모가 수집돼 있는 답글을 목록에서 접는다(자료의 단위=대화). 접힌 목록 행엔 reply_n(답글 수)·body_len 이 실리고, 민트 점(has_knowledge)·linked 필터·나무 건수는 스레드 단위로 오른다."),
  linked: z.boolean().optional().describe("true=지식이 붙은 자료만 / false=아직 안 붙은 것만"),
  categoryId: z.number().int().positive().optional().describe("분류축(#1631) — 이 자료로 만든 **지식이** 그 축에 속하나. 자료 자신은 분류를 갖지 않는다(증류되지 않은 자료는 어떤 값으로도 안 잡힌다). category_list 의 id."),
  limit: z.number().int().min(1).max(500).optional().describe("페이지 크기(1~500, 기본 100) — 구 100 하드캡 해제(#709)"),
  offset: z.number().int().min(0).optional().describe("페이지 오프셋(기본 0) — 상한 너머 전량 순회(#709)"),
};
type SourceListInput = z.infer<z.ZodObject<typeof sourceListInput>>;
const sourceList: Capability = {
  name: "source_list",
  title: "자료 목록",
  description:
    "자료(raw 입력 — 회의 전사록·이메일·슬랙·외부 미러)를 kind/provenance/q/categoryId 로 조회. 각 행의 categories 는 **그 자료로 만든 지식의 분류**다(자료 자신은 분류를 갖지 않는다 — 증류 전 자료는 빈 배열). 지식(knowledge)과 별도 테이블이라 recall(knowledge_search)에 안 섞인다. 본문은 미포함(목록은 얕게). limit(≤500, 기본 100)·offset 으로 페이지네이션 — 응답에 total·has_more 포함(#709).",
  scope: "memory",
  input: sourceListInput,
  expose: {
    mcp: true,
    rest: [{ method: "GET", paths: ["/api/ui/sources"],
      parse: (req) => {
        const query = (req.query ?? {}) as Record<string, unknown>;
        return {
          kind: query.kind ? String(query.kind) : undefined,
          provenance: query.provenance ? String(query.provenance) : undefined,
          q: query.q ? String(query.q) : undefined,
          sort: query.sort ? String(query.sort) : undefined,
          system: query.system ? String(query.system) : undefined,
          container: query.container ? String(query.container) : undefined,
          author: query.author ? String(query.author) : undefined,
          root: query.root === "personal" || query.root === "project" ? String(query.root) : undefined,
          group: query.group ? String(query.group) : undefined,   // 모르는 값은 입력 스키마가 거절한다(400)
          fold: query.fold === undefined ? undefined : String(query.fold) === "true",
          //  linked 는 3상태다(붙은 것만·안 붙은 것만·안 가림) — 문자열 'true'/'false' 만 뜻을 갖고 나머지는 미지정.
          linked: query.linked === undefined ? undefined : String(query.linked) === "true",
          categoryId: query.category_id ? Number(query.category_id) : undefined,
          limit: query.limit ? Number(query.limit) : undefined,
          offset: query.offset ? Number(query.offset) : undefined,
        };
      } }],
  },
  // #709 limit/offset 페이지네이션 + total/has_more. 구 100 하드캡(parse 가 limit 미배선)을 해제.
  handler: async (input: SourceListInput, _user: LivelyUser, ctx?: CapabilityCtx) => {
    const { limit, offset } = clampPage(input, 100, 500);
    const viewer = ctx?.viewer ?? null;   // 공개범위(#1291) — 목록·총계 같은 뷰어(has_more 정합)
    const { entries, total } = await listSourcesPage({ ...input, limit, offset }, viewer);
    return { entries, total, limit, offset, has_more: offset + entries.length < total };
  },
};

const sourceGetInput = { id: z.number().int().positive() };
type SourceGetInput = z.infer<z.ZodObject<typeof sourceGetInput>>;
const sourceGet: Capability = {
  name: "source_get",
  title: "자료 상세",
  description: "자료 1건(전문) + 이 자료에서 파생된 지식(knowledge_source 역방향). 시각 칸은 UTC 이고 occurred_at_local 만 워크스페이스 시간대다 — 글에 날짜 · 시각을 적을 땐 occurred_at_local 을 쓴다."
    + " mentions 는 슬랙 글의 <@U…> 가 누구인지다. null 이면 이름을 모르는 사람이니 짐작하지 않는다.",
  scope: "memory",
  input: sourceGetInput,
  expose: {
    mcp: true,
    rest: [{ method: "GET", paths: ["/api/ui/sources/:id"],
      parse: (req) => ({ id: Number(req.params?.id) }) }],
  },
  handler: async (input: SourceGetInput, user: LivelyUser, ctx?: CapabilityCtx) => {
    await assertSourceInAppContext(input.id, ctx?.viewer ?? null, user, ctx, "source_get");   // #5100 범위 밖 = 거절 + 기록
    // 안 보이는 자료면 getSource 가 undefined → 없는 자료와 같은 문구(존재 은닉).
    const source = await getSource(input.id, ctx?.viewer ?? null);
    if (!source) throw new Error(`자료 #${input.id} 없음`);
    return { source: await withReading(source) };
  },
};

// #1442 소프트캡 — name·title 에 zod .max() 를 두지 않는다(SDK 가 핸들러 앞에서 검증해 body_md 200,000자까지
//  함께 튕기고, 그 실패는 mcp_call_log 에도 안 남는다). 상한은 describe 로 광고하고 조정은 핸들러가 한다.
const CAPS = SOFT_CAPS.source_save;
const sourceSaveInput = {
  id: z.number().int().positive().optional(),
  name: z.string().optional().describe(`자료 이름(슬러그) — 없으면 자동 생성. ${softCapHint(CAPS.name)}`),
  kind: z.enum(SOURCE_KINDS).optional(),
  title: z.string().optional().describe(`표시 제목 — 한 줄 라벨(원문 전체는 body_md 에). ${softCapHint(CAPS.title)}`),
  body_md: z.string().max(200000).optional(),
  provenance: z.enum(["authored", "observed"]).optional(),
  occurred_at: z.string().optional().describe("발생 시각(ISO) — 회의·메일 시각"),
};
type SourceSaveInput = z.infer<z.ZodObject<typeof sourceSaveInput>>;
const sourceSave: Capability = {
  name: "source_save",
  title: "자료 저장",
  description:
    "자료(raw)를 저장/수정한다(id 주면 수정). kind=transcript|minutes|email|slack|notion_doc|clickup_doc|other. provenance=authored(우리 캡처)|observed(외부 미러). " +
    "외부 서비스를 도구로 읽은 내용은 세션이 끝나면 사라진다(게이트웨이는 응답을 남기지 않는다) — 다시 쓸 원문이면 이미 모아 둔 것이 없는지 source_list 로 확인하고 여기 남긴다. " +
    "정제해서 지식을 만들려면 knowledge_save 로 지식을 쓰고 source_link_knowledge 로 이 자료를 인용(derived_from) 잇는다. " +
    "**길이 상한(#1442): name·title(64·200자)을 넘겨도 이 호출은 실패하지 않는다** — 서버가 그 필드만 자르고 원문(body_md)은 그대로 저장한 뒤 응답 capped 로 알린다. 원문을 다시 실어 재시도하지 마라.",
  scope: "memory",
  input: sourceSaveInput,
  expose: {
    mcp: true,
    rest: [{ method: "POST", paths: ["/api/ui/sources"],
      parse: (req) => {
        const b = (req.body ?? {}) as Record<string, unknown>;
        return {
          id: b.id ? Number(b.id) : undefined,
          name: b.name ? String(b.name) : undefined,
          kind: b.kind ? String(b.kind) : undefined,
          title: b.title ? String(b.title) : undefined,
          body_md: b.body_md != null ? String(b.body_md) : undefined,
          provenance: b.provenance ? String(b.provenance) : undefined,
          occurred_at: b.occurred_at ? String(b.occurred_at) : undefined,
        };
      } }],
  },
  handler: async (input: SourceSaveInput, user: LivelyUser, ctx?: CapabilityCtx) => {
    // #1442 짧은 메타 필드 조정 — store 에 넘기기 전에. 조정 보고(capped)는 응답에 실어 호출자가 알게 한다.
    const capped = applySoftCaps("source_save", input, CAPS);
    // 공개범위(#1291) — 기존 자료를 고치는 경우만 막는다(신규 저장은 그대로). 지식 저장과 같은 규율.
    if (input.id) await assertSourceVisible(input.id, ctx?.viewer ?? null);
    const writeCtx = { actor: ctx?.actor ?? user?.userId ?? null, source: ctx?.source ?? "web" };
    const source = await upsertSource(input, writeCtx);
    if (!input.id) {
      const { publishSourceCollected } = await import("../apps/product-events.js");
      await publishSourceCollected(Number(source.id), { user });
    }
    return { source, ...capped };
  },
};

const sourceLinkKnowledgeInput = {
  name: z.string().min(1).max(64).describe("지식 이름"),
  source_id: z.number().int().positive(),
  relation: z.enum(["derived_from", "cites"]).default("derived_from"),
  unlink: z.boolean().optional(),
};
type SourceLinkKnowledgeInput = z.infer<z.ZodObject<typeof sourceLinkKnowledgeInput>>;
const sourceLinkKnowledge: Capability = {
  name: "source_link_knowledge",
  title: "자료↔지식 인용",
  description: "지식이 어느 자료에서 파생됐는지 잇는다(derived_from=증류 | cites=참조). 또는 unlink=true 로 해제. 카파시 source→wiki citation. "
    + "**증류(새 지식 저장)는 이 도구 대신 knowledge_save 의 derived_from 에 자료 id 를 실어라** — 저장과 연결이 한 번에 돼 연결을 빠뜨릴 수 없다(#4824). "
    + "derived_from 으로 잠긴 자료(볼 수 있는 사람만)를 이으면 지식도 그 사람들만 보게 된다 — **이미 더 넓게 보이던 지식이면 지금 보던 사람이 못 보게 된다**(내용이 이미 들어갔을 수 있어 닫는 쪽으로 좁힌다 · 응답의 visibility.narrowed). "
    + "그러니 잠긴 자료의 내용을 기존 지식에 합치지 말고 새 지식으로 따로 써라 — knowledge_save(derived_from) 로 저장하면 내용을 쓰기 전에 서버가 판정해 막아 준다. "
    + "증류 배치는 이번 판에 고치지 않은 지식에 잠긴 자료를 이을 수 없다(409). 단순 참고라면 relation=cites(공개범위를 안 바꾼다) — 다만 잠긴 자료를 더 넓게 보이는 지식에서 cites 로 잇는 것도 거절된다(409).",
  scope: "memory",
  input: sourceLinkKnowledgeInput,
  expose: {
    mcp: true,
    rest: [{ method: "POST", paths: ["/api/ui/sources/:id/knowledge"],
      parse: (req) => {
        const b = (req.body ?? {}) as Record<string, unknown>;
        const name = String(b.name ?? "").trim();
        if (!name) throw new HttpError(400, "name(지식 이름)이 필요합니다");
        return {
          name, source_id: Number(req.params?.id),
          relation: b.relation ? String(b.relation) : "derived_from",
          unlink: b.unlink === true,
        };
      } }],
  },
  handler: async (input: SourceLinkKnowledgeInput, user: LivelyUser, ctx?: CapabilityCtx) => {
    // 인용은 **양 끝**을 본다 — 한쪽만 보면 안 보이는 자료/지식에 인용을 꽂아 두고 상대 화면의 목록에서
    //  그 제목을 읽는 우회로가 열린다(knowledge_link 의 양끝 판정과 동형).
    const viewer = ctx?.viewer ?? null;
    await assertSourceVisible(input.source_id, viewer);
    if (viewer !== null && input.name && !(await canSeeKnowledge(String(input.name), viewer))) {
      throw new HttpError(404, `지식 '${input.name}' 없음`);
    }
    const writeCtx = { actor: ctx?.actor ?? user?.userId ?? null, source: ctx?.source ?? "web" };
    if (input.unlink) { await unlinkKnowledgeSource(input.name, input.source_id, input.relation, writeCtx); return { unlinked: true }; }
    //  #4824 — derived_from 은 연결·판정·맞추기가 한 트랜잭션이다. 단독 연결은 좁힌다(닫히는 쪽) — 증류 배치는 그 판에 쓴
    //   지식만 좁힐 수 있다(아니면 409, HttpError 그대로 나간다). 잠긴 자료로의 cites 는 더 넓은 지식에서 409.
    const batch = input.relation === "derived_from" ? await sessionTaskRules(ctx?.session) : null;
    const r = await linkKnowledgeSource(input.name, input.source_id, input.relation, writeCtx, { batchSince: batch?.rules.save?.narrowOwnOnly ? batch.since : null, viewer });
    //  #1631 — 이 자료에서 파생된 지식이 이미 있으면 그 사실을 **응답에 실어** 알린다(막지는 않는다).
    //   증류 세션이 그 자리에서 «합칠까 그대로 둘까» 를 정할 수 있어야 중복이 조용히 쌓이지 않는다.
    const visibility = r.derived?.changed
      ? { visibility: {
          level: r.derived.visibility, audience: r.derived.audience, ...(r.derived.empty ? { empty: true } : {}),
          ...(r.derived.narrowed ? { narrowed: true, note: "잠긴 자료의 파생이라 이 지식을 그 자료를 볼 수 있는 사람만 보도록 좁혔습니다 — 지금까지 보던 사람 일부가 못 보게 됐습니다. 잠긴 자료의 내용은 다음부터 knowledge_save(derived_from) 로 새 지식에 따로 쓰세요." } : {}),
        } }
      : {};
    return r.dupNote ? { linked: true, ...visibility, warning: r.dupNote } : { linked: true, ...visibility };
  },
};

const sourceDeleteInput = { id: z.number().int().positive() };
type SourceDeleteInput = z.infer<z.ZodObject<typeof sourceDeleteInput>>;
const sourceDelete: Capability = {
  name: "source_delete",
  title: "자료 삭제",
  description: "자료를 삭제한다(감사 스냅샷 보존, knowledge_source 인용은 CASCADE 정리·지식은 생존). ⚠ 사람이 정한다 — AI 가 스스로 부르면 403. 에이전트가 메신저의 1:1 대화에서 부르면 부탁한 사람에게 확인 단추가 가고, 정해 둔 업무에서 부르면 책임자의 판정함에 남는다. 허락하면 지워진다.",
  scope: "memory",
  input: sourceDeleteInput,
  expose: {
    mcp: true,
    rest: [{ method: "POST", paths: ["/api/ui/sources/:id/delete"],
      parse: (req) => ({ id: Number(req.params?.id) }) }],
  },
  handler: async (input: SourceDeleteInput, user: LivelyUser, ctx?: CapabilityCtx) => {
    if (ctx?.source === "mcp" && !ctx.confirmed) throw new HttpError(403, "자료 삭제는 사람(웹)만 가능합니다 — 에이전트는 거부됩니다");
    await assertSourceVisible(input.id, ctx?.viewer ?? null);   // 공개범위(#1291) — 안 보이는 자료는 지울 수도 없다
    const writeCtx = { actor: ctx?.actor ?? user?.userId ?? null, source: ctx?.source ?? "web" };
    const before = await deleteSource(input.id, writeCtx);
    return { deleted: true, id: input.id, title: (before as any)?.title ?? null };
  },
};

// distill 대상 — 아직 지식으로 증류 안 된 자료(knowledge_source 링크 없는 것). distill 세션이 지식화 대상 조회(#541).
const sourceUndistilledInput = { limit: z.number().int().positive().max(500).optional() };
type SourceUndistilledInput = z.infer<z.ZodObject<typeof sourceUndistilledInput>>;
const sourceUndistilled: Capability = {
  name: "source_undistilled",
  title: "미증류 자료 목록",
  description:
    "아직 지식으로 증류되지 않은 자료(knowledge_source 링크가 없는 것)를 최근순으로 조회한다 — distill 세션이 지식화 대상을 가져올 때 쓴다. AI 세션이 만든 그림은 증류 대상이 아니라 나오지 않는다. 본문 미포함(source_get 으로 전문). 지식화(source_link_knowledge)하면 다음 조회에서 빠진다.",
  scope: "memory",
  input: sourceUndistilledInput,
  expose: {
    mcp: true,
    rest: [{ method: "GET", paths: ["/api/ui/sources/undistilled"],
      parse: (req) => {
        const query = (req.query ?? {}) as Record<string, unknown>;
        return { limit: query.limit ? Number(query.limit) : undefined };
      } }],
  },
  handler: async (input: SourceUndistilledInput, _user: LivelyUser, ctx?: CapabilityCtx) => ({ entries: await withLocalTime(await listUndistilledSources(input.limit, ctx?.viewer ?? null)) }),
};

// 바이너리 자료([BINARY] 스텁 — PDF·이미지 등)의 원본을 on-demand 로 임시경로에 받아 돌려준다(#541). distill 세션이
//  Read(Claude 네이티브 PDF·이미지 파싱)해 내용 확보. 커넥터가 sync 시 전량 저장(eager)하지 않아 스토리지 절약 —
//  distill 이 볼 가치 있다고 판단한 것만 이 도구로 페치. 삭제/이동/미지원이면 에러(→ 그 자료 skip).
const sourceArtifactInput = {
  source_id: z.number().int().positive(),
  preview: z.boolean().optional().describe("true 면 PNG·JPEG·HEIC 를 긴 변 768px 로 줄인 JPEG 로 준다 — 파일명으로 값어치를 모르는 사진을 싸게 한 번 볼 때. 내용을 읽으려면 preview 없이 다시 부른다"),
};
type SourceArtifactInput = z.infer<z.ZodObject<typeof sourceArtifactInput>>;
const sourceArtifact: Capability = {
  name: "source_artifact",
  mutates: false, // 읽기전용(#1007): MCP전용 읽기 — 자료 원본을 임시경로에 받아 경로 반환(스토어 쓰기 없음). 파생 신호 부재라 명시.
  title: "자료 원본(on-demand)",
  description:
    "바이너리 자료([BINARY] 스텁 — PDF·이미지 등)의 원본을 커넥터에서 on-demand 로 내려받아 짧은 TTL 임시경로에 저장하고 그 경로를 돌려준다({path,mime,bytes,expires_at}). distill 세션이 이 경로를 Read(Claude 가 PDF·이미지를 네이티브 파싱, 한글까지)해 실제 내용을 확보한다. 원본이 삭제/이동/권한상실이면 unavailable 에러(→ 그 자료 skip). 연결이 끊겼거나 내려받다 실패하면 그 까닭을 담은 에러다(다시 부르지 말고 그 자료 skip). HEIC 는 JPEG 로 바꿔 준다. 저장은 transient(수 시간 GC) — 커넥터 무관 공용(slack/gdrive/…).",
  scope: "memory",
  input: sourceArtifactInput,
  expose: { mcp: true, rest: false }, // 같은 입력의 API는 등록할 때 생긴다. 서버 내 경로만 반환(같은 호스트의 distill 세션이 Read).
  handler: async (input: SourceArtifactInput, user: LivelyUser, ctx?: CapabilityCtx) => {
    // 공개범위(#1291) — 여기가 **원본 바이트가 디스크로 나가는** 자리다(세션이 그 경로를 Read 한다).
    //  목록·상세를 막아도 이 경로가 열려 있으면 id 만 알면 원본을 통째로 빼낼 수 있다.
    await assertSourceInAppContext(input.source_id, ctx?.viewer ?? null, user, ctx, "source_artifact");   // #5100 앱 맥락 범위 — 같은 까닭
    await assertSourceVisible(input.source_id, ctx?.viewer ?? null);
    const { materializeSourceArtifact } = await import("../v6/source-artifact.js");
    return await materializeSourceArtifact(input.source_id, { preview: input.preview });
  },
};

// 출처 나무(#2423) — 자료 앱 왼쪽 나무 한 벌. 가지 = 출처 × 그 안의 자리(채널·폴더·저장소).
const sourceTree: Capability = {
  name: "source_tree",
  mutates: false,
  title: "자료 출처 나무",
  description:
    "자료를 «어디서 왔나» 로 접은 집계 — 출처(external_system, 'authored'=사람이 적어 둔 것) × 그 안의 자리(채널·폴더·저장소)마다 " +
    "자료 수·지식이 붙은 수·마지막으로 들어온 때. 가지마다 들어온 길(group: uploaded·collected·made_ai·made_note)이 실리고, " +
    "uploaders 는 올린 자료를 올린 사람(fields.author_name)별로 센 수다. 자료 앱의 왼쪽 나무가 이 한 번의 조회로 선다. 공개범위가 걸린 자료는 건수에도 안 잡힌다.",
  scope: "memory",
  input: {},
  expose: {
    mcp: true,
    rest: [{ method: "GET", paths: ["/api/ui/sources/tree"], parse: () => ({}) }],
  },
  handler: async (_input: unknown, _user: LivelyUser, ctx?: CapabilityCtx) => {
    const viewer = ctx?.viewer ?? null;
    const [nodes, uploaders] = await Promise.all([listSourceTree(viewer), listSourceUploaders(viewer)]);
    return { nodes, uploaders };
  },
};

// ⚠ REST 순서: sourceUndistilled(/sources/undistilled)·sourceTree(/sources/tree) 는 sourceGet(/sources/:id) 보다
//  **먼저** 마운트되어야 그 이름이 :id 로 먹히지 않는다(구체 경로 우선). sourceGet(/sources/:id)·sourceList(/sources) 는
//  세그먼트 수로 구분. POST 들(/sources, /sources/:id/knowledge, /sources/:id/delete)도 상호 구분.
// 휴지통의 파일 자료(#3778) — 프로젝트 파일을 지워 숨김 보관 자리로 옮겨 둔 자료들. 휴지통 「자료」 탭의 재료(화면 전용).
//  ⚠ 경로를 /api/ui/sources/… 아래에 두지 않는다 — `/api/ui/sources/:id`(source_get)가 먼저 잡아 id='trash' 로 읽는다.
//  되살리기·완전 삭제는 파일을 옮겨야 해서 프로젝트 라우트(POST /v6/projects/:id/file-trash/restore|purge)에 있다.
const sourceTrashList: Capability = {
  name: "source_trash_list",
  title: "휴지통의 파일 자료",
  description: "열람할 수 있는 휴지통 파일의 이름과 크기, 프로젝트를 확인한다. 도구에는 파일 경로와 본문을 싣지 않는다.",
  scope: "memory",
  input: { limit: z.number().int().min(1).max(500).optional() },
  expose: {
    mcp: true,
    rest: [{ method: "GET", paths: ["/api/ui/source-trash"],
      parse: (req) => ({ limit: req.query?.limit ? Number(req.query.limit) : undefined }) }],
  },
  handler: async (input: { limit?: number }, _user: LivelyUser, ctx?: CapabilityCtx) => {
    const rows = await listTrashedFileSources(ctx?.viewer, input.limit, personalRootMember(_user));
    return {
      entries: rows.map((r) => {
        const f = (r.fields ?? {}) as Record<string, unknown>;
        const t = (f.trash ?? {}) as Record<string, unknown>;
        if (ctx?.source==="mcp") {
          const display=String(r.title || r.name || f.path || "").split(/[\\/]/).pop();
          return { id:Number(r.id),title:display || "파일",bytes:Number(f.bytes??0)||0,
            project_id:Number(t.project_id??0)||null,at:String(t.at??r.updated_at??""),has_knowledge:!!r.has_knowledge };
        }
        return {
          id: Number(r.id), title: (r.title as string) || (r.name as string) || String(f.path ?? ""),
          path: String(f.path ?? ""), ext: String(f.ext ?? ""), bytes: Number(f.bytes ?? 0) || 0,
          project_id: Number(t.project_id ?? 0) || null, at: String(t.at ?? r.updated_at ?? ""), by: (t.by as string) ?? null,
          //  어느 폴더에서 버렸나 — 'personal'·'shared'·'project'(옛 도장은 project). 화면이 되살리기·완전 삭제를 그 폴더의 길로 부른다.
          root: typeof t.root === "string" && t.root ? String(t.root).split(":")[0] : "project",
          has_knowledge: !!r.has_knowledge,
        };
      }),
    };
  },
};

export const sourceCapabilities: Capability[] = [
  sourceList, sourceUndistilled, sourceTree, sourceGet, sourceSave, sourceLinkKnowledge, sourceDelete, sourceArtifact, sourceTrashList,
];
