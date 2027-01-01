# Bambao Web 服务端

从 Release 下载 `bambao-web.tar.gz`，不要选 GitHub 自动生成的 Source code。若从 Actions 下载，先解开外层 ZIP。
需要 Node.js ≥ 22.19（推荐 24）和 pnpm 10.24.0。首次安装需要联网，Web 界面已构建好。

```bash
tar -xzf bambao-web.tar.gz
cd bambao-web
pnpm install --frozen-lockfile
export BAMBAO_HOME="$HOME/bambao-data" BAMBAO_CWD="$HOME/bambao-workspace"
mkdir -p "$BAMBAO_CWD"
node apps/server/src/main.ts
```

打开 <http://127.0.0.1:7420>，可用 `/api/health` 检查服务。

- `BAMBAO_HOST`、`BAMBAO_PORT`：默认 `127.0.0.1`、`7420`。监听 `0.0.0.0` 等非回环地址时，启动前必须设置独立的 `BAMBAO_TOKEN`（至少 16 个字符的随机串），用令牌登录。公网访问请使用支持 WebSocket 的 HTTPS 反向代理。
- `BAMBAO_HOME` 是持久数据目录，`BAMBAO_CWD` 是 Agent 工作目录。都放在安装目录外；已有部署请沿用原来的路径和环境变量。
- 如使用应用自带的局域网或隧道访问，请先在本机「设置 → 网络访问」更改初始密码。登录密码不能替代 `BAMBAO_TOKEN`。

## 更新

- **压缩包**：在「设置 → 通用 → 服务端更新」检查和下载新版，手动换版。包里没有 `.git`，设置 `BAMBAO_SELF_UPDATE=1` 也不会自动安装。备份数据，在新目录解压新版并重新安装依赖，停止旧进程后用相同配置启动新版。
- **Git 自更新**：用 `git clone --branch fork-web https://github.com/J-thinker/Bambao.git` 克隆，进入仓库执行 `pnpm install --frozen-lockfile` 和 `pnpm --filter @bambao/web build`。设置 `BAMBAO_SELF_UPDATE=1`，不要设置 `BAMBAO_UPDATE_COMMAND`，用上面的命令启动。保持工作树干净；应用内更新会从 `fork-web` 快进、安装依赖、重建 Web 后退出，需由进程管理器自动重启（如 systemd 的 `Restart=always`）。
