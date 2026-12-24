/**
 * 拼接裁剪与静态合批（命令式 / 纯函数版）—— 对应 Stage.tsx 的 `ClipGroup` /
 * `SpliceGroup` / `StaticBatcher` / `StaticOnly` / `ClipWrap`（阶段 2 批 6 替换）
 * ---------------------------------------------------------------------------
 * 与前面各批不同，拼接裁剪不是"几何构件"，而是作用在**已构建对象树**上的后处理：
 *
 *   · `ClipWrap` 无裁剪时只做静态小网格合批（`StaticBatcher`）；
 *   · 全 `union` 区域走 three 自带 clippingPlanes（`ClipGroup`）：
 *     逐 mesh 克隆材质，挂世界系裁剪面 + `clipShadows` + `userData.spliceKey`；
 *   · `intersect` / 楔形区域走 fragment shader 裁剪（`SpliceGroup`）：
 *     `onBeforeCompile` 注入 uniform 平面数组（`customProgramCacheKey` 固定常量，
 *     所有建筑 / 所有参数共用一份 program，改参数只更新 uniform 不重编译）。
 *
 * 本模块把上述逻辑抽成不依赖 React 的纯函数：
 *   · 构建期（`buildTileLayer` 内部裁剪组）直接 `applyClipWrapToTree(root, cuts)`；
 *   · 运行时（`ImperativeClipWrap` 包住其余命令式构件）由 `syncSpliceRuntime()`
 *     在结构 / 资产 / 参数变化时对同一棵对象树重新同步（材质按 key 幂等跳过，
 *     静态合批恢复到上次隐藏的原件后再重建）。
 *
 * 算法逐行对齐 Stage.tsx 原实现，保证与 R3F 对照分支逐像素一致。
 */
import {
  InstancedMesh,
  Matrix4,
  Plane,
  Vector3,
  type BufferGeometry,
  type Material,
  type Mesh,
  type Object3D,
  type Texture,
} from 'three';
import type { ClipRegion } from '../../core/spec';
import { mirrorGeometryX } from '../tile-geo';

/* ---------------------------------------------------------------------------
 * three 自带裁剪面（union 模式，ClipGroup）
 * ------------------------------------------------------------------------- */

/** ClipGroup 的材质缓存键：`mode|n,d.toFixed(4)...`（与对照件同口径） */
export function clipKeyOf(cuts: readonly ClipRegion[]): string {
  const mode: ClipRegion['mode'] = cuts.some((c) => c.mode === 'intersect') ? 'intersect' : 'union';
  return (
    mode +
    '|' +
    cuts.map((c) => c.planes.map((p) => `${p.n.join(',')},${p.d.toFixed(4)}`).join(';')).join('|')
  );
}

/** 裁剪面数据 → three `Plane[]`（世界坐标；保留 `n·p + d ≤ 0` 一侧） */
export function clipPlanesOf(cuts: readonly ClipRegion[]): Plane[] {
  return cuts.flatMap((c) => c.planes).map((p) => {
    // three 的 Plane.applyMatrix4（projectPlanes 内会调用）按单位法线反算 constant，
    // 斜切面法线 [m,0,-1] 非单位，必须先归一化才不会把 d 乘 |n|²。
    const k = Math.hypot(p.n[0], p.n[1], p.n[2]) || 1;
    return new Plane(
      new Vector3(p.n[0] / k, p.n[1] / k, p.n[2] / k),
      p.d / k,
    );
  });
}

interface SpliceMaterial extends Material {
  userData: { spliceKey?: string };
}

/**
 * union 裁剪：逐 mesh 克隆材质并挂 clippingPlanes。
 *
 * 同一次扫描里同一原材质只 clone 一份；已带同 key 的材质跳过（幂等，可在每帧
 * 结构变化时重复调用）。不同 key 的嵌套组会像对照件一样再 clone 一层（覆盖外层
 * 平面）—— 各 scope 区域一般互斥，保留该行为与 R3F 分支一致。
 */
export function applyUnionClipping(
  root: Object3D,
  cuts: readonly ClipRegion[],
  key = clipKeyOf(cuts),
): void {
  const mode: ClipRegion['mode'] = cuts.some((c) => c.mode === 'intersect') ? 'intersect' : 'union';
  const planes = clipPlanesOf(cuts);
  const cache = new Map<Material, Material>();
  root.traverse((o) => {
    const mesh = o as Mesh;
    if ((mesh as unknown as { isMesh?: boolean }).isMesh !== true || !mesh.material) return;
    const apply = (m: Material): Material => {
      if ((m as SpliceMaterial).userData.spliceKey === key) return m;
      const hit = cache.get(m);
      if (hit) return hit;
      const c = m.clone() as SpliceMaterial;
      c.clippingPlanes = planes;
      c.clipIntersection = mode === 'intersect';
      c.clipShadows = true;
      c.userData.spliceKey = key;
      cache.set(m, c);
      return c;
    };
    if (Array.isArray(mesh.material)) {
      mesh.material = mesh.material.map(apply);
    } else {
      mesh.material = apply(mesh.material);
    }
  });
}

