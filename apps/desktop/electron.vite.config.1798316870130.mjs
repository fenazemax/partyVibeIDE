// electron.vite.config.ts
import { resolve } from "node:path";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
var electron_vite_config_default = defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: ["@partyvibe/shared", "@partyvibe/agent-adapters"] })]
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: ["@partyvibe/shared"] })]
  },
  renderer: {
    server: {
      host: "127.0.0.1"
    },
    resolve: {
      alias: {
        "@renderer": resolve("src/renderer/src")
      }
    },
    plugins: [react(), tailwindcss()]
  }
});
export {
  electron_vite_config_default as default
};
