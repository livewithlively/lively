import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join,dirname } from "node:path";
import { tmpdir } from "node:os";
import { readFile,writeFile,realpath,mkdtemp,rm,readdir,symlink,mkdir,unlink } from "node:fs/promises";
import { guestPackage,installGuest,recoverGuest,verifyArtifact } from "./guest-install.mjs";
import { guestControl } from "./guest-control.mjs";
import { authorizeGuestDownload,materialize,signedBundle } from "./guest-download.mjs";

const macTest=(name,fn)=>test(name,{skip:process.platform==="win32"},fn);
const prefix="https://app.lvly.io/desktop/guest/darwin-arm64/";
const hash=data=>createHash("sha256").update(data).digest("hex");
const files=["linux.img","bin/limactl","share/lima/lima-guestagent.Linux-aarch64.gz","share/lima/templates/ubuntu-24.04.yaml"];
const entries=files.map(path=>({path,size:path.length,sha256:hash(path),url:prefix+path}));
const fake=async(url,options)=>{
  assert.equal(options.redirect,"error");
  assert.equal(options.credentials,"omit");
  assert.deepEqual(options.headers,{"Accept-Encoding":"identity"});
  assert.ok(url.startsWith(prefix));
  return new Response(url.slice(prefix.length));
};
const pkgFor=(resources,downloads=entries,signed=async()=>true)=>guestPackage({
  platform:"darwin",arch:"arm64",resources,signed,
  manifest:async()=>JSON.stringify({version:1,helperSha256:entries[1].sha256,imageSha256:entries[0].sha256,downloads}),
});
async function dir(t) {
  const path=await realpath(await mkdtemp(join(tmpdir(),"liv-guest-download-")));
  t.after(()=>rm(path,{recursive:true,force:true}));
  return path;
}
function prepare(root,pkg,request=fake,signal) {
  authorizeGuestDownload(pkg);
  return installGuest({root,pkg,request,signal});
}

