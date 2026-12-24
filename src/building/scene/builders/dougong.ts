/**
 * 斗栱层（命令式构建）—— 对应 Stage.tsx 的 `DougongLayer` / `Pingbanfangs` /
 * `DgKindLayer` / `DgFangs`（以及 `AssetInstanceBatch`，复用 `./batch.ts`）
 * ---------------------------------------------------------------------------
 * 数据：`getDougongLayout`（平板枋 + 角科 / 柱头科 / 平身科布置）、
 * `getDgFangData`（正心枋 / 拽枋 / 挑檐枋 / 井口枋 / 栱垫板，按 `layoutGap` 分块）。
 *
 * 与 R3F 对照件逐项对齐：
 *   · 平板枋：`pingbanfang.glb` 资产，dim = [len, lh, lw]，位置 (cx·sx, cy·sy, cz)，
 *     `extraRotY = -rz`；mirrorX / mirrorY 展开，cutHalf 裁半长，`dgMasked(…, false)` 隐藏；
 *   · 斗栱：`dg-lod/[balcony-]{kind}-{style}.glb` 模板 → 归零根节点 → prepare →
 *     按变体（仅非平坐的柱头科按 `tail.toFixed(4)` 分组，`stretchTiaojian` 拉梁尾）
 *     拆 part → 每 (变体, part) 一个 InstancedMesh，矩阵 compose(up(x,y,0), rotY(yaw), dg_scale)，
 *     name `dgbatch.${kind}.${variant}.${part}`、userData 与对照件一致；
 *     每朵另留一个空锚点 group（name `dg.${id}`，userData.anchor）；
 *   · 枋子：栱垫板（按 `dgGap` 切块）走 `buildAssetBatch`（name `dgf.board.batch`），
 *     通长枋 / 挑檐枋走 `buildSolidAsset`（name `dgf.${kind}.${id}`，`extraRotY = -rz`）；
 *   · 平坐（roof_style = 9）：模板优先 `balcony-*.glb`，且 `z + h/2` 高于楼板面的枋不画。
 */
import {
  Group,
  InstancedMesh,
  Matrix4,
  Quaternion,
  Vector3,
  type BufferGeometry,
  type Material,
  type Mesh,
  type Object3D,
} from 'three';
import { assetUrl } from '../../assetUrl';
import {
  dgMasked,
  getDgFangData,
  getDougongLayout,
  layoutGap,
  resolveDougong,
  roofOrigin,
  pointHiddenAt,
  type BData,
  type DgFangItem,
  type DgKind,
  type DgMask,
  type DgPlacement,
  type PingbanfangItem,
} from '../../core/spec';
import { prepareStageAsset } from '../assets';
import { up } from '../geom';
import { buildAssetBatch } from './batch';
import { unmarkShared } from './dispose';
import { FANG_BIG_BASE_DIM } from './efang';
import { buildSolidAsset, markAssetResources } from './solid';

/* ---------------------------------------------------------------------------
 * 常量 / 资产（R3F 对照分支从 builders 导入，避免两处漂移）
 * ------------------------------------------------------------------------- */

export type DgAssetKind = DgKind;

/** 空隐藏柱位集合（单栋 / 无接缝时复用，避免每次构建分配） */
const EMPTY_POINTS: ReadonlySet<string> = new Set<string>();

export const PINGBANFANG_URL = assetUrl('/models/solid/pingbanfang.glb');
/** 资产原始尺寸（Stage.tsx `SOLID_ASSET_DIM.pingbanfang`） */
export const PINGBANFANG_BASE_DIM: [number, number, number] = [3.5, 0.16, 0.32];
export const DG_TIAOYAN_URL = assetUrl('/models/solid/dg_tiaoyan.glb');
export const DG_TIAOYAN_BASE_DIM: [number, number, number] = [7, 0.16, 0.08];
export const DG_BOARD_URL = assetUrl('/models/solid/dg_board.glb');
export const DG_BOARD_BASE_DIM: [number, number, number] = [0.88, 0.416, 0.04];
export const DG_BOARD_S_URL = assetUrl('/models/solid/dg_board_s.glb');
export const DG_BOARD_S_BASE_DIM: [number, number, number] = [0.88, 0.256, 0.04];

