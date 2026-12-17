// 이 PC 의 라이블리 도구(CLI) 로그인은 앱의 로그인을 따른다 (#6535, 상민 2026-12-17) — 판단만 한다(Electron · 파일 · 네트워크를 모른다). 배선은 main.mjs.
//
//  왜: 앱의 로그인(계정 세션 쿠키)과 CLI 의 로그인(~/.lively/token)은 따로 있다. 앱이 CLI 에 토큰을 넣는 자리는 «이 PC 설정» 과
//   [이 PC를 여기에도 연결] 뿐이었다. 그래서 앱에서 로그아웃했다가(→ `lively logout` 이 토큰과 노드를 지운다) 다시 로그인하면
//   앱은 로그인돼 있는데 CLI 는 로그아웃된 채로 남았다. 그 상태에서 앱의 [업데이트] 가 CLI 를 그대로 불러
//   «로그인이 필요합니다 — 먼저 `lively login` 을 실행하세요» 를 화면에 띄웠다(윈도우 PC 실측 2026-12-17).
//   상민 원문: «앱 로그인하면 CLI로그인 바로바로반영되게해 ; 지금 이게 뭐야 유저가 터미널 열고 LIVELY LOGIN하라고? 비개발자는뭔소린지 이해도못할텐데?»
//   → 앱 로그인이 정본이다. CLI 가 로그인돼 있지 않으면 앱이 자기 로그인으로 그 워크스페이스의 토큰을 받아 CLI 에 넣는다.
//
//  ★ 로그아웃이 남기는 `gateway-url` 한 줄은 연결이 아니다. 로그아웃은 토큰과 노드 접속정보를 지우고 그 줄만 남긴다
//   (kit/cli/lively.mjs cmdLogout · cmd-node.mjs nodeUnbind). 종전엔 앱이 그 줄을 «이 PC 가 매인 곳» 으로 읽었다. 그래서 새 계정이나
//   다른 워크스페이스로 들어오면 «다른 워크스페이스에 연결된 PC» 로 보고, 처음 설정(auto-tool)을 건너뛰고 «기존 연결을 유지하면서
//   여기에 연결하려면 업데이트가 필요합니다» 를 권했다. 그 업데이트는 다시 옛 워크스페이스의 CLI 로그인을 요구해 막혔다.
//   살아 있는 연결은 아래 셋 가운데 하나가 있을 때뿐이다(pcLinkLive).
//    · CLI 가 로그인돼 있다(토큰 파일이 있고 서버가 거부하지 않았다)
//    · 노드가 등록돼 있다(node-agent.env)
//    · 여러 곳 연결 목록이 있다(workspace-links/index.json — #6299. 그 연결들은 [이 PC를 여기에도 연결] 이 관리한다)
//
//  ★ 새로 잇는 로그인(fresh — 이 PC 에 살아 있는 연결이 없다)은 사람의 확인을 받은 동작 안에서만 한다.
//   앱 주소(lively://open?code=…)는 누구나 만들어 보낼 수 있고, 앱이 로그아웃돼 있으면 그 링크가 묻지 않고 계정을 들인다.
//   그 계정의 워크스페이스에 이 PC 의 CLI 를 말없이 로그인시키면, 이 PC 에서 터미널로 쓰는 AI 의 기록이 그곳으로 간다.
//   그래서 입장 직후의 새 연결은 처음 설정(auto-tool — 앱에서 시작한 로그인이면 묻지 않고, 링크면 묻는다)이 맡고,
//   [업데이트] · [켜기] 는 그 주소를 적은 앱의 네이티브 확인 창을 받은 뒤에 한다(cliLoginTo).
//   이미 이 워크스페이스에 매인 PC 의 빠진 로그인을 되살리는 것도 같다 — 노드를 등록한 사람과 지금 앱의 사람이 다를 수 있고, 토큰이 없으면
//   가릴 길이 없다(격리 리뷰 2026-12-17). 확인 창이 없는 [점검] 은 로그인하지 않고 할 일만 말한다(cliLoginNote).

