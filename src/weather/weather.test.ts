import { describe, expect, it } from 'vitest';
import {
  BoxGeometry,
  DepthTexture,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  Scene,
  Vector2,
  Vector3,
} from 'three';
import {
  DEFAULT_WEATHER_STATE,
  WEATHER_PARAM_GROUPS,
  type WeatherParamKey,
  type WeatherState,
} from './params';
import {
  DEFAULT_ENV_PARAMS,
  ENV_PARAM_BY_ID,
  ENV_PARAM_COUNT,
  ENV_PARAMS,
  readEnvParam,
  writeEnvParam,
  type EnvParamAccessors,
} from '../ocean/environmentParams';
import { DEFAULT_OCEAN_PARAMS } from '../ocean/oceanParams';
import { applyWet, injectWetShader, WET_CACHE_KEY } from './wet';
import { injectSnowShellShader, SNOW_SHELL_CACHE_KEY } from './snowAccum';
import { createSnowAccumUniforms } from './snowAccum';
import { createSnow } from './snow';
import { createRain } from './rain';
import { WeatherController } from './WeatherController';
import { useEditorStore } from '../store/useEditorStore';

function makeShader() {
  return {
    uniforms: {} as Record<string, unknown>,
    vertexShader: [
      '#include <common>',
      '#include <beginnormal_vertex>',
      '#include <begin_vertex>',
      '#include <project_vertex>',
    ].join('\n'),
    fragmentShader: [
      '#include <common>',
      '#include <clipping_planes_fragment>',
      '#include <map_fragment>',
      '#include <roughnessmap_fragment>',
      '#include <normal_fragment_maps>',
    ].join('\n'),
  };
}

describe('天气参数完整性', () => {
  it('面板参数覆盖 WeatherState 全部数值 / 颜色字段，且全部有范围定义', () => {
    const covered = new Set<string>();
    for (const group of WEATHER_PARAM_GROUPS) {
      for (const spec of group.params) {
        covered.add(spec.key);
        if (spec.kind !== 'color') {
          expect(spec.min).toBeTypeOf('number');
          expect(spec.max).toBeTypeOf('number');
          expect(spec.step).toBeTypeOf('number');
          expect(DEFAULT_WEATHER_STATE[spec.key]).toBeTypeOf('number');
        }
      }
    }
    const expected = Object.keys(DEFAULT_WEATHER_STATE).filter(
      (k) => k !== 'snowEnabled' && k !== 'rainEnabled',
    );
    expect([...covered].sort()).toEqual(expected.sort());
  });

  it('默认参数与源程序 main.ts / 各模块 uniform 默认值一致', () => {
    const d = DEFAULT_WEATHER_STATE;
    expect(d.snowDensity).toBe(0.5);
    expect(d.snowSpeed).toBe(3.2);
    expect(d.snowSize).toBe(0.07);
    expect(d.rainDensity).toBe(0.4);
    expect(d.rainSpeed).toBe(22);
    expect(d.rainLength).toBe(1.4);
    expect(d.wetness).toBe(0.85);
    expect(d.wetPuddleSeedX).toBe(13.7);
    expect(d.bloom).toBe(0.22);
    expect(d.vignette).toBe(0.22);
    expect(d.grain).toBe(0.035);
    expect(d.chroma).toBe(0.0018);
    expect(d.saturation).toBe(1.06);
    expect(d.contrast).toBe(1.03);
  });
});

