// 세션 정보의 «CPU와 메모리» 줄 — 서버의 자원 응답을 고를 수 있는 사양과 사람 말로 옮긴다(#6705).
//  서버 응답의 뜻은 src/terminal/local-resources.ts 와 같다. 여기서 한도를 다시 계산하지 않는다 — 서버가 지금 줄 수 있다고 한 값 안에서만 고른다.
import { agoText } from './my-computers.js';

export interface SpecReport {
  status: string; reason?: string | null; version?: string; enforced?: boolean; appliesAt?: string | null;
  cpus?: number | null; memMb?: number | null; usedMb?: number | null;
  /** 파일 캐시를 뺀, 실제로 쥐고 있는 양. 옛 실행기는 싣지 않는다. */
  heldMb?: number | null;
  /** 작은 사양으로 시작한 세션이면 그 크기와, 지금 그 안에서 쓰고 있는지. */
  small?: { memMb: number; now: boolean };
  /** 쓰는 양이 줄면 저절로 내려갈 메모리(status releasing). */
  targetMemMb?: number;
  base?: { cpus: number | null; memMb: number | null }; available?: { cpus: number; memMb: number };
  /** 메모리 상한을 넘어 마지막으로 종료된 프로그램. */
  lastKilled?: { name: string; memMb: number; at: number } | null;
  /** 이 요청을 받을 수 있는 다른 컴퓨터(#6706). */
  alternatives?: unknown[];
  /** 컴퓨팅 크레딧을 쓰는 라이블리 서버의 세션이면, 지금 사양이 1시간에 쓰는 크레딧. */
  credit?: { perHour: number };
}
export interface SpecChoice { key: string; label: string; need: { cpus?: number; memMb?: number } | null }

/** 1536 → «1.5GB». 소수점 아래 한 자리까지만, 0 은 뗀다. */
export const gb = (mb: number): string => `${Math.round(mb / 102.4) / 10}GB`;
const cores = (n: number): string => `${Math.round(n * 100) / 100}코어`;
const spec = (memMb: number | null | undefined, cpus: number | null | undefined): string =>
  [memMb ? gb(memMb) : '메모리 상한 없음', cpus ? cores(cpus) : ''].filter(Boolean).join(' · ');

/** 1.17 → «1.2», 2 → «2». */
const times = (n: number): string => String(Math.round(n * 10) / 10);
/** 그 사양이 1시간에 쓰는 크레딧. 서버의 계산(src/capabilities/session-resources.ts creditRate)과 같은 식이다. 크레딧을 쓰지 않는 세션이면 null. */
function rateOf(r: SpecReport, memMb: number, cpus: number | null | undefined): number | null {
  return r.credit ? Math.max(1, r.base?.memMb ? memMb / r.base.memMb : 1, cpus && r.base?.cpus ? cpus / r.base.cpus : 1) : null;
}

/** 고를 수 있는 사양. need 가 null 이면 기본으로 돌려주기다. 상한이 없는 실행이면 빈 목록이다. */
export function specChoices(r: SpecReport): { choices: SpecChoice[]; current: string } {
  const base = r.base, room = r.available;
  if (r.enforced === false || !base?.memMb || !room) return { choices: [], current: '' };
  //  고르기 전에 크레딧이 얼마나 빨리 줄어드는지 보인다. 지금 사양의 것은 줄 아래(creditText)에 있어 다시 적지 않는다.
  const label = (memMb: number, cpus: number | null | undefined): string => {
    const rate = rateOf(r, memMb, cpus), now = memMb === r.memMb && (cpus ?? r.cpus) === r.cpus;
    return spec(memMb, cpus) + (rate && !now && times(rate) !== '1' ? ` · 크레딧 ${times(rate)}배` : '');
  };
  const out: SpecChoice[] = [{ key: 'base', label: `기본 ${label(base.memMb, base.cpus)}`, need: null }];
  for (const [key, by] of [['half', 1.5], ['twice', 2]] as const) {
    const memMb = Math.round((base.memMb * by) / 256) * 256;
    //  크레딧을 쓰는 세션은 CPU 도 메모리와 같은 배수까지만 함께 늘린다. 크레딧은 더 크게 늘린 쪽을 따르므로, 남는 CPU 를 다 주면 고른 것보다 빨리 준다.
    const cpus = base.cpus ? Math.max(base.cpus, r.credit ? Math.min(room.cpus, base.cpus * by) : room.cpus) : undefined;
    if (memMb > base.memMb && memMb <= room.memMb) out.push({ key, label: label(memMb, cpus), need: { memMb, ...(cpus ? { cpus } : {}) } });
  }
  const same = (c: SpecChoice): boolean => c.need ? c.need.memMb === r.memMb && (c.need.cpus ?? r.cpus) === r.cpus : r.memMb === base.memMb && r.cpus === base.cpus;
  const now = out.find(same);
  if (now) return { choices: out, current: now.key };
  //  AI 가 다른 값으로 바꿔 둔 경우 — 고른 적 없는 값으로 슬쩍 바꾸지 않고 지금 값을 그대로 보인다.
  return { choices: [{ key: 'now', label: `지금 ${spec(r.memMb, r.cpus)}`, need: null }, ...out], current: 'now' };
}

