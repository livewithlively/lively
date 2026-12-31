// ── AGENTS.md 생성 — 프로젝트 digest(자동) + 규칙(사람). 공유 폴더에 쓰며 동기화로 각 PC 에 전달. ──
//  ⚠ 레포 '경로'는 절대 넣지 않는다(머신마다 달라). 여기엔 이름·메타·태스크 인덱스·조회 key + 코드 확보 '방법'(툴)만 —
//   경로는 그 머신에서 lively_local_repo_worktree 가 해석한다(codeWorkSection).
//  호출처: (1) project-routes 의 매니페스트/규칙 엔드포인트, (2) projects-v6 캐퍼빌리티(생성·상태·팀원·레포·카테고리 변경 직후).
//  저장소(store)를 주면 그대로 쓰고, 안 주면 프로젝트 folder 를 해결(없으면 물리 폴더 생성)해 만든 사람 권한으로 연다.
//  ★ #4064 — AGENTS.md·CLAUDE.md 는 **일반 파일과 같은 자리**에 산다(project-storage). 매니지드에선 그 자리가 세션이
//   일하는 멤버 저장소라, 세션이 직접 만든 AGENTS.md·CLAUDE.md 를 만날 수 있다 — 사람이 쓴 내용은 덮지 않는다(readRules·CLAUDE.md 절).
import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  getProject as getProjectV6, setProjectFolder,
  upsertProjectFolderBinding, SHARED_BINDING_MEMBER,
} from "./project-store.js";
import { createProjectFolder, grantSharedGroupWrite } from "../project/project-fs.js";
import { projectStorage, ownsAgentsMd, type ProjectStorage } from "../project/project-storage.js";
import { tenantSlug } from "../terminal/catalog.js";
import {
  RULES_MARK, RULES_PLACEHOLDER, pickRules, nextClaudeMd, agentsMdHeader, type RulesSource,
} from "./agents-md-rules.js";
// 폴더 바인딩의 환경 id — 박스(게이트웨이 호스트)는 'central'(CENTRAL_NODE_ID 와 같은 어휘). 노드 스케줄러를
//  import 하면 registry/WS 체인이 딸려 와 순환 위험이 있어, 이 leaf 에서는 리터럴로 둔다(값은 한 낱말·불변).
const CENTRAL_NODE = "central";

// 프로젝트 마무리(close-out) 루틴 — 모든 프로젝트 공통이라 digest(자동 섹션)에 박는다. 프로젝트 폴더에서만 노출돼
//  '플젝 세션일 때만' 보이고(플젝 밖 0비용), 전역 always 주입의 과주입·미작동(라이브 템플릿 ${rules} 부재)을 피한다.
//  단일출처: 절차·인자는 project-closeout 스킬 본문에만 두고, 여기엔 흐름 한 줄 + 스킬 트리거만 — 드리프트 표면 제거(#334 후속).
//  closeout 은 #878 에서 지식→스킬로 이동(진화전파·발견성 정밀화). done 순간은 프로젝트 세션(=이 AGENTS.md 가 뜨는 그 세션)이라
//  여기서 스킬을 가리키는 게 정확한 타겟 발견 경로다(전역 WIKI 인덱스·벡터회수보다 노이즈 적음).
const CLOSEOUT_SECTION = [
  "## 마무리 (이 프로젝트를 끝낼 때 — done 처리 전후)",
  "본문 보강(원문유지·append) → 산출/필요지식 연결 → 태스크·프로젝트 `done` → 범위 밖 후속은 **사용자에게 물어** 새 프로젝트로.",
  "절차·최신 인자(MCP `list_id`/`follow_up` 등)는 **`project-closeout` 스킬**을 따른다(마무리·done 처리 시 이 스킬을 invoke).",
].join("\n");

