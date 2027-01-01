// 독립 프로세스로 도는 앱 합성 시험의 첫 import. 개발자의 계정과 인스턴스 설정을 사용하지 않는다.
import net from "node:net";

for (const key of Object.keys(process.env)) {
  if (key.startsWith("AWS_")) delete process.env[key];
}
process.env.AWS_EC2_METADATA_DISABLED = "true";
process.env.AWS_CONFIG_FILE = "/dev/null";
process.env.AWS_SHARED_CREDENTIALS_FILE = "/dev/null";

const local = new Set(["localhost","127.0.0.1","::1","[::1]"]);
const db = process.env.ITEMS_DATABASE_URL ? new URL(process.env.ITEMS_DATABASE_URL) : null;
const denied = () => new Error("앱 합성 시험의 외부 연결을 차단했습니다.");
const request = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (!local.has(url.hostname)) throw denied();
  return request(input,options);
};

// fetch 이외 통신과 리디렉션도 같은 범위를 지킨다. 지정한 시험 DB와 로컬 서버, 유닉스 소켓만 연결한다.
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const [first, second] = Array.isArray(args[0]) ? args[0] : args;
  const opt = typeof first === "object" ? first : {port:first,host:typeof second === "string" ? second : null};
  const database = db && opt.host === db.hostname && Number(opt.port) === Number(db.port || 5432);
  if (opt.host && !local.has(opt.host) && !database) throw denied();
  return connect.apply(this,args);
};
