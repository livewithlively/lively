// #7029 c8이 사용하는 병합기로 V8의 서버 코드 측정값만 묶는다.
// node scripts/os-regression-baseline-v8.mjs <저장소> <원본> <새 폴더> </경로/c8/package.json>
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export function serverURL(script, root) {
  if (!script?.startsWith("file://")) return null;
  let file;
  try { file = fileURLToPath(script); } catch { return null; }
  const rel = relative(join(root, "dist"), file).split(sep);
  if (isAbsolute(rel.join(sep)) || rel[0] === ".." || rel.includes("node_modules")
    || !file.endsWith(".js") || file.endsWith(".test.js")) return null;
  return pathToFileURL(file).href;
}

// 매 묶음 안에서는 c8과 동일한 경로로 정규화한다. 실행되지 않은 파일은 마지막 c8 --all에서 추가한다.
export function reduceV8({ root, raw, output, c8, batchBytes = 48 * 1024 * 1024 }) {
  const { mergeProcessCovs } = createRequire(resolve(c8))("@bcoe/v8-coverage");
  const files = readdirSync(raw).filter(n => /^coverage-.*\.json$/.test(n)).sort();
  if (!files.length) throw Error("측정 원본이 없습니다.");
  mkdirSync(output, { mode: 0o700 });
  // 서로 다른 실행에서 같은 소스를 여러 번에 나눠 병합하면 c8이 세는 분기 수가 달라진다.
  // 파일별로 모든 실행을 한 번에 병합한다. 본문은 임시 폴더에 모아서 한 소스 분량만 메모리에 올린다.
  const groups = new Map();
  const pending = new Map();
  const stage = mkdtempSync(join(dirname(output), "v8-stage-"));
  let scripts = 0, bytes = 0;
  const flush = () => {
    for (const [file, content] of pending) appendFileSync(file, content.join(""), { mode: 0o600 });
    bytes = 0;
    pending.clear();
  };
  const group = url => {
    if (!groups.has(url)) groups.set(url, { path: join(stage, String(groups.size)) });
    return groups.get(url);
  };
  try {
    for (const name of files) {
      const rawReport = readFileSync(join(raw, name));
      bytes += rawReport.length;
      const report = JSON.parse(rawReport);
      for (const script of report.result) {
        const url = serverURL(script.url, root);
        if (!url) continue;
        const { path } = group(url);
        if (!pending.has(path)) pending.set(path, []);
        pending.get(path).push(JSON.stringify({ ...script, url }) + "\n");
        scripts++;
      }
      for (const [key, map] of Object.entries(report["source-map-cache"] ?? {})) {
        const url = serverURL(key, root);
        if (url) group(url).map = map;
      }
      if (bytes >= batchBytes) flush();
    }
    flush();
    let batches = 0;
    for (const [url, data] of groups) {
      const result = existsSync(data.path)
        ? mergeProcessCovs(readFileSync(data.path, "utf8").trimEnd().split("\n").map(line => ({ result: [JSON.parse(line)] })))
        : { result: [] };
      if (data.map !== undefined) result["source-map-cache"] = { [url]: data.map };
      writeFileSync(join(output, "coverage-" + String(++batches).padStart(6, "0") + ".json"),
        JSON.stringify(result), { mode: 0o600, flag: "wx" });
    }
    if (!scripts) throw Error("서버 실행 파일이 측정되지 않았습니다.");
    return { files: files.length, scripts, batches };
  } finally {
    rmSync(stage, { force: true, recursive: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , root, raw, output, c8] = process.argv;
  if (!root || !raw || !output || !c8) throw Error("저장소, 측정 원본, 새 폴더, c8/package.json 경로를 차례로 주세요.");
  console.log(JSON.stringify(reduceV8({ root: resolve(root), raw, output, c8 })));
}
