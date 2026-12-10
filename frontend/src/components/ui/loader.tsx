// Dots variant of the 21st.dev "Loader" (beui.dev/components/motion/loader); the other 16 variants were left out.
import { motion, useReducedMotion } from "motion/react"
import { cn } from "@/lib/utils"

export function Loader({ size = 14, speed = 1, label = "Loading", className }: { size?: number; speed?: number; label?: string; className?: string }) {
  const reduce = useReducedMotion() ?? false
  const dot = size * 0.24
  return (
    <span role="status" aria-label={label} className={cn("inline-flex items-center justify-center", className)}>
      <span className="flex items-center" style={{ gap: size * 0.14 }}>
        {[0, 1, 2].map((i) => (
          <motion.span key={i} className="rounded-full bg-current" style={{ width: dot, height: dot }}
            animate={reduce ? { opacity: [0.4, 1, 0.4] } : { y: [0, -size * 0.3, 0], opacity: [0.5, 1, 0.5] }}
            transition={{ duration: speed, ease: "easeInOut", repeat: Infinity, delay: i * speed * 0.16 }} />
        ))}
      </span>
      <span className="sr-only">{label}</span>
    </span>
  )
}
