// v2/new-device-guide.ts — «새 기기 안내 남음» 표식(#6583).
//  이미 가입한 계정으로 새 컴퓨터에 앱을 깔고 준비 영상(setup-film.ts)을 정상으로 마치면 적는다. 가져오기(connect-hub.ts)가 이 표식을 보고
//  처음 설정 띠 자리에 두 칸(이 컴퓨터 AI 연결 · 파일 올리기) 안내를 세우고, [홈으로] · [끝내기] · 이 컴퓨터 AI 가 연결된 채 떠날 때 지운다.
//  이 기기 · 이 워크스페이스의 사실이라 서버로 올리지 않는다(deviceStore). 키를 선언하는 곳은 여기 한 곳이다(shell-prefs 머리 주석).
import { deviceStore } from './shell-prefs.js';

const GUIDE_STORE = deviceStore('lively_v2_new_device_guide');   // `*_KEY` 로 두지 않는다 — gitleaks 오탐

export function hasNewDeviceGuide(): boolean {
  try { return localStorage.getItem(GUIDE_STORE) === '1'; } catch (_) { return false; }
}
export function markNewDeviceGuide(): void {
  try { localStorage.setItem(GUIDE_STORE, '1'); } catch (_) { /* 사파리 프라이빗 — 안내가 서지 않을 뿐이다 */ }
}
export function clearNewDeviceGuide(): void {
  try { localStorage.removeItem(GUIDE_STORE); } catch (_) { /* 저장 차단 */ }
}
