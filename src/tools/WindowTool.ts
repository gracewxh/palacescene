/**
 * 窗户工具（WindowTool）：点击墙面开窗洞（CSG），默认参数来自 editor store 的 toolOptions。
 */
import { OpeningTool } from './OpeningTool';

export class WindowTool extends OpeningTool {
  readonly id = 'window' as const;
  protected readonly openingKind = 'window' as const;
  protected readonly openingName = '窗户';
  protected readonly hintText =
    '点击墙面放置窗户（自动吸附到最近的墙）· 右侧面板可调尺寸 / 窗型 / 开合角度';
}
