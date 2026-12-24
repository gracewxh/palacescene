/**
 * 上层梁架（命令式构建）—— 对应 Stage.tsx 的 `UpperFrame` / `BeamMesh` / `FrameBoxes`
 * （阶段 2 批 3 替换）
 * ---------------------------------------------------------------------------
 * 数据：`getUpperFrameData(b)` → `beams`（金梁 / 蜀柱梁等，断面按 `beamProfile`
 * 8 点挤出）+ `boxes`（蜀柱 / 角背 / 坨墩 / 太平梁 / 趴梁，盒体 + 镜像展开）。
 *
 * 与 R3F 对照件逐项对齐：
 *   · BeamMesh：`beamProfile(item)` → (z,u) shape → ExtrudeGeometry(depth=width,
 *     bevelEnabled=false, curveSegments=1) → 置换矩阵 → computeVertexNormals；
 *     每根梁一个 `group name="beam.<id>"`（position=up(x,y,z)、rotation.y=−rz），
 *     内挂 mesh（color=BEAM_COLOR[kind]、roughness 0.78）；
 *   · FrameBoxes：mirror[0]/mirror[1] 且坐标非零时对称展开；boxGeometry 轴序
 *     `[dim[0], dim[2], dim[1]]`（three y 是高、z 是进深）；**不消费 rotZ**；
 *     name `frame.<id>`、color=FRAME_BOX_COLOR[type]、roughness 0.82。
 */
import {
  BoxGeometry,
  ExtrudeGeometry,
  Group,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Shape,
  type BufferGeometry,
} from 'three';
import {
  beamProfile,
  getSupplementBaotouBeams,
  getUpperFrameData,
  type BData,
  type BeamItem,
  type DgMask,
  type FrameBoxItem,
} from '../../core/spec';
import { up } from '../geom';
import { BEAM_COLOR } from './beams';

/** 上层梁架的盒体构件配色（蜀柱 / 角背 / 趴梁 / 坨墩 / 太平梁） */
export const FRAME_BOX_COLOR: Record<FrameBoxItem['type'], string> = {
  shuzhu: '#8a5a35',
  jiaobei: '#7a5030',
  tuodun: '#8a5a35',
  safebeam: '#8a5a35',
  gabelbeam: '#8a5a35',
};

/** 梁断面挤出几何（对应 Stage.tsx `BeamMesh` 的 useMemo 主体） */
export function beamGeometry(item: BeamItem): BufferGeometry {
  const pts = beamProfile(item).map(([u, z]) => [z, u] as [number, number]);
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    area += x1 * y2 - x2 * y1;
  }
  if (area < 0) pts.reverse();

  const shape = new Shape();
  pts.forEach(([a, b], i) => (i === 0 ? shape.moveTo(a, b) : shape.lineTo(a, b)));
  shape.closePath();
  const g = new ExtrudeGeometry(shape, {
    depth: item.width,
    bevelEnabled: false,
    curveSegments: 1,
  });
  g.applyMatrix4(new Matrix4().set(0, 0, 1, -item.width / 2, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1));
  g.computeVertexNormals();
  return g;
}

export interface UpperFrameBuildInput {
  b: BData;
  /** 接缝隐藏的斗栱规则：柱头科被藏时补抱头梁，托住上层梁架 */
  hide?: DgMask | null;
  /** 接缝隐藏的柱位：同 hide，按 hidden_ids 的 pillar# 判定 */
  hiddenPillarPoints?: ReadonlySet<string>;
}

/** 构建上层梁架：根 group 下横梁子组（beam.<id>）与盒体子组（frameBoxes） */
export function buildUpperFrame({ b, hide, hiddenPillarPoints }: UpperFrameBuildInput): Group {
  const root = new Group();
  root.name = 'upperFrame';
  const D = getUpperFrameData(b);
  const beams = [...D.beams, ...getSupplementBaotouBeams(b, hide, hiddenPillarPoints)];
  if (!beams.length && !D.boxes.length) return root;

  for (const it of beams) {
    const group = new Group();
    group.name = `beam.${it.id}`;
    group.position.set(...up(it.x, it.y, it.z));
    group.rotation.y = -it.rz;
    const mesh = new Mesh(
      beamGeometry(it),
      new MeshStandardMaterial({ color: BEAM_COLOR[it.kind], roughness: 0.78 }),
    );
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    root.add(group);
  }

  const boxes = new Group();
  boxes.name = 'frameBoxes';
  for (const it of D.boxes) {
    // mirror 是源码相对梁架根节点的镜像标志；y=0 的脊部件不产生第二份
    const xs = it.mirror[0] && Math.abs(it.x) > 1e-9 ? [-Math.abs(it.x), Math.abs(it.x)] : [it.x];
    const ys = it.mirror[1] && Math.abs(it.y) > 1e-9 ? [-Math.abs(it.y), Math.abs(it.y)] : [it.y];
    for (const x of xs) {
      for (const y of ys) {
        // 不消费 it.rotZ：趴梁 dimensions[0] 已是面阔长度（见 Stage.tsx FrameBoxes 注释）
        const mesh = new Mesh(
          new BoxGeometry(it.dim[0], it.dim[2], it.dim[1]),
          new MeshStandardMaterial({ color: FRAME_BOX_COLOR[it.type], roughness: 0.82 }),
        );
        mesh.name = `frame.${it.id}`;
        mesh.position.set(...up(x, y, it.z));
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        boxes.add(mesh);
      }
    }
  }
  root.add(boxes);
  return root;
}
