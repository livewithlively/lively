// 암호 관리(#5918) 로그인 저장 창 — 값은 이 창에서 메인으로만 간다(window.vaultSave · desktop/preload/vault-save.cjs).
//  바깥 연결이 없다(CSP connect-src 'none'). AI 가 보낸 말 · 이름은 글로만 넣는다(textContent / value — HTML 로 해석하지 않는다).
//  창 높이는 내용에 맞춘다 — 내용 높이를 재서 메인에 알린다(fit). 메인은 화면 안으로 자르고, 넘칠 때만 창 안에서 내려 본다.
//  2026-12-28(#6567) 암호 관리 화면과 같은 모양 — 사이트의 이름 · 로고는 메인이 앱에 든 표에서 찾아 준다(desktop/main/vault-site.mjs).
(() => {
  const $ = (id) => document.getElementById(id);
  const api = window.vaultSave;
  const S = { mode: "new", kind: "new", reason: "", ownTitle: "", defPol: null, site: null, icons: new Map() };   // kind: new(새 로그인) | auto(방금 한 로그인) | update(비밀번호 바꾸기) | ask(AI 부탁) | edit

  const setErr = (msg) => { const e = $("err"); e.textContent = msg || ""; e.classList.toggle("hidden", !msg); };
  const show = (id, on) => $(id).classList.toggle("hidden", !on);
  const policy = () => (document.querySelector('input[name="pol"]:checked') || {}).value || "ask";
  const UPDATE_WHY = {
    retry: "비밀번호를 다시 입력했습니다. 앞에서 저장한 비밀번호를 이것으로 바꿉니다.",
    fill: "아이디 없이 저장된 로그인이 있습니다. 거기에 이 아이디와 비밀번호를 저장합니다.",
  };
  const POL_HINT = {
    always: "AI가 부탁하면 묻지 않고 입력합니다.",
    ask: "입력하기 전에 이 앱이 물어봅니다. [입력]을 눌러야 입력합니다.",
    never: "AI는 이 로그인을 쓸 수 없습니다.",
  };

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

  // ── 사이트 로고 — 암호 관리 화면의 siteTile · look(apps/builtin/passwords/ui)과 같은 규칙 ──
  const TILE_HUES = [214, 262, 334, 8, 26, 168, 192, 236];
  function tileHue(seed) { let h = 0; for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0; return TILE_HUES[h % TILE_HUES.length]; }
  /** 그림에서 — 가장자리까지 칠해졌나(edge) · 작은 그림인가(small) · 가장 눈에 띄는 색(tint). */
  async function look(src) {
    const img = new Image();
    img.src = src;
    try { await img.decode(); } catch { return null; }
    const n = 32, cv = document.createElement("canvas");
    cv.width = n; cv.height = n;
    const g = cv.getContext("2d", { willReadFrequently: true });
    const small = img.naturalWidth > 0 && img.naturalWidth < 48 && !src.startsWith("data:image/svg");
    if (!g) return { small, edge: null, tint: null };
    g.drawImage(img, 0, 0, n, n);
    const d = g.getImageData(0, 0, n, n).data;
    const px = (x, y) => { const i = (y * n + x) * 4; return [d[i], d[i + 1], d[i + 2], d[i + 3]]; };
    const rgb = (c) => `rgb(${c.slice(0, 3).map(Math.round).join(" ")})`;
    const sides = [px(16, 1), px(1, 16), px(30, 16), px(16, 30)];
    const mean = [0, 1, 2].map((k) => sides.reduce((a, c) => a + c[k], 0) / sides.length);
    const bins = Array.from({ length: 12 }, () => [0, 0, 0, 0]);
    for (let i = 0; i < d.length; i += 4) {
      const [r, gr, b] = [d[i], d[i + 1], d[i + 2]];
      const hi = Math.max(r, gr, b), range = hi - Math.min(r, gr, b), w = (d[i + 3] / 255) * (range / 255) ** 2;
      if (w < 0.02) continue;
      const hue = hi === r ? ((gr - b) / range + 6) % 6 : hi === gr ? (b - r) / range + 2 : (r - gr) / range + 4;
      const at = bins[Math.floor(hue * 2) % 12];
      at[0] += r * w; at[1] += gr * w; at[2] += b * w; at[3] += w;
    }
    const top = bins.reduce((a, b) => (b[3] > a[3] ? b : a));
    return { small, edge: sides.every((c) => c[3] > 250) && !small ? rgb(mean) : null, tint: top[3] > 4 ? rgb(top.slice(0, 3).map((x) => x / top[3])) : null };
  }
  function setTile(t, cls, child) { t.className = `vs-tile ${cls}`; t.style.background = ""; t.replaceChildren(child); }
  const setTint = (c) => document.documentElement.style.setProperty("--site-tint", c);
  let drawn = 0;
  async function drawSite() {
    const mine = ++drawn, s = S.site, tiles = [$("tile"), $("done-tile")];
    if (!s) { document.documentElement.style.removeProperty("--site-tint"); for (const t of tiles) setTile(t, "vs-tile-new", lockIcon.cloneNode(true)); return; }
    const src = s.logo || S.icons.get(s.key);
    if (!src) {
      for (const t of tiles) { setTile(t, "vs-tile-letter", document.createTextNode((s.name || "?").charAt(0).toUpperCase())); t.style.setProperty("--tile-h", tileHue(s.key)); }
      setTint(s.tint || `hsl(${tileHue(s.key)} 60% 55%)`);
      return;
    }
    const i = await look(src);
    if (mine !== drawn) return;
    if (!i) { if (!s.logo) { S.icons.delete(s.key); void drawSite(); } return; }   // 읽지 못하는 그림이면 첫 글자로
    for (const t of tiles) {
      const img = new Image(); img.src = src; img.alt = ""; img.draggable = false;
      setTile(t, `${s.logo || i.edge ? "vs-tile-full" : "vs-tile-white"}${!s.logo && i.small ? " vs-tile-small" : ""}`, img);
      if (!s.logo && i.edge) t.style.background = i.edge;
    }
    setTint(s.tint || i.tint || "#8A93A3");
  }
  const lockIcon = $("tile").querySelector("svg").cloneNode(true);

  // ── 머리글 ──
  function drawHead() {
    const s = S.site, name = s ? s.name : "";
    const T = {
      auto: `${name} 로그인을 저장할까요?`,
      update: S.reason === "fill" ? `저장한 ${name} 로그인을 고칠까요?` : `저장한 ${name} 비밀번호를 바꿀까요?`,
      ask: name ? `${name} 로그인 저장` : "로그인 저장",
      new: name ? `${name} 로그인 저장` : "새 로그인",
      edit: S.ownTitle || (name ? `${name} 로그인` : "로그인"),
    };
    $("head-title").textContent = T[S.kind];
    const hosts = $("hosts").value.split(/[\s,]+/).map((h) => h.replace(/^https?:\/\//i, "").replace(/\/.*$/, "").replace(/^\./, "")).filter(Boolean);
    $("head-sub").textContent = hosts.join(", ");
    show("head-sub", hosts.length > 0 && !!s && hosts.join(", ") !== name);   // 이름이 곧 주소인 곳(공용 주소)은 두 번 적지 않는다
    void drawSite();
  }
  let siteTimer = 0;
  $("hosts").addEventListener("input", () => {
    clearTimeout(siteTimer);
    siteTimer = setTimeout(async () => { S.site = typeof api.site === "function" ? await api.site($("hosts").value.split(/[\s,]+/).filter(Boolean)[0] || "") : null; drawHead(); }, 250);
  });

  // ── 창 높이 맞추기 ──
  let lastH = 0;
  function fit() {
    if (!api || typeof api.fit !== "function") return;
    const view = [$("form-view"), $("done-view")].find((m) => !m.classList.contains("hidden"));
    const h = view ? Math.ceil(view.getBoundingClientRect().height) : 0;
    if (!h || h === lastH) return;
    lastH = h;
    void api.fit(h);
  }

  function unfold() {
    $("form-view").classList.remove("vs-folded");
    $("form-view").classList.add("vs-open");
  }
  //  기본값(S.defPol) — 새 로그인을 저장할 때 먼저 골라지는 권한. 저장한 로그인을 고치는 창에는 없다(메인이 null 을 준다).
  function syncPolicy(saved) {
    $("pol-hint").textContent = POL_HINT[policy()] || "";
    show("pol-def", S.defPol !== null);
    const same = policy() === S.defPol;
    show("pol-def-save", !same);
    $("pol-def-state").textContent = !same ? "" : saved === true ? "다음부터 이 권한이 먼저 선택됩니다." : "기본값";
    $("pol-def-state").classList.toggle("on", same && saved === true);
  }
  async function saveDefault() {
    const want = policy(), b = $("pol-def-save"), focused = document.activeElement === b;
    setErr("");
    b.disabled = true;
    let r = null;
    try { r = await api.setDefaultPolicy(want); } catch { r = null; }
    b.disabled = false;
    if (!r || !r.ok) { setErr((r && r.error) || "기본값을 저장하지 못했습니다. 다시 시도하세요."); return; }
    S.defPol = want;
    syncPolicy(policy() === want);   // 저장하는 사이 다른 권한을 골랐으면 버튼이 다시 나온다
    if (focused && policy() === want) document.querySelector('input[name="pol"]:checked').focus();   // 버튼이 사라졌다 — 키보드로 쓰는 사람이 자리를 잃지 않게
  }

  async function start() {
    const init = await api.init();
    if (!init) { setErr("저장 창을 열지 못했습니다. 창을 닫고 다시 시도하세요."); fit(); return; }
    S.mode = init.mode;
    S.kind = init.mode === "edit" ? "edit" : init.auto ? (init.auto_mode === "update" ? "update" : "auto") : init.from_tab ? "ask" : "new";
    S.reason = init.auto_reason || "";
    S.site = init.site || null;
    S.defPol = init.default_policy in POL_HINT && typeof api.setDefaultPolicy === "function" ? init.default_policy : null;
    if (S.site && init.icon) S.icons.set(S.site.key, init.icon);
    const auto = S.kind === "auto" || S.kind === "update";
    //  저절로 채운 이름(주소 · 사이트 이름)은 제목으로 쓰지 않는다 — 암호 관리 화면의 ownTitle 과 같은 뜻.
    const named = String(init.title || "").trim(), low = named.toLowerCase();
    S.ownTitle = !named || (S.site && [S.site.name.toLowerCase(), S.site.key, S.site.host, ...(init.hosts || [])].includes(low)) ? "" : named;

    const v = init.values || {};
    $("hosts").value = (init.hosts || []).join(", ");
    $("title").value = init.title || "";
    $("username").value = v.username || "";
    $("password").value = v.password || "";
    $("otp").value = v.otp || "";
    const pol = document.querySelector(`input[name="pol"][value="${["always", "ask", "never"].includes(init.ai_policy) ? init.ai_policy : "ask"}"]`);
    if (pol) pol.checked = true;
    syncPolicy();

    if (S.kind === "ask") {
      $("ask-text").textContent = init.message || "AI가 이 로그인을 저장해 달라고 부탁했습니다.";
      show("ask", true); show("ask-warn", true);
    }
    if (S.kind === "update") { $("why").textContent = UPDATE_WHY[S.reason] || "방금 다른 비밀번호로 로그인했습니다."; show("why", true); }
    show("never", auto);
    if (auto || S.kind === "ask") {
      //  사이트를 이미 안다 — 아이디 · 비밀번호만 보이고 나머지는 접어 둔다.
      show("more", true);
      $("form-view").classList.add("vs-folded");
    } else {
      $("card").prepend($("row-hosts"));   // 새 로그인 · 고치기 — 어느 사이트인지부터
    }
    show("pw-gen", !auto && !v.password);   // 이미 쓰는 비밀번호를 저장하는 창이면 새로 만들 일이 없다
    $("save").textContent = S.kind === "update" ? "바꾸기" : "저장";
    $("cancel").textContent = S.mode === "edit" ? "닫기" : S.kind === "update" ? "바꾸지 않기" : "저장 안 함";
    drawHead();
    await drawSite();
    //  방금 한 로그인이면 [저장]부터 — 아이디를 못 본 로그인은 아이디 칸부터(#6921 · 비운 채 저장되면 어느 계정인지 모른다).
    const first = auto ? (v.username ? "save" : "username") : !$("hosts").value ? "hosts" : !v.username ? "username" : "password";
    $(first).focus();
    if (typeof ResizeObserver === "function") { const ro = new ResizeObserver(() => fit()); ro.observe($("form-view")); ro.observe($("done-view")); }
    fit();
  }
  //  표에 없는 사이트의 그림이 늦게 왔다 — 그 사이트를 보이고 있을 때만 바꾼다.
  if (typeof api.onIcon === "function") api.onIcon(async (p) => {
    if (!p || typeof p.icon !== "string") return;
    const s = await api.site(p.host);
    if (s && !s.logo) { S.icons.set(s.key, p.icon); if (S.site && S.site.key === s.key) void drawSite(); }
  });

  // ── 보기 단추(눈) ──
  const EYE = "M2.5 12S6 5.8 12 5.8 21.5 12 21.5 12 18 18.2 12 18.2 2.5 12 2.5 12z";
  const svg = (paths, extra) => {
    const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("class", "vs-ic"); s.setAttribute("aria-hidden", "true");
    for (const d of paths) { const p = document.createElementNS(s.namespaceURI, "path"); p.setAttribute("d", d); s.append(p); }
    if (extra) { const c = document.createElementNS(s.namespaceURI, "circle"); for (const [k, v] of [["cx", 12], ["cy", 12], ["r", 2.8]]) c.setAttribute(k, v); s.append(c); }
    return s;
  };
  function setEye(b, on) {
    const label = `${b.dataset.name} ${on ? "가리기" : "보기"}`;
    $(b.dataset.eye).type = on ? "text" : "password";
    b.setAttribute("aria-pressed", String(on)); b.title = label; b.setAttribute("aria-label", label);
    b.replaceChildren(on ? svg([EYE, "M4.5 4.5l15 15"], true) : svg([EYE], true));
  }
  for (const b of document.querySelectorAll("[data-eye]")) { setEye(b, false); b.addEventListener("click", () => setEye(b, $(b.dataset.eye).type === "password")); }

  $("pw-gen").addEventListener("click", () => { $("password").value = generatePassword(); setEye(document.querySelector('[data-eye="password"]'), true); });
  $("more").addEventListener("click", () => { unfold(); $("title").focus(); });
  for (const r of document.querySelectorAll('input[name="pol"]')) r.addEventListener("change", () => syncPolicy());
  $("pol-def-save").addEventListener("click", () => { void saveDefault(); });
  $("cancel").addEventListener("click", () => { void api.cancel(); });
  $("never").addEventListener("click", () => { if (typeof api.never === "function") void api.never(); else void api.cancel(); });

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
        setErr((r && r.error) || "저장하지 못했습니다. 다시 시도하세요.");
        unfold();   // 고칠 칸이 접혀 있을 수 있다
        $("err").scrollIntoView({ block: "nearest" });
        btn.disabled = false;
        return;
      }
      //  저장했다 — 값 칸을 비우고 저장 위치를 보인다.
      for (const id of ["username", "password", "otp"]) $(id).value = "";
      const name = S.site ? S.site.name : "";
      $("done-title").textContent = S.kind === "edit" ? "고친 내용을 저장했습니다" : S.kind === "update" ? (S.reason === "fill" ? `저장한 ${name} 로그인을 고쳤습니다` : `저장한 ${name} 비밀번호를 바꿨습니다`) : `${name} 로그인을 저장했습니다`.trim();
      $("done-sub").textContent = $("head-sub").textContent;
      show("done-sub", !$("head-sub").classList.contains("hidden"));
      $("where").textContent = r.where || "";
      if (r.shared) $("elsewhere").textContent = "승인한 다른 컴퓨터에도 자동으로 저장됩니다.";
      show("form-view", false); show("done-view", true);
      $("ok").focus();
      fit();
    } catch (err) {
      setErr(String((err && err.message) || err));
      btn.disabled = false;
    }
  });
  $("ok").addEventListener("click", () => { void api.close(); });
  document.addEventListener("keydown", (e) => {
    const done = $("form-view").classList.contains("hidden");
    if (e.key === "Escape" || (done && e.key === "Enter")) { e.preventDefault(); void (done ? api.close() : api.cancel()); }
  });

  void start();
})();
