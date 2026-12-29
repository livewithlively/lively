// 시험 전용 빈 폴더에 공개 이미지와 qemu를 준비한 뒤 실행한다. 기존 환경을 쓰지 않는다.
import { spawn, execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import { join, resolve } from "node:path";
import { readFileSync, mkdirSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { ensureDisk } from "./main/guest-files.mjs";
import { sha256 } from "./guest-qemu.mjs";
const [rootArg, runnerArg, sandboxArg] = process.argv.slice(2);
const root = resolve(rootArg), runner = resolve(runnerArg), sandbox = resolve(sandboxArg);
mkdirSync(join(root, "sample"));
const data = "sample/probe.qcow2";
await ensureDisk(join(root, data), "win32", 8);
const vm = spawn(runner, [], { cwd: root, stdio: ["pipe","pipe","inherit"] });
const send = msg => vm.stdin.write(JSON.stringify(msg)+"\n");
const pending = new Map();
let id=0, ready, fail;
const up = new Promise((yes,no)=>{ready=yes;fail=no});
const exited = new Promise(r=>vm.once("exit",r));
vm.on("error",fail);
vm.stdin.on("error",fail);
vm.on("exit",code=>{fail(Error("실행기 종료 "+code)); for(const waiter of pending.values())waiter.no(Error("실행기 종료"));});
createInterface({ input: vm.stdout }).on("line",line=>{
  const msg=JSON.parse(line);
  if(msg.event==="ready") ready();
  if(msg.event==="failed" || msg.host?.event==="failed") fail(Error(line.slice(0,380)));
  const waiter=pending.get(msg.id);
  if(waiter){pending.delete(msg.id); if (msg.data?.code===0) waiter.yes(msg.data.stdout.trim()); else waiter.no(Error(JSON.stringify(msg).slice(0,500)));}
});
const run=script=>new Promise((yes,no)=>{
  pending.set(++id,{yes,no});
  setTimeout(()=>no(Error("응답 시간 초과")),60000).unref();
  send({id,op:"exec",args:{argv:["/bin/sh","-ec",script]}});
});
const deadline=ms=>new Promise((_,no)=>setTimeout(()=>no(Error("시간 초과")),ms).unref());
try {
  send({root,qemu:"qemu",sandbox,kernel:"vmlinuz",initrd:"initrd.img",system:"system.squashfs",session:"session.squashfs",data,cpus:2,memoryMb:3072,debug:true,console:"sample/console.txt"});
  await Promise.race([up,deadline(210000)]);
  assert.equal(sha256(readFileSync(join(root,"qemu/LivelySandbox.exe"))),sha256(readFileSync(sandbox)));
  const proc = code=>execFileSync("powershell.exe",["-NoProfile","-NonInteractive","-Command",code],{encoding:'utf8',timeout:30000}).trim();
  const pid=Number(proc('(Get-CimInstance Win32_Process -Filter "ParentProcessId='+vm.pid+' AND Name=\'LivelySandbox.exe\'").ProcessId'));
  assert(pid>0);
  console.log(await run('uname -r; grep -E "virtio_balloon" /proc/modules || :; grep -h . /sys/bus/virtio/drivers/virtio_balloon/virtio*/features || :; grep -E "CONFIG_(PAGE_REPORTING|INIT_ON_FREE|VIRTIO_BALLOON)" /boot/config-* || :'));
  const read = async label => {
    const text=await run("awk '/^MemAvailable/{print int($2/1024)}' /proc/meminfo; cat /run/sample 2>/dev/null || :");
    const rss=Math.round(Number(proc('(Get-Process -Id '+pid+').WorkingSet64'))/1048576);
    console.log(label,"rss MiB",rss,"guest free MiB",text.replaceAll("\n"," "));
    return rss;
  };
  const work=`const fs=require("fs"), crypto=require("crypto"), sentinel=crypto.randomBytes(1<<20), sum=()=>crypto.createHash("sha256").update(sentinel).digest("hex"), first=sum();
    let data; setInterval(()=>{
      if(first!==sum()) process.exit(2);
      for (const action of ["take","drop"]) if(fs.existsSync("/run/"+action)){
        fs.unlinkSync("/run/"+action);
        if(action==="take") {data=Buffer.allocUnsafe(1024*1048576);crypto.randomFillSync(data);}
        else {if(!data||data.length!==1024*1048576) process.exit(3);data=null;global.gc();}
        fs.writeFileSync("/run/sample",action+" "+process.pid);
      }
    },200)`;
  await run("systemd-run --quiet --unit=memory-probe node --expose-gc -e '"+work+"'");
  const action=name=>run("touch /run/"+name+"; for x in $(seq 1 200); do if grep -qs ^"+name+" /run/sample; then cat /run/sample; exit; fi; sleep 0.2; done; exit 1");
  await sleep(4000);
  let low=await read("start"), same;
  const cycles=[];
  for (let i=0;i<2;i++) {
    const p=(await action("take")).split(" ")[1];
    same ??= p; assert.equal(p,same);
    const high=await read("allocated");
    assert.equal((await action("drop")).split(" ")[1],same);
    await sleep(12000);
    const end=await read("freed");
    cycles.push({grow:high-low,shrink:high-end});
    low=end;
  }
  console.log(cycles);
  assert(cycles.every(({grow,shrink})=>grow>480 && shrink>480),"가상 머신의 실제 점유량이 두 번 모두 변해야 한다");
  const {createServer} = await import("node:net");
  const server = createServer(socket=>{ socket.on("error",()=>{}); socket.pipe(socket); });
  await new Promise((resolve,reject)=>server.on("error",reject).listen(0,"127.0.0.1",resolve));
  const probe = `
    const net=require("node:net"), dns=require("node:dns").promises, assert=require("node:assert/strict");
    const open=()=>new Promise((resolve,reject)=>{
      const s=net.connect({port:${server.address().port},host:"192.0.2.2"},()=>resolve(s));
      s.on("error",reject);
      s.setTimeout(45000,()=>s.destroy(Error("timeout")));
    });
    const exchange=(socket,sequence)=>new Promise((resolve,reject)=>{
      socket.once("error",reject);
      socket.once("data",data=>{assert.equal(data.toString(),sequence);resolve()});
      socket.write(sequence);
    });
    const timer=setTimeout(()=>process.exit(3),55000);
    (async()=>{
      const sockets=[];
      dns.setServers(["192.0.2.3"]);
      for(const size of [1,60,64,66,120,500]){
        while(sockets.length<size) sockets.push(await open());
        await exchange(sockets[0],"first"+size);
        await exchange(sockets[size-1],"last"+size);
        const extra=await open();
        await exchange(extra,"more"+size);extra.destroy();
        assert((await dns.resolve4("github.com")).length>0);
        console.log("network-ok",size);
      }
      for(const s of sockets) s.destroy();
      clearTimeout(timer);
    })().catch(e=>{console.error(e.message);process.exit(2)});
  `;
  try {
    console.log(await run("node -e '"+probe+"'"));
  } finally { server.close(); }
} finally {
  if(vm.exitCode==null)send({host:"stop"});
  await Promise.race([exited,deadline(40000)]).catch(()=>vm.kill());
}
