import { BLOCK_SPECS, CATALOG_VERSION, FIRST_BATCH_IR_OPS, IR_OPS, LEGACY_OP_ALIASES, LEGACY_OP_REWRITES, listByCategory } from "./catalog.js";
import { IR_SEMANTICS } from "./decisions.js";
import { CATEGORIES } from "./categories.js";
import { OPEN_QUESTIONS } from "./questions.js";
import type { CatalogArgSpec, IrParamSpec, QuestionStatus } from "./types.js";

const Q_STATUS: Record<QuestionStatus, string> = { open: "待确认", confirmed: "已确认", pending_architecture: "待架构确认" };

const cell = (s: unknown) => String(s).replace(/\|/g, "\\|").replace(/\n/g, " ");
const row = (...c: unknown[]) => `| ${c.map(cell).join(" | ")} |`;
const head = (...c: string[]) => [row(...c), row(...c.map(() => "---"))];

const STATUS = { toolbox: "已上线", hidden: "已注册(隐藏)", planned: "未上线" } as const;

const argText = (a: CatalogArgSpec) => {
  let s = `${a.name}: ${a.kind}`;
  if (a.source) s += ` ← ${a.source}${a.filter ? `[${a.filter.join("/")}] ` : ""}`.trimEnd();
  if (a.options) s += ` {${a.options.map((o) => o.value).join(", ")}}`;
  else if (a.default !== undefined && a.default !== "") s += ` = ${a.default}`;
  return `${s} → ${a.irParam}`;
};
const paramText = (x: IrParamSpec) => `${x.name}${x.required ? "" : "?"}: ${x.type}${x.expr ? "*" : ""}`;