/** 已导出的屋面斗栱档位（0..5 全导；缺失档回退 style 2） */
export const DG_STYLE_EXPORTED = new Set<number>([0, 1, 2, 3, 4, 5]);
/** 平坐档已导出的资产（`balcony-*.glb`；一斗三升没有平坐平身科） */
export const DG_BALCONY_EXPORTED: Record<DgAssetKind, Set<number>> = {
  corner: new Set<number>([0, 1, 2, 3, 4, 5]),
  pillar: new Set<number>([0, 1, 2, 3, 4, 5]),
  fillgap: new Set<number>([1, 2, 3, 4, 5]),
};

export function dgStyleOf(style: number): number {
  return DG_STYLE_EXPORTED.has(style) ? style : 2;
}

/** 斗栱模板资产地址（平坐且该档已导出平坐资产时用 `balcony-*.glb`） */
export function dgTemplateUrl(kind: DgAssetKind, style: number, balcony = false): string {
  const s = dgStyleOf(style);
  const hasBalcony = balcony && DG_BALCONY_EXPORTED[kind].has(s);
  return assetUrl(`/models/dg-lod/${hasBalcony ? 'balcony-' : ''}${kind}-${s}.glb`);
}

/* ---------------------------------------------------------------------------
 * 斗栱模板工具（yaw / 挑尖梁拉伸 / part 拆分）
 * ------------------------------------------------------------------------- */

/**
 * 斗栱朝向：常规按位置（rx/rz）推算，八边形补间斗栱直接带最终 yaw。
 * 规则见 Stage.tsx 原注释（资产 rz=0 时昂嘴朝 −y）。
 */
export function dgYaw(kind: DgAssetKind, it: DgPlacement): number {
  if (it.yaw !== undefined) return it.yaw;
  if (kind === 'corner') return -it.rz + Math.PI / 2;
  const frontBack = Math.abs(Math.sin(it.rz)) < 1e-6;
  if (frontBack) return it.y < 0 ? Math.PI : 0;
  return it.x > 0 ? Math.PI / 2 : -Math.PI / 2;
}

/**
 * 柱头科挑尖梁尾拉伸：把几何 z 最小端（梁尾）顶点推到 `-tail / s`。
 * 只改克隆几何（不污染模板），梁头段不动。
 */
export function stretchTiaojian(root: Object3D, tail: number, s: number): void {
  const meshes: Mesh[] = [];
  root.traverse((o) => {
    const m = o as Mesh;
    if (m.isMesh && m.geometry) meshes.push(m);
  });
  if (!meshes.length) return;
  let zMin = Infinity;
  for (const m of meshes) {
    const pos = m.geometry.getAttribute('position');
    for (let i = 0; i < pos.count; i++) zMin = Math.min(zMin, pos.getZ(i));
  }
  const target = -tail / s;
  if (!Number.isFinite(target) || Math.abs(target - zMin) < 1e-6) return;
  const eps = 1e-3;
  for (const m of meshes) {
    // clone 会复制共享标记：新几何是本次构建自建、随对象树释放
    const g = unmarkShared(m.geometry.clone());
    const pos = g.getAttribute('position');
    for (let i = 0; i < pos.count; i++) if (pos.getZ(i) <= zMin + eps) pos.setZ(i, target);
    pos.needsUpdate = true;
    g.computeBoundingBox();
    g.computeBoundingSphere();
    m.geometry = g;
  }
}

/** 模板拆 part：每个 mesh 一份几何 + 材质（GLTFLoader 已按 primitive 拆成多个 Mesh） */
export type DgPart = { geometry: BufferGeometry; material: Material | Material[]; name: string };

export function dgParts(root: Object3D): DgPart[] {
  const out: DgPart[] = [];
  root.traverse((o) => {
    const m = o as Mesh;
    if (!m.isMesh || !m.geometry || !m.material) return;
    out.push({ geometry: m.geometry, material: m.material, name: m.name || `part${out.length}` });
  });
  return out;
}

/* ---------------------------------------------------------------------------
 * 平板枋
 * ------------------------------------------------------------------------- */

