# 隐私说明与发布核对

2026-12-04：新增 `privacy.html`、全站静态入口、接口设置提示及本机检测数据清除功能。按站长要求恢复正常访问、广告和第三方统计，移除统计选择弹窗和默认关闭机制。

## 真实的数据边界

- 个人 API 密钥在 localStorage 中以 AES-GCM 密文保存；不可导出加密钥匙存于 IndexedDB。调用时本站转发服务仍接触当次密钥、正文和响应，不可宣传成“服务器不接触密钥”。后台运营专用密钥另行加密保存在运营数据库。
- 账号、积分、邀请、兑换、投票、收录申请和后台业务记录与访客本机检测记录不同；政策分别说明，不宣称“本站什么都不存”。
- 页面加载的 GTM 容器内标签由运营配置决定。发布前需持续核查实际标签/接收方，不能只用 Google Tag Manager 的名字代替全部告知。
- 服务器历史业务记录尚无统一按天删除任务，政策据实说明，不承诺未实施的自动删除期限。删除/注销请求走公开邮箱人工核验。后续需由运营方制定实际日志、备份和业务记录留存安排。
- 当前政策以 ModelTool 网站运营方及现有公开邮箱识别责任方，没有编造公司或自然人法定名称。运营方应核实需要公示的真实主体资料、部署地区、SMTP 提供方及跨境安排并补充。

## 正常统计与隐私说明

不再读取或写入 `modeltool_privacy` 选择 Cookie，不伪造用户同意记录，也不把旧值当成流量统计开关。

页面正常加载原有两份 Google Tag Manager 和 `un.howtoken.tech` 脚本，广告及站点流量统计恢复原有采集和去重规则。统计脚本只加载一次，不增加新统计供应商或发送模型密钥、请求正文及响应给站内流量接口。

隐私政策如实披露统计信息、Cookie 期限、第三方接收情况与联系处理渠道。只有说明文件不能替代适用法律要求，运营方仍需核实主体信息、实际标签配置和跨境安排。

全站仅保留隐私政策、本机数据管理、删除与注销请求入口，不再弹出统计选择。清除本机检测记录不会删除服务器历史统计，也不会注销账号。

## 托管层

公开 HTML 恢复原有 `Cache-Control: no-store`，不再增加阻止 Cloudflare 统计注入的控制。站内作品此前移除的来源页面 Cloudflare 统计脚本也已恢复。CDN 安全和性能统计的实际配置由托管平台管理，隐私政策据实说明。

本机清除功能仅操作本站 `model-eval-` / `modeltool-` / `modeltrace-` 前缀的本地/会话存储及 `model-eval-seal-v1` IndexedDB。删除加密数据库被其他标签页占用时会如实提示，不误报完全删除；服务器数据需另行请求。

## 验证

`node --test tests/privacy.test.js tests/ad-analytics.test.js tests/station-traffic.test.js tests/member-rewards.test.js tests/startup-performance.test.js`

`python -m unittest tests.test_privacy tests.test_ad_analytics tests.test_station_traffic tests.test_ad_visits tests.test_members tests.test_public_pages tests.test_backend -q`

发布时应只取本次隐私变更，不把工作区其他未提交功能一并上线；不修改检测 worker、原始报告、商务配置或业务数据。
