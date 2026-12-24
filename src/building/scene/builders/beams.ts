/**
 * 梁架首层穿插枋（命令式构建）—— 对应 Stage.tsx 的 `Beams` / `Ties`（阶段 2 批 3 替换）
 * ---------------------------------------------------------------------------
 * 说明（见 Stage.tsx `Beams` 注释）：
 *   · `getBeamData` 的 `beams`（挑尖梁 / 抱头梁 / 通檐大梁）不在这里渲染 ——
 *     横梁全部由 `UpperFrame` 统一出（挑尖梁由柱头科资产自带）；
 *   · 这里只画 `ties`（穿插枋）：等截面直料，每根一个 mesh（name `tie.<id>`），
 *     位置 = 两端柱心中点（up），长度 = 柱心距 + 2 × `tieEndExtend(b)`，
 *     沿 x 走的靠绕 Y 转 90°；材质 `#2c5648` / roughness 0.75。
 */
import { BoxGeometry, Group, Mesh, MeshStandardMaterial } from 'three';
import { getBeamData, tieEndExtend, type BData, type BeamItem } from '../../core/spec';
import { up } from '../geom';

/** 梁架首层构件配色（`BeamMesh` 用；R3F 对照分支从 builders 导入） */
export const BEAM_COLOR: Record<BeamItem['kind'], string> = {
  // 挑尖梁本来就属于柱头科，跟着斗栱用青绿
  taojian: '#2f5d4a',
  // 抱头梁 / 通檐大梁：无斗栱时源码刷漆，这里用木色
  baotou: '#8a5a35',
  daliang: '#8a5a35',
  baotouliang: '#8a5a35',
  hengliang: '#8a5a35',
  caibujin: '#8a5a35',
};

/** 穿插枋配色 */
export const TIE_COLOR = '#2c5648';

export interface BeamsBuildInput {
  b: BData;
}

/** 构建穿插枋：根 group（beams）→ ties 子 group → 每根枋一个 mesh */
export function buildBeams({ b }: BeamsBuildInput): Group {
  const root = new Group();
  root.name = 'beams';
  const D = getBeamData(b);
  if (!D.beams.length && !D.ties.length) return root;

  const ext = tieEndExtend(b);
  const ties = new Group();
  ties.name = 'ties';
  for (const t of D.ties) {
    const dx = t.x1 - t.x0;
    const dy = t.y1 - t.y0;
    const len = Math.hypot(dx, dy) + ext * 2;
    const alongX = Math.abs(dx) > Math.abs(dy);
    const mesh = new Mesh(
      new BoxGeometry(t.w, t.h, len),
      new MeshStandardMaterial({ color: TIE_COLOR, roughness: 0.75 }),
    );
    mesh.name = `tie.${t.id}`;
    mesh.position.set(...up((t.x0 + t.x1) / 2, (t.y0 + t.y1) / 2, t.z));
    mesh.rotation.y = alongX ? Math.PI / 2 : 0;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    ties.add(mesh);
  }
  root.add(ties);
  return root;
}
