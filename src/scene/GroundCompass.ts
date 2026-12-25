/**
 * 地面实景指南针（罗盘 / 日晷）与北纬 45° · 12 月太阳轨迹弧线。
 *
 * 与「环境」层绑定：开启环境时在地形上立起一座实体罗盘，关闭时完整移除，
 * 不影响默认编辑器。罗盘包含：
 * - 石质圆座 + 程序绘制的铜刻盘（360° 刻度、N/E/S/W 与四隅方位、当日日影轨迹）；
 * - 固定指北针（朱红指向世界 +Z = 北）、随太阳方位旋转的金色指针；
 * - 中心竖立铜表针（gnomon）：环境主光照射后自然投下真实日影，
 *   冬至正午影子朝正北、长约表针高度的 2.5 倍，可直接对照 12 月太阳轨迹；
 * - 上空按真实天文公式绘制的当日太阳轨迹弧线、日出 / 正午 / 日落标记与太阳球。
 *
 * 世界方位口径与古建台阶 step.ts / solarPath.ts 一致：+Z=北、-Z=南、-X=东、+X=西
 * （面向北时左西右东，面向南时左东右西），罗盘方位角 0°=北、90°=东、180°=南、270°=西。
 */
import * as THREE from 'three';
import {
  DEFAULT_SOLAR_DAY,
  compassSunDirection,
  formatSolarHour,
  normalizeCompassAngle,
  solarAnglesAtHour,
  solarDayInfo,
} from '../ocean/solarPath';

export interface GroundCompassOptions {
  /** 罗盘中心世界 X（默认 0） */
  x?: number;
  /** 罗盘中心世界 Z（默认 8，位于初始相机前方的空地） */
  z?: number;
  /** 罗盘盘面半径（米，默认 3.2） */
  radius?: number;
  /** 罗盘所在地面高度（世界 Y，默认 0） */
  groundY?: number;
  /** 上空太阳轨迹弧半径（米，默认 26） */
  arcRadius?: number;
  /** 12 月日期（1~31，默认冬至 21 日） */
  day?: number;
}

const DEFAULT_X = 0;
const DEFAULT_Z = 8;
const DEFAULT_RADIUS = 3.2;
const DEFAULT_ARC_RADIUS = 26;
/** 石座高度（盘面离地高度，米） */
const BASE_HEIGHT = 0.38;
/** 中心竖立表针高度（米），冬至正午影长约 2.9m，落在盘内 */
const GNOMON_HEIGHT = 1.15;
/** 纹理画布边长 */
const TEXTURE_SIZE = 1024;

const BRASS = 0xd4ab62;
const BRASS_DARK = 0x8a6a3b;
const STONE = 0x3a4149;
const NORTH_RED = 0xd9534f;

/** 把罗盘方位角 + 归一化半径映射到纹理画布坐标（上南下北、左东右西，与世界轴一致） */
function compassToCanvas(
  azimuthDeg: number,
  normalizedRadius: number,
  textureRadius: number,
): { x: number; y: number } {
  const rad = THREE.MathUtils.degToRad(azimuthDeg);
  return {
    x: TEXTURE_SIZE / 2 - Math.sin(rad) * normalizedRadius * textureRadius,
    y: TEXTURE_SIZE / 2 + Math.cos(rad) * normalizedRadius * textureRadius,
  };
}

