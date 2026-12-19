/**
 * 八角攒尖亭（命令式构建）—— 对应 Stage.tsx 的 `OctagonFrame` / `OctagonRafters` /
 * `OctagonTiles`（阶段 2 批 6 替换）
 * ---------------------------------------------------------------------------
 * 八角亭是独立数据层（`core/spec/octagon.ts`）：自算柱网 / 八坡举折 / 放射瓦网格 /
 * 放射椽位 / 连檐 / 望板 / 宝顶，不读四角亭的檩位 / 椽位输出。
 *
 * 渲染复用已迁移的命令式构建器：
 *   · 柱身 `buildPillarBodies`（`pillar.glb`）
 *   · 相邻柱额枋：`fangBeamGeometryCached` 六棱柱 + `fangMaterialOf` 彩画材质
 *   · 角科 / 平身科 `buildDgKindLayer`（`dg-lod` 模板）+ `buildDgFangs`
 *   · 放射椽 `buildRafterBatch`（`rafter.glb` / `flyrafter.glb`）
 *   · 八坡瓦面 / 宝顶 `buildTileAssetLoader`（`tile-assets-lod.glb`）
 *   · 正心桁 / 挑檐桁 `buildSolidAsset`（`purlin.glb`）
 * 其余小件（连檐方木、望板三角网）按对照件逐项直接建网格。
 *
 * 资产未就绪时对应部分跳过（不抛错）；`OctagonNode` 订阅资产加载完成后重建，
 * 与 R3F 对照件的 Suspense 口径一致。
 */
import {
  BufferGeometry,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
  BoxGeometry,
  type Object3D,
  type Texture,
} from 'three';
import {
  DEFAULT_DK,
  FANG_TABLE,
  buildTileFaces,
  buildTilePieces,
  getOctagonFinial,
  getOctagonLianyan,
  getOctagonRafters,
  getOctagonScale,
  getOctagonTileMeshes,
  getOctagonTiers,
  getOctagonWangban,
  getTileDim,
  layoutGap,
  resolveDougong,
  roofOrigin,
  type BData,
  type DgFangItem,
  type DgPlacement,
  type TileKind,
} from '../../core/spec';
import { up } from '../geom';
import { TILE_COLORS, TILE_NODE, tileMatrices } from '../tile-geo';
import { buildDgFangs, buildDgKindLayer, dgStyleOf } from './dougong';
import { FANG_BEVEL, fangBeamGeometryCached, fangMaterialOf } from './efang';
import { buildPillarBodies, type BodyItem } from './pillars';
import { PURLIN_BASE_DIM } from './purlin';
import {
  buildRafterBatch,
  prepareRafterTemplate,
  type RafterSection,
  type RafterSolid,
} from './rafter';
import { buildSolidAsset } from './solid';
import { buildTileAssetLoader } from './tile';

/** 八角亭资产集合（原始 GLB scene；未就绪传 null / 缺省） */
export interface OctagonAssets {
  /** `pillar.glb` */
  pillar?: Object3D | null;
  /** `fang_big.glb`（柱间额枋材质基座） */
  fangBig?: Object3D | null;
  /** `FANG_TEX_URLS` 同序 8 张贴图（全部就绪才出额枋） */
  fangTextures?: readonly Texture[] | null;
  /** 角科模板（`dgTemplateUrl('corner', style)` 原始 scene） */
  dgCorner?: Object3D | null;
  /** 平身科模板（`dgTemplateUrl('fillgap', style)` 原始 scene） */
  dgFillgap?: Object3D | null;
  /** `dg_tiaoyan.glb` */
  dgTiaoyan?: Object3D | null;
  /** `dg_board.glb` */
  dgBoard?: Object3D | null;
  /** `dg_board_s.glb` */
  dgBoardS?: Object3D | null;
  /** `rafter.glb` */
  rafter?: Object3D | null;
  /** `flyrafter.glb` */
  flyrafter?: Object3D | null;
  /** `tile-assets-lod.glb`（八坡瓦面 + 宝顶） */
  tile?: Object3D | null;
  /** `purlin.glb` */
  purlin?: Object3D | null;
}

