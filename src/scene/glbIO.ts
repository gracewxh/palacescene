/**
 * .glb 模型读写（导入家具 / 绿化 / 城市场景，导出模型）。
 * GLTFLoader / GLTFExporter 均来自 three 官方 addons，按需加载真实模型。
 */
import type * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';

function downloadBlob(blob: Blob, fileName: string): void {
  if (typeof document === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/** 读取本地 .glb 文件为 Three.js 对象（保持模型自带变换） */
export async function loadGlbObject(file: File): Promise<THREE.Object3D> {
  const buffer = await file.arrayBuffer();
  const loader = new GLTFLoader();
  const gltf = await loader.parseAsync(buffer, '');
  return gltf.scene;
}

/** 把对象导出为二进制 .glb 并触发浏览器下载 */
export function exportGlbFile(object: THREE.Object3D, fileName: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const exporter = new GLTFExporter();
    exporter.parse(
      object,
      (result) => {
        try {
          if (result instanceof ArrayBuffer) {
            downloadBlob(new Blob([result], { type: 'model/gltf-binary' }), fileName);
          } else {
            const name = fileName.replace(/\.glb$/i, '.gltf');
            downloadBlob(new Blob([JSON.stringify(result)], { type: 'application/json' }), name);
          }
          resolve();
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      },
      (error) => {
        reject(error instanceof Error ? error : new Error(String(error)));
      },
      { binary: true },
    );
  });
}
