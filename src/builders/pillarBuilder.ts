/**
 * 结构支柱（Pillar）—— 原版「支柱」段迁移。
 *
 * 约定：
 * - 位置用世界平面坐标 x / z（注意不是高度）；
 * - 竖向：柱脚落在一层地面（跟地形起伏，由 groundAt 注入）或楼层基准面 +0.02，
 *   柱顶到该层天花板下 3cm（避免与楼板 / 天花板共面闪烁）；
 * - 圆柱用 CylinderGeometry(size/2, size/2, h, 16)，方柱用 BoxGeometry(size, h, size)。
 * - 纯函数：只读参数 / store，不操作 scene / DOM。
 */
import * as THREE from 'three';
import type { ColorValue, PillarType } from '../types';
import { PILLAR_TYPES } from '../types';
import { DEFAULT_WALL_COLOR, PILLAR_DEFAULT_SIZE } from '../serializer/defaults';
import { levelBaseY, normalizeLevel, resolveWallHeight, toColor } from './shared';

export const PILLAR_SIZE_DEFAULT = PILLAR_DEFAULT_SIZE;
/** 柱顶距天花板留的缝（米） */
const CEIL_GAP = 0.03;

export interface BuildPillarParams {
  x: number;
  z: number;
  level?: number;
  /** 截面边长 / 直径（米），默认 0.2 */
  size?: number;
  type?: PillarType;
  color?: ColorValue | null;
  /** 覆盖层高；缺省从 editor store 读取 */
  wallHeight?: number;
  /** 1 层地面采样（如地形 heightAt）；缺省平地 0 */
  groundAt?: (x: number, z: number) => number;
  visible?: boolean;
  id?: number;
}

/** 柱脚标高：一层跟地形（缺省平地 0），其余层踩在楼板面 +0.02 */
export function pillarBaseY(
  level: number,
  x: number,
  z: number,
  wallHeight: number,
  groundAt?: (x: number, z: number) => number,
): number {
  return level === 1 ? (groundAt ? groundAt(x, z) : 0) : levelBaseY(level, wallHeight) + 0.02;
}

/** 柱顶标高：层基准 + 层高 - 0.03（留 3cm 不顶到天花板） */
export function pillarTopY(level: number, wallHeight: number): number {
  return levelBaseY(level, wallHeight) + wallHeight - CEIL_GAP;
}

export function buildPillar(params: BuildPillarParams): THREE.Object3D {
  const g = new THREE.Group();
  g.name = 'pillar';

  const level = normalizeLevel(params.level);
  const wallHeight = resolveWallHeight(params.wallHeight);
  const { x, z } = params;
  const size =
    typeof params.size === 'number' && Number.isFinite(params.size) && params.size > 0
      ? params.size
      : PILLAR_SIZE_DEFAULT;
  const type: PillarType =
    params.type !== undefined && (PILLAR_TYPES as readonly string[]).includes(params.type)
      ? params.type
      : 'square';

  const baseY = pillarBaseY(level, x, z, wallHeight, params.groundAt);
  const topY = pillarTopY(level, wallHeight);
  const h = topY - baseY;
  if (!Number.isFinite(h) || h <= 0.1) {
    // 地形顶到天花板了，画出来只会是个负高盒子
    g.userData.pillarId = params.id;
    g.visible = params.visible !== false;
    return g;
  }

  const mat = new THREE.MeshStandardMaterial({
    color: toColor(params.color, DEFAULT_WALL_COLOR),
    roughness: 0.9,
    metalness: 0,
  });
  const geo =
    type === 'round'
      ? new THREE.CylinderGeometry(size / 2, size / 2, h, 16)
      : new THREE.BoxGeometry(size, h, size);

  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, baseY + h / 2, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.pillarPart = true;
  g.add(mesh);

  g.userData.pillarId = params.id;
  g.visible = params.visible !== false;
  return g;
}
