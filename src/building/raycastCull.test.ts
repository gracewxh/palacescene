/**
 * 古建射线空间粗筛单元测试：
 * - worldAabb：宽松盒必含真实几何（含旋转 / 位移）。
 * - cullRootsByRay：射线穿过的栋保留、不相交的剔除；空盒 / 算盒异常保留不漏命中。
 * - 关键不变量：粗筛后的求交结果与全量求交完全一致（命中对象 + 距离）。
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { cullRootsByRay, worldAabb } from './raycastCull';

function makeBuilding(x: number, z: number, size = 2): THREE.Group {
  const root = new THREE.Group();
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(size, 3, size),
    new THREE.MeshBasicMaterial(),
  );
  mesh.position.y = 1.5;
  mesh.name = 'body';
  root.add(mesh);
  root.position.set(x, 0, z);
  root.updateWorldMatrix(true, true);
  return root;
}

/** 从 (ox,oy,oz) 沿 dir 的射线；与全量求交对比时用同一条 THREE.Raycaster */
function raycasterAt(origin: [number, number, number], dir: [number, number, number]) {
  const rc = new THREE.Raycaster();
  rc.set(new THREE.Vector3(...origin), new THREE.Vector3(...dir).normalize());
  return rc;
}

describe('worldAabb / cullRootsByRay', () => {
  it('worldAabb：旋转 + 位移后的盒仍包住真实几何', () => {
    const root = makeBuilding(5, 5);
    root.rotation.y = Math.PI / 4;
    root.updateWorldMatrix(true, true);
    const box = worldAabb(root);
    expect(box.isEmpty()).toBe(false);
    // 几何在世界坐标里的每一点都落在盒内（盒由 boundingBox + 世界矩阵合成）
    const mesh = root.getObjectByName('body') as THREE.Mesh;
    mesh.updateWorldMatrix(true, false);
    const geoBox = mesh.geometry.boundingBox ?? (mesh.geometry.computeBoundingBox(), mesh.geometry.boundingBox!);
    for (const cx of [geoBox.min.x, geoBox.max.x]) {
      for (const cy of [geoBox.min.y, geoBox.max.y]) {
        for (const cz of [geoBox.min.z, geoBox.max.z]) {
          const p = new THREE.Vector3(cx, cy, cz).applyMatrix4(mesh.matrixWorld);
          expect(box.containsPoint(p)).toBe(true);
        }
      }
    }
  });

  it('cullRootsByRay：只保留射线穿过的栋，不相交的栋被剔除', () => {
    const near = makeBuilding(0, 0);
    const far = makeBuilding(30, 30);
    const rc = raycasterAt([0, 1.5, 10], [0, 0, -1]);
    const kept = cullRootsByRay([near, far], rc.ray);
    expect(kept).toContain(near);
    expect(kept).not.toContain(far);
  });

  it('cullRootsByRay：空盒 / 算盒失败的根保留，绝不漏命中', () => {
    const empty = new THREE.Group(); // 无子几何 → 空盒
    const rc = raycasterAt([0, 1.5, 10], [0, 0, -1]);
    expect(cullRootsByRay([empty], rc.ray)).toContain(empty);

    // 自定义 geometry 缺 computeBoundingBox 触发异常路径：仍保留
    const broken = new THREE.Group();
    const badMesh = new THREE.Mesh();
    Object.defineProperty(badMesh, 'geometry', {
      value: {
        boundingBox: null,
        computeBoundingBox() {
          throw new Error('bad geometry');
        },
      },
    });
    broken.add(badMesh);
    expect(cullRootsByRay([broken], rc.ray)).toContain(broken);
  });

  it('不变量：粗筛后求交命中对象与距离 = 全量求交（多栋、斜射线）', () => {
    const roots = [
      makeBuilding(0, 0),
      makeBuilding(12, 0),
      makeBuilding(-15, 8),
      makeBuilding(40, -20),
    ];
    const rc = raycasterAt([6, 2.2, 14], [-0.3, -0.1, -1]);
    const full = rc.intersectObjects(roots, true);
    const kept = cullRootsByRay(roots, rc.ray);
    const culled = rc.intersectObjects(kept, true);
    expect(culled.map((h) => h.object)).toEqual(full.map((h) => h.object));
    expect(culled.map((h) => h.distance)).toEqual(full.map((h) => h.distance));
    expect(kept.length).toBeLessThan(roots.length);
  });

  it('不变量：射线朝空处（无任何命中）时粗筛结果同样为空', () => {
    const roots = [makeBuilding(0, 0), makeBuilding(10, 0)];
    const rc = raycasterAt([0, 40, 0], [0, 1, 0]); // 朝天顶，打不到任何建筑
    expect(rc.intersectObjects(roots, true)).toHaveLength(0);
    const kept = cullRootsByRay(roots, rc.ray);
    expect(rc.intersectObjects(kept, true)).toHaveLength(0);
  });
});
