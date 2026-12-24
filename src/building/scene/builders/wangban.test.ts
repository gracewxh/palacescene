// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  DoubleSide,
  Group,
  Mesh,
  MeshStandardMaterial,
  NoColorSpace,
  SRGBColorSpace,
  Texture,
  Vector2,
} from 'three';
import {
  DEFAULT_BDATA,
  SPEC_DEPS,
  bojiTopZ,
  getCornerRafterData,
  getPurlinPos,
  getRafterData,
  getTileDim,
  getWangbanData,
  resolveDougong,
  type BData,
} from '../../core/spec';
import { assetUrl } from '../../assetUrl';
import { stageTexAnisotropy } from '../assets';
import { SHANHUA_PAINT_TYPE, WB_COLOR, wbGeometries } from '../wangban-geo';
import { SHANHUA_NORMAL_SCALE, SHANHUA_TEX_URLS, WANGBAN_DEPS, buildWangban } from './wangban';

function fakeTextures(): Texture[] {
  return [new Texture(), new Texture(), new Texture()];
}

function wangbanGeoFor(b: BData): Array<[string, { count: number }]> {
  const pts = getPurlinPos(b);
  const raft = getRafterData(b, pts);
  const rp = resolveDougong(b).extend > 1e-9 ? pts.slice(1) : pts;
  const items = getWangbanData(
    b,
    rp,
    raft,
    getCornerRafterData(b, pts, raft),
    bojiTopZ(b, rp, getTileDim(b)),
  );
  return wbGeometries(items, b.DK).map(([type, geo]) => [
    type,
    { count: geo.getAttribute('position').count },
  ]);
}

describe('望板常量 / 依赖（wangban）', () => {
  it('山花三贴图 URL 与法线缩放', () => {
    expect(SHANHUA_TEX_URLS).toEqual([
      assetUrl('/textures/shanhua/shanhua_diffuse.jpg'),
      assetUrl('/textures/shanhua/shanhua_normal.png'),
      assetUrl('/textures/shanhua/shanhua_rough.png'),
    ]);
    expect(SHANHUA_NORMAL_SCALE).toBeInstanceOf(Vector2);
    expect(SHANHUA_NORMAL_SCALE.equals(new Vector2(1.4, 1.4))).toBe(true);
  });

  it('WANGBAN_DEPS 是檩位 / 檐椽 / 翼角 / 望板四段依赖的并集且无重复', () => {
    const union = new Set<keyof BData>([
      ...SPEC_DEPS.getPurlinPos,
      ...SPEC_DEPS.getRafterData,
      ...SPEC_DEPS.getCornerRafterData,
      ...SPEC_DEPS.getWangbanData,
    ]);
    expect(new Set(WANGBAN_DEPS).size).toBe(WANGBAN_DEPS.length);
    expect([...WANGBAN_DEPS].sort()).toEqual([...union].sort());
    for (const k of WANGBAN_DEPS) {
      expect(Object.prototype.hasOwnProperty.call(DEFAULT_BDATA, k), String(k)).toBe(true);
    }
  });
});

