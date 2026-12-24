/** 浏览器文件读取辅助（图片 → dataURL） */

/** 把本地图片读成 dataURL（贴图导入共用） */
export function readImageDataUrl(file: File): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('图片读取结果不是 dataURL'));
    };
    reader.onerror = () => reject(reader.error ?? new Error('图片读取失败'));
    reader.readAsDataURL(file);
  });
}
