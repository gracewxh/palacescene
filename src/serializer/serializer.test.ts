import { describe, expect, it } from 'vitest';
import { DEFAULT_BDATA } from '../building/core/spec';
import type { SceneData } from '../types';
import {
  SceneFormatError,
  createEmptyScene,
  loadScene,
  serializeScene,
  serializeSceneJSON,
  validateProject,
} from './serializer';

/** 覆盖全部实体类型与字段的规范化样例（应原样通过 serializeScene） */
function makeSampleScene(): SceneData {
  return {
    format: 'pascal-editor-project',
    version: 1,
    title: '院落样板',
    WALL_H: 3,
    projectStarted: true,
    envHour: 9.5,
    levels: [
      { id: 1, name: '1 层' },
      { id: 2, name: '2 层' },
      { id: 3, name: '阁楼' },
    ],
    state: { level: 2, snap: 'angles', terrainMode: 'flatten' },
    terrainHeights: [0, 0.5, -0.25, 1.2345],
    terrainMask: 'data:image/png;base64,MASK',
    terrainTex: {
      ground: { name: '草地', data: 'data:image/jpeg;base64,G' },
      road: null,
      water: { name: '水面', data: 'data:image/jpeg;base64,W' },
    },
    customTextures: [
      { id: 'ct1', name: '花砖', data: 'data:image/png;base64,T1' },
      { id: 'ct2', name: '木纹', data: 'data:image/png;base64,T2' },
    ],
    walls: [
      {
        level: 1,
        a: { x: 0, z: 0 },
        b: { x: 6, z: 0 },
        color: 0xdedbd3,
        materialId: 'plaster',
        innerMaterialId: 'custom:ct1',
        innerNrm: { x: 0, z: 1 },
        innerUserSet: true,
        windows: [
          {
            u: 1.2,
            width: 1.4,
            height: 1.5,
            sill: 0.9,
            type: 'casement',
            style: 'grid',
            flip: true,
            open: 0.4,
            openTarget: 1,
            userFrameColor: '#4b4b4b',
            userSashColor: 0x6a6a6a,
          },
          {
            u: 3,
            width: 2,
            height: 1.6,
            sill: 0.5,
            type: 'opening',
            style: 'tall-grid',
            flip: false,
            open: 0,
            openTarget: 0,
            userFrameColor: null,
            userSashColor: null,
          },
        ],
        doors: [
          {
            u: 2.5,
            width: 0.9,
            height: 2.1,
            type: 'barn',
            style: 'modern',
            flip: true,
            open: 0.2,
            openTarget: 0.2,
            userPanelColor: '#8a7f6a',
          },
        ],
      },
    ],
    slabs: [
      {
        level: 1,
        polygonPts: [
          { x: 0, z: 0 },
          { x: 6, z: 0 },
          { x: 6, z: 4 },
          { x: 0, z: 4 },
        ],
        color: 0xffffff,
        materialId: 'wood',
        ceilExists: false,
        ceilColor: 0xf5f5f5,
        ceilMaterialId: 'plaster',
      },
      {
        level: 2,
        polygonPts: [
          { x: 0, z: 0 },
          { x: 3, z: 0 },
          { x: 3, z: 3 },
        ],
        color: 0xdedbd3,
        materialId: 'color:#aabbcc',
        ceilExists: true,
        ceilColor: null,
        ceilMaterialId: null,
      },
    ],
    roofs: [
      {
        level: 1,
        cx: 3,
        cz: 2,
        w: 6,
        d: 4,
        rot: 0.25,
        type: 'gable_hip',
        pitch: 28,
        overhang: 0.5,
        thick: 0.12,
        endStyle: 'span',
        ridge: true,
        gableFill: false,
        materialId: 'tile_red',
        color: 0xaa5533,
        eaveY: 3,
      },
    ],
    trusses: [
      {
        level: 1,
        cx: 3,
        cz: 2,
        w: 6,
        d: 4,
        rot: 0,
        type: 'pyramid',
        pitch: 35,
        overhang: 0.6,
        endStyle: 'flush',
        rafterGap: 0.32,
        beams: false,
        color: null,
        eaveY: 3,
      },
    ],
    stairs: [
      {
        level: 1,
        from: { x: 1, z: 1 },
        to: { x: 3, z: 1 },
        corner: null,
        style: 'straight',
        width: 1,
        steps: 13,
        treadColor: null,
        bodyColor: 0x999999,
        railing: true,
        railingColor: null,
      },
      {
        level: 1,
        from: { x: 4, z: 1 },
        to: { x: 4, z: 3 },
        corner: { x: 4.8, z: 1.6 },
        style: 'L',
        width: 1.1,
        steps: 16,
        treadColor: 0xaa8866,
        bodyColor: null,
        railing: false,
        railingColor: 0x333333,
      },
    ],
    railings: [
      {
        level: 2,
        from: { x: 0, z: 0 },
        to: { x: 6, z: 0 },
        height: 1.1,
        style: 'glass',
        spacing: 1.2,
        color: null,
        baseY: 6.02,
        skipFirstPost: true,
        skipLastPost: false,
      },
    ],
    pillars: [{ level: 1, x: 2.5, z: 2.5, size: 0.3, type: 'round', color: 0xcccccc }],
    trees: [
      { level: 1, x: 5, z: -2, fileName: '默认小树' },
      { level: 2, x: -3, z: 1.5, fileName: '松树.glb' },
    ],
    items: [{ level: 1, x: 2, z: 1.2, ry: 0.785, y: 0.1, scale: 1.25, fileName: '沙发.glb' }],
    city: { fileName: 'city.glb', transform: { scale: 2.5, y: 0.2, x: -10, z: 8 } },
    flora: [
      { type: 'grass', x: 1, y: 0, z: 1, ry: 0.5, s: 1.2, level: 1, fileName: '内置草丛' },
      { type: 'flower', x: 2, y: 0.05, z: 3, ry: 1.5, s: 0.8, level: 2, fileName: '花丛.glb' },
    ],
    buildings: [
      {
        id: 1,
        name: '三间悬山古建',
        b: { ...DEFAULT_BDATA, dg_scale: [0.8, 0.8, 0.8], roof_qiao_point: [1, 2, 3] },
        presetId: 'single',
        instances: null,
        location: [3, 0, -2],
        rotationY: 0.5,
        level: 1,
        decorations: [],
      },
      {
        id: 3,
        name: '组合楼阁',
        b: { ...DEFAULT_BDATA, combo_type: 'combo_main', combo_floor_height: 4.2 },
        presetId: 'chonglou',
        instances: [
          {
            id: 'main',
            name: '主体',
            b: { ...DEFAULT_BDATA, DK: 0.08 },
            netX: [0, 1.2, 2.4],
            netY: [0, 1.4],
            location: [0, 0, 0],
            rotation: [0, 0.25, 0],
            comboType: 'main',
            hiddenIds: 'fang#0/1#1/1,pillar#0/1',
          },
        ],
        location: [-4, 0.2, 6],
        rotationY: 1.25,
        level: 2,
        decorations: [],
      },
    ],
  };
}

