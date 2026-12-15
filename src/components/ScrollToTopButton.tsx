import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion, useMotionValue, useTransform } from 'framer-motion'
import { ArrowUp } from 'lucide-react'

const SIZE = 48
const STROKE_WIDTH = 3
const RADIUS = 22
const CIRCUMFERENCE = 2 * Math.PI * RADIUS
const SCROLL_THRESHOLD = 120

/**
 * Floating scroll-to-top button with a circular scroll-progress ring.
 * Shown only on viewports where Navbar collapses into the mobile menu (`md:hidden`).
 */
export default function ScrollToTopButton() {
  const [visible, setVisible] = useState(false)
  const rafRef = useRef(0)
  const progress = useMotionValue(0)
  const strokeDashoffset = useTransform(progress, (p) => CIRCUMFERENCE * (1 - p))

  useEffect(() => {
    const updateScroll = () => {
      const scrollY = window.scrollY
      const maxScroll = document.documentElement.scrollHeight - window.innerHeight
      const ratio = maxScroll > 0 ? Math.max(0, Math.min(1, scrollY / maxScroll)) : 0

      progress.set(ratio)

      const shouldShow = maxScroll > 0 && scrollY > SCROLL_THRESHOLD
      setVisible((prev) => (prev !== shouldShow ? shouldShow : prev))
    }

    const scheduleUpdate = () => {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = requestAnimationFrame(updateScroll)
    }

    window.addEventListener('scroll', scheduleUpdate, { passive: true })
    window.addEventListener('resize', scheduleUpdate, { passive: true })

    const resizeObserver = new ResizeObserver(scheduleUpdate)
    resizeObserver.observe(document.documentElement)

    updateScroll()

    return () => {
      window.removeEventListener('scroll', scheduleUpdate)
      window.removeEventListener('resize', scheduleUpdate)
      resizeObserver.disconnect()
      cancelAnimationFrame(rafRef.current)
    }
  }, [progress])

  const scrollToTop = () => {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    window.scrollTo({
      top: 0,
      behavior: reducedMotion ? 'auto' : 'smooth',
    })
  }

  return (
    <AnimatePresence>
      {visible && (
        <motion.button
          type="button"
          onClick={scrollToTop}
          aria-label="Scroll to top"
          initial={{ opacity: 0, scale: 0.8 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.8 }}
          transition={{ duration: 0.2, ease: 'easeOut' }}
          style={{ marginBottom: 'env(safe-area-inset-bottom)' }}
          className="group fixed bottom-5 right-5 z-40 flex h-12 w-12 items-center justify-center rounded-full bg-white shadow-lg transition-transform active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:bg-gray-900 dark:shadow-black/60 md:hidden"
        >
          <svg
            viewBox={`0 0 ${SIZE} ${SIZE}`}
            className="pointer-events-none absolute inset-0 h-full w-full -rotate-90"
            aria-hidden="true"
          >
            <circle
              cx={SIZE / 2}
              cy={SIZE / 2}
              r={RADIUS}
              fill="none"
              strokeWidth={STROKE_WIDTH}
              className="stroke-gray-200 dark:stroke-gray-700"
            />
            <motion.circle
              cx={SIZE / 2}
              cy={SIZE / 2}
              r={RADIUS}
              fill="none"
              strokeWidth={STROKE_WIDTH}
              strokeLinecap="butt"
              strokeDasharray={CIRCUMFERENCE}
              style={{ strokeDashoffset }}
              className="stroke-gray-900 dark:stroke-white"
            />
          </svg>
          <ArrowUp
            size={20}
            strokeWidth={2.25}
            className="relative z-10 text-blue-600 transition-transform duration-200 group-hover:-translate-y-0.5 dark:text-blue-400"
            aria-hidden="true"
          />
        </motion.button>
      )}
    </AnimatePresence>
  )
}
