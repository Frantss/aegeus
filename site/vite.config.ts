import { defineConfig } from "vite-plus";
import { tanstackStart } from "@tanstack/solid-start/plugin/vite";
import solid from "@solidjs/vite-plugin";
export default defineConfig({
  // In CI, `localhost` can be one address for the server that prerenders and another for its client.
  preview: { host: "127.0.0.1" },
  plugins: [
    tanstackStart({
      prerender: { enabled: true },
      router: { codeSplittingOptions: { defaultBehavior: [] } },
    }),
    solid({ ssr: true }),
  ],
});
