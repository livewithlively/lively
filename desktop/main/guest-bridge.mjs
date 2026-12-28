// 웹 화면의 «이 컴퓨터의 격리 실행» 칸과 앱 사이(#6707). 페이지가 준 값의 꼴을 보고, 네이티브 확인 창의 글을 만든다. 순수.
//  페이지가 시킨 내려받기, 폴더 열어 주기, 지우기는 여기서 만든 확인 창을 사람이 누른 뒤에만 한다. 페이지가 준 글은 창에 싣지 않는다.
//  라이블리를 처음 설치하는 컴퓨터의 첫 준비만 묻지 않는다(상민 2026-12-23). 그것은 페이지가 아니라 앱이 시작한다(guest-app begin).

const mb = (n) => `${Math.max(1, Math.round(n / 1_000_000)).toLocaleString("ko-KR")}MB`;
//  title 은 윈도우의 창 제목줄에만 보인다. 비워 두면 앱의 내부 이름(lively-desktop)이 나온다.
const title = "라이블리";
const spec = (go, message, detail) => ({ title, type: "question", buttons: [go, "취소"], defaultId: 1, cancelId: 1, noLink: true, message, detail });

/** 페이지가 고른 AI 도구. 배포 명세에 있는 것만 받는다. */
export function parseHarnesses(arg, known) {
  const list = Array.isArray(arg?.harnesses) ? arg.harnesses : null;
  if (!list || list.length > 8 || !list.every((x) => typeof x === "string" && known.includes(x))) return null;
  return [...new Set(list)];
}
/** 사람이 연결한 AI 계정(하네스 번호). 배포 명세에 없는 것은 뺀다. 알려 주지 않는 옛 화면이면 null 이다. */
export const parseAccounts = (arg, known) => (Array.isArray(arg?.accounts) ? known.filter((id) => arg.accounts.includes(id)) : null);
export const parseFolderId = (arg) => (typeof arg?.id === "string" && /^[0-9a-f]{12}$/.test(arg.id) ? arg.id : null);
export const parseOn = (arg) => (typeof arg?.on === "boolean" ? arg.on : null);
/** 고른 메모리(GB). 이 컴퓨터에서 고를 수 있는 값만 받는다. */
export const parseMemory = (arg, choices = []) => (choices.includes(arg?.gb) ? arg.gb : null);

const toolLine = (h) => `· ${h.name}: ${h.vendor}에서 직접 약 ${mb(h.bytes)}를 내려받습니다. 사용에는 ${h.vendor}의 약관이 적용됩니다.`;
export const toolSpec = (h) => spec("설치", `이 컴퓨터의 격리 실행에 ${h.name}를 설치할까요?`, toolLine(h));
/** 받을 크기를 어림해 적는다 — 1GB 앞뒤는 GB 로, 작으면 100MB 단위로. */
const about = (n) => (n >= 950_000_000 ? `약 ${(n / 1e9).toFixed(1).replace(/\.0$/, "")}GB` : `약 ${Math.max(1, Math.round(n / 1e8)) * 100}MB`);
/**
 * 허용. 사람에게 묻는 것은 이 창 하나다(나머지는 뒤에서 한다). 묻는 말은 «이 컴퓨터에서 AI가 일해도 되는가» 이고, 어느 파일을 보는지와 설치하는 크기만 덧붙인다(원준 2026-12-27).
 *  메모리, 적용되는 세션, 도구별 약관은 [나]의 격리 실행 칸(web/v2/me-guest.ts)이 말한다. 관리자 승인이 이어지는 윈도우만 한 줄을 더한다.
 */
export function enableSpec({ state, harnesses }) {
  const bytes = state.harnesses.filter((h) => harnesses.includes(h.id)).reduce((n, h) => n + h.bytes, state.bytes || 0);
  const lines = ["파일은 내가 고른 폴더만 볼 수 있어요.",
    ...(bytes ? [`허용하면 필요한 프로그램(${about(bytes)})을 설치해요.`] : []),
    ...(state.reason === "platform-off" ? ["다음 창에서 Windows 관리자 승인이 필요하고, 컴퓨터를 다시 시작해야 할 수 있어요."] : [])];
  return { ...spec("허용", "이 컴퓨터에서 AI가 일하도록 허용할까요?", lines.join("\n")), buttons: ["허용", "나중에"] };
}
/** Windows 기능의 승인만 남았다. 묻지 않고 준비를 시작한 컴퓨터(quiet)에서는 이것이 처음 보는 창이라, 왜 필요하고 무엇을 받고 있는지도 말한다. */
export const platformSpec = (state = {}) => spec("계속", "Windows의 가상화 기능을 켤까요?",
  ["라이블리가 AI를 이 컴퓨터 안의 전용 공간에서 실행하는 데 필요합니다.\n",
    "· «Windows 하이퍼바이저 플랫폼» 기능 하나를 켭니다. 다음 창에서 관리자 승인이 필요합니다.",
    "· 컴퓨터를 다시 시작해야 할 수 있지만 자동으로 다시 시작하지는 않습니다.",
    ...(state.quiet && state.bytes ? ["· 필요한 파일은 뒤에서 받고 있습니다. 승인하지 않으면 멈춥니다."] : []),
    "\n승인하지 않으면 기능을 켜지 않습니다. 중앙 컴퓨터에서 계속 일할 수 있습니다."].join("\n"));
