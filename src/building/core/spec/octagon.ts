/**
 * octagon —— 八角攒尖亭**独立数据层**（纯计算，不碰 three.js）
 * ===========================================================================
 * 为什么要有这一层：
 *   golden2 实测库里**没有八角亭样本**。之前的做法是把「亭子」（四角攒尖）
 *   的 BData / 檩位 / 椽位 / 瓦面网格拿来，按八边形裁剪 —— 那仍是四角亭的数据，
 *   瓦垄只有 X/Y 两个正交方向，怎么裁都是四角顶。本层从八角攒尖的建筑几何
 *   出发，**独立重新计算**整套数据：
 *
 *     · 八角平面柱网 / 额枋边 / 正心桁环 / 挑檐桁环
 *     · 攒尖举折剖面（各层半径 + 标高）—— 用举架系数表逐架内收抬升
 *     · 八坡放射瓦网格（每坡一个三角面，瓦垄沿脊向放射汇顶）
 *     · 八坡放射椽位（檐椽 / 飞椽从檐边指向顶点）
 *     · 八条脊端点 / 八块望板三角面 / 宝顶
 *
 *   与四角亭数据层的关系：只复用**通用尺度参数与算法**（DK、面阔半宽、
 *   出挑、举架系数表 getLiftRatio、瓦宽、瓦长），不读 getPurlinPos /
 *   getRafterData / getGridData 的任何输出。
 *
 * 坐标约定：spec 层 (x=面阔, y=进深, z=标高)，标高相对 roofOrigin；
 *   渲染层用 up(x,y,z)=[x,z,y] 转到 three 的 Y-up。
 */

import type { BData } from './bdata';
import { resolveDougong } from './dougong';
import { getLiftRatio } from './purlin';
import type { TileMesh } from './tile-array';
import type { Triple } from './curve';

const TAU = Math.PI * 2;
const N_SIDE = 8;
/** 半径递推比：正八边形外接半径 R，边心距 a = R·cos(π/8) */
const COS_HALF = Math.cos(Math.PI / N_SIDE);
/** 瓦口相对挑檐桁中心的出挑（DK）—— 与四角亭 EAVE_OUT_DK 同口径（dataTile 实测 25.381） */
const EAVE_OUT_DK = 25.381;

/**
 * 屋面分层抬升（相对桁中心线，单位 DK）—— 保证「桁 → 椽 → 望板 → 瓦」的正确上下顺序。
 *
 * 四角亭 dataTile 用 TILE_NORMAL_DK=8.7061 把瓦面沿坡面法向抬离檩位剖面；
 * 这里改为显式的垂直分层，逐层交代，便于核对（数值口径与四角亭相当，总抬升 ≈ 8.7 DK）：
 *   · 桁半径 2DK → 桁顶
 *   · 檐椽半高 0.75DK → 椽中心坐在桁顶上
 *   · 望板半厚 0.4DK → 望板中面坐在椽背上
 *   · 瓦底半高 0.55DK → 瓦中面坐在望板上
 */
export const OCT_ROOF_LIFT_DK = {
  purlinTop: 2, // 桁中心 → 桁顶
  rafterCenter: 2 + 0.75, // 桁中心 → 檐椽中心
  rafterTop: 2 + 1.5, // 桁中心 → 椽背（望板底）
  wangbanCenter: 2 + 1.5 + 0.4, // 桁中心 → 望板中面
  // 瓦中面 = 望板顶 + tileHeight/2；但 buildTilePieces 会把瓦中心再下沉 tileHeight，
  // 故网格面要多抬一个 tileHeight（≈2.2 DK），否则望板盖住瓦。总 ≈ 7.05 DK。
  tileBase: 2 + 1.5 + 0.8 + 0.55 + 2.2, // 瓦网格面（含 buildTilePieces offsetZ 补偿）
  // 脊 / 宝顶 sits on 真实瓦中面（比瓦网格面低一个 tileHeight≈2.2DK 补偿）
  ridgeLift: 2 + 1.5 + 0.8 + 0.55, // ≈4.85 DK
};

