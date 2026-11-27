# 节点下载测速

将以下片段合并到 Mihomo 的订阅模板或持久覆写里。把代理组加入现有的 `proxy-groups` 列表，把测速规则插到现有 `rules` 列表的最前面。更新订阅后使用规则模式。

```yaml
proxy-groups:
  - name: Zashboard-Download-Test
    type: select
    hidden: true
    include-all: true
    default-selected: DIRECT
    proxies: [DIRECT]

rules:
  - DOMAIN,speed.cloudflare.com,Zashboard-Download-Test
```

打开面板的浏览器需要通过同一个 Mihomo 访问公网。测速时，每个下载样本只在控制器确认连接经过目标节点后保存。批量测试按节点串行执行。每个节点的下载体上限为 1 GB，包含预热。

测试期间将 `speed.cloudflare.com` 专用于面板测速。面板会检查这个域名的现有连接，并在切换节点前关闭已确认属于本轮测试的连接，以便后续请求建立新连接。

## 更新 fork 面板

将下面的地址（替换仓库所有者）配置为 `external-ui-url`。fork 的工作流会为 `codex/node-download-test` 分支上每个通过检查的提交发布一个带提交号的 Release，并将它设为最新版本。

```yaml
external-ui-url: https://github.com/YOUR-USERNAME/zashboard/releases/latest/download/dist.zip
```

同步作者时，把 `main` 快进到 `upstream/main`，再合入 `codex/node-download-test` 并推送这个分支。工作流完成后，在 Mihomo 中更新面板即可。
