import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react"

export interface FitLayout {
  pageSize: number
  cols: number
  rows: number
}

/**
 * Auto-fit pagination hook for `.md-stage-scroll` studio viewports:
 * Measures the live stage dimensions via ResizeObserver and computes the exact
 * number of list rows or grid cards (`cols * rows`) that fit cleanly without
 * inner vertical scrolling, while preserving the first visible item's page anchor
 * across window resizes, sidebar collapse, or list/grid toggles.
 */
export function useFitLayout(
  el: HTMLElement | null,
  mode: "list" | "grid",
  gridBodyPx: number,
  setPage?: Dispatch<SetStateAction<number>>
): FitLayout {
  const [layout, setLayout] = useState<FitLayout>({
    pageSize: 12,
    cols: 1,
    rows: 12,
  })

  useEffect(() => {
    if (!el) return
    const LIST_ROW_MIN = 54
    const LIST_GAP = 8
    const GRID_GAP = 11
    const GRID_MIN_COL = 210

    const compute = () => {
      const cs = window.getComputedStyle(el)
      const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight)
      const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom)
      const availW = el.clientWidth - padX
      const availH = el.clientHeight - padY
      if (availW <= 0 || availH <= 0) return

      let next: FitLayout
      if (mode === "list") {
        const rows = Math.max(
          1,
          Math.floor((availH + LIST_GAP) / (LIST_ROW_MIN + LIST_GAP))
        )
        next = { pageSize: rows, cols: 1, rows }
      } else {
        const cols = Math.max(
          1,
          Math.floor((availW + GRID_GAP) / (GRID_MIN_COL + GRID_GAP))
        )
        const cardW = (availW - (cols - 1) * GRID_GAP) / cols
        const cardMinH = Math.max(120, (cardW * 10) / 16) * 0.78 + gridBodyPx
        const rows = Math.max(
          1,
          Math.floor((availH + GRID_GAP) / (cardMinH + GRID_GAP))
        )
        next = { pageSize: rows * cols, cols, rows }
      }
      setLayout((prev) =>
        prev.pageSize === next.pageSize &&
        prev.cols === next.cols &&
        prev.rows === next.rows
          ? prev
          : next
      )
    }

    compute()
    const ro = new ResizeObserver(() => compute())
    ro.observe(el)
    return () => ro.disconnect()
  }, [el, mode, gridBodyPx])

  const prevSizeRef = useRef(layout.pageSize)
  useEffect(() => {
    const prev = prevSizeRef.current
    if (prev !== layout.pageSize) {
      if (setPage) {
        setPage((p) => Math.floor(((p - 1) * prev) / layout.pageSize) + 1)
      }
      prevSizeRef.current = layout.pageSize
    }
  }, [layout.pageSize, setPage])

  return layout
}
