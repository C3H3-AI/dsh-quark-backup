<!--
感谢贡献！提交前请确认 CONTRIBUTING.md 中的「提交前 checklist」。
PR 请保持单一主题：一个 PR 只做一件事。
-->

## ⚠️ 安全自查（本仓库必填）

<!--
本插件会操作真实的夸克网盘账号。请逐条确认：
-->

- [ ] 本 PR **没有** 在 `test/` 下引入 `child_process` / `spawn` / 真实网络请求
- [ ] 本 PR **没有** 提交任何凭据（Cookie、token、授权码、二维码链接）
- [ ] 本 PR **没有** 让测试触发真实上传（跑的是 `node --test test/*.test.js`，不是裸 `node --test`）
- [ ] 本 PR **没有** 让新增脚本匹配 `test.js` / `*-test.js` 命名
- [ ] 若新增了会触网的脚本，已在文件头部加显著的危险提示注释

## 变更类型

<!-- 勾选一项为主 -->

- [ ] 🐛 Bug 修复（不改对外行为，仅修复错误）
- [ ] ✨ 新功能（新增对外行为）
- [ ] ♻️ 重构（不改对外行为）
- [ ] 📝 文档
- [ ] 🔧 构建 / CI / 工具链

## 这个 PR 做了什么

## 关联 Issue

<!-- 例如 Closes #12 -->

## 对外行为是否变化？

- [ ] **无变化**（纯重构 / 文档 / 测试）
- [ ] **有变化** —— 已在下方说明，并更新了 README 与 CHANGELOG

**变更前**：

**变更后**：

## 验证方式

```bash
node --test test/*.test.js
```

```
# 粘贴测试汇总输出
# tests N
# pass N
# fail 0
```

> 跑测试**不会**触碰你的网盘。跑完可用下面这条确认没有副作用
> （数字不应增加）：
> `node -e "console.log(require(process.env.HOME+'/.dsh/quark-backup/state.json').history.length)"`

- [ ] 新增/修改的逻辑已补充单元测试，且测试**确实会因该 bug 而失败**（做过变异验证）
- [ ] 涉及 CLI 交互的改动，测试通过注入 mock `exec`/`fs`/`env` 完成，**未 spawn 真实子进程**

## 回归锚点自查

<!-- 详见 README「测试」一节的三个回归锚点 -->

- [ ] 成功判定仍**只看 `code == 0`**，未改为以 `successCount` 为准（秒传误判）
- [ ] 环境变量仍注入 `DSH_SESSION_ID` 或 `DSH_HOME`，未依赖 `DSH_SHELL`（该变量 CLI 不读）
- [ ] `_result()` 仍取**最后一条** `result` 行，未改为 `find()` 取第一条

## 自查

- [ ] 未修改 `package.json` 的 `version`（版本号在发布时统一处理，见 `docs/RELEASING.md`）
- [ ] 未提交 `config.json` / `state.json` / `node_modules/` / `*.log` 等无关文件
- [ ] 已更新 `CHANGELOG.md`（若为对外可见的改动）
- [ ] 已阅读 `CONTRIBUTING.md` 的代码约定

## 环境（可选）

| 项 | 值 |
|---|---|
| DSH 版本 | |
| Node 版本 | |
| 操作系统 | |
