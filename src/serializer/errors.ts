/** 存档文本不合法 / 版本不兼容时抛出的错误（读档失败可据此区分于运行期异常） */
export class SceneFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SceneFormatError';
  }
}