/** 平板枋（`pingbanfang.glb` 龙纹）：mirrorX/Y 展开 + cutHalf 裁剪 + 掩码隐藏 */
export function buildPingbanfangs(
  items: readonly PingbanfangItem[],
  hide: DgMask | null | undefined,
  scene: Object3D | null | undefined,
): Group {
  const root = new Group();
  root.name = 'pingbanfangs';
  if (!scene) return root;
  items.forEach((p, i) => {
    for (const sx of p.mirrorX ? [-1, 1] : [1]) {
      for (const sy of p.mirrorY ? [-1, 1] : [1]) {
        if (dgMasked(hide, p.cx * sx, p.cy * sy, false)) continue;
        // 两坡顶山面只保留 |y| ≤ cutHalf 的一段（源码 bisect）
        const len = p.cutHalf !== undefined ? Math.abs(p.cutHalf) * 2 : p.lx;
        const node = buildSolidAsset({
          scene,
          baseDim: PINGBANFANG_BASE_DIM,
          dim: [len, p.lh, p.lw],
          location: [p.cx * sx, p.cy * sy, p.cz],
          extraRotY: -p.rz,
          name: `pingbanfang.${i}.${sx}.${sy}`,
        });
        if (node) root.add(node);
      }
    }
  });
  return root;
}

/* ---------------------------------------------------------------------------
 * 斗栱（角科 / 柱头科 / 平身科）合批
 * ------------------------------------------------------------------------- */

export interface DgKindLayerInput {
  kind: DgAssetKind;
  style: number;
  items: readonly DgPlacement[];
  scale: readonly [number, number, number];
  /** 斗栱底面相对柱顶（有平板枋 = 2 DK，否则 0） */
  baseZ: number;
  /** 平坐档（roof_style=9）用 `balcony-*.glb` 矮资产 */
  balcony?: boolean;
  /** 已加载的 `dgTemplateUrl(...)` 原始 GLB scene；未就绪传 null */
  template: Object3D | null | undefined;
}

/**
 * 同种斗栱按 (变体, part) 合批成 InstancedMesh；每朵留一个空锚点 group。
 * `template` 为空 / `items` 为空返回空 group（仍带 baseZ 位移，对应 Suspense fallback）。
 */
export function buildDgKindLayer({
  kind,
  items,
  scale,
  baseZ,
  balcony = false,
  template,
}: DgKindLayerInput): Group {
  const root = new Group();
  root.name = `dougong.${kind}`;
  root.position.set(0, baseZ, 0);
  if (!template || items.length === 0) return root;

  // 模板：clone → 根节点归零（去掉图标库展示位偏移）→ prepare（阴影 / FrontSide）
  const tpl = template.clone(true);
  const first = tpl.children[0];
  if (first) first.position.set(0, 0, 0);
  prepareStageAsset(tpl);
  // 模板几何 / 材质来自 GLB 缓存：标共享，重建时不随对象树释放
  markAssetResources(tpl);

  const s = scale[0];
  const variantOf = (it: DgPlacement) =>
    kind === 'pillar' && !balcony ? it.tail.toFixed(4) : 'static';

  // ① 变体 → parts（仅柱头科非平坐按 tail 分组；stretch 内部 clone 几何，不污染模板）
  const variants = new Map<string, DgPart[]>();
  for (const it of items) {
    const k = variantOf(it);
    if (variants.has(k)) continue;
    if (k === 'static') {
      variants.set(k, dgParts(tpl));
    } else {
      const c = tpl.clone(true);
      stretchTiaojian(c, it.tail, s);
      variants.set(k, dgParts(c));
    }
  }

  // ② 每 (变体, part) 一个 InstancedMesh
  const pos = new Vector3();
  const quat = new Quaternion();
  const axisY = new Vector3(0, 1, 0);
  const scl = new Vector3(scale[0], scale[1], scale[2]);
  const m = new Matrix4();
  for (const [vk, parts] of variants) {
    const insts = items.filter((it) => variantOf(it) === vk);
    for (const p of parts) {
      const inst = new InstancedMesh(p.geometry, p.material, insts.length);
      insts.forEach((it, i) => {
        m.compose(
          pos.set(...up(it.x, it.y, 0)),
          quat.setFromAxisAngle(axisY, dgYaw(kind, it)),
          scl,
        );
        inst.setMatrixAt(i, m);
      });
      inst.instanceMatrix.needsUpdate = true;
      inst.castShadow = true;
      inst.receiveShadow = true;
      // 包围球覆盖本栋斗栱：恢复剔除让屏幕外的整栋不提交（computeBoundingSphere 在下）
      inst.frustumCulled = true;
      inst.name = `dgbatch.${kind}.${vk}.${p.name}`;
      inst.userData = { kind, variant: vk, part: p.name, count: insts.length, balcony };
      inst.computeBoundingSphere();
      root.add(inst);
    }
  }

  // ③ 每朵空锚点（无 mesh / 零绘制，校验脚本与调试定位用）
  for (const it of items) {
    const anchor = new Group();
    anchor.name = `dg.${it.id}`;
    anchor.userData = { anchor: true, kind, variant: variantOf(it), id: it.id };
    anchor.position.set(...up(it.x, it.y, 0));
    anchor.rotation.set(0, dgYaw(kind, it), 0);
    anchor.scale.set(scale[0], scale[1], scale[2]);
    root.add(anchor);
  }
  return root;
}

