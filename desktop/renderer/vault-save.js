// 암호 관리(#5918) 로그인 저장 창 — 값은 이 창에서 메인으로만 간다(window.vaultSave · desktop/preload/vault-save.cjs).
//  바깥 연결이 없다(CSP connect-src 'none'). AI 가 보낸 말 · 이름은 글로만 넣는다(textContent / value — HTML 로 해석하지 않는다).
//  창 높이는 내용에 맞춘다 — 내용 높이를 재서 메인에 알린다(fit). 메인은 화면 안으로 자르고, 넘칠 때만 창 안에서 내려 본다.
(() => {
  const $ = (id) => document.getElementById(id);
  const api = window.vaultSave;
  let mode = "new";

  const setErr = (msg) => { const e = $("err"); e.textContent = msg || ""; e.classList.toggle("hidden", !msg); };
  const policy = () => (document.querySelector('input[name="pol"]:checked') || {}).value || "ask";
  const POL_HINT = {
    ask: "AI 가 이 로그인을 넣기 전에 이 앱이 묻습니다.",
    always: "AI 가 묻지 않고 바로 넣습니다.",
    never: "AI 는 이 로그인을 쓸 수 없습니다.",
  };
  const POL_SHORT = { ask: "AI 매번 묻기", always: "AI 바로 넣기", never: "AI 쓰지 않음" };

  //  헷갈리는 글자(0 O o 1 l I)를 뺀 20자 — 브라우저 난수(crypto.getRandomValues).
  function generatePassword(len = 20) {
    const sets = ["ABCDEFGHJKLMNPQRSTUVWXYZ", "abcdefghijkmnpqrstuvwxyz", "23456789", "!#$%&*+-=?@^_"];
    const all = sets.join("");
    const pick = (s) => { const r = new Uint32Array(1); crypto.getRandomValues(r); return s[r[0] % s.length]; };
    const out = sets.map(pick);
    while (out.length < len) out.push(pick(all));
    for (let i = out.length - 1; i > 0; i--) { const r = new Uint32Array(1); crypto.getRandomValues(r); const j = r[0] % (i + 1); [out[i], out[j]] = [out[j], out[i]]; }
    return out.join("");
  }

  //  그림의 사이트 표 — 등록 가능한 이름의 첫 글자와 그 이름으로 정한 색(같은 사이트는 늘 같은 색).
  const FAV = ["#2D6BF0", "#6E56CF", "#D9731A", "#0FA37E", "#D6456B", "#0E8FB3"];
  //  등록 가능한 이름(accounts.google.com → google.com · login.example.co.kr → example.co.kr). 전체 주소는 «자세히» 의 웹사이트 칸에 있다.
  function siteOf(host) {
    const parts = String(host || "").toLowerCase().split(".").filter(Boolean);
    if (parts.length < 2 || /^\d+$/.test(parts[parts.length - 1])) return { site: parts.join("."), name: parts[0] || "" };
    const n = parts.length >= 3 && parts[parts.length - 1].length === 2 && /^(co|com|net|org|or|go|ac|ne|gov|edu)$/.test(parts[parts.length - 2]) ? 3 : 2;
    return { site: parts.slice(-n).join("."), name: parts[parts.length - n] || parts[0] };
  }
  function drawArt(host) {
    const { site, name } = siteOf(host);
    let h = 0;
    for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    $("art-fav").textContent = (name[0] || "?").toUpperCase();
    $("art-fav").style.setProperty("--fav", FAV[h % FAV.length]);
    $("art-host").textContent = site || host;
    $("art-host").title = host;
    $("art").classList.remove("hidden");
    $("form-view").classList.add("vs-has-art");
  }

  function syncPolicy() {
    const p = policy();
    $("pol-hint").textContent = POL_HINT[p] || "";
    const name = $("title").value.trim() || ($("hosts").value.split(",")[0] || "").trim();
    $("more-sum").textContent = [name, POL_SHORT[p]].filter(Boolean).join(" · ");
  }

  // ── 창 높이 맞추기 ──
  let lastH = 0;
  function fit() {
    if (!api || typeof api.fit !== "function") return;
    const view = [$("form-view"), $("done-view")].find((m) => !m.classList.contains("hidden"));
    if (!view) return;
    const h = Math.ceil(view.getBoundingClientRect().height);
    if (!h || h === lastH) return;
    lastH = h;
    void api.fit(h);
  }
  if (typeof ResizeObserver === "function") {
    const ro = new ResizeObserver(() => fit());
    ro.observe($("form-view"));
    ro.observe($("done-view"));
  }

  async function start() {
    const init = await api.init();
    if (!init) { setErr("이 창을 열 수 없습니다 — 닫고 다시 하세요."); fit(); return; }
    mode = init.mode;
    const hosts = init.hosts || [];
    const host = hosts[0] || "";
    $("head-title").textContent = mode === "edit" ? "로그인 보기 · 고치기" : "로그인 저장";
    $("head-sub").textContent = `이 컴퓨터(${init.label || "데스크톱 앱"})의 암호 관리 ▸ 내 로그인`;
    //  AI 가 부탁한 창이면 그 말을 따로 보인다(사람이 직접 로그인해서 뜬 창은 머리말이 같은 말을 한다).
    if (init.message && !init.auto) { $("ask-text").textContent = init.message; $("ask").classList.remove("hidden"); }
    if (host && mode !== "edit") drawArt(host);

    $("hosts").value = hosts.join(", ");
    $("title").value = init.title || "";
    const v = init.values || {};
    $("username").value = v.username || "";
    $("password").value = v.password || "";
    $("otp").value = v.otp || "";
    if (v.otp) $("otp-box").open = true;
    const pol = document.querySelector(`input[name="pol"][value="${["always", "ask", "never"].includes(init.ai_policy) ? init.ai_policy : "ask"}"]`);
    if (pol) pol.checked = true;

    if (init.auto) {
      //  사람이 라이블리 브라우저에서 직접 로그인해서 연 창 — 작게: 무엇을 저장하나(아이디 · 비밀번호)만 보이고 나머지는 «자세히».
      $("never").classList.remove("hidden");
      $("pw-gen").classList.add("hidden");   // 방금 쓴 비밀번호를 저장하는 창이다 — 새로 만들 일이 없다
      if (init.auto_mode === "update") {
        $("head-title").textContent = "비밀번호를 바꿀까요?";
        $("head-sub").textContent = `방금 다른 비밀번호로 로그인했습니다 — 저장해 둔 «${init.title || host}» 의 비밀번호를 이것으로 바꿉니다.`;
        $("save").textContent = "바꾸기";
        $("hosts-hint").textContent = "저장해 둔 로그인의 사이트입니다. 이 주소(https)의 로그인 화면에만 넣습니다.";
      } else {
        $("head-title").textContent = "이 로그인을 저장할까요?";
        $("head-sub").textContent = "저장해 두면 다음부터 AI 가 이 사이트에 대신 로그인할 수 있습니다.";
        $("hosts-hint").textContent = "방금 로그인한 탭의 주소입니다. 이 주소(https)의 로그인 화면에만 넣습니다.";
      }
    } else {
      //  새 로그인 · 고치기 — 다 펼친 양식. 웹사이트 · 이름을 맨 위로.
      $("more").open = true;
      $("more").classList.add("vs-flat");
      $("f").insertBefore($("site-block"), $("main-group"));
      if (init.from_tab) $("hosts-hint").textContent = "AI 가 연 탭의 주소입니다. 이 주소(https)의 로그인 화면에만 넣습니다 — 처음 보는 주소면 저장하지 마세요.";
    }
    $("cancel").textContent = mode === "edit" ? "닫기" : "저장 안 함";
    syncPolicy();
    if (init.auto) $("save").focus();
    else (mode === "edit" || $("title").value ? $(v.username || mode === "edit" ? "password" : "username") : $("title")).focus();
    fit();
  }

  $("pw-show").addEventListener("click", () => {
    const p = $("password");
    const show = p.type === "password";
    p.type = show ? "text" : "password";
    $("pw-show").setAttribute("aria-pressed", show ? "true" : "false");
    $("pw-show").title = show ? "가리기" : "보기";
    $("pw-show").setAttribute("aria-label", show ? "비밀번호 가리기" : "비밀번호 보기");
  });
  $("pw-gen").addEventListener("click", () => {
    const p = $("password");
    p.value = generatePassword();
    p.type = "text";
    $("pw-show").setAttribute("aria-pressed", "true");
    $("pw-show").title = "가리기";
  });
  for (const r of document.querySelectorAll('input[name="pol"]')) r.addEventListener("change", syncPolicy);
  $("title").addEventListener("input", syncPolicy);
  $("hosts").addEventListener("input", syncPolicy);
  $("cancel").addEventListener("click", () => { void api.cancel(); });
  $("never").addEventListener("click", () => { if (typeof api.never === "function") void api.never(); else void api.cancel(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("form-view").classList.contains("hidden")) { e.preventDefault(); void api.cancel(); } });

  $("f").addEventListener("submit", async (e) => {
    e.preventDefault();
    setErr("");
    const btn = $("save");
    btn.disabled = true;
    try {
      const r = await api.submit({
        title: $("title").value, hosts: $("hosts").value, username: $("username").value,
        password: $("password").value, otp: $("otp").value, ai_policy: policy(),
      });
      if (!r || !r.ok) {
        setErr((r && r.error) || "저장하지 못했습니다.");
        //  고칠 곳이 접힌 «자세히» 안일 수 있다(이름 · 웹사이트) — 펼쳐 보인다.
        if (!$("more").open) $("more").open = true;
        btn.disabled = false;
        return;
      }
      //  저장했다 — 값 칸을 비우고 «어디에» 를 보인다.
      for (const id of ["username", "password", "otp"]) $(id).value = "";
      $("done-title").textContent = mode === "edit" ? "고쳤습니다" : $("save").textContent === "바꾸기" ? "바꿨습니다" : "저장했습니다";
      $("where").textContent = r.where || "";
      $("form-view").classList.add("hidden");
      $("done-view").classList.remove("hidden");
      $("ok").focus();
      fit();
    } catch (err) {
      setErr(String((err && err.message) || err));
      btn.disabled = false;
    }
  });
  $("ok").addEventListener("click", () => { void api.close(); });
  document.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === "Escape") && !$("done-view").classList.contains("hidden")) { e.preventDefault(); void api.close(); } });

  void start();
})();
