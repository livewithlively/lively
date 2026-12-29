// 새 PC 에서 라이블리 도구(명령어) 설치를 먼저 권한다 (#6015 2026-12-10) — 판단과 순서. Electron 을 모른다(배선은 main.mjs).
//
//  왜: 실행 창을 없애며(057502a95) 그 안의 설정 걸음도 사라졌다. 그 뒤로 도구 설치는 설정 ▸ 내 컴퓨터의 [설정 시작] 을
//   사람이 찾아 눌러야만 시작됐고, 앱을 받아 처음 설정을 끝낸 사람이 «라이블리 도구가 아직 설치되지 않았습니다» 를 봤다.
//
//  무엇을: 계정으로 워크스페이스에 들어온 직후 한 번 묻고(네이티브 확인) «명령어 설치 · 로그인 저장» · 작업 폴더 등록 ·
//   웹에서 이 PC 쓰기 켜기를 밟는다. AI 도구는 깔지 않는다(설정 칸 · AI 계정 연결에서 사람이 고른다).
//   이어서 격리 실행을 뒤에서 준비한다(#6707, 상민 2026-12-23). 진행은 이 판의 줄이 아니라 설정 ▸ 내 컴퓨터가 보인다(main apply · guest-app begin).
//  ★ 웹에서 이 PC 쓰기를 처음부터 켠다(원준 2026-12-10, #6004) — AI 는 중앙 컴퓨터가 아니라 그 사람의 PC 에서 돈다.
//   온보딩을 다 끝냈는데 그 토글이 꺼져 있으면 AI 를 돌릴 곳이 없다. 그래서 묻는 때는 둘이다:
//    · 명령어가 없는 PC
//    · 명령어는 있는데 이 PC 가 웹에서 이 PC 쓰기에 한 번도 등록된 적이 없는 PC(노드 미등록). 등록됐는데 꺼져 있으면 사람이 끈 것이다 — 묻지 않는다.
//  ★ [나중에] 는 없다(원준 2026-12-10). 사람이 앱의 [로그인하기](옛 이름 [Lively 앱 열기] · [계속하기]) 로 로그인했으면 단추는 [설정하기] 하나였다 —
//  ★ (#6066, 원준 2026-12-11) 그 판은 이제 **묻지 않고 곧바로** 준비를 시작한다(askless). 고를 단추가 하나뿐인 창은 동의가 아니라 멈춤이었고,
//   로그인 자체를 이 앱에서 사람이 시작했다. 그동안 워크스페이스 화면이 온보딩 영상을 띄우고 그 아래에 이 준비의 진행을 보인다(web/v2/setup-film.ts).
//   링크로 들어온 판(누가 시작했는지 모른다)은 그대로 [설정하기] · [취소] 로 묻는다.
//   ★ 묻지 않는 것은 **그 로그인이 연 워크스페이스 하나**뿐이다(asklessFor) — 앱에서 로그인한 뒤 같은 계정으로 링크가 다른 곳을 열면 묻는다
//    (격리 리뷰 2026-12-11: «앱에서 로그인했다» 표식만 보면 그 실행 내내 어느 입장이든 묻지 않았다).
//
//  ⚠ 그 하나 말고는 묻지 않고 깔지 않는다 — 설치는 네이티브 확인 뒤에만 한다(#5650 «로그인은 로그인만» · desktop-core.test.mjs CB14).
//   워크스페이스 입장은 앱 주소(lively://open)로도 일어나고 그 링크는 누구나 만들어 보낼 수 있다. 그 링크로 로그인된 계정(또는 앱을 다시 켜
//   누가 로그인했는지 모를 때)이면 [취소] 를 함께 준다 — 거절할 길이 없으면 링크 하나로 이 PC 가 남의 워크스페이스의 AI 를 돌리게 된다.
//   [취소] 는 «나중에» 표시를 적어 다시 묻지 않는다(설정 칸에서 켤 수 있다).
//  좁게 한다 — 이 PC 가 다른 워크스페이스에 매여 있거나, 표시를 적어 두었거나, 노드 상태를 아직 못 읽었으면 묻지도 않는다.
//   노드 상태는 처음 읽히는 순간 다시 본다(main refreshNodeStatus). 답을 들은 뒤에는 그 실행에서 다시 묻지 않는다.

