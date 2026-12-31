/**
 * 检查器（Inspector）：按 selection 类型切换编辑器。
 * - 窗户 / 门 / 楼梯 / 栏杆 / 支柱 / 树 / 家具 / 墙 / 楼板 / 屋顶 / 屋架；
 * - 所有控件调用 sceneStore.update* 局部更新并重建对象，历史用 scheduleCommit（拖动合并一步）或 pushHistory（按钮一步）；
 * - 组件使用 React.memo，选中实体与材质显示信息用 useMemo 派生，避免无关重渲染。
 */
import { memo, useMemo, useRef, type ChangeEvent, type ReactNode } from 'react';
import common from './panels.module.css';
import styles from './Inspector.module.css';
import PanelHead from './PanelHead';
import {
  DOOR_COLORS,
  DOOR_STYLE_LABELS,
  DOOR_TYPE_LABELS,
  MATERIAL_PRESET_OPTIONS,
  PILLAR_COLORS,
  PILLAR_TYPE_LABELS,
  RAILING_COLORS,
  RAILING_STYLE_LABELS,
  ROOF_MATERIAL_OPTIONS,
  STAIR_BODY_COLORS,
  STAIR_RAILING_COLORS,
  STAIR_STYLE_LABELS,
  STAIR_TREAD_COLORS,
  SURFACE_COLORS,
  WINDOW_COLORS,
  WINDOW_STYLE_LABELS,
  WINDOW_TYPE_LABELS,
  hexToNumber,
  numberToHex,
} from './labels';
import {
  DOOR_STYLES,
  DOOR_TYPES,
  PILLAR_TYPES,
  RAILING_STYLES,
  ROOF_TYPE_LABELS,
  ROOF_TYPES,
  STAIR_STYLES,
  WINDOW_STYLES,
  WINDOW_TYPES,
  type DoorStyle,
  type DoorType,
  type EndStyle,
  type PillarType,
  type RailingStyle,
  type RoofMaterialId,
  type RoofType,
  type StairStyle,
  type WindowStyle,
  type WindowType,
} from '../types';
import { pushHistory, scheduleCommit } from '../history/historyStore';
import {
  useSceneStore,
  type DoorRec,
  type ItemRec,
  type PillarRec,
  type RailingRec,
  type RoofRec,
  type SlabRec,
  type StairRec,
  type TreeRec,
  type TrussRec,
  type WallRec,
  type WindowRec,
} from '../scene/sceneStore';
import { useEditorStore } from '../store/useEditorStore';
import { useUiStore } from './uiStore';
import { readImageDataUrl } from './files';
import { CUSTOM_TEX_FALLBACK_COLOR, PAINT_PRESETS, makeCustomTextureId } from '../tools/paintSpecs';
import type { CustomTexture, Selection } from '../types';
import type { BuildingRec } from '../building/types';
import { BuildingEditor } from './BuildingEditor';
import WaterEditor from './WaterEditor';
import { useWaterStore } from '../pascalWater/waterStore';
import { useRiverSculptStore } from '../river/sculptSession';

/* =========================================================
   通用小组件与派生辅助
   ========================================================= */

interface RowProps {
  label: string;
  children: ReactNode;
  title?: string;
}

function Row({ label, children, title }: RowProps): JSX.Element {
  return (
    <div className={styles.row} title={title}>
      <label>{label}</label>
      {children}
    </div>
  );
}

interface RangeRowProps {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  display: string;
  title?: string;
  onChange: (value: number) => void;
}

function RangeRow({
  label,
  min,
  max,
  step,
  value,
  display,
  title,
  onChange,
}: RangeRowProps): JSX.Element {
  return (
    <div className={styles.row} title={title}>
      <label>{label}</label>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <span className={styles.val}>{display}</span>
    </div>
  );
}

interface SelectOption<T extends string> {
  value: T;
  label: string;
}

interface SelectRowProps<T extends string> {
  label: string;
  value: T;
  options: readonly SelectOption<T>[];
  onChange: (value: T) => void;
}

