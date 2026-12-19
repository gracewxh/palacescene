import {
  BoxGeometry,
  DirectionalLight,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  MeshStandardMaterial,
  Scene,
  ShaderMaterial,
  Vector3,
  type Material,
  type WebGLRenderer,
} from 'three';
import { describe, expect, it } from 'vitest';
import {
  applyClayMode,
  bumpShadowUpdate,
  CLAY_COLOR,
  createClayModeState,
  createShadowFitState,
  createStaticShadowState,
  disposeClayMode,
  findShadowLight,
  installStaticShadow,
  isClayReplaceable,
  restoreStaticShadow,
  sceneSignature,
  SHADOW_MAP_SIZE,
  syncClayMode,
  syncShadowFit,
  syncStaticShadow,
} from './effects';

function fakeRenderer(): WebGLRenderer {
  return {
    shadowMap: { autoUpdate: true, needsUpdate: false, enabled: true },
    info: { memory: { geometries: 0, textures: 0 } },
  } as unknown as WebGLRenderer;
}

function litScene(): { scene: Scene; light: DirectionalLight } {
  const scene = new Scene();
  const light = new DirectionalLight(0xffffff, 1);
  light.position.set(9, 14, 7);
  light.castShadow = true;
  scene.add(light, light.target);
  return { scene, light };
}