import { normGateway } from "./device-login.mjs";

/** 주소의 출처(프로토콜 · 호스트 · 포트). 못 읽으면 null. auto-tool 의 «다른 워크스페이스» 판정과 같은 잣대다. */
const originOf = (u) => { try { return new URL(normGateway(u)).origin; } catch { return null; } };

/**
 * 이 PC 가 워크스페이스에 **살아 있는 연결**을 갖고 있나 — 머리말 ★ 의 셋 가운데 하나.
 *  참이 아닌 값은 «없다» 로 읽는다(모르는 것을 연결로 치지 않는다 — 치면 옛 주소 한 줄이 다시 처음 설정을 막는다).
 * @param {{ token?:boolean, tokenRejected?:boolean, nodeAgent?:boolean, linksIndex?:boolean }} [f]
 */
export function pcLinkLive(f = {}) {
  const o = f && typeof f === "object" ? f : {};
  return (o.token === true && o.tokenRejected !== true) || o.nodeAgent === true || o.linksIndex === true;
}

/**
 * 앱이 CLI 를 부르기 전에 CLI 로그인을 어떻게 맞출까. 위에서부터 먼저 걸리는 하나.
 *  · { do:"none", why }  맞출 것이 없다.
 *      cli(명령어가 없다 — 설치가 먼저다) · logged-in(이미 로그인돼 있다) · links(여러 곳 연결 목록이 있는 PC — #6299 의 일) ·
 *      token-mode(회사 서버에 직접 로그인한 판 — 그 토큰이 곧 앱의 로그인이다)
 *  · { do:"unknown" }    어느 워크스페이스에 맞출지 모른다(계정 홈 · 워크스페이스 번호를 모른다 · 대상 오류).
 *  · { do:"elsewhere", gateway }  CLI 로그인은 없는데 노드가 다른 워크스페이스에 매여 있다. 그곳의 토큰은 이 화면에서 받을 수 없다
 *      (어느 워크스페이스인지 · 이 계정이 그곳 구성원인지 모른다) — 건드리지 않는다. gateway 는 매인 주소(모르면 null).
 *  · { do:"login", gateway, workspaceId, fresh }  계정 세션으로 지금 보는 워크스페이스의 토큰을 받아 CLI 에 저장한다.
 *      fresh=true  이 PC 에 살아 있는 연결이 없다 — 새로 잇는다(사람의 확인을 받은 동작 안에서만 — 머리말 ★).
 *      fresh=false 노드가 이 워크스페이스에 매여 있는데 CLI 로그인만 빠졌다 — 되살린다.
 * @param {{ target:any, cliFound:boolean, token:boolean, tokenRejected:boolean, boundGateway:string|null, nodeAgent:boolean, linksIndex:boolean }} o
 */
export function cliLoginPlan(o) {
  const f = o && typeof o === "object" ? o : {};
  if (f.cliFound !== true) return { do: "none", why: "cli" };
  if (f.token === true && f.tokenRejected !== true) return { do: "none", why: "logged-in" };
  if (f.linksIndex === true) return { do: "none", why: "links" };
  const t = f.target;
  if (!t || typeof t !== "object" || t.error || typeof t.gateway !== "string" || !t.gateway) return { do: "unknown" };
  if (t.mode !== "account") return t.mode === "token" ? { do: "none", why: "token-mode" } : { do: "unknown" };
  if (typeof t.workspaceId !== "string" || !t.workspaceId) return { do: "unknown" };
  const here = originOf(t.gateway);
  if (!here) return { do: "unknown" };
  if (f.nodeAgent === true) {
    //  노드가 매인 곳은 `gateway-url` 이 말한다(노드는 등록할 때 그 주소로 붙는다 — cmd-node). 없거나 못 읽으면 «모르는 곳» 이다.
    const bound = typeof f.boundGateway === "string" && f.boundGateway.trim() ? originOf(f.boundGateway) : null;
    if (bound !== here) return { do: "elsewhere", gateway: bound ? normGateway(f.boundGateway) : null };
    return { do: "login", gateway: t.gateway, workspaceId: t.workspaceId, fresh: false };
  }
  //  주소는 대상의 것 그대로 싣는다 — 앱이 «아직 그 워크스페이스인가» 를 글자 그대로 견준다(ai-login-local sameLoginTarget).
  //   다듬어 실으면 끝 빗금 하나로 그 비교가 늘 거짓이 되어 로그인을 영영 맞추지 못한다.
  return { do: "login", gateway: t.gateway, workspaceId: t.workspaceId, fresh: true };
}

