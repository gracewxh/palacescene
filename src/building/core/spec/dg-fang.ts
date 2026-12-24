/**
 * 斗栱层的「枋子」（正心枋 / 拽枋 / 挑檐枋 / 井口枋 / 栱垫板）
 * ---------------------------------------------------------------------------
 * 规则来源：`ACA-Builder-main/buildDougong.py`
 *   · `__buildDGFangbyBuilding:147-284` —— 通长枋（前后檐 + 四坡顶两山）
 *   · `__buildDGFangbyRoom:286-380`     —— 按间枋（只有栱垫板走这条）
 *   · `buildDougong:730-736`            —— 分派：名字含「栱垫板」→ 按间，其余按栋
 *
 * 尺寸来源（**不是**清式推导，是 `acaAssets.blend` 里柱头科的子对象实测）：
 *   `scripts/blender/probe-dg-fang.py` 逐档打印每个枋子的局部定位与截面，
 *   单位米、基准 DK=0.08。六档的「跳数不同 → 枋子条数不同」在表里直接摊平。
 *
 * 三条容易踩的点：
 *  1. 枋子的 z 是**相对柱顶**（斗栱根节点），源码 `zLoc = dgZ + loc.z·s_z`，
 *     也就是「平板枋顶 + 局部偏移」，不是相对斗栱底。
 *  2. 通长枋只画**一份再镜像**（`addModifierMirror` 的 Y 轴），所以前后檐各一根；
 *     这里直接展开成两根，并在 |y|≈0 时去重（源码镜像是把自己盖一份）。
 *  3. 出梢 `extendLength` 是**逐枋现算**的，因为只有 yLoc<0 的枋（挑檐/外拽）
 *     才在四坡顶转角处做二次出跳。
 */

import type { BData } from './bdata';
import { netXList, netYList } from './floor';
import { PINGBANFANG_H_DK, resolveDougong } from './dougong';
import { FOUR_SLOPE } from './dg-layout';

/** 桁檩出梢 = 4 DK × 2.6 = 10.4 DK（`const.py:220`） */
export const HENG_EXTEND_DK = 10.4;
/** 檐椽平出 = 14 DK（`const.py:242`），悬山斗栱层的出梢就取「2 椽径」= 28 DK */
export const YANCHUAN_EX_DK = 14;
/** 平坐扩展 7 DK、挂檐板厚 0.5 DK（`const.py:265-267`） */
const BALCONY_EXTENT_DK = 7;
const BALCONY_EAVE_Y_DK = 0.5;

/**
 * 枋子分类，只用于配色（源码走 `mat.paint` 的三套材质）：
 *  · fang      斗栱连接件（M_FANG_DGCONNECT，青绿）
 *  · tiaoyan   挑檐枋（M_FANG_TIAOYAN，工王云）
 *  · board     栱垫板（M_BOARD_DG / M_BOARD_DG_S）
 */
export type FangKind = 'fang' | 'tiaoyan' | 'board';

export interface FangTemplate {
  /** 源码对象名（去档位前缀），仅调试用 */
  name: string;
  kind: FangKind;
  /** 局部 y 偏移（米 @DK=0.08）：负 = 向外（挑檐侧），正 = 向内（室内侧） */
  y: number;
  /** 局部 z 偏移（米 @DK=0.08），相对**柱顶**（含平板枋抬升前的基准） */
  z: number;
  /** 截面：进深方向厚 */
  w: number;
  /** 截面：高 */
  h: number;
  /** true = 走 `__buildDGFangbyRoom`（按间拉伸），只有栱垫板 */
  perRoom?: boolean;
}

/**
 * 六档的枋子表（下标与 `DOUGONG_TABLE` 一致）
 *
 * 实测（`probe-dg-fang.py`，DK=0.08）：
 *  0 一斗三升  extend 0     → 2 件（挑檐枋落在正心线上，实际起正心枋作用）
 *  1 斗口单昂  extend 0.24  → 4 件（正心枋合并成一件，高 0.28）
 *  2 单翘单昂  extend 0.48  → 8 件（三根正心枋、内外拽枋各一）
 *  3 斗口重昂  extend 0.48  → 8 件（与 2 同）
 *  4 单翘重昂  extend 0.72  → 10 件（三跳：外拽/里拽各两根）
 *  5 宋-四铺作 extend 0.45  → 4 件（平棊枋 / 正心枋 / 牛脊枋 / 栱垫板）
 */
