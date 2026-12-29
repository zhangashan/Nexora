# Nexora 真机硬件验收清单（Windows + ESP32-S3 + 2.0 寸 ST7789）

本文用于在 **Windows** 电脑上验收 Nexora 生成的固件能否在真实硬件上完成 USB 识别、esptool 烧录、串口启动日志输出，以及 2.0 寸 ST7789 屏幕点亮与中文界面显示。

> 状态说明：截至本文编写时，真实烧录和真机运行**尚未在 Windows 与 ESP32-S3 实物上执行过**。`scripts/windows/*.ps1` 已在 Linux 上用 PowerShell 7.4 做过语法解析和 `-DryRun` 演练（使用本机 ESP-IDF 5.5.7 与示例工程的真实构建产物），但 Windows PowerShell 5.1、USB 驱动、实际烧录和屏幕显示仍需按本文逐项实测并记录。

相关脚本（也随 Windows 安装包/便携包放在 `resources\scripts\windows\`）：

| 脚本 | 作用 |
| --- | --- |
| `scripts/windows/detect-toolchain.ps1` | 自动探测 ESP-IDF / esptool / Python / CMake / Ninja / xtensa-esp-elf，输出 JSON，可选写入 `%USERPROFILE%\.nexora\toolchain.json` |
| `scripts/windows/setup-espidf.ps1` | 一键引导安装 ESP-IDF v5.5.7 + esptool（官方安装器或 git 方式，支持国内镜像） |
| `scripts/windows/verify-hardware.ps1` | 探测串口、校验固件产物、esptool 烧录、读取启动日志并输出验收清单 |

所有命令都在 **PowerShell** 中、于 Nexora 仓库根目录执行。若提示“禁止运行脚本”，在命令前加 `-ExecutionPolicy Bypass`，或先执行：

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
```

## 1. 硬件规格与接线

基准硬件：**ESP32-S3-DevKitC-1（N16R8）** + **2.0 寸 TFT，ST7789，240×320，SPI，RGB565**。配置来源：`fixtures/demo-project.json`、`templates/esp32s3-st7789-motor-demo/hardware/`、`toolchain.lock.json`。

| 项目 | 值 |
| --- | --- |
| 主控 | ESP32-S3，240 MHz，Flash 16 MB，PSRAM Octal |
| 屏幕 | ST7789，2.0 寸，240×320，SPI（SPI2_HOST），40 MHz，RGB565，颜色顺序 RGB，反色开启（invertColors = true），旋转 0° |
| 显示驱动 | ESP-IDF 内置 `esp_lcd`，LVGL 9.6.1（nexora_bsp 直接对接） |
| ESP-IDF | v5.5.7（commit 90072eb9） |
| esptool | 4.14.0（随 ESP-IDF Python 环境安装） |

示例工程接线（不代表所有开发板都必须使用这些引脚，以项目“硬件”页的实际配置为准）：

| 信号 | 屏幕引脚 | ESP32-S3 GPIO |
| --- | --- | --- |
| SPI 时钟 | SCLK / SCL | GPIO12 |
| SPI 数据 | MOSI / SDA | GPIO11 |
| 片选 | CS | GPIO10 |
| 数据/命令 | DC / RS | GPIO9 |
| 复位 | RST / RES | GPIO14 |
| 背光 | BL / BLK / LED | GPIO21（高电平点亮） |
| 电源 | VCC | 3V3 |
| 地 | GND | GND |
| 电机启停（示例） | — | GPIO5，高电平有效 |

常见 2.0 寸 ST7789 屏幕不带触摸；真机上的按钮点击需要触摸屏或实体按键。

## 2. USB 驱动与 COM 口准备

1. 使用**可传输数据**的 USB 线连接开发板。ESP32-S3-DevKitC-1 有两个 USB 口：
   - 标有 **USB** 的口：ESP32-S3 原生 USB-Serial/JTAG，VID:PID `303A:1001`，Windows 10/11 通常免驱。
   - 标有 **COM / UART** 的口：板载 USB 转串口（CP210x `10C4:EA60` 或 CH340 `1A86:7523` / CH9102 `1A86:55D4`），必要时安装对应厂商驱动。
