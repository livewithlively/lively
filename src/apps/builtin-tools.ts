// 기본 앱의 도구를 표면에 싣는다(#6759). 도구 후보를 정하기(setToolCandidates) 전에 부른다.
import { addAppCapabilities } from "../capabilities/index.js";
import { loadBuiltinServers, type LoadedServer } from "./builtin-servers.js";

export async function joinAppTools(): Promise<readonly LoadedServer[]> {
  const servers = await loadBuiltinServers();
  addAppCapabilities(servers.flatMap(({ server }) => server.tools ?? []));
  return servers;
}
