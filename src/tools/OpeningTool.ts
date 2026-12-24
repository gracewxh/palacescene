/**
 * 门窗开洞工具基类（OpeningTool）：
 * 点击当前层墙面 → 沿墙方向计算偏移 u → sceneStore 校验重叠 / 夹紧 → CSG 切洞 + 生成门窗对象 → 选中并落一步历史。
 *
 * 窗户（WindowTool）与门（DoorTool）只在默认类型 / 文案上不同。
 */
import * as THREE from 'three';
import { BaseTool } from './BaseTool';
import type { ToolPointerEvent } from './types';
import { raycastWallAt } from './raycast';
import { useEditorStore } from '../store/useEditorStore';
import { useSceneStore } from '../scene/sceneStore';
import { pushHistory } from '../history/historyStore';
import { WALL_T } from '../builders/wallBuilder';
import { levelBaseY, resolveWallHeight } from '../builders/shared';

/** 门窗幽灵预览配色（与原版一致：可放置橙色 / 与已有洞口重叠红色） */
const PREVIEW_OK_COLOR = 0xf59e0b;
const PREVIEW_BLOCKED_COLOR = 0xe5484d;
/** 洞口之间最小间隙（与 sceneStore.openingOverlaps 的 OPENING_GAP 一致） */
const OPENING_GAP = 0.04;
const PREVIEW_BOX_DEPTH = WALL_T + 0.4;

interface OpeningGhost {
  mesh: THREE.Mesh;
  boxGeo: THREE.BoxGeometry;
  edgeGeo: THREE.EdgesGeometry;
  material: THREE.MeshBasicMaterial;
  edgeMaterial: THREE.LineBasicMaterial;
}

export abstract class OpeningTool extends BaseTool {
  /** 'window' | 'door' */
  protected abstract readonly openingKind: 'window' | 'door';
  protected abstract readonly openingName: string;
  protected readonly cursor = 'crosshair';

  /** 悬停幽灵框：单位盒（1×1×(WALL_T+0.4)），按洞口宽 / 高缩放并贴合墙面朝向 */
  private ghost: OpeningGhost | null = null;

  protected override onDeactivate(): void {
    this.removeGhost();
    this.endPointer();
  }

  dispose(): void {
    this.removeGhost();
    super.dispose();
  }

  onPointerDown(event: ToolPointerEvent): void {
    if (event.button !== undefined && event.button !== 0) return;
    this.beginPointer(event);
  }

  onPointerMove(event: ToolPointerEvent): void {
    // 悬停预览（对应原版 updateWindowPreview / updateDoorPreview）：
    // 命中墙面 → 按洞口宽高 clamp 到墙上、检测与已有洞口重叠 → 橙色 / 红色幽灵框
    if (!this.ctx) return;
    const hit = raycastWallAt(this.ctx, event);
    if (!hit) {
      this.hideGhost();
      return;
    }
    const ed = useEditorStore.getState();
    const opts = ed.toolOptions;
    const wall = useSceneStore.getState().walls.find((w) => w.id === hit.wallId);
    if (!wall) {
      this.hideGhost();
      return;
    }
    const len = Math.hypot(wall.b.x - wall.a.x, wall.b.z - wall.a.z);
    const isWindow = this.openingKind === 'window';
    const minLen = isWindow ? 0.7 : 1.2; // 短墙不给预览
    if (len < minLen) {
      this.hideGhost();
      return;
    }
    const width = Math.min(isWindow ? opts.windowWidth : opts.doorWidth, Math.max(0.2, len - 0.3));
    const height = isWindow ? opts.windowHeight : opts.doorHeight;
    const sill = isWindow ? opts.windowSill : 0;
    const half = width / 2 + 0.05;
    const u = THREE.MathUtils.clamp(hit.u, half, Math.max(half + 0.01, len - half));

    // 与已有门窗洞口重叠检测（留 4cm 间隙）
    let blocked = false;
    const lo = u - width / 2;
    const hi = u + width / 2;
    for (const it of [...wall.windows, ...wall.doors]) {
      const iLo = it.u - it.width / 2;
      const iHi = it.u + it.width / 2;
      if (lo < iHi - OPENING_GAP && hi > iLo + OPENING_GAP) {
        blocked = true;
        break;
      }
    }

    const dirX = len > 1e-9 ? (wall.b.x - wall.a.x) / len : 1;
    const dirZ = len > 1e-9 ? (wall.b.z - wall.a.z) / len : 0;
    const wallH = resolveWallHeight();
    const px = wall.a.x + dirX * u;
    const pz = wall.a.z + dirZ * u;
    const py = levelBaseY(wall.level, wallH) + 0.02 + sill + height / 2;
    // 与原版 windowMatrix / doorMatrix 相同的绕 Y 朝向角
    const rotY = Math.atan2(-dirZ, dirX);

    const ghost = this.ensureGhost();
    ghost.mesh.position.set(px, py, pz);
    ghost.mesh.rotation.set(0, rotY, 0);
    ghost.mesh.scale.set(width, height, 1);
    ghost.mesh.visible = true;
    const color = blocked ? PREVIEW_BLOCKED_COLOR : PREVIEW_OK_COLOR;
    ghost.material.color.setHex(color);
    ghost.edgeMaterial.color.setHex(color);
  }

  override onPointerLeave(): void {
    this.hideGhost();
  }

  private ensureGhost(): OpeningGhost {
    if (this.ghost) return this.ghost;
    const boxGeo = new THREE.BoxGeometry(1, 1, PREVIEW_BOX_DEPTH);
    const edgeGeo = new THREE.EdgesGeometry(boxGeo);
    const material = new THREE.MeshBasicMaterial({
      color: PREVIEW_OK_COLOR,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
    });
    const edgeMaterial = new THREE.LineBasicMaterial({ color: PREVIEW_OK_COLOR });
    const mesh = new THREE.Mesh(boxGeo, material);
    mesh.name = 'opening-preview';
    mesh.add(new THREE.LineSegments(edgeGeo, edgeMaterial));
    mesh.visible = false;
    mesh.renderOrder = 2;
    this.ctx?.scene.add(mesh);
    this.ghost = { mesh, boxGeo, edgeGeo, material, edgeMaterial };
    return this.ghost;
  }

  private hideGhost(): void {
    if (this.ghost) this.ghost.mesh.visible = false;
  }

  private removeGhost(): void {
    const ghost = this.ghost;
    this.ghost = null;
    if (!ghost) return;
    this.ctx?.scene.remove(ghost.mesh);
    ghost.boxGeo.dispose();
    ghost.edgeGeo.dispose();
    ghost.material.dispose();
    ghost.edgeMaterial.dispose();
  }

  onPointerUp(event: ToolPointerEvent): void {
    const click = this.isClick(event);
    this.endPointer();
    if (!click || !this.ctx) return;

    const hit = raycastWallAt(this.ctx, event);
    if (!hit) return;
    const store = useSceneStore.getState();
    const rec =
      this.openingKind === 'window'
        ? store.placeWindowOnWall(hit.wallId, hit.u)
        : store.placeDoorOnWall(hit.wallId, hit.u);
    if (!rec) return; // 墙太短 / 洞口重叠：store 拒绝放置

    const ed = useEditorStore.getState();
    ed.setSelection({ kind: this.openingKind, id: rec.id });
    pushHistory(this.openingKind === 'window' ? '放窗户' : '放门');
  }
}
