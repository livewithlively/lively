// 렌더러 (#1541 T2 · #5650) — 상태를 그리고 사람의 답을 메인에 넘긴다. **판단은 메인에 있다**(여긴 표시만).
//  window.lively 는 preload 가 노출한 함수 묶음뿐이다(ipcRenderer 원본은 안 넘어온다).
//
// 화면은 두 갈래다.
//  · 새 시작 흐름(#5650): 시작 → (회사 서버 주소) → 승인 대기 → 이 컴퓨터 설정 → 설정 중 → 완료 / 일부 실패.
//    메인이 setup 상태(screen·rows·account·found)를 보내고, 여기는 그걸 그린다. 로그인 버튼은 로그인만 한다.
//  · 앱 첫 화면(#5965): 시작(초대 링크·코드) → 초대 확인 → 가입 | 로그인 → 최초 승인 → 준비 → 이 컴퓨터 설정.
//    초대 확인부터 [승인하고 계속] 까지 이 창에서 한다. 메인이 setup.screen 으로 화면을 고르고 setup.af 로 내용을 준다
//    (표 · 세션은 오지 않는다). 여기서 메인으로 가는 것은 동작 이름과 그 화면의 입력값뿐이다(window.lively.appFirst).
//  · 평상시(설치 끝)와 «고쳐야 할 때»(구 CLI·토큰 거부): 종전 카드들(라이블리 화면·노드·점검·로그).
"use strict";

const $ = (id) => document.getElementById(id);
const show = (el, on) => el.classList.toggle("hidden", !on);
let state = {}, setup = {}, prompt = null, progress = null;
// 화면 안에서만 움직이는 자리 — 메인에 묻지 않는다(시작 ↔ 회사 서버 주소, 완료 화면을 닫음).
let localScreen = null;          // "server" | null
let doneDismissed = false;       // 완료·일부 실패 화면을 닫고 평상시로 갔나
// 고른 AI 도구 — 처음 그릴 때 «찾음» 을 모두 체크한다. 다시 찾기로 새로 찾은 도구도 체크에 더한다.
const picked = new Set();
const seenFound = new Set();
// 이미 답한 프롬프트 id — **다시 그리지 않는다**(답한 카드가 경쟁으로 되살아나는 걸 막는다). 새 실행이 시작되면 비운다.
const answeredPrompts = new Set();
// 앱 첫 화면(#5965)의 화면 이름 — 메인(app-first.mjs AF_SCREENS)과 같은 목록이다.
const AF = ["invite", "signup", "login", "forgot", "sent", "reset", "approve", "prep", "blocked"];
let shownScreen = null;          // 직전에 그린 화면 — 화면에 **들어올 때만** 입력칸을 채우거나 비운다(다시 그릴 때 치던 글을 지우지 않는다)
let afBusy = false;              // 서버 답을 기다리는 중 — 단추를 잠근다(두 번 눌러 두 번 가지 않게)
const af = () => setup.af || {};

const TOOLS = [
  { id: "claude", label: "Claude Code" },
  { id: "codex", label: "Codex", big: true },
  { id: "antigravity", label: "Antigravity" },
  { id: "cursor", label: "Cursor" },
  { id: "grok", label: "Grok Build" },
  { id: "opencode", label: "OpenCode" },
];

// ── 어느 화면인가 ────────────────────────────────────────────────────────────
// 판단 재료는 메인이 준다(state.ready · setup.screen). 여기선 그 둘을 화면 이름 하나로 접는다.
function currentScreen() {
  const needsFix = state.cliOutdated || state.cliBroken || state.tokenRejected;
  const v = setup.screen;
  if (v === "running") return "running";
  if ((v === "done" || v === "partial") && !doneDismissed) return v;
  // 앱 첫 화면(#5965)은 이미 설정을 마친 컴퓨터에서도 뜬다 — 새 팀의 초대 링크를 앱으로 받았을 때.
  if (v === "wait" || v === "setup" || AF.includes(v)) return v;
  if (state.ready) return "home";
  if (needsFix || state.busy) return "home";       // 고쳐야 할 때·종전 흐름 진행은 평상시 카드 자리에서
  if (localScreen === "server" || v === "server") return "server";
  return "start";
}

function render() {
  const scr = currentScreen();
  const entered = scr !== shownScreen;
  shownScreen = scr;
  // 화면을 떠나면 비밀번호 칸을 비운다 — 숨은 화면에 비밀번호가 남아 있지 않게.
  if (entered) for (const el of document.querySelectorAll('input[type="password"]')) el.value = "";
  for (const id of ["start", "server", "wait", ...AF, "setup", "running", "done", "partial", "home"]) show($("scr-" + id), scr === id);
  renderSide(scr);
  if (scr === "start") renderStart(entered);
  if (AF.includes(scr)) renderAf(scr, entered);
  if (scr === "server") $("gw-err").textContent = setup.screen === "server" ? (setup.error || "") : $("gw-err").textContent;
  if (scr === "wait") $("wait-code").textContent = setup.code || "";
  if (scr === "setup") renderSetup();
  if (scr === "running") renderRows($("run-rows"), setup.rows, true);
  if (scr === "partial") renderRows($("partial-rows"), setup.rows, false);
  if (scr === "done") renderDone();
  if (scr === "home") renderHome();
}