export function renderCatalogMarkdown(): string {
  const nx = BLOCK_SPECS.filter((b) => b.origin === "nexora");
  const L: string[] = [
    "# Nexora 首批积木清单与 IR 操作表",
    "",
    `> 版本 ${CATALOG_VERSION}（已经代码生成与构建烧录工程师确认，遗留项见第 5 节）。本文由 \`pnpm --filter @nexora/block-catalog gen\` 从 \`src/\` 生成，请勿手改。`,
    "",
    `共 ${BLOCK_SPECS.length} 个积木（Nexora 扩展 ${nx.length} 个，原生 ${BLOCK_SPECS.length - nx.length} 个），${IR_OPS.length} 个 IR 操作。`,
    "",
    "## 1. 约定",
    "",
    "- 类型对齐 `packages/contracts/src/blocks.ts` 的 `BlockSpec` / `BlockArgSpec` / `BlockCatalog`，本包只做扩展。契约的 `phase` 从 P2 起，P1 上线情况另记在 `p1` 字段。",
    "- 扩展 opcode 为 `<扩展ID>_<名称>`，扩展 ID 取自 `NX_EXTENSION_IDS`。",
    "- 动态下拉的值是对象稳定 ID，显示为名称。下拉在 sb3 中保存为影子积木 `<扩展ID>_menu_<参数名>`，与 `fixtures/demo-project` 一致（因此使用 `acceptReporters: true`，偏离方案 5.1）。转换器遇到被替换成表达式的引用参数时报错。",
    "- 变量 ID 唯一：`ProjectVariable.id` = VM 舞台变量 ID = `VariableBinding.variableId` = IR 参数 `varId`。",
    "- 读写控件时，若对应属性已绑定变量，则读写该变量；对带 `transform` 或 `format` 的绑定执行写入时预检报错。主属性按控件类型取 `value` / `checked` / `on` / `text`。",
    "- IR 节点沿用 `IrNode`：`kind`、`op`、`params`；表中「目标」参数同时写入 `targetObjectId`。菜单值 \"1\"/\"0\" 按参数类型转为布尔或数字。",
    "- IR 参数记法：`?` 可选，`*` 可接受表达式，其余为编译期常量。",
    "- 表达式编码：字面量直接存值；表达式存 `{ $expr: irNodeId }`，并在两节点间加一条 `argument` 边。子语句块存 `IrNodeId[]`，事件体用 `children`。`{$expr}` 只能指向 `expression` 类 op，可用 `validateIrExprs()` 校验。",
    "- C 接口命名 `nexora_<域>_<动作>`；对外宏/符号用可读 ID（如 `NX_W_btn_start`），固件内部用枚举。",
    "- 数值：默认 float32；除零得 0；取余符号随除数；比较直接用 `==`；int32 溢出按无符号运算回绕。",
    `- 字符串：UTF-8，上限 ${IR_SEMANTICS.string.maxBytes} 字节，按字符边界截断；长度按字符；比较区分大小写。`,
    `- 调度：忽略重复触发；并发脚本上限 ${IR_SEMANTICS.scheduler.maxConcurrentScripts}；定时最小 ${IR_SEMANTICS.scheduler.minTimerMs} ms；轮询 ${IR_SEMANTICS.scheduler.pollMs} ms。`,
    `- 传感器驱动键 \`config.${IR_SEMANTICS.sensor.driverKey}\`：${IR_SEMANTICS.sensor.drivers.map((d) => `\`${d.id}\`（${d.metrics.join("/")}）`).join("、")}；芯片内部温度用 \`sensor.chip_temp\`。`,
    "- 原生积木文案为示意，界面以编辑器本地化为准。",
    "",
    "## 2. 分类",
    "",
    ...head("分类 ID", "名称", "扩展 ID", "原生分类", "积木数"),
    ...CATEGORIES.map((c) => row(c.id, c.label["zh-cn"], c.extensionId ?? "—", c.nativeToolboxId ?? "—", listByCategory(c.id).length)),
    "",
    "## 3. 积木清单",
  ];
  for (const c of CATEGORIES) {
    L.push("", `### ${c.label["zh-cn"]}（${c.id}）`, "", ...head("opcode", "分类", "形状", "文案", "参数 / 下拉来源 → IR 参数", "IR op", "阶段", "P1", "语义"));
    for (const b of listByCategory(c.id)) {
      const args = [
        ...b.args.map(argText),
        ...Object.entries(b.fixedParams ?? {}).map(([k, v]) => `固定 ${k}=${v}`),
        ...Object.entries(b.branches ?? {}).map(([k, v]) => `${k} → ${v}`),
        ...(b.transform ? [b.transform] : []),
      ];
      L.push(row(`\`${b.opcode}\``, c.id, b.shape, b.text["zh-cn"], args.join("<br>") || "—", `\`${b.ir.op}\``, b.phase, STATUS[b.p1], b.semantics));
    }
  }
  L.push("", "## 4. IR 操作表", "", ...head("op", "类别", "kind", "目标", "参数", "返回", "C 接口", "旧版对应", "语义"));
  for (const o of IR_OPS) {
    L.push(row(`\`${o.op}\``, o.opClass, o.kind, o.target ?? "—", o.params.map(paramText).join(", ") || "—", o.returns ?? "—", o.cApi ? `\`${o.cApi}\`` : "—", o.legacy ?? "新增", o.semantics));
  }
  L.push("", "旧 op 别名（仅导入时使用）：" + Object.entries(LEGACY_OP_ALIASES).map(([a, b]) => `\`${a}\` → \`${b}\``).join("，") + "。");
  L.push("", "导入时需展开改写的旧 op：", "", ...head("旧 op", "改写为"),
    ...Object.entries(LEGACY_OP_REWRITES).map(([a, b]) => row(`\`${a}\``, b.map((x) => `\`${x}\``).join(" + "))));
  L.push("", "P3 首批生成范围：" + FIRST_BATCH_IR_OPS.map((x) => `\`${x}\``).join("、") + "。");
  L.push("", "## 5. 与代码生成与构建烧录工程师的确认结果", "", ...head("编号", "主题", "状态", "结论", "原问题", "原建议"));
  for (const q of OPEN_QUESTIONS) L.push(row(q.id, q.topic, Q_STATUS[q.status], q.resolution, q.question, q.proposal));
  return L.join("\n") + "\n";
}
