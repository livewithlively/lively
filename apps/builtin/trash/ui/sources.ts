// 세션과 현재 프로젝트는 셸이 준다. 나머지는 휴지통을 열었을 때만 원본별로 조회한다.
import { categoryItems, extraCountsOf, knowItems, type DeletedEntry, type TrashedFile, type TrashTab } from './tabs.js';
import type { DeletionPreview as Preview } from '@lively/shell';

type Origin = 'knowledge' | 'source' | 'project' | 'category' | 'file';
type Extras = { deleted: DeletedEntry[]; files: TrashedFile[] };
type Read = (url: string, options: { cache: 'no-store' }) => Promise<{ entries?: unknown }>;
const origins: Record<TrashTab, Origin[]> = { know: ['knowledge'], category: ['category'], src: ['source', 'file'], proj: ['project'], sess: [] };
const labels = { knowledge: '지식', category: '분류', project: '예전 프로젝트', source: '자료', file: '파일 자료' };
// 감사 기록 조회는 60초 간격으로 제한한다. 실패도 같은 주기를 따르며 직접 재시도와 복원은 즉시 반영한다.
const TTL_MS = 60_000;

export function createTrashSources(api: Read, setTrashCounts: (counts: ReturnType<typeof extraCountsOf>) => void, now = Date.now,
  tabs?: readonly TrashTab[]) {
  const wanted = tabs && new Set(tabs.flatMap(tab => origins[tab]));
  let extras: Extras | null = null;
  let previews = new Map<string, Preview | null>();
  let failedOrigins = new Map<Origin, number>();
  let extrasFailed = false, loading = false, generation = 0, fetched = -Infinity;
  let repaint = () => {};

  const failure = (tab: TrashTab): string => origins[tab].filter(name => failedOrigins.has(name)).map(name => {
    const status = failedOrigins.get(name);
    return labels[name] + (status === 403 ? ' 목록을 볼 권한이 없습니다.' : status === 401
      ? ' 목록을 보려면 다시 로그인하세요.' : ' 목록을 불러오지 못했습니다.');
  }).join(' ');

  async function ensure(draw: () => void): Promise<void> {
    repaint = draw;
    if (loading || now() - fetched <= TTL_MS) return;
    loading = true;
    const started = generation, failed = new Map<Origin, number>();
    async function entries<T>(origin: Origin, url: string): Promise<T[]> {
      if (wanted && !wanted.has(origin)) return [];
      try {
        const data = await api(url, { cache: 'no-store' });
        if (!Array.isArray(data?.entries)) throw new Error('목록을 읽을 수 없습니다.');
        return data.entries;
      } catch (error) {
        failed.set(origin, Number((error as { status?: number })?.status) || 0);
        return [];
      }
    }
    // 이전 서버가 entity 인자를 무시해도 같은 항목을 여러 번 합치지 않는다.
    const list = (name: Exclude<Origin, 'file'>) => entries<DeletedEntry>(name, '/api/ui/deleted?limit=500&entity=' + name)
      .then(rows => rows.filter(row => row?.entity === name));
    try {
      const [k, s, p, c, files] = await Promise.all([
        list('knowledge'), list('source'), list('project'), list('category'), entries<TrashedFile>('file', '/api/ui/source-trash'),
      ]);
      // 읽는 동안 복원·영구 삭제를 끝냈으면 그 전의 응답으로 목록과 배지를 되돌리지 않는다.
      if (generation !== started) return;
      const allowed = new Set([...knowItems(k), ...categoryItems(c)].map(x => x.entity + ':' + x.key));
      // 먼저 보던 화면의 늦은 본문 응답이 지금은 볼 수 없는 문서를 되살리지 않도록 새 맵을 쓴다.
      previews = new Map([...previews].filter(([key, preview]) => allowed.has(key) && preview));
      extras = { deleted: [...k, ...s, ...p, ...c], files };
      extrasFailed = false;
      failedOrigins = failed;
      // 한 앱만 읽은 결과로 통합 휴지통의 나머지 개수를 0으로 만들지 않는다.
      if (!wanted && !failed.size) setTrashCounts(extraCountsOf(extras.deleted, extras.files));
    } catch {
      extrasFailed = true;
      extras = null;
      previews = new Map();
    } finally {
      if (generation === started) fetched = now();
      loading = false;
      repaint();
    }
  }

  return {
    ensure, failure,
    incomplete: (tab: TrashTab) => origins[tab].some(name => failedOrigins.has(name)),
    invalidate() { generation++; fetched = -Infinity; },
    get extras() { return extras; },
    get extrasFailed() { return extrasFailed; },
    get previews() { return previews; },
    get loading() { return loading; },
  };
}
