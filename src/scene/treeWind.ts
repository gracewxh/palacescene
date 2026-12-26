/**
 * 静态真实树的 GPU 叶片风摆。
 *
 * 4 棵垂柳自带 tree0_wind 骨骼动画，另有 3 棵静态树（经典松树 / 参天大树 / 菩提树）
 * 没有骨骼与动画片段，这里在叶片材质的顶点着色器中注入正弦位移，让叶冠随风摆动、
 * 树干保持不动，并同步注入阴影深度材质使树影一起摆。
 *
 * 注意：三个 GLB 的网格局部坐标系互不相同（大树节点绕 X 轴 -90°、松树原始单位达 531、
 * 菩提树量化坐标达 ±32767），因此不能直接用 position.y 算高度权重与相位。
 * 每个网格通过 uTreeWindRootMatrix 变换到统一的树根空间（米、y 向上、底部约 0）后再计算，
 * 位移则经 uTreeWindInvNodeRot 转回网格局部坐标，保证只在水平面内摆动。
 *
 * 模板材质由所有克隆实例共享，因此只需在载入时注入一次，每帧仅更新 1 组时间 / 风强 uniform。
 */
import * as THREE from 'three';
import { DEFAULT_ENV_PARAMS } from '../ocean/environmentParams';
import { useEditorStore } from '../store/useEditorStore';

type ShaderParams = Parameters<NonNullable<THREE.Material['onBeforeCompile']>>[0];

/** 每种静态树的叶片材质白名单与摆幅（米）；树皮材质不在此列，保持固定 */
const WIND_LEAF_MATERIALS: Record<string, { names: readonly string[]; amplitude: number }> = {
  'pine-classic.glb': { names: ['Tree_1Mat'], amplitude: 0.1 },
  'big-tree.glb': { names: ['ClusterB', 'ClusterB2', 'VinesB', 'PruneB'], amplitude: 0.22 },
  'bodhi.glb': { names: ['Material.001', 'Material.002', 'Material.003'], amplitude: 0.16 },
};

const uniforms = {
  uTreeWindTime: { value: 0 },
  uTreeWindStrength: { value: 1 },
};

/** 当前全局风强滑块值（含环境风速 / 雨雪联动） */
export function effectiveWindStrength(): number {
  const ed = useEditorStore.getState();
  const base = ed.treeWindStrength;
  if (!ed.environmentEnabled) return base;
  const params = { ...DEFAULT_ENV_PARAMS, ...ed.coastParams };
  const cloudWind = Number(params.uWindSpeed ?? DEFAULT_ENV_PARAMS.uWindSpeed ?? 0.03);
  const windFactor = 0.7 + (cloudWind / 0.03) * 0.3;
  const precip = params.rainEnabled === true || params.snowEnabled === true ? 1.25 : 1;
  return base * windFactor * precip;
}

