// 암호 관리(#5918) 다른 컴퓨터 승인 창 — window.vaultPair(desktop/preload/vault-pair.cjs)만 쓴다. 바깥 연결이 없다(CSP connect-src 'none').
//  원래 컴퓨터(show): 번호를 보이고 새 컴퓨터가 입력하기를 기다린다. 새 컴퓨터(enter): 번호를 입력하고 꾸러미를 기다린다.
//  컴퓨터 이름 · 말은 글로만 넣는다(textContent — HTML 로 해석하지 않는다).
(() => {
  const $ = (id) => document.getElementById(id);
  const api = window.vaultPair;
  let deadline = 0, timer = 0, finished = false;

  function tick() {
    const left = Math.max(0, deadline - Date.now());
    $("time").textContent = finished || !deadline ? "" : `${Math.floor(left / 60000)}분 ${String(Math.floor((left % 60000) / 1000)).padStart(2, "0")}초 남았습니다`;
    if (!left && !finished && deadline) status("bad", "시간이 지났습니다", "처음부터 다시 하세요.");
  }
  function status(kind, title, detail) {
    for (const id of ["hero", "show", "enter"]) $(id).classList.add("hidden");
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

  //  창 높이를 내용에 맞춘다(저장 창과 같다) — 메인이 화면 안으로 자른다.
  let lastH = 0;
  function fit() {
    const h = Math.ceil($("view").getBoundingClientRect().height);
    if (!h || h === lastH || typeof api.fit !== "function") return;
    lastH = h;
    void api.fit(h);
  }

  async function start() {
    const init = await api.init();
    if (typeof ResizeObserver === "function") new ResizeObserver(() => fit()).observe($("view"));
    if (!init) { status("bad", "승인 창을 열지 못했습니다", "창을 닫고 다시 시도하세요."); return; }
    deadline = Number(init.deadline) || 0;
    timer = setInterval(tick, 1000); tick();
    if (init.mode === "show") {
      $("title").textContent = "새 컴퓨터 승인";
      $("lead").textContent = `${init.peer_label}의 라이블리 앱 창에 이 번호를 입력하세요. 번호가 맞으면 내 로그인을 암호화해 그 컴퓨터로 보냅니다.`;
      $("code").textContent = `${String(init.code).slice(0, 3)} ${String(init.code).slice(3)}`;
      $("show").classList.remove("hidden");
    } else {
      $("title").textContent = "내 로그인 가져오기";
      $("lead").textContent = `원래 쓰던 컴퓨터(${init.peer_label})의 라이블리 앱 창에 보이는 번호 6자리를 입력하세요.`;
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
    if (code.length !== 6) { err.textContent = "번호 6자리를 모두 입력하세요."; err.classList.remove("hidden"); return; }
    $("go").disabled = true;
    const r = await api.submit(code);
    if (!r || !r.ok) { err.textContent = (r && r.error) || "번호를 확인하지 못했습니다. 다시 시도하세요."; err.classList.remove("hidden"); $("go").disabled = false; return; }
    $("code-in").value = "";
    $("foot").classList.remove("hidden");
    status("wait", "원래 컴퓨터가 확인하는 중입니다", "번호가 맞으면 내 로그인을 암호화해 받습니다. 이 창을 닫지 마세요.");
  });
  for (const id of ["cancel", "cancel-enter"]) $(id).addEventListener("click", () => { void api.cancel(); });
  $("ok").addEventListener("click", () => { void api.close(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); void (finished ? api.close() : api.cancel()); } });
  window.addEventListener("unload", () => clearInterval(timer));
  void start();
})();