/** 旧版 .json 示例：缺 flora / city / customTextures，带 legacy rotY，terrainTex 只有 ground */
function makeLegacyProject(): Record<string, unknown> {
  return {
    format: 'pascal-editor-project',
    version: 1,
    title: '旧版老房子',
    WALL_H: 3,
    projectStarted: true,
    envHour: 8.5,
    levels: [{ id: 1, name: '1 层' }],
    state: { level: 1, snap: 'lines' },
    terrainHeights: [0, 0.123456],
    terrainMask: null,
    terrainTex: { ground: { name: '草地', data: 'data:image/png;base64,AAAA' } },
    walls: [
      {
        level: 1,
        a: { x: 0, z: 0 },
        b: { x: 4, z: 0 },
        color: 16777215,
        materialId: 'brick',
        innerMaterialId: 'plaster',
        innerNrm: null,
        innerUserSet: false,
        windows: [
          {
            u: 2,
            width: 1.2,
            height: 1.4,
            sill: 0.9,
            type: 'casement',
            style: 'grid',
            flip: true,
            open: 0,
            openTarget: 0,
            userFrameColor: '#4b4b4b',
            userSashColor: null,
          },
        ],
        doors: [],
      },
    ],
    slabs: [],
    roofs: [],
    trusses: [],
    stairs: [],
    railings: [],
    pillars: [],
    trees: [],
    items: [{ level: 1, x: 1, z: 2, rotY: 1.5, fileName: '椅子.glb' }],
  };
}

