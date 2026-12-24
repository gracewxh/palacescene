# Pascal Editor

Blender 风格的三维建筑 / 地形场景编辑器（原单文件 HTML 工具的 React + TypeScript 重构版）。
单页应用，纯前端运行：建模、编辑、漫游、项目库（IndexedDB / localStorage）全部在浏览器内完成，无需后端。

## 技术栈

- React 18 + TypeScript 5（`strict`、`noUnusedLocals`、`verbatimModuleSyntax`）
- Vite 5（构建 / 开发服务器）
- three@0.186.1、three-mesh-bvh@0.8.3、three-bvh-csg@0.0.18（渲染、射线加速、墙体 CSG 开洞）
- zustand 5（编辑器 / 场景 / UI / 项目库 / 历史 五个 store）
- CSS Modules（不引入 Tailwind，沿用原版深色主题 CSS 变量）
- 测试：Vitest 3（单元 / 组件）+ Playwright（真实浏览器 E2E）

## 快速开始

```bash
npm install          # 安装依赖
npm run dev          # 开发服务器（默认 http://localhost:5173）
npm run build        # 类型检查 + 生产构建，产物在 dist/
npm run preview      # 本地预览 dist
```

质量与测试命令：

```bash
npm run typecheck    # tsc --noEmit（覆盖 src / e2e / 配置文件）
npm run lint         # ESLint（含 no-var / no-explicit-any / hooks 规则）
npm run format:check # Prettier 检查（npm run format 可自动修复）
npm test             # Vitest：序列化往返、吸附、历史合并提交、构建器、工具、UI、项目库等
npm run test:e2e     # Playwright E2E（真实浏览器 + WebGL）
npm run shot:building # 古建渲染截图 diff + 4 个 Inspector 面板并排截图（Edge 无头）
```

> `test:e2e` 使用本机已安装的 Microsoft Edge（`channel: 'msedge'`），不需要下载浏览器内核；
> 运行前会自动启动 `http://127.0.0.1:5188` 的开发服务器（可复用已启动实例）。
> 想验证生产构建产物时，先 `npm run preview -- --port 4179`，再执行
> `E2E_BASE_URL=http://127.0.0.1:4179 npm run test:e2e`（不再另起开发服务器）。

## 部署

`npm run build` 产物在 `dist/`（`base: './'` 相对路径、带 sourcemap）。
把 `dist/` 整个目录放到任意静态服务器 / 对象存储 / CDN 的任意路径下即可访问，无需额外配置或后端。

## 目录结构

```
pascal-editor/
├─ index.html                  # 入口 HTML
├─ vite.config.ts              # Vite 配置（React 插件、@ 别名、base './'）
├─ vitest.config.ts            # Vitest 配置（node 环境；UI 测试文件内切 jsdom）
├─ playwright.config.ts        # E2E 配置（Edge 无头、自动拉起 dev server）
├─ e2e/
│  └─ editor.spec.ts           # 验收链路：建墙→开窗→撤销/重做→导出；鼠标分工
├─ scripts/
│  ├─ migrate-building-assets.mjs # 从 building-main 迁移古建资产到 public/building
│  └─ shot-building.mjs        # 古建渲染截图 diff + Inspector 面板并排截图
├─ screenshots/
│  ├─ baseline/building-render.png # 古建渲染像素基线（供 shot:building 对比）
│  ├─ current/                 # 本次截图与红色高亮 diff 图（gitignore）
│  └─ panels/                  # 4 个面板截图 + panels-side-by-side.png（gitignore）
└─ src/
   ├─ main.tsx                 # 根挂载（不包 StrictMode，单例只挂载一次）
   ├─ App.tsx / App.module.css # 装配舞台、面板、快捷键、漫游/预览/HUD、store 订阅
   ├─ index.css                # :root 变量、全局控件样式、预览隐藏兜底
   ├─ types/                   # 全部数据类型与枚举（SceneData / Wall / Window / Door / Roof ...）
   │  ├─ entities.ts  ├─ enums.ts  ├─ scene.ts  └─ index.ts
   ├─ serializer/              # 序列化 / 旧版 .json 兼容 / 规范化 / 校验
   │  ├─ serializer.ts         # serializeScene / serializeSceneJSON / parseSceneJSON / loadScene
   │  ├─ normalize.ts  ├─ defaults.ts  └─ errors.ts
   ├─ history/                 # 撤销 / 重做（整场景快照，40 步 / 24MB，合并提交，批量操作）
   │  ├─ historyStore.ts  ├─ useHistory.ts  └─ history.test.ts
   ├─ builders/                # 纯几何构建器（只返回 Object3D / BufferGeometry）
   │  └─ wall / window / door / stair / railing / pillar / roof / truss / terrain / groundPaint
   ├─ tools/                   # 统一 Tool 接口与分发
   │  ├─ ToolManager.ts        # 事件转发、ESC 回选择、Shift 吸附循环、右键菜单回调
   │  ├─ BaseTool.ts  └─ raycast.ts / snap.ts / paintSpecs.ts / types.ts / index.ts
   │  └─ Select / Wall / Window / Door / Stair / Railing / Pillar / Roof / Truss /
   │     Terrain / GroundPaint / Paint / Item / Nature / Measure 工具
   ├─ building/                # 古建（building-main 参数化古建接入；已挂进编辑器主场景）
   │  ├─ assetUrl.ts           # 资产访问（public/building 相对 base）
   │  ├─ buildingStageRegistry.ts  # 古建根注册表 + window.__buildingStage 诊断出口
   │  ├─ BuildingOverlay.tsx   # 资产就绪后 buildBuildingRoot() 挂进主场景，参数 / 资产变化即重建
   │  ├─ useSceneFrame.ts / useBuildingMaterialPolicy.ts  # 帧回调注册 / 主循环驱动的材质策略
   │  ├─ Stage.tsx / scene/    # 历史 R3F 对照源（退出渲染链路，pieces.test.ts 校验清单）
   │  ├─ core/spec/            # 古建参数模型 / 几何构建纯函数 + SPEC_DEPS（71 字段依赖）
   │  ├─ params.ts             # patchBuildingParams / propagateComboPatch / 预设解析 / 深拷贝
   │  ├─ ghost.ts / materialPolicy.ts  # 隐藏 > 幽灵 > 素模 > 正常（编辑器主场景统一驱动）
   │  ├─ exportBuilding.ts     # 克隆古建根 + 材质归一 + 合并导出 .glb
   │  ├─ scene/assets.ts       # GLB / 贴图异步加载器（URL 缓存 / 并发去重 / useStageAssets）
   │  ├─ scene/pieces.ts       # 阶段 2 构件清单（17 组 / 依赖顺序 / 全部已替换开关 / depKeys）
   │  ├─ scene/builders/       # 命令式构件构建器：buildXxx() → Object3D + 释放（taiming / steps / pillars / solid / batch / efang / queti / bawangquan / beams / upperFrame / dougong / pingzuo / purlin / rafter / wangban / tile / octagon / splice / effects / root 整栋总装）
   │  ├─ scene/ImperativeNodes.tsx / useImperativeObject.ts  # 历史 R3F 过渡层（退出渲染链路）
   │  └─ 单测：params / materialPolicy / exportBuilding / persistence（见测试覆盖摘要）
   ├─ scene/                   # 场景与渲染宿主
   │  ├─ SceneManager.ts       # 单例：renderer / 透视+正交相机 / OrbitControls / 光照 / 三视图渲染
   │  ├─ sceneStore.ts         # 场景实体 CRUD、CSG 开洞、城市导入、门窗开合、缺失模型恢复
   │  ├─ WalkController.ts     # 漫游：PointerLockControls + WASD + 贴地 + 碰撞 + 准星交互
   │  ├─ viewCamera.ts         # 2D 正交相机 / 缩放 / 平移 / 分屏视口
   │  ├─ envLighting.ts        # COMFORT_LIGHTING 固定预设：暖阳主光 / 冷色补光 / 浅色天空与雾
   │  ├─ missingModels.ts      # 缺失本地模型清单
   │  ├─ levelVisibility.ts    # 楼层显示模式（ghost / section / only）
   │  └─ glbIO.ts              # .glb 导入 / 导出
   ├─ projects/                # 项目库
   │  ├─ projectStore.ts       # 自动保存（1s 防抖 / 8s 上限）、缩略图、复制/重命名/删除/导入导出、崩溃副本
   │  ├─ projectFormat.ts      # 统计、相对时间、体积、卡片 meta 文案
   │  └─ storage.ts            # IndexedDB 持久化（不可用时回退 localStorage）
   ├─ store/                   # useEditorStore：工具、层、选择、模式、视图、toolOptions（envHour 仅为旧档兼容）
   └─ ui/                      # CSS Modules 面板与浮层
      ├─ Navbar / ViewBar / LevelPanel / ToolDock / CategoryPanel / Inspector
      ├─ WallPanel / TerrainPanel / GroundPaintPanel / RoofPanel / CityPanel
      ├─ HintBar / Toast / ContextMenu / ConfirmDialog / ProjectLibrary / MissingFilesPrompt
      ├─ uiStore.ts            # 右键菜单、确认框、toast、折叠、材质开关、漫游 HUD 状态
      ├─ entityActions.ts      # 右键「删除 / 复制」+ 撤销历史
      └─ labels.ts / files.ts / PanelHead.tsx / panels.module.css
```

