import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import type { StudioToolDefinition } from "../config/tools"

export interface MarketAgencyRemote {
  id: string
  name: string
  slug: string
  logo_data_url: string | null
  enabled: boolean
  sort_order: number
}

export interface MarketCategoryRemote {
  id: string
  agency_id: string
  name: string
  slug: string
  enabled: boolean
  sort_order: number
  active_batch_id: string | null
  keyword_count: number
  hidden_gem_count: number
  high_traffic_count: number
  topic_count: number
  ai_enriched_count: number
  published_at: string | null
}

export interface MarketCatalogCache {
  agencies: MarketAgencyRemote[]
  categories: MarketCategoryRemote[]
  synced_at: string
  is_offline_cache: boolean
}

interface MarketDatasetOverview {
  total_keywords: number
  hidden_gem_count: number
  high_traffic_count: number
  measured_traffic_count: number
  trademark_risk_count: number
  seasonal_count: number
  evergreen_count: number
  topic_count: number
  cumulative_batches?: number
  data_lag_months?: number
  multi_batch_verified_count?: number
  build_now_count?: number
  upcoming_peak_count?: number
  market_summary: string
  recommended_focus: string
  caution_area: string
}

interface MarketTopicCluster {
  id: string
  name: string
  keyword_count: number
  hidden_gem_count: number
  avg_opportunity_score: number
  avg_traffic: number | null
  seasonality: string
  top_keywords: string[]
  creative_direction: string
  recommended_tool_id?: string | null
  recommended_tool_name?: string | null
  action_label?: string
}

interface MarketKeywordItem {
  id: string
  keyword: string
  source_type: string
  source_url?: string | null
  provider_classification: string | null
  traffic_raw: string | null
  traffic_value: number | null
  share_hint_raw: string | null
  demand_raw: string | null
  demand_value: number | null
  supply_raw: string | null
  supply_value: number | null
  source_count: number
  opportunity_score: number
  confidence_score: number
  competition_hint: string
  topic_id: string
  topic_name: string
  intent_type: string
  seasonality: string
  trademark_risk: boolean
  why_it_matters: string
  creative_angles: string[]
  buyer_use_case: string
  recommended_asset_type: string
  related_keywords: string[]
  risk_note: string | null
  ai_enriched: boolean
  batch_appearances?: number
  trend_direction?: string
  action_verdict?: string
  action_label?: string
  recommended_tool_id?: string | null
  recommended_tool_name?: string | null
  recommended_tool_reason?: string
}

interface MarketForecastKeywordPick {
  keyword_id: string
  keyword: string
  opportunity_score: number
  batch_appearances: number
  signal_label: string
  source_url?: string | null
  recommended_tool_id?: string | null
  recommended_tool_name?: string | null
  is_evergreen_momentum?: boolean
}

interface MarketMonthlyForecast {
  month_offset: number
  target_year: number
  target_month: number
  month_label: string
  upload_window_badge: string
  lead_time_advice: string
  demand_score: number
  matched_csv_count: number
  hidden_gem_count: number
  calendar_events: string[]
  top_csv_picks: MarketForecastKeywordPick[]
  recommended_tool_id?: string | null
  recommended_tool_name?: string | null
}

interface MarketCategoryDashboard {
  batch_id: string
  agency_id: string
  agency_name: string
  category_id: string
  category_name: string
  published_at: string
  ai_model_used: string | null
  is_offline_cached: boolean
  overview: MarketDatasetOverview
  topics: MarketTopicCluster[]
  forecast_3m?: MarketMonthlyForecast[]
  top_opportunities: MarketKeywordItem[]
  top_hidden_gems: MarketKeywordItem[]
  available_classifications: string[]
}

interface MarketKeywordQueryResponse {
  items: MarketKeywordItem[]
  total_filtered: number
  page: number
  page_size: number
  total_pages: number
}

interface MarketBookmarkItem {
  key: string
  keyword_id: string
  keyword: string
  source_url?: string | null
  agency_id: string
  agency_name: string
  category_id: string
  category_name: string
  provider_classification: string | null
  traffic_raw: string | null
  opportunity_score: number
  topic_name: string
  saved_at: string
}

type SubTabId = "overview" | "keywords" | "analysis"
type QuickPresetId =
  | "all"
  | "build_now"
  | "forecast_3m"
  | "hidden_gem"
  | "multi_wave"
  | "tool_background"
  | "tool_mascot"
  | "tool_pattern"
  | "saved"

export interface MarketInsightPanelProps {
  selectedAgencyId: string | null
  onSelectAgency: (agencyId: string | null) => void
  onCatalogLoaded?: (catalog: MarketCatalogCache | null, loading: boolean) => void
  studioTools: readonly StudioToolDefinition[]
  onLaunchAssetCreatorTool: (tool: StudioToolDefinition, keywordHint?: string) => void
  onOpenMasteringTool: (target: "upscaler" | "remove-bg" | "auto-trace" | "converter") => void
  refreshSignal?: number
  onBrowserOpenChange?: (isOpen: boolean) => void
  closeBrowserSignal?: number
}

interface ResolvedKeywordUrls {
  primaryUrl: string
  csvUrl: string | null
  searchUrl: string
  hasDistinctCsvUrl: boolean
}

interface ActiveMarketBrowserSession {
  keyword: string
  agencyName: string
  categoryName: string
  initialUrl: string
  csvUrl: string | null
  searchUrl: string
  hasDistinctCsvUrl: boolean
  recommendedToolId?: string | null
}

interface MarketBrowserNavState {
  currentUrl: string
  canGoBack: boolean
  canGoForward: boolean
  isLoading: boolean
  isVisible: boolean
}

function buildSmartAgencySearchUrl(
  keyword: string,
  agencyName: string,
  categoryName: string,
  csvUrl: string | null
): string {
  const cleanKw = keyword.trim()
  const encoded = encodeURIComponent(cleanKw)
  const slug = cleanKw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
  const agLower = `${agencyName} ${csvUrl ?? ""}`.toLowerCase()
  const catLower = categoryName.toLowerCase()
  const isVector = catLower.includes("vector") || catLower.includes("svg") || catLower.includes("illustr")
  const isVideo = catLower.includes("video") || catLower.includes("footage") || catLower.includes("motion")
  const isPhoto = catLower.includes("photo")

  if (agLower.includes("adobe")) {
    if (isVector) {
      return `https://stock.adobe.com/search?filters%5Bcontent_type%3Azip_vector%5D=1&k=${encoded}`
    }
    if (isVideo) {
      return `https://stock.adobe.com/search/video?k=${encoded}`
    }
    if (isPhoto) {
      return `https://stock.adobe.com/search/images?filters%5Bcontent_type%3Aphoto%5D=1&k=${encoded}`
    }
    return `https://stock.adobe.com/search?k=${encoded}`
  }

  if (agLower.includes("shutterstock")) {
    if (isVideo) {
      return `https://www.shutterstock.com/video/search/${slug || encoded}`
    }
    if (isVector) {
      return `https://www.shutterstock.com/search/${slug || encoded}?image_type=vector`
    }
    if (isPhoto) {
      return `https://www.shutterstock.com/search/${slug || encoded}?image_type=photo`
    }
    return `https://www.shutterstock.com/search/${slug || encoded}`
  }

  if (agLower.includes("freepik")) {
    if (isVector) {
      return `https://www.freepik.com/search?format=search&type=vector&query=${encoded}`
    }
    if (isPhoto) {
      return `https://www.freepik.com/search?format=search&type=photo&query=${encoded}`
    }
    return `https://www.freepik.com/search?format=search&query=${encoded}`
  }

  if (agLower.includes("vecteezy")) {
    if (isVideo) {
      return `https://www.vecteezy.com/free-videos/${slug || encoded}`
    }
    if (isPhoto) {
      return `https://www.vecteezy.com/free-photos/${slug || encoded}`
    }
    return `https://www.vecteezy.com/free-vector/${slug || encoded}`
  }

  if (agLower.includes("istock") || agLower.includes("getty")) {
    return `https://www.istockphoto.com/search/2/image?phrase=${encoded}`
  }

  if (agLower.includes("dreamstime")) {
    return `https://www.dreamstime.com/photos-images/${slug || encoded}.html`
  }

  if (agLower.includes("depositphotos")) {
    return `https://depositphotos.com/stock-photos/${slug || encoded}.html`
  }

  if (agLower.includes("pond5")) {
    return `https://www.pond5.com/stock-footage/${slug || encoded}`
  }

  if (csvUrl) {
    try {
      const u = new URL(csvUrl)
      return `${u.origin}/search?q=${encoded}`
    } catch {
      // fall through
    }
  }

  return `https://www.google.com/search?q=${encodeURIComponent(`${agencyName} ${cleanKw}`.trim())}`
}

function resolveKeywordUrls(
  kw: Pick<MarketKeywordItem, "keyword" | "source_url">,
  agencyName: string,
  categoryName: string
): ResolvedKeywordUrls {
  const rawCsv = kw.source_url?.trim() || null
  const validCsv =
    rawCsv && (rawCsv.startsWith("https://") || rawCsv.startsWith("http://"))
      ? rawCsv
      : null
  const searchUrl = buildSmartAgencySearchUrl(
    kw.keyword,
    agencyName,
    categoryName,
    validCsv
  )
  const primaryUrl = validCsv || searchUrl
  const hasDistinctCsvUrl = Boolean(validCsv && validCsv !== searchUrl)
  return {
    primaryUrl,
    csvUrl: validCsv,
    searchUrl,
    hasDistinctCsvUrl,
  }
}

let marketBrowserLaunchSeq = 0

