# 课表比对系统 3.0.0（system 包）

本包是 `kind=system` 的系统级更新包，按《开发改造规范》7.3 打包。

## 内容

- `frontend/`：前端完整源码（TS、构建脚本、vendored pdfjs 及其许可证）。
- `plugins/builtin/`：五个内置插件完整源码（与第三方插件同 manifest / 同加载流程）。
- `docs/开发改造规范.md`、`docs/插件开发规范.md`：当前版本规范副本。
- `manifest.json`：包元数据；`sha256` 覆盖除本文件外的全部内容。
- `LICENSE`：包内源码的 MIT 许可。

**不包含**：内核二进制、`.env`、数据库、TLS 私钥、`target/`、`node_modules/`。

## 安装

系统包不自动部署（规范 7.5）：先校验 SHA-256 与服务器上 approved 提案一致，再由各人从群里取包、按 `proposal.migration` / `proposal.rollback` 说明手动升级并重启。服务器升级前用 SQLite 在线备份 API 备份；私钥与数据库不在包内。

## 校验

```sh
node scripts/pack-schedpkg.mjs verify dist/packages/kernel-3.0.0.system.schedpkg
```

校验内容：文件名与 manifest 的 id/version/kind 一致、必需文件齐全、内容 SHA-256 与 manifest 一致、`devGuideVersion`/`pluginGuideVersion` 被本系统接受、内核版本区间包含 3.0.0、system 包含 `proposal` 四字段。
