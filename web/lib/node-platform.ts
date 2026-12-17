// web/lib/node-platform.ts — 실행 노드의 OS(platform) · 컴퓨터 이름 기억.
//
//  세션 목록의 node 배지는 id/name/online 만 실을 때가 있다(#6404 실측 · platform null).
//  /api/ui/nodes · terminal/config 의 nodes 에는 platform(win32/darwin/…)이 있으므로, 그 표를
//  여기 한곳에 모아 세션 제목 규칙(Windows 만 pane 제외)이 첫 렌더·갱신·복원 행에서 같은 값을 읽게 한다.
//  브라우저 OS·PC 이름 패턴으로 추측하지 않는다 — 실행 노드가 보고한 process.platform 만 쓴다.

import { remoteNodeOf } from './node-coord.js';

const byId = new Map<string, string>();
const nameById = new Map<string, string>();

/** 노드 목록에서 platform 과 컴퓨터 이름을 기억한다. 빈·모름은 지우지 않는다(직전 값을 지워 회귀하지 않게). */
export function rememberNodePlatforms(nodes: ReadonlyArray<{ id?: string | null; platform?: string | null; name?: string | null }> | null | undefined): void {
  for (const n of nodes || []) {
    const id = String(n?.id || '').trim();
    const p = String(n?.platform || '').trim();
    const nm = String(n?.name || '').trim();
    if (id && p) byId.set(id, p);
    if (id && nm) nameById.set(id, nm);
  }
}

/** 기억된 실행 노드 platform. 없으면 null(모름 — 추측하지 않는다). */
export function nodePlatformOf(nodeId: string | null | undefined): string | null {
  const id = String(nodeId || '').trim();
  return id ? (byId.get(id) || null) : null;
}

/** Windows 실행 노드인가 — win32 만 참. 대소문자 무시. 모름·다른 OS 는 거짓. */
export function isWinNodePlatform(platform: string | null | undefined): boolean {
  return String(platform || '').trim().toLowerCase() === 'win32';
}

/** 화면에 쓸 «돌아가는 컴퓨터» 이름. 노드 좌표(id)는 `laibeulliui-macmini` · `desktop-h5vvtbv` 처럼 기계가 읽는 꼴이라 사람에게 보이지 않는다.
 *  ① 좌표 없음 · 세션 호스트(이 게이트웨이의 세션)면 «중앙 컴퓨터» ② 행의 node 배지에 이름이 있으면 그 이름 ③ 없으면 노드 목록에서 기억해 둔 이름
 *  ④ 그래도 없으면 id. 이름 끝의 `.local` 은 뗀다(허브의 nodeLabel 과 같은 자). */
export function computerLabel(coord: string | null | undefined, badgeName?: string | null): string {
  const id = remoteNodeOf(coord);
  if (!id) return '중앙 컴퓨터';
  const nm = (String(badgeName || '').trim() || nameById.get(id) || '').replace(/\.local$/i, '').trim();
  return nm || id;
}

/** 시험·재시작용 — 기억 표를 비운다. */
export function clearNodePlatforms(): void {
  byId.clear();
  nameById.clear();
}
