import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { CanvasEventSink, CanvasPointerEventType } from '../tools/types';
import type { ViewMode } from '../types';
import { editorSunFromOceanSun } from './coastSun';
import { TIME_OF_DAY_PRESETS } from '../weather/presets';
import { COMFORT_LIGHTING } from './envLighting';
import { PreviewOverlay } from './previewOverlay';
import { CoastEnvironment } from '../ocean/CoastEnvironment';
import { compassSunDirection, DEFAULT_SOLAR_DAY, solarAnglesAtHour } from '../ocean/solarPath';
import { DEFAULT_OCEAN_PRESET } from '../ocean/presets';
import { heightAt, readTerrainHeights, TERRAIN_VERTEX_COUNT } from '../builders/terrainBuilder';
import { GroundCompass } from './GroundCompass';
import type { OceanParamValue, OceanParamValues } from '../ocean/oceanParams';
import { DEFAULT_ENV_PARAMS, ENV_PARAM_BY_ID } from '../ocean/environmentParams';
import { DEFAULT_COAST_SEA_LEVEL } from './coastDefaults';
import type { WeatherController } from '../weather/WeatherController';
import {
  applyOrthoView,
  ORTHO_CAMERA_Y,
  ORTHO_DEFAULT_HALF_HEIGHT,
  ORTHO_FAR,
  ORTHO_NEAR,
  panOrthoCenter,
  pointerInOrthoViewport,
  splitViewports,
  viewportAtPointer,
  zoomOrthoHalfHeight,
} from './viewCamera';
import type { PointerCameraViewport } from './viewCamera';
import { lakeUnderwaterAt } from '../pascalWater/waterStore';
import {
  hasPascalWater,
  poolWaveSimulation,
  setPascalWaterLighting,
  setPascalWaterSurfaceVisible,
  setPoolRefractionTarget,
  useWaterStore,
} from '../pascalWater';
import { initGlacialRiverController, type GlacialRiverController } from '../river';

const BACKGROUND_COLOR = 0x1b1b1b;

const CAMERA_FOV = 55;
const CAMERA_NEAR = 0.1;
// 与上游 WaterThreeJS-main 的相机远裁剪面一致：天空球半径 6000m 与海面
// uFogDensity=0.00045 都按 8000m 视距设计，原样保留参数即可正常显示海岸。
const CAMERA_FAR = 8000;
const CAMERA_START = new THREE.Vector3(11, 9.5, 14);
const ORBIT_TARGET = new THREE.Vector3(0, 1, 0);

const SUN_COLOR = 0xfff0d8;
const SUN_INTENSITY = 2.5;
const SUN_POSITION = new THREE.Vector3(32, 44, 20);
/** 建筑阴影质量参数：361 万像素贴图 + 跟随视点的 ±25m 正交相机 ≈ 82 texel/m */
export const SHADOW_QUALITY = {
  mapSize: 4096,
  cameraHalf: 25,
  cameraFar: 130,
  bias: -0.0002,
  normalBias: 0.025,
  /** 阴影相机跟随视点时的网格对齐步长（米），避免平移时阴影边缘逐帧抖动 */
  centerSnap: 8,
} as const;

/** 阴影相机中心按网格对齐到视点，避免缓慢平移时阴影边缘逐帧抖动 */
export function snapShadowCenter(
  target: THREE.Vector3,
  step: number = SHADOW_QUALITY.centerSnap,
): THREE.Vector3 {
  return new THREE.Vector3(
    Math.round(target.x / step) * step + 0,
    0,
    Math.round(target.z / step) * step + 0,
  );
}

/** 渲染器像素比上限：编辑器与古建叠加层共用（保证两画布物理分辨率一致） */
export const MAX_PIXEL_RATIO = 2;

/** 统一环境配置：是否启用环境层、是否生成海面、海平面高度、海洋预设 */
export interface CoastConfig {
  enabled: boolean;
  /** 右侧环境面板「海洋」开关：true 时生成海面 / 沙滩 / 水下，false 时仅环境层 */
  seaEnabled?: boolean;
  seaLevel: number;
  preset: string;
  /** 自定义环境参数（构造 / 切预设后恢复） */
  params?: OceanParamValues;
  /** 是否在地面上立实景指南针与太阳轨迹弧线（默认 true） */
  compassEnabled?: boolean;
  /** 12 月日期（1~31，默认冬至 21 日） */
  solarDay?: number;
}

/**
 * 主渲染器配置（单独导出便于在 node 环境用假 renderer 测试，无需 WebGL 上下文）。
 *
 * `localClippingEnabled` 是多体建筑拼接裁剪的前提：勾连搭等 union 组合靠材质
 * `clippingPlanes` 裁掉互相穿插的屋面，three 仅在该标志为 true 时才应用这些平面。
 * 截图对照件（Stage 的 ClipGroup）已开启，编辑器主场景必须同步。
 */
export function configureRenderer(renderer: THREE.WebGLRenderer, devicePixelRatio: number): void {
  renderer.setPixelRatio(Math.min(devicePixelRatio, MAX_PIXEL_RATIO));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  // three r186 已移除 PCFSoftShadowMap
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.localClippingEnabled = true;
}

interface PlainMaterialOrig {
  color: number;
  roughness: number;
  metalness: number;
  envMapIntensity: number;
  map: THREE.Texture | null;
}

