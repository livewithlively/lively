// 삭제한 항목의 본문과 연결은 같은 권한 검사를 거친다. 복원할 때에는 열어 둔 본문을 신뢰하지 않는다.
import { api, toast } from './core.js';
import { confirmDialog } from './ui-primitives.js';

type DeletedRef = { entity: string; key: string };
type Relation = { kind: string; label: string; count: number };
export type DeletionPreview = {
  title: string;
  body_md: string;
  truncated: boolean;
  relations: Relation[];
  recovery?: 'complete' | 'row';
};

type Impact = Pick<DeletionPreview, 'recovery' | 'relations'>;
type ItemKind = 'knowledge' | 'source' | 'category' | 'project';

function isRelation(r: Relation): boolean {
  return typeof r?.kind === 'string' && typeof r.label === 'string' && !!r.label.trim() && Number.isSafeInteger(r.count) && r.count >= 0;
}

function relationSummary(previews: Impact[]): string {
  const amounts = new Map<string, number>();
  for (const p of previews) for (const r of p.relations) {
    if (r.count > 0) amounts.set(r.label, (amounts.get(r.label) || 0) + r.count);
  }
  return [...amounts].map(([label, count]) => label + ' ' + count + '건').join(', ');
}

async function impact(entity_type: ItemKind, entity_key: string): Promise<Impact> {
  const query = new URLSearchParams({ entity_type, entity_key });
  const { recovery, relations } = await api('/api/ui/deleted/impact?' + query, { cache: 'no-store' });
  if (!['complete', 'row'].includes(recovery) || !Array.isArray(relations) || !relations.every(isRelation)) throw new Error();
  return { recovery, relations };
}

// 같은 과업의 목록과 상세에서 삭제를 거듭 눌러도 확인창은 한 번만 연다.
let checking = false;
export async function confirmDeletion(entity: ItemKind, keys: readonly (string | number)[],
  options: { title: string; message?: string; lines?: string[]; confirmText?: string }): Promise<boolean> {
  if (checking || !keys.length) return false;
  checking = true;
  const address = location.hash;
  try {
    const unique = [...new Set(keys.map(String))], results: Impact[] = [];
    for (let start = 0; start < unique.length; start += 6) {
      results.push(...await Promise.all(unique.slice(start, start + 6).map(key => impact(entity, key))));
      if (location.hash !== address) return false;
    }
    const lines = [...(options.lines || [])];
    const affected = relationSummary(results);
    if (affected) lines.push(affected + '도 함께 삭제됩니다.');
    const partial = results.filter(r => r.recovery === 'row').length;
    if (partial) lines.push((partial < unique.length ? partial + '건은 ' : '') + '이름과 본문만 복원할 수 있습니다.');
    else lines.push(affected ? '휴지통에서 복원할 수 있습니다. 삭제 후 소유자나 소속, 내용이 바뀐 항목은 다시 연결하지 않습니다.' : '휴지통에서 복원할 수 있습니다.');
    const ok = await confirmDialog({ confirmText: '삭제', ...options, lines, danger: true });
    return ok && address === location.hash;
  } catch (e: any) {
    toast(e?.status === 403 ? '삭제할 항목을 확인할 권한이 없습니다.'
      : e?.status === 404 ? '삭제할 항목을 찾을 수 없습니다. 목록을 새로고침하세요.'
      : e?.status === 401 ? '로그인이 만료됐습니다. 다시 로그인하세요.'
      : '함께 삭제되는 항목을 확인하지 못했습니다. 다시 시도하세요.', true);
    return false;
  } finally { checking = false; }
}

export function confirmKnowledgeRejection(name: string): Promise<boolean> {
  return confirmDeletion('knowledge', [name], { title: '이 지식을 반려할까요?', message: '반려하면 이 지식은 휴지통으로 갑니다.', confirmText: '반려' });
}

export function confirmTaskDeletion(t: { id: number; name?: string; title?: string }): Promise<boolean> {
  return confirmDeletion('project', [t.id], { title: '「' + (t.name || t.title || '이 태스크') + '」 태스크를 삭제할까요?' });
}

export async function inspectDeletion({ entity, key }: DeletedRef): Promise<DeletionPreview> {
  const query = new URLSearchParams({ entity, key });
  const { preview } = await api('/api/ui/deleted/snapshot?' + query, { cache: 'no-store' });
  if (!preview || typeof preview !== 'object') throw new Error();
  const relations: Relation[] = Array.isArray(preview.relations) ? preview.relations.filter(isRelation) : [];
  return {
    title: String(preview.title || ''), body_md: String(preview.body_md || ''), truncated: !!preview.truncated,
    relations, recovery: preview.recovery === 'complete' || preview.recovery === 'row' ? preview.recovery : undefined,
  };
}

export function recoveryText(previews: Impact[]): string {
  const rows = previews.filter(p => p.recovery === 'row').length;
  const unknown = previews.filter(p => !p.recovery).length;
  const complete = previews.length - rows - unknown;
  const quantity = (n: number) => previews.length === 1 ? '' : n + '건은 ';
  const items = relationSummary(previews.filter(p => p.recovery === 'complete'));
  return [
    complete ? quantity(complete) + (items ? '저장된 내용을 복원합니다. ' + items + ' 중 삭제 후 소유자나 소속, 내용이 바뀌지 않은 항목만 다시 연결합니다.' : '저장된 내용을 복원합니다.') : '',
    rows ? quantity(rows) + '이름과 본문만 복원합니다. 삭제할 때 끊긴 연결은 복원할 수 없습니다.' : '',
    unknown ? quantity(unknown) + '저장된 내용을 복원합니다. 연결의 복원 여부는 확인할 수 없습니다.' : '',
  ].filter(Boolean).join(' ');
}

export function recoveryError(error: { status?: number } | null): string {
  return error?.status === 403 ? '이 항목의 복원 범위를 확인할 권한이 없습니다.'
    : error?.status === 401 ? '로그인이 만료됐습니다. 다시 로그인하세요.'
    : error?.status === 404 ? '삭제한 항목을 찾을 수 없습니다. 목록을 새로고침하세요.'
    : '복원 범위를 확인하지 못했습니다. 다시 시도하세요.';
}

export async function confirmRestore(items: DeletedRef[], title: string, files = 0): Promise<boolean> {
  if (!items.length) return true;
  const results: Impact[] = [];
  // 여러 자료를 골라도 본문 전체를 계속 메모리에 두지 않는다.
  for (let i = 0; i < items.length; i += 6) {
    const batch = await Promise.all(items.slice(i, i + 6).map(inspectDeletion));
    for (const { recovery, relations } of batch) results.push({ recovery, relations });
  }
  return confirmDialog({ title, message: recoveryText(results),
    lines: files ? ['파일 ' + files + '건은 원래 위치로 돌아갑니다.'] : [], confirmText: '복원' });
}