// 세션 = 태스크(#4084) — 프로젝트의 세션은 각자 태스크 하나를 맡는다(v6/session-task.ts). 태스크를 만드는 일은 서버가
//  하드하게 하므로(이름짓기 · 태스크에서 열기) 모델에게 남는 일은 **끝났을 때 완료로 바꾸는 것** 하나다. 그 한 줄이
//  프로젝트 세션에서 늘 보이도록 digest 에 박는다 — 훅(DB)이 아니라 여기 두는 이유: 이 절이 가리키는 툴(session_task)은
//  게이트웨이 빌드에 있으므로 **같은 배포로** 켜져야 한다(훅만 먼저 살면 없는 툴을 부르라고 시킨다 — #2031 교훈).
const SESSION_TASK_RULE = [
  "## 세션 = 태스크",
  "이 프로젝트의 세션은 각자 **태스크 하나**를 맡는다 — 세션이 이름을 지으면 서버가 그 이름으로 만들고, 사람이 태스크에서 연 세션은 그 태스크를 맡는다.",
  "내 세션의 태스크는 `session_task` 로 본다(번호 불필요). 요청받은 일을 끝내면(검증까지) `session_task {status:\"done\"}`(`reason` 에 끝낸 내용 한 줄 — ClickUp 미러면 코멘트로 남는다), 같은 세션에서 후속 작업을 시작하면 `{status:\"in_progress\"}`.",
].join("\n");

// 결과물 파일(#5790) — 세션이 만든 결과물은 **프로젝트 폴더 안에** 둬야 자료가 된다(중앙 세션은 턴 끝 훑기 —
//  ingest/session-outputs.ts, 노드 세션은 project-push 훅). 바탕화면·홈·/tmp 에 둔 파일은 그 사람 작업 공간에만 남아
//  아무도 못 본다(2026-11-24 실측: 홍보물 PNG 가 /home/box_<그 사람>/Desktop 에만 있어 팀이 못 받았다).
//  등록 장치와 **같은 배포로** 켜져야 하므로 훅(DB)이 아니라 digest 에 둔다(SESSION_TASK_RULE 와 같은 이유).
const OUTPUTS_RULE = [
  "## 결과물 파일",
  "사람에게 줄 결과물(문서·이미지·PDF·표 등)은 **이 프로젝트 폴더 안에** 저장한다 — 턴이 끝나면 자동으로 [자료]에 «AI가 만든 파일»로 등록돼 팀이 보고 찾을 수 있다.",
  "바탕화면·홈·/tmp 처럼 이 폴더 밖에 두면 등록되지 않고 다른 사람은 못 본다. 코드·임시 파일은 등록하지 않는다. 결과를 알려 줄 땐 이 폴더 안의 경로로 준다.",
  //  원준 2026-12-06 «요청하지 않는 한 파일을 절대로 url 로 주지 않게» — 웹 주소는 곁칸 웹 칸에 앱을 한 겹 더 띄운다. 턴 끝 훅(file-link-guard)이 강제한다.
  "파일은 **웹 주소(URL·링크)로 주지 않는다** — 경로를 누르면 곁칸 [자료] 뷰어에서 열린다. 웹 주소는 사람이 링크·URL 을 달라고 했을 때만 준다.",
].join("\n");

// 코드 작업 진입 — 프로젝트 세션은 코드가 체크아웃되지 않은 폴더에서 뜬다(#918: 세션 생성이 워크트리를 만들지 않는다).
//  그래서 '코드를 어떻게 확보하나'를 프로젝트 폴더에서 항상 알려준다. 이게 없으면 에이전트가 공유 base 를 ls 로 더듬거나
//  (#906) base 에서 직접 작업하는 사고로 간다 — 발견을 전역 WIKI 인덱스 제목 한 줄의 운에 맡기지 않는다.
//  repos 미연결 프로젝트도 대상이다: 사용자가 레포를 안 붙였을 뿐 코드가 필요할 수 있다(#918 자신이 그 케이스였다).
//  마커(provisioned)를 1순위로 가리키지 않는다 — 명시적 provision 을 한 프로젝트에만 있고(실측 40% 결손), 워크트리가
//  회수돼도 남아 죽은 경로를 가리킬 수 있다. 툴은 이미 뜬 워크트리를 재사용하므로 그냥 툴이 1순위다.
function codeWorkSection(repos: string[]): string[] {
  if (!repos.length) {
    return ["## 코드 작업",
      "이 프로젝트엔 연결된 레포가 없다. 코드가 필요하면 `lively_local_repo_list` 로 이 머신에서 뜰 수 있는 레포 후보를 확인하고, "
      + "`lively_local_repo_worktree {repo}` 로 워크트리를 떠서 그 위에서 작업한다(공유 base 직접작업 금지). 어느 레포인지 애매하면 사용자에게 확인한다.",
      "그 레포가 이 프로젝트의 코드가 맞으면 **`project_set_repos_v6 {id, repos}` 로 연결해 둔다** — 다음 세션이 후보를 다시 고르지 않고 "
      + "여기서 이름을 바로 본다(연결은 전체 교체이므로 기존 목록에 더해서 넘긴다).", ""];
  }
  return ["## 관련 레포 (코드 작업)", ...repos.map((r) => `- ${r}`), "",
    "코드를 만져야 하면 `lively_local_repo_worktree {repo}` 로 **워크트리를 떠서 그 위에서** 작업한다 — cwd 에 격리 브랜치로 몇 초 만에 생긴다.",
    "이 세션이 코드 없는 폴더에서 떠 있는 건 정상이다(워크트리는 세션 생성이 아니라 그 툴이 만든다). 이미 뜬 워크트리가 있으면 툴이 그대로 재사용한다.",
    "공유 base 레포(여러 워크트리의 pristine 부모 — 남의 작업이 체크아웃돼 있을 수 있다)에서 직접 작업·커밋·빌드 금지.", ""];
}