/* ---------------------------------------------------------------------------
 * 斗栱之间的枋子（正心枋 / 拽枋 / 挑檐枋 / 井口枋 / 栱垫板）
 * ------------------------------------------------------------------------- */

export interface DgFangsAssets {
  fangBig?: Object3D | null;
  dgTiaoyan?: Object3D | null;
  dgBoard?: Object3D | null;
  dgBoardS?: Object3D | null;
}

export interface DgFangsBuildInput {
  items: readonly DgFangItem[];
  /** 实际攒当（`layoutGap(b)`，栱垫板按此切块） */
  dgGap: number;
  /** 一斗三升（extend ≤ 0）用 `dg_board_s` 小号垫板 */
  smallBoard: boolean;
  assets?: DgFangsAssets;
}

/** 枋子：栱垫板按攒切块合批 + 通长枋 / 挑檐枋走 SolidAsset */
export function buildDgFangs({ items, dgGap, smallBoard, assets }: DgFangsBuildInput): Group {
  const root = new Group();
  root.name = 'dgfangs';

  /* 栱垫板：按攒切开逐块合批（每块一幅火焰宝珠，UV 不随长度变） */
  const boardBase = smallBoard ? DG_BOARD_S_BASE_DIM : DG_BOARD_BASE_DIM;
  const boardScene = (smallBoard ? assets?.dgBoardS : assets?.dgBoard) ?? null;
  const boardMatrices: Matrix4[] = [];
  const q = new Quaternion();
  const axisY = new Vector3(0, 1, 0);
  for (const f of items) {
    if (f.kind !== 'board') continue;
    const count = Math.max(1, Math.floor((f.len + 0.001) / (dgGap || f.len)));
    const w = f.len / count;
    const alongY = Math.abs(Math.sin(f.rz)) > 0.5;
    for (let n = 0; n < count; n++) {
      const off = (n + 0.5) * w - f.len / 2;
      boardMatrices.push(
        new Matrix4().compose(
          new Vector3(...up(f.x + (alongY ? 0 : off), f.y + (alongY ? off : 0), f.z)),
          q.setFromAxisAngle(axisY, -f.rz),
          new Vector3(w / boardBase[0], f.h / boardBase[1], f.w / boardBase[2]),
        ),
      );
    }
  }
  if (boardScene && boardMatrices.length > 0) {
    const tpl = boardScene.clone(true);
    prepareStageAsset(tpl);
    root.add(buildAssetBatch({ root: tpl, matrices: boardMatrices, name: 'dgf.board.batch' }));
  }

  /* 通长枋 / 挑檐枋：资产（Paint.Fang / Paint.Cloud），断面按 golden h/w 缩放 */
  for (const f of items) {
    if (f.kind === 'board') continue;
    const tiaoyan = f.kind === 'tiaoyan';
    const node = buildSolidAsset({
      scene: (tiaoyan ? assets?.dgTiaoyan : assets?.fangBig) ?? null,
      baseDim: tiaoyan ? DG_TIAOYAN_BASE_DIM : FANG_BIG_BASE_DIM,
      dim: [f.len, f.h, f.w],
      location: [f.x, f.y, f.z],
      extraRotY: -f.rz,
      name: `dgf.${f.kind}.${f.id}`,
    });
    if (node) root.add(node);
  }
  return root;
}

/* ---------------------------------------------------------------------------
 * 斗栱层根（平板枋 + 三类科 + 枋子）
 * ------------------------------------------------------------------------- */

