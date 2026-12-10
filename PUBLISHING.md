# 发布指南 / Publishing Guide

本文件说明如何把 CLI Agent Sessions 发布到 **GitHub Releases** 与 **VS Code Marketplace**。
文档面向维护者，不需要随 VSIX 发布。

## 发布物

| 文件 | 用途 |
|---|---|
| `cli-agent-sessions-<version>.vsix` | VS Code 安装包，可上传 GitHub Release |
| `resources/icon.png` | Marketplace 图标（512×512，PNG） |
| `resources/screenshots/*.png` | README 功能截图，随 VSIX 一并打包 |
| `README.md` | GitHub 与 Marketplace 共用的中英双语说明 |
| `CHANGELOG.md` | 版本变更记录 |
| `.github/workflows/release.yml` | 打 tag 后自动构建、创建 Release，可选发布 Marketplace |

## 前置条件

1. **GitHub 仓库**：例如 `https://github.com/type-s/cli-agent-sessions`
2. **VS Code Marketplace 发布者**：在 <https://marketplace.visualstudio.com/manage> 创建，得到 Publisher ID
3. **Azure DevOps Personal Access Token（PAT）**：
   - 打开 <https://dev.azure.com> → 用户设置 → Personal access tokens
   - 新建 token，Scopes 选择 **Marketplace → Manage**
   - Organization 选择 **All accessible organizations**
   - 保存 token（只显示一次），后续作为 `VSCE_PAT`
4. 本地 Node.js ≥ 20、pnpm ≥ 9（`corepack enable pnpm`）

## 1. 补齐 package.json 发布信息

当前 `publisher` 已设置为 `thinkdream`；如更换发布者需要同步修改：

```json
{
  "publisher": "thinkdream",
  "author": "<your name>",
  "repository": {
    "type": "git",
    "url": "https://github.com/type-s/cli-agent-sessions.git"
  },
  "homepage": "https://github.com/type-s/cli-agent-sessions#readme",
  "bugs": {
    "url": "https://github.com/type-s/cli-agent-sessions/issues"
  }
}
```

扩展名已固定为 `"name": "cli-agent-sessions"`，发布后的完整扩展 ID 为
`thinkdream.cli-agent-sessions`。命令 ID（`cliAgents.*`）与设置键
（`cliAgents.*`）保持兼容，不要随品牌名一起改。

补充 `repository` 后，可以把 `package.json` 里 `package` 脚本末尾的
`--allow-missing-repository` 去掉：

```json
"package": "tsc --noEmit && node scripts/check-l10n.mjs && node esbuild.mjs && vsce package --no-dependencies"
```

同时确认：

- `displayName` 与 `description` 已包含英文和中文
- `icon` 指向 `resources/icon.png`
- `galleryBanner` 已设置
- `README.md` 是中英双语
- `CHANGELOG.md` 已更新当前版本
- README 截图位于 `resources/screenshots/`，并已提交、推送到 GitHub。`vsce` 会把 README 中的相对图片路径改写为
  `https://github.com/<owner>/<repo>/raw/HEAD/...`，未推送的图片在 Marketplace 上无法显示

## 2. 发布到 GitHub

```bash
git init
git add .
git commit -m "feat: initial CLI Agent Sessions release"
git branch -M main
git remote add origin https://github.com/type-s/cli-agent-sessions.git
git push -u origin main
```

创建版本 tag 并推送：

```bash
git tag v0.5.0
git push origin v0.5.0
```

推送 tag 后，`.github/workflows/release.yml` 会：

1. 安装 pnpm 与 Node.js
2. 执行 `pnpm install --frozen-lockfile`
3. 执行 `pnpm selftest`
4. 执行 `pnpm package`
5. 创建 GitHub Release 并附带 `.vsix`
6. 若配置了 `VSCE_PAT` secret，同时发布到 VS Code Marketplace

也可以在 GitHub 页面手动创建 Release 并上传 `.vsix`。

