/**
 * 踏跺（命令式构建）—— 对应 Stage.tsx 的 `Steps` + `PrismMesh`（阶段 2 批 1 替换）
 * ---------------------------------------------------------------------------
 * spec：`getStepData(b, netX, netY)` 输出若干座踏跺（`StepUnit`）：
 *   · `boxes`  —— 每级踏步盒体（局部 Blender 轴序，z=0 为地面）
 *   · `prisms` —— 两侧垂带 / 象眼石三角棱柱（(y,z) 剖面沿 x 挤出）
 * 每座踏跺挂一个 `group name="step.<dir>"`：位置 = up(center)、绕 Y 的 yaw。
 *
 * 与 R3F 对照件逐项对齐：材质颜色 `#cdc4b0` / roughness 0.95、每个踏步与棱柱
 * 独立 mesh（name `step.box` / `step.prism`）、castShadow / receiveShadow、
 * 棱柱几何的 shape 点序 / 挤出参数 / 循环置换矩阵 / computeVertexNormals。
 */
import {
  BoxGeometry,
  ExtrudeGeometry,
  Group,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Shape,
} from 'three';
import { getFloorGrid, getStepData, type BData, type StepPrism } from '../../core/spec';
import { up } from '../geom';

/** 踏跺石材：比阶条石略暖，与方砖缦地区分 */
export const STEP_STONE = '#cdc4b0';

/**
 * 三角棱柱几何（垂带 / 象眼石）。
 *
 * 剖面定义在 Blender 的 (y, z) 平面、沿 x 挤出。three 的 ExtrudeGeometry
 * 把 shape 放在 XY 平面沿 +Z 挤出，所以 shape 点取 `(z, y)`：
 *   shape.x = Blender z → three y
 *   shape.y = Blender y → three z
 *   挤出方向          → three x
 * 置换 `(a, b, t) → (t, a, b)` 是循环置换（det=+1），法线不翻转，可用 FrontSide。
 * 点序要转成 shape 平面内的逆时针，否则端面法线朝内。
 */
export function prismGeometry(prism: StepPrism): ExtrudeGeometry {
  const pts = prism.pts.map(([y, z]) => [z, y] as [number, number]);
  let area = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    area += x1 * y2 - x2 * y1;
  }
  if (area < 0) pts.reverse();

  const shape = new Shape();
  pts.forEach(([a, b], i) => (i === 0 ? shape.moveTo(a, b) : shape.lineTo(a, b)));
  shape.closePath();
  const geo = new ExtrudeGeometry(shape, {
    depth: prism.width,
    bevelEnabled: false,
    curveSegments: 1,
  });
  geo.applyMatrix4(
    new Matrix4().set(0, 0, 1, prism.cx - prism.width / 2, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1),
  );
  geo.computeVertexNormals();
  return geo;
}

export interface StepsBuildInput {
  b: BData;
  /** 实测柱网（缺省由 getFloorGrid 计算） */
  netX?: readonly number[];
  netY?: readonly number[];
}

/** 构建全部踏跺：根 group 下每座踏跺一个 `step.<dir>` 子组 */
export function buildSteps({ b, netX, netY }: StepsBuildInput): Group {
  const grid = getFloorGrid(b);
  const nx = netX !== undefined ? [...netX] : grid.netX;
  const ny = netY !== undefined ? [...netY] : grid.netY;
  const units = getStepData(b, nx, ny);

  const root = new Group();
  root.name = 'steps';
  for (const u of units) {
    const unit = new Group();
    unit.name = `step.${u.dir}`;
    unit.position.set(...up(u.center[0], u.center[1], u.center[2]));
    unit.rotation.y = u.yaw;

    for (const bx of u.boxes) {
      const mesh = new Mesh(
        new BoxGeometry(bx.size[0], bx.size[2], bx.size[1]),
        new MeshStandardMaterial({ color: STEP_STONE, roughness: 0.95 }),
      );
      mesh.name = 'step.box';
      mesh.position.set(...up(bx.loc[0], bx.loc[1], bx.loc[2]));
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      unit.add(mesh);
    }
    for (const prism of u.prisms) {
      const mesh = new Mesh(
        prismGeometry(prism),
        new MeshStandardMaterial({ color: STEP_STONE, roughness: 0.95 }),
      );
      mesh.name = 'step.prism';
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      unit.add(mesh);
    }
    root.add(unit);
  }
  return root;
}
