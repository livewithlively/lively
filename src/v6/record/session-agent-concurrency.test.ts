import { test } from "node:test";
import assert from "node:assert/strict";
import { itemsPool } from "../../db/client.js";
import { currentTenant, withTenant } from "../../org/tenant-context.js";
import { forgetSessionAgentSection, sessionAgentSection } from "./session-agent.js";

test("같은 회원·대화 번호를 쓰는 두 웍스의 담당 조회와 갱신을 분리한다", async t => {
  const first={id:"11111111-1111-4111-8111-111111111111",slug:"a"};
  const second={id:"22222222-2222-4222-8222-222222222222",slug:"b"};
  const reads:string[]=[];
  t.mock.method(itemsPool,"query",async (query:string) => {
    if (query.includes("FROM org_session_agent ")) {
      const tenant=currentTenant()!;
      reads.push(tenant.slug);
      return {rows:[{agent_key:tenant.slug+"-"+reads.length}]};
    }
    if (query.includes("FROM org_session_assets ")) return {rows:[]};
    if (query.includes("FROM org_runtime_config ")) return {rows:[{agent_record:false}]};
    throw Error("담당 조회 밖의 표를 읽었습니다.");
  });
  const section=()=>sessionAgentSection("same-session","same-person");
  const a1=withTenant(first,section);
  const b1=withTenant(second,section);
  withTenant(first,()=>forgetSessionAgentSection("same-session","same-person"));
  const a2=withTenant(first,section);
  const b2=withTenant(second,section);
  const [a,b,changed,same]=await Promise.all([a1,b1,a2,b2]);
  assert.deepEqual(reads,["a","b","a"]);
  assert.match(a,/«a-1»/);
  assert.match(b,/«b-2»/);
  assert.match(changed,/«a-3»/);
  assert.equal(same,b);
  assert.match(await withTenant(second,section),/«b-4»/);
});
