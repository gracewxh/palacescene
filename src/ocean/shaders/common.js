// ---------------------------------------------------------------------------
//  Shared GLSL building blocks
//  Every shader in the project imports the same noise / sky / ocean functions
//  so that reflections, refractions and the sky dome all stay perfectly
//  consistent with one another.
// ---------------------------------------------------------------------------

/* Hashing + value noise with analytic derivatives (after Inigo Quilez). */
export const NOISE = /* glsl */ `
  float hash21(vec2 p){
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  vec2 hash22(vec2 p){
    vec3 q = vec3(dot(p, vec2(127.1, 311.7)),
                  dot(p, vec2(269.5, 183.3)),
                  dot(p, vec2(419.2, 371.9)));
    return fract(sin(q.xy) * 43758.5453);
  }

  // Returns value in .x and its 2D gradient in .yz.
  vec3 noised(vec2 x){
    vec2 p = floor(x);
    vec2 f = fract(x);
    vec2 u  = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
    float a = hash21(p + vec2(0.0, 0.0));
    float b = hash21(p + vec2(1.0, 0.0));
    float c = hash21(p + vec2(0.0, 1.0));
    float d = hash21(p + vec2(1.0, 1.0));
    float k1 = b - a;
    float k2 = c - a;
    float k3 = a - b - c + d;
    float n  = a + k1 * u.x + k2 * u.y + k3 * u.x * u.y;
    vec2  g  = du * vec2(k1 + k3 * u.y, k2 + k3 * u.x);
    return vec3(n, g);
  }

  const mat2 FBM_M = mat2(1.6, 1.2, -1.2, 1.6);

  float fbm(vec2 p, int oct){
    float amp = 0.5, sum = 0.0;
    for (int i = 0; i < 8; i++){
      if (i >= oct) break;
      sum += amp * noised(p).x;
      p = FBM_M * p;
      amp *= 0.5;
    }
    return sum;
  }

  // Opposite the sun, kept above the horizon so moonlight can still drive
  // cloud in-scattering, underwater shafts and sand caustics after sunset.
  vec3 oceanMoonDir(vec3 sunDir){
    return normalize(vec3(-sunDir.x, max(-sunDir.y, 0.24), -sunDir.z));
  }
  vec3 oceanLightDir(vec3 sunDir){
    return sunDir.y < 0.0 ? oceanMoonDir(sunDir) : normalize(sunDir);
  }
`;

/* Analytic, always-stable atmosphere. Used by the sky dome AND by the ocean
   for reflections, so the horizon and the sun match exactly. Returns HDR
   radiance (the sun disk is intentionally very bright for bloom / glints). */