export const FANG_TABLE: readonly (readonly FangTemplate[])[] = [
  // 0 一斗三升
  [
    { name: '挑檐枋', kind: 'fang', y: 0, z: 0.336, w: 0.1, h: 0.16 },
    { name: '栱垫板', kind: 'board', y: 0, z: 0.128, w: 0.03, h: 0.256, perRoom: true },
  ],
  // 1 斗口单昂
  [
    { name: '井口枋', kind: 'fang', y: 0.24, z: 0.536, w: 0.1, h: 0.24 },
    { name: '挑檐枋', kind: 'tiaoyan', y: -0.24, z: 0.496, w: 0.1, h: 0.16 },
    { name: '正心枋', kind: 'fang', y: 0, z: 0.556, w: 0.1, h: 0.28 },
    { name: '栱垫板', kind: 'board', y: 0, z: 0.208, w: 0.03, h: 0.416, perRoom: true },
  ],
  // 2 单翘单昂
  [
    { name: '井口枋', kind: 'fang', y: 0.48, z: 0.856, w: 0.1, h: 0.24 },
    { name: '外拽枋', kind: 'fang', y: -0.24, z: 0.656, w: 0.1, h: 0.16 },
    { name: '挑檐枋', kind: 'tiaoyan', y: -0.48, z: 0.656, w: 0.1, h: 0.16 },
    { name: '正心枋.下', kind: 'fang', y: 0, z: 0.496, w: 0.1, h: 0.16 },
    { name: '正心枋.中', kind: 'fang', y: 0, z: 0.656, w: 0.1, h: 0.16 },
    { name: '正心枋.上', kind: 'fang', y: 0, z: 0.856, w: 0.1, h: 0.24 },
    { name: '里拽枋', kind: 'fang', y: 0.24, z: 0.656, w: 0.1, h: 0.16 },
    { name: '栱垫板', kind: 'board', y: 0, z: 0.208, w: 0.03, h: 0.416, perRoom: true },
  ],
  // 3 斗口重昂
  [
    { name: '井口枋', kind: 'fang', y: 0.48, z: 0.856, w: 0.1, h: 0.24 },
    { name: '外拽枋', kind: 'fang', y: -0.24, z: 0.656, w: 0.1, h: 0.16 },
    { name: '挑檐枋', kind: 'tiaoyan', y: -0.48, z: 0.656, w: 0.1, h: 0.16 },
    { name: '正心枋.下', kind: 'fang', y: 0, z: 0.496, w: 0.1, h: 0.16 },
    { name: '正心枋.中', kind: 'fang', y: 0, z: 0.656, w: 0.1, h: 0.16 },
    { name: '正心枋.上', kind: 'fang', y: 0, z: 0.856, w: 0.1, h: 0.24 },
    { name: '里拽枋', kind: 'fang', y: 0.24, z: 0.656, w: 0.1, h: 0.16 },
    { name: '栱垫板', kind: 'board', y: 0, z: 0.208, w: 0.03, h: 0.416, perRoom: true },
  ],
  // 4 单翘重昂
  [
    { name: '井口枋', kind: 'fang', y: 0.72, z: 0.976, w: 0.1, h: 0.16 },
    { name: '外拽枋.上', kind: 'fang', y: -0.48, z: 0.816, w: 0.1, h: 0.16 },
    { name: '外拽枋.下', kind: 'fang', y: -0.24, z: 0.656, w: 0.1, h: 0.16 },
    { name: '挑檐枋', kind: 'tiaoyan', y: -0.72, z: 0.816, w: 0.1, h: 0.16 },
    { name: '正心枋.下', kind: 'fang', y: 0, z: 0.496, w: 0.1, h: 0.16 },
    { name: '正心枋.中', kind: 'fang', y: 0, z: 0.656, w: 0.1, h: 0.16 },
    { name: '正心枋.上', kind: 'fang', y: 0, z: 0.816, w: 0.1, h: 0.16 },
    { name: '里拽枋.下', kind: 'fang', y: 0.24, z: 0.656, w: 0.1, h: 0.16 },
    { name: '里拽枋.上', kind: 'fang', y: 0.48, z: 0.816, w: 0.1, h: 0.16 },
    { name: '栱垫板', kind: 'board', y: 0, z: 0.208, w: 0.03, h: 0.416, perRoom: true },
  ],
  // 5 宋-四铺作（资产名「四铺作插昂.柱头」）
  [
    { name: '平棊枋', kind: 'fang', y: 0.45, z: 0.922, w: 0.15, h: 0.225 },
    { name: '正心枋', kind: 'fang', y: 0, z: 0.613, w: 0.06, h: 0.225 },
    { name: '牛脊枋', kind: 'fang', y: 0, z: 1.085, w: 0.15, h: 0.55 },
    { name: '栱垫板', kind: 'board', y: 0, z: 0.405, w: 0.02, h: 0.81, perRoom: true },
  ],
];

export interface DgFangItem {
  /** 调试用标识，如 `正心枋.上.front.e` */
  id: string;
  name: string;
  kind: FangKind;
  /** 中心（相对柱顶，Blender x=面阔 / y=进深 / z=高） */
  x: number;
  y: number;
  z: number;
  /** 沿局部 x 的长度 */
  len: number;
  /** 局部 y 厚 */
  w: number;
  /** 局部 z 高 */
  h: number;
  /** 绕 Z 转角：檐面 0，山面 π/2 */
  rz: number;
}

export interface DgFangLayout {
  items: DgFangItem[];
}

const EMPTY: DgFangLayout = { items: [] };

