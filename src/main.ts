import "./assets/base.css";
import { createTauriBridge } from "./engine/bridge";
import { createEngine } from "./engine/index";

const container = document.querySelector<HTMLElement>("#app");
if (!container) throw new Error("页面上找不到 #app");

const bridge = createTauriBridge();
createEngine({ container, bridge })
  .start()
  .catch(async (error: unknown) => {
    console.error("启动失败", error);
    await bridge.log(`启动失败：${String(error)}`).catch(() => {});
  });
