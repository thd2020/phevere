/**
 * Copy the speech runtime pieces into build/speech for packaging (extraResource):
 *   build/speech/speech-worker.js   scripts/speech-worker.js bundled with its unpack libraries
 *   build/speech/espeak-ng/         eSpeak NG 1.52 WebAssembly (GPL-3.0-or-later) + LICENSE
 *   build/speech/sherpa-onnx-node/  tiny (~57 KiB) sherpa-onnx JS binding (Apache-2.0)
 *
 * The heavy native sherpa-onnx-<os>-<cpu> runtime (22–38 MiB, including a second
 * onnxruntime library) is NOT bundled into installers: src/services/speech.ts
 * downloads and verifies the matching tarball on demand into userData/speech/runtime
 * when the user installs an optional Kokoro neural voice.
 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const out = path.join(root, 'build', 'speech');

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

function stage(platform = process.platform, arch = process.arch) {
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  const espeak = path.join(root, 'node_modules', 'espeak-ng');
  copyDir(path.join(espeak, 'dist'), path.join(out, 'espeak-ng'));
  fs.copyFileSync(path.join(espeak, 'LICENSE'), path.join(out, 'espeak-ng', 'LICENSE'));
  // espeak-ng.js is an ES module; without this Node would load it as CommonJS.
  fs.writeFileSync(path.join(out, 'espeak-ng', 'package.json'), '{ "type": "module" }\n');
  fs.writeFileSync(
    path.join(out, 'espeak-ng', 'SOURCE.txt'),
    'eSpeak NG is free software under the GNU GPL v3 or later.\n' +
      'Source for this WebAssembly build: https://github.com/ianmarmour/espeak-ng.js\n' +
      'Upstream: https://github.com/espeak-ng/espeak-ng\n',
  );

  // Worker plus its unpack libraries (unbzip2-stream, tar-stream) as one file; the
  // engines themselves stay separate and are found by path at runtime.
  require('esbuild').buildSync({
    entryPoints: [path.join(root, 'scripts', 'speech-worker.js')],
    bundle: true,
    platform: 'node',
    target: 'node18',
    outfile: path.join(out, 'speech-worker.js'),
    logLevel: 'error',
  });

  // Ship only the ~57 KiB JS wrapper so on-demand native downloads match its version
  // and can be paired cleanly in userData/speech/runtime without bundling 22-38 MiB binaries.
  const sherpaJs = path.join(root, 'node_modules', 'sherpa-onnx-node');
  if (fs.existsSync(path.join(sherpaJs, 'sherpa-onnx.js'))) {
    copyDir(sherpaJs, path.join(out, 'sherpa-onnx-node'));
  }

  const plat = platform === 'win32' ? 'win' : platform;
  const native = `sherpa-onnx-${plat}-${arch}`;
  console.log(`[stage-speech] eSpeak NG + sherpa-onnx-node JS (${native} downloads on demand)`);
}

module.exports = { stage };

if (require.main === module) stage(process.argv[2], process.argv[3]);
