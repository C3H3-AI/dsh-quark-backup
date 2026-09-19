/**
 * quark.js — 夸克网盘 CLI 封装（通用版）
 *
 * 设计要点（与项目无关）：
 *   1. 自动定位 skill 目录（多路径探测，兼容不同安装位置）
 *   2. 自动处理 systemd 环境差异（DSH 环境变量 + node 路径）
 *   3. 纯函数式，无全局状态，可被任意项目复用
 *   4. 依赖注入（exec / fs / env / cwd），便于单元测试 mock，不触碰真实网盘
 *
 * ── 关于环境变量（重要，勿删）───────────────────────────────
 * quark-drive.cjs 用 detectAgent() 读 **process.env** 判断 Agent 环境：
 *     env.DSH_SESSION_ID !== undefined || env.DSH_HOME !== undefined
 * 两者都没有时抛「无法识别当前 Agent 环境」。注意它**不读 DSH_SHELL**
 * （历史版本里注入 DSH_SHELL 是无效的），所以必须注入 DSH_SESSION_ID。
 */
import { execFile as nodeExecFile } from 'node:child_process';
import { promisify } from 'node:util';
import nodeFs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const execFileAsync = promisify(nodeExecFile);

/** CLI 入口相对路径 */
const CLI_REL = ['scripts', 'quark-drive.cjs'];

/** skill 目录名 */
const SKILL_DIRNAME = 'quarkclouddrive';

/**
 * 生成 CLI 需要的 DSH 环境变量。
 *
 * 这是 systemd / cron 下报 {"code":-104,"msg":"无法识别当前 Agent 环境"}
 * 的根因修复：判定条件是 DSH_SESSION_ID || DSH_HOME，缺失即注入。
 *
 * @param {Record<string,string|undefined>} baseEnv 基础环境（默认 process.env）
 * @returns {Record<string,string|undefined>} 补齐后的环境副本
 */
export function dshEnvDefaults(baseEnv = process.env) {
  const env = { ...baseEnv };
  env.DSH_HOME ??= path.join(os.homedir(), '.dsh');
  // 关键：detectAgent() 认这个变量，DSH_SHELL 不被读取
  env.DSH_SESSION_ID ??= `quark-backup-${process.pid}-${Date.now().toString(36)}`;
  env.DSH_WEB_URL ??= 'http://127.0.0.1:3080';
  env.DSH_SHELL ??= '1'; // 保留：对未来的 CLI 版本无害，且不改变既有行为
  return env;
}

/**
 * 解析一行 NDJSON，非法/非对象返回 null（不抛异常）
 * 只接受「普通对象」——数组、字符串、数字、null 都不是合法的 CLI 行。
 * @param {string} line
 * @returns {object|null}
 */
export function parseLine(line) {
  const t = String(line ?? '').trim();
  if (!t) return null;
  try {
    const v = JSON.parse(t);
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return null;
    return v;
  } catch {
    return null;
  }
}

/**
 * 把 CLI stdout 解析成结构化行数组（过滤空行与非 JSON 噪音）
 * @param {string} stdout
 * @returns {object[]}
 */
export function parseNdjson(stdout) {
  return String(stdout ?? '')
    .split('\n')
    .map(parseLine)
    .filter(Boolean);
}

/**
 * 在若干候选目录里找到含 scripts/quark-drive.cjs 的那个
 * @param {string[]} candidates
 * @param {(p:string)=>Promise<boolean>} exists
 * @returns {Promise<string|null>}
 */
export async function findSkillDir(candidates, exists) {
  for (const dir of candidates) {
    if (!dir) continue;
    if (await exists(path.join(dir, ...CLI_REL))) return dir;
  }
  return null;
}

/** 候选 skill 目录（按优先级） */
export function defaultSkillCandidates(cwd = process.cwd()) {
  const home = os.homedir();
  return [
    // workspace 级（最高优先级）
    path.join(cwd, '.dsh', 'skills', SKILL_DIRNAME),
    // 共享技能目录（推荐）
    path.join(home, '.shared-skills', SKILL_DIRNAME),
    // DSH 全局
    path.join(home, '.dsh', 'skills', SKILL_DIRNAME),
    // 常见 workspace 位置
    path.join(home, '.config', 'skills', SKILL_DIRNAME),
  ];
}