function renderSide(scr) {
  const step = { start: 1, server: 1, invite: 1, signup: 1, login: 1, forgot: 1, sent: 1, reset: 1, blocked: 1,
    wait: 2, approve: 2, prep: 2, setup: 3, running: 3, partial: 3, done: 4, home: 5 }[scr] || 1;
  for (const li of $("vsteps").children) {
    const n = Number(li.dataset.step);
    li.className = n < step ? "done" : n === step ? "on" : "";
  }
  const acc = setup.account;
  const email = acc?.email || acc?.name || (state.ready ? "" : "");
  const ws = acc?.workspace || (state.gatewayUrl ? hostOf(state.gatewayUrl) : "");
  show($("acct"), !!(acc || state.ready));
  $("acct-email").textContent = email || ws || "";
  $("acct-ws").textContent = email ? ws : "";
  $("acct-av").textContent = (email || ws || "L").trim().charAt(0).toUpperCase();
  // 설정을 시작하기 전까지만 계정을 바꿀 수 있다 — 설정 중에 바꾸면 반쯤 깔린 채 남는다.
  show($("notme"), !!acc && (scr === "setup" || scr === "wait"));
  $("ver").textContent = `앱 ${state.appVersion || "알 수 없음"} · ${state.kitVersion ? "키트 " + state.kitVersion : "키트 없음"}`;
  $("upd-note").textContent = state.updateNote || "";
  show($("apply-update"), !!state.updateReady);
  $("apply-update").disabled = !!state.busy;
}
const hostOf = (u) => { try { return new URL(u).host; } catch { return u || ""; } };

function renderStart(entered) {
  $("start-err").textContent = setup.screen === "start" ? (setup.error || "") : $("start-err").textContent;
  $("start-note").textContent = af().notice || "";
  // 확인하던 초대가 있으면(승인을 취소하고 돌아왔다) 칸을 채워 둔다 — 사람이 치던 글은 덮지 않는다.
  if (entered && af().code && !$("inv").value) $("inv").value = af().code;
  $("inv-go").disabled = !!state.busy || afBusy;
  $("go-cloud").disabled = !!state.busy || afBusy;
  $("go-server").disabled = !!state.busy || afBusy;
}

// ── 앱 첫 화면(#5965) ────────────────────────────────────────────────────────
const kvRow = (k, v, sub) => {
  const d = document.createElement("div"), dt = document.createElement("dt"), dd = document.createElement("dd");
  dt.textContent = k; dd.textContent = v || "";
  if (sub) { const sm = document.createElement("small"); sm.textContent = sub; dd.append(sm); }
  d.append(dt, dd);
  return d;
};
// 막힘 화면의 다음 걸음 — 이름은 메인이 주고(app-first.mjs blockFor), 글자만 여기서 붙인다.
const ACTION_LABEL = { back: "처음으로", "to-login": "기존 계정으로 로그인", "switch-account": "다른 계정으로 로그인", restart: "다시 시작", "to-forgot": "재설정 메일 다시 받기" };
const pwHint = (a) => `${(a.caps && a.caps.passwordMin) || 8}자 이상으로 정하세요.`;

