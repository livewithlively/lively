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
  const current = builds.data.find(b=>ver(b)===VERSION && b.attributes.version===CODE);
  if (OP==="ios-upload") {
    check(!current && builds.data.every(b=>Number(b.attributes.version)<142),"duplicate or newer build");
    return;
  }
  const subs = (await api("submissions",app+"/reviewSubmissions?limit=20")).data;
  log("reviews",subs.map(s=>[s.id,s.attributes.platform,s.attributes.state]));
  for(const v of versions.slice(0,2)){
    const base="appStoreVersions/"+v.id+"/";
    const loc = await api("locales",base+"appStoreVersionLocalizations");
    log(v.attributes.versionString,"locale",loc.data.map(l=>[l.attributes.locale,!!l.attributes.whatsNew,!!l.attributes.description,!!l.attributes.supportUrl]));
    const detail = await api("review details",base+"appStoreReviewDetail?include=appStoreReviewAttachments");
    const d=detail.data?.attributes;
    log(v.attributes.versionString,"review metadata",d && {demo:d.demoAccountRequired,login:!!d.demoAccountName,pass:!!d.demoAccountPassword,notes:!!d.notes,contact:!!d.contactEmail,files:detail.included?.length});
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
}
try { if (SIDE==="ios") await apple(); else if (SIDE==="android") await play(); else throw Error(); }
catch(e) { log("stopped",SIDE,e.name,e.cause?.code,e.stack?.match(/store-142.mjs:\d+/g));process.exitCode=1; }
