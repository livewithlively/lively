// 애자일 도구의 정의 — 이름 · 설명 · 입력 · REST 경로. 적는 규칙은 에이전트 기록의 정의(src/capabilities/record-spec.ts 머리말)와 같다.
import { z } from "zod";
import type { RecordToolSpec } from "../../../../src/capabilities/record-spec.js";

const str = (d: string) => z.string().optional().describe(d);
const int = (d: string) => z.number().int().optional().describe(d);
const bool = (d: string) => z.boolean().optional().describe(d);
const obj = (d: string) => z.object({}).passthrough().optional().describe(d);
const objs = (d: string) => z.array(z.object({}).passthrough()).optional().describe(d);
const ints = (d: string) => z.array(z.number().int()).optional().describe(d);
const strs = (d: string) => z.array(z.string()).optional().describe(d);
const op_key = str("재시도 열쇠 — 같은 열쇠로 다시 부르면 처음의 응답을 그대로 돌려주고 다시 쓰지 않는다(호출마다 새로 짓는다)");

export const AGILE_TOOL_SPECS: readonly RecordToolSpec[] = [
  // ── 계획(#5975) — 목표(goal) → 계획(주기 · 계획 항목 · 스크럼 · 회고) → 실행(프로젝트 · 태스크). 구현은 plan.ts ──────────────────
  {
    name: "plan_board", tool: "plan_board", face: "mcp", kind: "read", rest: { method: "GET", path: "/api/ui/record/plan" },
    title: "주기의 계획",
    description: "주기(스프린트) 하나의 계획 항목을 돌려준다 — 항목마다 맡은 쪽 · 구분(sprint 그 주기의 목표에 걸린 일 · fundamental 계속 해야 하는 일) · 상태 · 이어진 목적과 지표 · 붙은 실행(프로젝트 · 태스크와 그 상태) · 넘겨 온/넘긴 항목 · 그 항목을 가리키는 스크럼 줄 수. 프로젝트 · 태스크는 세션이 저절로 만드는 실행 기록이고, «이번 주기에 무엇을 끝내기로 했나» 는 여기 있다. cycle_id 를 안 주면 on(기본 오늘)을 품은 주기. summary 의 unlinked(실행이 안 붙은 항목) · no_goal(목적에 안 이어진 항목)로 어긋남을 본다. 최근 주기 목록(cycles)이 함께 온다.",
    input: {
      cycle_id: int("주기 id(생략 = on 을 품은 주기)"),
      on: str("YYYY-MM-DD — 이 날을 품은 주기(생략 = 오늘)"),
      owner: str("맡은 쪽으로 거르기 — 'me' · 구성원 id · 'agent:<key>'"),
      goal_id: int("이 목적에 이어진 항목만"),
      track: str("sprint | fundamental"),
      status: str("proposed | planned | active | done | dropped | carried_over"),
      backlog: bool("true = 아직 어느 주기에도 넣지 않은 후보(backlog)도 함께"),
    },
  },
  {
    name: "plan_item_get", tool: "plan_item_get", face: "mcp", kind: "read", rest: { method: "GET", path: "/api/ui/record/plan/items/:id" },
    title: "계획 항목 하나",
    description: "계획 항목의 내용 · 주기 · 붙은 실행 · 넘겨 온 내력(같은 일이 몇 주기째인가) · 그 항목을 가리키는 스크럼 줄(누가 어느 날 적었고 끝냈나)을 돌려준다.",
    input: {
      id: int("계획 항목 id"),
    },
  },
  {
    name: "plan_unlinked", tool: "plan_unlinked", face: "mcp", kind: "read", rest: { method: "GET", path: "/api/ui/record/plan/unlinked" },
    title: "계획에 없는 프로젝트와 태스크",
    description: "그 기간에 생긴 프로젝트 · 태스크 가운데 어느 계획 항목에도 붙지 않은 것(자기도 · 윗 프로젝트도)과, 이을 후보인 그 주기의 계획 항목(candidates)을 돌려준다. 연결을 점검할 때 읽고, 맞는 항목이 있으면 plan_item_link 로 잇는다. 맞는 항목이 없는 실행은 계획 밖에 한 일이다 — 억지로 잇지 않는다.",
    input: {
      cycle_id: int("주기 id — 그 주기의 기간(생략하고 from · to 도 없으면 오늘을 품은 주기, 없으면 이번 주)"),
      from: str("YYYY-MM-DD"),
      to: str("YYYY-MM-DD"),
      owner: str("만든 쪽 · 담당으로 거르기 — 'me' · 구성원 id"),
      limit: int("기본 100 · 최대 300"),
    },
  },
  {
    name: "scrum_get", tool: "scrum_get", face: "mcp", kind: "read", rest: { method: "GET", path: "/api/ui/record/scrum" },
    title: "스크럼 읽기",
    description: "기간(기본 on 이 든 주의 월~일)의 스크럼을 주체 × 날로 돌려준다 — 날마다 그날 할 일(plan) · 계획 밖에 한 일(extra) · 메모. 줄마다 끝냄 여부 · 처음 계획한 날(넘겨 온 일) · 가리키는 계획 항목. «직전 영업일에 한 일» 은 따로 저장하지 않는다 — 직전 영업일의 plan 가운데 끝낸 것과 extra 다. me 는 부른 쪽의 주체 표기다.",
    input: {
      on: str("YYYY-MM-DD — 이 날이 든 주(생략 = 오늘)"),
      from: str("YYYY-MM-DD(주면 on 대신)"),
      to: str("YYYY-MM-DD(생략 = from + 6일)"),
      owner: str("주체로 거르기 — 'me' · 구성원 id · 'agent:<key>'"),
    },
  },
  {
    name: "retro_get", tool: "retro_get", face: "mcp", kind: "read", rest: { method: "GET", path: "/api/ui/record/retro" },
    title: "회고 읽기",
    description: "주기 하나의 회고를 주체별 Keep(계속 유지할 것) · Problem(아쉬웠거나 막혔던 것) · Try(다음에 시도할 것)로 돌려준다. 곁에 둘 것이 함께 온다 — 앞 회고의 Try 와 지켰는지(previous — 바로 앞 주기를 건너뛰었으면 그 전 것) · 이 주기에 끝낸 계획 항목(done_items).",
    input: {
      cycle_id: int("주기 id(생략 = on 을 품은 주기)"),
      on: str("YYYY-MM-DD(생략 = 오늘)"),
    },
  },
  {
    name: "plan_cycle_set", tool: "plan_cycle_set", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/plan/cycles" },
    title: "주기 만들기 · 열기 · 닫기",
    description: "주기(스프린트)를 만들거나 고친다. id 없이 period_start 를 주면 새 주기(끝날을 안 주면 7일 · 다른 주기와 겹치면 거절). status: planned(계획 중) → active(계획 회의를 마치고 진행) → closed(닫음). 닫을 때 carry_unfinished 를 주면 못 끝낸 항목(planned · active)을 다음 주기로 넘긴다 — 앞 항목은 «넘김» 으로 닫히고 같은 내용의 새 항목이 붙은 실행과 함께 다음 주기에 생긴다(다음 주기가 없으면 같은 길이로 만든다). 주기를 열고 닫는 것은 사람이 한다 — 에이전트는 계획 중인 주기를 만들어 두고 이름 · 메모만 고친다.",
    input: {
      id: int("있는 주기 id(없으면 새 주기)"),
      title: str("이름(생략 = «12/7 ~ 12/13» 꼴)"),
      period_start: str("첫날 YYYY-MM-DD"),
      period_end: str("끝날 YYYY-MM-DD(생략 = 첫날 + 6일)"),
      note_md: str("이 주기에 집중할 것"),
      status: str("planned | active | closed"),
      close_note: str("닫을 때 — 어떻게 끝났나"),
      carry_unfinished: bool("닫으면서 못 끝낸 항목을 다음 주기로 넘긴다"),
      carry_to: int("넘겨받을 주기 id(생략 = 바로 다음 주기)"),
      op_key,
    },
  },
  {
    name: "plan_item_set", tool: "plan_item_set", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/plan/items" },
    title: "계획 항목 적기 · 고치기",
    description: "계획 항목(그 주기에 끝내기로 한 결과 한 줄)을 적거나 고친다. 프로젝트 · 태스크를 만드는 것이 아니다 — 그것은 세션이 저절로 만드는 실행이고, 여기에는 사람이 인지하는 약속을 적는다. 미팅 · 서류처럼 세션 없이 하는 일도 적는다. cycle_id 가 없으면 후보(아직 어느 주기에도 안 넣은 것)다. 이어진 목적(goal_id)과 그 목적의 지표(measure_id — goal_get 의 measures[].id)를 달 수 있다. status: 끝냄(done) · 버림(dropped) · 다음 주기로 넘김(carried_over + carry_to). 끝냄은 맡은 쪽이 적는다 — 붙은 실행이 다 끝났다고 저절로 끝나지 않는다. 에이전트가 적으면 제안(proposed)으로 들어가고 사람이 계획(planned)으로 받는다. 에이전트는 자기가 맡았거나 자기가 적은 항목만 고친다.",
    input: {
      id: int("있는 항목 id(없으면 새 항목)"),
      cycle_id: int("주기 id"),
      statement: str("끝내기로 한 결과 한 줄"),
      detail_md: str("자세한 글"),
      track: str("sprint(그 주기의 목표에 걸린 일 — 기본) | fundamental(운영 · 기반처럼 계속 해야 하는 일)"),
      goal_id: int("이어진 목적 id"),
      measure_id: int("그 목적의 지표 id(goal_measure)"),
      owner: obj("{agent} | {member} | {none:true} — 맡은 쪽(새 항목에서 생략 = 부른 쪽)"),
      with: objs("[{member} | {agent}] — 맡은 쪽 말고 같이 하는 쪽(통째로 맞춘다 · [] 이면 비운다 · 8까지). 끝냄은 맡은 쪽이 적는다"),
      copied_from_id: int("앞 주기의 이 항목을 복사해 와서 적는다(새 항목만) — 주기를 닫으며 못 끝낸 일을 넘길 때, 넘겨받을 주기에 복사본이 있으면 또 넘기지 않는다"),
      status: str("proposed | planned | active | done | dropped | carried_over"),
      priority: str("urgent | high | normal | low"),
      due_on: str("주기 안의 기한 YYYY-MM-DD"),
      sort: int("주기 안의 차례"),
      close_note: str("끝냄 · 버림 · 넘김의 까닭"),
      carry_to: int("넘겨받을 주기 id(status carried_over 와 함께)"),
      clear: strs("비울 칸 이름 — detail_md · goal_id · measure_id · priority · due_on · cycle_id · owner"),
      op_key,
    },
  },
  {
    name: "plan_item_link", tool: "plan_item_link", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/plan/items/:id/links" },
    title: "계획 항목에 실행 잇기 · 떼기",
    description: "계획 항목에 그 일을 실제로 한 프로젝트 · 태스크를 잇거나 뗀다(프로젝트 · 태스크 · 서브태스크 어느 id 든). 프로젝트를 이으면 그 아래 태스크는 따로 잇지 않아도 이어진 것으로 본다. 누가 어떤 길로 이었는지 남는다(사람 · 에이전트 · 계획 항목에서 연 세션). 에이전트가 이을 때는 note 에 왜 이 실행이 이 항목의 것인지 적는다. 에이전트는 자기가 이은 연결만 뗀다.",
    input: {
      id: int("계획 항목 id"),
      add_project_ids: ints("이을 프로젝트 · 태스크 id"),
      remove_project_ids: ints("뗄 프로젝트 · 태스크 id"),
      note: str("왜 이 실행이 이 항목의 것인가"),
      via: str("session — 계획 항목에서 연 세션이 이었을 때만 준다"),
      op_key,
    },
  },
  {
    name: "scrum_write", tool: "scrum_write", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/scrum" },
    title: "스크럼 적기",
    description: "부른 쪽의 하루 스크럼을 적는다(남의 것은 적지 못한다 · 에이전트를 붙인 세션에서는 그 에이전트의 것으로 적힌다). plan(그날 할 일) · extra(계획 밖에 한 일)는 줄의 목록 [{body, depth?, done?, first_day?, plan_item_id?, id?}] 이고, 주면 그 묶음을 통째로 맞춘다 — id 가 같은 줄은 제자리에서 고치고 빠진 줄은 지운다(고칠 때는 scrum_get 으로 받은 줄의 id 를 그대로 싣는다). depth 1 은 윗줄을 쪼갠 세부 항목, first_day 는 넘겨 온 일을 처음 계획한 날, plan_item_id 는 그 줄이 어느 계획 항목의 일인지. 끝냄 표시만 바꿀 때는 check [{id, done}] — 직전 영업일의 줄도 체크한다.",
    input: {
      day: str("YYYY-MM-DD(생략 = 오늘)"),
      plan: objs("그날 할 일 [{body, depth?, done?, first_day?, plan_item_id?, id?}]"),
      extra: objs("계획 밖에 한 일 — 같은 꼴"),
      note_md: str("메모(막힌 것 · 논의할 것)"),
      check: objs("[{id, done}] — 끝냄 표시만 바꿀 줄"),
      clear: strs("비울 칸 이름 — note_md"),
      base_updated_at: str("보던 판 — scrum_get 으로 읽은 그날의 updated_at(아직 없던 날이면 'none'). 주면 그 사이 그날이 바뀌었을 때 쓰지 않고 stale(409)로 답한다 — 다시 읽어 합친 뒤 적는다. 생략 = 확인 없이 적는다"),
      op_key,
    },
  },
  {
    name: "retro_write", tool: "retro_write", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/retro" },
    title: "회고 적기",
    description: "부른 쪽의 회고를 적는다(남의 것은 적지 못한다). keep(계속 유지할 것) · problem(아쉬웠거나 막혔던 것) · tries(다음에 시도할 것)는 줄의 목록 [{body, depth?, id?}] 이고, 주면 그 묶음을 통째로 맞춘다(id 가 같은 줄은 제자리에서). 앞 회고에서 못 지킨 Try 를 이어 적을 때는 tries 의 줄에 carried_from_id 를 단다. 앞 주기의 Try 를 지켰는지는 check [{id, done}] 로 표시한다. 닫힌 주기에도 적는다.",
    input: {
      cycle_id: int("주기 id(생략 = on 을 품은 주기)"),
      on: str("YYYY-MM-DD(생략 = 오늘)"),
      keep: objs("[{body, depth?, id?}]"),
      problem: objs("[{body, depth?, id?}]"),
      tries: objs("[{body, depth?, carried_from_id?, id?}]"),
      check: objs("[{id, done}] — «지켰다» 표시만 바꿀 Try"),
      op_key,
    },
  },
  {
    name: "plan_import", tool: "plan_import", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/plan/import" },
    title: "스크럼 · 회고 옮겨 적기",
    description: "다른 곳(슬랙 스레드 · 시트)에 적어 온 스크럼 · 회고를 그 주인의 것으로 옮겨 적는다 — 관리자만(관리자가 시킨 대화 세션 포함) · 에이전트는 못 한다. 주인의 것은 덮지 않고 건너뛴다(skipped · why 'own') — 주인이 이 앱에서 적었거나, 옮겨 온 것을 주인이 손댄 것(끝냄 표시 포함). 옮겨 온 그대로인 것은 replace:true 일 때만 갈아 끼운다(같은 것을 두 번 옮겨도 겹치지 않는다). 한 사람의 같은 날(회고는 같은 주기)은 한 번에 한 번만 · 한 번에 500개 · 10,000줄까지. 어디서(ref · 없으면 source) · 누가 옮겼는지 남는다(imported_from · imported_by — 화면에는 따로 표시하지 않는다). 회고는 그 주기가 먼저 있어야 한다(plan_cycle_set). dry_run 이면 세어 보기만 한다.",
    input: {
      source: str("어디서 옮기나 — 출처 이름(예: 슬랙 #애자일)"),
      scrum: objs("스크럼 [{owner:{member}|{agent}, day, plan?:[{body, depth?, done?, done_at?, first_day?, plan_item_id?}], extra?:[같은 꼴], note_md?, written_at?(처음 쓴 시각 ISO), ref?(원문 주소)}]"),
      retro: objs("회고 [{author:{member}|{agent}, cycle_id? | on?(그 주기에 든 날), keep?:[{body, depth?}], problem?:[같은 꼴], tries?:[{body, depth?, done?}], written_at?, ref?}]"),
      replace: bool("이미 옮겨 온 것을 갈아 끼운다(주인이 직접 적은 것은 이래도 덮지 않는다)"),
      dry_run: bool("세어 보기만 하고 적지 않는다"),
      op_key,
    },
  },
  // #6081 슬랙 맞추기 — 수집된 슬랙 스크럼 글로 스크럼을 채우고 고친다. 구현은 slack-sync.ts(셈은 slack-messages.ts · 적기는 옮겨 적기의 몸통)
  {
    name: "scrum_slack_sync", tool: "scrum_slack_sync", face: "mcp", kind: "write", rest: { method: "POST", path: "/api/ui/record/scrum/slack-sync" },
    title: "스크럼 — 슬랙 글로 맞추기",
    description: "슬랙 채널의 스크럼 글(사람마다 «오늘 할 일» · 다음 영업일 글의 «직전 영업일 한 일»)로 그 기간의 스크럼을 채우고 고친다 — 슬랙에만 스크럼을 쓰는 사람의 날이 비지 않게. 관리자와 에이전트의 실행(정기 작업)이 부른다 · 관리자가 아닌 사람은 못 한다. 슬랙을 다시 부르지 않고 수집기가 자료로 옮겨 둔 그 채널의 글을 부른 쪽이 볼 수 있는 만큼 읽는다(답글의 날 = 스레드를 연 글의 날 · 워크스페이스 시간대). 슬랙 사람은 구성원에 이어진 신원(슬랙 · 확정)으로 맞춘다(못 맞춘 사람은 unknown_slack_users). 셈은 화면의 «슬랙에서 가져오기» 와 같다 — 끝냄은 다음 영업일 글의 «직전 영업일 한 일» 로(한 줄은 가장 닮은 할 일 하나에만 · 맞지 않은 줄은 계획 밖에 한 일), 넘겨 온 날은 직전 영업일의 안 끝낸 같은 일에서. 적기는 옮겨 적기와 같다 — 주인이 이 앱에서 적었거나 손댄 날 · 다른 곳에서 옮겨 온 날은 건드리지 않고(skipped · why own · other_source), 같은 채널에서 옮겨 온 날은 셈이 달라졌을 때만 갈아 끼운다(같으면 unchanged). 원문 표시는 «슬랙 #채널 · 스레드 <ts> · 글 <ts>». from · to 를 안 주면 오늘까지 열 영업일 · 한 번에 31일까지. dry_run 이면 세어 보기만 한다.",
    input: {
      channel: str("슬랙 채널 id(C… · G…) — 스크럼 스레드가 서는 채널"),
      from: str("YYYY-MM-DD — 이 날부터(생략 = to 까지 열 영업일의 첫날)"),
      to: str("YYYY-MM-DD — 이 날까지(생략 = 오늘 · 워크스페이스 시간대)"),
      dry_run: bool("세어 보기만 하고 적지 않는다"),
      op_key,
    },
  },
];