/* ---------------------------------------------------------------------------
 * 着色器裁剪（intersect / 楔形模式，SpliceGroup）
 * ------------------------------------------------------------------------- */

export const ACA_CLIP_MAX_PLANES = 160;
export const ACA_CLIP_MAX_REGIONS = 48;

export interface AcaSpliceSpec {
  /** 仅作材质 / 批次身份标识，不参与 GLSL 编译 */
  key: string;
  /** vec4(法线xyz, d) × MAX_PLANES */
  planes: Float32Array;
  /** ivec4(start, count, mode: 0=union 1=intersect, 0) × MAX_REGIONS */
  info: Int32Array;
  regions: number;
  usedPlanes: number;
}

export type AcaSpliceMaterial = Material & {
  __acaSplice?: AcaSpliceSpec;
  userData: { acaSpliceCode?: string };
};

const ACA_CLIP_FRAG_HEAD =
  `uniform vec4 uAcaClipPlanes[${ACA_CLIP_MAX_PLANES}];\n` +
  `uniform ivec4 uAcaClipInfo[${ACA_CLIP_MAX_REGIONS}];\n` +
  `uniform int uAcaClipN;\n` +
  'varying vec3 vAcaW;\n';

const ACA_CLIP_SNIPPET =
  `bool acaClipOut = false;\n` +
  `  for (int ar = 0; ar < ${ACA_CLIP_MAX_REGIONS}; ar++) {\n` +
  '    if (ar >= uAcaClipN) break;\n' +
  '    int aStart = uAcaClipInfo[ar].x;\n' +
  '    int aCount = uAcaClipInfo[ar].y;\n' +
  '    int aMode = uAcaClipInfo[ar].z;\n' +
  '    if (aMode == 1) {\n' +
  '      bool aAll = true;\n' +
  `      for (int ai = 0; ai < ${ACA_CLIP_MAX_PLANES}; ai++) {\n` +
  '        if (ai >= aCount) break;\n' +
  '        vec4 apl = uAcaClipPlanes[aStart + ai];\n' +
  '        if (dot(vAcaW, apl.xyz) + apl.w <= 0.0) { aAll = false; break; }\n' +
  '      }\n' +
  '      if (aAll) { acaClipOut = true; break; }\n' +
  '    } else {\n' +
  `      for (int ai = 0; ai < ${ACA_CLIP_MAX_PLANES}; ai++) {\n` +
  '        if (ai >= aCount) break;\n' +
  '        vec4 apl = uAcaClipPlanes[aStart + ai];\n' +
  '        if (dot(vAcaW, apl.xyz) + apl.w > 0.0) { acaClipOut = true; break; }\n' +
  '      }\n' +
  '      if (acaClipOut) break;\n' +
  '    }\n' +
  '  }\n' +
  '  if (acaClipOut) discard;\n';

/** SpliceGroup 的裁剪签名（同一组切面生成同一 key；无参数依赖 GLSL） */
export function spliceKeyOf(cuts: readonly ClipRegion[]): string {
  const f = (v: number) => (Math.abs(v) < 1e-6 ? '0' : v.toFixed(5));
  return cuts
    .map(
      (c) =>
        `${c.mode}:` +
        c.planes.map((p) => `${f(p.n[0])},${f(p.n[1])},${f(p.n[2])},${f(p.d)}`).join(';'),
    )
    .join('|');
}

export function buildSpliceSpec(cuts: readonly ClipRegion[], key: string): AcaSpliceSpec {
  const planes = new Float32Array(ACA_CLIP_MAX_PLANES * 4);
  const info = new Int32Array(ACA_CLIP_MAX_REGIONS * 4);
  let usedPlanes = 0;
  let regions = 0;
  for (const r of cuts) {
    if (!r.planes.length || regions >= ACA_CLIP_MAX_REGIONS) continue;
    const start = usedPlanes;
    for (const p of r.planes) {
      if (usedPlanes >= ACA_CLIP_MAX_PLANES) break;
      const o = usedPlanes * 4;
      planes[o] = p.n[0];
      planes[o + 1] = p.n[1];
      planes[o + 2] = p.n[2];
      planes[o + 3] = p.d;
      usedPlanes++;
    }
    if (usedPlanes === start) continue;
    const ro = regions * 4;
    info[ro] = start;
    info[ro + 1] = usedPlanes - start;
    info[ro + 2] = r.mode === 'union' ? 0 : 1;
    regions++;
  }
  return { key, planes, info, regions, usedPlanes };
}