/**
 * 通长枋的出梢长度（`__buildDGFangbyBuilding:166-199`）
 *
 * @param yLoc 该枋的进深偏移（已乘 dg_scale[1]）
 */
export function fangExtendLength(b: BData, yLoc: number): number {
  const dk = b.DK;
  const roof = b.roof_style;
  const extend = resolveDougong(b).extend;
  let e = 0;
  // 悬山 / 悬山卷棚：统一出梢到 2 椽径（2025-01-03 改）
  if (roof === 3 || roof === 6) e += YANCHUAN_EX_DK * dk * 2;
  // 硬山：为承托斗栱做出梢
  if (roof === 4 || roof === 7) e += HENG_EXTEND_DK * dk;
  // 四坡顶：转角按 Y 向出跳
  if (FOUR_SLOPE.has(roof) && yLoc < 0) {
    e += Math.abs(yLoc) * 2;
    // 挑檐枋（yLoc + dg_extend ≈ 0）再做一次桁檩出梢
    if (yLoc + extend < 0.001) {
      e +=
        roof === 9 ? BALCONY_EXTENT_DK * dk * 2 - BALCONY_EAVE_Y_DK * dk * 4 : HENG_EXTEND_DK * dk;
    }
  }
  return e;
}

export function getDgFangData(b: BData): DgFangLayout {
  if (!b.use_dg) return EMPTY;

  const netX = netXList(b);
  const netY = netYList(b);
  if (netX.length < 2 || netY.length < 2) return EMPTY;

  const tpl = FANG_TABLE[b.dg_style] ?? FANG_TABLE[2];
  const s = b.dg_scale;
  const dgZ = b.use_pingbanfang ? PINGBANFANG_H_DK * b.DK : 0;
  const fourSlope = FOUR_SLOPE.has(b.roof_style);

  const xFirst = netX[0];
  const xLast = netX[netX.length - 1];
  const yFirst = netY[0];
  const xTotal = xLast - xFirst;
  const yTotal = Math.abs(netY[netY.length - 1] - yFirst);

  const items: DgFangItem[] = [];
  /** 同一根枋镜像到两侧：|pos| ≈ 0 时只画一次（源码镜像是叠一份到自身） */
  const pushMirror = (
    id: string,
    t: FangTemplate,
    pos: number,
    axis: 'x' | 'y',
    box: { x: number; y: number; len: number; w: number; h: number; rz: number },
  ) => {
    const sides: [string, number][] =
      Math.abs(pos) < 1e-9
        ? [['e', pos]]
        : [
            ['e', pos],
            ['w', -pos],
          ];
    for (const [suffix, sign] of sides) {
      items.push({
        id: `${id}.${axis}.${suffix}`,
        name: t.name,
        kind: t.kind,
        x: axis === 'y' ? box.x : sign,
        y: axis === 'y' ? sign : box.y,
        z: dgZ + t.z * s[2],
        len: box.len,
        w: t.w * s[1],
        h: t.h * s[2],
        rz: box.rz,
      });
    }
  };

  for (const t of tpl) {
    const yLoc = t.y * s[1];

    if (t.perRoom) {
      // ── 按间（栱垫板）：前后檐每间一根，四坡顶两山每进深间一根 ──────
      for (let n = 0; n < netX.length - 1; n++) {
        const len = Math.abs(netX[n + 1] - netX[n]);
        const cx = (netX[n + 1] + netX[n]) / 2;
        pushMirror(`${t.name}.front.${n}`, t, yFirst + yLoc, 'y', {
          x: cx,
          y: yFirst + yLoc,
          len,
          w: t.w * s[1],
          h: t.h * s[2],
          rz: 0,
        });
      }
      if (fourSlope) {
        for (let n = 0; n < netY.length - 1; n++) {
          const len = Math.abs(netY[n + 1] - netY[n]);
          const cy = (netY[n + 1] + netY[n]) / 2;
          // 源码用 loc.x（栱垫板为 0）→ x = net_x[0]
          pushMirror(`${t.name}.side.${n}`, t, xFirst, 'x', {
            x: xFirst,
            y: cy,
            len,
            w: t.w * s[1],
            h: t.h * s[2],
            rz: Math.PI / 2,
          });
        }
      }
      continue;
    }

    // ── 按栋（通长枋）：前后檐各一根，四坡顶两山各一根 ──────────────
    const ext = fangExtendLength(b, yLoc);
    pushMirror(`${t.name}.front`, t, yFirst + yLoc, 'y', {
      x: 0,
      y: yFirst + yLoc,
      len: xTotal + ext,
      w: t.w * s[1],
      h: t.h * s[2],
      rz: 0,
    });
    if (fourSlope) {
      pushMirror(`${t.name}.side`, t, xLast - yLoc, 'x', {
        x: xLast - yLoc,
        y: 0,
        len: yTotal + ext,
        w: t.w * s[1],
        h: t.h * s[2],
        rz: Math.PI / 2,
      });
    }
  }

  return { items };
}
