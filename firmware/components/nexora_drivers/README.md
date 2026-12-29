# nexora_drivers

ESP-IDF 驱动组件，提供 Nexora 固件使用的外设与输入驱动：

- `nexora_touch.h` / `nexora_touch.c`：触摸控制器驱动，支持 **XPT2046** (SPI)、**CST816** (I2C)、**GT911** (I2C)，内置坐标校准、旋转、镜像与范围裁剪，供 `nexora_bsp` 挂载 LVGL `lv_indev` 指针输入设备。
- `nexora_button.h` / `nexora_button.c`：实体 GPIO 按键防抖输入驱动，支持上拉/下拉、低有效/高有效与按下/释放回调，供 `nexora_logic` 绑定按键事件与页面切换。
