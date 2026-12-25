/**
 * Falling volumetric rain — 原样移植自 BasicProceduralBuilding-main/src/rain.ts。
 *
 * Every drop is a camera-facing streak quad stretched along its velocity
 * (gravity + wind). Positions are wrapped (mod) inside a volume that follows the
 * camera, so the field is effectively infinite for any drop count — all animated
 * from a single `uTime` uniform. `shared` (uTime, uWind, uLightning) is shared by
 * reference with the wet-surface shader so rain, ripples and any flash stay in
 * lockstep (there is no lightning rig here yet, so uLightning stays 0).
 */
import {
  InstancedBufferGeometry,
  BufferAttribute,
  InstancedBufferAttribute,
  ShaderMaterial,
  Mesh,
  Color,
  Vector3,
  NormalBlending,
  MathUtils,
  Vector2,
  type Camera,
  type Texture,
} from 'three';

export interface RainShared {
  uTime: { value: number };
  uWind: { value: Vector3 };
  uLightning: { value: number };
}

export function createRain(opts: {
  camera: Camera;
  shared: RainShared;
  maxCount?: number;
}) {
  const { camera, shared, maxCount = 30000 } = opts;
  const geometry = new InstancedBufferGeometry();

  const positions = new Float32Array([
    -0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0,
  ]);
  const uvs = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new BufferAttribute(uvs, 2));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);

  const aSeed = new Float32Array(maxCount * 3);
  const aRand = new Float32Array(maxCount);
  for (let i = 0; i < maxCount; i++) {
    aSeed[i * 3 + 0] = Math.random();
    aSeed[i * 3 + 1] = Math.random();
    aSeed[i * 3 + 2] = Math.random();
    aRand[i] = Math.random();
  }
  geometry.setAttribute('aSeed', new InstancedBufferAttribute(aSeed, 3));
  geometry.setAttribute('aRand', new InstancedBufferAttribute(aRand, 1));

  const uniforms = {
    uTime: shared.uTime,
    uWind: shared.uWind,
    uLightning: shared.uLightning,
    uCameraPos: { value: new Vector3() },
    uVolume: { value: new Vector3(50, 40, 50) },
    uSpeed: { value: 22.0 },
    uLength: { value: 1.4 },
    uWidth: { value: 0.012 },
    uOpacity: { value: 0.5 },
    uColor: { value: new Color(0xb4b8bf) },
    // 海岸环境层激活时绑定 hdrRT 的深度纹理：在云合成之后绘制雨丝，
    // 仍能被建筑 / 地形正确遮挡（雨丝自身保持 depthWrite: false）
    tSceneDepth: { value: null as Texture | null },
    uViewportSize: { value: new Vector2(1, 1) },
    uDepthTest: { value: 0 },
  };

  const material = new ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    blending: NormalBlending,
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform vec3  uWind;
      uniform vec3  uCameraPos;
      uniform vec3  uVolume;
      uniform float uSpeed;
      uniform float uLength;
      uniform float uWidth;

      attribute vec3  aSeed;
      attribute float aRand;

      varying vec2  vUv;
      varying float vRand;

      void main() {
        vUv = uv;
        vRand = aRand;

        vec3 vol = uVolume;
        vec3 origin = uCameraPos - vec3(vol.x * 0.5, vol.y * 0.85, vol.z * 0.5);

        float speed = uSpeed * (0.75 + 0.5 * aRand);
        vec3 base = aSeed * vol;
        vec3 disp = vec3(uWind.x, -speed, uWind.z) * uTime;

        vec3 pos = mod(base + disp - origin, vol) + origin;

        vec3 vel = normalize(vec3(uWind.x, -speed, uWind.z));
        vec3 toCam = normalize(uCameraPos - pos);
        vec3 side = normalize(cross(vel, toCam));

        float len = uLength * (0.7 + 0.6 * aRand);
        vec3 world = pos + side * (position.x * uWidth) + vel * (position.y * len);

        gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uOpacity;
      uniform vec3  uColor;
      uniform float uLightning;
      uniform sampler2D tSceneDepth;
      uniform vec2  uViewportSize;
      uniform float uDepthTest;

      varying vec2  vUv;
      varying float vRand;

      void main() {
        if (uDepthTest > 0.5) {
          float sceneDepth = texture2D(tSceneDepth, gl_FragCoord.xy / uViewportSize).x;
          if (sceneDepth < 0.9999 && gl_FragCoord.z > sceneDepth + 0.0002) discard;
        }
        float across = smoothstep(0.0, 0.5, vUv.x) * smoothstep(1.0, 0.5, vUv.x);
        float along  = smoothstep(0.0, 0.3, vUv.y) * smoothstep(1.0, 0.55, vUv.y);
        float alpha = across * along * uOpacity * (0.6 + 0.4 * vRand);

        vec3 col = uColor * (1.0 + uLightning * 2.5);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });

  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.name = 'weather.rainfall';
  geometry.instanceCount = Math.floor(maxCount * 0.4);

  return {
    mesh,
    material,
    uniforms,
    maxCount,
    update(): void {
      uniforms.uCameraPos.value.copy(camera.position);
    },
    setDensity(fraction: number): void {
      geometry.instanceCount = Math.max(1, Math.floor(MathUtils.clamp(fraction, 0, 1) * maxCount));
    },
    setDepthTexture(depth: Texture | null, width: number, height: number): void {
      uniforms.tSceneDepth.value = depth;
      uniforms.uViewportSize.value.set(width, height);
      uniforms.uDepthTest.value = depth !== null ? 1 : 0;
    },
    dispose(): void {
      geometry.dispose();
      material.dispose();
    },
  };
}
