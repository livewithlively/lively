// 기본 증류기는 **처음 만들어질 때만** 켠 채로 만든다(#5999 — «연결하고 켜면 지식까지»).
//
//  종전: 수집을 켜면 그 앱의 증류기 프리셋(피그마 코멘트 · 이슈 대화 · Zotero 논문)이 **꺼진 채로** 준비됐고, 사람이 표본을 보고
//   따로 켜야 했다. 그 걸음을 모르는 사람은 자료만 쌓이고 지식이 한 줄도 안 늘었다(초록불인데 아무것도 안 도는 상태).
//  지금: 그 증류기가 아직 없으면 켠 채로 만든다.
//   실행 계정은 **적지 않는다**(상민님 2026-12-10) — 그러면 증류 잡이 정하는 순서를 따른다(scheduler/actions/_headless.resolveJobRunner):
//    워크스페이스 실행 계정(context_job_policy.runner_member)이 등록돼 있으면 그 계정 · 없으면 그 증류 잡을 만든 사람(수집을 켠 사람).
//   수집을 켠 사람을 증류기에 적어 두면 워크스페이스 실행 계정을 등록해도 그 증류기만 켠 사람 계정으로 계속 돈다.
//   사람이 증류기마다 실행 계정을 따로 정할 수 있는 것은 그대로다(org_distiller_upsert 의 requester · 화면의 «실행 계정» 칸).
//   이미 있으면 **건드리지 않는다** — 사람이 꺼 둔 증류기를 누군가 수집을 켤 때마다 되살리면 안 된다(끈 데엔 이유가 있다).
//   처음 설정 중이라 증류가 쉬는 동안(setupHoldsDistill)에는 켜져 있어도 돌지 않는다 — 그 판정은 증류 접수 쪽이 한다.
import { getDistiller } from "./distiller.js";

/**
 * (순수) 프리셋 ensure 에 넘길 옵션 — 아직 없을 때만 켠다. requester 는 빈 글로 준다 — 프리셋 ensure 가 비어 있으면(null·undefined)
 *  켠 사람을 적기 때문이다(`opts.requester ?? opts.actor`). 빈 글은 저장할 때 «정하지 않음»(null)이 된다(store/ingest normText).
 */
export function defaultOnOpts(existing: unknown): { enable?: true; requester?: "" } {
  return existing ? {} : { enable: true, requester: "" };
}

export async function ensureDistillerDefaultOn<R>(
  key: string,
  ensure: (o: { actor?: string | null; source?: string; enable?: boolean; requester?: string | null }) => Promise<R>,
  o: { actor: string; source: string },
): Promise<R> {
  const existing = await getDistiller(key).catch(() => null);
  return ensure({ actor: o.actor, source: o.source, ...defaultOnOpts(existing) });
}