export const ATMOSPHERE = /* glsl */ `
  // Requires fbm() (from NOISE) and a 'uTime' uniform to be declared by the
  // shader that includes this chunk (used for drifting clouds).
  vec3 atmosphere(vec3 dir, vec3 sunDir){
    dir = normalize(dir);
    float up      = clamp(dir.y, -1.0, 1.0);
    float sunAmt  = max(dot(dir, sunDir), 0.0);
    float sunElev = clamp(sunDir.y, 0.0, 1.0);

    // ---- Twilight → night: deep-blue sky, procedural stars and moon ----
    // Daylight (sunDir.y >= 0) keeps the exact upstream path below untouched;
    // night blends in from the horizon (night = 0) to -18° (night = 1).
    if (sunDir.y < 0.0) {
      float night = smoothstep(0.0, 0.31, -sunDir.y);
      vec3 moonDir = oceanMoonDir(sunDir);
      float moonAmt = max(dot(dir, moonDir), 0.0);

      vec3 zenith  = mix(vec3(0.06, 0.19, 0.52), vec3(0.004, 0.010, 0.032), night);
      vec3 horizon = mix(vec3(0.44, 0.56, 0.75), vec3(0.020, 0.042, 0.085), night);
      float h = pow(clamp(1.0 - up, 0.0, 1.0), 2.6);
      vec3 col = mix(zenith, horizon, h);

      // Last warm band after sunset fades out completely by -18°.
      vec3 warm = vec3(1.0, 0.56, 0.28);
      float afterglow = (1.0 - night) * (1.0 - night);
      col = mix(col, warm * afterglow, h * pow(sunAmt, 2.5) * 0.75 * afterglow);
      col = mix(col, vec3(0.004, 0.010, 0.020), 1.0 - smoothstep(-0.22, 0.0, up));

      // Three-layer procedural star field: rotated grids + wide jitter break
      // up the cell regularity (also when reflected on a calm sea surface).
      if (up > 0.02) {
        vec2 sph = vec2(atan(dir.z, dir.x) / 6.2831853 + 0.5,
                        asin(clamp(dir.y, -1.0, 1.0)) / 3.14159265);
        vec3 stars = vec3(0.0);
        for (int layer = 0; layer < 3; layer++) {
          float fl = float(layer);
          float scale = 140.0 + fl * 110.0;
          float ang = fl * 1.13;
          mat2 rot = mat2(cos(ang), -sin(ang), sin(ang), cos(ang));
          vec2 uv = rot * vec2(sph.x * scale * 2.0, sph.y * scale);
          vec2 cell = floor(uv);
          vec2 f = fract(uv) - 0.5;
          float hStar = hash21(cell + fl * 41.7);
          float threshold = 0.994 - fl * 0.0015;
          if (hStar > threshold) {
            vec2 jitter = (hash22(cell + fl * 19.3) - 0.5) * 0.88;
            float d = length(f - jitter);
            float mag = (hStar - threshold) / (1.0 - threshold);
            float radius = mix(0.035, 0.11, mag * mag) * (1.0 + fl * 0.15);
            float core = 1.0 - smoothstep(radius * 0.3, radius, d);
            float halo = exp(-d * d / (radius * radius * 3.0)) * 0.16;
            vec3 tint = mix(vec3(0.74, 0.85, 1.0), vec3(1.0, 0.92, 0.78),
                            hash21(cell + 7.3));
            stars += tint * (core + halo) * (0.22 + 0.95 * mag * mag);
          }
        }
        col += stars * smoothstep(0.02, 0.22, up) * night;
      }

      // High wispy cirrus under moonlight.
      if (up > 0.02) {
        float tc = 2600.0 / max(up, 0.03);
        vec2 cp2 = dir.xz * tc * 0.00035 + uTime * vec2(0.0035, 0.001);
        float ci = fbm(vec2(cp2.x * 0.55, cp2.y * 3.2), 4);
        float cir = smoothstep(0.52, 0.82, ci) * smoothstep(0.02, 0.18, up);
        vec3 cirCol = mix(vec3(0.06, 0.10, 0.18), vec3(0.16, 0.22, 0.36), pow(moonAmt, 2.0));
        col = mix(col, cirCol, cir * 0.24 * (0.35 + 0.65 * night));
      }

      // Drifting cumulus on the same plane, lit by cool moonlight.
      if (up > 0.04) {
        float t = 900.0 / max(up, 0.05);
        vec2 cp = dir.xz * t * 0.0011 + uTime * vec2(0.006, 0.004);
        float base = fbm(cp, 5);
        float det  = fbm(cp * 2.9 + 4.0, 4);
        float density = base * 0.7 + det * 0.3;
        float cov = smoothstep(0.48, 0.66, density) * uCloudCover;
        cov *= smoothstep(0.05, 0.26, up);
        float shade = smoothstep(0.46, 0.82, density);
        vec3 cloudDark = mix(vec3(0.10, 0.14, 0.22), vec3(0.020, 0.035, 0.065), night);
        vec3 cloudLit  = mix(vec3(0.22, 0.26, 0.34), vec3(0.10, 0.15, 0.26), night);
        vec3 cloudCol = mix(cloudDark, cloudLit, shade * (0.30 + 0.70 * pow(moonAmt, 2.0)));
        col = mix(col, cloudCol, cov);
      }

      float moonGlow = pow(moonAmt, 40.0) * 0.08 + pow(moonAmt, 600.0) * 0.30;
      col += vec3(0.55, 0.68, 0.92) * moonGlow * night;
      float moonDisk = smoothstep(0.99972, 0.99984, moonAmt);
      col += vec3(0.85, 0.92, 1.0) * moonDisk * 5.0 * night;
      return max(col, vec3(0.0));
    }

    // Rayleigh-style gradient: a genuinely blue sky so that water reflections
    // read as ocean-blue rather than washing out to white haze.
    vec3 zenith  = mix(vec3(0.06, 0.19, 0.52), vec3(0.09, 0.28, 0.66), sunElev);
    vec3 horizon = mix(vec3(0.44, 0.56, 0.75), vec3(0.60, 0.74, 0.90), sunElev);
    float h = pow(clamp(1.0 - up, 0.0, 1.0), 2.6);
    vec3 col = mix(zenith, horizon, h);

    // Warm band low on the horizon toward the sun (stronger when sun is low).
    vec3 warm = vec3(1.0, 0.72, 0.45);
    col = mix(col, warm, h * pow(sunAmt, 2.5) * (0.75 - 0.5 * sunElev));

    // Ground haze for reflection rays that point below the horizon.
    col = mix(col, vec3(0.05, 0.10, 0.15), smoothstep(0.0, -0.22, up));

    // ---- High wispy cirrus streaks (above the cumulus, always present) ----
    if (up > 0.02){
      float tc = 2600.0 / max(up, 0.03);
      vec2 cp2 = dir.xz * tc * 0.00035 + uTime * vec2(0.0035, 0.001);
      // Anisotropic frequency stretches the noise into long combed filaments.
      float ci = fbm(vec2(cp2.x * 0.55, cp2.y * 3.2), 4);
      float cir = smoothstep(0.52, 0.82, ci) * smoothstep(0.02, 0.18, up);
      vec3 cirCol = mix(vec3(0.98, 1.0, 1.06), vec3(1.15, 0.88, 0.68), (1.0 - sunElev) * 0.75);
      col = mix(col, cirCol, cir * 0.30);
    }

    // ---- Drifting cumulus clouds on a plane (also seen in reflections) ----
    if (up > 0.04){
      float t = 900.0 / max(up, 0.05);                 // ray → cloud plane
      vec2 cp = dir.xz * t * 0.0011 + uTime * vec2(0.006, 0.004);
      float base = fbm(cp, 5);
      float det  = fbm(cp * 2.9 + 4.0, 4);
      float density = base * 0.7 + det * 0.3;
      float cov = smoothstep(0.48, 0.66, density) * uCloudCover; // faded when volumetric is on
      cov *= smoothstep(0.05, 0.26, up);               // thin out at the horizon
      // Self-shadowing: bright sunlit tops, cooler/darker bases.
      float shade = smoothstep(0.46, 0.82, density);
      vec3 cloudDark = mix(vec3(0.36, 0.40, 0.50), vec3(0.55, 0.44, 0.42), (1.0 - sunElev));
      vec3 cloudCol  = mix(cloudDark, vec3(1.12, 1.08, 1.02), shade);
      cloudCol += vec3(1.0, 0.82, 0.55) * pow(sunAmt, 4.0) * 0.7; // silver lining
      col = mix(col, cloudCol, cov);
    }

    // Mie forward-scatter glow around the sun.
    vec3 sunTint = mix(vec3(1.00, 0.52, 0.24), vec3(1.00, 0.96, 0.88), sunElev);
    float glow = pow(sunAmt, 8.0) * 0.35 + pow(sunAmt, 90.0) * 0.6;
    col += sunTint * glow * (0.6 + 0.4 * h);

    // The sun disk itself — crisp and very bright (drives glints + bloom).
    float disk = smoothstep(0.99955, 0.99978, sunAmt);
    col += sunTint * disk * 14.0;

    return max(col, vec3(0.0));
  }
`;

