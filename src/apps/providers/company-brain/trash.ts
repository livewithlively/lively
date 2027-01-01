import type { RecoveryPlan } from "../../recovery.js";

export const knowledgeTrash = {
  archive:"brain_recovery", root:"knowledge", key:"name", label:"지식",
  links:[
    ["activity_knowledge","활동","name"],
    ["knowledge_category","분류","name"],
    ["knowledge_comment","댓글","name"],
    ["knowledge_link","관련 지식","from_name","to_name"],
    ["knowledge_list_grant","목록별 공개 범위","name"],
    ["knowledge_member","구성원별 공개 범위","name"],
    ["knowledge_publication","발행 이력","name"],
    ["knowledge_source","인용","name"],
    ["project_knowledge","프로젝트","name"],
  ],
  nested:[["knowledge_comment_reaction","댓글 반응","comment_id","knowledge_comment"]],
  references:[],
  restore: async (before,ctx)=>(await import("../../../v6/knowledge-store.js")).restoreKnowledge(before,ctx),
} as const satisfies RecoveryPlan;

export const sourceTrash = {
  archive:"brain_recovery", root:"source", key:"id", label:"자료",
  links:[
    ["collect_unit_source","수집 범위","source_id"],
    ["knowledge_source","인용","source_id"],
    ["org_distill_trouble","증류 기록","source_id"],
    ["source_member","공개 범위","source_id"],
  ],
  nested:[],
  references:[
    ["belief_evidence","판단 근거","source_id"], ["decision","결정","source_id"],
    ["decision_ref","결정의 참조","source_id"],
  ],
  restore: async (before,ctx)=>(await import("../../../v6/source-store.js")).restoreSource(before,ctx),
} as const satisfies RecoveryPlan;

export const categoryTrash = {
  archive:"brain_recovery", root:"category", key:"id", label:"분류",
  links:[
    ["category_edge","분류 관계","from_category_id","to_category_id"],
    ["category_feed","관련 소식","category_id"],
    ["category_repo","저장소","category_id"],
    ["debt_finding","개선 사항","category_id"],
    ["knowledge_category","지식","category_id"],
    ["mapping","연결 기록","category_id"],
    ["project_category","프로젝트","category_id"],
  ],
  nested:[],
  references:[["belief","판단 근거","category_id"],["project_list","프로젝트 목록","category_id"]],
  restore: async (before,ctx)=>(await import("../../../v6/category-store.js")).restoreCategory(before,ctx),
} as const satisfies RecoveryPlan;