describe('builders/effects（场景效果纯函数）', () => {
  it('isClayReplaceable 只认建筑面材质，不碰 ShaderMaterial', () => {
    expect(isClayReplaceable(new MeshStandardMaterial())).toBe(true);
    expect(isClayReplaceable(new MeshBasicMaterial())).toBe(true);
    expect(isClayReplaceable(new MeshLambertMaterial())).toBe(true);
    expect(isClayReplaceable(new ShaderMaterial())).toBe(false);
  });

  it('sceneSignature 把几何 / 纹理 / 子节点数编成去抖签名', () => {
    const gl = fakeRenderer();
    const scene = new Scene();
    expect(sceneSignature(gl, scene)).toBe('0|0|0');
    gl.info.memory.geometries = 3;
    scene.add(new Mesh());
    expect(sceneSignature(gl, scene)).toBe('3|0|1');
  });

  it('StaticShadow：关 autoUpdate、rev / 结构变化才标脏，卸载恢复', () => {
    const gl = fakeRenderer();
    const scene = new Scene();
    const state = createStaticShadowState();
    installStaticShadow(gl, state, 'rev1');
    expect(gl.shadowMap.autoUpdate).toBe(false);
    expect(gl.shadowMap.needsUpdate).toBe(true);

    // 首帧结构签名从空串落地会补一次（与 R3F 原实现一致）；之后再静止才零开销
    syncStaticShadow(gl, scene, state, 'rev1');
    expect(gl.shadowMap.needsUpdate).toBe(true);
    gl.shadowMap.needsUpdate = false;
    syncStaticShadow(gl, scene, state, 'rev1');
    expect(gl.shadowMap.needsUpdate).toBe(false); // 同 rev / 同结构零开销

    syncStaticShadow(gl, scene, state, 'rev2');
    expect(gl.shadowMap.needsUpdate).toBe(true); // 参数变更
    gl.shadowMap.needsUpdate = false;
    gl.info.memory.geometries = 1;
    syncStaticShadow(gl, scene, state, 'rev2');
    expect(gl.shadowMap.needsUpdate).toBe(true); // 异步资产落地

    restoreStaticShadow(gl, state);
    expect(gl.shadowMap.autoUpdate).toBe(true);
  });

  it('bumpShadowUpdate 幂等标脏（无 window 环境不写诊断计数）', () => {
    const gl = fakeRenderer();
    bumpShadowUpdate(gl);
    expect(gl.shadowMap.needsUpdate).toBe(true);
  });

  it('ShadowFit：按包围盒设正交视锥，参数未变不反复重建贴图', () => {
    const gl = fakeRenderer();
    const { scene, light } = litScene();
    const mesh = new Mesh(new BoxGeometry(2, 2, 2), new MeshBasicMaterial());
    scene.add(mesh);
    const state = createShadowFitState();

    syncShadowFit(gl, scene, state, 'rev1');
    const cam = light.shadow.camera;
    expect(cam.right - cam.left).toBeGreaterThan(2);
    expect(cam.top - cam.bottom).toBeGreaterThan(2);
    expect(light.shadow.mapSize.x).toBe(SHADOW_MAP_SIZE);
    expect(gl.shadowMap.needsUpdate).toBe(true);

    // 同 rev + 同结构：跳过（连 traverse 都不做）
    gl.shadowMap.needsUpdate = false;
    syncShadowFit(gl, scene, state, 'rev1');
    expect(gl.shadowMap.needsUpdate).toBe(false);
    // rev 变了但包围盒没变：key 相同，仍不重建
    syncShadowFit(gl, scene, state, 'rev2');
    expect(gl.shadowMap.needsUpdate).toBe(false);

    // 构件挪远 + 参数 rev 变化 → 重算包围盒，视锥变大后重建
    // （只挪对象、rev / 结构签名不变时与原实现一样不重扫）
    const widthBefore = cam.right - cam.left;
    mesh.position.set(30, 0, 0);
    syncShadowFit(gl, scene, state, 'rev3');
    expect(gl.shadowMap.needsUpdate).toBe(true);
    expect(cam.right - cam.left).toBeGreaterThan(widthBefore);
  });

  it('ShadowFit：忽略 Grid / 线材质，没投影灯时静默返回', () => {
    const gl = fakeRenderer();
    const { scene, light } = litScene();
    const shaderMesh = new Mesh(new BoxGeometry(80, 80, 80), new ShaderMaterial());
    scene.add(shaderMesh);
    syncShadowFit(gl, scene, createShadowFitState(), 1);
    expect(light.shadow.camera.right - light.shadow.camera.left).toBe(10); // three 默认视锥

    light.castShadow = false;
    expect(findShadowLight(scene)).toBeNull();
  });

  it('ClayMode：素模只替换建筑面材质，保留裁剪变体并可完整还原', () => {
    const gl = fakeRenderer();
    const scene = new Scene();
    const original = new MeshStandardMaterial({ color: 0x123456 });
    const a = new Mesh(new BoxGeometry(1, 1, 1), original);
    const clipped = new MeshStandardMaterial();
    clipped.userData.spliceKey = 'union:1,0,0,-1';
    clipped.clippingPlanes = [];
    const b = new Mesh(new BoxGeometry(1, 1, 1), clipped);
    const grid = new Mesh(new BoxGeometry(80, 80, 80), new ShaderMaterial());
    scene.add(a, b, grid);

    const state = createClayModeState();
    applyClayMode(state, gl, scene, true, 1);
    expect(gl.shadowMap.enabled).toBe(false);
    expect(a.material).toBeInstanceOf(MeshLambertMaterial);
    expect((a.material as unknown as MeshLambertMaterial).color.getHex()).toBe(CLAY_COLOR);
    expect(grid.material).toBeInstanceOf(ShaderMaterial);
    const variant = b.material as unknown as MeshLambertMaterial;
    expect(variant).not.toBe(state.clay);
    expect(variant.userData.acaClay).toBe(true);
    expect(variant.userData.spliceKey).toBe('union:1,0,0,-1');

    // rev 变化但没新网格：不重复 clone
    applyClayMode(state, gl, scene, true, 2);
    expect(b.material).toBe(variant);
    expect(state.variants.size).toBe(1);

    // 异步新网格落地 → 补扫
    const late = new Mesh(new BoxGeometry(1, 1, 1), original.clone());
    scene.add(late);
    gl.info.memory.geometries = 4;
    syncClayMode(state, gl, scene, true);
    expect(late.material).toBeInstanceOf(MeshLambertMaterial);

    // 关素模 → 还原全部原始材质引用
    applyClayMode(state, gl, scene, false, 3);
    expect(gl.shadowMap.enabled).toBe(true);
    expect(a.material).toBe(original);
    expect(b.material).toBe(clipped);
    expect(late.material).not.toBeInstanceOf(MeshLambertMaterial);
    expect(state.saved.size).toBe(0);
    expect(state.variants.size).toBe(0);
  });

  it('ClayMode：acaSpliceCode 变体继承着色器钩子', () => {
    const gl = fakeRenderer();
    const scene = new Scene();
    const src = new MeshStandardMaterial();
    src.userData.acaSpliceCode = 'union:1.00000,0.00000,0.00000,-1.00000';
    const onBeforeCompile = () => undefined;
    src.onBeforeCompile = onBeforeCompile;
    src.customProgramCacheKey = () => 'probe-key';
    const mesh = new Mesh(new BoxGeometry(1, 1, 1), src);
    scene.add(mesh);

    const state = createClayModeState();
    applyClayMode(state, gl, scene, true, 1);
    const variant = mesh.material as Material;
    expect(variant.onBeforeCompile).toBe(onBeforeCompile);
    expect(variant.customProgramCacheKey()).toBe('probe-key');

    disposeClayMode(state, scene);
    expect(mesh.material).toBe(src);
  });

  it('ShadowFit 忽略被移出视锥之外的投影灯：findShadowLight 只看 castShadow', () => {
    const { scene } = litScene();
    const extra = new DirectionalLight();
    extra.position.copy(new Vector3(-8, 6, -9));
    scene.add(extra);
    const found = findShadowLight(scene);
    expect(found?.castShadow).toBe(true);
  });
});
