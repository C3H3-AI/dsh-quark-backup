/**
 * v0.3.0 新功能测试 —— 全程 mock，绝不触达真实网盘
 *
 *   功能1：备份失败重试（指数退避 1s→3s→9s，用 mock 计时器验证，不真 sleep）
 *   功能2：存储用量显示（get-user-info → vipInfo.used / vipInfo.capacity）
 *   功能3：手动恢复（download --fid，覆盖需二次确认）
 *
 * 铁律：所有 CLI 交互由 mockExec 拦截；不产生任何真实上传/下载/删除。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';

import QuarkDrive, { withRetry, backoffDelay } from '../lib/quark.js';
import BackupManager from '../lib/backup.js';
import {
  makeDrive, mockExec, mockFs, mockSleep, line,
  FAKE_CLI, FAKE_NODE, FAKE_SKILL_DIR,
  uploadOk, uploadFail, mkdirOk, browseItem, browseSummary,
  userInfoOk, downloadOk, downloadFail,
} from './helpers.js';

/** 构造一个不落盘的 BackupManager（隔离磁盘写入） */
function makeManager({ config = {}, quark = null, workspace = '/mock/ws' } = {}) {
  const m = new BackupManager({ workspace, logger: null });
  m.config = {
    enabled: true, intervalHours: 6, folderName: 'DSH-Backup',
    rootFid: null, targets: [], lastSync: null,
    stats: { syncs: 0, failures: 0, lastError: null },
    ...config,
  };
  m.state = { history: [] };
  m.quark = quark;
  m.saveConfig = async () => {};
  m.saveState = async () => {};
  return m;
}

// ════════════════════════════════════════════════════════════
// 功能1：指数退避的计算与重试循环
// ════════════════════════════════════════════════════════════
describe('功能1 backoffDelay 退避计算', () => {
  test('默认序列为 1000 / 3000 / 9000 毫秒', () => {
    assert.equal(backoffDelay(1), 1000);
    assert.equal(backoffDelay(2), 3000);
    assert.equal(backoffDelay(3), 9000);
  });

  test('非法 attempt 归一到 1（不产生 NaN）', () => {
    assert.equal(backoffDelay(0), 1000);
    assert.equal(backoffDelay(-5), 1000);
    assert.equal(backoffDelay(NaN), 1000);
    assert.equal(backoffDelay(undefined), 1000);
  });

  test('可自定义基数与因子', () => {
    assert.equal(backoffDelay(2, 100, 2), 200);
    assert.equal(backoffDelay(3, 500, 2), 2000);
  });
});

