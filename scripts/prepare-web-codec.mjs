// Keep the single-thread encoder on the same origin and below static hosting's per-file limit.
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const core = fileURLToPath(import.meta.resolve('@ffmpeg/core'));
const worker = dirname(fileURLToPath(import.meta.resolve('@ffmpeg/ffmpeg/worker')));
const output = fileURLToPath(new URL('../public/gcut-codec-0.12.10/', import.meta.url));
await mkdir(output, { recursive: true });
await Promise.all([
  copyFile(core, join(output, 'ffmpeg-core.js')),
  ...['worker.js', 'const.js', 'errors.js'].map(name => copyFile(join(worker, name), join(output, name))),
  writeFile(
    join(output, 'encoder.bin'),
    gzipSync(await readFile(fileURLToPath(import.meta.resolve('@ffmpeg/core/wasm'))), { level: 6 })
  )
]);
