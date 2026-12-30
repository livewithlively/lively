// ⚠ Lively Enterprise Edition — 이 디렉터리(src/ee)는 상용 라이센스다. src/ee/LICENSE 참조.
//   유효한 구독 없이 프로덕션에서 사용할 수 없다(열람·개발·테스트는 허용).
//
// #1291 v4 — 커넥터별 자료 공개범위 정책 관리(관리탭). 규칙 CRUD + 기존 자료 소급 적용(백필).
//
//  왜 백필이 필요한가: 정책은 **태어날 때** 적용된다(스탬핑). 그런데 정책을 세우는 시점엔 이미 수집된 자료가
//  수천 건 쌓여 있다(어니스트 슬랙 1만건 규모). 백필이 없으면 "정책을 켰는데 옛 자료는 그대로 공개"라
//  기능이 절반만 동작한다. 반대로 백필을 자동으로 돌리지도 않는다 — 수천 건의 공개범위를 바꾸는 일은
//  사람이 의도해서 눌러야 한다.
import { dataStores } from "../../db/data-stores.js";
import { z } from "zod";
import { HttpError } from "../../http-error.js";
import type { Capability } from "../../capabilities/types.js";
import { itemsPool } from "../../db/client.js";
import { derivedEnforced, reconcileDerivedVisibility, withDerivedTx } from "../../v6/derived-visibility.js";
import {
  sourceVisRules, invalidateSourceVisRules, pickRule, applyVisibility,
} from "../../v6/source-vis-policy.js";
import { axisOn } from "../../v6/visibility-axes.js";
import { effectiveViewer } from "../../v6/visibility.js";
import { judgeBackfillRow, writesVisibility, type BackfillEditor, type BackfillVerdict } from "./source-vis-backfill.js";

const MEMBERS = z.array(z.object({
  subject_kind: z.enum(["member", "team"]).optional(),
  member_id: z.string().min(1),
})).max(500);


/**
 * 이 사람이 그 규칙의 현재 대상인가 — **정책 편집 = 권한 편집**이라 필요한 판정.
 *  잠긴 채널의 정책을 고쳐 자기를 대상에 넣으면 못 보던 내용을 보게 된다(셀프가입).
 *  v2 에서 팀 편집에 같은 이유로 건 제약과 같은 것이다.
 */
async function inAudience(editor: string, members: Array<{ subject_kind: string; member_id: string }>): Promise<boolean> {
  if (members.some((m) => m.subject_kind === "member" && m.member_id === editor)) return true;
  const teams = members.filter((m) => m.subject_kind === "team").map((m) => m.member_id);
  if (!teams.length) return false;
  const { rows } = await itemsPool.query(
    `SELECT 1 FROM team_member WHERE member_id=$1 AND team_id::text = ANY($2::text[]) LIMIT 1`, [editor, teams]);
  return rows.length > 0;
}

/**
 * 정책 변경이 **넓히는 방향**인지 — 넓히면 그 자료를 이미 볼 수 있는 사람만 할 수 있다.
 *  좁히는 변경(대상 부분집합, open→members)은 새로 얻는 게 없으므로 누구나(admin) 가능하다.
 */
function widens(cur: { visibility: string; members: Array<{ subject_kind: string; member_id: string }> },
                next: { visibility: string; members: Array<{ subject_kind: string; member_id: string }> }): boolean {
  if (cur.visibility !== "members") return false;      // 아직 안 잠김 = 모두가 봄 = 넓힐 것이 없다
  if (next.visibility !== "members") return true;      // members → open = 전원 공개, 가장 넓힘
  const curSet = new Set(cur.members.map((m) => `${m.subject_kind}:${m.member_id}`));
  return next.members.some((m) => !curSet.has(`${m.subject_kind}:${m.member_id}`));   // 대상 추가 = 넓힘
}