export interface OctagonBuildInput {
  b: BData;
  assets?: OctagonAssets;
}

/** 八角攒尖亭根（对应 Stage.tsx `<OctagonFrame>`） */
export function buildOctagonFrame({ b, assets = {} }: OctagonBuildInput): Group {
  const root = new Group();
  root.name = 'octagon';

  // 全部几何来自八角亭独立数据层（不读四角亭檩位 / 椽位 / 瓦面网格）
  const scale = getOctagonScale(b);
  const tiers = getOctagonTiers(b, scale);
  const R = scale.R;
  const ext = resolveDougong(b).extend;
  const ring = scale.ring;
  const sides = scale.sides;
  const dim = getTileDim(b);
  const wReal = b.tile_width_real > 1e-6 ? b.tile_width_real : dim.eaveTileWidth * 2;
  /** 八坡放射瓦网格（数据层自算） */
  const tileMeshes = getOctagonTileMeshes(b, scale, tiers, dim, wReal);
  /** 八坡放射椽位（数据层自算） */
  const octRafters = getOctagonRafters(b, scale, tiers);

  const pillarItems: BodyItem[] = ring.map((v, k) => ({
    id: `oct.${k}`,
    x: v.x,
    y: v.y,
    z: b.platform_height,
    dim: [b.pillar_diameter, b.pillar_diameter, b.pillar_height],
  }));

  const style = dgStyleOf(b.dg_style);
  const baseZ = b.use_pingbanfang ? 2 * b.DK : 0;
  const cornerItems: DgPlacement[] = ring.map((v, k) => ({
    id: `corner.${k}`,
    kind: 'corner',
    x: v.x,
    y: v.y,
    // 角科在方形亭子里按「东南角 rz=0、逐角 90°」摆；八边形沿用同一口径。
    rz: v.phi + Math.PI / 4,
    mirrorX: false,
    mirrorY: false,
    tail: 0,
    alt: false,
  }));
  const fillItems: DgPlacement[] = sides.map((s) => ({
    id: `fill.${s.k}`,
    kind: 'fillgap',
    x: s.cx,
    y: s.cy,
    rz: s.ang,
    // 环形每边朝向不同：常规 dgYaw 只认「前后/两山」四向，这里直给最终 yaw。
    yaw: Math.PI / 2 - Math.atan2(s.cy, s.cx),
    mirrorX: false,
    mirrorY: false,
    tail: 0,
    alt: false,
  }));

  /** 八边形每边的斗栱枋：正心枋 / 挑檐枋 / 井口枋 / 栱垫板，按边中朝向摆放 */
  const dgFangs: DgFangItem[] = [];
  const fangTpl = FANG_TABLE[style] ?? FANG_TABLE[2];
  const dgScale = b.dg_scale;
  for (const t of fangTpl) {
    // 局部 +y = 室内侧；八边形上就是沿边中法线向内退 t.y。
    const off = t.y * dgScale[1];
    sides.forEach((side) => {
      const phi = Math.atan2(side.cy, side.cx);
      dgFangs.push({
        id: `${t.name}.oct.${side.k}`,
        name: t.name,
        kind: t.kind,
        x: side.cx - off * Math.cos(phi),
        y: side.cy - off * Math.sin(phi),
        z: baseZ + t.z * dgScale[2],
        len: side.len,
        w: t.w * dgScale[1],
        h: t.h * dgScale[2],
        rz: side.ang,
      });
    });
  }

  /* ---------------- 大木架：柱身 / 额枋 / 斗栱 ---------------- */
  if (assets.pillar) {
    root.add(buildPillarBodies({ items: pillarItems, scene: assets.pillar }));
  }

  const bevel = FANG_BEVEL * (b.DK / DEFAULT_DK);
  const hE = 6 * b.DK;
  const fangTop = b.platform_height + b.pillar_height - 0.001;
  const fangMat = fangMaterialOf(
    assets.fangBig,
    assets.fangTextures,
    { tex: 'xl', alt: false },
    true,
  );
  if (fangMat) {
    for (const s of sides) {
      const mesh = new Mesh(fangBeamGeometryCached(s.len, 4.8 * b.DK, hE, bevel), fangMat);
      mesh.name = `fang.efang.oct.${s.k}`;
      mesh.position.set(...up(s.cx, s.cy, fangTop - hE / 2));
      mesh.rotation.set(0, 0, s.ang);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      root.add(mesh);
    }
  }

  /* 柱头角科 + 额枋上的补间斗栱（平身科）+ 斗栱枋 */
  const dgRoot = new Group();
  dgRoot.position.set(0, b.platform_height + b.pillar_height, 0);
  dgRoot.add(
    buildDgKindLayer({
      kind: 'corner',
      style,
      items: cornerItems,
      scale: b.dg_scale,
      baseZ,
      template: assets.dgCorner,
    }),
  );
  dgRoot.add(
    buildDgKindLayer({
      kind: 'fillgap',
      style,
      items: fillItems,
      scale: b.dg_scale,
      baseZ,
      template: assets.dgFillgap,
    }),
  );
  dgRoot.add(
    buildDgFangs({
      items: dgFangs,
      dgGap: layoutGap(b),
      smallBoard: resolveDougong(b).extend <= 1e-9,
      assets: {
        fangBig: assets.fangBig,
        dgTiaoyan: assets.dgTiaoyan,
        dgBoard: assets.dgBoard,
        dgBoardS: assets.dgBoardS,
      },
    }),
  );
  root.add(dgRoot);

  /* ---------------- 屋面各层（都在 roofOrigin 局部系里） ---------------- */
  const roof = new Group();
  roof.position.set(0, roofOrigin(b), 0);

  // 八坡放射椽位（Blender 资产：檐椽/花椽圆椽 + 飞椽方椽，沿坡密集排列）
  const dk = b.DK;
  const round: RafterSection = { round: true, radius: 0.75 * dk, section: [1.5 * dk, 1.5 * dk] };
  const square: RafterSection = { round: false, radius: 0, section: [1.5 * dk, 1.5 * dk] };
  const solids: RafterSolid[] = octRafters.map((r) => ({
    pts: [up(r.p0[0], r.p0[1], r.p0[2]), up(r.p1[0], r.p1[1], r.p1[2])],
    color: r.kind === 'fly' ? '#7d6240' : '#9a7b4f',
    shape: r.kind === 'fly' ? square : round,
    assetKey: r.kind === 'fly' ? 'flyrafter' : 'rafter',
  }));
  const tplRafter = prepareRafterTemplate(assets.rafter);
  const tplFly = prepareRafterTemplate(assets.flyrafter);
  roof.add(buildRafterBatch(solids, tplRafter, tplFly));

  // 八坡攒尖瓦面：8 个三角坡网格，瓦垄放射汇顶
  const tileScene = assets.tile ?? null;
  if (b.is_showTiles && tileMeshes.length > 0 && tileScene) {
    const all: Record<string, Matrix4[]> = {};
    const push = (node: string, m: Matrix4) => {
      (all[node] ??= []).push(m);
    };
    for (const mesh of tileMeshes) {
      // 沿坡向内上、横向逆时针绕八边形 → cross 的 z 为负，需翻法线朝上
      const faces = buildTileFaces(mesh, true);
      const pieces = buildTilePieces(faces, mesh.cols, dim, wReal, true, true);
      const mats = tileMatrices(pieces, [false, false, false], dim.tileScale);
      for (const kind of ['flat', 'circular', 'eave', 'drip'] as TileKind[]) {
        for (const m of mats[kind]) push(TILE_NODE[kind], m);
      }
    }
    const idx = Math.min(Math.max(b.tile_color | 0, 0), TILE_COLORS.length - 1);
    const tilesGroup = new Group();
    for (const [node, mats] of Object.entries(all)) {
      for (const inst of buildTileAssetLoader(tileScene, node, mats, idx)) tilesGroup.add(inst);
    }
    roof.add(tilesGroup);
  }

  // 连檐：小连檐（檐椽头）+ 大连檐（飞椽头），沿八边形每条边一根方木
  const lianyan = getOctagonLianyan(b, scale);
  lianyan.forEach((ln, li) => {
    const mesh = new Mesh(
      new BoxGeometry(ln.len, ln.r, ln.r),
      new MeshStandardMaterial({ color: '#5a4018', roughness: 0.88 }),
    );
    mesh.name = `lianyan.oct.${li < 8 ? 'small' : 'big'}.${ln.k}`;
    mesh.position.set(...up(ln.cx, ln.cy, ln.z));
    mesh.rotation.set(0, 0, ln.ang);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    roof.add(mesh);
  });
  root.add(roof);

  // 望板：八块从檐口收向攒尖顶点的三角板
  const wangbanGeo = new BufferGeometry();
  {
    const ro = roofOrigin(b);
    const tris = getOctagonWangban(scale, b.DK);
    const pos: number[] = [];
    for (const t of tris) {
      for (const p of t) pos.push(...up(p[0], p[1], ro + p[2]));
    }
    wangbanGeo.setAttribute('position', new Float32BufferAttribute(pos, 3));
    wangbanGeo.computeVertexNormals();
  }
  const wangban = new Mesh(
    wangbanGeo,
    new MeshStandardMaterial({
      color: '#b08a3f',
      roughness: 0.86,
      side: DoubleSide,
    }),
  );
  wangban.name = 'wangban.oct';
  wangban.castShadow = true;
  wangban.receiveShadow = true;
  root.add(wangban);

  // 宝顶：Blender 资产 ridge_baoding（tile-assets.glb 的 PagodaTop.001）
  const finialMatrix = (() => {
    const ro = roofOrigin(b);
    const z = getOctagonFinial(scale, b.DK).z + ro;
    const ts = getTileDim(b).tileScale;
    // Blender Z-up → three Y-up：绕 X 轴 −90°（局部 +Z → 世界 +Y）
    const q = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -Math.PI / 2);
    return new Matrix4().compose(new Vector3(0, z, 0), q, new Vector3(ts, ts, ts));
  })();
  if (tileScene) {
    for (const inst of buildTileAssetLoader(tileScene, 'ridge_baoding', [finialMatrix], 0)) {
      root.add(inst);
    }
  }

  // 正心桁（柱心一圈）+ 挑檐桁（外挑 ext 一圈）
  const purlinScene = assets.purlin ?? null;
  if (purlinScene) {
    const purlinD = 4 * b.DK;
    const zhengZ = roofOrigin(b) + scale.zZheng;
    const tiaoZ = roofOrigin(b) + scale.zTiao;
    for (const s of sides) {
      const node = buildSolidAsset({
        scene: purlinScene,
        baseDim: PURLIN_BASE_DIM,
        dim: [s.len, purlinD, purlinD],
        location: [s.cx, s.cy, zhengZ],
        rotation: [0, 0, s.ang],
        name: `purlin.zhengxin.oct.${s.k}`,
      });
      if (node) root.add(node);
    }
    if (ext > 1e-9) {
      const outerR = R + ext;
      for (const s of sides) {
        const len = s.len * (outerR / R);
        const node = buildSolidAsset({
          scene: purlinScene,
          baseDim: PURLIN_BASE_DIM,
          dim: [len, purlinD, purlinD],
          location: [(s.cx / R) * outerR, (s.cy / R) * outerR, tiaoZ],
          rotation: [0, 0, s.ang],
          name: `purlin.tiaoyan.oct.${s.k}`,
        });
        if (node) root.add(node);
      }
    }
  }

  return root;
}
