// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 资产采样器回归防护
 * ---------------------------------------------------------------------------
 * 背景见 `scripts/fix-solid-asset-samplers.mjs` 头部注释：由额垫板（以及同类
 * 彩画资产）曾被导出成 NEAREST 采样，长条贴图在非整数平铺 + 斜视角下持续闪烁。
 *
 * 这个测试的作用是「以后别忘了」：任何人重新导出 solid GLB，只要把 NEAREST
 * 带回来，这里就会立刻失败，而不是等到画面闪了才回头排查。
 */

const SOLID_DIR = path.resolve(process.cwd(), 'public', 'models', 'solid');

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

/** glTF 里带 NEAREST 的采样器常量（默认 mag=LINEAR / min=LINEAR_MIPMAP_LINEAR） */
const NEAREST_SAMPLERS = new Set([9728, 9984, 9985, 9986]);

type Sampler = { magFilter?: number; minFilter?: number };
type GlbJson = {
  samplers?: Sampler[];
  textures?: { sampler?: number }[];
  materials?: {
    name?: string;
    pbrMetallicRoughness?: { baseColorTexture?: { index?: number } };
  }[];
};

function parseGlb(abs: string): { json: GlbJson; binLength: number } {
  const buf = fs.readFileSync(abs);
  expect(buf.readUInt32LE(0), `${abs} 不是合法 GLB`).toBe(GLB_MAGIC);

  let off = 12;
  let json: GlbJson | null = null;
  let binLength = 0;
  while (off + 8 <= buf.length) {
    const length = buf.readUInt32LE(off);
    const type = buf.readUInt32LE(off + 4);
    const data = buf.subarray(off + 8, off + 8 + length);
    if (type === CHUNK_JSON) json = JSON.parse(data.toString('utf8')) as GlbJson;
    if (type === CHUNK_BIN) binLength = length;
    off += 8 + length;
  }
  if (json === null) throw new Error(`${abs}: 缺少 JSON chunk`);
  return { json, binLength };
}

describe('solid GLB 贴图采样器（防止重新导出带回 NEAREST）', () => {
  it('所有 solid GLB 的 sampler 均为 LINEAR 系列，且 BIN chunk 完好', () => {
    const files = fs.readdirSync(SOLID_DIR).filter((f) => f.toLowerCase().endsWith('.glb'));
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const { json, binLength } = parseGlb(path.join(SOLID_DIR, file));
      expect(binLength, `${file} 缺少 BIN chunk`).toBeGreaterThan(0);

      for (const [i, sampler] of (json.samplers ?? []).entries()) {
        const mag = sampler.magFilter ?? 9729;
        const min = sampler.minFilter ?? 9987;
        expect(NEAREST_SAMPLERS.has(mag), `${file} sampler[${i}].magFilter=${mag}`).toBe(false);
        expect(NEAREST_SAMPLERS.has(min), `${file} sampler[${i}].minFilter=${min}`).toBe(false);
      }
    }
  });

  it('由额垫板 Plate.Grass 的草纹贴图走 LINEAR 三线性', () => {
    const { json } = parseGlb(path.join(SOLID_DIR, 'youedianban.glb'));
    const grass = json.materials?.find((m) => m.name === 'Plate.Grass');
    expect(grass).toBeDefined();

    const texIndex = grass?.pbrMetallicRoughness?.baseColorTexture?.index;
    expect(texIndex).toBeTypeOf('number');
    const samplerIndex = json.textures?.[texIndex as number]?.sampler;
    expect(samplerIndex).toBeTypeOf('number');

    const sampler = json.samplers?.[samplerIndex as number];
    expect(sampler?.magFilter).toBe(9729); // LINEAR
    expect(sampler?.minFilter).toBe(9987); // LINEAR_MIPMAP_LINEAR
  });
});