function renderAf(scr, entered) {
  const a = af(), err = setup.error || "";
  const lock = (ids) => { for (const id of ids) $(id).disabled = afBusy || !!state.busy; };
  if (scr === "invite") {
    const inv = a.invite || {};
    $("invite-sub").textContent = inv.workspace ? "초대받은 팀과 이메일이 맞는지 확인하세요." : "라이블리 가입 초대입니다. 이메일이 맞는지 확인하세요.";
    const rows = [];
    if (inv.workspace) rows.push(kvRow("팀", inv.workspace, inv.coAdmin ? "공동 관리자로 초대받았습니다." : ""));
    if (inv.inviter) rows.push(kvRow("보낸 사람", inv.inviter));
    if (inv.emailFixed && inv.email) rows.push(kvRow("초대받은 이메일", inv.email, a.next === "login" ? "이 이메일의 계정이 있습니다. 다음 화면에서 로그인합니다." : "이 이메일이 라이블리 아이디가 됩니다."));
    if (!rows.length) rows.push(kvRow("초대", "라이블리 가입 초대"));
    $("invite-kv").replaceChildren(...rows);
    show($("invite-email-wrap"), !inv.emailFixed);
    if (entered) $("invite-email").value = inv.emailFixed ? "" : (a.email || "");
    $("invite-err").textContent = err;
    lock(["invite-go"]);
  }
  if (scr === "signup") {
    $("signup-email").textContent = a.email || "";
    $("signup-pw-hint").textContent = pwHint(a);
    if (entered) $("signup-agree").checked = false;
    const caps = a.caps || {};
    for (const [id, url] of [["signup-consent", caps.consentUrl], ["signup-terms", caps.termsUrl], ["signup-privacy", caps.privacyUrl]]) { show($(id), !!url); $(id).dataset.url = url || ""; }
    $("signup-err").textContent = err;
    lock(["signup-go"]);
  }
  if (scr === "login") {
    const inv = a.invite;
    $("login-sub").textContent = inv && inv.workspace ? `로그인하면 «${inv.workspace}» 팀 초대를 이어서 확인합니다.` : "쓰던 라이블리 계정으로 로그인합니다.";
    if (entered) $("login-email").value = a.email || "";
    $("login-err").textContent = err;
    lock(["login-go"]);
  }
  if (scr === "forgot") {
    if (entered) $("forgot-email").value = a.email || $("login-email").value || "";
    show($("forgot-nomail"), !!a.caps && a.caps.resetMail === false);
    $("forgot-err").textContent = err;
    lock(["forgot-go"]);
  }
  if (scr === "sent") {
    const st = a.sent || {};
    $("sent-sub").textContent = st.sent === false
      ? "이 서버는 지금 재설정 메일을 보낼 수 없습니다. 팀 관리자에게 문의해 주세요."
      : `${st.email || "입력한 이메일"} 주소로 재설정 링크를 보냈습니다. 링크는 ${st.minutes || 30}분 동안 쓸 수 있습니다.`;
  }
  if (scr === "reset") {
    $("reset-pw-hint").textContent = pwHint(a);
    $("reset-err").textContent = err;
    lock(["reset-go"]);
  }
  if (scr === "approve") {
    const t = a.target, acc = a.account || {}, list = a.workspaces || [];
    const rows = [kvRow("계정", acc.email || "", acc.name || "")];
    if (t && t.mode === "join") rows.push(kvRow("합류할 팀", t.workspace || "", [t.inviter ? `${t.inviter} 님의 초대` : "", t.coAdmin ? "공동 관리자" : ""].filter(Boolean).join(" · ")));
    else if (t && t.mode === "create") rows.push(kvRow("새 워크스페이스", t.workspace || "내 워크스페이스", "승인하면 내 공간을 새로 만듭니다."));
    else if (t && t.mode === "pick") { const w = list.find((x) => x.id === a.picked); rows.push(kvRow("워크스페이스", w ? w.name : "아래에서 고르세요", w ? w.role : "")); }
    rows.push(kvRow("이 컴퓨터", String(a.device || "").replace(/^lively-desktop@/, "") || "이 컴퓨터", "승인하면 이 컴퓨터가 이 계정으로 연결됩니다."));
    $("approve-kv").replaceChildren(...rows);
    const many = !!t && t.mode === "pick" && list.length > 1;
    show($("approve-pick-wrap"), many);
    $("approve-pick").replaceChildren(...(many ? list : []).map((w) => {
      const el = document.createElement("label"); el.className = "pick" + (w.id === a.picked ? " on" : "");
      const rb = document.createElement("input"); rb.type = "radio"; rb.name = "approve-ws"; rb.checked = w.id === a.picked; rb.disabled = afBusy;
      rb.addEventListener("change", () => { if (rb.checked) void afCall("pick", { workspace_id: w.id }); });
      const pn = document.createElement("span"); pn.className = "pn"; pn.textContent = w.name;
      const pr = document.createElement("span"); pr.className = "pr"; pr.textContent = w.role || "";
      el.append(rb, pn, pr);
      return el;
    }));
    show($("approve-admin-wrap"), !!a.canAdmin);
    if (entered || !a.canAdmin) $("approve-admin").checked = false;
    show($("approve-reload"), !t);
    show($("approve-go"), !!t);
    $("approve-err").textContent = err;
    lock(["approve-go", "approve-no", "approve-switch", "approve-reload"]);
  }
  if (scr === "prep") {
    const p = setup.prep || {}, failed = p.status === "failed";
    $("prep-title").textContent = !failed ? "워크스페이스를 준비하고 있습니다" : p.reason === "slow" ? "준비가 늦어지고 있습니다" : "워크스페이스를 열지 못했습니다";
    $("prep-sub").textContent = failed
      ? "승인은 끝났습니다. 앱을 닫아도 다시 열면 여기서 이어 갑니다."
      : `${p.name ? `«${p.name}» 워크스페이스를 여는 중입니다. ` : ""}새 공간은 1~3분 걸릴 수 있습니다.`;
    show($("prep-wait"), !failed);
    $("prep-note").textContent = p.status === "provisioning" ? "워크스페이스를 만들고 있습니다" : p.status === "retry" ? "서버 응답을 기다리고 있습니다" : "잠시만 기다려 주세요";
    $("prep-err").textContent = failed ? (p.error || "") : "";
    show($("prep-retry"), failed);
    $("prep-retry").disabled = afBusy;
  }
  if (scr === "blocked") {
    const b = a.block || {};
    $("block-title").textContent = b.title || "진행할 수 없습니다";
    $("block-msg").textContent = b.message || "";
    $("block-hint").textContent = b.hint || "";
    const acts = Array.isArray(b.actions) && b.actions.length ? b.actions : ["back"];
    //  첫 걸음이 주 단추다. 화면에는 뒤집어 놓는다 — 주 단추가 오른쪽 끝에 온다(다른 화면과 같은 자리).
    $("block-actions").replaceChildren(...acts.map((op, i) => {
      const btn = document.createElement("button"); btn.className = "btn " + (i === 0 ? "pri" : "sec");
      btn.textContent = ACTION_LABEL[op] || ACTION_LABEL.back; btn.disabled = afBusy;
      btn.addEventListener("click", () => void afCall(ACTION_LABEL[op] ? op : "back"));
      return btn;
    }).reverse());
  }
}