//  길이를 맞출 때 빼는 목록. `project_get_v6` 로 다시 읽을 수 있다. 앞에 적은 것부터 뺀다.
const LISTS = ["tasks", "knowledge", "prior"] as const;
//  목록을 빼고 개요를 줄여도 길 때 빼는 절. 폴더의 AGENTS.md 에 늘 같은 글이 있으므로 사람이 적은 규칙보다 먼저 뺀다.
const METHODS = ["마무리", "세션 = 태스크", "결과물 파일"] as const;
type Part = typeof LISTS[number] | typeof METHODS[number];
/** 빼는 절이 생기기 전까지 남겨 두는 개요의 글자 수. */
const ABOUT_LEAST = 800;

function buildProjectDigest(p: any, dropped: ReadonlySet<Part> = new Set()): string {
  const L: string[] = [];
  const list = (name: Part, heading: string, items: string[]) => {
    if (items.length) L.push(heading, ...(dropped.has(name) ? [`- 글이 길어 목록을 뺐다. \`project_get_v6(${p.id})\` 로 조회한다.`] : items), "");
  };
  L.push(agentsMdHeader(p), "");
  L.push("> 이 파일은 lively 가 자동 생성합니다(아래 '규칙'만 사람이 편집). 상세·최신은 lively MCP 로 조회하세요.", "");
  L.push("## 메타데이터");
  L.push(`- 상태: ${p.status}${p.due_date ? ` · 기한: ${p.due_date}` : ""}`);
  if (Array.isArray(p.members) && p.members.length) L.push(`- 멤버: ${p.members.map((m: any) => m.display_name || m.member_id).join(", ")}`);
  if (Array.isArray(p.categories) && p.categories.length) L.push(`- 카테고리(도메인): ${p.categories.map((c: any) => c.name || c.key).join(", ")}`);
  L.push(`- 전체/최신 조회: \`project_get_v6(${p.id})\` (lively MCP)`, "");
  L.push(...codeWorkSection(Array.isArray(p.repos) ? p.repos : []));
  if (p.description) L.push("## 개요", String(p.description), "");
  // 선행 프로젝트(edges.outgoing — 이 프로젝트가 follow_up 하는 대상, #4876) — «이어받는 일» 을 세션이 처음부터 알고 시작한다.
  //  남긴 지식 전문은 싣지 않는다(드리프트 최소) — 이름·상태만 적고, 산출 지식은 project_get_v6 로 읽게 한다.
  const prior = ((p.edges && p.edges.outgoing) || []).filter((e: any) => e && (e.relation === "follow_up" || e.relation === "supersedes") && e.project_id);
  list("prior", "## 선행 프로젝트 (이 프로젝트가 이어받는 일 — 남긴 지식은 `project_get_v6(<id>)` 의 knowledge.produced)",
    prior.map((e: any) => `- #${e.project_id} ${e.project_name || ""}${e.status ? ` (${e.status})` : ""}`));
  // 필요지식(required) — 이 프로젝트를 진행하기 전에 알아야 할 배경. AI 가 처음부터 무엇을 알아야 하는지 보고 시작한다(전문 X·드리프트 최소 → knowledge_get 포인터). 산출(produced)은 결과물이라 넣지 않는다.
  const reqK = ((p.knowledge && p.knowledge.required) || []) as any[];
  list("knowledge", "## 필요지식 (이 프로젝트를 진행하기 전에 알아야 할 것 — 전문은 knowledge_get)",
    reqK.map((k) => `- ${k.title || k.name} \`knowledge_get('${k.name}')\``));
  const taskLines = (Array.isArray(p.tasks) ? p.tasks : []).flatMap((t: any) => [
    `- [#${t.id}] ${t.name}${t.status ? ` (${t.status})` : ""}`,
    ...(t.subtasks || []).map((c: any) => `  - [#${c.id}] ${c.name}${c.status ? ` (${c.status})` : ""}`)]);
  list("tasks", "## 태스크 인덱스", taskLines.length ? [...taskLines, "- 각 항목 상세: `project_get_v6` 의 tasks 로 id 조회."] : []);
  if (!dropped.has("결과물 파일")) L.push(OUTPUTS_RULE, "");
  if (!dropped.has("세션 = 태스크")) L.push(SESSION_TASK_RULE, "");
  if (!dropped.has("마무리")) L.push(CLOSEOUT_SECTION, "");
  const gone = METHODS.filter((name) => dropped.has(name));
  if (gone.length) L.push(`> 글이 길어 뺀 절: ${gone.join(", ")}. 프로젝트 폴더의 AGENTS.md 에서 읽는다.`, "");
  return L.join("\n").trim();
}

