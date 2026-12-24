// 웹 화면의 «이 컴퓨터의 격리 실행» 칸과 앱 사이(#6707). 페이지가 준 값의 꼴을 보고, 네이티브 확인 창의 글을 만든다. 순수.
//  페이지가 시킨 내려받기, 폴더 열어 주기, 지우기는 여기서 만든 확인 창을 사람이 누른 뒤에만 한다. 페이지가 준 글은 창에 싣지 않는다.
//  라이블리를 처음 설치하는 컴퓨터의 첫 준비만 묻지 않는다(상민 2026-12-23). 그것은 페이지가 아니라 앱이 시작한다(guest-app begin).
import { ALLOW_SANDBOX } from "./guest-policy.mjs";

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

const toolLine = (h) => `· ${h.name}: ${h.vendor}에서 직접 약 ${mb(h.bytes)}를 내려받습니다. 사용에는 ${h.vendor}의 약관이 적용됩니다.`;
export const toolSpec = (h) => spec("설치", `이 컴퓨터의 격리 실행에 ${h.name}를 설치할까요?`, toolLine(h));
/**
 * 준비하기. 사람에게 묻는 것은 이 창 하나다(나머지는 뒤에서 한다). 그래서 무엇이 달라지는지, 무엇을 얼마나 어디서 받는지를 모두 적는다.
 *  direct 는 이 컴퓨터에서 직접 도는 노드가 있어, 세션을 열 때 직접 실행을 고를 수 있다는 뜻이다.
 */
export function enableSpec({ state, harnesses, accounts = null, platform, autolaunch, direct = false }) {
  const tools = state.harnesses.filter((h) => harnesses.includes(h.id)), after = accounts ? state.harnesses.filter((h) => !harnesses.includes(h.id) && !accounts.includes(h.id)) : [];
  const lines = [
    `· 앱과 웹에서 이 컴퓨터에 새로 여는 세션에 적용됩니다.${direct ? " 세션을 열 때 직접 실행을 고를 수도 있습니다." : ""}`,
    `· 터미널에서 직접 켠 AI는 지금처럼 실행됩니다. ${platform === "win32" ? "쓰고 있는 WSL과 도커" : "쓰고 있는 개발 도구와 도커"} 설정은 바꾸지 않습니다.`,
    state.bytes ? `· 라이블리의 전용 리눅스 환경 약 ${mb(state.bytes)}를 내려받습니다.` : "· 라이블리의 전용 리눅스 환경은 이 컴퓨터에 이미 받아 둔 것을 씁니다.",
    ...tools.map(toolLine),
    ...after.map((h) => `· 나중에 ${h.vendor} 계정을 연결하면 ${h.name}도 ${h.vendor}에서 약 ${mb(h.bytes)}를 내려받습니다.`),
    `· 켜져 있는 동안 메모리를 최대 ${Math.round((state.size?.memoryMb ?? 0) / 1024)}GB까지 씁니다. 작업이 없으면 10분 뒤에 끕니다.`,
    ...(platform === "win32" ? [`· ${ALLOW_SANDBOX}`] : []),
    ...(autolaunch ? [] : ["· 컴퓨터를 켤 때 라이블리 앱을 함께 켭니다. 설정에서 끌 수 있습니다."]),
    ...(state.reason === "platform-off" ? ["· «Windows 하이퍼바이저 플랫폼» 기능을 켭니다. 다음 창에서 관리자 승인이 필요합니다. 컴퓨터를 다시 시작해야 할 수 있지만 자동으로 다시 시작하지는 않습니다."] : []),
  ];
  return { ...spec("준비하기", "이 컴퓨터의 AI 세션을 격리해서 실행할까요?",
    `AI가 이 컴퓨터 안의 전용 공간에서만 일합니다. 이 컴퓨터의 파일은 직접 연결한 폴더만 볼 수 있습니다.\n\n${lines.join("\n")}\n\n준비는 뒤에서 하므로 그동안 계속 일할 수 있습니다.`), buttons: ["준비하기", "나중에"] };
}
/** Windows 기능의 승인만 남았다. 묻지 않고 준비를 시작한 컴퓨터(quiet)에서는 이것이 처음 보는 창이라, 왜 필요하고 무엇을 받고 있는지도 말한다. */
export const platformSpec = (state = {}) => spec("계속", "Windows의 가상화 기능을 켤까요?",
  ["라이블리가 AI를 이 컴퓨터 안의 전용 공간에서 실행하는 데 필요합니다.\n",
    "· «Windows 하이퍼바이저 플랫폼» 기능 하나를 켭니다. 다음 창에서 관리자 승인이 필요합니다.",
    "· 컴퓨터를 다시 시작해야 할 수 있지만 자동으로 다시 시작하지는 않습니다.",
    ...(state.quiet && state.bytes ? [`· 필요한 파일 약 ${mb(state.bytes)}는 뒤에서 내려받고 있습니다. 승인하지 않으면 멈춥니다.`] : []),
    `· ${ALLOW_SANDBOX}`,
    "\n승인하지 않으면 기능을 켜지 않습니다. 중앙 컴퓨터에서 계속 일할 수 있습니다."].join("\n"));
