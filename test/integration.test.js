/**
 * 集成护栏测试
 *
 * 目的：用**真实 CLI 的判定逻辑**验证 env 修复是否有效，
 *      并确保 QuarkDrive 在生产路径上不会漏注入环境变量。
 *
 * 关键：不 spawn 真实进程、不上传任何文件。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import QuarkDrive, { dshEnvDefaults } from '../lib/quark.js';
import { FAKE_NODE, makeDrive, mkdirOk } from './helpers.js';

/**
 * 复刻 quark-drive.cjs 中 detectAgent() 对本环境的判定分支。
 * 源码（压缩后）：
 *   function C_(s){let{env:e}=s;return e.DSH_SESSION_ID!==void 0||e.DSH_HOME!==void 0}
 * 若所有分支都不匹配，CLI 会抛「无法识别当前 Agent 环境，禁止继续使用」。
 */
function cliRecognizesDeepSeek(env) {
  return env.DSH_SESSION_ID !== undefined || env.DSH_HOME !== undefined;
}

describe('集成护栏：环境变量必须被真实 CLI 识别', () => {
  test('空环境(模拟 systemd)经 dshEnvDefaults 后能被 CLI 识别', () => {
    const minimal = {}; // 等价于 env -i
    assert.equal(cliRecognizesDeepSeek(minimal), false, '前提：裸环境确实无法识别');
    const fixed = dshEnvDefaults(minimal);
    assert.equal(cliRecognizesDeepSeek(fixed), true, '注入后必须可识别，否则报 -104');
  });

  test('只有 DSH_HOME 也足够（单变量即可满足判定）', () => {
    assert.equal(cliRecognizesDeepSeek({ DSH_HOME: '/home/x/.dsh' }), true);
  });

  test('只有 DSH_SESSION_ID 也足够', () => {
    assert.equal(cliRecognizesDeepSeek({ DSH_SESSION_ID: '1-abc123' }), true);
  });

  test('仅 DSH_SHELL 不足以被识别（历史误修的回归保护）', () => {
    // DSH_SHELL 从未出现在 quark-drive.cjs 中：只注入它仍会 -104
    assert.equal(cliRecognizesDeepSeek({ DSH_SHELL: '1' }), false,
      'DSH_SHELL 不是 CLI 的判定依据，必须注入 DSH_SESSION_ID 或 DSH_HOME');
  });

  test('实际传给 exec 的 env 一定满足 CLI 判定', async () => {
    const { drive, exec } = await makeDrive(QuarkDrive, { stdoutQueue: [mkdirOk('f')] });
    await drive.ensureRootFolder();
    const passedEnv = exec.calls[0].opts.env;
    assert.equal(cliRecognizesDeepSeek(passedEnv), true,
      '真实调用路径传出的 env 必须包含 DSH_SESSION_ID / DSH_HOME');
  });
});
