// lib/cron-words.ts: 예약의 시각을 사람 말로 풀고 다음 실행을 센다(#6702). 순수 함수만 둔다. 자동화 화면(admin-automation.ts)이 쓴다.
//  해석은 서버와 같다: 다섯 칸의 뜻은 src/scheduler/cron-expr.ts, 언제 도는지는 cron-due.ts 와 engine.ts 의 isDue.
//  둘이 어긋나면 화면이 다른 시각을 약속하게 된다. scripts/cron-words.test.mjs 가 같은 식으로 서버와 맞춰 본다.

export interface CronTime {
  min: Set<number>; hr: Set<number>; dom: Set<number>; mon: Set<number>; dow: Set<number>;
  /** 일 · 요일 칸이 * 가 아닌가. 둘 다 적으면 어느 하나라도 맞는 날에 돈다. */
  domR: boolean; dowR: boolean;
}
const DAY = ['일', '월', '화', '수', '목', '금', '토'];
const two = (n: number): string => String(n).padStart(2, '0');

function field(f: string, lo: number, hi: number): Set<number> | null {
  const out = new Set<number>();
  for (const part of f.split(',')) {
    const m = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(part);
    if (!m || (m[1] === '*' && m[2] != null)) return null;
    const step = m[3] == null ? 1 : Number(m[3]), a = m[1] === '*' ? lo : Number(m[1]);
    const b = m[2] != null ? Number(m[2]) : m[1] === '*' || step > 1 ? hi : a;
    if (step < 1 || a < lo || b > hi || a > b) return null;
    for (let v = a; v <= b; v += step) out.add(v);
  }
  return out;
}
/** 다섯 칸을 읽는다. 하나라도 틀리면 null. */
export function parseCron(expr: string): CronTime | null {
  const f = String(expr || '').trim().split(/\s+/);
  if (f.length !== 5) return null;
  const min = field(f[0], 0, 59), hr = field(f[1], 0, 23), dom = field(f[2], 1, 31), mon = field(f[3], 1, 12), dow = field(f[4], 0, 7);
  if (!min || !hr || !dom || !mon || !dow) return null;
  return { min, hr, dom, mon, dow, domR: f[2] !== '*', dowR: f[4] !== '*' };
}

const sorted = (s: Set<number>): number[] => [...s].sort((a, b) => a - b);
/** 처음부터 끝까지 같은 간격으로 채워졌으면 그 간격. 아니면 0. */
const evenly = (l: number[], size: number): number => {
  const d = l.length > 1 ? l[1] - l[0] : 0;
  return d && l[0] === 0 && l.every((v, i) => v === i * d) && l[l.length - 1] + d >= size && size % d === 0 ? d : 0;
};
const inARow = (l: number[]): boolean => l.length > 2 && l.every((v, i) => v === l[0] + i);

function dayWords(c: CronTime): string {
  const mon = c.mon.size < 12 ? sorted(c.mon).map((m) => m + '월').join(', ') : '';
  const dom = c.domR ? sorted(c.dom).map((d) => d + '일').join(', ') : '';
  const w = sorted(new Set([...c.dow].map((d) => d % 7))), key = w.join('');
  const dow = !c.dowR || w.length === 7 ? '' : key === '12345' ? '평일' : key === '06' ? '주말' : '매주 ' + w.map((d) => DAY[d]).join(', ') + '요일';
  const date = dom ? (mon ? mon + ' ' : '매월 ') + dom : '';
  if (date && dow) return date + '과 ' + dow;
  if (date) return date;
  return dow ? (mon ? mon + ' ' : '') + dow : mon ? mon + ' 매일' : '매일';
}
/** «평일 09:00» 처럼 푼다. 틀린 식이면 빈 글자. */
export function cronWords(expr: string): string {
  const c = parseCron(expr);
  if (!c) return '';
  const h = sorted(c.hr), m = sorted(c.min), day = dayWords(c), every = day === '매일' ? '' : day + ' ';
  const span = h.length < 24 && inARow(h) ? h[0] + '시부터 ' + h[h.length - 1] + '시까지 ' : '';
  const step = m.length === 60 ? 1 : evenly(m, 60);
  if (step && (h.length === 24 || span)) return every + span + step + '분마다';
  const mins = m.map((v) => v + '분').join(', ');
  if (h.length === 24) return every + '매시 ' + mins;
  if (m.length === 1 && evenly(h, 24)) return every + evenly(h, 24) + '시간마다 ' + mins;
  if (span) return every + span + '매시 ' + mins;
  if (h.length * m.length <= 6) return day + ' ' + h.flatMap((a) => m.map((b) => two(a) + ':' + two(b))).join(', ');
  return every + h.map((v) => v + '시').join(', ') + ' ' + (step ? step + '분마다' : mins);
}
/** «30분마다» 처럼 푼다. */
export function intervalWords(sec: number | string): string {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n % 86400 === 0) return n === 86400 ? '하루에 한 번' : n / 86400 + '일마다';
  return n % 3600 === 0 ? n / 3600 + '시간마다' : n % 60 === 0 ? n / 60 + '분마다' : n + '초마다';
}