const listPolicies: Capability = {
  name: "source_vis_policy_list",
  title: "자료 공개범위 정책 목록",
  description:
    "커넥터(+채널)별 자료 공개범위 규칙을 돌려준다. 수집되는 자료가 태어날 때 이 규칙으로 공개범위가 정해진다. " +
    "채널을 지정한 규칙이 커넥터 전체 규칙보다 우선한다.",
  scope: "admin",
  input: {},
  expose: { mcp: true, rest: [{ method: "GET", paths: ["/api/ui/source-vis-policy"], parse: () => ({}) }] },
  handler: async () => {
    const rules = await sourceVisRules().catch(() => []);
    // 각 규칙이 **지금 실제로 몇 건에 걸리나** — 0건이면 오타이거나 아직 안 들어온 채널이다.
    //  이걸 안 보여주면 "규칙은 저장됐는데 아무것도 안 잠긴" 상태를 아무도 눈치채지 못한다.
    const { rows } = await itemsPool.query(`
      SELECT external_system AS system,
             COALESCE(NULLIF(fields->>'container_name',''), fields->>'container_ref') AS channel,
             count(*)::int AS n
        FROM source WHERE external_system IS NOT NULL AND lifecycle='active' GROUP BY 1,2`).catch(() => ({ rows: [] }));
    const withCount = rules.map((r) => ({
      ...r,
      matches: (rows as any[]).filter((x) =>
        String(x.system) === r.match_system && (!r.match_channel || String(x.channel ?? "") === r.match_channel))
        .reduce((a, x) => a + Number(x.n), 0),
    }));
    return { axis_on: await axisOn("source"), rules: withCount };
  },
};


/**
 * 정책을 걸 수 있는 **실제 커넥터·채널 목록**(수집된 자료에서 뽑는다).
 *
 *  왜 필요한가: 커넥터 키와 채널명을 사람이 타이핑하게 두면 오타 한 글자에 규칙이 **아무것도 안 걸린다** —
 *  그런데 화면은 "규칙 저장됨"이라 잠근 줄 안다. 권한 기능에서 가장 나쁜 실패(조용한 무효)라, 고를 수 있는
 *  것만 고르게 한다. 건수를 함께 주는 이유도 같다 — 0건짜리를 고르면 눈에 보인다.
 */
const listTargets: Capability = {
  name: "source_vis_policy_targets",
  title: "자료 공개범위 — 정책 대상 후보(커넥터·채널)",
  description:
    "수집된 자료에 실제로 존재하는 커넥터와 채널을 자료 건수와 함께 돌려준다. 정책의 match_system·match_channel 은 " +
    "여기 있는 값이어야 실제로 걸린다(오타는 조용히 아무것도 안 걸린다).",
  scope: "admin",
  input: {},
  expose: { mcp: true, rest: [{ method: "GET", paths: ["/api/ui/source-vis-policy/targets"], parse: () => ({}) }] },
  handler: async () => {
    const { rows } = await itemsPool.query(`
      SELECT external_system AS system,
             COALESCE(NULLIF(fields->>'container_name',''), fields->>'container_ref') AS channel,
             count(*)::int AS n
        FROM source
       WHERE external_system IS NOT NULL AND lifecycle='active'
       GROUP BY 1, 2
       ORDER BY 1, 3 DESC`);
    const bySystem = new Map<string, { system: string; n: number; channels: Array<{ name: string; n: number }> }>();
    for (const r of rows as any[]) {
      const sys = String(r.system);
      if (!bySystem.has(sys)) bySystem.set(sys, { system: sys, n: 0, channels: [] });
      const e = bySystem.get(sys)!;
      e.n += Number(r.n);
      if (r.channel) e.channels.push({ name: String(r.channel), n: Number(r.n) });
    }
    return { systems: [...bySystem.values()].sort((a, b) => b.n - a.n) };
  },
};

