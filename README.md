# QQ 农场助手（个人增强版）

> 基于原作者 [liyangpengs/qq-farm-bot](https://github.com/liyangpengs/qq-farm-bot) 二次开发。
>
> **出处与停更说明**：原作者已于 **2026-11-25 19:41:48（北京时间）** 在原仓库 README 公告「停更了」。
> 原仓库最后一次功能提交为 `678e4b1`（2026-11-24），最后一次 README 提交为 `5049f69`（2026-11-25）。
> 本仓库不是原作者官方仓库，后续改动由 GitHub 用户 `635624088` 维护；原始项目的版权与贡献归原作者及原项目贡献者所有。

---

## 这个版本更新了什么

本仓库以原项目 `master` 分支为基线，保留了原项目的全部游戏协议、资源和 Web 面板，重点补上了「多租户分发 / 授权 / 掉线自愈 / 登录修复 / 白标」这几块能力。

| 模块 | 本次更新 |
| --- | --- |
| **多租户授权** | 新增 Ed25519 离线签名兑换码（`FARM-...`），到期后自动只读降级；到期时间以签名载荷为准，本地改文件无效；授权码内可签农场账号数量上限（默认 3，0 为不限）。 |
| **授权管理 API / UI** | 新增 `/api/license/status`、`/api/license/redeem`；前端新增授权横幅、兑换页与授权状态 store。 |
| **账号配额** | 新增 `POST /api/accounts` 配额守卫，超限返回 `ACCOUNT_LIMIT_REACHED`；只拦新增，编辑/重新登录/删除不受影响。 |
| **QQ 扫码登录** | 新增 NapCat OpenAuth 插件直连取码；修复工作流锁占用、旧二维码无法替换、登录态被误注销等问题；扫码超时/网络错误统一为中文提示。 |
| **微信登录与自愈** | 修复 `loginBuffer`（免扫码票据）在新增账号分支未落盘的问题；Cookie 按域隔离；补齐 `refreshtoken`；二维码任务 TTL 由 110s 提升到 300s。 |
| **应用宝设备身份** | 参考 YYB v0.3.22，补上设备 GUID 生成 / WebSocket 登记 / callback `guid`、`qimei36` Cookie 与官方 UA，并持久化到账号，用于修复微信回调 `403 -107`。 |
| **掉线自动重连** | 新增自动重连服务：QQ 优先 NapCat 免扫码换码，微信优先复用 loginBuffer；心跳超时、握手 400、场景丢失等可自愈场景自动换码并重启 Worker；`account_kicked` 等风控场景不自动处理。 |
| **推送增强** | 新增 PushPlus `html` 模板直接推送登录二维码图片；内容超限时自动降级为远程图片地址；统一各渠道成功码判定。 |
| **白标（租户隐藏出处）** | 运行时注入 `window.__FARM_BRANDING__`，租户实例隐藏版本号与 GitHub 地址，主实例不受影响；可用 `FARM_BRANDING_MODE=hidden|full` 显式控制。 |
| **Web 面板修复** | 账号弹窗、侧边栏、登录页、设置页、Dashboard、好友/牧场面板与运行日志卡片适配上述后端能力。 |
| **农场 / 好友 / 牧场策略** | 修正多处自动化策略、土地分析、好友 GID、宠物同步、神秘商人自动处理与网络请求细节。 |

完整文件级清单见 [CHANGELOG.md](CHANGELOG.md)。

---

## 与原项目的关系

- 代码基线：原仓库 `master` 分支，提交 `5049f69f98cecccd15569b5ff7112b08b1244b1b`。
- 本仓库是 **fork**，原项目的图片、协议配置、WASM、文档等资源保持原样；只覆盖/新增了变更清单中列出的文本文件。
- 原项目 README 中「Web 面板只保留一个超级管理员、不提供租户隔离」的描述，在本版本中已被多租户与授权实现取代。
- 原项目未附带明确 LICENSE 文件；使用时请同时遵守原作者及原仓库贡献者的授权约定。

---

## 快速开始

```bash
pnpm install
pnpm build
# 开发模式
pnpm dev
```

也可以使用仓库自带的 Docker 配置：

```bash
docker compose up -d --build
```

默认 Web 面板端口为 `3007`，首次启动的默认管理员为 `admin` / `admin`。对外部署后请立即修改密码，不要把未加防护的管理端口直接暴露到公网。

---

## 授权模式（可选）

主实例默认不启用授权，行为与原项目一致。要给他人分发独立实例时：

```bash
# 仅发行方执行，私钥绝不进镜像、绝不提交到仓库
node tools/license-issuer.js init
node tools/license-issuer.js issue --days 30 --max-accounts 3 --sub "客户名"
node tools/license-issuer.js status
```

租户实例环境变量：

```dotenv
FARM_LICENSE_MODE=enabled
FARM_LICENSE_PUBLIC_KEY=<Ed25519 公钥 base64>
FARM_BRANDING_MODE=hidden
```

规则要点：

- 到期后：GET 只读放行，POST/PUT/DELETE/PATCH 返回 `LICENSE_EXPIRED`；正在运行的 Worker 会被停掉。
- 续期：重新签发并写入新码后，核心通过 mtime 热加载，约 1 秒生效，无需对方重启。
- 配额与到期时间只认签名载荷；租户改自己的 `license.json` 无效。
- 私钥丢失将无法续期/签发，泄露则授权形同虚设，请离线备份。

---

## 安全提醒

本仓库**不包含**任何私钥、真实授权码、租户密码、PushPlus token、NAS 地址或公网隧道地址。
如果你从旧备份迁移配置，请不要把 `license-private.pem`、`license.json`、`accounts.json`、面板密码文件或任何 `.env` 密钥提交进来。