// ---------------------------------------------------------------- 基础尺度

export interface OctagonScale {
  /** 台明/柱网外缘的半宽（= faceWidth/2 + 台明出挑） */
  halfSpan: number;
  /** 八角外接圆半径（柱心所在圆） */
  R: number;
  /** 边心距（每条檐边中点到中心） */
  apothem: number;
  /** 正心桁半径（柱心圈） */
  rZheng: number;
  /** 挑檐桁半径（柱心 + 斗拱出挑） */
  rTiao: number;
  /** 瓦口边心距（挑檐桁 + 出檐 25.381 DK） */
  eaveApothem: number;
  /** 瓦口外接半径（八边形顶点） */
  eaveR: number;
  /** 正心桁标高（相对 roofOrigin） */
  zZheng: number;
  /** 挑檐桁标高（相对 roofOrigin） */
  zTiao: number;
  /** 攒尖顶点标高（相对 roofOrigin） */
  zApex: number;
  /** 八边形顶点（柱心） */
  ring: { phi: number; x: number; y: number }[];
  /** 八条边（檐边 = 额枋 / 桁 / 瓦面底边） */
  sides: {
    k: number;
    a: { x: number; y: number };
    b: { x: number; y: number };
    cx: number;
    cy: number;
    len: number;
    /** 边切向角（three 平面 x-y 内） */
    ang: number;
    /** 边中点法向（指向中心） */
    nx: number;
    ny: number;
  }[];
}

/**
 * 八角攒尖的尺度与柱网。
 *
 * 半径口径：让八边形的**边心距**落在柱网外缘 halfX + platform_extend，
 * 这样八条檐边正好切在台明外沿；外接半径 R = 边心距 / cos(π/8)。
 * 顶点从柱心圈起，按举架系数逐架内收 + 抬升（juzhe=1 → [0.5,1,1.5,2]×步架）。
 */
export function getOctagonScale(b: BData): OctagonScale {
  const halfX = b.x_1 / 2;
  const halfSpan = halfX + b.platform_extend;
  const R = halfSpan / COS_HALF;
  const apothem = halfSpan;
  const dg = resolveDougong(b);

  const n = Math.max(1, Math.floor(b.rafter_count / 2));
  const step = apothem / n; // 每架内收的径向步架
  const coef = getLiftRatio(b, n, new Array(n).fill(step));

  const zTiao = 2 * b.DK;
  let z = 2 * b.DK + dg.extend * (coef[0] ?? 0.5);
  const zZheng = z;
  // 逐架内收：半径从 apothem 递减到 0，标高按举架系数累加
  let r = apothem;
  for (let k = 0; k < n; k++) {
    r = Math.max(0, r - step);
    z += step * (coef[k] ?? coef[coef.length - 1] ?? 0.5);
  }
  const zApex = z;

  const ring = Array.from({ length: N_SIDE }, (_, k) => {
    // 顶点相位取 π/8，使八边形的边（而非顶点）朝向正 X/Y —— 正面看到一条檐边
    const phi = Math.PI / N_SIDE + (k * TAU) / N_SIDE;
    return { phi, x: R * Math.cos(phi), y: R * Math.sin(phi) };
  });
  const sides = ring.map((v, k) => {
    const w = ring[(k + 1) % N_SIDE];
    const dx = w.x - v.x;
    const dy = w.y - v.y;
    const cx = (v.x + w.x) / 2;
    const cy = (v.y + w.y) / 2;
    const len = Math.hypot(dx, dy);
    const clen = Math.hypot(cx, cy) || 1;
    return {
      k,
      a: { x: v.x, y: v.y },
      b: { x: w.x, y: w.y },
      cx,
      cy,
      len,
      ang: Math.atan2(dy, dx),
      nx: -cx / clen,
      ny: -cy / clen,
    };
  });

  return {
    halfSpan,
    R,
    apothem,
    rZheng: apothem,
    rTiao: apothem + dg.extend,
    // 瓦口 = 挑檐桁 + 出檐（EAVE_OUT_DK·DK）；外接半径 = 边心距 / cos(π/8)
    eaveApothem: apothem + dg.extend + EAVE_OUT_DK * b.DK,
    eaveR: (apothem + dg.extend + EAVE_OUT_DK * b.DK) / COS_HALF,
    zZheng,
    zTiao,
    zApex,
    ring,
    sides,
  };
}