const setPolicy: Capability = {
  name: "source_vis_policy_set",
  title: "자료 공개범위 정책 저장",
  description:
    "커넥터별 자료 공개범위 규칙을 만들거나 고친다. match_system=커넥터(slack·gmail·discord…), " +
    "match_channel=채널(생략하면 그 커넥터 전체). visibility='members' 면 members 에 지정한 대상만 그 자료를 볼 수 있다. " +
    "⚠ 이 규칙은 **앞으로 수집되는 자료**에 적용된다 — 이미 쌓인 자료에도 적용하려면 source_vis_policy_backfill.",
  scope: "admin",
  input: {
    id: z.number().int().positive().optional().describe("주면 그 규칙 수정, 없으면 신규"),
    match_system: z.string().min(1),
    match_channel: z.string().optional().describe("채널/컨테이너 이름 또는 id — 생략하면 커넥터 전체"),
    visibility: z.enum(["open", "members"]),
    members: MEMBERS.optional(),
    priority: z.number().int().optional(),
    enabled: z.boolean().optional(),
    note: z.string().max(500).optional(),
  },
  expose: {
    mcp: true,
    rest: [{ method: "POST", paths: ["/api/ui/source-vis-policy"], parse: (req) => (req.body ?? {}) }],
  },
  handler: async (input: any, user: any) => {
    const members = (input.members ?? []).map((m: any) => ({
      subject_kind: m.subject_kind === "team" ? "team" : "member", member_id: String(m.member_id),
    }));
    // 잠그는데 대상이 없으면 그 커넥터의 자료를 아무도 못 보게 된다 — 실수로 그렇게 되는 걸 막는다.
    //  (의도적으로 전면 차단하려면 커넥터를 끄는 게 맞다.)
    if (input.visibility === "members" && !members.length) {
      throw new HttpError(400, "대상이 비어 있습니다 — 이 규칙이 적용되면 그 자료를 아무도 볼 수 없게 됩니다. 대상을 지정하거나 커넥터를 끄세요.");
    }
    // ⚠ 존재하지 않는 커넥터·채널로 규칙을 만들면 **아무것도 안 걸리는데 저장은 성공**한다 — 잠근 줄 알고
    //  넘어가는 게 이 기능에서 제일 나쁜 실패다(조용한 무효). 화면은 목록에서 고르게 하고, 경계는 여기서 지킨다.
    //  ⚠ 다만 거절하지는 않는다: 아직 수집 전인 채널에 미리 규칙을 걸어 두는 건 정당한 용법이고, 오히려
    //   "들어오기 전에 잠가 두기"가 더 안전하다. 대신 **무엇에도 안 걸린다는 사실을 응답에 실어** 알린다.
    const inv = await itemsPool.query(`
      SELECT count(*)::int AS n FROM source
       WHERE external_system = $1 AND lifecycle='active'
         AND ($2::text IS NULL OR COALESCE(NULLIF(fields->>'container_name',''), fields->>'container_ref') = $2)`,
      [input.match_system, input.match_channel ?? null]).catch(() => ({ rows: [{ n: null }] }));
    const matches = (inv.rows[0] as any)?.n;

    // ⚠ 정책 편집 = 권한 편집(#1291 v4). 이미 잠긴 규칙을 **넓히려면** 그 자료를 볼 수 있는 사람이어야 한다 —
    //  아니면 admin 이 자기를 대상에 끼워 넣어 못 보던 내용을 보게 된다(셀프가입). 좁히는 변경은 자유다.
    //  긴급열람 중이면 통과한다(사유·통지·감사가 남는 정당한 복구 경로 — 대상자 전원 퇴사 같은 경우).
    if (input.id) {
      const cur = (await sourceVisRules()).find((r) => r.id === Number(input.id));
      if (cur && widens(cur, { visibility: input.visibility, members })) {
        const editor = user?.userId ?? "";
        const eff = await effectiveViewer(editor);
        const privileged = eff === null;   // 전체 스코프 긴급열람
        if (!privileged && !(await inAudience(editor, cur.members))) {
          throw new HttpError(403,
            "이 규칙의 대상을 넓히려면 그 자료를 볼 수 있어야 합니다 — 지금 대상이 아니면 좁히는 변경만 가능합니다. " +
            "정당한 사유가 있으면 긴급 열람(vis_break_glass_start)을 열고 다시 시도하세요.");
        }
      }
    }
    const row = input.id
      ? await dataStores.brain(itemsPool).query(
          `UPDATE org_source_vis_policy SET match_system=$2, match_channel=$3, visibility=$4,
                  priority=COALESCE($5, priority), enabled=COALESCE($6, enabled), note=$7,
                  updated_at=now(), updated_by=$8
            WHERE id=$1 RETURNING id`,
          [input.id, input.match_system, input.match_channel ?? null, input.visibility,
           input.priority ?? null, input.enabled ?? null, input.note ?? null, user?.userId ?? null])
      : await dataStores.brain(itemsPool).query(
          `INSERT INTO org_source_vis_policy(match_system, match_channel, visibility, priority, enabled, note, created_by, updated_by)
           VALUES($1,$2,$3,COALESCE($4,0),COALESCE($5,true),$6,$7,$7) RETURNING id`,
          [input.match_system, input.match_channel ?? null, input.visibility,
           input.priority ?? null, input.enabled ?? null, input.note ?? null, user?.userId ?? null]);
    const id = Number(row.rows[0]?.id);
    if (!id) throw new HttpError(404, "규칙을 찾을 수 없습니다");
    await dataStores.brain(itemsPool).query(`DELETE FROM org_source_vis_policy_member WHERE policy_id=$1`, [id]);
    if (members.length) {
      await dataStores.brain(itemsPool).query(
        `INSERT INTO org_source_vis_policy_member(policy_id, subject_kind, member_id)
         SELECT $1, k, m FROM unnest($2::text[], $3::text[]) AS t(k, m) ON CONFLICT DO NOTHING`,
        [id, members.map((m: any) => m.subject_kind), members.map((m: any) => m.member_id)]);
    }
    invalidateSourceVisRules();
    return {
      id, matches,
      warning: matches === 0
        ? "이 조건에 맞는 자료가 지금은 0건입니다 — 커넥터·채널 이름을 확인하세요(아직 수집 전이면 정상입니다). "
          + "실제 후보는 source_vis_policy_targets 로 확인할 수 있습니다."
        : undefined,
      rules: await sourceVisRules(),
    };
  },
};

