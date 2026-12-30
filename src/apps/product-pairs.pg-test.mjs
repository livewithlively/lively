import { D,policyWorld } from "../v6/record/test-world.mjs";

await policyWorld("os_pairs",async ({W1,chk,callIt,inW,mintToken,rest,scopes,sql})=>{
  const token=async userId=>(await inW(W1,()=>mintToken({userId,memberId:userId,scopes,followMemberScopes:true,
    expiresInSec:600,label:"기능 대응 시험"},"pgt"))).token;
  const p=await token("u1"),other=await token("u2");
  const q=(s,a)=>sql(W1,s,a);
  const info=await rest(p,"GET","/api/ui/v6/project-access");
  const mode=await callIt(p,"project_access_get",{});
  chk("01 새 프로젝트의 공개 방식을 두 입구에서 같은 값으로 읽는다",mode.ok && info.status===200 && mode.json.mode===info.json.mode,mode);
  await q("INSERT INTO knowledge(name,title) VALUES('topic','검토 문서')");
  const args={name:"topic",text:"검토 의견입니다.",request_id:"pair.1"};
  const [post,again]=await Promise.all([callIt(p,"knowledge_comment_post",args),callIt(p,"knowledge_comment_post",args)]);
  const comments=await q("SELECT author,id FROM knowledge_comment WHERE name='topic'");
  chk("02 같은 요청을 동시에 보내도 댓글 한 개만 실제 작성자로 남긴다",
    comments.length===1 && comments[0].author==="u1" && Number(post.ok)+Number(again.ok)===1,[post,again,comments]);
  if(!comments.length) return;
  const id=comments[0].id;
  const list=await callIt(p,"knowledge_comments",{name:"topic"});
  const web=await rest(p,"GET","/api/ui/knowledge/topic/comments");
  chk("03 같은 글의 댓글을 읽고 같은 작성자를 본다",list.ok && web.status===200 &&
    list.json.feed[0].id===id && list.json.feed[0].actor===web.json.feed[0].actor,list);
  const noKey=await callIt(p,"knowledge_comment_post",{text:"보내지 마세요",name:"topic"});
  chk("04 요청 번호가 없으면 에이전트의 비멱등 쓰기가 시작되지 않는다",!noKey.ok && (await q("SELECT 1 FROM knowledge_comment WHERE name='topic'")).length===1,noKey);
  const react={id,emoji:"👍",active:true};
  const first=await callIt(p,"knowledge_comment_reaction",react);
  const retry=await callIt(p,"knowledge_comment_reaction",react);
  chk("05 원하는 반응 상태를 두 번 보내도 토글되지 않는다",first.ok && retry.ok && retry.json.reactions[0]?.count===1,retry);
  const remove=await callIt(p,"knowledge_comment_reaction",{...react,active:false});
  chk("06 반응을 명시적으로 거둔다",remove.ok && remove.json.reactions.length===0,remove);
  await q("UPDATE knowledge SET visibility='members' WHERE name='topic'");
  const closed=await callIt(other,"knowledge_comments",{name:"topic"});
  const denied=await callIt(other,"knowledge_comment_reaction",react);
  const refused=await callIt(other,"knowledge_comment_post",{...args,request_id:"pair.2"});
  chk("07 읽기 권한이 없으면 댓글·반응·작성 모두 거절된다",!closed.ok && !denied.ok && !refused.ok,[closed,denied,refused]);
  const {upsertPendingPromotion}=await import(`${D}/org/store/promotion-store.js`);
  await inW(W1,()=>upsertPendingPromotion({member_id:"u1",link_scope:"test.example",kind:"knowledge",target_ref:"topic",title:"시험 원문",note:"내부 검토"}));
  const mine=await callIt(p,"workspace_promotions_list",{state:"pending"});
  const others=await callIt(other,"workspace_promotions_list",{});
  chk("08 다른 사람의 게시 승인 요청과 원문·메모를 싣지 않는다",mine.ok && others.ok &&
    mine.json.promotions.length===1 && others.json.promotions.length===0 &&
    !/시험 원문|내부 검토|topic/.test(JSON.stringify(mine.json)),[mine,others]);
  const links=await callIt(p,"workspace_links_list",{});
  chk("09 비공개 웍스의 내 연결 상태만 읽는다",links.ok && links.json.pending_promotions===1,links);
  const trash=await callIt(p,"source_trash_list",{});
  chk("10 파일 휴지통은 열람 가능 항목의 제목·상태를 보여 준다",trash.ok && Array.isArray(trash.json.entries),trash);
});
