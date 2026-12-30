// #7082 — 대화에 참여한 사람의 홈에만 표시한다. 발화 내용은 저장하지 않는다.
import type { Sess } from './sess-merge.js';
import type { AppInstanceRecord } from './app-instance.js';

type Instance = Pick<AppInstanceRecord, 'id' | 'subject_kind' | 'subject_ref' | 'subject_state' | 'status' | 'created_at' | 'state'>;

// 이전 버전에는 참여 표시가 없었다. 본인의 보조 대화를 처음 열고 나서 지시한 경우만 복원한다.
// 위탁 워커의 첫 지시는 자동으로 들어가므로 시각만으로 참여를 추정하지 않는다.
function previouslyJoined(s: Sess, inst: Instance): boolean {
  const flag = inst.state?.sessionParticipated;
  if (flag != null) return flag === true;
  if (!s.owned || s.task || s.kind !== 'auxiliary') return false;
  const opened = Date.parse(inst.created_at || '');
  const prompted = Number(s.raw?.lastPromptAt) * 1000;
  return opened > 0 && Number.isFinite(prompted) && prompted > opened;
}

export function createParticipation(
  save: (instanceId: string) => Promise<unknown>,
  ensure: (s: Sess) => Promise<Pick<Instance, 'id' | 'state'>>,
) {
  const submitted = new Set<string>();
  const saving = new Set<string>();
  const ensuring = new Set<string>();
  const persist = async (inst: Pick<Instance, 'id' | 'state'>) => {
    if (inst.state?.sessionParticipated === true || saving.has(inst.id)) return;
    saving.add(inst.id);
    try { await save(inst.id); }
    catch { saving.delete(inst.id); }
  };
  let requests = new Set<string>();
  return {
    submit(id: string) { if (id) submitted.add(id); },
    setRequests(ids: string[]) { requests = new Set(ids); },
    // 세션과 인스턴스가 어느 순서로 도착하든 같은 판정이다. 저장 실패 시 다음 목록 갱신 때 다시 시도한다.
    apply(sessions: Sess[], instances: Instance[], dismissed?: ReadonlySet<string>) {
      const active = new Map<string, Instance>();
      for (const i of instances) {
        if (i.subject_kind === 'session' && i.subject_ref && i.status === 'active' && i.subject_state !== 'gone') active.set(i.subject_ref, i);
      }
      for (const s of sessions) {
        if (s.trashedAt) continue;
        const ids = [s.id, s.logId || '', ...(s.altIds || [])].filter(Boolean);
        const mine = ids.map(id => active.get(id)).filter((i): i is Instance => !!i);
        s.pendingAsk = ids.some(id => requests.has(id));
        const sent = ids.some(id => submitted.has(id));
        s.participated = sent || mine.some(i => previouslyJoined(s, i));
        if (!s.participated) continue;
        // 대화 주소가 바뀐 경우에는 새 인스턴스에도 참여를 이어 준다.
        const inst = active.get(s.id) || mine[0];
        if (inst) {
          if (sent || mine.some(i => i.state?.sessionParticipated === true)) void persist(inst);
        } else if (sent && s.owned && s.live && dismissed && !ids.some(id => dismissed.has(id)) && !ensuring.has(s.id)) {
          ensuring.add(s.id);
          void ensure(s).then(persist).catch(() => ensuring.delete(s.id));
        }
      }
    },
  };
}
