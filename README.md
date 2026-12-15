# SnailJob for DBX

在 DBX 工作台、内置 AI 和外部 MCP 中管理 SnailJob。支持 SnailJob 开源版 1.9.0 和 2.0.2，当前安装包适用于 Windows x64。

![DBX 中的 SnailJob 调度工作台](docs/workbench.png)

[查看同一工作流的深色主题](docs/workbench-dark.png)

## 安装与升级

1. 从旧版升级时，先在 DBX 连接树右键关闭正在使用的 SnailJob 连接。DBX 会阻止更新仍有活动连接的插件。
2. 安装未签名候选包时，在插件中心开启「允许安装未签名开发包」，选择 `local.snailjob-0.2.2-windows-x64.dbxp` 安装。自行构建的包位于 `dist/` 目录。发布者为 `wuyunkang`，插件 ID 为 `local.snailjob`，升级后可直接打开原来的连接。
3. 首次连接填写 Web 控制台的协议、主机、端口、路径和登录账号。默认路径为 `/snail-job`，部署在根路径时填写 `/`。填写网页使用的原始密码。可预设默认命名空间，也可启用 DBX 的只读连接。

从发布者为 `local` 的开发包切换到官方商店签名版时，DBX 可能提示安装来源变更。请核对官方商店来源和新发布者 `wuyunkang` 后再确认升级。

## 工作台

| 页面 | 常用操作 |
| --- | --- |
| 调度任务 | 按组、名称和状态查询，新建、编辑、复制、启停、触发或删除任务，选择已注册执行器，预览 Cron 和导入导出 JSON |
| 执行记录 | 按任务和状态定位批次，查看子任务树、返回值及实时日志，停止或重试批次 |
| 工作流 | 在画布选择节点，编辑任务、判断分支、合流与后置回调任务。支持定义导入导出和调度。点击运行图中的节点查看日志、停止或重试 |
| 重试管理 | 编辑场景、策略与回调，按业务 ID 查看待处理记录、执行记录与死信，手动触发、停止或批量回滚 |
| 运行监控 | 查看执行趋势、在线节点及消费分桶，调整客户端节点状态和标签 |
| 告警管理 | 管理告警规则、接收人和通知渠道，配置阈值、限流与接收人关联 |

顶部切换命名空间和分组，各页记住当前环境的筛选和页码。任务与重试日志按具体执行项读取，关闭日志或切换环境会释放订阅。账号、角色和环境配置由 SnailJob 原控制台管理。

### 版本差异

- 2.0.2 支持任务和工作流的业务 ID。该版本的原生导入可能更新已有定义，1.9.0 的原生导入会新增。工作台提供导入确认。版本无法识别时采用两版共有的功能。
- 旧控制台导出的指定时间任务有时只保存毫秒值。导入预览会要求选择源服务器时区，MCP 对应参数为 `sourceTimeZone`。普通 JSON 文件可直接预览。
- 流程编辑沿用控制台的分支和合流结构，保存时带回原有节点字段及工作流上下文。服务端保存新版本时会重新分配节点 ID。两版的后置回调通过关联执行器任务运行。
- 在部分 PostgreSQL 部署中，上游按分组读取重试趋势会报错。此时使用本组执行记录按时间和状态汇总，图表及 MCP 响应标明统计来源。
- 通知渠道的密钥在工作台录入。MCP 使用接收人 ID 管理规则。导出的接收人清单经过脱敏，迁移渠道凭据时须重新录入。

## 在 DBX MCP 中使用

在 DBX 的 MCP 设置中授权连接、命名空间及所需插件工具，刷新客户端的工具列表。使用内置 AI 时，在插件中心开启内置 AI 工具，并将打开的 SnailJob 连接附加到对话。插件直接向 DBX 注册 64 个工具，外部名称前缀为 `dbx_snailjob__`。按需加载模式可从宿主的插件工具目录发现工具。[DBX 插件开发规范](https://dbxio.com/cn/docs/plugin-development)

| 示例需求 | 可用工具 |
| --- | --- |
| 查询某个任务最近一次运行失败的原因 | `list_jobs` → `list_runs` → `list_tasks` → `read_job_log` |
| 读取工作流，保存修改后查看某个节点的执行项 | `get_workflow`、`save_workflow`、`list_workflow_runs`、`list_workflow_node_tasks` |
| 按业务 ID 查找重试并回滚选定死信 | `list_retries`、`list_dead_letters`、`rollback_dead_letters` |
| 检查失败趋势和告警投递配置 | `get_monitor_trends`、`list_alert_rules`、`list_alert_recipients` |

用 `dbx_connection` 选择宿主连接、`namespaceId` 指定环境。任务、节点、执行项等长 ID 使用十进制字符串。按用户授权选择读取、写入或完全访问。写操作还要求可写连接以及针对本次操作的 `confirmed: true`。日志单次读取有超时和条数上限，按返回结果分段查看。工具和访问级别的完整对应关系见 [插件清单](manifest.json)。

## 开发与验收

需要 Node.js 22.13+、Go 1.23+。工作台使用 HTML、CSS、JavaScript，Go sidecar 复用 DBX Go SDK。

```sh
npm ci
npm test
npm run dev
npm run package
npm run test:mcp
```

`test:mcp` 使用安装包、真实 `dbx-mcp` 和独立临时配置，验证工具发现、连接绑定、长 ID 及只读拒绝。可通过 `DBX_MCP_BIN` 指定宿主可执行文件。

真实写入验收需在本机隔离环境注册测试执行器 `DBXAcceptance`。提供 `SNAIL_BASE_PORT`、`SNAIL_USER`、`SNAIL_PASSWORD_FILE` 和 `SNAIL_GROUP` 后，设置 `SNAIL_MCP_ACCEPTANCE=1` 再运行 `npm run test:mcp`，会创建临时任务、编辑、触发、回查和清理。工作流实链路用例见 [工作流验收脚本](tests/workflows-live.mjs)。

开发时参考了 [社区 XXL-JOB 插件](https://github.com/caichangqing1120/dbx-plugin-xxl-job)、[SnailJob 1.9.0 控制台源码](https://github.com/aizuda/snail-job/tree/vsj1.9.0/snail-job-server-interface/snail-job-server-web) 和 [2.0.2 控制台源码](https://github.com/aizuda/snail-job/tree/vsj2.0.2/snail-job-server-interface/snail-job-server-web)。

仓库配置了多平台 CI 与发布工作流：`.github/workflows/ci.yml` 会在推送至 `main`、PR 及手动触发时在 Linux、macOS 和 Windows 上运行 `npm test` 与 `npm run package`；`.github/workflows/plugin-release.yml` 会在发布 GitHub Release 时（或通过 `workflow_dispatch` 在已有 tag 上手动触发）调用 `t8y2/dbx` 官方可复用发布工作流，自动构建并上传 `linux-x64`、`linux-arm64`、`darwin-x64`、`darwin-arm64` 与 `windows-x64` 五个平台的 `.dbxp` 候选包及 `release-candidates.json`。

## 许可证

本插件采用 [MIT 许可证](LICENSE)。安装包随附项目许可证和[第三方组件的许可声明](licenses/)。
