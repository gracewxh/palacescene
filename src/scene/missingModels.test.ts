/**
 * 缺失本地模型检测（第 7 步 · 7）纯函数测试：
 * - 默认占位模型名（默认小树 / 内置草丛 / 内置花朵 / 家具）不算缺失；
 * - 非默认文件名且本次会话未注册模型 → 缺失并去重；
 * - 城市有文件名即缺失（模型本体不入档）；顺序按 树 → 花草 → 家具 → 城市。
 */
import { describe, expect, it } from 'vitest';
import { collectMissingModels, defaultModelName } from './missingModels';
import { FLORA_DEFAULT_FILE, ITEM_DEFAULT_FILE, TREE_DEFAULT_FILE } from '../serializer/defaults';

describe('collectMissingModels（缺失模型清单）', () => {
  it('默认模型名统一映射到内置低模', () => {
    expect(defaultModelName('tree')).toBe(TREE_DEFAULT_FILE);
    expect(defaultModelName('grass')).toBe(FLORA_DEFAULT_FILE.grass);
    expect(defaultModelName('flower')).toBe(FLORA_DEFAULT_FILE.flower);
    expect(defaultModelName('item')).toBe(ITEM_DEFAULT_FILE);
  });

  it('空场景 / 全部用默认模型 → 没有缺失', () => {
    expect(
      collectMissingModels({ trees: [], flora: [], items: [], cityFileName: null, models: {} }),
    ).toEqual([]);
    expect(
      collectMissingModels({
        trees: [{ fileName: TREE_DEFAULT_FILE }, { fileName: '' }],
        flora: [
          { type: 'grass', fileName: FLORA_DEFAULT_FILE.grass },
          { type: 'flower', fileName: FLORA_DEFAULT_FILE.flower },
        ],
        items: [{ fileName: ITEM_DEFAULT_FILE }],
        cityFileName: null,
        models: {},
      }),
    ).toEqual([]);
  });

  it('非默认文件名且未注册 → 进入缺失清单（去重、保序）', () => {
    const missing = collectMissingModels({
      trees: [{ fileName: 'oak.glb' }, { fileName: 'oak.glb' }],
      flora: [
        { type: 'grass', fileName: 'fern.glb' },
        { type: 'flower', fileName: 'rose.glb' },
        { type: 'grass', fileName: '' },
      ],
      items: [{ fileName: 'sofa.glb' }],
      cityFileName: 'city.glb',
      models: {},
    });
    expect(missing).toEqual(['oak.glb', 'fern.glb', 'rose.glb', 'sofa.glb', 'city.glb']);
  });

  it('本次会话已注册的模型不算缺失；城市文件名与模型同名也只记一次', () => {
    const missing = collectMissingModels({
      trees: [{ fileName: 'oak.glb' }, { fileName: 'pine.glb' }],
      flora: [{ type: 'flower', fileName: 'rose.glb' }],
      items: [{ fileName: 'sofa.glb' }, { fileName: 'table.glb' }],
      cityFileName: 'city.glb',
      models: {
        'oak.glb': {},
        'rose.glb': {},
        'sofa.glb': {},
        'city.glb': {},
      },
    });
    // 已注册的不缺；city 仍然按存档记录进入清单（读档时城市模型不会自动加载）
    expect(missing).toEqual(['pine.glb', 'table.glb', 'city.glb']);
  });

  it('家具默认名为空串时按内置默认处理', () => {
    expect(
      collectMissingModels({
        trees: [],
        flora: [],
        items: [{ fileName: '' }],
        cityFileName: '',
        models: {},
      }),
    ).toEqual([]);
  });
});