## 3. 发布到 VS Code Marketplace

### 3.1 本地登录

```bash
pnpm install
pnpm package
pnpm exec vsce login thinkdream
# 按提示粘贴 Azure DevOps PAT
```

> `vsce login` 保存 PAT 到本地凭据；CI 中不需要，直接传 `--pat`。

### 3.2 发布

发布刚生成的 VSIX：

```bash
pnpm exec vsce publish --packagePath cli-agent-sessions-0.5.0.vsix
```

或者让 vsce 自动递增版本并发布（会同时提交版本变更，需要干净工作区）：

```bash
pnpm exec vsce publish patch   # 0.5.0 -> 0.5.1
pnpm exec vsce publish minor
```

### 3.3 验证

- 打开 <https://marketplace.visualstudio.com/manage>
- 确认扩展状态为 **Published**
- 用 VS Code 扩展面板搜索 **CLI Agent Sessions**
- 检查 README 的中英文段落、图标、分类与版本号

## 4. 配置 GitHub Actions 自动发布

在 GitHub 仓库：

**Settings → Secrets and variables → Actions → New repository secret**

添加：

| Secret | 值 |
|---|---|
| `VSCE_PAT` | Azure DevOps Marketplace PAT |

之后每次推送 `v*` tag 都会自动创建 Release；配置了 `VSCE_PAT` 时会自动发布 Marketplace。
未配置时工作流会跳过 Marketplace 步骤，只创建 GitHub Release。

## 5. 版本发布流程

```bash
# 1. 修改代码后更新版本与 CHANGELOG
#    package.json version: 0.5.1
#    CHANGELOG.md 增加 0.5.1 条目

# 2. 本地验证
pnpm typecheck
pnpm selftest
pnpm smoke
pnpm package

# 3. 提交并打 tag
git add .
git commit -m "release: v0.5.1"
git tag v0.5.1
git push origin main --tags
```

GitHub Actions 会自动构建 `.vsix` 并创建 Release / 发布 Marketplace。

## 6. 常见问题

| 问题 | 处理 |
|---|---|
| `ERROR: Publisher 'local' not found` | 把 `package.json` 的 `publisher` 改成真实 Publisher ID |
| `ERROR: Invalid PAT` | 重新创建 PAT，Scope 勾选 **Marketplace → Manage**，Organization 选择 **All accessible organizations** |
| `Couldn't detect the repository` | 在 `package.json` 添加 `repository`，或打包时保留 `--allow-missing-repository` |
| README 里的相对链接失效 | Marketplace 不能访问仓库相对文件；公开 README 只使用外部链接或页面锚点 |
| Marketplace 截图不显示 | 截图文件尚未推送到 GitHub，或 `repository` 配置与实际仓库不一致；确认 `raw/HEAD/resources/screenshots/*.png` 可访问 |
| 图标不显示 | 确认 `package.json` 的 `icon` 指向 128×128 以上 PNG，且文件未被打包忽略 |
| UI 语言如何切换 | 自动跟随 VS Code 显示语言；内置 English / 简体中文（zh-cn），其他语言回退英文。切换语言后重载窗口生效 |
| 视图右上角按钮重复（两个 +、搜索、刷新） | 同时安装了旧 ID 与新 ID 的扩展；卸载旧 ID 或删除其扩展目录后重载窗口 |
| Codex 会话为空 | 本机尚未使用过 Codex，或扩展宿主不支持 `node:sqlite` 且没有 rollout 文件 |

## 7. 本地发布产物检查

```bash
pnpm package
```

确认 VSIX 至少包含：

```
extension/
├─ package.json
├─ readme.md
├─ changelog.md
├─ LICENSE.txt
├─ THIRD_PARTY_NOTICES.md
├─ dist/extension.js
└─ resources/
   ├─ cli-agents.svg
   └─ icon.png
```

`pnpm package` 会自动执行 TypeScript 检查并打包；不会上传任何东西。
