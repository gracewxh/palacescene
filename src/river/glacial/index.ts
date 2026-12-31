/**
 * 原版 glacial-valley 河流的挂载与昼夜同步。
 * 只使用 ./core.js 与 ./shaders.js 的原版高度场、着色器与昼夜调色板，不生成山体。
 */
import * as THREE from 'three';
import { useWaterStore } from '../../pascalWater/waterStore';
import {
  applyTerrainColors,
  applyTerrainHeights,
  heightAt,
  TERRAIN_COLS,
  TERRAIN_SEG,
  TERRAIN_SIZE,
} from '../../builders/terrainBuilder';
import { applyPoolExcavation } from '../../pascalWater/poolGeometry';
import { poolSharedUniforms } from '../../pascalWater/poolWaterEffect';
import { buildGlacialRiver } from './builder.js';
import { buildSculptRiver } from './sculptBuilder.js';
import { decodeMask, useRiverSculptStore } from '../sculptSession';
import { CYCLE, U, setSeasonClock, sstep } from './core.js';

export * from './core.js';
export * as SH from './shaders.js';
export { buildGlacialRiver };

type Built = ReturnType<typeof buildGlacialRiver> | ReturnType<typeof buildSculptRiver>;
const isCarver = (inst: Built): inst is ReturnType<typeof buildGlacialRiver> =>
  typeof (inst as { sampleHeight?: unknown }).sampleHeight === 'function';

export interface GlacialRiverController {
  tick: (dt: number, solarDir: THREE.Vector3) => void;
  dispose: () => void;
  status: () => { rebuilds: number; built: number; signature: string };
}

/** 由场景太阳高度反推原版 updateDayNight 的 seasonClock */
export function clockFromSunElevation(solarDir: THREE.Vector3): number {
  const el = Math.asin(THREE.MathUtils.clamp(solarDir.y, -1, 1)) * 180 / Math.PI;
  if (el >= -4) {
    const p = Math.asin(THREE.MathUtils.clamp((el + 4) / 60, 0, 1)) / Math.PI;
    return CYCLE * (0.8 * p) / 2;
  }
  const p = Math.asin(THREE.MathUtils.clamp((-4 - el) / 16, 0, 1)) / Math.PI;
  return CYCLE * (0.8 + 0.2 * p) / 2;
}

/**
 * 不做独立昼夜循环：把原版河流水面光照直接绑定到原场景的太阳 / 半球光 / 环境光 / 雾。
 * 场景时段、天气、太阳方位变化时，河流同步变化。
 */
