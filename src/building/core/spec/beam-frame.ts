/**
 * 上层梁架 —— `dataBeam.getBeamData` 的逐条复刻（docs/39）
 * ---------------------------------------------------------------------------
 * `beam.ts` 只做 n=0 那一层（挑尖梁 / 抱头梁 / 通檐大梁 + 穿插枋）。
 * 这里补 n>=1：横梁（hengliang / caibujin / baotouliang）、蜀柱（shuzhu）、
 * 角背（jiaobei），以及庑殿 / 歇山的趴梁（gabelbeam）、坨墩（tuodun）、
 * 太平梁（safebeam）。
 *
 * 口径与 golden2 的 50 条 `calls['dataBeam.getBeamData']` 记录对齐：
 * 位置 / 尺寸 / 镜像标志全部以屋顶层原点为基准，单位米。
 * 校验：`npx tsx scripts/analyze/check-beam-frame.ts`
 */

import type { BData } from './bdata';
import { getFloorGrid, netXList } from './floor';
import { getPurlinPos, type Vec3 } from './purlin';
import { resolveDougong } from './dougong';
import { getDougongLayout } from './dg-layout';
import { pointHiddenAt } from './hiddenIds';
import { dgMasked, type DgMask } from './splice';
import {
  beamXList,
  BEAM_DEPTH_PD,
  BEAM_HEIGHT_PD,
  BOARD_JINHENG_H_DK,
  BOARD_YANHENG_H_DK,
  HENG_COMMON_D_DK,
  type BeamItem,
  type BeamKind,
} from './beam';

/** 蜀柱边长 5.2 DK，角背厚 2 DK */
const PILLAR_CHILD_DK = 5.2;
const JIAOBEI_WIDTH_DK = 2;
/** 趴梁高 6.5 DK / 厚 5.2 DK（马炳坚 p9） */
const GABELBEAM_H_DK = 6.5;
const GABELBEAM_D_DK = 5.2;

/** 蜀柱 / 角背 / 坨墩 / 太平梁：都是盒体，镜像标志交给渲染层展开 */
export interface FrameBoxItem {
  id: string;
  type: 'shuzhu' | 'jiaobei' | 'tuodun' | 'safebeam' | 'gabelbeam';
  /** 中心（相对 roofOrigin，米） */
  x: number;
  y: number;
  z: number;
  /** 未旋转前的 [长, 厚, 高]（米） */
  dim: [number, number, number];
  /**
   * golden 元数据里的 rotation[2]（趴梁 = π/2，其余 = 0）。
   * ⚠️ 只用于 check-beam-frame.ts 与 golden 1:1 对账，**渲染层不得消费**：
   * 源码 __drawGabelBeam 是 addCube(location, dimension) 且不传 rotation，
   * dimensions[0] 已经是面阔长度。若照此旋转会把趴梁转成进深方向。
   */
  rotZ: number;
  /** three 侧按 x / y / z 展开镜像 */
  mirror: [boolean, boolean, boolean];
}

export interface UpperFrameData {
  beams: BeamItem[];
  boxes: FrameBoxItem[];
}

const EMPTY: UpperFrameData = { beams: [], boxes: [] };

const juanpeng = (rs: number) => rs === 6 || rs === 7 || rs === 8;
const xieshan = (rs: number) => rs === 2 || rs === 8;
const wudian = (rs: number) => rs === 1 || rs === 9;

/** 上层梁的断面：金桁垫板高 4 DK（首层是檐桁垫板 4.8 DK） */
function makeBeam(
  kind: BeamKind,
  id: string,
  x: number,
  z: number,
  len: number,
  dk: number,
  pd: number,
): BeamItem {
  const width = BEAM_DEPTH_PD * pd;
  const height = BEAM_HEIGHT_PD * pd;
  const heng = HENG_COMMON_D_DK * dk;
  const boardH = BOARD_JINHENG_H_DK * dk;
  return {
    id,
    kind,
    x,
    y: 0,
    rz: 0,
    head: len / 2,
    tail: len / 2,
    z,
    width,
    height,
    drop: heng / 2 + boardH,
    offset: Math.max(0, height - boardH - heng / 2),
    shoulder: 1.5 * heng,
  };
}

