const fs=require('node:fs'), os=require('node:os'), p=require('node:path'), {spawnSync}=require('node:child_process'), {randomUUID}=require('node:crypto');
const d=fs.mkdtempSync(p.join(os.tmpdir(),'codex-scroll-6317-'));
const id='lvly-scroll-6317-'+randomUUID().slice(0,8);
const sleep=(ms)=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);
const run=(bin,args,options={})=>spawnSync(bin,args,{encoding:'utf8',windowsHide:true,timeout:8000,...options});
const where=(n)=>(run('where.exe',[n]).stdout||'').split(/\r?\n/).filter(Boolean);
const ps=[process.env.PS6317,process.env.TMUX_BIN,...where('psmux.exe'),p.join(os.homedir(),'.lively','bin','psmux','psmux.exe')].find(x=>x&&/psmux\.exe$/i.test(x)&&fs.existsSync(x));
const shim=where('codex.cmd')[0];
const script=process.env.CODEX6317 || (shim&&p.join(p.dirname(shim),'node_modules','@openai','codex','bin','codex.js'));
const codex=script&&fs.existsSync(script)?[process.execPath,script]:where('codex.exe').slice(0,1);
const env={...process.env,CODEX_HOME:p.join(d,'codex')};
for(const k of Object.keys(env)){if(/^(TMUX|PSMUX)|API_KEY|TOKEN|CREDENTIAL/i.test(k))delete env[k];}
const out=(x)=>{console.log('WIN6317_RESULT '+JSON.stringify(x));};
const step=(x)=>{console.log('WIN6317_STEP '+JSON.stringify(x));};
const clean=(s)=>String(s||'').replace(/\x1b\[[0-9;?]*[A-Za-z]/g,'').trim();
function execPs(...args){
  const r=run(ps,args,{env,cwd:d});
  return {text:clean(r.stdout), error:clean(r.stderr).slice(0,160), code:r.status};
}
try {
  if(!ps||!codex.length) throw new Error('psmux or Codex binary not found');
  const pv=execPs('-V'), cv=run(codex[0],[...codex.slice(1),'--version'],{env,cwd:d});
  step({psmux:pv.text,codex:clean(cv.stdout),nodeShim:codex.length===2});
  const now=new Date().toISOString(), sid=randomUUID(), parts=now.slice(0,10).split('-');
  const records=[];
  const add=(type,payload)=>records.push(JSON.stringify({timestamp:now,type,payload}));
  add('session_meta',{id:sid,timestamp:now,cwd:d,originator:'codex-tui',cli_version:'0.172.0',source:'cli',model_provider:'probe'});
  for(let i=1;i<=18;i++){
    const turn_id=randomUUID(), message='probe-prompt-'+i, answer=Array.from({length:9},(_,k)=>'scroll-test-'+String(i).padStart(2,'0')+'-'+String(k).padStart(2,'0')).join('\n');
    add('event_msg',{type:'task_started',turn_id});
    add('event_msg',{type:'user_message',message,images:[],local_images:[],text_elements:[]});
    add('response_item',{type:'message',role:'user',content:[{type:'input_text',text:message}]});
    add('response_item',{type:'message',role:'assistant',content:[{type:'output_text',text:answer}]});
    add('event_msg',{type:'agent_message',message});
    add('event_msg',{type:'task_complete',turn_id,last_agent_message:answer});
  }
  const roll=p.join(env.CODEX_HOME,'sessions',...parts);
  fs.mkdirSync(roll,{recursive:true});
  fs.writeFileSync(p.join(roll,'rollout-'+now.slice(0,19).replaceAll(':','-')+'-'+sid+'.jsonl'),records.join('\n')+'\n');
  fs.writeFileSync(p.join(env.CODEX_HOME,'config.toml'),[
    'check_for_update_on_startup = false','model_provider = "probe"','[analytics]','enabled = false','[model_providers.probe]',
    'name = "Local fixture"','base_url = "http://127.0.0.1:9/v1"','wire_api = "responses"','[tui]',
    'collapse_turn_details = true','copy_on_select = "never"','[projects.'+JSON.stringify(d)+']','trust_level = "trusted"',''
  ].join('\n'));
  const newPane=execPs('new-session','-d','-s',id,'-x','100','-y','22','-c',d,'-e','CODEX_HOME='+env.CODEX_HOME,'--',...codex,'resume',sid);
  if(newPane.code!==0) throw new Error('new-session '+JSON.stringify(newPane));
  const modes=()=>execPs('display-message','-p','-t',id,'alt=#{alternate_on} cmd=#{pane_current_command} mouse=#{mouse} any=#{mouse_any_flag} sgr=#{mouse_sgr_flag}').text;
  const capture=()=>execPs('capture-pane','-p','-t',id);
  const observe=()=>{
    const r=capture(), rows=r.text.split('\n');
    const composer=rows.findLastIndex(x=>x.trim().startsWith('\u203a'));
    const marks=[...new Set(rows.slice(0,composer).join('\n').match(/probe-prompt-\d+/g)||[])].map(x=>Number(x.split('-').at(-1))).sort((a,b)=>a-b);
    return {first:marks[0],last:marks.at(-1),prompt:rows[composer]?.trim(),capture:r.code};
  };
  let before;
  const states=new Set();
  for(let k=0;k<12;k++){sleep(500);before=observe();states.add(modes());}
  if(!before.first){out({states:[...states],before,error:capture().text.slice(-340)}); process.exitCode=2;}
  else{
    const feed=(s)=>{const keys=[...Buffer.from(s)].map(b=>'0x'+b.toString(16).padStart(2,'0'));const r=execPs('send-keys','-t',id,...keys);sleep(450);return r.code;};
    const up=feed('\x1b[<64;20;5M'.repeat(6)), above=observe();
    const down=feed('\x1b[<65;20;5M'.repeat(6)), below=observe();
    const arrow=execPs('send-keys','-t',id,'Up');sleep(450);const keyed=observe();
    out({states:[...states],final:modes(),before,above,below,keyed,up,down,arrow:arrow.code});
    if(!(above.first<before.first&&below.first===before.first&&above.prompt===before.prompt&&below.prompt===before.prompt&&keyed.prompt!==before.prompt))process.exitCode=2;
  }
}catch(e){out({error:String(e.message)});process.exitCode=2;}
finally{
  if(ps)execPs('kill-session','-t',id);
  try{fs.rmSync(d,{recursive:true,force:true,maxRetries:2});}catch{}
}