const deletePolicy: Capability = {
  name: "source_vis_policy_delete",
  title: "자료 공개범위 정책 삭제",
  description: "규칙을 지운다. ⚠ 그 규칙으로 **이미 잠긴 자료의 공개범위는 그대로 남는다**(앞으로 수집되는 것만 달라진다) — 되돌리려면 backfill 로 다시 적용하세요.",
  scope: "admin",
  input: { id: z.number().int().positive() },
  expose: {
    mcp: true,
    rest: [{ method: "POST", paths: ["/api/ui/source-vis-policy/delete"], parse: (req) => ({ id: Number((req.body as any)?.id) }) }],
  },
  handler: async (input: any) => {
    await dataStores.brain(itemsPool).query(`DELETE FROM org_source_vis_policy WHERE id=$1`, [input.id]);
    invalidateSourceVisRules();
    return { deleted: true, rules: await sourceVisRules() };
  },
};

/**
 * 백필이 자료 한 건을 판정하는 데 읽는 칸 — 맨 앞에 한꺼번에 읽을 때와 쓰기 트랜잭션 안에서 다시 읽을 때 같은 문장을 쓴다
 *  (읽는 칸이 갈리면 두 판정이 다른 것을 보게 된다). 뒤에 WHERE 를 붙여 쓴다.
 */
const BACKFILL_ROW_SQL = `
  SELECT s.id, s.external_system, s.visibility,
         s.fields->>'container_ref' AS c_ref, s.fields->>'container_name' AS c_name,
         COALESCE((SELECT array_agg(sm.subject_kind || ':' || sm.member_id)
                     FROM source_member sm WHERE sm.source_id = s.id), '{}') AS aud,
         EXISTS(SELECT 1 FROM collect_unit_source us WHERE us.source_id = s.id AND us.audience) AS unit_owned
    FROM source s`;