## 功能对照表（原单文件 HTML → 新项目）

| 功能                   | 原版（blender场景编辑器.html）                                      | 重构后（src/ 模块）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 视口与相机             | `three` importmap + 全局 `renderer/camera/orbit`                    | `scene/SceneManager.ts`（单例，完整 dispose）；右键拖动旋转、中键平移、滚轮缩放、左键交给工具，预览模式下左键旋转                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 编辑辅助覆盖层         | `gridDots` 十字点阵 + `previewLine/previewDot/chordLine`/`#measure` | `scene/previewOverlay.ts`（由 SceneManager 持有，工具经 `ToolContext.overlay` 调用）：光标 12m（窄屏 8m）内 1m 网格十字点阵并逐点渐隐；橙色预览折线 / 落点球 / 圆弧弦虚线 / 投影长度标签（`[data-measure-label]`）；切工具、离开画布、进预览 / 漫游自动清理                                                                                                                                                                                                                                                                                                                        |
| 建墙                   | `buildWall*` 系列 + 全局数组                                        | `tools/WallTool.ts` + `builders/wallBuilder.ts` + `sceneStore.addWallChain`：矩形 / 多边形 / 两点直墙 / 圆弧（默认矩形，系统箭头光标），Shift 吸附循环；悬停显示预览折线 / 落点球 / 实时长度 + **半透明 3D 墙体幽灵**（矩形 / 多边形闭合 / 圆弧按当前层高与斜接生成，所见即所得），圆弧显示弦虚线与「弦 X m」，闭环自动生成楼板 + 天花板，端点斜接串联（分次建墙按同层端点连通性成链 / 成环后整体重算斜接四边形，两墙拐角自动闭合，删墙后退回平头），操作 toast 与原版一致                                                                                                         |
| 门窗（CSG 开洞）       | `placeWindow/placeDoor` 全局函数                                    | `tools/OpeningTool.ts` + `builders/windowBuilder.ts`（8 窗型）/ `doorBuilder.ts`（7 门型），three-bvh-csg 开洞，重叠 / 墙太短拒绝，可开合，法式门等样式分支一致；悬停墙面显示沿墙滑动、按宽度 clamp 的橙色幽灵框，与已有洞口重叠时变红                                                                                                                                                                                                                                                                                                                                             |
| 楼梯 / 栏杆 / 支柱     | 同名全局构建函数                                                    | `StairTool`（直跑 / L 型，悬停引导线 + 长度标签 + **半透明 3D 楼梯幽灵**；放置 / 改样式·宽·级数时自动在本层天花板与上一层楼板开洞，起点按「台阶顶面 + 眼高 1.65m 超过层高」裁剪，直跑矩形 / L 型 L 形，洞口带深灰收边条，删楼梯 / 删楼板同步补洞或清包边）、`RailingTool`（rail / glass / slat + 多段闭合，折线预览 + 闭合提示 + **已确定段 / 活动段半透明 3D 栏杆幽灵**，首点 / 收尾 toast 与原版一致，ESC 保留已画段，右键单击结束 / 右键拖动只转视角，选中材质暖橙自发光高亮，1 层栏杆跟地形、2 层+ 踩楼板面）、`PillarTool`（方 / 圆，橙色半透明柱身预览，贴地到天花板下 3cm） |
| 屋顶 / 屋架            | `roofBuilder` / `trussBuilder`                                      | `RoofTool` + `roofBuilder`（gable / shed / hip / gable_hip / pyramid），`TrussTool` + `trussBuilder`（抬梁式）；`RoofPanel` 参数设置；悬停房间内显示范围轮廓 + 尺寸 + **半透明 3D 屋顶 / 屋架幽灵**（与「对家」已有构件自动对齐几何参数），空地两点框选同样实时预览                                                                                                                                                                                                                                                                                                                |
| 地形 / 地面绘制 / 涂刷 | 全局高度场与 canvas 贴图                                            | `TerrainTool` + `terrainBuilder`（128 段高度场，默认地形按高度 / 坡度生成草绿—沙岩顶点色并叠加微噪声，splat 贴图对比增强）、`GroundPaintTool` + `groundPaintBuilder`（铺路 / 挖河 / 擦除）、`PaintTool`（预设材质 / 纯色 / 自定义贴图 / 取色器）                                                                                                                                                                                                                                                                                                                                   |
| 植被 / 家具 / 本地模型 | 全局 `$('#treeFileInput')` 等                                       | `NatureTool`（树 / 花 / 草）、`ItemTool`（家具），`CategoryPanel` 导入 `.glb` → `sceneStore.registerModel`，已导入模型列表可切换                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 选择 / 检查器 / 测量   | 全局 `state.selection` + DOM 拼装 + `applyWallHighlight` 等         | `SelectTool`、`MeasureTool`、`Inspector.tsx`（`memo` + `useMemo`，Range 拖动 `scheduleCommit` 合并历史，墙 / 板双面材质、门窗尺寸 / 开合等逐项编辑）、`scene/selectionHighlight.ts`（所有可选实体橙色穿透包围框，随选中 / 重建 / 楼层 / 门窗动画刷新；栏杆材质暖橙自发光）                                                                                                                                                                                                                                                                                                         |
| 撤销 / 重做            | `pushHistory / undo / redo` 全局栈                                  | `history/historyStore.ts` + `useHistory.ts`：整场景快照、40 步 / 24MB、`scheduleCommit` 合并、`beginBatch/endBatch` 复合操作、Ctrl+Z / Ctrl+Shift+Z                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 楼层管理               | 全局 `levels` + 层高锁定                                            | `store/useEditorStore.ts` + `LevelPanel.tsx`：层高锁定、添加 / 切层 / 复制到上一层；`levelVisibility.ts` 实现 ghost / section / only                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 漫游                   | `setMode('walk')` + 全局按键表                                      | `scene/WalkController.ts`（PointerLockControls，WASD + Shift（3.6 / 8.5 m/s），EYE_H=1.65，地形 / 楼板 / 天花板 / 楼梯 / 城市贴地与碰撞，楼板洞口内不踩空，准星 2.5m 按 E 开关门窗，ESC 退出）+ HUD                                                                                                                                                                                                                                                                                                                                                                                |
| 三视图                 | 3D / 2D 俯视 / 分屏                                                 | `scene/viewCamera.ts` + `SceneManager.renderFrame`：正交俯视（滚轮缩放、中键平移）、分屏 scissor 双视口（右半 2D 中键拖拽平移 / 滚轮缩放，左半 3D 仍由轨道相机控制）；漫游强制回 3D                                                                                                                                                                                                                                                                                                                                                                                                |
| 环境光照               | `applyTime(hour)` 直接改灯光（24 小时滑块）                         | `scene/envLighting.ts` 固定 `COMFORT_LIGHTING` 预设 + `SceneManager.applyFixedLighting`：暖色强主光、冷色天空/半球补光、压低环境反射、浅色雾；已移除 24 小时滑块，旧档 `envHour` 仅作数据保留不影响渲染                                                                                                                                                                                                                                                                                                                                                                            |
| 项目库                 | `ProjectStore` + 手写 DOM 卡片                                      | `projects/projectStore.ts` + `ProjectLibrary.tsx`：1s 防抖 / 8s 最长等待自动保存、480×270 JPEG 0.72 缩略图、统计 / 体积 / 相对时间、复制 / 重命名 / 删除 / 搜索、导出导入 `.json`、崩溃副本（visibilitychange / pagehide → localStorage，启动恢复）                                                                                                                                                                                                                                                                                                                                |
| 城市场景               | `importCity` + 全局 `cityGroup`                                     | `glbIO.loadGlbObject` + `sceneStore.importCityModel`：自动对位（`fitCityToPlot`，偏离 6~400m 缩放到 150m 对齐原点并提示）、缩放 / 高度 / X / Z / 重置 / 移除，同名重新导入沿用变换                                                                                                                                                                                                                                                                                                                                                                                                 |
| 缺失模型恢复           | `missingFilesPrompt` 全局浮层                                       | `missingModels.ts` + `MissingFilesPrompt.tsx`：读档统计缺失文件（树 / 草 / 花 / 家具 / 城市），多选 `.glb` 按文件名恢复并保留位姿与城市变换                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 预览模式               | `body.preview-mode` + CSS 隐藏                                      | `body.preview-mode` class + `index.css` 兜底 + `App.tsx` 条件渲染；进预览收起菜单 / 分类 / 选择，ESC 退出                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 材质开关               | `toggleMatBtn` 切换                                                 | `ViewBar` 材质 / 素模按钮 → `uiStore.materialsEnabled` → `SceneManager.applyMaterialMode`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 右键菜单 / 设置菜单    | 全局委托 + `#settingsMenu`                                          | `ToolManager.onEntityContextMenu` → `pickEntityAt` → `uiStore` 右键「删除 / 复制」；`Navbar` 设置菜单（项目库 / 导出 / 导入 / 导出模型 / 导入城市）                                                                                                                                                                                                                                                                                                                                                                                                                                |

