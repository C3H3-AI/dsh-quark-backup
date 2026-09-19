# 发布流程 · dsh-quark-backup

本文档面向**维护者**，说明如何发布一个新版本。

> 想贡献代码请看 [CONTRIBUTING.md](../CONTRIBUTING.md)。

---

## 当前发布状态

| 项 | 值 |
|---|---|
| 已发布版本 | `0.2.0`（git 仓库） |
| **npm 上是否存在** | ❌ **否** —— `npm view dsh-quark-backup` 返回 404（核对于 2026-09-19） |
| git tag | 无（历史版本未打 tag） |
| 分发方式 | `dsh plugin --profile web add <本地路径或 git url>` |

> ⚠️ **README 与 npm 不一致，发布前需修正**
>
> `README.md` 顶部有一枚 npm 徽章，安装一节写着
> `dsh plugin --profile web add dsh-quark-backup@latest`。
> 但该包**目前并不在 npm 上**（404）。在首次 `npm publish` 之前，
> 这两处都会把用户引到一个不存在的包。
>
> **两种处理方式，二选一：**
> - 走「路径 B」把它真正发布到 npm（推荐，README 无需改动）；
> - 或暂时把徽章与 `@latest` 安装命令改成 git 安装（见「路径 A」）。

---

## 版本号规则（SemVer）

