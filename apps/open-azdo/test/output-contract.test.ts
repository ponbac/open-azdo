import { describe, expect, test } from "vitest"
import { spawnSync } from "node:child_process"
import { resolve } from "node:path"

const runOutputContract = (jsonLogs: boolean) => {
  const script = `
    import { Effect } from "effect"
    import { BaseRuntimeLayer, JsonBaseRuntimeLayer } from "@open-azdo/core/base-runtime"
    import { logInfo } from "@open-azdo/core/logging"

    const json = process.env.OPEN_AZDO_TEST_JSON === "true"

    await Effect.runPromise(
      Effect.gen(function* () {
        yield* logInfo("contract log", {
          mode: json ? "json" : "pretty",
        })

        process.stdout.write(json ? '{"result":"ok"}\\n' : "result ok\\n")
      }).pipe(
        Effect.provide(
          json ? JsonBaseRuntimeLayer : BaseRuntimeLayer,
        ),
      ),
    )
  `

  return spawnSync("bun", ["-e", script], {
    cwd: resolve(import.meta.dirname, ".."),
    env: {
      ...process.env,
      OPEN_AZDO_TEST_JSON: jsonLogs ? "true" : "false",
    },
    encoding: "utf8",
  })
}

describe("output contract", () => {
  test("default mode keeps the human result on stdout and pretty logs on stderr", () => {
    const result = runOutputContract(false)

    expect(result.status).toBe(0)
    expect(result.stdout).toBe("result ok\n")
    expect(result.stderr).toContain("contract log")
    expect(result.stderr).toContain("\u001b[")
  })

  test("json mode keeps final JSON on stdout and JSON logs on stderr", () => {
    const result = runOutputContract(true)

    expect(result.status).toBe(0)
    expect(result.stdout).toBe('{"result":"ok"}\n')

    const stderrLine = result.stderr.trim()
    expect(() => JSON.parse(stderrLine)).not.toThrow()
    expect(JSON.parse(stderrLine)).toEqual(
      expect.objectContaining({
        message: "contract log",
        annotations: {
          mode: "json",
        },
      }),
    )
  })

  test("failing command logs the short public error name without leaking nested causes", () => {
    const result = spawnSync(
      "bun",
      [
        "run",
        "./bin/open-azdo.ts",
        "review",
        "--json",
        "--model",
        "openai/gpt-5.4",
        "--workspace",
        "/tmp/workspace",
        "--organization",
        "acme",
        "--project",
        "project",
        "--repository-id",
        "repo-1",
        "--pull-request-id",
        "42",
        "--collection-url",
        "://nested-cause-sentinel",
      ],
      {
        cwd: resolve(import.meta.dirname, ".."),
        env: {
          ...process.env,
          SYSTEM_ACCESSTOKEN: "system-token",
        },
        encoding: "utf8",
      },
    )

    expect(result.status).toBe(1)
    expect(result.stdout).toBe("")
    expect(result.stderr).not.toContain("nested-cause-sentinel")
    expect(result.stderr).not.toContain("@open-azdo/cli/ConfigError")

    const parsed = JSON.parse(result.stderr.trim())
    expect(parsed).toEqual(
      expect.objectContaining({
        message: "open-azdo failed during startup.",
        annotations: {
          cause: expect.stringMatching(/^ConfigError: Invalid Azure DevOps collection URL\.\n {4}at /),
        },
      }),
    )
  })
})
