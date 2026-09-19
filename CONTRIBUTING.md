# 贡献指南 · dsh-quark-backup

感谢你有兴趣改进这个插件！本文档说明**如何在本仓库写代码**。

> 插件做什么、怎么配置，请看 [README](README.md)。本文只讲开发。

---

## ⚠️ 先读这一段：本仓库会操作真实网盘

**这个插件不是玩具 —— 它会用你真实的夸克网盘账号上传文件。**

因此：

### `scripts/` 下的脚本会真实上传，不要当测试跑

| 文件 | 它会做什么 | 可以跑吗 |
|---|---|---|
| `scripts/test.js` | **真实上传文件 / 真实创建目录到你的夸克网盘** | ❌ 除非你明确想手动验证端到端流程 |
| `scripts/sync-test.js` | **真实执行一次完整备份同步** | ❌ 同上 |

这两个文件**看起来**不像测试，但有一个陷阱：Node 的默认测试收集 glob
包含 `**/test.js` 和 `**/*-test.js`（**任意深度**），而
`scripts/test.js` 匹配前者、`scripts/sync-test.js` 匹配后者 ——
所以一条**裸的 `node --test` 会把它们当成测试执行**，真的去连夸克、
真的上传文件。

因此本仓库的所有测试命令都**显式限定目录**：

```bash
node --test test/*.test.js     # ← 这个。全程 mock，不 spawn 子进程、不上传、不触网
```

裸 `node --test` 在本仓库是**危险的**。CI 也用了限定形式
（见 `.github/workflows/ci.yml` 中的注释）。

**如果你要新增一个会真实上传的脚本**，请同时做到：

1. 给它加显著的危险提示注释（见现有两个脚本的文件头）；
2. **不要**让它匹配 `test.js` 或 `*-test.js` 命名，否则它会被
   `node --test` 意外执行；
3. 确认 `node --test test/*.test.js` 不会碰到它。

### 不要把凭据提交进来

以下内容**永远**不该出现在 commit、issue、PR 或测试快照里：

- 夸克网盘的 Cookie / token / 授权码
- 登录二维码链接
- 你的 `config.json` / `state.json`（含账号私有信息，且已被 `.gitignore` 忽略）

如果你不小心提交了，**立刻**在提交里移除并**视为凭据已泄露** —— 去夸克
账号里重新授权（使旧凭据失效），而不仅仅是删掉那行代码。

---

## 快速开始

```bash
git clone https://github.com/C3H3-AI/dsh-quark-backup.git
cd dsh-quark-backup

# 没有安装步骤 —— 本插件零依赖
node --test test/*.test.js   # 运行全部单元测试（全程 mock，不触网）
npm test                     # 同上（package.json 已限定 test/ 目录）
npm run check                # 语法检查（node --check 三个入口文件）
```

**没有 `npm install`。** 运行时不依赖任何第三方包，测试只用 Node 内置的
`node:test`。零依赖是**特性**：这个插件要在用户的 DSH 环境里长期无人值守
运行，多一个依赖就多一个供应链风险面。

### 环境要求

| 项 | 要求 |
|---|---|
| Node | 20+（CI 在 20 和 22 上跑矩阵） |
| DSH | `>=0.1.0-rc.8`（见 `package.json` 的 `dsh.engines`） |
| quarkclouddrive skill | 仅**运行插件**时需要；**跑测试不需要** |

跑测试**不需要**安装 skill、不需要授权、不需要联网。

---

## 代码约定

### 核心：依赖注入，以便完全 mock

本仓库的可测试性来自 **`QuarkDrive` 接受注入的 `exec` / `fs` / `env`**：

```
lib/quark.js   ── 夸克 CLI 封装
                  · 构造函数接受 { exec, fs, env, cwd, nodeCandidates, logger }
                  · 所有外部交互（子进程、文件系统、环境变量）都走注入的依赖
                  · 因此测试可以完全不 spawn 进程就把逻辑跑完

lib/backup.js  ── 备份管理器：目标发现、上传编排、状态
                  · discoverTargets() / collectFiles() / isDue() / sync()
                  · 依赖 QuarkDrive，因此间接也是可 mock 的

lib/index.js   ── 插件主体：调度器 + API 路由 + 真实依赖装配
```

**写新代码时的判断标准**：如果你要在 `backup.js` 里直接
`import { execFile } from 'node:child_process'` 或 `fetch(...)`，
停下来 —— 那个调用应该经过 `QuarkDrive` 的注入接口，
否则它就没法被测到。

**不要**在 `test/` 下出现 `child_process` / `spawn` / 真实网络请求。
这是本仓库的硬性红线（见 PR 模板的安全自查）。

### 环境变量：只认 `DSH_SESSION_ID` 和 `DSH_HOME`

CLI 的 `detectAgent()` 判定式是：

```js
DSH_SESSION_ID !== undefined || DSH_HOME !== undefined
```

**`DSH_SHELL` 是无效的** —— 该变量在 509KB 的 CLI 源码里根本不存在。
0.2.0 之前插件错误地注入了 `DSH_SHELL`，只是因为 `DSH_HOME` 恰好也被设置
才没暴露问题。`test/integration.test.js` 有一条回归测试专门断言
「只给 `DSH_SHELL` 不足以通过判定」。

