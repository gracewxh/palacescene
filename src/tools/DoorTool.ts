/**
 * 门的工具（DoorTool）：点击墙面开门洞（CSG），默认参数来自 editor store 的 toolOptions。
 */
import { OpeningTool } from './OpeningTool';

export class DoorTool extends OpeningTool {
  readonly id = 'door' as const;
  protected readonly openingKind = 'door' as const;
  protected readonly openingName = '门';
  protected readonly hintText =
    '点击墙面放置门（自动吸附到最近的墙）· 右侧面板可调尺寸 / 门型 / 样式 / 开向';
}
