/**
 * 人工湖的程序化无缝贴图：
 * - 湖底鹅卵石（沙缝 + 多色圆润卵石 + 接触阴影）
 * - 岸边青草（与地形草地同尺度的细草叶纹理）
 * 使用固定种子生成，保证每次构建、不同会话视觉一致。
 */
import * as THREE from 'three';

const TILE = 256;
let pebbleTexture: THREE.CanvasTexture | null = null;
let grassTexture: THREE.CanvasTexture | null = null;
let pondWeedTexture: THREE.CanvasTexture | null = null;
let pondSandTexture: THREE.CanvasTexture | null = null;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function prepareCanvas(): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = TILE;
  canvas.height = TILE;
  return canvas.getContext('2d');
}

function toTexture(ctx: CanvasRenderingContext2D): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(ctx.canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/** 无缝绘制：贴近瓦片边缘的图形在九宫格镜像位置重绘 */
function drawWrapped(draw: (ox: number, oy: number) => void): void {
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) draw(dx * TILE, dy * TILE);
  }
}

/** 湖底鹅卵石贴图（沙底 + 多色卵石，256px 无缝平铺） */
export function getLakePebbleTexture(): THREE.Texture {
  if (pebbleTexture) return pebbleTexture;
  const ctx = prepareCanvas();
  if (!ctx) return new THREE.Texture();
  const rand = mulberry32(0x5eed1234);

  ctx.fillStyle = '#a89d84';
  ctx.fillRect(0, 0, TILE, TILE);
  for (let i = 0; i < 900; i += 1) {
    const g = 130 + Math.floor(rand() * 55);
    ctx.fillStyle = `rgba(${g}, ${g - 8}, ${g - 28}, 0.35)`;
    ctx.fillRect(rand() * TILE, rand() * TILE, 1 + rand() * 2, 1 + rand() * 2);
  }

  const palette = [
    '#8b8d80', '#a9a695', '#c2bba4', '#717c76', '#9c8f73',
    '#6f7f7c', '#baa98a', '#8f9c90', '#d0c7ae', '#68726a',
  ];
  const stones = 210;
  for (let i = 0; i < stones; i += 1) {
    const x = rand() * TILE;
    const y = rand() * TILE;
    const rx = 4.5 + rand() * 8.5;
    const ry = rx * (0.62 + rand() * 0.36);
    const angle = rand() * Math.PI;
    const fill = palette[Math.floor(rand() * palette.length)]!;
    drawWrapped((ox, oy) => {
      ctx.save();
      ctx.translate(x + ox, y + oy);
      ctx.rotate(angle);
      ctx.fillStyle = 'rgba(42, 38, 30, 0.32)';
      ctx.beginPath();
      ctx.ellipse(1.2, 1.6, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255, 250, 235, 0.22)';
      ctx.beginPath();
      ctx.ellipse(-rx * 0.22, -ry * 0.24, rx * 0.58, ry * 0.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    });
  }
  pebbleTexture = toTexture(ctx);
  return pebbleTexture;
}

/** 岸边青草贴图（与地形草皮同尺度，256px 无缝平铺） */
export function getLakeGrassTexture(): THREE.Texture {
  if (grassTexture) return grassTexture;
  const ctx = prepareCanvas();
  if (!ctx) return new THREE.Texture();
  const rand = mulberry32(0x67a55);
  // 与地形 TERRAIN_FLAT_COLOR (#76915c) 同色，保证湖岸青草与周围草地无缝衔接
  const [baseR, baseG, baseB] = [118, 145, 92] as const;

  ctx.fillStyle = `rgb(${baseR}, ${baseG}, ${baseB})`;
  ctx.fillRect(0, 0, TILE, TILE);
  for (let i = 0; i < 1200; i += 1) {
    const x = rand() * TILE;
    const y = rand() * TILE;
    const len = 2.5 + rand() * 5.5;
    const lean = (rand() - 0.5) * 3;
    const shade = Math.floor(rand() * 36) - 16;
    ctx.strokeStyle = `rgba(${baseR + shade}, ${baseG + shade + 6}, ${baseB + Math.floor(shade * 0.5)}, 0.55)`;
    ctx.lineWidth = 0.7 + rand() * 0.8;
    drawWrapped((ox, oy) => {
      ctx.beginPath();
      ctx.moveTo(x + ox, y + oy);
      ctx.lineTo(x + ox + lean, y + oy - len);
      ctx.stroke();
    });
  }
  grassTexture = toTexture(ctx);
  return grassTexture;
}

/** 天然湖水底：淤泥 + 水草丛 + 零星小卵石（256px 无缝平铺） */
export function getPondWeedTexture(): THREE.Texture {
  if (pondWeedTexture) return pondWeedTexture;
  const ctx = prepareCanvas();
  if (!ctx) return new THREE.Texture();
  const rand = mulberry32(0x77ee52a1);

  ctx.fillStyle = '#6e7252';
  ctx.fillRect(0, 0, TILE, TILE);
  for (let i = 0; i < 1100; i += 1) {
    const shade = Math.floor(rand() * 40) - 18;
    ctx.fillStyle = `rgba(${110 + shade}, ${114 + shade}, ${82 + Math.floor(shade * 0.6)}, 0.4)`;
    ctx.fillRect(rand() * TILE, rand() * TILE, 1 + rand() * 3, 1 + rand() * 3);
  }
  // 深绿色苔藓斑块
  for (let i = 0; i < 36; i += 1) {
    const x = rand() * TILE;
    const y = rand() * TILE;
    const rx = 8 + rand() * 20;
    const ry = rx * (0.55 + rand() * 0.5);
    drawWrapped((ox, oy) => {
      const grad = ctx.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, rx);
      grad.addColorStop(0, 'rgba(52, 84, 48, 0.36)');
      grad.addColorStop(1, 'rgba(52, 84, 48, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.ellipse(x + ox, y + oy, rx, ry, rand() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    });
  }
  // 零星小卵石
  const stoneColors = ['#8b8a75', '#7e8378', '#a29881', '#697268'];
  for (let i = 0; i < 70; i += 1) {
    const x = rand() * TILE;
    const y = rand() * TILE;
    const rx = 2.2 + rand() * 4.2;
    const ry = rx * (0.6 + rand() * 0.35);
    const angle = rand() * Math.PI;
    const fill = stoneColors[Math.floor(rand() * stoneColors.length)]!;
    drawWrapped((ox, oy) => {
      ctx.save();
      ctx.translate(x + ox, y + oy);
      ctx.rotate(angle);
      ctx.fillStyle = 'rgba(32, 34, 24, 0.28)';
      ctx.beginPath();
      ctx.ellipse(0.6, 0.8, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    });
  }
  // 水草：成簇弯曲的细长叶片
  const weedColors = ['#3d7a45', '#52934e', '#6aa45c', '#33643d', '#78ab64'];
  for (let cluster = 0; cluster < 28; cluster += 1) {
    const cx = rand() * TILE;
    const cy = rand() * TILE;
    const blades = 5 + Math.floor(rand() * 6);
    for (let b = 0; b < blades; b += 1) {
      const x = cx + (rand() - 0.5) * 18;
      const y = cy + (rand() - 0.5) * 18;
      const len = 16 + rand() * 30;
      const sway = (rand() - 0.5) * 18;
      const lean = (rand() - 0.5) * 12;
      ctx.strokeStyle = weedColors[Math.floor(rand() * weedColors.length)]!;
      ctx.lineWidth = 1.6 + rand() * 2.0;
      ctx.lineCap = 'round';
      drawWrapped((ox, oy) => {
        ctx.beginPath();
        ctx.moveTo(x + ox, y + oy);
        ctx.quadraticCurveTo(x + ox + sway * 0.5, y + oy - len * 0.55, x + ox + lean, y + oy - len);
        ctx.stroke();
      });
    }
  }
  pondWeedTexture = toTexture(ctx);
  return pondWeedTexture;
}

/** 天然湖水底「细沙」：浅黄细沙与轻柔沙纹（256px 无缝平铺） */
export function getPondSandTexture(): THREE.Texture {
  if (pondSandTexture) return pondSandTexture;
  const ctx = prepareCanvas();
  if (!ctx) return new THREE.Texture();
  const rand = mulberry32(0x5a4d1122);
  ctx.fillStyle = '#b5a885';
  ctx.fillRect(0, 0, TILE, TILE);
  for (let i = 0; i < 1800; i += 1) {
    const shade = Math.floor(rand() * 34) - 16;
    ctx.fillStyle = `rgba(${181 + shade}, ${168 + shade}, ${133 + Math.floor(shade * 0.7)}, 0.45)`;
    ctx.fillRect(rand() * TILE, rand() * TILE, 1 + rand() * 2, 1 + rand() * 2);
  }
  ctx.strokeStyle = 'rgba(140, 126, 96, 0.18)';
  ctx.lineWidth = 1.4;
  for (let i = 0; i < 26; i += 1) {
    const y = rand() * TILE;
    const amp = 2 + rand() * 4;
    drawWrapped((ox, oy) => {
      ctx.beginPath();
      ctx.moveTo(ox, y + oy);
      for (let x = 0; x <= TILE; x += 16) {
        ctx.lineTo(x + ox, y + oy + Math.sin((x / TILE) * Math.PI * 4 + i) * amp);
      }
      ctx.stroke();
    });
  }
  pondSandTexture = toTexture(ctx);
  return pondSandTexture;
}