/** 처음으로 준비가 끝났다는 알림. «격리 실행» 이라고 하지 않는다. 아직 연결한 AI 계정이 없으면 세션을 열 수 있다고 하지 않는다. */
export const preparedBanner = ({ tools, autolaunch }) => ({ title: "준비가 끝났어요", body: [
  tools ? "이제 이 컴퓨터에서 여는 AI 세션은 직접 연결한 폴더만 볼 수 있어요." : "AI 계정을 연결하면 이 컴퓨터에서도 AI가 일해요.",
  ...(autolaunch ? ["컴퓨터를 켤 때 라이블리 앱도 함께 켜져요."] : [])].join(" ") });
export const removeSpec = ({ state }) => spec("지우기", "이 컴퓨터의 격리 실행을 지울까요?",
  `전용 환경과 그 안의 작업 파일을 모두 지웁니다.${state.sessions ? ` 지금 돌고 있는 작업 ${state.sessions}개가 멈춥니다.` : ""} 되돌릴 수 없습니다.\n\n연결한 폴더의 원본 파일은 지우지 않습니다.`);
export const lanSpec = () => spec("허용", "격리 실행에서 사내 네트워크에 접속하게 할까요?",
  "AI가 이 컴퓨터가 닿는 사설망의 서버(사내 저장소, 데이터베이스 등)에 접속할 수 있게 됩니다. 이 컴퓨터 자체에는 여전히 접속할 수 없습니다. 언제든 다시 끌 수 있고, 끄면 바로 끊깁니다.");
/** 폴더 연결. 고른 경로는 사람이 방금 운영체제의 창에서 고른 것이라 그대로 보여 준다. 읽기 전용이 앞이다. */
export const folderSpec = (path) => ({ title, type: "question", buttons: ["읽기만 허용", "읽기와 쓰기 허용", "취소"], defaultId: 0, cancelId: 2, noLink: true,
  message: "이 폴더를 AI에게 어떻게 열어 줄까요?", detail: `${path}\n\n하위 폴더도 포함됩니다. 쓰기를 허용하면 AI가 파일을 고치거나 지울 수 있습니다. 이 컴퓨터의 격리 실행에서 도는 내 작업에만 보입니다.` });
/** 업데이트를 적용하려는데 작업을 켜 둔 채 다시 시작할 수 없는 때에만 묻는다(guest-app handOver). */
export const restartSpec = (n) => ({ title, type: "question", buttons: ["계속 실행", "다시 시작"], defaultId: 0, cancelId: 0, noLink: true,
  message: `이 컴퓨터에서 AI 작업 ${n}개가 돌고 있습니다`, detail: "앱을 다시 시작하면 이 작업들이 멈춥니다. 다시 시작한 뒤에 이어서 열 수 있습니다." });

const FOLDER_ERROR = {
  "folder-too-wide": "홈 폴더나 드라이브 전체는 연결할 수 없습니다. 작업에 필요한 폴더 하나를 골라 주세요.",
  "folder-private": "로그인 정보나 앱의 데이터가 들어 있는 폴더라 연결할 수 없습니다.",
  "folder-already": "이미 연결한 폴더입니다.",
  "folder-overlaps": "이미 연결한 폴더의 안이나 바깥에 있는 폴더입니다. 겹치지 않는 폴더를 골라 주세요.",
  "too-many-folders": "폴더는 8개까지 연결할 수 있습니다.",
  "folder-unavailable": "폴더를 열지 못했습니다. 접근 권한을 확인해 주세요.",
  "folder-changed": "고른 뒤에 폴더가 바뀌었습니다. 다시 골라 주세요.",
};
export const folderErrorText = (e) => FOLDER_ERROR[e?.message] ?? "폴더를 연결하지 못했습니다.";
/** 트레이에서 작업까지 멈추는 항목. 그냥 종료하면 작업은 계속 돈다(#6922). */
export const STOP_ALL = "작업 멈추고 완전히 종료";
/** 종료를 눌렀지만 작업이 돌고 있어 앱이 남았다는 알림. 창과 독 아이콘이 사라진 뒤라, 앱이 어디에 남아 있고 언제 끝나는지 말해 준다. */
export const stayBanner = (n, platform) => ({ title: `AI 작업 ${n}개는 계속 실행합니다`,
  body: `작업이 모두 끝나면 앱도 종료됩니다. 바로 멈추려면 ${platform === "darwin" ? "메뉴 막대" : "작업 표시줄 오른쪽"}의 라이블리 아이콘에서 [${STOP_ALL}]를 누르세요.` });
/** 트레이 한 줄. 아무 일도 없으면 줄을 그리지 않는다. */
export function trayLine(s) {
  if (!s?.enabled) return null;
  const t = { ready: s.sessions ? `작업 ${s.sessions}개 실행 중` : "켜져 있음", idle: "쉬는 중", preparing: s.percent === null ? "준비 중" : `준비 중 ${s.percent}%`, "needs-reboot": "컴퓨터 재시작 필요", unsupported: "쓸 수 없음", off: "꺼짐", "needs-consent": "준비 필요" }[s.state];
  return t ? `격리 실행: ${t}` : null;
}
