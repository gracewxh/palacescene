// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { COMBO_PRESETS } from './combo'
import { computeSplice, dgMasked, roofSurface, type ClipRegion } from './splice'
import { getSupplementBaotouBeams, getUpperFrameData } from './beam-frame'
import { getWangbanData, getPurlinPos, getRafterData, getCornerRafterData, getTileDim, resolveDougong, bojiTopZ } from './index'
import { up } from '../../scene/geom'
import { instanceQuaternion } from '../../scene/instance'
import { Matrix4, Vector3 } from 'three'
import { getBawangquanData, getEfangData } from './fang'
import { roofOrigin } from './dougong'
import { getFloorGrid } from './floor'
import { getDougongLayout } from './dg-layout'
import { getDgFangData } from './dg-fang'
import { hiddenPillarPoints, parseHiddenIds, pointHiddenAt } from './hiddenIds'
import { ACA_CLIP_MAX_PLANES, ACA_CLIP_MAX_REGIONS } from '../../scene/builders/splice'
import { tileDataOf, computeTileBatches } from '../../scene/builders/tile'
import { TILE_NODE } from '../../scene/tile-geo'

function inside(r: ClipRegion, x: number, y: number, z: number): boolean {
  return r.planes.every((p) => p.n[0] * x + p.n[1] * y + p.n[2] * z + p.d > 0)
}

function discarded(regs: ClipRegion[], x: number, z: number, y = 0): boolean {
  return regs.some((r) => inside(r, x, y, z))
}

