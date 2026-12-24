/**
 * 雀替（`buildFloor.__buildQueti` → `buildWall.addQueti`）
 * ---------------------------------------------------------------------------
 * 来源：`buildFloor.py:325-412`（判据）+ `addQueti`（几何）。
 * **golden2 里没有雀替记录**：源码先把每个开间的雀替登记成
 * `bData.wall_list` 里一条 `queti#<fangID>` 的墙，再由 `buildWall.__buildWall`
 * 单独生成实体，而 `dataWall.getWallData` 只返回真墙。所以本模块是**纯源码驱动**，
 * 没有逐件对账基准；唯一能对上的约束是「与额枋的附着关系」——雀替顶面必须贴住
 * 本开间最低那道枋的底面。为此直接以 `getEfangData` 的额枋为母体派生。
 *
 * ## 哪一开间做雀替（`__buildQueti`，buildFloor.py:330-352）
 *
 * 只在**檐面与两山**的开间做（内部梁架间不做）：
 *
 *   · 前后檐：`y == 0 || y == ny-1` 的沿 x 边
 *   · 两山：  `x == 0 || x == nx-1` 的沿 y 边
 *
 * 两个例外：
 *   · **硬山（roof_style 4）与硬山卷棚（7）的两山不做**（山墙砌到顶，雀替无处安放）；
 *   · 开间内有装修（槛墙/隔扇/槛窗）时不做 —— 本项目墙/装修模块尚未落地，
 *     所有开间按「敞开」处理，即 perimeter 边一律做。
 *
 * 源码把雀替挂在额枋里生成，所以**没有额枋的边不会有雀替**：直接遍历额枋即可，
 * 4 坡的山面裁剪、四出抱厦的边裁剪都自动继承。
 *
 * ## 几何（`addQueti`）
 *
 *   zoffset    = pillar_height − EFANG_LARGE_H·dk
 *                − (use_smallfang ? (BOARD_YOUE_H + EFANG_SMALL_H)·dk : 0)
 *   净面宽     = 开间 − 柱径（`dimensions.x = wallLength − pillar_diameter`）
 *   scale.y/z = dk / DEFAULT_DK
 *
 * 即：雀替顶面贴住最低那道枋的底面，向下挂 6DK（= 大额枋高）。
 * 源码用 `bData.pillar_height`（檐柱高）；本模块改用**该开间额枋的实际顶面**
 * （`getEfangData` 已按两端柱顶取小值），否则有廊步/斗栱增高时雀替会脱开额枋。
 *
 * ## 大中小三档与「雀替插斗」
 *
 * `queti_source` 是带几何节点的 `Queti.auto`：按净面宽在
 * 雀替.短 / 雀替.中 / 雀替.长 之间切换，并在内侧端装 **雀替插斗**
 * （asset 名见 `docs/data/assets/all-object-names.txt`）。
 * 实测（dk = 0.08，`scripts/export-queti.py`）：
 *
 * | 净面宽 | 变体 | 单侧长 |
 * |---|---|---|
 * | < 1.76 m | 短 | 0.6008 m |
 * | 1.76 ~ 2.31 m | 中 | 0.7367 m |
 * | ≥ 2.31 m | 长 | 0.9229 m |
 *
 * 雀替本体**不随开间拉伸**（外端钉柱中心，内端自然长度），三个变体已烘进
 * `public/models/queti.glb` 的三个节点：原点在柱中心、局部 −X 向内伸出、
 * 竖向 0 → −6DK，插斗含在内。
 */

import type { BData } from './bdata';
import { getEfangData } from './fang';

/** 资产基准斗口（`const.DEFAULT_DK`）：GLB 里的尺寸都按这个 dk 烘死 */
export const QUETI_DEFAULT_DK = 0.08;
/** 雀替高 = 大额枋高 6DK（`const.EFANG_LARGE_H`） */
export const QUETI_H_DK = 6;
/** 由额垫板 + 小额枋 = 2 + 4 DK */
export const SMALL_FANG_STACK_DK = 6;

export type QuetiVariant = 'short' | 'mid' | 'long';

/** 变体切换阈值（净面宽，单位 m；实测值，见文件头表） */
export const QUETI_SWITCH_M = [1.76, 2.31] as const;

/** 各变体资产的自然长（m，dk = 0.08 基准），供文档/校验用 */
export const QUETI_ASSET_LEN: Record<QuetiVariant, number> = {
  short: 0.6008,
  mid: 0.7367,
  long: 0.9229,
};

/** 硬山族：两山不做雀替 */
const YINGSHAN = new Set([4, 7]);