describe('功能1 withRetry 重试循环', () => {
  test('首次即成功 → 不重试、不 sleep', async () => {
    const sleep = mockSleep();
    let calls = 0;
    const r = await withRetry(async () => { calls++; return { ok: true }; }, { sleep });
    assert.equal(calls, 1);
    assert.equal(r.result.ok, true);
    assert.equal(r.retried, 0);
    assert.deepEqual(sleep.delays, [], '成功时不应有任何退避等待');
  });

  test('失败两次后成功 → 退避间隔恰为 1000 / 3000', async () => {
    const sleep = mockSleep();
    let calls = 0;
    const r = await withRetry(async () => {
      calls++;
      return calls < 3 ? { ok: false, error: '网络抖动' } : { ok: true };
    }, { sleep });

    assert.equal(calls, 3);
    assert.equal(r.result.ok, true);
    assert.equal(r.retried, 2);
    assert.deepEqual(sleep.delays, [1000, 3000], '应严格按 1s → 3s 退避');
  });

  test('全部失败 → 共 3 次尝试，退避 1000/3000（第3次后不再等）', async () => {
    const sleep = mockSleep();
    let calls = 0;
    const r = await withRetry(async () => { calls++; return { ok: false, error: '一直失败' }; }, { sleep });

    assert.equal(calls, 3, '最多尝试 3 次');
    assert.equal(r.result.ok, false);
    assert.equal(r.retried, 2);
    assert.deepEqual(sleep.delays, [1000, 3000]);
  });

  test('失败轨迹记录第几次与失败原因', async () => {
    const sleep = mockSleep();
    let calls = 0;
    const r = await withRetry(async () => {
      calls++;
      return { ok: false, error: `第${calls}次失败` };
    }, { sleep });

    assert.equal(r.attempts.length, 2);
    assert.equal(r.attempts[0].attempt, 1);
    assert.equal(r.attempts[0].next_attempt, 2);
    assert.equal(r.attempts[0].error, '第1次失败');
    assert.equal(r.attempts[1].attempt, 2);
    assert.equal(r.attempts[1].delay_ms, 3000);
    assert.equal(r.attempts[1].error, '第2次失败');
  });

  test('抛异常同样触发重试并记录 message', async () => {
    const sleep = mockSleep();
    let calls = 0;
    const r = await withRetry(async () => {
      calls++;
      if (calls < 2) throw new Error('识别不了 Agent 环境');
      return { ok: true };
    }, { sleep });

    assert.equal(calls, 2);
    assert.equal(r.result.ok, true);
    assert.equal(r.attempts[0].error, '识别不了 Agent 环境');
    assert.deepEqual(sleep.delays, [1000]);
  });

  test('always-throw 时保留最后的 error 对象', async () => {
    const sleep = mockSleep();
    const r = await withRetry(async () => { throw new Error('始终抛错'); }, { sleep });
    assert.ok(r.error instanceof Error);
    assert.equal(r.error.message, '始终抛错');
    assert.equal(r.result, undefined);
  });

  test('attempts=1 时不重试', async () => {
    const sleep = mockSleep();
    let calls = 0;
    const r = await withRetry(async () => { calls++; return { ok: false }; }, { attempts: 1, sleep });
    assert.equal(calls, 1);
    assert.deepEqual(sleep.delays, []);
  });

  test('shouldRetry=false 可阻止对确定性失败的重试', async () => {
    const sleep = mockSleep();
    let calls = 0;
    const r = await withRetry(
      async () => { calls++; return { ok: false, fatal: true }; },
      { sleep, shouldRetry: (res) => !res?.fatal },
    );
    assert.equal(calls, 1, '致命错误不应重试');
    assert.deepEqual(sleep.delays, []);
  });

  test('onRetry 回调收到每次重试的元信息', async () => {
    const sleep = mockSleep();
    const seen = [];
    await withRetry(async () => ({ ok: false, error: 'x' }), {
      sleep, onRetry: (i) => seen.push(i.delay_ms),
    });
    assert.deepEqual(seen, [1000, 3000]);
  });
});

