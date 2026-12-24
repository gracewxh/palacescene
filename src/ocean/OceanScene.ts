/**
 * 海洋场景控制器。
 *
 * 把 WaterThreeJS（MIT，见同目录 LICENSE.txt）的整套海洋场景封装成一个可挂载 /
 * 销毁的独立渲染宿主：Gerstner 波浪海面 + 程序化天空 + 体积云 + 沙岛 / 海床 +
 * 漂浮物浮力 + 水下后处理（吸收 / god-rays / 泛光 / ACES）。
 *
 * 进入「海洋场景」模式时由 OceanSceneView 挂载：独占一块全屏画布与自己的帧循环，
 * 编辑器的 SceneManager 循环在此期间暂停；退出时完整释放 GPU 资源。
 * 上游代码保持原样放在同目录的 *.js / shaders 里，本文件负责编排与对外 API。
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Sky } from './Sky.js';
import { Ocean, OCEAN_CONFIG, MAX_FOAM_BODIES } from './Ocean.js';
import { Floor } from './Floor.js';
import { Island } from './Island.js';
import { Particles } from './Particles.js';
import { Post } from './Post.js';
import { FloatingBodies } from './FloatingBodies.js';
import { Clouds } from './Clouds.js';
import { DEFAULT_OCEAN_PRESET, applyOceanPreset } from './presets';
import {
  OCEAN_PARAM_BY_ID,
  getAllOceanParams,
  readOceanParam,
  writeOceanParam,
  type OceanParamAccessors,
  type OceanParamValue,
  type OceanParamValues,
} from './oceanParams';

const FLOOR_DEPTH = 22;

export { OCEAN_PRESET_NAMES } from './presets';

/** 面板需要的当前参数快照（预设切换 / 拖动滑块后回读以保持同步） */
export interface OceanUiState {
  preset: string;
  sunElevation: number;
  sunAzimuth: number;
  amplitude: number;
  choppy: number;
  speed: number;
  waveCount: number;
  clarity: number;
  exposure: number;
  bloom: number;
  saturation: number;
  cloudEnabled: boolean;
  cloudCoverage: number;
  cloudDensity: number;
  autoRotate: boolean;
  underwater: boolean;
}

export interface OceanSceneOptions {
  /** 相机越过水线（进入 / 离开水下）时回调，供 HUD 切换提示 */
  onUnderwaterChange?: (underwater: boolean) => void;
  /** 着色器编译失败等致命错误回调 */
  onError?: (message: string) => void;
}

/** 上游 FloatingBodies 里每个刚体的运行时字段（用于拖拽与接触泡沫） */
interface FloatingBodyLike {
  mesh: THREE.Mesh;
  r: number;
  vx: number;
  vy: number;
  vz: number;
  dragging?: boolean;
  wet?: number;
  splash?: number;
}

function makeSceneRT(w: number, h: number): THREE.WebGLRenderTarget {
  const rt = new THREE.WebGLRenderTarget(w, h, {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
  });
  rt.depthTexture = new THREE.DepthTexture(w, h);
  rt.depthTexture.type = THREE.UnsignedIntType;
  return rt;
}

function disposeRenderTarget(rt: THREE.WebGLRenderTarget): void {
  rt.depthTexture?.dispose();
  rt.dispose();
}

export class OceanScene {
  private readonly container: HTMLElement;
  private readonly options: OceanSceneOptions;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly canvas: HTMLCanvasElement;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;

  private readonly sky: Sky;
  private readonly ocean: Ocean;
  private readonly floor: Floor;
  private readonly island: Island;
  private readonly particles: Particles;
  private readonly post: Post;
  private readonly clouds: Clouds;
  private readonly bodies: FloatingBodies;
  private readonly sunLight: THREE.DirectionalLight;

  private refractionRT: THREE.WebGLRenderTarget;
  private hdrRT: THREE.WebGLRenderTarget;

  private readonly sunDir = new THREE.Vector3();
  private sunElevation = 22;
  private sunAzimuth = 108;
  private cloudShadowStrength = 0.5;

  private width = 1;
  private height = 1;
  private time = 0;
  private lastNow = 0;
  private rafId = 0;
  private diveRafId = 0;
  private disposed = false;
  private underwater = false;
  private currentPreset = DEFAULT_OCEAN_PRESET;