test("앱 서명 확인 전에는 원격 설치를 제공하지 않는다",async t=>{
  const root=await dir(t);
  assert.equal(await signedBundle("win32",root),false);
  const pkg=await pkgFor(root,entries,async()=>false);
  assert.equal(pkg?.download,undefined);
});
test("경로·주소·길이·고정 해시·중복 및 누락된 Lima 부속 파일을 검사한다",async t=>{
  const root=await dir(t);
  for (const url of ["http://app.lvly.io/desktop/guest/darwin-arm64/linux.img",
      prefix.replace("app.","customer.app."),prefix.replace("app.","a:b@app."),prefix.replace("io/","io:8443/"),
      prefix+"x?token=foo",prefix+"x#x",prefix+"../x",prefix+"%2e/x",prefix+"a\\x"]) {
    await assert.rejects(pkgFor(root,[{...entries[0],url}]),/bad-download/);
  }
  for (const field of [{size:0},{size:9e9},{size:0.5},{path:"../bin"},{sha256:"f".repeat(64)}])
    await assert.rejects(pkgFor(root,[{...entries[0],...field}]),/bad-download/);
  await assert.rejects(pkgFor(root,[...entries,entries[0]]),/bad-download/);
  await assert.rejects(pkgFor(root,entries.slice(0,-1)),/incomplete-download/);
});
macTest("준비 창에 용량을 표시하며 취소한 동의로는 다운로드할 수 없다",async t=>{
  const root=await dir(t),pkg=await pkgFor(root);
  let prompt;
  const control=guestControl({account:()=>"acct",probe:async()=>"available",bundle:async()=>pkg,
    dialog:{showMessageBox:async options=>{prompt=options;return {response:2};}},runtime:{phase:()=>"off"}});
  await control.open();
  assert.match(prompt.detail,/1MB/);
  await assert.rejects(installGuest({pkg,root,request:fake}),/consent-required/);
  assert.deepEqual(await readdir(root),[]);
});
macTest("동의 후 앱 전용 디렉터리에만 설치하며 재사용·재기동 회수에는 요청하지 않는다",async t=>{
  const root=await dir(t),pkg=await pkgFor(root);
  const cache=join(root,"artifacts-"+pkg.download.id);
  let requests=0;
  const machine=await prepare(root,pkg,async(...args)=>{
    requests++;
    assert.ok(!(await readdir(root)).some(p=>p.startsWith("artifacts-")));
    return fake(...args);
  });
  assert.equal(requests,4);
  for (const file of files) assert.equal(await readFile(join(cache,file),"utf8"),file);
  await assert.rejects(installGuest({pkg,root,request:fake}),/consent-required/);
  await prepare(root,pkg,()=>assert.fail("cache"));
  await machine.claim();
  await machine.confirm();
  const record=await recoverGuest({root,bundle:async()=>pkg,mac:({binary})=>{
    assert.equal(binary,join(cache,files[1]));return {};
  }});
  assert.equal(record.machine.start,undefined);
  await rm(cache,{recursive:true});
  await assert.rejects(materialize({pkg,root,recover:true,verify:verifyArtifact,request:()=>assert.fail("recovery")}),/missing-cache/);
});
macTest("기존 번들의 도구는 재사용하고 이미지 하나만 설치한다",async t=>{
  const root=await dir(t),pkg=await pkgFor(root,[entries[0]]);
  const base=dirname(dirname(pkg.binary));
  for (const path of files.slice(1)) {
    await mkdir(dirname(join(base,path)),{recursive:true});
    await writeFile(join(base,path),path);
  }
  let requests=0;
  await prepare(root,pkg,(...args)=>{requests++;return fake(...args);});
  assert.equal(requests,1);
});
macTest("리다이렉트·비정상 길이·해시 변경·전송 실패·취소 때 부분 파일은 남기지 않는다",async t=>{
  const root=await dir(t),pkg=await pkgFor(root);
  const cancel=new AbortController();
  for (const request of [
    async()=>new Response("x",{status:302}),async()=>new Response("x",{status:206}),
    async()=>new Response(files[0],{headers:{"content-length":"8900"}}),
    async()=>new Response("short"),async()=>new Response("x".repeat(files[0].length)),
    async()=>new Response(files[0]+"x"),async()=>{throw Error("offline");},
    async(...args)=>{cancel.abort();return fake(...args);},
  ]) {
    await assert.rejects(prepare(root,pkg,request,cancel.signal));
    assert.deepEqual(await readdir(root),[]);
  }
});
macTest("두 설치가 겹치면 후속 요청을 차단한다",async t=>{
  const root=await dir(t),pkg=await pkgFor(root);
  let first=true;
  await prepare(root,pkg,async(...args)=>{
    if (first) {
      first=false;
      await assert.rejects(prepare(root,pkg),/download-busy/);
    }
    return fake(...args);
  });
});
macTest("캐시의 부속 파일이 바뀌거나 예상 밖 파일·링크가 있으면 덮어쓰지 않는다",async t=>{
  const root=await dir(t),pkg=await pkgFor(root);
  await prepare(root,pkg);
  const cache=join(root,"artifacts-"+pkg.download.id);
  const path=join(cache,files[2]);
  const extra=join(cache,"share/lima/extra");
  await writeFile(extra,"extra");
  await assert.rejects(prepare(root,pkg),/unsafe-cache/);
  await unlink(extra);
  await writeFile(path,"a".repeat(files[2].length));
  await assert.rejects(prepare(root,pkg),/wrong-artifact/);
  await unlink(path);
  await assert.rejects(prepare(root,pkg),/incomplete-cache/);
  await symlink(join(cache,files[1]),path);
  await assert.rejects(prepare(root,pkg),/unsafe-cache/);
});
macTest("승인 후 실행 직전 파일이 교체되면 도구를 호출하지 않는다",async t=>{
  const root=await dir(t),pkg=await pkgFor(root);
  const machine=await prepare(root,pkg);
  const path=join(root,"artifacts-"+pkg.download.id,files[1]);
  await unlink(path);
  await writeFile(path,files[1]);
  await assert.rejects(machine.status(),/changed-cache/);
});
macTest("번들에 설치 도구만 있고 부속 파일이 없으면 이미지 요청 전에 중단한다",async t=>{
  const root=await dir(t),pkg=await pkgFor(root,[entries[0]]);
  await mkdir(dirname(pkg.binary),{recursive:true});
  await writeFile(pkg.binary,files[1]);
  await assert.rejects(prepare(root,pkg,()=>assert.fail("incomplete bundle")),/ENOENT/);
});
macTest("네이티브 승인으로 같은 명세를 한 번만 설치한다",async t=>{
  const root=await dir(t),pkg=await pkgFor(root);
  let calls=0;
  const runtime={phase:()=>"off",prepare:async p=>{
    await installGuest({root,pkg:p,request:fake});
    calls++;
    return "ready";
  }};
  const control=guestControl({runtime,account:()=>"acct",probe:async()=>"available",bundle:async()=>pkg,
    dialog:{showMessageBox:async()=>({response:0})}});
  await control.open();
  assert.equal(calls,1);
  await assert.rejects(installGuest({root,pkg,request:fake}),/consent-required/);
});
test("앱 확인 도중 바뀐 명세는 사용하지 않는다",async t=>{
  const root=await dir(t);
  let version=0;
  await assert.rejects(guestPackage({platform:"darwin",arch:"arm64",resources:root,signed:async()=>true,
    manifest:async()=>JSON.stringify({version:1,revision:version++,downloads:entries,
      imageSha256:entries[0].sha256,helperSha256:entries[1].sha256})}),/changed-manifest/);
});
test("윈도우 원격 설치는 기본으로 막고 모의 서명 검증이 있을 때만 전용 파일을 고른다",async t=>{
  const root=await dir(t),paths=["linux.vhdx","bin/guestctl.exe"];
  const source="https://app.lvly.io/desktop/guest/win32-x64/";
  const downloads=paths.map(path=>({path,sha256:hash(path),url:source+path,size:path.length}));
  const spec={platform:"win32",arch:"x64",resources:root,manifest:async()=>JSON.stringify({
    version:1,downloads,imageSha256:downloads[0].sha256,helperSha256:downloads[1].sha256})};
  assert.equal(await guestPackage(spec),null);
  const pkg=await guestPackage({...spec,signed:async()=>true});
  authorizeGuestDownload(pkg);
  const result=await materialize({pkg,root,verify:verifyArtifact,request:async url=>{
    assert.ok(url.startsWith(source));
    return new Response(url.slice(source.length));
  }});
  assert.equal(await readFile(result.image,"utf8"),paths[0]);
  assert.equal(await readFile(result.binary,"utf8"),paths[1]);
});