describe('望板层（buildWangban）', () => {
  it('贴图未就绪（省略 / null / 不足 3 张）返回空 group `wangban`', () => {
    const b: BData = DEFAULT_BDATA;
    for (const input of [
      { b },
      { b, textures: null },
      { b, textures: [new Texture(), new Texture()] },
    ]) {
      const root = buildWangban(input);
      expect(root).toBeInstanceOf(Group);
      expect(root.name).toBe('wangban');
      expect(root.children.length).toBe(0);
    }
  });

  it('use_wangban=false：即使贴图齐备也不出任何网格', () => {
    const b: BData = { ...DEFAULT_BDATA, use_wangban: false };
    const root = buildWangban({ b, textures: fakeTextures() });
    expect(root.name).toBe('wangban');
    expect(root.children.length).toBe(0);
    expect(wangbanGeoFor(b).length).toBe(0);
  });

  it('默认三间悬山：网格切分 / 名字与 wbGeometries 逐类对齐；非彩画段材质颜色 / 粗糙度 / 阴影', () => {
    const b: BData = DEFAULT_BDATA;
    const textures = fakeTextures();
    const root = buildWangban({ b, textures });
    expect(root.name).toBe('wangban');

    const expected = wangbanGeoFor(b);
    expect(expected.map(([t]) => t)).toEqual([
      'wangban_fb',
      'wangban_flywang',
      'bofeng',
      'bofeng_nail',
      'xiangyanban',
    ]);
    expect(root.children.map((c) => c.name)).toEqual(expected.map(([t]) => `wangban.${t}`));
    expect(root.children.length).toBe(expected.length);

    root.children.forEach((child, i) => {
      const [type, info] = expected[i];
      const mesh = child as Mesh;
      expect(mesh).toBeInstanceOf(Mesh);
      expect(mesh.geometry.getAttribute('position').count).toBe(info.count);
      expect(mesh.castShadow).toBe(true);
      expect(mesh.receiveShadow).toBe(true);
      const mat = mesh.material as MeshStandardMaterial;
      expect(mat).toBeInstanceOf(MeshStandardMaterial);
      expect(mat.side).toBe(DoubleSide);
      expect(mat.color).toBeDefined();
      expect(`#${mat.color.getHexString()}`).toBe(WB_COLOR[type].toLowerCase());
      if (type === 'bofeng_nail') {
        expect(mat.roughness).toBe(0.5);
        expect(mat.metalness).toBe(0.2);
      } else {
        expect(mat.roughness).toBe(0.82);
        expect(mat.metalness).toBe(0);
      }
      // 非彩画段不带贴图
      expect(mat.map).toBeNull();
    });
  });

  it('歇山：shanhua_paint 用山花三贴图（sRGB / 线性 / 各向异性 / normalScale / roughness 0.92）', () => {
    const b: BData = { ...DEFAULT_BDATA, roof_style: 2 };
    const textures = fakeTextures();
    const root = buildWangban({ b, textures });

    const expected = wangbanGeoFor(b);
    const types = expected.map(([t]) => t);
    expect(types).toContain('shanhua');
    expect(types).toContain(SHANHUA_PAINT_TYPE);
    expect(root.children.map((c) => c.name)).toEqual(types.map((t) => `wangban.${t}`));

    const paint = root.children.find((c) => c.name === `wangban.${SHANHUA_PAINT_TYPE}`) as Mesh;
    expect(paint).toBeDefined();
    const mat = paint.material as MeshStandardMaterial;
    expect(mat).toBeInstanceOf(MeshStandardMaterial);
    expect(mat.map).toBe(textures[0]);
    expect(mat.normalMap).toBe(textures[1]);
    expect(mat.roughnessMap).toBe(textures[2]);
    expect(mat.normalScale.equals(SHANHUA_NORMAL_SCALE)).toBe(true);
    expect(mat.roughness).toBe(0.92);
    expect(mat.metalness).toBe(0);
    expect(mat.side).toBe(DoubleSide);
    expect(paint.castShadow).toBe(true);
    expect(paint.receiveShadow).toBe(true);

    // 贴图色彩空间 / 各向异性 / 重新上传标记
    const aniso = stageTexAnisotropy();
    expect(textures[0].colorSpace).toBe(SRGBColorSpace);
    expect(textures[1].colorSpace).toBe(NoColorSpace);
    expect(textures[2].colorSpace).toBe(NoColorSpace);
    for (const t of textures) {
      expect(t.anisotropy).toBe(aniso);
      expect(t.version).toBeGreaterThan(0);
    }

    // 山花红漆段（shanhua）与彩画段（shanhua_paint）是两块独立网格，红漆段不带贴图
    const red = root.children.find((c) => c.name === 'wangban.shanhua') as Mesh;
    expect(red).toBeDefined();
    expect(red).not.toBe(paint);
    expect((red.material as MeshStandardMaterial).map).toBeNull();
  });

  it('歇山卷棚（roof_style=8）：补出卷棚望板网格，山花彩画仍走贴图材质', () => {
    const b: BData = { ...DEFAULT_BDATA, roof_style: 8 };
    const textures = fakeTextures();
    const root = buildWangban({ b, textures });
    const names = root.children.map((c) => c.name);
    expect(names).toContain('wangban.wangban_juanpeng');
    expect(names).toContain(`wangban.${SHANHUA_PAINT_TYPE}`);
    expect(names).toEqual(wangbanGeoFor(b).map(([t]) => `wangban.${t}`));

    const paint = root.children.find((c) => c.name === `wangban.${SHANHUA_PAINT_TYPE}`) as Mesh;
    expect((paint.material as MeshStandardMaterial).map).toBe(textures[0]);
  });
});
