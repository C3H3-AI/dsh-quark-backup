/**
 * backup.js 单元测试 —— 全程 mock，绝不触达真实网盘
 *
 * 通过替换 manager.quark 为桩对象来隔离网盘交互，
 * 从而在不调用 quark-drive.cjs 的前提下验证编排逻辑。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import BackupManager from '../lib/backup.js';

/** 构造一个不落盘的 manager（load 被跳过） */
function makeManager({ config = {}, quark = null } = {}) {
  const m = new BackupManager({ workspace: '/mock/ws', logger: null });
  m.config = {
    enabled: true, intervalHours: 6, folderName: 'DSH-Backup',
    rootFid: null, targets: [], lastSync: null,
    stats: { syncs: 0, failures: 0, lastError: null },
    ...config,
  };
  m.state = { history: [] };
  m.quark = quark;
  // 隔离磁盘写入（不碰真实的 ~/.dsh/quark-backup）
  m.saveConfig = async () => {};
  m.saveState = async () => {};
  return m;
}

describe('isDue 调度判定', () => {
  test('enabled=false 时永不到期', () => {
    const m = makeManager({ config: { enabled: false, lastSync: null } });
    assert.equal(m.isDue(), false);
  });

  test('从未同步过 → 到期', () => {
    assert.equal(makeManager().isDue(), true);
  });

  test('刚同步过 → 未到期', () => {
    const m = makeManager({ config: { lastSync: new Date().toISOString(), intervalHours: 6 } });
    assert.equal(m.isDue(), false);
  });

  test('超过间隔 → 到期', () => {
    const past = new Date(Date.now() - 7 * 3600 * 1000).toISOString();
    const m = makeManager({ config: { lastSync: past, intervalHours: 6 } });
    assert.equal(m.isDue(), true);
  });
});

describe('collectFiles 收集', () => {
  test('跳过 disabled 目标并去重', () => {
    const m = makeManager({
      config: {
        targets: [
          { id: 'a', enabled: true, files: ['/x/1.md', '/x/2.md'] },
          { id: 'b', enabled: false, files: ['/x/3.md'] },
          { id: 'c', enabled: true, files: ['/x/1.md'] }, // 重复
        ],
      },
    });
    assert.deepEqual(m.collectFiles().sort(), ['/x/1.md', '/x/2.md']);
  });

  test('空目标返回空数组', () => {
    assert.deepEqual(makeManager().collectFiles(), []);
  });
});

describe('sync 编排', () => {
  test('无待备份文件时直接失败，不调用网盘', async () => {
    let touched = false;
    const m = makeManager({ quark: { upload: async () => { touched = true; } } });
    const r = await m.sync('manual');
    assert.equal(r.ok, false);
    assert.equal(r.error, '无待备份文件');
    assert.equal(touched, false, '不应调用 quark.upload');
  });

  test('成功上传后更新 lastSync / syncs / history', async () => {
    const m = makeManager({
      config: { targets: [{ id: 'a', enabled: true, files: ['/x/1.md'] }] },
      quark: { rootFid: null, upload: async () => ({ ok: true, uploaded: 3, day: '20250101' }) },
    });
    const r = await m.sync('api');
    assert.equal(r.ok, true);
    assert.equal(r.reason, 'api');
    assert.ok(m.config.lastSync, 'lastSync 应被写入');
    assert.equal(m.config.stats.syncs, 1);
    assert.equal(m.state.history.length, 1);
    assert.equal(m.state.history[0].uploaded, 3);
  });

  test('【秒传回归】quark 返回 ok:true upload:0 仍记为成功', async () => {
    const m = makeManager({
      config: { targets: [{ id: 'a', enabled: true, files: ['/x/1.md'] }], lastSync: null },
      quark: { rootFid: null, upload: async () => ({ ok: true, uploaded: 0, instant: true, day: '20250101' }) },
    });
    const r = await m.sync('scheduled');
    assert.equal(r.ok, true, '秒传(code=0,successCount=0) 不能算失败');
    assert.equal(m.config.stats.syncs, 1);
    assert.equal(m.config.stats.failures, 0);
    assert.equal(m.config.stats.lastError, null);
  });

  test('上传失败累计 failures 并记录 lastError', async () => {
    const m = makeManager({
      config: { targets: [{ id: 'a', enabled: true, files: ['/x/1.md'] }] },
      quark: { rootFid: null, upload: async () => ({ ok: false, error: '上传操作失败, 失败任务数量: 1' }) },
    });
    const r = await m.sync('manual');
    assert.equal(r.ok, false);
    assert.equal(m.config.stats.failures, 1);
    assert.equal(m.config.stats.syncs, 0);
    assert.match(m.config.stats.lastError, /失败任务数量/);
  });

  test('upload 抛异常被捕获，不会向上冒泡（调度器不崩）', async () => {
    const m = makeManager({
      config: { targets: [{ id: 'a', enabled: true, files: ['/x/1.md'] }] },
      quark: { rootFid: null, upload: async () => { throw new Error('识别不了 Agent 环境'); } },
    });
    const r = await m.sync('scheduled');
    assert.equal(r.ok, false);
    assert.match(r.error, /识别不了 Agent 环境/);
    assert.equal(m.config.stats.failures, 1);
  });

  test('新 rootFid 会被回写到 config', async () => {
    const m = makeManager({
      config: { targets: [{ id: 'a', enabled: true, files: ['/x/1.md'] }], rootFid: null },
      quark: { rootFid: 'new_fid', upload: async () => ({ ok: true, uploaded: 1 }) },
    });
    await m.sync('manual');
    assert.equal(m.config.rootFid, 'new_fid');
  });

  test('history 上限 30 条', async () => {
    const m = makeManager({
      config: { targets: [{ id: 'a', enabled: true, files: ['/x/1.md'] }] },
      quark: { rootFid: null, upload: async () => ({ ok: true, uploaded: 1 }) },
    });
    for (let i = 0; i < 35; i++) await m.sync('loop');
    assert.equal(m.state.history.length, 30);
  });
});

describe('status 快照', () => {
  test('字段齐全且 targets 只暴露计数', () => {
    const m = makeManager({
      config: { targets: [{ id: 'a', name: 'A', enabled: true, files: ['/x/1.md', '/x/2.md'] }] },
    });
    const s = m.status();
    assert.equal(s.enabled, true);
    assert.equal(s.interval_hours, 6);
    assert.equal(s.folder, 'DSH-Backup');
    assert.equal(typeof s.due, 'boolean');
    assert.deepEqual(s.targets, [{ id: 'a', name: 'A', enabled: true, files: 2 }]);
    assert.ok(Array.isArray(s.recent));
  });
});
