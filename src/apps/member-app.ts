// 구성원이 저장하는 앱 (#4225, 상민 2026-09-30) — 앱은 라이블리 팀이 아니라 **그 워크스페이스가** 마음에 안 드는 곳을 바로
//  고쳐 쓰는 것이다. 그래서 `app_save` 는 관리자가 아니어도 된다. 대신 두 가지를 가른다(여기 두 순수 함수가 정본):
//
//  ① 무엇을 담을 수 있나 — **화면 + 데이터** 까지. 앱 화면은 샌드박스(불투명 오리진·네트워크 0)에서 돌고, 데이터는 그 앱의
//     테이블뿐이고, 라이블리 도구는 쓰는 사람이 동의한 만큼만 쓴다 — 그래서 누가 저장해도 **동의하지 않은** 사람에게 새는 것이 없다.
//     ⚠ permissions.chat_send(#4594)는 그 사람의 AI 세션에 글이 들어가는 능력이라 동의 항목이다 — 구성원 앱도 선언할 수 있지만
//      동의 창에 「세션에 글 보내기」 로 보이고, 동의한 사람의 붙은 세션에만 들어간다.
//     ⚠ permissions.project_files(#4592)도 같은 자리다 — 그 사람이 볼 수 있는 프로젝트 자료의 파일(선언한 확장자만)이 앱으로 들어온다.
//      읽기뿐이고(쓰기 없음) 동의 창에 「프로젝트 자료에서 파일 읽기」 로 보이며, 동의한 사람이 그 앱을 붙인 세션의 프로젝트에만 닿는다.
//      앱이 읽은 것을 제 테이블에 담으면 그 앱에 동의한 구성원이 볼 수 있다 — 그래서 선언이 아니라 **동의**가 관문이다.
//     ⚠ permissions.workspace_files(#4629)는 그보다 넓다 — 붙은 세션의 프로젝트 밖, 그 사람이 볼 수 있는 모든 프로젝트 자료의 파일이
//      들어온다. 그래서 project_files 와 **다른 동의 항목**(「전체 자료에서 파일 읽기」)이다. 읽기뿐이고 프로젝트 공개 범위를 넘지 않는다.
//     ⚠ permissions.app_folder(#4673)도 허용한다 — 그 앱 전용 폴더(apps/<앱>/)에만 그 사람 이름으로 올리고 받는다(앱 표와 같은 성격의
//      «그 앱의 데이터»). 동의 창에 「앱 폴더」 로 보이고, 그 폴더는 그 앱에 동의한 구성원이 함께 본다. 다른 폴더 · 다른 앱 폴더에는 닿지 않는다.
//     그 바깥(구성원 컴퓨터에서 도는 스킬·훅 · 정기 작업 · MCP·HTTP 도구 · 서버 worker · 서버가 나갈 호스트 · 앱 화면의 직접
//     네트워크 · 조직 섹션 · 시스템 렌더러)은 **다른 사람의 자리에서 실행되거나 밖으로 나가는 것**이라 관리자 설치(org_app_install)로만.
//  ② 누가 고칠 수 있나 — 앱마다 `edit_mode`: 'all'(기본 — 구성원 전원) · 'members'(지정한 사람 + 관리자). 관리자가 넓게 설치한
//     앱(①을 벗어난 것)은 app_save 로는 못 고친다 — 저장하면 그 전개물이 걷힌다.
//     빌트인(코드 소유)도 **화면·데이터만으로 된 앱이면 고칠 수 있다**(#4600 · 원준 2026-10-07 «커스텀 되는 앱») — 고치면 그
//     워크스페이스의 판이 릴리스 원본을 덮는다(apps/app-versions.ts 세 겹). 셸 렌더러 같은 ① 밖의 선언이 있는 빌트인은 종전처럼 못 고친다.
import type { LivelyAppManifest } from "./manifest.js";
import type { OrgApp } from "../org/store/apps.js";
import { isBuiltinSource } from "./store-ddl.js";
import { isAppOwner } from "./visibility.js";

/**
 * #5806 — 패키지가 깔 «하네스 구성 요소» 들(사람이 읽을 이름으로). 비었으면 없다. 순수.
 *  하네스 자산(스킬 · 서브에이전트 · 명령 — 구성원 컴퓨터에 깔린다) · 외부 도구 서버 · HTTP 도구(모든 세션의 도구가 된다)는
 *  따로 만들면 «하네스 설정» 고치기가 필요한 것들이다(org_harness_asset_upsert · org_mcp_upsert 의 통제 칸 · org_tool_upsert).
 *  관리자 설치(org_app_install)로 깔 때도 같은 권한을 요구한다 — 앱으로 감싸면 그 검사를 지나가지 않게.
 */
export function harnessComponentsOf(items: ReadonlyArray<{ comp: { kind: string; orig_name?: string | null; ref?: string } }>): string[] {
  const label: Record<string, string> = { harness_asset: "스킬·명령", mcp_server: "외부 도구 서버", tool: "HTTP 도구" };
  return items
    .filter((it) => Object.hasOwn(label, it.comp.kind))
    .map((it) => `${label[it.comp.kind]} ${String(it.comp.orig_name ?? it.comp.ref ?? "")}`.trim());
}