/* Gerstner ocean. A spectrum of waves is generated procedurally from a handful
   of uniforms (no big uniform arrays), spanning long swells down to fine chop.
   Outputs the displacement, an analytic surface normal, and a "fold" factor
   (the Jacobian determinant) used to seed breaking-wave foam. */
export const OCEAN_GERSTNER = /* glsl */ `
  #define MAX_WAVES 40

  uniform float uTime;
  uniform vec2  uWindDir;      // primary swell direction (unit-ish)
  uniform float uWaveCount;    // active waves in the spectrum
  uniform float uBaseFreq;     // spatial frequency of the longest wave
  uniform float uAmplitude;    // amplitude of the longest wave
  uniform float uChoppy;       // horizontal steepness (0..1)
  uniform float uDirSpread;    // angular spread of the spectrum (radians)
  uniform float uFreqMul;      // per-octave frequency multiplier
  uniform float uAmpMul;       // per-octave amplitude multiplier
  uniform float uSpeed;        // global time scale

  struct WaveSample {
    vec3  displacement;
    vec3  normal;
    float fold;      // <0 where the surface pinches → foam
    float height;    // vertical displacement only
  };

  WaveSample sampleOcean(vec2 pos){
    vec3  disp = vec3(0.0);
    vec3  nrm  = vec3(0.0, 1.0, 0.0); // running normal (subtract slopes)
    float jxx = 1.0, jzz = 1.0, jxz = 0.0;

    float baseAngle = atan(uWindDir.y, uWindDir.x);
    float freq  = uBaseFreq;
    float amp   = uAmplitude;
    int   count = int(uWaveCount);

    for (int i = 0; i < MAX_WAVES; i++){
      if (i >= count) break;
      float fi = float(i);

      // Deterministic per-wave randomness so the field never visibly tiles.
      float r0 = hash21(vec2(fi, 1.7));
      float r1 = hash21(vec2(fi, 9.1));

      float angle = baseAngle + (r0 * 2.0 - 1.0) * uDirSpread;
      vec2  d = vec2(cos(angle), sin(angle));

      float w = freq;
      float A = amp;
      // Deep-water dispersion: phase speed ~ sqrt(g/k).
      float phase = sqrt(9.81 * w) * uSpeed;
      // Bounded steepness so crests sharpen but don't self-intersect wildly.
      float Q = uChoppy / max(w * A * uWaveCount, 1e-3);

      float arg = w * dot(d, pos) + uTime * phase + r1 * 6.2831853;
      float s = sin(arg);
      float c = cos(arg);
      float WA = w * A;

      disp.x += Q * A * d.x * c;
      disp.z += Q * A * d.y * c;
      disp.y += A * s;

      // Surface normal (GPU Gems 1, ch.1).
      nrm.x -= d.x * WA * c;
      nrm.z -= d.y * WA * c;
      nrm.y -= Q * WA * s;

      // Jacobian of the horizontal map → foam where it folds.
      jxx -= Q * d.x * d.x * WA * s;
      jzz -= Q * d.y * d.y * WA * s;
      jxz -= Q * d.x * d.y * WA * s;

      freq *= uFreqMul;
      amp  *= uAmpMul;
    }

    WaveSample o;
    o.displacement = disp;
    o.normal = normalize(nrm);
    o.height = disp.y;
    o.fold = jxx * jzz - jxz * jxz; // determinant; <~0 at breaking crests
    return o;
  }
`;