格式 `MAJOR.MINOR.PATCH`，遵循 [语义化版本](https://semver.org/lang/zh-CN/)：

| 场景 | 递增位 | 示例 |
|---|---|---|
| 修复 bug，对外行为不变 | `PATCH` | `0.2.0` → `0.2.1` |
| 新增向后兼容的功能 | `MINOR` | `0.2.0` → `0.3.0` |
| 破坏性变更（配置字段改名、API 结构变化、云端目录结构变化） | `MAJOR` | `0.2.0` → `1.0.0` |

### 关于本项目 `0.x` 阶段的约定

当前主版本号是 `0`，API 尚未稳定。按 SemVer 规范，`0.x` 的 `MINOR` 位
可以承载破坏性变更。**但本仓库自加更严格的约束**：

> **只要可能，就优先把破坏性变更放在 `MINOR` 位，并在 CHANGELOG 中明确标注
> "Breaking"，同时给出迁移说明。** 不要因为「反正是 0.x」就悄悄改行为。

**对本插件尤其重要**：用户是靠它做数据容灾的。一个静默的行为变更
（比如备份间隔单位从「小时」变成「分钟」，或云端目录结构变了）
可能让用户以为备份正常、实际上没备 —— 这类变更必须大写特写。

**`1.0.0` 的含义**：配置格式、`/api/quark-backup` 响应结构、
云端目录命名承诺稳定。

### 版本号的唯一来源

`package.json` 的 `version` 字段是**唯一权威**。CHANGELOG 的标题、
git tag 名必须与之一致。

---

## 发布前 checklist

按顺序执行，**不要跳步**。

### 0. 🔒 安全复查（本仓库特有，先做这一步）

因为本插件会接触用户的网盘账号，发布前必须确认**没有凭据被提交**：

```bash
# 扫描仓库历史与工作区中的可疑凭据
git log --all -p | grep -iE "cookie|token|authorization|refresh_token" | head

# 确认这两个文件从未进入版本控制（应无输出）
git log --all --oneline -- config.json state.json

# 确认工作区干净，没有意外的未跟踪文件
git status --short --untracked-files=all
```

- [ ] 未发现任何凭据
- [ ] `config.json` / `state.json` 从未被提交
- [ ] 临时脚本、测试输出、`.bak` 文件未混入

> 若发现凭据**曾经**被提交：先撤销夸克授权使旧凭据失效，
> 再考虑是否需要用 `git filter-repo` 清理历史。
> 仅删除文件**不能**让凭据从历史中消失。

### 1. 确认 CI 全绿

```bash
git checkout master && git pull
```

打开 GitHub 的 Actions 页面，确认最新一次 CI 在 **Node 20 与 Node 22
上都通过**。CI 会在 `npm run check` 或 `node --test test/*.test.js` 失败时变红。

> CI 环境**没有**夸克账号，也**没有** quarkclouddrive skill。
> 这是刻意的：如果测试需要联网或真实凭据才能通过，说明测试写错了。
>
> CI **必须**使用限定形式 `node --test test/*.test.js`。裸的 `node --test`
> 会把 `scripts/test.js`（匹配 `**/test.js`）和 `scripts/sync-test.js`
> （匹配 `**/*-test.js`）当成测试执行，真的去连夸克并上传文件。
> 详见 `.github/workflows/ci.yml` 中的注释。

### 2. 本地复跑测试

```bash
cd dsh-quark-backup
npm run check                # 语法检查
node --test test/*.test.js   # 单元测试（全程 mock）
```

> ❗ **不要跑裸的 `node --test`**，也**不要**跑 `scripts/test.js` 或
> `scripts/sync-test.js` —— 它们会**真实连接夸克并上传文件到你的网盘**。
> 发布流程不包含这两个脚本。
>
> **跑完测试后请核对没有副作用**：
>
> ```bash
> node -e "console.log(require(process.env.HOME+'/.dsh/quark-backup/state.json').history.length)"
> ```
>
> 这个数字**不应**因跑测试而增加。若增加了，说明有测试泄漏了真实调用。

### 3. 更新 CHANGELOG.md

在文件顶部新增一段：

```markdown
## [0.2.1] - 2026-09-20

### Fixed
- 描述这个修复。（附 issue 编号，如 `(#42)`）
```

段落用 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.0.0/) 的分类：
`Added` / `Changed` / `Deprecated` / `Removed` / `Fixed` / `Security`。

日期用 `YYYY-MM-DD`。

### 4. 更新 README

- [ ] **不要**在文档里写死用例数量。README「测试」一节当前写着「51 个」，
      早已与实际不符（实际数量见 `node --test test/*.test.js` 的输出）。
      建议改为不写数量，或改成「以测试输出为准」
- [ ] 配置字段表（若有新增字段）
- [ ] 故障排查表（若修复的是某个已知现象）
- [ ] 「测试」一节的三个回归锚点（若相关逻辑有变）
- [ ] npm 徽章与安装命令（见上方「当前发布状态」的警告）

### 5. 检查 `files` 白名单

```json
"files": ["lib", "cordis.patch.yml", "README.md", "LICENSE", "CHANGELOG.md"]
```

注意 `test/` **不在**白名单里（boot-wake 包含 `test/`，本插件不包含）。
这是有意的：本插件的测试内含较多 mock 细节，无需随包分发。

- [ ] 新增的顶层文件若需要随包分发，记得加进来
- [ ] `CONTRIBUTING.md` 与 `docs/` **有意不**随 npm 包分发
- [ ] **确认 `scripts/` 不在白名单里** —— 它们会真实上传，
      不该被分发到用户环境中被误触

用 `npm pack --dry-run` 预览：

```bash
npm pack --dry-run
```

确认没有 `config.json`、`state.json`、`scripts/`、`node_modules/` 混进去。

### 6. 提升版本号

```bash
npm version patch --no-git-tag-version   # 或 minor / major
```

> 用 `--no-git-tag-version`：本仓库**刻意**不用 `npm version` 自动打 tag，
> 因为打 tag 是发布流程的最后一步。

确认 `package.json` 的 `version` 与 CHANGELOG 标题一致。

### 7. 提交并推送

```bash
git add package.json CHANGELOG.md README.md
git commit -m "chore(release): v0.2.1"
git push origin master
```

等 CI 在 master 上再次变绿。

### 8. 打 tag 并推送

```bash
git tag -a v0.2.1 -m "v0.2.1"
git push origin v0.2.1
```

Tag 名**必须**带 `v` 前缀且与 `package.json` 的 version 一致。

### 9. 创建 GitHub Release

- 标题：`v0.2.1`
- 正文：直接复制 CHANGELOG 中该版本的内容
- **建议**：在 Release 正文里提醒用户，升级后检查
  `curl http://127.0.0.1:3080/api/quark-backup` 确认调度正常

---

## 路径 A：发布到 GitHub（常规）

即上面的完整 checklist。这是本项目当前的**默认发布方式**。

用户安装：

```bash
dsh plugin --profile web add https://github.com/C3H3-AI/dsh-quark-backup
# 或克隆到本地后
dsh plugin --profile web add /path/to/dsh-quark-backup
```

若短期内不打算发布 npm，请把 README 的 npm 徽章与
`@latest` 安装命令改为上面这种形式。

---

## 路径 B：首次发布到 npm（尚未执行）

> ⚠️ 截至 2026-09-19，**`dsh-quark-backup` 尚未发布到 npm**。

### B.1 前置检查

```bash
# 确认包名在 npm 上仍可用（应返回 404）
npm view dsh-quark-backup

# 确认已登录
npm whoami
```

若 `npm view` 不再返回 404，说明包名已被他人占用 —— **停止**，
改名（例如加 scope：`@c3h3/dsh-quark-backup`），并同步更新
`package.json` 的 `name`、README 的徽章与安装命令。

### B.2 补全 package.json 元数据

- [x] `name` / `version` / `description`
- [x] `license`（MIT）
- [x] `repository` / `homepage` / `bugs`
- [ ] `author` —— 建议补成 `"C3H3-AI"` 或带邮箱的完整形式

### B.3 干跑

```bash
npm pack --dry-run     # 检查内容（重点：无 scripts/、无 config.json）
npm publish --dry-run  # 检查发布配置
```

### B.4 发布

```bash
npm publish --access public
```

### B.5 验证

```bash
npm view dsh-quark-backup version
```

### B.6 后续版本

沿用「发布前 checklist」，在打完 tag 后追加 `npm publish`。

**注意顺序**：先 `git tag` + push，再 `npm publish`。
若 npm 发布失败，源码侧仍是干净可重试的。

**发布后**：README 的 `@latest` 安装命令从此刻起才真正可用，
请确认没有遗留「尚未发布」的说明性文字。

---

## 回滚

### 若刚发布就发现严重问题

**npm 包**

```bash
npm unpublish dsh-quark-backup@0.2.1   # 72 小时内
```

超时后只能发修复版（`0.2.2`）。**优先发新版本而不是撤销**。

**git tag**

```bash
git tag -d v0.2.1
git push origin :refs/tags/v0.2.1
```

若已创建 GitHub Release，需先在 GitHub 上删除 Release。

### 若发现的是数据安全问题

如果某个版本存在**破坏用户数据**的风险（误删云端文件、把备份写到
错误目录等），处理方式与普通 bug 不同：

1. **立即**在 README 顶部与 GitHub Release 中加醒目警告；
2. 发布修复版，并在 CHANGELOG 的 `Security` 段落说明影响范围；
3. 告知用户如何核对云端数据完整性（`curl -X POST .../api/quark-backup
   -d '{"action":"cloud-list"}'`）；
4. 若确已删除用户数据，考虑 `npm unpublish` —— 这是少数值得撤销的场景。

---

## 版本历史

| 版本 | 日期 | npm | 要点 |
|---|---|---|---|
| 0.2.0 | 2026-09-19 | ❌ | 修复环境变量注入（`DSH_SHELL` 无效）、结果行选取、秒传计数；补充单元测试 |
| 0.1.1 | 2026-09-14 | ❌ | 首次发布 |
