/**
 * backup.js — 备份管理器（通用版）
 *
 * 支持多"目标"配置：每个项目定义自己的备份清单
 *   targets: [{ id, name, files: [...], enabled }]
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import QuarkDrive from './quark.js';

const STATE_DIR = path.join(os.homedir(), '.dsh', 'quark-backup');
const CONFIG_FILE = path.join(STATE_DIR, 'config.json');
const STATE_FILE = path.join(STATE_DIR, 'state.json');

/** 默认配置 */
const DEFAULT_CONFIG = {
  enabled: true,
  intervalHours: 6,
  folderName: 'DSH-Backup',
  rootFid: null,
  targets: [],   // 空 = 自动发现
  lastSync: null,
  stats: { syncs: 0, failures: 0, lastError: null },
};

/** 自动发现待备份内容（workspace 无关的通用逻辑） */
export async function discoverTargets(workspace) {
  const targets = [];
  const add = async (id, name, files) => {
    const existing = [];
    for (const f of files) {
      try { await fs.access(f); existing.push(f); } catch {}
    }
    if (existing.length) targets.push({ id, name, files: existing, enabled: true });
  };

  // 1. 全局记忆文件
  await add('memory', '全局记忆', [
    path.join(workspace, 'MEMORY.md'),
    path.join(workspace, 'AGENT_MEMORY_SNAPSHOT.md'),
  ]);

  // 2. workspace 下所有 .md 文档（排除 node_modules）
  const docs = [];
  try {
    const entries = await fs.readdir(workspace, { withFileTypes: true });
    for (const e of entries) {
      if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules') {
        const dir = path.join(workspace, e.name);
        try {
          const sub = await fs.readdir(dir);
          for (const f of sub) {
            if (f.endsWith('.md') && !f.startsWith('.')) docs.push(path.join(dir, f));
          }
        } catch {}
      }
      if (e.isFile() && e.name.endsWith('.md')) docs.push(path.join(workspace, e.name));
    }
  } catch {}
  if (docs.length) targets.push({ id: 'docs', name: '工作区文档', files: docs.slice(0, 50), enabled: true });

  return targets;
}

export class BackupManager {
  constructor({ workspace, logger }) {
    this.workspace = workspace;
    this.logger = logger;
    this.config = null;
    this.state = null;
    this.quark = null;
    this.lastUsage = null; // [v0.3.0] 缓存的用量快照
  }

  log(level, msg) { this.logger?.[level]?.(`[quark-backup] ${msg}`); }

  async load() {
    await fs.mkdir(STATE_DIR, { recursive: true });
    try { this.config = { ...DEFAULT_CONFIG, ...JSON.parse(await fs.readFile(CONFIG_FILE, 'utf8')) }; }
    catch { this.config = { ...DEFAULT_CONFIG }; }
    try { this.state = JSON.parse(await fs.readFile(STATE_FILE, 'utf8')); }
    catch { this.state = { history: [] }; }
    if (!this.config.targets?.length) {
      this.config.targets = await discoverTargets(this.workspace);
    }
    this.quark = new QuarkDrive({
      rootFid: this.config.rootFid,
      folderName: this.config.folderName,
      logger: this.logger,
    });
    return this.config;
  }

  async saveConfig() {
    const tmp = CONFIG_FILE + '.tmp';
    await fs.writeFile(tmp, JSON.stringify(this.config, null, 2));
    await fs.rename(tmp, CONFIG_FILE);
  }

  async saveState() {
    const tmp = STATE_FILE + '.tmp';
    await fs.writeFile(tmp, JSON.stringify(this.state, null, 2));
    await fs.rename(tmp, STATE_FILE);
  }

  /** 是否到期 */
  isDue() {
    if (!this.config.enabled) return false;
    if (!this.config.lastSync) return true;
    const gap = Date.now() - new Date(this.config.lastSync).getTime();
    return gap >= this.config.intervalHours * 3600 * 1000;
  }

  /** 收集所有待备份文件 */
  collectFiles() {
    const files = [];
    for (const t of this.config.targets) {
      if (!t.enabled) continue;
      files.push(...(t.files || []));
    }
    return [...new Set(files)];
  }

  /** 执行备份 */
  async sync(reason = 'manual') {
    const t0 = Date.now();
    try {
      const files = this.collectFiles();
      if (!files.length) return { ok: false, error: '无待备份文件' };

      const r = await this.quark.upload(files);
      // 记录 rootFid 以便复用
      if (this.quark.rootFid && this.quark.rootFid !== this.config.rootFid) {
        this.config.rootFid = this.quark.rootFid;
        await this.saveConfig();
      }

      // ── 重试元信息：把"第几次、为什么失败"持久化，便于事后排查网络抖动 ──
      const attempts = Array.isArray(r.attempts) ? r.attempts : [];
      const retried = Number(r.retried ?? attempts.length);

      const now = new Date().toISOString();
      if (r.ok) {
        this.config.lastSync = now;
        this.config.stats.syncs++;
        this.config.stats.lastError = null;
        // 成功但经历过重试 → 记进 stats，界面能看出网络不稳
        if (retried > 0) this.config.stats.retriedSyncs = (this.config.stats.retriedSyncs || 0) + 1;
        this.config.stats.lastAttempts = attempts;
        this.state.history.push({
          at: now, uploaded: r.uploaded, day: r.day, reason,
          retried, attempts,
        });
        this.state.history = this.state.history.slice(-30);
      } else {
        this.config.stats.failures++;
        this.config.stats.lastError = r.error || '上传失败';
        // 全部重试都失败 → 保留完整失败轨迹
        this.config.stats.lastAttempts = attempts;
        this.state.history.push({
          at: now, uploaded: 0, day: r.day, reason, failed: true,
          error: r.error || '上传失败', retried, attempts,
        });
        this.state.history = this.state.history.slice(-30);
      }
      await this.saveConfig();
      await this.saveState();
      return { ...r, retried, attempts, elapsed_ms: Date.now() - t0, reason };
    } catch (e) {
      this.config.stats.failures++;
      this.config.stats.lastError = e.message;
      await this.saveConfig().catch(() => {});
      return { ok: false, error: e.message, elapsed_ms: Date.now() - t0 };
    }
  }

