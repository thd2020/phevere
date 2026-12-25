const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const esbuild = require('esbuild');
const tar = require('tar-stream');
const { Writable } = require('node:stream');

/** The interface-text runtime speech.ts imports, bundled with the English catalogue it falls back to. */
function i18nRuntime() {
  const code = esbuild.buildSync({
    entryPoints: [path.join(__dirname, '../packages/core/src/i18n/runtime.ts')],
    bundle: true, platform: 'node', format: 'cjs', write: false,
  }).outputFiles[0].text;
  const module = { exports: {} };
  new Function('module', 'exports', 'require', code)(module, module.exports, require);
  return module.exports;
}

(async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'phevere-installer-audio-'));
  const file = path.join(directory, 'install-options.json');
  const selected = [];
  let install = async (voice) => { selected.push(voice); };
  const source = fs.readFileSync(path.join(__dirname, '../src/services/installer-provisioning.ts'), 'utf8');
  const compiled = esbuild.transformSync(source, { loader: 'ts', format: 'cjs' }).code;
  const module = { exports: {} };
  const logger = { info() {}, warn() {} };
  vm.runInNewContext(compiled, { module, exports: module.exports, Error, require: (name) => {
    if (name === 'electron') return { app: { getPath: () => directory } };
    if (name === '../logger') return { log: logger };
    if (name === './speech') return { installAndSelectVoice: (voice) => install(voice) };
    return require(name);
  } });
  const run = module.exports.provisionInstallerAudio;
  const write = (options) => fs.writeFileSync(file, JSON.stringify(options));
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  try {
    await run();
    write({ audioModel: 'none', startWithWindows: true });
    await run();
    assert.equal(selected.length, 0, 'No selection must preserve the current voice');
    write({ audioModel: 'constructor' });
    await run();
    assert.equal(selected.length, 0, 'Unknown selections must not execute');
    write({ audioModel: 'kokoro-compact', startWithWindows: true });
    await run();
    assert.deepEqual(selected, ['compact']);
    assert.equal(read().startWithWindows, true);
    assert.equal(read().audioProvisioning.status, 'complete');
    await run();
    assert.equal(selected.length, 1, 'Completed choices must not repeat');
    write({ audioModel: 'kokoro-full' });
    install = async () => { throw new Error('Network unavailable'); };
    await run();
    assert.equal(read().audioProvisioning.status, 'failed');
    assert.equal(read().audioProvisioning.error, 'Network unavailable');
    install = async (voice) => { selected.push(voice); };
    await run();
    assert.deepEqual(selected, ['compact', 'full']);
    assert.equal(read().audioProvisioning.status, 'complete');
    write({ audioModel: 'kokoro-compact' });
    install = async () => { write({ audioModel: 'none', startWithWindows: false }); };
    await run();
    assert.equal(read().audioModel, 'none', 'A newer installer choice must survive an earlier download');
    assert.equal(read().audioProvisioning, undefined);
    fs.writeFileSync(file, '\uFEFF' + JSON.stringify({ audioModel: 'kokoro-full' }));
    install = async (voice) => { selected.push(voice); };
    await run();
    assert.equal(read().audioProvisioning.status, 'complete');
    fs.writeFileSync(file, '{');
    await run();
    const speechSource = fs.readFileSync(path.join(__dirname, '../src/services/speech.ts'), 'utf8');
    const speechModule = { exports: {} };
    let requests = 0;
    let fetchModel = async () => { requests++; throw new Error('Network unavailable'); };
    let diskFailure = false;
    const testFs = { ...fs, existsSync: (name) => String(name).includes('sherpa-onnx') || fs.existsSync(name),
      createWriteStream: (name) => diskFailure
        ? new Writable({ write(_chunk, _encoding, done) { done(new Error('Disk full')); } })
        : fs.createWriteStream(name) };
    vm.runInNewContext(esbuild.transformSync(speechSource, { loader: 'ts', format: 'cjs' }).code,
      { module: speechModule, exports: speechModule.exports, process, __dirname: path.join(__dirname, '../src/services'),
        Error, AbortController, setTimeout, clearTimeout, require: (name) => {
          if (name === 'electron') return { app: { getPath: () => directory }, net: { fetch: (...args) => fetchModel(...args) } };
          if (name === '../logger') return { log: logger };
          if (name === '@phevere/core') return { ipaToEspeakPhonemes: () => '' };
          if (name === '@phevere/core/i18n/runtime') return i18nRuntime();
          if (name === 'fs') return testFs;
          return require(name);
        } });
    const speech = speechModule.exports;
    const first = speech.installAndSelectVoice('compact');
    const second = speech.installAndSelectVoice('compact');
    const failures = await Promise.allSettled([first, second]);
    assert.equal(requests, 1, 'Settings and installer must share one download');
    assert.ok(failures.every((result) => result.status === 'rejected'));
    assert.equal(speech.listVoices().find((row) => row.id === 'compact').error, 'Network unavailable');
    diskFailure = true;
    fetchModel = async () => {
      requests++;
      return { ok: true, headers: { get: () => '8' }, body: new ReadableStream({ start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3, 4]));
        controller.enqueue(new Uint8Array([5, 6, 7, 8]));
        controller.close();
      } }) };
    };
    await assert.rejects(speech.installAndSelectVoice('compact'), /Disk full/);
    assert.equal(requests, 2, 'A failed download must allow a retry');
    assert.equal(speech.getAudioPrefs().voice, 'mechanical', 'Failures must preserve an available voice');

    // On-demand sherpa-onnx runtime download in a packaged layout (no bundled native addon).
    const packDir = path.join(directory, 'packaged-app');
    const packRes = path.join(packDir, 'resources');
    const packUser = path.join(directory, 'packaged-userData');
    const jsTemplate = path.join(packRes, 'speech', 'sherpa-onnx-node');
    fs.mkdirSync(jsTemplate, { recursive: true });
    // Use a test-pinned version so the synthetic tarball exercises mirror fallback & extraction
    // without depending on the real 1.13.8 binary bytes; SHA-512 rejection is tested separately below.
    fs.writeFileSync(path.join(jsTemplate, 'package.json'), JSON.stringify({ name: 'sherpa-onnx-node', version: '1.13.99' }));
    fs.writeFileSync(path.join(jsTemplate, 'sherpa-onnx.js'), 'module.exports = { OfflineTts: function() {} };');
    const makeTgz = (entries) => new Promise((resolve, reject) => {
      const pack = tar.pack();
      const chunks = [];
      const gz = zlib.createGzip();
      gz.on('data', (c) => chunks.push(c));
      gz.on('end', () => resolve(Buffer.concat(chunks)));
      gz.on('error', reject);
      pack.pipe(gz);
      for (const [name, body] of entries) pack.entry({ name }, body);
      pack.finalize();
    });
    const toResponse = (buf) => ({
      ok: true,
      status: 200,
      headers: { get: (k) => (String(k).toLowerCase() === 'content-length' ? String(buf.length) : null) },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(buf));
          controller.close();
        },
      }),
    });
    const platName = process.platform === 'win32' ? 'win' : process.platform;
    const nativePkg = `sherpa-onnx-${platName}-${process.arch}`;
    const validTgz = await makeTgz([
      ['package/package.json', JSON.stringify({ name: nativePkg, version: '1.13.99' })],
      ['package/sherpa-onnx.node', 'fake-native-binary'],
      ['package/onnxruntime.dll', 'fake-ort'],
    ]);
    const fetchLog = [];
    const loadPackagedSpeech = (procOverrides, fetcher) => {
      const mod = { exports: {} };
      const fakeProc = Object.create(process);
      for (const [k, v] of Object.entries({ resourcesPath: packRes, ...procOverrides })) {
        Object.defineProperty(fakeProc, k, { value: v, configurable: true, enumerable: true, writable: true });
      }
      vm.runInNewContext(esbuild.transformSync(speechSource, { loader: 'ts', format: 'cjs' }).code, {
        module: mod, exports: mod.exports, process: fakeProc, Buffer,
        __dirname: path.join(packDir, '.webpack', 'main'),
        Error, AbortController, setTimeout, clearTimeout, ReadableStream, Uint8Array,
        require: (name) => {
          if (name === 'electron') return { app: { getPath: () => packUser }, net: { fetch: fetcher } };
          if (name === '../logger') return { log: logger };
          if (name === '@phevere/core') return { ipaToEspeakPhonemes: () => '', ipaToKokoroPhonemes: () => '', splitSpeechText: () => [] };
          if (name === '@phevere/core/i18n/runtime') return i18nRuntime();
          return require(name);
        },
      });
      return mod.exports;
    };

    // Unsupported platform/arch (Windows on ARM) hides neural voices and rejects install.
    const winArmSpeech = loadPackagedSpeech({ platform: 'win32', arch: 'arm64' }, async () => { throw new Error('should not fetch'); });
    assert.equal(winArmSpeech.neuralSupported(), false, 'Windows ARM64 has no sherpa-onnx runtime');
    assert.deepEqual(Array.from(winArmSpeech.listVoices().map((v) => v.id)), ['mechanical']);
    await assert.rejects(winArmSpeech.installAndSelectVoice('compact'), /unavailable/);

    if (['win32/x64', 'win32/ia32', 'darwin/arm64', 'darwin/x64', 'linux/x64', 'linux/arm64'].includes(`${process.platform}/${process.arch}`)) {
      // Packaged app without bundled native: neural voices are offered, runtime not yet on disk.
      const pkgSpeech = loadPackagedSpeech({}, async (url) => {
        fetchLog.push(url);
        if (url.includes('npmmirror.com')) return { ok: false, status: 503, headers: { get: () => null }, body: null };
        if (url.includes('npmjs.org')) return toResponse(validTgz);
        return { ok: false, status: 404, headers: { get: () => null }, body: null };
      });
      assert.equal(pkgSpeech.neuralSupported(), true, 'Packaged supported OS offers downloadable neural voices');
      assert.equal(pkgSpeech.hasSherpaRuntime(), false, 'Runtime is not bundled in installer');
      assert.deepEqual(Array.from(pkgSpeech.listVoices().map((v) => v.id)), ['mechanical', 'compact', 'full']);

      // npmmirror failure falls back to npmjs, extracts native + pairs sherpa-onnx-node JS in userData.
      const installedJs = await pkgSpeech.ensureSherpaRuntime();
      assert.equal(fetchLog.length, 2, 'Falls back from npmmirror to npmjs');
      assert.ok(fetchLog[0].includes('registry.npmmirror.com/') && fetchLog[1].includes('registry.npmjs.org/'));
      assert.equal(pkgSpeech.hasSherpaRuntime(), true, 'Runtime is detected after on-demand install');
      assert.ok(fs.existsSync(path.join(installedJs, 'sherpa-onnx.js')));
      assert.ok(fs.existsSync(path.join(installedJs, '..', nativePkg, 'sherpa-onnx.node')));

      // Second call reuses the installed runtime without hitting the network.
      await pkgSpeech.ensureSherpaRuntime();
      assert.equal(fetchLog.length, 2, 'Cached on-demand runtime is reused');

      // SHA-512 integrity check rejects tampered tarballs for the pinned 1.13.8 version.
      fs.rmSync(path.join(packUser, 'speech', 'runtime'), { recursive: true, force: true });
      fs.writeFileSync(path.join(jsTemplate, 'package.json'), JSON.stringify({ name: 'sherpa-onnx-node', version: '1.13.8' }));
      const tampered = await makeTgz([['package/sherpa-onnx.node', 'tampered']]);
      const pinnedSpeech = loadPackagedSpeech({}, async () => toResponse(tampered));
      await assert.rejects(pinnedSpeech.ensureSherpaRuntime(), /corrupt|verif|match|checksum|download/i);
      assert.equal(pinnedSpeech.hasSherpaRuntime(), false, 'Tampered runtime tarball must not install');
      assert.equal(createHash('sha512').update(tampered).digest('base64').length > 0, true);
    }

    console.log('Installer audio passed opt-in, completion, retry, malformed input, BOM, replacement queue, and on-demand sherpa-onnx checks.');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
