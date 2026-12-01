import { describe, expect, test } from "vitest"

import packageManifest from "../package.json"

describe("package manifest", () => {
  test("does not publish workspace protocol runtime dependencies", () => {
    const runtimeDependencies = packageManifest.dependencies ?? {}

    for (const version of Object.values(runtimeDependencies)) {
      expect(version.startsWith("workspace:")).toBe(false)
    }
  })
})
