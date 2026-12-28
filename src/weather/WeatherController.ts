/**
 * 雨雪叠加层宿主控制器（继承海岸环境层的天空 / 体积云 / 太阳 / 后处理）。
 *
 * 仅保留 BasicProceduralBuilding-main 的 snow / rain / snowAccum / wet 粒子与材质部分：
 *  - 默认完全不挂载，不改变任何原有功能；
 *  - 开启后：雪 / 雨粒子挂进主 scene，湿滑着色器链式注入材质（保留古建拼接裁剪
 *    的 onBeforeCompile 与 cacheKey），雪壳层复用几何与 instanceMatrix 且继承裁剪；
 *  - 关闭后：完整恢复材质原有 onBeforeCompile / customProgramCacheKey 并移除雪壳；
 *  - 天空、体积云、光照与电影后处理全部继承 CoastEnvironment，不单独设定。
 */
import {
  InstancedMesh,
  Mesh,
  MeshStandardMaterial,
  Vector3,
  type Material,
  type PerspectiveCamera,
  type Scene,
  type Texture,
} from 'three';
import { createSnow } from './snow';
import { createRain } from './rain';
import {
  createSnowAccumUniforms,
  injectSnowShellShader,
  SNOW_SHELL_CACHE_KEY,
  type SnowAccumUniforms,
} from './snowAccum';
import { applyWet, createWetUniforms, removeWet, type WetUniforms } from './wet';
import { DEFAULT_WEATHER_STATE, type WeatherParamKey, type WeatherState } from './params';

type CompileFn = NonNullable<Material['onBeforeCompile']>;
type CacheKeyFn = Material['customProgramCacheKey'];

interface MaterialPatch {
  onBeforeCompile: CompileFn;
  customProgramCacheKey: CacheKeyFn;
}

interface ShellEntry {
  shell: Mesh;
  material: MeshStandardMaterial;
  /** 源材质签名变化时重建雪壳材质以保证裁剪注入同步 */
  sourceMaterialKey: string;
}

function windVector(strength: number, degrees: number): Vector3 {
  const a = (degrees * Math.PI) / 180;
  return new Vector3(Math.cos(a) * strength, 0, Math.sin(a) * strength);
}

function isWeatherOwned(obj: { name?: string; userData?: Record<string, unknown> }): boolean {
  return (obj.name?.startsWith('weather.') ?? false) || obj.userData?.weatherShell === true;
}

export class WeatherController {
  private readonly scene: Scene;
  private readonly snowTime = { value: 0 };
  private readonly snowWind = { value: windVector(2, 20) };
  private readonly rainTime = { value: 0 };
  private readonly rainWind = { value: windVector(3, 20) };
  private readonly lightning = { value: 0 };
  private readonly accumUniforms: SnowAccumUniforms;
  private readonly wetUniforms: WetUniforms;
  private readonly snow: ReturnType<typeof createSnow>;
  private readonly rain: ReturnType<typeof createRain>;
  private state: WeatherState | null = null;
  private readonly patches = new Map<Material, MaterialPatch>();
  private readonly shells = new Map<Mesh, ShellEntry>();
  private disposed = false;

  constructor(scene: Scene, camera: PerspectiveCamera) {
    this.scene = scene;
    this.accumUniforms = createSnowAccumUniforms(this.snowTime);
    this.wetUniforms = createWetUniforms(this.rainTime, this.rainWind);
    this.snow = createSnow({ camera, shared: { uTime: this.snowTime, uWind: this.snowWind } });
    this.rain = createRain({
      camera,
      shared: {
        uTime: this.rainTime,
        uWind: this.rainWind,
        uLightning: this.lightning,
      },
    });
  }

  /** 读取当前天气叠加参数（供统一环境参数注册表回显） */
  getWeatherState(): WeatherState {
    return this.state ?? { ...DEFAULT_WEATHER_STATE };
  }

  /** 写入单项天气参数并立即同步粒子 / 材质；雪雨主开关互斥 */
  setWeatherParam<K extends WeatherParamKey>(key: K, value: WeatherState[K]): void {
    const next: WeatherState = { ...this.getWeatherState(), [key]: value };
    if (key === 'snowEnabled' && value === true) next.rainEnabled = false;
    if (key === 'rainEnabled' && value === true) next.snowEnabled = false;
    this.state = next;
    this.applyState(next);
  }