describe('serialize ↔ load 往返', () => {
  it('完整样例：serialize → load → serialize 结果一致', () => {
    const sample = makeSampleScene();

    const first = serializeScene(sample);
    expect(first).toEqual(sample);
    expect(first).not.toBe(sample);

    const loaded = loadScene(first);
    expect(loaded).toEqual(first);
    // 必须是深拷贝：不能与序列化结果共享引用
    expect(loaded).not.toBe(first);
    expect(loaded.walls[0]).not.toBe(first.walls[0]);
    expect(loaded.walls[0].a).not.toBe(first.walls[0].a);
    expect(loaded.terrainTex.ground).not.toBe(first.terrainTex.ground);

    const second = serializeScene(loaded);
    expect(second).toEqual(first);
    // 连字段顺序也保持稳定（写盘文本可逐字节复现）
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });

  it('JSON 文本路径：serializeSceneJSON → loadScene → serializeScene 结果一致', () => {
    const sample = makeSampleScene();
    const compact = serializeSceneJSON(sample);
    const pretty = serializeSceneJSON(sample, true);
    expect(JSON.parse(pretty)).toEqual(JSON.parse(compact));

    const fromText = loadScene(compact);
    expect(fromText).toEqual(serializeScene(sample));
    expect(serializeScene(fromText)).toEqual(serializeScene(sample));
    expect(serializeScene(loadScene(pretty))).toEqual(serializeScene(sample));
  });

  it('createEmptyScene 自身可稳定往返', () => {
    const empty = createEmptyScene();
    expect(serializeScene(empty)).toEqual(empty);
    expect(loadScene(serializeScene(empty))).toEqual(empty);
    expect(serializeScene(loadScene(JSON.stringify(empty)))).toEqual(empty);
    expect(createEmptyScene('  我的家  ').title).toBe('我的家');
  });

  it('loadScene 对入参做深拷贝，修改结果不影响原始数据', () => {
    const sample = makeSampleScene();
    const first = serializeScene(sample);
    const loaded = loadScene(first);
    loaded.walls[0].a.x = 999;
    loaded.levels[1].name = '改名';
    expect(first.walls[0].a.x).toBe(0);
    expect(first.levels[1].name).toBe('2 层');
  });

  it('serializeScene 不修改入参，并规范化脏字段', () => {
    const dirty: SceneData = { ...createEmptyScene(), envHour: 99, title: '  带空格  ' };
    const before = JSON.parse(JSON.stringify(dirty)) as SceneData;
    const out = serializeScene(dirty);
    expect(dirty).toEqual(before);
    expect(out.envHour).toBe(24);
    expect(out.title).toBe('带空格');
  });
});

