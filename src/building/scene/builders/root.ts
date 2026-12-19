/**
 * 古建整栋命令式总装（阶段 2 批 8）
 * ---------------------------------------------------------------------------
 * 替代 Stage.tsx 的 `<StageScene>` React 装配树：按同一个 `BuildingInstanceView`
 * 顺序调用已迁移的 17 组 `buildXxx()`，产出可直接 `scene.add()` 的 `Group`。
 * 这样古建与编辑器共用唯一的 renderer / scene / 光照（场景效果里的 StaticShadow /
 * ShadowFit / ClayMode 不再挂到古建上，改由编辑器主场景统一提供）。
 *
 * 与对照件的口径一致性：
 *   · 楼层 / 组合开关（isTerrace / isPingzuo / noPlatform / show*）逐行照搬；
 *   · 三层 ClipWrap（all / base / roof-core）用 `applyClipWrapToTree` 等价实现；
 *   · 瓦作层自己的 `cuts.target` 分流留在 `buildTileLayer` 内；
 *   · 根 name / position / rotation / userData.buildingId 与 BuildingRoot 一致。
 */
import { Group, type Object3D, type Texture } from 'three';
import {
  computeSplice,
  getFloorGrid,
  roofOrigin,
  type BData,
  type BuildingInstance,
  type ClipRegion,
  type DgMask,
} from '../../core/spec';
import type { BuildingRec, DecorItem } from '../../types';
import { decorBlocksQueti } from '../../decor';
import { buildDecorations, DECOR_ASSET_URLS, type DecorAssets } from './decor';
import { up } from '../geom';
import { instanceQuaternion } from '../instance';
import { buildBawangquan, BAWANGQUAN_URL } from './bawangquan';
import { buildBeams } from './beams';
import {
  buildDougong,
  DG_BOARD_S_URL,
  DG_BOARD_URL,
  DG_TIAOYAN_URL,
  dgStyleOf,
  dgTemplateUrl,
  PINGBANFANG_URL,
} from './dougong';
import {
  buildEfang,
  buildJinfang,
  FANG_BIG_URL,
  FANG_SMALL_URL,
  FANG_TEX_URLS,
  PAINT_RED_URL,
  YOUEDIANBAN_URL,
} from './efang';
import { buildOctagonFrame } from './octagon';
import {
  buildPillarAxes,
  buildPillarGrid,
  HANGING_PILLAR_URL,
  PILLARBASE_URL,
  PILLAR_URL,
} from './pillars';
import { buildPingzuo, GUAYANBAN_URL } from './pingzuo';
import { buildPurlin, PURLIN_URL } from './purlin';
import { buildQueti, QUETI_URL } from './queti';
import {
  buildRafters,
  CORNERBEAM_S_URL,
  CORNERBEAM_URL,
  FLYRAFTER_URL,
  RAFTER_URL,
} from './rafter';
import { applyClipWrapToTree } from './splice';
import { buildSteps } from './steps';
import { buildTaiming } from './taiming';
import { buildTileLayer, TILE_ASSET_URL } from './tile';
import { buildUpperFrame } from './upperFrame';
import { buildWangban, SHANHUA_TEX_URLS } from './wangban';

/** 全部 GLB / 贴图快照：未就绪的传 null（builder 走程序化占位 / 空 group） */
export interface BuildingRootAssets {
  pillarBase?: Object3D | null;
  pillarBody?: Object3D | null;
  hangingPillar?: Object3D | null;
  fangBig?: Object3D | null;
  fangSmall?: Object3D | null;
  youedianban?: Object3D | null;
  paintRed?: Object3D | null;
  fangTextures?: readonly Texture[] | null;
  queti?: Object3D | null;
  bawangquan?: Object3D | null;
  pingbanfang?: Object3D | null;
  dgTiaoyan?: Object3D | null;
  dgBoard?: Object3D | null;
  dgBoardS?: Object3D | null;
  /** `dgTemplateUrl(kind, style, balcony)` → scene；未就绪的键缺省 */
  dgTemplates?: Readonly<Record<string, Object3D | null | undefined>>;
  guayanban?: Object3D | null;
  purlin?: Object3D | null;
  rafter?: Object3D | null;
  flyrafter?: Object3D | null;
  cornerbeam?: Object3D | null;
  cornerbeamS?: Object3D | null;
  shanhuaTextures?: readonly Texture[] | null;
  tile?: Object3D | null;
  /** ACA 装修附件 GLB + 贴图（未就绪时按纯色盒体回退） */
  decorAssets?: DecorAssets;
}

