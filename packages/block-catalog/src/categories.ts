import type { CategorySpec } from "./types.js";

/** 顺序即工具箱顺序（REBUILD_PLAN 5.2）。 */
export const CATEGORIES: readonly CategorySpec[] = [
  { id: "events", label: { "zh-cn": "事件", en: "Events" }, extensionId: "nxevent", nativeToolboxId: "events", colors: ["#FFBF00", "#E6AC00", "#CC9900"] },
  { id: "screen", label: { "zh-cn": "屏幕", en: "Screen" }, extensionId: "nxui", colors: ["#9966FF", "#855CD6", "#774DCB"] },
  { id: "display", label: { "zh-cn": "屏幕配置", en: "Display Setup" }, extensionId: "nxdisp", colors: ["#CF63CF", "#C94FC9", "#BD42BD"] },
  { id: "pins", label: { "zh-cn": "引脚", en: "Pins" }, extensionId: "nxgpio", colors: ["#4C97FF", "#4280D7", "#3373CC"] },
  { id: "sensors", label: { "zh-cn": "传感器", en: "Sensors" }, extensionId: "nxsensor", colors: ["#5CB1D6", "#47A8D1", "#2E8EB8"] },
  { id: "devices", label: { "zh-cn": "模块控制", en: "Devices" }, extensionId: "nxdev", colors: ["#CF63CF", "#C94FC9", "#BD42BD"] },
  { id: "timer", label: { "zh-cn": "定时", en: "Timer" }, extensionId: "nxtimer", colors: ["#FFAB19", "#EC9C13", "#CF8B17"] },
  { id: "serial", label: { "zh-cn": "串口", en: "Serial" }, extensionId: "nxserial", colors: ["#0FBD8C", "#0DA57A", "#0B8E69"] },
  { id: "bus", label: { "zh-cn": "总线", en: "Bus" }, extensionId: "nxbus", colors: ["#4C97FF", "#4280D7", "#3373CC"] },
  { id: "network", label: { "zh-cn": "网络", en: "Network" }, extensionId: "nxnet", colors: ["#0FBD8C", "#0DA57A", "#0B8E69"] },
  { id: "control", label: { "zh-cn": "控制", en: "Control" }, extensionId: "nxctrl", nativeToolboxId: "control", colors: ["#FFAB19", "#EC9C13", "#CF8B17"] },
  { id: "operators", label: { "zh-cn": "运算", en: "Operators" }, nativeToolboxId: "operators", colors: ["#59C059", "#46B946", "#389438"] },
  { id: "variables", label: { "zh-cn": "变量", en: "Variables" }, nativeToolboxId: "variables", colors: ["#FF8C1A", "#FF8000", "#DB6E00"] },
  { id: "functions", label: { "zh-cn": "自制积木", en: "My Blocks" }, extensionId: "nxfunc", nativeToolboxId: "myBlocks", colors: ["#FF6680", "#FF4D6A", "#FF3355"] },
];
