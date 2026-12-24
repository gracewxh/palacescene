import { describe, expect, it } from 'vitest';
import { COMBO_PRESETS } from './combo';
import { getPurlinPos } from './purlin';
import { getRafterData } from './rafter';
import { getTileDim, getGridData } from './tile';
import { resolveDougong } from './dougong';

/**
 * 四出抱厦翼角瓦面（golden2 `四出抱厦.json` / `dataTile.getGridData`）。
 *
 * 抱厦为高起翘族（qiqiao=6）：侧边坡线是正身坡线平移 (9DK, 9DK)，
 * 翼角瓦口角点落在仔角梁起翘点 `roof_qiao_point` 之上，比普通起翘族
 * (4.5DK, 6DK) 高约 0.30 m；早先两族混用导致「翼角瓦低了、没有上翘」。
 */
const GOLD: Record<string, Record<'X' | 'Y', { tip: [number, number, number]; corner: [number, number, number]; sideShift: [number, number] }>> = {
  下檐: {
    X: { tip: [0, 16.244368, 0.108808], corner: [18.782537, 16.806301, 0.797169], sideShift: [0.576, 0.576] },
    Y: { tip: [18.356365, 0, 0.108808], corner: [18.918297, 16.67053, 0.797167], sideShift: [0.576, 0.576] },
  },
  东西抱厦: {
    X: { tip: [0, 4.980366, 0.108808], corner: [23.710537, 5.5423, 0.797169], sideShift: [0.576, 0.576] },
    Y: { tip: [23.284367, 0, 0.108808], corner: [23.8463, 5.406534, 0.797168], sideShift: [0.576, 0.576] },
  },
  南北抱厦: {
    X: { tip: [0, 6.388366, 0.108808], corner: [22.302536, 6.950301, 0.797169], sideShift: [0.576, 0.576] },
    Y: { tip: [21.876366, 0, 0.108808], corner: [22.438299, 6.814533, 0.797168], sideShift: [0.576, 0.576] },
  },
  上檐: {
    X: { tip: [0, 13.771544, 0.414825], corner: [16.444689, 14.502396, 1.229223], sideShift: [0.72, 0.72] },
    Y: { tip: [15.883542, 0, 0.414825], corner: [16.614395, 14.33269, 1.229224], sideShift: [0.72, 0.72] },
  },
};

describe('四出抱厦翼角瓦面起伏', () => {
  const preset = COMBO_PRESETS.find((x) => x.id === '四出抱厦')!;
  for (const inst of preset.instances) {
    const b = inst.b;
    const purlins = getPurlinPos(b);
    const rafters = getRafterData(b, purlins);
    const rafterPos = resolveDougong(b).extend > 1e-9 ? purlins.slice(1) : purlins;
    const grids = getGridData(b, rafters, rafterPos, getTileDim(b));

    it(`${inst.id}：瓦口与翼角角点对齐黄金，侧坡线抬升 9DK`, () => {
      const ref = GOLD[inst.id];
      expect(ref).toBeDefined();
      for (const g of grids) {
        const d = g.direction as 'X' | 'Y';
        const r = ref[d];
        const eave = g.eaveCurve.curvePoints;
        // 瓦口（正身檐口）与檐角
        for (let i = 0; i < 3; i++) {
          expect(eave[0][i]).toBeCloseTo(r.tip[i], 4);
          expect(eave[2][i]).toBeCloseTo(r.corner[i], 4);
        }
        // 侧边坡线首点 = 檐角；内部点 = 正身坡线 + (9DK, 9DK)
        expect(g.sideCurve.curvePoints[0]).toEqual(eave[2]);
        const k = d === 'X' ? 1 : 0;
        for (let j = 1; j < g.tileCurve.curvePoints.length; j++) {
          expect(g.sideCurve.curvePoints[j][k] - g.tileCurve.curvePoints[j][k]).toBeCloseTo(r.sideShift[0], 4);
          expect(g.sideCurve.curvePoints[j][2] - g.tileCurve.curvePoints[j][2]).toBeCloseTo(r.sideShift[1], 4);
        }
        // 贝塞尔左柄的高度与主轴落在正身檐口段末端
        const hl = g.eaveCurve.bezierPoints![2][1];
        expect(hl[k]).toBeCloseTo(r.tip[k], 4);
        expect(hl[2]).toBeCloseTo(r.tip[2], 4);
      }
    });
  }
});
