/**
 * 测试工具：构建 QuarkDrive 的 mock 依赖
 *
 * 铁律：**绝不调用真实 quark-drive.cjs**。
 * 所有 CLI 交互都由 mockExec 拦截，返回手工构造的 NDJSON。
 */
import path from 'node:path';

/** 一个假的 skill 目录（存在于 mock fs 中） */
export const FAKE_SKILL_DIR = '/mock/.shared-skills/quarkclouddrive';
export const FAKE_CLI = path.join(FAKE_SKILL_DIR, 'scripts', 'quark-drive.cjs');
export const FAKE_NODE = '/mock/node/bin/node';

/**
 * 构造一个 mock fs/promises：
 *   access(p) 对 accessOk 里的路径成功，其余抛 ENOENT
 * @param {string[]} accessOk 存在的路径
 */
export function mockFs(accessOk = []) {
  const set = new Set(accessOk);
  const calls = [];
  return {
    calls,
    async access(p) {
      calls.push(p);
      if (set.has(p)) return;
      const err = new Error(`ENOENT: no such file or directory, access '${p}'`);
      err.code = 'ENOENT';
      throw err;
    },
    async mkdir() {},
    async readFile() { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; },
    async writeFile() {},
    async rename() {},
    async readdir() { return []; },
  };
}

/**
 * 构造一个 mock exec：
 *   - 记录每次 (cmd, args, options)
 *   - 按 queue 依次返回预设 stdout；也可传函数动态决定
 * @param {Array<string|Error|((cmd:string,args:string[],opts:object)=>string)>} queue
 */
export function mockExec(queue = []) {
  const calls = [];
  let i = 0;
  const fn = async (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    const item = typeof queue === 'function' ? queue : queue[Math.min(i, queue.length - 1)];
    i += 1;
    let out;
    if (typeof item === 'function') out = item(cmd, args, opts);
    else out = item;
    if (out instanceof Error) throw out;
    if (out && typeof out === 'object' && 'stdout' in out) return out;
    return { stdout: out ?? '', stderr: '' };
  };
  fn.calls = calls;
  return fn;
}

/** 便捷：构造一个已注入 mock 的 QuarkDrive */
export async function makeDrive(QuarkDrive, {
  stdoutQueue = [],
  accessOk = [FAKE_CLI, FAKE_NODE],
  opts = {},
} = {}) {
  const exec = mockExec(stdoutQueue);
  const fs = mockFs(accessOk);
  const drive = new QuarkDrive({
    skillDir: FAKE_SKILL_DIR,
    exec,
    fs,
    env: {},                 // 关键：最小环境，模拟 systemd / env -i
    cwd: '/mock/workspace',
    nodeCandidates: [FAKE_NODE],
    skillCandidates: [FAKE_SKILL_DIR],
    ...opts,
  });
  return { drive, exec, fs };
}

/** NDJSON 行助手 */
export const line = obj => JSON.stringify(obj) + '\n';

/** 上传成功的 result 行（普通上传） */
export const uploadOk = (extra = {}) => line({
  code: 0, msg: '成功',
  data: {
    fileNames: ['a.md'], fileCount: 1, totalSize: 256,
    fids: ['fid_a'], successCount: 1,
    instantUpload: false, instantUploadCount: 0,
    fullPath: '夸克网盘/DSH-Backup/20250101', ...extra,
  },
  action: 'upload', type: 'result',
});

/** 创建文件夹成功的 result 行 */
export const mkdirOk = (fid, fullPath = '夸克网盘/DSH-Backup') => line({
  code: 0, msg: '成功',
  data: { fid, full_path: fullPath },
  action: 'create-folder', type: 'result',
});