export interface QuetiItem {
  /** 所属开间（= 额枋 fangID） */
  fangID: string;
  /** 大中小三档 */
  variant: QuetiVariant;
  /** 柱中心坐标；z = 雀替**顶面**高度（柱脚系，0 = 台明面） */
  location: [number, number, number];
  /** Blender 系 Rz：把局部 −X（雀替伸出方向）转到「朝开间内侧」 */
  rotation: [number, number, number];
  /** 资产缩放：x 保持 1（资产长按米给），y/z 按 dk 等比 */
  scale: [number, number, number];
  /** 开间净面宽 = 开间 − 柱径 */
  bayWidth: number;
  /** 该端柱号 [x, y]，便于调试 */
  pillarIndex: [number, number];
}

/** 按净面宽选变体 */
export function pickVariant(bayWidth: number): QuetiVariant {
  if (bayWidth < QUETI_SWITCH_M[0]) return 'short';
  if (bayWidth < QUETI_SWITCH_M[1]) return 'mid';
  return 'long';
}

/** `"i/j#i'/j'"` → [[i,j],[i',j']] */
function ends(id: string): [[number, number], [number, number]] | null {
  const [h, t] = id.split('#');
  if (!h || !t) return null;
  const p = h.split('/').map(Number);
  const q = t.split('/').map(Number);
  if (p.length !== 2 || q.length !== 2) return null;
  if (p.some((v) => !Number.isFinite(v)) || q.some((v) => !Number.isFinite(v))) return null;
  return [
    [p[0], p[1]],
    [q[0], q[1]],
  ];
}

/**
 * 雀替数据
 *
 * @param b     该子建筑的 bdata
 * @param netX  扩展柱网 X（含廊）
 * @param netY  扩展柱网 Y（含廊）
 */
export function getQuetiData(b: BData, netX: number[], netY: number[]): QuetiItem[] {
  const nx = netX.length;
  const ny = netY.length;
  if (nx < 2 || ny < 2) return [];

  const dk = b.DK;
  const pd = b.pillar_diameter;
  const skipSide = YINGSHAN.has(b.roof_style);
  // 有由额垫板 + 小额枋时，雀替贴到最低那道枋的底：从额枋底再让 6DK
  const drop = b.use_smallfang ? SMALL_FANG_STACK_DK * dk : 0;
  const scaleYZ = dk / QUETI_DEFAULT_DK;
  const out: QuetiItem[] = [];

  for (const f of getEfangData(b, netX, netY)) {
    if (f.type !== 'efang') continue;
    const e = ends(f.fangID);
    if (!e) continue;
    const [p0, p1] = e;
    // 沿 x 的边：两端 y 相同；沿 y 的边：两端 x 相同
    const alongX = p0[1] === p1[1];

    if (alongX) {
      if (!(p0[1] === 0 || p0[1] === ny - 1)) continue;
    } else {
      if (!(p0[0] === 0 || p0[0] === nx - 1)) continue;
      if (skipSide) continue;
    }

    const bayWidth = f.fangLength - pd;
    if (bayWidth <= 1e-6) continue;
    const variant = pickVariant(bayWidth);
    // 雀替顶面 = 最低那道枋的**底面**：
    //   额枋底 = 额枋中心 − 6DK/2；有由额垫板 + 小额枋时再让 6DK
    //   （源码 zoffset = pillar_height − EFANG_LARGE_H·dk − [6DK]）
    const top = f.location[2] - f.dimensions[2] / 2 - drop;

    const half = f.fangLength / 2;
    // 外端钉在柱中心：起点柱朝 +轴、终点柱朝 −轴（局部 −X 转到该方向）
    const endsGeo: Array<{ pi: [number, number]; loc: [number, number, number]; rz: number }> =
      alongX
        ? [
            { pi: p0, loc: [f.location[0] - half, f.location[1], top], rz: Math.PI },
            { pi: p1, loc: [f.location[0] + half, f.location[1], top], rz: 0 },
          ]
        : [
            { pi: p0, loc: [f.location[0], f.location[1] - half, top], rz: -Math.PI / 2 },
            { pi: p1, loc: [f.location[0], f.location[1] + half, top], rz: Math.PI / 2 },
          ];

    for (const g of endsGeo) {
      out.push({
        fangID: f.fangID,
        variant,
        location: g.loc,
        rotation: [0, 0, g.rz],
        scale: [1, scaleYZ, scaleYZ],
        bayWidth,
        pillarIndex: g.pi,
      });
    }
  }
  return out;
}

/** 渲染层取资产节点名（GLB 里的 node name） */
export function quetiNodeName(v: QuetiVariant): string {
  return `queti-${v}`;
}
