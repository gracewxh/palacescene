/**
 * 卷棚罗锅脊的「真弯」渲染
 * ---------------------------------------------------------------------------
 * 卷棚兽后段（垂脊末段）的脊筒在源码里是 ARRAY 阵列 + CURVE 修改器：直筒
 * 沿罗锅脊曲线弯成弧、连续跨过弧顶。web 端整件刚体实例做不出这一步 —— 末件
 * 在弧顶露出朝天的方口、左右两坡各停一件断开（图见 docs/63）。
 *
 * 这里按源码口径把**真模型顶点**沿曲线重映射：脊筒长轴 vx∈[0,0.5] 变成曲线
 * 全局弧长，截面 (vy,vz) 用该处切向标架重建。用的还是 `acaAssets.blend` 导出的
 * 真几何，只是不再整件实例化 —— 符合「模型必须与真 blend 一致」的约束。
 *
 * 弧顶闭合验证（scripts/analyze/_tmp-bend.ts，硬山卷棚）：变形底中线从檐口
 * y=1.750 连续走到 y=0，精确落在曲线末端真值；末件截面切向水平 ty=-1，镜像后
 * 两半端口在 y=0 正对，不留方口。
 */
import { BufferAttribute, BufferGeometry, DoubleSide, type Material, type Mesh } from 'three';
import type { RidgeFront } from '../core/spec/ridge';
import type { TileDim } from '../core/spec/tile';
import { makePath, at, frameAt, isRoundRidge, capArcRange, type Path } from './ridge-geo';
import { mirrorSigns } from './tile-geo';
import { up } from './geom';
import { bisectArrays } from './bisect';

/** 脊筒资产长轴长度（tileScale=1），与 ridge-geo.ts 的 RIDGE_TOP_ASSET_X 同源 */
const ASSET_X = 0.5;

/**
 * 沿曲线把脊筒顶点重映射，生成一整条连续弯筒的 BufferGeometry（已含镜像两半）。
 *
 * 顶点级公式（Blender Z-up 系，导出时 export_yup=False）：
 *   全局弧长 S = start + vx·tileScale  （vx∈[0,0.5] 是资产局部长轴）
 *   p,t = at(path,S);  标架 = frameAt(t,tilt)
 *   world = p + ey·(vy·scale) + ez·(vz·scale)
 * 长轴分量被「吸收」进沿曲线的推进，所以整条筒是连续弯的，没有逐件的端面。
 */
export function buildBentRidgeGeometry(
  it: RidgeFront,
  asset: BufferGeometry,
  dim: TileDim,
): BufferGeometry | null {
  return buildBentSegmentGeometry(it, asset, dim, it.ridgeAfterOffsetX, null);
}

/**
 * 山尖补筒（硬山 / 悬山 / 歇山的山尖）：垂脊兽后段沿曲线真弯铺到中轴 y=0，
 * 越过中轴的那一小段由 y=0 平面 `bisect` 整切（= 源码 `addBisect` / mirror 的
 * `use_bisect`），两半在吻兽座底下平口对接。直筒阵列已由 `capArcRange` 在起点前停。
 */
export function buildCapBentGeometry(
  it: RidgeFront,
  asset: BufferGeometry,
  dim: TileDim,
): BufferGeometry | null {
  const range = capArcRange(it, dim.tileScale);
  if (!range) return null;
  return buildBentSegmentGeometry(it, asset, dim, range.start, range.end);
}

