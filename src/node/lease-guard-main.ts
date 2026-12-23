import { guardMain } from "./lease-guard.js";
const [,,dir,version]=process.argv;
if (dir) void guardMain(dir,version??"").catch(()=>{ process.exitCode=1; });
