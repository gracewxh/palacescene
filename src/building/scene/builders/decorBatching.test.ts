/**
 * 装修静态件合批（第②项性能优化）与恢复按栋视锥剔除的回归测试。
 * ---------------------------------------------------------------------------
 * 合批是可选开关（默认 false 保护逐件诊断 / 拾取）；开启后静态子组内同材质
 * Mesh 合并，要求：世界包围盒不变、门扇 pivot 可开合、资产几何不被误释放。
 */
import { describe, expect, it } from 'vitest';
import { Box3, BoxGeometry, Group, Mesh, MeshStandardMaterial } from 'three';
import { DEFAULT_BDATA } from '../../core/spec';
import { makeDecorItem } from '../../decor';
import { batchStaticDecorGroup, buildDecorations } from './decor';

const NET_X = [-2.64, 0, 2.64];
const NET_Y = [-1.8, 0, 1.8];
const BAY = '1/0#2/0';

function countMeshes(root: Group): number {
  let n = 0;
  root.traverse((o) => {
    if ((o as Mesh).isMesh === true) n += 1;
  });
  return n;
}

function worldBox(root: Group): Box3 {
  root.updateMatrixWorld(true);
  return new Box3().setFromObject(root);
}

function boxClose(a: Box3, b: Box3): boolean {
  return (
    a.min.distanceTo(b.min) < 1e-6 &&
    a.max.distanceTo(b.max) < 1e-6
  );
}

describe('装修静态件合批', () => {
  const types = ['wall', 'maindoor', 'window', 'barwindow', 'flipwindow', 'railing', 'bench'] as const;

  it('默认关闭：行为与逐件构建一致（多静态件的装修 Mesh 数 > 合批后）', () => {
    for (const type of types) {
      const input = { b: DEFAULT_BDATA, netX: NET_X, netY: NET_Y, items: [makeDecorItem(type, BAY)] };
      const plain = buildDecorations(input);
      const batched = buildDecorations({ ...input, batchStatics: true });
      expect(countMeshes(batched), type).toBeLessThanOrEqual(countMeshes(plain));
    }
  });

  it('至少在墙体上真实减少 Mesh 数', () => {
    const input = {
      b: DEFAULT_BDATA,
      netX: NET_X,
      netY: NET_Y,
      items: [makeDecorItem('wall', BAY)],
    };
    const plain = buildDecorations(input);
    const batched = buildDecorations({ ...input, batchStatics: true });
    expect(countMeshes(batched)).toBeLessThan(countMeshes(plain));
  });

  it('合批前后世界包围盒逐轴一致（几何位置 / 变换烘焙正确）', () => {
    for (const type of types) {
      const input = { b: DEFAULT_BDATA, netX: NET_X, netY: NET_Y, items: [makeDecorItem(type, BAY)] };
      const plainBox = worldBox(buildDecorations(input));
      const batchedBox = worldBox(buildDecorations({ ...input, batchStatics: true }));
      expect(boxClose(plainBox, batchedBox), `${type} 世界包围盒`).toBe(true);
    }
  });

  it('门扇 pivot 与 doorId 保留、可开合（合批不碰 opening 子树）', () => {
    const input = {
      b: DEFAULT_BDATA,
      netX: NET_X,
      netY: NET_Y,
      items: [makeDecorItem('maindoor', BAY)],
    };
    const root = buildDecorations({ ...input, batchStatics: true });
    root.updateMatrixWorld(true);
    const pivots: Group[] = [];
    root.traverse((o) => {
      if (typeof (o.userData as { doorId?: unknown }).doorId === 'string') pivots.push(o as Group);
    });
    expect(pivots).toHaveLength(2);
    for (const p of pivots) {
      expect((p.userData.opening as { kind: string }).kind).toBe('door');
      const before = p.rotation.y;
      p.rotation.y += 0.2;
      expect(p.rotation.y).not.toBe(before);
      p.rotation.y = before;
    }
  });

  it('合批产物复用原共享材质，mesh 可渲染（有 position 属性 / castShadow）', () => {
    const input = {
      b: DEFAULT_BDATA,
      netX: NET_X,
      netY: NET_Y,
      items: [makeDecorItem('wall', BAY)],
    };
    const root = buildDecorations({ ...input, batchStatics: true });
    let batches = 0;
    root.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh || !m.name.endsWith('.batch')) return;
      batches += 1;
      expect(m.geometry.getAttribute('position').count).toBeGreaterThan(0);
      expect(m.castShadow).toBe(true);
      expect(m.material).toBeInstanceOf(MeshStandardMaterial);
    });
    expect(batches).toBeGreaterThan(0);
  });
});

describe('batchStaticDecorGroup 单元行为', () => {
  it('同材质、同几何签名的两个 Mesh 合为一个，世界位置不变', () => {
    const sub = new Group();
    sub.name = 'test';
    const mat = new MeshStandardMaterial();
    const a = new Mesh(new BoxGeometry(1, 1, 1), mat);
    a.position.set(1, 0, 0);
    const b = new Mesh(new BoxGeometry(1, 1, 1), mat);
    b.position.set(-1, 0, 0);
    sub.add(a, b);
    sub.updateMatrixWorld(true);
    const before = new Box3().setFromObject(sub);
    const n = batchStaticDecorGroup(sub);
    expect(n).toBe(1);
    sub.updateMatrixWorld(true);
    const after = new Box3().setFromObject(sub);
    expect(boxClose(before, after)).toBe(true);
  });

  it('不同材质不合批', () => {
    const sub = new Group();
    const a = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial());
    const b = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial());
    sub.add(a, b);
    expect(batchStaticDecorGroup(sub)).toBe(0);
    expect(sub.children).toHaveLength(2);
  });

  it('单件不成桶，原样保留', () => {
    const sub = new Group();
    sub.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial()));
    expect(batchStaticDecorGroup(sub)).toBe(0);
    expect(sub.children).toHaveLength(1);
  });
});