/** 구성원 저장 앱에서 허용하지 않는 선언들 — 사람이 읽을 이름으로. 비었으면 통과. 순수. */
export function memberAppViolations(m: LivelyAppManifest): string[] {
  const out: string[] = [];
  if (m.harness) out.push("harness(구성원 컴퓨터에 까는 스킬·훅)");
  if ((m.tools?.mcp_servers ?? []).length) out.push("tools.mcp_servers");
  if ((m.tools?.http_tools ?? []).length) out.push("tools.http_tools");
  if ((m.permissions?.ext_tools ?? []).length) out.push("permissions.ext_tools");
  if ((m.permissions?.hosts ?? []).length) out.push("permissions.hosts(서버가 나갈 곳)");
  if ((m.permissions?.db_sources ?? []).length) out.push("permissions.db_sources");
  if (m.runtime) out.push("runtime(서버 worker)");
  if ((m.jobs ?? []).length) out.push("jobs(정기 작업)");
  if ((m.sections ?? []).length) out.push("sections(조직 섹션)");
  if (m.system) out.push("system(셸 렌더러)");
  if ((m.csp?.connect_domains ?? []).length) out.push("csp.connect_domains(앱 화면의 직접 네트워크)");
  return out;
}

export interface Editor { userId: string; scopes?: readonly string[]; /** 에이전트의 실행이면 맡긴 사람(visibility.Viewer) */ entrustedBy?: string }

/**
 * 이 사람이 이 앱의 **설치된 판** 서버를 올릴 수 있나(app_server_deploy). 순수 — null = 된다 · 문자열 = 안 되는 이유.
 *  서버 올리기는 지금 판을 빌드해 올릴 뿐 판(매니페스트 · 코드)을 바꾸지 않는다. 그래서 확장 기능(정기 작업 · 서버 worker · 나갈 곳 등 —
 *  관리자만 org_app_install 로 설치한다)이 든 앱도 **관리자는** 올린다 — editDenial 의 «확장 앱은 app_save 로 못 고친다» 는 구성원 저장(app_save)이
 *  그 전개물을 다룰 수 없어서이지 서버 빌드를 막으려던 것이 아니다(앱 v2 #121: server 정기 작업은 web.server 를 요구하는데, jobs 가 든 앱은
 *  이 관문 때문에 관리자도 서버를 못 올렸다). 그 밖(구성원 · 빌트인 · 저장된 설명을 못 읽는 앱)은 고치기 권한(editDenial)과 같다.
 */
export function serverDeployDenial(app: OrgApp, who: Editor, currentManifest: LivelyAppManifest | null): string | null {
  const admin = (who.scopes ?? []).includes("admin");
  if (admin && currentManifest && !isBuiltinSource(app.source) && memberAppViolations(currentManifest).length) return null;
  return editDenial(app, who, currentManifest);
}

/**
 * 이 사람이 **이미 있는** 이 앱을 app_save 로 고칠 수 있나. 순수.
 *  반환 null = 된다 · 문자열 = 안 되는 이유(사람에게 그대로 보인다).
 */
export function editDenial(app: OrgApp, who: Editor, currentManifest: LivelyAppManifest | null): string | null {
  const builtin = isBuiltinSource(app.source);
  //  저장된 매니페스트를 못 읽으면 확장 앱인지 알 수 없다 — 모르면 막는다(저장하면 모르는 전개물이 걷힐 수 있다).
  if (!currentManifest) return `「${app.title || app.id}」 의 저장된 설명을 읽지 못해 app_save 로 고칠 수 없습니다 — 관리자에게 부탁하세요`;
  if (memberAppViolations(currentManifest).length) {
    //  빌트인 가운데 셸이 직접 그리는 앱(system 렌더러 — 자료·확인할 것·웹 브라우저 등)은 화면 코드가 여기 없다. 저장할 것이 없다.
    if (builtin) return `「${app.title || app.id}」 은(는) 라이블리가 함께 싣는 기본 앱 가운데 화면·데이터만으로 된 앱이 아니라 여기서 고칠 수 없습니다(릴리스로만 바뀝니다)`;
    return `「${app.title || app.id}」 은(는) 관리자가 확장 기능과 함께 설치한 앱이라 app_save 로 고칠 수 없습니다 — 관리자에게 부탁하세요`;
  }
  const admin = (who.scopes ?? []).includes("admin");
  //  #4667 나만 보는 앱(공개 전) — 책임자와 관리자만 고친다. 남이 만들고 있는 앱을 같은 id 로 덮어쓰지 않게 하는 관문도 이것이다.
  if (app.visibility === "me") {
    if (admin || isAppOwner(app, who)) return null;
    //  남의 나만 보는 앱은 없는 앱과 같다(#4632) — 제목을 밝히지 않는다. id 는 이미 쓰이고 있으니 다른 id 로.
    return `앱 id '${app.id}' 는 이미 다른 사람이 쓰고 있습니다 — 새 앱이면 다른 id 로 저장하세요`;
  }
  if (app.edit_mode === "all") return null;
  if (admin) return null;
  if (isAppOwner(app, who)) return null;   // #4667 책임자는 고치기 설정과 무관하게 자기 앱을 고친다
  if (app.edit_members.includes(who.userId) || (who.entrustedBy && app.edit_members.includes(who.entrustedBy))) return null;
  return `「${app.title || app.id}」 은(는) 지정한 사람만 고칠 수 있습니다 — 워크스페이스 관리자에게 부탁하세요`;
}