export function combineSpliceSpec(a: AcaSpliceSpec, b: AcaSpliceSpec, key: string): AcaSpliceSpec {
  const planes = new Float32Array(ACA_CLIP_MAX_PLANES * 4);
  const info = new Int32Array(ACA_CLIP_MAX_REGIONS * 4);
  let usedPlanes = 0;
  let regions = 0;
  for (const src of [a, b]) {
    for (let r = 0; r < src.regions; r++) {
      if (regions >= ACA_CLIP_MAX_REGIONS) break;
      const so = r * 4;
      const cnt = Math.min(src.info[so + 1], ACA_CLIP_MAX_PLANES - usedPlanes);
      if (cnt <= 0) continue;
      const start = usedPlanes;
      const ps = src.info[so];
      for (let i = 0; i < cnt; i++) {
        for (let k = 0; k < 4; k++) planes[(usedPlanes + i) * 4 + k] = src.planes[(ps + i) * 4 + k];
      }
      usedPlanes += cnt;
      const ro = regions * 4;
      info[ro] = start;
      info[ro + 1] = cnt;
      info[ro + 2] = src.info[so + 2];
      regions++;
    }
  }
  return { key, planes, info, regions, usedPlanes };
}

export function attachSpliceMaterial(c: AcaSpliceMaterial, spec: AcaSpliceSpec): void {
  c.__acaSplice = spec;
  c.userData.acaSpliceCode = spec.key;
  c.onBeforeCompile = (shader) => {
    const sp = c.__acaSplice ?? spec;
    shader.uniforms.uAcaClipPlanes = { value: sp.planes };
    shader.uniforms.uAcaClipInfo = { value: sp.info };
    shader.uniforms.uAcaClipN = { value: sp.regions };
    shader.vertexShader =
      'varying vec3 vAcaW;\n' +
      shader.vertexShader.replace(
        '#include <project_vertex>',
        '#include <project_vertex>\n' +
          '  vec4 acaWorldPos = vec4(transformed, 1.0);\n' +
          '#ifdef USE_INSTANCING\n' +
          '  acaWorldPos = instanceMatrix * acaWorldPos;\n' +
          '#endif\n' +
          '  vAcaW = (modelMatrix * acaWorldPos).xyz;',
      );
    shader.fragmentShader =
      ACA_CLIP_FRAG_HEAD +
      shader.fragmentShader.replace(
        '#include <clipping_planes_fragment>',
        '#include <clipping_planes_fragment>\n  ' + ACA_CLIP_SNIPPET,
      );
  };
  // 常量 key：GLSL 与平面系数无关 → 所有建筑 / 所有参数共用同一份 program
  c.customProgramCacheKey = () => 'aca-splice-clip-uniform-v1';
  c.needsUpdate = true;
}

/**
 * 着色器裁剪：逐 mesh 克隆材质并注入 `onBeforeCompile`。
 * 已含同 code 的材质跳过；嵌套组把两组区域合并进同一 uniform 数组。
 */
export function applyShaderClipping(root: Object3D, cuts: readonly ClipRegion[]): void {
  const code = spliceKeyOf(cuts);
  const spec = buildSpliceSpec(cuts, code);
  if (!spec.regions) return;
  const cache = new Map<Material, Material>();
  root.traverse((o) => {
    const mesh = o as Mesh;
    if ((mesh as unknown as { isMesh?: boolean }).isMesh !== true || !mesh.material) return;
    const apply = (m: Material): Material => {
      const meta = m as AcaSpliceMaterial;
      const prev = meta.__acaSplice;
      const prevCode = meta.userData?.acaSpliceCode ?? '';
      // 同组重复扫描（或嵌套里同签名）不要再次 clone，否则材质 / 程序会滚雪球
      if (prevCode && prevCode.split('\n').includes(code)) return m;
      const merged = prevCode ? `${prevCode}\n${code}` : code;
      const hit = cache.get(m);
      if (hit) return hit;
      const c = m.clone() as AcaSpliceMaterial;
      attachSpliceMaterial(c, prev ? combineSpliceSpec(prev, spec, merged) : spec);
      cache.set(m, c);
      return c;
    };
    if (Array.isArray(mesh.material)) {
      mesh.material = mesh.material.map(apply);
    } else {
      mesh.material = apply(mesh.material);
    }
  });
}

