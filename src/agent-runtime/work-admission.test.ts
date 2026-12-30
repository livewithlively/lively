import test from "node:test";
import assert from "node:assert/strict";
import { PLAIN_SETUP } from "./contract.js";
import { routineSettings } from "../v6/record/work-limits.js";
import type { TriggerSpec } from "./work-trigger.js";

const duty = { key:"daily",enabled:true,title:"정리",cron:"0 9 * * *",task_md:"작업 내용",task_id:12 };

test("예약·사건의 접수 기준을 업무에 따라 계산하고 입력 연결과 중복·선행 조건을 보존한다", () => {
  const trigger = {kind:"event", app:"calendar", name:"changed", duty:"daily", enabled:true, match:{},
    delay_seconds:0, retries:2, daily_limit:20, depends_on:"parse",mapping:{memo:"body"}, dedupe_fields:["thread"],
    dedupe_seconds:110,priority:-2,max_depth:3} as TriggerSpec;
  const e = routineSettings(PLAIN_SETUP,duty,trigger).effective;
  assert.equal(e.values.task,"작업 내용");
  assert.equal(e.values.project,"task:12");
  assert.equal(e.values.trigger,"event");
  assert.equal(e.values.schedule,undefined);
  assert.deepEqual(e.values.dependsOn,{duty:"parse"});
  assert.deepEqual(e.values.mapping,{memo:"body"});
  assert.equal(e.values.dedupeSeconds,110);
  assert.equal(e.values.maxDepth,3);
  assert.equal(e.values.priority,"-2");
  assert.equal(e.values.target,"daily");
  assert.equal(e.sources.task,"duty");
  assert.equal(e.sources.dedupeBy,"trigger");
  const scheduled = routineSettings(PLAIN_SETUP,duty).effective;
  assert.equal(scheduled.values.schedule,duty.cron);
  assert.equal(scheduled.values.trigger,"schedule");
  assert.equal(scheduled.values.dependsOn,undefined);
});

import { composePrompt } from "./plan.js";
import { agentItself } from "./work.js";

test("관리자가 직접 깨운 실행에는 정기 일정 도착 문구를 쓰지 않는다",()=>{
  const input={
    requester:{trigger:"schedule" as const, actor:agentItself("liv"),createdBy:null,asker:"boss",appId:null},
    audience:{scope:"group" as const,placeKey:"lively:work:liv",memberId:null,hasExternal:false},
    mode:"autonomous" as const,text:"",attachments:[],past:[],inputs:[],nowText:"시험",
    work:{title:"정리",text:"문서 정리",placed:false},
  };
  assert.doesNotMatch(composePrompt({...input,eventId:"wake:now"}),/정해 둔 때/);
  assert.match(composePrompt({...input,eventId:"schedule:daily"}),/정해 둔 때/);
});