function SelectRow<T extends string>({
  label,
  value,
  options,
  onChange,
}: SelectRowProps<T>): JSX.Element {
  return (
    <div className={styles.row}>
      <label>{label}</label>
      <select
        className={styles.full}
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value as T)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

interface SwatchesProps {
  colors: readonly string[];
  current: string | null;
  onPick: (hex: string) => void;
}

function Swatches({ colors, current, onPick }: SwatchesProps): JSX.Element {
  return (
    <div className={styles.swatchRow}>
      {colors.map((hex) => (
        <button
          key={hex}
          type="button"
          className={`${styles.swatch} ${current === hex ? styles.swatchActive : ''}`}
          style={{ background: hex }}
          title={`颜色 ${hex}`}
          aria-label={`颜色 ${hex}`}
          onClick={() => onPick(hex)}
        />
      ))}
    </div>
  );
}

function DeleteAction({ label, onDelete }: { label: string; onDelete: () => void }): JSX.Element {
  return (
    <div className={styles.actions}>
      <button type="button" className={styles.danger} onClick={onDelete}>
        {label}
      </button>
    </div>
  );
}

const WINDOW_TYPE_OPTIONS: readonly SelectOption<WindowType>[] = WINDOW_TYPES.map((value) => ({
  value,
  label: WINDOW_TYPE_LABELS[value],
}));
const WINDOW_STYLE_OPTIONS: readonly SelectOption<WindowStyle>[] = WINDOW_STYLES.map((value) => ({
  value,
  label: WINDOW_STYLE_LABELS[value],
}));
const DOOR_TYPE_OPTIONS: readonly SelectOption<DoorType>[] = DOOR_TYPES.map((value) => ({
  value,
  label: DOOR_TYPE_LABELS[value],
}));
const DOOR_STYLE_OPTIONS: readonly SelectOption<DoorStyle>[] = DOOR_STYLES.map((value) => ({
  value,
  label: DOOR_STYLE_LABELS[value],
}));
const STAIR_STYLE_OPTIONS: readonly SelectOption<StairStyle>[] = STAIR_STYLES.map((value) => ({
  value,
  label: STAIR_STYLE_LABELS[value],
}));
const RAILING_STYLE_OPTIONS: readonly SelectOption<RailingStyle>[] = RAILING_STYLES.map(
  (value) => ({
    value,
    label: RAILING_STYLE_LABELS[value],
  }),
);
const PILLAR_TYPE_OPTIONS: readonly SelectOption<PillarType>[] = PILLAR_TYPES.map((value) => ({
  value,
  label: PILLAR_TYPE_LABELS[value],
}));

/** 材质预设（灰泥 / 红砖 / 木板 / 石材 / 草地）的近似色；草地不在 PAINT_PRESETS 里单独给值 */
const MATERIAL_EXTRA_COLORS: Record<string, number> = {
  grass: 0x8a9a5a,
};

function presetColor(spec: string, fallback: number): number {
  return (
    PAINT_PRESETS.find((preset) => preset.id === spec)?.color ??
    MATERIAL_EXTRA_COLORS[spec] ??
    fallback
  );
}

interface MaterialInfo {
  name: string;
  thumb: string | null;
}

/** 材质 spec → 可读名称与自定义贴图缩略图（useMemo 派生） */
function materialInfo(spec: string, textures: readonly CustomTexture[]): MaterialInfo {
  if (spec.startsWith('custom:')) {
    const id = spec.slice('custom:'.length);
    const tex = textures.find((item) => item.id === id);
    return { name: tex?.name ?? '自定义贴图', thumb: tex?.data ?? null };
  }
  if (spec.startsWith('color:')) {
    return { name: `纯色 ${spec.slice('color:'.length).toUpperCase()}`, thumb: null };
  }
  const option =
    MATERIAL_PRESET_OPTIONS.find((item) => item.id === spec) ??
    PAINT_PRESETS.find((item) => item.id === spec);
  return { name: option?.label ?? (spec.length > 0 ? spec : '—'), thumb: null };
}

function nextTextureSeq(ids: readonly string[]): number {
  let max = 0;
  for (const id of ids) {
    const m = /^tex(\d+)$/.exec(id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/* =========================================================
   窗户编辑器
   ========================================================= */

function WindowEditor({
  win,
  wall,
  onDelete,
}: {
  win: WindowRec;
  wall: WallRec;
  onDelete: () => void;
}): JSX.Element {
  const wallLen = Math.max(0.1, Math.hypot(wall.b.x - wall.a.x, wall.b.z - wall.a.z));
  const apply = (
    data: Parameters<ReturnType<typeof useSceneStore.getState>['updateWindow']>[1],
    label: string,
    immediate: boolean,
  ): void => {
    useSceneStore.getState().updateWindow(win.id, data);
    if (immediate) pushHistory(label);
    else scheduleCommit(label, 200);
  };

  return (
    <div data-editor="window">
      <span className={styles.tag}>窗户</span>
      <RangeRow
        label="宽度"
        min={0.6}
        max={3}
        step={0.1}
        value={win.width}
        display={`${win.width.toFixed(1)} m`}
        onChange={(value) => apply({ width: value }, '编辑窗户', false)}
      />
      <RangeRow
        label="高度"
        min={0.6}
        max={2.4}
        step={0.1}
        value={win.height}
        display={`${win.height.toFixed(1)} m`}
        onChange={(value) => apply({ height: value }, '编辑窗户', false)}
      />
      <RangeRow
        label="窗台高"
        min={0}
        max={1.5}
        step={0.05}
        value={win.sill}
        display={`${win.sill.toFixed(2)} m`}
        onChange={(value) => apply({ sill: value }, '编辑窗户', false)}
      />
      <RangeRow
        label="位置"
        min={0}
        max={wallLen}
        step={0.05}
        value={win.u}
        display={`${win.u.toFixed(2)} m`}
        onChange={(value) => apply({ u: value }, '编辑窗户', false)}
      />
      <RangeRow
        label="开合"
        min={0}
        max={1}
        step={0.01}
        value={win.open}
        display={`${Math.round(win.open * 100)}%`}
        onChange={(value) => apply({ open: value }, '开合窗户', false)}
      />
      <SelectRow
        label="类型"
        value={win.type}
        options={WINDOW_TYPE_OPTIONS}
        onChange={(value) => apply({ type: value }, '更换窗户类型', true)}
      />
      <SelectRow
        label="分格"
        value={win.style}
        options={WINDOW_STYLE_OPTIONS}
        onChange={(value) => apply({ style: value }, '更换窗户分格', true)}
      />
      <Row label="开向">
        <div className={styles.seg}>
          <button
            type="button"
            className={win.flip === false ? styles.segActive : ''}
            title="平开窗：铰链在洞口左侧；上悬窗：窗扇往 A 面推"
            onClick={() => apply({ flip: false }, '切换窗户开向', true)}
          >
            左铰
          </button>
          <button
            type="button"
            className={win.flip === true ? styles.segActive : ''}
            title="平开窗：铰链在洞口右侧；上悬窗：窗扇往 B 面推"
            onClick={() => apply({ flip: true }, '切换窗户开向', true)}
          >
            右铰
          </button>
        </div>
      </Row>
      <DeleteAction label="删除窗户" onDelete={onDelete} />
      <Swatches
        colors={WINDOW_COLORS}
        current={numberToHex(win.userFrameColor)}
        onPick={(hex) => apply({ userFrameColor: hexToNumber(hex) }, '更换窗户颜色', true)}
      />
    </div>
  );
}

/* =========================================================
   门编辑器
   ========================================================= */

function DoorEditor({
  door,
  wall,
  onDelete,
}: {
  door: DoorRec;
  wall: WallRec;
  onDelete: () => void;
}): JSX.Element {
  const wallLen = Math.max(0.1, Math.hypot(wall.b.x - wall.a.x, wall.b.z - wall.a.z));
  const apply = (
    data: Parameters<ReturnType<typeof useSceneStore.getState>['updateDoor']>[1],
    label: string,
    immediate: boolean,
  ): void => {
    useSceneStore.getState().updateDoor(door.id, data);
    if (immediate) pushHistory(label);
    else scheduleCommit(label, 200);
  };

  return (
    <div data-editor="door">
      <span className={styles.tag}>门</span>
      <RangeRow
        label="宽度"
        min={0.6}
        max={1.5}
        step={0.1}
        value={door.width}
        display={`${door.width.toFixed(1)} m`}
        onChange={(value) => apply({ width: value }, '编辑门', false)}
      />
      <RangeRow
        label="高度"
        min={1.8}
        max={2.4}
        step={0.1}
        value={door.height}
        display={`${door.height.toFixed(1)} m`}
        onChange={(value) => apply({ height: value }, '编辑门', false)}
      />
      <RangeRow
        label="位置"
        min={0}
        max={wallLen}
        step={0.05}
        value={door.u}
        display={`${door.u.toFixed(2)} m`}
        onChange={(value) => apply({ u: value }, '编辑门', false)}
      />
      <RangeRow
        label="开合"
        min={0}
        max={1}
        step={0.01}
        value={door.open}
        display={`${Math.round(door.open * 100)}%`}
        onChange={(value) => apply({ open: value }, '开合门', false)}
      />
      <SelectRow
        label="类型"
        value={door.type}
        options={DOOR_TYPE_OPTIONS}
        onChange={(value) => apply({ type: value }, '更换门类型', true)}
      />
      <SelectRow
        label="样式"
        value={door.style}
        options={DOOR_STYLE_OPTIONS}
        onChange={(value) => apply({ style: value }, '更换门样式', true)}
      />
      <Row label="开向">
        <div className={styles.seg}>
          <button
            type="button"
            className={door.flip === false ? styles.segActive : ''}
            title="默认开向（门扇往墙的 A 面转，把手在另一面）"
            onClick={() => apply({ flip: false }, '切换门开向', true)}
          >
            A 面
          </button>
          <button
            type="button"
            className={door.flip === true ? styles.segActive : ''}
            title="镜像到墙的另一面（门扇、把手、谷仓轨一起翻）"
            onClick={() => apply({ flip: true }, '切换门开向', true)}
          >
            B 面
          </button>
        </div>
      </Row>
      <DeleteAction label="删除门" onDelete={onDelete} />
      <Swatches
        colors={DOOR_COLORS}
        current={numberToHex(door.userPanelColor)}
        onPick={(hex) => apply({ userPanelColor: hexToNumber(hex) }, '更换门颜色', true)}
      />
    </div>
  );
}

/* =========================================================
   楼梯编辑器
   ========================================================= */

function StairEditor({ stair, onDelete }: { stair: StairRec; onDelete: () => void }): JSX.Element {
  const apply = (
    data: Parameters<ReturnType<typeof useSceneStore.getState>['updateStair']>[1],
    label: string,
    immediate: boolean,
  ): void => {
    useSceneStore.getState().updateStair(stair.id, data);
    if (immediate) pushHistory(label);
    else scheduleCommit(label, 200);
  };

  return (
    <div data-editor="stair">
      <span className={styles.tag}>楼梯</span>
      <SelectRow
        label="样式"
        value={stair.style}
        options={STAIR_STYLE_OPTIONS}
        onChange={(value) => apply({ style: value }, '更换楼梯样式', true)}
      />
      <Row label="扶手">
        <label className={styles.checkLabel}>
          <input
            type="checkbox"
            className={styles.checkInput}
            checked={stair.railing}
            onChange={(event) => apply({ railing: event.target.checked }, '切换楼梯扶手', true)}
          />
          <span>显示扶手</span>
        </label>
      </Row>
      <Row label="踏步">
        <div className={styles.span}>
          <Swatches
            colors={STAIR_TREAD_COLORS}
            current={numberToHex(stair.treadColor)}
            onPick={(hex) => apply({ treadColor: hexToNumber(hex) }, '更换楼梯踏步色', true)}
          />
        </div>
      </Row>
      <Row label="梯身">
        <div className={styles.span}>
          <Swatches
            colors={STAIR_BODY_COLORS}
            current={numberToHex(stair.bodyColor)}
            onPick={(hex) => apply({ bodyColor: hexToNumber(hex) }, '更换楼梯梯身色', true)}
          />
        </div>
      </Row>
      <Row label="栏杆">
        <div className={styles.span}>
          <Swatches
            colors={STAIR_RAILING_COLORS}
            current={numberToHex(stair.railingColor)}
            onPick={(hex) => apply({ railingColor: hexToNumber(hex) }, '更换楼梯栏杆色', true)}
          />
        </div>
      </Row>
      <RangeRow
        label="台阶数"
        min={8}
        max={24}
        step={1}
        value={stair.steps}
        display={`${Math.round(stair.steps)}`}
        onChange={(value) => apply({ steps: value }, '编辑楼梯', false)}
      />
      <RangeRow
        label="宽度"
        min={0.6}
        max={2}
        step={0.1}
        value={stair.width}
        display={`${stair.width.toFixed(1)} m`}
        onChange={(value) => apply({ width: value }, '编辑楼梯', false)}
      />
      <DeleteAction label="删除楼梯" onDelete={onDelete} />
    </div>
  );
}

/* =========================================================
   栏杆编辑器
   ========================================================= */

function RailingEditor({
  railing,
  onDelete,
}: {
  railing: RailingRec;
  onDelete: () => void;
}): JSX.Element {
  const apply = (
    data: Parameters<ReturnType<typeof useSceneStore.getState>['updateRailing']>[1],
    label: string,
    immediate: boolean,
  ): void => {
    useSceneStore.getState().updateRailing(railing.id, data);
    if (immediate) pushHistory(label);
    else scheduleCommit(label, 200);
  };

  return (
    <div data-editor="railing">
      <span className={styles.tag}>栏杆</span>
      <SelectRow
        label="样式"
        value={railing.style}
        options={RAILING_STYLE_OPTIONS}
        onChange={(value) => apply({ style: value }, '更换栏杆样式', true)}
      />
      <RangeRow
        label="高度"
        min={0.8}
        max={1.5}
        step={0.05}
        value={railing.height}
        display={`${railing.height.toFixed(1)} m`}
        onChange={(value) => apply({ height: value }, '编辑栏杆', false)}
      />
      <RangeRow
        label="立柱间距"
        min={0.6}
        max={2.0}
        step={0.1}
        value={railing.spacing}
        display={`${railing.spacing.toFixed(1)} m`}
        onChange={(value) => apply({ spacing: value }, '编辑栏杆', false)}
      />
      <Row label="颜色">
        <div className={styles.span}>
          <Swatches
            colors={RAILING_COLORS}
            current={numberToHex(railing.color)}
            onPick={(hex) => apply({ color: hexToNumber(hex) }, '更换栏杆颜色', true)}
          />
        </div>
      </Row>
      <DeleteAction label="删除栏杆" onDelete={onDelete} />
    </div>
  );
}

/* =========================================================
   支柱编辑器
   ========================================================= */

function PillarEditor({
  pillar,
  onDelete,
}: {
  pillar: PillarRec;
  onDelete: () => void;
}): JSX.Element {
  const apply = (
    data: Parameters<ReturnType<typeof useSceneStore.getState>['updatePillar']>[1],
    label: string,
    immediate: boolean,
  ): void => {
    useSceneStore.getState().updatePillar(pillar.id, data);
    if (immediate) pushHistory(label);
    else scheduleCommit(label, 200);
  };

  return (
    <div data-editor="pillar">
      <span className={styles.tag}>支柱</span>
      <SelectRow
        label="样式"
        value={pillar.type}
        options={PILLAR_TYPE_OPTIONS}
        onChange={(value) => apply({ type: value }, '更换支柱样式', true)}
      />
      <RangeRow
        label="粗细"
        min={0.1}
        max={0.6}
        step={0.05}
        value={pillar.size}
        display={`${pillar.size.toFixed(2)} m`}
        onChange={(value) => apply({ size: value }, '编辑支柱', false)}
      />
      <Row label="颜色">
        <div className={styles.span}>
          <Swatches
            colors={PILLAR_COLORS}
            current={numberToHex(pillar.color)}
            onPick={(hex) => apply({ color: hexToNumber(hex) }, '更换支柱颜色', true)}
          />
        </div>
      </Row>
      <DeleteAction label="删除支柱" onDelete={onDelete} />
    </div>
  );
}

/* =========================================================
   树 / 家具编辑器
   ========================================================= */

function TreeEditor({ tree, onDelete }: { tree: TreeRec; onDelete: () => void }): JSX.Element {
  const modelRegistered = useSceneStore((state) => state.models[tree.fileName] !== undefined);
  return (
    <div data-editor="tree">
      <span className={styles.tag}>树木</span>
      <Row label="模型">
        <span className={styles.valText}>{tree.fileName || '—'}</span>
      </Row>
      <Row label="状态">
        <span className={styles.valText}>{modelRegistered ? '已导入模型' : '默认占位模型'}</span>
      </Row>
      <DeleteAction label="删除树木" onDelete={onDelete} />
    </div>
  );
}

function ItemEditor({ item, onDelete }: { item: ItemRec; onDelete: () => void }): JSX.Element {
  const modelRegistered = useSceneStore((state) => state.models[item.fileName] !== undefined);
  const angle = ((Math.round((item.ry * 180) / Math.PI) % 360) + 360) % 360;

  const apply = (
    data: Parameters<ReturnType<typeof useSceneStore.getState>['updateItem']>[1],
    label: string,
    immediate: boolean,
  ): void => {
    useSceneStore.getState().updateItem(item.id, data);
    if (immediate) pushHistory(label);
    else scheduleCommit(label, 200);
  };

  return (
    <div data-editor="item">
      <span className={styles.tag}>家具</span>
      <Row label="模型">
        <span className={styles.valText}>{item.fileName || '—'}</span>
      </Row>
      <Row label="状态">
        <span className={styles.valText}>{modelRegistered ? '已导入模型' : '默认占位模型'}</span>
      </Row>
      <Row label="朝向">
        <b className={styles.valRight}>{`${angle}°`}</b>
      </Row>
      <input
        type="range"
        className={styles.fullRange}
        aria-label="家具朝向"
        min={0}
        max={360}
        step={5}
        value={angle}
        onChange={(event) =>
          apply({ ry: (Number(event.target.value) * Math.PI) / 180 }, '旋转家具', false)
        }
      />
      <Row label="高低">
        <b className={styles.valRight}>{`${item.y.toFixed(2)} m`}</b>
      </Row>
      <input
        type="range"
        className={styles.fullRange}
        aria-label="家具高低"
        min={-2}
        max={2}
        step={0.05}
        value={item.y}
        onChange={(event) => apply({ y: Number(event.target.value) }, '调整家具高低', false)}
      />
      <Row label="缩放">
        <b className={styles.valRight}>{`${item.scale.toFixed(1)}×`}</b>
      </Row>
      <input
        type="range"
        className={styles.fullRange}
        aria-label="家具缩放"
        min={0.2}
        max={5}
        step={0.1}
        value={item.scale}
        onChange={(event) => apply({ scale: Number(event.target.value) }, '缩放家具', false)}
      />
      <DeleteAction label="删除家具" onDelete={onDelete} />
    </div>
  );
}

/* =========================================================
   墙编辑器
   ========================================================= */

function TextureNameRow({
  spec,
  textures,
  onUseBrush,
}: {
  spec: string;
  textures: readonly CustomTexture[];
  onUseBrush: (spec: string) => void;
}): JSX.Element {
  const info = useMemo(() => materialInfo(spec, textures), [spec, textures]);
  return (
    <Row label="">
      <div className={styles.texName}>
        {info.thumb !== null && (
          <button
            type="button"
            className={styles.texThumb}
            title="点击用这张贴图当笔刷"
            aria-label="用当前贴图作笔刷"
            style={{ backgroundImage: `url(${info.thumb})`, backgroundSize: 'cover' }}
            onClick={() => onUseBrush(spec)}
          />
        )}
        <span title={info.name}>{info.name}</span>
      </div>
    </Row>
  );
}

function WallEditor({
  wall,
  textures,
  onUpload,
  onUseBrush,
}: {
  wall: WallRec;
  textures: readonly CustomTexture[];
  onUpload: () => void;
  onUseBrush: (spec: string) => void;
}): JSX.Element {
  const apply = (
    data: Parameters<ReturnType<typeof useSceneStore.getState>['updateWall']>[1],
    label: string,
  ): void => {
    useSceneStore.getState().updateWall(wall.id, data);
    pushHistory(label);
  };

  return (
    <div data-editor="wall">
      <span className={styles.tag}>墙</span>
      <Row label="预设">
        <div className={styles.seg}>
          {MATERIAL_PRESET_OPTIONS.map((option) => (
            <button
              key={option.id}
              type="button"
              className={`${styles.matBtn} ${wall.materialId === option.id ? styles.segActive : ''}`}
              data-mat={option.id}
              onClick={() =>
                apply(
                  { materialId: option.id, color: presetColor(option.id, wall.color) },
                  '更换材质',
                )
              }
            >
              {option.label}
            </button>
          ))}
        </div>
      </Row>
      <Row label="内墙">
        <div className={styles.seg}>
          {MATERIAL_PRESET_OPTIONS.map((option) => (
            <button
              key={option.id}
              type="button"
              className={`${styles.matBtn} ${wall.innerMaterialId === option.id ? styles.segActive : ''}`}
              data-inner-mat={option.id}
              onClick={() =>
                apply(
                  {
                    innerMaterialId: option.id,
                    innerColor: presetColor(option.id, wall.innerColor),
                  },
                  '更换材质',
                )
              }
            >
              {option.label}
            </button>
          ))}
        </div>
      </Row>
      <Row label="">
        <button
          type="button"
          className={styles.upload}
          title="这面墙的内外两侧对调（房间绕向不同，判反了就用它）"
          onClick={() => apply({ swapInner: true }, '对调内外侧')}
        >
          ⇄ 对调内外侧
        </button>
      </Row>
      <Row label="贴图">
        <button type="button" className={styles.upload} onClick={onUpload}>
          ⬆ 导入本地图片
        </button>
      </Row>
      <TextureNameRow spec={wall.materialId} textures={textures} onUseBrush={onUseBrush} />
      <Swatches
        colors={SURFACE_COLORS}
        current={numberToHex(wall.color)}
        onPick={(hex) => apply({ color: hexToNumber(hex), materialId: `color:${hex}` }, '更换材质')}
      />
    </div>
  );
}

/* =========================================================
   楼板编辑器
   ========================================================= */

function SlabEditor({
  slab,
  textures,
  onUpload,
  onUseBrush,
}: {
  slab: SlabRec;
  textures: readonly CustomTexture[];
  onUpload: () => void;
  onUseBrush: (spec: string) => void;
}): JSX.Element {
  const selection: Selection = { kind: 'slab', id: slab.id };
  const apply = (spec: string, color: number, label: string): void => {
    useSceneStore.getState().applyPaint(selection, spec, color);
    pushHistory(label);
  };

  return (
    <div data-editor="slab">
      <span className={styles.tag}>地板 / 天花板</span>
      <Row label="预设">
        <div className={styles.seg}>
          {MATERIAL_PRESET_OPTIONS.map((option) => (
            <button
              key={option.id}
              type="button"
              className={`${styles.matBtn} ${slab.materialId === option.id ? styles.segActive : ''}`}
              data-mat={option.id}
              onClick={() => apply(option.id, presetColor(option.id, slab.color), '更换材质')}
            >
              {option.label}
            </button>
          ))}
        </div>
      </Row>
      <Row label="贴图">
        <button type="button" className={styles.upload} onClick={onUpload}>
          ⬆ 导入本地图片
        </button>
      </Row>
      <TextureNameRow spec={slab.materialId} textures={textures} onUseBrush={onUseBrush} />
      <Swatches
        colors={SURFACE_COLORS}
        current={numberToHex(slab.color)}
        onPick={(hex) => apply(`color:${hex}`, hexToNumber(hex), '更换材质')}
      />
    </div>
  );
}

/* =========================================================
   屋顶 / 屋架编辑器
   ========================================================= */

function RoofTypeButtons({
  value,
  onPick,
}: {
  value: RoofType;
  onPick: (type: RoofType) => void;
}): JSX.Element {
  return (
    <div className={styles.roofTypeRow}>
      {ROOF_TYPES.map((type) => (
        <button
          key={type}
          type="button"
          className={`${styles.modeItem} ${value === type ? styles.modeItemActive : ''}`}
          data-rooftype={type}
          title={ROOF_TYPE_LABELS[type]}
          onClick={() => onPick(type)}
        >
          {ROOF_TYPE_LABELS[type]}
        </button>
      ))}
    </div>
  );
}

function EndStyleButtons({
  value,
  onPick,
}: {
  value: EndStyle;
  onPick: (style: EndStyle) => void;
}): JSX.Element {
  return (
    <>
      <button
        type="button"
        className={`${styles.modeItem} ${value === 'flush' ? styles.modeItemActive : ''}`}
        data-roofend="flush"
        title="屋面齐山墙面收口，两端不出檐"
        onClick={() => onPick('flush')}
      >
        硬山
      </button>
      <button
        type="button"
        className={`${styles.modeItem} ${value === 'span' ? styles.modeItemActive : ''}`}
        data-roofend="span"
        title="屋面挑出山墙，两端也出檐"
        onClick={() => onPick('span')}
      >
        悬山
      </button>
    </>
  );
}

function RoofEditor({ roof, onDelete }: { roof: RoofRec; onDelete: () => void }): JSX.Element {
  const apply = (
    data: Parameters<ReturnType<typeof useSceneStore.getState>['updateRoof']>[1],
    immediate: boolean,
  ): void => {
    useSceneStore.getState().updateRoof(roof.id, data);
    if (immediate) pushHistory('编辑屋顶');
    else scheduleCommit('编辑屋顶', 200);
  };
  const matLabel =
    ROOF_MATERIAL_OPTIONS.find((item) => item.id === roof.materialId)?.label ?? '青瓦';

  return (
    <div data-editor="roof">
      <span className={styles.tag}>{`${ROOF_TYPE_LABELS[roof.type]}屋顶`}</span>
      <RoofTypeButtons value={roof.type} onPick={(type) => apply({ type }, true)} />
      <RangeRow
        label="坡度"
        min={8}
        max={60}
        step={1}
        value={roof.pitch}
        display={`${Math.round(roof.pitch)}°`}
        onChange={(value) => apply({ pitch: value }, false)}
      />
      <RangeRow
        label="出檐"
        min={0}
        max={1.6}
        step={0.05}
        value={roof.overhang}
        display={`${roof.overhang.toFixed(2)} m`}
        title="出檐＝檐椽从檐檩向外挑出的水平长度；只让檐口往外、往下走，不改柱高、梁底和脊高"
        onChange={(value) => apply({ overhang: value }, false)}
      />
      <div className={styles.roofGrid}>
        <EndStyleButtons
          value={roof.endStyle}
          onPick={(style) => apply({ endStyle: style }, true)}
        />
        <button
          type="button"
          className={`${styles.modeItem} ${roof.ridge ? styles.modeItemActive : ''}`}
          data-rooftoggle="ridge"
          title="正脊 + 垂脊 / 戗脊压顶"
          onClick={() => apply({ ridge: !roof.ridge }, true)}
        >
          有屋脊
        </button>
        <button
          type="button"
          className={`${styles.modeItem} ${roof.gableFill ? styles.modeItemActive : ''}`}
          data-rooftoggle="gableFill"
          title="山墙尖做三角形封堵"
          onClick={() => apply({ gableFill: !roof.gableFill }, true)}
        >
          封山墙
        </button>
      </div>
      <Row label="瓦面">
        <b className={styles.valRight}>{matLabel}</b>
      </Row>
      <div className={styles.roofMats}>
        {ROOF_MATERIAL_OPTIONS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`${styles.roofMat} ${roof.materialId === item.id ? styles.roofMatActive : ''}`}
            style={{ background: item.css }}
            data-roofmat={item.id as RoofMaterialId}
            title={item.label}
            onClick={() => apply({ materialId: item.id }, true)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className={styles.sizeBar}>
        范围{' '}
        <b>
          {roof.w.toFixed(1)} × {roof.d.toFixed(1)} m
        </b>{' '}
        · 檐口 <b>{roof.eaveY.toFixed(2)} m</b>
      </div>
      <DeleteAction label="删除屋顶" onDelete={onDelete} />
    </div>
  );
}

function TrussEditor({ truss, onDelete }: { truss: TrussRec; onDelete: () => void }): JSX.Element {
  const apply = (
    data: Parameters<ReturnType<typeof useSceneStore.getState>['updateTruss']>[1],
    immediate: boolean,
  ): void => {
    useSceneStore.getState().updateTruss(truss.id, data);
    if (immediate) pushHistory('编辑屋架');
    else scheduleCommit('编辑屋架', 200);
  };

  return (
    <div data-editor="truss">
      <span className={styles.tag}>{`${ROOF_TYPE_LABELS[truss.type]}屋架`}</span>
      <RoofTypeButtons value={truss.type} onPick={(type) => apply({ type }, true)} />
      <RangeRow
        label="坡度"
        min={8}
        max={60}
        step={1}
        value={truss.pitch}
        display={`${Math.round(truss.pitch)}°`}
        onChange={(value) => apply({ pitch: value }, false)}
      />
      <RangeRow
        label="出檐"
        min={0}
        max={1.6}
        step={0.05}
        value={truss.overhang}
        display={`${truss.overhang.toFixed(2)} m`}
        onChange={(value) => apply({ overhang: value }, false)}
      />
      <RangeRow
        label="椽距"
        min={0.2}
        max={0.6}
        step={0.02}
        value={truss.rafterGap}
        display={`${truss.rafterGap.toFixed(2)} m`}
        title="椽条中距（米）"
        onChange={(value) => apply({ rafterGap: value }, false)}
      />
      <div className={styles.roofGrid}>
        <EndStyleButtons
          value={truss.endStyle}
          onPick={(style) => apply({ endStyle: style }, true)}
        />
        <button
          type="button"
          className={`${styles.modeItem} ${truss.beams ? styles.modeItemActive : ''}`}
          data-rooftoggle="beams"
          title="抬梁式柱梁：大梁 + 金柱 + 三架梁 + 脊瓜柱；四坡 / 歇山 / 攒尖另加角梁"
          onClick={() => apply({ beams: !truss.beams }, true)}
        >
          柱梁 · 立柱
        </button>
      </div>
      <div className={styles.sizeBar}>
        范围{' '}
        <b>
          {truss.w.toFixed(1)} × {truss.d.toFixed(1)} m
        </b>{' '}
        · 檐口 <b>{truss.eaveY.toFixed(2)} m</b>
      </div>
      <DeleteAction label="删除屋架" onDelete={onDelete} />
    </div>
  );
}

/* =========================================================
   实体查找
   ========================================================= */

type Entity =
  | { kind: 'window'; rec: WindowRec; wall: WallRec }
  | { kind: 'door'; rec: DoorRec; wall: WallRec }
  | { kind: 'wall'; rec: WallRec }
  | { kind: 'slab'; rec: SlabRec }
  | { kind: 'roof'; rec: RoofRec }
  | { kind: 'truss'; rec: TrussRec }
  | { kind: 'stair'; rec: StairRec }
  | { kind: 'railing'; rec: RailingRec }
  | { kind: 'pillar'; rec: PillarRec }
  | { kind: 'tree'; rec: TreeRec }
  | { kind: 'item'; rec: ItemRec }
  | { kind: 'building'; rec: BuildingRec };

type TextureTarget = { kind: 'wall'; id: number } | { kind: 'slab'; id: number };

function findEntity(
  selection: Selection | null,
  walls: readonly WallRec[],
  slabs: readonly SlabRec[],
  roofs: readonly RoofRec[],
  trusses: readonly TrussRec[],
  stairs: readonly StairRec[],
  railings: readonly RailingRec[],
  pillars: readonly PillarRec[],
  trees: readonly TreeRec[],
  items: readonly ItemRec[],
  buildings: readonly BuildingRec[],
): Entity | null {
  if (selection === null) return null;
  switch (selection.kind) {
    case 'window': {
      for (const wall of walls) {
        const rec = wall.windows.find((win) => win.id === selection.id);
        if (rec) return { kind: 'window', rec, wall };
      }
      return null;
    }
    case 'door': {
      for (const wall of walls) {
        const rec = wall.doors.find((door) => door.id === selection.id);
        if (rec) return { kind: 'door', rec, wall };
      }
      return null;
    }
    case 'wall': {
      const rec = walls.find((wall) => wall.id === selection.id);
      return rec ? { kind: 'wall', rec } : null;
    }
    case 'slab': {
      const rec = slabs.find((slab) => slab.id === selection.id);
      return rec ? { kind: 'slab', rec } : null;
    }
    case 'roof': {
      const rec = roofs.find((roof) => roof.id === selection.id);
      return rec ? { kind: 'roof', rec } : null;
    }
    case 'truss': {
      const rec = trusses.find((truss) => truss.id === selection.id);
      return rec ? { kind: 'truss', rec } : null;
    }
    case 'stair': {
      const rec = stairs.find((stair) => stair.id === selection.id);
      return rec ? { kind: 'stair', rec } : null;
    }
    case 'railing': {
      const rec = railings.find((railing) => railing.id === selection.id);
      return rec ? { kind: 'railing', rec } : null;
    }
    case 'pillar': {
      const rec = pillars.find((pillar) => pillar.id === selection.id);
      return rec ? { kind: 'pillar', rec } : null;
    }
    case 'tree': {
      const rec = trees.find((tree) => tree.id === selection.id);
      return rec ? { kind: 'tree', rec } : null;
    }
    case 'item': {
      const rec = items.find((item) => item.id === selection.id);
      return rec ? { kind: 'item', rec } : null;
    }
    case 'building': {
      const rec = buildings.find((building) => building.id === selection.id);
      return rec ? { kind: 'building', rec } : null;
    }
    default:
      return null;
  }
}

/* =========================================================
   Inspector
   ========================================================= */

function Inspector(): JSX.Element {
  const selection = useEditorStore((state) => state.selection);
  const waterSelected = useWaterStore((state) => state.selected);
  const sculptActive = useRiverSculptStore((state) => state.active);
  const collapsed = useUiStore((state) => state.collapsed.inspector);
  const toggleCollapsed = useUiStore((state) => state.toggleCollapsed);
  const showToast = useUiStore((state) => state.showToast);

  const walls = useSceneStore((state) => state.walls);
  const slabs = useSceneStore((state) => state.slabs);
  const roofs = useSceneStore((state) => state.roofs);
  const trusses = useSceneStore((state) => state.trusses);
  const stairs = useSceneStore((state) => state.stairs);
  const railings = useSceneStore((state) => state.railings);
  const pillars = useSceneStore((state) => state.pillars);
  const trees = useSceneStore((state) => state.trees);
  const items = useSceneStore((state) => state.items);
  const buildings = useSceneStore((state) => state.buildings);
  const customTextures = useSceneStore((state) => state.meta.customTextures);

  const texTargetRef = useRef<TextureTarget | null>(null);
  const texInputRef = useRef<HTMLInputElement>(null);

  const entity = useMemo<Entity | null>(
    () =>
      findEntity(
        selection,
        walls,
        slabs,
        roofs,
        trusses,
        stairs,
        railings,
        pillars,
        trees,
        items,
        buildings,
      ),
    [selection, walls, slabs, roofs, trusses, stairs, railings, pillars, trees, items, buildings],
  );

  const handleDelete = (label: string): void => {
    const current = useEditorStore.getState().selection;
    if (current === null) return;
    useSceneStore.getState().deleteEntity(current);
    useEditorStore.getState().clearSelection();
    pushHistory(label);
  };

  const handleUpload = (target: TextureTarget): void => {
    texTargetRef.current = target;
    texInputRef.current?.click();
  };

  const handleTextureFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const target = texTargetRef.current;
    if (target === null) return;
    try {
      const data = await readImageDataUrl(file);
      const textures = useSceneStore.getState().meta.customTextures;
      const id = makeCustomTextureId(nextTextureSeq(textures.map((tex) => tex.id)));
      useSceneStore.getState().addCustomTexture({ id, name: file.name, data });
      const spec = `custom:${id}`;
      if (target.kind === 'wall') {
        useSceneStore.getState().updateWall(target.id, {
          materialId: spec,
          color: CUSTOM_TEX_FALLBACK_COLOR,
        });
      } else {
        useSceneStore
          .getState()
          .applyPaint({ kind: 'slab', id: target.id }, spec, CUSTOM_TEX_FALLBACK_COLOR);
      }
      pushHistory('更换材质');
      showToast(`已更新贴图「${file.name}」`);
    } catch (error) {
      showToast(`贴图导入失败：${errorMessage(error)}`);
    }
  };

  const handleUseBrush = (spec: string): void => {
    const ed = useEditorStore.getState();
    ed.setToolOptions({ paintSpec: spec });
    ed.setTool('paint');
    showToast('已切换为当前贴图笔刷');
  };

  const renderEditor = (target: Entity): JSX.Element => {
    switch (target.kind) {
      case 'window':
        return (
          <WindowEditor
            win={target.rec}
            wall={target.wall}
            onDelete={() => handleDelete('删除窗户')}
          />
        );
      case 'door':
        return (
          <DoorEditor
            door={target.rec}
            wall={target.wall}
            onDelete={() => handleDelete('删除门')}
          />
        );
      case 'wall':
        return (
          <WallEditor
            wall={target.rec}
            textures={customTextures}
            onUpload={() => handleUpload({ kind: 'wall', id: target.rec.id })}
            onUseBrush={handleUseBrush}
          />
        );
      case 'slab':
        return (
          <SlabEditor
            slab={target.rec}
            textures={customTextures}
            onUpload={() => handleUpload({ kind: 'slab', id: target.rec.id })}
            onUseBrush={handleUseBrush}
          />
        );
      case 'roof':
        return <RoofEditor roof={target.rec} onDelete={() => handleDelete('删除屋顶')} />;
      case 'truss':
        return <TrussEditor truss={target.rec} onDelete={() => handleDelete('删除屋架')} />;
      case 'stair':
        return <StairEditor stair={target.rec} onDelete={() => handleDelete('删除楼梯')} />;
      case 'railing':
        return <RailingEditor railing={target.rec} onDelete={() => handleDelete('删除栏杆')} />;
      case 'pillar':
        return <PillarEditor pillar={target.rec} onDelete={() => handleDelete('删除支柱')} />;
      case 'tree':
        return <TreeEditor tree={target.rec} onDelete={() => handleDelete('删除树木')} />;
      case 'item':
        return <ItemEditor item={target.rec} onDelete={() => handleDelete('删除家具')} />;
      case 'building':
        return <BuildingEditor rec={target.rec} onDelete={() => handleDelete('删除古建')} />;
      default:
        return <></>;
    }
  };

  return (
    <aside
      className={`${common.panel} ${styles.inspector}`}
      data-panel="inspector"
      aria-label="检查器"
    >
      <PanelHead
        panel="inspector"
        title="检查器"
        collapsed={collapsed}
        onToggle={() => toggleCollapsed('inspector')}
      />
      {!collapsed && (
        <div className={styles.body}>
          {waterSelected !== null || sculptActive ? (
            <WaterEditor />
          ) : entity === null ? (
            <div className={styles.empty} data-inspector-empty>
              未选择元素
              <br />
              <b>提示：</b>切到「选择」工具，点击窗户 / 天然湖 / 人工湖即可在这里实时调节属性。
            </div>
          ) : (
            renderEditor(entity)
          )}
          <input
            ref={texInputRef}
            type="file"
            accept="image/*"
            className={styles.hiddenInput}
            aria-label="导入本地贴图"
            onChange={(event) => void handleTextureFile(event)}
          />
        </div>
      )}
    </aside>
  );
}

export default memo(Inspector);
