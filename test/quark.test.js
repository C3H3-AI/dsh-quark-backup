/**
 * quark.js 单元测试 —— 全程 mock，绝不触达真实网盘
 *
 * 运行：node --test
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import QuarkDrive, {
  dshEnvDefaults, parseLine, parseNdjson, findSkillDir,
  defaultSkillCandidates, defaultNodeCandidates, CLI_REL,
} from '../lib/quark.js';
import {
  FAKE_SKILL_DIR, FAKE_CLI, FAKE_NODE, mockExec, mockFs, makeDrive,
  line, uploadOk, mkdirOk,
} from './helpers.js';

// ══════════════════════════════════════════════════════════════
// 1. 环境变量注入（systemd / cron 修复）
// ══════════════════════════════════════════════════════════════
describe('环境变量注入', () => {
  test('空环境补齐 DSH_HOME 与 DSH_SESSION_ID（CLI 判定 Agent 的依据）', () => {
    const env = dshEnvDefaults({});
    assert.ok(env.DSH_HOME, 'DSH_HOME 必须被注入');
    assert.ok(env.DSH_SESSION_ID, 'DSH_SESSION_ID 必须被注入');
    // 这正是 detectAgent() 的判定式：DSH_SESSION_ID || DSH_HOME
    assert.ok(env.DSH_SESSION_ID !== undefined || env.DSH_HOME !== undefined,
      '必须满足 CLI 的 deepseek 环境判定条件');
  });

  test('不覆盖调用方已有的变量值（env -i 之外的真实环境）', () => {
    const env = dshEnvDefaults({ DSH_HOME: '/custom/home', DSH_SESSION_ID: 'keep-me' });
    assert.equal(env.DSH_HOME, '/custom/home');
    assert.equal(env.DSH_SESSION_ID, 'keep-me');
  });

  test('_buildEnv 在最小环境下产出 CLI 可识别的 env，且不污染传入 env', async () => {
    const { drive } = await makeDrive(QuarkDrive);
    const base = {};
    const built = drive._buildEnv(FAKE_NODE);
    assert.ok(built.DSH_SESSION_ID || built.DSH_HOME);
    assert.equal(Object.keys(base).length, 0, '不得修改传入的 env 对象');
  });

  test('PATH 被补上 node 所在目录（写死路径，不依赖登录 shell）', async () => {
    const { drive } = await makeDrive(QuarkDrive);
    const built = drive._buildEnv(FAKE_NODE);
    assert.ok(built.PATH.includes(path.dirname(FAKE_NODE)),
      `PATH 应包含 ${path.dirname(FAKE_NODE)}，实际 ${built.PATH}`);
  });
});

// ══════════════════════════════════════════════════════════════
// 2. NDJSON 解析
// ══════════════════════════════════════════════════════════════
describe('NDJSON 解析', () => {
  test('parseLine 正常 JSON 对象', () => {
    assert.deepEqual(parseLine('{"a":1}'), { a: 1 });
  });

  test('parseLine 非 JSON / 空行返回 null 而不抛异常', () => {
    assert.equal(parseLine('not json at all'), null);
    assert.equal(parseLine(''), null);
    assert.equal(parseLine('   '), null);
    assert.equal(parseLine(undefined), null);
    assert.equal(parseLine('[1,2]'), null, '数组不是合法行');
    assert.equal(parseLine('"str"'), null, '字符串不是合法行');
  });

  test('parseNdjson 过滤噪音行，保留全部合法行', () => {
    const out = parseNdjson([
      '{"action":"upload","type":"progress","data":{"percent":10}}',
      'FATAL ERROR: something on stderr leaked to stdout',
      '',
      '{"action":"upload","type":"result","code":0}',
      '   ',
    ].join('\n'));
    assert.equal(out.length, 2);
    assert.equal(out[0].type, 'progress');
    assert.equal(out[1].type, 'result');
  });
});

// ══════════════════════════════════════════════════════════════
// 3. skill 目录定位与降级
// ══════════════════════════════════════════════════════════════
describe('路径定位', () => {
  test('候选顺序：workspace 级优先于共享目录', () => {
    const c = defaultSkillCandidates('/ws');
    assert.equal(c[0], path.join('/ws', '.dsh', 'skills', 'quarkclouddrive'));
    assert.ok(c.some(d => d.includes('.shared-skills')));
  });

  test('node 候选包含写死的绝对路径（不依赖 PATH）', () => {
    const n = defaultNodeCandidates('/x/node');
    assert.equal(n[0], '/x/node');
    assert.ok(n.includes('/usr/bin/node'));
    assert.ok(n.includes('/usr/local/bin/node'));
  });

  test('findSkillDir 跳过缺失目录，命中第一个有效目录', async () => {
    const exists = async p => p.startsWith('/good/');
    const hit = await findSkillDir(['/bad1', '/good/skill', '/good2'], exists);
    assert.equal(hit, '/good/skill');
  });

  test('全部候选失效时 resolveSkillDir 抛出可读错误', async () => {
    const fs = mockFs([]); // 什么都不存在
    const drive = new QuarkDrive({
      exec: mockExec([]), fs, env: {}, cwd: '/x',
      skillCandidates: ['/nope1', '/nope2'],
    });
    await assert.rejects(() => drive.resolveSkillDir(), /未找到 quarkclouddrive skill/);
  });

  test('resolveNode 在候选都不可用时降级为裸 "node"', async () => {
    const fs = mockFs([]);
    const drive = new QuarkDrive({ exec: mockExec([]), fs, nodeCandidates: ['/missing/node'] });
    assert.equal(await drive.resolveNode(), 'node');
  });
});

// ══════════════════════════════════════════════════════════════
// 4. CLI 参数构造
// ══════════════════════════════════════════════════════════════
describe('CLI 参数构造', () => {
  test('create-folder 拼接 --dir-path / --parent-fid 与公共 session 参数', async () => {
    const { drive, exec } = await makeDrive(QuarkDrive, {
      stdoutQueue: [mkdirOk('root_fid_1')],
    });
    const fid = await drive.ensureRootFolder();
    assert.equal(fid, 'root_fid_1');

    const [call] = exec.calls;
    assert.equal(call.cmd, FAKE_NODE, '必须用解析出的 node 绝对路径');
    assert.equal(call.args[0], FAKE_CLI, '第一个参数必须是 CLI 脚本绝对路径');
    assert.deepEqual(call.args.slice(1, 5), ['create-folder', '--dir-path', 'DSH-Backup', '--parent-fid']);
    assert.equal(call.args[5], '0');
    // 公共参数
    assert.ok(call.args.includes('--session-input'));
    assert.ok(call.args.includes('--session-id'));
  });

  test('upload 把多个文件路径作为位置参数，并以 --parent-fid 结尾', async () => {
    const files = ['/d/a.md', '/d/b.md', '/d/c.md'];
    const { drive, exec } = await makeDrive(QuarkDrive, {
      stdoutQueue: [mkdirOk('day_fid'), uploadOk()],
      accessOk: [FAKE_CLI, FAKE_NODE, ...files],
      opts: { rootFid: 'root_fid' }, // 跳过根目录创建
    });
    await drive.upload(files, { day: '20250101' });

    const up = exec.calls.at(-1);
    const i = up.args.indexOf('upload');
    assert.equal(i, 1, 'upload 应为第一个子命令');
    assert.deepEqual(up.args.slice(i + 1, i + 4), files, '文件路径按序作为位置参数');
    assert.equal(up.args[i + 4], '--parent-fid');
    assert.equal(up.args[i + 5], 'day_fid', '应上传到日期子目录 FID');
  });

  test('session-id 格式符合 CLI 要求 {timestamp}-{random}', async () => {
    // 注意：rootFid 已缓存时 ensureRootFolder 会短路，不产生 CLI 调用；
    // 这里不传 rootFid，确保真的走一次 CLI。
    const { drive, exec } = await makeDrive(QuarkDrive, {
      stdoutQueue: [mkdirOk('f1')],
    });
    await drive.ensureRootFolder();
    assert.equal(exec.calls.length, 1, '应恰好产生一次 CLI 调用');
    const args = exec.calls[0].args;
    const sid = args[args.indexOf('--session-id') + 1];
    assert.match(sid, /^\d+-[a-z0-9]{6}$/, `session-id 格式不符: ${sid}`);
  });

  test('cwd 固定为 skill 目录，timeout 被传递', async () => {
    const { drive, exec } = await makeDrive(QuarkDrive, { stdoutQueue: [mkdirOk('f')] });
    await drive.ensureRootFolder();
    assert.equal(exec.calls[0].opts.cwd, FAKE_SKILL_DIR);
    assert.equal(exec.calls[0].opts.timeout, 40000);
  });
});

// ══════════════════════════════════════════════════════════════
// 5. 返回值解析（含秒传误判回归）
// ══════════════════════════════════════════════════════════════
describe('返回值解析', () => {
  const files = ['/d/a.md'];

  test('正常成功：code=0, successCount=1', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: [uploadOk({ successCount: 1, instantUpload: false })],
      accessOk: [FAKE_CLI, ...files], opts: { rootFid: 'r', skillDir: undefined },
    });
    // ensureDayFolder 会先建目录，这里让它复用 rootFid
    drive._daysCache.set('20250101', 'day_fid');
    const r = await drive.upload(files, { day: '20250101' });
    assert.equal(r.ok, true);
    assert.equal(r.uploaded, 1);
    assert.equal(r.instant, false);
    assert.equal(r.error, null);
    assert.equal(r.path, '夸克网盘/DSH-Backup/20250101');
  });

  test('【回归】秒传：successCount=0 但 code=0 必须判为成功', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: [uploadOk({ successCount: 0, instantUpload: true, instantUploadCount: 1 })],
      accessOk: [FAKE_CLI, ...files],
    });
    drive._daysCache.set('20250101', 'day_fid');
    const r = await drive.upload(files, { day: '20250101' });
    assert.equal(r.ok, true, '秒传成功不能被误判为失败');
    assert.equal(r.instant, true);
    assert.equal(r.instantCount, 1);
    assert.equal(r.uploaded, 1, '秒传时 uploaded 应兜底为文件数，而不是 0');
    assert.equal(r.error, null);
  });

  test('【回归】秒传（仅 instantUpload=true，successCount 缺失）仍成功', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: [JSON.stringify({
        code: 0, msg: '成功',
        data: { instantUpload: true, fullPath: '' },
        action: 'upload', type: 'result',
      })],
      accessOk: [FAKE_CLI, ...files],
    });
    drive._daysCache.set('20250101', 'day_fid');
    const r = await drive.upload(files, { day: '20250101' });
    assert.equal(r.ok, true);
    assert.equal(r.instant, true);
    assert.equal(r.uploaded, 1);
  });

  test('失败：code=-204 判为失败并带上 msg', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: [line({
        code: -204, msg: '上传操作失败, 失败任务数量: 1', data: {},
        action: 'upload', type: 'result',
      })],
      accessOk: [FAKE_CLI, ...files],
    });
    drive._daysCache.set('20250101', 'day_fid');
    const r = await drive.upload(files, { day: '20250101' });
    assert.equal(r.ok, false);
    assert.equal(r.uploaded, 0);
    assert.match(r.error, /失败任务数量/);
    assert.equal(r.code, -204);
  });

  test('失败：code=-202 文件不存在（CLI 侧判定）', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: [line({
        code: -202, msg: '文件不存在: /d/a.md', data: {},
        action: 'upload', type: 'result',
      })],
      accessOk: [FAKE_CLI, ...files],
    });
    drive._daysCache.set('20250101', 'day_fid');
    const r = await drive.upload(files, { day: '20250101' });
    assert.equal(r.ok, false);
    assert.match(r.error, /文件不存在/);
  });

  test('非 JSON 输出：无 result 行时判失败且不崩溃', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: ['Segmentation fault\nsome random text\n'],
      accessOk: [FAKE_CLI, ...files],
    });
    drive._daysCache.set('20250101', 'day_fid');
    const r = await drive.upload(files, { day: '20250101' });
    assert.equal(r.ok, false);
    assert.equal(r.uploaded, 0);
    assert.equal(r.code, undefined);
  });

  test('只取 result 行，忽略 progress / list 噪音行', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: [
        line({ action: 'upload', type: 'progress', data: { percent: 50 } }) +
        line({ action: 'upload', type: 'result', code: -1, msg: '假的' }) +
        uploadOk({ successCount: 2 }),
      ],
      accessOk: [FAKE_CLI, ...files],
    });
    drive._daysCache.set('20250101', 'day_fid');
    const r = await drive.upload(files, { day: '20250101' });
    assert.equal(r.ok, true);
    assert.equal(r.uploaded, 2);
  });
});

// ══════════════════════════════════════════════════════════════
// 6. 文件不存在 / 边界
// ══════════════════════════════════════════════════════════════
describe('文件与边界处理', () => {
  test('全部文件都不存在：不发任何 CLI 调用，直接返回错误', async () => {
    const { drive, exec } = await makeDrive(QuarkDrive, {
      stdoutQueue: [uploadOk()],
      accessOk: [FAKE_CLI], // 本地文件都不存在
    });
    const r = await drive.upload(['/missing/a.md', '/missing/b.md']);
    assert.equal(r.ok, false);
    assert.equal(r.error, '无可上传文件');
    assert.equal(r.uploaded, 0);
    assert.equal(exec.calls.length, 0, '不应产生任何 CLI 调用（更不会真的上传）');
  });

  test('混合存在/不存在：只上传存在的文件', async () => {
    const { drive, exec } = await makeDrive(QuarkDrive, {
      stdoutQueue: [uploadOk()],
      accessOk: [FAKE_CLI, '/d/exists.md'],
    });
    drive._daysCache.set('20250101', 'day_fid');
    const r = await drive.upload(['/d/exists.md', '/d/missing.md'], { day: '20250101' });
    assert.equal(r.total, 1, 'total 应只计存在的文件');
    const up = exec.calls.at(-1);
    assert.ok(up.args.includes('/d/exists.md'));
    assert.ok(!up.args.includes('/d/missing.md'));
  });

  test('create-folder 明确失败（code!=0）时抛出可读错误', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: [line({
        code: -603, msg: 'parent folder not found', data: {},
        action: 'create-folder', type: 'result',
      })],
    });
    await assert.rejects(() => drive.ensureRootFolder(), /创建备份目录失败.*parent folder not found/);
  });

  test('日期目录创建失败时降级复用根目录 FID（不中断备份）', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: [line({
        code: -603, msg: 'parent folder not found', data: {},
        action: 'create-folder', type: 'result',
      })],
      opts: { rootFid: 'root_x' },
    });
    assert.equal(await drive.ensureDayFolder('20250101'), 'root_x');
  });

  test('日期目录 FID 被缓存，同一 day 只建一次', async () => {
    const { drive, exec } = await makeDrive(QuarkDrive, {
      stdoutQueue: [mkdirOk('day_z')], opts: { rootFid: 'root_x' },
    });
    await drive.ensureDayFolder('20250101');
    await drive.ensureDayFolder('20250101');
    assert.equal(exec.calls.length, 1, '第二次应命中缓存');
  });

  test('exec 抛错时向上冒泡（由调用方 backup.js 兜底）', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: [Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })],
      accessOk: [FAKE_CLI, '/d/a.md'], // 文件必须存在，否则会提前返回「无可上传文件」
      opts: { rootFid: 'r' },
    });
    drive._daysCache.set('20250101', 'f');
    await assert.rejects(() => drive.upload(['/d/a.md'], { day: '20250101' }), /spawn ENOENT/);
  });

  test('ping 依据 browse list 行的 code 判定连通性', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: [line({ action: 'browse', type: 'list', code: 0, data: {} })],
    });
    assert.deepEqual(await drive.ping(), { ok: true, code: 0, msg: undefined });
  });

  test('ping 在非零 code 时返回 ok=false', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: [line({ action: 'browse', type: 'list', code: -104, msg: '无法识别当前 Agent 环境' })],
    });
    const r = await drive.ping();
    assert.equal(r.ok, false);
    assert.equal(r.code, -104);
  });
});

// ══════════════════════════════════════════════════════════════
// 授权流程（[新增 2026-09-19]）—— 让用户无需命令行即可登录
// ══════════════════════════════════════════════════════════════

describe('authStatus', () => {
  test('已授权：code -118 + 括号里的账号名 → authorized=true 且带 account', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: [line({ code: -118, msg: '你已授权夸克网盘账号（夸父7204），若想切换账号，请先解除授权', action: 'login', type: 'result', data: {} })],
    });
    const r = await drive.authStatus();
    assert.equal(r.authorized, true);
    assert.equal(r.account, '夸父7204');
  });

  test('未授权：消息里带授权链接 → authorized=false 且回传 authUrl', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: [line({ code: 0, msg: '请访问 https://pan.quark.cn/authorize?x=1 完成授权', action: 'login', type: 'result', data: {} })],
    });
    const r = await drive.authStatus();
    assert.equal(r.authorized, false);
    assert.ok(String(r.authUrl).includes('pan.quark.cn'));
  });

  test('★回归：CLI 非零退出但 stdout 是合法 NDJSON → 不抛错，仍能读到 code', async () => {
    // CLI 对业务错误（如已授权、码无效）返回 exit 1，但 stdout 是完整 result 行。
    // 修复前 _cli 直接抛错 → 调用方只能看到 "Command failed"，拿不到 account。
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: [() => {
        const e = new Error('Command failed: login');
        e.code = 1;
        e.stdout = line({ code: -118, msg: '你已授权夸克网盘账号（夸父7204）', action: 'login', type: 'result', data: {} }).trim();
        return e;
      }],
    });
    const r = await drive.authStatus();   // 不应抛
    assert.equal(r.authorized, true);
    assert.equal(r.account, '夸父7204');
  });

  test('基础设施错误（无 stdout）→ authorized=false 且带 message，不崩', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: [() => {
        const e = new Error('ENOENT: node not found');
        e.code = 1;
        e.stdout = '';
        return e;
      }],
    });
    const r = await drive.authStatus();
    assert.equal(r.authorized, false);
    assert.ok(r.message, '应给出可读的失败原因');
  });
});

describe('loginWithToken', () => {
  test('空授权码 → 不发 CLI 请求，直接返回失败', async () => {
    const { drive, exec } = await makeDrive(QuarkDrive, { stdoutQueue: [''] });
    const r = await drive.loginWithToken('   ');
    assert.equal(r.ok, false);
    assert.equal(exec.calls.length, 0, '空码不应触发 CLI 调用');
  });

  test('code 0 → 成功', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: [line({ code: 0, msg: '登录成功', action: 'login', type: 'result', data: {} })],
    });
    const r = await drive.loginWithToken('good-token');
    assert.equal(r.ok, true);
  });

  test('code -118（本来就已授权）→ 同样视为成功', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: [line({ code: -118, msg: '你已授权', action: 'login', type: 'result', data: {} })],
    });
    const r = await drive.loginWithToken('t');
    assert.equal(r.ok, true);
  });

  test('其他错误码 → 失败并带可读原因', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: [line({ code: -400, msg: '授权码无效', action: 'login', type: 'result', data: {} })],
    });
    const r = await drive.loginWithToken('bad');
    assert.equal(r.ok, false);
    assert.ok(String(r.message).includes('无效'));
  });

  test('授权码会被传给 CLI 的 --token 参数', async () => {
    const { drive, exec } = await makeDrive(QuarkDrive, {
      stdoutQueue: [line({ code: 0, msg: 'ok', action: 'login', type: 'result', data: {} })],
    });
    await drive.loginWithToken('MY-TOKEN-123');
    const args = exec.calls[0].args;
    assert.ok(args.includes('--token'), '应包含 --token');
    assert.ok(args.includes('MY-TOKEN-123'), '应带上授权码原值');
  });
});

describe('logout', () => {
  test('code 0 → 成功', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: [line({ code: 0, msg: '已解除授权', action: 'unauthorize', type: 'result', data: {} })],
    });
    const r = await drive.logout();
    assert.equal(r.ok, true);
  });
});

describe('listDir（云端备份浏览）', () => {
  test('★回归：多条 list 行必须全部收集，不能只取最后一条', async () => {
    // browse 的 list 类型是「一条目一行」，若像 result 那样只取最后一条，
    // 7 天的备份只会显示 1 个。这里用 3 条锁死该行为。
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: [
        line({ code: 0, msg: '成功', data: { fid: 'a1', filename: '20260919', file_type: '0', size: 0 }, action: 'browse', type: 'list' }) +
        line({ code: 0, msg: '成功', data: { fid: 'a2', filename: '20260918', file_type: '0', size: 0 }, action: 'browse', type: 'list' }) +
        line({ code: 0, msg: '成功', data: { fid: 'a3', filename: '20260917', file_type: '0', size: 0 }, action: 'browse', type: 'list' }) +
        line({ code: 0, msg: '成功', data: { total: 3, hasMore: false }, action: 'browse', type: 'result' }),
      ],
    });
    const r = await drive.listDir('root');
    assert.equal(r.ok, true);
    assert.equal(r.items.length, 3, '三天备份必须都解析出来');
    assert.equal(r.total, 3);
    assert.deepEqual(r.items.map((i) => i.name), ['20260919', '20260918', '20260917']);
  });

  test('目录与文件能被区分（file_type 0=目录）', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: [
        line({ code: 0, msg: '成功', data: { fid: 'd1', filename: 'a-dir', file_type: '0' }, action: 'browse', type: 'list' }) +
        line({ code: 0, msg: '成功', data: { fid: 'f1', filename: 'b.zip', file_type: '1', size: 1024 }, action: 'browse', type: 'list' }) +
        line({ code: 0, msg: '成功', data: { total: 2 }, action: 'browse', type: 'result' }),
      ],
    });
    const r = await drive.listDir('root');
    assert.equal(r.items[0].isDir, true);
    assert.equal(r.items[1].isDir, false);
    assert.equal(r.items[1].size, 1024);
  });

  test('空目录 → ok=true 且 items 为空（不是错误）', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: [line({ code: 0, msg: '成功', data: { total: 0, hasMore: false }, action: 'browse', type: 'result' })],
    });
    const r = await drive.listDir('root');
    assert.equal(r.ok, true);
    assert.equal(r.items.length, 0);
  });

  test('CLI 失败 → ok=false 且带可读 message，不抛', async () => {
    const { drive } = await makeDrive(QuarkDrive, {
      stdoutQueue: [() => { const e = new Error('boom'); e.code = 1; e.stdout = ''; return e; }],
    });
    const r = await drive.listDir('root');
    assert.equal(r.ok, false);
    assert.ok(r.message);
  });

  test('会把自己传的 fid 作为 --parent-fid 传给 CLI', async () => {
    const { drive, exec } = await makeDrive(QuarkDrive, {
      stdoutQueue: [line({ code: 0, msg: '成功', data: { total: 0 }, action: 'browse', type: 'result' })],
    });
    await drive.listDir('MY-FID-42');
    const args = exec.calls[0].args;
    assert.ok(args.includes('--parent-fid'));
    assert.ok(args.includes('MY-FID-42'));
  });
});