describe('旧版 .json 兼容', () => {
  it('缺失的新字段补默认、legacy rotY 回退到 ry、高度取 4 位小数', () => {
    const legacy = makeLegacyProject();
    const loaded = loadScene(legacy);

    expect(loaded.format).toBe('pascal-editor-project');
    expect(loaded.version).toBe(1);
    expect(loaded.title).toBe('旧版老房子');
    expect(loaded.WALL_H).toBe(3);
    expect(loaded.projectStarted).toBe(true);
    expect(loaded.envHour).toBe(8.5);
    expect(loaded.terrainHeights).toEqual([0, 0.1235]);
    expect(loaded.state).toEqual({ level: 1, snap: 'lines', terrainMode: 'raise' });
    expect(loaded.terrainTex.ground).toEqual({
      name: '草地',
      data: 'data:image/png;base64,AAAA',
    });
    expect(loaded.terrainTex.road).toBeNull();
    expect(loaded.terrainTex.water).toBeNull();
    expect(loaded.customTextures).toEqual([]);
    expect(loaded.city).toBeNull();
    expect(loaded.flora).toEqual([]);
    expect(loaded.items).toEqual([
      { level: 1, x: 1, z: 2, ry: 1.5, y: 0, scale: 1, fileName: '椅子.glb' },
    ]);
    expect(loaded.walls[0].windows[0].userFrameColor).toBe('#4b4b4b');

    // 旧档读入后规范化再写盘，再读一次保持稳定
    const once = serializeScene(loaded);
    const twice = serializeScene(loadScene(JSON.stringify(once)));
    expect(twice).toEqual(once);
    expect(JSON.stringify(twice)).toBe(JSON.stringify(once));
  });

  it('早期极简存档（只有 format / version / title / levels）可读', () => {
    const loaded = loadScene(
      JSON.stringify({
        format: 'pascal-editor-project',
        version: 1,
        title: '远古项目',
        levels: [{ id: 1, name: '1 层' }],
      }),
    );
    expect(loaded.WALL_H).toBe(2.5);
    expect(loaded.projectStarted).toBe(false);
    expect(loaded.envHour).toBe(12);
    expect(loaded.state).toEqual({ level: 1, snap: 'grid', terrainMode: 'raise' });
    expect(loaded.terrainHeights).toEqual([]);
    expect(loaded.terrainMask).toBeNull();
    expect(loaded.walls).toEqual([]);
    expect(loaded.slabs).toEqual([]);
    expect(loaded.items).toEqual([]);
    expect(loaded.city).toBeNull();
    expect(loaded.flora).toEqual([]);
    expect(serializeScene(loadScene(serializeScene(loaded)))).toEqual(serializeScene(loaded));
  });
});