describe('统一环境参数注册表（雨雪继承海岸，不单独设定）', () => {
  function makeWeatherHost(): EnvParamAccessors {
    let state = { ...DEFAULT_WEATHER_STATE };
    return {
      getWeatherState: () => state,
      setWeatherParam: (key: WeatherParamKey, value: WeatherState[WeatherParamKey]) => {
        state = { ...state, [key]: value } as WeatherState;
      },
    } as unknown as EnvParamAccessors;
  }

  it('海洋 52 项 + 雨雪 51 项统一登记，含预设共 104 项；后处理与三时段不单设', () => {
    expect(Object.keys(DEFAULT_OCEAN_PARAMS).length).toBe(52);
    expect(ENV_PARAMS.length).toBe(103);
    expect(ENV_PARAM_COUNT).toBe(104);
    expect(ENV_PARAM_BY_ID.size).toBe(103);
    expect(ENV_PARAM_BY_ID.get('snowEnabled')?.defaultValue).toBe(false);
    expect(ENV_PARAM_BY_ID.get('rainEnabled')?.defaultValue).toBe(false);
    // 电影后处理 8 项与三时段预设不再进入天气参数表，统一继承海岸 Post.js
    expect(ENV_PARAM_BY_ID.has('bloom')).toBe(false);
    expect(ENV_PARAM_BY_ID.has('vignette')).toBe(false);
    expect(ENV_PARAM_BY_ID.has('chroma')).toBe(false);
    expect(DEFAULT_ENV_PARAMS.snowDensity).toBe(0.5);
  });

  it('雪与雨主开关互斥，数值按注册范围夹紧', () => {
    const host = makeWeatherHost();
    writeEnvParam(ENV_PARAM_BY_ID.get('snowEnabled')!, true, host);
    expect(host.getWeatherState().snowEnabled).toBe(true);
    expect(host.getWeatherState().rainEnabled).toBe(false);
    writeEnvParam(ENV_PARAM_BY_ID.get('rainEnabled')!, true, host);
    expect(host.getWeatherState().snowEnabled).toBe(false);
    expect(host.getWeatherState().rainEnabled).toBe(true);
    writeEnvParam(ENV_PARAM_BY_ID.get('snowDensity')!, 99, host);
    expect(readEnvParam(ENV_PARAM_BY_ID.get('snowDensity')!, host)).toBe(1);
    writeEnvParam(ENV_PARAM_BY_ID.get('snowCoverage')!, 0.42, host);
    expect(readEnvParam(ENV_PARAM_BY_ID.get('snowCoverage')!, host)).toBe(0.42);
  });
});

describe('链式着色器注入（与古建裁剪共存）', () => {
  it('applyWet 保留原有 onBeforeCompile 与 cacheKey，并追加湿滑 GLSL', () => {
    const mat = new MeshStandardMaterial();
    let originalCalls = 0;
    mat.onBeforeCompile = (shader) => {
      originalCalls++;
      shader.vertexShader = 'varying vec3 vAcaW;\n' + shader.vertexShader;
      shader.fragmentShader = '// aca-clip\n' + shader.fragmentShader;
    };
    mat.customProgramCacheKey = () => 'aca-splice-clip-uniform-v1';

    applyWet(mat, {
      uTime: { value: 0 },
      uWind: { value: new Vector3() },
      uWet: { value: 0 },
      uWetness: { value: 0.85 },
      uTopPuddle: { value: 0.7 },
      uFlatThreshold: { value: 0.65 },
      uDropletAmount: { value: 0.6 },
      uDropletScale: { value: 14 },
      uWaterDarkness: { value: 0.45 },
      uPuddleRoughness: { value: 0.05 },
      uRainRipple: { value: 0.05 },
      uRippleScale: { value: 12 },
      uRippleSpeed: { value: 1.3 },
      uRippleDensity: { value: 0.2 },
      uPuddleScale: { value: 0.35 },
      uPuddleHeightVar: { value: 0.6 },
      uPuddleSeed: { value: new Vector2() },
      uPuddleCoverage: { value: 0.6 },
      uPuddleEdge: { value: 0.1 },
    });

    const shader = makeShader();
    mat.onBeforeCompile(shader as never, null as never);
    expect(originalCalls).toBe(1);
    expect(shader.vertexShader).toContain('varying vec3 vAcaW;');
    expect(shader.fragmentShader).toContain('// aca-clip');
    expect(shader.fragmentShader).toContain('wetPuddleMaskAt');
    expect(mat.customProgramCacheKey()).toBe(`aca-splice-clip-uniform-v1|${WET_CACHE_KEY}`);
    mat.dispose();
  });

  it('雪壳注入与裁剪注入可串联，不丢失任一 GLSL', () => {
    const shader = makeShader();
    shader.vertexShader = 'varying vec3 vAcaW;\n' + shader.vertexShader;
    shader.fragmentShader = '// aca-clip\n' + shader.fragmentShader;
    const u = createSnowAccumUniforms({ value: 0 });
    injectSnowShellShader(shader, u);
    expect(shader.vertexShader).toContain('varying vec3 vAcaW;');
    expect(shader.vertexShader).toContain('vSnowWorldP');
    expect(shader.fragmentShader).toContain('// aca-clip');
    expect(shader.fragmentShader).toContain('snowAccumAt');
    expect(shader.uniforms).toHaveProperty('uSnowCoverage');
    expect(SNOW_SHELL_CACHE_KEY).toBe('weather-snow-shell-v1');
  });

  it('injectWetShader 注入全部湿滑 uniform 与涟漪 / 水珠函数', () => {
    const shader = makeShader();
    const u = {
      uTime: { value: 0 },
      uWind: { value: new Vector3() },
      uWet: { value: 1 },
      uWetness: { value: 0.85 },
      uTopPuddle: { value: 0.7 },
      uFlatThreshold: { value: 0.65 },
      uDropletAmount: { value: 0.6 },
      uDropletScale: { value: 14 },
      uWaterDarkness: { value: 0.45 },
      uPuddleRoughness: { value: 0.05 },
      uRainRipple: { value: 0.05 },
      uRippleScale: { value: 12 },
      uRippleSpeed: { value: 1.3 },
      uRippleDensity: { value: 0.2 },
      uPuddleScale: { value: 0.35 },
      uPuddleHeightVar: { value: 0.6 },
      uPuddleSeed: { value: new Vector2() },
      uPuddleCoverage: { value: 0.6 },
      uPuddleEdge: { value: 0.1 },
    };
    injectWetShader(shader, u);
    expect(shader.fragmentShader).toContain('wetRippleField');
    expect(shader.fragmentShader).toContain('wetDropletMask');
    expect(shader.uniforms.uWet).toBe(u.uWet);
  });
});

