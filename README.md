# DewDial

DewDial 是一个本地温湿度监测项目。Python 模拟设备或 HarmonyOS 手表应用每 2 秒产生一组读数。浏览器显示最近 24 个样本，也能发送开关指令。设备执行后，控制台会显示带有相同请求编号的回执。

打开 [DewDial 在线交互展示](https://alexyuanch.github.io/dewdial/)。页面默认英文，可在页首切换中文。浏览器中的 [HarmonyOS 手表预览](https://alexyuanch.github.io/dewdial/#watch) 与曲线共用最近 24 个模拟样本。轻点表盘读数可切换通道，拨动表内开关可查看同一请求编号的回执动画。

[![DewDial 英文首页中的鸿蒙手表预览、同步曲线与开关回执](docs/images/home-preview.webp)](https://alexyuanch.github.io/dewdial/)

## 运行网页演示

在仓库根目录运行以下命令。环境要求为 Python 3.9 或更高版本，服务和模拟设备均使用标准库。

```sh
python3 dewdial.py
```

打开 [本地控制台](http://127.0.0.1:18765/)。出现读数后点击 **打开**，记下“设备已确认”旁的编号。在“最近设备事件”里可以找到同一编号，点击 **关闭** 可以核对反向操作。按 `Ctrl+C` 结束运行。

<details>
<summary>查看本地控制台在桌面和手机上的实跑截图</summary>

![DewDial 网页控制台实跑界面，包含温度、相对湿度和开关回执](docs/images/dashboard.png)

<img src="docs/images/mobile.png" width="290" alt="手机宽度下的实时曲线、关闭回执及设备事件">

</details>

默认只监听本机。每次启动会在 `logs/` 下新建 JSONL 文件，每行一条消息。可用 `--log` 指定新文件，用 `--port` 更换本地端口，或用 `--seed` 重复生成同一组 Python 模拟读数。

## 接入 HarmonyOS 手表

1. 结束正在运行的 Python 演示。在仓库根目录运行 `python3 dewdial.py --broker-only`。此模式由手表应用生成模拟读数，浏览器仍可同时订阅。
2. 用 DevEco Studio 打开 `watch/`。工程的目标 API 和最低 API 均为 20。在 Device Manager 启动兼容的 wearable 模拟器。
3. 在可使用 `hdc` 的终端运行以下命令。确认列表中出现目标设备后，第二条命令把模拟器的本地端口转发到电脑上的服务。

   ```sh
   hdc list targets
   hdc rport tcp:18765 tcp:18765
   ```

4. 在 DevEco Studio 选择该模拟器并运行 `entry` 模块。进入 **开关控制** 可操作设备，点 **返回趋势** 可查看之后的样本。浏览器会将数据源显示为“HarmonyOS 模拟设备”。

应用包名为 `dev.dewdial.monitor`。若宿主机改用其他服务端口，保留上面命令的第一个 `tcp:18765`，将第二个端口改成宿主机的实际端口。[DevEco Studio 安装说明](https://developer.huawei.com/consumer/en/doc/harmonyos-guides/ide-software-install)

## 消息如何流动

本地服务通过 HTTP 长轮询转发消息。两种设备使用同一组主题，前缀为 `building/room1/room1-env01/`。

| 主题 | 发布方 | 主要内容 |
| --- | --- | --- |
| `metadata` | 设备 | 设备型号、演示位置、采样间隔 |
| `telemetry` | 设备 | 采样序号、温度、相对湿度、当前开关状态 |
| `command` | 平台 | 目标状态 `on` 和平台分配的 `request_id` |
| `event` | 设备 | 执行结果 `switch_applied`、实际状态和对应的 `request_id` |

例如，点击“打开”后，可以在同一次运行的 JSONL 中找到三条相关记录。先是目标状态为 `true` 的 `command`，随后是同一编号的 `event`，再之后的 `telemetry` 会报告 `on: true`。平台按接收顺序分配递增的消息 `id`，用它可以对照设备与平台时钟有偏差时的记录。

网页在掉线后会自动恢复订阅。服务重启后会创建新的会话，页面随之刷新采样窗口。平台在内存中保留最近 512 条消息和最新设备元数据，本次运行的完整记录保存在 JSONL 文件中。

## 运行测试

```sh
python3 -m unittest discover -s tests -v
```

测试覆盖采样校验、订阅游标、历史窗口和服务重启。开关往返测试会启动本地 HTTP 服务与模拟设备，依次核对打开、关闭的请求编号及后续采样状态。