/** 주소의 출처(프로토콜 · 호스트 · 포트). 못 읽으면 null. 설정 칸의 «다른 워크스페이스에 매임» 판정(web computer-rules boundElsewhere)과 같은 잣대다. */
const originOf = (u) => { try { return new URL(String(u).trim()).origin; } catch { return null; } };

/**
 * 권할지 말지 — 위에서 아래로 먼저 걸리는 사유 하나.
 *  why: tried(이번 실행에서 이미 답을 들었다) · busy(다른 작업 중 — 해 본 것으로 치지 않는다) · target(어느 워크스페이스인지 모른다) ·
 *       mode(회사 서버에 직접 로그인한 판) · node-unknown(명령어는 있고 노드 상태를 아직 못 읽었다) · has-node(이미 등록됐다 — 꺼져 있으면 사람이 끈 것) ·
 *       self-box(이 PC 가 게이트웨이 박스) · skipped(취소 · 설정 칸의 나중에 하기) · bound-elsewhere(다른 워크스페이스에 매임)
 *  nodeRegistered — 명령어가 있을 때만 본다. null(모름)이면 묻지 않는다(사람이 끈 PC 에 다시 묻지 않게 — 모르면 묻지 않는다).
 * @param {{ target:any, cliFound:boolean, nodeRegistered?:boolean|null, nodeSelfBox?:boolean, boundGateway:string|null, skipped:boolean, busy:boolean, tried:boolean }} o
 * @returns {{run:true} | {run:false, why:string}}
 */
export function autoToolPlan(o) {
  const no = (why) => ({ run: false, why });
  const f = o && typeof o === "object" ? o : {};
  if (f.tried) return no("tried");
  if (f.busy) return no("busy");
  const t = f.target;
  if (!t || typeof t !== "object" || t.error || typeof t.gateway !== "string" || !t.gateway) return no("target");
  if (t.mode !== "account" || typeof t.workspaceId !== "string" || !t.workspaceId) return no(t.mode === "account" ? "target" : "mode");
  if (f.cliFound) {
    if (typeof f.nodeRegistered !== "boolean") return no("node-unknown");
    if (f.nodeRegistered) return no("has-node");
    if (f.nodeSelfBox === true) return no("self-box");
  }
  if (f.skipped) return no("skipped");
  //  매인 곳이 적혀 있으면 같은 출처일 때만 권한다 — 못 읽는 주소도 «다른 곳» 으로 본다(모르면 권하지 않는다).
  if (typeof f.boundGateway === "string" && f.boundGateway.trim()) {
    const bound = originOf(f.boundGateway), here = originOf(t.gateway);
    if (!bound || !here || bound !== here) return no("bound-elsewhere");
  }
  return { run: true };
}

/**
 * 밟는 걸음(줄) — 명령어 · 작업 폴더 · 웹에서 이 PC 쓰기(그 순서). applySetup 은 줄이 있는 걸음만 밟는다(도구 줄이 없다).
 *  작업 폴더를 노드보다 먼저 둔다 — 웹이 이 PC 에서 세션을 열 자리다. 줄 이름은 설정 칸의 줄(computer-bridge setupRows)과 같다.
 */
export function firstRunRows({ workRoot } = {}) {
  const root = typeof workRoot === "string" && workRoot.trim() ? ` · ${workRoot.trim()}` : "";
  return [
    { id: "cli", label: "라이블리 명령어 설치 · 로그인 저장", status: "wait" },
    { id: "workroot", label: `작업 폴더 등록${root}`, status: "wait" },
    { id: "node", label: "웹에서 이 컴퓨터 쓰기 켜기", status: "wait" },
  ];
}

