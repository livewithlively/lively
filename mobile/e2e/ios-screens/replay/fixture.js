// 화면 촬영용 가상 세션. 서버의 tmux 를 쓰지 않으므로 브라우저 요청 단계에서 채운다.
const now=()=>Math.floor(Date.now()/1000);
const row=(id,label,projectId,projectName,min,extra)=>({id,label,labelSource:'rule',title:label,harness:'claude',model:'opus',owner:'doyun',ownerName:'한도윤',owned:true,canAttach:true,projectId,projectName,project:projectId?{id:projectId,name:projectName}:null,created:now()-min*60-3600,lastActive:now()-min*60,lastBusy:now()-min*60,windows:1,attached:0,observed:true,dir:'/work',rootKey:'shared',subpath:'',flags:{},invites:[],node:null,...extra});
exports.sessions=(o={})=>[
 row('review-1','겨울 메뉴 안내문 초안 쓰기',501,'겨울 메뉴 출시 준비',1,{busy:true,phase:'busy',state:'busy',agentState:'busy',lastPrompt:'매장에 붙일 겨울 메뉴 안내문을 한 장으로 써 줘',lastPromptAt:new Date(Date.now()-12*6e4).toISOString()}),
 row('review-2','성수점 비품 목록 정리',502,'성수점 오픈 체크리스트',9,{waiting:true,phase:'waiting',state:'waiting',agentState:'waiting',lastPrompt:'오픈 전에 살 비품을 정리해 줘',lastPromptAt:new Date(Date.now()-40*6e4).toISOString()}),
 row('review-3','쿠폰 문구 다듬기',503,'단골 고객 쿠폰 개편',55,{phase:'idle',state:'idle',lastPrompt:'앱 쿠폰 문구를 짧게 고쳐 줘',lastPromptAt:new Date(Date.now()-90*6e4).toISOString()}),
 row('review-4','환불 문의 답변 모으기',null,null,180,{phase:'idle',state:'idle',lastPrompt:'지난주 환불 문의를 묶어서 답변을 써 줘',lastPromptAt:new Date(Date.now()-200*6e4).toISOString()}),
 row('review-5','연말 근무표 만들기',505,'연말 매장 근무표',420,{phase:'idle',state:'idle',lastPrompt:'희망 휴무를 반영해서 교대표를 만들어 줘',lastPromptAt:new Date(Date.now()-430*6e4).toISOString()}),
 row('review-6','원두 견적 비교표',504,'원두 거래처 비교',1500,{phase:'idle',state:'idle',lastPrompt:'세 거래처 견적을 표로 비교해 줘',lastPromptAt:new Date(Date.now()-1510*6e4).toISOString()}),
];
const G='\x1b[38;2;22;199;154m',D='\x1b[2m',R='\x1b[0m',B='\x1b[1m';
const wrap=(s,w)=>{const out=[];let l='',n=0;for(const ch of s){const cw=/[ᄀ-￦]/.test(ch)?2:1;if(n+cw>w||ch==='\n'){out.push(l);l='';n=0;if(ch==='\n')continue}l+=ch;n+=cw}out.push(l);return out};
exports.screen=(id,cols,rows)=>{const w=Math.max(24,cols-3);const L=[];const p=(t,pre='  ',c='')=>{for(const[i,x]of wrap(t,w-2).entries())L.push((i?'  ':pre)+c+x+R)};
 const waiting=id==='review-2';
 p('매장에 붙일 겨울 메뉴 안내문을 한 장으로 써 줘. 새 직원도 바로 이해할 수 있게.',B+'> '+R);L.push('');
 p('겨울 메뉴 원가표와 시음회 의견을 먼저 읽겠습니다.',G+'● '+R);L.push('');
 p('자료 2건을 읽었습니다',G+'● '+R);p('겨울 메뉴 원가표.xlsx',D+'  └ '+R,D);p('시음회에서 나온 의견',D+'  └ '+R,D);L.push('');
 p('안내문 초안을 썼습니다. 메뉴는 네 가지입니다.',G+'● '+R);L.push('');
 for(const x of ['1. 생강 라떼: 단맛을 줄인 기본 레시피','2. 밤 크림 커피: 크림은 주문 뒤에 올리기','3. 유자 홍차: 뜨거운 물 200ml','4. 고구마 케이크: 데우지 않고 내기'])p(x,'  ');
 L.push('');p('가격표는 카운터 옆에 붙이고, 재료가 떨어지면 메뉴판의 스티커로 표시합니다.','  ');L.push('');
 if(waiting){p('안내문의 말투를 어떻게 할까요?',G+'● '+R);L.push('');p('1. 존댓말로 짧게',G+'❯ '+R);p('2. 메뉴 이름만 크게','  ');p('3. 직접 적기','  ');}
 else{p('사진을 넣을 자리를 맞추는 중입니다 (24초)',G+'✻ '+R);}
 const head=[];const keep=L.splice(0);
 p('지난번에 정한 메뉴 이름을 다시 알려 줘',B+'> '+R);L.push('');p('겨울 메뉴 이름은 생강 라떼, 밤 크림 커피, 유자 홍차, 고구마 케이크입니다.',G+'● '+R);L.push('');
 p('시음회 의견도 한 줄씩 정리해 줘',B+'> '+R);L.push('');p('시음회 의견을 정리했습니다.',G+'● '+R);L.push('');for(const x of ['생강 라떼: 단맛이 강하다는 의견 5건','밤 크림 커피: 크림을 따로 달라는 의견 3건','유자 홍차: 향이 좋다는 의견 6건','고구마 케이크: 크기가 알맞다는 의견 4건'])p(x,'  - ');L.push('');
 head.push(...L);const all=[...head,...keep];const show=all.slice(-Math.max(6,rows-1));while(show.length<rows-1)show.unshift('');
 return '\x1b[H\x1b[2J\x1b[3J'+show.map((x,i)=>`\x1b[${i+1};1H`+x+'\x1b[K').join('')};