/** 沿曲线把脊筒顶点重映射到弧长区间 [start, end]；end=null 表示铺到曲线末端 */
function buildBentSegmentGeometry(
  it: RidgeFront,
  asset: BufferGeometry,
  dim: TileDim,
  start: number,
  end: number | null,
): BufferGeometry | null {
  const path: Path | null = makePath(it.curvePoints);
  if (!path) return null;

  const scale = dim.tileScale;
  const tilt = it.curveTilt ?? 0;
  const srcPos = asset.getAttribute('position') as BufferAttribute | undefined;
  const srcNormal = asset.getAttribute('normal') as BufferAttribute | undefined;
  const srcUv = asset.getAttribute('uv') as BufferAttribute | undefined;
  if (!srcPos) return null;

  // 一件脊筒只覆盖 ASSET_X·scale（≈0.5）弧长，而兽后段从 start 到弧顶往往
  // 两米以上。必须沿曲线阵列多件才能铺满（源码 ARRAY+CURVE 就是这么做的）。
  // 件数取覆盖整段所需的最小整数，再把剩余弧长均分，末件精确落在 path.len
  // （y=0），不在弧顶堆积被 clamp 成一团的端面。
  /** 起点在进深方向的正侧（前后坡）；重映射后以它为基准判定越轴 */
  const centerSide = Math.sign(path.pts[0][1]);
  /** 需要在 y=0 平面切齐（山尖尖顶族）；卷棚末点 y=0 是弧顶，不能切 */
  const needClip = end !== null && centerSide !== 0;
  const tail = at(path, path.len);
  const tailFrame = frameAt(tail.t, tilt);

  /**
   * 越过中轴的**延伸量**（源码「脊筒伸进吻兽座、超出部分被裁掉」）。
   *
   * 只在弧长处收边，端面仍是「垂直于切向」的斜切面：两半镜像后各斜一个方向、
   * 正面看就是三角形透空洞，吻兽座盖不住。必须让脊筒真的穿过 y=0 平面，再用
   * `bisect` 整切 —— 切口才是平的。
   *
   * 延伸量取「截面在进深方向的最大偏移 ÷ 末端切向的进深分量」，保证截面最外侧
   * 那个顶点也越过平面；曲线末端切向几乎平行于中轴时（分母→0）兜底封顶。
   */
  let margin = 0;
  if (needClip) {
    let offMax = 0;
    for (let k = 0; k < srcPos.count; k++) {
      const off =
        (tailFrame.ey[1] * srcPos.getY(k) + tailFrame.ez[1] * srcPos.getZ(k)) * scale * centerSide;
      if (off > offMax) offMax = off;
    }
    const ty = tail.t[1] * centerSide; // 朝越轴一侧为负
    margin = Math.min(3, Math.max(0.05, (offMax + 1e-3) / Math.max(-ty, 0.05)));
  }
  /** 铺到平面处的弧长（不含延伸）；缺省 = 曲线末端 */
  const planeArc = end ?? path.len;

  const baseArc = planeArc - start;
  if (baseArc <= 1e-6) return null;
  const pieceArc = ASSET_X * scale;
  /**
   * 件数按「到平面为止」的弧长定，延伸段只追加必要件数 ——
   * 不能把延伸量摊进整段，否则每件都被压短、脊筒的节数变多。
   */
  let pieces = Math.max(1, Math.ceil(baseArc / pieceArc));
  const stepArc = baseArc / pieces;
  if (margin > 0) pieces += Math.ceil(margin / stepArc);
  const sEnd = start + pieces * stepArc;

  /** 弧长采样：越过曲线末端后沿末端切向直延（不是 clamp 成一点） */
  const sampleAt = (S: number) => {
    if (S <= path.len) return at(path, S);
    const d = S - path.len;
    return {
      p: [tail.p[0] + tail.t[0] * d, tail.p[1] + tail.t[1] * d, tail.p[2] + tail.t[2] * d] as [
        number,
        number,
        number,
      ],
      t: tail.t,
    };
  };

  // 顶点属性按「件数 × 镜像份数」复制，索引也要跟着偏移
  const signs = mirrorSigns(it.mirrorAxis);
  const n = srcPos.count;
  const srcIdx = asset.getIndex();

  // ① 先在 Blender Z-up 系里生成「未镜像」的一整段（pieces 件首尾相接）
  const baseP: number[] = [];
  const baseN: number[] = [];
  const baseU: number[] = [];
  const baseIdx: number[] = [];
  for (let piece = 0; piece < pieces; piece++) {
    const vBase = piece * n;
    for (let k = 0; k < n; k++) {
      const vx = srcPos.getX(k);
      const vy = srcPos.getY(k);
      const vz = srcPos.getZ(k);
      // vx∈[0,ASSET_X] 线性映射成本件在曲线上的弧长区间 [piece·step,(piece+1)·step]
      const S = Math.min(start + (piece + vx / ASSET_X) * stepArc, sEnd);
      const { p, t } = sampleAt(S);
      const f = frameAt(t, tilt);
      // 长轴 vx 只用来推进弧长；截面 vy/vz 沿标架的 ey/ez 展开
      baseP.push(
        p[0] + f.ey[0] * vy * scale + f.ez[0] * vz * scale,
        p[1] + f.ey[1] * vy * scale + f.ez[1] * vz * scale,
        p[2] + f.ey[2] * vy * scale + f.ez[2] * vz * scale,
      );
      // 法线同样按标架重映射（截面法向，忽略长轴分量——长轴已卷进曲线）
      let nx = 0,
        ny = 0,
        nz = 0;
      if (srcNormal) {
        const ay = srcNormal.getY(k),
          az = srcNormal.getZ(k);
        nx = f.ey[0] * ay + f.ez[0] * az;
        ny = f.ey[1] * ay + f.ez[1] * az;
        nz = f.ey[2] * ay + f.ez[2] * az;
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl;
        ny /= nl;
        nz /= nl;
      }
      baseN.push(nx, ny, nz);
      if (srcUv) baseU.push(srcUv.getX(k), srcUv.getY(k));
    }
    if (srcIdx) {
      for (let i = 0; i < srcIdx.count; i += 3) {
        baseIdx.push(
          vBase + srcIdx.getX(i),
          vBase + srcIdx.getX(i + 1),
          vBase + srcIdx.getX(i + 2),
        );
      }
    }
  }

  /**
   * ② 中轴 y=0 平面裁剪 —— 等价源码 `addModifierMirror(use_bisect=True)`，
   * 走与瓦面同一套 `utils.addBisect`（`bisect.ts`）。
   *
   * 与「弧长停在中轴」的区别：弧长截断只是让顶点「停」在中轴附近，端面仍垂直于
   * 曲线切向（斜切面）；两半镜像后各斜一个方向、只沿一条线相切，正面看就是一个
   * 三角形透空洞，吻兽座盖不住。这里让脊筒**越过**中轴再整切（见上面 `sEnd` 的
   * 延伸量），切开处的边界才是真正落在 y=0 平面上的平口。
   *
   * **必须在镜像之前裁**：镜像份的 y 是取反的，先镜像再按 side 裁会把整个
   * 镜像份切光（只剩单坡）。
   *
   * 不补封口（`fill=false`）：镜像的另一半端面就在同一平面上，两半贴合即闭合，
   * 补了反而多一道藏在吻兽座里的隔墙。
   */
  let P = baseP;
  let N = baseN;
  let U = baseU;
  let I = baseIdx;
  if (needClip && baseIdx.length) {
    const r = bisectArrays(
      { pos: baseP, nrm: baseN, uv: baseU, idx: baseIdx },
      { co: [0, 0, 0], no: [0, centerSide, 0] },
      true,
      { normalizeNormal: true },
    );
    // 有延伸段却全被切光 = 数据异常（曲线没越过中轴），不要静默退回未裁的筒
    if (!r) return null;
    P = r.pos;
    N = r.nrm;
    U = r.uv;
    I = r.idx;
  }

  // ③ 镜像展开成各手性份（与刚体 pushPiece 同口径：逐轴取反 + 绕序翻转）
  const m = P.length / 3;
  const bp: number[] = [];
  const bn: number[] = [];
  const bu: number[] = [];
  const clipIdx: number[] = [];
  signs.forEach((sign, si) => {
    const off = si * m;
    const flip = sign[0] * sign[1] * sign[2] < 0;
    for (let i = 0; i < m; i++) {
      bp.push(P[i * 3] * sign[0], P[i * 3 + 1] * sign[1], P[i * 3 + 2] * sign[2]);
      bn.push(N[i * 3] * sign[0], N[i * 3 + 1] * sign[1], N[i * 3 + 2] * sign[2]);
    }
    if (srcUv) for (let i = 0; i < m; i++) bu.push(U[i * 2], U[i * 2 + 1]);
    for (let i = 0; i < I.length; i += 3) {
      const a = I[i] + off;
      const b = I[i + 1] + off;
      const c = I[i + 2] + off;
      if (flip) clipIdx.push(a, c, b);
      else clipIdx.push(a, b, c);
    }
  });

  const vcount = bp.length / 3;
  const outPos = new Float32Array(vcount * 3);
  const outNormal = srcNormal ? new Float32Array(vcount * 3) : null;
  const outUv = srcUv ? new Float32Array(vcount * 2) : null;
  for (let i = 0; i < vcount; i++) {
    const wp = up(bp[i * 3], bp[i * 3 + 1], bp[i * 3 + 2]);
    outPos[i * 3] = wp[0];
    outPos[i * 3 + 1] = wp[1];
    outPos[i * 3 + 2] = wp[2];
    if (outNormal) {
      const wn = up(bn[i * 3], bn[i * 3 + 1], bn[i * 3 + 2]);
      outNormal[i * 3] = wn[0];
      outNormal[i * 3 + 1] = wn[1];
      outNormal[i * 3 + 2] = wn[2];
    }
    if (outUv) {
      outUv[i * 2] = bu[i * 2];
      outUv[i * 2 + 1] = bu[i * 2 + 1];
    }
  }

  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(outPos, 3));
  if (outNormal) g.setAttribute('normal', new BufferAttribute(outNormal, 3));
  if (outUv) g.setAttribute('uv', new BufferAttribute(outUv, 2));
  if (clipIdx.length) g.setIndex(clipIdx);
  // 长轴被卷进曲线后法线朝向会变，重算一遍保证脊背受光正确
  g.computeVertexNormals();
  return g;
}