/* ---------------------------------------------------------------------------
 * 静态小网格自动合批（StaticBatcher）
 * ------------------------------------------------------------------------- */

export interface StaticBatchState {
  applied: string | null;
  rev: unknown;
  hidden: Mesh[];
  batches: InstancedMesh[];
}

export function createStaticBatchState(): StaticBatchState {
  return { applied: null, rev: Symbol('init'), hidden: [], batches: [] };
}

/**
 * 一次静态合批同步：与 Stage.tsx 原 `StaticBatcher.useFrame` 逐行等价。
 * 只在「结构 / 资产签名变化或 rev 变化」时执行；旧批次先移除、旧隐藏原件先恢复，
 * 再把同几何 + 同材质签名且数量 ≥ 2 的普通 mesh 合成 InstancedMesh 并隐藏原件。
 * 返回本次是否真的重扫。
 */
export function syncStaticBatch(
  root: Object3D,
  state: StaticBatchState,
  code: string,
  rev: unknown,
  memorySig: string,
): boolean {
  let total = 0;
  root.traverse((o: Object3D) => {
    if ((o as unknown as { isMesh?: boolean }).isMesh) total++;
  });
  const s = `${code}|${total}|${memorySig}`;
  if (s === state.applied && state.rev === rev) return false;
  state.applied = s;
  state.rev = rev;

  // 先恢复上一次隐藏的原件，避免参数重建后留下旧批次
  for (const m of state.hidden) m.visible = true;
  state.hidden = [];
  for (const b of state.batches) {
    root.remove(b);
    if (b.userData?.acaMirrored) b.geometry.dispose();
  }
  state.batches = [];
  root.updateMatrixWorld(true);

  const inv = root.matrixWorld.clone().invert();
  const flip = new Matrix4().makeScale(-1, 1, 1);
  type Bucket = {
    geometry: BufferGeometry;
    material: Material;
    matrices: Matrix4[];
    meshes: Mesh[];
    mirrored: boolean;
    cast: boolean;
    receive: boolean;
  };
  const buckets = new Map<string, Bucket>();
  // 长轴彩画会为每个实例 clone 一张 Texture（uuid 不同但 image 相同）。
  // 合批签名必须按「源图 + UV 变换」而不是 uuid，否则同款构件永远合不到一起。
  const texSig = (t?: Texture): string => {
    if (!t) return '';
    const img = t.image as { uuid?: string } | undefined;
    const r = (v: number) => v.toFixed(4);
    return [
      img?.uuid ?? '',
      r(t.repeat.x),
      r(t.repeat.y),
      r(t.offset.x),
      r(t.offset.y),
      r(t.rotation),
      t.wrapS,
      t.wrapT,
    ].join(',');
  };
  const sigOf = (m: Material): string => {
    const x = m as Material & {
      color?: { getHexString?: () => string };
      map?: Texture;
      normalMap?: Texture;
      roughnessMap?: Texture;
      aoMap?: Texture;
      emissiveMap?: Texture;
      userData?: { acaSpliceCode?: string; spliceKey?: string };
    };
    return [
      m.type,
      m.name,
      x.color?.getHexString?.() ?? '',
      texSig(x.map),
      texSig(x.normalMap),
      texSig(x.roughnessMap),
      texSig(x.aoMap),
      texSig(x.emissiveMap),
      x.userData?.acaSpliceCode ?? '',
      x.userData?.spliceKey ?? '',
      m.side,
      m.transparent ? 1 : 0,
      m.opacity,
      m.depthWrite ? 1 : 0,
    ].join('|');
  };

  root.traverse((o: Object3D) => {
    const mesh = o as Mesh;
    if (
      (mesh as unknown as { isMesh?: boolean }).isMesh !== true ||
      (mesh as unknown as InstancedMesh).isInstancedMesh
    )
      return;
    if (!mesh.visible || !mesh.geometry || !mesh.material) return;
    // 可点选的构件（柱身）不隐藏原件，保留 raycaster 交互
    let pickable = false;
    for (let p: Object3D | null = mesh; p && p !== root; p = p.parent) {
      if ((p.userData as { acaPick?: boolean } | undefined)?.acaPick) {
        pickable = true;
        break;
      }
    }
    if (pickable) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    if (mats.length !== 1) return;
    const mat = mats[0];
    // 自定义 ShaderMaterial / LineMaterial 的 uniform 不随实例走，保持原样
    if (mat.type === 'ShaderMaterial' || mat.type === 'LineMaterial') return;
    // 手性必须按「相对合批根组」的矩阵判：根组自己可能带负行列式
    // （坐标转换 / 组合旋转），拿世界矩阵判会把正常件误烘镜像。
    const local = new Matrix4().multiplyMatrices(inv, mesh.matrixWorld);
    const mirrored = local.determinant() < 0;
    const key = `${mesh.geometry.uuid}|${sigOf(mat)}|${mirrored ? 1 : 0}|${mesh.castShadow ? 1 : 0}|${mesh.receiveShadow ? 1 : 0}`;
    if (mirrored) local.multiply(flip);
    let b = buckets.get(key);
    if (!b) {
      b = {
        geometry: mirrored ? mirrorGeometryX(mesh.geometry) : mesh.geometry,
        material: mat,
        matrices: [],
        meshes: [],
        mirrored,
        cast: !!mesh.castShadow,
        receive: !!mesh.receiveShadow,
      };
      buckets.set(key, b);
    }
    b.matrices.push(local);
    b.meshes.push(mesh);
  });

  for (const [key, b] of buckets) {
    if (b.matrices.length < 2) {
      if (b.mirrored) b.geometry.dispose();
      continue;
    }
    const inst = new InstancedMesh(b.geometry, b.material, b.matrices.length);
    inst.name = `static.batch.${key.length}`;
    inst.userData.acaMirrored = b.mirrored;
    for (let i = 0; i < b.matrices.length; i++) inst.setMatrixAt(i, b.matrices[i]);
    inst.instanceMatrix.needsUpdate = true;
    inst.castShadow = b.cast;
    inst.receiveShadow = b.receive;
    // 包围球覆盖本栋静态件（由矩阵算）：恢复剔除让屏幕外的整栋不提交
    inst.frustumCulled = true;
    inst.computeBoundingSphere();
    root.add(inst);
    state.batches.push(inst);
    for (const m of b.meshes) {
      m.visible = false;
      state.hidden.push(m);
    }
  }
  return true;
}

