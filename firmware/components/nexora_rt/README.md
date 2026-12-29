# firmware/components/nexora_rt

**负责人：Nexora-代码生成与构建烧录工程师**

最小固定运行库：LVGL 递归锁、延时（等待时释放锁）、日志、运行时长、重启、安全除法（除零得 0）、int32 回绕运算、128 字节定长字符串。
这里是唯一源文件；`packages/codegen-espidf/src/runtimeSources.ts` 内嵌同一份内容，修改后需同步，单测会校验两者一致。

P2 待补：事件队列、脚本任务调度、变量锁。