/** 候选 node 路径（写死绝对路径，避免 systemd 下 PATH 为空） */
export function defaultNodeCandidates(execPath = process.execPath) {
  const home = os.homedir();
  return [
    execPath,
    path.join(home, '.config', 'nvm', 'versions', 'node', process.version, 'bin', 'node'),
    '/usr/local/bin/node',
    '/usr/bin/node',
  ].filter(Boolean);
}

export class QuarkDrive {
  /**
   * @param {object} [opts]
   * @param {string|null} [opts.skillDir] 指定 skill 目录
   * @param {string|null} [opts.rootFid] 备份根目录 FID
   * @param {string} [opts.folderName] 备份根目录名
   * @param {object|null} [opts.logger] 日志器
   * @param {Function} [opts.exec] 注入的执行函数 (cmd, args, opts) => {stdout}
   * @param {object} [opts.fs] 注入的 fs/promises
   * @param {object} [opts.env] 注入的基础环境变量
   * @param {string} [opts.cwd] 注入的 cwd
   */
  constructor(opts = {}) {
    this.skillDir = opts.skillDir || null;
    this.rootFid = opts.rootFid || null;
    this.folderName = opts.folderName || 'DSH-Backup';
    this.logger = opts.logger || null;
    this._daysCache = new Map(); // 日期目录FID缓存

    // ── 依赖注入点（测试用；生产走真实实现）──
    this._exec = opts.exec || ((cmd, args, o) => execFileAsync(cmd, args, o));
    this._fs = opts.fs || nodeFs;
    this._env = opts.env || process.env;
    this._cwd = opts.cwd || process.cwd();
    this._nodeCandidates = opts.nodeCandidates || defaultNodeCandidates();
    this._skillCandidates = opts.skillCandidates || defaultSkillCandidates(this._cwd);
  }

  log(level, msg) {
    this.logger?.[level]?.(`[quark-backup] ${msg}`);
  }

  /** 定位 skill 目录 */
  async resolveSkillDir() {
    if (this.skillDir && await this._exists(path.join(this.skillDir, ...CLI_REL))) {
      return this.skillDir;
    }
    const dir = await findSkillDir(this._skillCandidates, p => this._exists(p));
    if (!dir) throw new Error('未找到 quarkclouddrive skill，请先安装该技能');
    this.skillDir = dir;
    return dir;
  }

  /** 找可用的 node（写死绝对路径，不依赖 PATH） */
  async resolveNode() {
    for (const p of this._nodeCandidates) {
      try { await this._fs.access(p); return p; } catch {}
    }
    return 'node';
  }

  async _exists(p) {
    try { await this._fs.access(p); return true; } catch { return false; }
  }

  /** 构造执行环境（关键：补齐 systemd 缺失的 DSH 变量） */
  _buildEnv(nodePath) {
    const env = dshEnvDefaults(this._env);
    const nodeDir = path.dirname(nodePath);
    if (nodePath !== 'node' && !env.PATH?.includes(nodeDir)) {
      env.PATH = `${nodeDir}:${env.PATH || '/usr/bin:/bin'}`;
    }
    return env;
  }

  /** 构造 CLI 参数（不含 node 与脚本路径），便于测试断言 */
  buildArgs(args, sessionInput = 'quark-backup plugin') {
    const sid = `${Math.floor(Date.now() / 1000)}-${Math.random().toString(36).slice(2, 8)}`;
    return [...args, '--session-input', sessionInput, '--session-id', sid];
  }

  /** 调用 CLI，返回 NDJSON 行 */
  async _cli(args, { timeout = 120000, sessionInput = 'quark-backup plugin' } = {}) {
    const skillDir = await this.resolveSkillDir();
    const node = await this.resolveNode();
    const cmd = [path.join(skillDir, ...CLI_REL), ...this.buildArgs(args, sessionInput)];
    try {
      const { stdout } = await this._exec(node, cmd, {
        cwd: skillDir,
        env: this._buildEnv(node),
        timeout,
        maxBuffer: 4 * 1024 * 1024,
      });
      return parseNdjson(stdout);
    } catch (e) {
      // [修复 2026-09-19] CLI 对**业务错误**也返回非零退出码，但 stdout 仍是合法
      // NDJSON（例如 login 在已授权时 code=-118 且 exit 1；授权码错误时 exit 1）。
      // 若直接抛错，调用方就拿不到那个 result 行，只能看到「Command failed」。
      // 因此：只要 stdout 里能解析出 NDJSON 行，就交给调用方按 code 判断；
      // 真正的基础设施错误（ENOENT / 超时 / 无输出）才继续抛。
      const out = String(e?.stdout ?? '');
      const parsed = out ? parseNdjson(out) : [];
      if (parsed.length > 0) {
        this.log('info', `CLI 返回业务错误码但输出可解析（exit ${e?.code ?? '?'}）`);
        return parsed;
      }
      this.log('warn', `CLI 失败: ${e.message}`);
      throw e;
    }
  }