// ════════════════════════════════════════════════════════════
// 功能1：upload / sync 集成重试
// ════════════════════════════════════════════════════════════
describe('功能1 upload 集成重试', () => {
  test('首次失败、第二次成功 → 返回 ok 且 retried=1', async () => {
    const sleep = mockSleep();
    const { drive } = await makeDrive(QuarkDrive, {
      accessOk: [FAKE_CLI, FAKE_NODE, '/x/a.md'],
      opts: { sleep, rootFid: 'root' },
      stdoutQueue: [mkdirOk('d1'), uploadFail('网络抖动'), uploadOk()],
    });
    const r = await drive.upload(['/x/a.md'], { attempts: 3 });
    assert.equal(r.ok, true);
    assert.equal(r.retried, 1);
    assert.equal(r.uploaded, 1);
    assert.deepEqual(sleep.delays, [1000]);
  });

  test('连续失败 3 次 → ok:false 且 attempts 完整记录', async () => {
    const sleep = mockSleep();
    let uploadCalls = 0;
    let firstCall = true;
    const { drive } = await makeDrive(QuarkDrive, {
      accessOk: [FAKE_CLI, FAKE_NODE, '/x/a.md'],
      opts: { sleep, rootFid: 'root' },
      // 函数式队列：第 1 次调用是 create-folder，之后每次上传都失败
      stdoutQueue: () => {
        if (firstCall) { firstCall = false; return mkdirOk('d1'); }
        uploadCalls++;
        return uploadFail(`失败${uploadCalls}`);
      },
    });
    const r = await drive.upload(['/x/a.md'], { attempts: 3 });
    assert.equal(r.ok, false);
    assert.equal(r.retried, 2);
    assert.equal(r.attempts.length, 2);
    assert.equal(uploadCalls, 3, '应实际发起 3 次上传（1 原始 + 2 重试）');
    assert.deepEqual(sleep.delays, [1000, 3000], '退避应为 1s → 3s');
    assert.match(r.error, /失败3/);
  });

  test('重试成功后秒传语义仍然成立（不因重试破坏既有判定）', async () => {
    const sleep = mockSleep();
    const { drive } = await makeDrive(QuarkDrive, {
      accessOk: [FAKE_CLI, FAKE_NODE, '/x/a.md'],
      opts: { sleep, rootFid: 'root' },
      stdoutQueue: [
        mkdirOk('d1'), uploadFail('抖动'),
        // 秒传：code 0 但 successCount 0
        line({ code: 0, msg: '成功', data: { successCount: 0, instantUpload: true, instantUploadCount: 1 }, action: 'upload', type: 'result' }),
      ],
    });
    const r = await drive.upload(['/x/a.md'], { attempts: 3 });
    assert.equal(r.ok, true);
    assert.equal(r.instant, true);
    assert.equal(r.uploaded, 1, '秒传应兜底为文件数');
  });

  test('无可上传文件时不做无谓重试', async () => {
    const sleep = mockSleep();
    const { drive } = await makeDrive(QuarkDrive, {
      accessOk: [FAKE_CLI, FAKE_NODE], // 文件不存在
      opts: { sleep },
    });
    const r = await drive.upload(['/x/missing.md']);
    assert.equal(r.ok, false);
    assert.equal(r.error, '无可上传文件');
    assert.deepEqual(sleep.delays, [], '确定性失败不应重试');
  });

  test('【回归】ENOENT 基础设施错误立即上抛，不重试（既有行为不变）', async () => {
    const sleep = mockSleep();
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: [Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })],
      accessOk: [FAKE_CLI, '/d/a.md'],
      opts: { sleep, rootFid: 'r' },
    });
    drive._daysCache.set('20250101', 'f');
    await assert.rejects(() => drive.upload(['/d/a.md'], { day: '20250101' }), /spawn ENOENT/);
    assert.deepEqual(sleep.delays, [], 'ENOENT 重试无意义，不应产生退避等待');
  });
});

describe('功能1 isFatalError 致命错误判定', () => {
  test('ENOENT / EACCES / EPERM / 超时 / 缺 skill 视为致命', async () => {
    const { isFatalError } = await import('../lib/quark.js');
    assert.equal(isFatalError(Object.assign(new Error('x'), { code: 'ENOENT' })), true);
    assert.equal(isFatalError(Object.assign(new Error('x'), { code: 'EACCES' })), true);
    assert.equal(isFatalError(Object.assign(new Error('x'), { code: 'EPERM' })), true);
    assert.equal(isFatalError(Object.assign(new Error('x'), { code: 'ETIMEDOUT' })), true);
    assert.equal(isFatalError(new Error('未找到 quarkclouddrive skill，请先安装该技能')), true);
  });

  test('普通网络/业务错误不算致命（应重试）', async () => {
    const { isFatalError } = await import('../lib/quark.js');
    assert.equal(isFatalError(new Error('socket hang up')), false);
    assert.equal(isFatalError(null), false);
  });
});

