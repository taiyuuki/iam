import "./assets/base.css";
import { bridge } from "./engine/bridge";
import { startLauncher } from "./engine/index";

startLauncher().catch(async (error: unknown) => {
  console.error("启动失败", error);
  await bridge.log(`启动失败：${String(error)}`).catch(() => {});
});
