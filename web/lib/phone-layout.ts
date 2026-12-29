// 50-mobile.css의 폰 화면 문턱. 셸을 불러오지 않고 공유한다.
export const PHONE_MQ = '(max-width: 640px)';

const watching = new Map<HTMLElement, () => void>();
let bound = false;
/** 지금 휴대폰 폭인가(#6920). 그린 뒤에 폭이 문턱을 넘으면(접는 폰을 펼침 · 창을 넓힘 · 틀이 아직 좁을 때 그려짐) again 을 부른다.
 *  폭에 따라 **구성**이 다른 화면만 쓴다 — 모양만 다르면 스타일의 @media 로 한다. host 마다 마지막 것 하나만 남는다. */
export function phoneWidth(host: HTMLElement, again: () => void): boolean {
  const mq = window.matchMedia(PHONE_MQ);
  if (!bound) {
    bound = true;
    mq.addEventListener('change', () => { for (const [h, f] of [...watching]) if (h.isConnected) f(); else watching.delete(h); });
  }
  if (watching.size > 40) for (const h of [...watching.keys()]) if (!h.isConnected) watching.delete(h);
  watching.set(host, again);
  return mq.matches;
}
