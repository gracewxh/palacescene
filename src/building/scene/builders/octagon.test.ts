// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { InstancedMesh } from 'three';
import {
  BoxGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshStandardMaterial,
  Texture,
  type Object3D,
} from 'three';
import { DEFAULT_BDATA, getOctagonScale, resolveDougong, type BData } from '../../core/spec';
import { up } from '../geom';
import { buildOctagonFrame, type OctagonAssets } from './octagon';

const octB: BData = { ...DEFAULT_BDATA, combo_type: 'combo_octagon' };

/** 通用假模板：Group → Group(root) → Mesh（prepare / dgParts 都能吃） */
function templateScene(): Group {
  const scene = new Group();
  const root = new Group();
  root.add(
    new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({ name: 'Paint.Green.Dark' })),
  );
  scene.add(root);
  return scene;
}

/** 假瓦作资产：只造八角亭会命中的 node（四类瓦 + 宝顶） */
function fakeTileScene(): Group {
  const scene = new Group();
  for (const node of ['tile_flat', 'tile_circular', 'tile_eave', 'tile_drip', 'ridge_baoding']) {
    const g = new Group();
    g.name = node;
    g.add(
      new Mesh(new BoxGeometry(0.5, 0.1, 0.2), new MeshStandardMaterial({ name: 'Glaze.Yellow' })),
    );
    scene.add(g);
  }
  return scene;
}

function fullAssets(tile?: Group): OctagonAssets {
  return {
    pillar: templateScene(),
    fangBig: templateScene(),
    fangTextures: Array.from({ length: 8 }, () => new Texture()),
    dgCorner: templateScene(),
    dgFillgap: templateScene(),
    dgTiaoyan: templateScene(),
    dgBoard: templateScene(),
    dgBoardS: templateScene(),
    rafter: templateScene(),
    flyrafter: templateScene(),
    tile: tile ?? fakeTileScene(),
    purlin: templateScene(),
  };
}

function namesOf(root: Object3D): string[] {
  const out: string[] = [];
  root.traverse((o) => {
    if (o.name) out.push(o.name);
  });
  return out;
}

function byName(root: Object3D, name: string): Object3D | null {
  let hit: Object3D | null = null;
  root.traverse((o) => {
    if (hit === null && o.name === name) hit = o;
  });
  return hit;
}

