#!/usr/bin/env node
/**
 * ⚠️⚠️⚠️  危险脚本 · 会真实操作夸克网盘  ⚠️⚠️⚠️
 *
 * 本脚本【不是】单元测试！运行它会：
 *   · 真实上传文件到你的夸克网盘
 *   · 或真实创建目录
 *
 * 单元测试请运行：  npm test    （用 node:test，全程 mock，不触网）
 *
 * 仅在你明确想手动验证端到端流程时才运行本脚本。
 * 开源发布前建议删除本文件。
 */

// ⛔ 运行时守卫：这些脚本会【真实上传/下载】夸克网盘文件。
// 必须显式设置环境变量才允许运行，防止被误当测试执行。
if (process.env.ALLOW_REAL_UPLOAD !== 'yes') {
  console.error('\n⛔ 拒绝执行：本脚本会真实操作夸克网盘。');
  console.error('   如确需运行（真实上传/下载），请显式设置：');
  console.error('     ALLOW_REAL_UPLOAD=yes node ' + import.meta.url.replace('file://','') + '\n');
  process.exit(2);
}

import QuarkDrive from '../lib/quark.js';
import BackupManager, { discoverTargets } from '../lib/backup.js';

const logger = {
  info: m => console.log('  [info]', m),
  warn: m => console.log('  [warn]', m),
  error: m => console.log('  [error]', m),
};

async function main() {
  console.log('=== 1) 定位 skill 目录 ===');
  const q = new QuarkDrive({ logger });
  const dir = await q.resolveSkillDir();
  console.log('  ✅', dir);

  console.log('\n=== 2) node 路径 ===');
  console.log('  ', await q.resolveNode());

  console.log('\n=== 3) 测试连通性 ===');
  const ping = await q.ping();
  console.log('  ', ping);

  console.log('\n=== 4) 自动发现备份目标 ===');
  const workspace = '/media/duola/devdata/AI-workspace';
  const targets = await discoverTargets(workspace);
  for (const t of targets) {
    console.log(`  [${t.id}] ${t.name}: ${t.files.length}个文件`);
  }

  console.log('\n=== 5) 初始化管理器 ===');
  const m = new BackupManager({ workspace, logger });
  const cfg = await m.load();
  console.log(`  间隔: ${cfg.intervalHours}h | 目标: ${cfg.targets.length}个 | 到期: ${m.isDue()}`);

  console.log('\n=== 6) 状态 ===');
  console.log(JSON.stringify(m.status(), null, 2).slice(0, 600));
}

main().catch(e => { console.error('❌ 测试失败:', e.message); process.exit(1); });