const backfill: Capability = {
  name: "source_vis_policy_backfill",
  title: "자료 공개범위 정책 소급 적용",
  description:
    "지금 정책을 **이미 수집된 자료**에 적용한다. 정책은 원래 자료가 태어날 때만 적용되므로, 정책을 새로 세웠다면 " +
    "이걸로 과거분을 맞춘다. 이미 잠긴 자료도 규칙의 대상이 바뀌었으면 지금 대상으로 다시 맞춘다(resynced). " +
    "대상을 넓히는 재적용은 그 자료를 지금 볼 수 있는 사람이나 긴급 열람 중인 사람만 할 수 있고, 아니면 건너뛴다(resync_refused). " +
    "이미 잠긴 자료 중 수집 단위가 공개범위를 정하는 자료는 건너뛴다(unit_managed) — 이 자료는 단위의 구성원·공개범위가 바뀌거나 다시 저장될 때 " +
    "단위 공개범위 ∩ 정책으로 맞춰지고, 정책 변경만으로는 바뀌지 않는다. " +
    "규칙 대상이 비어 있으면 아무도 못 보게 되므로 잠그지도 다시 맞추지도 않는다(skipped_empty). already_locked 는 잠겨 있고 대상도 같은 자료다. " +
    "다른 작업이 쥐고 있던 자료는 건너뛰고 lock_busy 로 센다 — 다시 부르면 그 자료부터 맞춘다. truncated=true 면 limit 에 걸려 오래된 자료를 못 봤다(channel 로 나눠 부른다). " +
    "미리보기는 잠금 경합을 모르므로 lock_busy 로 빠질 자료도 locked·resynced 로 센다. " +
    "dry_run=true(기본)면 **무엇이 몇 건 바뀌는지만** 돌려주고 실제로 바꾸지 않는다. " +
    "⚠ 되돌리기 어려운 대량 변경이라 실제 적용은 dry_run=false 로 명시해야 한다.",
  scope: "admin",
  input: {
    system: z.string().optional().describe("이 커넥터만(생략하면 규칙이 있는 전 커넥터)"),
    channel: z.string().optional().describe("이 채널만 — 자료의 container_ref(id) 또는 container_name. 한 커넥터 자료가 limit 보다 많을 때 채널별로 나눠 부른다"),
    dry_run: z.boolean().optional(),
    limit: z.number().int().min(1).max(50_000).optional(),
  },
  expose: {
    mcp: true,
    rest: [{ method: "POST", paths: ["/api/ui/source-vis-policy/backfill"], parse: (req) => (req.body ?? {}) }],
  },
  handler: async (input: any, user: any, ctx?: any) => {
    if (!(await axisOn("source"))) {
      throw new HttpError(400, "자료 공개범위 축이 꺼져 있습니다 — 관리탭 ▸ 맥락 공개범위에서 먼저 켜세요(꺼진 채로 잠그면 강제되지 않습니다).");
    }
    //  #4824 — 지식 맞추기용 축 상태 · 감사의 «누가» 는 트랜잭션 **전에** 정한다(행을 잡은 채 풀을 기다리지 않게).
    const enforced = await derivedEnforced();
    const wctx = { actor: user?.userId ?? null, source: ctx?.source ?? "web", reason: "source_vis_policy_backfill" };
    const rules = await sourceVisRules();
    if (!rules.length) throw new HttpError(400, "적용할 규칙이 없습니다");
    const systems = input.system ? [String(input.system)] : [...new Set(rules.map((r) => r.match_system))];
    const limit = Math.min(Number(input.limit ?? 20_000), 50_000);
    const dry = input.dry_run !== false;   // 기본은 미리보기 — 대량 변경은 명시적으로만

    const { rows } = await itemsPool.query(
      `${BACKFILL_ROW_SQL}
        WHERE s.external_system = ANY($1::text[])
          AND ($3::text IS NULL OR s.fields->>'container_ref' = $3 OR s.fields->>'container_name' = $3)
        ORDER BY s.id DESC LIMIT $2`, [systems, limit + 1, input.channel ? String(input.channel) : null]);
    const truncated = rows.length > limit;
    if (truncated) rows.length = limit;

    //  이미 잠긴 자료를 넓히는 재적용은 정책 편집(setPolicy)과 같은 선을 지킨다 — 그 자료를 지금 볼 수 있는 사람이거나
    //   전체 긴급열람 중이어야 한다. 이 선이 없으면 «새 규칙을 만들고(넓힘 검사 없음) 백필» 로 못 보던 과거 자료를 열 수 있다.
    const editorId = user?.userId ?? "";
    const editor: BackfillEditor = {
      id: editorId,
      privileged: (await effectiveViewer(editorId)) === null,
      teams: new Set((await itemsPool.query(
        `SELECT team_id::text AS t FROM team_member WHERE member_id=$1`, [editorId])).rows.map((x: any) => String(x.t))),
    };
    //  판정은 한 함수(judgeBackfillRow)다 — 미리보기 · 위에서 한꺼번에 읽은 값 · 쓰기 직전에 다시 읽은 값 모두.
    const judge = (r: any): { verdict: BackfillVerdict; members: ReturnType<typeof pickRule>["members"] } => {
      const picked = pickRule(rules, String(r.external_system), [r.c_ref, r.c_name]);
      const verdict = judgeBackfillRow(
        { visibility: String(r.visibility), aud: (r.aud ?? []).map(String), unitOwned: !!r.unit_owned }, picked, editor);
      return { verdict, members: picked.members };
    };

    const tally: Record<BackfillVerdict, number> = { no_rule: 0, already: 0, unit_managed: 0, skipped_empty: 0, resync_refused: 0, lock: 0, resync: 0 };
    let knowledgeNarrowed = 0, lockBusy = 0;
    const samples: string[] = [];
    for (const r of rows as any[]) {
      const id = Number(r.id);
      let seen = r;                       // 판정에 쓴 행 — 실제 적용이면 트랜잭션 안에서 다시 읽은 것으로 바뀐다
      let { verdict } = judge(r);
      if (!dry && writesVisibility(verdict)) {
        //  위에서 읽은 값은 «트랜잭션을 열 만한가» 까지만 정한다. 이 루프가 도는 사이(최대 5만 건) 수집 단위가 그 자료를
        //   «단위 공개범위 ∩ 정책» 으로 좁히거나 대상이 바뀔 수 있다 — 옛 값대로 쓰면 좁혀진 자료가 정책 대상 전원에게 열리고,
        //   넓힘 권한선도 옛 대상으로 통과한다. 그래서 행을 잡은 뒤 다시 읽어 **같은 함수로 다시 판정**하고 그 결과대로 쓰거나 건너뛴다.
        //  잠금 순서는 자료 → 지식(derived-visibility.ts 머리말) — 자료는 한 트랜잭션에 한 건만 잡는다. 수집 단위 쪽
        //   (applySourceAudience: 단위 → 자료 → 지식)과 같은 방향이고 단위 행은 잡지 않으므로 서로 기다리는 고리가 없다.
        //  #4824 빈틈 ③ — 자료를 잠그는 트랜잭션에서 그 자료로 이미 만든 지식도 같은 범위로 맞춘다.
        //   withDerivedTx 는 잠금 대기 상한을 건다. 다른 작업이 쥔 자료는 건너뛰고(lock_busy) 다음 호출에서 다시 본다 —
        //   여기서 끊으면 id 역순으로 도는 다음 호출도 같은 자리에서 멈춘다.
        let done: { row: any; verdict: BackfillVerdict; narrowed: number } | null;
        try {
          done = await withDerivedTx(async (c) => {
            //  잡는 문장과 읽는 문장을 나눈다 — 기다렸다 잡은 문장의 부속질의(대상 · 단위 연결)는 기다리기 **전** 스냅샷으로 읽혀
            //   앞선 커밋을 못 본다(READ COMMITTED). FOR NO KEY UPDATE = 단위 쪽이 자료를 잡는 것과 같은 잠금.
            const held = await c.query(`SELECT id FROM source WHERE id=$1 FOR NO KEY UPDATE`, [id]);
            if (!held.rows.length) return null;
            const row = (await c.query(`${BACKFILL_ROW_SQL} WHERE s.id=$1`, [id])).rows[0];
            if (!row) return null;
            const now = judge(row);
            if (!writesVisibility(now.verdict)) return { row, verdict: now.verdict, narrowed: 0 };
            await applyVisibility(c, id, now.members);
            const narrowed = (await reconcileDerivedVisibility(c, { sourceIds: [id] }, wctx, "policy_backfill", enforced)).length;
            return { row, verdict: now.verdict, narrowed };
          });
        } catch (e) {
          if (e instanceof HttpError && e.status === 503) { lockBusy++; continue; }
          throw e;
        }
        if (!done) continue;              // 그 사이 지워진 자료 — 맞출 것이 없다(훑은 수에는 들어 있고 어느 갈래에도 세지 않는다)
        ({ row: seen, verdict } = done);
        knowledgeNarrowed += done.narrowed;
      }
      tally[verdict]++;
      if (writesVisibility(verdict) && samples.length < 5) {
        samples.push(`#${id} ${seen.c_name || seen.c_ref || ""}${verdict === "resync" ? " (대상 갱신)" : ""}`.trim());
      }
    }
    return {
      dry_run: dry, scanned: rows.length, truncated, systems,
      locked: tally.lock, resynced: tally.resync, resync_refused: tally.resync_refused, unit_managed: tally.unit_managed,
      skipped_empty: tally.skipped_empty,
      ...(dry ? {} : { lock_busy: lockBusy }),
      already_locked: tally.already, no_rule: tally.no_rule, samples,
      ...(dry ? {} : { knowledge_narrowed: knowledgeNarrowed }),
      note: dry ? "미리보기입니다 — 실제로 적용하려면 dry_run:false 로 다시 부르세요." : undefined,
    };
  },
};

export const sourceVisPolicyCapabilities: Capability[] = [listPolicies, listTargets, setPolicy, deletePolicy, backfill];
