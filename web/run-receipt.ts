// 실행 구간에서 받은 판정에는 설정 번호와 출처, 처리 결과만 남아 있다.
// 이전 설정의 값이나 현재 설정의 내용을 끼워 넣지 않는다.
import { api, el } from './core.js';
import { button, fold, loading, mono, notice, row } from './settings-ui.js';
import { settingsList } from './run-preview.js';

export interface Receipt {
  kind?: string;
  guideRevision?: string;
  settingsRevision?: string;
  guideIncluded?: boolean;
  roleIncluded?: boolean;
  omitted?: 'empty' | 'size';
  decisions?: Record<string, string[]>;
  sources?: Record<string, string>;
}

const sources = new Set(['product', 'workspace', 'agent', 'duty', 'trigger', 'session', 'request']);
const outcomes = new Map(Object.entries({
  resolved: '설정 확정', enforced: '실행 시 적용', adjusted: '조정', separate: '별도 판정', absent: '해당 없음', unsupported: '지원 안 함',
}));
const accounts = new Map(Object.entries({
  login: '로그인 계정', key: 'API 키', auto: '계정 자동 선택', shared: '공용 계정', member: '개인 계정', service_seat: '전용 계정',
}));

export function receiptSummary(s?: Receipt, account?: string | null): string {
  if (!s) return '';
  const guide = /^[0-9]{1,15}$/.test(s.guideRevision || '') ? '안내문 ' + s.guideRevision + '판' : '';
  const delivered = s.guideIncluded === true ? '안내문 전달' : s.guideIncluded !== false ? ''
    : s.omitted === 'empty' ? '전달할 안내문 없음' : s.omitted === 'size' ? '크기 제한으로 안내문 미전달' : '안내문 미전달';
  return [
    accounts.get(account || ''), guide, delivered,
    s.roleIncluded === true ? '역할 전달' : s.roleIncluded === false ? '역할 미전달' : '',
  ].filter(Boolean).join(' · ');
}

interface Field { id: string | number; key: string; title: string }

// 한 창에서 처음 펼쳤을 때만 이름 표를 읽는다. 중간에 권한이 바뀌면 다음 창에서는 다시 확인한다.
export function receiptDetails(signal: AbortSignal) {
  let request: Promise<Field[]> | undefined;
  const fields = () => request ??= api('/api/ui/run-settings?fields=1', { signal, cache: 'no-store' })
    .then(out => {
      if (!Array.isArray(out?.fields)) throw new Error();
      return out.fields as Field[];
    }).catch(error => { request = undefined; throw error; });

  return (label: string, s?: Receipt) => {
    const saved = s?.decisions;
    if (!saved) return null;
    const total = Object.keys(saved).filter(id => /^(?:[1-9][0-9]?|1[01][0-9]|120)$/.test(id)).length;
    if (!total) return null;
    return fold(label + ' 설정별 적용 결과', total + '개', () => {
      const root = el('div', {});
      const read = async () => {
        root.replaceChildren(loading('설정 항목을 불러오는 중입니다.'));
        try {
          const list = await fields();
          if (signal.aborted || !root.isConnected) return;
          const details = list.flatMap(f => {
            const decision = saved[String(f.id)];
            if (!Array.isArray(decision) || typeof f.title !== 'string' || typeof f.key !== 'string') return [];
            const source = decision.find(key => sources.has(key)) || s.sources?.[f.key];
            const result = decision.find(key => outcomes.has(key));
            return [{ id: String(f.id), key: f.key, title: f.title,
              source: source && sources.has(source) ? source : undefined,
              value: outcomes.get(result || '') || (decision.length === 1 && sources.has(decision[0]) ? '설정 확정' : '미확인') }];
          });
          root.replaceChildren();
          if (s.settingsRevision && /^[a-f0-9]{24}$/.test(s.settingsRevision)) root.append(row('설정 버전', null, mono(s.settingsRevision)));
          if (details.length < total) root.append(notice('warn', '현재 이름 표에서 찾지 못한 설정이 있습니다.'));
          if (details.length) root.append(settingsList(details));
        } catch (error: any) {
          if (signal.aborted) return;
          if (error?.status === 403) root.replaceChildren(notice('warn', '설정 항목을 볼 권한이 없습니다.'));
          else root.replaceChildren(notice('bad', '설정 항목을 불러오지 못했습니다.'), button('다시 시도', read));
        }
      };
      void read();
      return root;
    });
  };
}