describe('粒子模块与视图互斥', () => {
  it('雪 / 雨粒子按密度缩放 instanceCount 并共享时间 uniform', () => {
    const camera = new PerspectiveCamera();
    const time = { value: 0 };
    const wind = { value: new Vector3() };
    const snow = createSnow({ camera, shared: { uTime: time, uWind: wind }, maxCount: 1000 });
    const rain = createRain({
      camera,
      shared: { uTime: time, uWind: wind, uLightning: { value: 0 } },
      maxCount: 1000,
    });
    expect(snow.mesh.geometry.instanceCount).toBe(500);
    expect(rain.mesh.geometry.instanceCount).toBe(400);
    snow.setDensity(1);
    rain.setDensity(0.2);
    expect(snow.mesh.geometry.instanceCount).toBe(1000);
    expect(rain.mesh.geometry.instanceCount).toBe(200);
    expect(snow.uniforms.uTime).toBe(time);
    expect(rain.uniforms.uTime).toBe(time);
    snow.update();
    rain.update();
    expect(snow.uniforms.uCameraPos.value).toEqual(camera.position);
    snow.dispose();
    rain.dispose();
  });

  it('雨雪粒子支持绑定主场景深度做云后遮挡，且仍不写深度', () => {
    const camera = new PerspectiveCamera();
    const time = { value: 0 };
    const wind = { value: new Vector3() };
    const snow = createSnow({ camera, shared: { uTime: time, uWind: wind }, maxCount: 100 });
    const rain = createRain({
      camera,
      shared: { uTime: time, uWind: wind, uLightning: { value: 0 } },
      maxCount: 100,
    });
    const depth = new DepthTexture(640, 360);

    for (const p of [snow, rain]) {
      expect(p.material.depthWrite).toBe(false);
      expect(p.uniforms.uDepthTest.value).toBe(0);
      expect(p.material.fragmentShader).toContain('texture2D(tSceneDepth');
      expect(p.material.fragmentShader).toContain('gl_FragCoord.z > sceneDepth');

      p.setDepthTexture(depth, 640, 360);
      expect(p.uniforms.tSceneDepth.value).toBe(depth);
      expect(p.uniforms.uViewportSize.value).toEqual(new Vector2(640, 360));
      expect(p.uniforms.uDepthTest.value).toBe(1);

      p.setDepthTexture(null, 1, 1);
      expect(p.uniforms.tSceneDepth.value).toBeNull();
      expect(p.uniforms.uDepthTest.value).toBe(0);
    }

    depth.dispose();
    snow.dispose();
    rain.dispose();
  });

  it('编辑器 store：环境开关与 2D / 分屏互斥，海洋与雨雪可共存且雨雪互斥', () => {
    const ed = useEditorStore.getState();
    ed.setEnvironmentEnabled(true);
    expect(useEditorStore.getState().environmentEnabled).toBe(true);
    expect(useEditorStore.getState().viewMode).toBe('3d');
    // 开环境默认三项均关，仅启用环境层
    expect(useEditorStore.getState().coastParams.oceanEnabled).toBeUndefined();

    ed.setCoastParam('oceanEnabled', true);
    ed.setCoastParam('snowEnabled', true);
    ed.setCoastParam('rainEnabled', true);
    let s = useEditorStore.getState();
    expect(s.coastParams.oceanEnabled).toBe(true);
    expect(s.coastParams.rainEnabled).toBe(true);
    expect(s.coastParams.snowEnabled).toBe(false);
    ed.setCoastParam('snowEnabled', true);
    s = useEditorStore.getState();
    expect(s.coastParams.snowEnabled).toBe(true);
    expect(s.coastParams.rainEnabled).toBe(false);
    expect(s.coastParams.oceanEnabled).toBe(true);

    useEditorStore.getState().setViewMode('2d');
    expect(useEditorStore.getState().environmentEnabled).toBe(false);
    useEditorStore.getState().setEnvironmentEnabled(true);
    expect(useEditorStore.getState().viewMode).toBe('3d');
    useEditorStore.getState().setEnvironmentEnabled(false);
  });
});

