// admin-audit-common.ts: 사용 기록 세 화면(AI 도구 호출 · 관리 변경 · 데이터베이스 조회)이 함께 쓰는 것. 기간, 쪽 크기, CSV, 화면의 뼈대.
//  순수 잎이다. 세 화면이 전부 이쪽만 본다(반대 방향 없음).
import { appUrl, api, busy, el, toast, TOKEN_KEY } from './core.js';
import { actions, ask, button, failed, input, loading, pager, paint, select, type Kid } from './settings-ui.js';

// 한 쪽에 몇 줄을 볼지. 기본 10줄(첫 화면이 스크롤 없이 들어오는 크기), 서버 상한이 500줄이다.
const SIZES = [10, 25, 50, 100, 500] as const;
// 개인 설정이라 서버에 안 남긴다. 이 브라우저에만 기억한다.
function audPageSize(key: string): number {
  try { const v = Number(localStorage.getItem('lively_audit_rows_' + key)); if ((SIZES as readonly number[]).includes(v)) return v; } catch { /* 저장소를 못 쓰는 환경은 기본값 */ }
  return 10;
}
function audSetPageSize(key: string, n: number): void { try { localStorage.setItem('lively_audit_rows_' + key, String(n)); } catch { /* 무시 */ } }

// ── 기간: 상대 기간과 날짜 고르기(#1309) ──
//  시작만 = 그날부터 지금까지 · 종료만 = 처음부터 그날까지 · 둘 다 = 그 범위 · 같은 날 = 그 하루.
//  날짜는 **보는 사람의 시간대**로 읽는다(화면 시각 표기와 같은 기준). 그 날의 자정부터 23:59:59.999 까지를 ISO 로 보낸다.
const AUD_CUSTOM = 'custom';
const today = (): string => { const d = new Date(), p = (n: number): string => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); };
const day = (v: string, ...t: [number, number, number, number]): string | null => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3], ...t).toISOString() : null; };
const audDayStart = (v: string): string | null => day(v, 0, 0, 0, 0);
const audDayEnd = (v: string): string | null => day(v, 23, 59, 59, 999);
const PERIODS: ReadonlyArray<readonly [string, string]> = [['1d', '최근 24시간'], ['7d', '최근 7일'], ['30d', '최근 30일'], ['90d', '최근 90일'], ['all', '전체 기간']];
const DAYS: Record<string, number> = { '1d': 1, '7d': 7, '30d': 30, '90d': 90, all: 0 };
/** 기간 상태를 서버에 실을 since · until 로. 상대 기간은 여기서 절대시각으로 굳힌다(서버는 절대범위만 안다). */
function audPeriodQs(st: any): { since: string | null; until: string | null } {
  if (st.period === AUD_CUSTOM) return { since: audDayStart(st.from), until: audDayEnd(st.to) };
  const d = DAYS[st.period] || 0;
  return { since: d > 0 ? new Date(Date.now() - d * 86400000).toISOString() : null, until: null };
}
/** 기간 고르기. 「날짜 고르기」를 고르면 날짜 칸 둘이 같은 줄에 선다. 상태는 st[key] 와 st.from · st.to 에 적는다. */
function audPeriod(st: any, change: () => void, key = 'period', opts: ReadonlyArray<readonly [string, string]> = PERIODS): Kid[] {
  const pick = select([...opts, [AUD_CUSTOM, '날짜 고르기']], st[key], (v) => {
    st[key] = v;
    if (v === AUD_CUSTOM && !st.from && !st.to) st.from = st.to = today();   // 빈 칸 두 개보다 오늘 하루가 바로 쓸 수 있다
    change();
  }, { label: '기간' });
  if (st[key] !== AUD_CUSTOM) return [pick];
  const date = (k: 'from' | 'to', label: string): HTMLInputElement => {
    const i = input(st[k] || '', () => {}, { kind: 'date', label, width: 140 });
    i.max = today();
    //  시작만 고르면 그 하루로 맞춘다. 종료일을 뒤로 늘리면 그때 범위가 된다.
    i.addEventListener('change', () => { st[k] = i.value; if (k === 'from' && !st.to) st.to = i.value; change(); });
    return i;
  };
  return [pick, date('from', '부터'), date('to', '까지')];
}