macTest("명세 순서와 주소만 바뀌면 재사용하고 원본 이미지가 사라져도 회수한다",async t=>{
  const root=await dir(t), pkg=await pkgFor(root);
  const machine=await prepare(root,pkg);
  await machine.claim();
  await machine.confirm();
  const reordered=await pkgFor(root,entries.map(e=>({...e,url:prefix+"new/"+e.path})).reverse());
  assert.equal(reordered.download.id,pkg.download.id);
  authorizeGuestDownload(reordered);
  const active=await materialize({pkg:reordered,root,verify:verifyArtifact,request:()=>assert.fail("cache")});
  await unlink(active.image);
  await assert.rejects(active.checkCache(true),/incomplete-cache/);
  await active.checkCache(false);
  const changed=await pkgFor(root,[{...entries[0],size:42},...entries.slice(1)]);
  assert.notEqual(changed.download.id,pkg.download.id);
  const record=await recoverGuest({root,bundle:async()=>changed,mac:()=>({stop:async()=>"stopped"})});
  assert.equal(await record.machine.stop(),"stopped");
  await writeFile(active.binary,"modified");
  await assert.rejects(record.machine.stop(),/unsafe-cache|changed-cache/);
  await assert.rejects(materialize({pkg,root,verify:verifyArtifact,recover:true,recoveryId:"../other"}),/invalid-cache-id/);
});
