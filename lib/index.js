/**
 * dsh-quark-backup — 夸克网盘自动备份插件
 *
 * 通用设计：
 *   · 自动发现 workspace 内容（无需手工配置清单）
 *   · 独立调度器（不依赖其他插件）
 *   · 完整 API（状态/触发/开关/间隔/目标管理）
 *   · systemd 环境自适应（自动补齐 DSH 变量）
 */
import path from 'node:path';
import BackupManager, { discoverTargets, STATE_DIR } from './backup.js';
import QuarkDrive from './quark.js';

export const name = 'dsh-quark-backup';
export const inject = ['webServer', 'timer'];

const TICK_MS = 60 * 1000;

export function apply(ctx) {
  // 获取 workspace（多级兜底，不强制 inject 依赖）
  const resolveWorkspace = () => {
    try {
      if (ctx.workspace) return ctx.workspace;
    } catch {}
    return process.env.DSH_WORKSPACE
      || process.env.WORKSPACE
      || process.cwd();
  };
  const workspace = resolveWorkspace();
  let mgr = null;
  let timer = null;
  const SCHED = {
    lastTick: null, lastCheck: null, lastError: null, running: false,
  };

  const json = (res, code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(obj));
  };

  const readBody = (req) => new Promise((resolve) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { resolve({}); } });
  });

  const addRoute = (p, rawHandler) => {
    const handler = async (req, res) => {
      try { await rawHandler(req, res); }
      catch (e) {
        ctx.logger?.warn(`[quark-backup] 路由异常 ${p}: ${e.message}`);
        try { if (!res.headersSent) json(res, 500, { ok: false, error: e.message }); else res.end(); } catch {}
      }
    };
    try {
      if (ctx.webServer?.register) {
        ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: p, handler }), `quark-backup: ${p}`);
      } else if (ctx.webServer?.addRoute) {
        ctx.webServer.addRoute(p, handler);
      }
    } catch (e) {
      ctx.logger?.warn(`[quark-backup] 路由注册失败 ${p}: ${e.message}`);
    }
  };

  const ensureMgr = async () => {
    if (!mgr) {
      mgr = new BackupManager({ workspace, logger: ctx.logger });
      await mgr.load();
    }
    return mgr;
  };

  // ============ 路由 ============
  // ============ 路由：GET状态 / POST操作 ============
  addRoute('/api/quark-backup', async (req, res) => {
    const m = await ensureMgr();

    // POST：执行操作
    if (req.method === 'POST') {
      const body = await readBody(req);
      const action = body.action || 'sync';
      switch (action) {
        // [新增 2026-09-19] 授权相关：让用户能在界面完成登录，无需命令行
        case 'cloud-list': {
          // [新增 2026-09-19] 列出云端备份内容，让用户看到"备份真的在"
          const r = await m.listCloud(body.fid);
          json(res, 200, { ok: r.ok, action: 'cloud-list', items: r.items,
                           total: r.total, message: r.message });
          return;
        }
        case 'auth-status': {
          const r = await m.authStatus();
          json(res, 200, { ok: true, action: 'auth-status', ...r });
          return;
        }
        case 'auth-login': {
          const token = String(body.token ?? '').trim();
          if (!token) { json(res, 400, { ok: false, error: '请填写授权码' }); return; }
          const r = await m.loginWithToken(token);
          json(res, r.ok ? 200 : 400, { ok: r.ok, action: 'auth-login', message: r.message });
          return;
        }
        case 'auth-logout': {
          const r = await m.logout();
          json(res, r.ok ? 200 : 400, { ok: r.ok, action: 'auth-logout', message: r.message });
          return;
        }
        // [新增 v0.3.0] 存储用量：已用 X GB / 共 Y GB
        case 'storage': {
          const r = await m.storageUsage();
          json(res, r.ok ? 200 : 400, { ok: r.ok, action: 'storage', ...r });
          return;
        }
        // [新增 v0.3.0] 手动恢复：从云端下载指定备份文件到本地
        case 'restore': {
          const fileName = String(body.fileName ?? body.name ?? '').trim();
          if (!fileName) { json(res, 400, { ok: false, error: '请填写要恢复的文件名' }); return; }
          const r = await m.restore({
            fileName,
            dirFid: body.fid,
            outputDir: body.outputDir,
            overwrite: Boolean(body.overwrite),
            // 必须由界面显式回传 confirmed 才允许覆盖
            confirmed: Boolean(body.confirmed),
          });
          json(res, r.ok ? 200 : (r.needs_confirm ? 409 : 400),
            { ok: r.ok, action: 'restore', ...r });
          return;
        }
        case 'sync': {
          const r = await m.sync('api');
          json(res, 200, { ok: r.ok, action: 'sync', result: r });
          return;
        }
        case 'enable':
          m.config.enabled = true; await m.saveConfig();
          json(res, 200, { ok: true, action: 'enable', enabled: true });
          return;
        case 'disable':
          m.config.enabled = false; await m.saveConfig();
          json(res, 200, { ok: true, action: 'disable', enabled: false });
          return;
        case 'interval': {
          const v = Number(body.value);
          if (!Number.isFinite(v) || v < 1 || v > 168) {
            json(res, 400, { ok: false, error: '间隔需在 1-168 小时之间' }); return;
          }
          m.config.intervalHours = v; await m.saveConfig();
          json(res, 200, { ok: true, action: 'interval', interval_hours: v });
          return;
        }
        case 'rediscover': {
          m.config.targets = await discoverTargets(workspace);
          await m.saveConfig();
          json(res, 200, { ok: true, action: 'rediscover', targets: m.status().targets });
          return;
        }
        case 'target': {
          const t = m.config.targets.find(x => x.id === body.id);
          if (!t) { json(res, 404, { ok: false, error: '目标不存在' }); return; }
          if (typeof body.enabled === 'boolean') t.enabled = body.enabled;
          await m.saveConfig();
          json(res, 200, { ok: true, action: 'target', target: { id: t.id, enabled: t.enabled } });
          return;
        }
        case 'ping': {
          const q = new QuarkDrive({ logger: ctx.logger });
          const r = await q.ping();
          json(res, 200, { ok: r.ok, action: 'ping', detail: r });
          return;
        }
        case 'cloud-list': {
          const q = new QuarkDrive({ rootFid: m.config.rootFid, folderName: m.config.folderName, logger: ctx.logger });
          const items = await q.list();
          json(res, 200, { ok: true, action: 'cloud-list', count: items.length,
            items: items.slice(0, 30).map(i => ({ name: i.filename, size: i.size, type: i.file_type })) });
          return;
        }
        default:
          json(res, 400, { ok: false, error: `未知操作: ${action}` });
          return;
      }
    }

    // GET：返回状态
    json(res, 200, {
      ok: true,
      ...m.status(),
      scheduler: { last_tick: SCHED.lastTick, last_check: SCHED.lastCheck, error: SCHED.lastError },
    });
  });

  // ============ 调度器 ============
  const start = () => {
    if (timer) return;
    timer = ctx.setInterval(async () => {
      SCHED.lastTick = new Date().toISOString();
      if (SCHED.running) return;
      try {
        const m = await ensureMgr();
        SCHED.lastCheck = new Date().toISOString();
        if (m.isDue()) {
          SCHED.running = true;
          const r = await m.sync('scheduled');
          SCHED.running = false;
          if (r.ok) {
            SCHED.lastError = null;
            ctx.logger?.info(`[quark-backup] 定时备份成功: ${r.uploaded}个文件`);
          } else {
            SCHED.lastError = r.error;
            ctx.logger?.warn(`[quark-backup] 定时备份失败: ${r.error}`);
          }
        }
      } catch (e) {
        SCHED.running = false;
        SCHED.lastError = e.message;
      }
    }, TICK_MS);
  };

  start();
  ctx.logger?.info(`[quark-backup] 插件已加载，workspace=${workspace}`);

  ctx.on?.('dispose', () => { if (timer) clearInterval(timer); });
}

export default { name, inject, apply };
