import assert from "node:assert/strict";
import test from "node:test";
import { compareVersions, nextVersion, planRelease } from "../scripts/release-automation.mjs";

test("patch bumps leave preview, minor and major reset lower components, exact versions are validated", () => {
  assert.equal(nextVersion("0.32.0-alpha.13", "patch"), "0.32.0");
  assert.equal(nextVersion("0.32.0", "patch"), "0.32.1");
  assert.equal(nextVersion("0.32.4", "minor"), "0.33.0");
  assert.equal(nextVersion("0.32.4", "major"), "1.0.0");
  assert.equal(nextVersion("0.32.4", "v1.2.3-rc.1"), "1.2.3-rc.1");
  assert.throws(() => nextVersion("0.32.4", "1.2"), /SemVer/);
  assert.throws(() => nextVersion("0.32.4", "1.2.3+build"), /SemVer/);
});

test("versions order like SemVer, including prerelease identifiers", () => {
  assert.ok(compareVersions("0.32.0", "0.32.0-alpha.13") > 0);
  assert.ok(compareVersions("0.32.0-alpha.13", "0.32.0-alpha.2") > 0);
  assert.ok(compareVersions("0.32.0-beta.1", "0.32.0-alpha.9") > 0);
  assert.ok(compareVersions("0.33.0", "0.32.9") > 0);
  assert.equal(compareVersions("1.0.0", "v1.0.0"), 0);
});

test("a merge ships once: unchanged versions get a patch bump, changed ones are tagged as they are", () => {
  assert.deepEqual(planRelease({ version: "0.32.0", previousVersion: "0.32.0", tagged: true }), { action: "bump", version: "0.32.1" });
  assert.deepEqual(planRelease({ version: "0.33.0", previousVersion: "0.32.4", tagged: false }), { action: "tag", version: "0.33.0" });
  assert.deepEqual(planRelease({ version: "0.32.0-alpha.13", previousVersion: "0.32.0-alpha.13", tagged: true }), { action: "bump", version: "0.32.0" });
  assert.deepEqual(planRelease({ version: "0.33.0", previousVersion: "0.32.4", tagged: true }), { action: "none", version: "0.33.0" });
  assert.deepEqual(planRelease({ version: "0.32.0", previousVersion: "0.32.0", tagged: false }), { action: "tag", version: "0.32.0" });
});