// ---------------------------------------------------------------- 攒尖举折剖面

export interface OctagonTier {
  /** 该层八边形半径（顶点层为 0） */
  r: number;
  /** 该层标高（相对 roofOrigin） */
  z: number;
}

/**
 * 攒尖举折剖面：八边形各檩圈的 (半径, 标高)。
 * 第 0 层挑檐桁（边心距 + 出挑），第 1 层正心桁（边心距），
 * 之后逐架内收到顶点（半径 0）。与四角亭 getPurlinPos 完全独立。
 */
export function getOctagonTiers(b: BData, s: OctagonScale): OctagonTier[] {
  const n = Math.max(1, Math.floor(b.rafter_count / 2));
  const step = s.apothem / n;
  const coef = getLiftRatio(b, n, new Array(n).fill(step));
  const out: OctagonTier[] = [{ r: s.rTiao, z: s.zTiao }];
  let z = s.zZheng;
  out.push({ r: s.apothem, z });
  let r = s.apothem;
  for (let k = 0; k < n; k++) {
    r = Math.max(0, r - step);
    z += step * (coef[k] ?? coef[coef.length - 1] ?? 0.5);
    out.push({ r, z });
  }
  // 保证末层严格为顶点
  out[out.length - 1] = { r: 0, z: s.zApex };
  return out;
}

// ---------------------------------------------------------------- 八坡放射瓦网格

/** 瓦件尺寸（与 getTileDim 同口径，这里只读字段，不依赖四角亭瓦面网格） */
export interface OctagonTileDim {
  tileLength: number;
  tileHeight: number;
  tileScale: number;
}

/**
 * 八坡放射瓦面：每一坡 = 一个三角面（檐边 → 攒尖顶点），离散成 TileMesh。
 * 行 j 沿脊向（从檐边到顶点），列 i 沿檐边横向；相邻行按半径比收缩，
 * 于是瓦垄天然沿八条脊方向放射汇顶 —— 而非四角亭的正交 X/Y 垄。
 *
 * @param wReal 一整垄宽（b.tile_width_real）
 */
export function getOctagonTileMeshes(
  b: BData,
  s: OctagonScale,
  tiers: readonly OctagonTier[],
  _dim: OctagonTileDim,
  wReal: number,
): TileMesh[] {
  const zEave = tiers[0].z;
  // 瓦面架在望板上：桁中心 + tileBase·DK（高于椽与望板）
  const tileLift = OCT_ROOF_LIFT_DK.tileBase * b.DK;
  const tMax = 0.92; // 顶部收口，留口由宝顶（半径覆盖）盖住
  const rowFrac = (nTiers: number) => Math.max(4, (nTiers - 1) * 3);
  return s.sides.map((side) => {
    const A = side.a;
    const B = side.b;
    const rows = rowFrac(tiers.length);
    let cols = Math.max(5, Math.round(side.len / (wReal / 2)) + 1);
    if (cols % 2 === 0) cols++; // 板/筒成对
    const verts: Triple[][] = [];
    // 瓦口外扩到挑檐桁之外 EAVE_OUT_DK：柱心边心距 → 瓦口边心距；顶点 R → eaveR
    const vertexScale = s.eaveR / s.R;
    for (let j = 0; j <= rows; j++) {
      const t = (j / rows) * tMax;
      // t=0 檐口、t=1 顶点（中心）；边中点半径从瓦口边心距线性收到 0，
      // 举折标高按「柱心系半径」在折线上插值（rr 折算回柱心系）—— 与脊向收缩自洽。
      const rr = s.rTiao * (1 - t);
      const z = zAtRadius(tiers, rr, zEave, s.zApex) + tileLift;
      const ax = A.x * (1 - t) * vertexScale;
      const ay = A.y * (1 - t) * vertexScale;
      const bx = B.x * (1 - t) * vertexScale;
      const by = B.y * (1 - t) * vertexScale;
      const row: Triple[] = [];
      for (let i = 0; i < cols; i++) {
        const u = i / (cols - 1);
        row.push([ax + (bx - ax) * u, ay + (by - ay) * u, z]);
      }
      verts.push(row);
    }
    return { cols, rows: rows + 1, verts };
  });
}