/**
 * 上层梁架。`n=0` 不在本函数里：有斗栱时它是柱头科自带的挑尖梁，
 * 无斗栱时它由 `beam.ts` 的抱头梁 / 通檐大梁负责。
 */
export function getUpperFrameData(b: BData): UpperFrameData {
  const netX = netXList(b);
  const grid = getFloorGrid(b);
  const puFull = getPurlinPos(b);
  if (netX.length < 2 || puFull.length < 2) return EMPTY;

  const dk = b.DK;
  // 源码 buildBeam.py:1211 用 const.PILLAR_D_EAVE*dk = 6DK，不是 bdata.pillar_diameter
  const pd = 6 * dk;
  // 源码 __buildBeam:1225 —— 有斗栱且有出跳时去掉挑檐桁
  const dg = resolveDougong(b);
  const pu: Vec3[] = b.use_dg && dg.extend > 1e-9 ? puFull.slice(1) : puFull.slice();
  const steps = pu.length;

  const rs = b.roof_style;
  const rc = b.rafter_count;
  const cornerBeamRafter = rc === 8 ? 2 : 1;
  const span = grid.yTotal / Math.max(1, rc);
  const hengR = (HENG_COMMON_D_DK * dk) / 2;
  const shoulderUpper = BEAM_HEIGHT_PD * pd - hengR - BOARD_JINHENG_H_DK * dk;

  const beams: BeamItem[] = [];
  const boxes: FrameBoxItem[] = [];
  // 卷棚脊槫下仍有横梁；尖山顶脊槫不做横梁（源码 __buildBeam:1289）
  const maxBeamN = juanpeng(rs) ? steps - 1 : steps - 2;
  // 有斗栱时 n=0 由柱头科自带的挑尖梁顶替；无斗栱时它就是第一层横梁，归本函数统一出。
  const firstBeamN = b.use_dg && b.dg_withbeam ? 1 : 0;

  // beamXList 里已经被庑殿 / 歇山裁掉的榀不再参与；但要记住它们在原始 netX 里的下标，
  // 歇山两山（首尾榀）是「踩步金」而不是普通横梁。
  let keptX = beamXList(b, puFull);
  if (rs === 5) {
    // 腰檐：最外一圈檐柱不作为梁架（golden 楼阁 C/D、四出抱厦下檐）
    const lastX = Math.abs(pu[pu.length - 1].x);
    keptX = keptX.filter((x) => Math.abs(x) < lastX - 0.01);
  }
  const sideX = new Set([netX[0], netX[netX.length - 1]]);

  /** 一根榀上第 n 层的蜀柱 + 缴背；side 榀从 n=1 起（n=0 不坐柱头） */
  const makePosts = (n: number, frameId: string, xPos: number, side: boolean) => {
    const lastSupport = n === steps - 2;
    let h: number;
    let shoulder = shoulderUpper;
    if (n === 0) {
      if (b.use_dg) {
        // 首层蜀柱坐在挑尖梁上：桃尖梁没有梁肩，垫板按金桁算
        shoulder = 0;
        h = pu[1].z - pu[0].z - hengR - BOARD_JINHENG_H_DK * dk;
      } else {
        h = pu[1].z - pu[0].z - BEAM_HEIGHT_PD * pd;
        h += (BOARD_YANHENG_H_DK - BOARD_JINHENG_H_DK) * dk;
        shoulder = BEAM_HEIGHT_PD * pd - hengR - BOARD_YANHENG_H_DK * dk;
      }
    } else if (lastSupport && !juanpeng(rs)) {
      h = pu[n + 1].z - pu[n].z - shoulder;
    } else {
      h = pu[n + 1].z - pu[n].z - BEAM_HEIGHT_PD * pd;
    }
    const y = pu[n + 1].y;
    const z = pu[n].z + h / 2 + shoulder;
    const mirrorY = n < (juanpeng(rs) ? steps - 1 : steps - 2) || Math.abs(y) > 1e-9;
    boxes.push({
      id: `shuzhu.${frameId}.${n}`,
      type: 'shuzhu',
      x: xPos,
      y,
      z,
      dim: [PILLAR_CHILD_DK * dk, PILLAR_CHILD_DK * dk, h],
      rotZ: 0,
      mirror: [false, mirrorY, false],
    });

    // 缴背：蜀柱高过一个柱径才做；卷棚顶层不做；梁半跨超过一步架才做
    const beamHalf = (2 * pu[n].y + 8 * dk) / 2;
    const needBrace =
      !(side && rc < 6) &&
      !(juanpeng(rs) && lastSupport) &&
      beamHalf > span + 1e-9 &&
      h > PILLAR_CHILD_DK * dk + 1e-9;
    if (needBrace) {
      const bh = h / (h / (PILLAR_CHILD_DK * dk) > 2 ? 3 : 2);
      boxes.push({
        id: `jiaobei.${frameId}.${n}`,
        type: 'jiaobei',
        x: xPos,
        y,
        z: pu[n].z + shoulder + bh / 2,
        dim: [JIAOBEI_WIDTH_DK * dk, span, bh],
        rotZ: 0,
        mirror: [false, mirrorY, false],
      });
    }
  };

  for (const bx of keptX) {
    const side = xieshan(rs) && sideX.has(bx);

    // ── 横梁 ───────────────────────────────────────────────────────────────
    if (rs === 5) {
      // 盝顶/下檐：每一层都做抱头梁，不做蜀柱 / 角背（golden 四出抱厦 #0）
      for (let n = firstBeamN; n <= maxBeamN; n++) {
        beams.push(
          makeBeam(
            'baotouliang',
            `baotouliang.${bx.toFixed(3)}.${n}`,
            bx,
            pu[n].z,
            2 * pu[n].y + 8 * dk,
            dk,
            pd,
          ),
        );
      }
      continue;
    }

    if (side) {
      // 歇山两山：踩步金。第一根从「过椽」那一架起，梁腰抬半桁径、不出梢；
      // 其余按普通上层梁，但 X 固定在上金桁交点。
      const sx = pu[cornerBeamRafter].x;
      for (let n = cornerBeamRafter; n <= maxBeamN; n++) {
        const first = n === cornerBeamRafter;
        const len = 2 * pu[n].y + (first ? 0 : 8 * dk);
        const z = pu[n].z + (first ? hengR : 0);
        const s = bx < 0 ? -1 : 1;
        beams.push(
          makeBeam(
            'caibujin',
            `caibujin.${s < 0 ? 'w' : 'e'}.${n}`,
            s * Math.abs(sx),
            z,
            len,
            dk,
            pd,
          ),
        );
      }
      // 踩步金榀第一层不坐柱头（n=0 无蜀柱），n>=1 仍有蜀柱 / 角背
      const s = bx < 0 ? -1 : 1;
      for (let n = 1; n <= steps - 2; n++) {
        makePosts(n, `${s < 0 ? 'w' : 'e'}.${Math.abs(sx).toFixed(3)}`, s * Math.abs(sx), true);
      }
      continue;
    }

    for (let n = firstBeamN; n <= maxBeamN; n++) {
      // 卷棚双脊槫之间那一架不出横梁（golden 一殿一卷垂花门 #1）
      if (rs === 6 && !b.use_dg && steps >= 3 && n === steps - 2) continue;
      beams.push(
        makeBeam(
          'hengliang',
          `hengliang.${bx.toFixed(3)}.${n}`,
          bx,
          pu[n].z,
          2 * pu[n].y + 8 * dk,
          dk,
          pd,
        ),
      );
    }

    if (rs !== 9) {
      const maxPostN = rs === 6 && !b.use_dg ? Math.max(0, steps - 3) : steps - 2;
      for (let n = 0; n <= maxPostN; n++) {
        // 廊间举架第一层大梁坐在柱头上，不再立蜀柱（源码 __buildBeam:1442）
        if (n === 0 && b.use_hallway) continue;
        makePosts(n, bx.toFixed(3), bx, false);
      }
    }
  }

  // ── 庑殿 / 歇山的山面趴梁 + 坨墩，庑殿另有太平梁 ──────────────────────────
  if (rc >= 6 && (wudian(rs) || xieshan(rs))) {
    // 找到第一榀与脊槫相交的梁架（rc=8 歇山按上金桁交点为界）
    const limitX = Math.abs(pu[rc === 8 ? cornerBeamRafter : steps - 1].x);
    let beamX = 0;
    for (const nx of netX) {
      if (Math.abs(nx) < limitX - 1e-9) {
        beamX = Math.abs(nx);
        break;
      }
    }
    if (!beamX) beamX = Math.abs(pu[1].x);

    let range: number[];
    if (xieshan(rs)) {
      range = Array.from({ length: cornerBeamRafter }, (_, i) => i);
    } else if (b.use_hallway) {
      // 有斗栱 + 廊间：n=0 只做坨墩（托在桃尖顺梁上），不做趴梁
      range = [];
      for (let n = 0; n < steps - 2; n++) range.push(n);
    } else {
      range = [];
      for (let n = 0; n < steps - 2; n++) range.push(n);
    }

    for (const n of range) {
      const noBeam = n === 0 && b.use_dg && b.use_hallway;
      const px = Math.abs(pu[n].x);
      const bxInner = beamX;
      let len = px - bxInner;
      let cx = (px + bxInner) / 2;
      if (len < 0.01) {
        len = px;
        cx = px / 2;
      }
      const y = pu[n + 1].y;
      const z = pu[n].z + (GABELBEAM_H_DK * dk) / 2;
      if (!noBeam) {
        boxes.push({
          id: `gabelbeam.${n}`,
          type: 'gabelbeam',
          x: cx,
          y,
          z,
          dim: [len, GABELBEAM_D_DK * dk, GABELBEAM_H_DK * dk],
          rotZ: Math.PI / 2,
          mirror: [true, true, false],
        });
      }
      let th = pu[n + 1].z - pu[n].z - (noBeam ? 0 : GABELBEAM_H_DK * dk);
      if (
        n === 0 &&
        b.use_hallway &&
        Math.abs(Math.abs(netX[1] - netX[0]) - Math.abs(grid.netY[1] - grid.netY[0])) < 1e-9
      ) {
        th = BOARD_JINHENG_H_DK * dk + hengR;
      }
      {
        boxes.push({
          id: `tuodun.${n}`,
          type: 'tuodun',
          x: Math.abs(pu[n + 1].x),
          y,
          z: pu[n + 1].z - th / 2,
          dim: [GABELBEAM_D_DK * dk, GABELBEAM_D_DK * dk, th],
          rotZ: 0,
          mirror: [true, true, false],
        });
      }
    }

    if (wudian(rs) && steps >= 3) {
      const last = steps - 1;
      const th = pu[last].z - pu[last - 1].z - GABELBEAM_H_DK * dk;
      boxes.push({
        id: 'safebeam',
        type: 'safebeam',
        x: Math.abs(pu[last].x),
        y: 0,
        z: pu[last - 1].z + (GABELBEAM_H_DK * dk) / 2,
        dim: [GABELBEAM_D_DK * dk, 2 * pu[last - 1].y, GABELBEAM_H_DK * dk],
        rotZ: 0,
        mirror: [true, false, false],
      });
      {
        boxes.push({
          id: 'tuodun.ridge',
          type: 'tuodun',
          x: Math.abs(pu[last].x),
          y: 0,
          z: pu[last].z - th / 2,
          dim: [GABELBEAM_D_DK * dk, GABELBEAM_D_DK * dk, th],
          rotZ: 0,
          mirror: [true, false, false],
        });
      }
    }
  }

  return { beams, boxes };
}

