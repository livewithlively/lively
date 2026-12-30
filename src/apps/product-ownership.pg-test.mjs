// 등록된 앱 서버에 실제 전달하는 모든 쓰기 경로를 대조한다. 같은 연결이라도 권한을 섞지 않는다.
import { D, policyWorld } from "../v6/record/test-world.mjs";
await policyWorld("os_owner", async ({W1, W2, inW, chk, sql}) => {
  const { livelyFor } = await import(`${D}/apps/builtin-servers.js`);
  const { itemsPool } = await import(`${D}/db/client.js`);
  const [projects, brain] = await Promise.all(["agile","distill"].map(livelyFor));
  await inW(W1,async()=>{
    const created=await projects.one(projects.db,"INSERT INTO project(name,created_by) VALUES($1,'boss') RETURNING id",["원본"]);
    const id=created.id;
    const update="UPDATE project SET name='거부할 변경' WHERE id=$1 RETURNING id";
    async function rejected(label,run) {
      let reason="";
      try { await run(); } catch(e) { reason=e.message; }
      chk(label, /company-brain에서 project 표를 변경할 수 없습니다/.test(reason), reason);
    }
    await rejected("기본 풀의 다른 앱 변경",()=>brain.db.query(update,[id]));
    await rejected("다른 앱에서 받은 연결 변경",()=>brain.q(projects.db,update,[id]));
    await rejected("같은 풀을 받은 변경",()=>brain.one(itemsPool,update,[id]));
    await rejected("공통 식의 변경",()=>brain.withTx(tx=>tx.query("WITH op AS ("+update+") SELECT * FROM op",[id])));
    await rejected("빌린 연결의 설정 객체 변경",async()=>{
      const conn=await brain.db.connect();
      try { await conn.query({text:update,values:[id]}); } finally {conn.release();}
    });
    let blocked = false;
    try {
      brain.record.addRecordTools({ specs: [], tables: ["plan_cycle"], register() {} });
    } catch (e) { blocked = /등록되지 않은 기록 표/.test(e.message); }
    chk("기록 도구로 타 앱의 표를 등록할 수 없다", blocked);
    const linked=await brain.one(brain.db,"SELECT name FROM project WHERE id=$1",[id]);
    chk("다른 앱의 자료는 참조할 수 있지만 잘못된 변경은 남지 않는다",linked.name==="원본",linked.name);
    await brain.withTx(async tx=>{
      await projects.q(tx,"UPDATE project SET name='합의한 변경' WHERE id=$1",[id]);
      await rejected("담당 저장소를 불러도 원래 연결에 권한이 남지 않는다",()=>tx.query(update,[id]));
    });
    chk("담당 저장소를 통해 요청한 변경은 반영한다",(await projects.one(projects.db,"SELECT name FROM project WHERE id=$1",[id])).name==="합의한 변경");
    const isolated=await inW(W2,()=>projects.q(projects.db,"SELECT id FROM project WHERE name='합의한 변경' AND tenant_id=current_setting('app.tenant_id')::uuid"));
    chk("같은 앱이라도 다른 웍스와 자료를 섞지 않는다",isolated.length===0);
  });
});
