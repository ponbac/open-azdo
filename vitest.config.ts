import { defineConfig } from "vitest/config"

// The workspace `test` scripts start Vitest with `bun --bun`, so workers run on Bun like the published CLI does.
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
  },
})
