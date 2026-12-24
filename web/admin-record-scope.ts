// admin-record-scope.ts — 구성원 컴퓨터에서 연 AI 에 라이블리를 붙일 폴더의 조직 기본값(#5016 후속).
//  조직(여기, 관리자) = 방식 하나 + 목록 둘. 구성원 = 컴퓨터마다 목록만 덮어쓴다([내 컴퓨터]) — 방식은 못 바꾼다.
//  방식: 작업 폴더에서만(작업 폴더 목록) | 모든 폴더(제외 폴더 목록). 두 목록은 따로 남는다(방식을 바꿔도 지우지 않는다).
//  API: GET/POST /api/ui/org/record-scope (org_record_scope_get · org_record_scope_set — 관리자). 작업 폴더는 org_runtime_config.work_roots 와 같은 칸.
import { api } from './core.js';
import { area, ask, draft, failed, group, loading, paint, row, segment, status } from './settings-ui.js';

type Scope = 'work_folders' | 'anywhere';
interface RecordScope { scope: Scope; work_roots: string[]; exclude_roots: string[] }
const URL = '/api/ui/org/record-scope';
const lines = (v: string): string[] => v.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
const WARN: Record<Scope, string> = {
  anywhere: '구성원 컴퓨터의 어느 폴더에서 연 AI든 라이블리에 연결됩니다. 제외 폴더만 빠집니다. 개인 폴더에서 나눈 대화도 워크스페이스에 저장될 수 있습니다.',
  work_folders: '작업 폴더 밖에서 연 AI는 라이블리에 연결되지 않습니다.',
};

export async function recordScopeEditor(host: HTMLElement): Promise<void> {
  host.replaceChildren(loading());
  let s: RecordScope;
  try { s = ((await api(URL)) as { record_scope: RecordScope }).record_scope; }
  catch (e) { host.replaceChildren(failed(e, '적용 범위를 불러오지 못했습니다', () => void recordScopeEditor(host))); return; }
  const d = draft(host, { scope: s.scope, work: (s.work_roots || []).join('\n'), out: (s.exclude_roots || []).join('\n') }, {
    save: async (p) => {
      if (p.scope && !await ask({ title: p.scope === 'anywhere' ? '모든 폴더로 바꿀까요?' : '작업 폴더에서만으로 바꿀까요?', body: WARN[p.scope], yes: '바꾸기' })) return false;
      const body: Partial<RecordScope> = {};
      if (p.scope) body.scope = p.scope;
      if (p.work != null) body.work_roots = lines(p.work);
      if (p.out != null) body.exclude_roots = lines(p.out);
      await api(URL, { method: 'POST', body: JSON.stringify(body) });
      return true;
    },
    redraw: () => draw(),
  });
  const draw = (): void => {
    const only = d.cur.scope === 'work_folders', st = (on: boolean): HTMLElement => status(on ? '적용 중' : '지금은 안 씀', on ? 'ok' : '');
    paint(host, group('구성원 컴퓨터에서 쓰는 범위', null,
      row('적용 범위', { help: '구성원이 자기 컴퓨터에서 연 AI를 어느 폴더에서 라이블리에 연결할지 정합니다. 라이블리가 연 세션과 라이블리 프로젝트 폴더에는 항상 적용됩니다. 구성원은 컴퓨터마다 폴더를 더하거나 뺄 수 있습니다.' },
        segment([['work_folders', '작업 폴더에서만'], ['anywhere', '모든 폴더']], d.cur.scope, (v) => { d.set({ scope: v as Scope }); draw(); })),
      row('작업 폴더', { wide: true, right: st(only), help: '한 줄에 하나씩 적습니다. ~ 는 구성원마다 자기 홈 폴더를 뜻합니다.' }, area(d.cur.work, (v) => d.set({ work: v }), { rows: 3, mono: true, placeholder: '~/company' })),
      row('제외 폴더', { wide: true, right: st(!only), help: '한 줄에 하나씩 적습니다. 그 아래 폴더도 모두 빠집니다.' }, area(d.cur.out, (v) => d.set({ out: v }), { rows: 3, mono: true, placeholder: '~/personal' }))));
  };
  draw();
}