## 数据与兼容

- 存档格式 `format: 'pascal-editor-project'`、`version: 1`，字段命名与原版一致；`serializer/normalize.ts` 负责旧版 `.json` 补默认值、枚举回退、数值限幅，确保旧项目可读。
- 项目库优先写入 IndexedDB（`pascal-editor-projects`），不可用时回退 `localStorage`；崩溃副本写入 `localStorage` 的 `pascal-editor:crash`，启动时比较 `updatedAt` 恢复较新副本。

## 已知差异（与原单文件 HTML 相比）

1. **导出当前项目**：原版点「导出项目文件（.json）」会调用 File System Access API 弹出「另存为」对话框（不支持时回退到下载目录）；新版统一为浏览器直接下载，不再弹系统保存位置选择框。导出内容均为**编辑器里的实时场景**（未自动保存的改动也会包含），文件名为 `项目名.json`；新版输出带 2 空格缩进，原版为紧凑 JSON。
2. **项目库卡片导出**：导出「非当前项目」读已落盘记录；导出「当前项目」时取实时场景（原版卡片导出始终读已落盘记录）。
3. **依赖与产物形态**：原版为单个 HTML 通过 importmap 加载 three；新版通过 npm 依赖 + Vite 打包为 `dist/` 静态资源（相对路径、可放任意子目录），不再依赖 CDN。three 体积使主 chunk 超过 500kB 构建提示阈值，未做手动分包（功能无影响）。
4. **入口无 React StrictMode**：场景管理器与渲染宿主是单例、项目库启动恢复是异步的，StrictMode 开发态双挂载会触发「先 dispose 再重挂」，因此根挂载不包 StrictMode。
5. **2D / 分屏视图下的交互**：2D 正交视图中键拖拽平移、滚轮缩放，右键不旋转（轨道相机被禁用）；分屏为左 3D、右 2D，右半屏中键拖拽平移 2D 俯视、滚轮只缩放 2D 正交相机，左半屏的中键平移 / 滚轮缩放 / 右键旋转仍归透视轨道相机。分屏右半屏的落点拾取仍按透视相机计算（正交模式全屏时使用正交相机）。
6. **漫游实现**：漫游不是注册到 ToolManager 的 Tool，而是独立的 `WalkController`（由 App 在 `mode === 'walk'` 时挂接与释放）；操作与参数（EYE_H=1.65、WASD、Shift 加速、E 开关门窗、ESC 退出）与原版一致。
7. **真实渲染手感的自动化范围**：单元 / 组件测试在 Node / jsdom 中覆盖逻辑与 UI；WebGL 渲染、鼠标拖拽与漫游手感由 Playwright E2E（Edge 无头）做冒烟验证；古建额外用 `npm run shot:building` 对画布做逐像素基线对比（其余编辑器内容未做逐像素回归）。
8. **家具暂无 3D 幽灵预览**：建墙、楼梯、栏杆、屋顶、屋架、门窗、支柱都有实时 3D 半透明幽灵预览（建墙 / 楼梯 / 栏杆 / 屋顶 / 屋架在 3D 幽灵之外仍保留橙色地面引导线与尺寸标注）；家具工具暂未显示跟随光标的模型幽灵（落点仍按吸附网格确定，点击即放置）。

## 古建（building-main 接入）

原 building-main 的古建参数化渲染代码已整体迁入 `src/building/`，阶段 1 先以透明 R3F 叠加层跑通，阶段 2（方案 B）逐构件替换为命令式 `buildXxx()` 后，**已挂进编辑器主场景**（唯一的 renderer / scene / 光照）：

