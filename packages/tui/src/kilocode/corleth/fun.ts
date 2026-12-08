import { createSignal } from "solid-js"
import type { ThemeJson } from "../../theme"
import { corleth } from "./theme"

const [enabled, set] = createSignal(false)
export const fun = enabled

export const rainbow = {
  theme: {
    ...corleth.theme,
    primary: "#ff9ecb",
    secondary: "#c4a7ff",
    accent: "#80e8ff",
    borderActive: "#ff9ecb",
    markdownHeading: "#ff9ecb",
    markdownLink: "#80e8ff",
    markdownLinkText: "#aabfff",
    markdownEmph: "#ffca80",
    markdownListItem: "#b5ee91",
    markdownListEnumeration: "#e6a5ff",
    markdownCode: "#b5ee91",
    syntaxKeyword: "#ff9ecb",
    syntaxFunction: "#80e8ff",
    syntaxString: "#b5ee91",
    syntaxNumber: "#ffe28a",
    syntaxType: "#c4a7ff",
    syntaxOperator: "#ffca80",
  },
} satisfies ThemeJson

export function funCommand(close: () => void) {
  return {
    name: "corleth.fun",
    title: enabled() ? "Turn off rainbow colors" : "Turn on rainbow colors",
    category: "Appearance",
    slashName: "fun",
    run: () => {
      set((value) => !value)
      close()
    },
  }
}
