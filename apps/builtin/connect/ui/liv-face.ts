// 리브 얼굴 한 벌 — 팀 화면(team.ts)과 안내 그림(demo.ts)이 함께 쓴다. 둘이 서로를 부르지 않게 따로 둔다.
import { el } from '@lively/ui';

/** 홈페이지(lvly.io/team)의 리브 — public/media/liv-mascot.webp. */
export const LIV_FACE_SRC = 'media/liv-mascot.webp';

/** 리브 얼굴. 그림이 안 뜨면(옛 정적 자산) 민트 동그라미가 그 자리에 남는다(.cnh-liv 의 바탕). */
export function livFace(cls = ''): HTMLElement {
  const img = el('img', { src: LIV_FACE_SRC, alt: '', width: '64', height: '64', decoding: 'async', draggable: 'false' }) as HTMLImageElement;
  img.onerror = () => { img.remove(); };
  return el('span', { class: ('cnh-liv ' + cls).trim(), 'aria-hidden': 'true' }, img) as HTMLElement;
}
