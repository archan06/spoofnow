/**
 * SegmentedControl, from 21st.dev (Klyv UI, MIT, © 2026 Klyv contributors), restyled to the chart tokens:
 * flat Deep track with a Contour hairline; the selected segment is a raised Shoal tile, never magenta
 * (magenta is reserved for simulated things).
 */
import { useRef, type ComponentType, type KeyboardEvent } from "react"
import { cn } from "@/lib/utils"

export type IconComponent = ComponentType<{ size?: number | string; strokeWidth?: number | string; className?: string; "aria-hidden"?: boolean | "true" | "false" }>

export interface SegmentedOption<T extends string = string> {
  value: T
  label: string
  icon?: IconComponent
  iconOnly?: boolean
  disabled?: boolean
}

export interface SegmentedControlProps<T extends string = string> {
  options: SegmentedOption<T>[]
  value: T
  onValueChange: (value: T) => void
  label: string
  fullWidth?: boolean
  className?: string
}

/** Radiogroup with roving focus: arrow keys move between options; only the selected one is a tab stop. */
export function SegmentedControl<T extends string = string>({ options, value, onValueChange, label, fullWidth, className }: SegmentedControlProps<T>) {
  const refs = useRef<(HTMLButtonElement | null)[]>([])

  const move = (event: KeyboardEvent, index: number) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return
    event.preventDefault()
    const step = event.key === "ArrowRight" ? 1 : -1
    const total = options.length
    for (let offset = 1; offset <= total; offset += 1) {
      const next = (index + step * offset + total * offset) % total
      if (!options[next].disabled) {
        onValueChange(options[next].value)
        refs.current[next]?.focus()
        return
      }
    }
  }

  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn("inline-flex items-center gap-0.5 rounded-sm border border-contour bg-deep p-0.5", fullWidth && "flex w-full", className)}
    >
      {options.map((option, index) => {
        const selected = option.value === value
        const Icon = option.icon
        return (
          <button
            key={option.value}
            ref={(node) => { refs.current[index] = node }}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={option.disabled}
            tabIndex={selected ? 0 : -1}
            onClick={() => onValueChange(option.value)}
            onKeyDown={(event) => move(event, index)}
            className={cn(
              "inline-flex h-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-[2px] px-2.5 text-label uppercase tracking-wider transition-colors",
              "disabled:pointer-events-none disabled:opacity-40",
              option.iconOnly && "w-8 px-0",
              fullWidth && "flex-1",
              selected ? "bg-shoal font-semibold text-ink ring-1 ring-contour" : "font-medium text-ink-muted hover:text-ink",
            )}
          >
            {Icon && <Icon size={15} strokeWidth={2} aria-hidden="true" />}
            {option.iconOnly ? <span className="sr-only">{option.label}</span> : option.label}
          </button>
        )
      })}
    </div>
  )
}

export default SegmentedControl
