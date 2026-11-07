# ADR-003 许可证与 Entitlement 模型

日期：2026-11-07　状态：已接受

## 背景

购买后用户能做什么（下载/复制/修改/商用/仅远程运行）不能由平台统一假设，也不能由商品类型推断。设计文档 §4.3 要求按版本绑定许可。

## 决策

- License 与 AgentVersion 一对一绑定，五种模式：view_only / hosted_use / personal_modification / commercial_use / custom_license；字段含 can_download / can_modify / can_export / can_commercialize_output。
- 用户下单并经服务端验证支付后生成 Entitlement，内含 license_snapshot_json（下单时刻的许可快照）。新版本发布不得静默改变已授予权限。
- 下载、复制、导出接口在服务端逐次校验 Entitlement + License 快照，并写审计日志。
- Entitlement 可被撤销（退款、滥用），撤销后 API 拒绝后续下载/运行。

## 后果

- 正面：权限判定只需查 Entitlement 快照，不随商品编辑漂移；审计完整。
- 负面：License 编辑需要提示创作者"仅影响新购买"，实现时在响应中明示。
