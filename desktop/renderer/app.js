// 로그인 창 (#5965 2026-12-07 «창은 하나») — 화면은 셋뿐이다: 시작(단추 하나 + 자체 서버 링크) · 서버 주소 · 승인 대기.
//
//  ⚠ 이 파일은 판단하지 않는다. 어느 화면을 그릴지 · 무엇이 틀렸는지 · 주소가 맞는지는 메인이 정해서 준다
//   (IPC.SIGNIN 의 { screen, error, code, cloud, gw } · gatewayAdvice). 여기는 그리고, 누른 것을 메인에 알릴 뿐이다.
//  ⚠ 세션 · 토큰 · 승인 주소는 이 창에 오지 않는다 — 오는 것은 화면 이름 · 사유 · 연결 코드(사람이 견줘 보는 값) · 회사 서버 주소 · 버전뿐이다.
//  로그인이 끝나면 메인이 이 창을 내리고 워크스페이스 화면을 연다 — 이 창에는 «완료» 화면이 없다.
const $ = (id) => document.getElementById(id);
const api = window.lively;
const SCREENS = ["start", "server", "wait"];

let view = { screen: "start", error: null, code: "", cloud: true, gw: "" };
let busy = false;   // 단추를 누르고 메인의 답을 기다리는 중 — 두 번 누르지 않게

function render() {
  const scr = SCREENS.includes(view.screen) ? view.screen : "start";
  for (const s of SCREENS) $(`scr-${s}`).classList.toggle("hidden", s !== scr);
  // 사유는 그 단추가 있던 화면에 적는다(메인이 실패한 갈래의 화면으로 돌려보낸다).
  $("start-err").textContent = scr === "start" ? (view.error || "") : "";
  $("gw-err").textContent = scr === "server" ? (view.error || "") : "";
  // 연결 코드는 서버가 줬을 때만 보인다 — 브라우저 화면의 코드와 같은지 사람이 견줘 본다.
  const code = String(view.code || "");
  //  코드가 없으면(#6004 브라우저의 로그인을 넘겨받는 길) 견줘 볼 것도 기한도 없다 — 코드 칸과 기한 안내를 숨긴다.
  $("wait-chip").classList.toggle("hidden", !code);
  $("wait-ttl").classList.toggle("hidden", !code);
  $("wait-code").textContent = code;
  //  글 속 줄바꿈(\n)은 화면이 그대로 따른다(style.css .p pre-line) — 두 줄로 끊어 읽히게(2026-12-11 원준 «줄바꿈 좀»).
  $("wait-p").textContent = code
    ? "브라우저 화면의 코드가 아래와 같은지 확인하고\n승인하세요."
    : "브라우저에서 로그인을 마치면\n이 창은 저절로 닫힙니다.";
  $("ver").textContent = view.appVersion ? `버전 ${view.appVersion}` : "";
  //  시험용 번들이면 이름 옆에 표시를 단다(메인이 준 글 — 운영은 null 이라 그대로다).
  $("brand-name").textContent = view.channel ? `라이블리 ${view.channel}` : "라이블리";
  $("brand-tile").setAttribute("fill", view.channel ? "#A78BFA" : "#16C79A");   // 앱 아이콘과 같은 색 — 시험용 앱은 연보라(tools-gen-icon.mjs QA · #6846)
  document.body.classList.toggle("mac", view.platform === "darwin");
  for (const id of ["go-cloud", "go-server", "gw-go"]) $(id).disabled = busy;
}

function apply(v) {
  if (!v || typeof v !== "object") return;
  //  메인이 새 주소를 넘겼을 때만 칸을 채운다 — 화면 상태는 매번 통째로 오므로, 같은 값이면 사람이 고쳐 둔 글을 덮지 않는다.
  const filled = typeof v.gw === "string" && v.gw !== view.gw;
  view = { ...view, ...v };
  if (filled) { $("gw").value = view.gw; void advise(); }
  render();
}

/** 로그인을 시작한다 — 끝(성공 · 실패 · 취소)은 메인이 화면 상태로 알려 준다. 여기서는 단추만 잠갔다 푼다. */
async function login(mode, url) {
  if (busy) return;
  busy = true; render();
  try {
    const r = await api.loginStart(mode, url);
    // 메인이 화면 상태를 못 보냈을 때를 위한 안전망 — 답에 사유가 있으면 지금 화면에 적는다.
    if (r && r.ok === false && r.error && !view.error) apply({ error: r.error });
  } catch (e) { apply({ error: String((e && e.message) || e) }); }
  finally { busy = false; render(); }
}

$("go-cloud").addEventListener("click", () => login("cloud"));
$("go-server").addEventListener("click", () => { apply({ screen: "server", error: null }); $("gw").focus(); });
$("server-back").addEventListener("click", () => apply({ screen: "start", error: null }));
$("gw-go").addEventListener("click", () => login("gateway", $("gw").value));
$("gw").addEventListener("keydown", (e) => { if (e.key === "Enter") login("gateway", $("gw").value); });
// 주소칸 되비추기(#2044) — 치는 동안 메인이 «이렇게 읽었다 / 이건 그 주소가 아니다» 를 말해 준다. 판단은 메인이 한다.
let adviceSeq = 0;
async function advise() {
  const seq = ++adviceSeq;
  let a = null;
  try { a = await api.gatewayAdvice($("gw").value); } catch { a = null; }
  if (seq !== adviceSeq) return;   // 그 사이 더 쳤다 — 늦게 온 답으로 덮지 않는다
  $("gw-err").textContent = (a && a.error) || "";
  $("gw-hint").textContent = (a && a.hint)
    || (view.gw && $("gw").value === view.gw ? "브라우저에서 받은 주소입니다. 회사 라이블리 주소가 맞으면 [다음]을 누르세요." : "https:// 는 생략해도 됩니다.");
}
$("gw").addEventListener("input", advise);
$("wait-cancel").addEventListener("click", () => { void api.loginCancel(); });
$("wait-reopen").addEventListener("click", () => { void api.loginReopen(); });

api.onSignin(apply);
api.getState().then((r) => apply(r && r.signin)).catch(() => render());
render();
