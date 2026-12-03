# EA Tracker

[English](README.md)

EA Tracker 用于跟踪约定授课费高于集体协议（Enterprise Agreement，EA）标准时应付的差额。经办人可以建单、计算补差、核对邮件和原始文件、对账并跟进异常。主管可以独立复核，系统保留每次变更的审计记录。

## 在本机启动

安装 Docker 与 Compose。Windows 使用 Linux 容器和 Git Bash。在仓库根目录运行：

```bash
bash scripts/runtime.sh init
bash scripts/runtime.sh up
bash scripts/runtime.sh account --username demo-ops \
  --display-name "Demo Operations" --team demo-operations --capability operations
bash scripts/runtime.sh demo-rule
bash scripts/runtime.sh demo-data demo-ops
```

在提示处自行设置密码，然后打开[本机应用](http://127.0.0.1:5173)，用 `demo-ops` 登录。上面的命令会生成八笔合成案例。再次载入会保留已有数据。用 `bash scripts/runtime.sh down` 停止服务，数据库卷会保留。

## 验证一笔差额

登录后打开 **Upload & compare → Compare files**，在[本机比较页面](http://127.0.0.1:5173/?view=imports&source=compare)分别导入[应付 Excel](frontend/e2e/fixtures/file-comparison/expected-payments.xlsx) 和[实付 PDF](frontend/e2e/fixtures/file-comparison/actual-payments.pdf)。实付文件选择 **Individual payment**，核对两侧数据并勾选确认后再比较。P-2 应付 100.00 澳元、实付 95.00 澳元，结果会列出 5.00 澳元的差额及对应的源数据行。

[安装手册](docs/installation-manual.md)包含第二个复核账号、端口配置和排错说明。[系统图](docs/system-design.drawio)、[功能验收清单](docs/functional-acceptance.md)和[本机 API 文档](http://127.0.0.1:8000/docs)可用于开发和验证。