function syncEnvironment(scene: THREE.Scene, solarDir: THREE.Vector3): void {
  setSeasonClock(clockFromSunElevation(solarDir));
  U.uSunDir.value.copy(solarDir);

  const sinEl = THREE.MathUtils.clamp(solarDir.y, -1, 1);
  // 与原版 updateDayNight 一致：elN = clamp(el/60, 0, 1)，暖霞按 elN 过渡
  const elDeg = Math.asin(sinEl) * 180 / Math.PI;
  const elN = THREE.MathUtils.clamp(elDeg / 60, 0, 1);
  // 场景主光本身已随太阳高度 / 夜间月光衰减，这里只在地平线以下柔和淡出，
  // 不再叠加原版 dayF 在白天低太阳时二次压暗河流。
  const sunFade = sstep(-0.08, 0.01, sinEl);
  const warmT = sstep(0.2, 0.6, elN);
  const warmCurve = (1 - warmT) * sunFade;
  // 原版 exposureBase 在黄昏 / 夜晚自动开大曝光抬暗部；场景曝光固定，
  // 把这部分暗部补偿折算到河流的环境光（天光 + 地面反射 + 地平线）。
  const lowSunLift = 1 + 0.34 * (1 - sstep(0.05, 0.45, elN)) * sunFade;

  const lights: THREE.Light[] = [];
  scene.traverse((obj) => {
    if (obj instanceof THREE.Light) lights.push(obj);
  });
  const sun = lights.find((l): l is THREE.DirectionalLight =>
    l instanceof THREE.DirectionalLight && l.castShadow)
    ?? lights.find((l): l is THREE.DirectionalLight => l instanceof THREE.DirectionalLight)
    ?? null;
  const hemi = lights.find((l): l is THREE.HemisphereLight =>
    l instanceof THREE.HemisphereLight) ?? null;
  const ambient = lights.find((l): l is THREE.AmbientLight =>
    l instanceof THREE.AmbientLight) ?? null;
  const fill = lights.find((l): l is THREE.DirectionalLight =>
    l instanceof THREE.DirectionalLight && l !== sun) ?? null;

  // 原版 uSunColor 线性 HDR 约 10.5，场景主光强度约 3，按 3.5 对齐；
  // 低太阳时按 0.35 权重混入原版暖阳色 (1.0,0.40,0.16)→(1.0,0.93,0.82)，
  // 保留场景主光自身色温，不重复拉满暖橙。
  if (sun) {
    const s = sun as THREE.DirectionalLight;
    const k = s.intensity * 3.5 * sunFade;
    const mixW = 0.35 * warmCurve;
    const sunG = THREE.MathUtils.lerp(0.40, 0.93, warmT);
    const sunB = THREE.MathUtils.lerp(0.16, 0.82, warmT);
    U.uSunColor.value.set(
      (s.color.r * (1 - mixW) + mixW) * k,
      (s.color.g * (1 - mixW) + sunG * mixW) * k,
      (s.color.b * (1 - mixW) + sunB * mixW) * k,
    );
  } else {
    U.uSunColor.value.set(0, 0, 0);
  }

  // 场景 PBR 地面的环境漫反射总量：环境光 + 半球光一半 + 补光一半 + IBL 一半。
  // 用它驱动原版天光 / 地面反射，使河流暗部与场景地面共用同一条环境光亮度曲线；
  // 默认编辑器下该值约 0.85，归一化后保持原版晴空色板不变。
  const pbrEnv = (ambient?.intensity ?? 0)
    + (hemi?.intensity ?? 0) * 0.5
    + (fill?.intensity ?? 0) * 0.5
    + (scene.environmentIntensity ?? 0) * 0.5;
  const skyK = THREE.MathUtils.clamp(pbrEnv / 0.85, 0.03, 1.6);
  const ambLift = skyK * lowSunLift;
  // 场景草地受中性环境光，低太阳时若天顶维持原版强冷蓝，河床与卵石暗部会相对草地偏蓝黑；
  // 混入少量暖霞散射（正午为 0，保持原版晴空色板）使暗部色温与草地一致。
  const skyWarm = 0.32 * warmCurve;
  U.uSkyZenith.value.set(
    0.010 + (THREE.MathUtils.lerp(0.21, 0.30, elN) + 0.42 * skyWarm) * ambLift,
    0.014 + (THREE.MathUtils.lerp(0.36, 0.49, elN) + 0.18 * skyWarm) * ambLift,
    0.030 + (THREE.MathUtils.lerp(0.65, 0.85, elN) - 0.10 * skyWarm) * ambLift,
  );
  // 地面反射叠加原版低太阳暖霞，使河床与 3D 卵石暗部随黄昏一起转暖、抬亮
  const ambCol = ambient?.color ?? hemi?.color ?? null;
  U.uGroundBounce.value.set(
    0.10 * (1 + 0.30 * warmCurve) * ambLift * (ambCol ? 0.85 + 0.15 * ambCol.r : 1),
    0.085 * (1 + 0.08 * warmCurve) * ambLift * (ambCol ? 0.85 + 0.15 * ambCol.g : 1),
    0.07 * ambLift * (ambCol ? 0.85 + 0.15 * ambCol.b : 1),
  );

  // 地平线沿用原版冷/暖色板，场景雾或背景只提供色温染色，避免环境层无雾时暖霞丢失
  const fog = scene.fog instanceof THREE.Fog || scene.fog instanceof THREE.FogExp2
    ? scene.fog.color
    : (scene.background instanceof THREE.Color ? scene.background : null);
  const coldR = THREE.MathUtils.lerp(0.46, 0.58, elN);
  const coldG = THREE.MathUtils.lerp(0.55, 0.68, elN);
  const coldB = THREE.MathUtils.lerp(0.72, 0.82, elN);
  const tintR = fog ? THREE.MathUtils.clamp(fog.r / Math.max(coldB, 0.05), 0.45, 1.65) : 1;
  const tintG = fog ? THREE.MathUtils.clamp(fog.g / Math.max(coldB, 0.05), 0.45, 1.65) : 1;
  const tintB = fog ? THREE.MathUtils.clamp(fog.b / Math.max(coldB, 0.05), 0.45, 1.65) : 1;
  U.uHorizonCold.value.set(
    0.014 + coldR * ambLift * tintR,
    0.018 + coldG * ambLift * tintG,
    0.040 + coldB * ambLift * tintB,
  );
  const warmR = THREE.MathUtils.lerp(1.16, 0.92, warmT);
  const warmG = THREE.MathUtils.lerp(0.55, 0.88, warmT);
  const warmB = THREE.MathUtils.lerp(0.22, 0.86, warmT);
  U.uHorizonWarm.value.set(
    0.030 + warmR * ambLift * THREE.MathUtils.lerp(1, tintR, 0.35),
    0.020 + warmG * ambLift * THREE.MathUtils.lerp(1, tintG, 0.35),
    0.030 + warmB * ambLift * THREE.MathUtils.lerp(1, tintB, 0.35),
  );
}