/** 释放一棵子树里所有 Mesh / Line / Points 的几何与材质 */
function disposeObjectTree(root: THREE.Object3D): void {
  const materials = new Set<THREE.Material>();
  root.traverse((obj) => {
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
}

/**
 * 场景渲染宿主（单例）：
 * 独占 renderer / scene / camera / OrbitControls / 光照 / RoomEnvironment，
 * 负责随容器尺寸 resize、渲染循环，以及 dispose 时完整释放 GPU 资源。
 *
 * 只做「舞台」：不掺业务状态、不注册工具，后续各系统通过 getScene() 等访问器挂接。
 */
export class SceneManager {
  private static instance: SceneManager | null = null;

  private host: HTMLElement | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene | null = null;
  private camera: THREE.PerspectiveCamera | null = null;
  private orbit: OrbitControls | null = null;
  private environmentTarget: THREE.WebGLRenderTarget | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private rafId = 0;
  /** 画布事件的唯一转发出口（由 ToolManager 实现）；工具自身不注册任何监听 */
  private eventSink: CanvasEventSink | null = null;
  private sunLight: THREE.DirectionalLight | null = null;
  /** 当前主光方向（太阳 / 月光），供阴影相机跟随时重建主光位置 */
  private sunDir = SUN_POSITION.clone().normalize();
  /** 真实天文太阳方向（夜间位于地平线以下），供水体昼夜亮度判定使用 */
  private solarDir = SUN_POSITION.clone().normalize();
  /** 阴影相机中心（按 8m 网格对齐），NaN 表示需要重新同步 */
  private shadowCenter = new THREE.Vector3(Number.NaN, 0, Number.NaN);
  private hemiLight: THREE.HemisphereLight | null = null;
  private ambientLight: THREE.AmbientLight | null = null;
  private fillLight: THREE.DirectionalLight | null = null;
  private materialsEnabled = true;

  /** 2D 正交俯视相机（与透视相机共用同一个 scene） */
  private orthoCamera: THREE.OrthographicCamera | null = null;
  /** 当前视图模式：3d 透视 / 2d 正交俯视 / split 左 3D 右 2D */
  private viewMode: ViewMode = '3d';
  private orthoCenterX = 0;
  private orthoCenterZ = 0;
  private orthoHalfHeight = ORTHO_DEFAULT_HALF_HEIGHT;
  /** 工具层请求的轨道相机启停（2D 模式下强制关闭，切回 3D 时恢复） */
  private orbitRequested = true;
  /**
   * 每帧回调（漫游移动、门窗开合动画、古建场景效果等）。
   * 按 key 分槽：宿主（App）用默认 'app'，古建效果各用一个独立 key，
   * 互不覆盖；`setFrameCallback(null, key)` 只清该槽。
   */
  private readonly frameCallbacks = new Map<string, (dt: number) => void>();
  /**
   * 渲染后回调（本帧 renderFrame 之后同步调用）。古建叠加层用它触发 R3F 的
   * invalidate()：保证编辑器相机本帧已更新并渲染完，R3F 才渲染叠加层。
   */
  private afterRenderCallback: ((dt: number) => void) | null = null;
  /** 画布 pointerdown 拦截钩子（漫游模式左键请求锁定鼠标）；返回 true 表示消费 */
  private pointerDownInterceptor: ((event: PointerEvent) => boolean) | null = null;
  /** 缓存画布逻辑尺寸（CSS 像素），用于分屏视口与正交视锥 */
  private viewWidth = 1;
  private viewHeight = 1;
  /** 上一帧时间戳（performance.now，毫秒） */
  private lastFrameTime = 0;
  /** 2D 平移手势（中键拖拽）状态 */
  private panState: { pointerId: number; x: number; y: number } | null = null;
  /** 编辑辅助覆盖层（网格点阵 / 绘制预览 / 长度标签） */
  private overlay: PreviewOverlay | null = null;
  /** 海岸环境（启用时把环境层 / 海面层挂到编辑器场景上；null = 默认编辑器） */
  private coast: CoastEnvironment | null = null;
  private coastConfig: CoastConfig = {
    enabled: false,
    seaEnabled: false,
    seaLevel: DEFAULT_COAST_SEA_LEVEL,
    preset: DEFAULT_OCEAN_PRESET,
  };
  /** 雨雪叠加层控制器（默认 null，完全不介入原有渲染链路） */
  private weather: WeatherController | null = null;
  /** 当前环境层是否包含海面层（false = 仅环境层，不生成海面与沙滩） */
  private envSeaEnabled = false;
  /** 地面指南针（随环境层启用，关闭环境时完整移除） */
  private compass: GroundCompass | null = null;
  /** 默认编辑器下 Pascal 人工湖的屏幕折射副本（不含水面，保留瓷砖池衬与地形） */
  private waterRefractionRT: THREE.WebGLRenderTarget | null = null;
  /** 原版 glacial-valley 河流系统（仅河，无山） */
  private glacialRiver: GlacialRiverController | null = null;

  private constructor() {}

  static getInstance(): SceneManager {
    if (SceneManager.instance === null) {
      SceneManager.instance = new SceneManager();
    }
    return SceneManager.instance;
  }

  /**
   * 统一环境配置：启用时挂接天空 / 体积云 / 太阳 / 电影后处理；
   * seaEnabled 为 true 时额外生成海面 / 沙滩 / 水下并走双 pass；禁用时完整恢复默认编辑器。
   */
  setCoastConfig(config: Partial<CoastConfig>): void {
    const next: CoastConfig = { ...this.coastConfig, ...config };
    if (
      next.enabled === this.coastConfig.enabled &&
      next.seaEnabled === this.coastConfig.seaEnabled &&
      next.seaLevel === this.coastConfig.seaLevel &&
      next.preset === this.coastConfig.preset &&
      next.compassEnabled === this.coastConfig.compassEnabled &&
      next.solarDay === this.coastConfig.solarDay
    ) {
      return;
    }
    this.coastConfig = next;
    this.applyCoastConfig();
  }

  /** 指南针显隐与 12 月日期（由环境面板控制，不占用 103 项环境参数） */
  setCompassOptions(options: { compassEnabled?: boolean; solarDay?: number }): void {
    this.setCoastConfig(options);
  }

  /** 把轨道相机移到北侧（+Z）面向南（-Z），完整看到冬季太阳轨迹（左东升、右西落） */
  faceSouthForSolarView(): void {
    const camera = this.camera;
    const orbit = this.orbit;
    if (camera === null || orbit === null) return;
    camera.position.set(0, 7, 24);
    orbit.target.set(0, 4, 0);
    orbit.update();
  }

  isCoastEnabled(): boolean {
    return this.coast !== null;
  }

  /** 当前相机是否位于水面以下（海岸环境未启用时为 false） */
  isCoastUnderwater(): boolean {
    return this.coast?.isUnderwater() ?? false;
  }

  /** 设置统一环境参数表中的单项（海洋参数走海岸宿主，雨雪参数走叠加控制器） */
  setCoastParam(id: string, value: OceanParamValue): void {
    this.setEnvironmentParam(id, value);
  }

  /** 读取海岸环境全部海洋参数快照（供面板回显） */
  getCoastParams(): OceanParamValues | null {
    return this.coast?.getAllOceanParams() ?? null;
  }

  /** 读取统一环境参数快照（52 海洋 + 51 雨雪叠加 + 3 个模式开关 + 预设） */
  getEnvironmentParams(): OceanParamValues {
    const out: OceanParamValues = { ...DEFAULT_ENV_PARAMS };
    if (this.coast !== null) {
      for (const [id, value] of Object.entries(this.coast.getAllOceanParams())) out[id] = value;
    }
    if (this.weather !== null) {
      for (const [key, value] of Object.entries(this.weather.getWeatherState())) {
        if (key in out) out[key] = value as OceanParamValue;
      }
    }
    out.oceanEnabled = this.coastConfig.seaEnabled === true;
    return out;
  }

  /** 写入统一环境参数表中的任意一项 */
  setEnvironmentParam(id: string, value: OceanParamValue): void {
    if (id === 'oceanEnabled') {
      this.setCoastConfig({ seaEnabled: Boolean(value) });
      return;
    }
    const spec = ENV_PARAM_BY_ID.get(id);
    if (spec === undefined) throw new Error(`未知环境参数：${id}`);
    if (spec.origin === 'ocean') this.coast?.setOceanParam(id, value);
    else {
      if (id === 'snowEnabled' && value === true) this.weather?.setWeatherParam('rainEnabled', false);
      if (id === 'rainEnabled' && value === true) this.weather?.setWeatherParam('snowEnabled', false);
      this.weather?.setWeatherParam(id as never, value as never);
    }
  }

  /** 挂载 / 卸载雨雪叠加控制器（由统一环境开关驱动，不单独接管天空与渲染链） */
  attachWeather(controller: WeatherController | null): void {
    this.weather = controller;
  }

  private applyCoastConfig(): void {
    const { enabled, seaLevel, preset, params } = this.coastConfig;
    // 环境层与海面层共用 CoastEnvironment，区别只在 seaEnabled
    const envActive = enabled;
    const seaEnabled = enabled && this.coastConfig.seaEnabled === true;
    if (!envActive) {
      this.compass?.dispose();
      this.compass = null;
      if (this.coast !== null) {
        this.coast.dispose();
        this.coast = null;
        this.envSeaEnabled = false;
        this.applyFixedLighting();
      }
      return;
    }
    const scene = this.scene;
    const renderer = this.renderer;
    const camera = this.camera;
    if (scene === null || renderer === null || camera === null) return;
    this.syncCompass();
    if (this.coast === null || this.envSeaEnabled !== seaEnabled) {
      this.coast?.dispose();
      this.coast = null;
      this.envSeaEnabled = seaEnabled;
      this.coast = new CoastEnvironment(scene, renderer, camera, {
        seaLevel,
        preset,
        width: this.viewWidth,
        height: this.viewHeight,
        seaEnabled,
        onSunChange: (sunDir) => this.applyCoastSun(sunDir),
        params,
      });
      this.coast.setViewport3d(this.viewMode === '3d');
      return;
    }
    this.coast.setSeaLevel(seaLevel);
    this.coast.setPreset(preset);
    if (params) {
      for (const [id, value] of Object.entries(params)) {
        if (ENV_PARAM_BY_ID.get(id)?.origin === 'ocean') this.coast.setOceanParam(id, value);
      }
    }
  }

  /** 在地形上立起 / 更新 / 移除指南针，并同步当日太阳轨迹弧线 */
  private syncCompass(): void {
    const wantCompass = this.coastConfig.enabled && this.coastConfig.compassEnabled !== false;
    if (!wantCompass) {
      this.compass?.dispose();
      this.compass = null;
      return;
    }
    const scene = this.scene;
    if (scene === null) return;
    const day = this.coastConfig.solarDay ?? DEFAULT_SOLAR_DAY;
    const terrainObj = scene.getObjectByName('terrain');
    const terrainMesh = terrainObj instanceof THREE.Mesh ? terrainObj : null;
    const heights = terrainMesh
      ? readTerrainHeights(terrainMesh.geometry)
      : new Float32Array(TERRAIN_VERTEX_COUNT);
    let groundY = heightAt(0, 8, heights);
    if (this.coastConfig.seaEnabled === true) {
      groundY = Math.max(groundY, this.coastConfig.seaLevel);
    }
    if (this.compass === null) {
      this.compass = new GroundCompass(scene, { x: 0, z: 8, groundY, day });
    } else {
      this.compass.root.position.y = groundY;
      this.compass.setDay(day);
    }
    const noon = solarAnglesAtHour(12, day);
    const params = this.coastConfig.params;
    const el = Number(params?.sunElevation ?? noon.elevation);
    const az = Number(params?.sunAzimuth ?? noon.azimuth);
    this.compass.update(compassSunDirection(el, az), day);
  }

  /** 海岸模式：编辑器场景主光共享海洋的太阳 / 月光方向与色温（阴影相机距离保持不变） */
  private applyCoastSun(sunDir: THREE.Vector3): void {
    this.solarDir.copy(sunDir).normalize();
    this.compass?.update(sunDir, this.coastConfig.solarDay ?? DEFAULT_SOLAR_DAY);
    const sun = this.sunLight;
    const hemi = this.hemiLight;
    const ambient = this.ambientLight;
    const fill = this.fillLight;
    if (sun === null || hemi === null) return;
    const mapped = editorSunFromOceanSun(sunDir, SUN_POSITION.length());
    this.applySunDirection(mapped.position);
    sun.intensity = mapped.intensity;
    sun.color.copy(mapped.color);
    hemi.intensity = mapped.hemiIntensity;
    if (ambient !== null) {
      ambient.intensity = mapped.ambientIntensity;
      ambient.color.copy(mapped.ambientColor);
    }
    if (fill !== null) {
      fill.intensity = mapped.fillIntensity;
      fill.color.copy(mapped.fillColor);
    }
    if (this.scene !== null) this.scene.environmentIntensity = mapped.envIntensity;
  }

  /** 把渲染器挂到指定容器上；重复挂载同一容器是幂等的 */
  mount(host: HTMLElement): void {
    if (this.host === host && this.renderer !== null) return;
    if (this.renderer !== null) this.dispose();

    this.host = host;

    // ---- 渲染器 ----
    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    configureRenderer(renderer, window.devicePixelRatio);

    const canvas = renderer.domElement;
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.outline = 'none';
    canvas.setAttribute('aria-label', '三维场景画布');
    // 主画布始终是 .stage 的第一个 canvas：古建叠加层在 DOM 中先于 mount 渲染，
    // 用 appendChild 会让叠加层 canvas 排到前面（e2e / 外部脚本按 canvas.first() 取主画布会取错）
    host.prepend(canvas);

    // ---- 场景 / 相机 ----
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(BACKGROUND_COLOR);

    const camera = new THREE.PerspectiveCamera(CAMERA_FOV, 1, CAMERA_NEAR, CAMERA_FAR);
    camera.position.copy(CAMERA_START);

    // 2D 俯视正交相机：初始视锥按 1:1 宽高比，resize / 每帧渲染前按视口宽高比刷新
    const orthoCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, ORTHO_NEAR, ORTHO_FAR);
    orthoCamera.up.set(0, 0, -1);
    applyOrthoView(
      orthoCamera,
      { centerX: 0, centerZ: 0, halfHeight: ORTHO_DEFAULT_HALF_HEIGHT },
      1,
      ORTHO_CAMERA_Y,
    );

    // ---- 环境光照：RoomEnvironment → PMREM 环境贴图 ----
    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const environmentTarget = pmrem.fromScene(roomEnv, 0.04);
    scene.environment = environmentTarget.texture;
    scene.environmentIntensity = 0.45;
    roomEnv.dispose();
    pmrem.dispose();

    // ---- 方向光 ----
    const sun = new THREE.DirectionalLight(SUN_COLOR, SUN_INTENSITY);
    sun.name = 'sun';
    sun.position.copy(SUN_POSITION);
    sun.castShadow = true;
    sun.shadow.mapSize.set(SHADOW_QUALITY.mapSize, SHADOW_QUALITY.mapSize);
    sun.shadow.camera.left = -SHADOW_QUALITY.cameraHalf;
    sun.shadow.camera.right = SHADOW_QUALITY.cameraHalf;
    sun.shadow.camera.top = SHADOW_QUALITY.cameraHalf;
    sun.shadow.camera.bottom = -SHADOW_QUALITY.cameraHalf;
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = SHADOW_QUALITY.cameraFar;
    sun.shadow.bias = SHADOW_QUALITY.bias;
    sun.shadow.normalBias = SHADOW_QUALITY.normalBias;
    sun.shadow.camera.updateProjectionMatrix();
    // target 必须挂进 scene，否则 DirectionalLight 不会使用更新后的中心
    scene.add(sun, sun.target);
    this.sunLight = sun;

    // ---- 环境光 / 半球光 / 补光：固定舒适光照在 applyFixedLighting 中统一驱动 ----
    const hemi = new THREE.HemisphereLight(0xffffff, 0x8a8a8a, 0.5);
    scene.add(hemi);
    this.hemiLight = hemi;
    const ambient = new THREE.AmbientLight(0xffffff, 0.15);
    scene.add(ambient);
    this.ambientLight = ambient;
    const fill = new THREE.DirectionalLight(0x8fb4e8, 0.45);
    fill.position.set(-35, 24.5, -28);
    scene.add(fill);
    this.fillLight = fill;

    // ---- 编辑器默认纯色背景与线性雾（静态天空穹顶已移除） ----
    scene.background = new THREE.Color(BACKGROUND_COLOR);
    scene.fog = new THREE.Fog(COMFORT_LIGHTING.fogColor, 70, 190);
    this.applyFixedLighting();

    // ---- 轨道控制：左键旋转 / 中键推拉 / 右键平移 / 滚轮缩放 ----
    const orbit = new OrbitControls(camera, canvas);
    orbit.target.copy(ORBIT_TARGET);
    orbit.enableDamping = true;
    orbit.dampingFactor = 0.08;
    orbit.screenSpacePanning = false;
    orbit.minDistance = 3;
    orbit.maxDistance = 140;
    orbit.maxPolarAngle = Math.PI / 2 - 0.03;
    // 鼠标分工与原版一致：右键拖动旋转、中键平移、滚轮缩放，左键留给绘图 / 工具点击；
    // 预览模式由 setPreviewMode(true) 把左键临时改为旋转（纯浏览，无编辑工具）
    orbit.mouseButtons = {
      LEFT: null,
      MIDDLE: THREE.MOUSE.PAN,
      RIGHT: THREE.MOUSE.ROTATE,
    };

    // ---- 画布事件全部转发给工具层（SceneManager 是唯一注册画布监听的地方） ----
    // 用捕获阶段：分屏 2D 视口的中键 / 滚轮需要先拦下，避免落入左半屏的 OrbitControls。
    canvas.addEventListener('pointerdown', this.handleCanvasPointerDown, true);
    canvas.addEventListener('pointermove', this.handleCanvasPointerMove, true);
    canvas.addEventListener('pointerup', this.handleCanvasPointerUp, true);
    canvas.addEventListener('pointerleave', this.handleCanvasPointerLeave, true);
    canvas.addEventListener('contextmenu', this.handleCanvasContextMenu, true);
    canvas.addEventListener('wheel', this.handleCanvasWheel, { passive: false, capture: true });

    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.orthoCamera = orthoCamera;
    this.orbit = orbit;
    // 编辑辅助覆盖层：网格十字点阵 + 橙色预览线 / 落点 / 圆弧弦 + 长度标签（挂在 stage 上）
    this.overlay = new PreviewOverlay(scene, host);
    this.environmentTarget = environmentTarget;
    this.viewWidth = Math.max(1, host.clientWidth);
    this.viewHeight = Math.max(1, host.clientHeight);
    this.orthoCenterX = 0;
    this.orthoCenterZ = 0;
    this.orthoHalfHeight = ORTHO_DEFAULT_HALF_HEIGHT;
    this.orbitRequested = true;
    this.panState = null;
    this.lastFrameTime = 0;

    // ---- 尺寸自适应 + 渲染循环 ----
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(host);
    window.addEventListener('resize', this.handleWindowResize);
    this.resize();
    this.applyCoastConfig();
    this.glacialRiver = initGlacialRiverController(scene);
    this.rafId = requestAnimationFrame(this.tick);
  }

  /** 卸载渲染器并释放所有 GPU 资源；可被再次 mount */
  dispose(): void {
    if (this.rafId !== 0) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    window.removeEventListener('resize', this.handleWindowResize);

    this.orbit?.dispose();
    this.orbit = null;
    this.orthoCamera = null;
    this.overlay?.dispose();
    this.overlay = null;

    // 先卸载海岸环境与天气：它们会把自己挂进场景并注入材质
    this.weather?.dispose();
    this.weather = null;
    this.coast?.dispose();
    this.coast = null;
    this.compass?.dispose();
    this.compass = null;
    this.fillLight = null;

    if (this.scene !== null) {
      disposeObjectTree(this.scene);
      this.scene.environment = null;
      this.scene = null;
    }
    this.environmentTarget?.dispose();
    this.environmentTarget = null;
    this.waterRefractionRT?.dispose();
    this.waterRefractionRT = null;

    if (this.renderer !== null) {
      const canvas = this.renderer.domElement;
      canvas.removeEventListener('pointerdown', this.handleCanvasPointerDown, true);
      canvas.removeEventListener('pointermove', this.handleCanvasPointerMove, true);
      canvas.removeEventListener('pointerup', this.handleCanvasPointerUp, true);
      canvas.removeEventListener('pointerleave', this.handleCanvasPointerLeave, true);
      canvas.removeEventListener('contextmenu', this.handleCanvasContextMenu, true);
      canvas.removeEventListener('wheel', this.handleCanvasWheel, true);
      this.renderer.dispose();
      canvas.remove();
      this.renderer = null;
    }

    this.eventSink = null;
    this.camera = null;
    this.host = null;
    this.sunLight = null;
    this.hemiLight = null;
    this.ambientLight = null;
    this.materialsEnabled = true;
    this.viewMode = '3d';
    this.orbitRequested = true;
    this.frameCallbacks.clear();
    this.afterRenderCallback = null;
    this.pointerDownInterceptor = null;
    this.viewWidth = 1;
    this.viewHeight = 1;
    this.lastFrameTime = 0;
    this.panState = null;
  }

  getScene(): THREE.Scene | null {
    return this.scene;
  }

  /** 当前生效的相机：2D 模式返回正交俯视相机，其余（3D / 分屏）返回透视相机 */
  getCamera(): THREE.Camera | null {
    if (this.viewMode === '2d' && this.orthoCamera !== null) return this.orthoCamera;
    return this.camera;
  }

  /** 漫游 / 缩略图等固定使用透视相机 */
  getPerspectiveCamera(): THREE.PerspectiveCamera | null {
    return this.camera;
  }

  getOrthoCamera(): THREE.OrthographicCamera | null {
    return this.orthoCamera;
  }

  /**
   * 指针所在的渲染视口与对应相机：分屏左 3D / 右 2D，各自有独立的宽高比。
   * 工具拾取 / 投影必须按这个视口换算，否则分屏下点击位置会偏移半个视口。
   */
  getViewportAtPointer(clientX: number): PointerCameraViewport | null {
    const canvas = this.renderer?.domElement;
    const camera = this.camera;
    const ortho = this.orthoCamera;
    if (canvas === null || canvas === undefined || camera === null || ortho === null) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const view = viewportAtPointer(this.viewMode, rect.width, rect.height, clientX - rect.left);
    return { ...view, camera: view.ortho ? ortho : camera };
  }

  /** 编辑辅助覆盖层（未挂载时为 null） */
  getOverlay(): PreviewOverlay | null {
    return this.overlay;
  }

  getViewMode(): ViewMode {
    return this.viewMode;
  }

  /** 切换视图模式：3D / 2D（正交俯视）/ 分屏；2D 下临时关闭轨道控制，切回自动恢复 */
  setViewMode(mode: ViewMode): void {
    if (this.viewMode === mode) return;
    this.viewMode = mode;
    this.panState = null;
    this.applyOrbitEnabled();
  }

  /**
   * 注入 / 清除每帧回调（dt 秒，已夹到 ≤ 0.05）。
   *
   * `key` 默认为 'app'（历史调用方 App.tsx 不传参）；古建场景效果用独立 key
   * 注册，避免把宿主的漫游 / 门窗动画回调覆盖掉。传 null 只清除对应 key。
   */
  setFrameCallback(callback: ((dt: number) => void) | null, key = 'app'): void {
    if (callback === null) {
      this.frameCallbacks.delete(key);
      return;
    }
    this.frameCallbacks.set(key, callback);
  }

  /**
   * 注入 / 清除「本帧渲染完成后」回调（dt 秒）。
   * 在 tick 里紧跟 renderFrame() 之后同步调用：此时编辑器相机/轨道阻尼已更新并完成
   * 本帧绘制，叠加层在此调用 R3F 的 invalidate()，其渲染发生在 R3F 的渲染阶段。
   */
  setAfterRenderCallback(callback: ((dt: number) => void) | null): void {
    this.afterRenderCallback = callback;
  }

  /** 注入 / 清除画布 pointerdown 拦截器（返回 true = 已消费，不再转发给工具层） */
  setPointerDownInterceptor(interceptor: ((event: PointerEvent) => boolean) | null): void {
    this.pointerDownInterceptor = interceptor;
  }

  /** 预览模式开关：左键是否参与轨道旋转（与原版 setPreview 一致） */
  setPreviewMode(enabled: boolean): void {
    if (this.orbit !== null) this.orbit.mouseButtons.LEFT = enabled ? THREE.MOUSE.ROTATE : null;
  }

  private applyOrbitEnabled(): void {
    if (this.orbit !== null) this.orbit.enabled = this.orbitRequested && this.viewMode !== '2d';
  }

  getRenderer(): THREE.WebGLRenderer | null {
    return this.renderer;
  }

  getControls(): OrbitControls | null {
    return this.orbit;
  }

  /** 取当前画布（工具层需要的 canvas 句柄） */
  getCanvas(): HTMLCanvasElement | null {
    return this.renderer?.domElement ?? null;
  }

  /** 设置画布事件出口（ToolManager 实现）；传 null 解绑 */
  setEventSink(sink: CanvasEventSink | null): void {
    this.eventSink = sink;
  }

  /** 启停轨道相机（拖拽笔刷类工具激活期间关闭，避免和笔刷抢手势） */
  setOrbitEnabled(enabled: boolean): void {
    this.orbitRequested = enabled;
    this.applyOrbitEnabled();
  }

  /** 更新主光方向并强制同步阴影相机中心（切太阳 / 切预设时调用） */
  private applySunDirection(dir: THREE.Vector3): void {
    this.sunDir.copy(dir).normalize();
    this.shadowCenter.set(Number.NaN, 0, Number.NaN);
    this.syncSunShadowTransform();
  }

  /**
   * 让平行光阴影相机以轨道焦点为中心跟随视点，并按 8m 网格对齐：
   * 太阳方向与相机位置同步平移，投影方向不变；缩小后的 ±25m 范围始终覆盖当前视野，
   * 网格对齐避免缓慢平移时阴影边缘逐帧抖动（shadow swimming）。
   */
  private syncSunShadowTransform(): void {
    const sun = this.sunLight;
    if (sun === null) return;
    const center = snapShadowCenter(this.orbit?.target ?? ORBIT_TARGET);
    if (center.x === this.shadowCenter.x && center.z === this.shadowCenter.z) return;
    this.shadowCenter.copy(center);
    sun.target.position.copy(center);
    sun.target.updateMatrixWorld();
    sun.position.copy(this.sunDir).multiplyScalar(SUN_POSITION.length()).add(sun.target.position);
  }

  /**
   * 编辑器静态基础光照（无海岸 / 无天气时使用；环境层启用时主光由海岸太阳共享）；
   * 天气不再单独设定三时段光照预设与天空，均继承海岸环境层。
   */
  applyFixedLighting(): void {
    const scene = this.scene;
    const sun = this.sunLight;
    const hemi = this.hemiLight;
    const ambient = this.ambientLight;
    const fill = this.fillLight;
    const renderer = this.renderer;
    if (scene === null || sun === null || hemi === null || ambient === null || fill === null) {
      return;
    }
    const preset = TIME_OF_DAY_PRESETS['golden hour'];
    // 太阳方向来自预设，距离沿用阴影相机设计距离，保证阴影投射范围不变
    this.applySunDirection(preset.sunDir);
    this.solarDir.copy(preset.sunDir).normalize();
    sun.color.setHex(preset.sunColor);
    sun.intensity = preset.sunIntensity;
    fill.position.set(-35, 24.5, -28);
    fill.color.setHex(preset.fillColor);
    fill.intensity = preset.fillIntensity;
    ambient.color.setHex(preset.ambColor);
    ambient.intensity = preset.ambIntensity;
    // 源程序没有 HemisphereLight，置零避免叠加改变三时段光比
    hemi.intensity = 0;
    hemi.color.setHex(preset.ambColor);
    hemi.groundColor.setHex(preset.haze);
    scene.environmentIntensity = preset.envIntensity;
    if (renderer !== null) renderer.toneMappingExposure = preset.exposure;
    // 纯色背景配套浅灰线性雾（与默认编辑器背景协调，避免暖色雾与深灰背景割裂）
    if (scene.fog instanceof THREE.Fog) {
      scene.fog.color.setHex(COMFORT_LIGHTING.fogColor);
      scene.fog.near = 70;
      scene.fog.far = 190;
    } else {
      scene.fog = new THREE.Fog(COMFORT_LIGHTING.fogColor, 70, 190);
    }
  }

  /**
   * 材质开关：false = 素模（灰白纯色、关贴图 / 反射），true = 恢复原材质。
   * 原始参数暂存在材质 userData._plainOrig，重复调用幂等。
   */
  applyMaterialMode(show: boolean): void {
    this.materialsEnabled = show;
    const scene = this.scene;
    if (scene === null) return;
    scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
        const data = mat.userData as Record<string, unknown>;
        if (!show) {
          if (data._plainOrig === undefined) {
            const orig: PlainMaterialOrig = {
              color: mat.color.getHex(),
              roughness: mat.roughness,
              metalness: mat.metalness,
              envMapIntensity: mat.envMapIntensity,
              map: mat.map,
            };
            data._plainOrig = orig;
            mat.color.setHex(0xbdbdbd);
            mat.roughness = 0.9;
            mat.metalness = 0;
            mat.envMapIntensity = 0;
            mat.map = null;
            mat.needsUpdate = true;
          }
        } else {
          const orig = data._plainOrig as PlainMaterialOrig | undefined;
          if (orig !== undefined) {
            mat.color.setHex(orig.color);
            mat.roughness = orig.roughness;
            mat.metalness = orig.metalness;
            mat.envMapIntensity = orig.envMapIntensity;
            mat.map = orig.map;
            delete data._plainOrig;
            mat.needsUpdate = true;
          }
        }
      }
    });
  }

  isMaterialsEnabled(): boolean {
    return this.materialsEnabled;
  }

  private forwardCanvasPointer(type: CanvasPointerEventType, event: PointerEvent): void {
    this.eventSink?.handleCanvasPointer(type, event);
  }

  /** 指针是否落在正交 2D 视口（2D 全屏为整幅画布，分屏为右半屏） */
  private isOrthoPointer(event: PointerEvent | WheelEvent): boolean {
    const canvas = this.renderer?.domElement;
    if (canvas === null || canvas === undefined) return false;
    const rect = canvas.getBoundingClientRect();
    return pointerInOrthoViewport(this.viewMode, event.clientX, rect.left, rect.width);
  }

  private readonly handleCanvasPointerDown = (event: PointerEvent): void => {
    // 漫游：左键请求锁定鼠标（由宿主拦截器消费）
    if (this.pointerDownInterceptor?.(event) === true) return;
    // 2D 俯视 / 分屏右半屏：中键拖拽平移视图；其余事件照常转发给工具。
    // 捕获阶段拦下 OrbitControls，否则分屏时中键会去平移左侧的透视相机。
    if (event.button === 1 && this.isOrthoPointer(event)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.panState = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
      return;
    }
    this.forwardCanvasPointer('pointerdown', event);
  };

  private readonly handleCanvasPointerMove = (event: PointerEvent): void => {
    const pan = this.panState;
    if (pan !== null) {
      event.stopImmediatePropagation();
      const dx = event.clientX - pan.x;
      const dy = event.clientY - pan.y;
      pan.x = event.clientX;
      pan.y = event.clientY;
      const next = panOrthoCenter(
        {
          centerX: this.orthoCenterX,
          centerZ: this.orthoCenterZ,
          halfHeight: this.orthoHalfHeight,
        },
        dx,
        dy,
        this.viewHeight,
      );
      this.orthoCenterX = next.centerX;
      this.orthoCenterZ = next.centerZ;
      return;
    }
    this.forwardCanvasPointer('pointermove', event);
  };

  private readonly handleCanvasPointerUp = (event: PointerEvent): void => {
    if (this.panState !== null) {
      event.stopImmediatePropagation();
      this.panState = null;
      return;
    }
    this.forwardCanvasPointer('pointerup', event);
  };

  private readonly handleCanvasPointerLeave = (event: PointerEvent): void => {
    if (this.panState !== null) {
      event.stopImmediatePropagation();
      this.panState = null;
      return;
    }
    this.forwardCanvasPointer('pointerleave', event);
  };

  private readonly handleCanvasContextMenu = (event: MouseEvent): void => {
    // 画布上禁用浏览器右键菜单；工具层（如栏杆折线）决定是否消费
    event.preventDefault();
    if (this.panState !== null) return;
    this.forwardCanvasPointer('contextmenu', event as PointerEvent);
  };

  /**
   * 2D 俯视 / 分屏右半屏：滚轮只缩放正交相机，不触发左侧透视相机的缩放；
   * 3D 视口（含分屏左半屏）的滚轮仍交给 OrbitControls。
   */
  private readonly handleCanvasWheel = (event: WheelEvent): void => {
    if (!this.isOrthoPointer(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    this.orthoHalfHeight = zoomOrthoHalfHeight(this.orthoHalfHeight, event.deltaY);
  };

  private resize(): void {
    const host = this.host;
    const renderer = this.renderer;
    const camera = this.camera;
    if (host === null || renderer === null || camera === null) return;

    const width = Math.max(1, host.clientWidth);
    const height = Math.max(1, host.clientHeight);
    this.viewWidth = width;
    this.viewHeight = height;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    if (this.orthoCamera !== null) {
      applyOrthoView(this.orthoCamera, this.orthoState(), width / height, ORTHO_CAMERA_Y);
    }
    this.coast?.setSize(width, height);
  }

  private readonly handleWindowResize = (): void => {
    this.resize();
  };

  /** 当前 2D 俯视相机状态（中心 / 半高） */
  private orthoState(): { centerX: number; centerZ: number; halfHeight: number } {
    return {
      centerX: this.orthoCenterX,
      centerZ: this.orthoCenterZ,
      halfHeight: this.orthoHalfHeight,
    };
  }

  /**
   * 默认编辑器（无 CoastEnvironment）下的 Pascal 水体折射 Pass：
   * 先隐藏水面、保留湖底 / 岸坡与地形水底渲染到离屏 RT，再把颜色 + 深度交给池水材质。
   */
  private renderWaterRefraction(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    width: number,
    height: number,
  ): void {
    if (!hasPascalWater(scene)) return;
    const dpr = renderer.getPixelRatio?.() ?? 1;
    const rw = Math.max(1, Math.round(width * dpr));
    const rh = Math.max(1, Math.round(height * dpr));
    if (this.waterRefractionRT === null) {
      const rt = new THREE.WebGLRenderTarget(rw, rh, {
        type: THREE.HalfFloatType,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: true,
      });
      rt.depthTexture = new THREE.DepthTexture(rw, rh);
      rt.depthTexture.type = THREE.UnsignedIntType;
      this.waterRefractionRT = rt;
    } else if (this.waterRefractionRT.width !== rw || this.waterRefractionRT.height !== rh) {
      this.waterRefractionRT.setSize(rw, rh);
      this.waterRefractionRT.depthTexture?.dispose();
      const depth = new THREE.DepthTexture(rw, rh);
      depth.type = THREE.UnsignedIntType;
      this.waterRefractionRT.depthTexture = depth;
    }
    const savedScissor = renderer.getScissorTest();
    renderer.setScissorTest(false);
    renderer.setRenderTarget(this.waterRefractionRT);
    setPascalWaterSurfaceVisible(scene, false);
    renderer.render(scene, camera);
    setPascalWaterSurfaceVisible(scene, true);
    renderer.setRenderTarget(null);
    renderer.setScissorTest(savedScissor);
    const near = camera instanceof THREE.PerspectiveCamera ? camera.near : undefined;
    const far = camera instanceof THREE.PerspectiveCamera ? camera.far : undefined;
    setPoolRefractionTarget(
      this.waterRefractionRT.texture,
      this.waterRefractionRT.depthTexture,
      rw,
      rh,
      near,
      far,
    );
  }

  /** 相机进入人工湖 / 天然湖水面以下时，套一层轻水下青蓝雾并通知海岸后期调整云的前后层次 */
  private renderFrame(): void {
    const scene = this.scene;
    const camera = this.camera;
    const lakeUnder =
      scene && camera
        ? lakeUnderwaterAt(camera.position.x, camera.position.y, camera.position.z, useWaterStore.getState())
        : null;
    const underwater = lakeUnder !== null;
    const savedFog = scene?.fog ?? null;
    if (underwater && scene) scene.fog = this.poolUnderwaterFog;
    try {
      this.renderFrameInner(lakeUnder);
    } finally {
      if (underwater && scene) scene.fog = savedFog;
    }
  }

  private readonly poolUnderwaterFog = new THREE.FogExp2(0x1e7b96, 0.045);

  /** 按当前视图模式渲染一帧：3D 全屏 / 2D 全屏 / 分屏（左 3D 透视 + 右 2D 俯视） */
  private renderFrameInner(lakeUnder: { surfaceY: number } | null = null): void {
    const renderer = this.renderer;
    const scene = this.scene;
    const camera = this.camera;
    const ortho = this.orthoCamera;
    if (renderer === null || scene === null || camera === null || ortho === null) return;
    const w = Math.max(1, this.viewWidth);
    const h = Math.max(1, this.viewHeight);

    if (this.viewMode === '2d') {
      // 2D 俯视 / 分屏暂时收起海岸对象并恢复编辑器天空（海洋双 pass 只面向 3D 透视视口）
      this.coast?.setViewport3d(false);
      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, w, h);
      applyOrthoView(ortho, this.orthoState(), w / h, ORTHO_CAMERA_Y);
      renderer.render(scene, ortho);
      return;
    }

    if (this.viewMode === '3d') {
      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      if (this.coast !== null) {
        // 海岸环境层（含海面或仅环境层）：HDR 主场景 → 体积云 → 水下吸收 → 云后雨雪 → 泛光 / ACES
        // 人工湖 / 天然湖水下时传入水面标高，让云始终被水体遮挡在后面
        this.coast.setViewport3d(true);
        this.coast.render(renderer, scene, camera, this.weather ?? undefined, lakeUnder);
        return;
      }
      this.renderWaterRefraction(renderer, scene, camera, w, h);
      renderer.render(scene, camera);
      return;
    }

    // 分屏：左右等宽，分别用各自宽高比更新投影
    this.coast?.setViewport3d(false);
    const split = splitViewports(w, h);
    renderer.setScissorTest(true);
    renderer.setViewport(0, 0, split.leftWidth, h);
    renderer.setScissor(0, 0, split.leftWidth, h);
    camera.aspect = split.aspect3d;
    camera.updateProjectionMatrix();
    if (this.coast === null) this.renderWaterRefraction(renderer, scene, camera, split.leftWidth, h);
    renderer.render(scene, camera);

    renderer.setViewport(split.rightX, 0, split.rightWidth, h);
    renderer.setScissor(split.rightX, 0, split.rightWidth, h);
    applyOrthoView(ortho, this.orthoState(), split.aspect2d, ORTHO_CAMERA_Y);
    renderer.render(scene, ortho);
    renderer.setScissorTest(false);
  }

  private readonly tick = (): void => {
    const renderer = this.renderer;
    const scene = this.scene;
    const camera = this.camera;
    const orbit = this.orbit;
    if (renderer === null || scene === null || camera === null || orbit === null) return;
    this.rafId = requestAnimationFrame(this.tick);
    const now = performance.now();
    const dt =
      this.lastFrameTime > 0 ? Math.min(Math.max((now - this.lastFrameTime) / 1000, 0), 0.05) : 0;
    this.lastFrameTime = now;

    // 每帧业务回调（漫游移动 / 门窗开合动画 / 古建场景效果），再推进轨道阻尼并绘制；
    // 漫游 / 2D 俯视 / 笔刷拖拽期间轨道相机关闭，此时不能 update（否则会覆盖相机姿态）
    // 复制一份再迭代：回调内部可能注销自身（组件卸载），避免迭代中改 Map 影响本帧其余回调
    for (const cb of [...this.frameCallbacks.values()]) cb(dt);
    if (orbit.enabled) orbit.update();
    this.syncSunShadowTransform();
    // Pascal 天然湖 / 人工湖 / 河流：推进水面波纹、锦鲤游动、河流击石飞溅与人工湖 GPU 高度场模拟
    const waterState = useWaterStore.getState();
    if (waterState.ponds.length > 0 || waterState.pools.length > 0 || waterState.rivers.length > 0) {
      setPascalWaterLighting(this.solarDir);
      waterState.tick(dt);
      if (waterState.pools.length > 0) poolWaveSimulation.update(renderer, dt);
    }
    // 海岸环境：相机最终位姿确定后推进海面 / 天空 / 粒子并判断是否入水，再渲染
    if (this.coast !== null) this.coast.update(dt, camera);
    this.glacialRiver?.tick(dt, this.solarDir);
    this.renderFrame();
    // 本帧绘制完成后再触发叠加层（R3F invalidate）：相机已是本帧最终姿态
    this.afterRenderCallback?.(dt);
  };
}