/**
 * 계획(cliLoginPlan)대로 CLI 로그인을 맞춘다 — 순서만 여기 있다. 실제 일은 부르는 쪽(main syncCliLogin)이 넣는다.
 *  · 맞출 것이 없거나(none) 어디에 맞출지 모르면(unknown) 아무것도 하지 않고 ok — 부른 동작이 그대로 돈다.
 *  · elsewhere 는 건드리지 않고 그 까닭을 답한다.
 *  · 로그인(새로 잇기 · 되살리기 모두)은 consent — 사람이 방금 그 주소가 적힌 네이티브 확인 창을 승인했다 — 가 있을 때만 한다.
 *    되살리기도 묻는다(격리 리뷰 2026-12-17): 노드를 등록한 사람과 지금 앱에 로그인한 사람이 다를 수 있고, 토큰이 없으면 그걸 가릴 길이 없다.
 *    그래서 확인 창이 없는 [점검] 은 로그인하지 않고 할 일만 말한다(cliLoginNote).
 *  · 지금도 그 워크스페이스를 보고 있을 때만 받고(grant), 받은 뒤에도 그대로일 때만 저장한다(save) — 묻는 사이 · 받는 사이 옮겼으면 걸지 않는다.
 *  ⚠ 토큰은 save 에만 간다 — 진행 글 · 답에 싣지 않는다.
 * @param {object} plan  cliLoginPlan 의 답
 * @param {{ consent?:boolean }} o
 * @param {{ still:(target:object)=>boolean, grant:(target:object)=>Promise<{ok:boolean, gateway?:string, token?:string, workspace?:string, error?:string}>,
 *           save:(login:{gateway:string, token:string, workspace:string})=>Promise<{ok:boolean, error?:string}>, progress?:(text:string)=>void }} d
 * @returns {Promise<{ok:true, did:boolean} | {ok:false, error:string}>}
 */
export async function runCliLoginSync(plan, { consent } = {}, d) {
  if (!plan || plan.do !== "login") {
    return plan && plan.do === "elsewhere" ? { ok: false, error: CLI_LOGIN_TEXT.elsewhere } : { ok: true, did: false };
  }
  if (consent !== true) return { ok: false, error: cliLoginNote(plan) || CLI_LOGIN_TEXT.notLinked };
  const target = { mode: "account", gateway: plan.gateway, workspaceId: plan.workspaceId };
  const still = () => { try { return d.still(target) === true; } catch { return false; } };
  if (!still()) return { ok: false, error: CHANGED };
  //  진행 한 줄의 이름(설정의 줄 이름과 같은 꼴 — main 이 «진행 중» 을 붙여 보낸다).
  if (typeof d.progress === "function") { try { d.progress("라이블리 도구 로그인 · 앱의 로그인으로"); } catch { /* 진행 글은 없어도 된다 */ } }
  const login = await d.grant(target);
  if (!login || login.ok !== true || typeof login.token !== "string" || !login.token) {
    return { ok: false, error: (login && typeof login.error === "string" && login.error) || "로그인 정보를 받지 못했습니다." };
  }
  if (!still()) return { ok: false, error: CHANGED };
  const r = await d.save({ gateway: login.gateway || plan.gateway, token: login.token, workspace: login.workspace || "" });
  if (!r || r.ok !== true) return { ok: false, error: (r && typeof r.error === "string" && r.error) || "이 PC의 라이블리 도구에 로그인 정보를 저장하지 못했습니다." };
  return { ok: true, did: true };
}
const CHANGED = "워크스페이스가 바뀌어 이 PC의 라이블리 도구를 연결하지 않았습니다. 다시 시도해 주세요.";

