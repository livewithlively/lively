// 웍스의 안내문은 공통 한 벌과 실제 경로 한 벌만 적용하고 사람의 설정과 작업 도구를 구분한다.
import { policyWorld } from "./test-world.mjs";
await policyWorld("run_settings", async ({ W1, W2, inW, open, sql, mintToken, rest, callIt, mcp, at, chk, token, scopes }) => {
  const auth = async (id, ws = W1) => (await inW(ws, () => mintToken({
    userId: id, memberId: id, scopes: id === "boss" ? [...scopes, "admin"] : scopes, label: "device-cli",
  }, "pgt"))).token;
  const boss = await auth("boss"), human = await auth("u1"), other = await auth("u1", W2);
  const route = "/api/ui/run-settings";
  const api = (key, body) => rest(key, "POST", route, body);
  const first = await rest(boss,"GET",route);
  const same = await callIt(boss,"run_settings",{fields:true});
  const ws2 = await rest(other,"GET",route,undefined,W2);
  chk("API와 도구가 같은 안내와 7개 층, 120개 항목을 읽는다", first.status === 200 && first.json?.editable &&
    same.ok && same.json?.revision === first.json.revision && same.json.common === first.json.common &&
    same.json.layers?.length === 7 && same.json.fields?.length === 120, [first.status, same.ok]);
  chk("대상을 정하지 않은 조회도 항목 전체 대신 지금 바꿀 수 있는 것만 안내한다", first.json?.fields === undefined && first.json?.layers === undefined &&
    first.json?.changes?.some(g => g.operation === "run_settings_set" && g.settings.some(s => s.path === "common")) &&
    first.json.changes.some(g => g.operation === "session_create" && g.layer === "request" && g.settings.some(s => s.path === "request_settings.response")), first.json?.changes?.length);
  const patch = { revision: first.json?.revision, common: "공통-621", purposes: { slack: "슬랙-622", manual: "직접-623", conversation: "대화-624" } };
  const denied = await api(human,patch), unknown = await api(boss,{ ...patch, newField: true });
  chk("일반 구성원의 수정과 잘못된 입력을 저장하지 않는다", denied.status === 403 && unknown.status === 400, [denied.status,unknown.status]);
  const preview = await callIt(human,"run_settings_preview",{purpose:"slack",patch});
  const before = await rest(boss,"GET",route);
  chk("미리보기는 선택한 안내 하나만 합치고 저장하지 않는다", preview.ok && preview.json?.text?.includes("슬랙-622")
    && !preview.json.text.includes("직접-623") && before.json?.revision === first.json?.revision);
  const wrote = await callIt(boss,"run_settings_set",patch);
  const conflict = await api(boss,patch), current = await rest(human,"GET",route);
  const after = await rest(other,"GET",route,undefined,W2);
  chk("도구가 새 판을 저장한 뒤 같은 판의 화면 저장은 거절한다", wrote.ok && current.json?.common === patch.common &&
    current.json?.editable === false && conflict.status === 409, [wrote.ok, current.status, conflict.status]);
  chk("설정과 이력은 웍스마다 분리한다", ws2.status===200 && after.json?.common === ws2.json?.common && after.json?.common !== patch.common
    && (await sql(W1,"SELECT count(*)::int n FROM agent_run_settings WHERE subject='guide'"))[0]?.n === 1
    && (await sql(W2,"SELECT count(*)::int n FROM agent_run_settings WHERE subject='guide'"))[0]?.n === 0);
  // 프로젝트 자동 배정을 꺼 두거나 첫 입력이 명령이면 session_entry만 먼저 생긴다.
  const sid = "box-guide-unbound";
  const projectContext = (tok, query = "", ws = W1) =>
    rest(tok, "GET", `/api/ui/execution-sessions/${sid}/project-context?knownRevision=0${query}`, undefined, ws, sid);
  const missing = await projectContext(human);
  await sql(W1, "INSERT INTO session_entry(session_id,owner,source,purpose) VALUES($1,'u1','web','conversation')", [sid]);
  const free = await projectContext(human);
  const version = free.json?.run_guide?.revision;
  const sameGuide = await projectContext(human, `&knownGuideRevision=${version}`);
  chk("프로젝트 없는 본인 대화에는 공통 안내와 대화 문구를 한 번만 보내고 소속은 만들지 않는다",
    free.status === 200 && free.json?.found === false && free.json?.changed === false &&
    version === current.json.revision && free.json.run_guide.body.split(patch.common).length === 2 &&
    free.json.run_guide.body.includes(patch.purposes.conversation) && !free.json.run_guide.body.includes(patch.purposes.slack) &&
    sameGuide.status === 200 && !sameGuide.json?.run_guide &&
    !(await sql(W1, "SELECT id FROM execution_session WHERE id=$1", [sid])).length, [free.status,sameGuide.status]);
  const blocked = [missing, await projectContext(human,"&content=0"), await projectContext(boss), await projectContext(other,"",W2)];
  for (const [source, purpose] of [["delegate", "delegate"], ["app_call", "app"], ["onboarding", "conversation"]]) {
    await sql(W1, "UPDATE session_entry SET source=$2,purpose=$3 WHERE session_id=$1", [sid,source,purpose]);
    blocked.push(await projectContext(human));
  }
  chk("다른 사람·다른 웍스·없는 대화·본문 생략·독립 실행에는 이 안내를 주지 않는다",
    blocked.every(r => r.status === 200 && !r.json?.run_guide && !r.json?.agent_context), blocked.map(r => r.status));
  await sql(W1, "UPDATE session_entry SET source='web',purpose='conversation' WHERE session_id=$1", [sid]);
  const w = await open({ conv:"guide-test" });
  const rendered = w.r.policy?.instructions ?? "";
  chk("실제 슬랙 실행에는 그 판의 공통 안내와 슬랙 문구가 한 번씩만 실린다", w.r.ok &&
    rendered.split(patch.common).length === 2 && rendered.split(patch.purposes.slack).length === 2 && !rendered.includes(patch.purposes.manual)
    && !rendered.includes(patch.purposes.conversation), [w.r.ok, w.input.requester.actor.system]);
  const work = await token(w.id);
  const refused = await api(work,{ ...patch, revision: current.json?.revision });
  chk("작업 신원은 전체 실행 설정을 고치지 못한다", [401,403].includes(refused.status), refused.status);
  const simultaneous = await Promise.all(["짧게", "직접"].map(common => api(boss,{ revision: current.json?.revision, common })));
  chk("동시 저장 두 건 중 한 건만 적용한다", simultaneous.map(x=>x.status).sort().join(",") === "200,409", simultaneous.map(x=>x.status));
  const final = (await rest(boss,"GET",route)).json;
  const refreshed = await projectContext(human, `&knownGuideRevision=${version}`);
  chk("미지정인 채 웍스 안내가 바뀌어도 다음 지시에서 새 판을 받는다",
    refreshed.json?.run_guide?.revision === final.revision && refreshed.json?.run_guide?.body.includes(final.common));
  // 같은 사람의 미지정 대화는 프로젝트를 만들지 않고도 현재 기본 담당의 안내를 한 번 받는다.
  await sql(W1,"INSERT INTO org_session_state(id,owner,label,dir,harness,kind) VALUES ($1,'u1','대화','/tmp','claude','human')",[sid]);
  const noProject=await projectContext(human);
  const unchangedRole=await projectContext(human,"&knownGuideRevision="+noProject.json?.run_guide?.revision);
  chk("소속을 만들지 않고도 현재 기본 담당을 적용하고 같은 판은 한 번만 보낸다",
    noProject.status===200 && noProject.json?.found===false && noProject.json.run_guide?.body.includes("맡은 역할") &&
    noProject.json.run_guide?.body.includes("liv") && !unchangedRole.json?.run_guide,
    [noProject.status,noProject.json?.found,!!noProject.json?.run_guide]);
  const change = { revision:final.revision, common:"테스트용 개인 문구 812" };
  const key = "guide-save-11";
  const viaMcp=await mcp(boss,"tools/call",{name:"run_settings_set",arguments:change,_meta:{"lively/idempotencyKey":key}});
  const repeat = (who,ws,body) => fetch(at+route, { method:"POST",
    headers:{ authorization:"Bearer "+who, "content-type":"application/json", "idempotency-key":key, "x-t":ws === W2 ? "2" : "1" },
    body:JSON.stringify(body) });
  const replay = await repeat(boss,W1,change);
  const deniedAgain = await repeat(human,W1,change);
  const second = await repeat(await auth("boss", W2),W2,{ ...change,revision:ws2.json.revision });
  const history = await sql(W1,"SELECT request_key,payload_hash,state FROM org_operation_request");
  chk("한 업무에 MCP 요청 번호와 API 요청 번호를 함께 쓰고, 다른 웍스·사람은 같은 번호를 쓸 수 있다",
    !!viaMcp.result && !viaMcp.result.isError && replay.status===409 && (await replay.json()).code==="request_finished" &&
    second.status===200 && deniedAgain.status===403, [viaMcp.status,replay.status,second.status,deniedAgain.status]);
  chk("요청 번호와 안내 본문을 재전송 기록에 남기지 않는다",history.length===1 && history[0].state==="finished" &&
    !JSON.stringify(history).includes(change.common) && !JSON.stringify(history).includes(key),history.length);
});