describe('字段规范化细则', () => {
  const base = (): Record<string, unknown> => ({
    format: 'pascal-editor-project',
    version: 1,
    title: '细则',
    levels: [{ id: 1, name: '1 层' }],
  });

  it('envHour 限幅到 0 ~ 24 并保留 2 位小数', () => {
    expect(loadScene({ ...base(), envHour: 30 }).envHour).toBe(24);
    expect(loadScene({ ...base(), envHour: -5 }).envHour).toBe(0);
    expect(loadScene({ ...base(), envHour: Number.NaN }).envHour).toBe(12);
    expect(loadScene({ ...base(), envHour: 6.666 }).envHour).toBe(6.67);
    expect(loadScene({ ...base(), envHour: 'noon' }).envHour).toBe(12);
  });

  it('枚举非法值回退默认，缺省字段补齐', () => {
    const loaded = loadScene({
      ...base(),
      WALL_H: 4,
      walls: [
        {
          level: 2,
          a: { x: 0, z: 0 },
          b: { x: 3, z: 0 },
          windows: [{ type: 'unknown-type', style: 'bogus' }],
          doors: [{ type: 'bogus-door', style: 'bogus-style' }],
        },
      ],
      roofs: [{ level: 2, cx: 1, cz: 1, type: 'dome', materialId: 'gold', ridge: false }],
      trusses: [{ level: 2, cx: 1, cz: 1 }],
      stairs: [{ level: 1, from: { x: 0, z: 0 }, to: { x: 2, z: 0 }, style: 'spiral' }],
      railings: [{ level: 2, from: { x: 0, z: 0 }, to: { x: 2, z: 0 }, style: 'wood' }],
      pillars: [{ level: 1, x: 1, z: 1, type: 'hex' }],
      items: [{ level: 1, x: 1, z: 1, scale: -2 }],
      trees: [{ level: 1, x: 1, z: 1 }],
    });

    const win = loaded.walls[0].windows[0];
    expect(win.type).toBe('casement');
    expect(win.style).toBe('single');
    expect(win.width).toBe(1.5);
    expect(win.sill).toBe(0.9);
    expect(win.userFrameColor).toBeNull();

    const door = loaded.walls[0].doors[0];
    expect(door.type).toBe('hinged');
    expect(door.style).toBe('panel');
    expect(door.width).toBe(0.9);
    expect(door.height).toBe(2.1);

    expect(loaded.walls[0].materialId).toBe('plaster');
    expect(loaded.walls[0].innerMaterialId).toBe('plaster');
    expect(loaded.walls[0].innerNrm).toBeNull();
    expect(loaded.walls[0].innerUserSet).toBe(false);

    const roof = loaded.roofs[0];
    expect(roof.type).toBe('gable');
    expect(roof.materialId).toBe('tile');
    expect(roof.endStyle).toBe('flush');
    expect(roof.pitch).toBe(30);
    expect(roof.overhang).toBe(0.5);
    expect(roof.thick).toBe(0.12);
    expect(roof.ridge).toBe(false);
    expect(roof.gableFill).toBe(true);
    expect(roof.eaveY).toBe(8); // level 2 × WALL_H 4 = 层顶标高
    expect(roof.color).toBeNull();

    const truss = loaded.trusses[0];
    expect(truss.type).toBe('gable');
    expect(truss.endStyle).toBe('span');
    expect(truss.rafterGap).toBe(0.32);
    expect(truss.beams).toBe(true);
    expect(truss.eaveY).toBe(8);

    const stair = loaded.stairs[0];
    expect(stair.style).toBe('straight');
    expect(stair.width).toBe(1);
    expect(stair.steps).toBe(13);
    expect(stair.railing).toBe(true);
    expect(stair.corner).toBeNull();
    expect(stair.treadColor).toBeNull();

    const railing = loaded.railings[0];
    expect(railing.style).toBe('rail');
    expect(railing.height).toBe(1.1);
    expect(railing.spacing).toBe(1.2);
    expect(railing.baseY).toBe(4.02); // (2 - 1) × 4 + 0.02
    expect(railing.skipFirstPost).toBe(false);
    expect(railing.skipLastPost).toBe(false);

    const pillar = loaded.pillars[0];
    expect(pillar.type).toBe('square');
    expect(pillar.size).toBe(0.2);
    expect(pillar.color).toBeNull();

    expect(loaded.items[0]).toEqual({
      level: 1,
      x: 1,
      z: 1,
      ry: 0,
      y: 0,
      scale: 1,
      fileName: '家具',
    });
    expect(loaded.trees[0].fileName).toBe('默认小树');
  });

  it('城市场景变换限幅；无文件名视为空', () => {
    const withCity = loadScene({
      ...base(),
      city: { fileName: 'city.glb', transform: { scale: 99, x: 1 } },
    });
    expect(withCity.city).toEqual({
      fileName: 'city.glb',
      transform: { scale: 5, y: 0, x: 1, z: 0 },
    });
    expect(
      loadScene({ ...base(), city: { fileName: 'c.glb', transform: { scale: 0.01 } } }).city
        ?.transform.scale,
    ).toBe(0.1);
    expect(loadScene({ ...base(), city: { fileName: '' } }).city).toBeNull();
    expect(loadScene({ ...base(), city: null }).city).toBeNull();
  });

  it('自定义贴图：缺 data 忽略、重复 id 只留第一份；花草未知类型忽略', () => {
    const loaded = loadScene({
      ...base(),
      customTextures: [
        { id: 'ct1', name: '砖', data: 'data:image/png;base64,1' },
        { id: 'ct1', name: '重复', data: 'data:image/png;base64,2' },
        { id: 'ct2', name: '没数据' },
        { id: '', name: '没 id', data: 'data:image/png;base64,3' },
      ],
      flora: [
        { type: 'grass', x: 1, z: 2, s: 0, level: 2 },
        { type: 'tree', x: 0, z: 0 },
        { type: 'flower', x: 3, z: 4, fileName: '花.glb' },
      ],
    });
    expect(loaded.customTextures).toEqual([
      { id: 'ct1', name: '砖', data: 'data:image/png;base64,1' },
    ]);
    expect(loaded.flora).toEqual([
      { type: 'grass', x: 1, y: 0, z: 2, ry: 0, s: 1, level: 2, fileName: '内置草丛' },
      { type: 'flower', x: 3, y: 0, z: 4, ry: 0, s: 1, level: 1, fileName: '花.glb' },
    ]);
  });

  it('地形贴图缺 data 时回退 null，缺 name 时补默认名称', () => {
    const loaded = loadScene({
      ...base(),
      terrainTex: {
        ground: { data: 'data:image/png;base64,G' },
        road: { name: '无数据' },
        water: null,
      },
    });
    expect(loaded.terrainTex.ground).toEqual({
      name: '基础地面贴图',
      data: 'data:image/png;base64,G',
    });
    expect(loaded.terrainTex.road).toBeNull();
    expect(loaded.terrainTex.water).toBeNull();
  });
});