/** 앞과 뒤를 남기고 가운데를 줄인다. 개요의 앞은 처음 지시이고 뒤는 가장 최근에 덧붙인 내용이다. */
function shortenMiddle(text: string, room: number, note: string): string {
  if (text.length <= Math.max(room, note.length)) return text;
  const half = Math.floor((room - note.length - 4) / 2);
  if (half <= 0) return note;
  const head = text.slice(0, half), tail = text.slice(-half);
  return `${head.slice(0, head.lastIndexOf("\n") + 1 || half).trimEnd()}\n\n${note}\n\n${tail.slice(tail.indexOf("\n") + 1).trimStart()}`;
}

/**
 * 훅이 한 번에 실을 수 있는 길이(room)에 맞춘 글. 하네스는 한도를 넘은 글의 앞부분만 전달하므로 뒤에 있는 규칙이 빠진다.
 *  다시 조회할 수 있는 목록, 개요의 가운데, 폴더에 늘 있는 작업 방법의 차례로 줄인다. 사람이 적은 규칙은 끝까지 남긴다. 폴더의 파일은 바꾸지 않는다.
 */
export async function fitAgentsMd(projectId: number, text: string, room: number): Promise<string> {
  if (text.length <= room) return text;
  const rulesAt = text.indexOf(RULES_MARK);
  const p: any = rulesAt < 0 ? null : await deps.getProject(projectId).catch(() => null);
  let short = text;
  if (p) {
    const dropped = new Set<Part>(), about = String(p.description ?? "");
    let kept = about;
    const fits = () => (short = `${buildProjectDigest({ ...p, description: kept }, dropped)}\n\n${text.slice(rulesAt)}`).length <= room;
    const drop = (names: readonly Part[]) => names.some((name) => { dropped.add(name); return fits(); });
    const shorten = (least: number) => {
      kept = shortenMiddle(about, Math.max(least, kept.length - (short.length - room)), `…(가운데 생략 — 전문은 \`project_get_v6(${projectId})\` 로 조회)`);
      return fits();
    };
    if (drop(LISTS) || shorten(ABOUT_LEAST) || drop(METHODS) || shorten(0)) return short;
  }
  const note = `\n\n…(이하 생략 — 전문은 프로젝트 폴더의 AGENTS.md 와 \`project_get_v6(${projectId})\` 에서 읽는다)`;
  return short.slice(0, Math.max(0, room - note.length)) + note;
}