function MarketBrowserWorkspace({
  session,
  recommendedTool,
  onLaunchTool,
  onCopyText,
  onBack,
}: {
  session: ActiveMarketBrowserSession
  recommendedTool: StudioToolDefinition | null
  onLaunchTool: () => void
  onCopyText: (text: string, label: string) => void
  onBack: () => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const urlInputRef = useRef<HTMLInputElement>(null)
  const isEditingRef = useRef(false)

  const [liveUrl, setLiveUrl] = useState(session.initialUrl)
  const [urlDraft, setUrlDraft] = useState(session.initialUrl)
  const [canGoBack, setCanGoBack] = useState(false)
  const [canGoForward, setCanGoForward] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [navError, setNavError] = useState<string | null>(null)

  useEffect(() => {
    setLiveUrl(session.initialUrl)
    setUrlDraft(session.initialUrl)
    setNavError(null)
  }, [session.initialUrl])

  useEffect(() => {
    let mounted = true
    let unlisten: (() => void) | null = null
    void listen<MarketBrowserNavState>("stockstudio-market-browser-nav", (event) => {
      if (!mounted || !event.payload) return
      const p = event.payload
      setCanGoBack(Boolean(p.canGoBack))
      setCanGoForward(Boolean(p.canGoForward))
      setIsLoading(Boolean(p.isLoading))
      if (p.currentUrl) {
        setLiveUrl(p.currentUrl)
        if (!isEditingRef.current) {
          setUrlDraft(p.currentUrl)
        }
      }
    }).then((fn) => {
      if (mounted) unlisten = fn
      else fn()
    })
    return () => {
      mounted = false
      if (unlisten) unlisten()
    }
  }, [])

  // Gentle live URL sync so client-side SPA pushState changes (filter clicks / pagination
  // on Adobe Stock, Freepik, Shutterstock, Vecteezy) always reflect in the editable URL bar!
  useEffect(() => {
    const timer = window.setInterval(() => {
      void invoke<MarketBrowserNavState>("sync_market_browser_state")
        .then((state) => {
          if (!state?.currentUrl) return
          setCanGoBack(Boolean(state.canGoBack))
          setCanGoForward(Boolean(state.canGoForward))
          setLiveUrl((prev) => {
            if (prev !== state.currentUrl && !isEditingRef.current) {
              setUrlDraft(state.currentUrl)
            }
            return state.currentUrl
          })
        })
        .catch(() => undefined)
    }, 900)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    let cancelled = false
    let rafId: number | null = null
    const token = ++marketBrowserLaunchSeq
    setIsLoading(true)
    setNavError(null)

    const launch = () => {
      if (cancelled) return
      const rect = containerRef.current?.getBoundingClientRect()
      if (!rect || rect.width <= 0 || rect.height <= 0) {
        rafId = window.requestAnimationFrame(launch)
        return
      }
      invoke<MarketBrowserNavState>("open_market_browser", {
        url: session.initialUrl,
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
      })
        .then((state) => {
          if (cancelled) return
          setCanGoBack(Boolean(state.canGoBack))
          setCanGoForward(Boolean(state.canGoForward))
          setIsLoading(Boolean(state.isLoading))
          if (state.currentUrl) {
            setLiveUrl(state.currentUrl)
            if (!isEditingRef.current) {
              setUrlDraft(state.currentUrl)
            }
          }
          containerRef.current?.dispatchEvent(new Event("stockstudio-mb-ready"))
        })
        .catch((err) => {
          if (cancelled) return
          setIsLoading(false)
          setNavError(typeof err === "string" ? err : "Gagal memuat halaman website.")
        })
    }

    launch()

    return () => {
      cancelled = true
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      queueMicrotask(() => {
        if (marketBrowserLaunchSeq === token) {
          void invoke("close_market_browser").catch(() => undefined)
        }
      })
    }
  }, [session.initialUrl])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const syncBounds = () => {
      const rect = container.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      void invoke("resize_market_browser", {
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
      }).catch(() => undefined)
    }
    container.addEventListener("stockstudio-mb-ready", syncBounds)
    const observer = new ResizeObserver(syncBounds)
    observer.observe(container)
    window.addEventListener("resize", syncBounds)
    return () => {
      observer.disconnect()
      container.removeEventListener("stockstudio-mb-ready", syncBounds)
      window.removeEventListener("resize", syncBounds)
    }
  }, [navError])

  const handleNavigateUrl = async (targetRaw: string) => {
    const trimmed = targetRaw.trim()
    if (!trimmed) return
    setNavError(null)
    setIsLoading(true)
    try {
      const next = await invoke<MarketBrowserNavState>("navigate_market_browser", {
        url: trimmed,
      })
      setCanGoBack(Boolean(next.canGoBack))
      setCanGoForward(Boolean(next.canGoForward))
      setIsLoading(Boolean(next.isLoading))
      if (next.currentUrl) {
        setLiveUrl(next.currentUrl)
        setUrlDraft(next.currentUrl)
      }
      isEditingRef.current = false
      urlInputRef.current?.blur()
    } catch (err) {
      setIsLoading(false)
      setNavError(typeof err === "string" ? err : "Format URL tidak valid.")
    }
  }

  const handleControl = async (action: "back" | "forward" | "reload") => {
    setNavError(null)
    setIsLoading(true)
    try {
      const next = await invoke<MarketBrowserNavState>("control_market_browser", {
        action,
      })
      setCanGoBack(Boolean(next.canGoBack))
      setCanGoForward(Boolean(next.canGoForward))
      setIsLoading(Boolean(next.isLoading))
      if (next.currentUrl && !isEditingRef.current) {
        setLiveUrl(next.currentUrl)
        setUrlDraft(next.currentUrl)
      }
    } catch (err) {
      setIsLoading(false)
      if (typeof err === "string" && err.trim()) {
        setNavError(err)
      }
    }
  }

  const isOnCsvUrl = Boolean(session.csvUrl && liveUrl === session.csvUrl)
  const isOnSearchUrl = liveUrl === session.searchUrl
  const isDraftDirty = urlDraft.trim() !== liveUrl.trim()

  return (
    <div className="flow-shell mi-browser-shell">
      <div className="flow-bar mi-browser-bar">
        {/* Back to Market Insight Table (preserves all filters & scroll) */}
        <button
          type="button"
          className="mi-browser-back-btn"
          onClick={onBack}
          title="Return to Market Insight keyword list"
        >
          ‹ Back
        </button>

        {/* Browser History Controls */}
        <div className="mi-browser-nav-group" role="group" aria-label="Browser navigation">
          <button
            type="button"
            className="mi-browser-icon-btn"
            disabled={!canGoBack}
            onClick={() => void handleControl("back")}
            title="Back"
            aria-label="Back"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
              <path d="m15 18-6-6 6-6" />
            </svg>
          </button>
          <button
            type="button"
            className="mi-browser-icon-btn"
            disabled={!canGoForward}
            onClick={() => void handleControl("forward")}
            title="Forward"
            aria-label="Forward"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
              <path d="m9 18 6-6-6-6" />
            </svg>
          </button>
          <button
            type="button"
            className="mi-browser-icon-btn"
            onClick={() => void handleControl("reload")}
            title="Reload page"
            aria-label="Reload page"
          >
            <svg
              className={isLoading ? "is-spinning" : ""}
              width="13.5"
              height="13.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
              <path d="M21 3v5h-5" />
            </svg>
          </button>
        </div>

        {/* Full-Width Visible & Editable URL Address Bar */}
        <form
          className="mi-url-bar-form"
          onSubmit={(e) => {
            e.preventDefault()
            void handleNavigateUrl(urlDraft)
          }}
        >
          <span className="mi-url-lock" title="Isolated StockStudio Research Browser" aria-hidden="true">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="9" />
              <path d="M3.6 9h16.8M3.6 15h16.8M12 3a15 15 0 0 0 0 18M12 3a15 15 0 0 1 0 18" />
            </svg>
          </span>

          <input
            ref={urlInputRef}
            type="text"
            className="mi-url-input"
            value={urlDraft}
            spellCheck={false}
            autoComplete="off"
            aria-label="Website URL (click to edit and press Enter)"
            placeholder="https://stock.adobe.com/search?k=..."
            onFocus={(e) => {
              isEditingRef.current = true
              if (e.currentTarget.value === liveUrl) {
                // Keep cursor where clicked, or allow quick full edit
              }
            }}
            onBlur={() => {
              isEditingRef.current = false
            }}
            onChange={(e) => {
              isEditingRef.current = true
              setUrlDraft(e.target.value)
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault()
                isEditingRef.current = false
                setUrlDraft(liveUrl)
                e.currentTarget.blur()
              }
            }}
          />

          {isDraftDirty ? (
            <button
              type="submit"
              className="mi-url-go-btn"
              title="Open edited URL (Enter)"
            >
              Go
            </button>
          ) : (
            <button
              type="button"
              className="mi-url-copy-btn"
              title="Copy current URL"
              onClick={() => onCopyText(liveUrl, "Copied website URL")}
            >
              Copy URL
            </button>
          )}
        </form>

        {/* 1-Click Quick URL Switcher: CSV Link <-> Agency Search All */}
        {session.hasDistinctCsvUrl && session.csvUrl ? (
          <div className="mi-url-mode-switch" role="group" aria-label="Quick URL mode">
            <button
              type="button"
              className={`mi-url-mode-btn ${isOnCsvUrl ? "is-active" : ""}`}
              onClick={() => void handleNavigateUrl(session.csvUrl!)}
              title={`Load original CSV URL: ${session.csvUrl}`}
            >
              CSV Link
            </button>
            <button
              type="button"
              className={`mi-url-mode-btn ${isOnSearchUrl ? "is-active" : ""}`}
              onClick={() => void handleNavigateUrl(session.searchUrl)}
              title={`Switch to full ${session.agencyName} search for "${session.keyword}"`}
            >
              Search All
            </button>
          </div>
        ) : !isOnSearchUrl ? (
          <button
            type="button"
            className="mi-browser-reset-btn"
            onClick={() => void handleNavigateUrl(session.searchUrl)}
            title={`Return to ${session.agencyName} search for "${session.keyword}"`}
          >
            Search &ldquo;{session.keyword}&rdquo;
          </button>
        ) : null}

        {/* Direct Execution Shortcut */}
        {recommendedTool ? (
          <button
            type="button"
            className="mi-browser-create-btn"
            onClick={onLaunchTool}
            title={`Copy "${session.keyword}" and open ${recommendedTool.name} in Asset Creator`}
          >
            Open in {recommendedTool.name}
          </button>
        ) : (
          <button
            type="button"
            className="mi-browser-reset-btn"
            onClick={() =>
              onCopyText(session.keyword, `Copied "${session.keyword}"`)
            }
            title="Copy keyword to clipboard"
          >
            Copy Keyword
          </button>
        )}
      </div>

      {navError && (
        <div className="mi-browser-error-bar" role="alert">
          <span>{navError}</span>
          <button
            type="button"
            onClick={() => setNavError(null)}
            aria-label="Dismiss error"
          >
            ✕
          </button>
        </div>
      )}

      <div ref={containerRef} className="mi-browser-stage" />
    </div>
  )
}

type MiIconName =
  | "flame"
  | "gem"
  | "calendar"
  | "clock"
  | "shield"
  | "check"
  | "warn"
  | "image"
  | "sparkles"
  | "grid"
  | "star"