const FMT = new Map<string, Intl.DateTimeFormat>();
function wall(d: Date, tz: string): { mon: number; day: number; hr: number; min: number; dow: number } {
  let f = FMT.get(tz);
  if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }); FMT.set(tz, f); }
  const p: Record<string, string> = {};
  for (const x of f.formatToParts(d)) p[x.type] = x.value;
  const mon = Number(p.month), day = Number(p.day);
  return { mon, day, hr: Number(p.hour), min: Number(p.minute), dow: new Date(Date.UTC(Number(p.year), mon - 1, day)).getUTCDay() };
}
/** from 뒤에 처음 맞는 시각. 1년 안에 없으면 null. */
export function nextCron(c: CronTime, from: Date, tz: string): Date | null {
  let t = Math.floor(from.getTime() / 60_000) * 60_000 + 60_000;
  const end = t + 366 * 86_400_000;
  while (t < end) {
    const d = new Date(t), w = wall(d, tz);
    const dom = c.dom.has(w.day), dow = c.dow.has(w.dow) || (w.dow === 0 && c.dow.has(7));
    const hour = c.hr.has(w.hr) && c.mon.has(w.mon) && (c.domR && c.dowR ? dom || dow : c.domR ? dom : c.dowR ? dow : true);
    if (hour && c.min.has(w.min)) return d;
    t += (hour ? 1 : Math.min(60 - w.min, 30 - (d.getUTCMinutes() % 30))) * 60_000;
  }
  return null;
}

export interface Plan { cron: string; interval: number; once: boolean; /** 마지막으로 실행한 시각. */ last?: string | null }
/** 다음 실행. soon 은 «때가 이미 지나 곧 돈다», done 은 «한 번만 도는 예약인데 이미 돌았다». at 은 그 뒤에 도는 시각이다. */
export function nextRun(p: Plan, now: Date, tz: string): { soon: boolean; done: boolean; at: Date | null } {
  const c = p.cron.trim() ? parseCron(p.cron) : null, last = p.last ? new Date(p.last) : null;
  if (p.once) return last ? { soon: false, done: true, at: null } : p.cron.trim() ? { soon: false, done: false, at: c && nextCron(c, now, tz) } : { soon: true, done: false, at: null };
  if (p.cron.trim()) {
    const due = c && last ? nextCron(c, last, tz) : null;
    return { soon: !!c && (!last || (!!due && due <= now)), done: false, at: c && nextCron(c, now, tz) };
  }
  const gap = Math.max(60, p.interval || 0) * 1000, at = last ? new Date(last.getTime() + gap) : null;
  return at && at > now ? { soon: false, done: false, at } : { soon: true, done: false, at: new Date(now.getTime() + gap) };
}
/** «12월 24일(목) 15:12» */
export function atWords(d: Date, tz: string): string {
  const w = wall(d, tz);
  return w.mon + '월 ' + w.day + '일(' + DAY[w.dow] + ') ' + two(w.hr) + ':' + two(w.min);
}