describe('功能1 sync 记录重试状态', () => {
  test('重试后成功：写入 lastAttempts / 计入 retriedSyncs', async () => {
    const sleep = mockSleep();
    const { drive } = await makeDrive(QuarkDrive, {
      accessOk: [FAKE_CLI, FAKE_NODE, '/x/a.md'],
      opts: { sleep, rootFid: 'root' },
      stdoutQueue: [mkdirOk('d1'), uploadFail('抖动'), uploadOk()],
    });
    const m = makeManager({
      config: { targets: [{ id: 'a', enabled: true, files: ['/x/a.md'] }] },
      quark: drive,
    });
    const r = await m.sync('scheduled');
    assert.equal(r.ok, true);
    assert.equal(r.retried, 1);
    assert.equal(m.config.stats.syncs, 1);
    assert.equal(m.config.stats.retriedSyncs, 1);
    assert.equal(m.config.stats.lastAttempts.length, 1);
    assert.match(m.config.stats.lastAttempts[0].error, /抖动/);
    assert.equal(m.state.history[0].retried, 1);
  });

  test('全部失败：failures 计数、history 标记 failed 且带重试轨迹', async () => {
    const sleep = mockSleep();
    const { drive } = await makeDrive(QuarkDrive, {
      accessOk: [FAKE_CLI, FAKE_NODE, '/x/a.md'],
      opts: { sleep, rootFid: 'root' },
      stdoutQueue: [mkdirOk('d1'), uploadFail('网络不可达'), uploadFail('网络不可达'), uploadFail('网络不可达')],
    });
    const m = makeManager({
      config: { targets: [{ id: 'a', enabled: true, files: ['/x/a.md'] }] },
      quark: drive,
    });
    const r = await m.sync('scheduled');
    assert.equal(r.ok, false);
    assert.equal(m.config.stats.failures, 1);
    assert.equal(m.config.stats.syncs, 0);
    assert.equal(m.state.history.length, 1);
    assert.equal(m.state.history[0].failed, true);
    assert.equal(m.state.history[0].retried, 2);
    assert.equal(m.state.history[0].attempts.length, 2);
  });

  test('status() 暴露 last_attempts 与 retried_syncs', () => {
    const m = makeManager({
      config: { stats: { syncs: 3, failures: 1, lastError: 'x', lastAttempts: [{ attempt: 1 }], retriedSyncs: 2 } },
    });
    const s = m.status();
    assert.equal(s.retried_syncs, 2);
    assert.deepEqual(s.last_attempts, [{ attempt: 1 }]);
    assert.equal(s.storage, null, '未查询过用量时应为 null');
  });
});

// ════════════════════════════════════════════════════════════
// 功能2：存储用量
// ════════════════════════════════════════════════════════════
describe('功能2 getStorageUsage 存储用量', () => {
  const GB = 1024 ** 3;

  test('解析 vipInfo.used / capacity 并换算 GB 与百分比', async () => {
    const { drive, exec } = await makeDrive(QuarkDrive, {
      stdoutQueue: [userInfoOk({ used: 2 * GB, capacity: 8 * GB, nickname: '夸父7204' })],
    });
    const r = await drive.getStorageUsage();
    assert.equal(r.ok, true);
    assert.equal(r.used, 2 * GB);
    assert.equal(r.total, 8 * GB);
    assert.equal(r.used_gb, 2);
    assert.equal(r.total_gb, 8);
    assert.equal(r.free_gb, 6);
    assert.equal(r.percent, 25);
    assert.equal(r.nickname, '夸父7204');
    assert.equal(r.text, '已用 2 GB / 共 8 GB');
    // 确认调用的是真实存在的 CLI 命令
    assert.ok(exec.calls[0].args.includes('get-user-info'));
  });

  test('capacity=0（容量未知）不产生除零 / NaN', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: [userInfoOk({ used: 5 * GB, capacity: 0 })],
    });
    const r = await drive.getStorageUsage();
    assert.equal(r.ok, true);
    assert.equal(r.percent, null, '容量未知时百分比应为 null 而非 Infinity');
    assert.equal(r.free, 0);
    assert.match(r.text, /容量未知/);
  });

  test('已用超过容量时 free 不为负', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: [userInfoOk({ used: 10 * GB, capacity: 8 * GB })],
    });
    const r = await drive.getStorageUsage();
    assert.equal(r.free, 0);
    assert.equal(r.percent, 125);
  });

  test('未授权（业务错误码 -902）返回明确失败而非抛异常', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      // CLI 对业务错误返回非零退出码，但 stdout 仍是合法 NDJSON
      stdoutQueue: [line({ code: -902, msg: '获取用户信息失败', action: 'get-user-info', type: 'result' })],
    });
    const r = await drive.getStorageUsage();
    assert.equal(r.ok, false);
    assert.equal(r.code, -902);
    assert.match(r.message, /获取用户信息失败/);
  });

  test('CLI 无输出时返回失败而不是崩溃', async () => {
    const { drive } = await makeDrive(QuarkDrive, { stdoutQueue: [''] });
    const r = await drive.getStorageUsage();
    assert.equal(r.ok, false);
    assert.match(r.message, /无输出/);
  });

  test('vipInfo 缺失时明确报错（不编造容量）', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: [line({ code: 0, msg: '成功', data: { userInfo: { nickname: 'x' } }, action: 'get-user-info', type: 'result' })],
    });
    const r = await drive.getStorageUsage();
    assert.equal(r.ok, false);
    assert.match(r.message, /未返回容量信息/);
  });

  test('BackupManager.storageUsage 缓存并进 status()', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: [userInfoOk({ used: GB, capacity: 4 * GB })],
    });
    const m = makeManager({ quark: drive });
    const r = await m.storageUsage();
    assert.equal(r.ok, true);
    assert.equal(m.status().storage.used_gb, 1);
  });
});