  private readonly abort = new AbortController();
  private readonly resizeObserver: ResizeObserver;

  // 指针拖拽漂浮物
  private dragBody: FloatingBodyLike | null = null;
  private readonly ray = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly waterPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly hitPoint = new THREE.Vector3();
  private readonly dragPlane = new THREE.Plane();
  private readonly dragHit = new THREE.Vector3();
  private readonly dragVel = new THREE.Vector3();
  private dragPrev: { x: number; z: number; t: number } | null = null;

  private readonly invProjView = new THREE.Matrix4();

  constructor(container: HTMLElement, options: OceanSceneOptions = {}) {
    this.container = container;
    this.options = options;
    this.container.innerHTML = '';
    this.width = Math.max(1, container.clientWidth || window.innerWidth);
    this.height = Math.max(1, container.clientHeight || window.innerHeight);

    // ---- Renderer（线性 HDR 管线，色调映射统一在 Post 里做） ----
    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
      stencil: false,
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(this.width, this.height);
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.autoClear = true;
    renderer.debug.onShaderError = (_gl, _program, vs, fs) => {
      const log = (shader: WebGLShader | null, label: string): string => {
        const info = (shader && renderer.getContext().getShaderInfoLog(shader)) || '';
        if (info.trim()) console.error(`[Ocean ${label}] ${info}`);
        return info;
      };
      const v = log(vs, 'vertex');
      const f = log(fs, 'fragment');
      this.options.onError?.(`海洋场景着色器错误：${f || v || '未知着色器错误'}`);
    };
    const canvas = renderer.domElement;
    canvas.style.display = 'block';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.outline = 'none';
    canvas.style.touchAction = 'none';
    canvas.setAttribute('aria-label', '海洋场景画布');
    container.appendChild(canvas);
    this.renderer = renderer;
    this.canvas = canvas;

    // ---- Scene / Camera / Controls ----
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(58, this.width / this.height, 0.1, 8000);
    this.camera.position.set(0, 14, 48);

    const controls = new OrbitControls(this.camera, canvas);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.target.set(0, 2, 0);
    controls.minDistance = 3;
    controls.maxDistance = 400;
    controls.maxPolarAngle = Math.PI * 0.98;
    controls.enablePan = true;
    controls.screenSpacePanning = true;
    controls.autoRotateSpeed = 0.4;
    this.controls = controls;

    // ---- 场景内容 ----
    this.updateSunDir();
    this.sky = new Sky(this.sunDir);
    this.scene.add(this.sky.mesh);

    this.ocean = new Ocean(this.sunDir, new THREE.Vector2(this.width, this.height));
    this.ocean.uniforms.uNear.value = this.camera.near;
    this.ocean.uniforms.uFar.value = this.camera.far;
    this.scene.add(this.ocean.mesh);

    this.floor = new Floor(this.sunDir, FLOOR_DEPTH);
    this.scene.add(this.floor.mesh);

    this.island = new Island(this.sunDir, FLOOR_DEPTH, this.ocean.uniforms);
    this.scene.add(this.island.mesh);

    this.particles = new Particles(5000, 160);
    this.scene.add(this.particles.points);

    // 只有漂浮物（MeshStandardMaterial）吃场景灯光；海面 / 岛 / 天空是原始 ShaderMaterial
    const sunLight = new THREE.DirectionalLight(0xfff2e0, 3.0);
    this.scene.add(sunLight, sunLight.target);
    this.sunLight = sunLight;
    this.scene.add(new THREE.HemisphereLight(0xbfe4ff, 0x24424e, 1.1));

    this.bodies = new FloatingBodies(this.scene);

    // ---- HDR 渲染目标（全分辨率 + 深度纹理） ----
    this.refractionRT = makeSceneRT(this.width, this.height);
    this.hdrRT = makeSceneRT(this.width, this.height);
    this.bindRefractionTargets();

    this.post = new Post(renderer, this.width, this.height, this.sunDir, OCEAN_CONFIG.deepColor);
    this.clouds = new Clouds(renderer, this.width, this.height, { scale: 0.5 });

    // ---- 画布交互：双击水面投放 / 拖拽漂浮物 ----
    this.bindCanvasEvents();

    // ---- 尺寸自适应 ----
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);

