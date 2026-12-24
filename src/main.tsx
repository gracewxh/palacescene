import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';

/**
 * 根挂载：不包 StrictMode —— 开发态双挂载会先 dispose 再重挂 SceneManager / 项目库 boot，
 * 而项目库初始恢复是异步的，第二次挂载可能错过 restore（WebGL 场景与单例生命周期按一次挂载设计）。
 */
const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('未找到 #root 挂载点');
}

createRoot(rootElement).render(<App />);