/**
 * 규칙(사람 편집 영역)과 그 출처 — 판정은 agents-md-rules.pickRules 한 자리.
 *  저장소를 옮기는 중이면(멤버 저장소에 AGENTS.md 가 아직 없다) 게이트웨이 쪽 원본도 재료로 준다 — 이관이 그 파일에
 *  닿기 전이면 사람 규칙은 거기 있다. 원본은 옮겨지는 순간 그 자리에서 빠지므로 지운 규칙이 되살아나지는 않는다.
 *  ⚠ 그 원본은 **이 프로젝트의 것으로 증명될 때만** 쓴다(이관과 같은 판정 ownsAgentsMd — 지금 이름, 또는 그 파일이
 *  쓰인 시각에 쓰던 이름의 머리) — 게이트웨이 로컬 폴더는 워크스페이스로 안 갈린다. 판정이 실패하면 쓰지 않는다.
 */
async function readRules(store: ProjectStorage): Promise<{ rules: string; from: RulesSource }> {
  //  두 파일을 함께 읽는다 — 매니지드에선 읽기 하나가 구성원 경계 중계로 node 를 하나 띄운다(아래 «바뀐 것이 없으면»).
  const [agents, claude] = await Promise.all([
    store.readText(path.join(store.base, "AGENTS.md")), store.readText(path.join(store.base, "CLAUDE.md")),
  ]);
  return rulesFrom(store, agents, claude);
}

/** 이미 읽은 AGENTS.md · CLAUDE.md 로 규칙을 고른다 — ensureAgentsMd 가 같은 파일을 두 번 읽지 않게(#6793). */
async function rulesFrom(store: ProjectStorage, agents: string | null, claude: string | null): Promise<{ rules: string; from: RulesSource }> {
  const localAgents = path.join(store.localBase, "AGENTS.md");
  const raw = agents == null && store.localBase !== store.base
    ? await fsp.readFile(localAgents, "utf8").catch(() => null)
    : null;
  const project = store.project;
  const writtenAt = raw != null ? await fsp.stat(localAgents).then((st) => Math.floor(st.mtimeMs), () => 0) : 0;
  const original = raw != null && project && (await ownsAgentsMd(raw, project, writtenAt).catch(() => false)) ? raw : null;
  return pickRules({ agents, original, claude });
}

// 규칙(사람 편집 영역)만 읽는다 — 세부설정 규칙 블록 로드용.
export async function readProjectAgentsMd(store: ProjectStorage): Promise<{ rules: string }> {
  return { rules: (await readRules(store)).rules };
}

// ── .lively/project.json 마커 — 호스트 로컬(공유 매니페스트가 '.' 시작 전부 제외 → 동기화 안 됨, 각 호스트가 직접 생성). ──
//  로컬 PC 는 work.mjs 가 같은 마커를 ~/lively/projects/<id> 에 쓴다 — 박스는 프로젝트 폴더(workspace/project/<id>)에 여기서 쓴다.
//  박스는 비개발 경작업 전용이라 레포 워크트리를 provision 하지 않음(=로컬 러너 영역) → repos 는 이름만 기록. project_id 가 핵심.
//  멱등·비파괴: project_id/repos 가 바뀔 때만 다시 쓰고, work.mjs 등이 채운 다른 키(last_pull 등)는 보존(머지).
//  sync(#905 P1-②) — pull 훅의 '쓰기 자격' 게이트. 박스 프로젝트 폴더(workspace/project/<id>)는 공유폴더
//   그 자체(라이블리 소유)라 pull 이 기본. 기존 값이 있으면 보존한다(사람이 끈 걸 되살리지 않는다).
//   ⚠ 사용자 자기 폴더에 마커를 심는 `lively init`(C2a)의 기본값은 반대로 "none" — 혼동 금지(#905 §2).
async function writeProjectMarker(base: string, p: any): Promise<void> {
  const dir = path.join(base, ".lively");
  const file = path.join(dir, "project.json");
  let prev: Record<string, unknown> = {};
  let prevRaw = "";
  try { prevRaw = await fsp.readFile(file, "utf8"); prev = JSON.parse(prevRaw); } catch { /* 신규 또는 파손 → 새로 씀 */ }
  const repos = Array.isArray(p.repos) ? p.repos : [];
  const next = { ...prev, project_id: p.id, sync: prev.sync ?? "pull", repos };
  const serialized = JSON.stringify(next, null, 2) + "\n";
  if (serialized === prevRaw) return; // write-if-changed
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(file, serialized);
  // 격리 세션(box_)이 마커를 갱신(last_pull)·.lively 에 원장(sync-ledger)을 만들 수 있게 그룹 rw(#1246).
  await grantSharedGroupWrite(file, base, "file");
}

