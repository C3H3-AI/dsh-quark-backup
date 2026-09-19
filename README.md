# ☁️ DSH Quark Backup

**夸克网盘自动备份插件** — 把 DeepSeek Harness 的工作区、记忆与配置，定时备份到夸克网盘。

[![npm](https://img.shields.io/badge/npm-dsh--quark--backup-blue)](https://www.npmjs.com/package/dsh-quark-backup)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)

## 为什么需要它？

DSH 的记忆和工作成果都在本地磁盘上。磁盘故障、误删、系统重装都会让一切归零。
本插件把关键内容**自动同步到夸克网盘**，实现真正的异地容灾。

## 特性

| 特性 | 说明 |
|---|---|
| ⏰ **定时备份** | 默认每 6 小时，可调 1-168 小时 |
| 🔍 **自动发现** | 无需手工配置清单，自动扫描工作区文档与记忆文件 |
| 🎯 **多目标管理** | 按类别分组（记忆/文档/自定义），可单独启停 |
| 🔌 **API 控制** | 状态查询、手动触发、开关、调间隔，全部通过 HTTP API |
| 📅 **日期归档** | 按 `YYYYMMDD` 子目录存放，历史可追溯 |
| 🛡 **环境自适应** | 自动处理 systemd 环境差异（DSH 变量 + node 路径） |
| ⚡ **秒传支持** | 已存在的文件自动跳过，重复备份极快 |

## 前置条件

需要安装 **quarkclouddrive skill** 并完成授权：

```bash
# 1. 安装技能（若未安装）
#    技能通常位于 ~/.shared-skills/quarkclouddrive

# 2. 授权（首次）
cd ~/.shared-skills/quarkclouddrive
node scripts/quark-drive.cjs login
# 按提示打开链接，把授权码回填
```

## 安装

```bash
dsh plugin --profile web add dsh-quark-backup@latest
# 或本地安装
dsh plugin --profile web add /path/to/dsh-quark-backup
```

安装后重启 DSH 生效。

## API

### 查询状态
```bash
curl http://127.0.0.1:3080/api/quark-backup
```

返回：启用状态、间隔、备份目标、历史记录、调度器状态。

### 操作
```bash
# 手动触发备份
curl -X POST http://127.0.0.1:3080/api/quark-backup \
  -H "Content-Type: application/json" -d '{"action":"sync"}'

# 开关
curl -X POST ... -d '{"action":"disable"}'
curl -X POST ... -d '{"action":"enable"}'

# 调整间隔（小时）
curl -X POST ... -d '{"action":"interval","value":12}'

# 重新发现备份目标
curl -X POST ... -d '{"action":"rediscover"}'

# 启停单个目标
curl -X POST ... -d '{"action":"target","id":"docs","enabled":false}'

# 测试网盘连通性
curl -X POST ... -d '{"action":"ping"}'

# 列出云端备份
curl -X POST ... -d '{"action":"cloud-list"}'
```

## 配置

配置文件：`~/.dsh/quark-backup/config.json`

```json
{
  "enabled": true,
  "intervalHours": 6,
  "folderName": "DSH-Backup",
  "rootFid": null,
  "targets": [
    { "id": "memory", "name": "全局记忆", "files": ["..."], "enabled": true },
    { "id": "docs", "name": "工作区文档", "files": ["..."], "enabled": true }
  ]
}
```

状态文件：`~/.dsh/quark-backup/state.json`（含最近 30 次备份历史）

## 架构

```
lib/
  quark.js    — 夸克 CLI 封装（自动定位 skill、环境适配、依赖注入）
  backup.js   — 备份管理器（目标发现、上传、状态）
  index.js    — 插件主体（调度器 + API 路由）
test/
  quark.test.js       — CLI 封装单元测试（mock）
  backup.test.js      — 备份编排单元测试
  integration.test.js — 环境判定护栏测试
  helpers.js          — mock exec / fs 工具
```

**设计原则**：
1. **零配置可用** — 自动发现待备份内容
2. **无外部依赖** — 不依赖其他插件或 crontab
3. **环境自适应** — 自动处理 systemd/交互式 shell 差异
4. **失败可见** — 所有错误记录到状态 API
5. **可测试** — `QuarkDrive` 支持注入 `exec`/`fs`/`env`，无需触网即可完整测试

## 与 dsh-config-manager 的区别

| 维度 | dsh-quark-backup | dsh-config-manager |
|---|---|---|
| 备份对象 | **工作区内容**（文档/记忆/研究） | **DSH 环境**（配置/插件/MCP） |
| 云存储 | **夸克网盘** | Git / WebDAV |
| 定位 | 内容容灾 | 环境迁移 |

两者互补，可同时使用。

## 故障排查

| 现象 | 原因 | 解决 |
|---|---|---|
| `未找到 quarkclouddrive skill` | 技能未安装 | 安装 quarkclouddrive 技能 |
| `无法识别当前 Agent 环境` | 缺少 `DSH_SESSION_ID` / `DSH_HOME` | 插件已自动补齐；手动调用时需 `DSH_SESSION_ID=x` 或 `DSH_HOME=~/.dsh`（**`DSH_SHELL` 无效**，CLI 不读该变量） |
| 备份成功但 `uploaded` 为 0 | 夸克秒传跳过实际上传 | 正常行为，`instant: true`；判定成功只看 `code == 0` |

## 测试

测试使用 Node 内置 `node:test`，**全程 mock `quark-drive.cjs` 的输出**，
不会真实上传、删除或读取任何网盘文件（不 spawn 子进程、不触网）。

```bash
node --test                                   # 运行全部用例（51 个）
node --check lib/index.js && node --check lib/quark.js && node --check lib/backup.js
```

覆盖范围：

| 测试文件 | 覆盖内容 |
|---|---|
| `test/quark.test.js` | CLI 参数构造、返回解析（正常/秒传/失败/非 JSON）、路径定位与降级、环境变量注入、文件不存在边界 |
| `test/backup.test.js` | `isDue` 调度判定、`collectFiles` 去重、`sync` 编排与统计、异常兜底 |
| `test/integration.test.js` | 用真实 CLI 的判定式验证环境修复有效（含 `DSH_SHELL` 无效的回归保护） |

**回归锚点**（防止历史 bug 复发）：

1. **秒传误判** — 秒传时 CLI 返回 `successCount: 0` 但 `code: 0`，
   成功判定**只看 `code == 0`**，绝不以 `successCount` 为准。
2. **systemd 环境变量** — CLI 的 `detectAgent()` 判定式是
   `DSH_SESSION_ID !== undefined || DSH_HOME !== undefined`，
   且**从不读取 `DSH_SHELL`**；插件必须注入前者之一。
3. **结果行选取** — 取**最后一条** `result` 行（终端行才是权威），
   避免命中中间过程的早退行导致成功/失败误判。

## License

MIT

## 参与贡献

- [贡献指南](CONTRIBUTING.md) —— 代码约定、提交前 checklist
  （**注意**：`scripts/*.js` 会真实上传网盘，不要当测试跑）
- [发布流程](docs/RELEASING.md) —— 面向维护者