    // 初始化外观：与上游一致（体积云默认开启），再应用初始预设
    this.setCloudsEnabled(true);
    this.setPreset(DEFAULT_OCEAN_PRESET);
    this.applySun();
    this.resize();

    this.lastNow = performance.now();
    this.rafId = requestAnimationFrame(this.tick);
  }

  // -------------------------------------------------------------------------
  //  对外 API
  // -------------------------------------------------------------------------

  /** 当前全部可调参数的快照 */
  getUiState(): OceanUiState {
    const u = this.ocean.uniforms;
    const postU = this.post.compositeMat.uniforms;
    return {
      preset: this.currentPreset,
      sunElevation: this.sunElevation,
      sunAzimuth: this.sunAzimuth,
      amplitude: u.uAmplitude.value,
      choppy: u.uChoppy.value,
      speed: u.uSpeed.value,
      waveCount: u.uWaveCount.value,
      clarity: u.uClarity.value,
      exposure: postU.uExposure.value,
      bloom: postU.uBloom.value,
      saturation: postU.uSaturation.value,
      cloudEnabled: this.clouds.enabled,
      cloudCoverage: this.clouds.uniforms.uCoverage.value,
      cloudDensity: this.clouds.uniforms.uDensity.value,
      autoRotate: this.controls.autoRotate,
      underwater: this.underwater,
    };
  }

  /** 应用一套预设（太阳 / 水色 / 波浪 / 云 / 后期一起切换） */
  setPreset(name: string): void {
    const ok = applyOceanPreset(name, {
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
      setSun: (el, az) => {
        this.sunElevation = el;
        this.sunAzimuth = az;
        this.applySun();
      },
    });
    if (ok) this.currentPreset = name;
  }

  /** 设置太阳高度角 / 方位角（度） */
  setSun(elevation: number, azimuth: number): void {
    this.sunElevation = elevation;
    this.sunAzimuth = azimuth;
    this.applySun();
  }

  /** 波浪参数（振幅 / 碎浪 / 速度 / 波数） */
  setWaveParam(key: 'amplitude' | 'choppy' | 'speed' | 'waveCount', value: number): void {
    const u = this.ocean.uniforms;
    if (key === 'amplitude') u.uAmplitude.value = value;
    else if (key === 'choppy') u.uChoppy.value = value;
    else if (key === 'speed') u.uSpeed.value = value;
    else u.uWaveCount.value = value;
  }

  /** 图片后期参数（曝光 / 泛光 / 饱和度） */
  setPostParam(key: 'exposure' | 'bloom' | 'saturation', value: number): void {
    const postU = this.post.compositeMat.uniforms;
    if (key === 'exposure') postU.uExposure.value = value;
    else if (key === 'bloom') postU.uBloom.value = value;
    else postU.uSaturation.value = value;
  }

  /** 海水清澈度 */
  setClarity(value: number): void {
    this.ocean.uniforms.uClarity.value = value;
  }

  setCloudEnabled(enabled: boolean): void {
    this.setCloudsEnabled(enabled);
  }

  setCloudCoverage(value: number): void {
    this.clouds.uniforms.uCoverage.value = value;
  }

  setCloudDensity(value: number): void {
    this.clouds.uniforms.uDensity.value = value;
  }

  setAutoRotate(enabled: boolean): void {
    this.controls.autoRotate = enabled;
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

  /** 平滑移动相机与观察目标到指定高度（负值即潜入水下） */
  diveTo(y: number): void {
    if (this.disposed) return;
    if (this.diveRafId !== 0) cancelAnimationFrame(this.diveRafId);
    const from = this.camera.position.clone();
    const fromT = this.controls.target.clone();
    const toPos = new THREE.Vector3(from.x, y, from.z);
    const toTgt = new THREE.Vector3(fromT.x, y < 0 ? y - 4 : 2, fromT.z);
    let t = 0;
    const step = (): void => {
      if (this.disposed) return;
      t = Math.min(1, t + 0.02);
      const e = t * t * (3 - 2 * t);
      this.camera.position.lerpVectors(from, toPos, e);
      this.controls.target.lerpVectors(fromT, toTgt, e);
      if (t < 1) this.diveRafId = requestAnimationFrame(step);
      else this.diveRafId = 0;
    };
    this.diveRafId = requestAnimationFrame(step);
  }

  /** 在指定水面位置投放一个漂浮物（sphere / cube） */
  dropObject(type: 'sphere' | 'cube', x: number, z: number): void {
    this.bodies.spawn(type, x, z, this.ocean.heightAt(x, z, this.time));
  }

  /** 在当前观察目标附近水面投放漂浮物 */
  dropAtTarget(type: 'sphere' | 'cube'): void {
    const t = this.controls.target;
    this.dropObject(type, t.x + (Math.random() - 0.5) * 10, t.z + (Math.random() - 0.5) * 10);
  }

  clearBodies(): void {
    this.bodies.clear();
  }

  /** 卸载场景并释放全部 GPU 资源 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.rafId !== 0) cancelAnimationFrame(this.rafId);
    if (this.diveRafId !== 0) cancelAnimationFrame(this.diveRafId);
    this.rafId = 0;
    this.diveRafId = 0;
    this.abort.abort();
    this.resizeObserver.disconnect();
    this.controls.dispose();

    this.bodies.clear();

    // 场景树里的几何 / 材质
    const materials = new Set<THREE.Material>();
    this.scene.traverse((obj) => {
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
    this.scene.clear();

    // 渲染目标与全屏后处理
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

    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.canvas.remove();
  }

  // -------------------------------------------------------------------------
  //  内部实现
  // -------------------------------------------------------------------------

  private get bodyList(): FloatingBodyLike[] {
    return this.bodies.bodies as unknown as FloatingBodyLike[];
  }

  private updateSunDir(): void {
    const el = THREE.MathUtils.degToRad(this.sunElevation);
    const az = THREE.MathUtils.degToRad(this.sunAzimuth);
    const h = Math.cos(el);
    this.sunDir.set(Math.cos(az) * h, Math.sin(el), Math.sin(az) * h).normalize();
  }

  private applySun(): void {
    this.updateSunDir();
    this.sky.setSun(this.sunDir);
    this.ocean.setSun(this.sunDir);
    this.floor.setSun(this.sunDir);
    this.island.setSun(this.sunDir);
    this.post.underwaterMat.uniforms.uSunDir.value.copy(this.sunDir);
    this.clouds.setSun(this.sunDir);
    // 让漂浮物的主光源跟随太阳；日落时更暖、更暗
    this.sunLight.position.copy(this.sunDir).multiplyScalar(300);
    this.sunLight.target.position.set(0, 0, 0);
    this.sunLight.intensity = 0.6 + 3.0 * Math.max(this.sunDir.y, 0);
  }

  private setCloudsEnabled(on: boolean): void {
    this.clouds.enabled = on;
    const cover = on ? 0.25 : 1.0;
    this.sky.uniforms.uCloudCover.value = cover;
    this.ocean.uniforms.uCloudCover.value = cover;
    this.ocean.uniforms.uCloudShadow.value = on ? this.cloudShadowStrength : 0;
  }

  /** 全量参数读写适配器（与 CoastEnvironment 共用 oceanParams.ts 的通用逻辑） */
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
      getGravity: () => this.bodies.gravity,
      setGravity: (value) => { this.bodies.gravity = value; },
      getAutoRotate: () => this.controls.autoRotate,
      setAutoRotate: (value) => { this.controls.autoRotate = value; },
      getCloudsEnabled: () => this.clouds.enabled,
      setCloudsEnabled: (value) => this.setCloudsEnabled(value),
      getCloudShadowStrength: () => this.cloudShadowStrength,
      setCloudShadowStrength: (value) => {
        this.cloudShadowStrength = value;
        this.ocean.uniforms.uCloudShadow.value = this.clouds.enabled ? value : 0;
      },
      getSun: () => ({ elevation: this.sunElevation, azimuth: this.sunAzimuth }),
      setSun: (el, az) => this.setSun(el, az),
      getSwellLength: () => (2 * Math.PI) / this.ocean.uniforms.uBaseFreq.value,
      setSwellLength: (value) => {
        if (value > 0) this.ocean.uniforms.uBaseFreq.value = (2 * Math.PI) / value;
      },
    };
  }

  private bindCanvasEvents(): void {
    const signal = this.abort.signal;
    const canvas = this.canvas;

    // 双击水面投放：普通双击 = 球，Shift + 双击 = 方块
    canvas.addEventListener(
      'dblclick',
      (ev) => {
        const rect = canvas.getBoundingClientRect();
        this.ndc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
        this.ndc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
        this.ray.setFromCamera(this.ndc, this.camera);
        if (this.ray.ray.intersectPlane(this.waterPlane, this.hitPoint)) {
          this.dropObject(ev.shiftKey ? 'cube' : 'sphere', this.hitPoint.x, this.hitPoint.z);
        }
      },
      { signal },
    );

    // 按住漂浮物拖动；拖拽中禁用轨道相机，松手按拖动速度甩出
    canvas.addEventListener(
      'pointerdown',
      (ev) => {
        if (ev.button !== 0) return;
        const rect = canvas.getBoundingClientRect();
        this.ndc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
        this.ndc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
        this.ray.setFromCamera(this.ndc, this.camera);
        const hits = this.ray.intersectObjects(
          this.bodyList.map((b) => b.mesh),
          false,
        );
        if (hits.length === 0) return;
        const body = this.bodyList.find((b) => b.mesh === hits[0].object);
        if (!body) return;
        this.dragBody = body;
        this.controls.enabled = false;
        body.dragging = true;
        body.vx = 0;
        body.vy = 0;
        body.vz = 0;
        this.dragPlane.setFromNormalAndCoplanarPoint(
          new THREE.Vector3(0, 1, 0),
          body.mesh.position,
        );
        this.dragPrev = null;
        canvas.setPointerCapture(ev.pointerId);
      },
      { capture: true, signal },
    );

    window.addEventListener(
      'pointermove',
      (ev) => {
        const body = this.dragBody;
        if (!body) return;
        const rect = canvas.getBoundingClientRect();
        this.ndc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
        this.ndc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
        this.ray.setFromCamera(this.ndc, this.camera);
        if (!this.ray.ray.intersectPlane(this.dragPlane, this.dragHit)) return;
        const now = performance.now();
        if (this.dragPrev) {
          const ddt = Math.max((now - this.dragPrev.t) / 1000, 1 / 240);
          this.dragVel.set(
            (this.dragHit.x - this.dragPrev.x) / ddt,
            0,
            (this.dragHit.z - this.dragPrev.z) / ddt,
          );
        }
        this.dragPrev = { x: this.dragHit.x, z: this.dragHit.z, t: now };
        body.mesh.position.x = this.dragHit.x;
        body.mesh.position.z = this.dragHit.z;
      },
      { signal },
    );

    window.addEventListener(
      'pointerup',
      () => {
        const body = this.dragBody;
        if (!body) return;
        body.dragging = false;
        body.vx = THREE.MathUtils.clamp(this.dragVel.x, -25, 25);
        body.vz = THREE.MathUtils.clamp(this.dragVel.z, -25, 25);
        this.dragBody = null;
        this.controls.enabled = true;
        this.dragVel.set(0, 0, 0);
      },
      { signal },
    );
  }

  private resize(): void {
    if (this.disposed) return;
    const w = Math.max(1, this.container.clientWidth || this.width);
    const h = Math.max(1, this.container.clientHeight || this.height);
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h);

    disposeRenderTarget(this.refractionRT);
    disposeRenderTarget(this.hdrRT);
    this.refractionRT = makeSceneRT(w, h);
    this.hdrRT = makeSceneRT(w, h);
    this.bindRefractionTargets();

    this.ocean.setResolution(w, h);
    this.post.setSize(w, h);
    this.clouds.setSize(w, h);
  }

  /** 把当前折射目标绑到海面 uniform（TS 从 JS 推不出初始值为 null 的 uniform 类型，这里显式收窄） */
  private bindRefractionTargets(): void {
    const ou = this.ocean.uniforms as unknown as {
      uRefractionTex: { value: THREE.Texture | null };
      uDepthTex: { value: THREE.Texture | null };
    };
    ou.uRefractionTex.value = this.refractionRT.texture;
    ou.uDepthTex.value = this.refractionRT.depthTexture;
  }

  private setVisible(underwater: boolean, refractionPass: boolean): void {
    if (refractionPass) {
      // 水面下的背景：天空 + 海床（不含水面 / 漂浮物）
      this.ocean.mesh.visible = false;
      this.sky.mesh.visible = true;
      this.floor.mesh.visible = true;
      this.particles.points.visible = false;
    } else {
      this.ocean.mesh.visible = true;
      this.sky.mesh.visible = !underwater;
      this.floor.mesh.visible = true;
      this.particles.points.visible = underwater;
    }
  }

  private readonly tick = (): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.tick);
    const now = performance.now();
    const dt = Math.min((now - this.lastNow) / 1000, 0.05);
    this.time += dt;
    this.lastNow = now;

    this.controls.update();

    // 相机所在水柱的波面高度（CPU 端精确求值）判断是否入水
    const surfaceH = this.ocean.heightAt(this.camera.position.x, this.camera.position.z, this.time);
    const underwater = this.camera.position.y < surfaceH - 0.15;
    if (underwater !== this.underwater) {
      this.underwater = underwater;
      this.options.onUnderwaterChange?.(underwater);
    }

    if (this.camera.position.y < -FLOOR_DEPTH + 3) this.camera.position.y = -FLOOR_DEPTH + 3;

    this.ocean.update(this.time, this.camera);
    this.floor.update(this.time, this.camera);
    this.island.update(this.time);
    this.particles.update(this.time, this.camera);
    this.sky.update(this.camera, this.time);
    this.bodies.update(dt, this.time, this.ocean, (x: number, z: number) =>
      this.island.heightAt(x, z),
    );

    const ou = this.ocean.uniforms;
    ou.uCameraUnderwater.value = underwater ? 1 : 0;
    ou.uProjMatrix.value.copy(this.camera.projectionMatrix);
    this.post.underwaterMat.uniforms.uTime.value = this.time;

    // 把漂浮物喂给海面的接触泡沫场（涟漪 / 尾迹 / 落水飞溅）
    const blist = this.bodyList;
    const bn = Math.min(blist.length, MAX_FOAM_BODIES);
    ou.uBodyCount.value = bn;
    for (let i = 0; i < bn; i++) {
      const b = blist[i];
      const spd = Math.hypot(b.vx, b.vz);
      const wet = b.wet || 0;
      const strength =
        wet > 0.02
          ? Math.min(2, (0.3 + spd * 0.22 + (b.splash || 0)) * Math.min(wet * 3, 1))
          : Math.min(2, b.splash || 0);
      ou.uBodies.value[i].set(b.mesh.position.x, b.mesh.position.z, b.r * 1.15, strength);
      ou.uBodyVel.value[i].set(b.vx, b.vz);
    }

    // 海面的云影与体积云层同步（漂移 / 覆盖率）
    const cu = this.clouds.uniforms;
    if (this.clouds.enabled) {
      ou.uCloudShadow.value = this.cloudShadowStrength;
      ou.uCloudPlaneY.value = cu.uBase.value + cu.uHeight.value * 0.5;
      ou.uCloudScale.value = cu.uNoiseScale.value;
      ou.uCloudCoverage.value = cu.uCoverage.value * (1 - cu.uHeightFalloff.value * 0.5);
      ou.uCloudDrift.value.copy(cu.uDrift.value);
    }

    this.renderer.setClearColor(OCEAN_CONFIG.deepColor, 1);

    // Pass A：折射背景（水下时跳过）
    if (!underwater) {
      this.setVisible(underwater, true);
      this.renderer.setRenderTarget(this.refractionRT);
      this.renderer.render(this.scene, this.camera);
    }

    // Pass B：完整场景 → HDR 缓冲
    this.setVisible(underwater, false);
    this.renderer.setRenderTarget(this.hdrRT);
    this.renderer.render(this.scene, this.camera);

    // 体积云：从场景深度出发的低分辨率 HDR 步进
    if (this.clouds.enabled && this.hdrRT.depthTexture) {
      this.clouds.render(dt, this.camera, this.hdrRT.depthTexture);
    }

    // 后期：水下体积光 + 云合成 + 泛光 + ACES 色调映射输出到屏幕
    this.invProjView
      .multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse)
      .invert();
    this.post.render(this.hdrRT, {
      invProjView: this.invProjView,
      cameraPos: this.camera.position,
      sunDir: this.sunDir,
      time: this.time,
      underwater,
      surfaceY: OCEAN_CONFIG.surfaceY,
      cloudTexture: this.clouds.enabled ? this.clouds.texture : null,
    });
  };
}