/** 从脊件列表里筛出卷棚罗锅脊（兽后段已由 buildFront 跳过，这里补渲染） */
export function roundRidgeFronts(items: readonly RidgeFront[]): RidgeFront[] {
  return items.filter((it) => {
    if (!it.hasRidgeAfter || it.isSkip) return false;
    const path = makePath(it.curvePoints);
    return path ? isRoundRidge(path) : false;
  });
}

/**
 * 筛出要在山尖补真弯筒的垂脊（硬山 / 悬山 / 歇山）。
 * 与卷棚互斥：卷棚末点 y=0 是弧顶、整段已交给 BentRidge；这里只处理末点
 * 越过中轴 y<0 的尖顶族（直筒阵列已在 capArcRange.start 前停）。
 */
export function capRidgeFronts(items: readonly RidgeFront[], scale: number): RidgeFront[] {
  return items.filter((it) => capArcRange(it, scale) !== null);
}

/** 取兽后脊筒资产的第一个部件的材质（ Glaze ） */
export function bentRidgeMaterial(root: {
  getObjectByName: (n: string) => unknown;
}): Material | null {
  const node = root.getObjectByName('ridge_back') as {
    traverse?: (cb: (o: unknown) => void) => void;
  } | null;
  if (!node?.traverse) return null;
  let mat: Material | null = null;
  node.traverse((o) => {
    const m = o as Mesh;
    if (!mat && m.isMesh && m.material) {
      mat = Array.isArray(m.material) ? m.material[0] : m.material;
    }
  });
  return mat;
}

/** 取兽后脊筒资产的几何（第一个 mesh 部件） */
export function bentRidgeGeometryAsset(root: {
  getObjectByName: (n: string) => unknown;
}): BufferGeometry | null {
  const node = root.getObjectByName('ridge_back') as {
    traverse?: (cb: (o: unknown) => void) => void;
  } | null;
  if (!node?.traverse) return null;
  let geo: BufferGeometry | null = null;
  node.traverse((o) => {
    const m = o as Mesh;
    if (!geo && m.isMesh && m.geometry) geo = m.geometry;
  });
  return geo;
}

export { DoubleSide };
