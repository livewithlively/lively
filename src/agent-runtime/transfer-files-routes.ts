// #6704. 작업 폴더를 보내고 받는 길. 한 번 쓰는 표로만 열리고, 표는 실행 하나와 자리 하나에 묶여 있다.
import express from "express";
import { pipeline } from "node:stream/promises";
import { HttpError } from "../http-error.js";
import { wrap } from "../http/rest-util.js";
import { beginFiles, BLOB_MAX, blobFor, filesMerged, filesPlaced, manifestFor, missingBlobs, openTicket, putBlob, saveManifest, TICKET_HEADER } from "./transfer-files.js";

export const TRANSFER_FILES_PATH="/api/ui/transfer/files";
export function registerTransferFiles(app:express.Express) {
  const at=TRANSFER_FILES_PATH, ticket=(req:express.Request,mode?:"push"|"pull")=>openTicket(req.get(TICKET_HEADER),mode);
  const json=express.json({limit:"64mb"});
  const parsed=(req:express.Request,res:express.Response)=>new Promise<void>((ok,no)=>json(req,res,e=>e?no(new HttpError(400,"목록을 읽을 수 없습니다")):ok()));
  app.post(at+"/missing",wrap(async (req,res)=>{
    await ticket(req,"push"); await parsed(req,res);
    res.json({missing:await missingBlobs((req.body as {sha256?:unknown}|undefined)?.sha256)});
  }));
  // 표를 먼저 본다. 표가 없는 요청의 본문은 읽지 않는다.
  const body=express.raw({type:()=>true,limit:BLOB_MAX});
  app.put(at+"/blob/:sha",wrap(async (req,res)=>{
    await ticket(req,"push");
    await new Promise<void>((ok,no)=>body(req,res,e=>e?no(new HttpError(413,"파일이 너무 큽니다")):ok()));
    await putBlob(String(req.params.sha),Buffer.isBuffer(req.body)?req.body:Buffer.alloc(0));
    res.status(204).end();
  }));
  app.put(at+"/begin",wrap(async (req,res)=>{
    await ticket(req,"push"); await parsed(req,res);
    await beginFiles(req.get(TICKET_HEADER),(req.body as {root?:unknown}|undefined)?.root);
    res.json({ok:true});
  }));
  app.put(at+"/manifest",wrap(async (req,res)=>{
    const t=await ticket(req,"push"); await parsed(req,res);
    res.json({ok:true,id:await saveManifest(t,req.body)});
  }));
  app.get(at+"/manifest",wrap(async (req,res)=>{
    const m=await manifestFor(await ticket(req,"pull"),req.query.root);
    if (!m) throw new HttpError(404,"옮길 작업 폴더가 없습니다");
    res.json(m);
  }));
  for (const [path,done] of [["/merged",filesMerged],["/placed",filesPlaced]] as const) app.put(at+path,wrap(async (req,res)=>{
    const t=await ticket(req,"pull"); await parsed(req,res);
    await done(t,(req.body ?? {}) as object);
    res.json({ok:true});
  }));
  app.get(at+"/blob/:sha",wrap(async (req,res)=>{
    const b=await blobFor(await ticket(req,"pull"),String(req.params.sha));
    if (!b) throw new HttpError(404,"이 판에 없는 파일입니다");
    res.setHeader("Content-Type","application/octet-stream");
    res.setHeader("Content-Length",String(b.size));
    await pipeline(b.stream,res);
  }));
}
