// 建置：把程式打包成純靜態網站（dist/），可直接放到 GitHub Pages 免費託管
import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';

const out = 'dist';
rmSync(out, { recursive: true, force: true });
mkdirSync(`${out}/vendor/ort`, { recursive: true });

const common = { bundle: true, format: 'esm', target: ['safari16.4', 'chrome120'], minify: true, sourcemap: false, logLevel: 'warning',
  define: { 'process.env.NODE_ENV': '"production"' } };

await esbuild.build({ ...common, entryPoints: { app: 'src/main.js' }, outdir: out, splitting: true, chunkNames: 'chunks/[name]-[hash]' });
await esbuild.build({ ...common, entryPoints: { 'workers/asr.worker': 'src/workers/asr.worker.js', 'workers/vision.worker': 'src/workers/vision.worker.js' }, outdir: out });

// ONNX Runtime（語音／畫面模型的執行引擎）
const ort = 'node_modules/onnxruntime-web/dist';
for (const f of ['ort-wasm-simd-threaded.asyncify.wasm', 'ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.jsep.wasm', 'ort-wasm-simd-threaded.jsep.mjs']) {
  if (existsSync(`${ort}/${f}`)) cpSync(`${ort}/${f}`, `${out}/vendor/ort/${f}`);
}

// 靜態檔
const version = JSON.parse(readFileSync('package.json', 'utf8')).version + '-' + Date.now().toString(36);
for (const f of ['index.html', 'styles.css', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png']) {
  if (existsSync(`src/${f}`)) cpSync(`src/${f}`, `${out}/${f}`);
}
if (existsSync('src/sw.js')) writeFileSync(`${out}/sw.js`, readFileSync('src/sw.js', 'utf8').replace('__VERSION__', version));
writeFileSync(`${out}/.nojekyll`, '');
writeFileSync(`${out}/version.txt`, version);
console.log('建置完成', version);
