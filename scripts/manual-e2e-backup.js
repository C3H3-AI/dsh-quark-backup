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

import BackupManager from '../lib/backup.js';

const logger = {
  info: m => console.log('  [info]', m),
  warn: m => console.log('  [warn]', m),
};

async function main() {
  const m = new BackupManager({ workspace: '/media/duola/devdata/AI-workspace', logger });
  await m.load();
  const files = m.collectFiles();
  console.log(`待备份文件: ${files.length}个`);
  console.log('前5个:');
  files.slice(0, 5).forEach(f => console.log('  ', f.split('/').slice(-2).join('/')));

  console.log('\n执行备份...');
  const r = await m.sync('test');
  console.log('\n结果:');
  console.log(JSON.stringify(r, null, 2));
}
main().catch(e => { console.error('❌', e.message); process.exit(1); });
