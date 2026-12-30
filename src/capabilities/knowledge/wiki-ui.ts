// 보이는 지식에만 의견과 반응을 남긴다. 화면 표시 설정과 댓글의 호출 권한을 따로 둔다.
import { requestOnce, parseRequestKey } from "../request-once.js";
import { z } from "zod";
import { HttpError } from "../rest-util.js";
import type { Capability, CapabilityCtx } from "../types.js";
import type { LivelyUser } from "../../context.js";
import { getKnowledgeViewConfig, setKnowledgeViewConfig } from "../../v6/knowledge-view-config-store.js";
import {
  postKnowledgeComment, getKnowledgeCommentFeed, toggleKnowledgeCommentReaction, knowledgeNameOfComment,
} from "../../v6/knowledge-comment-store.js";
import { setKnowledgePropsUi } from "../../v6/knowledge-store.js";
import { assertKnowledgeAnnotatable, assertKnowledgeVisible, assertKnowledgeWritable } from "./shared.js";
import { canSeeKnowledge } from "../../v6/visibility.js";
import { assertNoContentSecrets } from "../content-secrets.js";

// ════════ #592 지식/위키 UI — 전역 뷰 설정·속성 오버라이드·댓글·트리 이동(REST 계약 §2). ════════

// 전역 뷰 설정 조회 — { hidden_props } 만(계약 고정). 프론트가 카탈로그 전체 − hidden_props 로 기본 노출 계산.
export const knowledgeViewGet: Capability = {
  name: "knowledge_view_get",
  title: "지식 뷰 설정 조회",
  description: "지식 속성 패널의 전역 기본 숨김 키(hidden_props)를 반환한다. 항목 단위 오버라이드는 knowledge.props_ui(knowledge_get 응답).",
  scope: "memory",
  input: {},
  expose: {
    mcp: false,
    rest: [{ method: "GET", paths: ["/api/ui/knowledge-view-config"], parse: () => ({}) }],
  },
  handler: async () => ({ hidden_props: (await getKnowledgeViewConfig()).hidden_props }),
};

// 전역 뷰 설정 저장 — 전체 배열 교체(부분 병합 아님 — 팝오버가 전체 상태를 들고 있다). 감사 org_content_audit.
const knowledgeViewSetInput = { hidden_props: z.array(z.string().min(1).max(64)).max(64) };
type KnowledgeViewSetInput = z.infer<z.ZodObject<typeof knowledgeViewSetInput>>;
export const knowledgeViewSet: Capability = {
  name: "knowledge_view_set",
  title: "지식 뷰 설정 저장",
  description: "지식 속성 패널의 전역 기본 숨김 키(hidden_props)를 저장한다(전체 교체·감사 기록). 웹 전용.",
  scope: "memory",
  input: knowledgeViewSetInput,
  expose: {
    mcp: false,
    rest: [{ method: "POST", paths: ["/api/ui/knowledge-view-config"],
      parse: (req) => {
        const b = (req.body ?? {}) as Record<string, unknown>;
        const v = b.hidden_props;
        if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) {
          throw new HttpError(400, "hidden_props 는 문자열 배열이어야 합니다");
        }
        if (v.length > 64) throw new HttpError(400, "hidden_props 는 최대 64키까지 허용됩니다");
        return { hidden_props: v };
      } }],
  },
  handler: async (input: KnowledgeViewSetInput, user: LivelyUser, ctx?: CapabilityCtx) => {
    const writeCtx = { actor: ctx?.actor ?? user?.userId ?? null, source: ctx?.source ?? "web" };
    return { hidden_props: (await setKnowledgeViewConfig(input.hidden_props, writeCtx)).hidden_props };
  },
};

