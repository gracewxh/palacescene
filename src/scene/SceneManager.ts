import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { CanvasEventSink, CanvasPointerEventType } from '../tools/types';
import type { ViewMode } from '../types';
import { COMFORT_LIGHTING } from './envLighting';
import { editorSunFromOceanSun } from './coastSun';
import { PreviewOverlay } from './previewOverlay';
import { CoastEnvironment } from '../ocean/CoastEnvironment';
import { DEFAULT_OCEAN_PRESET } from '../ocean/presets';
import { useCustomOceanParams } from '../ocean/customOceanParams';
import { DEFAULT_COAST_SEA_LEVEL } from './coastDefaults';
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
const SHADOW_MAP_SIZE = 2048;
const SHADOW_CAMERA_HALF = 35;
const SHADOW_CAMERA_FAR = 130;
const SHADOW_BIAS = -0.0003;
const SHADOW_NORMAL_BIAS = 0.05;

/** 渲染器像素比上限：编辑器与古建叠加层共用（保证两画布物理分辨率一致） */
export const MAX_PIXEL_RATIO = 2;

/** 海岸环境配置：是否启用、海平面高度、海洋预设 */
export interface CoastConfig {
  enabled: boolean;
  seaLevel: number;
  preset: string;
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

interface SkyUniforms {
  [uniform: string]: { value: THREE.Color };
  uTopColor: { value: THREE.Color };
  uBottomColor: { value: THREE.Color };
}

/** 统一天空渐变着色器（固定舒适光照，漫游 / 预览模式同样使用） */
const SKY_VERT = `
  varying vec3 vWorldPos;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }`;
const SKY_FRAG = `
  uniform vec3 uTopColor;
  uniform vec3 uBottomColor;
  varying vec3 vWorldPos;
  void main() {
    float t = clamp(vWorldPos.y / 300.0 * 0.5 + 0.5, 0.0, 1.0);
    gl_FragColor = vec4(mix(uBottomColor, uTopColor, t), 1.0);
  }`;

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
  private hemiLight: THREE.HemisphereLight | null = null;
  private ambientLight: THREE.AmbientLight | null = null;
  private skyUniforms: SkyUniforms | null = null;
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
  /** 是否暂停编辑视口渲染循环（进入海洋场景等独占渲染时暂停，避免双 WebGL 循环抢 GPU） */
  private suspended = false;
  /** 海岸环境（启用时把海洋管线挂到编辑器场景上；null = 普通陆地渲染） */
  private coast: CoastEnvironment | null = null;
  private coastConfig: CoastConfig = {
    enabled: false,
    seaLevel: DEFAULT_COAST_SEA_LEVEL,
    preset: DEFAULT_OCEAN_PRESET,
  };

  private constructor() {}

  static getInstance(): SceneManager {
    if (SceneManager.instance === null) {
      SceneManager.instance = new SceneManager();
    }
    return SceneManager.instance;
  }

  /**
   * 暂停 / 恢复编辑视口渲染循环。
   * 进入海洋场景等独立全屏渲染时暂停，退出后重新起帧；场景内容与相机状态保持不变。
   */
  setSuspended(suspended: boolean): void {
    if (this.suspended === suspended) return;
    this.suspended = suspended;
    if (suspended) {
      if (this.rafId !== 0) {
        cancelAnimationFrame(this.rafId);
        this.rafId = 0;
      }
      this.lastFrameTime = 0;
      return;
    }
    if (this.rafId === 0 && this.renderer !== null) {
      this.lastFrameTime = 0;
      this.rafId = requestAnimationFrame(this.tick);
    }
  }

  /**
   * 海岸环境配置：启用时把海洋渲染管线（海面 / 天空 / 海床 / 沙滩裙边 / 体积云 / 水下后处理）
   * 挂到编辑器现有场景上，3D 视图改走海洋双 pass；禁用时完整恢复编辑器渲染状态。
   */
  setCoastConfig(config: Partial<CoastConfig>): void {
    const next: CoastConfig = { ...this.coastConfig, ...config };
    if (
      next.enabled === this.coastConfig.enabled &&
      next.seaLevel === this.coastConfig.seaLevel &&
      next.preset === this.coastConfig.preset
    ) {
      return;
    }
    this.coastConfig = next;
    this.applyCoastConfig();
  }

  isCoastEnabled(): boolean {
    return this.coast !== null;
  }

  /** 当前相机是否位于水面以下（海岸环境未启用时为 false） */
  isCoastUnderwater(): boolean {
    return this.coast?.isUnderwater() ?? false;
  }

  private applyCoastConfig(): void {
    const { enabled, seaLevel, preset } = this.coastConfig;
    if (!enabled) {
      if (this.coast !== null) {
        this.coast.dispose();
        this.coast = null;
        // 关闭海岸：编辑器主光 / 半球光恢复固定舒适光照（COMFORT_LIGHTING）
        this.applyFixedLighting();
      }
      return;
    }
    const scene = this.scene;
    const renderer = this.renderer;
    const camera = this.camera;
    if (scene === null || renderer === null || camera === null) return;
    if (this.coast === null) {
      this.coast = new CoastEnvironment(scene, renderer, camera, {
        seaLevel,
        preset,
        width: this.viewWidth,
        height: this.viewHeight,
        onSunChange: (sunDir) => this.applyCoastSun(sunDir),
        getCustomParams: () => useCustomOceanParams.getState().custom,
      });
      this.coast.setViewport3d(this.viewMode === '3d');
      return;
    }
    this.coast.setSeaLevel(seaLevel);
    this.coast.setPreset(preset);
  }

