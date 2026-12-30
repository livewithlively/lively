import { strict as assert } from "node:assert";
import test from "node:test";
import { parseAppManifest } from "./manifest.js";
import { checkCoreVersion, meetsVersion } from "./package-version.js";

test("잘못된 앱 판과 최소 코어 판을 설치 전에 거절한다", () => {
  for (const version of ["01.0.0", "1.02.3", "1.2.3.4", "1.2.3-01", "1.2.3-rc..1", "1.2.3+build."]) {
    const base = { id: "pkg", title: "판", version: "1.2.3" };
    assert.throws(() => parseAppManifest({ ...base, version }));
    assert.throws(() => parseAppManifest({ ...base, min_core: version }));
  }
});

test("빌드 표식과 시험판, 자릿수가 큰 판을 구분한다", () => {
  const versions = ["1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta",
    "1.0.0-beta.2", "1.0.0-beta.11", "1.0.0-rc.1", "1.0.0", "1.0.10", "1.1.0",
    "9007199254740992.0.0", "9007199254740993.0.0"];
  for (const [i, current] of versions.entries()) for (const [j, minimum] of versions.entries()) {
    assert.equal(meetsVersion(current + "+build.01", minimum + "+other"), i >= j, current + " · " + minimum);
  }
});

test("코어 버전을 요구하면 설치된 배포본의 판을 확인한다", () => {
  assert.doesNotThrow(() => checkCoreVersion(null));
  assert.doesNotThrow(() => checkCoreVersion("v2.0.0", "2.0.0-rc.1"));
  assert.doesNotThrow(() => checkCoreVersion("2.0.0+dev", "2.0.0"));
  for (const version of [null, "edge", "1.99.1", "v2.0.0-rc.1"]) {
    assert.throws(() => checkCoreVersion(version, "2.0.0"), /코어/);
  }
});