### 不改对外行为

**默认约束：你的改动不应改变插件的对外行为。**

对外行为包括：

- `/api/quark-backup` 的请求/响应结构
- `config.json` / `state.json` 的字段名与语义
- 默认备份间隔（6 小时）、默认文件夹名（`DSH-Backup`）
- 云端目录结构与命名

想改行为？可以 —— 但要：

1. 在 PR 里**明确声明**；
2. 写进 `CHANGELOG.md` 的 `Changed` 段落；
3. 同步更新 README 与受影响的测试。

### 三个回归锚点（改这些地方前务必先看测试）

| 锚点 | 规则 | 为什么 |
|---|---|---|
| **秒传判定** | 成功**只看 `code == 0`**，绝不以 `successCount` 为准 | 秒传时 CLI 返回 `successCount: 0` 但 `code: 0`；用 `successCount` 判定会把成功的备份报成失败 |
| **环境变量** | 注入 `DSH_SESSION_ID` 或 `DSH_HOME`，**不要**依赖 `DSH_SHELL` | CLI 不读 `DSH_SHELL`（见上） |
| **结果行选取** | `_result()` 取**最后一条** `result` 行，不是第一条 | CLI 会先打印若干 `list` 行，中间过程行可能被误认成最终结果 |

### 测试怎么写

用 `node:test` + `node:assert/strict`，配合 `test/helpers.js` 提供的
mock 工具（`mockExec` / `makeDrive` / `mkdirOk` / `FAKE_NODE` 等）：

```js
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { makeDrive, mkdirOk } from './helpers.js';

describe('功能分组', () => {
  test('描述期望行为', async () => {
    const { drive, exec } = await makeDrive(QuarkDrive, {
      stdoutQueue: [mkdirOk('f')],
    });
    await drive.mkdir('name', null);
    assert.equal(exec.calls.length, 1);
  });
});
```

**新写的测试必须做过变异验证**：故意把实现改回旧写法，测试要能变红。
本仓库现有用例都是这么来的。**跑测试时以输出里的 `# pass` / `# fail 0`
为准，不要在文档里写死用例数量** —— 数量会随每次改动变化。

### 注释与语言

- 代码注释用**中文**，与现有风格一致。
- 提交信息（commit message）用**英文**，遵循
  [Conventional Commits](https://www.conventionalcommits.org/)：
  `fix:` / `feat:` / `docs:` / `refactor:` / `chore:` / `test:`。
- README 与本文档用**中文**（面向中文用户）。

---

## 提交前 checklist

复制到你的 PR 描述里逐条打勾：

- [ ] `node --test test/*.test.js` 全绿，且**新增**用例确实覆盖本次改动
- [ ] `npm run check` 通过（三个入口文件语法正确）
- [ ] **没有**在 `test/` 下引入 `child_process` / `spawn` / 真实网络请求
- [ ] **没有**让新增脚本匹配 `test.js` / `*-test.js` 命名（否则会被 `node --test` 执行）
- [ ] 确认跑测试后 `~/.dsh/quark-backup/state.json` 的 history **没有新增** `reason: "test"` 记录
- [ ] 未提交任何凭据（Cookie / token / 授权码 / 二维码链接）
- [ ] 未提交 `config.json` / `state.json` / `node_modules/` / `*.log`（见 `.gitignore`）
- [ ] 三个回归锚点未被破坏（秒传判定 / 环境变量 / 结果行选取）
- [ ] 若改了对外行为：已在 PR 中声明，并更新 README + CHANGELOG
- [ ] 未触碰 `package.json` 的 `version` 字段
- [ ] 变更单一主题 —— 一个 PR 只做一件事

---

## 提交 PR

1. 从 `master` 开一个分支：
   ```bash
   git checkout -b fix/instant-upload-count
   ```
2. 提交（英文 Conventional Commits）：
   ```bash
   git add ...
   git commit -m "fix: backfill successCount from file list on instant upload"
   ```
3. 推送到你的 fork，开 PR。
4. **CI 必须在 Node 20 与 Node 22 上都通过**（见 `.github/workflows/ci.yml`）。
   CI 会跑 `npm run check` 和 `node --test test/*.test.js`；任何一步失败，CI 就失败。
   CI 环境**没有**夸克账号也没有 skill —— 如果 CI 需要联网才能通过，
   说明测试写错了。

维护者发布版本时请见 [`docs/RELEASING.md`](docs/RELEASING.md)。

---

## 报 Bug / 提需求

请使用仓库的 issue 模板。报 bug 时尽量提供：

- DSH 版本、插件版本、Node 版本、操作系统
- quarkclouddrive skill 是否已授权
- `curl http://127.0.0.1:3080/api/quark-backup` 的返回
- 相关日志片段

**再次强调**：提交前检查你的粘贴内容里没有网盘凭据。Issue 是公开的。

---

## License

贡献即表示你同意以本项目的 [MIT License](LICENSE) 发布你的代码。
