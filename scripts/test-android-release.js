/* Run: node scripts/test-android-release.js. No keystores or credentials are created. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const yaml = require('js-yaml');
const { validateSigningInputs } = require('./prepare-android-signing');

const fixture = {
  ANDROID_KEYSTORE_BASE64: Buffer.from('synthetic bytes, not a key').toString('base64'),
  ANDROID_KEYSTORE_PASSWORD: 'synthetic-only', ANDROID_KEY_ALIAS: 'synthetic',
  ANDROID_KEY_PASSWORD: 'synthetic-only', ANDROID_SIGNING_CERT_SHA256: 'a'.repeat(64),
};
assert.equal(validateSigningInputs(fixture).toString(), 'synthetic bytes, not a key');
let rejected = 0;
for (const name of Object.keys(fixture)) {
  for (const value of [undefined, '']) {
    assert.throws(() => validateSigningInputs({ ...fixture, [name]: value }), /Missing signing input/);
    rejected++;
  }
}
for (const value of ['bad!', 'Zg', 'Zg==\n', '====', Buffer.alloc(37000).toString('base64')]) {
  assert.throws(() => validateSigningInputs({ ...fixture, ANDROID_KEYSTORE_BASE64: value }), /Invalid keystore/);
  rejected++;
}
for (const value of ['a'.repeat(63), 'z'.repeat(64), 'aa:bb']) {
  assert.throws(() => validateSigningInputs({ ...fixture, ANDROID_SIGNING_CERT_SHA256: value }), /64 hexadecimal/);
  rejected++;
}

const root = path.join(__dirname, '..');
const workflow = yaml.load(fs.readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8'));
const jobs = Object.entries(workflow.jobs);
const expected = {
  all: jobs.map(([name]) => name),
  desktop: ['release', 'release-win-arm64', 'release-mac', 'release-linux'],
  phone: ['release-android', 'release-ios'],
  android: ['release-android'],
  'windows-x64': ['release'],
  'windows-arm64': ['release-win-arm64'],
  linux: ['release-linux'],
  macos: ['release-mac'],
  invalid: [],
};
let selections = 0;
for (const ref_type of ['branch', 'tag']) for (const [targets, names] of Object.entries(expected)) {
  const github = { ref_type, event_name: 'workflow_dispatch', event: { inputs: { targets } } };
  const selected = jobs.filter(([, job]) => vm.runInNewContext(job.if, { github })).map(([name]) => name);
  assert.deepEqual(selected, names, `dispatch ${targets} from ${ref_type}`);
  selections++;
}
const tagged = { ref_type: 'tag', event_name: 'push', event: { inputs: {} } };
assert.ok(jobs.every(([, job]) => vm.runInNewContext(job.if, { github: tagged })));
const android = workflow.jobs['release-android'];
const names = android.steps.map((step) => step.name);
const before = (a, b) => assert.ok(names.indexOf(a) >= 0 && names.indexOf(a) < names.indexOf(b), `${a} must precede ${b}`);
before('Prepare release signing', 'Build Android APK');
before('Verify signing identity and preserve previous APK', 'Remove existing asset with the same name');
before('Retain Android rollback copy', 'Remove existing asset with the same name');
before('Upgrade the previous release in place on an emulator', 'Remove existing asset with the same name');
// The phone's updater falls back to Phevere-<version>-android.apk.sha256 when the API is rate-limited.
before('Write the APK checksum', 'Upload GitHub Release');
before('Remove existing APK checksum', 'Upload GitHub Release');
assert.match(android.steps.find((step) => step.name === 'Write the APK checksum').run, /sha256sum .*\.sha256"/);
assert.match(android.steps.find((step) => step.name === 'Upload GitHub Release').with.files, /steps\.sum\.outputs\.file/);
const build = android.steps.find((step) => step.name === 'Build Android APK');
assert.match(build.run, /assembleRelease -PincludeX86=true/);
assert.match(build.run, /phevere-upgrade-test\.apk/);
assert.match(build.run, /assembleRelease --no-daemon/);
assert.doesNotMatch(build.run, /assembleDebug/);
assert.match(build.run, /outputs\/apk\/release\/app-release.apk/);
const upgrade = android.steps.find((step) => step.name === 'Upgrade the previous release in place on an emulator');
assert.match(upgrade.with.script, /phevere-upgrade-test\.apk/);
const cleanup = android.steps.find((step) => step.name === 'Remove temporary signing material');
assert.equal(cleanup.if, "always() && steps.signing.outcome == 'success'");
assert.deepEqual(workflow.permissions, { contents: 'read' });
assert.deepEqual(android.permissions, { contents: 'write', 'id-token': 'write', attestations: 'write' });
const verify = android.steps.find((step) => step.name === 'Verify signing identity and preserve previous APK');
assert.match(verify.run, /verify --verbose --print-certs --min-sdk-version 23 "\$APK"/);
assert.match(verify.run, /Verified using v1 scheme \(JAR signing\): true/);
assert.match(verify.run, /Verified using v2 scheme \(APK Signature Scheme v2\): true/);
assert.match(verify.run, /Verified using v3 scheme \(APK Signature Scheme v3\): true/);
const gradle = fs.readFileSync(path.join(root, 'apps/mobile/android/app/build.gradle'), 'utf8');
assert.match(gradle, /signingConfig signingConfigs.release/);
assert.match(gradle, /enableV1Signing\s*=\s*true/);
assert.match(gradle, /enableV2Signing\s*=\s*true/);
assert.match(gradle, /enableV3Signing\s*=\s*true/);
assert.match(gradle, /minifyEnabled true/);
assert.match(gradle, /shrinkResources true/);
assert.match(gradle, /useLegacyPackaging = true/);
assert.match(gradle, /libsherpa-onnx-c-api\.so/);
assert.match(gradle, /libsherpa-onnx-cxx-api\.so/);
assert.match(gradle, /includeX86/);
assert.match(gradle, /exclude '\*\*\/\*\.map'/);
assert.match(gradle, /name == 'preReleaseBuild' \|\| name == 'validateSigningRelease'/);
assert.match(gradle, /dependsOn validateReleaseCredentials/);

// CI hygiene: keep lockfile on registry.npmjs.org and keep US runners off China mirrors and starved macos-latest pools.
const lockfile = fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8');
assert.doesNotMatch(lockfile, /"resolved":\s*"https?:\/\/[^"]*(?:npmmirror|mirrors\.cloud\.tencent|taobao)/i, 'package-lock.json must not pin China npm mirror tarballs');
for (const wfName of ['ci.yml', 'release.yml']) {
  const wfText = fs.readFileSync(path.join(root, '.github/workflows', wfName), 'utf8');
  assert.doesNotMatch(wfText, /npmmirror\.com|mirrors\.cloud\.tencent/i, `${wfName} must not force China mirrors on GitHub runners`);
  assert.doesNotMatch(wfText, /^\s*(?:runs-on|os):\s*macos-latest\b/m, `${wfName} must not target starved macos-latest ARM64 runners`);
}
const ciWorkflow = yaml.load(fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8'));
const ciMacJobs = Object.entries(ciWorkflow.jobs).filter(([, j]) => /^macos/i.test(String(j['runs-on'] || '')));
assert.equal(ciMacJobs.length, 1, 'ci.yml must use a single macOS runner job to avoid runner-acquisition contention');
assert.ok(!ciMacJobs[0][1].strategy?.matrix, 'ci.yml macOS job must not fan out into parallel macOS runners');
assert.ok(!workflow.jobs['release-mac'].strategy?.matrix, 'release.yml release-mac must build x64 and arm64 on one macOS runner');

console.log(`Android release configuration passed: ${rejected} invalid signing-input cases, ${selections} dispatch selections, tag selection, CI hygiene and static release guards. Gradle/native signing not executed.`);
