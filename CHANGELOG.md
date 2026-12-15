# 更新记录（相对原仓库 master）

基线：`liyangpengs/qq-farm-bot` `master` @ `5049f69f98cecccd15569b5ff7112b08b1244b1b`
（README 停更公告提交；最后一次功能提交 `678e4b1`，2026-11-24）。

统计：**新增 14 个文件，修改 60 个文件，移除 6 个上游文件**。
移除的是本版本未采用的上游「多渠道推送配置」相关文件，避免与本版本的 PushPlus 直推实现和类型定义冲突。

---

## 一、新增文件（14）

```text
core/src/controllers/admin/account-quota-guard.ts   账号数量配额守卫
core/src/controllers/admin/branding.ts               白标运行时注入
core/src/controllers/admin/license-guard.ts          授权到期只读守卫
core/src/controllers/admin/license-routes.ts         授权状态 / 兑换 API
core/src/runtime/auto-reconnect.ts                   掉线自动换码重连服务
core/src/services/license/index.ts                   Ed25519 离线授权验签与热加载
core/src/services/qq-login/napcat-plugin.ts          NapCat 插件直连取码
core/src/services/wx-login/appstore-device.ts        应用宝设备 GUID 生成与 WS 登记
tools/license-cli.js                                 授权码命令行签发
tools/license-issuer.js                              授权码签发器（自包含，无第三方依赖）
web/src/components/LicenseBanner.vue                 授权状态横幅
web/src/composables/useBranding.ts                   前端白标标志读取
web/src/stores/license.ts                            前端授权状态
web/src/views/Redeem.vue                             兑换码页面
```

---

## 二、修改文件（60）

### 授权、账号与运行时

```text
README.md
clean-for-pack.bat
core/src/controllers/admin/account-routes.ts
core/src/controllers/admin/auth-routes.ts
core/src/controllers/admin/index.ts
core/src/controllers/admin/middleware.ts
core/src/core/worker.ts
core/src/models/store/accounts.ts
core/src/models/store/global-config.ts
core/src/models/store/index.ts
core/src/models/store/shared-state.ts
core/src/runtime/data-provider.ts
core/src/runtime/relogin-reminder.ts
core/src/runtime/runtime-engine.ts
core/src/runtime/runtime-state.ts
core/src/runtime/worker-manager.ts
core/src/types/account.ts
core/src/types/config.ts
core/src/utils/utils.ts
```

要点：挂载授权/配额路由；账号实体新增 `loginBuffer`、`deviceGuid`、`deviceQimei36` 字段并保证新增/更新两条分支都落盘；授权到期巡检每 30 秒执行一次，到期后停Worker、面板转只读；续期靠 mtime 热加载。

### 登录（QQ / 微信）

```text
core/src/controllers/admin/qq-login-routes.ts
core/src/controllers/admin/wx-login-routes.ts
core/src/controllers/admin/socket.ts
core/src/services/qq-login/service.ts
core/src/services/wx-login/service.ts
```

要点：QQ 扫码始终给新二维码，工作流锁支持僵尸接管与旧码替换，取消登录不再注销 QQ；微信任务 TTL 110s → 300s，新增 loginBuffer 按 openid 缓存，Cookie 改为按域隔离并显式携带 `refreshtoken`；补齐应用宝设备身份相关字段传递。

### 推送

```text
core/src/services/push.ts
```

要点：新增 PushPlus `html` 模板二维码图片直推，超限降级为远程图片；统一各渠道成功码判定。

### 农场 / 好友 / 牧场 / 活动策略

```text
core/src/config/ranch-automation.ts
core/src/controllers/admin/friend-routes.ts
core/src/services/farm/api.ts
core/src/services/farm/land-analysis.ts
core/src/services/farm/planting.ts
core/src/services/farm/scheduler.ts
core/src/services/friend/api.ts
core/src/services/friend/gid-manager.ts
core/src/services/friend/index.ts
core/src/services/friend/pet-sync.ts
core/src/services/friend/scheduler.ts
core/src/services/friend/visit-strategy.ts
core/src/services/mystery-shop-auto.ts
core/src/services/ranch/actions.ts
core/src/services/ranch/automation.ts
core/src/services/ranch/contract.ts
core/src/services/ranch/friends.ts
core/src/utils/network.ts
```

### Web 面板

```text
web/src/App.vue
web/src/api/index.ts
web/src/components/AccountModal.vue
web/src/components/RunLogCard.vue
web/src/components/Sidebar.vue
web/src/components/ranch/RanchFriendsPanel.vue
web/src/components/ranch/ranch-shared.ts
web/src/components/settings/AutomationSettingsForm.vue
web/src/layouts/DefaultLayout.vue
web/src/router/index.ts
web/src/stores/friend.ts
web/src/stores/setting.ts
web/src/stores/status.ts
web/src/views/Dashboard.vue
web/src/views/Friends.vue
web/src/views/Login.vue
web/src/views/Settings.vue
```

要点：授权横幅/兑换页路由接入；账号弹窗支持配额提示与设备身份字段提交；登录页、侧边栏、设置页支持白标隐藏版本号与 GitHub 地址；网络错误统一翻译为中文提示；运行日志卡片承载模块筛选。

---

## 三、移除的上游文件（6）

```text
core/src/config/notification-types.ts
core/src/config/push-channels.ts
core/tests/log-module-filter.test.js
web/src/components/RunLogPanel.vue
web/src/components/settings/PushChannelsManager.vue
web/src/constants/log-filters.ts
```

这些文件属于原仓库的多渠道推送配置与新版日志面板；本版本使用 PushPlus 直接推送二维码，且类型定义中不再导出 `OfflineReminderChannel` 等类型。保留它们会导致构建期类型引用失败，因此在 fork 中删除，与本地实际运行版本保持一致。

---

## 四、行为差异速查

| 行为 | 原项目 | 本版本 |
| --- | --- | --- |
| 用户体系 | 单管理员 | 支持独立租户实例（授权码控制） |
| 到期处理 | 无 | 只读降级 + 停 Worker + 横幅提示 |
| 账号数量 | 不限 | 默认最多 3 个，签名载荷可扩容或设为不限 |
| QQ 扫码 | miniapp-auth 流程，易遇工作流锁 | NapCat 插件直连 + 僵尸锁接管 + 始终新二维码 |
| 微信票据 | 新增账号分支丢失 loginBuffer | 新增/更新分支均落盘 |
| 微信 callback 403 | 无设备身份 | 补齐 GUID 登记、设备 Cookie 与官方 UA |
| 掉线处理 | 停摆等人工扫码 | 可自愈场景自动换码重连 |
| 二维码推送 | pushoo markdown | PushPlus html 内联图片 |
| 版本/仓库地址 | 始终显示 | 租户实例自动隐藏，可用环境变量覆盖 |