  /** 从全屏海洋返回后刷新海岸预设（若选的是「自定义」，读取最新调参快照） */
  refreshCoastPreset(): void {
    if (this.coast !== null) this.coast.setPreset(this.coastConfig.preset);
  }

  /** 海岸模式：编辑器场景主光共享海洋的太阳方向与色温（阴影相机距离保持不变） */
  private applyCoastSun(sunDir: THREE.Vector3): void {
    const sun = this.sunLight;
    const hemi = this.hemiLight;
    if (sun === null || hemi === null) return;
    const mapped = editorSunFromOceanSun(sunDir, SUN_POSITION.length());
    sun.position.copy(mapped.position);
    sun.intensity = mapped.intensity;
    sun.color.copy(mapped.color);
    hemi.intensity = mapped.hemiIntensity;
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
    sun.shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
    sun.shadow.camera.left = -SHADOW_CAMERA_HALF;
    sun.shadow.camera.right = SHADOW_CAMERA_HALF;
    sun.shadow.camera.top = SHADOW_CAMERA_HALF;
    sun.shadow.camera.bottom = -SHADOW_CAMERA_HALF;
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = SHADOW_CAMERA_FAR;
    sun.shadow.bias = SHADOW_BIAS;
    sun.shadow.normalBias = SHADOW_NORMAL_BIAS;
    sun.shadow.camera.updateProjectionMatrix();
    scene.add(sun);
    this.sunLight = sun;

    // ---- 环境光 / 半球光 / 补光：固定舒适光照在 applyFixedLighting 中统一驱动 ----
    const hemi = new THREE.HemisphereLight(0xffffff, 0x8a8a8a, 0.5);
    scene.add(hemi);
    this.hemiLight = hemi;
    const ambient = new THREE.AmbientLight(0xffffff, 0.15);
    scene.add(ambient);
    this.ambientLight = ambient;
    const fill = new THREE.DirectionalLight(0x9fb4ff, 0.22);
    fill.position.set(-20, 14, -24);
    scene.add(fill);

    // ---- 天空渐变球（BackSide 天空盒，不参与射线检测） ----
    const skyUniforms: SkyUniforms = {
      uTopColor: { value: new THREE.Color(COMFORT_LIGHTING.skyTopColor) },
      uBottomColor: { value: new THREE.Color(COMFORT_LIGHTING.skyBottomColor) },
    };
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: skyUniforms,
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
    });
    const sky = new THREE.Mesh(new THREE.SphereGeometry(300, 32, 16), skyMat);
    sky.name = 'sky';
    sky.frustumCulled = false;
    scene.add(sky);
    this.skyUniforms = skyUniforms;
    scene.background = null;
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
    this.rafId = requestAnimationFrame(this.tick);
  }

  /** 卸载渲染器并释放所有 GPU 资源；可被再次 mount */
  dispose(): void {
    if (this.rafId !== 0) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.suspended = false;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    window.removeEventListener('resize', this.handleWindowResize);

    this.orbit?.dispose();
    this.orbit = null;
    this.orthoCamera = null;
    this.overlay?.dispose();
    this.overlay = null;

    // 先卸载海岸环境：它会把自己的对象移出场景并恢复天空 / 雾 / 清屏色
    this.coast?.dispose();
    this.coast = null;

    if (this.scene !== null) {
      disposeObjectTree(this.scene);
      this.scene.environment = null;
      this.scene = null;
    }
    this.environmentTarget?.dispose();
    this.environmentTarget = null;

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
    this.skyUniforms = null;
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

  /** 应用固定舒适光照：暖色主光 + 冷色补光 + 浅色天空 / 雾（预设见 envLighting.ts） */
  applyFixedLighting(): void {
    const scene = this.scene;
    const sun = this.sunLight;
    const hemi = this.hemiLight;
    const ambient = this.ambientLight;
    const skyUniforms = this.skyUniforms;
    if (
      scene === null ||
      sun === null ||
      hemi === null ||
      ambient === null ||
      skyUniforms === null
    ) {
      return;
    }
    const env = COMFORT_LIGHTING;
    sun.position.set(env.sunPosition.x, env.sunPosition.y, env.sunPosition.z);
    sun.intensity = env.sunIntensity;
    sun.color.setHex(env.sunColor);
    skyUniforms.uTopColor.value.setHex(env.skyTopColor);
    skyUniforms.uBottomColor.value.setHex(env.skyBottomColor);
    ambient.intensity = env.ambientIntensity;
    hemi.intensity = env.hemiIntensity;
    hemi.color.setHex(env.hemiColor);
    hemi.groundColor.setHex(env.hemiGroundColor);
    scene.environmentIntensity = env.envIntensity;
    if (scene.fog instanceof THREE.Fog) scene.fog.color.setHex(env.fogColor);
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

  /** 按当前视图模式渲染一帧：3D 全屏 / 2D 全屏 / 分屏（左 3D 透视 + 右 2D 俯视） */
  private renderFrame(): void {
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
        // 海岸环境：折射背景 → HDR 主场景 → 体积云 → 水下 / 泛光 / ACES
        this.coast.setViewport3d(true);
        this.coast.render(renderer, scene, camera);
        return;
      }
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
    if (this.suspended) {
      this.rafId = 0;
      return;
    }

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
    // 海岸环境：相机最终位姿确定后推进海面 / 天空 / 粒子并判断是否入水，再渲染
    if (this.coast !== null) this.coast.update(dt, camera);
    this.renderFrame();
    // 本帧绘制完成后再触发叠加层（R3F invalidate）：相机已是本帧最终姿态
    this.afterRenderCallback?.(dt);
  };
}
