// 새 PC 에서 라이블리 도구(명령어) 설치를 먼저 권한다 (#6015 2026-12-10) — 판단과 순서. Electron 을 모른다(배선은 main.mjs).
//
//  왜: 실행 창을 없애며(057502a95) 그 안의 설정 걸음도 사라졌다. 그 뒤로 도구 설치는 설정 ▸ 내 컴퓨터의 [설정 시작] 을
//   사람이 찾아 눌러야만 시작됐고, 앱을 받아 처음 설정을 끝낸 사람이 «라이블리 도구가 아직 설치되지 않았습니다» 를 봤다.
//
//  무엇을: 계정으로 워크스페이스에 들어온 직후, 명령어가 **아예 없는** PC 면 한 번 묻고(네이티브 확인) «명령어 설치 · 로그인 저장»
//   한 줄만 밟는다. AI 도구 · 작업 폴더 · 웹에서 이 PC 쓰기는 하지 않는다(설정 칸에서 사람이 고른다).
//
//  ⚠ 묻지 않고 깔지 않는다 — 설치는 네이티브 확인 뒤에만 한다(#5650 «로그인은 로그인만» · desktop-core.test.mjs CB14).
//   워크스페이스 입장은 앱 주소(lively://open)로도 일어나고 그 링크는 누구나 만들어 보낼 수 있다. 묻지 않으면 링크 하나로
//   새 PC 가 남의 워크스페이스에 매인다.
//  좁게 한다 — 이미 명령어가 있거나(낡음 · 망가짐 포함), 이 PC 가 다른 워크스페이스에 매여 있거나, 사람이 «나중에» 를 골라 두었으면
//   묻지도 않는다. 답을 들은 뒤에는 그 실행에서 다시 묻지 않는다.

/** 주소의 출처(프로토콜 · 호스트 · 포트). 못 읽으면 null. 설정 칸의 «다른 워크스페이스에 매임» 판정(web computer-rules boundElsewhere)과 같은 잣대다. */
const originOf = (u) => { try { return new URL(String(u).trim()).origin; } catch { return null; } };

/**
 * 권할지 말지 — 위에서 아래로 먼저 걸리는 사유 하나.
 *  why: tried(이번 실행에서 이미 답을 들었다) · busy(다른 작업 중 — 해 본 것으로 치지 않는다) · target(어느 워크스페이스인지 모른다) ·
 *       mode(회사 서버에 직접 로그인한 판) · has-cli · skipped(«나중에») · bound-elsewhere(다른 워크스페이스에 매임)
 * @param {{ target:any, cliFound:boolean, boundGateway:string|null, skipped:boolean, busy:boolean, tried:boolean }} o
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
  if (f.cliFound) return no("has-cli");
  if (f.skipped) return no("skipped");
  //  매인 곳이 적혀 있으면 같은 출처일 때만 권한다 — 못 읽는 주소도 «다른 곳» 으로 본다(모르면 권하지 않는다).
  if (typeof f.boundGateway === "string" && f.boundGateway.trim()) {
    const bound = originOf(f.boundGateway), here = originOf(t.gateway);
    if (!bound || !here || bound !== here) return no("bound-elsewhere");
  }
  return { run: true };
}

/** 밟는 걸음(줄) — 한 줄뿐이다. applySetup 은 줄이 있는 걸음만 밟는다(도구 · 작업 폴더 · 노드 줄이 없다). */
export function cliRows() {
  return [{ id: "cli", label: "라이블리 명령어 설치 · 로그인 저장", status: "wait" }];
}

/**
 * 한 판의 순서 — 한 번에 하나. 사실을 보고(autoToolPlan) → 묻고(ask) → 깐다(apply). 답을 들은 뒤에는 그 실행에서 다시 묻지 않는다.
 *  · facts()      지금의 사실 `{ target, cliFound, boundGateway, skipped, busy }`
 *  · ask(target)  네이티브 확인. "yes" · "no" · 그 밖(창이 안 보여 묻지 못했다 — «해 봤다» 로 치지 않는다)
 *  · later()      «나중에» 를 적는다(다음 실행에서도 묻지 않게). 못 적어도 거절은 거절이다.
 *  · apply(target) 실제로 까는 일(main applySetup)
 *  · end()        한 판이 끝났다(«작업 중» 을 내린다) — 물어본 판마다 한 번, 어떤 끝이든.
 *  kick 은 던지지 않는다. 답: 안 깔았으면 `{ ran:false, why }`(why = 판정의 사유 · unseen · declined), 깔았으면 `{ ran:true, ok, error? }`.
 *  wait 은 도는 판이 끝나길 기다린다(없으면 곧바로) — AI 로그인 · 설정 시작이 «작업 중» 으로 거절하지 않고 이어 가게.
 * @param {{ facts:() => object, ask:(target:object) => Promise<string>, later:() => any, apply:(target:object) => Promise<{ok:boolean, error?:string}>, end?:() => any }} d
 */
export function createAutoTool(d) {
  let cur = null;
  let tried = false;
  return {
    running: () => !!cur,
    async wait() { const c = cur; if (c) { try { await c; } catch { /* kick 은 던지지 않는다 */ } } },
    kick() {
      if (cur) return cur;
      let f;
      try { f = d.facts(); } catch { f = null; }
      const plan = autoToolPlan({ ...(f && typeof f === "object" ? f : {}), tried });
      if (!plan.run) return Promise.resolve({ ran: false, why: plan.why });
      const target = f.target;
      //  자리를 먼저 잡고 일을 시작한다 — 묻는 사이의 kick 이 창을 또 띄우지 않고, 곧바로 던져도 자리가 남지 않게(끝에서 한 번 비운다).
      const run = Promise.resolve().then(async () => {
        try {
          let answer;
          try { answer = await d.ask(target); } catch { answer = null; }
          if (answer !== "yes" && answer !== "no") return { ran: false, why: "unseen" };
          tried = true;
          if (answer === "no") {
            try { await d.later(); } catch { /* 못 적으면 다음 실행에서 다시 물을 뿐이다 */ }
            return { ran: false, why: "declined" };
          }
          const r = await d.apply(target);
          const ok = !!(r && r.ok === true);
          return ok ? { ran: true, ok } : { ran: true, ok, error: (r && typeof r.error === "string" && r.error) || "라이블리 도구를 설치하지 못했습니다." };
        } catch (e) {
          return { ran: true, ok: false, error: String((e && e.message) || e) };
        } finally {
          try { if (d.end) await d.end(); } catch { /* 끝 처리가 던져도 답은 그대로다 */ }
        }
      }).finally(() => { cur = null; });
      cur = run;
      return run;
    },
  };
}
