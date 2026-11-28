/// <reference types="vitest/config" />
import { defineConfig } from "vite";

export default defineConfig({
  server: {
    port: 16978,
  },
  preview: {
    port: 16978,
  },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
  },
});