- **渲染**：`BuildingOverlay` 等资产就绪后调用 `buildBuildingRoot()` 把整栋古建装配成一棵 `Object3D` 经 `scene.add()` 挂进 `SceneManager` 主场景；参数 / 资产 / 画布尺寸变化即卸旧根（`disposeBuiltObject`）并重建。古建与编辑器物体共用相机与光照，阴影可落到地面、互相投影；漫游 / 2D / 分屏随主场景视口一同渲染，无需相机矩阵复制。古建根 `<group name="building.<id>">` 注册进 `buildingStageRegistry`，供拾取 / 选中框 / 导出 / 楼层可见性读取；`window.__buildingStage` 暴露只读诊断出口。
- **参数面板**：选中古建时 Inspector 走 `BuildingEditor`，完全沿用编辑器原生 Inspector 风格（复用 `Inspector.module.css` 的行 / 滑块 / 色板 / 开关 / 操作按钮语言，未引入 building-main 样式）。`BData` 共 **71 个字段**：**64 个可编辑** + **7 个只读**（`combo_type / template_name` 由预设下拉控制，`dg_height / dg_extend / tile_width / tile_width_real / tile_length` 为派生量）。字段按 9 组折叠（定位 / 组合与预设 / 模数与尺度 / 台基踏跺与廊 / 柱网 / 斗栱 / 屋顶 / 瓦作 / 显示），全部 71 个字段登记在 `SPEC_DEPS` 中，改任一字段只增量重算受影响构件。
- **预设与组合**：`COMBO_PRESETS` 整组替换 `b + instances`；组合模式按 `COMBO_SAFE_KEYS` 白名单向各子实例联动、按各自 `dg_scale` / 柱网 / 收山重算；`COMBO_LOCKED_KEYS`（柱网 10 键）在面板锁定；`use_hallway ↔ hallway_side` 双向同步。
- **历史**：滑块连续拖动走 `scheduleCommit('修改古建参数', 200)` 合并为 1 条；离散操作走 `pushHistory('修改古建参数')` 每步一条。撤销 / 重做是整场景快照恢复，不重建整栋古建根；恢复后原选中实体若仍存在则保留选中，面板控件按 store 回显。
- **材质统一策略**：`materialPolicy.ts` 按 隐藏 > 幽灵 > 素模 > 正常 逐根本地化克隆材质并保留 `onBeforeCompile` 自定义；`ghost.ts` 负责透明幽灵态并记录原阴影开关。楼层显示模式（ghost / section / only）、视图材质开关均由编辑器主场景统一驱动；`useBuildingMaterialPolicy` 在主循环按签名兜底新网格 / 异步资产，光照与阴影由 `SceneManager.applyFixedLighting` 提供。
- **导出模型**：`exportBuilding.ts` 克隆主场景 + 每栋古建根（强制可见、经 `materialForExport` 归一材质并去掉内部标记），合并交给 `glbIO.exportGlbFile`，导出结束在 `finally` 释放克隆材质与子节点。
- **项目文件**：`BuildingRec.b` 完整保存全部 71 个字段，`.json` 导出不裁剪；读档经 `normalizeBData` 逐字段收窄、派生量保留存档值；`serialize → parse → serialize` 字节一致，撤销 / 重做快照走同一序列化路径。
- **装修属性（ACA 建筑古韵）**：`BuildingRec.decorations` 单独存放按开间摆放的装修（`decor.ts` 纯函数层，不动 71 字段的 `BData`）。选中古建后在 Inspector「装修属性（ACA）」选择板门 / 直棂窗 / 隔扇门 / 隔扇窗 / 墙体 / 支摘窗 / 栏杆 / 坐凳，点「拾取开间添加」切换到装修工具，再点一根额枋或依次点两根相邻柱子即可落位（柱对 ID 与 `step_list` / `fangID` 同构）；点已有装修可改 ACA 参数 / 删除。数据自动进撤销历史与 `.json` 存档。
  - **几何严格按 ACA 源码算法**：尺寸链纯函数层 `core/spec/decorAca.ts` 逐行对齐 `const.py` / `buildWall.py` / `buildDoor.py` / `buildBalcony.py`——模数 `pd=6×DK`（与实际柱径分开）、框高扣大额枋/小额枋/垫板、槛框 15 类构件、隔扇二~六抹部件序列、门钉 `N×N` 方阵、墙体六棱下碱与签尖、栏杆固定 0.08 权衡尺分栏；`scene/builders/decor.ts` 只把部件表转几何（盒/六棱柱/门轴圆柱/三棱棂条 + ACA 导出的 GLB 附件与贴图），无手调近似值。ACA 算法的 20 项断言见 `core/spec/decorAca.test.ts`。
  - 贴图 / 附件 GLB 在 `public/models/decor/`（可用 `scripts/export_decor_assets.py` 从 `acaAssets.blend` 重新导出）。资产库本身只有附件网格与材质载体，门扇/隔扇/槛框等几何是 ACA 运行时程序化生成的，故按源码算法重建而非预制模型。导出脚本会在导出前临时把 Blender 对象的 `location` 归零：这些附件在原 blend 场景中带很大偏移，直接导出会让 GLB 节点带非零 `translation`，加载后附件飞出所在开间。`node scripts/check-decor-aca.mjs` 可做浏览器端视觉校验（依次放置 8 类装修，统计门钉 / 抹头 / 棂心 / 望柱数量并输出装修世界包围盒）。

### 阶段 2（方案 B：按构件命令式重建，已完成）

阶段 2 把 `Stage.tsx` 的 R3F 组件树逐构件替换为不依赖 React 的 `buildXxx(): Object3D`，
最终移除了透明叠加层、把古建挂进编辑器主场景，收敛为**单 renderer / 单 scene**。

**过程不跳步**：每批只替换清单里的下一个构件，替换后的命令式对象仍用 `<primitive>` 挂在原叠加层
Canvas 内（同一相机 / 灯光 / 阴影 / 材质策略），因此在同一基线下与 R3F 对照件可做逐像素截图 diff；
全部 17 组替换完成后，批 8 移除叠加层并把同一棵命令式树挂进主场景。

- **构件清单** `src/building/scene/pieces.ts`：17 组构件按依赖顺序编号（台明 10 → 踏跺 20 → 柱网 30 →
  额枋 40 / 雀替 50 / 霸王拳 55 → 梁架 60 / 上层梁架 65 → 斗栱 70 / 平坐 75 → 檩 80 → 椽 90 →
  望板 95 → 瓦作 100 → 八角亭 105 → 拼接裁剪 110 → 场景效果 120），每组登记对应 `Stage.tsx` 组件名、
  `SPEC_DEPS` 依赖键与是否已替换；`STAGE2_IMPERATIVE_PIECES` 是当前开关（`StageScene` 内按构件二选一）。
- **替换流程（每批）**：① 清单登记 `legacy / depKeys` → ② 写 `scene/builders/<构件>.ts`（与 R3F 对照件
  逐项对齐几何 / 材质 / 阴影 / 名字）→ ③ `scene/ImperativeNodes.tsx` 加 `<XxxNode>`（`useImperativeObject`
  按 `SPEC_DEPS` 字段值 + 柱网复用 / 释放，等价 `useFieldMemo + memo`）→ ④ `Stage.tsx` 用
  `stagePieceUsesImperative(id)` 二选一（R3F 分支保留作对照）→ ⑤ 单测 + `npm run shot:building -- --render`
  逐像素对比（阈值 0.5%）通过后把 id 加入 `STAGE2_IMPERATIVE_PIECES`。
