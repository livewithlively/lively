// 맥 서명. 격리 실행기(#6707) 하나에만 가상화 권한을 준다. 앱 본체와 나머지 실행 파일은 electron-builder 의 기본 그대로다.
//  앱 전체에 그 권한을 주지 않는 까닭: 원격 화면을 그리는 프로세스가 가상 머신을 만들 수 있으면 안 된다.
const path = require("node:path");
const RUNNER = "Contents/Resources/guest/lively-guest-mac";

function withRunner(opts) {
  const usual = opts.optionsForFile;
  return { ...opts, optionsForFile: (file) => ({ ...usual(file), ...(file === path.join(opts.app, RUNNER) ? { entitlements: path.join(__dirname, "guest-mac", "entitlements.plist") } : {}) }) };
}
module.exports = async (opts) => {
  const { sign } = require("app-builder-lib/out/codeSign/macCodeSign");
  return sign(withRunner(opts));
};
module.exports.withRunner = withRunner;
