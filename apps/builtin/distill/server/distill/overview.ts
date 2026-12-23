// 파이프라인 현황 가운데 증류가 세는 몫 — 증류기 · 카테고리 붙이기 · 관리기의 수. 전체 현황은 org/store/pipeline.ts 가 이 값을 받아 만든다.
import { pausedAgent } from "../agent/in-charge.js";
import { itemsPool, q } from "../core.js";
import { classifierCoverage, listClassifiers } from "../store/classifiers.js";
import { managerOverview } from "../store/managers.js";
import { PLACEHOLDER_MARK } from "./lane-skeleton.js";
import { isActiveLane } from "./lanes.js";
import { countDistillerBacklog, listDistillers } from "./distiller.js";

/** 하나를 못 세도 나머지는 센다 — 못 센 것은 0 이다. */
export async function distillNumbers() {
  //  ⚠ criteria_md 도 읽는다 — 처음 설정이 만든 **뼈대**는 기준이 자리표뿐이라 켜도 쓸 수 없다.
  //   그걸 «설정됨» 으로 세면 화면이 «7개 다 있고 2개만 꺼둠» 으로 보이는데, 실제로는 5개가 미완성이다
  //   (실측 2026-08-31: 자료 12건이 그 5개 몫이라 아무도 안 집었다). 세는 축을 갈라 사실대로 말한다.
  const distillers = await q(itemsPool, `SELECT id, key, label, enabled, criteria_md FROM org_distiller ORDER BY priority DESC, id`)
    .catch(() => [] as Array<Record<string, unknown>>);
  const isDraft = (d: Record<string, unknown>): boolean => String(d.criteria_md ?? "").includes(PLACEHOLDER_MARK);
  const draftCount = distillers.filter(isDraft).length;

  const classifiers = await listClassifiers().catch(() => []);
  const clsCov = await classifierCoverage().catch(() => ({ total_unclassified: 0, uncovered: 0, classifiers: [] }));
  const mgr = await managerOverview().catch(() => ({
    managers: 0, enabled: 0, open: { total: 0, high: 0, warn: 0, note: 0 }, by_kind: [],
  }));

  return {
    ...(await pausedAgent() ? { held: true as const } : {}),
    lanes: {
      //  configured 는 «쓸 수 있는 것» 만 센다 — 기준이 자리표뿐인 뼈대는 켜도 증류를 못 한다.
      //  draft 를 따로 내보내 화면이 «미완성 N» 을 말할 수 있게 한다(#1631).
      configured: distillers.length - draftCount,
      draft: draftCount,
      total: distillers.length,
      enabled: distillers.filter((d) => d.enabled === true).length,
    },
    //  «켜진 수» 는 **일하는** 레인만(isActiveLane: 폐지된 재분류 모드는 인박스가 빈다).
    fill: {
      configured: classifiers.length,
      enabled: classifiers.filter(isActiveLane).length,
      backlog: clsCov.total_unclassified,
      uncovered: clsCov.uncovered,
    },
    manage: { configured: mgr.managers, enabled: mgr.enabled, open: mgr.open, by_kind: mgr.by_kind },
  };
}

/**
 * 올린 파일(local_file)을 받는 켜진 정리에 남은 자료 수. 그런 정리가 없으면 null.
 *  담당 종류가 비었으면(catch-all) 받는다. 슬랙 레인이 비었다고 «끝» 이 아니다. 못 읽으면 던진다 — 0 은 «끝» 이라는 뜻이다.
 */
export async function filesBacklog(): Promise<number | null> {
  const all = await listDistillers();
  const on = all.filter((d) => d.enabled && (!d.match_kinds?.length || d.match_kinds.includes("local_file")));
  return on.length ? (await Promise.all(on.map((d) => countDistillerBacklog(d, all)))).reduce((a, b) => a + b, 0) : null;
}