/** 在 [z0, z1] 内二分裁剪翻转点（两端丢弃状态不同才有解） */
function findEdge(regs: ClipRegion[], x: number, z0: number, z1: number): number | null {
  if (discarded(regs, x, z0) === discarded(regs, x, z1)) return null
  let lo = z0
  let hi = z1
  for (let k = 0; k < 26; k++) {
    const mid = (lo + hi) / 2
    if (discarded(regs, x, mid) === discarded(regs, x, z0)) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

/** 渲染层 `TileLayer` 分流口径：`ridge` 只裁屋脊，`tile` 只裁瓦面/木构，`eave` 只裁檐口瓦 */
const tileOf = (regs: ClipRegion[]) => regs.filter((c) => c.target !== 'ridge' && c.target !== 'eave')

const failures: string[] = []
const fail = (msg: string) => { failures.push(msg) }

describe('工字顶组合沿真实交线裁剪（building-main docs/80 口径）', () => {
  beforeEach(() => { failures.length = 0 })
  it('交线精度 / 互补无洞 / 翼角 / 屋脊 / 斗拱', () => {
  const preset = COMBO_PRESETS.find((p) => p.id === '工字顶组合')
  if (!preset) fail('未找到工字顶组合预设')
  if (preset) {
    const res = computeSplice(preset.instances as never)
    const iFront = preset.instances.findIndex((it) => it.id === '前殿')
    const iBack = preset.instances.findIndex((it) => it.id === '后殿')
    const iCorr = preset.instances.findIndex((it) => it.id === '穿廊')
    const front = preset.instances[iFront]
    const back = preset.instances[iBack]
    const corr = preset.instances[iCorr]
    const frontRegs = res.cuts[iFront] ?? []
    const backRegs = res.cuts[iBack] ?? []
    const corrRegs = res.cuts[iCorr] ?? []
    const frontTile = tileOf(frontRegs)
    const backTile = tileOf(backRegs)
    const netYCorr = getFloorGrid(corr.b).netY
    const halfYCorr = Math.max(...netYCorr.map(Math.abs))

    // 1. 结构 / 上限 / 不分 target / 不设 keepRidge
    //    与平行式抱厦同一口径：穿廊不分瓦面 / 屋脊 / 木构，统一按大殿屋面高度场裁
    for (const [name, regs] of [
      ['前殿', frontRegs],
      ['后殿', backRegs],
      ['穿廊', corrRegs],
    ] as const) {
      if (!regs.length) fail(`${name}没有裁剪区域`)
      if (regs.some((r) => r.mode !== 'intersect' || r.scope !== 'roof'))
        fail(`${name}裁剪区域应为 intersect/roof`)
      if (regs.some((r) => r.keepRidge)) fail(`${name}不应设 keepRidge`)
      if (regs.some((r) => r.target)) fail(`${name}不应带 target（不做瓦面 / 屋脊分流）`)
      const planes = regs.reduce((s, r) => s + r.planes.length, 0)
      if (regs.length > ACA_CLIP_MAX_REGIONS || planes > ACA_CLIP_MAX_PLANES)
        fail(`${name}裁剪超出着色器上限：${regs.length} 区 / ${planes} 面`)
    }
    // 大殿侧：3 面竖直分段（沿真实交线）；穿廊侧：4 面（x 夹取 + 交线门限 + 同坡斜切面）
    for (const [name, regs, count] of [
      ['前殿', frontTile, 3],
      ['后殿', backTile, 3],
      ['穿廊', corrRegs, 4],
    ] as const) {
      if (regs.some((r) => r.planes.length !== count))
        fail(`${name}应全部是 ${count} 面分段裁剪`)
      if (count === 3 && regs.some((r) => r.planes.some((p) => Math.abs(p.n[1]) > 1e-9)))
        fail(`${name}应全部是竖直切平面`)
      if (count === 4 && regs.some((r) =>
        r.planes.filter((p) => Math.abs(p.n[1]) > 0.5).length !== 1 ||
        r.planes.filter((p) => Math.abs(p.n[1]) > 0.5)[0]?.n[1] >= 0))
        fail(`${name}应有且仅有 1 个向下丢弃的同坡斜切面`)
    }

    // 2. 瓦面交线精度：真实瓦面求交（两片 buildTileMesh 网格）参照值
    //    [x, 穿廊×前殿 的交线 z, 穿廊×后殿 的交线 z]
    const seamRef: [number, number, number][] = [
      [-4.2, -5.303, 5.302],
      [-4.0, -5.501, 5.501],
      [-3.6, -5.892, 5.896],
      [-3.2, -6.295, 6.308],
      [-2.8, -6.817, 6.839],
      [-2.4, -7.115, 7.126],
      [-2.0, -7.06, 7.07],
      [-1.2, -7.018, 7.028],
      [-0.4, -7.018, 7.028],
      [0.4, -7.018, 7.028],
      [1.2, -7.019, 7.028],
      [2.0, -7.061, 7.069],
      [2.4, -7.116, 7.125],
      [2.8, -6.812, 6.843],
      [3.2, -6.292, 6.311],
      [3.6, -5.889, 5.898],
      [4.0, -5.499, 5.503],
      [4.2, -5.301, 5.304],
    ]
    const TOL = 0.06
    for (const [x, zf, zb] of seamRef) {
      for (const [label, hallRegs, zRef, hallDiscardsBelow] of [
        ['前殿', frontTile, zf, false],
        ['后殿', backTile, zb, true],
      ] as const) {
        const hallE = findEdge(hallRegs, x, zRef - 0.35, zRef + 0.35)
        // 穿廊侧交线门限在 y=0 处独立生效（此时高度场斜面恒真），不再外挪 SHAN_OUTSET
        const corrE = findEdge(corrRegs, x, zRef - 0.35, zRef + 0.35)
        if (hallE == null) fail(`${label} x=${x} 处没有裁剪边界（应在 ${zRef} 附近）`)
        else if (Math.abs(hallE - zRef) > TOL)
          fail(`${label} x=${x} 交线偏差：参照 ${zRef}，实际 ${hallE.toFixed(3)}`)
        if (corrE == null) fail(`穿廊 x=${x} 处没有交线门限（应在 ${zRef.toFixed(3)} 附近）`)
        else if (Math.abs(corrE - zRef) > TOL)
          fail(`穿廊 x=${x} 交线门限偏差：参照 ${zRef.toFixed(3)}，实际 ${corrE.toFixed(3)}`)
        // 方向：大殿丢朝穿廊一侧，穿廊丢朝大殿一侧（高出殿瓦的构件由高度场斜面保留）
        if (discarded(hallRegs, x, zRef + (hallDiscardsBelow ? -0.08 : 0.08)) !== true)
          fail(`${label} x=${x} 朝穿廊一侧未裁`)
        if (discarded(hallRegs, x, zRef + (hallDiscardsBelow ? 0.08 : -0.08)) !== false)
          fail(`${label} x=${x} 远离穿廊一侧被误裁`)
        if (discarded(corrRegs, x, zRef + (hallDiscardsBelow ? 0.08 : -0.08)) !== true)
          fail(`穿廊 x=${x} 插进${label}一侧未裁`)
        if (discarded(corrRegs, x, zRef + (hallDiscardsBelow ? -0.08 : 0.08)) !== false)
          fail(`穿廊 x=${x} 外侧被误裁`)
      }
    }

    // 3. 互补 / 无洞 / 不误裁（瓦面交线，按瓦面组判）
    //    旧实现「穿廊直线坡面」把大殿多切，和穿廊一起丢 → 檐口内侧开洞
    if (!discarded(corrRegs, 0, -8.0)) fail('穿廊在 (0,-8) 插入前殿段未裁')
    if (discarded(frontRegs, 0, -8.0)) fail('前殿在 (0,-8) 被误裁（旧实现此处两侧都丢 → 洞）')
    if (discarded(corrRegs, 0, -6.0)) fail('穿廊在 (0,-6) 被误裁（此处穿廊高于前殿）')
    if (!discarded(frontRegs, 0, -6.0)) fail('前殿在 (0,-6) 被穿廊盖住处未裁')
    if (!discarded(corrRegs, 0, 8.0)) fail('穿廊在 (0,8) 插入后殿段未裁')
    if (discarded(backRegs, 0, 8.0)) fail('后殿在 (0,8) 被误裁')
    if (discarded(corrRegs, 0, 6.0)) fail('穿廊在 (0,6) 被误裁')
    if (!discarded(backRegs, 0, 6.0)) fail('后殿在 (0,6) 被穿廊盖住处未裁')
    // 穿廊中段、前殿前半、后殿后半不动
    for (const [x, z] of [
      [0, 0],
      [2, 0],
      [0, -5.2],
      [0, 5.2],
      [-2, -3],
    ] as const) {
      if (discarded(corrRegs, x, z)) fail(`穿廊在 (${x},${z}) 被误裁`)
    }
    for (const [x, z] of [
      [0, -15],
      [5, -16],
      [-6, -12],
    ] as const) {
      if (discarded(frontRegs, x, z)) fail(`前殿在 (${x},${z}) 被误裁`)
    }
    for (const [x, z] of [
      [0, 12],
      [-5, 13],
      [6, 10],
    ] as const) {
      if (discarded(backRegs, x, z)) fail(`后殿在 (${x},${z}) 被误裁`)
    }
    // 大殿边间（穿廊瓦面半宽之外）保留
    for (const x of [-6, -5, 5, 6]) {
      if (discarded(frontRegs, x, -7.5)) fail(`前殿边间 (${x},-7.5) 被误裁`)
      if (discarded(backRegs, x, 7.5)) fail(`后殿边间 (${x},7.5) 被误裁`)
    }
    // 任一点不会两侧同时被裁
    let both = 0
    for (let x = -4.6; x <= 4.601; x += 0.1) {
      for (let z = -9.4; z <= -4.901; z += 0.1) {
        if (discarded(corrRegs, x, z) && discarded(frontRegs, x, z)) both++
      }
      for (let z = 4.901; z <= 9.4; z += 0.1) {
        if (discarded(corrRegs, x, z) && discarded(backRegs, x, z)) both++
      }
    }
    if (both) fail(`有 ${both} 个采样点两侧同时被裁（会漏天窗）`)

    // 3.5 翼角（交线追踪终点 |x|≈4.2 以外到 ±4.78）沿首尾斜率外推后整块切净
    for (const [x, z, want, note] of [
      [4.4, -5.7, true, '右前翼角'],
      [-4.4, -5.7, true, '左前翼角'],
      [4.72, -5.7, true, '右前翼角外缘'],
      [4.7, -7.0, true, '右前翼角尖'],
      [4.4, -4.9, false, '前侧交线之外'],
      [4.4, 5.7, true, '右后翼角'],
      [-4.72, 5.7, true, '左后翼角外缘'],
      [4.4, 4.9, false, '后侧交线之外'],
    ] as const) {
      if (discarded(corrRegs, x, z) !== want)
        fail(`穿廊翼角 ${note} (${x},${z}) 应${want ? '被裁' : '保留'}`)
    }
    // 3.55 山面博风板：高出正殿瓦面的板身由高度场斜面自然保留，
    //     只裁掉低于殿瓦、本应没入其下的檐口端
    {
      const pts = getPurlinPos(corr.b)
      const raft = getRafterData(corr.b, pts)
      const rp = resolveDougong(corr.b).extend > 1e-9 ? pts.slice(1) : pts
      const bf = getWangbanData(
        corr.b, rp, raft,
        getCornerRafterData(corr.b, pts, raft),
        bojiTopZ(corr.b, rp, getTileDim(corr.b)),
      ).find((it) => it.type === 'bofeng')
      if (!bf?.ridgeCurveVerts?.length) {
        fail('穿廊缺少山面博风板曲线')
      } else {
        const q = instanceQuaternion(corr.rotation)
        const ro = roofOrigin(corr.b)
        const base = new Vector3(...up(...corr.location))
        const sb2 = roofSurface(back)
        let kept = 0, below = 0
        for (const v of bf.ridgeCurveVerts) {
          const w = new Vector3(...up(v[0], v[1], v[2])).applyQuaternion(q).add(base)
          const y = w.y + ro
          const hHall = sb2?.h(w.x - back.location[0], w.z - back.location[1])
          if (hHall == null) continue
          const isCut = discarded(corrRegs, w.x, w.z, y)
          if (y > hHall + 0.45) {
            kept++
            if (isCut) fail(`穿廊博风板高出殿瓦 ${(y - hHall).toFixed(2)} m 处 (${w.x.toFixed(2)},${w.z.toFixed(2)}) 被腰斩`)
          } else if (y < hHall - 0.1) {
            below++
            if (!isCut) fail('穿廊博风板低于殿瓦的檐口端未被裁')
          }
        }
        if (kept < 3 || below < 1) fail(`穿廊博风板采样不足：kept=${kept} below=${below}`)
      }
    }
    //     屋脊与其他屋面构件走同一条大殿屋面高度场斜切面：戗脊 / 走兽 / 套兽 /
    //     脊端全部顺坡裁净，山面垂脊 / 垂兽高出殿瓦自然保留
    const sf = roofSurface(front)
    const sb = roofSurface(back)
    if (!sf || !sb) fail('正殿瓦面高度场构建失败')
    const hF = (x: number, z: number) => sf?.h(x - front.location[0], z - front.location[1])
    const hB = (x: number, z: number) => sb?.h(x - back.location[0], z - back.location[1])
    //     真实脊件实例的世界高度（tileDataOf + computeTileBatches 实测）：
    //     戗脊 / 走兽 / 套兽 / 脊端压在殿瓦上或深入殿内，必须全部裁净
    for (const [x, z, h, want, note] of [
      [3.26, -7.77, 6.74, true, '前戗脊'],
      [3.55, -8.05, 6.67, true, '前戗脊'],
      [3.75, -8.24, 7.11, true, '前跑兽'],
      [4.02, -8.50, 7.06, true, '前跑兽'],
      [4.30, -8.78, 7.00, true, '前跑兽'],
      [4.63, -9.03, 6.93, true, '前跑兽'],
      [4.53, -9.11, 6.24, true, '前套兽'],
      [4.90, -9.24, 6.39, true, '前脊端'],
      [-4.63, -9.03, 6.93, true, '左前跑兽'],
      [-4.53, 9.11, 6.24, true, '后套兽'],
    ] as const) {
      if (discarded(corrRegs, x, z, h) !== want)
        fail(`穿廊翼角戗脊/走兽 ${note} (${x},${z},${h}) 应${want ? '被裁' : '保留'}`)
    }
    //     两山垂脊 / 垂兽（z≈±7.12，只比瓦面交线深 0.1 m）整条保留，不被半截切掉
    for (const x of [-1.6, -1.2, -0.8, -0.4, 0, 0.4, 0.8, 1.2, 1.6]) {
      for (const z of [-7.12, 7.12]) {
        if (discarded(corrRegs, x, z, 6.90))
          fail(`穿廊屋脊 (${x},${z}) 被误裁（两山垂脊/垂兽应保留）`)
      }
    }
    //     斜切面与正殿瓦面**同向同坡**（倍率 1、零陡坡增益），
    //     在交线中段高出殿瓦 0.36（瓦壳整层切净），与平行式抱厦完全同口径
    for (const [label, sign, hHall] of [
      ['前殿', -1, hF],
      ['后殿', 1, hB],
    ] as const) {
      const zAnchor = sign * 7.02
      const hallSlope = ((hHall(0, zAnchor + sign * 2.0) ?? 0) - (hHall(0, zAnchor) ?? 0)) / (sign * 2.0)
      const regs = corrRegs.filter((r) => {
        const zb = r.planes.find((p) => Math.abs(p.n[1]) < 1e-9 && Math.abs(p.n[2]) > 0.5)
        return zb && Math.sign(zb.n[2]) === sign
      })
      if (!regs.length) { fail(`${label}侧缺少高度场斜切区域`); continue }
      for (const r of regs) {
        const sp = r.planes.find((p) => Math.abs(p.n[1]) > 0.5)!
        const cutSlope = sp.n[2] / -sp.n[1]
        if (cutSlope * hallSlope <= 0 || Math.abs(cutSlope / hallSlope - 1) > 0.05)
          fail(`${label}侧斜切面未沿正殿屋面同坡：cutSlope=${cutSlope.toFixed(3)} hallSlope=${hallSlope.toFixed(3)}`)
        const yPlane = -(sp.n[2] * zAnchor + sp.d) / sp.n[1]
        const yHall = hHall(0, zAnchor)
        if (yHall == null || Math.abs(yPlane - yHall - 0.36) > 0.08)
          fail(`${label}侧斜切面在 z=${zAnchor} 处高出殿瓦 ${(yPlane - (yHall ?? 0)).toFixed(2)}，应约 0.36`)
      }
      // 朝殿侧戗脊/走兽所在高度全裁；穿廊侧（山面线以外）不受影响
      for (const x of [2.8, 3.2, 3.6, 4.0, 4.4, 4.72]) {
        const zIn = zAnchor + sign * 0.8
        const zOut = zAnchor - sign * 0.8
        const hHallAt = hHall(x, zIn)
        if (hHallAt == null) { fail(`正殿瓦面 x=${x} z=${zIn} 无高度`); continue }
        if (!discarded(corrRegs, x, zIn, hHallAt + 0.35))
          fail(`穿廊 x=${x} ${label}侧戗脊/走兽（殿瓦上方 ${(hHallAt + 0.35).toFixed(2)}）未裁`)
        if (discarded(corrRegs, x, zOut, hHallAt + 2.0))
          fail(`穿廊 x=${x} ${label}侧穿廊一侧被误裁`)
      }
    }

    // 4. 斗拱隐藏：按柱网口径
    const frontMask = res.dgMasks[iFront]
    const backMask = res.dgMasks[iBack]
    const corrMask = res.dgMasks[iCorr]
    if (!frontMask || !backMask || !corrMask) fail('工字顶三个实例都应有斗拱隐藏规则')
    const netYF = getFloorGrid(front.b).netY
    const netYB = getFloorGrid(back.b).netY
    const yF = netYF[netYF.length - 1] // +halfY（贴穿廊的檐口排）
    const yB = netYB[0] // -halfY（贴穿廊的檐口排）
    // 前殿贴穿廊那排（y>0）：只隐藏 |x| ≤ 穿廊柱网半宽
    if (dgMasked(frontMask, 0, yF, true) !== true) fail('前殿贴穿廊檐口斗拱未隐藏')
    if (dgMasked(frontMask, halfYCorr, yF, true) !== true) fail('前殿窗口边界（穿廊柱网）斗拱未隐藏')
    if (dgMasked(frontMask, halfYCorr + 0.7, yF, true) !== false)
      fail('前殿边间斗拱被误隐藏（窗口应按穿廊柱网而不是出檐）')
    if (dgMasked(frontMask, 0, -yF, true) !== false) fail('前殿另一侧檐口斗拱被误隐藏')
    // 后殿贴穿廊那排（y<0）
    if (dgMasked(backMask, 0, yB, true) !== true) fail('后殿贴穿廊檐口斗拱未隐藏')
    if (dgMasked(backMask, halfYCorr + 0.7, yB, true) !== false) fail('后殿边间斗拱被误隐藏')
    if (dgMasked(backMask, 0, -yB, true) !== false) fail('后殿另一侧檐口斗拱被误隐藏')
    for (const [name, mask, want] of [
      ['前殿', frontMask, halfYCorr],
      ['后殿', backMask, halfYCorr],
    ] as const) {
      const win = mask?.rules[0]?.window
      if (!win || Math.abs(win.min + want) > 1e-6 || Math.abs(win.max - want) > 1e-6)
        fail(`${name}隐藏窗口应为穿廊柱网 ±${want}，实际 ${JSON.stringify(win)}`)
    }
    // 穿廊：贴大殿的两个山面整排平身科隐藏；四角角科由 hidden_ids 补齐隐藏
    const xCorr = getFloorGrid(corr.b).halfX
    const corrGrid = getFloorGrid(corr.b)
    const corrHP = hiddenPillarPoints(corrGrid.netX, corrGrid.netY, parseHiddenIds(corr.hiddenIds).pillar)
    if (dgMasked(corrMask, xCorr, 0, true) !== true) fail('穿廊贴大殿的山面平身科未隐藏')
    if (dgMasked(corrMask, -xCorr, 1.06, true) !== true) fail('穿廊另一端山面平身科未隐藏')
    if (dgMasked(corrMask, 0, halfYCorr, true) !== false) fail('穿廊长檐那排斗拱被误隐藏')
    // 通长枋 / 平板枋：穿廊山面整侧收掉，大殿檐口保持整根
    if (dgMasked(corrMask, xCorr, 0, false) !== true) fail('穿廊山面通长枋/平板枋应整侧隐藏')
    if (dgMasked(corrMask, 0, halfYCorr, false) !== false) fail('穿廊长檐通长枋/平板枋被误隐藏')
    if (dgMasked(frontMask, 0, yF, false) !== false) fail('前殿檐口通长枋/平板枋不应被窗口规则隐藏')

    // 数量口径（与 buildDougong 一致：dgMask + hiddenPillarPoints 联合判定）
    const countHidden = (b: typeof front.b, mask: typeof frontMask, hp: ReadonlySet<string>) => {
      const L = getDougongLayout(b)
      const hid = L.items.filter((q) => dgMasked(mask, q.x, q.y) || pointHiddenAt(hp, q.x, q.y))
      return {
        hid: hid.length,
        pillar: hid.filter((q) => q.kind === 'pillar').length,
        fillgap: hid.filter((q) => q.kind === 'fillgap').length,
        corner: hid.filter((q) => q.kind === 'corner').length,
        total: L.items.length,
        cornersKept: L.items.filter(
          (q) => q.kind === 'corner' && !dgMasked(mask, q.x, q.y) && !pointHiddenAt(hp, q.x, q.y),
        ).length,
      }
    }
    const hf = countHidden(front.b, frontMask, new Set())
    const hb = countHidden(back.b, backMask, new Set())
    const hc = countHidden(corr.b, corrMask, corrHP)
    if (hf.hid !== 8 || hf.pillar !== 2 || hf.fillgap !== 6)
      fail(`前殿应隐藏 8 攒（2 柱头科 + 6 平身科），实际 ${JSON.stringify(hf)}`)
    if (hb.hid !== 8 || hb.pillar !== 2 || hb.fillgap !== 6)
      fail(`后殿应隐藏 8 攒（2 柱头科 + 6 平身科），实际 ${JSON.stringify(hb)}`)
    if (hc.hid !== 16 || hc.fillgap !== 12 || hc.pillar !== 0 || hc.corner !== 4)
      fail(`穿廊应隐藏两山面 12 攒平身科 + 4 角角科，实际 ${JSON.stringify(hc)}`)
    if (hc.cornersKept !== 0) fail(`穿廊 4 个角科应全部隐藏，实际保留 ${hc.cornersKept}`)

    // 栱垫板按间切块：有斗栱的长檐每间都要有板，只有山面（无斗栱）整片收掉
    const keptBoards = getDgFangData(corr.b).items.filter(
      (it) =>
        it.kind === 'board' &&
        !dgMasked(corrMask, it.x, it.y, it.kind === 'board') &&
        !pointHiddenAt(corrHP, it.x, it.y),
    )
    const xMaxCorr = Math.max(...corrGrid.netX.map(Math.abs))
    const keptLongBoards = keptBoards.filter((it) => Math.abs(it.y) > halfYCorr - 1e-3)
    const keptSideBoards = keptBoards.filter((it) => Math.abs(it.x) > xMaxCorr - 1e-3)
    if (keptLongBoards.length !== 10)
      fail(`穿廊长檐栱垫板应保留 10 块（每间 2 块），实际 ${keptLongBoards.length}`)
    if (keptSideBoards.length !== 0)
      fail(`穿廊山面不应留栱垫板，实际 ${keptSideBoards.length}`)

    // 4.5 隐藏柱头科后补抱头梁：有 dg_withbeam 时 n=0 横梁由柱头科自带挑尖梁
    //     顶替；接缝里隐藏柱头科后挑尖梁一并消失，须在原柱位补抱头梁托住上层梁架
    for (const [name, inst, idx, want, yEdge] of [
      ['前殿', front, iFront, 2, yF],
      ['后殿', back, iBack, 2, yB],
      ['穿廊', corr, iCorr, 0, 0],
    ] as const) {
      const grid = getFloorGrid(inst.b)
      const hp = hiddenPillarPoints(
        inst.netX ?? grid.netX,
        inst.netY ?? grid.netY,
        parseHiddenIds(inst.hiddenIds).pillar,
      )
      const supp = getSupplementBaotouBeams(inst.b, res.dgMasks[idx], hp)
      if (supp.length !== want)
        fail(`${name}应补 ${want} 根抱头梁，实际 ${supp.length}`)
      const hiddenPillars = getDougongLayout(inst.b).items.filter(
        (p) => p.kind === 'pillar' && (dgMasked(res.dgMasks[idx], p.x, p.y) || pointHiddenAt(hp, p.x, p.y)),
      )
      if (supp.length !== hiddenPillars.length)
        fail(`${name}补梁数 ${supp.length} 与被隐藏柱头科数 ${hiddenPillars.length} 不一致`)
      if (supp.length) {
        // 补梁上皮 = 正心桁标高 = n=0 蜀柱底：挑尖梁没有梁肩，上皮通长平直顶住蜀柱
        const puFull = getPurlinPos(inst.b)
        const puUp = resolveDougong(inst.b).extend > 1e-9 ? puFull.slice(1) : puFull
        const bottom0 = getUpperFrameData(inst.b).boxes.find(
          (box) => box.type === 'shuzhu' && box.id.endsWith('.0'),
        )
        for (const beam of supp) {
          if (Math.abs(beam.z - puUp[0].z) > 1e-6)
            fail(`${name} 补梁 z=${beam.z.toFixed(3)} 应为正心桁 ${puUp[0].z.toFixed(3)}`)
          if (Math.abs(beam.offset) > 1e-9)
            fail(`${name} 补梁不应有梁肩抬高，offset=${beam.offset.toFixed(3)}`)
          if (bottom0 && Math.abs(beam.z + beam.offset - (bottom0.z - bottom0.dim[2] / 2)) > 1e-6)
            fail(`${name} 补梁上皮未接触 n=0 蜀柱底（梁 ${(beam.z + beam.offset).toFixed(3)} vs 蜀柱 ${(bottom0.z - bottom0.dim[2] / 2).toFixed(3)}）`)
        }
      }
      for (const p of hiddenPillars) {
        const beam = supp.find((q) => Math.abs(q.x - p.x) < 1e-6 && Math.abs(q.y - p.y) < 1e-6)
        if (!beam) { fail(`${name} (${p.x},${p.y}) 隐藏柱头科未补抱头梁`); continue }
        if (beam.kind !== 'baotou') fail(`${name} 补梁应为 baotou`)
        if (Math.abs(beam.tail - p.tail) > 1e-6)
          fail(`${name} 补梁梁尾 ${beam.tail.toFixed(3)} 与挑尖梁 ${p.tail.toFixed(3)} 不一致`)
        if (Math.abs(beam.y - yEdge) > 1e-6)
          fail(`${name} 补梁应落在贴穿廊那排 y=${yEdge}，实际 ${beam.y}`)
      }
    }

    // 4.6 穿廊山面额枋与正殿明间额枋严格重合：保留正殿明间额枋，隐藏穿廊山面额枋
    //     （与 ACA 丁字抱厦柱网布尔同口径：主建筑额枋保留、抱厦山面额枋裁掉）
    const worldMatrix = (inst: typeof front) =>
      new Matrix4().compose(
        new Vector3(...up(...inst.location)),
        instanceQuaternion(inst.rotation),
        new Vector3(1, 1, 1),
      )
    const bigEfangWorld = (inst: typeof front) => {
      const m = worldMatrix(inst)
      const grid = getFloorGrid(inst.b)
      const hidden = parseHiddenIds(inst.hiddenIds).fang
      return getEfangData(inst.b, inst.netX ?? grid.netX, inst.netY ?? grid.netY)
        .filter((it) => it.type === 'efang')
        .map((it) => ({
          fangID: it.fangID,
          center: new Vector3(...up(...it.location)).applyMatrix4(m),
          dim: it.dimensions,
          hidden: hidden.has(it.fangID),
        }))
    }
    const fFront = bigEfangWorld(front)
    const fBack = bigEfangWorld(back)
    const fCorr = bigEfangWorld(corr)
    for (const [hall, hallList, hallFang, corrFang] of [
      ['前殿', fFront, '2/3#3/3', '0/0#0/1'],
      ['后殿', fBack, '2/0#3/0', '5/0#5/1'],
    ] as const) {
      const h = hallList.find((it) => it.fangID === hallFang)
      const c = fCorr.find((it) => it.fangID === corrFang)
      if (!h || !c) { fail(`${hall}或穿廊接缝额枋缺失`); continue }
      if (h.center.distanceTo(c.center) > 0.01)
        fail(`${hall}明间额枋与穿廊山面额枋不重合：${h.center.toArray()} vs ${c.center.toArray()}`)
      if (h.dim.some((v, k) => Math.abs(v - c.dim[k]) > 0.01))
        fail(`${hall}明间额枋与穿廊山面额枋断面不同`)
      if (h.hidden) fail(`${hall}明间额枋应保留`)
      if (!c.hidden) fail(`穿廊山面额枋 ${corrFang} 应与${hall}明间额枋重合而隐藏`)
      // 与其同 fangID 的由额垫板 / 小额枋同样已隐藏；其霸王拳也随父枋隐藏
      const bwq = getBawangquanData(
        corr.b,
        corr.netX ?? getFloorGrid(corr.b).netX,
        corr.netY ?? getFloorGrid(corr.b).netY,
      ).filter((it) => it.fangID === corrFang)
      if (bwq.length === 0 || !bwq.every((it) => parseHiddenIds(corr.hiddenIds).fang.has(it.fangID)))
        fail(`穿廊山面额枋 ${corrFang} 的霸王拳应随父枋一并隐藏`)
    }
    // 斗栱层：穿廊山面正心枋 / 外拽枋 / 里拽枋 / 栱垫板已由 panel 规则整侧隐藏；
    // 正殿明间正心枋通长保留、明间栱垫板由窗口规则隐藏
    for (const it of getDgFangData(corr.b).items.filter((f) => f.kind === 'fang' && f.id.includes('.side.x.'))) {
      if (!dgMasked(res.dgMasks[iCorr], it.x, it.y, false))
        fail(`穿廊山面斗栱层枋 ${it.id} 未隐藏`)
    }
  }
    expect(failures).toEqual([])
  })
  it('其余组合不受 target / keepRidge / dgMasks 影响', () => {
  // 5. 回归：除工字顶、平行式抱厦外无 target 分流 / keepRidge
  //    工字顶屋脊按斜切裁；平行式抱厦主体 keepRidge、抱厦瓦面与屋脊按 target 分流
  for (const p of COMBO_PRESETS) {
    const r = computeSplice(p.instances as never)
    if (p.id !== '工字顶组合' && p.id !== '平行式抱厦' && p.id !== '四出抱厦') {
      if (r.cuts.some((arr) => arr?.some((c) => c.keepRidge))) fail(`${p.id} 不应有 keepRidge 区域`)
      if (r.cuts.some((arr) => arr?.some((c) => c.target))) fail(`${p.id} 不应有 target 分流`)
    }
    // 四出抱厦：下檐 keepRidge 保住盝顶围脊，抱厦照常裁正脊与贴脊瓦；不分 target
    if (p.id === '四出抱厦') {
      const lower = r.cuts[0] ?? []
      if (lower.length && !lower.every((c) => c.keepRidge)) fail('四出抱厦下檐应全部 keepRidge（保住围脊）')
      if ((r.cuts[1] ?? []).some((c) => c.keepRidge) || (r.cuts[2] ?? []).some((c) => c.keepRidge))
        fail('四出抱厦抱厦不应 keepRidge（正脊与内部屋脊须拆净）')
      if (r.cuts.some((arr) => arr?.some((c) => c.target))) fail('四出抱厦不应有 target 分流')
    }
    if (p.id === '工字顶组合' && r.cuts.some((arr) => arr?.some((c) => c.keepRidge)))
      fail('工字顶组合不应有 keepRidge 区域')
    if (p.id === '平行式抱厦') {
      const wide = r.cuts[0] ?? []
      const narrow = r.cuts[1] ?? []
      if (!wide.length || wide.some((c) => !c.keepRidge || c.target))
        fail('平行式抱厦主建筑应全为 keepRidge 区域（屋脊不裁）')
      if (narrow.some((c) => c.target))
        fail('平行式抱厦小歇山不应有 target 分流')
      const unified = narrow.filter((c) => c.scope === 'roof' && !c.keepRidge && c.planes.length === 4)
      if (unified.length < 8 || unified.some((c) => c.planes.filter((p) => Math.abs(p.n[1]) > 0.5).length !== 1))
        fail('平行式抱厦小歇山应沿真实交线分段做大歇山屋面高度场顺坡斜切（瓦作 + 屋架顶木构）')
    }
  }
    expect(failures).toEqual([])
  })

  it('平行式抱厦按大歇山屋面高度场统一裁伸进部分（不分流、不删椽与围脊）', () => {
    const preset = COMBO_PRESETS.find((p) => p.id === '平行式抱厦')
    if (!preset) { fail('未找到平行式抱厦预设'); expect(failures).toEqual([]); return }
    const [wide] = preset.instances
    const r = computeSplice(preset.instances as never)
    const wideRegs = r.cuts[0] ?? []
    const narrowAll = r.cuts[1] ?? []
    const narrowRoof = narrowAll.filter((c) => c.scope === 'roof')
    const sw = roofSurface(wide)
    if (!sw) { fail('主建筑瓦面高度场构建失败'); expect(failures).toEqual([]); return }
    const hW = (x: number, z: number) => sw.h(x - wide.location[0], z - wide.location[1])

    // 结构：主体 keepRidge 不动；小歇山不分 target，全部 scope:'roof'
    // （同时作用于瓦作层与木构 coreCuts：檐椽 / 飞檐椽 / 望板一并裁净）
    if (wideRegs.some((c) => !c.keepRidge)) fail('主建筑接缝区域应继续 keepRidge')
    if (narrowAll.some((c) => c.target)) fail('小歇山不应有 target 分流')
    if (narrowAll.some((c) => c.scope === 'tile')) fail('小歇山不应有 scope:tile 区域（椽 / 飞檐椽需一并裁除）')
    const unified = narrowRoof.filter((c) => c.planes.length === 4)
    if (unified.length < 8 || unified.some((c) =>
      c.mode !== 'intersect' || c.scope !== 'roof' ||
      c.planes.filter((p) => Math.abs(p.n[1]) > 0.5).length !== 1))
      fail('小歇山应沿真实交线分段做大歇山屋面高度场顺坡斜切（瓦作 + 屋架顶木构）')
    const maxPlanes = narrowAll.reduce((n, c) => n + c.planes.length, 0)
    if (narrowAll.length > ACA_CLIP_MAX_REGIONS || maxPlanes > ACA_CLIP_MAX_PLANES)
      fail(`小歇山裁剪超限：区域 ${narrowAll.length} 面 ${maxPlanes}`)

    // 每段 4 面：2 面 x 夹取 + 1 面真实交线门限（只在交线朝大殿侧裁，抱厦侧拐角椽子不碰）
    // + 1 面与大歇山前坡同向同坡的斜切面，抬高 0.36 m 整层瓦壳切净
    const dir = 1
    const zEave = -6.0623
    const hallSlope = ((hW(0, zEave + dir * 2.0) ?? 0) - (hW(0, zEave) ?? 0)) / (dir * 2.0)
    for (const reg of unified) {
      const sp = reg.planes.find((p) => Math.abs(p.n[1]) > 0.5)!
      const slope = sp.n[2] / -sp.n[1]
      if (slope * hallSlope <= 0 || Math.abs(slope / hallSlope - 1) > 0.05)
        fail(`斜切面未与大歇山瓦面同坡：slope=${slope.toFixed(3)} hallSlope=${hallSlope.toFixed(3)}`)
      const yPlane = -(sp.n[2] * zEave + sp.d) / sp.n[1]
      if (Math.abs(yPlane - (hW(0, zEave) ?? 0) - 0.36) > 0.04)
        fail(`斜切面在檐口线高出大歇山瓦面 ${(yPlane - (hW(0, zEave) ?? 0)).toFixed(2)}，应约 0.36（整层瓦壳切净）`)
    }

    // 真实脊件实例的世界坐标（tileDataOf + computeTileBatches 实测）：
    // 落在大歇山瓦面之下的戗脊 / 垂兽 / 跑兽 / 仙人 / 套兽 / 端头盘子全部裁净
    for (const [x, z, y, note] of [
      [6.37, -3.42, 5.72, '戗脊'],
      [6.64, -3.13, 5.64, '垂兽'],
      [5.55, -3.65, 5.63, '垂兽'],
      [6.91, -2.85, 5.58, '戗脊'],
      [7.19, -2.57, 5.52, '戗脊'],
      [7.46, -2.28, 5.46, '戗脊'],
      [7.37, -2.38, 5.97, '跑兽'],
      [7.09, -2.66, 6.03, '跑兽'],
      [7.63, -2.06, 5.90, '仙人（paoshou_0）'],
      [7.71, -2.14, 5.22, '套兽（ridge_taoshou）'],
      [7.83, -1.79, 5.35, '戗脊端头盘子（ridge_end）'],
    ] as const) {
      if (!discarded(narrowRoof, x, z, y))
        fail(`小歇山 ${note} (${x},${z},${y.toFixed(2)}) 落在大歇山瓦面之下未被裁`)
    }
    // 露出大歇山瓦面的小歇山正脊、螭吻、山面围脊与后坡戗脊完整保留
    for (const [x, z, y, note] of [
      [5.71, -5.04, 5.86, '山面围脊'],
      [5.71, -5.84, 5.86, '山面围脊'],
      [5.71, -6.24, 5.86, '山面围脊'],
      [4.76, -5.11, 6.29, '后坡戗脊接头'],
      [0, -7.04, 7.83, '正脊 / 螭吻'],
    ] as const) {
      for (const dy of [0, 0.65]) {
        if (discarded(narrowRoof, x, z, y + dy))
          fail(`小歇山 ${note} (${x},${z},${(y + dy).toFixed(2)}) 被误裁`)
      }
    }
    expect(failures).toEqual([])
  })

  it('平行式抱厦檐口瓦随统一高度场裁除（不误删垂脊边排山勾滴与抱厦前檐）', () => {
    const preset = COMBO_PRESETS.find((p) => p.id === '平行式抱厦')
    if (!preset) { fail('未找到平行式抱厦预设'); expect(failures).toEqual([]); return }
    const [wide, narrow] = preset.instances
    const res = computeSplice(preset.instances as never)
    const zEave = -6.0623 // 大歇山前檐滴水线
    const halfX = Math.max(...getFloorGrid(narrow.b).netX.map(Math.abs))
    const sw = roofSurface(wide)!
    const hW = (x: number, z: number) => sw.h(x - wide.location[0], z - wide.location[1])

    const root = new Matrix4().compose(
      new Vector3(...up(...narrow.location)),
      instanceQuaternion(narrow.rotation),
      new Vector3(1, 1, 1),
    )
    root.multiply(new Matrix4().makeTranslation(0, roofOrigin(narrow.b), 0))
    const td = tileDataOf(narrow.b)
    const batches = computeTileBatches(narrow.b, td.grids, td.ridge)!
    const pts = [TILE_NODE.eave, TILE_NODE.drip].flatMap((node) =>
      (batches.all[node] ?? []).map((m) => new Vector3().setFromMatrixPosition(m).applyMatrix4(root)),
    )
    const allCuts = res.cuts[1] ?? []
    let insideWide = 0
    let shanEave = 0
    let frontKept = 0
    for (const p of pts) {
      const cut = discarded(allCuts, p.x, p.z, p.y)
      const ax = Math.abs(p.x)
      const w = hW(p.x, p.z)
      // 落在大歇山瓦面之下的檐口瓦：必裁
      if (w != null && p.z > zEave && p.y < w) {
        insideWide++
        if (!cut) fail(`大歇山屋面下檐口瓦 (${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)}) 未裁`)
      }
      // 垂脊边排山勾滴（x≈±(halfX−0.16)，交线朝抱厦侧）：一律不得裁
      else if (Math.abs(ax - (halfX - 0.16)) < 0.2 && p.z > -6.4 && p.z < -4.3) {
        shanEave++
        if (cut) fail(`垂脊边排山勾滴 (${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)}) 被误裁`)
      }
      // 抱厦前檐檐口瓦完整保留
      if (p.z < -7.2) {
        if (cut) fail(`抱厦前檐檐口瓦 (${p.x.toFixed(2)},${p.z.toFixed(2)}) 被误裁`)
        frontKept++
      }
    }
    if (insideWide < 20) fail(`应检出至少 20 件大歇山屋面下檐口瓦，实际 ${insideWide}`)
    if (shanEave < 20) fail(`应保留至少 20 件垂脊边排山勾滴，实际 ${shanEave}`)
    if (frontKept < 150) fail(`抱厦前檐檐口瓦保留数量异常：${frontKept}`)
    expect(failures).toEqual([])
  })
})
