/**
 * 古建装修工具单测：点额枋 / 点两柱 / 点已有装修 / 非法开间 / ESC
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { BuildingDecorTool } from './BuildingDecorTool';
import type { ToolContext, ToolPointerEvent } from './types';
import { buildingStageRegistry } from '../building/buildingStageRegistry';
import { useSceneStore } from '../scene/sceneStore';
import { useEditorStore } from '../store/useEditorStore';
import { DEFAULT_BDATA } from '../building/core/spec';
import type { BuildingRec } from '../building/types';

const W = 800;
const H = 600;

let scene: THREE.Scene;
let camera: THREE.PerspectiveCamera;
let tool: BuildingDecorTool;
let ctx: ToolContext;
let rec: BuildingRec;
let hints: string[];

const mesh = (name: string, x: number, y: number): THREE.Mesh => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), new THREE.MeshBasicMaterial());
  m.name = name;
  m.position.set(x, y, 0);
  return m;
};

function clientAt(x: number, y: number, z = 0): ToolPointerEvent {
  const v = new THREE.Vector3(x, y, z).project(camera);
  return {
    clientX: (v.x * 0.5 + 0.5) * W,
    clientY: (-v.y * 0.5 + 0.5) * H,
    button: 0,
    preventDefault: () => undefined,
  };
}

function click(x: number, y: number): void {
  const event = clientAt(x, y);
  tool.onPointerDown(event);
  tool.onPointerUp(event);
}

beforeEach(() => {
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(55, W / H, 0.1, 600);
  camera.position.set(0, 14, 14);
  camera.lookAt(0, 1.5, 0);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  hints = [];
  ctx = {
    scene,
    camera,
    canvas: {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: W, height: H }),
    } as unknown as HTMLCanvasElement,
    setHint: (text: string) => hints.push(text),
    setCursor: () => undefined,
  };
  tool = new BuildingDecorTool();
  tool.activate(ctx);

  rec = {
    id: 31,
    name: '测试古建',
    b: { ...DEFAULT_BDATA, is_showWalls: true },
    presetId: 'single',
    instances: null,
    location: [0, 0, 0],
    rotationY: 0,
    level: 1,
    decorations: [],
  };
  useSceneStore.setState({ buildings: [rec] });
  useEditorStore.setState({
    level: 1,
    decorType: 'geshan',
    selectedDecorId: null,
    selection: null,
  });

  const root = new THREE.Group();
  root.name = `building.${rec.id}`;
  root.userData.buildingId = rec.id;
  const instRoot = new THREE.Group();
  instRoot.userData.instanceId = 'main';
  root.add(instRoot);
  instRoot.add(mesh('fang.efang.1/0#2/0', 1.32, 3.7));
  for (const id of ['1/0', '2/0']) {
    const pillar = new THREE.Group();
    pillar.name = `pillar.${id}`;
    pillar.userData.acaPick = true;
    pillar.add(mesh('', id === '1/0' ? 0 : 2.64, 1.6));
    instRoot.add(pillar);
  }
  const decor = new THREE.Group();
  decor.name = 'decor.wall.0/0#1/0';
  decor.userData = { decorId: 'decor.main.wall.0/0#1/0', bayId: '0/0#1/0', acaPick: true };
  decor.add(mesh('', -2.64, 1.2));
  instRoot.add(decor);
  scene.add(root);
  buildingStageRegistry.registerRoot(rec.id, root);
});

afterEach(() => {
  tool.deactivate();
  buildingStageRegistry.unregisterRoot(rec.id);
  useSceneStore.setState({ buildings: [] });
});

describe('BuildingDecorTool', () => {
  it('点额枋按当前类型写入一条装修并选中', () => {
    click(1.32, 3.7);
    const decor = useSceneStore.getState().buildings[0].decorations;
    expect(decor).toHaveLength(1);
    expect(decor[0]).toMatchObject({
      type: 'geshan',
      bayId: '1/0#2/0',
      instanceId: 'main',
    });
    expect(useEditorStore.getState().selectedDecorId).toBe(decor[0].id);
  });

  it('点两根相邻柱拼成柱对（顺序无关）', () => {
    const first = clientAt(2.64, 1.6);
    tool.onPointerDown(first);
    tool.onPointerUp(first);
    expect(hints.at(-1)).toContain('第一根柱');
    click(0, 1.6);
    const decor = useSceneStore.getState().buildings[0].decorations;
    expect(decor).toHaveLength(1);
    expect(decor[0].bayId).toBe('1/0#2/0');
  });

  it('点已有装修只选中，不新增', () => {
    click(-2.64, 1.2);
    expect(useSceneStore.getState().buildings[0].decorations).toHaveLength(0);
    expect(useEditorStore.getState().selectedDecorId).toBe('decor.main.wall.0/0#1/0');
  });

  it('ESC 取消第一根柱的待选状态', () => {
    const first = clientAt(2.64, 1.6);
    tool.onPointerDown(first);
    tool.onPointerUp(first);
    expect(tool.onKeyDown({ key: 'Escape' })).toBe(true);
    click(0, 1.6);
    expect(useSceneStore.getState().buildings[0].decorations).toHaveLength(0);
    expect(hints.at(-1)).toContain('第一根柱');
  });

  it('非法开间（越界柱位）不写入', () => {
    const root = buildingStageRegistry.getRoot(rec.id)!;
    const bad = new THREE.Group();
    bad.name = 'pillar.9/9';
    bad.userData.acaPick = true;
    bad.add(mesh('', 5, 1.6));
    root.add(bad);
    click(5, 1.6);
    click(0, 1.6);
    expect(useSceneStore.getState().buildings[0].decorations).toHaveLength(0);
    expect(hints.at(-1)).toContain('无效开间');
  });
});
