import { audit } from "./audit.js";
import type { PoolClient } from "pg";

type Change = {
  subject:"member"|"agent"; member:string; actor?:string; source?:string;
  action:"grant"|"revoke"|"inherit"|"limit"; version?:string; reason?:string; agent?:string;
};
export async function logAppPermission(db:PoolClient, appId:string, change:Change) {
  const {actor,source,...entry}=change;
  await audit("org_app_permission",appId,entry.action,null,entry,actor,source,db);
}