/** 앱 첫 화면의 동작 하나를 메인에 넘긴다. 화면과 사유는 메인이 보낸다(onSetup) — 화면이 안 바뀐 실패만 여기서 적는다. */
const AF_ERR = { start: "start-err", invite: "invite-err", signup: "signup-err", login: "login-err", forgot: "forgot-err", reset: "reset-err", approve: "approve-err", prep: "prep-err" };
async function afCall(op, args) {
  if (afBusy) return;
  afBusy = true; render();
  let r = null;
  try { r = await window.lively.appFirst(op, args); }
  catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
  finally { afBusy = false; render(); }
  const el = $(AF_ERR[currentScreen()] || "");
  if (r && !r.ok && r.error && el && !el.textContent) el.textContent = r.error;
}

function renderSetup() {
  const found = new Set(setup.found || []);
  for (const id of found) if (!seenFound.has(id)) { seenFound.add(id); picked.add(id); }
  $("tools-desc").textContent = found.size
    ? "연결할 AI 도구를 고르세요. 설치되지 않은 도구를 고르면 설치한 뒤 연결합니다."
    : "AI 도구를 찾지 못했습니다. 고른 도구는 설치한 뒤 연결합니다.";
  $("tools").replaceChildren(...TOOLS.map((t) => {
    const on = picked.has(t.id), has = found.has(t.id);
    const el = document.createElement("label");
    el.className = "tc " + (on ? "on" : has ? "" : "off");
    const logo = document.createElement("span"); logo.className = "hlogo" + (t.big ? " big" : "");
    const img = document.createElement("img"); img.src = `logos/${t.id}.svg`; img.alt = ""; logo.append(img);
    const tn = document.createElement("span"); tn.className = "tn";
    const b = document.createElement("b"); b.textContent = t.label;
    const st = document.createElement("span");
    if (has) { st.className = "ts ok"; st.append(document.createElement("i"), "찾음"); }
    else if (on) { st.className = "ts pk"; st.textContent = "설치 후 연결"; }
    else { st.className = "ts no"; st.textContent = "설치 안 됨"; }
    tn.append(b, st);
    const cb = document.createElement("input"); cb.type = "checkbox"; cb.checked = on;
    cb.addEventListener("change", () => { if (cb.checked) picked.add(t.id); else picked.delete(t.id); $("setup-err").textContent = ""; renderSetup(); });
    el.append(logo, tn, cb);
    return el;
  }));
  $("wr-path").textContent = setup.workRoot || "~/workspace";
  $("wr-path").title = setup.workRoot || "";
  show($("node-note"), setup.platform === "darwin" && $("opt-node").checked);
  $("setup-go").disabled = !!state.busy || picked.size === 0;
  $("setup-err").textContent = picked.size === 0 ? "AI 도구를 하나 이상 고르세요." : ($("setup-err").dataset.msg || "");
}

const ROW_ICON = { done: "✓", fail: "!", run: "", wait: "" };
function renderRows(box, rows, withBar) {
  const list = rows || [];
  box.replaceChildren(...list.map((r) => {
    const el = document.createElement("div"); el.className = "st " + (r.status || "wait");
    const ic = document.createElement("span"); ic.className = "ic"; ic.textContent = ROW_ICON[r.status] || "";
    const sx = document.createElement("span"); sx.className = "sx"; sx.textContent = r.label;
    if (r.status === "fail" && (r.reason || r.docs)) {
      const why = document.createElement("span"); why.className = "why"; why.textContent = r.reason || "";
      if (r.docs) {
        const a = document.createElement("button"); a.className = "linkbtn"; a.textContent = " 공식 설치 안내 열기";
        a.addEventListener("click", () => window.lively.openExternal(r.docs));
        why.append(a);
      }
      sx.append(why);
    }
    el.append(ic, sx);
    return el;
  }));
  if (withBar) {
    const doneN = list.filter((r) => r.status === "done" || r.status === "fail").length;
    $("run-bar").style.width = list.length ? Math.round((doneN / list.length) * 100) + "%" : "0%";
  }
}

