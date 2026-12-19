#!/usr/bin/env node
/**
 * 古建资产迁移脚本：building-main/public → pascal-editor/public
 * ---------------------------------------------------------------------------
 * 只复制、不删除、不改名；目标路径保持 building-main 下的相对结构不变。
 * 这一点是硬约束：GLB 内部贴图 URI 是 `../tex/xxx.png` / `tex/xxx.png` 相对路径，
 * 一旦打乱 models/solid、models/dg-lod、models/tex 的相对位置，贴图会 404。
 *
 * 默认（运行时集，95 个文件、约 41.6 MB）：
 *   models/*.glb（8 个根模型）
 *   models/solid/**          12 件实体构件
 *   models/dg-lod/**         35 件斗栱保形减面版（Stage.tsx 固定走 dg-lod）
 *   models/tex/**            25 张共享彩画贴图（被 GLB 外链引用）
 *   models/tile/tile-assets-lod.glb
 *   textures/fang/**         额枋彩画 4 档 × 正/alt
 *   textures/shanhua/**      山花 diffuse / normal / rough
 *
 * 不迁（building-main 运行时同样不加载，约 51 MB）：
 *   models/dg/**             斗栱高模（Stage.tsx 只加载 dg-lod）
 *   models/tile/tile-assets.glb  瓦作非 LOD 版（tile-geo.ts 只加载 -lod）
 * 需要全量镜像（含上述两项，约 88 MB）时加 `--all`。
 *
 * 用法：
 *   node scripts/migrate-building-assets.mjs             # 运行时集
 *   node scripts/migrate-building-assets.mjs --all       # 全量镜像
 *   node scripts/migrate-building-assets.mjs --dry-run   # 只统计，不写入
 *   node scripts/migrate-building-assets.mjs --src <building-main/public 路径>
 *
 * 已存在的同名文件按大小比对：一致则跳过，不一致且未加 `--force` 时保留旧文件并警告。
 */
import { copyFile, mkdir, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const EDITOR_ROOT = path.resolve(SCRIPT_DIR, '..');
const DEFAULT_SRC = path.resolve(EDITOR_ROOT, '..', 'building-main', 'public');
const DEST_ROOT = path.join(EDITOR_ROOT, 'public');

/** 运行时集：顶层单文件（相对 building-main/public） */
const RUNTIME_FILES = [
  'models/bawangquan.glb',
  'models/beam-frame.glb',
  'models/dougong-corner.glb',
  'models/dougong-fillgap.glb',
  'models/hanging-pillar.glb',
  'models/pillar.glb',
  'models/pillarbase.glb',
  'models/queti.glb',
  'models/tile/tile-assets-lod.glb',
];

/** 运行时集：整目录递归（相对 building-main/public） */
const RUNTIME_DIRS = [
  'models/solid',
  'models/dg-lod',
  'models/tex',
  'textures/fang',
  'textures/shanhua',
];

/** 全量镜像（--all）：整棵目录 */
const FULL_DIRS = ['models', 'textures'];

function parseArgs(argv) {
  const out = { all: false, dryRun: false, force: false, src: DEFAULT_SRC };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--all') out.all = true;
    else if (arg === '--dry-run') out.dryRun = true;
    else if (arg === '--force') out.force = true;
    else if (arg === '--src') {
      const next = argv[i + 1];
      if (!next) throw new Error('--src 缺少路径参数');
      out.src = path.resolve(next);
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      out.help = true;
    } else {
      throw new Error(`未知参数：${arg}（--help 查看用法）`);
    }
  }
  return out;
}

async function statOrNull(file) {
  try {
    return await stat(file);
  } catch {
    return null;
  }
}

/** 递归收集相对路径（仅文件） */
async function walk(root, rel, out) {
  const abs = path.join(root, rel);
  const entries = await readdir(abs, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const childRel = path.posix.join(rel, entry.name);
    if (entry.isDirectory()) {
      await walk(root, childRel, out);
    } else if (entry.isFile()) {
      out.push(childRel);
    }
  }
}

/** 按相对路径清单 + 复制计划；缺失的源文件直接报错（避免静默少迁） */
async function buildPlan(srcRoot, files, dirs) {
  for (const rel of files) {
    const s = await statOrNull(path.join(srcRoot, rel));
    if (s === null || !s.isFile()) {
      throw new Error(`缺少必需资产：${path.join(srcRoot, rel)}`);
    }
  }
  for (const rel of dirs) {
    const s = await statOrNull(path.join(srcRoot, rel));
    if (s === null || !s.isDirectory()) {
      throw new Error(`缺少必需资产目录：${path.join(srcRoot, rel)}`);
    }
  }
  const list = [...files];
  for (const dir of dirs) {
    const found = [];
    await walk(srcRoot, dir, found);
    list.push(...found);
  }
  // 去重（全量模式下 models 已覆盖 models/solid 等）
  return [...new Set(list)].sort();
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      [
        '用法：node scripts/migrate-building-assets.mjs [--all] [--dry-run] [--force] [--src <路径>]',
        `默认源：${DEFAULT_SRC}`,
        `目标：  ${DEST_ROOT}`,
      ].join('\n'),
    );
    return;
  }

  const srcRoot = args.src;
  const srcStat = await statOrNull(srcRoot);
  if (srcStat === null || !srcStat.isDirectory()) {
    throw new Error(`源目录不存在：${srcRoot}（用 --src 指定 building-main/public）`);
  }

  const files = args.all ? [] : RUNTIME_FILES;
  const dirs = args.all ? FULL_DIRS : RUNTIME_DIRS;
  const plan = await buildPlan(srcRoot, files, dirs);

  let copied = 0;
  let copiedBytes = 0;
  let skipped = 0;
  let conflicts = 0;

  for (const rel of plan) {
    const from = path.join(srcRoot, rel);
    const to = path.join(DEST_ROOT, rel);
    const fromStat = await stat(from);
    const toStat = await statOrNull(to);

    if (toStat !== null && toStat.size === fromStat.size) {
      skipped += 1;
      continue;
    }
    if (toStat !== null && toStat.size !== fromStat.size) {
      // 半截拷贝 / 旧版本：默认不覆盖，显式 --force 才重写
      if (!args.force) {
        conflicts += 1;
        console.warn(`[跳过] 大小不一致（加 --force 覆盖）：${rel}`);
        continue;
      }
    }
    if (!args.dryRun) {
      await mkdir(path.dirname(to), { recursive: true });
      await copyFile(from, to);
    }
    copied += 1;
    copiedBytes += fromStat.size;
  }

  const mode = args.all ? '全量镜像' : '运行时集';
  console.log(`${args.dryRun ? '[dry-run] ' : ''}古建资产迁移（${mode}）`);
  console.log(`  源：${srcRoot}`);
  console.log(`  目标：${DEST_ROOT}`);
  console.log(
    `  计划 ${plan.length} 个文件：${args.dryRun ? '待复制' : '已复制'} ${copied}（${formatBytes(copiedBytes)}），已存在跳过 ${skipped}，冲突 ${conflicts}`,
  );
  if (!args.all) {
    console.log(
      '  未迁：models/dg（高模）、models/tile/tile-assets.glb（非 LOD）；全量镜像加 --all',
    );
  }
  if (conflicts > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`资产迁移失败：${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
