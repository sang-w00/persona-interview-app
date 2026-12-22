// Stage the MediaPipe runtime and model files for self-hosting.
// Reuse cached models after checking their digests.
import { cpSync, existsSync, mkdirSync, renameSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// Use the same pinned models in the web application and the standalone harness.
const target = process.env.MEDIAPIPE_ASSET_DIR || (process.argv.includes('--app') ? 'public/studio-vision' : 'nonverbal/harness/public/mediapipe');
// Resolve the runtime entry because package.json is outside the package exports.
const pkgDir = dirname(dirname(require.resolve('@mediapipe/tasks-vision/vision_wasm_internal.js')));

mkdirSync(join(target, 'models'), { recursive: true });
cpSync(join(pkgDir, 'wasm'), join(target, 'wasm'), { recursive: true });

const base = 'https://storage.googleapis.com/mediapipe-models';
const models = {
  'face_landmarker.task': `${base}/face_landmarker/face_landmarker/float16/1/face_landmarker.task`,
  'pose_landmarker_lite.task': `${base}/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task`,
  'hand_landmarker.task': `${base}/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task`,
};

const digests = {
  'face_landmarker.task': '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff',
  'pose_landmarker_lite.task': '59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a',
  'hand_landmarker.task': 'fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1',
};
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
for (const [name, url] of Object.entries(models)) {
  const file = join(target, 'models', name);
  if (existsSync(file) && digest(readFileSync(file)) === digests[name]) continue;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to download model ${name}: HTTP ${res.status}`);
  const tmp = `${file}.part`;
  const bytes = Buffer.from(await res.arrayBuffer());
  if (digest(bytes) !== digests[name]) throw new Error(`Model checksum mismatch: ${name}`);
  writeFileSync(tmp, bytes);
  renameSync(tmp, file);
  console.log(`[mediapipe] ${name} ${(bytes.length / 1e6).toFixed(1)} MB`);
}