- **已完成**：
  - **批 1**：台明 `buildTaiming`（5 类盒体按色合批 InstancedMesh，`order` 的 polygonOffset + 竖向微抬保持）
    - 踏跺 `buildSteps`（踏步盒体 + 垂带 / 象眼石挤出棱柱）。切换后截图 diff `0/1327200` 像素变化。
  - **批 2**：柱网 `buildPillarGrid` / `buildPillarAxes`（`scene/builders/pillars.ts`）—— 柱顶石 + 柱础
    （`pillarbase.glb`，底面中心对齐、等比缩放 `pd / 0.6179`）、柱身（`pillar.glb`，按实测尺寸拉伸）、
    垂花柱（`hanging-pillar.glb`，`headDrop` 下移 root 段顶点，模板按 `rootDropLocal` 缓存）、
    资产未就绪 / 加载失败时的程序化占位（圆柱 / 方盒）、预留柱半透明方盒、点选高亮双环
    （`mark.<id>`）、柱网轴线（drei `Line` → `Line2 / LineGeometry / LineMaterial`，resolution 随画布尺寸）。
    配套 `scene/assets.ts`：GLB 异步加载器（URL 缓存 / 并发去重 / 失败回退 / `useStageAsset` 订阅 hook）。
    切换后截图 diff `1/1327200`（0.000%，与切换前基线一致）通过。
  - **批 3**：额枋族 `buildEfang` / `buildJinfang`（`scene/builders/efang.ts` + `solid.ts` + `batch.ts`）——
    额枋 / 小额枋六棱柱几何（两端削尖 + 逐角倒圆 + 立方体投影 UV，按跨缓存共享）、`fang_big` /
    `fang_small` 彩画材质基座（clone + 槽位换图缓存，共享标记；`fang_big` 按对照口径归一 FrontSide、
    `fang_small` 保持 GLB 原始 DoubleSide）、8 档彩画贴图异步加载（`scene/assets.ts` 贴图缓存 /
    `useStageTextures`）、由额垫板 / 金枋走 `buildSolidAsset`（模板 clone + 缩放 + 长横幅贴图平铺克隆缓存）；
    雀替 `buildQueti`（`queti.glb` 按变体矩阵经 `buildAssetBatch` 合批）、霸王拳 `buildBawangquan`
    （`bawangquan.glb` 按 dim 缩放合批）、梁架 `buildBeams`（穿插枋盒体 + 颜色）、上层梁架 `buildUpperFrame`
    （挤出梁 + 趴梁盒体，mirror 按 ±|x|/±|y| 展开到 three z）。
    切换后截图 diff `0/1327200` 像素变化。
  - **批 4**：斗栱 `buildDougong`（`scene/builders/dougong.ts`：平板枋 `pingbanfang.glb` mirror 展开 / `cutHalf` 裁半长 /
    `dgMasked` 隐藏；角科 / 柱头科 / 平身科按 `dg-lod/[balcony-]{kind}-{style}.glb` 模板合批成 InstancedMesh——
    模板 clone 后根节点归零去展示位偏移，柱头科非平坐按 `tail.toFixed(4)` 分变体并 `stretchTiaojian` 拉伸克隆几何
    （克隆几何解除共享标记），每朵留 `dg.<id>` 空锚点；`DgFangs` 的栱垫板按 `layoutGap` 切块经 `buildAssetBatch` 合批、
    通长枋 / 挑檐枋走 `buildSolidAsset`；平坐档 `roof_style=9` 用 balcony 矮资产并裁掉顶面高于楼板面的枋）与
    平坐 `buildPingzuo`（`scene/builders/pingzuo.ts`：楼板 / 挂檐板 / 地栿盒体，挂檐板走 `guayanban.glb` 轴序交换 /
    90° 旋转 / 长横幅平铺，其他方盒按 `PINGZUO_COLOR`；每副栏杆独立局部坐标 group，望柱 / 扶手 / 枋 / 牙子 / 绦环为
    方盒，净瓶为细圆柱只 `castShadow`）。`useStageAsset` 改为直接返回缓存并在加载完成后触发重渲染。
    切换后截图 diff `0/1327200` 像素变化；平坐档（`roof_style=9` + `use_balcony_railing`）经临时切换 R3F 基线对照同为
    `0/1327200`。
  - **批 5**：檩条 `buildPurlin`（`scene/builders/purlin.ts`：`purlinSolids` 逐行对齐 R3F `PurlinSolid`——前后坡圆檩
    （挑檐桁 / 正心桁 / 金桁）、脊檩 + 伏脊木、金脊桁下垫板 / 枋盒体（颜色 `#b08a3f` / `#6d4b22`、roughness 0.82），
    庑殿 / 歇山 / 盝顶 / 歇山卷棚另加两山檐檩 / 正心桁（绕 Y 90°）；圆檩走 `buildSolidAsset`（`purlin.glb` 基准
    2×0.321×0.321、`extraRotY`），资产未就绪返回空 group）；椽架 `buildRafters`（`scene/builders/rafter.ts`：
    `buildRafterItems` 去 `rafter_tympanum` / 非八角追加翼角件；`buildRafterSolids` 对齐 R3F `RafterSkeleton` 的
    `built`——翼角定位线 + 小连檐扫掠源、翼角飞椽 5 点轮廓、仔角梁 6 点挤出 3DK、阵列按 offset 选局部轴、飞椽从 0 到 L、
    corner_rafter 对角镜像、bisect 先裁后镜像、罗锅椽折线；`splitRafterSolids` 分合批 / 圆椽 / 单件；`buildRafterBatch`
    按 `rafter.glb` / `flyrafter.glb` 模板生成 `rb.${key}.*` InstancedMesh（飞椽 `reverseAxis` 保留椽头彩画）、
    `buildRoundRafters` 按颜色合批 7 段单位圆柱、`buildRafterSolid`（挤出体 `jl.extrude` 双材质按槽名匹配 /
    `jl.plain`、资产段 / 程序化圆柱与方木）、`buildRafterGuide`（Line2 / LineMaterial，resolution 传画布 CSS 尺寸）、
    `buildCornerEave`（翼角小连檐））；望板 `buildWangban`（`scene/builders/wangban.ts`：按 `wbGeometries` 输出逐类
    一个 `wangban.${type}` 网格，`shanhua_paint` 用山花三贴图 sRGB / 线性 + normalScale 1.4 + anisotropy，
    其余按 `WB_COLOR` / roughness 0.82（雪花钉 0.5 / metalness 0.2）DoubleSide；贴图不足 3 张返回空 group）。
    `ImperativeNodes.tsx` 新增 `PurlinNode / RafterNode / WangbanNode`（`useStageAsset` ×4 + `useStageTextures`
    预取；依赖键 `getPurlinPos / getRafterData / getCornerRafterData / getWangbanData` 增量重建）。
    切换后截图 diff `1/1327200`（0.000%，平均通道差 0.000，阈值 0.5%）通过。
  - **批 6**：瓦作 `buildTileLayer`（`scene/builders/tile.ts`：`tileDataOf` 四段数据链 → `computeTileBatches`
    逐行对齐 `TileLayer` 的 useMemo——瓦面网格 / 极窄回退 `tile_width_real` / 戗脊线 `cornerCurveFrom` /
    歇山 `xieshanClipCurve` 山花线 / `hipBoundary`·`splitPiecesByHip` 跨界瓦 / `tileMatrices` 铺瓦 /
    `buildRidgePieces` 摆脊·`ludingPcutX` 围脊截断；`buildTileAssetLoader`（`tileAssetParts` 多材质槽 +
    `splitByHandedness` 拆批 + `mirrorGeometryX` 镜像几何，Glaze / RidgeBeast 且 `tile_color>0` 才 clone 改色
    并 DoubleSide，EndTile 龙纹保持原材质）、`buildCutTiles`（`clipGeometryByPlane` 切齐 + 按材质/UV/法线分桶
    合并，name `tile.cut`）、`buildCutRidge`（`bisectGeometryStats` fill + 负行列式先镜像几何，`fixWindingByNormals`
    校正绕向，name `ridge.cut`）、`buildLudingBoards`（共享单位盒 + 世界矩阵，name `ridge.luding_board`，`RAILING_RED`）、
    `buildBentRidges`（卷棚罗锅脊 / 山尖补筒真弯几何，name `bent.round.*` / `bent.cap.*`，不投接收阴影同对照件）；
    `buildTileLayer` 内有 `cuts.target` 分流：瓦面 / 屋脊两棵子树各自 `applyClipWrapToTree`，`ridgeExempt` 屋脊不裁、
    `hideRidges` 不出脊件）；八角亭 `buildOctagonFrame`（`scene/builders/octagon.ts`：独立数据层
    `getOctagon*` 自算柱网 / 举折 / 八坡放射瓦网格 / 放射椽 / 连檐 / 望板 / 宝顶，复用 `buildPillarBodies` /
    `fangBeamGeometryCached + fangMaterialOf` / `buildDgKindLayer + buildDgFangs` / `buildRafterBatch` /
    `buildTileAssetLoader` / `buildSolidAsset`（正心桁 + 挑檐桁，`dg_extend>0` 时才出挑檐桁））；拼接裁剪
    `scene/builders/splice.ts`（`ClipGroup / SpliceGroup / StaticBatcher / StaticOnly / ClipWrap` 抽成纯函数：
    `applyUnionClipping` 全 union 走 three clippingPlanes、`applyShaderClipping` 含 intersect 走 fragment shader
    uniform 数组（嵌套合并 `combineSpliceSpec`，`customProgramCacheKey` 固定）、`syncStaticBatch` 同几何同材质
    合批（镜像件 `acaMirrored`、可点选 `acaPick` 与 Shader/Line 材质跳过）、`applyClipWrapToTree` 构建期一次性
    包装；`ImperativeNodes.tsx` 新增 `TileNode / OctagonNode / ImperativeClipWrap`，Stage.tsx 的 `tileEl`、三处
    `ClipWrap`（`coreCuts / baseCuts / allCuts`）与 `StageScene` 的 `OctagonFrame` 分支按清单二选一，
    R3F 对照件（`TileLayer`、`OctagonFrame`、`ClipWrap` 等）保留）。切换后截图 diff `1/1327200`（0.000%，
    平均通道差 0.000，阈值 0.5%）通过。
  - **批 7**：场景效果 `scene/builders/effects.ts`（`StaticShadow / ShadowFit / ClayMode` 抽成 React 无关的状态 +
    纯函数：`sceneSignature` 去抖、`installStaticShadow / syncStaticShadow` 静止时不重算阴影贴图、
    `syncShadowFit` 把场景包围盒投到光源空间自适应正交视锥并按投影 key 去重、`applyClayMode / syncClayMode`
    保留裁剪组变体与着色器钩子并完整还原）；`SceneManager.setFrameCallback(dt, key)` 改为多订阅槽（App 默认
    `app` 槽不受影响），新增 `building/useSceneFrame.ts`；Stage.tsx 的 6 处 R3F `useFrame`（`ClipGroup` /
    `SpliceGroup` / `StaticBatcher` / `StaticShadow` / `ShadowFit` / `ClayMode`）、`ImperativeClipWrap` 与
    `BuildingMaterialPolicy` 全部改订阅编辑器主循环（只保留 `BuildingSceneBridge` 的相机同步 `useFrame`
    到批 8）；`ImperativeNodes.tsx` 新增 `SceneEffects`，`StageScene` 按清单在 R3F 对照件与命令式效果间二选一，
    `pieces.ts` 17 组全部完成。切换后截图 diff `1/1327200`（0.000%，平均通道差 0.000，阈值 0.5%）通过。
  - **批 8（收尾）**：整栋命令式总装 `scene/builders/root.ts`（`buildBuildingRoot`：按 `StageScene` /
    `BuildingInstanceView` 的同一顺序组合 17 组构建器，`getFloorGrid` + `computeSplice` 三层裁剪包裹、
    月台 / 平坐 / 分层开关与八角亭分支；根 name / 位置 / 朝向 / `userData.buildingId` 与阶段 1 一致）；
    `BuildingOverlay` 移除透明 R3F `<Canvas>` 与 `BuildingSceneBridge / cameraSync / BuildingMaterialPolicy`
    桥接文件，改由 `useStageAssets` 批量订阅资产、`buildBuildingRoot` 经 `scene.add()` 挂进编辑器主场景，
    注册表 scene / renderer 指向主场景，参数 / 资产 / 画布尺寸变化即重建根并 `disposeBuiltObject` 释放；
    `useBuildingMaterialPolicy` 在主循环按签名驱动 `materialPolicy`（不再写 shadowMap，光照 / 阴影由编辑器
    `applyFixedLighting` 统一提供）。R3F 对照件 `Stage.tsx` 保留作历史对照源（`pieces.test.ts` 校验清单），
    不再参与渲染。**单 renderer / 单 scene**：古建与编辑器物体互相投影、阴影落到地面；按确认的方案②
    重拍 `screenshots/baseline/building-render.png`，复验 diff `0/1327200`（0.000%）通过。
