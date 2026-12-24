/**
 * 梁架第一层：挑尖梁 / 抱头梁 / 通檐大梁 + 穿插枋
 * ---------------------------------------------------------------------------
 * 规则来源：
 *   · 断面形状   `buildBeam.py:1574-1660 __drawBeam` —— 8 点闭合多段线，沿梁宽挤出
 *   · 支数与分派 `buildBeam.py:1209-1365 __buildBeam`（n=0 那一层）
 *   · 挑尖梁长度 `buildDougong.py:500-513`（柱头科自带梁，按廊步 / 通檐取长度）
 *   · 穿插枋     `buildFloor.py:414-550 __buildCCFang`
 *
 * 三处容易踩的点：
 *  1. **梁头上皮 = 桁中心**，不是桁底。`__drawBeam` 的注释写得清楚：
 *     「几何中心的Z=梁头上皮，即可直接与桁檩取相同的Z坐标」，p1 的局部 z 就是 0。
 *  2. 梁身比梁头**高** `offset`：`offset = 梁高 − 垫板高 − 桁半径`。梁头让开斗栱 /
 *     垫板，梁身顶上去兜住桁（桁椀）。所以断面不是「上下对称的矩形切角」。
 *  3. 45° 梁肩的水平投影不是 `offset` 本身，而是 `1.5·桁径 + offset`：
 *     源码 p5 = p4 + 1.5 桁径（水平），p6 = p5 + (offset, offset)（斜 45°）。
 *
 * 有斗栱时 n=0 的大梁**不做**（`dg_withbeam = true`，源码 `:1276-1281`），
 * 由柱头科的挑尖梁后尾连做。**挑尖梁的几何不在这里造**：它烘在柱头科资产里
 * （梁头压在斗栱顶上、桁椀在梁头里），拆出来就再也对不上。这里只算它的
 * 位置 / 朝向 / 梁尾长度（`tail`），渲染层按 `tail` 把资产里的梁尾顶点推到位。
 *
 * 所以 `kind === 'taojian'` 的 item 是**数据校验用**（支数、1:1、长度），
 * 不参与 `beamProfile` 挤出；`beamProfile` 只服务无斗栱的抱头梁 / 通檐大梁。
 */

import type { BData } from './bdata';
import { netXList, netYList, pillarOccupancy } from './floor';
import { getPurlinPos } from './purlin';
import { getDougongLayout } from './dg-layout';
import { HENG_EXTEND_DK } from './dg-fang';
import { PINGBANFANG_H_DK, resolveDougong, roofOrigin } from './dougong';

// ── 常数（`const.py:148-239`）─────────────────────────────────────────────
/** 梁高 1.4 PD */
export const BEAM_HEIGHT_PD = 1.4;
/** 梁厚 1.1 PD */
export const BEAM_DEPTH_PD = 1.1;
/** 正心桁直径 4 DK（= 垫板/桁半径的基准） */
export const HENG_COMMON_D_DK = 4;
/** 檐桁垫板高 4.8 DK（首层梁） */
export const BOARD_YANHENG_H_DK = 4.8;
/** 金桁 / 脊桁垫板高 4 DK（上层梁） */
export const BOARD_JINHENG_H_DK = 4;
/** 穿插枋高 4 DK */
export const CCFANG_H_DK = 4;
/** 穿插枋厚 3.2 DK */
export const CCFANG_Y_DK = 3.2;
/** 大额枋高 6 DK —— 穿插枋从柱头往下的落位量 */
export const EFANG_LARGE_H_DK = 6;
/** 穿插枋出梢 0.1 m（`buildFloor.py:539`，按 DK 缩放） */
export const CCFANG_EXTEND_M = 0.1;

export type BeamKind = 'taojian' | 'baotou' | 'daliang' | 'baotouliang' | 'hengliang' | 'caibujin';

/** 一根梁。几何在渲染侧按 `profile()` 挤出。 */
export interface BeamItem {
  /** 调试用唯一标识，如 `taojian.pillar.front.2.a` */
  id: string;
  kind: BeamKind;
  /** 梁头端的柱心（Blender x, y） */
  x: number;
  y: number;
  /** 走向：0 = 沿 +y 伸（前后檐），π/2 = 沿 +x 伸（两山） */
  rz: number;
  /** 梁头向室外的外伸（米） */
  head: number;
  /** 梁尾向室内的长度（米） */
  tail: number;
  /** 梁头上皮标高（**相对 roofOrigin**，米） */
  z: number;
  /** 梁宽（1.1 PD） */
  width: number;
  /** 梁全高（1.4 PD） */
  height: number;
  /** 梁头高度 = 桁半径 + 垫板高 */
  drop: number;
  /** 梁身比梁头高出多少（桁椀肩高） */
  offset: number;
  /** 45° 肩的水平投影 = 1.5 桁径 */
  shoulder: number;
}