  /**
   * 提取特定 action 的结果行。
   *
   * 取**最后一条**匹配行：CLI 保证终态 result 行是最后一行
   * （多子任务上传时会先输出若干 list 行，最后才是总的 result）。
   * 若用 find() 取第一条，可能命中中间过程的早退行，导致误判失败/成功。
   */
  _result(lines, action, type = 'result') {
    for (let i = lines.length - 1; i >= 0; i--) {
      const l = lines[i];
      if (l.action === action && l.type === type) return l;
    }
    return undefined;
  }

  /** 测试连通性 */
  async ping() {
    const lines = await this._cli(['browse', '--parent-fid', '0', '--page-size', '1'], { timeout: 30000 });
    const r = this._result(lines, 'browse', 'list');
    return { ok: !!r && r.code === 0, code: r?.code, msg: r?.msg };
  }

  /** 确保根备份目录存在，返回 FID */
  async ensureRootFolder() {
    if (this.rootFid) return this.rootFid;
    const lines = await this._cli(['create-folder', '--dir-path', this.folderName, '--parent-fid', '0'], { timeout: 40000 });
    const r = this._result(lines, 'create-folder');
    if (r?.code === 0 && r.data?.fid) {
      this.rootFid = r.data.fid;
      return this.rootFid;
    }
    throw new Error(`创建备份目录失败: ${r?.msg || '未知错误'}`);
  }

  /** 确保日期子目录存在，返回 FID */
  async ensureDayFolder(day) {
    if (this._daysCache.has(day)) return this._daysCache.get(day);
    const root = await this.ensureRootFolder();
    const lines = await this._cli(['create-folder', '--dir-path', day, '--parent-fid', root], { timeout: 40000 });
    const r = this._result(lines, 'create-folder');
    const fid = (r?.code === 0 && r.data?.fid) ? r.data.fid : root;
    this._daysCache.set(day, fid);
    return fid;
  }

  /**
   * 列出目录内容（用于让用户看到"备份真的在云端"）
   *
   * @param {string} fid 目录 fid（默认根目录）
   * @returns {Promise<{ok:boolean, items:Array, total:number, message?:string}>}
   */
  async listDir(fid, { timeout = 60000, pageSize = 100 } = {}) {
    const target = String(fid ?? this.rootFid ?? '0');
    let lines;
    try {
      lines = await this._cli(
        ['browse', '--parent-fid', target, '--page-size', String(pageSize)],
        { timeout, sessionInput: 'quark plugin: list backup dir' },
      );
    } catch (e) {
      return { ok: false, items: [], total: 0, message: `列目录失败：${e.message}` };
    }

    // 「list」类型可能有多行（每条一个条目），需全部收集，不能只取最后一条
    const listRows = lines.filter((l) => l.action === 'browse' && l.type === 'list');
    const summary = this._result(lines, 'browse', 'result');
    const norm = listRows
      .map((it) => it?.data ?? it)
      .filter((it) => it && (it.filename || it.fid))
      .map((it) => ({
        fid: it.fid,
        name: it.filename || '(未命名)',
        size: Number(it.size ?? 0),
        isDir: String(it.file_type ?? '0') === '0',
        updatedAt: it.updated_at ? new Date(Number(it.updated_at)).toISOString() : null,
      }));

    return {
      ok: true,
      items: norm,
      total: Number(summary?.data?.total ?? norm.length),
    };
  }

  /**
   * 查询授权状态（不触发登录流程）
   *
   * CLI 的 `login` 在已授权时返回 code -118 并带上账号名；
   * 未授权时会给出授权链接（code 0 + 一条 URL 或提示文本）。
   * 本方法不阻塞，只做一次探测。
   *
   * @returns {{authorized:boolean, account?:string, message?:string, authUrl?:string}}
   */
  async authStatus({ timeout = 30000 } = {}) {
    let lines;
    try {
      lines = await this._cli(['login'], { timeout, sessionInput: 'quark plugin: check auth status' });
    } catch (e) {
      return { authorized: false, message: `无法调用夸克 CLI：${e.message}` };
    }

    const row = this._result(lines, 'login') ?? lines.find((l) => l && (l.code !== undefined || l.msg));
    if (!row) return { authorized: false, message: 'CLI 无输出' };

    const msg = String(row.msg ?? '');
    // 已授权：code -118，消息形如「你已授权夸克网盘账号（夸父7204），若想切换账号...」
    if (row.code === -118 || msg.includes('已授权')) {
      const m = msg.match(/[（(]([^）)]+)[）)]/);
      return { authorized: true, account: m ? m[1] : undefined, message: msg };
    }

