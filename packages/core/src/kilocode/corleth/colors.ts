export const CORLETH_COLORS = {
  dark: {
    background: "#111410",
    panel: "#191d17",
    element: "#20261d",
    text: "#f1f0e8",
    muted: "#a7af9f",
    border: "#526047",
    subtle: "#333c2d",
    primary: "#c5f277",
    secondary: "#accb93",
    accent: "#d4ff8e",
    error: "#f5a48b",
    warning: "#e4c78a",
    success: "#b4dca0",
    info: "#a3d3ca",
    type: "#d0b7d8",
    added: "#23301c",
    removed: "#35221a",
  },
  light: {
    background: "#f1f0e8",
    panel: "#e8ecdf",
    element: "#dde4d1",
    text: "#17200f",
    muted: "#546149",
    border: "#89977b",
    subtle: "#c8d1bc",
    primary: "#456b21",
    secondary: "#536b3c",
    accent: "#375819",
    error: "#a13b27",
    warning: "#785716",
    success: "#3d632a",
    info: "#2c665e",
    type: "#735081",
    added: "#dce8d1",
    removed: "#f1dfd6",
  },
} as const

const color = (value: string) => {
  const rgb = [1, 3, 5].map((offset) => Number.parseInt(value.slice(offset, offset + 2), 16))
  return `\x1b[38;2;${rgb.join(";")}m`
}
const palette = CORLETH_COLORS.dark

export const CORLETH_STYLE = {
  TEXT_HIGHLIGHT: color(palette.primary),
  TEXT_HIGHLIGHT_BOLD: color(palette.primary) + "\x1b[1m",
  TEXT_DIM: color(palette.muted),
  TEXT_DIM_BOLD: color(palette.muted) + "\x1b[1m",
  TEXT_WARNING: color(palette.warning),
  TEXT_WARNING_BOLD: color(palette.warning) + "\x1b[1m",
  TEXT_DANGER: color(palette.error),
  TEXT_DANGER_BOLD: color(palette.error) + "\x1b[1m",
  TEXT_SUCCESS: color(palette.success),
  TEXT_SUCCESS_BOLD: color(palette.success) + "\x1b[1m",
  TEXT_INFO: color(palette.info),
  TEXT_INFO_BOLD: color(palette.info) + "\x1b[1m",
}