function MiIcon({ name, size = 13 }: { name: MiIconName; size?: number }) {
  const props = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "1.9",
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
    style: { flexShrink: 0, display: "inline-block", verticalAlign: "-2px" },
  }
  switch (name) {
    case "flame":
      return (
        <svg {...props}>
          <path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z" />
        </svg>
      )
    case "gem":
      return (
        <svg {...props}>
          <path d="M6 3h12l4 6-10 13L2 9Z" />
          <path d="M11 3 8 9l4 13 4-13-3-6" />
          <path d="M2 9h20" />
        </svg>
      )
    case "calendar":
      return (
        <svg {...props}>
          <rect x="3" y="4" width="18" height="18" rx="2" />
          <line x1="16" y1="2" x2="16" y2="6" />
          <line x1="8" y1="2" x2="8" y2="6" />
          <line x1="3" y1="10" x2="21" y2="10" />
        </svg>
      )
    case "clock":
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="10" />
          <polyline points="12 6 12 12 16 14" />
        </svg>
      )
    case "shield":
      return (
        <svg {...props}>
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
          <path d="m9 12 2 2 4-4" />
        </svg>
      )
    case "warn":
      return (
        <svg {...props}>
          <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
          <line x1="12" y1="9" x2="12" y2="13" />
          <line x1="12" y1="17" x2="12.01" y2="17" />
        </svg>
      )
    case "image":
      return (
        <svg {...props}>
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <circle cx="8.5" cy="8.5" r="1.5" />
          <path d="m21 15-5-5L5 21" />
        </svg>
      )
    case "sparkles":
      return (
        <svg {...props}>
          <path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z" />
        </svg>
      )
    case "grid":
      return (
        <svg {...props}>
          <rect x="3" y="3" width="7" height="7" rx="1" />
          <rect x="14" y="3" width="7" height="7" rx="1" />
          <rect x="14" y="14" width="7" height="7" rx="1" />
          <rect x="3" y="14" width="7" height="7" rx="1" />
        </svg>
      )
    case "star":
      return (
        <svg {...props}>
          <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
        </svg>
      )
    default:
      return (
        <svg {...props}>
          <polyline points="20 6 9 17 4 12" />
        </svg>
      )
  }
}

function getVerdictPresentation(kw: MarketKeywordItem): {
  className: string
  icon: React.ReactNode
  text: string
} {
  if (kw.trademark_risk || kw.action_verdict === "skip_ip_risk") {
    return {
      className: "mi-verdict-badge is-skip",
      icon: <MiIcon name="warn" size={12} />,
      text: "Skip — IP Risk",
    }
  }
  switch (kw.action_verdict) {
    case "upcoming_peak":
      return {
        className: "mi-verdict-badge is-peak",
        icon: <MiIcon name="calendar" size={12} />,
        text: "Upcoming Peak",
      }
    case "build_now":
      return {
        className: "mi-verdict-badge is-build",
        icon: <MiIcon name="flame" size={12} />,
        text: "Build Now",
      }
    case "off_season_hold":
      return {
        className: "mi-verdict-badge is-hold",
        icon: <MiIcon name="clock" size={12} />,
        text: kw.action_label || "Hold (Off-Season)",
      }
    default:
      return {
        className: "mi-verdict-badge is-safe",
        icon: <MiIcon name="check" size={12} />,
        text: "Evergreen Safe",
      }
  }
}