// 지식 댓글 반응 토글 — {emoji}. 갱신된 emoji별 집계 반환(task_comment_reaction_v6 동형).
const knowledgeCommentReactionInput = {
  id: z.number().int().positive(), emoji: z.string().trim().min(1).max(16),
  active: z.boolean().optional().describe("반응을 남기려면 true, 지우려면 false를 지정합니다."),
};
type KnowledgeCommentReactionInput = z.infer<z.ZodObject<typeof knowledgeCommentReactionInput>>;
export const knowledgeCommentReaction: Capability = {
  name: "knowledge_comment_reaction",
  title: "지식 댓글 반응",
  description: "열람할 수 있는 글의 댓글에 반응을 남기거나 지운다. active를 지정해 다시 호출해도 같은 상태를 유지한다.",
  scope: "memory",
  input: knowledgeCommentReactionInput,
  expose: {
    mcp: true,
    rest: [{ method: "POST", paths: ["/api/ui/knowledge-comments/:id/reactions"],
      parse: (req) => {
        const id = Number(req.params?.id);
        if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, "id 형식이 잘못되었습니다");
        const e = String(((req.body ?? {}) as Record<string, unknown>).emoji ?? "").trim();
        if (!e) throw new HttpError(400, "emoji 가 필요합니다");
        const active=(req.body as {active?:unknown}|undefined)?.active;
        if(active!==undefined && typeof active!=="boolean") throw new HttpError(400,"반응 여부를 확인해 주세요.");
        return { id, emoji: e,active };
      } }],
  },
  handler: async (input: KnowledgeCommentReactionInput, user: LivelyUser, ctx?: CapabilityCtx) => {
    // 공개범위(#1291) — 반응은 댓글 id 로만 들어온다. 그 댓글이 달린 문서를 볼 수 있어야 한다
    //  (안 보이는 문서에 반응을 남기면 그 문서 화면의 작성자에게 내 존재가 드러나고, 응답 집계도 새어 나간다).
    const viewer = ctx?.viewer ?? null;
    //  없는 댓글 · 못 보는 문서의 댓글은 같은 «댓글 없음»(#5100) — 요청엔 댓글 번호뿐이라, 문서 이름을 싣는 글(«지식 '<이름>' 없음»)은 번호만으로
    //   그 이름을 알려 주고, 없는 번호만 FK 오류(500)로 갈라지면 «숨은 문서의 댓글 번호가 있다» 가 드러난다.
    const name = await knowledgeNameOfComment(input.id);
    if (name === undefined || (viewer !== null && !(await canSeeKnowledge(name, viewer)))) throw new HttpError(404, "댓글 없음");
    if(ctx?.source==="mcp" && typeof input.active!=="boolean") throw new HttpError(400,"남기려면 active를 true로, 지우려면 false로 정해 주세요.");
    return { reactions: await toggleKnowledgeCommentReaction(input.id, input.emoji, ctx?.actor ?? user?.userId ?? "",input.active) };
  },
};

// 항목 단위 속성 노출 오버라이드 — props_ui 부분 병합(키 null=제거). version·updated_at 불변(뷰 설정은 내용 아님).
//  observed(미러) 지식에도 허용 — props_ui 는 fields 밖 별도 컬럼이라 재싱크에 생존(#592 §0).
const knowledgePropsUiInput = {
  name: z.string().min(1).max(64),
  show: z.array(z.string().min(1).max(64)).max(64).nullable().optional(),
  hide: z.array(z.string().min(1).max(64)).max(64).nullable().optional(),
  full_width: z.boolean().nullable().optional(),
  // #657 페이지 꾸미기 — icon=이모지(짧은 문자열), cover=프리셋 키(grad:N|#hex) 또는 이미지 URL.
  icon: z.string().min(1).max(80).nullable().optional(),
  cover: z.string().min(1).max(500).nullable().optional(),
};
type KnowledgePropsUiInput = z.infer<z.ZodObject<typeof knowledgePropsUiInput>>;
export const knowledgePropsUi: Capability = {
  name: "knowledge_props_ui",
  title: "지식 속성 노출 설정",
  description: "지식 1건의 속성 노출 오버라이드(props_ui: show/hide/full_width)와 페이지 꾸미기(icon/cover, #657)를 부분 병합 저장한다(키에 null 을 주면 제거). 웹 전용.",
  scope: "memory",
  input: knowledgePropsUiInput,
  expose: {
    mcp: false,
    rest: [{ method: "POST", paths: ["/api/ui/knowledge/:name/props-ui"],
      parse: (req) => {
        const b = (req.body ?? {}) as Record<string, unknown>;
        const out: Record<string, unknown> = { name: String(req.params?.name ?? "") };
        // 부재(미전송)≠null(키 제거) 3상 구분 — 'in' 프로브로만 채운다(undefined 로 덮으면 스토어가 미변경 처리).
        for (const k of ["show", "hide"] as const) {
          if (!(k in b)) continue;
          const v = b[k];
          if (v === null) { out[k] = null; continue; }
          if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) {
            throw new HttpError(400, `${k} 는 문자열 배열(또는 null=제거)이어야 합니다`);
          }
          out[k] = (v as string[]).map((s) => s.trim()).filter(Boolean).slice(0, 64);
        }
        if ("full_width" in b) {
          if (b.full_width !== null && typeof b.full_width !== "boolean") {
            throw new HttpError(400, "full_width 는 boolean(또는 null=제거)이어야 합니다");
          }
          out.full_width = b.full_width;
        }
        // #657 icon/cover — 문자열(설정) 또는 null(제거). 길이 상한은 zod(max 80/500)가 최종 방어.
        for (const k of ["icon", "cover"] as const) {
          if (!(k in b)) continue;
          const v = b[k];
          if (v === null) { out[k] = null; continue; }
          if (typeof v !== "string" || !v.trim()) throw new HttpError(400, `${k} 는 문자열(또는 null=제거)이어야 합니다`);
          out[k] = v.trim();
        }
        return out;
      } }],
  },
  handler: async (input: KnowledgePropsUiInput, user: LivelyUser, ctx?: CapabilityCtx) => {
    await assertKnowledgeWritable(input.name, ctx?.viewer ?? null, user);
    const writeCtx = { actor: ctx?.actor ?? user?.userId ?? null, source: ctx?.source ?? "web" };
    return { props_ui: await setKnowledgePropsUi(input.name, { show: input.show, hide: input.hide, full_width: input.full_width, icon: input.icon, cover: input.cover }, writeCtx) };
  },
};

