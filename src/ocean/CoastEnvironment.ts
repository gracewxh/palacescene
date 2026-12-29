/**
 * 海岸环境控制器：把海洋渲染管线接到编辑器自己的场景 / 相机 / 渲染器上。
 *
 * 与全屏海洋场景（OceanScene，独占 renderer / scene / camera）不同，这里不新建任何
 * 这三者，而是把海面、天空、海床、沙滩裙边、水下粒子、体积云与后处理临时挂进
 * SceneManager 的编辑器场景：
 * - 画面仍由编辑器的 OrbitControls / 漫游相机驱动，建筑、地形、门窗、选中框照常渲染，
 *   并且进入海面的折射 / 反射 / 水深着色——建筑立在岸上、倒影在水里、浅滩透出沙地；
 * - 渲染走海洋的双 pass（折射背景 → HDR 主场景 → 体积云 → 水下吸收 / 泛光 / ACES），
 *   相机低于波面即切换为水下视角（Snell 窗 / 体积光 / 海雪）；
 * - 编辑器地形外圈补一圈向海床倾斜的沙滩裙边（按地形边缘高度实时重建），让默认平地
 *   就是一座被沙滩与海包围的岛；漫游时沿裙边走下沙滩即可进入海中。
 *
 * 由 SceneManager 创建 / 释放；禁用时完整恢复编辑器原有的天空、雾、清屏色。
 */
import * as THREE from 'three';
import { Sky } from './Sky.js';
import { Ocean, OCEAN_CONFIG } from './Ocean.js';
import { Floor } from './Floor.js';
import { Particles } from './Particles.js';
import { Post } from './Post.js';
import { Clouds } from './Clouds.js';
import {
  COAST_HALF,
  COAST_SEABED_Y,
  COAST_SKIRT_WIDTH,
  DEFAULT_COAST_SEA_LEVEL,
  coastGroundY,
} from '../scene/coastGround';
import { compassSunDirection } from './solarPath';
import {
  hasPascalWater,
  setPascalWaterSurfaceVisible,
  setPoolRefractionTarget,
  setPoolUnderwaterMatrices,
  syncPascalWaterSky,
} from '../pascalWater';
import {
  TERRAIN_COLS,
  TERRAIN_SEG,
  TERRAIN_VERTEX_COUNT,
  readTerrainHeights,
} from '../builders/terrainBuilder';
import { DEFAULT_OCEAN_PRESET, applyOceanPreset, type OceanPresetApplier } from './presets';
import {
  OCEAN_PARAM_BY_ID,
  applyOceanParams,
  getAllOceanParams,
  readOceanParam,
  writeOceanParam,
  type OceanParamAccessors,
  type OceanParamValue,
  type OceanParamValues,
} from './oceanParams';

/** 与海洋 Floor 默认深度一致的海床标高 */
const FLOOR_DEPTH = -COAST_SEABED_Y;
/** 裙边径向分段数 */
const SKIRT_RINGS = 8;
/** 干沙 / 湿沙颜色（线性空间，配合顶点色） */
const SAND_DRY = new THREE.Color(0.72, 0.63, 0.47);
const SAND_WET = new THREE.Color(0.36, 0.3, 0.21);
/** 人工湖 / 天然湖水下体积吸收颜色（与编辑器湖下雾同色） */
const LAKE_UNDERWATER_COLOR = new THREE.Color('#1e7b96');

/** 由 WeatherController 提供的云后粒子叠加接口 */
export interface WeatherOverlay {
  readonly particleMeshes: THREE.Mesh[];
  setOverlayDepth(depth: THREE.DepthTexture | null, width: number, height: number): void;
}

export interface CoastEnvironmentOptions {
  /** 海平面高度（世界 Y），默认略低于地形基准面 */
  seaLevel?: number;
  /** 初始海洋预设名 */
  preset?: string;
  /** 初始画布逻辑尺寸 */
  width?: number;
  height?: number;
  /** 相机越过水线（进入 / 离开水下）时回调 */
  onUnderwaterChange?: (underwater: boolean) => void;
  /** 太阳方向变化（初始化 / 切换预设）时回调，供编辑器场景光照共享同一个太阳 */
  onSunChange?: (sunDir: THREE.Vector3) => void;
  /** 需要恢复的自定义海洋参数（在预设之后应用） */
  params?: OceanParamValues;
  /**
   * 是否启用海面层（海面 / 海床 / 水下粒子 / 沙滩裙边 / 水下状态），默认 true。
   * false 时仅启用海岸的环境层（大气天空 / 体积云 / 太阳 / Post.js 后处理），
   * 供没有海岸的雨雪天气继承同一套环境系统；53 项参数容器仍完整保留可读写。
   */
  seaEnabled?: boolean;
}