export default function MarketInsightPanel({
  selectedAgencyId,
  onSelectAgency,
  onCatalogLoaded,
  studioTools,
  onLaunchAssetCreatorTool,
  onOpenMasteringTool,
  refreshSignal = 0,
  onBrowserOpenChange,
  closeBrowserSignal = 0,
}: MarketInsightPanelProps) {
  const [catalog, setCatalog] = useState<MarketCatalogCache | null>(null)
  const [catalogLoading, setCatalogLoading] = useState(true)
  const [catalogError, setCatalogError] = useState<string | null>(null)

  const [selectedCategoryId, setSelectedCategoryId] = useState<string>("")
  const [subTab, setSubTab] = useState<SubTabId>("overview")

  const [dashboard, setDashboard] = useState<MarketCategoryDashboard | null>(null)
  const [dashboardLoading, setDashboardLoading] = useState(false)
  const [dashboardError, setDashboardError] = useState<string | null>(null)

  // Effortless Quick Preset + Search Filters
  const [quickPreset, setQuickPreset] = useState<QuickPresetId>("all")
  const [peakMonthFilter, setPeakMonthFilter] = useState<{
    month: number
    label: string
  } | null>(null)
  const [search, setSearch] = useState("")
  const [topicFilter, setTopicFilter] = useState("all")
  const [sortBy, setSortBy] = useState("opportunity_desc")
  const [hideTrademarkRisk, setHideTrademarkRisk] = useState(true)
  const [page, setPage] = useState(1)
  const [kwResponse, setKwResponse] = useState<MarketKeywordQueryResponse | null>(null)
  const [kwLoading, setKwLoading] = useState(false)

  const [selectedKeyword, setSelectedKeyword] = useState<MarketKeywordItem | null>(null)
  const [bookmarks, setBookmarks] = useState<MarketBookmarkItem[]>([])
  const [copyToast, setCopyToast] = useState<string | null>(null)
  const [browserSession, setBrowserSession] =
    useState<ActiveMarketBrowserSession | null>(null)

  const closeInAppBrowser = useCallback(() => {
    void invoke("close_market_browser").catch(() => undefined)
    setBrowserSession(null)
    onBrowserOpenChange?.(false)
  }, [onBrowserOpenChange])

  useEffect(() => {
    if (closeBrowserSignal > 0 && browserSession) {
      setBrowserSession(null)
      onBrowserOpenChange?.(false)
    }
  }, [closeBrowserSignal])

  useEffect(() => {
    return () => {
      void invoke("close_market_browser").catch(() => undefined)
    }
  }, [])

  const triggerToast = useCallback((msg: string) => {
    setCopyToast(msg)
  }, [])

  useEffect(() => {
    if (!copyToast) return
    const timer = window.setTimeout(() => setCopyToast(null), 1900)
    return () => window.clearTimeout(timer)
  }, [copyToast])

  const copyText = useCallback(
    async (text: string, label: string) => {
      try {
        await navigator.clipboard.writeText(text)
        triggerToast(label)
      } catch {
        triggerToast("Unable to access clipboard")
      }
    },
    [triggerToast]
  )

  const resolveStudioTool = useCallback(
    (toolId?: string | null): StudioToolDefinition | null => {
      if (!toolId) return null
      const norm = toolId.trim().toLowerCase()
      return (
        studioTools.find((t) => t.id.toLowerCase() === norm) ??
        studioTools.find((t) => t.name.toLowerCase().includes(norm)) ??
        null
      )
    },
    [studioTools]
  )

  const handleOneClickBuildInTool = useCallback(
    async (toolId: string | null | undefined, keyword: string, e?: React.MouseEvent) => {
      if (e) e.stopPropagation()
      const matched = resolveStudioTool(toolId)
      try {
        await navigator.clipboard.writeText(keyword)
      } catch {}
      if (matched) {
        onLaunchAssetCreatorTool(matched, keyword)
      } else {
        onOpenMasteringTool("converter")
      }
    },
    [resolveStudioTool, onLaunchAssetCreatorTool, onOpenMasteringTool]
  )

  const loadBookmarks = useCallback(async () => {
    try {
      const items = await invoke<MarketBookmarkItem[]>("list_market_bookmarks")
      setBookmarks(Array.isArray(items) ? items : [])
    } catch {}
  }, [])

  const syncCatalog = useCallback(async () => {
    setCatalogLoading(true)
    setCatalogError(null)
    onCatalogLoaded?.(catalog, true)
    try {
      const res = await invoke<MarketCatalogCache>("fetch_market_insight_catalog")
      setCatalog(res)
      onCatalogLoaded?.(res, false)
      // If selectedAgencyId no longer exists in catalog, fall back to Agency Grid
      if (selectedAgencyId && !res.agencies.some((a) => a.id === selectedAgencyId)) {
        onSelectAgency(null)
      }
    } catch (err) {
      setCatalogError(
        typeof err === "string" ? err : "Unable to load Market Insight catalog."
      )
      onCatalogLoaded?.(null, false)
    } finally {
      setCatalogLoading(false)
    }
  }, [selectedAgencyId, onSelectAgency, onCatalogLoaded])

  useEffect(() => {
    void syncCatalog()
    void loadBookmarks()
  }, [refreshSignal])

  const agencyCategories = useMemo(
    () =>
      selectedAgencyId
        ? (catalog?.categories ?? []).filter((c) => c.agency_id === selectedAgencyId)
        : [],
    [catalog, selectedAgencyId]
  )

  useEffect(() => {
    if (!selectedAgencyId) {
      setSelectedCategoryId("")
      setDashboard(null)
      setSelectedKeyword(null)
      if (browserSession) {
        closeInAppBrowser()
      }
      return
    }
    setSelectedCategoryId((prev) => {
      if (prev && agencyCategories.some((c) => c.id === prev)) return prev
      return agencyCategories[0]?.id ?? ""
    })
  }, [selectedAgencyId, agencyCategories])

  const loadCategoryDashboard = useCallback(
    async (catId: string, forceRefresh = false) => {
      if (!catId) {
        setDashboard(null)
        return
      }
      setDashboardLoading(true)
      setDashboardError(null)
      try {
        const res = await invoke<MarketCategoryDashboard>(
          "load_market_category_dashboard",
          { categoryId: catId, forceRefresh }
        )
        setDashboard(res)
        setSelectedKeyword(null)
        setQuickPreset("all")
        setPeakMonthFilter(null)
        setTopicFilter("all")
        setPage(1)
      } catch (err) {
        setDashboardError(
          typeof err === "string" ? err : "Unable to load category dataset."
        )
      } finally {
        setDashboardLoading(false)
      }
    },
    []
  )

  useEffect(() => {
    if (selectedCategoryId) {
      void loadCategoryDashboard(selectedCategoryId, false)
    }
  }, [selectedCategoryId, loadCategoryDashboard])

  const runKeywordQuery = useCallback(async () => {
    if (!selectedCategoryId) return
    setKwLoading(true)
    try {
      const actionFilter =
        quickPreset === "build_now"
          ? "build_now"
          : quickPreset === "forecast_3m" && !peakMonthFilter
          ? "upcoming_peak"
          : "all"
      const classFilter = quickPreset === "hidden_gem" ? "Hidden Gem" : "all"
      const multiBatchOnly = quickPreset === "multi_wave"
      const bookmarkedOnly = quickPreset === "saved"
      const recommendedToolId =
        quickPreset === "tool_background"
          ? "background"
          : quickPreset === "tool_mascot"
          ? "mascot"
          : quickPreset === "tool_pattern"
          ? "pattern"
          : "all"

      const res = await invoke<MarketKeywordQueryResponse>("query_market_keywords", {
        query: {
          category_id: selectedCategoryId,
          search,
          topic_id: topicFilter,
          classification: classFilter,
          action_filter: actionFilter,
          peak_month: peakMonthFilter?.month ?? null,
          recommended_tool_id: recommendedToolId,
          multi_batch_only: multiBatchOnly,
          bookmarked_only: bookmarkedOnly,
          hide_trademark_risk: hideTrademarkRisk,
          sort_by: sortBy,
          page,
          page_size: 50,
        },
      })
      setKwResponse(res)
    } catch {
      setKwResponse(null)
    } finally {
      setKwLoading(false)
    }
  }, [
    selectedCategoryId,
    quickPreset,
    peakMonthFilter,
    search,
    topicFilter,
    hideTrademarkRisk,
    sortBy,
    page,
  ])

  useEffect(() => {
    if (selectedCategoryId && (subTab === "keywords" || selectedKeyword)) {
      void runKeywordQuery()
    }
  }, [selectedCategoryId, subTab, runKeywordQuery, selectedKeyword])

  const bookmarkKeySet = useMemo(
    () => new Set(bookmarks.map((b) => b.key)),
    [bookmarks]
  )

  const categoryBookmarksCount = useMemo(
    () => bookmarks.filter((b) => b.category_id === selectedCategoryId).length,
    [bookmarks, selectedCategoryId]
  )

  const openKeywordWebsite = useCallback(
    (
      kw: Pick<
        MarketKeywordItem,
        "keyword" | "source_url" | "recommended_tool_id"
      >,
      overrideMode?: "csv" | "search",
      e?: React.MouseEvent
    ) => {
      e?.stopPropagation()
      const agName =
        dashboard?.agency_name ||
        catalog?.agencies.find((a) => a.id === selectedAgencyId)?.name ||
        "Agency"
      const catName = dashboard?.category_name || ""
      const resolved = resolveKeywordUrls(kw, agName, catName)
      const initialUrl =
        overrideMode === "search"
          ? resolved.searchUrl
          : overrideMode === "csv" && resolved.csvUrl
            ? resolved.csvUrl
            : resolved.primaryUrl

      setBrowserSession({
        keyword: kw.keyword,
        agencyName: agName,
        categoryName: catName,
        initialUrl,
        csvUrl: resolved.csvUrl,
        searchUrl: resolved.searchUrl,
        hasDistinctCsvUrl: resolved.hasDistinctCsvUrl,
        recommendedToolId: kw.recommended_tool_id ?? null,
      })
      onBrowserOpenChange?.(true)
    },
    [
      catalog?.agencies,
      dashboard?.agency_name,
      dashboard?.category_name,
      onBrowserOpenChange,
      selectedAgencyId,
    ]
  )

  const handleToggleBookmark = async (
    kw: MarketKeywordItem,
    e?: React.MouseEvent
  ) => {
    if (e) e.stopPropagation()
    if (!selectedCategoryId) return
    try {
      const updated = await invoke<MarketBookmarkItem[]>("toggle_market_bookmark", {
        input: {
          category_id: selectedCategoryId,
          keyword_id: kw.id,
        },
      })
      setBookmarks(updated)
      const nowSaved = updated.some(
        (b) => b.key === `${selectedCategoryId}::${kw.id}`
      )
      triggerToast(nowSaved ? `Saved "${kw.keyword}"` : `Removed "${kw.keyword}"`)
    } catch {}
  }

  const jumpToPreset = (
    preset: QuickPresetId,
    topicId = "all",
    monthTarget: { month: number; label: string } | null = null
  ) => {
    setQuickPreset(preset)
    setPeakMonthFilter(monthTarget)
    setTopicFilter(topicId)
    setPage(1)
    setSubTab("keywords")
  }

  if (catalogLoading && !catalog) {
    return (
      <div className="mi-empty-state">
        <h3>Syncing Market Insight...</h3>
        <p>Loading microstock agencies and validated keyword libraries.</p>
      </div>
    )
  }

  if (catalogError && (!catalog || catalog.agencies.length === 0)) {
    return (
      <div className="mi-empty-state">
        <h3>Market Insight Unavailable</h3>
        <p>{catalogError}</p>
        <button
          type="button"
          className="primary"
          onClick={() => void syncCatalog()}
        >
          Retry Sync
        </button>
      </div>
    )
  }

  if (!catalog || catalog.agencies.length === 0) {
    return (
      <div className="mi-empty-state">
        <h3>No Published Agencies Yet</h3>
        <p>
          Once microstock agency datasets are published from License Manager, their
          container cards will appear right here.
        </p>
        <button
          type="button"
          className="secondary"
          onClick={() => void syncCatalog()}
        >
          Check for Updates
        </button>
      </div>
    )
  }

  // ===========================================================================
  // STAGE 1: INITIAL AGENCY CONTAINER BOX GRID (Flat-Matte Editorial Card)
  // ===========================================================================
  if (!selectedAgencyId) {
    const renderCategoryIcon = (catName: string, catSlug: string) => {
      const key = `${catName} ${catSlug}`.toLowerCase()
      const svgCommon = {
        width: 15,
        height: 15,
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.85,
        strokeLinecap: "round" as const,
        strokeLinejoin: "round" as const,
        "aria-hidden": true,
      }
      if (key.includes("vector") || key.includes("illustr") || key.includes("eps") || key.includes("svg")) {
        // Bezier curve with nodes & tangent handles (matches reference mockup)
        return (
          <svg {...svgCommon}>
            <path d="M5 17 C5 10 19 10 19 17" />
            <line x1="4" y1="9" x2="20" y2="9" strokeOpacity="0.65" />
            <circle cx="4" cy="9" r="1.8" fill="#1A1C21" />
            <circle cx="20" cy="9" r="1.8" fill="#1A1C21" />
            <rect x="10.2" y="7.2" width="3.6" height="3.6" rx="0.8" fill="#1A1C21" />
            <circle cx="5" cy="17" r="2" fill="#1A1C21" />
            <circle cx="19" cy="17" r="2" fill="#1A1C21" />
          </svg>
        )
      }
      if (key.includes("video") || key.includes("motion") || key.includes("footage") || key.includes("anim")) {
        return (
          <svg {...svgCommon}>
            <polygon points="7 5 19 12 7 19 7 5" />
          </svg>
        )
      }
      if (key.includes("photo") || key.includes("image") || key.includes("picture")) {
        return (
          <svg {...svgCommon}>
            <rect x="3" y="4" width="18" height="16" rx="2.5" />
            <circle cx="8.5" cy="9.5" r="1.5" />
            <path d="m21 16-5.2-5.2L6 20" />
          </svg>
        )
      }
      if (key.includes("3d")) {
        return (
          <svg {...svgCommon}>
            <path d="M12 3 20 7.5v9L12 21l-8-4.5v-9L12 3Z" />
            <path d="M12 12 20 7.5M12 12v9M12 12 4 7.5" />
          </svg>
        )
      }
      return (
        <svg {...svgCommon}>
          <rect x="3" y="3" width="7" height="7" rx="1.5" />
          <rect x="14" y="3" width="7" height="7" rx="1.5" />
          <rect x="14" y="14" width="7" height="7" rx="1.5" />
          <rect x="3" y="14" width="7" height="7" rx="1.5" />
        </svg>
      )
    }

    return (
      <div className="mi-agency-grid">
        {catalog.agencies.map((ag, idx) => {
          const cats = catalog.categories.filter((c) => c.agency_id === ag.id)
          const totalKw = cats.reduce((acc, c) => acc + c.keyword_count, 0)
          const totalGems = cats.reduce((acc, c) => acc + c.hidden_gem_count, 0)
          const totalTopics = cats.reduce((acc, c) => acc + c.topic_count, 0)
          const latestPublished = cats
            .map((c) => c.published_at)
            .filter((d): d is string => Boolean(d))
            .sort()
            .pop()

          return (
            <button
              type="button"
              className="mi-agency-card"
              key={ag.id}
              style={{ ["--bento-delay" as string]: `${idx * 45}ms` }}
              onClick={() => {
                setSubTab("overview")
                onSelectAgency(ag.id)
              }}
            >
              {/* Row 1: Header — Left Agency Title/Subtitle + Right Outlined Keywords Pill */}
              <div className="mi-agency-card-head">
                <div className="mi-agency-card-titles">
                  <h2>{ag.name}</h2>
                  <p>Microstock Agency</p>
                </div>
                <span className="mi-agency-kw-pill">
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82Z" />
                    <circle cx="7" cy="7" r="1.5" fill="currentColor" stroke="none" />
                  </svg>
                  <span>{totalKw.toLocaleString()} KEYWORDS</span>
                </span>
              </div>

              <div className="mi-agency-card-divider" aria-hidden="true" />

              {/* Row 2: Concentric Agency Emblem | Vertical Rule | Categories + Hidden Gems Capsule */}
              <div className="mi-agency-card-body">
                <div className="mi-agency-logo-ring">
                  <div className="mi-agency-logo-core">
                    {ag.logo_data_url ? (
                      <img src={ag.logo_data_url} alt={ag.name} />
                    ) : (
                      <span className="mi-agency-monogram">
                        {ag.name.slice(0, 2)}
                      </span>
                    )}
                  </div>
                </div>

                <div className="mi-agency-vsep" aria-hidden="true" />

                <div className="mi-agency-info-col">
                  <div className="mi-agency-cats-row">
                    {cats.length > 0 ? (
                      cats.map((cat, cIdx) => (
                        <span className="mi-agency-cat-item" key={cat.id}>
                          {cIdx > 0 && (
                            <span className="mi-agency-cat-sep" aria-hidden="true" />
                          )}
                          <span className="mi-agency-cat-icon">
                            {renderCategoryIcon(cat.name, cat.slug)}
                          </span>
                          <span>{cat.name}</span>
                        </span>
                      ))
                    ) : (
                      <span className="mi-agency-cat-item">
                        <span>Validated Dataset</span>
                      </span>
                    )}
                  </div>

                  <div className="mi-agency-gems-pill">
                    <span className="mi-agency-gems-icon" aria-hidden="true">
                      <MiIcon name="gem" size={14} />
                    </span>
                    <span>
                      {totalGems > 0 ? (
                        <>
                          <strong>{totalGems.toLocaleString()}</strong> Hidden Gems ready
                        </>
                      ) : totalTopics > 0 ? (
                        <>
                          <strong>{totalTopics.toLocaleString()}</strong> Topic clusters ready
                        </>
                      ) : (
                        "Validated search signals ready"
                      )}
                    </span>
                  </div>
                </div>
              </div>

              {/* Row 3: Subtle Updated Timestamp + Right-Aligned Compact Brand Orange Capsule CTA */}
              <div className="mi-agency-card-foot">
                <span className="mi-agency-updated">
                  {latestPublished
                    ? `Updated ${latestPublished.slice(0, 10)}`
                    : `${cats.length} ${cats.length === 1 ? "category" : "categories"} synced`}
                </span>

                <span className="mi-agency-open-pill">Open</span>
              </div>
            </button>
          )
        })}
      </div>
    )
  }

  // ===========================================================================
  // STAGE 2: INSIDE SELECTED AGENCY WORKSPACE
  // ===========================================================================
  const buildNowCount =
    dashboard?.overview.build_now_count ??
    dashboard?.overview.hidden_gem_count ??
    0
  const cumulativeWaves = dashboard?.overview.cumulative_batches ?? 1
  const multiWaveCount = dashboard?.overview.multi_batch_verified_count ?? 0

  return (
    <>
      {browserSession && (
        <MarketBrowserWorkspace
          session={browserSession}
          recommendedTool={resolveStudioTool(browserSession.recommendedToolId)}
          onLaunchTool={() => {
            const tool = resolveStudioTool(browserSession.recommendedToolId)
            if (tool) {
              closeInAppBrowser()
              void handleOneClickBuildInTool(tool.id, browserSession.keyword)
            }
          }}
          onCopyText={(text, label) => void copyText(text, label)}
          onBack={closeInAppBrowser}
        />
      )}
    <div
      className="mi-wrap"
      style={browserSession ? { display: "none" } : undefined}
    >
      {copyToast && (
        <div className="mi-copy-toast" role="status">
          ✓ {copyToast}
        </div>
      )}

      {/* Category Pills + Saved & Sync Controls */}
      <section className="mi-agency-toolbar" aria-label="Category selector">
        <div className="mi-pill-group" role="tablist" aria-label="Categories">
          <span className="mi-group-label">Category</span>
          {agencyCategories.map((cat) => {
            const active = cat.id === selectedCategoryId
            return (
              <button
                key={cat.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`mi-cat-pill ${active ? "is-active" : ""}`}
                onClick={() => setSelectedCategoryId(cat.id)}
              >
                <span>{cat.name}</span>
                <span className="mi-cat-count">
                  ({cat.keyword_count.toLocaleString()})
                </span>
              </button>
            )
          })}
        </div>

        <div className="mi-meta-right">
          <button
            type="button"
            className={`mi-mini-btn ${
              quickPreset === "saved" && subTab === "keywords" ? "is-starred" : ""
            }`}
            onClick={() =>
              jumpToPreset(
                quickPreset === "saved" && subTab === "keywords" ? "all" : "saved"
              )
            }
          >
            <span>★ Saved ({categoryBookmarksCount})</span>
          </button>

          <button
            type="button"
            className="mi-mini-btn"
            disabled={catalogLoading || dashboardLoading}
            onClick={async () => {
              await syncCatalog()
              if (selectedCategoryId) {
                await loadCategoryDashboard(selectedCategoryId, true)
              }
              triggerToast("Synced latest Market Insight data")
            }}
          >
            <span>{dashboardLoading ? "Syncing…" : "↻ Sync"}</span>
          </button>
        </div>
      </section>

      {/* Sub-Tabs Navigation */}
      <div className="mi-subtabs-bar">
        <div className="mi-subtabs" role="tablist" aria-label="Market Insight views">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "overview"}
            className={`mi-subtab ${subTab === "overview" ? "is-active" : ""}`}
            onClick={() => setSubTab("overview")}
          >
            Overview
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "keywords"}
            className={`mi-subtab ${subTab === "keywords" ? "is-active" : ""}`}
            onClick={() => setSubTab("keywords")}
          >
            Action Keywords
            {dashboard ? ` (${dashboard.overview.total_keywords.toLocaleString()})` : ""}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "analysis"}
            className={`mi-subtab ${subTab === "analysis" ? "is-active" : ""}`}
            onClick={() => setSubTab("analysis")}
          >
            Topic Playbook
            {dashboard ? ` (${dashboard.overview.topic_count})` : ""}
          </button>
        </div>

        {dashboard && (
          <div className="mi-updated-note">
            {(catalog.is_offline_cache || dashboard.is_offline_cached) && (
              <span className="mi-offline-pill">OFFLINE CACHE</span>
            )}
            <span>
              Accumulated Wave #{cumulativeWaves} · Updated{" "}
              {dashboard.published_at.slice(0, 10)}
            </span>
          </div>
        )}
      </div>

      {dashboardError && (
        <div className="mi-empty-state">
          <h3>Unable to Open Dataset</h3>
          <p>{dashboardError}</p>
          <button
            type="button"
            className="primary"
            onClick={() => void loadCategoryDashboard(selectedCategoryId, true)}
          >
            Retry
          </button>
        </div>
      )}

      {dashboardLoading && !dashboard && (
        <div className="mi-empty-state">
          <h3>Loading {selectedCategoryId}...</h3>
          <p>Preparing ready-to-create ideas and Asset Creator recommendations.</p>
        </div>
      )}

      {/* ===================================================================
          SUB-TAB 1: EFFORTLESS ACTION OVERVIEW
          =================================================================== */}
      {dashboard && subTab === "overview" && (
        <>
          <div className="mi-kpi-grid">
            <button
              type="button"
              className="mi-kpi-card"
              onClick={() => jumpToPreset("build_now")}
              title="Click to view all Build Now ideas"
            >
              <div className="mi-kpi-label" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                <MiIcon name="flame" size={13} /> Ready to Build Now
              </div>
              <div className="mi-kpi-value is-green">
                {buildNowCount.toLocaleString()}
              </div>
              <div className="mi-kpi-sub">
                Safe right now · Click to start creating →
              </div>
            </button>

            <button
              type="button"
              className="mi-kpi-card"
              onClick={() => jumpToPreset("hidden_gem")}
              title="Click to filter low-competition Hidden Gems"
            >
              <div className="mi-kpi-label" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                <MiIcon name="gem" size={13} /> Hidden Gems
              </div>
              <div className="mi-kpi-value is-accent">
                {dashboard.overview.hidden_gem_count.toLocaleString()}
              </div>
              <div className="mi-kpi-sub">
                Low competition niches · Fast to rank →
              </div>
            </button>

            <button
              type="button"
              className="mi-kpi-card"
              onClick={() =>
                jumpToPreset(multiWaveCount > 0 ? "multi_wave" : "all")
              }
              title="Validated across accumulated dataset uploads"
            >
              <div className="mi-kpi-label" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                <MiIcon name="check" size={13} /> Sample Pool
              </div>
              <div className="mi-kpi-value">
                {dashboard.overview.total_keywords.toLocaleString()}
              </div>
              <div className="mi-kpi-sub">
                {multiWaveCount > 0
                  ? `${multiWaveCount.toLocaleString()} proven across ${cumulativeWaves} waves`
                  : `Wave #${cumulativeWaves} baseline · Grows every upload`}
              </div>
            </button>

            <div className="mi-kpi-card">
              <div className="mi-kpi-label" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                <MiIcon name="shield" size={13} /> Smart Guardrails
              </div>
              <div className="mi-kpi-value">
                {dashboard.overview.evergreen_count.toLocaleString()}
              </div>
              <div className="mi-kpi-sub">
                Evergreen · {dashboard.overview.data_lag_months ?? 3}-mo lag &amp; IP
                auto-checked
              </div>
            </div>
          </div>

          {/* Plain-Language Creator Strategy */}
          <section className="mi-summary-card">
            <div className="mi-summary-head">
              <h3>
                What to Create on {dashboard.agency_name} ({dashboard.category_name})
              </h3>
              <span className="mi-signal-badge is-neutral">
                {dashboard.ai_model_used
                  ? `AI Strategist (${dashboard.ai_model_used})`
                  : "Smart Timing & Tool Engine"}
              </span>
            </div>

            <p className="mi-summary-text">{dashboard.overview.market_summary}</p>

            <div className="mi-summary-callouts">
              <div className="mi-callout is-focus">
                <div className="mi-callout-title">
                  ✓ Best Execution Strategy Right Now
                </div>
                <p>{dashboard.overview.recommended_focus}</p>
              </div>
              <div className="mi-callout is-caution">
                <div className="mi-callout-title" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                  <MiIcon name="clock" size={13} /> {dashboard.overview.data_lag_months ?? 3}-Month Lag &amp; IP
                  Protection
                </div>
                <p>{dashboard.overview.caution_area}</p>
              </div>
            </div>
          </section>

          {/* 3-Month Forward Demand Forecast (CSV Signals + 12-Month Commercial Event Calendar) */}
          {dashboard.forecast_3m && dashboard.forecast_3m.length > 0 && (
            <section className="mi-forecast-section" aria-label="3-Month Demand Forecast">
              <div className="mi-forecast-head">
                <div>
                  <h3 style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                    <MiIcon name="calendar" size={15} />
                    <span>3-Month Forward Demand Forecast</span>
                    <span className="mi-forecast-pill-tag">CSV + Event Calendar</span>
                  </h3>
                  <p className="mi-forecast-sub">
                    Projects buyer demand 1–3 months ahead so you upload before agency indexing peaks, compensating for the {dashboard.overview.data_lag_months ?? 3}-month historical CSV lag.
                  </p>
                </div>
                {(dashboard.overview.upcoming_peak_count ?? 0) > 0 && (
                  <button
                    type="button"
                    className="mi-text-link"
                    onClick={() => jumpToPreset("forecast_3m")}
                  >
                    All {(dashboard.overview.upcoming_peak_count ?? 0).toLocaleString()} Forecast Ideas →
                  </button>
                )}
              </div>

              <div className="mi-forecast-grid">
                {dashboard.forecast_3m.map((fm) => {
                  const isPrimeWindow = fm.month_offset === 2
                  return (
                    <article
                      key={fm.month_offset}
                      className={`mi-forecast-card ${isPrimeWindow ? "is-prime" : ""}`}
                    >
                      <div className="mi-forecast-card-top">
                        <div>
                          <div className="mi-forecast-window-badge">
                            {fm.upload_window_badge}
                          </div>
                          <h4 className="mi-forecast-month-title">{fm.month_label}</h4>
                        </div>
                        <div
                          className="mi-forecast-score-pill"
                          title="Combined CSV signal & seasonal lead-time demand score"
                        >
                          <span>Index</span>
                          <strong>{fm.demand_score}</strong>
                        </div>
                      </div>

                      <p className="mi-forecast-advice">{fm.lead_time_advice}</p>

                      <div className="mi-forecast-events" aria-label={`Calendar events in ${fm.month_label}`}>
                        {fm.calendar_events.map((ev) => (
                          <button
                            key={ev}
                            type="button"
                            className="mi-forecast-event-chip"
                            title={`Click to copy "${ev}" theme`}
                            onClick={() => void copyText(ev, `Copied theme "${ev}"`)}
                          >
                            {ev}
                          </button>
                        ))}
                      </div>

                      <div className="mi-forecast-picks-head">
                        <span>
                          {fm.matched_csv_count > 0
                            ? `Top CSV Matches (${fm.matched_csv_count.toLocaleString()} total${
                                fm.hidden_gem_count > 0
                                  ? ` · ${fm.hidden_gem_count} Gems`
                                  : ""
                              })`
                            : "Top Evergreen CSV Momentum"}
                        </span>
                      </div>

                      {fm.top_csv_picks.length > 0 ? (
                        <div className="mi-forecast-picks-list">
                          {fm.top_csv_picks.slice(0, 4).map((pk) => {
                            const tool = resolveStudioTool(pk.recommended_tool_id)
                            return (
                              <div
                                key={pk.keyword_id}
                                className="mi-forecast-pick-row"
                                onClick={() => {
                                  setSearch(pk.keyword)
                                  setQuickPreset("all")
                                  setPeakMonthFilter(null)
                                  setPage(1)
                                  setSubTab("keywords")
                                }}
                                title={`Inspect "${pk.keyword}" in Action Keywords`}
                              >
                                <div className="mi-forecast-pick-main">
                                  <span className="mi-forecast-pick-kw">{pk.keyword}</span>
                                  <span
                                    className={`mi-forecast-pick-sig ${
                                      pk.signal_label.includes("Gem") ? "is-gem" : ""
                                    }`}
                                  >
                                    {pk.signal_label}
                                  </span>
                                </div>
                                <div className="mi-forecast-pick-actions">
                                  <button
                                    type="button"
                                    className="mi-web-link-btn"
                                    title={`Open "${pk.keyword}" website inside StockStudio Pro`}
                                    onClick={(e) =>
                                      openKeywordWebsite(
                                        {
                                          keyword: pk.keyword,
                                          source_url: pk.source_url,
                                          recommended_tool_id: pk.recommended_tool_id,
                                        },
                                        undefined,
                                        e
                                      )
                                    }
                                  >
                                    Web
                                  </button>
                                  {tool ? (
                                    <button
                                      type="button"
                                      className="mi-tool-launch-pill"
                                      title={`Copy "${pk.keyword}" & open ${tool.name}`}
                                      onClick={(e) =>
                                        void handleOneClickBuildInTool(
                                          tool.id,
                                          pk.keyword,
                                          e
                                        )
                                      }
                                    >
                                      {tool.name} ↗
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      className="mi-icon-action"
                                      title="Copy keyword"
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        void copyText(pk.keyword, `Copied "${pk.keyword}"`)
                                      }}
                                    >
                                      ⧉
                                    </button>
                                  )}
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      ) : (
                        <p className="mi-forecast-empty">
                          Use calendar themes above to build fresh seasonal assets early.
                        </p>
                      )}

                      <div className="mi-forecast-card-foot">
                        {fm.matched_csv_count > 0 ? (
                          <button
                            type="button"
                            className="mi-text-link"
                            onClick={() =>
                              jumpToPreset("forecast_3m", "all", {
                                month: fm.target_month,
                                label: fm.month_label,
                              })
                            }
                          >
                            Browse {fm.matched_csv_count.toLocaleString()} {fm.month_label.split(" ")[0]} CSV Ideas →
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="mi-text-link"
                            onClick={() => jumpToPreset("build_now")}
                          >
                            Explore Ready-to-Build Evergreen →
                          </button>
                        )}
                      </div>
                    </article>
                  )
                })}
              </div>
            </section>
          )}

          {/* Ready-to-Execute Picks with 1-Click Tool Launch */}
          <div className="mi-dual-grid">
            <section className="mi-panel-card">
              <div className="mi-panel-header">
                <h3 style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <MiIcon name="flame" size={14} /> Top Ready-to-Build Ideas
                </h3>
                <button
                  type="button"
                  className="mi-text-link"
                  onClick={() => jumpToPreset("build_now")}
                >
                  See All Build Now →
                </button>
              </div>

              <div className="mi-compact-list">
                {dashboard.top_opportunities.map((kw) => {
                  const isStarred = bookmarkKeySet.has(
                    `${dashboard.category_id}::${kw.id}`
                  )
                  const verdict = getVerdictPresentation(kw)
                  const tool = resolveStudioTool(kw.recommended_tool_id)
                  return (
                    <div
                      key={kw.id}
                      className="mi-compact-row"
                      onClick={() => {
                        setSelectedKeyword(kw)
                        setSubTab("keywords")
                      }}
                    >
                      <div className="mi-compact-left">
                        <button
                          type="button"
                          className={`mi-icon-action ${isStarred ? "is-starred" : ""}`}
                          onClick={(e) => void handleToggleBookmark(kw, e)}
                          title={isStarred ? "Saved" : "Save idea"}
                        >
                          {isStarred ? "★" : "☆"}
                        </button>
                        <span className="mi-kw-text">{kw.keyword}</span>
                        {(kw.batch_appearances ?? 1) >= 2 && (
                          <span className="mi-wave-pill">
                            {kw.batch_appearances}x
                          </span>
                        )}
                      </div>

                      <div className="mi-compact-right">
                        <span className={verdict.className}>
                          {verdict.icon} {verdict.text}
                        </span>
                        <button
                          type="button"
                          className="mi-web-link-btn"
                          title={`Open "${kw.keyword}" website inside StockStudio Pro`}
                          onClick={(e) => openKeywordWebsite(kw, undefined, e)}
                        >
                          <svg width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <circle cx="12" cy="12" r="9" />
                            <path d="M3.6 9h16.8M3.6 15h16.8M12 3a15 15 0 0 0 0 18M12 3a15 15 0 0 1 0 18" />
                          </svg>
                          <span>Web</span>
                        </button>
                        {tool ? (
                          <button
                            type="button"
                            className="mi-tool-launch-pill"
                            title={`Copy "${kw.keyword}" and open ${tool.name}`}
                            onClick={(e) =>
                              void handleOneClickBuildInTool(
                                tool.id,
                                kw.keyword,
                                e
                              )
                            }
                          >
                            {tool.name} ↗
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="mi-icon-action"
                            title="Copy keyword"
                            onClick={(e) => {
                              e.stopPropagation()
                              void copyText(kw.keyword, `Copied "${kw.keyword}"`)
                            }}
                          >
                            ⧉
                          </button>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>

            <section className="mi-panel-card">
              <div className="mi-panel-header">
                <h3 style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <MiIcon name="gem" size={14} /> Low-Competition Hidden Gems
                </h3>
                {dashboard.overview.hidden_gem_count > 0 && (
                  <button
                    type="button"
                    className="mi-text-link"
                    onClick={() => jumpToPreset("hidden_gem")}
                  >
                    Filter Hidden Gems →
                  </button>
                )}
              </div>

              {dashboard.top_hidden_gems.length === 0 ? (
                <p style={{ fontSize: 12.5, margin: "8px 0" }}>
                  No explicit Hidden Gem tags in this batch—use the &ldquo;Top
                  Ready-to-Build Ideas&rdquo; list on the left to pick high-upside
                  niches!
                </p>
              ) : (
                <div className="mi-compact-list">
                  {dashboard.top_hidden_gems.map((kw) => {
                    const isStarred = bookmarkKeySet.has(
                      `${dashboard.category_id}::${kw.id}`
                    )
                    const tool = resolveStudioTool(kw.recommended_tool_id)
                    return (
                      <div
                        key={kw.id}
                        className="mi-compact-row"
                        onClick={() => {
                          setSelectedKeyword(kw)
                          setSubTab("keywords")
                        }}
                      >
                        <div className="mi-compact-left">
                          <button
                            type="button"
                            className={`mi-icon-action ${isStarred ? "is-starred" : ""}`}
                            onClick={(e) => void handleToggleBookmark(kw, e)}
                          >
                            {isStarred ? "★" : "☆"}
                          </button>
                          <span className="mi-kw-text">{kw.keyword}</span>
                        </div>

                        <div className="mi-compact-right">
                          <button
                            type="button"
                            className="mi-web-link-btn"
                            title={`Open "${kw.keyword}" website inside StockStudio Pro`}
                            onClick={(e) => openKeywordWebsite(kw, undefined, e)}
                          >
                            <svg width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <circle cx="12" cy="12" r="9" />
                              <path d="M3.6 9h16.8M3.6 15h16.8M12 3a15 15 0 0 0 0 18M12 3a15 15 0 0 1 0 18" />
                            </svg>
                            <span>Web</span>
                          </button>
                          {tool ? (
                            <button
                              type="button"
                              className="mi-tool-launch-pill"
                              title={`Copy "${kw.keyword}" and open ${tool.name}`}
                              onClick={(e) =>
                                void handleOneClickBuildInTool(
                                  tool.id,
                                  kw.keyword,
                                  e
                                )
                              }
                            >
                              Open in {tool.name} ↗
                            </button>
                          ) : (
                            <span className="mi-signal-badge is-gem">
                              Hidden Gem
                            </span>
                          )}
                          <button
                            type="button"
                            className="mi-icon-action"
                            title="Copy keyword"
                            onClick={(e) => {
                              e.stopPropagation()
                              void copyText(kw.keyword, `Copied "${kw.keyword}"`)
                            }}
                          >
                            ⧉
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </section>
          </div>
        </>
      )}

      {/* ===================================================================
          SUB-TAB 2: ACTION KEYWORDS (ZERO-INTERPRETATION TABLE + DRAWER)
          =================================================================== */}
      {dashboard && subTab === "keywords" && (
        <>
          {/* 1-Click Quick Preset Pills */}
          <div className="mi-quick-presets" role="group" aria-label="Quick filters">
            {(
              [
                { id: "all", label: "All Ideas" },
                { id: "build_now", icon: "flame", label: "Build Now" },
                { id: "forecast_3m", icon: "calendar", label: "3-Month Forecast" },
                { id: "hidden_gem", icon: "gem", label: "Hidden Gems" },
                ...(multiWaveCount > 0
                  ? [{ id: "multi_wave" as QuickPresetId, icon: "check" as MiIconName, label: "Multi-Wave (2x+)" }]
                  : []),
                { id: "tool_background", icon: "image", label: "For Background" },
                { id: "tool_mascot", icon: "sparkles", label: "For Mascot" },
                { id: "tool_pattern", icon: "grid", label: "For Pattern" },
                { id: "saved", icon: "star", label: `Saved (${categoryBookmarksCount})` },
              ] as Array<{ id: QuickPresetId; icon?: MiIconName; label: string }>
            ).map((preset) => (
              <button
                key={preset.id}
                type="button"
                className={`mi-preset-pill ${
                  quickPreset === preset.id ? "is-active" : ""
                }`}
                style={{ display: "inline-flex", alignItems: "center", gap: 5 }}
                onClick={() => {
                  setQuickPreset(preset.id)
                  if (preset.id !== "forecast_3m") {
                    setPeakMonthFilter(null)
                  }
                  setPage(1)
                }}
              >
                {preset.icon && <MiIcon name={preset.icon} size={12} />}
                <span>
                  {preset.id === "forecast_3m" && peakMonthFilter
                    ? `Forecast: ${peakMonthFilter.label}`
                    : preset.label}
                </span>
              </button>
            ))}
            {peakMonthFilter && (
              <button
                type="button"
                className="mi-preset-pill"
                title="Show all 3 forecast months"
                onClick={() => {
                  setPeakMonthFilter(null)
                  setPage(1)
                }}
              >
                ✕ Clear {peakMonthFilter.label}
              </button>
            )}
          </div>

          {/* Search & Topic Bar */}
          <div className="mi-filter-bar">
            <div className="mi-search-box">
              <span aria-hidden="true">⌕</span>
              <input
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value)
                  setPage(1)
                }}
                placeholder={`Search ${dashboard.category_name} ideas...`}
              />
              {search && (
                <button
                  type="button"
                  className="mi-icon-action"
                  onClick={() => {
                    setSearch("")
                    setPage(1)
                  }}
                >
                  ×
                </button>
              )}
            </div>

            <select
              className="mi-select"
              value={topicFilter}
              onChange={(e) => {
                setTopicFilter(e.target.value)
                setPage(1)
              }}
              aria-label="Filter by Topic Cluster"
            >
              <option value="all">All Topic Themes</option>
              {dashboard.topics.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.keyword_count})
                </option>
              ))}
            </select>

            <select
              className="mi-select"
              value={sortBy}
              onChange={(e) => {
                setSortBy(e.target.value)
                setPage(1)
              }}
              aria-label="Sort order"
            >
              <option value="opportunity_desc">Best Opportunity First</option>
              <option value="traffic_desc">Highest Search Traffic</option>
              <option value="confidence_desc">Most Validated</option>
              <option value="keyword_asc">Alphabetical (A–Z)</option>
            </select>

            <label
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                fontSize: 11.5,
                cursor: "pointer",
              }}
            >
              <input
                type="checkbox"
                checked={hideTrademarkRisk}
                onChange={(e) => {
                  setHideTrademarkRisk(e.target.checked)
                  setPage(1)
                }}
              />
              Hide IP Risks
            </label>
          </div>

          <div
            className={`mi-keywords-layout ${
              selectedKeyword ? "has-drawer" : ""
            }`}
          >
            <div className="mi-table-card">
              <div className="mi-table-scroll">
                <table className="mi-table">
                  <thead>
                    <tr>
                      <th style={{ width: 38 }}>★</th>
                      <th>Keyword Idea</th>
                      <th>Website</th>
                      <th>Recommendation</th>
                      <th>Recommended Tool</th>
                      <th>Theme</th>
                      <th>Signal</th>
                      <th style={{ width: 44 }}>Copy</th>
                    </tr>
                  </thead>
                  <tbody>
                    {kwLoading && !kwResponse ? (
                      <tr>
                        <td colSpan={8} style={{ textAlign: "center", padding: 28 }}>
                          Loading ideas...
                        </td>
                      </tr>
                    ) : !kwResponse || kwResponse.items.length === 0 ? (
                      <tr>
                        <td colSpan={8} style={{ textAlign: "center", padding: 28 }}>
                          No keywords match this filter. Try switching back to &ldquo;All
                          Ideas&rdquo;.
                        </td>
                      </tr>
                    ) : (
                      kwResponse.items.map((kw) => {
                        const isStarred = bookmarkKeySet.has(
                          `${dashboard.category_id}::${kw.id}`
                        )
                        const isSelected = selectedKeyword?.id === kw.id
                        const verdict = getVerdictPresentation(kw)
                        const tool = resolveStudioTool(kw.recommended_tool_id)

                        return (
                          <tr
                            key={kw.id}
                            className={isSelected ? "is-selected" : ""}
                            onClick={() => setSelectedKeyword(kw)}
                          >
                            <td>
                              <button
                                type="button"
                                className={`mi-icon-action ${
                                  isStarred ? "is-starred" : ""
                                }`}
                                onClick={(e) => void handleToggleBookmark(kw, e)}
                                title={isStarred ? "Remove star" : "Save keyword"}
                              >
                                {isStarred ? "★" : "☆"}
                              </button>
                            </td>

                            <td>
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 7,
                                }}
                              >
                                <span
                                  style={{
                                    color: "var(--ss-text-primary)",
                                    fontWeight: 600,
                                  }}
                                >
                                  {kw.keyword}
                                </span>
                                {(kw.batch_appearances ?? 1) >= 2 && (
                                  <span
                                    className="mi-wave-pill"
                                    title={`Verified across ${kw.batch_appearances} dataset uploads`}
                                  >
                                    ✓ {kw.batch_appearances}x
                                  </span>
                                )}
                              </div>
                            </td>

                            <td>
                              {(() => {
                                const urls = resolveKeywordUrls(
                                  kw,
                                  dashboard.agency_name,
                                  dashboard.category_name
                                )
                                return (
                                  <button
                                    type="button"
                                    className="mi-web-link-btn"
                                    title={`Open inside StockStudio Pro: ${urls.primaryUrl}`}
                                    onClick={(e) =>
                                      openKeywordWebsite(kw, undefined, e)
                                    }
                                  >
                                    <svg
                                      width="12.5"
                                      height="12.5"
                                      viewBox="0 0 24 24"
                                      fill="none"
                                      stroke="currentColor"
                                      strokeWidth="2"
                                      strokeLinecap="round"
                                      strokeLinejoin="round"
                                      aria-hidden="true"
                                    >
                                      <circle cx="12" cy="12" r="9" />
                                      <path d="M3.6 9h16.8M3.6 15h16.8M12 3a15 15 0 0 0 0 18M12 3a15 15 0 0 1 0 18" />
                                    </svg>
                                    <span>{urls.csvUrl ? "Open Link" : "Open Web"}</span>
                                  </button>
                                )
                              })()}
                            </td>

                            <td>
                              <span className={verdict.className}>
                                {verdict.icon} {verdict.text}
                              </span>
                            </td>

                            <td>
                              {tool ? (
                                <button
                                  type="button"
                                  className="mi-tool-launch-pill"
                                  title={`Copy "${kw.keyword}" & open ${tool.name} in Asset Creator`}
                                  onClick={(e) =>
                                    void handleOneClickBuildInTool(
                                      tool.id,
                                      kw.keyword,
                                      e
                                    )
                                  }
                                >
                                  {tool.name} ↗
                                </button>
                              ) : kw.trademark_risk ? (
                                <span style={{ fontSize: 11, color: "var(--ss-text-muted)" }}>
                                  —
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  className="mi-tool-muted-pill"
                                  title="Open Mastering Vector Optimizer"
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    onOpenMasteringTool("converter")
                                  }}
                                >
                                  Mastering ↗
                                </button>
                              )}
                            </td>

                            <td style={{ fontSize: 12 }}>
                              {kw.topic_name.split(",")[0]}
                            </td>

                            <td>
                              {kw.provider_classification === "Hidden Gem" ? (
                                <span className="mi-signal-badge is-gem">
                                  Hidden Gem
                                </span>
                              ) : kw.traffic_value !== null ? (
                                <span className="mi-signal-badge is-neutral">
                                  {kw.traffic_value.toLocaleString()} searches
                                </span>
                              ) : (
                                <span className="mi-signal-badge is-neutral">
                                  Verified
                                </span>
                              )}
                            </td>

                            <td>
                              <button
                                type="button"
                                className="mi-icon-action"
                                title="1-Click Copy Keyword"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  void copyText(
                                    kw.keyword,
                                    `Copied "${kw.keyword}"`
                                  )
                                }}
                              >
                                ⧉
                              </button>
                            </td>
                          </tr>
                        )
                      })
                    )}
                  </tbody>
                </table>
              </div>

              {kwResponse && kwResponse.total_filtered > 0 && (
                <div className="mi-pagination">
                  <span>
                    Showing{" "}
                    {((kwResponse.page - 1) * kwResponse.page_size + 1).toLocaleString()}
                    –
                    {Math.min(
                      kwResponse.page * kwResponse.page_size,
                      kwResponse.total_filtered
                    ).toLocaleString()}{" "}
                    of {kwResponse.total_filtered.toLocaleString()} ideas
                  </span>

                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <button
                      type="button"
                      className="mi-mini-btn"
                      disabled={kwResponse.page <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                    >
                      ‹ Prev
                    </button>
                    <span>
                      Page {kwResponse.page} / {kwResponse.total_pages}
                    </span>
                    <button
                      type="button"
                      className="mi-mini-btn"
                      disabled={kwResponse.page >= kwResponse.total_pages}
                      onClick={() =>
                        setPage((p) => Math.min(kwResponse.total_pages, p + 1))
                      }
                    >
                      Next ›
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Slide-Over Action Brief Drawer */}
            {selectedKeyword && (
              <section
                className="mi-detail-card"
                role="complementary"
                aria-label="Actionable keyword brief"
              >
                {(() => {
                  const verdict = getVerdictPresentation(selectedKeyword)
                  const tool = resolveStudioTool(selectedKeyword.recommended_tool_id)
                  const isSaved = bookmarkKeySet.has(
                    `${dashboard.category_id}::${selectedKeyword.id}`
                  )
                  return (
                    <>
                      <div className="mi-detail-top">
                        <div>
                          <div
                            style={{
                              display: "flex",
                              flexWrap: "wrap",
                              gap: 6,
                              marginBottom: 7,
                            }}
                          >
                            <span className={verdict.className}>
                              {verdict.icon} {verdict.text}
                            </span>
                            {(selectedKeyword.batch_appearances ?? 1) >= 2 && (
                              <span className="mi-wave-pill">
                                ✓ Verified {selectedKeyword.batch_appearances}x Waves
                              </span>
                            )}
                          </div>
                          <h3 className="mi-detail-title">
                            {selectedKeyword.keyword}
                          </h3>
                        </div>

                        <button
                          type="button"
                          className="mi-icon-action"
                          onClick={() => setSelectedKeyword(null)}
                          title="Close brief"
                        >
                          ✕
                        </button>
                      </div>

                      {/* Visible CSV / Agency Website URL Box + In-App Browser Launch */}
                      {(() => {
                        const urls = resolveKeywordUrls(
                          selectedKeyword,
                          dashboard.agency_name,
                          dashboard.category_name
                        )
                        return (
                          <div className="mi-source-url-box">
                            <div className="mi-source-url-head">
                              <span>
                                {urls.csvUrl
                                  ? "CSV Source Link"
                                  : `${dashboard.agency_name} Search Link`}
                              </span>
                              <button
                                type="button"
                                className="mi-text-link"
                                onClick={() =>
                                  void copyText(
                                    urls.primaryUrl,
                                    "Copied source URL"
                                  )
                                }
                              >
                                Copy URL
                              </button>
                            </div>
                            <button
                              type="button"
                              className="mi-source-url-text"
                              onClick={() => openKeywordWebsite(selectedKeyword)}
                              title="Click to open inside StockStudio Pro Browser (URL can be edited on top)"
                            >
                              {urls.primaryUrl}
                            </button>
                            <div className="mi-source-url-actions">
                              <button
                                type="button"
                                className="mi-open-browser-btn"
                                onClick={() => openKeywordWebsite(selectedKeyword)}
                              >
                                {urls.csvUrl ? "Open CSV Link" : "Open Website"}
                              </button>
                              {urls.hasDistinctCsvUrl && (
                                <button
                                  type="button"
                                  className="mi-mini-btn"
                                  onClick={() =>
                                    openKeywordWebsite(selectedKeyword, "search")
                                  }
                                  title={`Open full ${dashboard.agency_name} search results`}
                                >
                                  Search All
                                </button>
                              )}
                            </div>
                          </div>
                        )
                      })()}

                      {/* Recommended Asset Creator Tool Box */}
                      {!selectedKeyword.trademark_risk && (
                        <div className="mi-tool-cta-box">
                          <div
                            style={{
                              fontSize: 10.5,
                              fontWeight: 700,
                              textTransform: "uppercase",
                              letterSpacing: "0.08em",
                              color: "var(--ss-orange)",
                            }}
                          >
                            {tool
                              ? `Recommended Tool: ${tool.name} (Asset Creator)`
                              : "Recommended Workflow: Custom + Mastering"}
                          </div>
                          {selectedKeyword.recommended_tool_reason && (
                            <p>{selectedKeyword.recommended_tool_reason}</p>
                          )}
                          {tool ? (
                            <button
                              type="button"
                              className="primary"
                              style={{ height: 36, fontSize: 12.5 }}
                              onClick={() =>
                                void handleOneClickBuildInTool(
                                  tool.id,
                                  selectedKeyword.keyword
                                )
                              }
                            >
                              Copy &amp; Open in {tool.name} →
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="secondary"
                              style={{ height: 34, fontSize: 12 }}
                              onClick={() => onOpenMasteringTool("converter")}
                            >
                              Open Mastering Vector Optimizer →
                            </button>
                          )}
                        </div>
                      )}

                      <div className="mi-detail-actions">
                        <button
                          type="button"
                          className="mi-mini-btn"
                          onClick={() =>
                            void copyText(
                              selectedKeyword.keyword,
                              `Copied "${selectedKeyword.keyword}"`
                            )
                          }
                        >
                          ⧉ Copy Keyword
                        </button>

                        {selectedKeyword.related_keywords.length > 0 && (
                          <button
                            type="button"
                            className="mi-mini-btn"
                            onClick={() => {
                              const clusterText = [
                                selectedKeyword.keyword,
                                ...selectedKeyword.related_keywords,
                              ].join(", ")
                              void copyText(
                                clusterText,
                                `Copied ${
                                  selectedKeyword.related_keywords.length + 1
                                } cluster keywords`
                              )
                            }}
                          >
                            ⧉ Copy Cluster (
                            {selectedKeyword.related_keywords.length + 1})
                          </button>
                        )}

                        <button
                          type="button"
                          className={`mi-mini-btn ${isSaved ? "is-starred" : ""}`}
                          onClick={() => void handleToggleBookmark(selectedKeyword)}
                        >
                          {isSaved ? "★ Saved" : "☆ Save"}
                        </button>
                      </div>

                      {selectedKeyword.risk_note && (
                        <div className="mi-risk-box">
                          <strong>Timing / Safety Note:</strong>{" "}
                          {selectedKeyword.risk_note}
                        </div>
                      )}

                      <div className="mi-detail-section">
                        <h4>Why It Works</h4>
                        <p>{selectedKeyword.why_it_matters}</p>
                      </div>

                      <div className="mi-detail-section">
                        <h4>Ready-to-Make Variations</h4>
                        <ul className="mi-angle-list">
                          {selectedKeyword.creative_angles.map((angle, i) => (
                            <li key={i}>{angle}</li>
                          ))}
                        </ul>
                      </div>

                      <div className="mi-detail-section">
                        <h4>Target Deliverable</h4>
                        <p>
                          <strong style={{ color: "var(--ss-text-primary)" }}>
                            {selectedKeyword.recommended_asset_type}
                          </strong>{" "}
                          — {selectedKeyword.buyer_use_case}
                        </p>
                      </div>

                      {selectedKeyword.related_keywords.length > 0 && (
                        <div className="mi-detail-section">
                          <h4>Related Keywords (Click to Copy)</h4>
                          <div className="mi-chip-wrap">
                            {selectedKeyword.related_keywords.map((rel) => (
                              <button
                                key={rel}
                                type="button"
                                className="mi-kw-chip"
                                onClick={() =>
                                  void copyText(rel, `Copied "${rel}"`)
                                }
                              >
                                {rel}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Subtle Data Transparency Footer */}
                      <div className="mi-metric-trio">
                        <div className="mi-metric-box">
                          <small>Provider Signal</small>
                          <strong>
                            {selectedKeyword.traffic_value !== null
                              ? `${selectedKeyword.traffic_value.toLocaleString()}`
                              : selectedKeyword.traffic_raw ?? "Verified"}
                          </strong>
                        </div>
                        <div className="mi-metric-box">
                          <small>Opportunity</small>
                          <strong style={{ color: "var(--ss-orange)" }}>
                            {selectedKeyword.opportunity_score} / 100
                          </strong>
                        </div>
                        <div className="mi-metric-box">
                          <small>Validation</small>
                          <strong>
                            {selectedKeyword.batch_appearances ?? 1}x (
                            {selectedKeyword.confidence_score}%)
                          </strong>
                        </div>
                      </div>
                    </>
                  )
                })()}
              </section>
            )}
          </div>
        </>
      )}

      {/* ===================================================================
          SUB-TAB 3: TOPIC & ASSET CREATOR PLAYBOOK
          =================================================================== */}
      {dashboard && subTab === "analysis" && (
        <>
          <section className="mi-panel-card">
            <div className="mi-panel-header">
              <h3>Topic Playbook &amp; Recommended Asset Creator Tools</h3>
              <span style={{ fontSize: 11.5, color: "var(--ss-text-muted)" }}>
                Pick a theme below to launch its matching tool or browse ideas
              </span>
            </div>

            <div className="mi-topics-grid">
              {dashboard.topics.map((topic) => {
                const sharePct = Math.max(
                  5,
                  Math.round(
                    (topic.keyword_count /
                      Math.max(1, dashboard.overview.total_keywords)) *
                      100
                  )
                )
                const tool = resolveStudioTool(topic.recommended_tool_id)

                return (
                  <article key={topic.id} className="mi-topic-card">
                    <div
                      style={{
                        display: "flex",
                        alignItems: "flex-start",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <div>
                        <h4
                          style={{
                            margin: 0,
                            fontSize: 14,
                            color: "var(--ss-text-primary)",
                          }}
                        >
                          {topic.name}
                        </h4>
                        <div
                          style={{
                            fontSize: 11.5,
                            color: "var(--ss-text-muted)",
                            marginTop: 2,
                          }}
                        >
                          {topic.keyword_count} ideas · {topic.hidden_gem_count}{" "}
                          Hidden Gems
                        </div>
                      </div>

                      {tool && (
                        <button
                          type="button"
                          className="mi-tool-launch-pill"
                          onClick={() =>
                            void handleOneClickBuildInTool(
                              tool.id,
                              topic.top_keywords[0] || topic.name
                            )
                          }
                          title={`Open ${tool.name} in Asset Creator`}
                        >
                          {tool.name} ↗
                        </button>
                      )}
                    </div>

                    <div className="mi-topic-bar" aria-hidden="true">
                      <span style={{ width: `${sharePct}%` }} />
                    </div>

                    <p
                      style={{
                        margin: 0,
                        fontSize: 12,
                        lineHeight: 1.5,
                        color: "var(--ss-text-secondary)",
                      }}
                    >
                      {topic.creative_direction}
                    </p>

                    <div className="mi-chip-wrap">
                      {topic.top_keywords.map((kw) => (
                        <button
                          key={kw}
                          type="button"
                          className="mi-kw-chip"
                          onClick={() => void copyText(kw, `Copied "${kw}"`)}
                          title="Click to copy keyword"
                        >
                          {kw}
                        </button>
                      ))}
                    </div>

                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        marginTop: "auto",
                        paddingTop: 4,
                      }}
                    >
                      <button
                        type="button"
                        className="mi-text-link"
                        onClick={() => {
                          if (topic.top_keywords.length > 0) {
                            void copyText(
                              topic.top_keywords.join(", "),
                              `Copied ${topic.top_keywords.length} cluster keywords`
                            )
                          }
                        }}
                      >
                        ⧉ Copy Top Tags
                      </button>

                      <button
                        type="button"
                        className="mi-text-link"
                        onClick={() => jumpToPreset("all", topic.id)}
                      >
                        Browse {topic.keyword_count} Ideas →
                      </button>
                    </div>
                  </article>
                )
              })}
            </div>
          </section>

          {bookmarks.length > 0 && (
            <section className="mi-panel-card">
              <div className="mi-panel-header">
                <h3>★ All Saved Ideas Across Agencies ({bookmarks.length})</h3>
                <button
                  type="button"
                  className="mi-mini-btn"
                  onClick={() =>
                    void copyText(
                      bookmarks.map((b) => b.keyword).join(", "),
                      `Copied all ${bookmarks.length} saved keywords`
                    )
                  }
                >
                  ⧉ Copy All Saved
                </button>
              </div>
              <div className="mi-chip-wrap">
                {bookmarks.slice(0, 40).map((bm) => (
                  <button
                    key={bm.key}
                    type="button"
                    className="mi-kw-chip"
                    onClick={() =>
                      void copyText(
                        bm.keyword,
                        `Copied "${bm.keyword}" (${bm.agency_name} · ${bm.category_name})`
                      )
                    }
                  >
                    ★ {bm.keyword}{" "}
                    <span style={{ opacity: 0.6 }}>({bm.agency_name})</span>
                  </button>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
    </>
  )
}
