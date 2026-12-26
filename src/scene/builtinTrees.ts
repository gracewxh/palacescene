/**
 * 内置真实树模型（优化自用户提供的 Sketchfab 树 GLB，贴图已内嵌，
 * 不改动主工程的 WebGL 渲染管线；柳树自带 tree0_wind 骨骼风摆动画）。
 *
 * 启动时异步载入并登记到 sceneStore.models 与 Nature 模型库，
 * 之后「种树」与「种一片森林」均可直接使用。
 */
import type * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { BUILTIN_TREE_MODELS, DEFAULT_REAL_TREE, TREE_DEFAULT_FILE } from '../serializer/defaults';
import { useSceneStore } from './sceneStore';
import { useUiStore } from '../ui/uiStore';
import { useEditorStore } from '../store/useEditorStore';
import { applyTreeWind } from './treeWind';
import { ensureTreeDepthWrites } from './treeDepth';

export { BUILTIN_TREE_MODELS, BUILTIN_TREE_LABELS, DEFAULT_REAL_TREE } from '../serializer/defaults';

/** 载入全部内置真实树；失败的单棵静默跳过，不影响编辑器启动 */
export async function loadBuiltinTreeModels(): Promise<void> {
  const loader = new GLTFLoader();
  const base = `${import.meta.env.BASE_URL}models/nature/`;
  const loaded: Array<{ fileName: string; object: THREE.Object3D }> = [];
  await Promise.all(
    BUILTIN_TREE_MODELS.map(async (name) => {
      try {
        const gltf = await loader.loadAsync(`${base}${name}`);
        gltf.scene.traverse((obj) => {
          if ('isMesh' in obj && obj.isMesh) {
            obj.castShadow = true;
            obj.receiveShadow = true;
          }
        });
        // 先修复 BLEND 叶片的深度写入，再注入风摆（阴影深度材质会继承 alphaTest）
        ensureTreeDepthWrites(gltf.scene);
        applyTreeWind(gltf.scene, name);
        useSceneStore.getState().registerModel(name, gltf.scene, gltf.animations);
        useUiStore.getState().addImportedModel('tree', name);
        loaded.push({ fileName: name, object: gltf.scene });
        if (name === DEFAULT_REAL_TREE) {
          const ed = useEditorStore.getState();
          if (ed.toolOptions.natureModels.tree === TREE_DEFAULT_FILE) {
            ed.setToolOptions({ natureModels: { ...ed.toolOptions.natureModels, tree: name } });
          }
        }
      } catch {
        // 单个资源缺失时保持兜底低模可用
      }
    }),
  );
  // 载入前若已种下同名树（占位低模），统一升级为真模型（保留位置 / 朝向 / 缩放）
  if (loaded.length > 0) useSceneStore.getState().applyRecoveredModels(loaded);
}