/** 沿举折折线在给定半径处插值标高 */
function zAtRadius(tiers: readonly OctagonTier[], r: number, zEave: number, zApex: number): number {
  if (r >= tiers[0].r) return zEave;
  for (let i = 0; i < tiers.length - 1; i++) {
    const hi = tiers[i];
    const lo = tiers[i + 1];
    if (r <= hi.r && r >= lo.r) {
      const w = hi.r === lo.r ? 0 : (hi.r - r) / (hi.r - lo.r);
      return hi.z + (lo.z - hi.z) * w;
    }
  }
  return zApex;
}

// ---------------------------------------------------------------- 八坡放射椽位

/**
 * 椽位种类（对应 Blender 资产）：
 * - eave   檐椽（最外一架圆椽，rafter.glb）
 * - flower 花椽 / 脑椽（坡面各架圆椽，rafter.glb，逐架密集铺到近顶点）
 * - fly    飞椽 / 飞檐椽（挑出檐外的方椽，flyrafter.glb）
 */
export type OctagonRafterKind = 'eave' | 'flower' | 'fly';

export interface OctagonRafter {
  /** 椽的两端（spec 坐标，相对 roofOrigin）：外端 → 内端 */
  p0: Triple;
  p1: Triple;
  kind: OctagonRafterKind;
}

/**
 * 飞椽挑出长度（沿坡向外，DK）——与出檐口径一致，飞椽头是大连檐的位置。
 */
export const OCT_FLY_OUT_DK = 2.4;

/**
 * 八坡放射椽：每坡按「檐椽 + 花椽（逐架）+ 飞椽」密集排列。
 *
 * 不再只铺最外一圈：沿举折折线的每一架都铺一排圆椽，椽头随举折抬升，
 * 一直铺到近顶点（与瓦面收口 tMax 对齐），使整个坡面椽密、瓦垄有承托。
 * 每根椽沿径向指向攒尖顶点 —— 八坡放射，与瓦垄同向。
 */
export function getOctagonRafters(
  b: BData,
  s: OctagonScale,
  tiers: readonly OctagonTier[],
): OctagonRafter[] {
  const out: OctagonRafter[] = [];
  const spacing = 2.6 * b.DK; // 椽当（相邻椽中心距）：约 0.13 m，比旧的 0.26 m 密一倍
  // 举折近顶点处的收口半径（与瓦网格 tMax 对齐，避免椽在一点挤成一束）
  const rTop = s.rTiao * 0.08;
  const lift = OCT_ROOF_LIFT_DK.rafterCenter * b.DK;
  const rFly = s.eaveR + OCT_FLY_OUT_DK * b.DK;
  for (const side of s.sides) {
    const edgeLen = Math.hypot(side.b.x - side.a.x, side.b.y - side.a.y);
    const nRafter = Math.max(8, Math.round(edgeLen / spacing));
    for (let i = 0; i < nRafter; i++) {
      const u = (i + 0.5) / nRafter;
      const bx = side.a.x + (side.b.x - side.a.x) * u;
      const by = side.a.y + (side.b.y - side.a.y) * u;
      const br = Math.hypot(bx, by);
      const dx = bx / br;
      const dy = by / br;
      // 檐椽 + 花椽：逐架铺满整个坡面（举折折线的每一段）
      for (let k = 0; k < tiers.length - 1; k++) {
        const ro = tiers[k].r;
        const ri = Math.max(rTop, tiers[k + 1].r);
        if (ri >= ro) continue;
        out.push({
          p0: [dx * ro, dy * ro, zAtRadius(tiers, ro, s.zTiao, s.zApex) + lift],
          p1: [dx * ri, dy * ri, zAtRadius(tiers, ri, s.zTiao, s.zApex) + lift],
          kind: k === 0 ? 'eave' : 'flower',
        });
      }
      // 飞椽：从瓦口外接半径继续挑出（方椽，飞椽头略下斜）
      if (b.use_flyrafter) {
        const zFly = s.zTiao + lift;
        out.push({
          p0: [dx * s.eaveR, dy * s.eaveR, zFly],
          p1: [dx * rFly, dy * rFly, zFly - OCT_FLY_OUT_DK * b.DK * 0.45],
          kind: 'fly',
        });
      }
    }
  }
  return out;
}