- **修复（批 8 后）**：总装 `wrap()` 原先只挂到 `instRoot`，漏掉了 Stage 中 `<group position={[0, roofOrigin, 0]}>` 这一层，导致檩 / 椽 / 望板 / 梁架整层掉到地面（梁架世界高度 1.08 vs 应有 6.54）。现改为屋面 group 承载 roof-core 与瓦作、head 挂回 body 层；`root.test.ts` 增加梁架世界高度回归断言，并按修复后的正确画面重拍基线。
- **阶段 2 已完成**：17 组构件全部切到命令式构建，透明叠加层与主渲染循环已移除，古建挂进编辑器主场景。
- **布光方案（已确认）**：批 8 起**改用编辑器光照**（与主场景统一，古建阴影可落到地面 / 编辑器物体
  与古建互相投影），不再复刻 Stage 独立布光；批 8 切换时按新光照重拍 `screenshots/baseline/building-render.png`。
  批 7 的 `StaticShadow / ShadowFit` 收敛与批 8 的挂载一并按编辑器光照口径调整。
- **拾取说明**：默认拾取仍是整栋级；「古建装修」工具激活时 `BuildingOverlay` 重新建根并给柱身传
  `onPick`（打 `acaPick` 标记、临时跳过静态合批），由额枋网格名 `fang.*.<fangID>` 与柱组名
  `pillar.<id>` 解析开间；退出工具后恢复合批。

### 已知限制

1. **单渲染上下文**：批 8 起古建挂进编辑器主场景，与编辑器共用 renderer / scene / 相机 / 光照；古建阴影可落到地面、与编辑器物体互相投影（不再有阶段 1 的双 WebGL 上下文与相机同步）。
2. **漫游无古建碰撞**：`mode === 'walk'` 下古建照常显示（与主场景一致），但尚无古建碰撞 / 贴地交互。
3. **2D / 分屏视图**：古建随编辑器主场景的正交 / 透视相机一同渲染，无需阶段 1 的相机矩阵复制；分屏左 3D / 右 2D 各自按视口相机显示。
4. **拾取与放置粒度**：普通选择下古建拾取为**整栋级**（射线命中根内任意网格后读 `userData.buildingId`，按 `rec.level` 过滤 `root.visible`）；「古建装修」工具是唯一的子构件级拾取入口（额枋 / 柱身 / 已放装修），不提供其它构件的逐件选取。`BuildingTool` 为最小交互——点地面放置并选中，无 3D 幽灵预览；位置 / 朝向 / 楼层 / 全部参数在 Inspector 修改。
5. **组合模式踏跺**：不能逐点拾取踏跺设置 custom；通过 `step_side` 下拉批量选择，custom 表按柱网 / 分布自动裁剪越界项。`tile_scale` 等不在 `COMBO_SAFE_KEYS` 的字段不会联动到子实例（各实例保留自身实测值）。
6. **素模模式**：原 building-main 独立的 `ClayMode` 不再直接作用于古建；古建的素模 / 幽灵 / 隐藏 / 正常统一由 `materialPolicy` 决定（显示开关只切材质与可见性，不改参数、不触发历史）。
7. **派生只读量**：`dg_height / dg_extend / tile_width / tile_width_real / tile_length` 由源字段（`dg_style / DK / dg_scale / tile_scale`）预乘得到，面板只读并随源字段刷新；读档 `normalizeBData` 不做强制重算，保留存档值（旧档若派生量与源字段不一致以存档为准，改一次源字段后归一）。
8. **资产依赖**：古建渲染所需贴图 / .glb 资产位于 `public/building/`（由 `npm run assets:building` 从 building-main 同步）；装修附件与贴图位于 `public/models/decor/`（由 `scripts/export_decor_assets.py` 从 ACA 的 `acaAssets.blend` 导出）；若资产缺失古建只保留程序化几何 / 占位，不阻断编辑器其它功能。

### building-main golden / diff 基线

本次接入未修改 building-main 源码；下列为用本机数据跑 building-main 既有 golden / diff 脚本的实测结果（用于回归对照，不要求全部 100% 才允许交付）：

| 脚本                 | 覆盖 | 本机基线                         | 备注                                                                                |
| -------------------- | ---- | -------------------------------- | ----------------------------------------------------------------------------------- |
| `verify-purlin.ts`   | 桁条 | 50/50                            | 全部通过                                                                            |
| `verify-rafter.ts`   | 椽件 | 50/50                            | 另有 `vec[5].y / vec[4].y` 少量 float32 边缘项（既知）                              |
| `verify-corner.ts`   | 翼角 | 100%                             | 全部通过                                                                            |
| `verify-platform.ts` | 台明 | 100%                             | 全部通过                                                                            |
| `verify-pillar.ts`   | 柱网 | 59/59                            | 全部通过                                                                            |
| `verify-queti.ts`    | 雀替 | 57/57                            | 全部通过                                                                            |
| `verify-balcony.ts`  | 平坐 | 4/4                              | 全部通过                                                                            |
| `verify-ridge.ts`    | 屋脊 | 50/50 类型序列                   | `length / chiwen_location` 48%、`wudian_chiwen_dl` 86% 为既有偏差                   |
| `verify-fang.ts`     | 枋   | 54/57（94.7%，字段 26008/26008） | 3 条既有失败：楼阁示例-C 枋 count 12≠16、平坐 12≠18、歇山仿宋四铺作 12≠16；退出码 0 |
| `verify-tile.ts`     | 瓦垄 | 需外部数据                       | 本机默认目录不存在会 exit 1；设 `GOLDEN=<外部样本目录>` 可跑（历史基线 47/50）      |
| `verify-wangban.ts`  | 望板 | exit 0                           | 存在既有 `bofeng.ridgeCurveVerts 2.51e-1` 等偏差项                                  |