/** 程序绘制罗盘盘面（刻度、方位文字、冬至日影轨迹）；无 DOM 环境返回 null */
function createDialTexture(radius: number, day: number): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = TEXTURE_SIZE;
  canvas.height = TEXTURE_SIZE;
  const ctx = canvas.getContext('2d');
  if (ctx === null) return null;

  const cx = TEXTURE_SIZE / 2;
  const cy = TEXTURE_SIZE / 2;
  const R = TEXTURE_SIZE * 0.46;

  const bg = ctx.createRadialGradient(cx, cy, R * 0.08, cx, cy, R);
  bg.addColorStop(0, '#3b4652');
  bg.addColorStop(0.72, '#2a333d');
  bg.addColorStop(1, '#1d242c');
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.fill();

  // 内圈铜环与刻度环
  ctx.strokeStyle = '#c9a35c';
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.arc(cx, cy, R * 0.96, 0, Math.PI * 2);
  ctx.stroke();
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(201, 163, 92, 0.55)';
  for (const ratio of [0.62, 0.86]) {
    ctx.beginPath();
    ctx.arc(cx, cy, R * ratio, 0, Math.PI * 2);
    ctx.stroke();
  }

  // 360° 刻度：每 5° 细刻、15° 中刻、45° 主刻
  for (let az = 0; az < 360; az += 5) {
    const major = az % 45 === 0;
    const medium = az % 15 === 0;
    const outer = compassToCanvas(az, 0.94, R);
    const inner = compassToCanvas(az, major ? 0.78 : medium ? 0.84 : 0.89, R);
    ctx.strokeStyle = major ? '#f0d190' : medium ? '#c9a35c' : 'rgba(201, 163, 92, 0.5)';
    ctx.lineWidth = major ? 6 : medium ? 3 : 1.5;
    ctx.beginPath();
    ctx.moveTo(inner.x, inner.y);
    ctx.lineTo(outer.x, outer.y);
    ctx.stroke();
  }

  // 当日日影轨迹：影端 (x,z) = (-h * dir.x / dir.y, -h * dir.z / dir.y)
  const info = solarDayInfo(day);
  ctx.save();
  ctx.strokeStyle = 'rgba(236, 154, 96, 0.92)';
  ctx.lineWidth = 4;
  ctx.setLineDash([12, 9]);
  ctx.beginPath();
  let drawing = false;
  for (let hour = info.sunrise + 0.05; hour <= info.sunset - 0.05; hour += 0.05) {
    const { elevation, azimuth } = solarAnglesAtHour(hour, day);
    const dir = compassSunDirection(elevation, azimuth);
    if (dir.y <= 0.02) {
      drawing = false;
      continue;
    }
    const sx = (-GNOMON_HEIGHT * dir.x) / dir.y;
    const sz = (-GNOMON_HEIGHT * dir.z) / dir.y;
    const px = cx + (sx / radius) * R;
    const py = cy + (sz / radius) * R;
    if (Math.hypot(px - cx, py - cy) > R * 0.93) {
      drawing = false;
      continue;
    }
    if (!drawing) {
      ctx.moveTo(px, py);
      drawing = true;
    } else {
      ctx.lineTo(px, py);
    }
  }
  ctx.stroke();
  ctx.restore();

  // 整点日影标记与时刻
  ctx.fillStyle = '#f0b87a';
  ctx.font = '600 22px "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let hour = Math.ceil(info.sunrise); hour <= Math.floor(info.sunset); hour += 1) {
    const { elevation, azimuth } = solarAnglesAtHour(hour, day);
    const dir = compassSunDirection(elevation, azimuth);
    if (dir.y <= 0.02) continue;
    const sx = (-GNOMON_HEIGHT * dir.x) / dir.y;
    const sz = (-GNOMON_HEIGHT * dir.z) / dir.y;
    const px = cx + (sx / radius) * R;
    const py = cy + (sz / radius) * R;
    if (Math.hypot(px - cx, py - cy) > R * 0.88) continue;
    ctx.beginPath();
    ctx.arc(px, py, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillText(`${hour}`, px, py + 22);
  }

  // 四正与四隅方位文字
  const cardinals: ReadonlyArray<{ az: number; en: string; zh: string }> = [
    { az: 0, en: 'N', zh: '北' },
    { az: 90, en: 'E', zh: '东' },
    { az: 180, en: 'S', zh: '南' },
    { az: 270, en: 'W', zh: '西' },
  ];
  for (const item of cardinals) {
    const pos = compassToCanvas(item.az, 0.71, R);
    ctx.fillStyle = item.az === 0 ? '#f06a5e' : '#f3d79c';
    ctx.font = '700 52px "Microsoft YaHei", sans-serif';
    ctx.fillText(item.en, pos.x, pos.y - 16);
    ctx.font = '600 34px "Microsoft YaHei", sans-serif';
    ctx.fillText(item.zh, pos.x, pos.y + 30);
  }
  const intercardinals: ReadonlyArray<{ az: number; text: string }> = [
    { az: 45, text: 'NE' },
    { az: 135, text: 'SE' },
    { az: 225, text: 'SW' },
    { az: 315, text: 'NW' },
  ];
  ctx.fillStyle = 'rgba(224, 198, 145, 0.72)';
  ctx.font = '600 26px "Microsoft YaHei", sans-serif';
  for (const item of intercardinals) {
    const pos = compassToCanvas(item.az, 0.72, R);
    ctx.fillText(item.text, pos.x, pos.y);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

/** 扁平菱形指针：局部 +Z 为指向，旋转 rotation.y 即指向对应罗盘方位角 */
function createNeedleGeometry(length: number, halfWidth: number): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(0, -length); // rotateX(-π/2) 后对应世界 +Z
  shape.lineTo(halfWidth, 0);
  shape.lineTo(0, -length * 0.12);
  shape.lineTo(-halfWidth, 0);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.045, bevelEnabled: false });
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, 0.025, 0);
  return geo;
}