  /** 状态快照 */
  /** [新增] 列出云端备份目录（让用户确认备份真的存在） */
  async listCloud(fid) {
    if (!this.quark) await this.load();
    return this.quark.listDir(fid || this.config.rootFid || this.quark.rootFid);
  }

  /** [新增 v0.3.0] 查询账号存储用量（已用 / 总容量） */
  async storageUsage() {
    if (!this.quark) await this.load();
    const r = await this.quark.getStorageUsage();
    if (r.ok) this.lastUsage = r;
    return r;
  }

  /**
   * [新增 v0.3.0] 手动恢复：把云端某个备份文件下载到本地
   *
   * 安全设计（重要）：
   *   · 目标已存在且未显式确认 → **直接拒绝**，不调用 CLI，绝不静默覆盖。
   *   · 只有 confirmed=true 且 overwrite=true 才传 --overwrite。
   *   · 默认不传 overwrite，CLI 会自动重命名为 "名 (1).ext"，不破坏现有文件。
   *
   * @param {object} opts
   * @param {string} opts.fileName 云端文件名
   * @param {string} [opts.dirFid] 所在目录 fid（默认备份根目录）
   * @param {string} [opts.outputDir] 本地输出目录（默认 workspace 下 quark-restore/）
   * @param {boolean} [opts.overwrite] 是否覆盖同名文件
   * @param {boolean} [opts.confirmed] 用户是否已确认覆盖
   */
  async restore({ fileName, dirFid, outputDir, overwrite = false, confirmed = false } = {}) {
    if (!this.quark) await this.load();

    const dir = dirFid || this.config.rootFid || this.quark.rootFid;
    const found = await this.quark.findFile(dir, fileName);
    if (!found.ok) {
      return { ok: false, error: found.message, candidates: found.candidates || [] };
    }

    const out = outputDir || path.join(this.workspace, 'quark-restore');

    // ── 覆盖保护：目标已存在时必须显式确认 ──
    const targetPath = path.join(out, found.item.name);
    let exists = false;
    try { await fs.access(targetPath); exists = true; } catch { exists = false; }

    if (exists && overwrite && !confirmed) {
      return {
        ok: false,
        needs_confirm: true,
        target: targetPath,
        error: `本地已存在同名文件，覆盖会丢失现有内容：${targetPath}。请确认后重试。`,
      };
    }
    // 未确认时即便传了 overwrite 也不允许真正覆盖
    const doOverwrite = Boolean(overwrite && confirmed);

    await fs.mkdir(out, { recursive: true });
    const r = await this.quark.download(found.fid, { outputDir: out, overwrite: doOverwrite });
    if (!r.ok) return { ok: false, error: r.message, target: targetPath };

    const at = new Date().toISOString();
    this.state.restores = this.state.restores || [];
    this.state.restores.push({ at, fileName: found.item.name, to: r.filePath || targetPath });
    this.state.restores = this.state.restores.slice(-30);
    await this.saveState().catch(() => {});

    return {
      ok: true,
      fileName: r.fileName || found.item.name,
      filePath: r.filePath || targetPath,
      overwritten: doOverwrite,
      outputDir: out,
      message: doOverwrite ? '已下载并覆盖同名文件' : '已下载',
    };
  }

  /** [新增] 授权状态（转调 quark 实例） */
  async authStatus() {
    if (!this.quark) await this.load();
    return this.quark.authStatus();
  }

  /** [新增] 用授权码登录 */
  async loginWithToken(token) {
    if (!this.quark) await this.load();
    const r = await this.quark.loginWithToken(token);
    // 登录成功后刷新 root fid（账号可能变了）
    if (r.ok) {
      try { await this.load(); } catch { /* 保持原状 */ }
    }
    return r;
  }

  /** [新增] 解除授权 */
  async logout() {
    if (!this.quark) await this.load();
    return this.quark.logout();
  }

  status() {
    return {
      enabled: this.config.enabled,
      interval_hours: this.config.intervalHours,
      folder: this.config.folderName,
      root_fid: this.config.rootFid,
      last_sync: this.config.lastSync,
      due: this.isDue(),
      stats: this.config.stats,
      // [新增 v0.3.0] 最近一次同步的重试轨迹（网络抖动可见）
      last_attempts: this.config.stats.lastAttempts || [],
      retried_syncs: this.config.stats.retriedSyncs || 0,
      // [新增 v0.3.0] 上次查到的用量（未查询过则为 null，界面据此懒加载）
      storage: this.lastUsage || null,
      targets: this.config.targets.map(t => ({
        id: t.id, name: t.name, enabled: t.enabled, files: (t.files || []).length,
      })),
      recent: (this.state.history || []).slice(-8).reverse(),
    };
  }
}

export { STATE_DIR, CONFIG_FILE, STATE_FILE };
export default BackupManager;