2. 打开“设备管理器 → 端口 (COM 和 LPT)”，确认出现 COM 口且没有黄色叹号。
3. 关闭占用串口的程序（串口助手、`idf.py monitor`、Nexora 中已连接的设备、Arduino IDE 等）。
4. 也可以用 PowerShell 查看：

```powershell
Get-CimInstance Win32_PnPEntity | Where-Object { $_.Name -match '\(COM\d+\)' } | Select-Object Name, PNPDeviceID, Status
```

## 3. 检测与安装 ESP-IDF / esptool

### 3.1 检测

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\detect-toolchain.ps1 -Pretty
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\detect-toolchain.ps1 -WriteConfig
```

检测范围：

- 环境变量：`NEXORA_IDF_PATH`、`IDF_PATH`、`IDF_TOOLS_PATH`、`IDF_PYTHON_ENV_PATH`、`NEXORA_ESPTOOL_PATH`、`PATH`
- 注册表：`HKCU\Environment`、`HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment`，以及 HKLM / WOW6432Node / HKCU 下的卸载项中名称含 ESP-IDF / Espressif 的条目
- 常见路径：`C:\Espressif\frameworks\esp-idf-v5.5.7`、`C:\Espressif\frameworks\esp-idf*`、`%USERPROFILE%\esp\esp-idf*`、`D:\Espressif\frameworks\esp-idf*`、`C:\esp\esp-idf*` 等

输出字段：`idfPath`、`idfVersion`、`versionMatchesTarget`、`idfToolsPath`、`idfPy`、`pythonEnvPath`、`pythonPath`、`esptoolPath`、`esptoolVersion`、`gitPath`、`cmakePath`、`ninjaPath`、`xtensaGccPath`、`ready`、`issues`、`sources`（每项的来源）、`candidates`。

`-WriteConfig` 默认写入 `%USERPROFILE%\.nexora\toolchain.json`（与本地代理使用的 `~/.nexora` 目录一致），可用 `-ConfigPath` 修改。文件中的 `env` 字段给出 `IDF_PATH`、`IDF_TOOLS_PATH`、`IDF_PYTHON_ENV_PATH`，这是 Nexora 工具链服务（`packages/toolchain-service/src/idfEnv.ts`）实际读取的变量。

通过标准：`ready: true`，`idfVersion` 为 `5.5.7`，`esptoolVersion` 为 `4.14.0`（其他 4.x 版本记录下来即可）。

### 3.2 一键安装引导

```powershell
# 先演练，不做任何修改
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\setup-espidf.ps1 -DryRun

# git 方式（默认）：git clone --branch v5.5.7 --recursive + install.ps1 esp32s3
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\setup-espidf.ps1 -Mode git

# 国内网络：使用 Gitee 镜像与 dl.espressif.cn 资源镜像
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\setup-espidf.ps1 -Mode git -Mirror cn

# 官方离线安装器 esp-idf-tools-setup-offline-5.5.7.exe（图形向导）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\setup-espidf.ps1 -Mode installer -Mirror cn
```

参数：`-InstallDir`（默认 `C:\Espressif\frameworks\esp-idf-v5.5.7`）、`-ToolsDir`（默认 `C:\Espressif`，作为 `IDF_TOOLS_PATH`）、`-Mirror cn|official`、`-Mode installer|git`、`-DryRun`、`-Force`（已就绪也重新安装/修复）、`-SkipConfigWrite`、`-ConfigPath`。

脚本流程：先检测 → 未就绪则安装 → 在 ESP-IDF Python 环境中检查 `python -m esptool version`，缺失时 `pip install esptool` → 重新检测并写入配置 → 打印后续步骤。git 方式需要先安装 Git for Windows。安装路径尽量不要包含中文或空格。

## 4. 准备固件产物

在 Nexora 中打开示例项目（`fixtures/demo.nexora` 或示例电机项目），执行“生成代码”和“编译”。构建目录为项目目录下的：

```text
<项目目录>\generated\firmware\build\
```

ESP32-S3 的烧录布局（与 `packages/toolchain-service/src/flasher.ts` 一致）：

| 偏移 | 文件 |
| --- | --- |
| `0x0` | `bootloader/bootloader.bin` |
| `0x8000` | `partition_table/partition-table.bin` |
| `0x10000` | 应用固件，如 `proj_esp32s3_st7789_motor_demo.bin` |

`verify-hardware.ps1` 依次读取 `flasher_args.json` → `flash_args` → 上述标准路径（应用名取自 `project_description.json` 的 `app_bin`）。

## 5. 运行 verify-hardware.ps1

```powershell
# 演练：只探测与校验，打印将执行的 esptool 命令，不烧录、不打开串口
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\verify-hardware.ps1 -DryRun -BuildDir D:\nexora-projects\demo\generated\firmware\build

