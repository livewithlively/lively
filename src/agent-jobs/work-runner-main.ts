// 위탁 본체의 들머리(#6830) — 부트가 `new Function("job", "require", code)(job, require)` 로 부른다. 받은 job 을 그대로 넘긴다.
import { runWork, type WorkJob } from "./work-runner.js";

declare const job: WorkJob;
void runWork(job);