/** 처음으로 준비가 끝났다는 알림. 아직 연결한 AI 계정이 없으면 세션을 열 수 있다고 하지 않는다. */
export const preparedBanner = ({ tools, autolaunch }) => ({ title: "격리 실행 준비가 끝났습니다", body: [
  tools ? "이제 이 컴퓨터에 여는 AI 세션은 전용 공간에서 실행되고, 직접 연결한 폴더만 볼 수 있습니다." : "AI 계정을 연결하면 그 AI의 도구를 받아 이 컴퓨터의 전용 공간에서 실행합니다.",
  ...(autolaunch ? ["컴퓨터를 켤 때 라이블리 앱도 함께 켜집니다."] : [])].join(" ") });
export const removeSpec = ({ state }) => spec("지우기", "이 컴퓨터의 격리 실행을 지울까요?",
  `전용 환경과 그 안의 작업 파일을 모두 지웁니다.${state.sessions ? ` 지금 돌고 있는 작업 ${state.sessions}개가 멈춥니다.` : ""} 되돌릴 수 없습니다.\n\n연결한 폴더의 원본 파일은 지우지 않습니다.`);
export const lanSpec = () => spec("허용", "격리 실행에서 사내 네트워크에 접속하게 할까요?",
  "AI가 이 컴퓨터가 닿는 사설망의 서버(사내 저장소, 데이터베이스 등)에 접속할 수 있게 됩니다. 이 컴퓨터 자체에는 여전히 접속할 수 없습니다. 언제든 다시 끌 수 있고, 끄면 바로 끊깁니다.");
/** 폴더 연결. 고른 경로는 사람이 방금 운영체제의 창에서 고른 것이라 그대로 보여 준다. 읽기 전용이 앞이다. */
export const folderSpec = (path) => ({ title, type: "question", buttons: ["읽기만 허용", "읽기와 쓰기 허용", "취소"], defaultId: 0, cancelId: 2, noLink: true,
  message: "이 폴더를 AI에게 어떻게 열어 줄까요?", detail: `${path}\n\n하위 폴더도 포함됩니다. 쓰기를 허용하면 AI가 파일을 고치거나 지울 수 있습니다. 이 컴퓨터의 격리 실행에서 도는 내 작업에만 보입니다.` });
export const quitSpec = (n) => ({ title, type: "question", buttons: ["계속 실행", "앱 종료"], defaultId: 0, cancelId: 0, noLink: true,
  message: `이 컴퓨터에서 AI 작업 ${n}개가 돌고 있습니다`, detail: "앱을 종료하면 이 작업들이 멈춥니다. 앱을 다시 켜면 이어서 열 수 있습니다." });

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
/** 트레이 한 줄. 아무 일도 없으면 줄을 그리지 않는다. */
export function trayLine(s) {
  if (!s?.enabled) return null;
  const t = { ready: s.sessions ? `작업 ${s.sessions}개 실행 중` : "켜져 있음", idle: "쉬는 중", preparing: s.percent === null ? "준비 중" : `준비 중 ${s.percent}%`, "needs-reboot": "컴퓨터 재시작 필요", unsupported: "쓸 수 없음", off: "꺼짐", "needs-consent": "준비 필요" }[s.state];
  return t ? `격리 실행: ${t}` : null;
}
