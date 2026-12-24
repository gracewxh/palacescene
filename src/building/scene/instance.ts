/**
 * 建筑实例旋转约定（从 Stage.tsx 抽出，供 StageScene 与取景函数共用）
 * ---------------------------------------------------------------------------
 * Blender Rz(rz)·Ry(ry)·Rx(rx) → three Euler。
 * 坐标换轴 (x,y,z)_b → (x,z,y)_t 后，三轴旋转方向随之翻转：
 *   Rx_b → Rx_t(-rx), Ry_b → Rz_t(-ry), Rz_b → Ry_t(-rz)。
 * three 默认欧拉序是 XYZ，因此用四元数按 `Ry(-rz)·Rz(-ry)·Rx(-rx)` 组合。
 */
import { Quaternion, Vector3 } from 'three';

export function instanceQuaternion(rotation: [number, number, number]): Quaternion {
  const [rx, ry, rz] = rotation;
  const q = new Quaternion();
  q.multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -rz));
  q.multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -ry));
  q.multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -rx));
  return q;
}
