import { createApp } from "vue";
import { createPinia } from "pinia";
import { applyThemeToDocument, generateNexoraThemeStylesheet } from "@nexora/design-system";
import App from "./App.vue";

// 注入统一 Design System 主题变量与基础样式
const styleEl = document.createElement("style");
styleEl.id = "nexora-design-system-theme";
styleEl.textContent = generateNexoraThemeStylesheet();
document.head.appendChild(styleEl);
applyThemeToDocument("dark");

const app = createApp(App);
app.use(createPinia());
app.mount("#app");