/** HDR 主场景 MSAA 采样数：开启后屋檐 / 栏杆 / 屋脊等斜边获得硬件抗锯齿 */
export const HDR_MSAA_SAMPLES = 4;

/** 按渲染器物理像素建立渲染目标，避免高 DPI 屏上半分辨率上采样导致建筑发虚 */
function drawingSizeOf(
  renderer: THREE.WebGLRenderer,
  cssWidth: number,
  cssHeight: number,
): [number, number] {
  const dpr = renderer.getPixelRatio?.() ?? 1;
  return [Math.max(1, Math.round(cssWidth * dpr)), Math.max(1, Math.round(cssHeight * dpr))];
}

function makeSceneRT(w: number, h: number, samples = 0): THREE.WebGLRenderTarget {
  const rt = new THREE.WebGLRenderTarget(w, h, {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
    samples,
  });
  rt.depthTexture = new THREE.DepthTexture(w, h);
  rt.depthTexture.type = THREE.UnsignedIntType;
  // 体积云 / 雨雪 / 树冠遮挡都采样这张深度，MSAA resolve 时必须把深度一并解析出来
  rt.resolveDepthBuffer = true;
  return rt;
}

function disposeRenderTarget(rt: THREE.WebGLRenderTarget): void {
  rt.depthTexture?.dispose();
  rt.dispose();
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** 简易 2D 哈希：沙粒明暗扰动 */
function grainHash(x: number, z: number): number {
  const s = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * 构建沙滩裙边网格：四条梯形条带首尾相接，围住整块地形。
 * 每个顶点高度都用 coastGroundY 计算，和漫游地面判定完全一致。
 */
function buildSkirtGeometry(heights: ArrayLike<number>, seaLevel: number): THREE.BufferGeometry {
  const half = COAST_HALF;
  const outer = half + COAST_SKIRT_WIDTH;
  const seg = TERRAIN_SEG;
  const cols = seg + 1;
  const rows = SKIRT_RINGS + 1;
  const vertsPerSide = cols * rows;
  const positions = new Float32Array(4 * vertsPerSide * 3);
  const colors = new Float32Array(4 * vertsPerSide * 3);
  const indices: number[] = [];

  // 每边：内边起点 + 沿边方向（u）；外边起点 + 沿边方向（u）；内外边之间 t 向外。
  // 方向取法保证 du × dt 始终朝上，配合下方三角形绕序得到朝上的法线。
  const sides = [
    { ix: -half, iz: -half, ux: 1, uz: 0, ox: -outer, oz: -outer, vx: 1, vz: 0 },
    { ix: half, iz: half, ux: -1, uz: 0, ox: outer, oz: outer, vx: -1, vz: 0 },
    { ix: half, iz: -half, ux: 0, uz: 1, ox: outer, oz: -outer, vx: 0, vz: 1 },
    { ix: -half, iz: half, ux: 0, uz: -1, ox: -outer, oz: outer, vx: 0, vz: -1 },
  ];

  for (let s = 0; s < sides.length; s += 1) {
    const side = sides[s];
    const base = s * vertsPerSide;
    for (let j = 0; j < rows; j += 1) {
      const t = j / SKIRT_RINGS;
      for (let i = 0; i < cols; i += 1) {
        const u = i / seg;
        const inX = side.ix + side.ux * u * half * 2;
        const inZ = side.iz + side.uz * u * half * 2;
        const outX = side.ox + side.vx * u * outer * 2;
        const outZ = side.oz + side.vz * u * outer * 2;
        const px = inX + (outX - inX) * t;
        const pz = inZ + (outZ - inZ) * t;
        const py = coastGroundY(px, pz, heights);
        const vi = base + j * cols + i;
        positions[vi * 3] = px;
        positions[vi * 3 + 1] = py;
        positions[vi * 3 + 2] = pz;
        // 干沙 → 湿沙随海平面变化：水线附近 0.85m 内渐变为深色湿沙
        const wet = smoothstep(seaLevel + 0.85, seaLevel + 0.05, py);
        const grain = 0.9 + 0.1 * grainHash(px, pz);
        colors[vi * 3] = (SAND_DRY.r + (SAND_WET.r - SAND_DRY.r) * wet) * grain;
        colors[vi * 3 + 1] = (SAND_DRY.g + (SAND_WET.g - SAND_DRY.g) * wet) * grain;
        colors[vi * 3 + 2] = (SAND_DRY.b + (SAND_WET.b - SAND_DRY.b) * wet) * grain;
      }
    }
    for (let j = 0; j < SKIRT_RINGS; j += 1) {
      for (let i = 0; i < seg; i += 1) {
        const a = base + j * cols + i;
        const b = base + (j + 1) * cols + i;
        const c = base + j * cols + i + 1;
        const d = base + (j + 1) * cols + i + 1;
        indices.push(a, c, b, c, d, b);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export class CoastEnvironment {
  private readonly scene: THREE.Scene;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly onUnderwaterChange: ((underwater: boolean) => void) | undefined;
  private readonly onSunChange: ((sunDir: THREE.Vector3) => void) | undefined;

  private readonly root: THREE.Group;
  private readonly sky: Sky;
  private readonly ocean: Ocean;
  private readonly floor: Floor;
  private readonly particles: Particles;
  private readonly post: Post;
  private readonly clouds: Clouds;
  /** 最近一帧接入的雨雪叠加层，卸载时需解除深度纹理绑定 */
  private overlay: WeatherOverlay | null = null;

  private refractionRT: THREE.WebGLRenderTarget;
  private hdrRT: THREE.WebGLRenderTarget;

  private readonly sunDir = new THREE.Vector3();
  private sunElevation = 22;
  private sunAzimuth = 108;
  private currentPreset = DEFAULT_OCEAN_PRESET;
  private seaLevel = DEFAULT_COAST_SEA_LEVEL;
  private readonly seaEnabled: boolean;
  private cloudShadowStrength = 0.5;
  private gravity = 20;
  private autoRotate = false;

  private width = 1;
  private height = 1;
  private time = 0;
  private dt = 0;
  private underwater = false;
  private active3d = true;
  private disposed = false;

  private readonly invProjView = new THREE.Matrix4();

  // 编辑器原有渲染状态（禁用时恢复）
  private readonly savedBackground: THREE.Scene['background'];
  private readonly savedFog: THREE.Fog | THREE.FogExp2 | null;
  private readonly savedClearColor = new THREE.Color();
  private readonly savedClearAlpha: number;

  // 沙滩裙边
  private skirt: THREE.Mesh | null = null;
  private skirtSeaLevel = Number.NaN;
  private readonly boundary = new Float32Array(4 * TERRAIN_COLS);
  private readonly skirtSnapshot = new Float32Array(4 * TERRAIN_COLS);

  constructor(
    scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    camera: THREE.PerspectiveCamera,
    options: CoastEnvironmentOptions = {},
  ) {
    this.scene = scene;
    this.renderer = renderer;
    this.onUnderwaterChange = options.onUnderwaterChange;
    this.onSunChange = options.onSunChange;
    this.seaLevel = Number.isFinite(options.seaLevel)
      ? (options.seaLevel as number)
      : DEFAULT_COAST_SEA_LEVEL;
    this.seaEnabled = options.seaEnabled ?? true;
    this.currentPreset = options.preset ?? DEFAULT_OCEAN_PRESET;
    this.width = Math.max(1, options.width ?? 1);
    this.height = Math.max(1, options.height ?? 1);

    this.updateSunDir();

    this.sky = new Sky(this.sunDir);
    // 编辑器相机 far 已设为 8000（与上游一致），天空球半径 6000m 与海面远景雾
    // uFogDensity = 0.00045 可原样生效，无需缩放天空球或改写任何海洋参数。
    const [rw, rh] = drawingSizeOf(renderer, this.width, this.height);
    this.ocean = new Ocean(this.sunDir, new THREE.Vector2(rw, rh));
    this.floor = new Floor(this.sunDir, FLOOR_DEPTH);
    this.particles = new Particles(5000, 160);

    this.ocean.uniforms.uNear.value = camera.near;
    this.ocean.uniforms.uFar.value = camera.far;
    this.ocean.uniforms.uSurfaceY.value = this.seaLevel;

    this.root = new THREE.Group();
    this.root.name = 'coast';
    // 无海岸时只挂载环境层（天空），海面 / 海床 / 水下粒子仅作为参数容器保留在内存中
    this.root.add(this.sky.mesh);
    if (this.seaEnabled) {
      this.root.add(this.ocean.mesh, this.floor.mesh, this.particles.points);
    }
    scene.add(this.root);

    // 接管背景与雾：海景用程序化大气与自带距离雾，编辑器纯色背景 / 雾暂时收起
    this.savedBackground = scene.background;
    scene.background = null;
    this.savedFog = scene.fog;
    scene.fog = null;
    renderer.getClearColor(this.savedClearColor);
    this.savedClearAlpha = renderer.getClearAlpha();

    this.refractionRT = makeSceneRT(rw, rh);
    this.hdrRT = makeSceneRT(rw, rh, HDR_MSAA_SAMPLES);
    this.bindRefractionTargets();

    this.post = new Post(renderer, rw, rh, this.sunDir, OCEAN_CONFIG.deepColor);
    this.clouds = new Clouds(renderer, rw, rh, { scale: 0.5 });

    this.setCloudsEnabled(true);
    this.setPreset(this.currentPreset);
    if (options.params) applyOceanParams(options.params, this.makeAccessors());
    this.applySun();
    if (this.seaEnabled) this.syncSkirt(scene);
  }

  // -------------------------------------------------------------------------
  //  对外 API
  // -------------------------------------------------------------------------

  /** 画布尺寸变化：重建渲染目标并同步分辨率类 uniform */
  setSize(width: number, height: number): void {
    if (this.disposed) return;
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    const [rw, rh] = drawingSizeOf(this.renderer, w, h);
    disposeRenderTarget(this.refractionRT);
    disposeRenderTarget(this.hdrRT);
    this.refractionRT = makeSceneRT(rw, rh);
    this.hdrRT = makeSceneRT(rw, rh, HDR_MSAA_SAMPLES);
    this.bindRefractionTargets();
    this.ocean.setResolution(rw, rh);
    this.post.setSize(rw, rh);
    this.clouds.setSize(rw, rh);
  }

  /** 设置海平面高度（世界 Y） */
  setSeaLevel(y: number): void {
    if (this.disposed || !Number.isFinite(y) || y === this.seaLevel) return;
    this.seaLevel = y;
    this.ocean.uniforms.uSurfaceY.value = y;
    // 湿沙带随水线变化：下一帧 syncSkirt 会按新海平面重建
    this.skirtSeaLevel = Number.NaN;
  }

  /** 应用海洋电影预设（太阳 / 水色 / 波浪 / 云 / 后期一起切换） */
  setPreset(name: string): void {
    if (this.disposed) return;
    const ok = applyOceanPreset(name, this.makeApplier());
    if (ok) this.currentPreset = name;
  }

  getPreset(): string {
    return this.currentPreset;
  }

  /** 读取上游 52 个可调参数中的某一项（颜色为 #rrggbb） */
  getOceanParam(id: string): OceanParamValue {
    const spec = OCEAN_PARAM_BY_ID.get(id);
    if (!spec) throw new Error(`未知海洋参数：${id}`);
    return readOceanParam(spec, this.makeAccessors());
  }

  /** 设置上游 52 个可调参数中的某一项 */
  setOceanParam(id: string, value: OceanParamValue): void {
    const spec = OCEAN_PARAM_BY_ID.get(id);
    if (!spec) throw new Error(`未知海洋参数：${id}`);
    writeOceanParam(spec, value, this.makeAccessors());
  }

  /** 读取全部 52 项参数快照（供参数面板回显） */
  getAllOceanParams(): OceanParamValues {
    return getAllOceanParams(this.makeAccessors());
  }

  isUnderwater(): boolean {
    return this.underwater;
  }

  /**
   * 3D 视图 / 其他视图（2D 俯视、分屏）切换：
   * 海岸双 pass 只用于 3D 透视视图；2D 与分屏暂时收起海岸对象并恢复编辑器背景与雾。
   */
  setViewport3d(active: boolean): void {
    if (this.disposed || this.active3d === active) return;
    this.active3d = active;
    this.root.visible = active;
    this.scene.background = active ? null : this.savedBackground;
    // 编辑器雾只在非 3D 视图恢复（3D 海景用海面自带的距离雾，场景雾会叠加在建筑上）
    this.scene.fog = active ? null : this.savedFog;
    if (!active) this.renderer.setClearColor(this.savedClearColor, this.savedClearAlpha);
  }

  /** 每帧推进：波浪 / 海床 / 天空 / 粒子 / 水下状态 / 裙边同步 / 云影 uniform */
  update(dt: number, camera: THREE.PerspectiveCamera): void {
    if (this.disposed) return;
    const step = Math.min(Math.max(dt, 0), 0.05);
    this.dt = step;
    this.time += step;

    this.sky.update(camera, this.time);
    if (!this.seaEnabled) return;

    this.ocean.update(this.time, camera);
    this.floor.update(this.time, camera);
    this.particles.update(this.time, camera);
    this.syncSkirt(this.scene);

    // 相机所在水柱的波面高度（CPU 端精确求值）判断是否入水
    const surfaceH = this.ocean.heightAt(camera.position.x, camera.position.z, this.time);
    const underwater = camera.position.y < surfaceH - 0.15;
    if (underwater !== this.underwater) {
      this.underwater = underwater;
      this.onUnderwaterChange?.(underwater);
    }

    const ou = this.ocean.uniforms;
    ou.uCameraUnderwater.value = underwater ? 1 : 0;
    ou.uProjMatrix.value.copy(camera.projectionMatrix);
    this.post.underwaterMat.uniforms.uTime.value = this.time;

    // 云影与体积云层同步（漂移 / 覆盖率）
    const cu = this.clouds.uniforms;
    if (this.clouds.enabled) {
      ou.uCloudShadow.value = this.cloudShadowStrength;
      ou.uCloudPlaneY.value = cu.uBase.value + cu.uHeight.value * 0.5;
      ou.uCloudScale.value = cu.uNoiseScale.value;
      ou.uCloudCoverage.value = cu.uCoverage.value * (1 - cu.uHeightFalloff.value * 0.5);
      ou.uCloudDrift.value.copy(cu.uDrift.value);
    } else {
      ou.uCloudShadow.value = 0;
    }
  }

  /**
   * 3D 视图下渲染一帧：折射背景 → HDR 主场景 → 体积云 → 云后雨雪 → 水下 / 泛光 / ACES。
   * 雨雪粒子不参与主场景 pass（也不写深度），避免体积云把它们误当成远景天空而覆盖；
   * 云合成之后再单独绘制，并复用主场景深度做遮挡，保证建筑 / 地形仍能挡住雨雪。
   * lakeUnderwater 为人工湖 / 天然湖的水下状态：此时云先合成、再由水体吸收，
   * 保证体积云始终位于水下画面之后，不会盖在湖底与水面之前。
   */
  render(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    overlay?: WeatherOverlay,
    lakeUnderwater?: { surfaceY: number } | null,
  ): void {
    if (this.disposed || !this.active3d) return;
    // 湖 / 河与海洋共用同一真实太阳方向、云覆盖率与涟漪细节（只读同步，不改任何海洋参数）
    syncPascalWaterSky(this.sunDir, this.sky.uniforms.uCloudCover.value, {
      scale: this.ocean.uniforms.uDetailScale.value,
      strength: this.ocean.uniforms.uDetailStrength.value,
      windDir: this.ocean.uniforms.uWindDir.value,
    });
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, this.width, this.height);
    renderer.setClearColor(OCEAN_CONFIG.deepColor, 1);

    this.overlay = overlay ?? null;
    const particles = overlay?.particleMeshes ?? [];
    const particleVisibility = particles.map((p) => p.visible);
    for (const p of particles) p.visible = false;

    const seaUnderwater = this.seaEnabled && this.underwater;
    const lakeUnder = !seaUnderwater ? (lakeUnderwater ?? null) : null;
    const localizedUnderwater = seaUnderwater || lakeUnder !== null;

    // Pass A：折射背景（隐藏水面，保留湖底、地形与天空）。
    // 湖面水下时也必须刷新，否则水面着色器会一直读到入水前的旧帧，
    // 导致仰视时天空 / 树木与湖底错位，斯涅尔窗无法得到当前帧的真实外界。
    const hasWater = hasPascalWater(scene);
    if ((this.seaEnabled || hasWater) && (!localizedUnderwater || lakeUnder !== null)) {
      this.applyPassVisibility(true);
      if (hasWater) setPascalWaterSurfaceVisible(scene, false);
      renderer.setRenderTarget(this.refractionRT);
      renderer.render(scene, camera);
      if (hasWater) {
        setPascalWaterSurfaceVisible(scene, true);
        setPoolRefractionTarget(
          this.refractionRT.texture,
          this.refractionRT.depthTexture,
          this.refractionRT.width,
          this.refractionRT.height,
        );
      }
    }

    // Pass B：完整场景（含海面，无海岸时仅天空 + 建筑）→ HDR 缓冲
    if (this.seaEnabled) this.applyPassVisibility(false);
    else this.sky.mesh.visible = true;
    renderer.setRenderTarget(this.hdrRT);
    renderer.render(scene, camera);

    // 主场景深度已完整生成，且不含透明雨雪：恢复粒子可见性并绑定深度纹理
    for (let i = 0; i < particles.length; i += 1) particles[i].visible = particleVisibility[i];
    overlay?.setOverlayDepth(this.hdrRT.depthTexture, this.hdrRT.width, this.hdrRT.height);

    // 体积云：从场景深度出发的低分辨率 HDR 步进
    if (this.clouds.enabled && this.hdrRT.depthTexture) {
      this.clouds.render(this.dt, camera, this.hdrRT.depthTexture);
    }

    // 后期：云合成先于水下体积吸收，保证水下时云在水的后面；再雨雪 + 泛光 + ACES
    const uw = this.post.underwaterMat.uniforms;
    if (lakeUnder !== null) {
      // 浅湖水体：只保留柔和青蓝水色，让水面外的树、天空与云层透出清晰透视
      uw.uExtinction.value.set(0.075, 0.048, 0.035);
      uw.uDeepColor.value.copy(LAKE_UNDERWATER_COLOR);
      uw.uShaftColor.value.setRGB(0.85, 0.98, 0.95);
      uw.uShaftDensity.value = 0.02;
      uw.uMaxDist.value = 24;
      uw.uFogStrength.value = 1;
    } else {
      uw.uExtinction.value.set(0.05, 0.031, 0.022);
      uw.uDeepColor.value.copy(OCEAN_CONFIG.deepColor);
      uw.uShaftColor.value.setRGB(1.0, 0.98, 0.9);
      uw.uShaftDensity.value = 0.05;
      uw.uMaxDist.value = 140;
      uw.uFogStrength.value = 1;
    }
    if (lakeUnder !== null) setPoolUnderwaterMatrices(camera);
    this.invProjView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).invert();
    this.post.render(this.hdrRT, {
      invProjView: this.invProjView,
      cameraPos: camera.position,
      camera,
      overlayParticles: particles,
      sunDir: this.sunDir,
      time: this.time,
      underwater: localizedUnderwater,
      surfaceY: lakeUnder !== null ? lakeUnder.surfaceY : this.seaLevel,
      cloudTexture: this.clouds.enabled ? this.clouds.texture : null,
    });
  }

  /** 卸载：移除海岸对象、释放全部 GPU 资源，并恢复编辑器渲染状态 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    // hdrRT 即将释放，先解除雨雪粒子的深度采样，避免关闭环境后采样已释放纹理
    this.overlay?.setOverlayDepth(null, 1, 1);
    this.overlay = null;

    this.scene.remove(this.root);
    // 无海面层时海面对象未挂载，临时收进 root 以便下方统一释放其几何与材质
    if (!this.seaEnabled) {
      this.root.add(this.ocean.mesh, this.floor.mesh, this.particles.points);
    }
    const materials = new Set<THREE.Material>();
    this.root.traverse((obj) => {
      if (
        !(obj instanceof THREE.Mesh) &&
        !(obj instanceof THREE.Line) &&
        !(obj instanceof THREE.Points)
      ) {
        return;
      }
      obj.geometry.dispose();
      const mat = obj.material;
      if (Array.isArray(mat)) {
        for (const m of mat) materials.add(m);
      } else {
        materials.add(mat);
      }
    });
    for (const mat of materials) mat.dispose();
    this.root.clear();
    this.skirt = null;

    // 渲染目标与全屏后处理（上游 JS 类的私有字段在这里显式收窄后释放）
    disposeRenderTarget(this.refractionRT);
    disposeRenderTarget(this.hdrRT);
    const post = this.post as unknown as {
      sceneRT: THREE.WebGLRenderTarget;
      sceneRT2: THREE.WebGLRenderTarget;
      brightRT: THREE.WebGLRenderTarget;
      blurA: THREE.WebGLRenderTarget;
      blurB: THREE.WebGLRenderTarget;
      underwaterMat: THREE.ShaderMaterial;
      brightMat: THREE.ShaderMaterial;
      blurMat: THREE.ShaderMaterial;
      compositeMat: THREE.ShaderMaterial;
      cloudCompositeMat: THREE.ShaderMaterial;
      quad: { dispose?: () => void };
    };
    disposeRenderTarget(post.sceneRT);
    disposeRenderTarget(post.sceneRT2);
    disposeRenderTarget(post.brightRT);
    disposeRenderTarget(post.blurA);
    disposeRenderTarget(post.blurB);
    post.underwaterMat.dispose();
    post.brightMat.dispose();
    post.blurMat.dispose();
    post.compositeMat.dispose();
    post.cloudCompositeMat.dispose();
    post.quad.dispose?.();

    const clouds = this.clouds as unknown as {
      rtCur: THREE.WebGLRenderTarget;
      rtHistA: THREE.WebGLRenderTarget;
      rtHistB: THREE.WebGLRenderTarget;
      material: THREE.ShaderMaterial;
      resolveMat: THREE.ShaderMaterial;
      quad: { dispose?: () => void };
      resolveQuad: { dispose?: () => void };
    };
    disposeRenderTarget(clouds.rtCur);
    disposeRenderTarget(clouds.rtHistA);
    disposeRenderTarget(clouds.rtHistB);
    clouds.material.dispose();
    clouds.resolveMat.dispose();
    clouds.quad.dispose?.();
    clouds.resolveQuad.dispose?.();

    // 恢复编辑器渲染状态
    this.renderer.setRenderTarget(null);
    this.renderer.setScissorTest(false);
    this.renderer.setClearColor(this.savedClearColor, this.savedClearAlpha);
    this.scene.background = this.savedBackground;
    this.scene.fog = this.savedFog;
  }

  // -------------------------------------------------------------------------
  //  内部实现
  // -------------------------------------------------------------------------

  private makeApplier(): OceanPresetApplier {
    return {
      setUniform: (group, key, value) => {
        const target = (
          group === 'ocean'
            ? this.ocean.uniforms
            : group === 'composite'
              ? this.post.compositeMat.uniforms
              : group === 'underwater'
                ? this.post.underwaterMat.uniforms
                : this.clouds.uniforms
        ) as Record<string, { value: unknown } | undefined>;
        const uniform = target[key];
        if (!uniform) return;
        if (typeof value === 'string') {
          const color = uniform.value as { set?: (hex: string) => void };
          if (typeof color?.set === 'function') color.set(value);
        } else {
          uniform.value = value;
        }
      },
      setSun: (el, az) => this.setSunAngles(el, az),
    };
  }

  private setSunAngles(el: number, az: number): void {
    this.sunElevation = el;
    this.sunAzimuth = az;
    this.applySun();
  }

  private updateSunDir(): void {
    // 罗盘方位：0°=北(+Z)、90°=东(-X)、180°=南(-Z)、270°=西(+X)
    this.sunDir.copy(compassSunDirection(this.sunElevation, this.sunAzimuth));
  }

  private applySun(): void {
    this.updateSunDir();
    this.sky.setSun(this.sunDir);
    this.ocean.setSun(this.sunDir);
    this.floor.setSun(this.sunDir);
    this.post.underwaterMat.uniforms.uSunDir.value.copy(this.sunDir);
    const night = THREE.MathUtils.smoothstep(-this.sunDir.y, 0, 0.31);
    this.post.underwaterMat.uniforms.uShaftColor.value.setRGB(
      1.0 - 0.55 * night,
      0.98 - 0.32 * night,
      0.9 + 0.10 * night,
    );
    this.clouds.setSun(this.sunDir);
    // 海洋侧参数一个不动，仅把同一个太阳方向通知编辑器场景光照
    this.onSunChange?.(this.sunDir.clone());
  }

  private setCloudsEnabled(on: boolean): void {
    this.clouds.enabled = on;
    const cover = on ? 0.25 : 1.0;
    this.sky.uniforms.uCloudCover.value = cover;
    this.ocean.uniforms.uCloudCover.value = cover;
    this.ocean.uniforms.uCloudShadow.value = on ? this.cloudShadowStrength : 0;
  }

  /** 全量参数读写适配器（与 OceanScene 共用 oceanParams.ts 的通用逻辑） */
  private makeAccessors(): OceanParamAccessors {
    return {
      uniforms: (group) => {
        if (group === 'ocean') return this.ocean.uniforms as Record<string, { value: unknown }>;
        if (group === 'composite') {
          return this.post.compositeMat.uniforms as Record<string, { value: unknown }>;
        }
        if (group === 'underwater') {
          return this.post.underwaterMat.uniforms as Record<string, { value: unknown }>;
        }
        return this.clouds.uniforms as Record<string, { value: unknown }>;
      },
      getBloomStreak: () => this.post.bloomStreak,
      setBloomStreak: (value) => { this.post.bloomStreak = value; },
      getGravity: () => this.gravity,
      setGravity: (value) => { this.gravity = value; },
      getAutoRotate: () => this.autoRotate,
      setAutoRotate: (value) => { this.autoRotate = value; },
      getCloudsEnabled: () => this.clouds.enabled,
      setCloudsEnabled: (value) => this.setCloudsEnabled(value),
      getCloudShadowStrength: () => this.cloudShadowStrength,
      setCloudShadowStrength: (value) => {
        this.cloudShadowStrength = value;
        this.ocean.uniforms.uCloudShadow.value = this.clouds.enabled ? value : 0;
      },
      getSun: () => ({ elevation: this.sunElevation, azimuth: this.sunAzimuth }),
      setSun: (el, az) => this.setSunAngles(el, az),
      getSwellLength: () => (2 * Math.PI) / this.ocean.uniforms.uBaseFreq.value,
      setSwellLength: (value) => {
        if (value > 0) this.ocean.uniforms.uBaseFreq.value = (2 * Math.PI) / value;
      },
    };
  }

  /** 把当前折射目标绑到海面 uniform（初始值为 null 的 uniform 需要显式收窄类型） */
  private bindRefractionTargets(): void {
    const ou = this.ocean.uniforms as unknown as {
      uRefractionTex: { value: THREE.Texture | null };
      uDepthTex: { value: THREE.Texture | null };
    };
    ou.uRefractionTex.value = this.refractionRT.texture;
    ou.uDepthTex.value = this.refractionRT.depthTexture;
  }

  private applyPassVisibility(refractionPass: boolean): void {
    if (refractionPass) {
      // 水面下的背景：天空 + 海床 + 建筑 / 地形（不含水面 / 漂浮粒子）
      this.ocean.mesh.visible = false;
      this.sky.mesh.visible = true;
      this.floor.mesh.visible = true;
      this.particles.points.visible = false;
    } else {
      this.ocean.mesh.visible = true;
      this.sky.mesh.visible = !this.underwater;
      this.floor.mesh.visible = true;
      this.particles.points.visible = this.underwater;
    }
  }

  /** 读取地形边缘高度并在地形 / 海平面变化时重建沙滩裙边 */
  private syncSkirt(scene: THREE.Scene): void {
    const terrainObj = scene.getObjectByName('terrain');
    const terrainMesh = terrainObj instanceof THREE.Mesh ? terrainObj : null;
    const boundary = this.boundary;
    let boundaryValid = false;
    if (terrainMesh) {
      const pos = terrainMesh.geometry.getAttribute('position');
      if (pos && pos.count >= TERRAIN_VERTEX_COUNT) {
        for (let i = 0; i < TERRAIN_COLS; i += 1) {
          boundary[i] = pos.getY(i); // 北边 iz=0
          boundary[TERRAIN_COLS + i] = pos.getY(TERRAIN_SEG * TERRAIN_COLS + i); // 南边
          boundary[2 * TERRAIN_COLS + i] = pos.getY(i * TERRAIN_COLS); // 西边
          boundary[3 * TERRAIN_COLS + i] = pos.getY(i * TERRAIN_COLS + TERRAIN_SEG); // 东边
        }
        boundaryValid = true;
      }
    }
    if (!boundaryValid) boundary.fill(0);

    if (this.skirt !== null && this.skirtSeaLevel === this.seaLevel) {
      let same = true;
      for (let i = 0; i < boundary.length; i += 1) {
        if (boundary[i] !== this.skirtSnapshot[i]) {
          same = false;
          break;
        }
      }
      if (same) return;
    }

    const heights = terrainMesh
      ? readTerrainHeights(terrainMesh.geometry)
      : new Float32Array(TERRAIN_VERTEX_COUNT);
    const geo = buildSkirtGeometry(heights, this.seaLevel);
    if (this.skirt === null) {
      const material = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.95,
        metalness: 0,
        envMapIntensity: 0.25,
      });
      const mesh = new THREE.Mesh(geo, material);
      mesh.name = 'coast-skirt';
      mesh.frustumCulled = false;
      mesh.receiveShadow = true;
      this.root.add(mesh);
      this.skirt = mesh;
    } else {
      this.skirt.geometry.dispose();
      this.skirt.geometry = geo;
    }
    this.skirtSnapshot.set(boundary);
    this.skirtSeaLevel = this.seaLevel;
  }
}