// 프로젝트 folder(없으면 물리 폴더 생성)를 해결. 생성 직후엔 folder 가 비어 있으므로 여기서 만든다.
async function resolveProjectFolder(p: any): Promise<string> {
  let folder = p.folder;
  if (!folder) {
    folder = await createProjectFolder(p.id);
    // 채널은 감사 제약(mcp/web/connector/cli/migration/unknown)을 따른다 — index.ts 의 ensureFolder 와 동일하게 web.
    await setProjectFolder(p.id, folder, { source: "web" });
  }
  return folder;
}

/** 요청 밖 호출(캐퍼빌리티의 재생성)이 쓰는 저장소 — 만든 사람 권한. 만든 사람이 없으면 저장소가 신원을 요구할 수 있다 */
export async function agentsMdStorage(p: { id: number; name?: string | null; folder?: string | null; created_by?: string | null }): Promise<ProjectStorage> {
  const folder = await resolveProjectFolder(p);
  return projectStorage(folder, p.created_by ? { memberId: String(p.created_by) } : null, { id: p.id, name: p.name ?? null });
}

// ── 바뀐 것이 없으면 저장소를 건드리지 않는다 (#6793) ─────────────────────────────────────────────
//  이 함수는 매니페스트(동기화 훅이 이벤트마다 부른다)·주입 문맥·규칙 화면이 **매번** 부른다. 매니지드에선 저장소 op 하나가
//   구성원 경계 중계로 node 를 새로 띄운다(op 하나 0.1~0.25초). 종전엔 바뀐 것이 없어도 한 번에 다섯 번을 차례로 띄웠다
//   (규칙 읽기 둘 · 폴더 만들기 · 같은 두 파일 다시 읽기). 2026-12-23 격리 실행 세션 실측: 파일 2개짜리 프로젝트의
//   매니페스트가 0.91~1.24초(13회)였고, 동기화 훅이 지시 한 번에 그것을 두 번 · 세션 시작에 두 번 · 턴 끝에 한 번 불렀다.
//  그래서 ① 읽기를 한 번씩만, 함께 한다 ② 직전에 이 자리를 같은 digest 로 맞춰 둔 지 ENSURE_FRESH_MS 안이면 통째로 건너뛴다.
//   digest 는 DB 에서 매번 새로 만든다 — 태스크·상태·팀원 같은 프로젝트 변화는 바로 다음 호출에 반영된다.
//   건너뛰는 동안 놓치는 것은 «누가 파일을 직접 지우거나 자동 영역을 손으로 고친 것» 의 복구뿐이고, 그것은 ENSURE_FRESH_MS
//   안에 다음 호출이 고친다. 사람 규칙 저장(manualOverride)은 늘 끝까지 간다.
//   게이트웨이를 거쳐 그 프로젝트의 파일을 바꾸는 요청(올리기 · 지우기 · 옮기기 · 규칙 저장)은 forgetAgentsMd 로 기억을 지운다
//   (project-routes 의 v6 마운트) — 세션이 올려 보낸 AGENTS.md 의 자동 영역이 낡았으면 바로 다음 호출이 고친다. 그 문을 안 지나는
//   변경(중앙 세션의 셸 · 터미널에 파일 놓기)은 ENSURE_FRESH_MS 가 상한이다.
//  ③ 같은 자리의 쓰기는 한 줄로 선다(규칙 저장 포함). 겹쳐 돌면 나중에 쓴 쪽이 이긴다 — 옛 규칙을 읽은 재생성이 방금 저장한 사람 규칙을
//   덮거나, 옛 digest 가 마지막에 써지고 새 digest 를 «맞춰 뒀다» 고 적을 수 있다. 앞의 것이 멈춰 버리면 ENSURE_WAIT_MS 만 기다린다.
const ENSURE_FRESH_MS = 60_000;
const ENSURE_WAIT_MS = 10_000;
const ENSURE_MEMO_MAX = 2_000;
const ensured = new Map<string, { digest: string; at: number; projectId: number }>();
const lines = new Map<string, Promise<void>>();   // 자리마다 줄의 맨 끝
//  지금 도는 재생성 — 도는 사이에 forgetAgentsMd 가 오면 «낡음» 으로 찍힌다. 파일이 바뀌기 전에 읽은 것으로 «맞춰 뒀다» 고 적지 않는다.
const runs = new Set<{ projectId: number; stale: boolean }>();

