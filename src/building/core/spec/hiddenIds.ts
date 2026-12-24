/**
 * 组合建筑的重复构件隐藏标记（ACA `bData.hidden_ids`）
 * ---------------------------------------------------------------------------
 * 勾连搭 / 组合建筑里，相邻两体会各自生成接缝处的柱、枋、雀替，位置严格重合
 * → z-fighting。源数据按「谁被隐藏」给出标记，例如一殿一卷垂花门的「垂花柱」：
 *
 *   hidden_ids: 'fang#0/1#1/1,pillar#0/1,pillar#1/1'
 *
 * 格式：逗号分隔，每项 `类型#ID`：
 *   · `fang#i/j#k/l`   —— 柱对 ID，与 `FangItem.fangID` / `QuetiItem.fangID` 同格式。
 *                          额枋族三类（大额枋 / 由额垫板 / 小额枋）1:1 共用该 ID。
 *   · `pillar#i/j`     —— 柱位 ID，与 `BodyItem.id` / `PillarItem.pillarID` 同格式。
 *   · `queti#i/j#k/l`  —— 开间 ID，实际与 fang 的柱对 ID 同格式。
 *
 * 本模块只做「字符串 → 集合」的解析，不决定谁消费。单栋建筑标记为空串，
 * 解析结果为空集，所有构建器行为保持不变。
 */

export interface HiddenIds {
  readonly fang: ReadonlySet<string>;
  readonly pillar: ReadonlySet<string>;
  readonly queti: ReadonlySet<string>;
}

const EMPTY: HiddenIds = {
  fang: new Set<string>(),
  pillar: new Set<string>(),
  queti: new Set<string>(),
};

/**
 * 解析 hidden_ids。未知类型 / 空 ID / 空白项一律忽略，避免脏数据误伤构件。
 * 传入空串（单栋的默认值）直接返回共享空集。
 */
export function parseHiddenIds(raw: string | null | undefined): HiddenIds {
  if (!raw || typeof raw !== 'string') return EMPTY;
  const fang = new Set<string>();
  const pillar = new Set<string>();
  const queti = new Set<string>();

  for (const token of raw.split(',')) {
    const item = token.trim();
    if (item === '') continue;
    const hash = item.indexOf('#');
    if (hash < 0) continue;
    const kind = item.slice(0, hash);
    const id = item.slice(hash + 1).trim();
    if (id === '') continue;
    if (kind === 'fang') fang.add(id);
    else if (kind === 'pillar') pillar.add(id);
    else if (kind === 'queti') queti.add(id);
  }

  if (fang.size === 0 && pillar.size === 0 && queti.size === 0) return EMPTY;
  return { fang, pillar, queti };
}

/**
 * 把隐藏柱位 ID（`pillar#i/j`）解析成柱网平面坐标集合，供不认柱位 ID 的层
 * （斗栱按 placement 的 x/y 摆位）按坐标过滤重合构件。
 *
 * `i/j` 是柱网下标：i → netX[i]、j → netY[j]（与 `getPillarData` 里
 * `id = `${x}/${y}`` 的口径一致）。越界 / 脏 ID 忽略。
 * 坐标量化到 0.001 m 作 key，调用方用 `pointHiddenAt()` 做容差匹配。
 */
export function hiddenPillarPoints(
  netX: readonly number[],
  netY: readonly number[],
  hidden: ReadonlySet<string> | null | undefined,
): Set<string> {
  const out = new Set<string>();
  if (!hidden || hidden.size === 0) return out;
  for (const id of hidden) {
    const hash = id.indexOf('/');
    if (hash < 0) continue;
    const i = Number(id.slice(0, hash));
    const j = Number(id.slice(hash + 1));
    if (!Number.isInteger(i) || !Number.isInteger(j)) continue;
    const x = netX[i];
    const y = netY[j];
    if (x === undefined || y === undefined) continue;
    out.add(`${x.toFixed(3)},${y.toFixed(3)}`);
  }
  return out;
}

/** 平面点 (x,y) 是否命中隐藏柱位坐标集合（0.01 m 容差，覆盖网格浮点精度差） */
export function pointHiddenAt(points: ReadonlySet<string>, x: number, y: number): boolean {
  if (points.size === 0) return false;
  // 先精确命中
  if (points.has(`${x.toFixed(3)},${y.toFixed(3)}`)) return true;
  // 容差：枚举隐藏柱位坐标（与斗栱同源，通常精确命中；此处兜住浮点精度差）
  for (const key of points) {
    const comma = key.indexOf(',');
    const px = Number(key.slice(0, comma));
    const py = Number(key.slice(comma + 1));
    if (Math.abs(px - x) < 0.01 && Math.abs(py - y) < 0.01) return true;
  }
  return false;
}
