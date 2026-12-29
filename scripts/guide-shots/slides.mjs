// 영상의 장면 시간표를 만든다. 가이드의 단계 화면이 이 시간표대로 영상을 끊어 보여 준다(apps/builtin/learn/ui/clip-slides.ts).
//  딸린 모듈이 없다(가이드 시험이 이 파일만 불러 쓴다).

/**
 * 자막 한 줄이 한 장면이다. tl.beats = [{ dur, say?, card? }].
 *  · 같은 자막이 이어지는 구간은 한 장면으로 묶는다.
 *  · 자막이 없는 구간과 글자판(card)은 앞 장면에 붙인다. 맨 앞에 있으면 첫 장면에 붙인다.
 *  · 자막이 하나도 없으면 빈 배열이다(가이드는 그 단계의 한 줄 소개를 한 장면으로 쓴다).
 */
export function slidesOf(tl) {
  const out = []; let t = 0;
  for (const b of (tl && tl.beats) || []) {
    const say = b.card ? '' : (b.say || '');
    const last = out[out.length - 1];
    if (last && (last.say === say || !say)) last.t1 = t + b.dur;
    else out.push({ t0: t, t1: t + b.dur, say });
    t += b.dur;
  }
  if (out.length > 1 && !out[0].say) { out[1].t0 = out[0].t0; out.shift(); }
  if (out.every((s) => !s.say)) return [];
  const r2 = (x) => Math.round(x * 100) / 100;
  return out.map((s) => ({ t0: r2(s.t0), t1: r2(s.t1), say: s.say }));
}