export interface DougongAssets extends DgFangsAssets {
  pingbanfang?: Object3D | null;
  /** `dgTemplateUrl(kind, style, balcony)` → 已加载 GLB scene（未就绪 / 缺失为 null） */
  dgTemplates?: Record<string, Object3D | null | undefined>;
}

export interface DougongBuildInput {
  b: BData;
  /** 拼接缝等掩码（对应 Stage.tsx `<DougongLayer hide={dgMask}>`） */
  hide?: DgMask | null;
  /**
   * 组合接缝中需隐藏的柱位平面坐标（来自 `hidden_ids` 的 `pillar#` 项，经
   * `hiddenPillarPoints()` 转换）。落在这些柱位上的角科 / 柱头科 / 平身科
   * 与相邻体严格共面 → z-fighting，直接不生成。单栋传空集，行为不变。
   */
  hiddenPillarPoints?: ReadonlySet<string>;
  assets?: DougongAssets;
}

/**
 * 斗栱层（无 `use_dg` / 无柱网时返回空 group）。
 * 根 group 直接挂子层：平板枋 / 角科 / 柱头科 / 平身科 / 枋子，
 * 各 DgKindLayer 自带 `position.y = baseZ`（与 R3F 对照件层级一致）。
 */
export function buildDougong({ b, hide, hiddenPillarPoints, assets }: DougongBuildInput): Group {
  const root = new Group();
  root.name = 'dougong';
  const L = getDougongLayout(b);
  const F = getDgFangData(b);
  if (!L.items.length && !L.pingbanfang.length) return root;

  const style = dgStyleOf(b.dg_style);
  /**
   * 平坐（roof_style=9）专用矮斗栱缺失时：顶面高于楼板面的一律不画
   * （平坐枋本来就止于楼板；见 Stage.tsx DougongLayer 注释）。
   */
  const deckTopRel =
    b.roof_style === 9
      ? roofOrigin(b) + 2 * b.DK - (b.platform_height + b.pillar_height)
      : Infinity;
  const visible = (x: number, y: number) =>
    !dgMasked(hide, x, y) && !pointHiddenAt(hiddenPillarPoints ?? EMPTY_POINTS, x, y);
  /**
   * 栱垫板是按间切块的（`perRoom`），和斗栱 placement 一样可以按窗口逐块隐藏；
   * 只有通长枋 / 平板枋才走 `withWindow=false`（`panel: true` 时整侧收掉）。
   * 若把两者一视同仁用整侧口径，平行式抱厦 / 工字顶靠接缝那半边长檐上
   * 「有斗栱的间」会被连带收掉栱垫板（用户「有斗拱的地方有的没有拱垫板」）。
   */
  const fangItems = F.items.filter(
    (it) =>
      it.z + it.h / 2 <= deckTopRel + 1e-6 &&
      !dgMasked(hide, it.x, it.y, it.kind === 'board') &&
      !pointHiddenAt(hiddenPillarPoints ?? EMPTY_POINTS, it.x, it.y),
  );
  const byKind = (k: DgAssetKind) => L.items.filter((i) => i.kind === k && visible(i.x, i.y));
  const balcony = b.roof_style === 9;
  const corner = byKind('corner');
  const pillar = byKind('pillar');
  const fillgap = byKind('fillgap');

  root.add(buildPingbanfangs(L.pingbanfang, hide, assets?.pingbanfang));

  /* 三类科按 corner → pillar → fillgap 顺序挂载（与 R3F 对照件一致） */
  const templateFor = (kind: DgAssetKind) =>
    assets?.dgTemplates?.[dgTemplateUrl(kind, style, balcony)] ?? null;
  const addLayer = (kind: DgAssetKind, items: readonly DgPlacement[]) => {
    if (items.length === 0) return;
    root.add(
      buildDgKindLayer({
        kind,
        style,
        items,
        scale: b.dg_scale,
        baseZ: L.baseZ,
        balcony,
        template: templateFor(kind),
      }),
    );
  };
  addLayer('corner', corner);
  addLayer('pillar', pillar);
  addLayer('fillgap', fillgap);

  root.add(
    buildDgFangs({
      items: fangItems,
      dgGap: layoutGap(b),
      smallBoard: resolveDougong(b).extend <= 1e-9,
      assets,
    }),
  );
  return root;
}