// ── 화면의 뼈대 ──
export interface AuditView {
  key: string; what: string; state: any;
  /** 지금 조건을 담은 쿼리(쪽 넘김 제외). 표와 CSV 가 같은 조건을 본다. */
  qs: () => URLSearchParams; path: string;
  /** 거르는 줄. got 은 마지막 응답(처음에는 null)이다. 고르는 칸의 목록이 응답에서 온다. */
  bar: (got: any, change: () => void) => Kid[];
  body: (got: any, page: (total: number) => HTMLElement | null, again: () => Promise<void>) => Kid[];
  csv: () => unknown; refresh?: boolean;
}
/** 거르는 줄은 그대로 두고 아래만 다시 그린다. 늦게 온 앞 응답은 버린다. */
function auditView(detail: HTMLElement, v: AuditView, ...tail: Kid[]): { reload: () => Promise<void> } {
  const bar = el('div', { class: 'st-bar' }) as HTMLElement, out = el('div') as HTMLElement, st = v.state;
  let turn = 0, got: any = null, lists = '';
  const change = (): void => { st.at = 0; void reload(); };
  const drawBar = (): void => paint(bar, ...v.bar(got, change));
  const reload = async (): Promise<void> => {
    const me = ++turn, size = audPageSize(v.key), q = v.qs();
    q.set('limit', String(size)); q.set('offset', String(st.at || 0));
    drawBar(); busy(out, loading());
    let r: any;
    try { r = await api(v.path + '?' + q.toString()); }
    catch (e) { if (me === turn) out.replaceChildren(failed(e, v.what + ' 기록을 불러오지 못했습니다', () => void reload())); return; }
    if (me !== turn) return;
    const total = Number(r.total ?? r.summary?.total) || 0, rows = r.rows || r.recent || [];
    //  기록이 줄어 지금 쪽이 범위를 벗어났으면 마지막 쪽으로 당긴다.
    if (!rows.length && total && st.at) { st.at = Math.floor((total - 1) / size) * size; void reload(); return; }
    got = r;
    const l = JSON.stringify([r.toolOptions, r.byHarness, r.entityOptions]);
    if (l !== lists) { lists = l; drawBar(); }   // 목록이 그대로면 두 번 그리지 않는다. 열어 둔 고르는 칸이 닫힌다
    paint(out, ...v.body(r, (n) => pager({ from: st.at || 0, size, total: n, sizes: SIZES, go: (from, s) => { audSetPageSize(v.key, s); st.at = from; void reload(); } }), reload));
  };
  detail.replaceChildren(bar, el('div', { class: 'st-x-e-s' }, out, tail) as HTMLElement);
  actions(detail, v.refresh === false ? null : button('새로고침', () => reload()), button('CSV 받기', () => v.csv()));
  void reload();
  return { reload };
}

// ── CSV 내보내기(#1309) ── 행 수 상한이 없다. 엑셀 한 시트에 안 들어가면 파일을 나눠 전부 받는다.
//  브라우저가 500행씩 돌며 모으지 않고 서버가 한 번의 응답으로 흘려보낸다. 까닭은 src/ee/audit/export-routes.ts.
async function audExportCsv(kind: string, filters: URLSearchParams) {
  const q = new URLSearchParams(filters); q.set('kind', kind);
  const wait = toast('CSV를 준비하고 있습니다.', { loading: true });   // 기다림과 결과를 한 장에서. 결과가 오면 같은 알림이 바뀐다
  let plan: any;
  try { plan = await api('/api/ui/audit-export/plan?' + q.toString()); }
  catch (e: any) { wait.fail('CSV를 준비하지 못했습니다. ' + e.message); return; }
  const total = plan.total || 0, parts = plan.parts || 1, n = (v: number): string => v.toLocaleString('ko-KR');
  if (!total) { wait.done('이 조건에 맞는 기록이 없습니다.'); return; }
  const base = String(plan.filename || 'audit-export.csv').replace(/\.csv$/, '');
  if (parts > 1 && !await ask({ title: `파일 ${parts}개로 나눠 받을까요?`, body: `${n(total)}줄이라 엑셀 한 시트에 담기지 않습니다. 브라우저가 여러 파일을 받을지 물으면 허용해 주세요.`, yes: '받기' })) { wait.dismiss(); return; }
  if (plan.snapshot_id) q.set('snapshot_id', String(plan.snapshot_id));
  //  기다리는 알림은 스스로 사라지지 않는다. 내려받다 예외가 나도 결과로 바꿔 둔다.
  try {
    for (let p = 1; p <= parts; p++) {
      const q2 = new URLSearchParams(q); q2.set('part', String(p));
      await audDownload('/api/ui/audit-export.csv?' + q2.toString(), base + (parts > 1 ? '-part' + p + 'of' + parts : '') + '.csv');
      if (p < parts) await new Promise((r) => setTimeout(r, 800));   // 이어서 부르면 브라우저가 묶어 취소한다
    }
  } catch (e: any) { wait.fail('CSV를 받지 못했습니다. ' + (e?.message || e)); return; }
  wait.done(`${n(total)}줄을 내려받고 있습니다.` + (parts > 1 ? ` 파일 ${parts}개입니다.` : ''));
}

// 인증 다운로드. 세션 쿠키 로그인이면 <a href> 로 브라우저가 응답을 **디스크에 바로 흘려** 받는다(탭 메모리 0).
//  큰 CSV 에 맞는 경로다. 토큰 로그인은 Authorization 헤더가 필요해 <a href> 로 인증이 안 되므로 fetch → blob 으로 받는다.
async function audDownload(url: string, filename: string) {
  const token = localStorage.getItem(TOKEN_KEY);
  if (!token) {
    const a = el('a', { href: appUrl(url), download: filename });
    document.body.append(a); a.click(); a.remove();
    return;
  }
  const res = await fetch(appUrl(url), { headers: { Authorization: 'Bearer ' + token } });
  if (!res.ok) throw new Error(`서버가 ${res.status}로 답했습니다.`);
  const a = el('a', { href: URL.createObjectURL(await res.blob()), download: filename });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// 번호 페이지네이션용 페이지 목록(생략 …). 적으면 전부, 많으면 1 … cur-1 cur cur+1 … total. 접속 기록(admin-tokens)이 쓴다.
function tuPageNumbers(cur, total) {
  if (total <= 7) { const a: any[] = []; for (let i = 1; i <= total; i++) a.push(i); return a; }
  const out: any[] = [1];
  const lo = Math.max(2, cur - 1); const hi = Math.min(total - 1, cur + 1);
  if (lo > 2) out.push('…');
  for (let i = lo; i <= hi; i++) out.push(i);
  if (hi < total - 1) out.push('…');
  out.push(total);
  return out;
}

export { AUD_CUSTOM, audDayEnd, audDayStart, audExportCsv, auditView, audPeriod, audPeriodQs, tuPageNumbers };