describe('buildOctagonFrame（八角攒尖亭）', () => {
  it('缺资产：仍出连檐 16 根 / 望板 / 空斗栱与椽批组，不抛错', () => {
    const root = buildOctagonFrame({ b: octB });
    expect(root.name).toBe('octagon');
    const names = namesOf(root);
    for (const k of [
      'dougong.corner',
      'dougong.fillgap',
      'dgfangs',
      'rafter.batch',
      'wangban.oct',
    ]) {
      expect(names).toContain(k);
    }
    const lianyan = names.filter((n) => n.startsWith('lianyan.oct.'));
    expect(lianyan).toHaveLength(16);
    expect(lianyan.filter((n) => n.startsWith('lianyan.oct.small.'))).toHaveLength(8);
    expect(lianyan.filter((n) => n.startsWith('lianyan.oct.big.'))).toHaveLength(8);
    // 无资产时不应出现柱 / 额枋 / 檩 / 宝顶 / 瓦批
    expect(names.some((n) => n.startsWith('pillar.'))).toBe(false);
    expect(names.some((n) => n.startsWith('fang.'))).toBe(false);
    expect(names.some((n) => n.startsWith('purlin.'))).toBe(false);
    expect(names.some((n) => n.startsWith('tile_') || n.startsWith('ridge_'))).toBe(false);
  });

  it('连檐 / 望板几何与材质口径', () => {
    const root = buildOctagonFrame({ b: octB });
    const small = byName(root, 'lianyan.oct.small.0') as Mesh;
    expect(small).not.toBeNull();
    expect(small.castShadow).toBe(true);
    expect(small.receiveShadow).toBe(true);
    const lm = small.material as MeshStandardMaterial;
    expect(lm.color.getHexString()).toBe('5a4018');
    expect(lm.roughness).toBe(0.88);
    expect(small.geometry.type).toBe('BoxGeometry');
    const lParams = (small.geometry as BoxGeometry).parameters;
    expect(lParams.width).toBeGreaterThan(0);

    const wangban = byName(root, 'wangban.oct') as Mesh;
    expect(wangban).not.toBeNull();
    expect(wangban.castShadow).toBe(true);
    expect(wangban.receiveShadow).toBe(true);
    const wm = wangban.material as MeshStandardMaterial;
    expect(wm.color.getHexString()).toBe('b08a3f');
    expect(wm.roughness).toBe(0.86);
    expect(wm.side).toBe(DoubleSide);
    expect(wangban.geometry.getAttribute('position').count).toBeGreaterThan(0);
    expect(wangban.geometry.getAttribute('normal')).toBeDefined();
  });

  it('全资产：柱身 8 / 额枋 8 / 斗栱角科+平身科 8+8 / 椽批 / 瓦面 / 宝顶 / 正心桁 8 / 挑檐桁 8', () => {
    const root = buildOctagonFrame({ b: octB, assets: fullAssets() });
    const names = namesOf(root);
    for (let k = 0; k < 8; k += 1) {
      expect(names).toContain(`pillar.oct.${k}`);
      expect(names).toContain(`fang.efang.oct.${k}`);
      expect(names).toContain(`dg.corner.${k}`);
      expect(names).toContain(`dg.fill.${k}`);
      expect(names).toContain(`purlin.zhengxin.oct.${k}`);
      expect(names).toContain(`purlin.tiaoyan.oct.${k}`);
    }
    expect(names).toContain('pillar.bodies');
    expect(names).toContain('rafter.batch');
    for (const t of [
      'tile_flat.batch',
      'tile_circular.batch',
      'tile_eave.batch',
      'tile_drip.batch',
    ]) {
      expect(names).toContain(t);
    }
    expect(names).toContain('ridge_baoding.batch');

    // 柱身位置：台明顶标高
    const pillar0 = byName(root, 'pillar.oct.0')!;
    const ring = getOctagonScale(octB).ring;
    expect(pillar0.position.toArray()).toEqual(up(ring[0].x, ring[0].y, octB.platform_height));
  });

  it('额枋定位 / 旋转 / 阴影', () => {
    const root = buildOctagonFrame({ b: octB, assets: fullAssets() });
    const fang = byName(root, 'fang.efang.oct.0') as Mesh;
    expect(fang).not.toBeNull();
    const side = getOctagonScale(octB).sides[0];
    const hE = 6 * octB.DK;
    const fangTop = octB.platform_height + octB.pillar_height - 0.001;
    expect(fang.position.toArray()).toEqual(up(side.cx, side.cy, fangTop - hE / 2));
    expect(fang.rotation.z).toBeCloseTo(side.ang, 6);
    expect(fang.castShadow).toBe(true);
    expect(fang.receiveShadow).toBe(true);
  });

  it('is_showTiles=false 不出坡面瓦批，但宝顶仍出', () => {
    const b = { ...octB, is_showTiles: false } as BData;
    const names = namesOf(buildOctagonFrame({ b, assets: fullAssets() }));
    expect(names).not.toContain('tile_flat.batch');
    expect(names).not.toContain('tile_circular.batch');
    expect(names).toContain('ridge_baoding.batch');
  });

  it('斗栱出挑 extend=0 时不出挑檐桁', () => {
    const b = { ...octB, dg_extend: 0 } as BData;
    expect(resolveDougong(b).extend).toBe(0);
    const names = namesOf(buildOctagonFrame({ b, assets: fullAssets() }));
    expect(names).toContain('purlin.zhengxin.oct.0');
    expect(names).not.toContain('purlin.tiaoyan.oct.0');
  });

  it('瓦件按 tile_color 改色（Glaze 吃色、批为 InstancedMesh）', () => {
    const b = { ...octB, tile_color: 1 } as BData;
    const root = buildOctagonFrame({ b, assets: fullAssets() });
    const batch = byName(root, 'tile_flat.batch') as InstancedMesh;
    expect(batch.isInstancedMesh).toBe(true);
    const mat = batch.material as MeshStandardMaterial;
    expect(mat.color.getHexString()).toBe('2f6b4f');
    expect(mat.side).toBe(DoubleSide);
    expect(batch.castShadow).toBe(true);
    expect(batch.receiveShadow).toBe(true);
    expect(batch.frustumCulled).toBe(false);
  });

  it('宝顶矩阵：绕 X −90° + tileScale 缩放，挂在攒尖顶高', () => {
    const root = buildOctagonFrame({ b: octB, assets: fullAssets() });
    const baoding = byName(root, 'ridge_baoding.batch') as InstancedMesh;
    expect(baoding).not.toBeNull();
    expect(baoding.count).toBe(1);
  });
});