/** 穿插枋（等截面直料） */
export interface TieItem {
  id: string;
  /** 起点柱心（檐柱） */
  x0: number;
  y0: number;
  /** 终点柱心（金柱） */
  x1: number;
  y1: number;
  /** 枋中心标高（相对 roofOrigin） */
  z: number;
  /** 截面：沿 x 的尺寸 */
  w: number;
  /** 截面：高 */
  h: number;
}

export interface BeamData {
  beams: BeamItem[];
  ties: TieItem[];
}

const EMPTY: BeamData = { beams: [], ties: [] };

/**
 * 断面轮廓（源码 `__drawBeam` 的 8 个点）。
 *
 * 局部坐标：`u` 沿梁长（0 = 梁头端柱心，+u 向室内），`z` 向上（0 = 梁头上皮）。
 * 返回点序为闭合多段线的顺序，**已保证不自交**（顺序与源码 p1..p8 一致）。
 */
export function beamProfile(it: BeamItem): [number, number][] {
  const u0 = -it.head;
  const u1 = it.tail;
  const d = it.drop;
  const o = it.offset;
  const s = it.shoulder;
  // 梁长太短时肩会互相吃掉 —— 按可用长度收缩肩宽（源码不处理，因为样本都够长）
  const room = Math.max(0, (u1 - u0) / 2 - 1e-6);
  const s2 = Math.min(s, room);
  const o2 = Math.min(o, Math.max(0, room - s2));
  return [
    [u0, 0],
    [u0, -d],
    [u1, -d],
    [u1, 0],
    [u1 - s2, 0],
    [u1 - s2 - o2, o2],
    [u0 + s2 + o2, o2],
    [u0 + s2, 0],
  ];
}

/** 梁架横梁的 x 位（源码 `__buildBeam:1236-1268` 的三条裁剪） */
export function beamXList(b: BData, pu: { x: number }[]): number[] {
  const netX = netXList(b);
  const dk = b.DK;
  const rs = b.roof_style;
  const out: number[] = [];
  const lastX = pu[pu.length - 1]?.x ?? Infinity;
  for (let x = 0; x < netX.length; x++) {
    const ax = Math.abs(netX[x]);
    // 庑殿 / 盝顶：不与脊槫相交的梁架不做（推山后屋面收进去了）
    if ((rs === 1 || rs === 9) && ax > lastX) continue;
    // 歇山：超过金槫交点的不做，但放过两端的排山梁架
    if (
      (rs === 2 || rs === 8) &&
      ax > lastX - HENG_EXTEND_DK * dk &&
      x !== 0 &&
      x !== netX.length - 1
    )
      continue;
    // 歇山八架过两椽：两端的第二榀不做（上面那层角梁已过两椽）
    if (
      rs === 2 &&
      b.rafter_count === 8 &&
      pu[2] &&
      ax > pu[2].x &&
      (x === 1 || x === netX.length - 2)
    )
      continue;
    out.push(netX[x]);
  }
  return out;
}

/**
 * 梁架第一层数据。
 *
 * @param b 该子建筑的 bdata（组合建筑用子建筑自己的）
 */