function renderDone() {
  const items = [...(setup.installed || [])];
  if ((setup.rows || []).some((r) => r.id === "node" && r.status === "done")) items.push("웹에서 이 컴퓨터 쓰기");
  $("done-chips").replaceChildren(...items.map((t) => { const c = document.createElement("span"); c.className = "chip"; c.textContent = t; return c; }));
}

// ── 평상시 · 고쳐야 할 때 ────────────────────────────────────────────────────
function renderHome() {
  const s = state;
  const label = !s.cliFound ? "라이블리 명령어가 없습니다"
    : s.cliOutdated ? "라이블리 명령어 업데이트가 필요합니다"
      : s.cliBroken ? "라이블리 명령어를 실행할 수 없습니다"
        : !s.loggedIn ? "로그인이 필요합니다"
          : s.tokenRejected ? "로그인이 만료되었습니다. 다시 로그인하세요."
            : !s.kitInstalled ? "설치가 끝나지 않았습니다"
              : s.nodeState === "running" ? "웹에서 이 컴퓨터를 쓸 수 있습니다"
                : s.nodeState === "zombie" ? "웹 연결이 끊겼습니다"
                  : s.nodeState === "unknown" ? "연결 상태를 확인하는 중입니다"
                    : "설치를 마쳤습니다";
  $("status").textContent = state.busy && !s.ready ? "진행 중입니다" : label;
  $("sub").textContent = s.gatewayUrl || "";
  const ready = !!s?.ready;
  const needsFix = s.cliOutdated || s.cliBroken || s.tokenRejected;
  show($("gw-card"), !ready && !s.busy && !!needsFix);
  const gwIn = $("gw-fix");
  if (needsFix && s.gatewayUrl && !gwIn.value && document.activeElement !== gwIn) { gwIn.value = s.gatewayUrl; void previewFix(); }
  $("gw-title").textContent = s.cliBroken ? "라이블리 명령어 다시 설치" : s.cliOutdated ? "라이블리 명령어 업데이트" : s.tokenRejected ? "다시 로그인" : "워크스페이스 주소";
  // 실패 이유를 그대로 보여 준다 — 원문이 있어야 제보가 진단이 된다.
  $("gw-fix-hint").textContent = s.cliBroken
    ? `설치된 명령어를 실행할 수 없습니다. (${s.cliBroken}) 아래 주소에서 다시 받아 이어서 진행합니다.`
    : s.cliOutdated
      ? "설치된 명령어가 이 앱보다 오래돼 진행 상황을 읽지 못합니다. 아래 주소에서 최신으로 받아 이어서 진행합니다."
      : s.tokenRejected
        ? "서버가 이 컴퓨터의 로그인을 거부했습니다. 만료되었거나 회수되었습니다. 다시 로그인하면 이어서 진행합니다."
        : "";
  $("gw-fix-go").textContent = s.cliBroken ? "다시 설치" : s.cliOutdated ? "업데이트" : "다시 로그인";
  $("gw-fix-go").disabled = !!s.busy;
  show($("app-card"), ready);
  $("app-note").textContent = s?.webError || "웹과 같은 화면을 이 앱 안에서 씁니다.";
  $("app-note").classList.toggle("err", !!s?.webError);
  $("app-open").textContent = s?.webError ? "다시 시도" : "라이블리 열기";
  $("app-open").disabled = !!s.busy;
  show($("node-card"), ready);
  show($("tools-card"), ready);
  show($("stale-card"), !!s.staleInstall);
  $("stale-note").textContent = s.staleInstall || "";
  $("stale-clean").disabled = !!s.busy;
  for (const id of ["doctor", "kit-update", "logout"]) $(id).disabled = !!s.busy;
  // 노드 상태 문구 — 판정은 메인 한 자리(state.nodeState, #2215). 모를 때는 버튼을 잠그지 않는다.
  const ns = s.nodeState, zombie = ns === "zombie", running = ns === "running", stopped = ns === "stopped";
  $("node-state").textContent = ns === "unregistered" ? "아직 켜지 않았습니다."
    : zombie ? "실행 중이지만 서버에 연결돼 있지 않습니다. 다시 켜세요."
      : running ? `켜져 있습니다${s.nodeDaemon ? " · 컴퓨터를 켜면 자동으로 시작" : ""}`
        : ns === "unknown" ? "실행 여부를 확인하지 못했습니다."
          : "꺼져 있습니다.";
  const sleepEl = $("node-sleep");
  sleepEl.textContent = s.nodeSleepNote || "";
  sleepEl.classList.toggle("hidden", !s.nodeSleepNote);
  // 현재 상태에서 할 수 있는 동작만 보여 준다. 켜진 상태의 회색 '켜기'는 고장처럼 보인다.
  const startBtn = $("node-start"), stopBtn = $("node-stop");
  startBtn.textContent = zombie ? "다시 연결하기" : "연결 켜기";
  show(startBtn, !running || zombie);
  startBtn.disabled = !!s.busy;
  show(stopBtn, !stopped && !!s.nodeRegistered);
  stopBtn.disabled = !!s.busy;
  const al = $("app-autolaunch");
  al.closest("label").classList.toggle("hidden", s.appAutoLaunch === null || s.appAutoLaunch === undefined);
  al.checked = !!s.appAutoLaunch; al.disabled = !!s.busy;
  renderProgress(progress);
}

