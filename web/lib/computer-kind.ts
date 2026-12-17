// computer-kind.ts — 컴퓨터 그림의 종류(#6555). 설정 «내 컴퓨터» 와 «가져오기» 가 같은 판정을 쓴다(한 컴퓨터가 두 곳에서 다른 그림이 되지 않게).
//
//  정본은 연결 프로그램이 잰 내장 배터리다(src/node/keep-awake.ts detectPowerHardware → keep_awake.hardware.battery).
//   배터리가 있으면 노트북, 없으면 데스크톱. UPS 는 배터리로 치지 않는다(재는 쪽에서 이미 뺀다).
//  아직 못 쟀을 때(옛 연결 프로그램 · 한 번도 보고하지 않은 컴퓨터)만 이름을 본다 — 이름은 사람이 바꿀 수 있고,
//   윈도우 기본 이름은 노트북도 DESKTOP-… 라서 재 본 값을 이기지 못한다.

export type ComputerKind = 'laptop' | 'desktop';

const LAPTOP_NAME = /macbook|laptop|notebook|노트북/i;

/** battery: 잰 값(참 = 내장 배터리 있음 · 거짓 = 없음) · null/undefined = 모름. hint: 모를 때만 보는 이름(이름 + id). */
export function computerKind(battery: boolean | null | undefined, hint: string): ComputerKind {
  if (battery === true) return 'laptop';
  if (battery === false) return 'desktop';
  return LAPTOP_NAME.test(hint) ? 'laptop' : 'desktop';
}
