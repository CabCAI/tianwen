# 田问 · GitHub Pages 公开只读版

这个目录可以直接作为一个 GitHub 仓库上传。它包含：

- 静态网站：检索、地区筛选、原文阅读、朗读、字号、高对比、小程序自动登记；
- `scripts/update_live.py`：抓取农业农村部、中央气象台官方数据；
- `.github/workflows/update-and-deploy.yml`：每 20 分钟抓取一次并部署 Pages；
- `.nojekyll`：关闭 GitHub Pages 的 Jekyll 处理。

## 一、发布步骤

1. 新建一个 **Public** 仓库，例如 `tianwen`。
2. 把本目录（`D:\practice\github-pages`）里的**所有内容**上传到仓库根目录，包括隐藏目录 `.github`。如果网页上传时看不到 `.github`，请用 GitHub Desktop，或在 GitHub 网页手动新建 `.github/workflows/update-and-deploy.yml` 并粘贴本目录同名文件内容。
3. 打开仓库 **Settings → Actions → General**，确认 Workflow permissions 允许 **Read and write permissions**。
4. 打开 **Settings → Pages**：
   - Build and deployment → Source 选择 **GitHub Actions**；
   - 不需要选择 “Deploy from a branch”。
5. 打开 **Actions → Update official data and deploy Pages → Run workflow**，手动运行一次。
6. 运行成功后，访问：
   例如你的用户名是 `zhangsan`，仓库名是 `tianwen`：
   ```text
   https://zhangsan.github.io/tianwen/
   ```
   把 `zhangsan` 和 `tianwen` 换成你自己的 GitHub 用户名和仓库名。
   如果仓库名是 `zhangsan.github.io`，地址就是 `https://zhangsan.github.io/`。

> `<你的用户名>`、`<仓库名>` 只是占位符，不能原样输入浏览器。

## 二、链接打不开怎么排查

先看浏览器具体报错：

| 浏览器提示 | 常见原因 | 处理 |
|---|---|---|
| `找不到服务器` / `DNS_PROBE_FINISHED_NXDOMAIN` | 用户名拼错，或 Pages 根本未开启 | 检查 `https://github.com/你的用户名` 是否存在；不要输入占位符 |
| `There isn't a GitHub Pages site here` / 404 | 仓库没开 Pages，或路径里的仓库名不对 | Settings → Pages，确认 Source 和仓库名 |
| `404 File not found` | `index.html` 不在仓库根目录 | 必须是根目录的 `index.html`，不能是 `github-pages/index.html` |
| Actions 里是红叉 | 部署工作流失败，没有产物 | 打开 Actions 最新运行，看失败步骤 |
| 页面能开但没样式/数据 | 上传层级不对 | 仓库根目录应直接有 `assets`、`core`、`data` |

### 最常见的上传错误

**不要**把 `github-pages` 这个文件夹整个拖进仓库，导致仓库变成：

```text
仓库根/
└─ github-pages/
   └─ index.html
```

这样访问 `/仓库名/` 会 404。正确做法是打开 `D:\practice\github-pages`，把**里面的内容**上传到仓库根目录：

```text
仓库根/
├─ index.html
├─ assets/
├─ core/
├─ data/
├─ .github/
└─ ...
```

如果已经多套了一层 `github-pages` 文件夹，把里面的文件全部移到仓库根目录，或把仓库名改成 `github-pages` 后访问 `https://用户名.github.io/github-pages/`。

### 还必须确认

1. 仓库是 **Public**；免费 GitHub Pages 不支持私有仓库发布。
2. Settings → Pages 里显示的 “Your site is live at …” 才是最终地址，优先复制它。
3. 第一次部署可能要等 1–5 分钟；改完文件后强制刷新（Ctrl+F5）。
4. 仓库默认分支不是 `main` 时，工作流的 `branches: [main]` 要改成实际分支。
5. Actions 运行成功后，`deploy` 步骤应为绿色；只跑了 `update` 不算完成。

## 三、20 分钟更新是怎么工作的

工作流 `update-and-deploy.yml`：

- `schedule: cron: "*/20 * * * *"`：每 20 分钟触发；
- 运行 `scripts/update_live.py`：
  - 抓取中央气象台预警列表与详情；
  - 抓取农业农村部动态与文章正文；
  - 合并进 `data/live.json`；
- 如果 `live.json` 有变化，自动 commit 并 push（提交信息带 `[skip ci]`，避免循环触发）；
- 然后由 `actions/deploy-pages` 把静态文件发布到 Pages。

也可以随时在 Actions 页面手动运行，不必等定时任务。

## 四、重要限制

- GitHub Actions 的定时任务**不保证精确到分钟**，高峰期可能延迟，甚至跳过某次；下一次会继续。
- GitHub 的服务器在海外，访问中国官方站点可能超时。失败时脚本会保留上一次 `live.json`，不会清空或编造数据；失败原因会写在 Actions 日志和 Job Summary。
- 这是**静态只读版**：
  - 没有 `/api/refresh`、`/api/fetch`、`/api/library`；
  - “立即更新”按钮被替换成“GitHub Pages · 自动更新”标识；
  - 网页抓取不可用；
  - 小程序自动登记、自定义来源增删保存在访问者自己的浏览器 `localStorage`，不会上传，也不会多人共享。`data/custom-library.json` 已被 `.gitignore` 排除，避免把本机个人来源误传到公开仓库。
- 如果仓库默认分支不是 `main`，请同步修改 `.github/workflows/update-and-deploy.yml` 里的 `branches: [main]`。
- 如果默认分支启用了保护规则，`tianwen-bot` 的自动提交可能被拒绝；需要允许 Actions 写入，或改成只部署当前提交（不再提交数据）。
- GitHub Pages 在中国大陆部分网络可能较慢或无法访问，分享前建议实际测试。需要国内稳定访问时，换国内静态托管/CDN，但自定义域名通常涉及备案。

## 五、本地修改后如何同步

网站的源文件仍在 `D:\practice\web`。修改后在本机运行：

```powershell
powershell -ExecutionPolicy Bypass -File D:\practice\tools\sync_github_pages.ps1
```

该脚本会把 `web` 的静态文件同步到 `github-pages`，并保留 `.github`、`scripts`、`README.md` 和 `.nojekyll`。

## 六、手动更新一次数据

```powershell
python D:\practice\github-pages\scripts\update_live.py
```

脚本只使用 Python 标准库；不需要安装第三方包。

## 七、数据来源

- 农业农村部：<https://www.moa.gov.cn/xw/zwdt/>
- 中央气象台：<https://www.nmc.cn/publish/alarm.html>
- 行政区划：<https://github.com/modood/Administrative-divisions-of-China>
- 小程序目录：`data/miniprograms.json`

原文版权归原发布机构所有；页面保留来源链接。