    // 未授权：可能带链接
    const url = String(row.data?.url ?? row.data?.authUrl ?? '')
      || (msg.match(/https?:\/\/[^\s"']+/) ?? [])[0]
      || '';
    return { authorized: false, message: msg || '未授权', authUrl: url || undefined };
  }

  /**
   * 用授权码完成登录
   *
   * 用户流程：浏览器打开授权页 → 登录夸克 → 复制授权码 → 传回本方法。
   *
   * @param {string} token 授权码（用户从授权页复制）
   * @returns {{ok:boolean, message:string}}
   */
  async loginWithToken(token, { timeout = 60000 } = {}) {
    const t = String(token ?? '').trim();
    if (!t) return { ok: false, message: '授权码不能为空' };

    let lines;
    try {
      lines = await this._cli(['login', '--token', t], {
        timeout,
        sessionInput: 'quark plugin: submit auth token',
      });
    } catch (e) {
      return { ok: false, message: `登录调用失败：${e.message}` };
    }

    const row = this._result(lines, 'login') ?? lines.find((l) => l && l.code !== undefined);
    if (!row) return { ok: false, message: 'CLI 无输出' };
    if (row.code === 0) return { ok: true, message: row.msg || '登录成功' };

    // -118 = 已授权（换个说法也是成功）
    if (row.code === -118) return { ok: true, message: row.msg || '已授权' };
    return { ok: false, message: row.msg || `登录失败（code ${row.code}）` };
  }

  /**
   * 解除授权（用于切换账号）
   */
  async logout({ timeout = 30000 } = {}) {
    let lines;
    try {
      lines = await this._cli(['unauthorize'], { timeout, sessionInput: 'quark plugin: logout' });
    } catch (e) {
      return { ok: false, message: `解除授权失败：${e.message}` };
    }
    const row = this._result(lines, 'unauthorize') ?? lines.find((l) => l && l.code !== undefined);
    if (!row) return { ok: false, message: 'CLI 无输出' };
    return { ok: row.code === 0, message: row.msg || '' };
  }

  /**
   * 上传文件列表，返回统计
   *
   * 成功判定只看 result 行的 `code === 0`（唯一权威信号）。
   * 秒传（instantUpload）场景 CLI 会返回 successCount: 0 但 code: 0，
   * 那依然是成功 —— 因此绝不能拿 successCount 当成功条件。
   */
  async upload(files, { day, timeout = 300000 } = {}) {
    const existing = [];
    for (const f of files) if (await this._exists(f)) existing.push(f);
    if (!existing.length) return { ok: false, error: '无可上传文件', uploaded: 0 };

    const d = day || new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const fid = await this.ensureDayFolder(d);
    const lines = await this._cli(['upload', ...existing, '--parent-fid', fid], { timeout });

    const r = this._result(lines, 'upload');
    const ok = r?.code === 0;
    const instantCount = r?.data?.instantUploadCount ?? 0;
    const instant = Boolean(r?.data?.instantUpload || instantCount > 0);
    // 秒传时 successCount 可能是 0，用文件数兜底，保证 uploaded 反映真实文件数
    const successCount = Number(r?.data?.successCount ?? 0);
    const uploaded = ok ? (successCount || (instant ? existing.length : 0)) : 0;

    return {
      ok, uploaded, instant, instantCount, day: d, total: existing.length,
      path: r?.data?.fullPath, error: ok ? null : r?.msg,
      code: r?.code,
    };
  }

  /** 列出备份目录内容 */
  async list(fid) {
    const target = fid || await this.ensureRootFolder();
    const lines = await this._cli(['browse', '--parent-fid', target, '--all'], { timeout: 60000 });
    return lines.filter(l => l.action === 'browse' && l.type === 'list')
                .map(l => l.data)
                .filter(Boolean);
  }
}

export { CLI_REL, SKILL_DIRNAME };
export default QuarkDrive;
