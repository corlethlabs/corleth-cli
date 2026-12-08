import { createMemo } from "solid-js"
import { useLocal } from "../context/local"
import { DialogSelect } from "../ui/dialog-select"
import { useDialog } from "../ui/dialog"
import { isCorleth } from "@opencode-ai/core/kilocode/corleth/product" // kilocode_change
import { reasoningTitle } from "@opencode-ai/core/kilocode/corleth/models" // kilocode_change

// kilocode_change start
export function DialogVariant(
  props: {
    variants?: string[]
    current?: string
    modelName?: string
    modelID?: string
    onSelect?: (variant: string) => void
  } = {},
) {
  // kilocode_change end
  const local = useLocal()
  const dialog = useDialog()

  const options = createMemo(() => {
    const variants = props.variants ?? local.model.variant.list()
    return [
      // kilocode_change start
      ...(!isCorleth()
        ? [
            {
              value: "default",
              title: "Default",
              onSelect: () => {
                dialog.clear()
                local.model.variant.set(undefined)
              },
            },
          ]
        : []),
      ...variants.map((variant) => ({
        // kilocode_change end
        value: variant,
        // kilocode_change start
        title: isCorleth()
          ? reasoningTitle(props.modelID ?? local.model.current()?.modelID, variant)
          : variant,
        footer: isCorleth() && variant === "xhigh" && !variants.includes("default") ? "Default" : undefined,
        // kilocode_change end
        onSelect: () => {
          // kilocode_change start
          if (props.onSelect) props.onSelect(variant)
          else local.model.variant.set(variant)
          // kilocode_change end
          dialog.clear()
        },
      })),
    ]
  })

  return (
    <DialogSelect<string>
      options={options()}
      /* kilocode_change start */
      title={
        props.modelName ? `Reasoning mode · ${props.modelName}` : isCorleth() ? "Reasoning mode" : "Select variant"
      }
      footer={props.modelName ? <text>Choose a mode to finish. Esc cancels model selection.</text> : undefined}
      current={props.current ?? local.model.variant.selected()}
      /* kilocode_change end */
      flat={true}
    />
  )
}