/* ---------------------------------------------------------------------------
 * ClipWrap 等价入口
 * ------------------------------------------------------------------------- */

/**
 * 构建期一次性包一层裁剪（无裁剪 → 只做静态合批）。
 * 覆盖 ClipWrap 的三种分支：空裁剪 / 全 union / 含 intersect。
 */
export function applyClipWrapToTree(root: Object3D, cuts: readonly ClipRegion[]): void {
  if (cuts.length > 0) {
    if (cuts.every((c) => c.mode === 'union')) applyUnionClipping(root, cuts);
    else applyShaderClipping(root, cuts);
  }
  const state = createStaticBatchState();
  syncStaticBatch(
    root,
    state,
    cuts.length
      ? cuts.every((c) => c.mode === 'union')
        ? clipKeyOf(cuts)
        : spliceKeyOf(cuts)
      : '',
    undefined,
    '',
  );
}

export interface SpliceRuntimeState {
  /** ClipGroup / SpliceGroup 的扫描签名（独立于静态合批） */
  clipSig: string | null;
  clipRev: unknown;
  staticState: StaticBatchState;
}

export function createSpliceRuntimeState(): SpliceRuntimeState {
  return { clipSig: null, clipRev: Symbol('init'), staticState: createStaticBatchState() };
}

/**
 * 运行时同步（ImperativeClipWrap 每帧调用）：先按扫描签名补挂裁剪，再同步静态合批。
 * 与 Stage.tsx 原 `ClipGroup / SpliceGroup` + `StaticBatcher` 的触发条件同口径：
 *   · 裁剪：`key|geometries|textures|children.length` 或 rev 变化；
 *   · 合批：`code|mesh总数|geometries|textures` 或 rev 变化。
 */
export function syncSpliceRuntime(
  root: Object3D,
  state: SpliceRuntimeState,
  cuts: readonly ClipRegion[],
  rev: unknown,
  geoms: number,
  textures: number,
): void {
  const hasCuts = cuts.length > 0;
  const allUnion = hasCuts && cuts.every((c) => c.mode === 'union');
  const key = hasCuts ? (allUnion ? clipKeyOf(cuts) : spliceKeyOf(cuts)) : '';
  if (hasCuts) {
    const clipSig = `${key}|${geoms}|${textures}|${root.children.length}`;
    if (clipSig !== state.clipSig || state.clipRev !== rev) {
      state.clipSig = clipSig;
      state.clipRev = rev;
      if (allUnion) applyUnionClipping(root, cuts, key);
      else applyShaderClipping(root, cuts);
    }
  }
  syncStaticBatch(root, state.staticState, key, rev, `${geoms}|${textures}`);
}
