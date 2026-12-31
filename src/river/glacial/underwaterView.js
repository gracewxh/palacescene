/**
 * 冰川河「水下向上看」效果：与项目人工湖 poolWaterEffect.ts 同源的物理模型。
 * 按水→空气临界角（n = 1.333，θc ≈ 48.6°，cosθc ≈ 0.6614）构造斯涅尔窗，
 * 窗内由 GLSL refract 折射出真实岸 / 树 / 天空 / 太阳；窗外为全内反射，
 * 叠加青绿水体、模糊河底倒影与焦散波光，并透出真实水下河床。
 *
 * 只在注入层给原版 waterFrag 增加 !gl_FrontFacing 分支，./shaders.js 保持原版字节级一致。
 */

const UNDERWATER_DECL = `
uniform sampler2D uDepthTex;
uniform mat4 uViewProj;
uniform float uUnderwaterTransparency;
`;

const UNDERWATER_ANCHOR = '  // screen-space refraction of the real riverbed';

const UNDERWATER_BRANCH = `
  if (!gl_FrontFacing && cameraPosition.y < uWaterY) {
    vec2 screenUV = gl_FragCoord.xy / uResolution;
    vec3 toSurface = normalize(vWp - cameraPosition);
    vec3 normalUp = N.y >= 0.0 ? N : -N;
    float detFade = exp(-dist * 0.012);

    // 两组递进波高差分作高频涟漪，打碎临界角边界形成细碎的斯涅尔窗花边
    float e1 = 0.055;
    float e2 = 0.018;
    vec3 dN1 = vec3(
      -(wH(p + vec2(e1, 0.0), t) - wH(p - vec2(e1, 0.0), t)) / (2.0 * e1),
      0.0,
      -(wH(p + vec2(0.0, e1), t) - wH(p - vec2(0.0, e1), t)) / (2.0 * e1)
    );
    vec3 dN2 = vec3(
      -(wH(p + vec2(e2, 0.0), t) - wH(p - vec2(e2, 0.0), t)) / (2.0 * e2),
      0.0,
      -(wH(p + vec2(0.0, e2), t) - wH(p - vec2(0.0, e2), t)) / (2.0 * e2)
    );
    vec2 ripple = dN1.xz * 0.75 + dN2.xz * 0.40 * mix(0.35, 1.0, detFade);
    vec3 snellNormal = normalize(vec3(normalUp.x + ripple.x, normalUp.y, normalUp.z + ripple.y));

    vec3 refr = refract(toSurface, -snellNormal, 1.333);
    float ci = clamp(abs(dot(snellNormal, toSurface)), 0.0, 1.0);
    float critical = 0.6614;
    float window = step(1e-4, dot(refr, refr))
                 * smoothstep(critical - 0.005, critical + 0.005, ci);

    // 宏观折射方向投影到当前帧无水面副本，保证岸 / 树 / 建筑透视不抖散
    vec3 refrView = dot(refr, refr) > 1e-4 ? refract(toSurface, -normalUp, 1.333) : refr;
    vec4 clip = uViewProj * vec4(cameraPosition + refrView * 1000.0, 1.0);
    vec2 waveOffset = normalUp.xz * 0.035;
    vec2 winUv = clip.w > 0.0
      ? clamp(clip.xy / clip.w * 0.5 + 0.5 + waveOffset, vec2(0.002), vec2(0.998))
      : clamp(screenUV + waveOffset, vec2(0.002), vec2(0.998));
    vec2 dispersion = (winUv - vec2(0.5)) * 0.004 * (1.0 - ci);
    vec3 outside;
    outside.r = texture2D(tRefr, clamp(winUv + dispersion, vec2(0.002), vec2(0.998))).r;
    outside.g = texture2D(tRefr, winUv).g;
    outside.b = texture2D(tRefr, clamp(winUv - dispersion, vec2(0.002), vec2(0.998))).b;
    outside *= mix(vec3(0.80, 0.93, 0.98), vec3(1.0), ci);

    // 折射方向指向背景时用原版 skyRadiance 补天空，与场景环境光同源
    float isSky = smoothstep(0.9999, 1.0, texture2D(uDepthTex, winUv).r);
    vec3 refrSkyDir = normalize(vec3(refrView.x, max(abs(refrView.y), 0.05), refrView.z));
    vec3 winSky = skyRadiance(refrSkyDir);
    float skyLum = max(winSky.r, max(winSky.g, winSky.b));
    winSky = mix(winSky, vec3(0.80, 0.90, 1.0) * skyLum, 0.4) * 1.25;
    // 窗内仍透出真实外界，仅叠一层轻薄青绿水色，与水体吸收后期一致
    winSky = mix(winSky, winSky * vec3(0.72, 0.95, 1.02), 0.35);
    outside = mix(outside, winSky, isSky * 0.92);

    // 窗外全内反射：轻薄青绿水体 + 五点模糊河底倒影 + 焦散波光
    vec2 bedUv = clamp(
      vec2(screenUV.x + waveOffset.x * 1.4, screenUV.y * 0.42 + waveOffset.y * 0.7),
      vec2(0.02), vec2(0.56)
    );
    vec3 bed = texture2D(tRefr, bedUv).rgb * 0.32;
    bed += texture2D(tRefr, bedUv + vec2(0.042, 0.030)).rgb * 0.17;
    bed += texture2D(tRefr, bedUv + vec2(-0.042, -0.030)).rgb * 0.17;
    bed += texture2D(tRefr, bedUv + vec2(0.030, -0.044)).rgb * 0.17;
    bed += texture2D(tRefr, bedUv + vec2(-0.030, 0.044)).rgb * 0.17;
    vec3 sunAmb = uSunColor * 0.10 * sv + uSkyZenith * 1.2;
    vec3 waterBody = vec3(0.07, 0.38, 0.36) * sunAmb;
    vec3 tir = mix(waterBody, bed * vec3(0.48, 0.70, 0.68), 0.24);
    float caust = pow(1.0 - vor(p * 2.1 + vec2(-t * 0.9, t * 0.25)), 4.0);
    tir += vec3(0.42, 0.72, 0.76) * caust * 0.22 * sv;

    // 窗缘银亮折射环与细碎波光
    float ceilShimmer = smoothstep(0.52, 0.92, fbm(p * 0.5 + uWindDir * t * 0.5));
    float edgeBand = exp(-pow((ci - critical) / 0.06, 2.0));
    float rim = window * (1.0 - window) * 4.0;
    vec3 col = mix(tir, outside, window)
      + vec3(0.9, 0.98, 1.0) * ceilShimmer * (0.45 + 0.32 * edgeBand)
      + rim * vec3(0.72, 0.92, 0.98) * 0.18;
    col = applyAtmo(col, vWp);
    gl_FragColor = vec4(col, mix(1.0 - uUnderwaterTransparency, 0.96, smoothstep(0.0, 0.8, window)));
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    return;
  }
`;

/** 在原版（或已注入流向的）waterFrag 上增加水下仰视分支 */
export function waterFragWithUnderwater(src) {
  if (!src.includes(UNDERWATER_ANCHOR)) {
    throw new Error('waterFrag 水下仰视注入失败：未找到波纹法线锚点');
  }
  return UNDERWATER_DECL + src.replace(UNDERWATER_ANCHOR, UNDERWATER_BRANCH + UNDERWATER_ANCHOR);
}