/**
 * 组合接缝里隐藏柱头科后，补回被一并带走的「挑尖梁」—— 按无斗栱抱头梁规格出。
 *
 * 有 `dg_withbeam` 时 `n=0` 横梁不做（`getUpperFrameData` 从 `n=1` 起），
 * 由柱头科资产自带的挑尖梁后尾连做，撑住 `n=0` 蜀柱与 `n=1` 横梁。
 * 组合建筑在接缝处把与邻体重合的柱头科隐藏后，挑尖梁也随斗栱一起消失，
 * 上层梁架就悬空了（工字顶正殿明间、平行式抱厦等）。按被隐藏柱头科的
 * 原位置 / 朝向 / 梁尾长度补一根抱头梁，首层梁断面用 `beamProfile` 挤出，
 * 与上层梁架同在 `core` 组里受接缝裁剪。
 *
 * 标高取正心桁（`getUpperFrameData` 去掉挑檐桁后的 `pu[0].z`），且不带梁肩，
 * 上皮通长平直 —— 与原柱头科挑尖梁上皮、n=0 蜀柱底三者齐平。
 */
export function getSupplementBaotouBeams(
  b: BData,
  hide?: DgMask | null,
  hiddenPillarPoints?: ReadonlySet<string>,
): BeamItem[] {
  if (!b.use_dg || !b.dg_withbeam || (!hide && !hiddenPillarPoints?.size)) return [];
  const puFull = getPurlinPos(b);
  // 与 getUpperFrameData 同口径：有出跳时去掉挑檐桁，pu[0] 即正心桁。
  // 柱头科挑尖梁上皮 = 正心桁标高（= roofOrigin + 2DK + dg_extend/2），
  // n=0 蜀柱底也落在这个高度；不能用 getBeamData 的挑檐桁标高，否则补梁偏低。
  const pu = b.use_dg && resolveDougong(b).extend > 1e-9 ? puFull.slice(1) : puFull.slice();
  if (!pu.length) return [];
  const dk = b.DK;
  const pd = 6 * dk;
  const width = BEAM_DEPTH_PD * pd;
  const height = BEAM_HEIGHT_PD * pd;
  const heng = HENG_COMMON_D_DK * dk;
  const boardH = BOARD_YANHENG_H_DK * dk;
  const drop = heng / 2 + boardH;
  // 挑尖梁没有梁肩（beam-frame.ts::makePosts 的 shoulder=0）：上皮通长平直，
  // 正好顶住 n=0 蜀柱底；若照无斗栱抱头梁给梁肩，蜀柱位反而会高出 0.1 m。
  const offset = 0;
  const shoulder = 1.5 * heng;
  const head = heng; // 无斗栱抱头梁：梁头到檐檩外皮（4DK）
  const zBeam = pu[0].z;
  const empty = new Set<string>();

  const out: BeamItem[] = [];
  for (const p of getDougongLayout(b).items) {
    if (p.kind !== 'pillar') continue;
    // 与 buildDougong 的 placement 过滤严格同口径，保证「藏了柱头科就补梁」
    if (dgMasked(hide, p.x, p.y) || pointHiddenAt(hiddenPillarPoints ?? empty, p.x, p.y)) {
      const rz = p.rz === 0 ? (p.y < 0 ? 0 : Math.PI) : p.x > 0 ? Math.PI / 2 : -Math.PI / 2;
      out.push({
        id: `baotou.supp.${p.id}`,
        kind: 'baotou',
        x: p.x,
        y: p.y,
        rz,
        head,
        tail: p.tail,
        z: zBeam,
        width,
        height,
        drop,
        offset,
        shoulder,
      });
    }
  }
  return out;
}