/* Vertical-only ocean height (the same summed-Gerstner displacement the surface
   uses, minus the horizontal choppiness). Lets the seabed / island know where
   the real wavy water surface is, so caustics and wet sand only appear where
   water actually covers them. Expects `uTime` and hash21() already in scope. */
export const OCEAN_HEIGHT = /* glsl */ `
  #ifndef MAX_WAVES
  #define MAX_WAVES 40
  #endif
  uniform vec2  uWindDir;
  uniform float uWaveCount;
  uniform float uBaseFreq;
  uniform float uAmplitude;
  uniform float uDirSpread;
  uniform float uFreqMul;
  uniform float uAmpMul;
  uniform float uSpeed;
  uniform float uSurfaceY;

  float oceanHeight(vec2 pos){
    float baseAngle = atan(uWindDir.y, uWindDir.x);
    float freq = uBaseFreq;
    float amp  = uAmplitude;
    int   count = int(uWaveCount);
    float h = 0.0;
    for (int i = 0; i < MAX_WAVES; i++){
      if (i >= count) break;
      float fi = float(i);
      float r0 = hash21(vec2(fi, 1.7));
      float r1 = hash21(vec2(fi, 9.1));
      float angle = baseAngle + (r0 * 2.0 - 1.0) * uDirSpread;
      vec2  d = vec2(cos(angle), sin(angle));
      float phase = sqrt(9.81 * freq) * uSpeed;
      float arg = freq * dot(d, pos) + uTime * phase + r1 * 6.2831853;
      h += amp * sin(arg);
      freq *= uFreqMul;
      amp  *= uAmpMul;
    }
    return uSurfaceY + h;
  }
`;

/* Fine-scale detail normal from scrolling FBM gradients — adds the crisp
   ripple that the vertex grid is too coarse to resolve. */