// 종전 흐름의 진행(노드·진단·고쳐야 할 때·구 게이트웨이) — 평상시 카드 자리에 그린다.
function renderProgress(p) {
  show($("progress-card"), !!p && (!p.done || p.ok === false) && setup.screen !== "running");
  // null = 새 실행의 시작 — 지난 실행의 질문·답 기억을 치운다(D6b).
  if (!p) { answeredPrompts.clear(); return; }
  $("progress-title").textContent = p.done ? (p.ok ? "완료" : "실패했습니다") : "진행 중";
  const pct = Number.isFinite(p.i) && Number.isFinite(p.n) && p.n > 0 ? Math.round((p.i / p.n) * 100) : null;
  $("bar-fill").style.width = pct === null ? "0%" : pct + "%";
  $("bar-fill").classList.toggle("indeterminate", pct === null && !p.done);
  const failed = !!(p.done && p.ok === false);
  show($("retry"), failed && !!state.retryable);
  show($("cancel"), !p.done);
  $("steps").replaceChildren(...(p.steps || []).map((st) => {
    const li = document.createElement("li");
    li.className = "step " + st.status;
    li.textContent = (st.status === "done" ? "✓ " : st.status === "fail" ? "✗ " : "· ") + st.label;
    return li;
  }));
}

function renderPrompt(p) {
  if (p && answeredPrompts.has(p.id)) p = null;
  prompt = p || null;
  show($("prompt-card"), !!p);
  if (!p) { show($("prompt-device"), false); show($("prompt-confirm"), false); return; }
  $("prompt-label").textContent = p.label || (p.kind === "device-code" ? "브라우저에서 승인하세요" : "확인이 필요합니다");
  show($("prompt-device"), p.kind === "device-code");
  show($("prompt-confirm"), p.kind === "confirm");
  if (p.kind === "device-code") {
    $("device-code").textContent = p.user_code || "";
    const url = p.verification_uri_complete || p.verification_uri || "";
    $("device-link").textContent = url;
    $("device-link").dataset.url = url;
  }
}

function log(line) {
  for (const id of ["log", "run-log"]) {
    const el = $(id);
    el.textContent += line + "\n";
    el.scrollTop = el.scrollHeight;
  }
}