/** 지금 쓰는 양 한 마디. 못 재면 빈 글이다. */
export function usageText(r: SpecReport): string {
  const mb = r.heldMb ?? r.usedMb;
  return typeof mb === 'number' ? `${gb(mb)} 사용 중` : '';
}

/** 크레딧을 기본과 다른 속도로 쓰는 세션이면 그 속도. 아니면 빈 글이다. */
export function creditText(r: SpecReport): string {
  const per = r.credit ? times(r.credit.perHour) : '1';
  if (per === '1') return '';
  return r.small && r.credit!.perHour < 1 ? `지금은 1시간에 컴퓨팅 크레딧이 ${per}씩 줄어듭니다. 메모리를 ${r.small.memMb}MB보다 많이 쓰는 동안은 1씩 줄어듭니다`
    : `이 사양은 1시간에 컴퓨팅 크레딧이 ${per}씩 줄어듭니다`;
}

/** 메모리가 모자라 마지막으로 종료된 프로그램 한 줄. 없으면 빈 글이다. */
export function killedText(r: SpecReport, now: number): string {
  const k = r.lastKilled;
  return k ? `메모리가 모자라 종료한 프로그램: ${k.name} · ${gb(k.memMb)} · ${agoText(new Date(k.at).toISOString(), now)}` : '';
}

/** 바꾼 결과를 한두 문장으로. ok 가 거짓이면 사양이 요청대로 바뀌지 않은 것이다. */
export function specOutcome(r: SpecReport): { text: string; ok: boolean } {
  const elsewhere = r.alternatives?.length ? ' 다른 컴퓨터에는 여유가 있습니다. «사용하는 컴퓨터»를 바꾸면 이 대화를 이어서 쓸 수 있습니다.' : '';
  if (r.status === 'applied') return { ok: true, text: `사양을 바꿨습니다. 지금 ${spec(r.memMb, r.cpus)}입니다.${creditText(r) ? ` ${creditText(r)}.` : ''}` };
  if (r.status === 'releasing' && r.targetMemMb && r.targetMemMb !== r.base?.memMb) return { ok: true, text: `메모리는 아직 쓰는 중이라 그대로입니다. 사용이 줄면 ${gb(r.targetMemMb)}로 자동으로 줄어듭니다.` };
  if (r.status === 'releasing') return { ok: true, text: r.appliesAt ? 'CPU를 돌려줬습니다. 메모리는 아직 쓰는 중이라, 사용이 줄면 자동으로 돌려줍니다.'
    : 'CPU를 돌려줬습니다. 메모리는 아직 쓰는 중이라 그대로입니다. 작업이 끝난 뒤 다시 기본 사양을 골라 주세요.' };
  if (r.status === 'restart-required') {
    return r.appliesAt === 'next-turn' ? { ok: true, text: '이번 답이 끝나면 새 사양으로 이어집니다.' }
      : { ok: false, text: r.reason === 'memory-in-use' ? '지금 쓰는 메모리보다 작게 줄일 수 없습니다.' : '이 세션은 다시 열어야 사양을 바꿀 수 있습니다.' };
  }
  if (r.status === 'capacity') {
    return { ok: false, text: r.reason === 'workspace-memory' ? `이 워크스페이스가 더 받을 수 있는 메모리를 다 썼습니다. 다른 세션의 메모리를 돌려주면 늘릴 수 있습니다.${elsewhere}`
      : `지금 이 컴퓨터에 남은 자원이 부족합니다.${elsewhere || ' 잠시 뒤에 다시 시도해 주세요.'}` };
  }
  if (r.status === 'limit') return { ok: false, text: `이 세션에 허용된 최대 사양을 넘었습니다.${elsewhere}` };
  if (r.status === 'stale') return { ok: false, text: '그사이 사양이 바뀌었습니다. 다시 골라 주세요.' };
  if (r.reason === 'node-update-required') return { ok: false, text: '이 컴퓨터의 라이블리를 업데이트해 주세요.' };
  return { ok: false, text: '사양을 바꾸지 못했습니다. 잠시 뒤에 다시 시도해 주세요.' };
}
