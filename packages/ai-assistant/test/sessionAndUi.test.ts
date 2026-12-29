import { describe, expect, it } from "vitest";
import {
  AiSessionManager,
  InMemorySessionStorage,
  parseMarkdownBlocks,
  renderInlineMarkdownToHtml,
} from "../src/index.js";

describe("Per-project multi-session persistence, markdown renderer", () => {
  it("isolates chat sessions per project and scrubs plaintext API keys on save", async () => {
    const storage = new InMemorySessionStorage();
    const mgr = new AiSessionManager(storage);

    const sA = await mgr.createSession("proj_a");
    await mgr.createSession("proj_b", "项目B会话");

    await mgr.appendMessage(
      "proj_a",
      sA.id,
      {
        id: "m1",
        role: "user",
        content: "帮我检查 key sk-secret-leak-9876543210abcdef 是否有效",
        createdAt: "2026-12-29T00:00:00Z",
      },
      ["sk-secret-leak-9876543210abcdef"]
    );

    const projASessions = await mgr.listSessions("proj_a");
    const projBSessions = await mgr.listSessions("proj_b");
    expect(projASessions).toHaveLength(1);
    expect(projBSessions).toHaveLength(1);
    expect(projASessions[0].messages[0].content).not.toContain("sk-secret-leak-9876543210abcdef");
    expect(projASessions[0].messages[0].content).toContain("[REDACTED_API_KEY]");

    await mgr.renameSession("proj_a", sA.id, "引脚排查会话");
    expect((await mgr.getSession("proj_a", sA.id))?.title).toBe("引脚排查会话");

    await mgr.deleteSession("proj_a", sA.id);
    expect(await mgr.listSessions("proj_a")).toHaveLength(0);
  });

  it("parses Markdown blocks and safely escapes HTML against XSS", () => {
    const md = [
      "## 诊断结论",
      "- 引脚 `GPIO26` 冲突",
      "- 建议更换为 **GPIO6**",
      "",
      "```c",
      "gpio_set_level(GPIO_NUM_6, 1);",
      "```",
      "<script>alert(1)</script>",
    ].join("\n");

    const blocks = parseMarkdownBlocks(md);
    expect(blocks.map((b) => b.type)).toEqual(["heading", "list", "code", "paragraph"]);

    const html = renderInlineMarkdownToHtml("**加粗** `code` <script>x</script>");
    expect(html).toContain("<strong>加粗</strong>");
    expect(html).toContain('<code class="nexora-inline-code">code</code>');
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });
});
