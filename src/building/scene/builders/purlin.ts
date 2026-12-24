/**
 * 檩条（命令式构建）—— 对应 Stage.tsx 的 `PurlinSolid`（阶段 2 批 5 替换）
 * ---------------------------------------------------------------------------
 * 数据：`getPurlinPos`（半边檩位剖面）→ 沿 X 通长圆檩（`purlin.glb` 资产）+
 * 金桁 / 脊桁下的垫板、枋盒体 + 脊檩上的伏脊木；庑殿 / 歇山 / 腰檐 / 勾连搭
 * 另有两山檐檩 / 正心桁（绕 Y 转 90°）。
 *
 * 与 R3F 对照件逐项对齐：
 *   · 圆檩：`buildSolidAsset`（`purlin.glb`，基准 2×0.321×0.321），
 *     dim = [len, 2r, 2r]、location = [x, z, y]（three → ACA 反解）、
 *     `extraRotY = π/2`（axis='y'）、name `purlin.${kind}.${i}`；
 *   · 垫板 / 枋：`BoxGeometry(size[0], size[1], size[2])`，位置已是 three 坐标，
 *     颜色 ban #b08a3f / fang #6d4b22、roughness 0.82、cast + receive shadow。
 */
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, type Object3D } from 'three';
import { assetUrl } from '../../assetUrl';
import { getPurlinPos, LR_STYLE_SET, type BData, type Vec3 } from '../../core/spec';
import { buildSolidAsset } from './solid';

export const PURLIN_URL = assetUrl('/models/solid/purlin.glb');
/** 资产原始尺寸（Stage.tsx `SOLID_ASSET_DIM.purlin`：长 2 × 径 0.321） */
export const PURLIN_BASE_DIM: [number, number, number] = [2, 0.321, 0.321];

export const PURLIN_RADIUS_DK = 2; // 直径 4DK
export const BAN_DROP_DK = 4;
export const FANG_DROP_DK = 7.8;
export const FUJIMU_RISE_DK = 3.5;

export const PURLIN_BOX_COLOR: Record<string, string> = {
  ban: '#b08a3f',
  fang: '#6d4b22',
};

export interface PurlinCyl {
  /** three 坐标 [x, y(高), z(进深)] */
  pos: [number, number, number];
  len: number;
  axis: 'x' | 'y';
  r: number;
  kind: string;
}

export interface PurlinBox {
  /** three 坐标 [x, y(高), z(进深)] */
  pos: [number, number, number];
  size: [number, number, number];
  kind: string;
}

export interface PurlinSolids {
  cyls: PurlinCyl[];
  boxes: PurlinBox[];
}

/** 檩位剖面 → 圆檩 / 垫板枋盒体（与 R3F PurlinSolid 的 useMemo 同口径） */
export function purlinSolids(b: BData, pts: readonly Vec3[]): PurlinSolids {
  const dk = b.DK;
  const r = PURLIN_RADIUS_DK * dk;
  const cyls: PurlinCyl[] = [];
  const boxes: PurlinBox[] = [];

  pts.forEach((p, i) => {
    const isRidge = Math.abs(p.y) < 1e-6;
    const half = Math.max(p.x, 0.1);
    // 前后坡各一根（脊只一根）
    for (const sy of isRidge ? [1] : [1, -1]) {
      const z = sy * p.y; // three 的 Z = Blender 进深 y
      const y = p.z; // three 的 Y = Blender 标高 z
      cyls.push({
        pos: [0, y, z],
        len: 2 * half,
        axis: 'x',
        r,
        kind: i === 0 ? 'tiao' : i === 1 ? 'zheng' : 'jin',
      });
      // 垫板 + 枋（金桁与脊桁有；挑檐桁/正心桁下方是斗栱/柱，不设）
      if (i >= 2) {
        boxes.push({
          pos: [0, y - BAN_DROP_DK * dk, z],
          size: [2 * half, 4 * dk, 1.5 * dk],
          kind: 'ban',
        });
        boxes.push({
          pos: [0, y - FANG_DROP_DK * dk, z],
          size: [2 * half, 3.6 * dk, 3 * dk],
          kind: 'fang',
        });
      }
    }
    // 伏脊木：脊檩正上方一根
    if (isRidge && i === pts.length - 1) {
      cyls.push({
        pos: [0, p.z + FUJIMU_RISE_DK * dk, 0],
        len: 2 * half,
        axis: 'x',
        r,
        kind: 'fujimu',
      });
    }
  });

  // 两山檐檩 / 正心桁：庑殿 / 歇山 / 腰檐 / 勾连搭
  if (LR_STYLE_SET.includes(b.roof_style) && pts.length >= 2) {
    for (const i of [0, 1]) {
      const p = pts[i];
      const x = Math.max(p.x, 0.1);
      const spanY = Math.max(p.y, 0.1);
      for (const sx of [1, -1]) {
        cyls.push({
          pos: [sx * x, p.z, 0],
          len: 2 * spanY,
          axis: 'y',
          r,
          kind: i === 0 ? 'tiao' : 'zheng',
        });
      }
    }
  }

  return { cyls, boxes };
}

export interface PurlinBuildInput {
  b: BData;
  /** 已算好的檩位剖面（省略则按 `getPurlinPos(b)` 现算） */
  pts?: readonly Vec3[];
  /** `purlin.glb` 资产场景；未就绪传 null（不出任何檩 / 盒体） */
  scene?: Object3D | null;
}

/** 檩条层（对应 Stage.tsx `<PurlinSolid>`）；资产未就绪返回空 group */
export function buildPurlin({ b, pts, scene }: PurlinBuildInput): Group {
  const root = new Group();
  root.name = 'purlin';
  if (!scene) return root;
  const { cyls, boxes } = purlinSolids(b, pts ?? getPurlinPos(b));

  cyls.forEach((c, i) => {
    const node = buildSolidAsset({
      scene,
      baseDim: PURLIN_BASE_DIM,
      // three 坐标 (x,y,z) 反解回 ACA (x=面阔, y=进深, z=标高)
      location: [c.pos[0], c.pos[2], c.pos[1]],
      dim: [c.len, 2 * c.r, 2 * c.r],
      extraRotY: c.axis === 'y' ? Math.PI / 2 : 0,
      name: `purlin.${c.kind}.${i}`,
    });
    if (node) root.add(node);
  });

  boxes.forEach((s, i) => {
    const mesh = new Mesh(
      new BoxGeometry(s.size[0], s.size[1], s.size[2]),
      new MeshStandardMaterial({
        color: PURLIN_BOX_COLOR[s.kind] ?? PURLIN_BOX_COLOR.ban,
        roughness: 0.82,
      }),
    );
    mesh.name = `purlin.box.${s.kind}.${i}`;
    mesh.position.set(s.pos[0], s.pos[1], s.pos[2]);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    root.add(mesh);
  });

  return root;
}