## 测试覆盖摘要

| 范围       | 文件                                                                                  | 说明                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 序列化     | `serializer/serializer.test.ts`                                                       | `serialize → load → serialize` 往返一致、旧版 `.json` 兼容、字段规范化、`validateProject` 错误处理                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 吸附       | `tools/tools.test.ts`                                                                 | `snapPoint` 四模式（grid / lines / angles / off）、圆弧三点定弧、各工具交互与历史                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 历史       | `history/history.test.ts`                                                             | 建墙 → 撤销 → 重做、`scheduleCommit` 合并提交、`beginBatch/endBatch`、上限 / 重置 / restoring 保护、快捷键解析                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 构建器     | `builders/builders.test.ts`                                                           | 各 builder 几何输出                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 楼梯洞口   | `builders/stairHole.test.ts`、`scene/sceneFeatures.test.ts`、`scene/walk.test.ts`     | 洞起点眼高裁剪、直跑 4 点矩形 / L 型 6 点 / 退化矩形 / 无效 null；自动切本层天花板 + 上层楼板、包边生成 / 位移、改宽 / 级数重算、删楼梯补洞、删楼板清包边、读档重建；洞口内不算漫游踩踏面                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 场景特性   | `scene/*.test.ts`                                                                     | 光照公式、正交相机 / 分屏、缺失模型、漫游控制器、城市对位 / 复制门窗 / 开合动画 / 恢复模型                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 项目库     | `projects/projectFormat.test.ts`、`projectStore.test.ts`、`acceptance.test.ts`        | 自动保存防抖、导出 / 导入、崩溃恢复、完整验收链路                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 预览覆盖层 | `scene/previewOverlay.test.ts`、`tools/tools.test.ts`                                 | 网格点阵范围 / 贴地 / 渐隐、预览线 / 落点球 / 弦偏移、reset / dispose；建墙四模式悬停预览与 3D 墙体幽灵、楼梯 / 栏杆 3D 幽灵与引导线、栏杆首点 / 收尾 toast、ESC 保留已画段、右键拖动不结束折线、门窗幽灵框、支柱预览、屋顶 / 屋架范围 + 3D 幽灵预览                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 选中高亮   | `scene/selectionHighlight.test.ts`                                                    | 所有可选实体（墙 / 楼板 / 门窗 / 楼梯 / 栏杆 / 支柱 / 屋顶 / 屋架 / 树 / 家具）选中时显示橙色穿透包围框，跟随改选 / 实体重建 / 门窗动画，隐藏或取消选中即消失；栏杆材质额外加暖橙自发光 0x6b4200                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| UI         | `ui/ui.test.tsx`、`ui/entityActions.test.ts`                                          | jsdom 挂载全部面板、漫游 HUD、预览隐藏、视图切换、右键动作                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| E2E        | `e2e/editor.spec.ts`                                                                  | 真实 Edge + WebGL：建墙 → 开窗 → 撤销 / 重做 → 导出 JSON；右键旋转 / 中键平移 / 滚轮缩放 / 左键不转相机；建墙悬停网格点阵 / 预览折线 / 实时长度标签；分屏右侧 2D 中键平移 / 滚轮缩放且不影响左侧 3D                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 古建参数   | `building/params.test.ts`                                                             | 71 字段默认值深拷贝 / 预设解析；`patchBuildingParams` 斗栱 / 瓦作派生回写、柱网回写、廊双向同步、踏跺重建 / 裁剪、收山夹取、三元组校验；`propagateComboPatch` 白名单联动与各实例独立重算                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 帧回调     | `scene/SceneManager.frameCallback.test.ts`                                            | `setFrameCallback` 多订阅槽按 key 注册 / 清除、回调中注销自身、默认 `app` 槽不受干扰、dispose 清空                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 古建材质   | `building/materialPolicy.test.ts`                                                     | 楼层显示模式与 `buildingDisplayAt` 全组合一致；幽灵化幂等 / 还原 / 阴影开关；正常→素模→幽灵→隐藏切换与材质克隆；导出材质归一且不改场景材质                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 古建导出   | `building/exportBuilding.test.ts`                                                     | 无场景 / 无根返回 null；克隆主场景 + 古建根（强制可见、材质归一、去内部标记）；导出结束释放克隆材质；导出器报错透传且仍释放；未就绪抛错                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 古建持久化 | `building/persistence.test.ts`                                                        | 71 字段全部改值后 `serialize → parse → serialize` 往返一致、派生量保留存档值；旧档缺字段 / 非法值逐字段收窄；组合实例柱网过滤；重复序列化字节稳定                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 古建字段表 | `ui/buildingFields.test.ts`                                                           | 71 字段 = 64 可编辑 + 7 只读互不重叠；9 组分组与 `COMBO_LOCKED_KEYS` 一致；各控件类型与默认值合法；`SPEC_DEPS` 并集覆盖全部 71 字段无误漏                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 古建面板   | `ui/BuildingEditor.test.tsx`                                                          | jsdom 挂载真实 Inspector：71 字段逐行渲染且 7 只读无输入；64 可编辑字段逐个操作写入 store；派生只读量随 DK / 斗栱档联动；组合预设整组替换并锁定柱网、切回 single 恢复；连续拖动 2 秒只 1 条历史；离散 5 次撤销 5 次 / 重做 5 次 store 与 DOM 回显同步；删除分支清选中                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 构件清单   | `building/scene/pieces.test.ts`                                                       | 17 组构件 id 唯一、依赖顺序严格递增；`depKeys` 全部命中 `SPEC_DEPS`；`legacy` 组件名均存在于 `Stage.tsx` 且不跨构件重复；开关 / 进度摘要与清单一致                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 命令式构建 | `building/scene/builders/builders.test.ts`                                            | 台明合批数 / 实例总数 / 矩阵平移缩放 / 颜色 / polygonOffset / 竖向微抬 / 显式柱网等价；踏跺每组数量 / 位置 / 朝向 / 盒体尺寸 / 棱柱几何与点序无关；`disposeBuiltObject` 释放自建几何材质实例缓冲且跳过共享单位盒                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 古建资产   | `building/scene/assets.test.ts`                                                       | GLB 加载成功写缓存 / 重复与并发去重 / 失败返回 null 并记录原因可重试 / node 环境预取跳过 / 清空缓存；贴图加载（sRGB / anisotropy / version）与并发去重 / 失败重试；`prepareStageAsset` 开阴影并统一 FrontSide                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 柱网构建   | `building/scene/builders/pillars.test.ts`                                             | 柱件拆分（柱顶石偏移 / 柱身过滤 / 垂花柱 headDrop / 预留柱）；柱础 / 柱身 / 垂花柱模板缓存与共享标记、顶点下移阈值、程序化兜底；高亮环 / 预留柱 / 轴线 Line2 端点与样式；释放跳过共享资产几何材质                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 额枋构建   | `building/scene/builders/efang.test.ts`                                               | 六棱柱几何包围盒 / UV / 缓存共享；材质 clone 换图 / 槽位缓存 / FrontSide 选项 / 缺基座贴图返回 null；`buildSolidAsset` 缩放定位 / 长横幅贴图平铺克隆 / 共享标记；`buildEfang` 对齐 54 件（额枋 / 垫板 / 小额枋位置朝向）/ 资产缺失跳过；`buildJinfang` dims 与命名                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 梁架构建   | `building/scene/builders/frame.test.ts`                                               | `buildAssetBatch` 手性拆批与镜像几何；雀替 24 件合批矩阵；霸王拳 8 件合批缩放；穿插枋 name / 位置 / 盒体尺寸 / 材质；上层梁架梁 + 盒体数量 / mirror 展开 / 柱位 / 颜色粗细 / 庑殿样本数量                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 斗栱构建   | `building/scene/builders/dougong.test.ts`                                             | 档位归一 / 模板 URL（平坐优先 balcony，缺档回退屋面）/ yaw 推算与八边形覆盖；`stretchTiaojian` 只改克隆几何且清共享标记；`dgParts`；平板枋 mirror 展开 / cutHalf / 掩码；斗栱合批名 / 矩阵 / 标记 / 锚点 / 模板根归零，柱头科按 tail 分变体（克隆几何非共享），平坐退化 static；栱垫板切块合批 / 通长枋 / 挑檐枋 / 小号垫板 / 缺资产；`buildDougong` 层顺序、use_dg=false 空组、平坐 balcony 资产与裁枋、hide 掩码                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 平坐构建   | `building/scene/builders/pingzuo.test.ts`                                             | 默认无栏杆仅楼板盒尺寸 / 位置 / 颜色 / 阴影；有 `guayanban` 时挂檐板轴序交换 / 转角 / repeatX 平铺克隆 / 同参数复用 / 原资产不污染；`railingItems` 单件与阵列展开 / 默认尺寸 / 颜色分派；`buildRailingRun` 望柱方盒与净瓶圆柱（半径 / 分段 / 粗糙度 / 只 castShadow）；带栏杆平坐地栿与每副栏杆组数量                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 檩条构建   | `building/scene/builders/purlin.test.ts`                                              | 默认悬山圆檩 10 根 + 垫板枋盒体 10 件（挑檐 / 正心 / 金 / 脊 / 伏脊木落位、three 坐标换算、脊只一坡）；`LR_STYLE_SET` 四样式两山檐檩 / 正心桁各 4 根沿 Y 轴（长度 / 位置 / 剖面不足 2 点不生成）；资产 URL / 基准尺寸 / 颜色常量；资产缺失空 group；圆檩资产缩放与 `extraRotY`（局部 X→世界 −Z）、垫板枋 BoxGeometry / 颜色 / 粗糙度 / 阴影                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 椽架构件   | `building/scene/builders/rafter.test.ts`                                              | 资产常量与三段依赖并集；`rafterSectionOf` 各类型 / `clipSegmentByBisect` 半空间裁剪 / `vectorsToWorld` / `boxQuaternionUpright` / `longestAxis` / `dressJiaoliangGeometry` 双槽分组 / `solidAssetParts` / `solidSegmentMatrix`（缩放 / reverseAxis / 斜向基）/ `placeSolidSegment` / `prepareRafterTemplate`；`buildRafterItems`（歇山去 tympanum、octagon 去翼角）；`buildRafterSolids`（阵列 / 飞椽 / mirror / bisect / 对角镜像 / 翼角飞椽 / 仔角梁挤出 / 罗锅椽折线 / 定位线）；悬山 632 段、庑殿 948 段 + 16 线 + 2 小连檐、卷棚 112 圆椽段；`splitRafterSolids`；`buildRafterBatch` 实例矩阵 / reverseAxis / castShadow / 模板缺失 / 名字回退；`buildRoundRafters` 颜色合批与过滤；`buildRafterSolid` 挤出 `jl.plain` / 仔角梁双材质 `jl.extrude` / 资产段 / 程序化圆柱方木；`buildRafterGuide` LineMaterial；`buildCornerEave`；`buildRafters` 子节点顺序 / resolution / octagon |
| 望板构建   | `building/scene/builders/wangban.test.ts`                                             | 山花三贴图 URL 与 normalScale；四段依赖并集；贴图缺失 / 不足 3 张 / `use_wangban=false` 空 group；默认悬山网格切分与 `wbGeometries` 对齐（名字 / 顶点数 / 颜色 / roughness / metalness / 阴影）；歇山 `shanhua_paint` 贴图三槽 / 色彩空间 / anisotropy / version / normalScale / DoubleSide 与红漆段分离；卷棚望板网格与彩画材质                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 拼接裁剪   | `building/scene/builders/splice.test.ts`                                              | `clipKeyOf / spliceKeyOf / clipPlanesOf` 口径；`buildSpliceSpec` 空区域跳过 / 超限截断、`combineSpliceSpec` 嵌套合并；`attachSpliceMaterial` uniform 注入 / GLSL 替换 / 固定 program key；`applyUnionClipping` 同材质 clone 共享 / 幂等 / intersect 标志 / 材质数组；`applyShaderClipping` clone attach / 重复扫描不滚雪球 / 嵌套合并 / 空区域跳过；`syncStaticBatch` 合批隐藏原件 / 签名稳定不重扫 / 重扫恢复与释放镜像几何 / `acaPick` 与着色器材质跳过；`applyClipWrapToTree` 三路分流；`syncSpliceRuntime` 裁剪 + 合批联动与模式切换                                                                                                                                                                                                                                                                                                                                                |
| 瓦作构建   | `building/scene/builders/tile.test.ts`                                                | `tileDataOf` / `computeTileBatches` 默认悬山与各屋顶样式（庑殿 / 歇山 / 盝顶 / 卷棚 / 平坐）统计；跨界瓦带切割平面；`buildTileBatch` 空矩阵 / 阴影 / 包围球；`buildTileAssetLoader` 缺资产 / 手性拆批镜像几何 / Glaze·RidgeBeast 改色与 EndTile 保持；`buildCutTiles` / `buildCutRidge` 空组与双面切件；`buildLudingBoards` 世界矩阵 / `matrixAutoUpdate=false` / `RAILING_RED`；`buildBentRidges` 真弯补筒不投阴影与剪边色；`buildTileLayer` 缺资产空组 / 默认节点与瓦色·剪边色分流 / `hideRidges` / `cuts.target` 分流裁剪 / `ridgeExempt` / intersect 走 shader 裁剪 / 依赖键常量                                                                                                                                                                                                                                                                                                    |
| 八角亭构建 | `building/scene/builders/octagon.test.ts`                                             | 缺资产仍出双组斗栱 / 椽批 / 16 根连檐 / 望板且不出柱枋檩瓦；连檐与望板几何材质口径；全资产柱身 8 / 额枋 8（定位旋转阴影）/ 角科 8 + 平身科 8 / 椽批 / 瓦批 / 宝顶 / 正心桁 8 / 挑檐桁 8；`is_showTiles=false` 不出坡面瓦批；`dg_extend=0` 不出挑檐桁；瓦件按 `tile_color` 改色（Glaze + DoubleSide）；宝顶单实例批                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 场景效果   | `building/scene/builders/effects.test.ts`、`scene/SceneManager.frameCallback.test.ts` | 素模可替换材质白名单；结构签名；`StaticShadow` 关 autoUpdate / rev 与结构变化才标脏 / 卸载恢复；`ShadowFit` 光源空间视锥自适应 / 同 key 不重建贴图 / 忽略 ShaderMaterial 与无投影灯；`ClayMode` 只换建筑面材质 / 裁剪变体继承 clipping 与 `onBeforeCompile` / 新网格补扫 / 完整还原；`setFrameCallback` 默认 `app` 槽与具名槽并存、只清指定槽、同 key 覆盖                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 整栋总装   | `building/scene/builders/root.test.ts`                                                | `buildBuildingRoot` 默认单体按 `StageScene` 顺序产出整棵树（台明 / 踏跺 / 柱网 / 额枋 / 斗栱 / 檩 / 椽 / 望板 / 瓦），根节点 name / 位置 / 朝向 / `buildingId`；`is_showPlatform=false` 不出台明、`roof_style=9` 走平坐、`combo_terrace` 只出台明柱网、八角亭走独立构建；资产快照映射与动态斗栱模板 URL 去重；三层裁剪包裹与单一主场景挂载                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 截图 diff  | `scripts/shot-building.mjs`                                                           | Edge 无头 + SwiftShader：Build → 古建 → 画布放置，对画布做稳定截图并与 `screenshots/baseline/building-render.png` 逐像素对比（默认阈值 0.5%，输出红色高亮 diff 图）；同时产出 Building / Window / Door / Wall 四个 Inspector 面板并排截图                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