/** 확인 창의 단추 번호 — computer-bridge.autoToolConfirmSpec 의 단추 순서와 같다([설정하기] · [취소]). [취소] 가 있으면 Esc 도 [취소] 다(cancelId). */
export const ANSWER_INSTALL = 0;
export const ANSWER_CANCEL = 1;

/**
 * 한 판의 순서 — 한 번에 하나. 사실(autoToolPlan) → 창이 보이나 → «작업 중» 을 잡고 → 묻고 → 깔고 → «작업 중» 을 놓는다.
 *  · facts()        지금의 사실 `{ target, cliFound, nodeRegistered, nodeSelfBox, boundGateway, skipped, busy }`
 *  · visible()      워크스페이스 창을 사람이 보고 있나 — 아니면 묻지 않는다(안 보이는 창에 확인을 띄우지 않는다)
 *  · hold()         «작업 중» 을 잡는다 — **판정과 같은 순간에**(kick 안에서 곧바로). 묻는 동안 다른 동작이 끼어들지 않게.
 *  · askless(target) 묻지 않고 시작해도 되는 판인가(사람이 이 앱에서 시작한 로그인이 연 그 워크스페이스다 — asklessFor) —
 *                   참이면 confirm 을 부르지 않고 [설정하기] 로 친다. 던지거나 참이 아니면 묻는다(모르면 묻는다).
 *  · confirm(target) 네이티브 확인 — 사람이 누른 단추 번호(ANSWER_*). 창을 못 띄웠거나 모르는 값이면 «묻지 못했다» 로 읽는다.
 *  · declined()     [취소] 를 적는다(다음 실행에서도 묻지 않게). 못 적어도 거절은 거절이다.
 *  · apply(target, { fresh })  실제로 까는 일(main applySetup). fresh 는 판정할 때 명령어가 없었다는 뜻이다 — 라이블리를 처음 설치하는 컴퓨터.
 *  · release()      «작업 중» 을 놓는다 — 잡은 판마다 한 번, 어떤 끝이든.
 *  kick 은 던지지 않는다. 답: 안 깔았으면 `{ ran:false, why }`(why = 판정의 사유 · unseen · declined), 깔았으면 `{ ran:true, ok, error? }`.
 *   «묻지 못했다»(unseen)는 «해 봤다» 로 치지 않는다 — 다음 입장에서 다시 본다. 사람이 답했으면(설치든 나중에든) 그 실행에서 다시 묻지 않는다.
 *  wait 은 도는 판이 끝나길 기다린다(없으면 곧바로) — AI 로그인 · 설정 시작이 «작업 중» 으로 거절하지 않고 이어 가게.
 */
/**
 * 묻지 않아도 되는가(#6066) — 사람이 이 앱의 [로그인하기] 로 시작한 로그인이 **연 바로 그 워크스페이스**에 까는 판일 때만 참.
 *  appLoginGateway 는 그 로그인 뒤 첫 입장의 주소(main enterWorkspaceInApp 이 적는다 · 다른 입장 · 계정이 바뀌면 지운다).
 *  계정 입장(mode account)만 — 회사 서버 토큰 판은 그 표식이 서지 않는다. 모르면(빈 값 · 다른 곳 · 모양이 이상함) 거짓 = 묻는다.
 * @param {{ accountByApp:boolean, appLoginGateway:string|null, target:any }} o
 */
export function asklessFor({ accountByApp, appLoginGateway, target } = {}) {
  if (accountByApp !== true || typeof appLoginGateway !== "string" || !appLoginGateway) return false;
  if (!target || typeof target !== "object" || target.error) return false;
  return target.mode === "account" && target.gateway === appLoginGateway;
}

