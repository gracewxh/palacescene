/**
 * 平坐（命令式构建）—— 对应 Stage.tsx 的 `Pingzuo` / `RailingRunView`（阶段 2 批 4 替换）
 * ---------------------------------------------------------------------------
 * 数据：`getPingzuoData`（楼板 / 挂檐板 / 地栿盒体 + 每副栏杆构件清单）。
 * 只在 `roof_style === 9`（平坐）时由 Stage 挂载，根部相对 `roofOrigin`。
 *
 * 与 R3F 对照件逐项对齐：
 *   · 挂檐板（`eave_fb` / `eave_lr`）走 `guayanban.glb` 资产：dim 轴序按朝向交换，
 *     `eave_lr` 绕 Z 转 90°，`repeatX = 板长 / (图宽高比 × 板高)` 显式指定；
 *   · 楼板 / 地栿走方盒 `BoxGeometry(dim[0], dim[2], dim[1])`（three y 为高），
 *     颜色按 `PINGZUO_COLOR`，roughness 0.92；
 *   · 栏杆每副一个局部坐标 group（`up(location)`，绕 Y 转 `-rotation[2]`）：
 *     望柱 / 扶手 / 折柱 / 枋 / 牙子 / 绦环板为方盒（roughness 0.9，cast + receive），
 *     净瓶为细圆柱（上径 VASE_RADIUS、下径 ×1.35、粗糙度 0.85、只 castShadow）。
 */
import {
  BoxGeometry,
  CylinderGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  type Object3D,
} from 'three';
import { assetUrl } from '../../assetUrl';
import {
  getPingzuoData,
  type BData,
  type PingzuoBox,
  type RailingPart,
  type RailingRun,
} from '../../core/spec';
import { up } from '../geom';
import { buildSolidAsset } from './solid';

export const GUAYANBAN_URL = assetUrl('/models/solid/guayanban.glb');
/** 挂檐板资产原始尺寸（1×1×1 立方体，每面 UV 0..1） */
export const GUAYANBAN_BASE_DIM: [number, number, number] = [1, 1, 1];
/** 挂檐板贴图 `挂檐板.jpg` 的宽高比（1024×63） */
export const GUAYANBAN_ASPECT = 1024 / 63;

export const PINGZUO_COLOR: Record<string, string> = {
  floor: '#d3cab8',
  eave_fb: '#8a6446',
  eave_lr: '#8a6446',
  difu_fb: '#9c4030',
  difu_lr: '#9c4030',
};
export const RAILING_RED = '#9c4030';
export const RAILING_WOOD = '#c8a06a';
export const RAILING_VASE_COLOR = '#b0503a';
/** 净瓶半径（细圆柱近似；源码用 railing_vase 资产） */
export const VASE_RADIUS = 0.022;

export interface PingzuoBuildInput {
  b: BData;
  /** `guayanban.glb` 资产场景；未就绪传 null（挂檐板不产出，其余照常） */
  guayanban?: Object3D | null;
}

interface RailItem {
  key: string;
  loc: readonly [number, number, number];
  dim: readonly [number, number, number];
  color: string;
}

/** 一副栏杆的构件展开（望柱/扶手/枋 单件；折柱/净瓶/牙子/绦环 阵列） */
export function railingItems(run: RailingRun): RailItem[] {
  const out: RailItem[] = [];
  const colorOf = (p: RailingPart): string =>
    p.type === 'yazi' || p.type === 'taohuan'
      ? RAILING_WOOD
      : p.type === 'jingping'
        ? RAILING_VASE_COLOR
        : RAILING_RED;
  for (const p of run.parts) {
    const color = colorOf(p);
    if (p.loc) {
      out.push({
        key: `${p.type}.${out.length}`,
        loc: p.loc,
        dim: p.dim ?? [0.05, 0.05, p.vaseH ?? 0.3],
        color,
      });
    } else if (p.locFirst && p.count && p.offsetX) {
      for (let n = 0; n < p.count; n++) {
        out.push({
          key: `${p.type}.${n}`,
          loc: [p.locFirst[0] + n * p.offsetX, p.locFirst[1], p.locFirst[2]],
          dim: p.dim ?? [0.05, 0.05, p.vaseH ?? 0.3],
          color,
        });
      }
    }
  }
  return out;
}

