// 逐字移植自 glacial-valley/main.js；仅按用户要求移除山体（valley walls & ridged peaks）。

import * as THREE from "three";

import * as SH from "./shaders.js";



// ── Config ───────────────────────────────────────────────────────────────────
const WATER_Y      = 0.0;
const WORLD_HALF   = 4500;          // terrain half extent (m)
const TERRAIN_SEG  = 620;           // graded grid segments
const COARSE_RES   = 1024;          // 9 km heightfield/shadow map
const FINE_RES     = 1024;          // 1.5 km heightfield/shadow map
const FINE_HALF    = 760;
const GRASS_COUNT  = 85000;
const PEBBLE_COUNT = 9000;
const BOULDER_COUNT= 80;
const FLOWER_COUNT = 700;
const DEW_COUNT    = 1300;
const MOTE_COUNT   = 2600;
const INSECT_COUNT = 60;
const MIST_COUNT   = 36;
const PLUME_COUNT  = 8;

const SUN_EL = 8.0 * Math.PI/180;
const SUN_AZ = 10.0 * Math.PI/180;
const SUN_DIR = new THREE.Vector3(
  Math.cos(SUN_EL)*Math.cos(SUN_AZ), Math.sin(SUN_EL), Math.cos(SUN_EL)*Math.sin(SUN_AZ)
).normalize();
const SUN_MORN = SUN_DIR.clone();          // shadow-bake direction: morning
const SUN_EVE = new THREE.Vector3(         // shadow-bake direction: evening (sun sets down-valley west)
  Math.cos(SUN_EL)*Math.cos(Math.PI - SUN_AZ), Math.sin(SUN_EL), Math.cos(SUN_EL)*Math.sin(Math.PI - SUN_AZ)
).normalize();
const WIND = new THREE.Vector2(-1.0, -0.18).normalize();

// ── Tiny utils ───────────────────────────────────────────────────────────────
const clamp = (x,a,b)=> x<a?a:(x>b?b:x);
const lerp = (a,b,t)=> a+(b-a)*t;
function sstep(a,b,x){ const t = clamp((x-a)/(b-a),0,1); return t*t*(3-2*t); }
function mulberry32(seed){ let a = seed>>>0; return function(){ a|=0; a = a+0x6D2B79F5|0; let t = Math.imul(a^a>>>15, 1|a); t = t+Math.imul(t^t>>>7, 61|t)^t; return ((t^t>>>14)>>>0)/4294967296; }; }

// ── CPU value noise with analytic derivatives (for erosion-weighted fBm) ────
let ND_n=0, ND_dx=0, ND_dz=0;
function h2(ix, iz){
  let h = Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263) ^ 0x9E3779B9;
  h = Math.imul(h ^ (h>>>13), 1274126177);
  h ^= h>>>16;
  return (h>>>0) * (1/4294967296);
}
function vnoised(x, z){
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x-ix, fz = z-iz;
  const ux = fx*fx*fx*(fx*(fx*6-15)+10);
  const uz = fz*fz*fz*(fz*(fz*6-15)+10);
  const dux = 30*fx*fx*(fx*(fx-2)+1);
  const duz = 30*fz*fz*(fz*(fz-2)+1);
  const a = h2(ix,iz), b = h2(ix+1,iz), c = h2(ix,iz+1), d = h2(ix+1,iz+1);
  const k1 = b-a, k2 = c-a, k4 = a-b-c+d;
  ND_n  = a + k1*ux + k2*uz + k4*ux*uz;
  ND_dx = (k1 + k4*uz)*dux;
  ND_dz = (k2 + k4*ux)*duz;
}
function fbmE(x, z, oct){
  let a=0, w=0.5, f=1, dx=0, dz=0;
  for (let i=0;i<oct;i++){
    vnoised(x*f + i*13.7, z*f + i*7.3);
    dx += ND_dx*w*f; dz += ND_dz*w*f;
    a += w*(ND_n*2-1)/(1 + 0.7*(dx*dx + dz*dz));
    w *= 0.5; f *= 2.02;
  }
  return a;
}
function ridged(x, z, oct){
  let a=0, w=0.5, f=1, prev=1, dx=0, dz=0;
  for (let i=0;i<oct;i++){
    vnoised(x*f + i*5.2, z*f + i*11.8);
    const n = ND_n*2-1;
    dx += ND_dx*w*f; dz += ND_dz*w*f;
    let r = 1 - Math.abs(n); r = r*r;
    a += r*w*prev/(1 + 0.35*(dx*dx + dz*dz));
    prev = r;
    w *= 0.5; f *= 2.07;
  }
  return a;
}

function meanderC(x){ return 40*Math.sin(x*0.0042+1.3) + 15*Math.sin(x*0.0126+0.4) + 6*Math.sin(x*0.031); }
function halfWidth(x){ return 62 + 24*Math.sin(x*0.006+2.0) + 8*Math.sin(x*0.017); }

