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

      const now = new Date().toISOString();
      if (r.ok) {
        this.config.lastSync = now;
        this.config.stats.syncs++;
        this.config.stats.lastError = null;
        this.state.history.push({ at: now, uploaded: r.uploaded, day: r.day, reason });
        this.state.history = this.state.history.slice(-30);
      } else {
        this.config.stats.failures++;
        this.config.stats.lastError = r.error || '上传失败';
      }
      await this.saveConfig();
      await this.saveState();
      return { ...r, elapsed_ms: Date.now() - t0, reason };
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
      targets: this.config.targets.map(t => ({
        id: t.id, name: t.name, enabled: t.enabled, files: (t.files || []).length,
      })),
      recent: (this.state.history || []).slice(-8).reverse(),
    };
  }
}

export { STATE_DIR, CONFIG_FILE, STATE_FILE };
export default BackupManager;
