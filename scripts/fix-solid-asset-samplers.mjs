#!/usr/bin/env node
/**
 * 统一古建 solid GLB 的贴图采样器（幂等，可重复运行）
 * ---------------------------------------------------------------------------
 * 为什么留这个脚本（别删，重新导出资产后记得跑一次）：
 *
 *   `public/models/solid/youedianban.glb`（由额垫板）的草纹贴图 `grass_color`
 *   曾被导出成 magFilter=NEAREST(9728) + minFilter=NEAREST_MIPMAP_LINEAR(9984)，
 *   是全部 solid 资产里唯一的 NEAREST 贴图。草纹是 825×76 的长条图，UV 沿长轴
 *   按 `跨度/6.13` 非整数平铺；最近邻采样在斜视角下会硬跳变并叠摩尔纹，表现为
 *   所有建筑的由额垫板贴图持续闪烁。改成 LINEAR 三线性后闪烁消失。
 *
 *   曾怀疑 GLB 内两个 primitive 共面 z-fighting，逐三角形核对后已排除：
 *   Plate.Grass 覆盖 x∈[-2.602, 2.602]（中间段），Plate.Head 覆盖两端
 *   x∈[2.602, 3.065] 与 [-3.065, -2.602]，二者互补拼接、不重叠。
 *   所以闪烁与几何无关，只与采样器有关；不要再去改那两个 primitive。
 *
 * 做法：只重写 GLB 的 JSON chunk，BIN chunk 逐字节保持不变；无改动时不写文件。
 *
 * 用法：
 *   node scripts/fix-solid-asset-samplers.mjs           # 修复（默认）
 *   node scripts/fix-solid-asset-samplers.mjs --check   # 只检查，发现 NEAREST 退出码 1
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOLID_DIR = path.join(ROOT, 'public', 'models', 'solid');

const GLB_MAGIC = 0x46546c67; // 'glTF'
const CHUNK_JSON = 0x4e4f534a; // 'JSON'
const CHUNK_BIN = 0x004e4942; // 'BIN\0'

// glTF sampler 常量
const NEAREST = 9728;
const LINEAR = 9729;
const NEAREST_MIPMAP_NEAREST = 9984;
const NEAREST_MIPMAP_LINEAR = 9985;
const LINEAR_MIPMAP_NEAREST = 9986;
const LINEAR_MIPMAP_LINEAR = 9987;

/** magFilter: 最近邻 -> 线性 */
const FIX_MAG = new Map([[NEAREST, LINEAR]]);

/** minFilter: 所有含 NEAREST 的 mip 组合 -> 三线性；无 mip 的最近邻 -> 线性 */
const FIX_MIN = new Map([
  [NEAREST_MIPMAP_NEAREST, LINEAR_MIPMAP_LINEAR],
  [NEAREST_MIPMAP_LINEAR, LINEAR_MIPMAP_LINEAR],
  [LINEAR_MIPMAP_NEAREST, LINEAR_MIPMAP_LINEAR],
  [NEAREST, LINEAR],
]);

function parseGlb(buf) {
  if (buf.length < 12 || buf.readUInt32LE(0) !== GLB_MAGIC) {
    throw new Error('不是合法的 GLB（magic 不匹配）');
  }
  const version = buf.readUInt32LE(4);
  const chunks = [];
  let off = 12;
  while (off + 8 <= buf.length) {
    const length = buf.readUInt32LE(off);
    const type = buf.readUInt32LE(off + 4);
    if (off + 8 + length > buf.length) {
      throw new Error('GLB chunk 长度越界');
    }
    chunks.push({ type, data: buf.subarray(off + 8, off + 8 + length) });
    off += 8 + length;
  }
  return { version, chunks };
}

function buildGlb(version, chunks) {
  const size = 12 + chunks.reduce((sum, c) => sum + 8 + c.data.length, 0);
  const out = Buffer.alloc(size);
  out.writeUInt32LE(GLB_MAGIC, 0);
  out.writeUInt32LE(version, 4);
  out.writeUInt32LE(size, 8);
  let off = 12;
  for (const c of chunks) {
    out.writeUInt32LE(c.data.length, off);
    out.writeUInt32LE(c.type, off + 4);
    c.data.copy(out, off + 8);
    off += 8 + c.data.length;
  }
  return out;
}

function encodeJsonChunk(json) {
  let text = JSON.stringify(json);
  const pad = (4 - (Buffer.byteLength(text) % 4)) % 4;
  text += ' '.repeat(pad);
  return Buffer.from(text, 'utf8');
}

/** 返回 { json, changes }；changes 为可读的改动明细 */
function normalizeSamplers(json) {
  const changes = [];
  if (!Array.isArray(json.samplers)) return { json, changes };
  json.samplers.forEach((sampler, i) => {
    if (sampler === null || typeof sampler !== 'object') return;
    if (FIX_MAG.has(sampler.magFilter)) {
      const from = sampler.magFilter;
      sampler.magFilter = FIX_MAG.get(from);
      changes.push(`sampler[${i}].magFilter ${from}->${sampler.magFilter}`);
    }
    if (FIX_MIN.has(sampler.minFilter)) {
      const from = sampler.minFilter;
      sampler.minFilter = FIX_MIN.get(from);
      changes.push(`sampler[${i}].minFilter ${from}->${sampler.minFilter}`);
    }
  });
  return { json, changes };
}

const checkOnly = process.argv.includes('--check');
const files = fs
  .readdirSync(SOLID_DIR)
  .filter((f) => f.toLowerCase().endsWith('.glb'))
  .sort();

let dirty = 0;
for (const file of files) {
  const abs = path.join(SOLID_DIR, file);
  const before = fs.readFileSync(abs);
  const { version, chunks } = parseGlb(before);
  const jsonChunk = chunks.find((c) => c.type === CHUNK_JSON);
  if (!jsonChunk) throw new Error(`${file}: 缺少 JSON chunk`);

  const json = JSON.parse(jsonChunk.data.toString('utf8'));
  const { changes } = normalizeSamplers(json);
  if (changes.length === 0) continue;

  dirty++;
  console.log(`[${checkOnly ? 'NEEDS FIX' : 'fixed'}] ${file}: ${changes.join(', ')}`);
  if (checkOnly) continue;

  const newJsonChunk = encodeJsonChunk(json);
  const nextChunks = chunks.map((c) =>
    c.type === CHUNK_JSON ? { type: c.type, data: newJsonChunk } : c,
  );

  // 安全断言：BIN chunk 必须逐字节不变
  const oldBin = chunks.find((c) => c.type === CHUNK_BIN)?.data;
  const newBin = nextChunks.find((c) => c.type === CHUNK_BIN)?.data;
  if (!oldBin || !newBin || Buffer.compare(oldBin, newBin) !== 0) {
    throw new Error(`${file}: BIN chunk 被意外替换`);
  }

  const after = buildGlb(version, nextChunks);
  // 再次解析，确保产出仍是合法 GLB
  parseGlb(after);
  fs.writeFileSync(abs, after);
}

if (checkOnly) {
  if (dirty > 0) {
    console.error(
      `\n发现 ${dirty} 个 GLB 仍使用 NEAREST 采样器。运行：npm run assets:fix-samplers`,
    );
    process.exit(1);
  }
  console.log('检查通过：所有 solid GLB 均使用 LINEAR 系列采样器。');
} else {
  console.log(
    dirty === 0
      ? '无需改动：所有 solid GLB 的采样器已是 LINEAR 系列。'
      : `\n已修复 ${dirty} 个 GLB。建议运行 npm test 确认回归测试通过。`,
  );
}