function terrainH(x, z, lod, barAmp = 1){
  const m = meanderC(x);
  const dz = z - m, ad = Math.abs(dz);
  const hw = halfWidth(x);
  const tBed = sstep(hw*0.8, hw*1.3, ad);
  let bed = 0, plain = 0;
  if (tBed < 0.999){
    const q = ad/hw;
    const cross = Math.max(0, 1 - q*q);
    const bars = fbmE(x*0.0062, dz*0.030, lod ? 3 : 4);
    bed = -1.7*Math.pow(cross, 0.7) + bars*1.9*barAmp + 0.55;
    bed = Math.min(bed, 0.75);
  }
  if (tBed > 0.001){
    plain = 0.9 + 5.5*sstep(hw, hw+230, ad)
          + 1.8*fbmE(x*0.013, z*0.013, lod ? 3 : 4)
          + (lod ? 0 : 0.5*fbmE(x*0.10, z*0.10, 3));
    plain = Math.max(plain, 0.35);
  }
  let h = bed*(1-tBed) + plain*tBed;

  return h;
}



let tick = async () => {};

// ── Heightfield grids + shadow baking ────────────────────────────────────────
function makeGrid(res, cx, cz, half, lod){
  const h = new Float32Array(res*res);
  const step = (2*half)/(res-1);
  return { h, res, cx, cz, half, step,
    fill: async function(progress0, progress1, label){
      for (let j=0;j<res;j++){
        const z = cz - half + j*step;
        for (let i=0;i<res;i++){
          h[j*res+i] = terrainH(cx - half + i*step, z, lod);
        }
        if ((j & 63) === 0) await tick(label, lerp(progress0, progress1, j/res));
      }
    },
    sample: function(x, z){
      const fx = clamp((x - (cx-half))/step, 0, res-1.001);
      const fz = clamp((z - (cz-half))/step, 0, res-1.001);
      const ix = Math.floor(fx), iz = Math.floor(fz);
      const tx = fx-ix, tz = fz-iz;
      const i0 = iz*res+ix;
      return lerp(lerp(h[i0], h[i0+1], tx), lerp(h[i0+res], h[i0+res+1], tx), tz);
    }
  };
}

function bakeShadows(grid, sunDir){
  const { h, res, step } = grid;
  const vis = new Float32Array(res*res).fill(1);
  const horiz = Math.hypot(sunDir.x, sunDir.z);
  const dirx = sunDir.x/horiz, dirz = sunDir.z/horiz;
  const tanEl = sunDir.y/horiz;
  const maxD = grid.half*2;
  for (let j=0;j<res;j++){
    for (let i=0;i<res;i++){
      const px = i, pz = j;
      const h0 = h[j*res+i] + 0.6;
      let v = 1, d = 4, stp = Math.max(step*0.8, 3);
      for (let k=0;k<44;k++){
        d += stp; stp *= 1.10;
        if (d > maxD) break;
        const sx = px + dirx*d/step, sz = pz + dirz*d/step;
        if (sx < 0 || sz < 0 || sx >= res-1 || sz >= res-1) break;
        const ix = sx|0, iz = sz|0, tx = sx-ix, tz = sz-iz;
        const i0 = iz*res+ix;
        const ht = lerp(lerp(h[i0], h[i0+1], tx), lerp(h[i0+res], h[i0+res+1], tx), tz);
        const ray = h0 + tanEl*d;
        v = Math.min(v, clamp(0.5 + (ray-ht)/(d*0.035), 0, 1));
        if (v <= 0) break;
      }
      vis[j*res+i] = v;
    }
  }
  return vis;
}

function gridTexture(grid, visM, visE){
  const { res, h } = grid;
  const data = new Float32Array(res*res*4);
  for (let i=0;i<res*res;i++){
    data[i*4] = h[i]; data[i*4+1] = visM[i]; data[i*4+2] = visE[i]; data[i*4+3] = 1;
  }
  const tex = new THREE.DataTexture(data, res, res, THREE.RGBAFormat, THREE.FloatType);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}



const CYCLE = 110;

const U = {

  uTime:        { value: 0 },

  uSunDir:      { value: SUN_DIR },

  uSunColor:    { value: new THREE.Vector3(1.0, 0.52, 0.27).multiplyScalar(10.5) },

  uSkyZenith:   { value: new THREE.Vector3(0.21, 0.36, 0.65) },

  uHorizonCold: { value: new THREE.Vector3(0.46, 0.55, 0.72) },

  uHorizonWarm: { value: new THREE.Vector3(1.16, 0.55, 0.22) },

  uGroundBounce:{ value: new THREE.Vector3(0.10, 0.085, 0.07) },

  uMapCoarse:   { value: null },

  uMapFine:     { value: null },

  uRegCoarse:   { value: new THREE.Vector3(0, 0, 100) },

  uRegFine:     { value: new THREE.Vector3(0, 0, 100) },

  uWaterY:      { value: WATER_Y },

  uWindDir:     { value: WIND },

  uVisW:        { value: new THREE.Vector2(1, 0) },

  uSeasonT:     { value: 0 },

  uGreen:       { value: 0 },

  uAutumn:      { value: 0 },

  uBloom:       { value: 0.35 },

  uSnowUp:      { value: 0 },

  uLush:        { value: 0 },

};