// ════════════════════════════════════════════════════════════
// 功能3：手动恢复
// ════════════════════════════════════════════════════════════
describe('功能3 findFile 名称 → fid 解析', () => {
  test('按名称精确命中文件并返回 fid', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      opts: { rootFid: 'root' },
      // 注意：一次 _cli 调用返回**整个** stdout —— 多行 NDJSON 必须拼成一个字符串
      stdoutQueue: [browseItem('a.md', { fid: 'fid_a' }) + browseItem('b.md', { fid: 'fid_b' }) + browseSummary(2)],
    });
    const r = await drive.findFile('root', 'b.md');
    assert.equal(r.ok, true);
    assert.equal(r.fid, 'fid_b');
  });

  test('一条目一行：多个条目全部收齐（不因只取最后一条而漏找）', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      opts: { rootFid: 'root' },
      // 目标在**第一条**——若实现只取最后一条 list 行就会找不到
      stdoutQueue: [browseItem('target.md', { fid: 'fid_t' }) + browseItem('z.md', { fid: 'fid_z' }) + browseSummary(2)],
    });
    const r = await drive.findFile('root', 'target.md');
    assert.equal(r.ok, true);
    assert.equal(r.fid, 'fid_t');
  });

  test('同名目录不算命中，返回候选列表', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      opts: { rootFid: 'root' },
      stdoutQueue: [
        browseItem('a.md', { fid: 'fid_dir', fileType: '0' })   // 目录，同名
        + browseItem('other.md', { fid: 'fid_o' })
        + browseSummary(2),
      ],
    });
    const r = await drive.findFile('root', 'a.md');
    assert.equal(r.ok, false);
    assert.deepEqual(r.candidates, ['other.md']);
  });

  test('空文件名直接拒绝', async () => {
    const { drive } = await makeDrive(QuarkDrive, { opts: { rootFid: 'root' } });
    const r = await drive.findFile('root', '   ');
    assert.equal(r.ok, false);
    assert.match(r.message, /缺少文件名/);
  });
});

describe('功能3 download 下载', () => {
  test('成功下载返回 fileName / filePath', async () => {
    const { drive, exec } = await makeDrive(QuarkDrive, {
      stdoutQueue: [downloadOk('/mock/out/bak.md', 'bak.md')],
    });
    const r = await drive.download('fid_a', { outputDir: '/mock/out' });
    assert.equal(r.ok, true);
    assert.equal(r.filePath, '/mock/out/bak.md');
    const args = exec.calls[0].args;
    assert.ok(args.includes('download'));
    assert.ok(args.includes('--fid'));
    assert.ok(args.includes('fid_a'));
    assert.ok(!args.includes('--overwrite'), '默认绝不覆盖');
  });

  test('overwrite=true 时才传 --overwrite', async () => {
    const { drive, exec } = await makeDrive(QuarkDrive, {
      stdoutQueue: [downloadOk()],
    });
    await drive.download('fid_a', { outputDir: '/mock/out', overwrite: true });
    assert.ok(exec.calls[0].args.includes('--overwrite'));
  });

  test('缺少 fid 或输出目录时拒绝，不调用 CLI', async () => {
    const { drive, exec } = await makeDrive(QuarkDrive, { stdoutQueue: [downloadOk()] });
    const r1 = await drive.download('', { outputDir: '/mock/out' });
    assert.equal(r1.ok, false);
    assert.match(r1.message, /缺少文件 FID/);
    const r2 = await drive.download('fid_a', {});
    assert.equal(r2.ok, false);
    assert.match(r2.message, /缺少输出目录/);
    assert.equal(exec.calls.length, 0, '参数不全时不应发起 CLI 调用');
  });

  test('CLI 返回业务错误码 → ok:false 并带消息', async () => {
    const { drive } = await makeDrive(QuarkDrive, { stdoutQueue: [downloadFail('获取下载链接失败')] });
    const r = await drive.download('fid_a', { outputDir: '/mock/out' });
    assert.equal(r.ok, false);
    assert.equal(r.code, -305);
    assert.match(r.message, /获取下载链接失败/);
  });
});