/** 订阅水体仓库，只在用户画出的位置生成河流 */
export function initGlacialRiverController(scene: THREE.Scene): GlacialRiverController {
  const built = new Map<string, Built>();
  const builtSig = new Map<string, string>();
  let elapsed = 0;
  let signature = '';
  let rebuilds = 0;
  let disposed = false;
  let applyingCarve = false;

  const baseHeightAt = (x: number, z: number): number => {
    const state = useWaterStore.getState();
    const heights = state.baseTerrainHeights ?? state.terrainHeights;
    return heights ? heightAt(x, z, heights) : 0;
  };

  /** 把画线生成的高度场同步下挖到场景地形，避免原地面盖住河床与水面 */
  const applyCarve = (insts: ReadonlyArray<{ sampleHeight?: (wx: number, wz: number) => number }>): void => {
    if (applyingCarve || insts.length === 0) return;
    const state = useWaterStore.getState();
    const base = state.baseTerrainHeights ?? state.terrainHeights;
    if (!base || base.length < TERRAIN_COLS * (TERRAIN_SEG + 1)) return;
    const display = Float32Array.from(base);
    const spacing = TERRAIN_SIZE / TERRAIN_SEG;
    for (let iz = 0; iz <= TERRAIN_SEG; iz += 1) {
      const z = -TERRAIN_SIZE / 2 + iz * spacing;
      for (let ix = 0; ix <= TERRAIN_SEG; ix += 1) {
        const x = -TERRAIN_SIZE / 2 + ix * spacing;
        const idx = iz * TERRAIN_COLS + ix;
        let h = display[idx]!;
        for (const inst of insts) if (inst.sampleHeight) h = Math.min(h, inst.sampleHeight(x, z));
        display[idx] = h;
      }
    }
    const withPools = applyPoolExcavation(display, state.pools);
    applyingCarve = true;
    try {
      useWaterStore.setState({ terrainHeights: withPools });
      const terrain = scene.getObjectByName('terrain');
      if (terrain instanceof THREE.Mesh && terrain.geometry.getAttribute('position')) {
        applyTerrainHeights(terrain.geometry, withPools);
        if (terrain.geometry.getAttribute('color')) applyTerrainColors(terrain.geometry);
      }
    } finally {
      applyingCarve = false;
    }
  };

  const rebuild = (): void => {
    if (applyingCarve) return;
    try {
    const state = useWaterStore.getState();
    const rivers = state.rivers;
    const heights = state.baseTerrainHeights ?? state.terrainHeights;
    let hsum = 0;
    if (heights) for (let i = 0; i < heights.length; i += 64) hsum += heights[i]!;
    let dsum = 0;
    if (state.terrainHeights) {
      for (let i = 0; i < state.terrainHeights.length; i += 64) dsum += state.terrainHeights[i]!;
    }
    const riverSig = (r: (typeof rivers)[number]) => JSON.stringify(r.origin === 'sculpt'
      ? ['sculpt', dsum.toFixed(3), r.sculptMaskB64, r.autoWaterLevel, r.waterLevelOffset, r.flowDirection]
      : ['route', hsum.toFixed(3), r.centerline, r.width, r.depth, r.bedAmplitude, r.randomSeed, r.flowDirection]);
    const sig = JSON.stringify(rivers.map(riverSig));
    rebuilds += 1;
    if (sig === signature) {
      // rebuildAll() 可能刚把地形重置为基础高度，这里补回高度场下挖
      applyCarve([...built.values()].filter(isCarver));
      return;
    }
    signature = sig;
    for (const [id, inst] of built) {
      if (!rivers.some((r) => r.id === id)) {
        inst.dispose();
        built.delete(id);
        builtSig.delete(id);
      }
    }
    for (const river of rivers) {
      const rs = riverSig(river);
      if (builtSig.get(river.id) === rs) continue;
      built.get(river.id)?.dispose();
      const inst = river.origin === 'sculpt'
        ? buildSculptRiver({
            river,
            heights: useWaterStore.getState().terrainHeights ?? new Float32Array(0),
            mask: decodeMask(river.sculptMaskB64 ?? ''),
            waterLevel: (river.autoWaterLevel ?? 0) + (river.waterLevelOffset ?? 0),
            scene,
            refractionTexture: poolSharedUniforms.uRefractionTex.value,
            resolution: poolSharedUniforms.uResolution,
          })
        : buildGlacialRiver({
            river,
            baseHeightAt,
            scene,
            refractionTexture: poolSharedUniforms.uRefractionTex.value,
            resolution: poolSharedUniforms.uResolution,
          });
      built.set(river.id, inst);
      builtSig.set(river.id, rs);
    }
    applyCarve([...built.values()].filter(isCarver));
    } catch (err) {
      console.error('glacial river rebuild failed', err);
    }
  };

  const unsub = useWaterStore.subscribe(rebuild);
  rebuild();

  return {
    tick(dt, solarDir) {
      if (disposed) return;
      elapsed += dt;
      syncEnvironment(scene, solarDir);
      const rivers = useWaterStore.getState().rivers;
      const flow = rivers[0]?.flowSpeed ?? 1;
      U.uTime.value = elapsed * flow;
      // 续雕期间暂时隐藏目标河流的旧卵石与水面，避免遮挡地形雕刻；完成后自动恢复
      const sculpt = useRiverSculptStore.getState();
      // tRefr / uResolution 由 pascalWater 共享 uniform 实时更新
      for (const [id, inst] of built) {
        inst.group.visible = !(sculpt.active && sculpt.targetRiverId === id);
        const u = inst.water.material as THREE.ShaderMaterial;
        u.uniforms['tRefr']!.value = poolSharedUniforms.uRefractionTex.value;
      }
    },
    status: () => ({ rebuilds, built: built.size, signature }),
    dispose() {
      disposed = true;
      unsub();
      for (const inst of built.values()) inst.dispose();
      built.clear();
      builtSig.clear();
      const state = useWaterStore.getState();
      const base = state.baseTerrainHeights;
      if (base) {
        const restored = applyPoolExcavation(Float32Array.from(base), state.pools);
        applyingCarve = true;
        try {
          useWaterStore.setState({ terrainHeights: restored });
          const terrain = scene.getObjectByName('terrain');
          if (terrain instanceof THREE.Mesh && terrain.geometry.getAttribute('position')) {
            applyTerrainHeights(terrain.geometry, restored);
            if (terrain.geometry.getAttribute('color')) applyTerrainColors(terrain.geometry);
          }
        } finally {
          applyingCarve = false;
        }
      }
    },
  };
}
