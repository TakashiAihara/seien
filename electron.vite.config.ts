import { resolve } from "node:path";
import { defineConfig } from "electron-vite";

export default defineConfig({
  main: {},
  preload: {
    build: {
      rolldownOptions: {
        input: {
          index: resolve(import.meta.dirname, "src/preload/index.ts"),
          bubble: resolve(import.meta.dirname, "src/preload/bubble.ts"),
          settings: resolve(import.meta.dirname, "src/preload/settings.ts"),
          tasks: resolve(import.meta.dirname, "src/preload/tasks.ts"),
          extensions: resolve(import.meta.dirname, "src/preload/extensions.ts"),
          memory: resolve(import.meta.dirname, "src/preload/memory.ts"),
          mail: resolve(import.meta.dirname, "src/preload/mail.ts"),
        },
        output: {
          format: "cjs",
          entryFileNames: "[name].cjs",
        },
      },
    },
  },
  renderer: {
    build: {
      rolldownOptions: {
        input: {
          index: resolve(import.meta.dirname, "src/renderer/index.html"),
          bubble: resolve(import.meta.dirname, "src/renderer/bubble.html"),
          settings: resolve(import.meta.dirname, "src/renderer/settings.html"),
          tasks: resolve(import.meta.dirname, "src/renderer/tasks.html"),
          extensions: resolve(import.meta.dirname, "src/renderer/extensions.html"),
          memory: resolve(import.meta.dirname, "src/renderer/memory.html"),
          mail: resolve(import.meta.dirname, "src/renderer/mail.html"),
        },
      },
    },
  },
});