# 完整验收：自动探测串口 → 校验产物 → chip_id → 烧录 → 读取 15 秒启动日志 → 写报告
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\verify-hardware.ps1 -BuildDir D:\nexora-projects\demo\generated\firmware\build -ReportPath .\verify-report.json

# 指定串口
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\verify-hardware.ps1 -BuildDir D:\nexora-projects\demo\generated\firmware\build -Port COM5

# 已烧录过，只读取启动日志
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\verify-hardware.ps1 -BuildDir D:\nexora-projects\demo\generated\firmware\build -SkipFlash -MonitorSeconds 20

# 指定 esptool
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\verify-hardware.ps1 -BuildDir D:\nexora-projects\demo\generated\firmware\build -EsptoolPath C:\Espressif\python_env\idf5.5_py3.13_env\Scripts\esptool.exe
```

参数：`-BuildDir`、`-Port`、`-Baud`（烧录，默认 460800）、`-MonitorBaud`（日志，默认 115200）、`-MonitorSeconds`（默认 15）、`-EsptoolPath`、`-SkipFlash`、`-DryRun`、`-ReportPath`。

脚本执行的 esptool 命令（与 Nexora 烧录服务一致）：

```text
esptool --chip esp32s3 --port COMx --baud 460800 chip_id
esptool --chip esp32s3 --port COMx --baud 460800 --before default_reset --after hard_reset write_flash -z --flash_mode dio --flash_freq 80m --flash_size detect 0x0 bootloader/bootloader.bin 0x8000 partition_table/partition-table.bin 0x10000 <app>.bin
```

启动日志检查的标记：

| 标记 | 匹配内容 |
| --- | --- |
| ROM / bootloader | `ESP-ROM:esp32s3`、`rst:0x`、`boot:0x` |
| Nexora 应用启动 | `nexora_main`、`Booting Nexora project:` |
| ST7789 显示初始化 | `ST7789 SPI display ready: 240x320 @ 40000000 Hz`（由 `nexora_bsp` 输出） |
| 应用就绪 | `nexora_debug_agent v1 ready`；示例工程还会打印 `Nexora motor demo ready` |
| 崩溃 / 异常 | `Guru Meditation`、`abort() was called`、`Backtrace:`、`assert failed`、`ESP_ERROR_CHECK failed`、`Brownout`、`Rebooting...`、栈溢出、堆损坏 |

退出码：存在 FAIL 项时为 1（`-DryRun` 除外），否则为 0。

## 6. 验收步骤表

| # | 验收项 | 操作 | 通过标准 | 结果 |
| --- | --- | --- | --- | --- |
| 1 | 工具链检测 | `detect-toolchain.ps1 -Pretty` | `ready: true`，ESP-IDF 5.5.7，找到 esptool | ☐ |
| 2 | USB 识别 | 插入开发板，运行 `verify-hardware.ps1 -DryRun` | “USB 串口探测”为 PASS/WARN，列出正确 COM 口与芯片类型 | ☐ |
| 3 | 固件产物 | 同上 | “固件产物校验”PASS：三个镜像存在、大小非 0，bootloader 与应用首字节为 `0xE9`（分区表首字节为 `0xAA`） | ☐ |
| 4 | 芯片探测 | 完整运行 `verify-hardware.ps1` | `chip_id` 输出 `Chip is ESP32-S3` | ☐ |
| 5 | esptool 烧录 | 同上 | 三个分区均 `Hash of data verified`，“固件烧录”PASS | ☐ |
| 6 | 串口启动日志 | 同上 | 出现 ROM/bootloader 日志、`Booting Nexora project`、`ST7789 SPI display ready`，无崩溃标记 | ☐ |
| 7 | 屏幕点亮 | 目视 | 背光亮起，屏幕显示界面而不是白屏/花屏 | ☐ |
| 8 | 中文界面渲染 | 目视 | 中文文字清晰、无方框或乱码（中文使用思源黑体 CJK 字库），颜色正常（未反色成负片），方向为竖屏 240×320 | ☐ |
| 9 | 串口通信 | Nexora “设备”页连接该 COM 口并打开监视器，或观察日志中的应用打印 | 能持续收到设备输出；示例工程可见 `Nexora motor demo ready`；断开后串口可被其他程序打开 | ☐ |
| 10 | 报告归档 | 加 `-ReportPath` | JSON 报告保存，记录端口、镜像、命令、日志与各项结果 | ☐ |

屏幕画面无法由脚本判断，第 7、8 项必须人工确认。

## 7. 故障排查

| 现象 | 可能原因 | 处理 |
| --- | --- | --- |
| 设备管理器没有 COM 口 | 充电线、USB 口选错、驱动缺失 | 换数据线；改插另一个 USB 口；安装 CP210x / CH340 驱动；换 USB 接口 |
| COM 口有黄色叹号 | 驱动异常 | 卸载设备后重新插拔并安装驱动 |
| `Failed to connect to ESP32-S3: No serial data received` / 无法进入下载模式 | 自动复位失败、固件占用 USB | 按住 **BOOT**，点按 **RST**，松开 **RST**，再松开 **BOOT**，进入下载模式后重新运行；或降低 `-Baud 115200` |
| `Could not open COMx` / 串口被占用 / Access denied | 串口监视器、Nexora 设备连接或其他程序占用 | 关闭占用程序；在 Nexora 中断开设备；重新插拔 |
| 烧录中途失败 `Invalid head of packet` | 线材或供电不稳、波特率过高 | 换线、换 USB 口，使用 `-Baud 115200` |
| 找不到 esptool | ESP-IDF 未安装或 Python 环境缺失 | 运行 `setup-espidf.ps1`，再 `detect-toolchain.ps1 -Pretty` |
| 日志乱码 | 监视波特率不对 | 确认 `-MonitorBaud 115200` |
| 没有任何启动日志 | 复位没有触发、日志走了另一个口 | 手动按 RST；USB 口与 COM 口分别尝试；延长 `-MonitorSeconds` |
| 日志出现 `Guru Meditation` / 反复重启 | 固件崩溃、供电不足（Brownout） | 保存报告中的 `serialLog` 交给固件负责人；换供电更稳的 USB 口 |
| 背光不亮 | BL 接线错误、背光极性不同 | 检查 GPIO21 与 BL 连接；部分屏幕背光低电平点亮，此时需核对硬件 |
| 背光亮但白屏 | SPI 接线、RST/DC 接错、屏幕未初始化 | 核对 GPIO12/11/10/9/14；查看日志是否有 `ST7789 SPI display ready` |
| 颜色反相（负片）或红蓝互换 | `invertColors` / `colorOrder` 与屏幕不符 | 示例配置为反色开启、RGB；在项目屏幕设置中调整后重新编译 |
| 画面方向不对或偏移 | 旋转设置或屏幕玻璃偏移 | 示例旋转为 0°（竖屏）；确认项目旋转设置与实际安装方向 |
| 中文显示为方框 | 字库未包含对应字符 | 记录截图并反馈 UI/固件负责人 |
| PowerShell 提示无法加载脚本 | 执行策略限制 | 使用 `-ExecutionPolicy Bypass` |

## 8. 记录模板

```text
日期：
Windows 版本：
开发板 / 屏幕型号：
COM 口与 VID:PID：
ESP-IDF 版本 / esptool 版本：
固件构建目录与 app bin 大小：
verify-hardware.ps1 结果（逐项 PASS/FAIL）：
屏幕点亮：是 / 否
中文显示：正常 / 异常（附照片）
问题与日志：
```