export const DETAIL_NORMAL = /* glsl */ `
  vec3 detailNormal(vec2 p, float t, float strength){
    vec2 g = vec2(0.0);
    float amp = 1.0;
    mat2 m = mat2(1.7, 1.1, -1.1, 1.7);
    vec2 flow = uWindDir * t * 0.6;
    for (int i = 0; i < 6; i++){
      vec3 n = noised(p + flow);
      g += amp * n.yz;
      p = m * p;
      flow = -flow * 0.85;
      amp *= 0.55;
    }
    return normalize(vec3(-g.x, 1.0 / max(strength, 1e-3), -g.y));
  }
`;

/* Animated underwater caustics (a cleaned, tileable take on the classic
   layered-ripple caustic). Returns a 0..1 intensity. */
export const CAUSTICS = /* glsl */ `
  float caustics(vec2 uv, float t){
    vec2 p = mod(uv * 6.2831853, 6.2831853) - 250.0;
    vec2 i = vec2(p);
    float c = 1.0;
    float inten = 0.0045;
    for (int n = 0; n < 3; n++){
      float tt = t * (1.0 - (3.5 / float(n + 1)));
      i = p + vec2(cos(tt - i.x) + sin(tt + i.y),
                   sin(tt - i.y) + cos(tt + i.x));
      c += 1.0 / length(vec2(p.x / (sin(i.x + tt) / inten),
                             p.y / (cos(i.y + tt) / inten)));
    }
    c /= 3.0;
    c = 1.17 - pow(c, 1.4);
    float v = pow(abs(c), 8.0);
    return clamp(v, 0.0, 1.0);
  }
`;

// Physical-ish absorption coefficients for clear ocean water (per metre),
// reused by the ocean surface and the underwater fog so the palette matches.
export const WATER_TINT = /* glsl */ `
  const vec3 ABSORB = vec3(0.45, 0.09, 0.04);   // red dies fast; blue travels but deep still darkens
  const vec3 SCATTER = vec3(0.11, 0.28, 0.36);  // in-scattered teal
`;

/* Cloud shadows on the sea: sample the SAME 3D fBm the volumetric clouds march
   (same rotation matrix / lacunarity / drift), sliced at the layer's midplane
   along the sun ray, so shadow patches line up with the clouds overhead and
   drift with them. uCloudCoverage arrives pre-multiplied for the midplane. */
export const CLOUD_SHADOW = /* glsl */ `
  uniform float uCloudShadow;    // strength; 0 disables the whole path
  uniform float uCloudPlaneY;    // altitude of the sampling plane
  uniform float uCloudScale;     // clouds' uNoiseScale
  uniform float uCloudCoverage;  // clouds' coverage at the midplane
  uniform vec3  uCloudDrift;     // clouds' accumulated wind drift

  float csHash13(vec3 p){
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  float csVnoise(vec3 x){
    vec3 i = floor(x), f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(csHash13(i + vec3(0,0,0)), csHash13(i + vec3(1,0,0)), f.x),
          mix(csHash13(i + vec3(0,1,0)), csHash13(i + vec3(1,1,0)), f.x), f.y),
      mix(mix(csHash13(i + vec3(0,0,1)), csHash13(i + vec3(1,0,1)), f.x),
          mix(csHash13(i + vec3(0,1,1)), csHash13(i + vec3(1,1,1)), f.x), f.y), f.z);
  }
  float csFbm(vec3 p){
    float v = 0.0, a = 0.5;
    mat3 m = mat3(0.0, 0.8, 0.6, -0.8, 0.36, -0.48, -0.6, -0.48, 0.64);
    for (int i = 0; i < 4; i++) { v += a * csVnoise(p); p = m * p * 2.02; a *= 0.5; }
    return v;
  }

  // Returns 0 = clear sky, 1 = fully shadowed.
  float cloudShadowAmt(vec3 wp, vec3 sunDir){
    if (uCloudShadow <= 0.001 || sunDir.y < 0.06) return 0.0;
    vec3 p = wp + sunDir * ((uCloudPlaneY - wp.y) / sunDir.y);
    float n = csFbm(p * uCloudScale + uCloudDrift);
    float th = 1.0 - uCloudCoverage;
    float d = smoothstep(th - 0.14, th + 0.22, n);
    return d * uCloudShadow;
  }
`;
