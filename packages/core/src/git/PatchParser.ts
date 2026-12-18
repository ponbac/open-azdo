import { Effect } from "effect"

import { GitCommandError } from "../errors"

export type LineRangesByFile = ReadonlyMap<string, ReadonlyArray<LineRange>>

/** Check only the intervals Git produced, even for an arbitrarily large reported span. */
export const touchesLines = (ranges: ReadonlyArray<LineRange> | undefined, start: number, end = start) =>
  ranges?.some((range) => range.start <= end && range.end >= start) ?? false

export type LineRange = {
  readonly start: number
  readonly end: number
}

/** Decodes Git's C-quoted path bytes, retaining literal backslashes and filename whitespace. */
const decodeDiffPath = (headerPath: string) => {
  // Git appends a header separator tab to some unquoted names containing spaces.
  const path = headerPath.endsWith("\t") ? headerPath.slice(0, -1) : headerPath

  if (!path.startsWith('"') || !path.endsWith('"')) {
    return path
  }

  return path.slice(1, -1).replace(/\\[abfnrtv"\\]|(?:\\[0-7]{1,3})+/g, (escaped) => {
    switch (escaped) {
      case "\\a":
        return "\x07"
      case "\\b":
        return "\b"
      case "\\f":
        return "\f"
      case "\\n":
        return "\n"
      case "\\r":
        return "\r"
      case "\\t":
        return "\t"
      case "\\v":
        return "\v"
      case '\\"':
        return '"'
      case "\\\\":
        return "\\"
      default: {
        // Non-ASCII names use octal UTF-8 bytes, so decode the complete byte run together.
        const bytes = Array.from(escaped.matchAll(/\\[0-7]{1,3}/g), (match) => Number.parseInt(match[0].slice(1), 8))

        return new TextDecoder().decode(Uint8Array.from(bytes))
      }
    }
  })
}

const parseDiffPath = (line: string, side: "a" | "b") => {
  const path = decodeDiffPath(line.slice(4))
  const prefix = `${side}/`

  return path.startsWith(prefix) ? path.slice(prefix.length) : undefined
}

type DiffHunk = {
  leftLine: number
  rightLine: number
  leftRemaining: number
  rightRemaining: number
}

/** Reads both line origins and counts; omitted counts mean one line, while explicit zero stays zero. */
const parseDiffHunk = (line: string): DiffHunk | undefined => {
  const match = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/)

  if (match?.[1] === undefined || match[3] === undefined) {
    return undefined
  }

  return {
    leftLine: Number.parseInt(match[1], 10),
    rightLine: Number.parseInt(match[3], 10),
    leftRemaining: Number.parseInt(match[2] ?? "1", 10),
    rightRemaining: Number.parseInt(match[4] ?? "1", 10),
  }
}

/** Git emits monotonically increasing lines for each side, so only the last interval can grow. */
const appendLine = (byPath: Map<string, LineRange[]>, path: string, line: number) => {
  const ranges = byPath.get(path)

  if (!ranges) {
    byPath.set(path, [{ start: line, end: line }])

    return
  }

  const last = ranges.at(-1)

  if (last && last.end + 1 === line) {
    ranges[ranges.length - 1] = { start: last.start, end: line }
  } else {
    ranges.push({ start: line, end: line })
  }
}

/** Parse one Git stream, keeping file headers and intervals but discarding hunk bodies. */
export const createPatchParser = (workspace: string) => {
  const changedLinesByFile = new Map<string, LineRange[]>()
  const deletedLinesByFile = new Map<string, LineRange[]>()
  let leftPath: string | undefined
  let rightPath: string | undefined
  let hunk: DiffHunk | undefined
  let pending = ""
  let malformed = false

  const readLine = (line: string) => {
    // A no-newline marker describes the previous line without consuming either count.
    if (line.startsWith("\\")) return

    if (!hunk) {
      if (line.startsWith("diff --git ")) {
        leftPath = undefined
        rightPath = undefined
      } else if (line.startsWith("--- ")) {
        leftPath = parseDiffPath(line, "a")
      } else if (line.startsWith("+++ ")) {
        rightPath = parseDiffPath(line, "b")
      } else if (line.startsWith("@@")) {
        hunk = parseDiffHunk(line)

        if (!hunk) malformed = true
      }

      return
    }

    // Only the marker matters inside a counted hunk, even for content resembling a file header.
    const marker = line[0]

    if (marker === "+" && rightPath !== undefined) {
      appendLine(changedLinesByFile, rightPath, hunk.rightLine)
    } else if (marker === "-" && leftPath !== undefined) {
      appendLine(deletedLinesByFile, leftPath, hunk.leftLine)
    } else if (marker !== " ") {
      malformed = true

      return
    }

    if (marker !== "-") {
      hunk.rightLine += 1
      hunk.rightRemaining -= 1
    }

    if (marker !== "+") {
      hunk.leftLine += 1
      hunk.leftRemaining -= 1
    }

    if (hunk.leftRemaining < 0 || hunk.rightRemaining < 0) malformed = true

    if (hunk.leftRemaining === 0 && hunk.rightRemaining === 0) hunk = undefined
  }

  const write = (chunk: string) => {
    // Split on LF alone. For long source lines keep just the marker across chunks.
    let start = 0

    while (start < chunk.length && !malformed) {
      const lf = chunk.indexOf("\n", start)
      const part = chunk.slice(start, lf === -1 ? undefined : lf)
      pending = hunk ? pending || part.charAt(0) : pending + part

      if (lf === -1) return
      readLine(pending)
      pending = ""
      start = lf + 1
    }
  }

  const finish = () => {
    if (pending) readLine(pending)

    if (malformed || hunk) {
      return Effect.fail(
        new GitCommandError({
          message: "Git returned an invalid or incomplete patch.",
          operation: "Git.resolveDiffRange.diff",
          command: "git diff",
          cwd: workspace,
          detail: "The unified diff did not match its hunk headers.",
        }),
      )
    }

    return Effect.succeed({ changedLinesByFile, deletedLinesByFile, rightPath })
  }

  return { write, finish }
}
