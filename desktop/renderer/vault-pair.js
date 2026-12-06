// 암호 관리(#5918) 다른 컴퓨터 승인 창 — window.vaultPair(desktop/preload/vault-pair.cjs)만 쓴다. 바깥 연결이 없다(CSP connect-src 'none').
//  원래 컴퓨터(show): 번호를 보이고 새 컴퓨터가 넣기를 기다린다. 새 컴퓨터(enter): 번호를 넣고 꾸러미를 기다린다.
//  컴퓨터 이름 · 말은 글로만 넣는다(textContent — HTML 로 해석하지 않는다).
(() => {
  const $ = (id) => document.getElementById(id);
  const api = window.vaultPair;
  let deadline = 0, timer = 0, finished = false;

  function tick() {
    const left = Math.max(0, deadline - Date.now());
    $("time").textContent = finished || !deadline ? "" : `${Math.floor(left / 60000)}분 ${String(Math.floor((left % 60000) / 1000)).padStart(2, "0")}초 안에 끝내세요`;
    if (!left && !finished && deadline) status("bad", "시간이 지났습니다", "처음부터 다시 하세요.");
  }
  function status(kind, title, detail) {
    for (const id of ["show", "enter"]) $(id).classList.add("hidden");
    $("status").classList.remove("hidden");
    $("dot").className = `vp-dot${kind === "ok" ? " ok" : kind === "bad" ? " bad" : ""}`;
    $("status-t").textContent = title || "";
    $("status-d").textContent = detail || "";
    if (kind === "ok" || kind === "bad") {
      finished = true;
      $("cancel").classList.add("hidden");
      $("ok").classList.remove("hidden");
      $("ok").focus();
      tick();
    }
  }

  async function start() {
    const init = await api.init();
    if (!init) { status("bad", "이 창을 열 수 없습니다", "닫고 다시 하세요."); return; }
    deadline = Number(init.deadline) || 0;
    timer = setInterval(tick, 1000); tick();
    $("sub").textContent = `이 컴퓨터(${init.label || "데스크톱 앱"}) ▸ 암호 관리`;
    if (init.mode === "show") {
      $("title").textContent = "새 컴퓨터 승인";
      $("show-lead").textContent = `«${init.peer_label}» 의 라이블리 앱 창에 아래 번호를 넣으세요. 번호가 맞으면 이 컴퓨터의 내 로그인을 그 컴퓨터로 잠가 보냅니다.`;
      $("code").textContent = `${String(init.code).slice(0, 3)} ${String(init.code).slice(3)}`;
      $("show").classList.remove("hidden");
    } else {
      $("title").textContent = "내 로그인 가져오기";
      $("enter-lead").textContent = `원래 쓰던 컴퓨터 «${init.peer_label}» 의 라이블리 앱 창에 보이는 번호 6자리를 넣으세요.`;
      $("enter").classList.remove("hidden");
      $("foot").classList.add("hidden");
      $("code-in").focus();
    }
  }

  api.onStatus((s) => {
    if (!s) return;
    if (s.kind === "wait" && s.title) status("wait", s.title, s.detail);
    else if (s.kind === "ok" || s.kind === "bad") { status(s.kind, s.title, s.detail); $("foot").classList.remove("hidden"); }
  });

  $("code-in").addEventListener("input", () => {
    const d = $("code-in").value.replace(/\D/g, "").slice(0, 6);
    $("code-in").value = d.length > 3 ? `${d.slice(0, 3)} ${d.slice(3)}` : d;
  });
  $("enter").addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = $("err");
    err.classList.add("hidden");
    const code = $("code-in").value.replace(/\D/g, "");
    if (code.length !== 6) { err.textContent = "번호는 숫자 6자리입니다."; err.classList.remove("hidden"); return; }
    $("go").disabled = true;
    const r = await api.submit(code);
    if (!r || !r.ok) { err.textContent = (r && r.error) || "번호를 확인하지 못했습니다."; err.classList.remove("hidden"); $("go").disabled = false; return; }
    $("code-in").value = "";
    $("foot").classList.remove("hidden");
    status("wait", "원래 컴퓨터가 확인하는 중입니다", "번호가 맞으면 내 로그인이 잠겨서 옵니다. 이 창을 닫지 마세요.");
  });
  for (const id of ["cancel", "cancel-enter"]) $(id).addEventListener("click", () => { void api.cancel(); });
  $("ok").addEventListener("click", () => { void api.close(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); void (finished ? api.close() : api.cancel()); } });
  window.addEventListener("unload", () => clearInterval(timer));
  void start();
})();