export interface BuildBuildingRootInput {
  /** 场景实体（位置 / 朝向 / BData / 组合实例） */
  rec: BuildingRec;
  assets?: BuildingRootAssets;
  /** 画布 CSS 尺寸：定位线 LineMaterial.resolution 与 R3F `size` 同口径 */
  resolution?: readonly [number, number];
  /** 装修工具激活时给柱身打拾取标记（合批会跳过这些组，平时关闭以免掉性能） */
  pickEnabled?: boolean;
}

/**
 * 把单个实例装配成一棵子树（对应 `BuildingInstanceView` 的返回值）。
 * 参数顺序 / 分组与 Stage.tsx 逐行对齐，避免主场景与历史对照件出现几何差异。
 */
function buildInstance(
  inst: BuildingInstance,
  cut: readonly ClipRegion[] | null | undefined,
  dgMask: DgMask | null | undefined,
  order: number,
  assets: BuildingRootAssets,
  resolution: readonly [number, number],
  decorations: readonly DecorItem[],
  pickEnabled: boolean,
): Group {
  const b = inst.b;
  const myDecor = decorations.filter((it) => it.instanceId === inst.id);
  const quetiExcluded = new Set(
    myDecor.filter((it) => decorBlocksQueti(it.type)).map((it) => it.bayId),
  );
  const q = instanceQuaternion(inst.rotation);
  const isTerrace = b.combo_type === 'combo_terrace';
  const isPingzuo = b.roof_style === 9;
  const noPlatform = b.combo_type === 'combo_pingzuo' || b.is_showPlatform === false;
  const showPillars = b.is_showPillars;
  const showDg = b.is_showDougong;
  const showBeam = b.is_showBeam;
  const showRafter = b.is_showRafter || b.is_showTiles;

  const allCuts = cut?.filter((c) => c.scope === 'all') ?? [];
  const baseCuts = cut?.filter((c) => c.scope === 'base') ?? [];
  const tileCuts = cut?.filter((c) => c.scope === 'tile') ?? [];
  const roofCuts =
    cut?.filter((c) => c.scope !== 'all' && c.scope !== 'base' && c.scope !== 'tile') ?? [];
  const coreCuts = roofCuts.filter((c) => c.target !== 'ridge');
  const ridgeExempt = roofCuts.some((c) => c.keepRidge);

  const instRoot = new Group();
  instRoot.position.set(...up(...inst.location));
  instRoot.quaternion.copy(q);
  instRoot.userData.instanceId = inst.id;

  /**
   * 与 `<ClipWrap>` 等价：空 cuts 只做静态合批，union 走裁剪面，混合走 shader。
   * `parent` 缺省挂 instRoot；屋面层必须挂到带 roofOrigin 偏移的 group 上，
   * 否则檩 / 椽 / 望板 / 梁架（数据均为屋面相对坐标）会整层掉到地面。
   */
  const wrap = (
    cuts: readonly ClipRegion[],
    fill: (g: Group) => void,
    parent: Group = instRoot,
  ): void => {
    const g = new Group();
    fill(g);
    applyClipWrapToTree(g, cuts);
    parent.add(g);
  };
  const addIf = (g: Group, child: Object3D | null): void => {
    if (child !== null) g.add(child);
  };

  /* ---------- 屋面以外（head） ---------- */
  const head = (g: Group): void => {
    if (!noPlatform) {
      addIf(g, buildTaiming({ b, netX: inst.netX, netY: inst.netY, order }));
      addIf(g, buildSteps({ b, netX: inst.netX, netY: inst.netY }));
    }
    if (!isTerrace && showPillars) {
      const pillars = new Group();
      pillars.position.y = b.platform_height;
      addIf(
        pillars,
        buildPillarGrid({
          b,
          netX: inst.netX,
          netY: inst.netY,
          // 装修工具激活时才给柱身打 acaPick（会跳过静态合批）
          onPick: pickEnabled ? () => undefined : undefined,
          assets: {
            base: assets.pillarBase ?? null,
            body: assets.pillarBody ?? null,
            hanging: assets.hangingPillar ?? null,
          },
        }),
      );
      addIf(
        pillars,
        buildPillarAxes({
          b,
          netX: inst.netX,
          netY: inst.netY,
          resolution,
        }),
      );
      addIf(
        pillars,
        buildEfang({
          b,
          netX: inst.netX,
          netY: inst.netY,
          assets: {
            bigBase: assets.fangBig ?? null,
            smallBase: assets.fangSmall ?? null,
            youedianban: assets.youedianban ?? null,
            textures: assets.fangTextures ?? null,
          },
        }),
      );
      addIf(
        pillars,
        buildJinfang({ b, netX: inst.netX, netY: inst.netY, scene: assets.paintRed ?? null }),
      );
      addIf(
        pillars,
        buildQueti({
          b,
          netX: inst.netX,
          netY: inst.netY,
          scene: assets.queti ?? null,
          excludeBayIds: quetiExcluded,
        }),
      );
      addIf(
        pillars,
        buildBawangquan({
          b,
          netX: inst.netX,
          netY: inst.netY,
          scene: assets.bawangquan ?? null,
        }),
      );
      g.add(pillars);
    }
    // 装修层：台明面之上、柱网同坐标系；即使柱子隐藏也照常显示
    if (!isTerrace && myDecor.length > 0) {
      const decor = new Group();
      decor.position.y = b.platform_height;
      addIf(
        decor,
        buildDecorations({
          b,
          netX: inst.netX,
          netY: inst.netY,
          items: myDecor,
          assets: assets.decorAssets ?? {},
        }),
      );
      if (decor.children.length > 0) g.add(decor);
    }
    if (!isTerrace && showDg) {
      const dougong = new Group();
      dougong.position.y = b.platform_height + b.pillar_height;
      addIf(
        dougong,
        buildDougong({
          b,
          hide: dgMask ?? null,
          assets: {
            pingbanfang: assets.pingbanfang ?? null,
            fangBig: assets.fangBig ?? null,
            dgTiaoyan: assets.dgTiaoyan ?? null,
            dgBoard: assets.dgBoard ?? null,
            dgBoardS: assets.dgBoardS ?? null,
            dgTemplates: assets.dgTemplates ?? {},
          },
        }),
      );
      g.add(dougong);
    }
  };

  /* ---------- 屋面（roofEl） ---------- */
  const roof = (parent: Group): void => {
    // 对应 Stage.tsx `<group position={[0, roofOrigin(inst.b), 0]}>`：
    // 檩 / 椽 / 望板 / 梁架 / 瓦的 z 都是屋面相对坐标，要整体抬到柱顶之上。
    const g = new Group();
    g.position.y = roofOrigin(b);
    parent.add(g);
    if (isPingzuo) {
      addIf(g, buildPingzuo({ b, guayanban: assets.guayanban ?? null }));
      return;
    }
    if (showBeam || showRafter) {
      const core = (cg: Group): void => {
        if (showRafter) addIf(cg, buildPurlin({ b, scene: assets.purlin ?? null }));
        if (showRafter) {
          addIf(
            cg,
            buildRafters({
              b,
              resolution,
              assets: {
                rafter: assets.rafter ?? null,
                flyrafter: assets.flyrafter ?? null,
                cornerbeam: assets.cornerbeam ?? null,
                cornerbeamS: assets.cornerbeamS ?? null,
              },
            }),
          );
        }
        if (showRafter && b.use_wangban) {
          addIf(cg, buildWangban({ b, textures: assets.shanhuaTextures ?? null }));
        }
        if (showBeam) addIf(cg, buildUpperFrame({ b }));
        if (showBeam) addIf(cg, buildBeams({ b }));
      };
      wrap(coreCuts, core, g);
      if (showRafter && b.is_showTiles) {
        addIf(
          g,
          buildTileLayer({
            b,
            scene: assets.tile ?? null,
            cuts: tileCuts.length ? tileCuts : roofCuts,
            ridgeExempt: tileCuts.length === 0 && ridgeExempt,
          }),
        );
      }
    }
  };

  const body = (bg: Group): void => {
    wrap(baseCuts, head, bg);
    if (!isTerrace && (isPingzuo || showBeam || showRafter)) roof(bg);
  };
  wrap(allCuts, body);
  return instRoot;
}

