/**
 * client.js — 客户端界面（纯 DOM，无外部依赖）
 * 在设置区注入「夸克备份」面板
 */
window.__ModuleLoader__.load({
  id: 'dsh-quark-backup',
  factory: (require) => {
    const exports = {};

    const CSS = `
      .qb-card{font-family:system-ui,-apple-system,sans-serif;border:1px solid rgba(128,128,128,.25);border-radius:10px;padding:14px;margin:10px 0;background:rgba(128,128,128,.04)}
      .qb-h{display:flex;align-items:center;gap:8px;font-weight:600;font-size:14px;margin-bottom:10px}
      .qb-row{display:flex;justify-content:space-between;align-items:center;padding:6px 0;font-size:13px;border-bottom:1px solid rgba(128,128,128,.12)}
      .qb-row:last-child{border-bottom:none}
      .qb-k{opacity:.7}
      .qb-v{font-variant-numeric:tabular-nums}
      .qb-ok{color:#2e7d32}.qb-warn{color:#ef6c00}.qb-err{color:#c62828}
      .qb-btns{display:flex;gap:8px;margin-top:10px;flex-wrap:wrap}
            .qb-input{padding:5px 8px;border:1px solid rgba(128,128,128,.35);border-radius:6px;background:rgba(0,0,0,.12);color:inherit;font-size:12px;box-sizing:border-box}
        .qb-input:focus{outline:none;border-color:rgba(59,130,246,.6)}
        .qb-cloud{line-height:1.5}
        .qb-auth{line-height:1.5}
      .qb-btn{padding:6px 12px;border:1px solid rgba(128,128,128,.35);border-radius:6px;background:transparent;cursor:pointer;font-size:12px}
      .qb-btn:hover{background:rgba(128,128,128,.12)}
      .qb-btn:disabled{opacity:.5;cursor:not-allowed}
      .qb-tag{display:inline-block;padding:1px 7px;border-radius:10px;font-size:11px;background:rgba(128,128,128,.18);margin-left:6px}
      .qb-list{max-height:130px;overflow:auto;font-size:12px;margin-top:6px}
      .qb-item{padding:3px 0;opacity:.85}
    `;

    const api = async (method = 'GET', body = null) => {
      const opt = { method, headers: { 'Content-Type': 'application/json' } };
      if (body) opt.body = JSON.stringify(body);
      const r = await fetch('/api/quark-backup', opt);
      return r.json();
    };

    const h = (tag, props = {}, ...kids) => {
      const el = document.createElement(tag);
      for (const [k, v] of Object.entries(props)) {
        if (k === 'style') el.style.cssText = v;
        else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
        else if (v != null) el.setAttribute(k, v);
      }
      for (const kid of kids.flat()) {
        if (kid == null) continue;
        el.append(typeof kid === 'string' ? document.createTextNode(kid) : kid);
      }
      return el;
    };

    function fmtAgo(iso) {
      if (!iso) return '从未';
      const s = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
      if (s < 60) return `${s}秒前`;
      if (s < 3600) return `${Math.floor(s / 60)}分钟前`;
      if (s < 86400) return `${Math.floor(s / 3600)}小时前`;
      return `${Math.floor(s / 86400)}天前`;
    }

    async function render(host) {
      host.textContent = '';
      const style = h('style'); style.textContent = CSS; host.append(style);

      const card = h('div', { class: 'qb-card' });
      host.append(card);
      card.append(h('div', { class: 'qb-h' }, '☁️ 夸克网盘备份', h('span', { class: 'qb-tag' }, '加载中…')));

      let d;
      try { d = await api(); }
      catch (e) {
        card.append(h('div', { class: 'qb-err' }, '无法连接插件：' + e.message));
        return;
      }
      card.textContent = '';
      card.append(h('div', { class: 'qb-h' },
        '☁️ 夸克网盘备份',
        h('span', { class: 'qb-tag' }, d.enabled ? '已启用' : '已停用')));

      const row = (k, v, cls = '') => h('div', { class: 'qb-row' },
        h('span', { class: 'qb-k' }, k),
        h('span', { class: 'qb-v ' + cls }, v));

      card.append(row('保存位置', `夸克网盘 / ${d.folder}`));
      card.append(row('备份间隔', `${d.interval_hours} 小时`));
      card.append(row('上次备份', fmtAgo(d.last_sync), d.last_sync ? 'qb-ok' : 'qb-warn'));
      card.append(row('成功 / 失败', `${d.stats.syncs} / ${d.stats.failures}`,
        d.stats.failures > 0 ? 'qb-warn' : ''));
      if (d.stats.lastError) card.append(row('最近错误', d.stats.lastError, 'qb-err'));

      // 目标列表
      if (d.targets?.length) {
        const tl = h('div', { class: 'qb-list' });
        for (const t of d.targets) {
          tl.append(h('div', { class: 'qb-item' },
            `${t.enabled ? '●' : '○'} ${t.name}（${t.files} 个文件）`));
        }
        card.append(h('div', { class: 'qb-k', style: 'margin-top:8px' }, '备份目标'), tl);
      }

      // 历史
      if (d.recent?.length) {
        const hl = h('div', { class: 'qb-list' });
        for (const r of d.recent.slice(0, 5)) {
          hl.append(h('div', { class: 'qb-item' },
            `${fmtAgo(r.at)} · ${r.uploaded} 个文件${r.reason ? ' · ' + r.reason : ''}`));
        }
        card.append(h('div', { class: 'qb-k', style: 'margin-top:8px' }, '最近备份'), hl);
      }

      // ===== 存储用量（[新增 v0.3.0] 已用 X GB / 共 Y GB）=====
      const usageBox = h('div', { class: 'qb-usage', style: 'margin-top:10px;padding-top:8px;border-top:1px solid rgba(128,128,128,.18)' });
      const usageEl = h('div', { class: 'qb-v', style: 'font-size:12px' }, '查询中…');
      usageBox.append(h('div', { class: 'qb-k', style: 'margin-bottom:6px' }, '网盘容量'), usageEl);
      card.append(usageBox);

      const loadUsage = async () => {
        usageEl.textContent = '查询中…';
        usageEl.style.color = '';
        try {
          const r = await api('POST', { action: 'storage' });
          if (!r.ok) {
            usageEl.innerHTML = '';
            usageEl.style.color = '#f59e0b';
            usageEl.textContent = r.message || '容量查询不可用';
            return;
          }
          usageEl.innerHTML = '';
          usageEl.append(h('span', {}, r.text || `已用 ${r.used_gb} GB / 共 ${r.total_gb} GB`));
          // 进度条：容量未知（total=0）时不渲染，避免除零
          if (typeof r.percent === 'number') {
            const bar = h('div', {
              style: 'height:6px;border-radius:3px;background:rgba(128,128,128,.25);margin-top:6px;overflow:hidden',
            });
            bar.append(h('div', {
              style: `height:100%;width:${Math.min(100, r.percent)}%;background:${r.percent >= 90 ? '#ef4444' : '#3b82f6'}`,
            }));
            usageEl.parentElement?.append(bar);
          }
          usageEl.append(h('span', { style: 'opacity:.7;margin-left:6px' },
            `（${r.percent ?? '—'}%${r.nickname ? ' · ' + r.nickname : ''}）`));
        } catch (e) {
          usageEl.style.color = '#f59e0b';
          usageEl.textContent = '容量查询失败：' + e.message;
        }
      };
      void loadUsage();

      // ===== 云端文件浏览（[新增 2026-09-19] 让用户看到"备份真的在"）=====
      const cloudBox = h('div', { class: 'qb-cloud', style: 'margin-top:10px;padding-top:8px;border-top:1px solid rgba(128,128,128,.18)' });
      const cloudHead = h('div', { class: 'qb-k', style: 'margin-bottom:6px' }, '云端备份');
      cloudBox.append(cloudHead);
      card.append(cloudBox);

      const cloudList = h('div', { class: 'qb-list', style: 'max-height:120px' });
      cloudBox.append(cloudList);

      const loadCloud = async () => {
        cloudList.innerHTML = '';
        cloudList.append(h('div', { class: 'qb-item' }, '加载中…'));
        try {
          const r = await api('POST', { action: 'cloud-list' });
          cloudList.innerHTML = '';
          if (!r.ok) {
            cloudList.append(h('div', { class: 'qb-err', style: 'font-size:12px' },
              r.message || '无法读取云端目录'));
            return;
          }
          if (!r.items || r.items.length === 0) {
            cloudList.append(h('div', { class: 'qb-item', style: 'opacity:.6' }, '云端暂无备份'));
            return;
          }
          // 按名称倒序（日期目录名天然可排序）
          const items = [...r.items].sort((a, b) => String(b.name).localeCompare(String(a.name)));
          cloudHead.textContent = `云端备份（${r.total} 项）`;
          for (const it of items.slice(0, 20)) {
            cloudList.append(h('div', { class: 'qb-item' },
              `${it.isDir ? '📁' : '📄'} ${it.name}${it.updatedAt ? ' · ' + fmtAgo(it.updatedAt) : ''}`));
          }
          if (items.length > 20) {
            cloudList.append(h('div', { class: 'qb-item', style: 'opacity:.6' },
              `… 还有 ${items.length - 20} 项`));
          }
        } catch (e) {
          cloudList.innerHTML = '';
          cloudList.append(h('div', { class: 'qb-err', style: 'font-size:12px' }, '读取失败：' + e.message));
        }
      };
      void loadCloud();

      // ===== 授权区块（[新增 2026-09-19] 让用户无需命令行即可登录）=====
      const authBox = h('div', { class: 'qb-auth', style: 'margin-top:10px;padding-top:8px;border-top:1px solid rgba(128,128,128,.18)' });
      authBox.append(h('div', { class: 'qb-k', style: 'margin-bottom:6px' }, '账号授权'));

      const authStatusEl = h('div', { class: 'qb-v', style: 'font-size:12px;margin-bottom:6px' }, '检测中…');
      authBox.append(authStatusEl);
      card.append(authBox);

      // 异步检测授权状态（不阻塞主渲染）
      void (async () => {
        try {
          const r = await api('POST', { action: 'auth-status' });
          if (r && r.authorized) {
            authStatusEl.innerHTML = '';
            authStatusEl.append(
              h('span', { style: 'color:#22c55e' }, '● 已授权'),
              h('span', { style: 'opacity:.75;margin-left:6px' }, r.account || ''),
            );
            // 已授权 → 提供"解除授权"（切换账号用）
            const logoutBtn = h('button', {
              class: 'qb-btn',
              style: 'margin-top:6px',
              onclick: async () => {
                if (!confirm('解除授权后需要重新登录才能备份。确认？')) return;
                logoutBtn.disabled = true; logoutBtn.textContent = '处理中…';
                const rr = await api('POST', { action: 'auth-logout' });
                alert(rr.ok ? '已解除授权' : ('失败：' + (rr.message || rr.error || '')));
                await render(host);
              },
            }, '解除授权（切换账号）');
            authBox.append(logoutBtn);
          } else {
            // 未授权 → 显示登录引导
            authStatusEl.innerHTML = '';
            authStatusEl.append(h('span', { style: 'color:#f59e0b' }, '○ 未授权'));
            if (r && r.message) {
              authBox.append(h('div', { class: 'qb-k', style: 'font-size:11px;margin:4px 0' }, r.message));
            }
            // 授权链接（如果 CLI 给了）
            if (r && r.authUrl) {
              const a = h('a', {
                href: r.authUrl, target: '_blank',
                style: 'font-size:11px;word-break:break-all;display:block;margin:4px 0',
              }, r.authUrl);
              authBox.append(h('div', { class: 'qb-k', style: 'font-size:11px' }, '① 打开授权页：'), a);
            } else {
              authBox.append(h('div', { class: 'qb-k', style: 'font-size:11px;margin:4px 0' },
                '① 在终端运行 quark-drive.cjs login 获取授权链接'));
            }
            authBox.append(h('div', { class: 'qb-k', style: 'font-size:11px;margin-top:6px' }, '② 把授权码粘贴到下面：'));

            const tokenInput = h('input', {
              class: 'qb-input', type: 'text',
              placeholder: '粘贴授权码',
              style: 'width:100%;margin:4px 0',
            });
            const submitBtn = h('button', {
              class: 'qb-btn primary',
              onclick: async () => {
                const tok = String(tokenInput.value || '').trim();
                if (!tok) { alert('请先粘贴授权码'); return; }
                submitBtn.disabled = true; submitBtn.textContent = '登录中…';
                try {
                  const rr = await api('POST', { action: 'auth-login', token: tok });
                  alert(rr.ok ? '✅ 登录成功' : ('❌ 失败：' + (rr.message || rr.error || '')));
                  await render(host);
                } catch (e) {
                  alert('登录失败：' + e.message);
                  submitBtn.disabled = false; submitBtn.textContent = '登录';
                }
              },
            }, '登录');
            authBox.append(tokenInput, submitBtn);
          }
        } catch (e) {
          authStatusEl.textContent = '状态检测失败：' + e.message;
        }
      })();

      // 按钮
      const btns = h('div', { class: 'qb-btns' });
      const mk = (label, fn, cls = '') => {
        const b = h('button', { class: 'qb-btn ' + cls, onclick: async () => {
          const all = btns.querySelectorAll('button');
          all.forEach(x => x.disabled = true);
          const old = b.textContent;
          b.textContent = '处理中…';
          try { await fn(); } catch (e) { alert('失败：' + e.message); }
          b.textContent = old;
          render(host);
        } }, label);
        return b;
      };
      btns.append(mk('立即备份', () => api('POST', { action: 'sync' })));
      btns.append(mk(d.enabled ? '停用' : '启用',
        () => api('POST', { action: d.enabled ? 'disable' : 'enable' })));
      btns.append(mk('重新扫描目标', () => api('POST', { action: 'rediscover' })));
      btns.append(mk('测试连接', () => api('POST', { action: 'ping' })));
      btns.append(mk('刷新云端列表', () => loadCloud()));
      // [新增 v0.3.0] 手动恢复：从云端下载指定文件到本地（覆盖需二次确认）
      btns.append(mk('手动恢复', async () => {
        const name = prompt('要恢复到本地的备份文件名（需与云端完全一致）：');
        if (!name) return;
        const r = await api('POST', { action: 'restore', fileName: name });
        if (r.ok) { alert(`✅ 已下载到：\n${r.filePath}`); return; }
        if (r.needs_confirm) {
          if (!confirm(`⚠️ ${r.error}\n\n确认覆盖并继续？`)) return;
          const r2 = await api('POST', {
            action: 'restore', fileName: name, overwrite: true, confirmed: true,
          });
          alert(r2.ok ? `✅ 已覆盖下载到：\n${r2.filePath}` : ('❌ 失败：' + (r2.error || '')));
          return;
        }
        const hint = r.candidates?.length ? `\n\n云端现有文件：\n${r.candidates.join('\n')}` : '';
        alert('❌ 恢复失败：' + (r.error || '') + hint);
      }));
      card.append(btns);

      card.append(h('div', { class: 'qb-k', style: 'margin-top:8px;font-size:11px' },
        `调度器：${d.scheduler?.last_tick ? '运行中（' + fmtAgo(d.scheduler.last_tick) + '）' : '未启动'}`));
    }

    // [修复] 通过 require 获取 DSH 提供的 React（不是 window.React）
    let React = null;
    try { React = require('react'); } catch { React = null; }

    /** 面板组件：settings.section 的注册项必须是 React 组件。
     *  组件只提供 ref 挂载点，挂载后调用命令式 render(host) 绘制面板。 */
    function QuarkBackupSection() {
      const ref = React?.useRef?.(null);
      React?.useEffect?.(() => {
        const el = ref?.current;
        if (el && !el.__qbMounted) {
          el.__qbMounted = true;
          void render(el);
        }
      }, []);
      if (!React) return null;
      return React.createElement('div', { ref, className: 'qb-root', style: { padding: '4px 0' } });
    }

    exports.apply = (ctx) => {
      try {
        // DSH 标准：通过 slots.inject('settings.section') 注册设置面板
        if (ctx?.slots?.inject && ctx?.slots?.register) {
          ctx.slots.inject('settings.section', () => ctx.slots.register({
            name: 'settings.section',
            id: 'quark-backup',
            order: 70,
            label: () => '夸克备份',
            inject: () => ({}),
          }, QuarkBackupSection));
          return;
        }
        // 兼容旧写法
        const anchor = ctx?.settings?.register?.bind(ctx.settings);
        if (anchor) {
          ctx.effect?.(() => anchor({
            id: 'quark-backup-panel',
            title: '夸克备份',
            order: 70,
            render: async (host) => { await render(host); },
          }));
        }
      } catch (e) { console.warn('[quark-backup] 客户端注册失败', e); }
    };

    exports.inject = ['slots'];   // 声明 slots 依赖，否则 ctx.slots 不可访问
    return exports;
  },
});
