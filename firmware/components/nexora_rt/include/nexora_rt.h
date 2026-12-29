#pragma once
/* Nexora 固定运行库：LVGL 递归锁、非阻塞任务调度器、延时、日志、运行时长。 */
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef void (*nexora_rt_task_fn_t)(void *arg);

void nexora_rt_init(void);
/* 递归锁：任何访问 LVGL 的代码都必须持有。timeout_ms < 0 表示一直等待。 */
bool nexora_rt_lvgl_lock(int timeout_ms);
void nexora_rt_lvgl_unlock(void);
/* UI 互斥锁别名，与 nexora_rt_lvgl_lock / unlock 等价。 */
bool nexora_rt_ui_lock(int timeout_ms);
void nexora_rt_ui_unlock(void);
/* 非阻塞任务调度：在独立 FreeRTOS 任务中运行耗时逻辑，绝不阻塞 LVGL 刷新。 */
bool nexora_rt_spawn_task(const char *name, nexora_rt_task_fn_t fn, void *arg, uint32_t stack_bytes, int priority);
bool nexora_rt_schedule_once(uint32_t delay_ms, nexora_rt_task_fn_t fn, void *arg);
int nexora_rt_schedule_periodic(uint32_t period_ms, nexora_rt_task_fn_t fn, void *arg);
void nexora_rt_cancel_scheduled(int timer_id);
uint32_t nexora_rt_active_tasks(void);
/* 延时至少一个 tick；若调用方持有 LVGL 锁，等待期间临时释放。 */
void nexora_rt_delay_ms(uint32_t ms);
void nexora_rt_yield(void);
uint32_t nexora_rt_millis(void);
void nexora_rt_print(const char *text);
void nexora_rt_reboot(void);
float nexora_rt_safe_div(float a, float b);
/* 取余结果符号随除数；除数为 0 时返回 0。 */
float nexora_rt_mod(float a, float b);
float nexora_rt_random(float a, float b);
/* 浮点转 int32：向零截断后按 2^32 回绕；NaN/Inf 得 0。 */
int32_t nexora_rt_to_i32(float v);
/* int32 回绕运算，内部用 uint32_t 计算，避免有符号溢出的未定义行为。 */
int32_t nexora_rt_wrap_i32(uint32_t u);
int32_t nexora_rt_iadd(int32_t a, int32_t b);
int32_t nexora_rt_isub(int32_t a, int32_t b);
int32_t nexora_rt_imul(int32_t a, int32_t b);
int32_t nexora_rt_timer_ms(void);
void nexora_rt_timer_reset(void);
/* 表达式临时字符串。返回的指针指向轮转缓冲，只保证在当前语句内有效。 */
/* 字符串内容上限 128 字节，另加结尾 0。 */
#define NEXORA_RT_STR_MAX 128
#define NEXORA_RT_STR_CAP (NEXORA_RT_STR_MAX + 1)
const char *nexora_rt_str_num(float v);
const char *nexora_rt_str_i32(int32_t v);
const char *nexora_rt_concat(const char *a, const char *b);
int32_t nexora_rt_strlen(const char *s);
void nexora_rt_strcpy(char *dst, size_t cap, const char *src);

#ifdef __cplusplus
}
#endif
