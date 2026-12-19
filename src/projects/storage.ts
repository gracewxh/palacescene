/**
 * 项目库持久化：优先 IndexedDB（可存大 JSON），不可用时退回 localStorage。
 * 这里只做无状态的读写封装，所有运行时数据由 projectStore 管理。
 */
import type { SceneData } from '../types';
import type { ProjectStats } from './projectFormat';

export interface StoredProject {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  thumbnail: string | null;
  /** 卡片统计（读档 / 保存时写入；旧记录缺失时列表会按 data 现算） */
  stats?: ProjectStats;
  /** JSON 文本长度（字节近似值），用于卡片体积展示 */
  size?: number;
  data: SceneData;
}

const DB_NAME = 'pascal-editor-projects';
const DB_VERSION = 1;
const STORE_NAME = 'projects';
const LOCAL_LIST_KEY = 'pascal.projects.v1';
const LAST_KEY = 'pascal.projects.last';

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise<IDBDatabase | null>((resolve) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
}

function idbPut(db: IDBDatabase, record: StoredProject): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 写入失败'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 写入中止'));
  });
}

function idbDelete(db: IDBDatabase, id: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 删除失败'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 删除中止'));
  });
}

function idbGetAll(db: IDBDatabase): Promise<StoredProject[]> {
  return new Promise<StoredProject[]>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const request = tx.objectStore(STORE_NAME).getAll();
    request.onsuccess = () => resolve(request.result as StoredProject[]);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB 读取失败'));
  });
}

function localList(): StoredProject[] {
  try {
    const raw = localStorage.getItem(LOCAL_LIST_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as StoredProject[]) : [];
  } catch {
    return [];
  }
}

function localWrite(list: StoredProject[]): void {
  try {
    localStorage.setItem(LOCAL_LIST_KEY, JSON.stringify(list));
  } catch {
    throw new Error('浏览器本地存储空间不足，保存失败');
  }
}

export async function listProjects(): Promise<StoredProject[]> {
  const db = await openDb();
  if (db !== null) {
    try {
      let rows = await idbGetAll(db);
      if (rows.length === 0) {
        const local = localList();
        for (const rec of local) await idbPut(db, rec);
        rows = local;
      }
      db.close();
      return rows;
    } catch {
      db.close();
    }
  }
  return localList();
}

export async function getProject(id: string): Promise<StoredProject | null> {
  const db = await openDb();
  if (db !== null) {
    try {
      const rec = await new Promise<StoredProject | undefined>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const request = tx.objectStore(STORE_NAME).get(id);
        request.onsuccess = () => resolve(request.result as StoredProject | undefined);
        request.onerror = () => reject(request.error ?? new Error('IndexedDB 读取失败'));
      });
      db.close();
      if (rec) return rec;
    } catch {
      db.close();
    }
  }
  return localList().find((rec) => rec.id === id) ?? null;
}

export async function putProject(record: StoredProject): Promise<void> {
  const db = await openDb();
  if (db !== null) {
    try {
      await idbPut(db, record);
      db.close();
      return;
    } catch (error) {
      db.close();
      throw error;
    }
  }
  const list = localList().filter((rec) => rec.id !== record.id);
  list.push(record);
  localWrite(list);
}

export async function deleteProjectRecord(id: string): Promise<void> {
  const db = await openDb();
  if (db !== null) {
    try {
      await idbDelete(db, id);
      db.close();
    } catch (error) {
      db.close();
      throw error;
    }
  }
  try {
    localWrite(localList().filter((rec) => rec.id !== id));
  } catch {
    // 删除时本地存储异常不阻塞
  }
}

export function getLastProjectId(): string | null {
  try {
    return localStorage.getItem(LAST_KEY);
  } catch {
    return null;
  }
}

export function setLastProjectId(id: string | null): void {
  try {
    if (id === null) localStorage.removeItem(LAST_KEY);
    else localStorage.setItem(LAST_KEY, id);
  } catch {
    // 忽略隐私模式下的存储异常
  }
}