/** 从一组 BData 推导需要预取的斗栱模板 URL（含平坐 balcony 变体） */
export function dgTemplateUrlsOf(b: BData): string[] {
  const style = dgStyleOf(b.dg_style);
  const balcony = b.roof_style === 9;
  return (['corner', 'pillar', 'fillgap'] as const).map((kind) =>
    dgTemplateUrl(kind, style, balcony),
  );
}

/** 全部固定资产 URL（模块级预取用；斗栱模板按 b 动态取，见 `dgTemplateUrlsOf`） */
export const BUILDING_ROOT_ASSET_URLS: readonly string[] = [
  PILLARBASE_URL,
  PILLAR_URL,
  HANGING_PILLAR_URL,
  FANG_BIG_URL,
  FANG_SMALL_URL,
  YOUEDIANBAN_URL,
  PAINT_RED_URL,
  QUETI_URL,
  BAWANGQUAN_URL,
  PINGBANFANG_URL,
  DG_TIAOYAN_URL,
  DG_BOARD_URL,
  DG_BOARD_S_URL,
  GUAYANBAN_URL,
  PURLIN_URL,
  RAFTER_URL,
  FLYRAFTER_URL,
  CORNERBEAM_URL,
  CORNERBEAM_S_URL,
  TILE_ASSET_URL,
  ...DECOR_ASSET_URLS,
];