  /** 把全部参数同步到粒子 / 积雪 / 湿滑 uniform */
  applyState(state: WeatherState): void {
    // 源程序中雪与雨互斥：这里强制收敛，避免面板之外的调用造成双开
    const snowOn = state.snowEnabled && !state.rainEnabled;
    const rainOn = state.rainEnabled && !state.snowEnabled;
    const effective: WeatherState = { ...state, snowEnabled: snowOn, rainEnabled: rainOn };
    this.state = effective;

    this.snow.mesh.visible = snowOn;
    this.snow.uniforms.uSpeed.value = effective.snowSpeed;
    this.snow.uniforms.uSize.value = effective.snowSize;
    this.snow.uniforms.uSway.value = effective.snowSway;
    this.snow.uniforms.uOpacity.value = effective.snowOpacity;
    this.snow.uniforms.uColor.value.set(effective.snowColor);
    this.snow.uniforms.uVolume.value.y = effective.snowFallHeight;
    this.snow.setDensity(effective.snowDensity);
    this.snowWind.value.copy(windVector(effective.snowWindStrength, effective.snowWindDirection));

    this.accumUniforms.uSnowCoverage.value = effective.snowCoverage;
    this.accumUniforms.uSnowScale.value = effective.snowScale;
    this.accumUniforms.uSnowEdge.value = effective.snowEdge;
    this.accumUniforms.uSnowHeightVar.value = effective.snowHeightVar;
    this.accumUniforms.uSnowSeed.value.set(effective.snowSeedX, effective.snowSeedY);
    this.accumUniforms.uSnowFlatThreshold.value = effective.snowFlatThreshold;
    this.accumUniforms.uSnowColor.value.set(effective.snowSurfaceColor);
    this.accumUniforms.uSnowRoughness.value = effective.snowRoughness;
    this.accumUniforms.uSnowBump.value = effective.snowBump;
    this.accumUniforms.uSnowBumpScale.value = effective.snowBumpScale;
    this.accumUniforms.uSnowSparkle.value = effective.snowSparkle;
    this.accumUniforms.uSnowSparkleScale.value = effective.snowSparkleScale;
    this.accumUniforms.uSnowThickness.value = effective.snowThickness;

    this.rain.mesh.visible = rainOn;
    this.rain.uniforms.uSpeed.value = effective.rainSpeed;
    this.rain.uniforms.uLength.value = effective.rainLength;
    this.rain.uniforms.uWidth.value = effective.rainWidth;
    this.rain.uniforms.uOpacity.value = effective.rainOpacity;
    this.rain.uniforms.uColor.value.set(effective.rainColor);
    this.rain.uniforms.uVolume.value.y = effective.rainFallHeight;
    this.rain.setDensity(effective.rainDensity);
    this.rainWind.value.copy(windVector(effective.rainWindStrength, effective.rainWindDirection));
    this.wetUniforms.uWet.value = rainOn ? 1 : 0;

    this.wetUniforms.uWetness.value = effective.wetness;
    this.wetUniforms.uTopPuddle.value = effective.topPuddle;
    this.wetUniforms.uFlatThreshold.value = effective.flatThreshold;
    this.wetUniforms.uDropletAmount.value = effective.dropletAmount;
    this.wetUniforms.uDropletScale.value = effective.dropletScale;
    this.wetUniforms.uWaterDarkness.value = effective.waterDarkness;
    this.wetUniforms.uPuddleRoughness.value = effective.puddleRoughness;
    this.wetUniforms.uRainRipple.value = effective.rainRipple;
    this.wetUniforms.uRippleScale.value = effective.rippleScale;
    this.wetUniforms.uRippleSpeed.value = effective.rippleSpeed;
    this.wetUniforms.uRippleDensity.value = effective.rippleDensity;
    this.wetUniforms.uPuddleScale.value = effective.wetPuddleScale;
    this.wetUniforms.uPuddleHeightVar.value = effective.wetPuddleHeightVar;
    this.wetUniforms.uPuddleSeed.value.set(effective.wetPuddleSeedX, effective.wetPuddleSeedY);
    this.wetUniforms.uPuddleCoverage.value = effective.wetPuddleCoverage;
    this.wetUniforms.uPuddleEdge.value = effective.wetPuddleEdge;
  }

  /** 帧推进：粒子时间、相机跟随、材质补丁与雪壳同步 */
  update(dt: number): void {
    if (this.state === null) return;
    this.snowTime.value += dt;
    this.rainTime.value += dt;
    if (this.state.snowEnabled) this.snow.update();
    if (this.state.rainEnabled) this.rain.update();
    this.syncMaterials();
  }

  /** 把天气粒子挂到主 scene（仅在天气功能启用时调用一次） */
  attach(): void {
    if (!this.snow.mesh.parent) this.scene.add(this.snow.mesh);
    if (!this.rain.mesh.parent) this.scene.add(this.rain.mesh);
  }

  /** 海岸环境层在体积云合成之后单独绘制的粒子对象 */
  get particleMeshes(): Mesh[] {
    return [this.snow.mesh, this.rain.mesh];
  }

  /** 绑定 / 解除主场景深度纹理，使云后绘制的雨雪仍被建筑与地形遮挡 */
  setOverlayDepth(depth: Texture | null, width: number, height: number): void {
    this.snow.setDepthTexture(depth, width, height);
    this.rain.setDepthTexture(depth, width, height);
  }

  /** 卸载天气粒子并完整恢复所有材质与雪壳 */
  detach(): void {
    this.snow.mesh.removeFromParent();
    this.rain.mesh.removeFromParent();
    this.removeAllShells();
    this.restoreWetMaterials();
    // 清空状态：否则渲染循环残留的 update() 会按旧 snowEnabled / rainEnabled 重新贴上雪壳与湿滑材质
    this.state = null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.detach();
    this.snow.dispose();
    this.rain.dispose();
  }

