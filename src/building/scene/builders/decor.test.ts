/**
 * 装修几何层单测：8 类构件、开间定位、资产回退、可见性开关
 */
import { describe, expect, it } from 'vitest';
import { type Group, type Mesh, type Object3D } from 'three';
import { DEFAULT_BDATA } from '../../core/spec';
import { makeDecorItem } from '../../decor';
import { buildDecorations, DECOR_ASSET_URLS, DECOR_TEXTURE_URLS } from './decor';

const NET_X = [-2.64, 0, 2.64];
const NET_Y = [-1.8, 0, 1.8];
const BAY = '1/0#2/0';
const BAY_Y = '0/0#0/1';

function countMeshes(root: Object3D): number {
  let n = 0;
  root.traverse((o) => {
    if ((o as Mesh).isMesh === true) n += 1;
  });
  return n;
}

describe('装修层入口', () => {
  it('无装修 / 关闭装修开关时产出空 group', () => {
    expect(countMeshes(buildDecorations({ b: DEFAULT_BDATA }))).toBe(0);
    expect(
      countMeshes(
        buildDecorations({
          b: { ...DEFAULT_BDATA, is_showWalls: false },
          items: [makeDecorItem('wall', BAY)],
        }),
      ),
    ).toBe(0);
  });

  it('8 类装修都能生成几何（资产缺失时走程序化盒体）', () => {
    const types = [
      'maindoor',
      'barwindow',
      'geshan',
      'window',
      'wall',
      'flipwindow',
      'railing',
      'bench',
    ] as const;
    for (const type of types) {
      const root = buildDecorations({
        b: DEFAULT_BDATA,
        netX: NET_X,
        netY: NET_Y,
        items: [makeDecorItem(type, BAY)],
      });
      expect(root.name).toBe('decorations');
      expect(root.children).toHaveLength(1);
      expect(countMeshes(root)).toBeGreaterThan(0);
      // ACA 精确几何：盒体 / 六棱柱 / 圆柱 / 三棱棂条都算，每个都是新几何
      let primitives = 0;
      root.traverse((o) => {
        if ((o as Mesh).isMesh === true) primitives += 1;
      });
      expect(primitives).toBeGreaterThan(0);
    }
  });

  it('柱网变化后的无效开间被跳过', () => {
    const root = buildDecorations({
      b: DEFAULT_BDATA,
      netX: NET_X,
      netY: NET_Y,
      items: [makeDecorItem('wall', '9/9#10/9')],
    });
    expect(root.children).toHaveLength(0);
  });
});

describe('开间定位与朝向', () => {
  it('沿 X 的开间中心 = 两柱中点，朝向 0', () => {
    const root = buildDecorations({
      b: DEFAULT_BDATA,
      netX: NET_X,
      netY: NET_Y,
      items: [makeDecorItem('wall', BAY)],
    });
    const g = root.children[0] as Group;
    expect(g.position.x).toBeCloseTo((NET_X[1] + NET_X[2]) / 2, 6);
    expect(g.position.z).toBeCloseTo(NET_Y[0], 6);
    expect(g.rotation.y).toBeCloseTo(0, 6);
    expect(g.userData.bayId).toBe(BAY);
    expect(g.userData.acaPick).toBe(true);
  });

  it('沿 Y 的开间朝向 -90°', () => {
    const root = buildDecorations({
      b: DEFAULT_BDATA,
      netX: NET_X,
      netY: NET_Y,
      items: [makeDecorItem('wall', BAY_Y)],
    });
    const g = root.children[0] as Group;
    expect(g.position.x).toBeCloseTo(NET_X[0], 6);
    expect(g.rotation.y).toBeCloseTo(-Math.PI / 2, 6);
  });

  it('走马板参数产生独立顶板，下皮贴墙顶、上皮到框顶（ACA __drawWall）', () => {
    const withHead = buildDecorations({
      b: DEFAULT_BDATA,
      netX: NET_X,
      netY: NET_Y,
      items: [makeDecorItem('wall', BAY, 'main', { wall_span: 0.5 })],
    });
    const head = withHead.getObjectByName('走马板');
    expect(head).toBeDefined();
    // frameHeight = 柱高 − 大额枋 − 小额枋 − 垫板；墙顶 = frameHeight − span；
    // 走马板中心 = 墙顶 + span/2，换算到 three Y-up 即 position.y
    const pd = 6 * DEFAULT_BDATA.DK;
    const frameHeight = DEFAULT_BDATA.pillar_height - (6 + 4 + 2) * DEFAULT_BDATA.DK; // 大额枋 + 小额枋 + 垫板
    void pd;
    const wallTop = frameHeight - 0.5;
    expect((head as Mesh).position.y).toBeCloseTo(wallTop + 0.25, 6);
  });
});

describe('资产常量', () => {
  it('7 个 GLB + 已导出的贴图都在资产 URL 表内', () => {
    expect(DECOR_ASSET_URLS).toHaveLength(7);
    expect(DECOR_TEXTURE_URLS.length).toBeGreaterThanOrEqual(10);
    for (const url of [...DECOR_ASSET_URLS, ...DECOR_TEXTURE_URLS]) {
      expect(url).toMatch(/^\.?\/?models\/decor\//);
    }
  });
});