function makePatch(
  amplitude: number,
  rootMatrix: THREE.Matrix4,
  invNodeRot: THREE.Matrix3,
): (shader: ShaderParams) => void {
  const meshUniforms = {
    uTreeWindRootMatrix: { value: rootMatrix },
    uTreeWindInvNodeRot: { value: invNodeRot },
    uTreeWindAmp: { value: amplitude },
  };
  return (shader) => {
    shader.uniforms.uTreeWindTime = uniforms.uTreeWindTime;
    shader.uniforms.uTreeWindStrength = uniforms.uTreeWindStrength;
    shader.uniforms.uTreeWindRootMatrix = meshUniforms.uTreeWindRootMatrix;
    shader.uniforms.uTreeWindInvNodeRot = meshUniforms.uTreeWindInvNodeRot;
    shader.uniforms.uTreeWindAmp = meshUniforms.uTreeWindAmp;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uTreeWindTime;
uniform float uTreeWindStrength;
uniform float uTreeWindAmp;
uniform mat4 uTreeWindRootMatrix;
uniform mat3 uTreeWindInvNodeRot;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
{
  vec4 twRoot = uTreeWindRootMatrix * vec4(transformed, 1.0);
  float twH = clamp(twRoot.y / 12.0, 0.0, 1.0);
  float twRadial = clamp(length(twRoot.xz) / 6.0, 0.0, 1.0);
  float twWeight = smoothstep(0.05, 0.55, twH) * (0.4 + 0.6 * twRadial);
  vec3 twWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
  float twPhase = dot(twWorld.xz, vec2(0.37, 0.29)) + twRoot.y * 0.45;
  float twGust = sin(uTreeWindTime * 1.7 + twPhase) * 0.65
               + sin(uTreeWindTime * 3.1 + twPhase * 1.7) * 0.35;
  float twAmp = uTreeWindAmp * uTreeWindStrength * twWeight;
  vec3 twDeltaRoot = vec3(twAmp * twGust, 0.0, twAmp * 0.45 * cos(uTreeWindTime * 1.25 + twPhase * 0.8));
  transformed += uTreeWindInvNodeRot * twDeltaRoot;
}`,
      );
  };
}

/** 给指定内置静态树的叶材质注入风摆（幂等，重复调用不重复注入） */
export function applyTreeWind(root: THREE.Object3D, fileName: string): void {
  const spec = WIND_LEAF_MATERIALS[fileName];
  if (!spec) return;
  root.updateMatrixWorld(true);
  // 以 gltf.scene 根为基准：包含 tree_root wrapper 的归一化缩放，得到米制树根空间坐标
  const baseInv = root.matrixWorld.clone().invert();

  const leafMeshes: THREE.Mesh[] = [];
  const useCount = new Map<THREE.Material, number>();
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
    if (materials.some((m) => m && spec.names.includes(m.name))) leafMeshes.push(obj);
    for (const m of materials) if (m) useCount.set(m, (useCount.get(m) ?? 0) + 1);
  });

  for (const obj of leafMeshes) {
    // 同一材质被多个网格共享时先克隆，避免不同网格的树根空间矩阵互相覆盖
    const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    let leafMat = mat;
    if ((useCount.get(mat) ?? 0) > 1) {
      leafMat = mat.clone();
      obj.material = Array.isArray(obj.material)
        ? obj.material.map((m) => (m === mat ? leafMat : m))
        : leafMat;
    }
    if (leafMat.userData.treeWind === true) continue;
    leafMat.userData.treeWind = true;

    const rootMatrix = new THREE.Matrix4().multiplyMatrices(baseInv, obj.matrixWorld);
    const invNodeRot = new THREE.Matrix3().setFromMatrix4(rootMatrix).invert();
    const patch = makePatch(spec.amplitude, rootMatrix, invNodeRot);
    leafMat.onBeforeCompile = patch;
    leafMat.customProgramCacheKey = () => 'tree-wind-v2';
    leafMat.needsUpdate = true;

    if (leafMat instanceof THREE.MeshStandardMaterial) {
      const depth = new THREE.MeshDepthMaterial({
        depthPacking: THREE.RGBADepthPacking,
        map: leafMat.map,
        alphaMap: leafMat.alphaMap,
        alphaTest: leafMat.alphaTest,
        side: leafMat.side,
      });
      depth.onBeforeCompile = patch;
      depth.customProgramCacheKey = () => 'tree-wind-depth-v2';
      obj.customDepthMaterial = depth;
    }
  }
}

/** 每帧推进风摆时间与风强（风强做平滑插值，避免滑块拖动或切换天气时突变） */
export function updateTreeWind(dt: number): void {
  const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
  uniforms.uTreeWindTime.value += step;
  const target = effectiveWindStrength();
  const next =
    uniforms.uTreeWindStrength.value + (target - uniforms.uTreeWindStrength.value) * Math.min(1, step * 4);
  // 接近目标时直接吸附，避免风强 0 时残留微小摆动
  uniforms.uTreeWindStrength.value = Math.abs(target - next) < 0.001 ? target : next;
}

/** 读取当前风摆 uniform（供测试与调试） */
export function treeWindUniforms(): Readonly<typeof uniforms> {
  return uniforms;
}