// ── 배선: 새 시작 흐름 ───────────────────────────────────────────────────────
async function call(p, errEl) {
  if (errEl) errEl.textContent = "";
  const r = await p;
  if (r && !r.ok && r.error) { if (errEl) errEl.textContent = r.error; log("✗ " + r.error); }
  return r;
}
// [이미 계정이 있습니다] — 로그인만 한다. 메인이 이 앱 안의 로그인 화면으로 보낸다(#5965 · 옛 계정 서버만 브라우저 로그인).
$("go-cloud").addEventListener("click", () => { localScreen = null; void call(window.lively.loginStart("cloud"), $("start-err")); });
// 앱 첫 화면(#5965) — 초대 확인 · 가입 · 로그인 · 최초 승인. 값은 그 화면의 입력칸에서만 읽는다.
const onEnter = (id, btn) => $(id).addEventListener("keydown", (e) => { if (e.key === "Enter") $(btn).click(); });
$("inv-go").addEventListener("click", () => void afCall("invite", { invite: $("inv").value }));
onEnter("inv", "inv-go");
$("invite-go").addEventListener("click", () => void afCall("continue", { email: $("invite-email").value }));
onEnter("invite-email", "invite-go");
for (const id of ["invite-back", "signup-back", "login-back", "reset-back"]) $(id).addEventListener("click", () => void afCall("back"));
$("signup-go").addEventListener("click", () => void afCall("signup", { password: $("signup-pw").value, password2: $("signup-pw2").value, agree: $("signup-agree").checked }));
onEnter("signup-pw2", "signup-go");
for (const id of ["signup-consent", "signup-terms", "signup-privacy"]) $(id).addEventListener("click", (e) => { const u = e.currentTarget.dataset.url; if (u) window.lively.openExternal(u); });
$("login-go").addEventListener("click", () => void afCall("login", { email: $("login-email").value, password: $("login-pw").value }));
onEnter("login-email", "login-go"); onEnter("login-pw", "login-go");
$("login-forgot").addEventListener("click", () => void afCall("to-forgot"));
$("forgot-go").addEventListener("click", () => void afCall("forgot", { email: $("forgot-email").value }));
onEnter("forgot-email", "forgot-go");
for (const id of ["forgot-back", "sent-login"]) $(id).addEventListener("click", () => void afCall("to-login"));
$("reset-go").addEventListener("click", () => void afCall("reset", { password: $("reset-pw").value, password2: $("reset-pw2").value }));
onEnter("reset-pw2", "reset-go");
$("approve-go").addEventListener("click", () => void afCall("approve", { include_admin: $("approve-admin").checked }));
$("approve-no").addEventListener("click", () => void afCall("decline"));
$("approve-switch").addEventListener("click", () => void afCall("switch-account"));
$("approve-reload").addEventListener("click", () => void afCall("refresh"));
$("prep-retry").addEventListener("click", () => void afCall("retry-prep"));
$("go-server").addEventListener("click", () => { localScreen = "server"; $("gw-err").textContent = ""; render(); $("gw").focus(); });
$("server-back").addEventListener("click", () => { localScreen = null; setup = { ...setup, screen: null, error: null }; render(); });
// 입력 중 되비추기(#2044) — 정규화·판정은 메인이 한다. 오류는 막지 않고 알려 준다.
let previewSeq = 0;
$("gw").addEventListener("input", async () => {
  const seq = ++previewSeq;
  const a = await window.lively.gatewayAdvice($("gw").value);
  if (seq === previewSeq) $("gw-err").textContent = a?.error || "";
});
$("gw").addEventListener("keydown", (e) => { if (e.key === "Enter") $("gw-go").click(); });
$("gw-go").addEventListener("click", () => { void call(window.lively.loginStart("gateway", $("gw").value.trim()), $("gw-err")); });
$("wait-cancel").addEventListener("click", () => window.lively.loginCancel());
$("wait-reopen").addEventListener("click", () => window.lively.loginReopen());
$("notme").addEventListener("click", () => { picked.clear(); seenFound.clear(); localScreen = null; void window.lively.loginReset(); });
$("redetect").addEventListener("click", () => window.lively.redetect());
$("wr-pick").addEventListener("click", (e) => { e.preventDefault(); void window.lively.pickFolder(); });
$("opt-node").addEventListener("change", () => renderSetup());
$("setup-go").addEventListener("click", async () => {
  $("setup-err").dataset.msg = "";
  doneDismissed = false;
  const r = await window.lively.applySetup({ harnesses: TOOLS.map((t) => t.id).filter((id) => picked.has(id)), workRoot: $("opt-workroot").checked, node: $("opt-node").checked });
  if (r && !r.ok && r.error && setup.screen === "setup") { $("setup-err").dataset.msg = r.error; renderSetup(); }
});
$("setup-skip").addEventListener("click", () => { void call(window.lively.skipSetup(), $("setup-err")); });
$("run-detail").addEventListener("click", () => { const el = $("run-log"); show(el, el.classList.contains("hidden")); });
$("run-cancel").addEventListener("click", () => window.lively.cancel());
$("partial-retry").addEventListener("click", () => { doneDismissed = false; void window.lively.applySetup({ retry: true }); });
$("partial-skip").addEventListener("click", () => { doneDismissed = true; render(); if (state.ready) void openApp(); });
const openApp = async () => { const r = await window.lively.openApp(); if (r?.error) { $("app-note").textContent = r.error; log("✗ " + r.error); } };
$("done-open").addEventListener("click", () => { doneDismissed = true; render(); void openApp(); });
// «온보딩 도와줘» 복사(#1879). 클립보드가 막히면 글자를 선택해 준다 — 조용히 실패하면 복사된 줄 안다.
$("onboard-say").addEventListener("click", async () => {
  const el = $("onboard-say"), note = $("onboard-copied");
  try { await navigator.clipboard.writeText(el.textContent.trim()); note.textContent = "복사했습니다"; setTimeout(() => { note.textContent = "누르면 복사됩니다"; }, 1800); }
  catch { const r = document.createRange(); r.selectNodeContents(el); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); }
});

