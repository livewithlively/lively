// #6704 — 임대 감시의 배포 본문. 노드가 받는 묶음은 한 파일이라 감시를 문자열로 담아 보내고, 노드가 파일로 풀어 따로 띄운다(src/node/lease-guard.ts).
//  감시가 뜨지 못하면 그 컴퓨터는 이동한 세션을 맡지 못한다. 그래서 바깥 의존을 하나도 싣지 않는다 — 끌어오면 빌드를 멈춘다.
import { join } from "node:path";
import { build } from "esbuild";

export async function leaseGuardSource(root) {
  const r = await build({
    entryPoints: [join(root, "dist", "node", "lease-guard-main.js")],
    bundle: true, platform: "node", format: "esm", target: "node20", write: false, metafile: true, logLevel: "warning", minifyWhitespace: true,
    define: { __LEASE_GUARD__: "undefined" },
  });
  const pulled = Object.keys(r.metafile.inputs).filter((f) => f.includes("node_modules"));
  if (pulled.length) throw new Error(`임대 감시에 바깥 의존이 들어왔다: ${pulled.slice(0, 3).join(", ")}`);
  return r.outputFiles[0].text;
}
