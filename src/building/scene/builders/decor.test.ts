/**
 * 装修几何层单测：8 类构件、开间定位、资产回退、可见性开关
 */
import { describe, expect, it } from 'vitest';
import {
  Box3,
  BoxGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  RepeatWrapping,
  Texture,
  Vector3,
  type Object3D,
} from 'three';
import { assetUrl } from '../../assetUrl';
import { DEFAULT_BDATA } from '../../core/spec';
import { makeDecorItem } from '../../decor';
import { buildDecorations, DECOR_ASSET_URLS, DECOR_TEXTURE_URLS, planDecor } from './decor';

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
  it('沿 X 的开间中心 = 两柱中点；南边开间外面朝南故翻 180°', () => {
    const root = buildDecorations({
      b: DEFAULT_BDATA,
      netX: NET_X,
      netY: NET_Y,
      items: [makeDecorItem('wall', BAY)],
    });
    const g = root.children[0] as Group;
    expect(g.position.x).toBeCloseTo((NET_X[1] + NET_X[2]) / 2, 6);
    expect(g.position.z).toBeCloseTo(NET_Y[0], 6);
    // BAY 是南边开间：默认局部 +Y 面朝中心（北），翻转 π 使外面朝南
    expect(g.rotation.y).toBeCloseTo(Math.PI, 6);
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

describe('装修朝向（外面背离柱网中心）', () => {
  // 装修外面 = 开间局部 Blender +Y = three 局部 +Z（经 `up()` 换算）；
  // 经开间朝向旋转后，这个法向应背离柱网中心。
  function doorOffsetFromBay(bayId: string): { x: number; z: number } {
    const root = buildDecorations({
      b: DEFAULT_BDATA,
      netX: NET_X,
      netY: NET_Y,
      items: [makeDecorItem('maindoor', bayId)],
    });
    const g = root.children[0] as Group;
    g.updateMatrixWorld(true);
    const dir = new Vector3(0, 0, 1).applyQuaternion(g.getWorldQuaternion(new Quaternion()));
    return { x: dir.x, z: dir.z };
  }

  it('南边开间（净 Y 最小）门外面朝南：three z 偏移 < 0', () => {
    const o = doorOffsetFromBay('1/0#2/0');
    expect(o.z).toBeLessThan(0);
  });

  it('北边开间（净 Y 最大）门外面朝北：three z 偏移 > 0', () => {
    const o = doorOffsetFromBay('1/2#2/2');
    expect(o.z).toBeGreaterThan(0);
  });

  it('东边开间（净 X 最大）门外面朝东：three x 偏移 > 0', () => {
    const o = doorOffsetFromBay('2/1#2/2');
    expect(o.x).toBeGreaterThan(0);
  });

  it('西边开间（净 X 最小）门外面朝西：three x 偏移 < 0', () => {
    const o = doorOffsetFromBay('0/1#0/2');
    expect(o.x).toBeLessThan(0);
  });
});

describe('板门门扇排布（ACA 整扇镜像）', () => {
  function leafCenters(doorNum: number): number[] {
    const item = makeDecorItem('maindoor', BAY, 'main', { door_num: doorNum });
    const plan = planDecor(DEFAULT_BDATA, 2.64, item);
    return plan.groups
      .filter((g) => g.name.startsWith('板门门扇.'))
      .map((g) => g.boxes.find((b) => b.name.startsWith('门扇.'))!.loc[0])
      .sort((a, b) => a - b);
  }

  it('两扇板门关于开间中心左右对称', () => {
    const c = leafCenters(2);
    expect(c).toHaveLength(2);
    // ACA：第二扇是第一扇关于 x=0 的整扇镜像，中心应互为相反数
    expect(c[0]).toBeCloseTo(-c[1], 9);
    // 两扇里外都在开间净宽内
    const frame = planDecor(DEFAULT_BDATA, 2.64, makeDecorItem('maindoor', BAY)).frame;
    expect(Math.abs(c[1])).toBeLessThanOrEqual(frame.doorWidth / 2 + 1e-9);
  });

  it('四扇板门关于开间中心左右对称', () => {
    const c = leafCenters(4);
    expect(c).toHaveLength(4);
    for (let i = 0; i < c.length / 2; i++) {
      expect(c[i]).toBeCloseTo(-c[c.length - 1 - i], 9);
    }
  });
});

describe('古建门窗开合铰链', () => {
  it('planDecor：板门每扇标铰链 pivot（门轴处）与左右相反的开启符号', () => {
    const item = makeDecorItem('maindoor', BAY);
    const plan = planDecor(DEFAULT_BDATA, 2.64, item);
    const leaves = plan.groups.filter((g) => g.name.startsWith('板门门扇.'));
    expect(leaves).toHaveLength(2);
    for (const g of leaves) {
      const hinge = g.boxes.find((b) => b.name.startsWith('门轴.'));
      expect(hinge).toBeDefined();
      expect(g.opening).toEqual({
        kind: 'door',
        pivot: [hinge!.loc[0], hinge!.loc[1]],
        sign: expect.any(Number),
      });
      expect(Math.abs(g.opening!.sign)).toBe(1);
      // 古建门窗一律向内开（绕铰链朝局部 −Z = 屋里）：自由端在轴右侧时 sign=+1、左侧 −1
      const centerX = g.boxes.find((b) => b.name.startsWith('门扇.'))!.loc[0];
      expect((centerX - g.opening!.pivot[0]) * g.opening!.sign).toBeGreaterThan(0);
    }
    expect(leaves[0].opening!.sign).toBe(-leaves[1].opening!.sign);
  });

  it('buildDecorations：板门 / 隔扇窗的扇挂在铰链 pivot 下并带 doorId / windowId', () => {
    const door = makeDecorItem('maindoor', BAY);
    const doorRoot = buildDecorations({
      b: DEFAULT_BDATA,
      netX: NET_X,
      netY: NET_Y,
      items: [door],
    });
    const doorDecor = doorRoot.children[0] as Group;
    doorRoot.updateMatrixWorld(true);
    const leafMesh = doorDecor.getObjectByName('门扇.0') as Mesh;
    const hingeMesh = doorDecor.getObjectByName('门轴.0') as Mesh;
    const pivot = leafMesh.parent as Group;
    const pivotW = pivot.getWorldPosition(new Vector3());
    const hingeW = hingeMesh.getWorldPosition(new Vector3());
    expect(pivot.parent).toBe(doorDecor);
    expect(pivot.rotation.y).toBe(0);
    expect(pivot.userData.doorId).toBe(door.id);
    expect((pivot.userData.opening as { id: string; kind: string }).kind).toBe('door');
    // 铰链在门轴轴线上（x / 进深 z 重合），闭合时几何仍在原位置
    expect(pivotW.x).toBeCloseTo(hingeW.x, 9);
    expect(pivotW.z).toBeCloseTo(hingeW.z, 9);
    const leafW = leafMesh.getWorldPosition(new Vector3());
    expect(leafW.z).toBeGreaterThan(doorDecor.position.z); // 南向开间：门扇挂在槛框里侧（北/屋里半厚）

    const win = makeDecorItem('window', BAY);
    const winRoot = buildDecorations({
      b: DEFAULT_BDATA,
      netX: NET_X,
      netY: NET_Y,
      items: [win],
    });
    const winDecor = winRoot.children[0] as Group;
    const pivots: Object3D[] = [];
    winDecor.traverse((o) => {
      if (o.userData.windowId === win.id) pivots.push(o);
    });
    expect(pivots).toHaveLength(4); // 默认 4 扇隔扇窗
    for (const p of pivots) {
      expect(p.userData.doorId).toBeUndefined();
      expect((p.userData.opening as { kind: string }).kind).toBe('window');
    }
  });
});

describe('槛框倒角（斜切 24 顶点盒）', () => {
  it('下槛/中槛/门框为 24 顶点倒角盒（44 三角面），包围盒 = 原盒尺寸', () => {
    const root = buildDecorations({
      b: DEFAULT_BDATA,
      netX: NET_X,
      netY: NET_Y,
      items: [makeDecorItem('maindoor', BAY)],
    });
    const decor = root.children[0] as Group;
    const expectSize = (name: string, dims: [number, number, number]): void => {
      const mesh = decor.getObjectByName(name) as Mesh;
      expect(mesh, name).toBeDefined();
      const pos = mesh.geometry.getAttribute('position') as { count: number };
      expect(pos.count, name).toBe(132); // 44 三角面 × 3
      mesh.geometry.computeBoundingBox();
      const size = new Vector3();
      mesh.geometry.boundingBox!.getSize(size);
      // addBox：x=宽, y=高, z=深；倒角只切边，整体包围盒不变
      expect(size.x, name).toBeCloseTo(dims[0], 6);
      expect(size.y, name).toBeCloseTo(dims[1], 6);
      expect(size.z, name).toBeCloseTo(dims[2], 6);
      // 倒角顶点：某个角点已被切掉（不是完整直角，x/y/z 三向各内缩 0.016）
      const arr = mesh.geometry.getAttribute('position') as { array: Float32Array };
      let hasChamferVert = false;
      for (let i = 0; i < pos.count; i += 1) {
        const x = Math.abs(arr.array[i * 3]);
        const y = Math.abs(arr.array[i * 3 + 1]);
        const z = Math.abs(arr.array[i * 3 + 2]);
        if (
          Math.abs(x - (dims[0] / 2 - 0.016)) < 1e-5 &&
          Math.abs(y - dims[1] / 2) < 1e-5 &&
          Math.abs(z - (dims[2] / 2 - 0.016)) < 1e-5
        ) {
          hasChamferVert = true;
        }
      }
      expect(hasChamferVert, name).toBe(true);
    };
    const pd = 6 * DEFAULT_BDATA.DK;
    const bay = 2.64; // NET_X 1/0#2/0 轴距
    expectSize('下槛', [bay, 0.8 * pd, 0.3 * pd]);
    expectSize('中槛', [bay, 0.5 * pd, 0.3 * pd]);
    const frameH =
      DEFAULT_BDATA.pillar_height -
      (DEFAULT_BDATA.use_smallfang ? 12 : 6) * DEFAULT_BDATA.DK;
    const doorH = frameH - 0.8 * pd - 0.5 * pd;
    expectSize('门框.-1', [0.5 * pd, doorH, 0.3 * pd - 0.01]);
    // 门枕石也是倒角盒（倒角 0.008）
    const zhen = decor.getObjectByName('门枕.-1') as Mesh;
    expect(zhen).toBeDefined();
    expect((zhen.geometry.getAttribute('position') as { count: number }).count).toBe(132);
  });
});

describe('板门扇真实 GLB 资产（door-main-leaf）', () => {
  // 模板「歇山仿宋四铺作」参数：导出这扇 GLB 时的真实 ACA 尺寸
  const TEMPLATE_B = {
    ...DEFAULT_BDATA,
    DK: 0.064,
    pillar_diameter: 0.384,
    pillar_height: 3.88,
    use_smallfang: false,
    platform_height: 1.1,
    x_rooms: 3,
    y_rooms: 3,
    x_1: 5.0,
    x_2: 3.3,
    x_3: 5.28,
    x_4: 1.76,
    y_1: 3.3,
    y_2: 3.3,
    y_3: 1.76,
  };
  const TEMPLATE_NET_X = [-5.8, -2.5, 2.5, 5.8];
  const TEMPLATE_NET_Y = [-4.95, -1.65, 1.65, 4.95];
  const TEMPLATE_DOOR = () =>
    makeDecorItem('maindoor', BAY, 'main', {
      doorFrame_width_per: 0.6,
      doorFrame_height: 2.455,
      topwin_height: 0.35,
      door_num: 2,
      door_ding_num: 5,
      wall_span: 0,
    });

  const fakeLeafScene = (name = '板门门扇'): Group => {
    const g = new Group();
    const mesh = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial());
    mesh.name = name;
    g.add(mesh);
    return g;
  };

  it('planDecor：2 扇 + 5 路门钉输出资产放置；铰链在 ACA 真实侧（里侧半厚）；缩放为 1', () => {
    const plan = planDecor(TEMPLATE_B, 5.0, TEMPLATE_DOOR());
    const leaves = plan.groups.filter((g) => g.name.startsWith('板门门扇.'));
    expect(leaves).toHaveLength(2);
    const [a0, a1] = [leaves[0].leafAsset!, leaves[1].leafAsset!];
    expect(a0).toBeDefined();
    expect(a1).toBeDefined();
    expect(a0.key).toBe('doorMainLeaf');
    expect(a1.key).toBe('doorMainLeafMirror');

    // ACA 真实门扇：门轴 x = 1.33872，挂在槛框里侧半厚（本程序开间局部 +Y 朝外 → 门轴 y = −doorY =
    // −0.09984）；门轴中心离台明面 1.5346。程序化盒体与资产共用同一个 metrics.doorY
    const pd = 0.384;
    const hingeX = 2.5392 / 2 + (0.22 * pd) / 2 + 0.07 * pd;
    const doorY = (0.3 * pd) / 2 + (0.22 * pd) / 2;
    const leafH = 2.4548 + 0.07 * pd * 2;
    const doorZ = leafH / 2 + 0.8 * pd - 0.07 * pd;
    expect(a0.pivot[0]).toBeCloseTo(hingeX, 6);
    expect(a1.pivot[0]).toBeCloseTo(-hingeX, 6);
    expect(a0.pivot[1]).toBeCloseTo(-doorY, 6);
    expect(a1.pivot[1]).toBeCloseTo(-doorY, 6);
    expect(a0.offset[0]).toBe(0);
    expect(a0.offset[1]).toBeCloseTo(doorZ, 6);
    expect(a0.offset[2]).toBe(0);
    // 模板参数 = 导出时参数 → 三轴缩放都为 1
    expect(a0.scale[0]).toBeCloseTo(1, 6);
    expect(a0.scale[1]).toBeCloseTo(1, 6);
    expect(a0.scale[2]).toBeCloseTo(1, 6);
    expect(a1.scale).toEqual(a0.scale);
    // 程序化盒体路径与资产路径的铰链线重合（同一个 doorY，里侧半厚）
    expect(leaves[0].opening!.pivot[1]).toBeCloseTo(a0.pivot[1], 9);
    expect(leaves[1].opening!.pivot[1]).toBeCloseTo(a1.pivot[1], 9);
    // 向内开的符号（左右扇相反：左扇 −1 / 右扇 +1）
    expect(leaves[0].opening!.sign).toBe(-1);
    expect(leaves[1].opening!.sign).toBe(1);
  });

  it('4 扇板门 / 门钉路数非 5 时不走资产（ACA 4 扇为无门钉窄扇）', () => {
    const four = planDecor(
      TEMPLATE_B,
      5.0,
      makeDecorItem('maindoor', BAY, 'main', { door_num: 4 }),
    );
    for (const g of four.groups.filter((g) => g.name.startsWith('板门门扇.'))) {
      expect(g.leafAsset).toBeUndefined();
    }
    const ding0 = planDecor(
      TEMPLATE_B,
      5.0,
      makeDecorItem('maindoor', BAY, 'main', { door_ding_num: 0 }),
    );
    for (const g of ding0.groups.filter((g) => g.name.startsWith('板门门扇.'))) {
      expect(g.leafAsset).toBeUndefined();
    }
  });

  it('buildDecorations：资产就绪时挂 GLB 克隆（原点在门轴、世界位置 = ACA 真实铰链），缺失时回退盒体', () => {
    const item = TEMPLATE_DOOR();
    const leaf = fakeLeafScene();
    const root = buildDecorations({
      b: TEMPLATE_B,
      netX: TEMPLATE_NET_X,
      netY: TEMPLATE_NET_Y,
      items: [item],
      assets: { doorMainLeaf: leaf, doorMainLeafMirror: leaf },
    });
    const decor = root.children[0] as Group;
    root.updateMatrixWorld(true);
    const p0 = decor.getObjectByName('板门门扇.0') as Group;
    const p1 = decor.getObjectByName('板门门扇.1') as Group;
    expect(p0).toBeDefined();
    expect(p1).toBeDefined();
    expect(p0.userData.doorId).toBe(item.id);
    expect(p0.rotation.y).toBe(0);
    expect(p0.getObjectByName('门扇.0')).toBeUndefined();
    expect(p0.getObjectByName('门轴.0')).toBeUndefined();

    const model0 = p0.getObjectByName('门扇模型') as Object3D;
    const model1 = p1.getObjectByName('门扇模型') as Object3D;
    expect(model0).toBeDefined();
    expect(model1).toBeDefined();
    // 资产贴在 pivot 原点（门轴中心）正上方
    expect(model0.position.z).toBeCloseTo(0, 9);
    expect(model0.position.x).toBeCloseTo(0, 9);
    expect(model0.position.y).toBeCloseTo(1.5346, 4);
    // 两扇世界位置 = ACA 真实门轴位置（世界 x ∓1.3387，世界进深 −4.8502）
    const w0 = model0.getWorldPosition(new Vector3());
    const w1 = model1.getWorldPosition(new Vector3());
    expect(w0.x).toBeCloseTo(-1.33872, 3);
    expect(w0.z).toBeCloseTo(-4.85016, 3);
    expect(w1.x).toBeCloseTo(1.33872, 3);
    expect(w1.z).toBeCloseTo(-4.85016, 3);

    // 资产缺失（GLB 未就绪）→ 退回程序化盒体，位置与原来一致
    const fallback = buildDecorations({
      b: TEMPLATE_B,
      netX: TEMPLATE_NET_X,
      netY: TEMPLATE_NET_Y,
      items: [item],
    });
    const fp = (fallback.children[0] as Group).getObjectByName('板门门扇.0') as Group;
    expect(fp.getObjectByName('门扇.0')).toBeDefined();
    expect(fp.getObjectByName('门扇模型')).toBeUndefined();
    // 回退盒体的铰链 / 门板中心与资产完全同一条门轴线（不再差 0.09984）
    fallback.updateMatrixWorld(true);
    const fbPivotW = fp.getWorldPosition(new Vector3());
    const fbLeafW = (fp.getObjectByName('门扇.0') as Mesh).getWorldPosition(new Vector3());
    expect(fbPivotW.x).toBeCloseTo(w0.x, 3);
    expect(fbPivotW.z).toBeCloseTo(w0.z, 3);
    // 门板所在进深也重合（门扇盒体中心与 GLB 原点同一 z）
    expect(fbLeafW.z).toBeCloseTo(w0.z, 3);
  });
});

describe('彩画样式（和玺彩画 0 / 酱油色 1 / 红漆无彩画 3）', () => {
  const matName = (root: Object3D, name: string): string => {
    const mesh = root.getObjectByName(name) as Mesh | undefined;
    expect(mesh, name).toBeDefined();
    return (mesh!.material as MeshStandardMaterial).name;
  };

  const geshanWithStyle = (paintStyle: number): Group => {
    const root = buildDecorations({
      b: { ...DEFAULT_BDATA, paint_style: paintStyle },
      netX: NET_X,
      netY: NET_Y,
      items: [makeDecorItem('geshan', BAY)],
    });
    return root.children[0] as Group;
  };

  const firstShanxinMaterial = (decor: Group): string => {
    let name = '';
    decor.traverse((o) => {
      if (name === '' && (o as Mesh).isMesh === true && o.name === '棂心') {
        name = ((o as Mesh).material as MeshStandardMaterial).name;
      }
    });
    return name;
  };

  it('样式 0 和玺彩画：框红漆、裙板/绦环板彩画、棂心三交六椀红', () => {
    const d = geshanWithStyle(0);
    expect(matName(d, '隔扇.边梃.左.0')).toContain('matcube-paint-Paint.Red.png');
    expect(matName(d, '隔扇.裙板.0')).toContain('paint-skirtpanel.jpg');
    expect(matName(d, '隔扇.绦环.0')).toContain('paint-bandpanel.jpg');
    expect(firstShanxinMaterial(d)).toContain('Paint.Lattice.Red.png');
  });

  it('样式 1 酱油色：框/裙板/绦环板/棂心全部改棕漆（无彩画）', () => {
    const d = geshanWithStyle(1);
    expect(matName(d, '隔扇.边梃.左.0')).toContain('matcube-paint-Paint.Brown.png');
    expect(matName(d, '隔扇.裙板.0')).toContain('matcube-paint-Paint.Brown.png');
    expect(matName(d, '隔扇.绦环.0')).toContain('matcube-paint-Paint.Brown.png');
    expect(firstShanxinMaterial(d)).toContain('Paint.Lattice.Brown.png');
  });

  it('样式 3 红漆无彩画：裙板/绦环板改红漆（不再贴彩画），棂心仍三交六椀红', () => {
    const d = geshanWithStyle(3);
    expect(matName(d, '隔扇.边梃.左.0')).toContain('matcube-paint-Paint.Red.png');
    expect(matName(d, '隔扇.裙板.0')).toContain('matcube-paint-Paint.Red.png');
    expect(matName(d, '隔扇.绦环.0')).toContain('matcube-paint-Paint.Red.png');
    expect(firstShanxinMaterial(d)).toContain('Paint.Lattice.Red.png');
  });

  // 带材质名的假 GLB（原扇/镜像扇同用；克隆后按名换材质）
  const fakeLeafWithMats = (): { scene: Group; panelMat: MeshStandardMaterial } => {
    const panelMat = Object.assign(new MeshStandardMaterial(), { name: 'Paint.Brown' });
    const goldMat = Object.assign(new MeshStandardMaterial(), { name: 'Paint.Gold' });
    const scene = new Group();
    const panel = new Mesh(new BoxGeometry(1, 1, 1), panelMat);
    panel.name = 'panel';
    const gold = new Mesh(new BoxGeometry(1, 1, 1), goldMat);
    gold.name = 'gold';
    scene.add(panel, gold);
    return { scene, panelMat };
  };

  const leafWithStyle = (paintStyle: number): { model: Object3D; panelMat: MeshStandardMaterial } => {
    const { scene, panelMat } = fakeLeafWithMats();
    const item = makeDecorItem('maindoor', BAY);
    const root = buildDecorations({
      b: { ...DEFAULT_BDATA, paint_style: paintStyle },
      netX: NET_X,
      netY: NET_Y,
      items: [item],
      assets: { doorMainLeaf: scene, doorMainLeafMirror: scene },
    });
    const decor = root.children[0] as Group;
    const model = decor.getObjectByName('门扇模型') as Object3D;
    expect(model).toBeDefined();
    return { model, panelMat };
  };

  it('板门扇 GLB（模板为酱油色）：样式 1 保留原棕漆，样式 0/3 门板换红漆、金钉不动', () => {
    for (const style of [0, 3]) {
      const { model } = leafWithStyle(style);
      const panel = model.getObjectByName('panel') as Mesh;
      const gold = model.getObjectByName('gold') as Mesh;
      expect((panel.material as MeshStandardMaterial).name).toContain('matcube-paint-Paint.Red.png');
      expect((gold.material as MeshStandardMaterial).name).toBe('Paint.Gold');
    }
    const { model, panelMat } = leafWithStyle(1);
    const panel = model.getObjectByName('panel') as Mesh;
    const gold = model.getObjectByName('gold') as Mesh;
    expect(panel.material).toBe(panelMat); // 保留 GLB 原棕漆材质
    expect((panel.material as MeshStandardMaterial).name).toBe('Paint.Brown');
    expect((gold.material as MeshStandardMaterial).name).toBe('Paint.Gold');
  });

  // 附件 GLB：一个网格用红漆 + 一个用金/绿等辅助材质（模拟 door-pin / railing-vase 原材质）
  const fakeAccessory = (): Group => {
    const scene = new Group();
    const red = new Mesh(new BoxGeometry(1, 1, 1), Object.assign(new MeshStandardMaterial(), { name: 'Paint.Red' }));
    red.name = 'red';
    const gold = new Mesh(new BoxGeometry(1, 1, 1), Object.assign(new MeshStandardMaterial(), { name: 'Paint.Gold' }));
    gold.name = 'gold';
    scene.add(red, gold);
    return scene;
  };

  const assetMatNames = (obj: Object3D | undefined): string[] => {
    const out: string[] = [];
    obj?.traverse((o) => {
      if ((o as Mesh).isMesh === true) out.push(((o as Mesh).material as MeshStandardMaterial).name);
    });
    return out;
  };

  it('门簪 / 望柱 / 净瓶 GLB：样式 0 保留原材质，样式 1 全棕，样式 3 整件红漆', () => {
    const pinScene = fakeAccessory();
    const pillarScene = fakeAccessory();
    const vaseScene = fakeAccessory();
    const build = (style: number): { pin?: Object3D; pillar?: Object3D; vase?: Object3D; nail?: Object3D } => {
      const root = buildDecorations({
        b: { ...DEFAULT_BDATA, paint_style: style },
        netX: NET_X,
        netY: NET_Y,
        items: [
          makeDecorItem('maindoor', BAY),
          makeDecorItem('railing', BAY_Y),
        ],
        assets: {
          doorPin: pinScene,
          railingPillar: pillarScene,
          railingVase: vaseScene,
          doorNail: fakeAccessory(),
        },
      });
      return {
        pin: root.getObjectByName('门簪.0'),
        pillar: root.getObjectByName('望柱.1'),
        vase: root.getObjectByName('净瓶.0'),
        nail: root.getObjectByName('门钉.0.0.0'),
      };
    };

    // 样式 0：门簪红+金、望柱红、净瓶红+金、门钉金（均保留 GLB 原样）
    const s0 = build(0);
    expect(assetMatNames(s0.pin)).toEqual(['Paint.Red', 'Paint.Gold']);
    expect(assetMatNames(s0.pillar)).toEqual(['Paint.Red', 'Paint.Gold']);
    expect(assetMatNames(s0.vase)).toEqual(['Paint.Red', 'Paint.Gold']);
    expect(assetMatNames(s0.nail)).toEqual(['Paint.Red', 'Paint.Gold']);

    // 样式 1：门簪/望柱/净瓶整件棕漆；金件不变
    const s1 = build(1);
    for (const o of [s1.pin, s1.pillar, s1.vase]) {
      expect(assetMatNames(o)).toEqual([
        'models/decor/tex/matcube-paint-Paint.Brown.png|#9c4030',
        'models/decor/tex/matcube-paint-Paint.Brown.png|#9c4030',
      ]);
    }
    expect(assetMatNames(s1.nail)).toEqual(['Paint.Red', 'Paint.Gold']);

    // 样式 3：门簪/净瓶整件红漆；望柱保留原红漆；金件不变
    const s3 = build(3);
    for (const o of [s3.pin, s3.vase]) {
      for (const n of assetMatNames(o)) expect(n).toContain('matcube-paint-Paint.Red.png');
    }
    expect(assetMatNames(s3.pillar)).toEqual(['Paint.Red', 'Paint.Gold']);
  });
});

describe('隔扇门真实 GLB 资产（geshan-leaf）与对齐后的程序化几何', () => {
  // 模板「硬山建筑」参数（导出隔扇门 GLB 的建筑）：开间 4.224、柱高 3.648、无小额枋、台明 0.73
  const HARD_B = {
    ...DEFAULT_BDATA,
    DK: 0.064,
    pillar_diameter: 0.384,
    pillar_height: 3.648,
    use_smallfang: false,
    platform_height: 0.73,
    x_rooms: 3,
    y_rooms: 1,
    x_1: 4.224,
    x_2: 4.224,
    x_3: 5.28,
    y_1: 5.8,
    y_2: 3.52,
    y_3: 1.76,
  };
  // 应用默认建筑参数（DEFAULT_BDATA：柱高 3.944、台明 0.8）+ 同柱网：
  // 隔扇扇高 3.0408 = 本次导出 geshan-leaf.glb 的基准高度（与用户 Blender 导出件同尺寸）
  const DEF_B = {
    ...DEFAULT_BDATA,
    DK: 0.064,
    pillar_diameter: 0.384,
    pillar_height: 3.944,
    use_smallfang: false,
    platform_height: 0.8,
    x_rooms: 3,
    y_rooms: 1,
    x_1: 4.224,
    x_2: 4.224,
    x_3: 5.28,
    y_1: 5.8,
    y_2: 3.52,
    y_3: 1.76,
  };
  const BAY_HARD = '1/0#2/0';
  const hardItem = (patch: Record<string, number> = {}) =>
    makeDecorItem('geshan', BAY_HARD, 'main', {
      doorFrame_width_per: 1,
      doorFrame_height: 2.765,
      topwin_height: 0,
      door_num: 4,
      gap_num: 5,
      ...patch,
    });

  /** 按导出 GLB 的实测局部包围盒造一个假资产（x 宽、y 高、z 厚，原点 = 门轴中心） */
  const fakeGeshanScene = (mirror: boolean, withMats = false): Group => {
    const g = new Group();
    if (withMats) {
      for (const name of ['Paint.Red', 'Paint.BandPanel', 'Paint.SkirtPanel', 'Paint.Lattice.Red']) {
        const m = new Mesh(
          new BoxGeometry(0.05, 0.05, 0.05),
          Object.assign(new MeshStandardMaterial(), { name }),
        );
        m.name = name;
        g.add(m);
      }
      return g;
    }
    // 实测 GLB bbox（DEFAULT_BDATA 导出件）：x 原扇 [−0.0384, 0.8056] / 镜像 [−0.8056, 0.0384]；
    // y 高 ±1.7224（含门轴上下伸出）；z 厚 [−0.0384, 0.1536]（门轴在 −0.0384..0.0384，扇框 0.0384..0.1536）
    const box = new Mesh(new BoxGeometry(0.844, 3.4448, 0.192), new MeshStandardMaterial());
    box.position.set(mirror ? -0.3836 : 0.3836, 0, 0.0576);
    box.name = 'fakeLeaf';
    g.add(box);
    return g;
  };

  it('planDecor：5 抹隔扇门一律走资产；默认建筑参数（扇 0.844×3.0408）缩放为 1', () => {
    const plan = planDecor(DEF_B, 4.224, hardItem());
    const leaves = plan.groups.filter((g) => g.name.startsWith('隔扇.'));
    expect(leaves).toHaveLength(4);
    // 中心 ±0.432 / ±1.296，门轴在扇框里侧（y = −0.096）→ 世界 pivot x 对称成对
    const xs = leaves.map((g) => g.opening!.pivot[0]);
    for (const [got, want] of xs.map((v, k) => [v, [-0.8156, 0.8156, -0.9124, 0.9124][k]] as const)) {
      expect(got).toBeCloseTo(want, 6);
    }
    for (const g of leaves) {
      expect(g.opening!.pivot[1]).toBeCloseTo(-0.096, 6);
      expect(g.leafAsset).toBeDefined();
      expect(g.leafAsset!.pivot).toEqual(g.opening!.pivot);
      expect(g.leafAsset!.offset[0]).toBe(0);
      // 门轴中心离台明面：geshanZ 1.8376 + menzhouZ(−0.01)
      expect(g.leafAsset!.offset[1]).toBeCloseTo(1.8276, 4);
      expect(g.leafAsset!.offset[2]).toBe(0);
      for (const s of g.leafAsset!.scale) expect(s).toBeCloseTo(1, 6);
    }
    // 内对外对方向相反：.0 原扇 / .1 镜像；.2 镜像 / .3 原扇
    expect(leaves.map((g) => g.leafAsset!.key)).toEqual([
      'geshanLeaf',
      'geshanLeafMirror',
      'geshanLeafMirror',
      'geshanLeaf',
    ]);
    // 左右对称开启符号
    expect(leaves.map((g) => g.opening!.sign)).toEqual([1, -1, -1, 1]);
  });

  it('非基准参数（硬山柱高 3.648）仍走资产，按扇高比例缩放；隔扇窗 6 扇 / 非 5 抹回退程序化', () => {
    // 柱高 3.648 → 扇高 2.7448，缩放 y = 2.7448 / 3.0408；x / z 仍为 1
    for (const g of planDecor(HARD_B, 4.224, hardItem()).groups) {
      if (!g.name.startsWith('隔扇.')) continue;
      expect(g.leafAsset).toBeDefined();
      expect(g.leafAsset!.scale[0]).toBeCloseTo(1, 6);
      expect(g.leafAsset!.scale[1]).toBeCloseTo(2.7448 / 3.0408, 5);
      expect(g.leafAsset!.scale[2]).toBeCloseTo(1, 6);
      expect(g.leafAsset!.offset[1]).toBeCloseTo(1.6796, 4);
    }
    // 开间更宽（扇更宽）→ 按扇宽 / 模数比例缩放
    const wide = planDecor(HARD_B, 4.928, hardItem()).groups.filter((g) => g.name.startsWith('隔扇.'));
    expect(wide.length).toBeGreaterThan(0);
    for (const g of wide) {
      expect(g.leafAsset).toBeDefined();
      expect(g.leafAsset!.scale[0]).toBeGreaterThan(1.05);
    }
    // 6 抹（部件序列不同）
    for (const g of planDecor(DEF_B, 4.224, hardItem({ gap_num: 6 })).groups) {
      if (g.name.startsWith('隔扇.')) expect(g.leafAsset).toBeUndefined();
    }
    // 2 抹
    for (const g of planDecor(DEF_B, 4.224, hardItem({ gap_num: 2 })).groups) {
      if (g.name.startsWith('隔扇.')) expect(g.leafAsset).toBeUndefined();
    }
    // 隔扇窗（type window）：4 扇 5 抹走隔扇窗扇 GLB（DEF_B 无小额枋 → 扇高 2.13168 按比例缩放）
    const winItem = (patch: Record<string, number> = {}) =>
      makeDecorItem('window', BAY_HARD, 'main', {
        doorFrame_width_per: 1,
        door_num: 4,
        gap_num: 5,
        ...patch,
      });
    const winLeaves = planDecor(DEF_B, 4.224, winItem()).groups.filter((g) =>
      g.name.startsWith('隔扇.'),
    );
    expect(winLeaves).toHaveLength(4);
    for (const g of winLeaves) {
      expect(g.leafAsset).toBeDefined();
      expect(g.leafAsset!.key === 'geshanWindowLeaf' || g.leafAsset!.key === 'geshanWindowLeafMirror').toBe(true);
      expect(g.leafAsset!.scale[0]).toBeCloseTo(1, 6);
      expect(g.leafAsset!.scale[1]).toBeCloseTo(2.13168 / 1.90128, 5);
      expect(g.leafAsset!.scale[2]).toBeCloseTo(1, 6);
    }
    // 隔扇窗 6 扇 / 非 5 抹（6 抹）回退程序化几何
    for (const g of planDecor(DEF_B, 4.224, winItem({ door_num: 6 })).groups) {
      if (g.name.startsWith('隔扇.')) expect(g.leafAsset).toBeUndefined();
    }
    for (const g of planDecor(DEF_B, 4.224, winItem({ gap_num: 6 })).groups) {
      if (g.name.startsWith('隔扇.')) expect(g.leafAsset).toBeUndefined();
    }
  });

  it('资产世界包围盒 = ACA 真实隔扇门扇（DEFAULT_BDATA 导出件，x/y/z 与实测逐轴一致）', () => {
    const item = hardItem();
    const leaf = fakeGeshanScene(false);
    const leafM = fakeGeshanScene(true);
    const root = buildDecorations({
      b: DEF_B,
      items: [item],
      assets: { geshanLeaf: leaf, geshanLeafMirror: leafM },
    });
    root.updateMatrixWorld(true);
    const decor = root.children[0] as Group;
    const bboxOf = (name: string): Box3 => {
      const obj = decor.getObjectByName(name) as Object3D;
      expect(obj, name).toBeDefined();
      return new Box3().setFromObject(obj);
    };
    // ACA 实测世界包围盒（台明面以上转成 y，进深 z 对齐）：4 扇依次
    const b0 = bboxOf('隔扇.0');
    expect(b0.min.x).toBeCloseTo(0.01, 3);
    expect(b0.max.x).toBeCloseTo(0.854, 3);
    expect(b0.min.y).toBeCloseTo(0.1052, 3);
    expect(b0.max.y).toBeCloseTo(3.55, 3);
    expect(b0.min.z).toBeCloseTo(-2.9576, 3);
    expect(b0.max.z).toBeCloseTo(-2.7656, 3);
    const b1 = bboxOf('隔扇.1');
    expect(b1.min.x).toBeCloseTo(-0.854, 3);
    expect(b1.max.x).toBeCloseTo(-0.01, 3);
    const b2 = bboxOf('隔扇.2');
    expect(b2.min.x).toBeCloseTo(0.874, 3);
    expect(b2.max.x).toBeCloseTo(1.718, 3);
    const b3 = bboxOf('隔扇.3');
    expect(b3.min.x).toBeCloseTo(-1.718, 3);
    expect(b3.max.x).toBeCloseTo(-0.874, 3);
    // pivot 世界位置 = ACA 真实门轴（台明上 1.8276、世界 z 为门轴世界坐标 −2.804）
    const p0 = decor.getObjectByName('隔扇.0')!.getWorldPosition(new Vector3());
    expect(p0.x).toBeCloseTo(0.8156, 4);
    expect(p0.z).toBeCloseTo(-2.804, 4);
  });

  it('隔扇门扇 GLB 按彩画样式换材质（红框/彩画/棕漆/红漆无彩画），不污染原资产', () => {
    const rolePart = (model: Object3D, name: string) =>
      (model.getObjectByName(name) as Mesh).material as MeshStandardMaterial;
    const build = (style: number): { model: Object3D; srcMat: MeshStandardMaterial } => {
      const scene = fakeGeshanScene(false, true);
      const srcMat = (scene.getObjectByName('Paint.Red') as Mesh).material as MeshStandardMaterial;
      const root = buildDecorations({
        b: { ...HARD_B, paint_style: style },
        items: [hardItem()],
        assets: { geshanLeaf: scene, geshanLeafMirror: scene },
      });
      const decor = root.children[0] as Group;
      const model = decor.getObjectByName('门扇模型') as Object3D;
      expect(model).toBeDefined();
      return { model, srcMat };
    };
    const s0 = build(0);
    expect((rolePart(s0.model, 'Paint.Red').name)).toContain('matcube-paint-Paint.Red.png');
    expect((rolePart(s0.model, 'Paint.BandPanel').name)).toContain('paint-bandpanel.jpg');
    expect((rolePart(s0.model, 'Paint.SkirtPanel').name)).toContain('paint-skirtpanel.jpg');
    expect((rolePart(s0.model, 'Paint.Lattice.Red').name)).toContain('Paint.Lattice.Red.png');
    const s1 = build(1);
    for (const n of ['Paint.Red', 'Paint.BandPanel', 'Paint.SkirtPanel']) {
      expect(rolePart(s1.model, n).name).toContain('matcube-paint-Paint.Brown.png');
    }
    expect(rolePart(s1.model, 'Paint.Lattice.Red').name).toContain('Paint.Lattice.Brown.png');
    const s3 = build(3);
    for (const n of ['Paint.Red', 'Paint.BandPanel', 'Paint.SkirtPanel']) {
      expect(rolePart(s3.model, n).name).toContain('matcube-paint-Paint.Red.png');
    }
    expect(rolePart(s3.model, 'Paint.Lattice.Red').name).toContain('Paint.Lattice.Red.png');
    // 模板资产本身的材质保持原样（克隆后换材质）
    expect(s0.srcMat.name).toBe('Paint.Red');
  });

  it('门枢（上楹/下楹）半六棱：直径平边贴槛里侧皮，弧顶朝屋里收窄', () => {
    const root = buildDecorations({ b: DEF_B, items: [hardItem()] });
    const decor = root.children[0] as Group;
    const lower = decor.getObjectByName('下槛') as Mesh;
    lower.geometry.computeBoundingBox();
    const kanInnerZ = lower.geometry.boundingBox!.min.z; // 下槛里侧皮 = −0.0576
    expect(kanInnerZ).toBeCloseTo(-0.0576, 4);
    for (const name of ['上楹.1', '上楹.-1', '下楹.1', '下楹.-1']) {
      const mesh = decor.getObjectByName(name) as Mesh | undefined;
      expect(mesh, name).toBeDefined();
      // 平边（直径）落在 loc.y：与下槛里侧皮齐平
      expect(mesh!.position.z).toBeCloseTo(kanInnerZ, 6);
      const pos = mesh!.geometry.getAttribute('position');
      let wide = 0;
      let narrow = 0;
      for (let i = 0; i < pos.count; i++) {
        const x = Math.abs(pos.getX(i));
        const z = pos.getZ(i); // 0 = 平边（贴槛），−0.10752 = 弧顶（屋里）
        if (Math.abs(z) < 1e-6) wide = Math.max(wide, x);
        if (z < -0.1) narrow = Math.max(narrow, x);
      }
      expect(wide, name).toBeCloseTo(0.21504, 4); // 全宽 1.12pd / 2
      expect(narrow, name).toBeLessThan(wide * 0.7); // 弧顶收窄（实测 ACA 约 0.166 / 0.418）
      // 整体在槛里侧（不出外皮）
      mesh!.geometry.computeBoundingBox();
      expect(mesh!.geometry.boundingBox!.max.z).toBeCloseTo(0, 6);
      expect(mesh!.geometry.boundingBox!.min.z).toBeCloseTo(-0.10752, 4);
    }
  });

  it('资产缺失时回退程序化几何：倒角盒 + 菱形仔边，世界包围盒与资产一致', () => {
    const item = hardItem();
    const root = buildDecorations({ b: HARD_B, items: [item] });
    root.updateMatrixWorld(true);
    const decor = root.children[0] as Group;
    // 边梃 / 抹头 / 裙板 / 绦环 都是 44 三角面倒角盒（132 非索引顶点）
    for (const name of ['隔扇.边梃.左.0', '隔扇.抹头.0', '隔扇.裙板.0', '隔扇.绦环.0']) {
      const mesh = decor.getObjectByName(name) as Mesh | undefined;
      expect(mesh, name).toBeDefined();
      expect((mesh!.geometry.getAttribute('position') as { count: number }).count, name).toBe(132);
    }
    // 裙板尺寸与 ACA 实测一致（含 0.02 外扩）
    const skirt = decor.getObjectByName('隔扇.裙板.0') as Mesh;
    skirt.geometry.computeBoundingBox();
    const size = skirt.geometry.boundingBox!.getSize(new Vector3());
    expect(size.x).toBeCloseTo(0.7104, 4);
    expect(size.z).toBeCloseTo(0.0384, 4);
    expect(size.y).toBeCloseTo(0.5035, 4);
    // 仔边为菱形（八角）截面框环（单一网格对象，不再是 4 个满厚方盒）
    const leaf0 = decor.getObjectByName('隔扇.0') as Group;
    expect(leaf0).toBeDefined();
    const zibian = leaf0.getObjectByName('仔边') as Mesh | undefined;
    expect(zibian).toBeDefined();
    expect(zibian!.name).toBe('仔边');
    expect(leaf0.getObjectByName('棂心')).toBeDefined();
    expect(leaf0.getObjectByName('仔边上')).toBeUndefined();
    // 逐扇世界包围盒 = ACA 真实 GLB
    const b0 = new Box3().setFromObject(decor.getObjectByName('隔扇.0') as Object3D);
    expect(b0.min.x).toBeCloseTo(0.01, 3);
    expect(b0.max.x).toBeCloseTo(0.854, 3);
    expect(b0.min.y).toBeCloseTo(0.1052, 3);
    expect(b0.max.y).toBeCloseTo(3.254, 3);
    expect(b0.min.z).toBeCloseTo(-2.9576, 3);
    expect(b0.max.z).toBeCloseTo(-2.7656, 3);
  });
});

describe('隔扇窗真实 GLB 资产（geshan-window-leaf）与对齐后的程序化几何', () => {
  // 模板「三间悬山」参数（DEFAULT_BDATA：柱高 3.944、小额枋制、台明 0.8）+ 同柱网：
  // 隔扇窗 4 抹无裙板、扇 0.844×1.90128、门轴总高 2.19008、风槛顶 1.06072
  const WIN_B = {
    ...DEFAULT_BDATA,
    DK: 0.064,
    pillar_diameter: 0.384,
    pillar_height: 3.944,
    use_smallfang: true,
    platform_height: 0.8,
    x_rooms: 3,
    y_rooms: 1,
    x_1: 4.224,
    x_2: 4.224,
    x_3: 5.28,
    y_1: 5.8,
    y_2: 3.52,
    y_3: 1.76,
  };
  const BAY_WIN = '1/0#2/0';
  const winItem = (patch: Record<string, number> = {}) =>
    makeDecorItem('window', BAY_WIN, 'main', {
      doorFrame_width_per: 1,
      door_num: 4,
      gap_num: 5,
      ...patch,
    });

  /** 按导出 GLB 的实测局部包围盒造一个假资产（x 宽、y 高、z 厚，原点 = 门轴中心） */
  const fakeWindowScene = (mirror: boolean, withMats = false): Group => {
    const g = new Group();
    if (withMats) {
      for (const name of ['Paint.Red', 'Paint.BandPanel', 'Paint.Lattice.Red']) {
        const m = new Mesh(
          new BoxGeometry(0.05, 0.05, 0.05),
          Object.assign(new MeshStandardMaterial(), { name }),
        );
        m.name = name;
        g.add(m);
      }
      return g;
    }
    // 实测 GLB bbox：x 原扇 [−0.0384, 0.8056] / 镜像 [−0.8056, 0.0384]；
    // y 高 ±1.09504（门轴上下伸出）；z 厚 [−0.0384, 0.1536]（门轴在 −0.0384..0.0384，扇框 0.0384..0.1536）
    const box = new Mesh(new BoxGeometry(0.844, 2.19008, 0.192), new MeshStandardMaterial());
    box.position.set(mirror ? -0.3836 : 0.3836, 0, 0.0576);
    box.name = 'fakeWindowLeaf';
    g.add(box);
    return g;
  };

  it('planDecor：4 扇 5 抹隔扇窗走资产，默认建筑扇 0.844×1.90128 缩放为 [1,1,1]', () => {
    const plan = planDecor(WIN_B, 4.224, winItem());
    const leaves = plan.groups.filter((g) => g.name.startsWith('隔扇.'));
    expect(leaves).toHaveLength(4);
    // 中心 ±0.432 / ±1.296；门轴在扇框里侧（y = −0.096）
    const xs = leaves.map((g) => g.opening!.pivot[0]);
    for (const [got, want] of xs.map(
      (v, k) => [v, [-0.8156, 0.8156, -0.9124, 0.9124][k]] as const,
    )) {
      expect(got).toBeCloseTo(want, 6);
    }
    for (const g of leaves) {
      expect(g.opening!.kind).toBe('window');
      expect(g.opening!.pivot[1]).toBeCloseTo(-0.096, 6);
      expect(g.leafAsset).toBeDefined();
      expect(g.leafAsset!.pivot).toEqual(g.opening!.pivot);
      // 门轴中心离台明面：2.07096（同 ACA 三间悬山实测）
      expect(g.leafAsset!.offset[0]).toBe(0);
      expect(g.leafAsset!.offset[1]).toBeCloseTo(2.07096, 5);
      expect(g.leafAsset!.offset[2]).toBe(0);
      for (const s of g.leafAsset!.scale) expect(s).toBeCloseTo(1, 6);
    }
    // 内对内左原扇 / 右镜像，外对相反
    expect(leaves.map((g) => g.leafAsset!.key)).toEqual([
      'geshanWindowLeaf',
      'geshanWindowLeafMirror',
      'geshanWindowLeafMirror',
      'geshanWindowLeaf',
    ]);
    expect(leaves.map((g) => g.opening!.sign)).toEqual([1, -1, -1, 1]);
  });

  it('隔扇窗 6 扇 / 非 5 抹回退程序化（6 抹按槛窗规则仍为 4 抹布局但不走资产）', () => {
    for (const g of planDecor(WIN_B, 4.224, winItem({ door_num: 6 })).groups) {
      if (g.name.startsWith('隔扇.')) expect(g.leafAsset).toBeUndefined();
    }
    for (const g of planDecor(WIN_B, 4.224, winItem({ gap_num: 6 })).groups) {
      if (g.name.startsWith('隔扇.')) expect(g.leafAsset).toBeUndefined();
    }
    // 隔扇门仍走门扇资产（不受隔扇窗规则影响）
    const door = planDecor(WIN_B, 4.224, makeDecorItem('geshan', BAY_WIN, 'main', {
      doorFrame_width_per: 1,
      doorFrame_height: 2.765,
      topwin_height: 0,
      door_num: 4,
      gap_num: 5,
    }));
    for (const g of door.groups) {
      if (!g.name.startsWith('隔扇.')) continue;
      expect(g.leafAsset).toBeDefined();
      expect(g.leafAsset!.key === 'geshanLeaf' || g.leafAsset!.key === 'geshanLeafMirror').toBe(true);
    }
  });

  it('资产世界包围盒 = ACA 真实隔扇窗扇（x/y/z 与实测逐轴一致）', () => {
    const item = winItem();
    const root = buildDecorations({
      b: WIN_B,
      items: [item],
      assets: {
        geshanWindowLeaf: fakeWindowScene(false),
        geshanWindowLeafMirror: fakeWindowScene(true),
      },
    });
    root.updateMatrixWorld(true);
    const decor = root.children[0] as Group;
    const bboxOf = (name: string): Box3 => {
      const obj = decor.getObjectByName(name) as Object3D;
      expect(obj, name).toBeDefined();
      return new Box3().setFromObject(obj);
    };
    // ACA 三间悬山实测：4 扇 x 范围与隔扇门同网（±[0.01,0.854]、±[0.874,1.718]）
    const b0 = bboxOf('隔扇.0');
    expect(b0.min.x).toBeCloseTo(0.01, 3);
    expect(b0.max.x).toBeCloseTo(0.854, 3);
    // 台明上 0.97592..3.166（门轴上下伸出；扇框本体 1.07272..2.974）
    expect(b0.min.y).toBeCloseTo(0.97592, 4);
    expect(b0.max.y).toBeCloseTo(3.166, 3);
    // 进深与隔扇门同槛框平面：世界 z −2.9576..−2.7656
    expect(b0.min.z).toBeCloseTo(-2.9576, 3);
    expect(b0.max.z).toBeCloseTo(-2.7656, 3);
    const b1 = bboxOf('隔扇.1');
    expect(b1.min.x).toBeCloseTo(-0.854, 3);
    expect(b1.max.x).toBeCloseTo(-0.01, 3);
    const b2 = bboxOf('隔扇.2');
    expect(b2.min.x).toBeCloseTo(0.874, 3);
    expect(b2.max.x).toBeCloseTo(1.718, 3);
    const b3 = bboxOf('隔扇.3');
    expect(b3.min.x).toBeCloseTo(-1.718, 3);
    expect(b3.max.x).toBeCloseTo(-0.874, 3);
    // pivot 世界位置 = ACA 真实门轴中心（台明上 2.07096、世界 z −2.804）
    const p0 = decor.getObjectByName('隔扇.0')!.getWorldPosition(new Vector3());
    expect(p0.x).toBeCloseTo(0.8156, 4);
    expect(p0.y).toBeCloseTo(0, 4);
    expect(p0.z).toBeCloseTo(-2.804, 4);
  });

  it('隔扇窗扇 GLB 按彩画样式换材质（红框/彩画绦环/棕漆/红漆无彩画），不污染原资产', () => {
    const rolePart = (model: Object3D, name: string) =>
      (model.getObjectByName(name) as Mesh).material as MeshStandardMaterial;
    const build = (style: number): { model: Object3D; srcMat: MeshStandardMaterial } => {
      const scene = fakeWindowScene(false, true);
      const srcMat = (scene.getObjectByName('Paint.Red') as Mesh).material as MeshStandardMaterial;
      const root = buildDecorations({
        b: { ...WIN_B, paint_style: style },
        items: [winItem()],
        assets: { geshanWindowLeaf: scene, geshanWindowLeafMirror: scene },
      });
      const decor = root.children[0] as Group;
      const model = decor.getObjectByName('门扇模型') as Object3D;
      expect(model).toBeDefined();
      return { model, srcMat };
    };
    const s0 = build(0);
    expect(rolePart(s0.model, 'Paint.Red').name).toContain('matcube-paint-Paint.Red.png');
    expect(rolePart(s0.model, 'Paint.BandPanel').name).toContain('paint-bandpanel.jpg');
    expect(rolePart(s0.model, 'Paint.Lattice.Red').name).toContain('Paint.Lattice.Red.png');
    const s1 = build(1);
    expect(rolePart(s1.model, 'Paint.Red').name).toContain('matcube-paint-Paint.Brown.png');
    expect(rolePart(s1.model, 'Paint.BandPanel').name).toContain('matcube-paint-Paint.Brown.png');
    expect(rolePart(s1.model, 'Paint.Lattice.Red').name).toContain('Paint.Lattice.Brown.png');
    const s3 = build(3);
    expect(rolePart(s3.model, 'Paint.Red').name).toContain('matcube-paint-Paint.Red.png');
    // 样式 3 红漆无彩画：绦环板改红漆（不画彩画）
    expect(rolePart(s3.model, 'Paint.BandPanel').name).toContain('matcube-paint-Paint.Red.png');
    expect(rolePart(s3.model, 'Paint.Lattice.Red').name).toContain('Paint.Lattice.Red.png');
    // 模板资产本身的材质保持原样（克隆后换材质）
    expect(s0.srcMat.name).toBe('Paint.Red');
  });

  it('资产缺失时回退程序化几何：4 抹无裙板 + 菱形仔边，世界包围盒与资产一致', () => {
    const root = buildDecorations({ b: WIN_B, items: [winItem()] });
    root.updateMatrixWorld(true);
    const decor = root.children[0] as Group;
    // 边梃 / 抹头 / 绦环 都是倒角盒；无裙板
    for (const name of ['隔扇.边梃.左.0', '隔扇.抹头.0', '隔扇.绦环.0']) {
      const mesh = decor.getObjectByName(name) as Mesh | undefined;
      expect(mesh, name).toBeDefined();
      expect((mesh!.geometry.getAttribute('position') as { count: number }).count, name).toBe(132);
    }
    expect(decor.getObjectByName('隔扇.裙板.0')).toBeUndefined();
    // 绦环板尺寸与 ACA 实测一致（含 0.02 外扩）：0.7104 × 0.0384 × 0.1736
    const ring = decor.getObjectByName('隔扇.绦环.0') as Mesh;
    ring.geometry.computeBoundingBox();
    const size = ring.geometry.boundingBox!.getSize(new Vector3());
    expect(size.x).toBeCloseTo(0.7104, 4);
    expect(size.z).toBeCloseTo(0.0384, 4);
    expect(size.y).toBeCloseTo(0.1736, 4);
    // 扇心：菱形仔边 + 棂心
    const leaf0 = decor.getObjectByName('隔扇.0') as Group;
    expect(leaf0).toBeDefined();
    expect(leaf0.getObjectByName('仔边')).toBeDefined();
    expect(leaf0.getObjectByName('棂心')).toBeDefined();
    // 逐扇世界包围盒 = ACA 真实 GLB：x [0.01, 0.854]、y [0.97592, 3.166]、z [−2.9576, −2.7656]
    const b0 = new Box3().setFromObject(leaf0);
    expect(b0.min.x).toBeCloseTo(0.01, 3);
    expect(b0.max.x).toBeCloseTo(0.854, 3);
    expect(b0.min.y).toBeCloseTo(0.97592, 4);
    expect(b0.max.y).toBeCloseTo(3.166, 3);
    expect(b0.min.z).toBeCloseTo(-2.9576, 3);
    expect(b0.max.z).toBeCloseTo(-2.7656, 3);
  });

  it('窗台三件（风槛 / 榻板 / 槛墙）倒角 + 逐面平面法线：非索引、同三角法线一致且朝外', () => {
    const root = buildDecorations({ b: WIN_B, items: [winItem()] });
    const decor = root.children[0] as Group;
    // 风槛：方盒倒角（chamferBox 132 顶点，非索引）
    const windMesh = decor.getObjectByName('风槛') as Mesh | undefined;
    expect(windMesh).toBeDefined();
    expect(windMesh!.geometry.index).toBeNull();
    expect((windMesh!.geometry.getAttribute('position') as { count: number }).count).toBe(132);
    // 榻板 / 槛墙：六棱柱倒角（内缩六边形 × 2 盖 + 6 侧 + 12 上下棱斜面 + 6 竖棱斜面 + 12 封角 = 68 三角）
    for (const name of ['榻板', '槛墙']) {
      const mesh = decor.getObjectByName(name) as Mesh | undefined;
      expect(mesh, name).toBeDefined();
      const geom = mesh!.geometry;
      // 非索引：每个三角独立顶点（不再跨面平均法线 → 平面不出现渐变「内凹」）
      expect(geom.index, name).toBeNull();
      const pos = geom.getAttribute('position') as {
        count: number;
        getX(i: number): number;
        getY(i: number): number;
        getZ(i: number): number;
      };
      const nor = geom.getAttribute('normal') as {
        getX(i: number): number;
        getY(i: number): number;
        getZ(i: number): number;
      };
      expect(pos.count, name).toBe(204); // 68 三角 × 3 顶点（倒角后比 20 三角多出斜面与封角）
      const dirs = new Set<string>();
      for (let t = 0; t < pos.count; t += 3) {
        const n0 = [nor.getX(t), nor.getY(t), nor.getZ(t)];
        for (let k = 1; k < 3; k++) {
          expect(nor.getX(t + k), `${name} 同面法线`).toBeCloseTo(n0[0], 6);
          expect(nor.getY(t + k), `${name} 同面法线`).toBeCloseTo(n0[1], 6);
          expect(nor.getZ(t + k), `${name} 同面法线`).toBeCloseTo(n0[2], 6);
        }
        // 六棱柱凸体中心在原点：面法线与面重心同向即朝外（绕序正确）
        const cx = (pos.getX(t) + pos.getX(t + 1) + pos.getX(t + 2)) / 3;
        const cy = (pos.getY(t) + pos.getY(t + 1) + pos.getY(t + 2)) / 3;
        const cz = (pos.getZ(t) + pos.getZ(t + 1) + pos.getZ(t + 2)) / 3;
        expect(n0[0] * cx + n0[1] * cy + n0[2] * cz, `${name} 法线朝外`).toBeGreaterThan(0);
        dirs.add(`${n0[0].toFixed(2)}|${n0[1].toFixed(2)}|${n0[2].toFixed(2)}`);
      }
      // 主面 + 斜面各朝向独立（6 侧 + 2 盖 + 12 上下棱斜面 + 6 竖棱斜面 + 12 封角 = 38 个朝向）
      expect(dirs.size, `${name} 各面独立法线`).toBe(38);
    }
  });
});

describe('资产常量', () => {
  it('13 个 GLB + 已导出的贴图都在资产 URL 表内', () => {
    expect(DECOR_ASSET_URLS).toHaveLength(13);
    expect(DECOR_TEXTURE_URLS.length).toBeGreaterThanOrEqual(10);
    for (const url of [...DECOR_ASSET_URLS, ...DECOR_TEXTURE_URLS]) {
      expect(url).toMatch(/^\.?\/?models\/decor\//);
    }
  });
});

describe('装修贴图生效（格心镂空 + 裙板 / 绦环板彩画 + GLB 材质 UV 约定）', () => {
  const textureMap = (): Map<string, Texture> => {
    const m = new Map<string, Texture>();
    for (const url of DECOR_TEXTURE_URLS) {
      m.set(url, Object.assign(new Texture(), { name: url }));
    }
    return m;
  };
  const geshanItem = () =>
    makeDecorItem('geshan', BAY, 'main', {
      doorFrame_width_per: 1,
      doorFrame_height: 2.765,
      topwin_height: 0,
      door_num: 4,
      gap_num: 5,
    });
  /** 假隔扇扇 GLB：4 个以材质名命名的子网格（模拟无内嵌贴图的导出件） */
  const fakeLeaf = (): Group => {
    const g = new Group();
    for (const name of ['Paint.Red', 'Paint.BandPanel', 'Paint.SkirtPanel', 'Paint.Lattice.Red']) {
      const mesh = new Mesh(
        new BoxGeometry(0.05, 0.05, 0.05),
        Object.assign(new MeshStandardMaterial(), { name }),
      );
      mesh.name = name;
      g.add(mesh);
    }
    return g;
  };

  it('DECOR_TEXTURE_URLS 与 materialFor 查表同键（assetUrl 解析后），BuildingOverlay 的 Map 才能命中贴图', () => {
    expect(DECOR_TEXTURE_URLS).toContain(assetUrl('models/decor/tex/paint-skirtpanel.jpg'));
    expect(DECOR_TEXTURE_URLS).toContain(assetUrl('models/decor/tex/paint-bandpanel.jpg'));
    expect(DECOR_TEXTURE_URLS).toContain(
      assetUrl('models/decor/tex/paint-latticepanel-Paint.Lattice.Red.png'),
    );
    // 全部都是可请求 URL（与 BuildingOverlay 构造的 Map key 完全一致）
    for (const url of DECOR_TEXTURE_URLS) {
      expect(url).toBe(assetUrl(url.replace(/^(?:\.\/|\/)+/, '')));
    }
  });

  it('程序化隔扇：裙板 / 绦环板挂彩画贴图（不再纯色）；棂心镂空 + 按尺寸平铺 UV', () => {
    const root = buildDecorations({
      b: DEFAULT_BDATA,
      netX: NET_X,
      netY: NET_Y,
      items: [geshanItem()],
      assets: { textures: textureMap() },
    });
    const decor = root.children[0] as Group;
    const skirt = decor.getObjectByName('隔扇.裙板.0') as Mesh;
    const ring = decor.getObjectByName('隔扇.绦环.0') as Mesh;
    const cases = [
      [skirt, 'paint-skirtpanel.jpg'],
      [ring, 'paint-bandpanel.jpg'],
    ] as const;
    for (const [mesh, tex] of cases) {
      const mat = mesh.material as MeshStandardMaterial;
      expect(mat.map, tex).not.toBeNull();
      expect(mat.map!.name).toContain(tex);
      expect(mat.name).toContain(tex);
      // 程序化几何：three UV 约定（v=0 底部）→ 用 TextureLoader 默认 flipY=true 的贴图
      expect(mat.map!.flipY).toBe(true);
    }
    const heart = decor.getObjectByName('棂心') as Mesh;
    const heartMat = heart.material as MeshStandardMaterial;
    expect(heartMat.map).not.toBeNull();
    // 棂心贴图是 RGBA 透明三交六椀：alphaTest 镂空出格心形状
    expect(heartMat.alphaTest).toBeGreaterThan(0);
    expect(heartMat.map!.wrapS).toBe(RepeatWrapping);
    expect(heartMat.map!.wrapT).toBe(RepeatWrapping);
    // 棂心 UV 按物理尺寸平铺：重复次数 = 净尺寸 / 0.17344m（宽）、/ 0.1m（高），与 ACA GLB UV 密度一致
    const uv = heart.geometry.getAttribute('uv');
    const pos = heart.geometry.getAttribute('position');
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < uv.count; i += 1) {
      minU = Math.min(minU, uv.getX(i));
      maxU = Math.max(maxU, uv.getX(i));
      minV = Math.min(minV, uv.getY(i));
      maxV = Math.max(maxV, uv.getY(i));
      minX = Math.min(minX, pos.getX(i));
      maxX = Math.max(maxX, pos.getX(i));
      minY = Math.min(minY, pos.getY(i));
      maxY = Math.max(maxY, pos.getY(i));
    }
    // 重复次数 = 净尺寸 / 周期；面板中心对齐贴图单元中心 (0.5, 0.5)
    expect(maxU - minU).toBeCloseTo((maxX - minX) / 0.17344, 2);
    expect(maxV - minV).toBeCloseTo((maxY - minY) / 0.1, 2);
    expect((maxU + minU) / 2).toBeCloseTo(0.5, 6);
    expect((maxV + minV) / 2).toBeCloseTo(0.5, 6);
  });

  it('隔扇门扇 GLB 换材质：贴图按 glTF UV 约定（flipY=false + Repeat），棂心镂空；源资产材质不被改写', () => {
    const scene = fakeLeaf();
    const root = buildDecorations({
      b: DEFAULT_BDATA,
      netX: NET_X,
      netY: NET_Y,
      items: [geshanItem()],
      assets: { geshanLeaf: scene, geshanLeafMirror: scene, textures: textureMap() },
    });
    const decor = root.children[0] as Group;
    const model = decor.getObjectByName('门扇模型') as Object3D;
    expect(model).toBeDefined();
    const matOf = (name: string): MeshStandardMaterial =>
      (model.getObjectByName(name) as Mesh).material as MeshStandardMaterial;
    const band = matOf('Paint.BandPanel');
    expect(band.map).not.toBeNull();
    expect(band.map!.name).toContain('paint-bandpanel.jpg');
    expect(band.map!.flipY).toBe(false);
    expect(band.map!.wrapS).toBe(RepeatWrapping);
    const skirt = matOf('Paint.SkirtPanel');
    expect(skirt.map!.name).toContain('paint-skirtpanel.jpg');
    expect(skirt.map!.flipY).toBe(false);
    const lattice = matOf('Paint.Lattice.Red');
    expect(lattice.map).not.toBeNull();
    expect(lattice.alphaTest).toBeGreaterThan(0);
    expect(lattice.map!.flipY).toBe(false);
    // 源资产模板材质保持原样（无贴图），仅克隆体换材质
    const src = (scene.getObjectByName('Paint.Red') as Mesh).material as MeshStandardMaterial;
    expect(src.name).toBe('Paint.Red');
    expect(src.map).toBeNull();
  });

  it('板门扇 GLB 门板换材质也走 glTF UV 约定（flipY=false）', () => {
    const scene = new Group();
    const panel = new Mesh(
      new BoxGeometry(1, 1, 1),
      Object.assign(new MeshStandardMaterial(), { name: 'Paint.Brown' }),
    );
    scene.add(panel);
    const root = buildDecorations({
      b: { ...DEFAULT_BDATA, paint_style: 0 },
      netX: NET_X,
      netY: NET_Y,
      items: [makeDecorItem('maindoor', BAY)],
      assets: { doorMainLeaf: scene, doorMainLeafMirror: scene, textures: textureMap() },
    });
    const decor = root.children[0] as Group;
    const model = decor.getObjectByName('门扇模型') as Object3D;
    let mat: MeshStandardMaterial | null = null;
    model.traverse((o) => {
      if (mat === null && (o as Mesh).isMesh === true) {
        mat = (o as Mesh).material as MeshStandardMaterial;
      }
    });
    expect(mat).not.toBeNull();
    expect((mat as unknown as MeshStandardMaterial).name).toContain('matcube-paint-Paint.Red.png');
    expect((mat as unknown as MeshStandardMaterial).map!.flipY).toBe(false);
  });
});

describe('万字锦棂心 UV 平铺（座凳 / 支摘窗，ACA cubesize=0.25）', () => {
  /** 检查网格几何 UV：一个重复单元实际对应 0.25m × 0.25m */
  const expectWanTiled = (mesh: Mesh): void => {
    const uv = mesh.geometry.getAttribute('uv');
    const pos = mesh.geometry.getAttribute('position');
    const nor = mesh.geometry.getAttribute('normal');
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let xAtMaxU = 0;
    let yAtMaxV = 0;
    for (let i = 0; i < uv.count; i += 1) {
      const u = uv.getX(i);
      const v = uv.getY(i);
      minU = Math.min(minU, u);
      maxU = Math.max(maxU, u);
      minV = Math.min(minV, v);
      maxV = Math.max(maxV, v);
      minX = Math.min(minX, pos.getX(i));
      maxX = Math.max(maxX, pos.getX(i));
      minY = Math.min(minY, pos.getY(i));
      maxY = Math.max(maxY, pos.getY(i));
      // 只看前后大面（法线 ±z）：确认 U 随 +x、V 随 +y（不被 -z 面镜像）
      if (Math.abs(nor.getZ(i)) > 0.5 && Math.abs(u - maxU) < 1e-9) xAtMaxU = pos.getX(i);
      if (Math.abs(nor.getZ(i)) > 0.5 && Math.abs(v - maxV) < 1e-9) yAtMaxV = pos.getY(i);
    }
    // 物理周期 0.25m：整幅跨度 = 网格尺寸
    expect((maxU - minU) * 0.25).toBeCloseTo(maxX - minX, 4);
    expect((maxV - minV) * 0.25).toBeCloseTo(maxY - minY, 4);
    // 面板中心对齐贴图单元中心 (0.5, 0.5) → 完整万字居中不切半
    expect((maxU + minU) / 2).toBeCloseTo(0.5, 6);
    expect((maxV + minV) / 2).toBeCloseTo(0.5, 6);
    // 朝外一面不镜像：最大 U 在 +x 侧、最大 V 在 +y 侧
    expect(xAtMaxU).toBeGreaterThan(0);
    expect(yAtMaxV).toBeGreaterThan(0);
  };

  /** 几何三角形是否覆盖面板中心 (0,0)（平面 x-y）：实心方盒 true，环框 false */
  const coversCenter = (mesh: Mesh): boolean => {
    const pos = mesh.geometry.getAttribute('position');
    const inside = (a: [number, number], b: [number, number], c: [number, number]): boolean => {
      const d1 = (0 - b[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (0 - b[1]);
      const d2 = (0 - c[0]) * (b[1] - c[1]) - (b[0] - c[0]) * (0 - c[1]);
      const d3 = (0 - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (0 - a[1]);
      const neg = d1 < 0 || d2 < 0 || d3 < 0;
      const pos2 = d1 > 0 || d2 > 0 || d3 > 0;
      return !(neg && pos2);
    };
    for (let i = 0; i < pos.count; i += 3) {
      const a: [number, number] = [pos.getX(i), pos.getY(i)];
      const b: [number, number] = [pos.getX(i + 1), pos.getY(i + 1)];
      const c: [number, number] = [pos.getX(i + 2), pos.getY(i + 2)];
      if (inside(a, b, c)) return true;
    }
    return false;
  };

  it('坐凳牙子 / 楣子棂心：按 0.25m 重复平铺（ACA 坐凳 dx=2.22→du=8.88、dz=0.24→dv=0.96）', () => {
    const tex = new Map<string, Texture>();
    for (const url of DECOR_TEXTURE_URLS) {
      tex.set(url, Object.assign(new Texture(), { name: url }));
    }
    const root = buildDecorations({
      b: DEFAULT_BDATA,
      netX: NET_X,
      netY: NET_Y,
      items: [makeDecorItem('bench', BAY)],
      assets: { textures: tex },
    });
    const decor = root.children[0] as Group;
    for (const label of ['牙子', '楣子']) {
      for (const name of [`${label}仔边`, `${label}扇心仔边`]) {
        const mesh = decor.getObjectByName(name) as Mesh | undefined;
        expect(mesh, name).toBeDefined();
        // 仔边是环框（八角截面），中心无面 → 牙子/楣子中间是镂空
        expect(coversCenter(mesh!), name).toBe(false);
      }
      const mesh = decor.getObjectByName(`${label}棂心`) as Mesh | undefined;
      expect(mesh, `${label}棂心`).toBeDefined();
      expectWanTiled(mesh!);
      // 必须是按物理尺寸重复，而不是单幅拉伸：宽度 > 0.25 时 U 跨度应 > 1
      const uv = mesh!.geometry.getAttribute('uv');
      let minU = Infinity;
      let maxU = -Infinity;
      for (let i = 0; i < uv.count; i += 1) {
        minU = Math.min(minU, uv.getX(i));
        maxU = Math.max(maxU, uv.getX(i));
      }
      expect(maxU - minU, label).toBeGreaterThan(1);
      // 万字锦贴图透明镂空：alphaTest 0.5 + 重复寻址；且棂心前后没有任何实心挡板
      const mat = mesh!.material as MeshStandardMaterial;
      expect(mat.map, label).not.toBeNull();
      expect(mat.alphaTest, label).toBe(0.5);
      expect(mat.map!.wrapS, label).toBe(RepeatWrapping);
      expect(mat.map!.wrapT, label).toBe(RepeatWrapping);
    }
  });

  it('支摘窗四扇：双层仔边环（镂空）+ 棂心按 0.25m 重复平铺', () => {
    const tex = new Map<string, Texture>();
    for (const url of DECOR_TEXTURE_URLS) {
      tex.set(url, Object.assign(new Texture(), { name: url }));
    }
    const root = buildDecorations({
      b: DEFAULT_BDATA,
      netX: NET_X,
      netY: NET_Y,
      items: [makeDecorItem('flipwindow', BAY)],
      assets: { textures: tex },
    });
    const decor = root.children[0] as Group;
    for (const key of ['RD', 'LD', 'RU', 'LU']) {
      for (const name of [`仔边.${key}`, `扇心仔边.${key}`]) {
        const ring = decor.getObjectByName(name) as Mesh | undefined;
        expect(ring, name).toBeDefined();
        expect(coversCenter(ring!), name).toBe(false);
      }
      const mesh = decor.getObjectByName(`棂心.${key}`) as Mesh | undefined;
      expect(mesh, key).toBeDefined();
      expectWanTiled(mesh!);
      const mat = mesh!.material as MeshStandardMaterial;
      expect(mat.alphaTest, key).toBe(0.5);
      expect(mat.map, key).not.toBeNull();
      expect(mat.map!.wrapS, key).toBe(RepeatWrapping);
    }
  });
});

describe('墙体签尖斜收（ACA __drawWall 顶面挤出 y /= 2）', () => {
  it('底面与墙身同厚、顶面收为半厚；侧面斜抹且为平面法线、法线朝外', () => {
    const root = buildDecorations({
      b: DEFAULT_BDATA,
      netX: NET_X,
      netY: NET_Y,
      items: [makeDecorItem('wall', BAY)],
    });
    const decor = root.children[0] as Group;
    const tip = decor.getObjectByName('墙体签尖') as Mesh | undefined;
    const body = decor.getObjectByName('墙体上身') as Mesh | undefined;
    expect(tip).toBeDefined();
    expect(body).toBeDefined();
    const bpos = body!.geometry.getAttribute('position');
    let bodyMinZ = Infinity;
    let bodyMaxZ = -Infinity;
    for (let i = 0; i < bpos.count; i += 1) {
      bodyMinZ = Math.min(bodyMinZ, bpos.getZ(i));
      bodyMaxZ = Math.max(bodyMaxZ, bpos.getZ(i));
    }
    const wallDepth = bodyMaxZ - bodyMinZ;
    expect(wallDepth).toBeCloseTo(1.5 * DEFAULT_BDATA.pillar_diameter, 6);

    const geom = tip!.geometry;
    const pos = geom.getAttribute('position');
    const nor = geom.getAttribute('normal');
    let yMin = Infinity;
    let yMax = -Infinity;
    for (let i = 0; i < pos.count; i += 1) {
      yMin = Math.min(yMin, pos.getY(i));
      yMax = Math.max(yMax, pos.getY(i));
    }
    const ring = (top: boolean): { zMin: number; zMax: number; xMax: number } => {
      let zMin = Infinity;
      let zMax = -Infinity;
      let xMax = 0;
      for (let i = 0; i < pos.count; i += 1) {
        const y = pos.getY(i);
        const atRing = top ? Math.abs(y - yMax) < 1e-6 : Math.abs(y - yMin) < 1e-6;
        if (!atRing) continue;
        zMin = Math.min(zMin, pos.getZ(i));
        zMax = Math.max(zMax, pos.getZ(i));
        xMax = Math.max(xMax, Math.abs(pos.getX(i)));
      }
      return { zMin, zMax, xMax };
    };
    const bottom = ring(false);
    const top = ring(true);
    // 底面 = 墙身全厚（连续无台阶），顶面进深收为一半（斜抹收分）
    expect(bottom.zMax - bottom.zMin).toBeCloseTo(wallDepth, 6);
    expect(top.zMax - top.zMin).toBeCloseTo(wallDepth / 2, 6);
    // ACA 只压 y：顶面两端 x 不变（不是等比例缩小）
    expect(top.xMax).toBeCloseTo(bottom.xMax, 6);

    // 平面法线：每个三角三个顶点法线一致；每个面法线朝外
    expect(pos.count % 3).toBe(0);
    let slopedFaces = 0;
    for (let t = 0; t < pos.count; t += 3) {
      const n = [nor.getX(t), nor.getY(t), nor.getZ(t)];
      for (let k = 1; k < 3; k += 1) {
        expect(nor.getX(t + k)).toBeCloseTo(n[0], 6);
        expect(nor.getY(t + k)).toBeCloseTo(n[1], 6);
        expect(nor.getZ(t + k)).toBeCloseTo(n[2], 6);
      }
      const cx = (pos.getX(t) + pos.getX(t + 1) + pos.getX(t + 2)) / 3;
      const cy = (pos.getY(t) + pos.getY(t + 1) + pos.getY(t + 2)) / 3;
      const cz = (pos.getZ(t) + pos.getZ(t + 1) + pos.getZ(t + 2)) / 3;
      expect(n[0] * cx + n[1] * cy + n[2] * cz).toBeGreaterThan(0);
      // 侧面斜抹：法线同时带高度与进深分量（不是竖直面）
      if (Math.abs(n[1]) > 0.1 && Math.abs(n[2]) > 0.1) slopedFaces += 1;
    }
    expect(slopedFaces).toBeGreaterThan(0);
  });
});