  private restoreWetMaterials(): void {
    for (const [mat, patch] of this.patches) {
      removeWet(mat, patch);
    }
    this.patches.clear();
  }

  private removeAllShells(): void {
    for (const entry of this.shells.values()) {
      entry.shell.removeFromParent();
      entry.material.dispose();
    }
    this.shells.clear();
  }

  private makeSnowShellMaterial(source: Material): MeshStandardMaterial {
    const mat = new MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.85,
      metalness: 0,
      // 与源程序 snowAccum.ts 一致
      side: source.side,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    mat.clippingPlanes = source.clippingPlanes;
    mat.clipIntersection = source.clipIntersection;
    mat.clipShadows = source.clipShadows;

    const prevCompile = source.onBeforeCompile;
    mat.onBeforeCompile = (shader, renderer) => {
      prevCompile.call(source, shader, renderer);
      injectSnowShellShader(shader, this.accumUniforms);
    };
    mat.customProgramCacheKey = () =>
      `${source.customProgramCacheKey.call(source)}|${SNOW_SHELL_CACHE_KEY}`;
    return mat;
  }

  private sourceKey(source: Material): string {
    return `${source.uuid}|${source.customProgramCacheKey.call(source)}`;
  }

  private syncMaterials(): void {
    if (this.state === null) return;
    const wantWet = this.state.rainEnabled;
    const wantSnow = this.state.snowEnabled;
    const liveShells = new Set<Mesh>();
    const meshes: Mesh[] = [];
    this.scene.traverse((obj) => {
      const mesh = obj as Mesh;
      if ((mesh as unknown as { isMesh?: boolean }).isMesh !== true) return;
      if (!mesh.material || isWeatherOwned(obj)) return;
      // 云等不积雪对象（与源程序 userData.noSnow 同口径）
      if (obj.userData?.['weatherNoSnow'] === true) return;
      meshes.push(mesh);
    });

    for (const mesh of meshes) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const mat of mats) {
        // 仅标准 PBR 材质参与湿滑 / 雪壳（与源程序一致），避免与天空 / 海岸 / 粒子的自定义 ShaderMaterial 冲突
        if (!(mat instanceof MeshStandardMaterial)) continue;
        // 湿滑：链式追加，不覆盖古建裁剪注入
        if (wantWet && !this.patches.has(mat) && mat.userData['weatherWet'] !== true) {
          this.patches.set(mat, {
            onBeforeCompile: mat.onBeforeCompile,
            customProgramCacheKey: mat.customProgramCacheKey,
          });
          applyWet(mat, this.wetUniforms);
        }
      }
      if (!wantSnow) continue;
      const mat = mats.find((m): m is MeshStandardMaterial => m instanceof MeshStandardMaterial);
      if (!mat) continue;

      // 雪壳：共享几何与 instanceMatrix，继承裁剪与可见性
      const key = this.sourceKey(mat);
      let entry = this.shells.get(mesh);
      if (entry !== undefined && entry.sourceMaterialKey !== key) {
        entry.shell.removeFromParent();
        entry.material.dispose();
        this.shells.delete(mesh);
        entry = undefined;
      }
      if (entry === undefined) {
        const shellMat = this.makeSnowShellMaterial(mat);
        const shell: Mesh =
          mesh instanceof InstancedMesh
            ? new InstancedMesh(mesh.geometry, shellMat, mesh.count)
            : new Mesh(mesh.geometry, shellMat);
        if (shell instanceof InstancedMesh && mesh instanceof InstancedMesh) {
          shell.instanceMatrix = mesh.instanceMatrix;
          shell.count = mesh.count;
        }
        shell.name = 'weather.snowShell';
        shell.userData.weatherShell = true;
        shell.raycast = () => undefined;
        shell.castShadow = false;
        shell.receiveShadow = mesh.receiveShadow;
        shell.position.copy(mesh.position);
        shell.quaternion.copy(mesh.quaternion);
        shell.scale.copy(mesh.scale);
        shell.renderOrder = mesh.renderOrder;
        shell.frustumCulled = mesh.frustumCulled;
        mesh.parent?.add(shell);
        entry = { shell, material: shellMat, sourceMaterialKey: key };
        this.shells.set(mesh, entry);
      }
      entry.shell.visible = mesh.visible;
      liveShells.add(mesh);
    }

    // 雨关闭时恢复所有材质（含已从场景移除的旧材质）
    if (!wantWet) this.restoreWetMaterials();

    // 雪关闭或源 mesh 被删除时清理雪壳
    for (const [source, entry] of this.shells) {
      if (!liveShells.has(source)) {
        entry.shell.removeFromParent();
        entry.material.dispose();
        this.shells.delete(source);
      }
    }
  }
}

/** 供外部判断材质是否已被天气注入（调试 / 测试用） */
export function isWeatherPatched(material: Material): boolean {
  return material.customProgramCacheKey.call(material).includes('wet-building-v2');
}
