/**
 * 渲染层公用的几何小工具（纯函数，不依赖 React / three，可在 Node 里直接测）
 * ---------------------------------------------------------------------------
 * 从 `Stage.tsx` 抽出来：`up` / `Triple3` / 翼角对角镜像 三处被
 * 椽架层与望板层同时使用，抽成模块后几何层可以脱离 R3F 单测（见
 * `scripts/diff/check-wangban-geo.ts`）。
 */

/** Blender 坐标三元组 */
export type Triple3 = [number, number, number];

/** Blender Z-up → three Y-up（x,y,z)_b → (x,z,y)_t */
export const up = (x: number, y: number, z: number): [number, number, number] => [x, z, y];

/**
 * 翼角件的对角镜像（pyd 的 `diagonal_rotation / diagonal_axis / diagonal_location`）。
 *
 * golden 的 `corner_rafter` 每个转角只给 **半边**（13 根，rz 49°~87.5°），
 * 另一半（rz 0°~45°）不是数据里的实体件，而是 Blender 端按 `diagonal_*`
 * 做的一次「绕角点、绕 Z 转 −φ → 沿镜轴翻面 → 转回 +φ」镜像生成的。
 * 验证（diag_probe.py）：φ=45°、C=[14.52,5.72] 时 rz 49~87.5 → 2.5~41，
 * 恰补上另外 45°。此前渲染层只做 X/Y 轴镜像、漏了这一步，每个角就只剩一半。
 *
 * `diagonal_axis=[0,1,0]` 表示翻面轴是 Y：在 XY 平面上把（转后）y 取反。
 */
export function diagMirrorPoint(p: Triple3, c: Triple3, phi: number): Triple3 {
  const dx = p[0] - c[0];
  const dy = p[1] - c[1];
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  // 转 −φ
  const x1 = cos * dx + sin * dy;
  const y1 = -sin * dx + cos * dy;
  // 沿 Y 翻面
  const y2 = -y1;
  // 转回 +φ
  const x3 = cos * x1 - sin * y2;
  const y3 = sin * x1 + cos * y2;
  return [x3 + c[0], y3 + c[1], p[2]];
}

/** 翼角件的对角镜像规格；无 `diagonal_rotation` 时返回 null */
export function diagSpec(it: {
  diagonal_rotation?: number;
  diagonal_location?: Triple3;
}): { c: Triple3; phi: number } | null {
  if (it.diagonal_rotation == null || !it.diagonal_location) return null;
  return { c: it.diagonal_location, phi: it.diagonal_rotation };
}

/**
 * Blender 欧拉 XYZ（`R = Rz·Ry·Rx`）→ 三个基向量。
 *
 * 屋脊件的位置都是用切线标架摆的（`frameAt`），但**套兽不吃切线**：
 * 源码直接给 `taoshouObj.rotation_euler = 子角梁的 rotation_euler`，
 * 即 `[0, ry, π/4]` —— 转角恒 45°、倾角跟角梁。这组欧拉角转成基向量
 * 之后才能喂给 `pushPiece`，否则套兽会歪在戗脊切线上。
 */
export function eulerFrame(e: Triple3): { ex: Triple3; ey: Triple3; ez: Triple3 } {
  const [rx, ry, rz] = e;
  const [cx, sx, cy, sy, cz, sz] = [
    Math.cos(rx),
    Math.sin(rx),
    Math.cos(ry),
    Math.sin(ry),
    Math.cos(rz),
    Math.sin(rz),
  ];
  return {
    ex: [cy * cz, cy * sz, -sy],
    ey: [sx * sy * cz - cx * sz, sx * sy * sz + cx * cz, sx * cy],
    ez: [cx * sy * cz + sx * sz, cx * sy * sz - sx * cz, cx * cy],
  };
}