/** 一副栏杆 → 局部坐标 group（原点在楼板面，+X 沿栏杆长度） */
export function buildRailingRun(run: RailingRun): Group {
  const root = new Group();
  root.name = `rail.${run.id}`;
  root.position.set(...up(run.location[0], run.location[1], run.location[2]));
  root.rotation.set(0, -run.rotation[2], 0);

  // 净瓶用圆柱：只要有带 vaseH 的净瓶件就全部净瓶走圆柱（与 R3F 判定同口径）
  const hasVase = run.parts.some((p) => p.type === 'jingping' && p.vaseH != null);
  for (const it of railingItems(run)) {
    const isVase = it.key.startsWith('jingping') && hasVase;
    if (isVase) {
      const mesh = new Mesh(
        new CylinderGeometry(VASE_RADIUS, VASE_RADIUS * 1.35, it.dim[2], 10),
        new MeshStandardMaterial({ color: it.color, roughness: 0.85 }),
      );
      mesh.name = `rail.${run.id}.${it.key}`;
      mesh.position.set(...up(it.loc[0], it.loc[1], it.loc[2]));
      mesh.castShadow = true;
      root.add(mesh);
    } else {
      const mesh = new Mesh(
        new BoxGeometry(it.dim[0], it.dim[2], it.dim[1]),
        new MeshStandardMaterial({ color: it.color, roughness: 0.9 }),
      );
      mesh.name = `rail.${run.id}.${it.key}`;
      mesh.position.set(...up(it.loc[0], it.loc[1], it.loc[2]));
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      root.add(mesh);
    }
  }
  return root;
}

/** 平坐单盒：挂檐板走资产，其余走方盒 */
function buildPingzuoBox(box: PingzuoBox, guayanban: Object3D | null | undefined): Object3D | null {
  if (box.kind === 'eave_fb' || box.kind === 'eave_lr') {
    const fb = box.kind === 'eave_fb';
    return buildSolidAsset({
      scene: guayanban ?? null,
      baseDim: GUAYANBAN_BASE_DIM,
      dim: fb ? [box.dim[0], box.dim[2], box.dim[1]] : [box.dim[1], box.dim[2], box.dim[0]],
      location: box.loc,
      rotation: fb ? [0, 0, 0] : [0, 0, Math.PI / 2],
      extraRotY: 0,
      name: box.kind,
      repeatX: (fb ? box.dim[0] : box.dim[1]) / (GUAYANBAN_ASPECT * box.dim[2]),
    });
  }
  const mesh = new Mesh(
    new BoxGeometry(box.dim[0], box.dim[2], box.dim[1]),
    new MeshStandardMaterial({
      color: PINGZUO_COLOR[box.kind] ?? '#b9ab92',
      roughness: 0.92,
    }),
  );
  mesh.name = `pingzuo.${box.kind}`;
  mesh.position.set(...up(box.loc[0], box.loc[1], box.loc[2]));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * 平坐（楼板 + 挂檐板 + 地栿 + 每副栏杆）。
 * 根 group 相对 `roofOrigin`，盒体 / 栏杆数据均为根局部坐标。
 */
export function buildPingzuo({ b, guayanban }: PingzuoBuildInput): Group {
  const root = new Group();
  root.name = 'pingzuo';
  const data = getPingzuoData(b);
  for (const box of data.boxes) {
    const node = buildPingzuoBox(box, guayanban);
    if (node) root.add(node);
  }
  for (const run of data.railings) root.add(buildRailingRun(run));
  return root;
}