/** 八边形连檐（沿每条檐边一根方木）：小连檐坐檐椽头、大连檐坐飞椽头 */
export function getOctagonLianyan(
  b: BData,
  s: OctagonScale,
): { k: number; cx: number; cy: number; len: number; ang: number; z: number; r: number }[] {
  const liftTop = OCT_ROOF_LIFT_DK.rafterTop * b.DK;
  const mk = (radius: number, z: number, r: number) =>
    s.sides.map((side) => {
      const ax = side.a.x * (radius / s.R);
      const ay = side.a.y * (radius / s.R);
      const bx = side.b.x * (radius / s.R);
      const by = side.b.y * (radius / s.R);
      return {
        k: side.k,
        cx: (ax + bx) / 2,
        cy: (ay + by) / 2,
        len: Math.hypot(bx - ax, by - ay),
        ang: side.ang,
        z,
        r,
      };
    });
  const zEave = s.zTiao + liftTop + 0.9 * b.DK; // 小连檐：坐檐椽背
  const zFly = s.zTiao + liftTop + 1.5 * b.DK; // 大连檐：坐飞椽头
  return [
    ...mk(s.eaveR, zEave, 1.8 * b.DK), // 小连檐（里口木）截面厚 1.8DK
    ...mk(s.eaveR + OCT_FLY_OUT_DK * b.DK, zFly, 3 * b.DK), // 大连檐截面厚 3DK
  ];
}

// ---------------------------------------------------------------- 脊 / 望板 / 宝顶

/** 八条脊：从八个檐角（外接半径 R，瓦面檐口高）汇向攒尖瓦面顶点 */
export function getOctagonRidges(
  s: OctagonScale,
  DK: number,
): { k: number; a: Triple; apex: Triple }[] {
  const lift = OCT_ROOF_LIFT_DK.ridgeLift * DK;
  const vScale = s.eaveR / s.R;
  return s.ring.map((v, k) => ({
    k,
    // 脊下端落在瓦口外接半径（出檐角），上端汇瓦面顶点；脊体贴瓦面中面
    a: [v.x * vScale, v.y * vScale, s.zTiao + lift],
    apex: [0, 0, s.zApex + lift],
  }));
}

/** 八块望板三角面：坐在椽背上（低于瓦面），从檐口八边形收向攒尖顶点 */
export function getOctagonWangban(s: OctagonScale, DK: number): Triple[][] {
  const lift = OCT_ROOF_LIFT_DK.wangbanCenter * DK;
  return s.sides.map((side) => [
    [0, 0, s.zApex + lift],
    [side.a.x, side.a.y, s.zTiao + lift],
    [side.b.x, side.b.y, s.zTiao + lift],
  ]);
}

/** 宝顶：位于攒尖瓦面顶点之上，半径按 DK 取 */
export function getOctagonFinial(s: OctagonScale, DK: number): { z: number; r: number } {
  return { z: s.zApex + OCT_ROOF_LIFT_DK.ridgeLift * DK + 7 * DK, r: 7 * DK };
}
