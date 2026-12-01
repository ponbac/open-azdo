import { defineConfig } from "vitest/config"

// The workspace `test` scripts start Vitest with `bun --bun`, so workers run on Bun like the published CLI does.
// oxlint-disable-next-line import/no-default-export -- Vitest loads its config from the default export.
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
  },
})
