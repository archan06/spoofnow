import { Toaster as Sonner, type ToasterProps } from "sonner"
import { CircleCheck, OctagonAlert, TriangleAlert } from "lucide-react"

// Restyled to the chart tokens: flat Shoal panel, Contour hairline, no shadow.
export function Toaster(props: ToasterProps) {
  return (
    <Sonner
      position="top-center"
      offset={{ top: 68 }}
      mobileOffset={{ top: 68 }}
      icons={{
        success: <CircleCheck className="size-4 text-overprint" aria-hidden />,
        error: <OctagonAlert className="size-4 text-error" aria-hidden />,
        warning: <TriangleAlert className="size-4 text-warn" aria-hidden />,
      }}
      toastOptions={{
        classNames: {
          toast: "!bg-shoal !text-ink !border !border-contour !shadow-none !rounded-lg !font-sans !text-label",
          description: "!text-ink-muted",
        },
      }}
      {...props}
    />
  )
}