const withU = (extra) => Object.assign({}, U, extra);

const COMMON = SH.COMMON;



let seasonClock = CYCLE * 0.026;
let exposureBase = 1.15;
export function getExposureBase(){ return exposureBase; }

const _c = new THREE.Vector3();

function lerpSet(out, ax, ay, az, bx, by, bz, t){ out.set(ax+(bx-ax)*t, ay+(by-ay)*t, az+(bz-az)*t); }

export function updateDayNight(sc){
    const T = ((sc/CYCLE) % 1 + 1) % 1;
    const half = T < 0.5 ? 0 : 1;
    const local = (T*2) % 1;
    let p, el, az;
    if (local < 0.8){ p = local/0.8; el = -4 + 60*Math.sin(Math.PI*p); az = 10 + 160*p; }
    else { p = (local - 0.8)/0.2; el = -4 - 16*Math.sin(Math.PI*p); az = 170 + 200*p; }
    const season = half*2 + (local < 0.8 ? Math.min(p*2, 2) : 2);

    const er = el*Math.PI/180, ar = az*Math.PI/180;
    SUN_DIR.set(Math.cos(er)*Math.cos(ar), Math.sin(er), Math.cos(er)*Math.sin(ar));

    const sinEl = Math.sin(er);
    const elN = clamp(el/60, 0, 1);
    const dayF = sstep(-0.05, 0.06, sinEl);

    // blend morning/evening shadow bakes; high sun ≈ unshadowed
    const lowSun = (1 - sstep(20, 45, el)) * dayF;
    U.uVisW.value.set(lowSun*(1 - sstep(70, 110, az)), lowSun*sstep(70, 110, az));

    // light palettes: warm at the horizons, neutral at noon, starlit at night
    lerpSet(_c, 1.0, 0.40, 0.16, 1.0, 0.93, 0.82, sstep(0.06, 0.5, elN));
    U.uSunColor.value.copy(_c).multiplyScalar(10.5*dayF*(0.55 + 0.42*elN));
    lerpSet(_c, 0.21, 0.36, 0.65, 0.30, 0.49, 0.85, elN);
    lerpSet(U.uSkyZenith.value, 0.010, 0.014, 0.030, _c.x, _c.y, _c.z, dayF);
    lerpSet(_c, 0.46, 0.55, 0.72, 0.58, 0.68, 0.82, elN);
    lerpSet(U.uHorizonCold.value, 0.014, 0.018, 0.040, _c.x, _c.y, _c.z, dayF);
    lerpSet(_c, 1.16, 0.55, 0.22, 0.92, 0.88, 0.86, sstep(0.2, 0.6, elN));
    lerpSet(U.uHorizonWarm.value, 0.030, 0.020, 0.030, _c.x, _c.y, _c.z, dayF);
    U.uGroundBounce.value.set(0.10, 0.085, 0.07).multiplyScalar(0.12 + 0.88*dayF*(0.4 + 0.6*elN));

    // season curves
    U.uSeasonT.value = season;
    U.uGreen.value  = sstep(0.35, 1.35, season)*(1 - sstep(2.45, 3.05, season));
    U.uAutumn.value = sstep(2.35, 2.95, season)*(1 - sstep(3.55, 3.95, season));
    U.uBloom.value  = 0.35 + 1.15*sstep(0.8, 1.5, season)*(1 - sstep(2.1, 2.7, season));
    U.uSnowUp.value = 560*sstep(0.5, 1.6, season)*(1 - sstep(2.5, 3.5, season));

    exposureBase = (1.15 - 0.24*elN*dayF) + 2.1*(1 - dayF);   // eyes adapt: stop down at noon, open at night
  }

export { WATER_Y, SUN_DIR, SUN_MORN, SUN_EVE, WIND, clamp, lerp, sstep, mulberry32, h2, vnoised, fbmE, ridged, meanderC, halfWidth, terrainH, makeGrid, bakeShadows, gridTexture, U, withU, COMMON, CYCLE };

export function setSeasonClock(sc){ seasonClock = sc; updateDayNight(sc); }

export function getSeasonClock(){ return seasonClock; }

export function advanceSeasonClock(dt){ seasonClock += dt; updateDayNight(seasonClock); }
