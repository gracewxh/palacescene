/**
 * 古建踏跺点选（BuildingStepTool）核心决策测试。
 * 覆盖：外檐相邻柱对新增 / 再点删除、内檐与不相邻拒绝、柱对归一化、
 * 以及写入后 step_side 置 custom 的语义（后者在 store 补丁层验证）。
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_BDATA } from '../building/core/spec';
import { getFloorGrid, parseStepList } from '../building/core/spec';
import { patchBuildingParams } from '../building/params';
import { planStepPick } from './BuildingStepTool';

const { netX, netY } = getFloorGrid(DEFAULT_BDATA);
const xRooms = netX.length - 1;
const yRooms = netY.length - 1;

describe('planStepPick（踏跺点选决策）', () => {
  it('点前檐明间相邻柱对 → 新增一座踏跺', () => {
    const b = { ...DEFAULT_BDATA, step_list: '' };
    const plan = planStepPick(b, netX, netY, '1/0', '2/0');
    expect(plan.valid).toBe(true);
    expect(plan.added).toBe(true);
    expect(parseStepList(plan.list)).toEqual([['1/0', '2/0']]);
  });

  it('再点同一开间 → 删除该踏跺（切换语义）', () => {
    const b = { ...DEFAULT_BDATA, step_list: '1/0#2/0,' };
    const plan = planStepPick(b, netX, netY, '1/0', '2/0');
    expect(plan.valid).toBe(true);
    expect(plan.added).toBe(false);
    expect(parseStepList(plan.list)).toEqual([]);
  });

  it('柱对顺序颠倒按归一化去重：2/0 → 1/0 同样识别为已存在', () => {
    const b = { ...DEFAULT_BDATA, step_list: '1/0#2/0,' };
    const plan = planStepPick(b, netX, netY, '2/0', '1/0');
    expect(plan.valid).toBe(true);
    expect(plan.added).toBe(false);
    expect(parseStepList(plan.list)).toEqual([]);
  });

  it('内檐柱对（非外檐线）→ 拒绝，表不变', () => {
    // yRooms>=2 时取一条内檐线（y=1）上的相邻柱对
    if (yRooms < 2) return;
    const b = { ...DEFAULT_BDATA, step_list: '' };
    const plan = planStepPick(b, netX, netY, '1/1', '2/1');
    expect(plan.valid).toBe(false);
    expect(plan.list).toBe(b.step_list);
  });

  it('不相邻 / 越界柱对 → 拒绝', () => {
    const b = { ...DEFAULT_BDATA, step_list: '' };
    expect(planStepPick(b, netX, netY, '0/0', '2/0').valid).toBe(false); // 不相邻
    expect(planStepPick(b, netX, netY, `${xRooms + 5}/0`, `${xRooms + 6}/0`).valid).toBe(false); // 越界
  });

  it('写入 store 补丁链：step_side=custom 时 pruneStepList 不裁掉合法新踏跺', () => {
    const b = { ...DEFAULT_BDATA, step_list: '' };
    const plan = planStepPick(b, netX, netY, '1/0', '2/0');
    // 工具实际写入：step_list + step_side=custom 一起 patch
    const next = patchBuildingParams(b, { step_list: plan.list, step_side: 'custom' });
    expect(next.step_side).toBe('custom');
    expect(parseStepList(next.step_list)).toEqual([['1/0', '2/0']]);
  });

  it('多座累积：新增两座后列表含两项，删一座剩一项', () => {
    let list = '';
    const b1 = { ...DEFAULT_BDATA, step_list: list };
    list = planStepPick(b1, netX, netY, '0/0', '1/0').list;
    const b2 = { ...DEFAULT_BDATA, step_list: list };
    list = planStepPick(b2, netX, netY, '1/0', '2/0').list;
    expect(parseStepList(list)).toHaveLength(2);
    const b3 = { ...DEFAULT_BDATA, step_list: list };
    list = planStepPick(b3, netX, netY, '0/0', '1/0').list;
    expect(parseStepList(list)).toEqual([['1/0', '2/0']]);
  });
});
