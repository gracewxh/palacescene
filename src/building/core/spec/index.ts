/**
 * 严格复刻层（spec）—— 与 Blender 端 acaEngine 的 data 层一一对应
 * ---------------------------------------------------------------------------
 * 这一层**只做计算，不碰 three.js**：
 *   输入 BData（参数快照）→ 输出坐标/尺寸数组
 * 上层 `build/*` 负责把这些数组变成 Mesh，`scene/*` 负责渲染。
 *
 * 分层的意义：每个函数都能拿 `docs/data/golden2/samples/*.json` 做纯数值差分
 * （`npm run diff:purlin`），不需要开浏览器、不需要截图比对。
 *
 * 现状（与 `docs/10` 同步）：
 *   ✅ bdata     75 字段全量
 *   ✅ dougong   6 档斗栱 + 屋顶层原点 + 正心/挑檐桁标高
 *   ✅ dg-layout 斗栱布置（平板枋 / 角科 / 柱头科 / 平身科），docs/36
 *   ✅ dg-fang   斗栱间的枋子（正心枋 / 拽枋 / 挑檐枋 / 井口枋 / 栱垫板），docs/37
 *   ✅ beam      首层梁 + 穿插枋，docs/38
 *   ✅ beam-frame 上层梁架（金梁 / 蜀柱 / 角背 / 趴梁 / 太平梁），docs/39
 *   ✅ floor     柱网（data.py 明文翻译）
 *   ✅ purlin    檩位（举架 / 步架 / 推山 / 收山），diff:purlin 50/50（含 rs=5 腰檐，docs/19）
 *   ✅ rafter    椽位（檩位去掉挑檐桁），diff:rafter 50/50（Q48 原始 double 实测表，docs/24）
 *   ✅ platform  台明（5 类盒体，源码几何层逐行翻译），diff:platform 40/40（docs/21）
 *   ✅ fang      柱间额枋族（额枋/由额垫板/小额枋），docs/46
 *   ✅ queti     雀替 + 雀替插斗（檐面/两山，随额枋派生），docs/46
 *   ✅ pillar    柱网柱（柱位/柱高/柱顶/垂花/预留），diff:pillar 59/59（docs/22）
 *   ✅ step      踏跺（台阶 / 垂带 / 象眼石），尺寸链来自 buildPlatform.py（docs/33）
   ✅ wangban   望板四类盒体（前后檐/两山/山花补齐/压飞尾），diff:wangban，docs/62
 */

export * from './balcony';
export * from './decorLayout';
export * from './octagon';
export * from './bdata';
export * from './combo';
export * from './deps';
export * from './dg-layout';
export * from './dg-fang';
export * from './beam';
export * from './beam-frame';
export * from './dougong';
export * from './fang';
export * from './hiddenIds';
export * from './floor';
export * from './platform';
export * from './pillar';
export * from './purlin';
export * from './q48-widths';
export * from './queti';
export * from './rafter';
export * from './splice';
export * from './step';
export * from './wangban';
export * from './tile';
export * from './tile-array';
export * from './ridge';
export * from './surface';