/** 시험 전용 — 이 프로세스의 «맞춰 둔 자리» 기억을 비운다 */
export function resetAgentsMdMemo(): void { ensured.clear(); lines.clear(); runs.clear(); }

/** 그 프로젝트의 «맞춰 둔 자리» 기억을 지운다 — 다음 ensureAgentsMd 는 끝까지 간다. 워크스페이스는 가리지 않는다(더 지울 뿐이다). */
export function forgetAgentsMd(projectId: number): void {
  if (!Number.isSafeInteger(projectId) || projectId <= 0) return;
  for (const [k, v] of ensured) if (v.projectId === projectId) ensured.delete(k);
  for (const r of runs) if (r.projectId === projectId) r.stale = true;
}

//  열쇠 — 매니지드 게이트웨이 하나가 여러 워크스페이스를 서빙하고 프로젝트 id 는 워크스페이스끼리 겹친다(project-storage «이관»).
//   그래서 워크스페이스 · 저장소 자리 · 그 자리를 만지는 계정까지 묶는다.
const ensureKey = (projectId: number, st: ProjectStorage): string =>
  JSON.stringify([tenantSlug() ?? "", projectId, st.base, st.osUser ?? "", st.localBase]);
const sha = (s: string): string => crypto.createHash("sha256").update(s).digest("hex");

//  시험 자리 — DB 없이 «건너뛰기 · 함께 읽기» 를 잰다(agents-md.test.ts). 기본은 실제 프로젝트 조회 · 폴더 바인딩 기록.
const liveDeps = { getProject: (id: number) => getProjectV6(id), upsertBinding: upsertProjectFolderBinding };
let deps: typeof liveDeps = liveDeps;
/** 시험 전용 — 프로젝트 조회 · 폴더 바인딩 기록을 갈아 끼운다(null = 기본) */
export function setAgentsMdDeps(d: Partial<typeof liveDeps> | null): void { deps = d ? { ...liveDeps, ...d } : liveDeps; }

// AGENTS.md(+ CLAUDE.md @import) 를 현재 프로젝트 상태로 재생성(write-if-changed). 비치명적으로 호출(.catch).
//  store 를 주면 그대로(엔드포인트는 요청자 권한으로 이미 연 저장소 보유), 안 주면 만든 사람 권한으로 연다(캐퍼빌리티 호출용).
export async function ensureAgentsMd(projectId: number, store?: ProjectStorage, manualOverride?: string): Promise<void> {
  const p = await deps.getProject(projectId).catch(() => null);
  if (!p) return;
  const st = store ?? (await agentsMdStorage(p));
  const key = ensureKey(p.id, st);
  const inPlace = (digest: string): boolean => {
    const memo = ensured.get(key);
    return manualOverride === undefined && !!memo && memo.digest === sha(digest) && Date.now() - memo.at < ENSURE_FRESH_MS;
  };
  const digest = buildProjectDigest(p);
  if (inPlace(digest)) return;
  const ahead = lines.get(key);
  const run = ahead ? waitFor(ahead).then(async () => {
    //  기다리는 사이 프로젝트가 바뀌었을 수 있다 — 다시 읽는다. 앞의 것이 이미 맞춰 뒀으면 할 일이 없다.
    const now = (await deps.getProject(projectId).catch(() => null)) ?? p;
    const d = buildProjectDigest(now);
    if (!inPlace(d)) await regenerate(key, now, st, d, manualOverride);
  }) : regenerate(key, p, st, digest, manualOverride);
  lines.set(key, run);
  try { await run; }
  finally { if (lines.get(key) === run) lines.delete(key); }
}

