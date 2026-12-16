import { randomUUID } from 'node:crypto';
import { getMemberPref, updateMemberPref } from '../org/store/apps.js';
import { assertSlackRetrySafe, ScrumPublishError, type PublishConfig } from '../v6/record/scrum-slack-publish.js';

export type PostPhase = 'opening' | 'preparing' | 'sending';
export interface ScrumPostState {
  operation: string; day: string; hash: string; status: 'working' | 'sent' | 'failed' | 'unknown' | 'preview';
  phase: PostPhase; started_at: string; updated_at: string; url?: string; message_ts?: string;
  code?: string; message?: string; tab?: string; computer?: string; retry_after?: string;
}
interface Pref { config: PublishConfig | null; post: ScrumPostState | null }
const APP = 'agile', KEY = 'slack_publish';
function read(prefs: Record<string, unknown>): Pref {
  const p = prefs[KEY] as Partial<Pref> | undefined;
  return { config: p?.config ?? null, post: p?.post ?? null };
}
function expired(post: ScrumPostState | null): ScrumPostState | null {
  if (!post || post.status !== 'working' || Date.now() - Date.parse(post.updated_at) < 120_000) return post;
  return { ...post, status: post.phase === 'sending' ? 'unknown' : 'failed', code: 'interrupted', message: post.phase === 'sending' ? '슬랙에서 게시 결과를 확인해 주세요. 같은 글을 다시 보내지 않았습니다.' : '기기의 응답이 끊겼습니다. 기기 연결을 확인하고 다시 눌러 주세요.' };
}
async function mutate(member: string, fn: (pref: Pref) => Pref): Promise<Pref> {
  const saved = await updateMemberPref(APP, member, current => {
    const before = read(current); before.post = expired(before.post);
    const pref = fn(before), prefs = { ...current, [KEY]: pref };
    return { prefs, json: JSON.stringify(prefs) };
  });
  return read(saved);
}
export async function scrumSlackPreference(member: string): Promise<Pref> {
  const pref = read(await getMemberPref(APP, member));
  const post = expired(pref.post);
  if (post !== pref.post) return mutate(member, p => p);
  return pref;
}
export async function saveScrumSlackConfig(member: string, config: PublishConfig): Promise<Pref> {
  return mutate(member, pref => {
    if (pref.post?.status === 'working' || pref.post?.status === 'unknown') throw new ScrumPublishError('post_busy', '진행 중인 슬랙 게시 결과를 먼저 확인해 주세요.');
    return { ...pref, config };
  });
}
export async function beginScrumSlackPost(member: string, day: string, hash: string): Promise<{ pref: Pref; started: boolean }> {
  let started = false;
  const pref = await mutate(member, pref => {
    if (!pref.config) throw new ScrumPublishError('not_configured', '슬랙 설정에서 계정과 기기를 먼저 연결해 주세요.');
    const prior = pref.post;
    if (prior?.day === day) {
      if (prior.status === 'working' || prior.status === 'unknown') return pref;
      if (prior.status === 'sent') {
        if (prior.hash !== hash) throw new ScrumPublishError('already_posted', '오늘 스크럼은 이미 올렸습니다. 수정은 슬랙의 기존 글에서 해 주세요.');
        return pref;
      }
    }
    const now = new Date().toISOString(); started = true;
    return { ...pref, post: { operation: randomUUID(), day, hash, status: 'working', phase: 'opening', started_at: now, updated_at: now, computer: pref.config.computer, ...(prior?.computer === pref.config.computer && prior.tab ? { tab: prior.tab } : {}) } };
  });
  return { pref, started };
}
export async function updateScrumSlackPost(member: string, operation: string, changes: Partial<ScrumPostState>): Promise<Pref> {
  return mutate(member, pref => {
    if (!pref.post || pref.post.operation !== operation || pref.post.status !== 'working') throw new ScrumPublishError('operation_expired', '게시 요청이 만료됐습니다. 현재 상태를 다시 확인해 주세요.');
    return { ...pref, post: { ...pref.post, ...changes, operation, updated_at: new Date().toISOString() } };
  });
}


/** A lost acknowledgement needs the member's own observation; this never sends a message. */
export async function resolveScrumSlackPost(member: string, operation: string, published: boolean): Promise<Pref> {
  return mutate(member, pref => {
    if (pref.post?.operation !== operation || pref.post.status !== 'unknown') throw new ScrumPublishError('state_changed', '게시 상태가 바뀌었습니다. 새로 확인해 주세요.');
    if (!published) assertSlackRetrySafe(pref.post.retry_after);
    return { ...pref, post: { ...pref.post, status: published ? 'sent' : 'failed', code: 'member_resolved', message: published ? '슬랙에 게시한 것을 확인했습니다.' : '게시되지 않은 것을 확인했습니다. 다시 올릴 수 있습니다.', updated_at: new Date().toISOString() } };
  });
}