describe('功能3 restore 覆盖保护', () => {
  // 用真实可写临时目录（restore 内部用真实 fs），测试后清理
  const TMP_DIR = path.join(os.tmpdir(), `qb-restore-test-${process.pid}`);
  const TARGET = path.join(TMP_DIR, 'a.md');

  function stubQuark() {
    const dl = [];
    return {
      dl,
      quark: {
        rootFid: 'root',
        findFile: async () => ({ ok: true, fid: 'fid_a', item: { name: 'a.md', fid: 'fid_a', isDir: false } }),
        download: async (fid, o) => { dl.push({ fid, ...o }); return { ok: true, fileName: 'a.md', filePath: TARGET }; },
      },
    };
  }

  test('云端找不到文件 → 失败并返回候选', async () => {
    const m = makeManager({
      quark: { findFile: async () => ({ ok: false, message: '云端未找到文件：x.md', candidates: ['a.md'] }) },
    });
    const r = await m.restore({ fileName: 'x.md' });
    assert.equal(r.ok, false);
    assert.deepEqual(r.candidates, ['a.md']);
  });

  test('未确认覆盖时不传 --overwrite（安全默认行为）', async () => {
    const { dl, quark } = stubQuark();
    const m = makeManager({ quark });
    const r = await m.restore({ fileName: 'a.md', outputDir: TMP_DIR });
    assert.equal(r.ok, true);
    assert.equal(dl[0].overwrite, false, '未确认时绝不能覆盖');
    assert.equal(r.overwritten, false);
  });

  test('目标已存在 + overwrite 但未 confirmed → needs_confirm 且不调用 download', async () => {
    const { dl, quark } = stubQuark();
    const m = makeManager({ quark });
    const fsp = await import('node:fs/promises');
    await fsp.mkdir(TMP_DIR, { recursive: true });
    await fsp.writeFile(TARGET, 'existing');
    try {
      const r = await m.restore({ fileName: 'a.md', outputDir: TMP_DIR, overwrite: true, confirmed: false });
      assert.equal(r.ok, false);
      assert.equal(r.needs_confirm, true);
      assert.equal(r.target, TARGET);
      assert.match(r.error, /覆盖会丢失现有内容/);
      assert.equal(dl.length, 0, '未确认时绝不能调用 CLI 下载');
      // 现有文件内容必须原封不动
      assert.equal(await fsp.readFile(TARGET, 'utf8'), 'existing');
    } finally {
      await fsp.rm(TMP_DIR, { recursive: true, force: true });
    }
  });

  test('confirmed=true 时才真正以 overwrite 下载', async () => {
    const { dl, quark } = stubQuark();
    const m = makeManager({ quark });
    const fsp = await import('node:fs/promises');
    await fsp.mkdir(TMP_DIR, { recursive: true });
    await fsp.writeFile(TARGET, 'existing');
    try {
      const r = await m.restore({ fileName: 'a.md', outputDir: TMP_DIR, overwrite: true, confirmed: true });
      assert.equal(r.ok, true);
      assert.equal(dl[0].overwrite, true);
      assert.equal(r.overwritten, true);
    } finally {
      await fsp.rm(TMP_DIR, { recursive: true, force: true });
    }
  });

  test('download 失败时 restore 返回错误', async () => {
    const m = makeManager({
      quark: {
        rootFid: 'root',
        findFile: async () => ({ ok: true, fid: 'fid_a', item: { name: 'a.md', isDir: false } }),
        download: async () => ({ ok: false, message: '下载操作失败' }),
      },
    });
    const r = await m.restore({ fileName: 'a.md', outputDir: TMP_DIR });
    assert.equal(r.ok, false);
    assert.match(r.error, /下载操作失败/);
  });

  test('restore 成功会写入 state.restores 历史', async () => {
    const { quark } = stubQuark();
    const m = makeManager({ quark });
    const r = await m.restore({ fileName: 'a.md', outputDir: TMP_DIR });
    assert.equal(r.ok, true);
    assert.equal(m.state.restores.length, 1);
    assert.equal(m.state.restores[0].fileName, 'a.md');
  });
});