/** 앞의 것이 끝나기를 기다린다 — 실패해도 이어 가고, 멈춰 버린 것은 ENSURE_WAIT_MS 까지만. */
async function waitFor(ahead: Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([ahead.catch(() => { /* 뒤에 선 쪽이 다시 간다 */ }), new Promise<void>((r) => { timer = setTimeout(r, ENSURE_WAIT_MS); timer.unref?.(); })]);
  if (timer) clearTimeout(timer);
}

async function regenerate(key: string, p: any, st: ProjectStorage, digest: string, manualOverride?: string): Promise<void> {
  const mine = { projectId: p.id as number, stale: false };
  runs.add(mine);
  try {
    await writeAgentsMd(p, st, digest, manualOverride);
    if (mine.stale) return;   // 도는 사이 그 프로젝트의 파일이 바뀌었다 — 다음 호출이 다시 본다
    if (ensured.size >= ENSURE_MEMO_MAX) ensured.clear();
    ensured.set(key, { digest: sha(digest), at: Date.now(), projectId: p.id });
  } finally { runs.delete(mine); }
}

async function writeAgentsMd(p: any, st: ProjectStorage, digest: string, manualOverride?: string): Promise<void> {
  const file = path.join(st.base, "AGENTS.md");
  const claude = path.join(st.base, "CLAUDE.md");
  //  폴더 만들기와 두 파일 읽기를 함께 — 폴더가 아직 없으면 읽기는 null(없음)로 끝나고, 쓰기는 부모 폴더를 스스로 만든다.
  const [, agentsPrev, claudePrev] = await Promise.all([st.mkdirp(st.base), st.readText(file), st.readText(claude)]);
  const found = manualOverride !== undefined ? { rules: manualOverride, from: "none" as RulesSource } : await rulesFrom(st, agentsPrev, claudePrev);
  const content = `${digest}\n\n${RULES_MARK}\n## 규칙\n${(found.rules && found.rules.trim()) || RULES_PLACEHOLDER}\n`;
  if (content !== (agentsPrev ?? "")) await st.writeText(file, content);
  // 게이트웨이가 만든 파일(644)은 box_ 격리 세션이 못 고친다 — 그룹 rw 로(매 호출 재적용 = 구 파일도 지나가며 치유, #1246).
  await st.grantGroup(file, "file");
  // Claude Code 는 CLAUDE.md 를 로드하므로 한 줄 import 로 AGENTS.md 를 끌어온다(Codex 는 AGENTS.md 네이티브).
  //  ★ 사람이 쓴 CLAUDE.md 는 덮지 않는다 — import 줄만 맨 위에 보탠다. import 한 줄로 정리하는 건 ①없을 때
  //   ②규칙을 방금 CLAUDE.md 에서 옮겨 왔을 때(내용은 이제 AGENTS.md 규칙에 있다) ③구 자동블록 형식일 때뿐이다.
  const nextC = nextClaudeMd(claudePrev, found.from);
  if (nextC != null) await st.writeText(claude, nextC);
  await st.grantGroup(claude, "file");
  // .lively/project.json 마커도 같이 보장 — **게이트웨이 쪽 자리**에 둔다(호스트 로컬 마커). 멤버 저장소에 심으면
  //  그 폴더에서 도는 중앙 세션의 동기화 훅이 마커를 보고 자기 폴더를 자기에게 pull 한다(#4064).
  await writeProjectMarker(st.localBase, p);
  // 폴더 바인딩 등록(#905 P1-①) — "이 프로젝트가 어느 환경 어디에 사는가" 인벤토리에 박스 폴더를 올린다.
  //  (project.folder 는 경로해석용 정본 컬럼으로 그대로 두고, 이 테이블은 멤버 노트북·워커노드까지 아우르는
  //   N:M 인벤토리다 — 설계가 세는 폴더 3개 중 하나가 이 박스 폴더다.) 실패해도 비치명(호출부가 .catch).
  await deps.upsertBinding({
    projectId: p.id, memberId: SHARED_BINDING_MEMBER, nodeId: CENTRAL_NODE,
    absPath: st.localBase, sync: "pull",
  }).catch(() => { /* 인벤토리 실패가 AGENTS.md 생성을 막지 않는다 */ });
}