function disposeTree(root: THREE.Object3D): void {
  const materials = new Set<THREE.Material>();
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) && !(obj instanceof THREE.Line) && !(obj instanceof THREE.LineLoop)) {
      return;
    }
    obj.geometry.dispose();
    const mat = obj.material;
    if (Array.isArray(mat)) for (const m of mat) materials.add(m);
    else materials.add(mat);
  });
  for (const mat of materials) {
    const textured = mat as THREE.MeshStandardMaterial;
    textured.map?.dispose();
    mat.dispose();
  }
}

export class GroundCompass {
  readonly root: THREE.Group;
  private readonly dial: THREE.Mesh;
  private readonly dialMaterial: THREE.MeshStandardMaterial;
  private readonly sunNeedle: THREE.Mesh;
  private readonly sunNeedleMaterial: THREE.MeshStandardMaterial;
  private readonly sunMarker: THREE.Group;
  private readonly shadowTip: THREE.Group;
  private readonly arcGroup: THREE.Group;
  private readonly scene: THREE.Scene;
  private readonly radius: number;
  private readonly arcRadius: number;
  private day: number;
  private arcVisible = true;

  constructor(scene: THREE.Scene, options: GroundCompassOptions = {}) {
    this.scene = scene;
    this.radius = options.radius ?? DEFAULT_RADIUS;
    this.arcRadius = options.arcRadius ?? DEFAULT_ARC_RADIUS;
    this.day = options.day ?? DEFAULT_SOLAR_DAY;

    this.root = new THREE.Group();
    this.root.name = 'ground-compass';
    this.root.position.set(options.x ?? DEFAULT_X, options.groundY ?? 0, options.z ?? DEFAULT_Z);

    // 石座与黄铜外圈
    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(this.radius + 0.12, this.radius + 0.24, BASE_HEIGHT, 96),
      new THREE.MeshStandardMaterial({ color: STONE, roughness: 0.88, metalness: 0.08 }),
    );
    base.position.y = BASE_HEIGHT / 2;
    base.receiveShadow = true;
    base.castShadow = true;
    this.root.add(base);

    const rim = new THREE.Mesh(
      new THREE.TorusGeometry(this.radius, 0.075, 12, 96),
      new THREE.MeshStandardMaterial({ color: BRASS, roughness: 0.32, metalness: 0.82 }),
    );
    rim.rotation.x = Math.PI / 2;
    rim.position.y = BASE_HEIGHT + 0.02;
    rim.castShadow = true;
    this.root.add(rim);

