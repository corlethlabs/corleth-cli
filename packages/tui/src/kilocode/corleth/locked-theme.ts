import type { CliRenderer, SyntaxStyle } from "@opentui/core"
import { createMemo, type Accessor } from "solid-js"
import { generateSubtleSyntax, generateSyntax, resolveTheme } from "../../theme"
import { corleth } from "./theme"
import { fun, rainbow } from "./fun"

export function lockedTheme(
  renderer: Pick<CliRenderer, "setBackgroundColor">,
  memo: (factory: () => SyntaxStyle) => Accessor<SyntaxStyle>,
) {
  const values = createMemo(() => resolveTheme(fun() ? rainbow : corleth, "dark"))
  const theme = new Proxy({} as ReturnType<typeof values>, {
    get(_target, key) {
      return Reflect.get(values(), key)
    },
    ownKeys: () => Reflect.ownKeys(values()),
    getOwnPropertyDescriptor: (_target, key) => Object.getOwnPropertyDescriptor(values(), key),
  })
  renderer.setBackgroundColor(theme.background)
  const fixed = () => undefined
  return {
    theme,
    selected: "corleth",
    all: () => ({ corleth }),
    has: (name: string) => name === "corleth",
    syntax: memo(() => generateSyntax(values())),
    subtleSyntax: memo(() => generateSubtleSyntax(values())),
    mode: () => "dark" as const,
    locked: () => true,
    lock: fixed,
    unlock: fixed,
    setMode: (_mode: "dark" | "light") => undefined,
    set: (name: string) => name === "corleth",
    ready: true,
  }
}
