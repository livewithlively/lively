import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
const NOTES = "세션에서 상단 알림과 하단 입력창을 접고 대화를 더 넓게 볼 수 있습니다. 기본 글자 크기를 12에서 14로 키웠습니다. 직접 지정한 글자 크기는 그대로 유지됩니다. 알림과 입력창이 휴대폰의 상태 표시줄이나 하단 버튼에 가려지는 문제를 고치고, 세션 파일을 휴대폰에 저장할 수 있도록 개선했습니다.";
import { sign } from "node:crypto";
import { readServiceAccount, signedAssertion } from "./play-upload.mjs";
const { OP, SIDE } = process.env;
const APP = "6757179315";
const PACKAGE = "io.lvly.app";
const VERSION = "2.0.1";
const CODE = "142";
function log(...args) { console.log("STORE", ...args.map(x => JSON.stringify(x))); }
function check(condition, name) { if (!condition) {log("STOP", name); throw Error();} }
async function request(label, url, token, method = "GET", body, type="application/json") {
  const res = await fetch(url, {
    method, redirect: "error", signal: AbortSignal.timeout(90000),
    headers: {...(token && {authorization: "Bearer " + token}), ...(body && {"content-type":type})},
    body: body && type==="application/json" ? JSON.stringify(body) : body,
  });
  const j = await res.json().catch(()=>({}));
  if (!res.ok) {
    const errors = j.errors?.map(({code,source,status}) => ({code,status,pointer:source?.pointer,parameter:source?.parameter}));
    const reason = j.error?.errors?.map(e => e.reason);
    const cues = JSON.stringify(j).match(/agreement|contract|membership|expired|permission|not authorized|advertising id|AD_ID|changesNotSentForReview|review in progress|already in use|account disabled|pending publication|managed publishing|already been used|not found|not valid|not allowed|not permitted|missing|compliance|encryption|localization|unauthorized|forbidden|invalid_grant|invalid_client|not enabled|quota|release notes|privacy|copyright|screenshots?|app review|demouser|supportURL/gi);
    log(label,"HTTP",res.status,errors,reason,[...new Set(cues)]);
    throw Error();
  }
  return j;
}
async function apple(){
  const enc = x=>Buffer.from(JSON.stringify(x)).toString("base64url");
  const now = Math.floor(Date.now()/1000);
  const input = enc({alg:"ES256",kid:process.env.APPLE_API_KEY_ID,typ:"JWT"})+"."+enc({iss:process.env.APPLE_API_ISSUER,iat:now-30,exp:now+600,aud:"appstoreconnect-v1"});
  const jwt = input+"."+sign("sha256",Buffer.from(input),{key:process.env.APPLE_API_KEY,dsaEncoding:"ieee-p1363"}).toString("base64url");
  const api = (label,path,method,body)=>request(label,"https://api.appstoreconnect.apple.com/v1/"+path,jwt,method,body);
  const app = "apps/"+APP;
  check((await api("app",app)).data.attributes.bundleId===PACKAGE,"bundle");
  const versions = (await api("versions",app+"/appStoreVersions?filter[platform]=IOS&limit=10")).data;
  log("versions",versions.map(({id,attributes:a})=>[id,a.versionString,a.appVersionState,a.appStoreState,a.releaseType]));
  const builds = await api("builds","builds?filter[app]="+APP+"&sort=-uploadedDate&limit=10&include=preReleaseVersion");
  const ver = b=>builds.included?.find(p=>p.id===b.relationships.preReleaseVersion.data?.id)?.attributes.version;
  log("builds",builds.data.map(b=>[ver(b),b.attributes.version,b.attributes.processingState,b.attributes.expired,b.attributes.usesNonExemptEncryption,b.attributes.buildAudienceType]));
  let current = builds.data.find(b=>ver(b)===VERSION && b.attributes.version===CODE);
  const rel = (type,id)=>({data:{type,id}});
  const uploads = (await api("ios uploads",app+"/buildUploads?filter[cfBundleShortVersionString]=2.0.1&filter[cfBundleVersion]=142&filter[platform]=IOS")).data;
  log("ios 142 uploads",uploads.map(u=>[u.attributes.state.state,u.attributes.state.errors?.map(e=>e.code)]));
  if (OP==="ios-upload") {
    check(!current && builds.data.every(b=>Number(b.attributes.version)<142),"duplicate or newer build");
    check(uploads.length===1 && uploads[0].attributes.state.state==="AWAITING_UPLOAD","expected pending 142");
    const ipa=readFileSync(process.env.RUNNER_TEMP+"/release142/ios-export/App.ipa");
    const hash=createHash("sha256").update(ipa).digest("hex");
    check(hash==="6752cda4c909a1a90c004d563013a08a1fa781b25029c65aba2eafc6ae9be302","IPA hash");
    const u=uploads[0];
    const files=(await api("pending files","buildUploads/"+u.id+"/buildUploadFiles")).data;
    check(files.length===1 && files[0].attributes.fileSize===ipa.length && files[0].attributes.uti==="com.apple.ipa","previously uploaded IPA");
    const file=files[0];
    log("existing upload",file.attributes.assetDeliveryState?.state);
    const md5=createHash("md5").update(ipa).digest("hex");
    const accepted=await api("confirm build file","buildUploadFiles/"+file.id,"PATCH",{data:{type:"buildUploadFiles",id:file.id,attributes:{uploaded:true,sourceFileChecksums:{file:{algorithm:"MD5",hash:md5}}}}});
    log("Apple accepted IPA",accepted.data.attributes.assetDeliveryState?.state);
    for(let i=0;i<10;i++){
      await new Promise(r=>setTimeout(r,8000));
      const attr=(await api("delivery","buildUploads/"+u.id)).data.attributes;
      log("Apple processing",attr.state.state,attr.state.errors?.map(e=>e.code));
      check(attr.state.state!=="FAILED","processing failure");
      if(attr.state.state==="COMPLETE") break;
    }
    return;
  }
  const subs = (await api("submissions",app+"/reviewSubmissions?limit=20")).data;
  log("reviews",subs.map(s=>[s.id,s.attributes.platform,s.attributes.state]));
  const prior=versions.find(v=>v.id==="3bc7cff3-379b-49e4-b31b-63c83ae99b93");
  let next=versions.find(v=>v.attributes.versionString===VERSION);
  if(OP==="ios-prepare"){
    for(let attempt=0;attempt<36 && (!current || current.attributes.processingState==="PROCESSING");attempt++){
      const updated=(await api("refresh uploads",app+"/buildUploads?filter[cfBundleShortVersionString]=2.0.1&filter[cfBundleVersion]=142&filter[platform]=IOS")).data[0];
      log("Apple processing",updated?.attributes.state.state,updated?.attributes.state.errors?.map(e=>e.code));
      check(updated && updated.attributes.state.state!=="FAILED","Apple processing");
      const checked=await api("refresh builds","builds?filter[app]="+APP+"&filter[version]=142&include=preReleaseVersion");
      current=checked.data.find(b=>b.attributes.version===CODE && checked.included?.find(p=>p.id===b.relationships.preReleaseVersion.data?.id)?.attributes.version===VERSION);
      if(!current || current.attributes.processingState==="PROCESSING") await new Promise(r=>setTimeout(r,15000));
    }
    check(current && current.attributes.processingState==="VALID" && !current.attributes.expired && current.attributes.usesNonExemptEncryption===false && current.attributes.buildAudienceType==="APP_STORE_ELIGIBLE","pending or invalid build");
    check(prior && versions[0]===prior && !next && subs.every(s=>s.attributes.state==="COMPLETE"),"other review or draft");
    const attributes={platform:"IOS",versionString:VERSION,releaseType:"AFTER_APPROVAL",copyright:prior.attributes.copyright};
    next=(await api("create version","appStoreVersions","POST",{data:{type:"appStoreVersions",attributes,relationships:{app:rel("apps",APP),build:rel("builds",current.id)}}})).data;
    log("prepared version",next.id,next.attributes.versionString,next.attributes.releaseType,next.attributes.appVersionState);
    const loc=await api("new locale","appStoreVersions/"+next.id+"/appStoreVersionLocalizations");
    check(loc.data.length===1 && loc.data[0].attributes.locale==="ko","Korean locale");
    const id=loc.data[0].id;
    await api("whats new","appStoreVersionLocalizations/"+id,"PATCH",{data:{type:"appStoreVersionLocalizations",id,attributes:{whatsNew:NOTES}}});
    log("Korean release notes updated");
  }
  if(OP==="ios-submit"){
    check(next && next.id==="9dac9354-17c2-4484-bc5f-73976f3d8247" && next.attributes.releaseType==="AFTER_APPROVAL" && ["PREPARE_FOR_SUBMISSION","READY_FOR_REVIEW"].includes(next.attributes.appVersionState),"unexpected version");
    check(current?.attributes.processingState==="VALID" && current.attributes.usesNonExemptEncryption===false && current.attributes.buildAudienceType==="APP_STORE_ELIGIBLE","142 validity");
    const base="appStoreVersions/"+next.id+"/";
    const link=(await api("verify build",base+"build")).data;
    check(link?.id===current.id && link.attributes.version===CODE,"linked build");
    const locales=(await api("verify notes",base+"appStoreVersionLocalizations")).data;
    check(locales.length===1 && locales[0].attributes.locale==="ko" && locales[0].attributes.whatsNew===NOTES,"release notes");
    const reviewBefore=(await api("before","appStoreVersions/"+prior.id+"/appStoreReviewDetail?include=appStoreReviewAttachments"));
    const previous=reviewBefore.data.attributes;
    check(reviewBefore.included.length===1 && reviewBefore.included[0].attributes.fileSize===1492762,"prior video");
    let details=(await api("review draft",base+"appStoreReviewDetail?include=appStoreReviewAttachments"));
    check(details?.data && details.data.id!==reviewBefore.data.id,"separate draft");
    const fields={};
    for(const k of ["demoAccountName","demoAccountPassword","contactFirstName","contactLastName","contactEmail","contactPhone","notes"]){
      if(!details.data.attributes[k] && previous[k]) fields[k]=previous[k];
    }
    if(!details.data.attributes.demoAccountRequired && previous.demoAccountRequired) fields.demoAccountRequired=true;
    if(Object.keys(fields).length){
      await api("preserve review fields","appStoreReviewDetails/"+details.data.id,"PATCH",{data:{type:"appStoreReviewDetails",id:details.data.id,attributes:fields}});
      log("review metadata preserved");
    }
    if(!details.included?.length){
      const url=new URL(process.env.REVIEW_CLIP);
      check(url.protocol==="https:" && url.hostname.endsWith(".lvly.io"),"review file origin");
      const response=await fetch(url,{signal:AbortSignal.timeout(45000)});
      check(response.ok,"prior review video");
      const data=Buffer.from(await response.arrayBuffer());
      check(data.length===1492762 && createHash("sha256").update(data).digest("hex")==="f1624d4d4b5db92375a277af6a2fe8d86f82b8c353c8ca6c16e9f5dc7edbedbf","prior clip checksum");
      const file=(await api("reserve review file","appStoreReviewAttachments","POST",{data:{type:"appStoreReviewAttachments",attributes:{fileName:reviewBefore.included[0].attributes.fileName,fileSize:data.length},relationships:{appStoreReviewDetail:rel("appStoreReviewDetails",details.data.id)}}})).data;
      let size=0;
      for(const part of file.attributes.uploadOperations){
        const dest=new URL(part.url);
        check(dest.protocol==="https:" && /\.(apple\.com|icloud\.com|amazonaws\.com)$/.test(dest.hostname) && part.method==="PUT","Apple destination");
        const headers=Object.fromEntries(part.requestHeaders.map(h=>[h.name,h.value]));
        const reply=await fetch(dest,{method:part.method,headers,body:data.subarray(part.offset,part.offset+part.length),redirect:"error",signal:AbortSignal.timeout(60000)});
        check(reply.ok,"review video transport");
        size+=part.length;
      }
      check(size===data.length,"complete video");
      const path="appStoreReviewAttachments/"+file.id;
      const checksum=createHash("md5").update(data).digest("hex");
      let done=await api("confirm review video",path,"PATCH",{data:{type:"appStoreReviewAttachments",id:file.id,attributes:{uploaded:true,sourceFileChecksum:checksum}}});
      for(let i=0;i<12 && done.data.attributes.assetDeliveryState.state!=="COMPLETE";i++){
        await new Promise(r=>setTimeout(r,4000));
        done=await api("review clip status",path);
      }
      log("review video",done.data.attributes.assetDeliveryState.state);
    }
    const review=await api("verify review",base+"appStoreReviewDetail?include=appStoreReviewAttachments");
    const detail=review.data.attributes;
    check(detail.demoAccountRequired && detail.demoAccountName && detail.demoAccountPassword && detail.notes && detail.contactEmail,"review metadata");
    check(review.included?.some(a=>a.attributes.assetDeliveryState.state==="COMPLETE" && a.attributes.fileSize===1492762),"review video");
    const inFlight=subs.filter(s=>s.attributes.platform==="IOS" && s.attributes.state!=="COMPLETE");
    check(inFlight.length===0,"other open submission");
    const sub=(await api("create submission","reviewSubmissions","POST",{data:{type:"reviewSubmissions",attributes:{platform:"IOS"},relationships:{app:rel("apps",APP)}}})).data;
    log("new submission",sub.id,sub.attributes.state);
    const item=(await api("add version","reviewSubmissionItems","POST",{data:{type:"reviewSubmissionItems",relationships:{reviewSubmission:rel("reviewSubmissions",sub.id),appStoreVersion:rel("appStoreVersions",next.id)}}})).data;
    const items=(await api("inspect submission items","reviewSubmissions/"+sub.id+"/items?include=appStoreVersion")).data;
    check(items.length===1 && items[0].id===item.id && items[0].relationships.appStoreVersion.data.id===next.id,"submission contains only iOS 2.0.1");
    const submitted=await api("submit iOS for review","reviewSubmissions/"+sub.id,"PATCH",{data:{type:"reviewSubmissions",id:sub.id,attributes:{submitted:true}}});
    log("Apple submitted",submitted.data.attributes.state,submitted.data.attributes.submittedDate);
    const finalState=(await api("read submission","reviewSubmissions/"+sub.id)).data;
    const versionState=(await api("read version","appStoreVersions/"+next.id)).data;
    log("Apple status",versionState.attributes.versionString,link.attributes.version,versionState.attributes.releaseType,versionState.attributes.appVersionState,finalState.attributes.state,finalState.attributes.submittedDate);
    check(["WAITING_FOR_REVIEW","IN_REVIEW","COMPLETE","COMPLETING"].includes(finalState.attributes.state),"review state");
  }
  for(const v of [prior,next].filter(Boolean)){
    const base="appStoreVersions/"+v.id+"/";
    const loc = await api("locales",base+"appStoreVersionLocalizations");
    log(v.attributes.versionString,"locale",loc.data.map(l=>[l.attributes.locale,!!l.attributes.whatsNew,!!l.attributes.description,!!l.attributes.supportUrl,l.attributes.whatsNew===NOTES]));
    const detail = await api("review details",base+"appStoreReviewDetail?include=appStoreReviewAttachments");
    const d=detail.data?.attributes;
    log(v.attributes.versionString,"review metadata",d && {demo:d.demoAccountRequired,login:!!d.demoAccountName,pass:!!d.demoAccountPassword,notes:!!d.notes,contact:!!d.contactEmail,files:detail.included?.length,video:detail.included?.map(f=>[f.attributes.fileName.endsWith('.mp4'),f.attributes.fileSize,f.attributes.assetDeliveryState?.state])});
    const attached = await api("linked build",base+"build");
    log(v.attributes.versionString,"linked",attached.data?.attributes?.version);
  }
}
async function play(){
  const raw = process.env.PLAY_SERVICE_ACCOUNT_JSON?.trim();
  check(raw,"play service credentials");
  const sa = readServiceAccount(raw.startsWith("{")?raw:Buffer.from(raw,"base64").toString());
  check(sa.token_uri==="https://oauth2.googleapis.com/token","oauth endpoint");
  const tok=await request("play oauth",sa.token_uri,null,"POST",new URLSearchParams({grant_type:"urn:ietf:params:oauth:grant-type:jwt-bearer",assertion:signedAssertion(sa)}),"application/x-www-form-urlencoded");
  const api=(label,path,method,body,upload=false)=>request(label,"https://androidpublisher.googleapis.com/"+(upload?"upload/":"")+"androidpublisher/v3/applications/"+PACKAGE+"/edits"+path,tok.access_token,method,body,upload?"application/octet-stream":"application/json");
  const id = (await api("play edit","","POST",{})).id;
  const edit="/"+id;
  const tracks = (await api("tracks",edit+"/tracks")).tracks;
  log("tracks",tracks.map(t=>[t.track,t.releases?.map(r=>[r.status,r.versionCodes,r.userFraction,r.releaseNotes?.map(n=>n.language),Object.keys(r)])]));
  const bundles=(await api("bundles",edit+"/bundles")).bundles??[];
  log("bundles",bundles.map(b=>b.versionCode).sort((a,b)=>b-a).slice(0,10));
  if (OP!=="play-release") return;
  const prod=tracks.find(t=>t.track==="production");
  const old=prod?.releases?.[0];
  check(prod?.releases?.length===1 && old.status==="completed" && old.versionCodes.join()==="107" && Object.keys(old).every(k=>["name","versionCodes","releaseNotes","status"].includes(k)),"unexpected production state");
  check(bundles.every(b=>b.versionCode<142),"unexpected bundle");
  const binary=readFileSync(process.env.RUNNER_TEMP+"/release142/app-release.aab");
  const hash="f1e0e54f2db5486744d16d626e62349b1745f78c5f818c8cd88b0165d9ab0b3c";
  check(createHash("sha256").update(binary).digest("hex")===hash,"binary hash");
  const b=await api("upload",edit+"/bundles?uploadType=media","POST",binary,true);
  check(String(b.versionCode)===CODE && b.sha256.toLowerCase()===hash,"Google bundle");
  log("Play binary verified",b.versionCode);
  const release = {name:VERSION+" ("+CODE+")",versionCodes:[CODE],status:"completed",releaseNotes:[{language:"ko-KR",text:NOTES}]};
  const target=await api("change production",edit+"/tracks/production","PUT",{track:"production",releases:[release]});
  function verify(t) {
    check(t.track==="production" && t.releases?.length===1 && t.releases[0].versionCodes.join()===CODE && t.releases[0].status==="completed","production check");
  }
  verify(target);
  await api("validate",edit+":validate","POST");
  log("Play production validated");
  await api("commit",edit+":commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW","POST");
  log("Play production commit accepted",CODE);
  const fresh=(await api("fresh edit","","POST",{})).id;
  verify(await api("read production","/"+fresh+"/tracks/production"));
  log("Play production confirmed",CODE);
}
try { if (SIDE==="ios") await apple(); else if (SIDE==="android") await play(); else throw Error(); }
catch(e) { log("stopped",SIDE,e.name,e.cause?.code,e.stack?.match(/store-142.mjs:\d+/g));process.exitCode=1; }
