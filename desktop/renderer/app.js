// 로그인 창 (#5965 2026-12-07 «창은 하나» · #6914 온보딩과 같은 모양) — 화면은 넷이다: 여는 중 · 시작 · 회사 서버 주소 · 브라우저 로그인 대기.
//
//  ⚠ 이 파일은 판단하지 않는다. 어느 화면을 그릴지 · 무엇이 틀렸는지 · 주소가 맞는지는 메인이 정해서 준다
//   (IPC.SIGNIN 의 { screen, checking, error, failedAt, out, code, cloud, gw, own } · gatewayAdvice). 여기는 그리고, 누른 것을 메인에 알릴 뿐이다.
//  ⚠ 세션 · 토큰 · 승인 주소는 이 창에 오지 않는다 — 오는 것은 화면 이름 · 사유 · 연결 코드(사람이 견줘 보는 값) · 회사 서버 주소 · 버전뿐이다.
//  로그인이 끝나면 메인이 이 창을 내리고 워크스페이스 화면을 연다 — 이 창에는 «완료» 화면이 없다.
//  글은 원준이 정했다(2026-12-27). 무슨 일이 생겼는지 제목에서 말하고, 이유는 있는 그대로 적는다.
const $ = (id) => document.getElementById(id);
const api = window.lively;
const SCREENS = ["opening", "start", "server", "wait"];

let view = { screen: "start", checking: false, error: null, failedAt: "login", out: false, code: "", cloud: true, gw: "", own: false };
let busy = false;   // 단추를 누르고 메인의 답을 기다리는 중 — 두 번 누르지 않게

/** 시작 화면의 제목과 글 — 실패(사유가 있다) · 로그아웃 · 그 밖. */
function startText() {
  if (view.error) return { h: view.failedAt === "open" ? "라이블리를 열지 못했습니다" : "로그인하지 못했습니다", p: "" };
  if (view.out) return { h: "로그아웃되었습니다", p: "계속하려면 다시 로그인하세요." };
  return { h: "라이블리에 로그인하세요", p: "브라우저에 로그인된 계정이 있으면 자동으로 로그인됩니다." };
}

function render() {
  const scr = SCREENS.includes(view.screen) ? view.screen : "start";
  for (const s of SCREENS) $(`scr-${s}`).classList.toggle("hidden", s !== scr);
  const code = scr === "wait" ? String(view.code || "") : "";
  const failed = scr === "start" && !!view.error;
  //  글과 칸이 많은 화면(회사 서버 주소 · 코드 확인)에서는 리브가 작아지고, 실패하면 시무룩해진다.
  $("liv").classList.toggle("sm", scr === "server" || !!code);
  $("liv").classList.toggle("sad", failed);
  //  로그인 정보를 받은 뒤(checking 이 꺼진다)에는 계정을 확인한다는 글을 걷는다 — 그때는 워크스페이스를 여는 중이다.
  $("opening-p").classList.toggle("hidden", !view.checking);
  // 사유는 그 단추가 있던 화면에 적는다(메인이 실패한 갈래의 화면으로 돌려보낸다).
  const t = startText();
  $("start-h").textContent = t.h;
  $("start-p").textContent = t.p;
  $("start-err").textContent = failed ? view.error : "";
  //  회사 서버 입구 — 로그인 전 화면에 둔다. 실패 · 로그아웃에서는 회사 서버를 쓰던 컴퓨터일 때만 둔다(그 사람은 이 길로만 다시 들어온다).
  $("go-server").classList.toggle("hidden", !view.own && (failed || !!view.out));
  $("gw-err").textContent = scr === "server" ? (view.error || "") : "";
  // 연결 코드는 서버가 줬을 때만 보인다 — 브라우저 화면의 코드와 같은지 사람이 견줘 본다.
  //  코드가 없으면(#6004 브라우저의 로그인을 넘겨받는 길) 견줘 볼 것도 기한도 없다 — 코드 칸과 기한 안내를 숨긴다.
  for (const id of ["wait-k", "wait-code", "wait-ttl"]) $(id).classList.toggle("hidden", !code);
  $("wait-code").textContent = code;
  $("wait-h").textContent = code ? "브라우저에서 코드를 확인하세요" : "브라우저에서 로그인하세요";
  //  글 속 줄바꿈(\n)은 화면이 그대로 따른다(style.css .p pre-line).
  $("wait-p").textContent = code
    ? "브라우저 화면의 코드가 아래와 같으면 승인하세요.\n다르면 승인하지 마세요."
    : "가입한 계정으로 로그인하면 라이블리가 자동으로 열립니다.";
  $("ver").textContent = view.appVersion ? `버전 ${view.appVersion}` : "";
  //  시험용 번들이면 카드 아래에 표시를 단다(메인이 준 글 — 운영은 null 이라 보이지 않는다).
  $("channel").textContent = view.channel || "";
  $("meta").classList.toggle("qa", !!view.channel);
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
$("server-back").addEventListener("click", () => apply({ screen: "start", error: null, out: false }));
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
    || (view.gw && $("gw").value === view.gw ? "브라우저에서 받은 주소입니다. 회사 서버 주소가 맞으면 [다음]을 누르세요." : "https:// 는 생략해도 됩니다.");
}
$("gw").addEventListener("input", advise);
$("wait-cancel").addEventListener("click", () => { void api.loginCancel(); });
$("wait-reopen").addEventListener("click", () => { void api.loginReopen(); });

api.onSignin(apply);
api.getState().then((r) => apply(r && r.signin)).catch(() => render());
render();