/** 全部固定贴图 URL（模块级预取用） */
export const BUILDING_ROOT_TEXTURE_URLS: readonly string[] = [
  ...FANG_TEX_URLS,
  ...SHANHUA_TEX_URLS,
];

/**
 * 整栋古建根：位置 / 朝向 / userData 与阶段 1 的 BuildingRoot 完全一致，
 * 可直接挂进编辑器主场景；拆掉时 `disposeBuiltObject(root)` 即可。
 */
export function buildBuildingRoot({
  rec,
  assets = {},
  resolution = [1, 1],
  pickEnabled = false,
}: BuildBuildingRootInput): Group {
  const root = new Group();
  root.name = `building.${rec.id}`;
  root.position.set(...rec.location);
  root.rotation.y = rec.rotationY;
  root.userData.buildingId = rec.id;

  const b = rec.b;
  const grid = getFloorGrid(b);
  const solo: BuildingInstance[] = [
    {
      id: 'main',
      name: 'main',
      b,
      netX: grid.netX,
      netY: grid.netY,
      location: [0, 0, 0],
      rotation: [0, 0, 0],
      comboType: b.combo_type,
    },
  ];
  const list = rec.instances?.length ? rec.instances : solo;
  const splice = computeSplice(list);

  list.forEach((inst, i) => {
    if (inst.b.combo_type === 'combo_octagon') {
      const style = dgStyleOf(inst.b.dg_style);
      root.add(
        buildOctagonFrame({
          b: inst.b,
          assets: {
            pillar: assets.pillarBody ?? null,
            fangBig: assets.fangBig ?? null,
            fangTextures: assets.fangTextures ?? null,
            dgCorner: assets.dgTemplates?.[dgTemplateUrl('corner', style)] ?? null,
            dgFillgap: assets.dgTemplates?.[dgTemplateUrl('fillgap', style)] ?? null,
            dgTiaoyan: assets.dgTiaoyan ?? null,
            dgBoard: assets.dgBoard ?? null,
            dgBoardS: assets.dgBoardS ?? null,
            rafter: assets.rafter ?? null,
            flyrafter: assets.flyrafter ?? null,
            tile: assets.tile ?? null,
            purlin: assets.purlin ?? null,
          },
        }),
      );
      return;
    }
    root.add(
      buildInstance(
        inst,
        splice.cuts[i],
        splice.dgMasks[i],
        i,
        assets,
        resolution,
        rec.decorations,
        pickEnabled,
      ),
    );
  });

  return root;
}