export function getBeamData(b: BData): BeamData {
  const netX = netXList(b);
  const netY = netYList(b);
  if (netX.length < 2 || netY.length < 2) return EMPTY;

  const dk = b.DK;
  const pd = 6 * dk; // 源码 const.PILLAR_D_EAVE = 6（檐柱直径按 DK 算）
  const pu = getPurlinPos(b);
  if (!pu.length) return EMPTY;

  // 有挑檐桁时梁头在挑檐桁，否则在正心桁（`buildBeam.py:1215-1218` 的 `del purlin_pos[0]`）
  const zBeam = pu[0].z;
  const width = BEAM_DEPTH_PD * pd;
  const height = BEAM_HEIGHT_PD * pd;

  const heng = HENG_COMMON_D_DK * dk;
  const boardH = BOARD_YANHENG_H_DK * dk;
  const drop = heng / 2 + boardH;
  const offset = Math.max(0, height - boardH - heng / 2);
  const shoulder = 1.5 * heng;

  const yHalf = Math.abs(netY[0]);
  const corridor = b.use_hallway && netY.length >= 3 ? Math.abs(netY[1] - netY[0]) : 0;

  const beams: BeamItem[] = [];
  const ties: TieItem[] = [];

  const make = (
    kind: BeamKind,
    id: string,
    x: number,
    y: number,
    rz: number,
    head: number,
    tail: number,
    z: number,
  ): BeamItem => ({
    id,
    kind,
    x,
    y,
    rz,
    head,
    tail,
    z,
    width,
    height,
    drop,
    offset,
    shoulder,
  });

  if (b.use_dg) {
    // ── 挑尖梁：每朵柱头科一根，长度由柱头科所属的那一面决定 ────────────
    const layout = getDougongLayout(b);
    for (const p of layout.items) {
      if (p.kind !== 'pillar') continue;
      const head = resolveDougong(b).extend + heng / 2;
      // 梁一律沿「局部 +u → 室内」摆，rz 是绕 Z 的转角：
      //   前后檐 y<0 → 0（+y 向内），y>0 → π；两山 x>0 → π/2（−x 向内），x<0 → −π/2
      // 不用 placement 的 rz，只借它区分檐面 / 山面（0 vs π/2）
      const rz = p.rz === 0 ? (p.y < 0 ? 0 : Math.PI) : p.x > 0 ? Math.PI / 2 : -Math.PI / 2;
      // tail 由 dg-layout 算好（廊间 = 廊步 − PD/4，通檐 = y_total/2）
      beams.push(make('taojian', `taojian.${p.id}`, p.x, p.y, rz, head, p.tail, zBeam));
    }
  } else {
    // ── 无斗栱：抱头梁（廊间）或通檐大梁 ────────────────────────────────
    const head = HENG_COMMON_D_DK * dk; // 梁头到檐檩外皮（L/2 = halfY + 4DK）
    const xs = beamXList(b, pu);
    if (corridor > 0) {
      const tail = corridor - pd / 4;
      for (const x of xs) {
        // 前后檐各一根（源码 bisect 后镜像）
        beams.push(make('baotou', `baotou.f.${x.toFixed(3)}`, x, -yHalf, 0, head, tail, zBeam));
        beams.push(
          make('baotou', `baotou.b.${x.toFixed(3)}`, x, yHalf, Math.PI, head, tail, zBeam),
        );
      }
    } else {
      // 通檐大梁：一根从 −(halfY+4DK) 到 +(halfY+4DK)，锚在 y=0
      for (const x of xs) {
        beams.push(
          make('daliang', `daliang.${x.toFixed(3)}`, x, 0, 0, yHalf + head, yHalf + head, zBeam),
        );
      }
    }
  }

  // ── 穿插枋：柱顶往下一个大额枋高，连檐柱与相邻金柱 ─────────────────────
  const xRooms = b.x_rooms;
  const yRooms = b.y_rooms;
  if (b.use_hallway && xRooms >= 3 && yRooms >= 3 && netY.length >= 3) {
    // 穿插枋中心标高 = 柱顶 − 6DK，换成相对 roofOrigin
    const dgLift = roofOrigin(b) - b.platform_height - b.pillar_height;
    const zTie = -(dgLift + EFANG_LARGE_H_DK * dk);
    const w = CCFANG_Y_DK * dk;
    const h = CCFANG_H_DK * dk;
    // `pillar_net = 'auto'` 表示「每个柱位都立真柱」，pillarOccupancy 会把它当字面量，
    // 必须先排除掉（与 pillar.ts:180 同口径）
    const occ = b.pillar_net === 'auto' ? null : pillarOccupancy(b);
    const occupied = (x: number, y: number) => {
      if (!occ) return true;
      const ix = netX.findIndex((v) => Math.abs(v - x) < 1e-9);
      const iy = netY.findIndex((v) => Math.abs(v - y) < 1e-9);
      if (ix < 0 || iy < 0) return false;
      return occ.has(`${ix}/${iy}`);
    };
    const side = b.hallway_side;
    const front = side === 'front' || side === 'front_back' || side === 'all';
    const back = side === 'back' || side === 'front_back' || side === 'all';
    const sides = side === 'east_west' || side === 'all';

    const push = (id: string, x0: number, y0: number, x1: number, y1: number) => {
      if (!occupied(x0, y0) || !occupied(x1, y1)) return;
      ties.push({ id, x0, y0, x1, y1, z: zTie, w, h });
    };

    const yFront = netY[0];
    const yBack = netY[netY.length - 1];
    const yFrontIn = netY[1];
    const yBackIn = netY[netY.length - 2];
    const xWest = netX[0];
    const xEast = netX[netX.length - 1];
    const xWestIn = netX[1];
    const xEastIn = netX[netX.length - 2];

    for (let ix = 1; ix < netX.length - 1; ix++) {
      if (front) push(`ccfang.front.${ix}`, netX[ix], yFront, netX[ix], yFrontIn);
      if (back) push(`ccfang.back.${ix}`, netX[ix], yBack, netX[ix], yBackIn);
    }
    if (sides) {
      for (let iy = 1; iy < netY.length - 1; iy++) {
        push(`ccfang.east.${iy}`, xEast, netY[iy], xEastIn, netY[iy]);
        push(`ccfang.west.${iy}`, xWest, netY[iy], xWestIn, netY[iy]);
      }
    }
  }

  return { beams, ties };
}

/** 穿插枋每端出柱心的长度（米），渲染侧直接用 */
export function tieEndExtend(b: BData): number {
  return CCFANG_EXTEND_M * (b.DK / 0.08) + b.pillar_diameter / 2;
}

/** 斗栱底相对柱顶的抬高（平板枋），给面板/调试用 */
export function dgBaseLift(b: BData): number {
  return b.use_pingbanfang ? PINGBANFANG_H_DK * b.DK : 0;
}