describe('天气卸载与退出环境', () => {
  it('detach 清空天气状态，后续 update 不会把雪壳或湿滑材质重新贴回场景', () => {
    const scene = new Scene();
    const camera = new PerspectiveCamera();
    const geometry = new BoxGeometry(1, 1, 1);
    const mat = new MeshStandardMaterial();
    const originalKey = mat.customProgramCacheKey();
    scene.add(new Mesh(geometry, mat));

    const controller = new WeatherController(scene, camera);
    const weatherObjects = (): number =>
      scene.children.filter(
        (obj) => obj.name.startsWith('weather.') || obj.userData['weatherShell'] === true,
      ).length;
    const snowShells = (): MeshStandardMaterial[] =>
      scene.children
        .filter((obj) => obj.name === 'weather.snowShell')
        .map((obj) => (obj as Mesh).material as MeshStandardMaterial);

    // 开雪：粒子 + 雪壳挂入场景，雪壳材质带积雪着色器
    controller.attach();
    controller.applyState({ ...DEFAULT_WEATHER_STATE, snowEnabled: true, snowCoverage: 0.8 });
    controller.update(0.016);
    expect(weatherObjects()).toBeGreaterThan(2);
    expect(snowShells().length).toBeGreaterThan(0);
    expect(snowShells()[0].customProgramCacheKey()).toContain(SNOW_SHELL_CACHE_KEY);

    // 退出环境：detach 后即使渲染循环残留 update，也不会复活雪壳与湿滑材质
    controller.detach();
    expect(weatherObjects()).toBe(0);
    for (let i = 0; i < 5; i += 1) controller.update(0.016);
    expect(weatherObjects()).toBe(0);
    expect(mat.customProgramCacheKey()).toBe(originalKey);
    expect(controller.getWeatherState()).toEqual(DEFAULT_WEATHER_STATE);

    // 重新开启雨：湿滑注入；再次 detach 后同样彻底恢复
    controller.attach();
    controller.applyState({ ...DEFAULT_WEATHER_STATE, rainEnabled: true, wetness: 0.9 });
    controller.update(0.016);
    expect(mat.customProgramCacheKey()).toContain(WET_CACHE_KEY);
    controller.detach();
    controller.update(0.016);
    expect(mat.customProgramCacheKey()).toBe(originalKey);
    expect(weatherObjects()).toBe(0);

    controller.dispose();
    geometry.dispose();
    mat.dispose();
  });
});
