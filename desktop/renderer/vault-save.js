// 암호 관리(#5918) 로그인 저장 창 — 값은 이 창에서 메인으로만 간다(window.vaultSave · desktop/preload/vault-save.cjs).
//  바깥 연결이 없다(CSP connect-src 'none'). AI 가 보낸 말 · 이름은 글로만 넣는다(textContent / value — HTML 로 해석하지 않는다).
(() => {
  const $ = (id) => document.getElementById(id);
  const api = window.vaultSave;
  let mode = "new";

  const setErr = (msg) => { const e = $("err"); e.textContent = msg || ""; e.classList.toggle("hidden", !msg); };
  const policy = () => (document.querySelector('input[name="pol"]:checked') || {}).value || "ask";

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

  async function start() {
    const init = await api.init();
    if (!init) { setErr("이 창을 열 수 없습니다 — 닫고 다시 하세요."); return; }
    mode = init.mode;
    $("head-title").textContent = mode === "edit" ? "로그인 보기 · 고치기" : "로그인 저장";
    $("head-sub").textContent = `이 컴퓨터(${init.label || "데스크톱 앱"})의 암호 관리 ▸ 내 로그인`;
    if (init.message) { $("ask-text").textContent = init.message; $("ask").classList.remove("hidden"); }
    //  사람이 라이블리 브라우저에서 직접 로그인해서 연 창(자동 저장 묻기) — AI 의 부탁이 아니다.
    if (init.auto) {
      $("ask-l").textContent = "방금 한 로그인";
      $("never").classList.remove("hidden");
      if (init.auto_mode === "update") {
        //  이미 저장해 둔 로그인의 비밀번호만 달라졌다 — 같은 칸을 바꾼다.
        $("head-title").textContent = "비밀번호 바꾸기";
        $("save").textContent = "바꾸기";
        $("hosts-hint").textContent = "저장해 둔 로그인의 사이트입니다. 이 주소(https)의 로그인 화면에만 넣습니다.";
      } else {
        $("hosts-hint").textContent = "방금 로그인한 탭의 주소입니다. 이 주소(https)의 로그인 화면에만 넣습니다.";
      }
    }
    $("hosts").value = (init.hosts || []).join(", ");
    if (init.from_tab) $("hosts-hint").textContent = "AI 가 연 탭의 주소입니다. 이 주소(https)의 로그인 화면에만 넣습니다 — 처음 보는 주소면 저장하지 마세요.";
    $("title").value = init.title || "";
    const v = init.values || {};
    $("username").value = v.username || "";
    $("password").value = v.password || "";
    $("otp").value = v.otp || "";
    if (v.otp) $("otp-box").open = true;
    const pol = document.querySelector(`input[name="pol"][value="${["always", "ask", "never"].includes(init.ai_policy) ? init.ai_policy : "ask"}"]`);
    if (pol) pol.checked = true;
    $("cancel").textContent = mode === "edit" ? "닫기" : "저장 안 함";
    if (init.auto) $("save").focus();
    else (mode === "edit" || $("title").value ? $(v.username || mode === "edit" ? "password" : "username") : $("title")).focus();
  }

  $("pw-show").addEventListener("click", () => {
    const p = $("password");
    const show = p.type === "password";
    p.type = show ? "text" : "password";
    $("pw-show").textContent = show ? "가리기" : "보기";
  });
  $("pw-gen").addEventListener("click", () => {
    const p = $("password");
    p.value = generatePassword();
    p.type = "text";
    $("pw-show").textContent = "가리기";
  });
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
      if (!r || !r.ok) { setErr((r && r.error) || "저장하지 못했습니다."); btn.disabled = false; return; }
      //  저장했다 — 값 칸을 비우고 «어디에» 를 보인다.
      for (const id of ["username", "password", "otp"]) $(id).value = "";
      $("done-title").textContent = mode === "edit" ? "고쳤습니다" : $("save").textContent === "바꾸기" ? "바꿨습니다" : "저장했습니다";
      $("where").textContent = r.where || "";
      $("form-view").classList.add("hidden");
      $("done-view").classList.remove("hidden");
      $("ok").focus();
    } catch (err) {
      setErr(String((err && err.message) || err));
      btn.disabled = false;
    }
  });
  $("ok").addEventListener("click", () => { void api.close(); });
  document.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === "Escape") && !$("done-view").classList.contains("hidden")) { e.preventDefault(); void api.close(); } });

  void start();
})();