describe('validateProject 与错误处理', () => {
  it('合法项目（含旧版 .json）通过校验', () => {
    expect(validateProject(makeSampleScene())).toBe(true);
    expect(validateProject(makeLegacyProject())).toBe(true);
    expect(validateProject(createEmptyScene())).toBe(true);
  });

  it('格式 / 版本不符或结构损坏时拒绝', () => {
    const valid = {
      format: 'pascal-editor-project',
      version: 1,
      title: 'x',
      levels: [{ id: 1, name: '1 层' }],
    };
    expect(validateProject({ ...valid, format: 'other-app' })).toBe(false);
    expect(validateProject({ ...valid, version: 2 })).toBe(false);
    expect(validateProject({ ...valid, version: 0 })).toBe(false);
    expect(validateProject({ ...valid, version: 1.5 })).toBe(false);
    expect(validateProject({ ...valid, version: '1' })).toBe(false);
    expect(validateProject({ format: valid.format, title: 'x', levels: valid.levels })).toBe(false);
    expect(validateProject(JSON.stringify(valid))).toBe(false);
    expect(validateProject(null)).toBe(false);
    expect(validateProject([])).toBe(false);
    expect(validateProject({ ...valid, levels: [] })).toBe(false);
    expect(
      validateProject({
        ...valid,
        levels: [
          { id: 1, name: '1 层' },
          { id: 1, name: '重复' },
        ],
      }),
    ).toBe(false);
    expect(validateProject({ ...valid, walls: 'oops' })).toBe(false);
    expect(validateProject({ ...valid, walls: [{ level: 1, a: { x: 0, z: 0 } }] })).toBe(false);
    expect(
      validateProject({
        ...valid,
        slabs: [
          {
            level: 1,
            polygonPts: [
              { x: 0, z: 0 },
              { x: 1, z: 0 },
            ],
          },
        ],
      }),
    ).toBe(false);
    expect(validateProject({ ...valid, terrainHeights: [0, 'high'] })).toBe(false);
    expect(validateProject({ ...valid, pillars: [{ level: 1, x: 0, z: Number.NaN }] })).toBe(false);
  });

  it('loadScene 对结构错误抛出 SceneFormatError', () => {
    const valid = {
      format: 'pascal-editor-project',
      version: 1,
      title: 'x',
      levels: [{ id: 1, name: '1 层' }],
    };
    expect(() => loadScene('{ not json')).toThrow(SceneFormatError);
    expect(() => loadScene(null)).toThrow(SceneFormatError);
    expect(() => loadScene({ ...valid, format: 'other-app' })).toThrow(SceneFormatError);
    expect(() => loadScene({ ...valid, version: 2 })).toThrow(/版本过新/);
    expect(() => loadScene({ format: valid.format, version: 1, levels: [] })).toThrow(
      SceneFormatError,
    );
    expect(() => loadScene({ ...valid, walls: {} })).toThrow(SceneFormatError);
  });
});
