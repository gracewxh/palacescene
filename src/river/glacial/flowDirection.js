/**
 * 水流方向参数：原版 waterFrag 的波纹 / 焦散 / 泡沫 / 急流梯度默认沿 -X 流动。
 * 这里只对水面着色器做流向旋转注入，保持 ./shaders.js 字节级一致；
 * flowDirection = 0 时旋转矩阵为单位阵，与原版效果完全等价。
 */
import * as THREE from 'three';

const FLOW_DECL = `
uniform vec2 uFlowDir;
vec2 flowShift(vec2 v){
  vec2 f = normalize(uFlowDir);
  float c = -f.x;
  float s = -f.y;
  return vec2(c*v.x - s*v.y, s*v.x + c*v.y);
}
`;

const FLOW_REPLACEMENTS = [
  ['vec2(-t*1.35, t*0.18)', 'flowShift(vec2(-t*1.35, t*0.18))'],
  ['vec2(-t*2.30, -t*0.32)', 'flowShift(vec2(-t*2.30, -t*0.32))'],
  ['vec2(-t*3.60, t*0.55)', 'flowShift(vec2(-t*3.60, t*0.55))'],
  ['vec2(-t*5.20, t*0.90)', 'flowShift(vec2(-t*5.20, t*0.90))'],
  ['vec2(-t*0.50, 0.0)', 'flowShift(vec2(-t*0.50, 0.0))'],
  ['groundH(p + vec2(2.0, 0.0))', 'groundH(p + flowShift(vec2(2.0, 0.0)))'],
  ['groundH(p - vec2(2.0, 0.0))', 'groundH(p - flowShift(vec2(2.0, 0.0)))'],
  ['vec2(-t*0.9, t*0.25)', 'flowShift(vec2(-t*0.9, t*0.25))'],
  ['vec2(-t*1.3, -t*0.30)', 'flowShift(vec2(-t*1.3, -t*0.30))'],
  ['p.x*0.35 + t*1.2', 'dot(p, -normalize(uFlowDir))*0.35 + t*1.2'],
  ['p.x*0.10 + t*0.55', 'dot(p, -normalize(uFlowDir))*0.10 + t*0.55'],
  ['p.x*0.7 + t*2.8', 'dot(p, -normalize(uFlowDir))*0.7 + t*2.8'],
];

/** 角度（度）→ 世界 XZ 平面流向向量；0° 为原版的 -X 方向 */
export function flowDirFromAngle(deg = 0) {
  const a = (Number(deg) || 0) * Math.PI / 180;
  return new THREE.Vector2(-Math.cos(a), Math.sin(a));
}

/** 在原版 waterFrag 上注入流向旋转；任一锚点缺失即报错，避免静默失效 */
export function waterFragWithFlow(src) {
  let out = FLOW_DECL + src;
  for (const [from, to] of FLOW_REPLACEMENTS) {
    if (!out.includes(from)) throw new Error(`waterFrag 流向注入失败：未找到 ${from}`);
    out = out.split(from).join(to);
  }
  return out;
}
