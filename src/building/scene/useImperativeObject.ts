/**
 * 命令式对象挂载 hook（阶段 2 过渡层，从 ImperativeNodes.tsx 拆出以避开 Fast Refresh 规则）
 * ---------------------------------------------------------------------------
 * 承担原 `useFieldMemo + memo` 的职责：
 *   · deps（SPEC_DEPS 字段值 + 柱网 / 序号）不变 → 复用同一 Object3D；
 *   · deps 变化 / 卸载 → 释放上一棵对象树（几何 / 材质 / 实例缓冲）。
 */
import { useEffect, useMemo } from 'react';
import type { Object3D } from 'three';
import type { BData } from '../core/spec';
import { disposeBuiltObject } from './builders';

/** 取 SPEC_DEPS 指定键的字段值（作为依赖数组展开） */
export function fieldValues(b: BData, keys: readonly (keyof BData)[] | undefined): unknown[] {
  return (keys ?? []).map((key) => b[key]);
}

/** 构建命令式对象并在 deps 变化 / 卸载时释放旧对象 */
export function useImperativeObject(build: () => Object3D, deps: readonly unknown[]): Object3D {
  // deps 长度由 SPEC_DEPS 常量表固定（或由柱网是否缺省决定），React 只比较元素值
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const object = useMemo(build, deps);
  useEffect(() => () => disposeBuiltObject(object), [object]);
  return object;
}