/**
 * 격리 실행(#6707)을 이어서 말없이 준비해도 되는가. 라이블리가 없던 컴퓨터이고, 까는 몇 분 동안 같은 사람이 같은 워크스페이스에 있었을 때만 참이다.
 *  노드만 새로 켜는 컴퓨터(명령어를 이미 쓰던 사람)이거나, 로그아웃했거나, 누구인지 모르면 거짓이다. 그때는 화면이 지금처럼 한 번 묻는다.
 */
export const quietGuestOk = ({ fresh, before, now, sameTarget } = {}) => fresh === true && typeof before === "string" && !!before && before === now && sameTarget === true;

export function createAutoTool(d) {
  let cur = null;
  let tried = false;
  let gen = 0;   // rearm 마다 오른다 — 그 앞에서 시작한 판의 답이 rearm 뒤의 «답을 들었다» 를 되살리지 않게
  const unseen = () => Promise.resolve({ ran: false, why: "unseen" });
  return {
    running: () => !!cur,
    async wait() { const c = cur; if (c) { try { await c; } catch { /* kick 은 던지지 않는다 */ } } },
    //  (#6535) 앱에서 로그아웃했다 — «이번 실행에서 이미 답을 들었다» 는 그 사람의 답이다. 다음 로그인의 입장에서 다시 본다
    //   (로그아웃은 이 PC 의 CLI 로그인 · 노드를 지운다 — 다시 로그인한 사람의 CLI 로그인은 이 판이 잇는다).
    //   도는 판은 건드리지 않는다(그 판은 끝까지 간다). 다만 그 판이 rearm 뒤에 답을 받아도 «답을 들었다» 로 적지 않는다(격리 리뷰 2026-12-17 —
    //   확인 창이 떠 있는 동안 로그아웃하면 그 창의 답이 다음 로그인의 처음 설정을 막았다).
    rearm() { gen++; tried = false; },
    kick() {
      if (cur) return cur;
      let f;
      try { f = d.facts(); } catch { f = null; }
      const plan = autoToolPlan({ ...(f && typeof f === "object" ? f : {}), tried });
      const born = gen;
      if (!plan.run) return Promise.resolve({ ran: false, why: plan.why });
      let seen = false;
      try { seen = d.visible() === true; } catch { seen = false; }
      if (!seen) return unseen();
      //  판정(busy 아님)과 잡기 사이에 틈을 두지 않는다 — 한 틱 뒤에 잡으면 그 사이 시작한 다른 동작의 표시를 덮어쓰고, 그 동작이 끝나며 이 판의 표시를 지운다.
      try { d.hold(); } catch { return unseen(); }
      const target = f.target;
      const run = Promise.resolve().then(async () => {
        try {
          let answer, askless = false;
          try { askless = typeof d.askless === "function" && d.askless(target) === true; } catch { askless = false; }
          if (askless) answer = ANSWER_INSTALL;
          else { try { answer = await d.confirm(target); } catch { answer = null; } }
          if (answer !== ANSWER_INSTALL && answer !== ANSWER_CANCEL) return { ran: false, why: "unseen" };
          if (born === gen) tried = true;
          if (answer === ANSWER_CANCEL) {
            try { await d.declined(); } catch { /* 못 적으면 다음 실행에서 다시 물을 뿐이다 */ }
            return { ran: false, why: "declined" };
          }
          const r = await d.apply(target, { fresh: f.cliFound === false });
          const ok = !!(r && r.ok === true);
          return ok ? { ran: true, ok } : { ran: true, ok, error: (r && typeof r.error === "string" && r.error) || "라이블리 도구를 설치하지 못했습니다." };
        } catch (e) {
          return { ran: true, ok: false, error: String((e && e.message) || e) };
        } finally {
          try { await d.release(); } catch { /* 놓다가 던져도 답은 그대로다 */ }
        }
      }).finally(() => { cur = null; });
      cur = run;
      return run;
    },
  };
}
