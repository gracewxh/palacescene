/**
 * 望板（命令式构建）—— 对应 Stage.tsx 的 `WangbanLayer`（阶段 2 批 5 替换）
 * ---------------------------------------------------------------------------
 * 数据：`getPurlinPos` / `getRafterData` / `getCornerRafterData` → `getWangbanData`
 * （`bojiTopZ` 用全量檩位算博脊标高；有斗栱时剖面去掉挑檐桁）→ `wbGeometries`
 * 输出十类三角网格（前后檐 / 两山 / 山花补齐 / 压飞尾 / 翼角 / 卷棚 / 博缝板 /
 * 雪花钉 / 山花 / 象眼板 / 山墙），每类合成一个 Mesh（name `wangban.${type}`）。
 *
 * 材质（与 R3F `WangbanLayer` 逐项对齐）：
 *   · `shanhua_paint`：山花彩画三贴图（diffuse / normal / roughness；
 *     map sRGB、normal/roughness 线性、normalScale = (1.4, 1.4)），roughness 0.92，
 *     metalness 0，DoubleSide；
 *   · 其余：WB_COLOR[type]，roughness 0.82（雪花钉 0.5）、metalness 0（雪花钉 0.2），
 *     DoubleSide。
 *
 * 三张山花贴图未就绪时返回空 group（R3F 侧 `useShanhuaTextures` 会 suspend）。
 */
import {
  DoubleSide,
  Group,
  Mesh,
  MeshStandardMaterial,
  NoColorSpace,
  SRGBColorSpace,
  Vector2,
  type Texture,
} from 'three';
import { assetUrl } from '../../assetUrl';
import {
  SPEC_DEPS,
  bojiTopZ,
  getCornerRafterData,
  getPurlinPos,
  getRafterData,
  getTileDim,
  getWangbanData,
  resolveDougong,
  type BData,
} from '../../core/spec';
import { stageTexAnisotropy } from '../assets';
import { SHANHUA_PAINT_TYPE, WB_COLOR, wbGeometries } from '../wangban-geo';

/**
 * 山花彩画三张图 —— 从用户导出的 `D:/桌面/山花板.glb` 内嵌 `bufferView` 原样提出
 * （材质 `Paint.GableBoard`：`shanhua_Diffuse.jpg` / `shanhua_Normal.png` /
 * `shanhua_Metalness…Roughness`，各 1024²）。
 */
export const SHANHUA_TEX_URLS = [
  assetUrl('/textures/shanhua/shanhua_diffuse.jpg'),
  assetUrl('/textures/shanhua/shanhua_normal.png'),
  assetUrl('/textures/shanhua/shanhua_rough.png'),
];

/** glb 里 normalTexture.scale = 8（Blender 强度 8）；three 直接当 xy 乘数会过强 */
export const SHANHUA_NORMAL_SCALE = new Vector2(1.4, 1.4);

export const WANGBAN_DEPS: readonly (keyof BData)[] = [
  ...new Set<keyof BData>([
    ...SPEC_DEPS.getPurlinPos,
    ...SPEC_DEPS.getRafterData,
    ...SPEC_DEPS.getCornerRafterData,
    ...SPEC_DEPS.getWangbanData,
  ]),
];

export interface WangbanBuildInput {
  b: BData;
  /** `SHANHUA_TEX_URLS` 三张贴图（diffuse / normal / roughness）；未就绪传 null */
  textures?: readonly Texture[] | null;
}

/** 望板层（对应 Stage.tsx `<WangbanLayer>`） */
export function buildWangban({ b, textures }: WangbanBuildInput): Group {
  const root = new Group();
  root.name = 'wangban';
  if (!textures || textures.length < 3) return root;
  const [map, normalMap, roughnessMap] = textures;

  // 与 R3F `useShanhuaTextures` 同口径：diffuse sRGB、法线 / 粗糙度保持线性；
  // 各向异性随设备档位（stageTexAnisotropy 与 Stage TEX_ANISOTROPY 同一判据）
  map.colorSpace = SRGBColorSpace;
  normalMap.colorSpace = NoColorSpace;
  roughnessMap.colorSpace = NoColorSpace;
  const aniso = stageTexAnisotropy();
  for (const t of [map, normalMap, roughnessMap]) {
    t.anisotropy = aniso;
    t.needsUpdate = true;
  }

  const pts = getPurlinPos(b);
  const raft = getRafterData(b, pts);
  // 有斗栱时挑檐桁不进椽望（`dataRafter.getRafterPos` 内部剔除）
  const dg = resolveDougong(b);
  const rp = dg.extend > 1e-9 ? pts.slice(1) : pts;
  // 博脊顶用**全量**檩位算
  const items = getWangbanData(
    b,
    rp,
    raft,
    getCornerRafterData(b, pts, raft),
    bojiTopZ(b, rp, getTileDim(b)),
  );
  const geos = wbGeometries(items, b.DK);
  if (!geos.length) return root;

  for (const [type, g] of geos) {
    const mesh = new Mesh(
      g,
      type === SHANHUA_PAINT_TYPE
        ? new MeshStandardMaterial({
            map,
            normalMap,
            normalScale: SHANHUA_NORMAL_SCALE,
            roughnessMap,
            roughness: 0.92,
            metalness: 0,
            side: DoubleSide,
          })
        : new MeshStandardMaterial({
            color: WB_COLOR[type] ?? '#c0ae8b',
            roughness: type === 'bofeng_nail' ? 0.5 : 0.82,
            metalness: type === 'bofeng_nail' ? 0.2 : 0,
            side: DoubleSide,
          }),
    );
    mesh.name = `wangban.${type}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    root.add(mesh);
  }
  return root;
}