// 지식 댓글 피드 조회 — 댓글+반응만(시스템 이벤트 병합 없음, getTaskFeed 와 다른 점). 웹 문서 하단 댓글 섹션 소비.
const knowledgeCommentsInput = { name: z.string().min(1).max(64) };
type KnowledgeCommentsInput = z.infer<z.ZodObject<typeof knowledgeCommentsInput>>;
export const knowledgeComments: Capability = {
  name: "knowledge_comments",
  title: "지식 댓글 피드",
  description: "열람할 수 있는 글의 댓글과 반응, 작성자를 확인한다.",
  scope: "memory",
  input: knowledgeCommentsInput,
  expose: {
    mcp: true,
    rest: [{ method: "GET", paths: ["/api/ui/knowledge/:name/comments"],
      parse: (req) => ({ name: String(req.params?.name ?? "") }) }],
  },
  handler: async (input: KnowledgeCommentsInput, user: LivelyUser, ctx?: CapabilityCtx) => {
    await assertKnowledgeVisible(input.name, ctx?.viewer ?? null);   // 공개범위(#1291) — 댓글도 그 문서의 내용이다
    return { feed: await getKnowledgeCommentFeed(input.name, ctx?.actor ?? user?.userId ?? null) };
  },
};

// 지식 댓글 작성 — {text, parent_id?(1단계 스레드)}. 작성 후 갱신된 피드 반환(task_comment_v6 동형).
const knowledgeCommentPostInput = {
  name: z.string().min(1).max(64),
  text: z.string().trim().min(1),
  request_id:z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/).optional().describe("새 댓글마다 한 번 정하는 요청 번호입니다."),
  parent_id: z.number().int().positive().nullable().optional(),
};
type KnowledgeCommentPostInput = z.infer<z.ZodObject<typeof knowledgeCommentPostInput>>;
export const knowledgeCommentPost: Capability = {
  name: "knowledge_comment_post",
  title: "지식 댓글 작성",
  description: "지식에 댓글이나 답글을 남긴다. 요청마다 request_id를 정하고, 같은 요청을 다시 보낼 때는 같은 번호를 쓴다.",
  scope: "memory",
  input: knowledgeCommentPostInput,
  expose: {
    mcp: true,
    rest: [{ method: "POST", paths: ["/api/ui/knowledge/:name/comments"],
      parse: (req) => {
        const b = (req.body ?? {}) as Record<string, unknown>;
        const text = String(b.text ?? "").trim();
        if (!text) throw new HttpError(400, "댓글 내용이 필요합니다");
        const pid = b.parent_id != null ? Number(b.parent_id) : null;
        if (pid != null && (!Number.isInteger(pid) || pid <= 0)) throw new HttpError(400, "parent_id 형식이 잘못되었습니다");
        return { name: String(req.params?.name ?? ""), text, parent_id: pid || null,request_id:parseRequestKey(b.request_id) };
      } }],
  },
  handler: async (input: KnowledgeCommentPostInput, user: LivelyUser, ctx?: CapabilityCtx) => {
    assertNoContentSecrets(input);   // #4501 평문 시크릿 차단
    await assertKnowledgeAnnotatable(input.name, ctx?.viewer ?? null);   // 댓글은 문서를 바꾸지 않는다 — 주입 문구에도 구성원이 단다(#5801)
    const writeCtx = { actor: ctx?.actor ?? user?.userId ?? null, source: ctx?.source ?? "web" };
    const sent=parseRequestKey(ctx?.requestKey), supplied=parseRequestKey(input.request_id);
    if(sent && supplied && sent!==supplied) throw new HttpError(400,"요청 번호를 하나로 맞춰 주세요.");
    if(ctx?.source==="mcp" && !supplied && !sent) throw new HttpError(400,"댓글에 request_id를 지정해 주세요.");
    const save=async()=>({feed:await postKnowledgeComment(input.name,input.text,writeCtx,input.parent_id??null)});
    // 헤더 또는 MCP 메타데이터의 요청 번호는 어댑터에서 이미 점유했다.
    return sent ? save() : requestOnce("knowledge_comment_post",user,
      {name:input.name,text:input.text,parent_id:input.parent_id??null},supplied,save);
  },
};

// 정적 REST 경로(/knowledge-view-config · /knowledge-comments/:id/reactions) — /knowledge/:name 계열보다 먼저.
export const wikiUiStaticCapabilities: Capability[] = [
  knowledgeViewGet, knowledgeViewSet, knowledgeCommentReaction,
];
// /knowledge/:name 하위(props-ui · comments).
export const wikiUiNamedCapabilities: Capability[] = [
  knowledgePropsUi, knowledgeComments, knowledgeCommentPost,
];
