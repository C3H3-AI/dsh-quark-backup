---
name: Bug report
about: 报告 dsh-quark-backup 的缺陷（找不到 skill、上传失败、秒传误判等）
title: '[Bug] '
labels: bug
assignees: ''
---

<!--
⚠️ 安全提醒
本 issue 会被公开索引。提交前请务必：
  · 不要粘贴夸克网盘的 Cookie、token、授权码或登录二维码链接；
  · 不要粘贴你的完整本地路径中的用户名（可用 ~ 代替 /home/xxx）；
  · config.json 中的 rootFid 属于账号私有信息，可保留但请知悉其会被公开。

提交前请先确认：
1. 已阅读 README 的「故障排查」一节；
2. quarkclouddrive skill 已安装且授权未过期。
-->

## 环境

| 项 | 值 |
|---|---|
| DSH 版本 | <!-- `dsh --version`，或 Web 界面「关于」 --> |
| 插件版本 | <!-- package.json 的 version，例如 0.2.0 --> |
| quarkclouddrive skill 版本 | <!-- 若可知 --> |
| 授权状态 | <!-- 已授权 / 不确定 / 最近重新授权过 --> |
| 操作系统 | <!-- 例如 Deepin 23 / Ubuntu 24.04 --> |
| Node 版本 | <!-- `node --version` --> |
| DSH 运行方式 | <!-- 交互式 shell / systemd 服务 --> |

## 现象

**实际行为**：

**期望行为**：

## 复现步骤

1.
2.
3.

## 关键信息：是哪一类问题？

- [ ] 找不到 quarkclouddrive skill（`resolveSkillDir` 失败）
- [ ] 环境识别失败（`无法识别当前 Agent 环境`）
- [ ] CLI 返回非 JSON / 解析失败（NDJSON 行解析）
- [ ] 上传结果判定错误（成功被报成失败，或反之）
- [ ] 秒传（instant）场景异常
- [ ] 调度器未按时触发 / `isDue` 判定异常
- [ ] 其他：

## 状态输出

<!-- 粘贴 `curl http://127.0.0.1:3080/api/quark-backup` 的返回 -->

```json

```

<!-- 连通性自检（若可执行）： -->

```bash
# 注意：这只测试能否找到并调用 CLI，不会上传任何文件
curl -X POST http://127.0.0.1:3080/api/quark-backup \
  -H "Content-Type: application/json" -d '{"action":"ping"}'
```

```
# 粘贴输出
```

## 日志

<!--
DSH 日志中与 quark-backup / quark-drive 相关的部分。
若为解析类问题，请附上脱敏后的原始 CLI 输出（每行一个 JSON）。
-->

```

```

## 补充信息

- [ ] 我已确认 **没有** 在提交内容中包含任何网盘凭据（Cookie / token / 授权码）
- [ ] 问题在重启 DSH 后依旧复现
- [ ] `uploaded` 为 0 但 `instant: true` ——（这是**正常行为**，见 README，**不是 bug**）