/**
 * 로그인을 맞추지 않는 동작([점검])이 사람에게 할 일을 말한다 — 계획이 «맞춰야 한다» 일 때만 글, 아니면 null.
 *  새로 잇기(fresh)는 처음 설정 · [설정 시작] 이, 되살리기는 확인 창이 있는 [라이블리 도구 업데이트] 가 한다. 다른 곳에 매인 PC 는 그 까닭.
 * @returns {string|null}
 */
export function cliLoginNote(plan) {
  if (!plan || typeof plan !== "object") return null;
  if (plan.do === "elsewhere") return CLI_LOGIN_TEXT.elsewhere;
  if (plan.do !== "login") return null;
  return plan.fresh === false ? CLI_LOGIN_TEXT.restore : CLI_LOGIN_TEXT.notLinked;
}

/** 확인 창에 «이 PC 의 라이블리 도구를 그곳에 연결합니다» 를 적을 주소 — 계획이 로그인일 때만(그 주소의 호스트). 아니면 null. */
export function cliLoginTo(plan) {
  if (!plan || plan.do !== "login" || typeof plan.gateway !== "string") return null;
  try { return new URL(normGateway(plan.gateway)).host || null; } catch { return null; }
}

/**
 * 사람에게 보일 글 — 터미널 명령을 시키지 않는다(머리말). 한 표에 둔다: 앱이 로그인을 맞추지 못한 까닭(main syncCliLogin)과,
 *  그래도 CLI 가 «`lively login` 을 실행하세요» 라고 답했을 때 바꿔 보일 말(computer-bridge appWords)이 같은 사실을 같은 말로 하게.
 */
export const CLI_LOGIN_TEXT = Object.freeze({
  //  로그인이 아예 없다(CLI 의 «로그인이 필요합니다»).
  notSignedIn: "이 PC의 라이블리 도구가 로그인되어 있지 않습니다. 「내 컴퓨터」에서 이 PC를 연결해 주세요.",
  //  토큰을 서버가 거부했다(CLI 의 «토큰이 유효하지 않습니다 · 접속 열쇠가 유효하지 않습니다»).
  expired: "이 PC의 라이블리 도구 로그인이 만료되었습니다. 「내 컴퓨터」에서 이 PC를 다시 연결해 주세요.",
  //  이 PC 에 살아 있는 연결이 없는데 확인 창이 없는 동작([점검])이 불렸다 — 연결은 처음 설정 · [설정 시작] 이 한다.
  //  CLI 의 «게이트웨이 주소를 모릅니다» 도 같은 사실이다.
  notLinked: "이 PC가 아직 이 워크스페이스에 연결되어 있지 않습니다. 「내 컴퓨터」에서 이 PC를 연결해 주세요.",
  //  노드는 이 워크스페이스에 매였는데 CLI 로그인만 빠졌다 — 되살리는 것은 확인 창이 있는 [라이블리 도구 업데이트] 가 한다.
  restore: "이 PC의 라이블리 도구 로그인이 빠져 있습니다. 「라이블리 도구 업데이트」를 누르면 앱의 로그인으로 다시 연결합니다.",
  //  점검 결과의 «고치는 법» 줄(→ lively login …) 대신.
  fix: "「내 컴퓨터」에서 이 PC를 연결해 주세요.",
  //  노드가 다른 워크스페이스에 매여 있고 CLI 로그인이 빠졌다 — 앱에서 로그아웃하면 그 연결이 풀리고(노드 해제), 다시 로그인하면 지금 워크스페이스에 잇는다.
  elsewhere: "이 PC는 다른 워크스페이스에 연결되어 있는데 그 연결의 로그인이 풀려 있습니다. 앱에서 로그아웃한 뒤 다시 로그인하면 지금 워크스페이스에 연결할 수 있습니다.",
});