// ── 배선: 평상시 · 고쳐야 할 때 ───────────────────────────────────────────────
let previewFixSeq = 0;
const previewFix = async () => {
  const seq = ++previewFixSeq;
  const a = await window.lively.gatewayAdvice($("gw-fix").value);
  if (seq !== previewFixSeq) return;
  $("gw-fix-preview").textContent = a?.cmd ? a.cmd + "  → 이어서 로그인·설치" : "";
  $("gw-fix-err").textContent = a?.error || "";
};
$("gw-fix").addEventListener("input", () => { $("gw-fix-err").textContent = ""; void previewFix(); });
$("gw-fix").addEventListener("keydown", (e) => { if (e.key === "Enter") $("gw-fix-go").click(); });
$("gw-fix-go").addEventListener("click", () => { void call(window.lively.setGateway($("gw-fix").value.trim()), $("gw-fix-err")); });
$("app-open").addEventListener("click", openApp);
$("app-web").addEventListener("click", () => { if (state.gatewayUrl) window.lively.openExternal(state.gatewayUrl); });
$("cancel").addEventListener("click", () => window.lively.cancel());
const answer = (v) => { if (!prompt) return; answeredPrompts.add(prompt.id); window.lively.answer(prompt.id, v); renderPrompt(null); };
$("prompt-yes").addEventListener("click", () => answer(true));
$("prompt-no").addEventListener("click", () => answer(false));
$("device-link").addEventListener("click", (e) => { const u = e.currentTarget.dataset.url; if (u) window.lively.openExternal(u); });
$("node-start").addEventListener("click", () => void call(window.lively.run("node-start")));
$("node-stop").addEventListener("click", () => void call(window.lively.run("node-stop")));
$("app-autolaunch").addEventListener("change", (e) => window.lively.setAppAutoLaunch(e.target.checked));
$("retry").addEventListener("click", () => void call(window.lively.retry()));
$("doctor").addEventListener("click", () => void call(window.lively.run("doctor")));
$("kit-update").addEventListener("click", () => void call(window.lively.run("update")));
// 로그아웃은 되돌리기 어렵다(토큰이 지워지고 다시 로그인해야 한다) — 한 번 묻는다.
$("logout").addEventListener("click", async () => {
  if (!window.confirm("로그아웃하면 이 컴퓨터의 로그인 정보가 지워지고 다시 로그인해야 합니다.\n웹에서 이 컴퓨터 쓰기는 계속 켜져 있습니다.\n\n계속할까요?")) return;
  doneDismissed = false; picked.clear(); seenFound.clear();
  void call(window.lively.run("logout"));
});
$("stale-clean").addEventListener("click", async () => {
  $("stale-clean").disabled = true;
  const r = await window.lively.cleanupStale();
  if (r?.error) { log("✗ " + r.error); $("stale-clean").disabled = false; }
  else log("이전 버전을 제거합니다. 관리자 확인 창이 뜨면 «예»를 누르세요. 끝나면 앱이 다시 열립니다.");
});
$("apply-update").addEventListener("click", async () => {
  $("apply-update").disabled = true;
  $("upd-note").textContent = "앱을 다시 시작해서 적용합니다.";
  const r = await window.lively.applyUpdate();
  if (r?.error) { $("upd-note").textContent = r.error; $("apply-update").disabled = false; }
});
$("check-update").addEventListener("click", async () => {
  // 문구는 상태(state.updateNote)가 주도한다 — IPC 응답으로 덮으면 그 사이 도착한 진행률 문구를 옛 문구로 덮는다.
  const btn = $("check-update");
  btn.disabled = true; const label = btn.textContent; btn.textContent = "확인 중";
  try { const r = await window.lively.checkUpdate(); if (r?.error) $("upd-note").textContent = r.error; }
  finally { btn.disabled = false; btn.textContent = label; }
});

// ── 로그 두 축 ── '이번 작업'(CLI 가 지금 뱉는 것)과 '노드 로그'(파일)는 다른 축이다.
function setLogTab(tab) {
  $("tab-run").classList.toggle("on", tab === "run");
  $("tab-file").classList.toggle("on", tab === "file");
  show($("log"), tab === "run");
  show($("filelog"), tab === "file");
  show($("log-reload"), tab === "file");
  if (tab === "file") void loadFileLog(); else $("filelog-note").textContent = "";
}
async function loadFileLog() {
  $("filelog").textContent = "읽는 중";
  const r = await window.lively.readLog("node");
  if (!r?.ok) { $("filelog").textContent = ""; $("filelog-note").textContent = r?.error || "읽지 못했습니다."; return; }
  if (r.missing) { $("filelog").textContent = ""; $("filelog-note").textContent = "아직 로그가 없습니다. 웹에서 이 컴퓨터 쓰기를 한 번도 켜지 않았습니다."; return; }
  $("filelog").textContent = r.text || "(비어 있음)";
  $("filelog-note").textContent = r.truncated ? `마지막 ${r.lines}줄만 표시했습니다 · ${r.path}` : r.path;
  $("filelog").scrollTop = $("filelog").scrollHeight;
}
$("tab-run").addEventListener("click", () => setLogTab("run"));
$("tab-file").addEventListener("click", () => setLogTab("file"));
$("log-reload").addEventListener("click", () => void loadFileLog());

// frameless(#1541): macOS 신호등이 왼쪽 칸 위에 얹힌다 — CSS 가 여백으로 비키게 몸통에 표식을 단다.
if (/Mac/.test(navigator.platform || "")) document.body.classList.add("mac");
window.lively.onState((s) => { state = s || {}; render(); });
window.lively.onSetup((v) => { setup = v || {}; if (setup.screen) localScreen = null; render(); });
window.lively.onProgress((p) => {
  progress = p; renderProgress(p); renderPrompt(p?.prompt); render();
});
window.lively.onLog((l) => log(l.line));
window.lively.getState().then(({ state: s, progress: p, setup: v }) => { state = s || {}; setup = v || {}; progress = p; render(); renderPrompt(p?.prompt); });
