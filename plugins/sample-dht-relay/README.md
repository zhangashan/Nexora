# DHT22 温湿度与继电器联动示例插件（`nexora.sample.dht-relay`）

本目录是 Nexora 插件系统的官方硬件/外设示例插件，演示如何通过 `nexora-plugin.json` 清单声明自定义外设、可视化积木与 ESP-IDF 代码生成模板。

## 目录结构

```text
plugins/sample-dht-relay/
├── nexora-plugin.json          # 插件清单（ID、版本、权限、外设与积木贡献声明）
├── index.js                    # 插件入口模块与 ESP-IDF C 代码生成辅助函数
├── peripherals/
│   └── dht-relay.json          # 外设引脚默认配置与积木参数/代码模板声明
└── README.md                   # 使用说明
```

## 权限声明

| 权限 | 说明 |
| --- | --- |
| `gpio` | 访问与配置开发板 GPIO 引脚 |
| `peripheral` | 注册自定义硬件外设模型（DHT22、单路继电器） |
| `blocks` | 向积木面板贡献自定义图形化积木 |
| `codegen` | 为 ESP-IDF 固件生成阶段提供 C 代码片段 |

## 提供的外设与积木

### 外设
- **DHT22 温湿度传感器**（默认 DATA 引脚：GPIO 4）
- **单路继电器模块**（默认 IN 引脚：GPIO 5，高电平吸合）

### 积木
1. `dhtRelay_readTemp`：读取 DHT22 指定引脚的温度（°C）
2. `dhtRelay_readHumidity`：读取 DHT22 指定引脚的相对湿度（%）
3. `dhtRelay_setRelay`：控制继电器吸合（ON）或断开（OFF）
4. `dhtRelay_autoControl`：当温度高于设定阈值时自动开启继电器

## 安装与使用

1. 启动 Nexora（或连接本地 Agent 服务）。
2. 打开右上角 **设置 -> 扩展（Plugins）** 面板。
3. 在「从本地目录导入」输入框中填入本插件目录路径（例如 `plugins/sample-dht-relay` 或绝对路径），点击 **导入插件**。
4. 导入完成后即可在列表中查看插件版本、权限声明、外设/积木贡献，并可随时切换启用/禁用或卸载。