    // 盘面（程序绘制刻度与当日日影轨迹）
    this.dialMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.72,
      metalness: 0.2,
      map: createDialTexture(this.radius, this.day),
    });
    this.dial = new THREE.Mesh(new THREE.CircleGeometry(this.radius, 96), this.dialMaterial);
    this.dial.rotation.x = -Math.PI / 2;
    this.dial.position.y = BASE_HEIGHT + 0.01;
    this.dial.receiveShadow = true;
    this.root.add(this.dial);

    // 固定指北针：朱红北针指向世界 +Z（北），银灰南针指向 -Z（南）
    const northNeedle = new THREE.Mesh(
      createNeedleGeometry(this.radius * 0.82, 0.2),
      new THREE.MeshStandardMaterial({
        color: NORTH_RED,
        roughness: 0.35,
        metalness: 0.5,
        emissive: new THREE.Color(0x3c0d0a),
      }),
    );
    northNeedle.position.y = BASE_HEIGHT + 0.06;
    northNeedle.castShadow = true;
    this.root.add(northNeedle);

    const southNeedle = new THREE.Mesh(
      createNeedleGeometry(this.radius * 0.72, 0.16),
      new THREE.MeshStandardMaterial({ color: 0xb8c2cc, roughness: 0.35, metalness: 0.7 }),
    );
    southNeedle.position.y = BASE_HEIGHT + 0.06;
    southNeedle.rotation.y = Math.PI;
    this.root.add(southNeedle);

    // 随太阳方位旋转的金色指针
    this.sunNeedleMaterial = new THREE.MeshStandardMaterial({
      color: 0xffcc66,
      roughness: 0.25,
      metalness: 0.65,
      emissive: new THREE.Color(0xffa630),
      emissiveIntensity: 0.45,
    });
    this.sunNeedle = new THREE.Mesh(
      createNeedleGeometry(this.radius * 0.92, 0.14),
      this.sunNeedleMaterial,
    );
    this.sunNeedle.position.y = BASE_HEIGHT + 0.11;
    this.sunNeedle.name = 'compass-sun-needle';
    this.root.add(this.sunNeedle);

    // 中心竖立表针（日晷 gnomon）：由环境主光投下真实日影
    const gnomon = new THREE.Mesh(
      new THREE.CylinderGeometry(0.026, 0.05, GNOMON_HEIGHT, 16),
      new THREE.MeshStandardMaterial({ color: BRASS, roughness: 0.28, metalness: 0.88 }),
    );
    gnomon.position.y = BASE_HEIGHT + GNOMON_HEIGHT / 2;
    gnomon.castShadow = true;
    this.root.add(gnomon);

    const finial = new THREE.Mesh(
      new THREE.SphereGeometry(0.07, 16, 12),
      new THREE.MeshStandardMaterial({ color: BRASS_DARK, roughness: 0.3, metalness: 0.85 }),
    );
    finial.position.y = BASE_HEIGHT + GNOMON_HEIGHT;
    finial.castShadow = true;
    this.root.add(finial);

    // 当前时刻表针影端标记（落在盘面冬至日影轨迹线上）
    this.shadowTip = new THREE.Group();
    this.shadowTip.name = 'compass-shadow-tip';
    const shadowDot = new THREE.Mesh(
      new THREE.CylinderGeometry(0.085, 0.085, 0.02, 16),
      new THREE.MeshBasicMaterial({ color: 0x1b1712 }),
    );
    const shadowRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.12, 0.018, 8, 24),
      new THREE.MeshBasicMaterial({ color: 0xffc978 }),
    );
    shadowRing.rotation.x = Math.PI / 2;
    this.shadowTip.add(shadowDot, shadowRing);
    this.root.add(this.shadowTip);

    // 上空轨迹弧线与太阳球
    this.arcGroup = new THREE.Group();
    this.arcGroup.name = 'compass-solar-arc';
    this.root.add(this.arcGroup);

    this.sunMarker = new THREE.Group();
    this.sunMarker.name = 'compass-sun-marker';
    const core = new THREE.Mesh(
      new THREE.SphereGeometry(0.42, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0xfff1c4 }),
    );
    const halo = new THREE.Mesh(
      new THREE.SphereGeometry(0.95, 16, 12),
      new THREE.MeshBasicMaterial({
        color: 0xffb94d,
        transparent: true,
        opacity: 0.2,
        depthWrite: false,
      }),
    );
    this.sunMarker.add(core, halo);
    this.arcGroup.add(this.sunMarker);

    this.rebuildArc();
    scene.add(this.root);
  }

  /** 重建 12 月指定日的白天轨迹弧线、地平线环与日出 / 正午 / 日落标记 */
  private rebuildArc(): void {
    for (const child of [...this.arcGroup.children]) {
      if (child === this.sunMarker) continue;
      this.arcGroup.remove(child);
      disposeTree(child);
    }

    const info = solarDayInfo(this.day);
    const points: THREE.Vector3[] = [];
    const colors: THREE.Color[] = [];
    const dawn = new THREE.Color(0xff9a5a);
    const noon = new THREE.Color(0xffe6a3);
    const steps = Math.max(2, Math.ceil(info.daylightHours / 0.05));
    for (let i = 0; i <= steps; i += 1) {
      const hour = info.sunrise + (info.daylightHours * i) / steps;
      const { elevation, azimuth } = solarAnglesAtHour(hour, this.day);
      const dir = compassSunDirection(elevation, azimuth);
      points.push(dir.multiplyScalar(this.arcRadius));
      const t = (hour - info.sunrise) / info.daylightHours;
      colors.push(dawn.clone().lerp(noon, Math.sin(Math.PI * t)));
    }
    if (points.length >= 2) {
      const arcGeo = new THREE.BufferGeometry().setFromPoints(points);
      arcGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors.flatMap((c) => [c.r, c.g, c.b]), 3));
      const arc = new THREE.Line(
        arcGeo,
        new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.85 }),
      );
      arc.name = 'compass-day-arc';
      this.arcGroup.add(arc);

      // 细管描边：WebGL 的 LineBasicMaterial 线宽固定 1px，用管体让冬季低弧清晰可见
      const curve = new THREE.CatmullRomCurve3(points);
      const tube = new THREE.Mesh(
        new THREE.TubeGeometry(curve, steps, 0.075, 6, false),
        new THREE.MeshBasicMaterial({ color: 0xf2cf86, transparent: true, opacity: 0.72 }),
      );
      tube.name = 'compass-day-arc-tube';
      this.arcGroup.add(tube);
    }

    // 地平线参考环（半径 = 轨迹弧半径）
    const horizonPoints: THREE.Vector3[] = [];
    for (let az = 0; az < 360; az += 3) {
      const dir = compassSunDirection(0, az);
      horizonPoints.push(dir.multiplyScalar(this.arcRadius));
    }
    const horizon = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(horizonPoints),
      new THREE.LineBasicMaterial({ color: 0xc9a35c, transparent: true, opacity: 0.28 }),
    );
    horizon.name = 'compass-horizon-ring';
    this.arcGroup.add(horizon);

    // 日出 / 正午 / 日落三个标记点
    const marks: ReadonlyArray<{ hour: number; color: number; size: number }> = [
      { hour: info.sunrise, color: 0xff9a5a, size: 0.24 },
      { hour: 12, color: 0xfff0b8, size: 0.32 },
      { hour: info.sunset, color: 0xff9a5a, size: 0.24 },
    ];
    for (const mark of marks) {
      const { elevation, azimuth } = solarAnglesAtHour(mark.hour, this.day);
      const dir = compassSunDirection(elevation, azimuth);
      const dot = new THREE.Mesh(
        new THREE.SphereGeometry(mark.size, 12, 10),
        new THREE.MeshBasicMaterial({ color: mark.color }),
      );
      dot.position.copy(dir).multiplyScalar(this.arcRadius);
      dot.userData.hour = formatSolarHour(mark.hour);
      this.arcGroup.add(dot);
    }
  }

  /** 按当前太阳方向更新金色指针与轨迹上的太阳球 */
  update(sunDir: THREE.Vector3, day = this.day): void {
    if (day !== this.day) this.setDay(day);
    const az = normalizeCompassAngle(THREE.MathUtils.radToDeg(Math.atan2(-sunDir.x, sunDir.z)));
    // 指针局部 +Z 经 rotateY(-az) 后指向世界 (-sin az, 0, cos az)
    this.sunNeedle.rotation.y = -THREE.MathUtils.degToRad(az);
    this.sunNeedleMaterial.emissiveIntensity = sunDir.y > 0 ? 0.45 : 0.08;
    this.sunMarker.visible = sunDir.y > 0 && this.arcVisible;
    if (this.sunMarker.visible) {
      this.sunMarker.position.copy(sunDir).normalize().multiplyScalar(this.arcRadius);
    }

    // 表针影端 = (-h * dir.x / dir.y, -h * dir.z / dir.y)
    const above = sunDir.y > 0.02;
    if (above) {
      const sx = (-GNOMON_HEIGHT * sunDir.x) / sunDir.y;
      const sz = (-GNOMON_HEIGHT * sunDir.z) / sunDir.y;
      this.shadowTip.visible = Math.hypot(sx, sz) < this.radius * 0.94;
      this.shadowTip.position.set(sx, BASE_HEIGHT + 0.035, sz);
    } else {
      this.shadowTip.visible = false;
    }
  }

  /** 切换 12 月日期（1~31），同步重绘盘面日影轨迹与上空弧线 */
  setDay(day: number): void {
    const next = THREE.MathUtils.clamp(Math.round(day), 1, 31);
    if (next === this.day) return;
    this.day = next;
    const oldMap = this.dialMaterial.map;
    this.dialMaterial.map = createDialTexture(this.radius, this.day);
    this.dialMaterial.needsUpdate = true;
    oldMap?.dispose();
    this.rebuildArc();
  }

  getDay(): number {
    return this.day;
  }

  setArcVisible(visible: boolean): void {
    this.arcVisible = visible;
    this.arcGroup.visible = visible;
  }

  dispose(): void {
    this.scene.remove(this.root);
    disposeTree(this.root);
  }
}
