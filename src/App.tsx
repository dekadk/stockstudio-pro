import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react"
import { getVersion } from "@tauri-apps/api/app"
import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { relaunch } from "@tauri-apps/plugin-process"
import { check, type Update } from "@tauri-apps/plugin-updater"
import packageJson from "../package.json"
import {
  ACCOUNT_PROVIDERS,
  getAccountProviderMeta,
  loadAccounts,
  normalizeAccountProvider,
  saveAccounts,
  type AccountProviderId,
} from "./services/account-store"
import { initToolJobListeners, useToolJobs, type ToolJobsSnapshot } from "./services/tool-job-store"
import {
  initMetadataEventListeners,
  useMetadataStore,
  type MetadataSubView,
} from "./services/metadata-store"
import {
  normalizeRemoteStudioTools,
  STUDIO_TOOLS,
  type RemoteStudioToolPayload,
  type StudioToolDefinition,
} from "./config/tools"
import DownloadsPanel, { type DownloadRecord } from "./components/DownloadsPanel"
import ConverterPanel from "./components/ConverterPanel"
import AutoTracePanel from "./components/AutoTracePanel"
import UpscalerPanel from "./components/UpscalerPanel"
import BgRemoverPanel from "./components/BgRemoverPanel"
import MarketInsightPanel, {
  MarketLangSwitch,
  type MarketCatalogCache,
} from "./components/MarketInsightPanel"
import {
  MI_TEXT,
  loadMarketLang,
  saveMarketLang,
  type MarketLang,
} from "./market/market-i18n"
import MetadataPanel from "./components/MetadataPanel"
import MotionStudioPanel from "./components/MotionStudioPanel"
import { getMotionSession } from "./motion/session-store"
import { copyPngDataUrlToClipboard } from "./motion/visual-bridge"
import ProviderBrandLogo from "./components/ProviderBrandLogo"
import brandLogoOrange from "./assets/branding/iconssoren.svg"
import brandLogoWhite from "./assets/branding/iconssputih.svg"

type Account = {
  id: string
  name: string
  email: string | null
  avatarUrl: string | null
  avatar: string
  favorite: boolean
  order: number
  provider?: AccountProviderId
}
const LYNK_STORE_DEFAULT_URL =
  (import.meta.env.VITE_LYNK_STORE_URL as string | undefined)?.trim() ||
  "https://lynk.id/dekadk"
const LYNK_URL_QUARTERLY =
  (import.meta.env.VITE_LYNK_URL_3M as string | undefined)?.trim() ||
  "https://lynk.id/dekadk/z5gpmx904d73/checkout"
const LYNK_URL_YEARLY =
  (import.meta.env.VITE_LYNK_URL_1Y as string | undefined)?.trim() ||
  "https://lynk.id/dekadk/q5n276v28vv8/checkout"
const LYNK_URL_LIFETIME =
  (import.meta.env.VITE_LYNK_URL_LIFETIME as string | undefined)?.trim() ||
  "https://lynk.id/dekadk/vp3wodg1lege/checkout"
const LICENSE_PURCHASE_URL = LYNK_URL_LIFETIME
const APP_VERSION = packageJson.version
type LicenseEntitlements = {
  features: string[]
  max_accounts: number | null
  updates_until: string | null
  max_app_version: string | null
}
type LicenseState = {
  plan: string
  status: string
  expires_at: string | null
  lifetime: boolean
  last_validated_at: string
  device_id: string
  license_id?: string
  activation_id?: string
  key_prefix?: string
  license_type?: string
  billing_interval?: string
  current_period_start?: string | null
  current_period_end?: string | null
  cancel_at_period_end?: boolean
  device_limit?: number
  devices_used?: number
  offline_grace_until?: string
  is_offline_grace?: boolean
  entitlements?: LicenseEntitlements
  lease_token?: string
}
type LicenseDeviceInfo = {
  activation_id: string
  device_id: string
  device_name: string
  platform: string
  os_version?: string | null
  app_version?: string
  status: string
  is_current_device: boolean
  activated_at: string
  last_validated_at: string
}
type LicenseDevicesResponse = {
  license_id: string
  key_prefix: string
  license_type: string
  billing_interval: string
  status: string
  device_limit: number
  devices_used: number
  devices: LicenseDeviceInfo[]
}
const licensePlanLabel = (plan: string) =>
({
  five_minutes: "5 Minutes",
  one_day: "1 Day",
  seven_days: "Trial 7 Hari",
  trial_7d: "Trial 7 Hari",
  thirty_days: "30 Days",
  pro_monthly: "Pro Bulanan",
  pro_quarterly: "Pro 3 Bulan",
  three_months: "Pro 3 Bulan",
  one_year: "Pro 1 Tahun",
  pro_yearly: "Pro 1 Tahun",
  lifetime: "Lifetime Pro",
}[plan] || plan)
const licenseTypeLabel = (state: LicenseState | null) => {
  if (!state) return "—"
  if (state.license_type === "perpetual" || state.lifetime) return "Perpetual (Lifetime)"
  if (state.license_type === "subscription") {
    const interval = state.billing_interval === "yearly" ? "Yearly" : state.billing_interval === "monthly" ? "Monthly" : "Recurring"
    return `Subscription (${interval})`
  }
  return "—"
}
const licenseStatusLabel = (status: string, isOfflineGrace?: boolean) => {
  const base = status ? status.replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase()) : "Unavailable"
  return isOfflineGrace ? `${base} (Offline Grace)` : base
}
const licenseExpiryLabel = (state: LicenseState | null) =>
  state?.lifetime || state?.license_type === "perpetual"
    ? "Never (Lifetime)"
    : state?.expires_at
      ? new Date(state.expires_at).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })
      : "—"
const licenseDevicesLabel = (state: LicenseState | null) =>
  state && typeof state.device_limit === "number" && state.device_limit > 0
    ? `${state.devices_used ?? 1} / ${state.device_limit} Devices`
    : "—"

function computeLicenseProgress(state: LicenseState | null, nowMs: number) {
  if (!state) {
    return {
      isLifetime: false,
      planDisplay: "No License",
      countdownLabel: "Unavailable",
      percent: 0,
      tooltip: "License status unavailable",
    }
  }
  const planDisplay = licensePlanLabel(state.plan)
  if (state.lifetime || state.license_type === "perpetual") {
    return {
      isLifetime: true,
      planDisplay,
      countdownLabel: "∞ Lifetime",
      percent: 100,
      tooltip: "Lifetime License — Never expires",
    }
  }
  const expiresMs = state.expires_at ? Date.parse(state.expires_at) : NaN
  if (!Number.isFinite(expiresMs)) {
    return {
      isLifetime: false,
      planDisplay,
      countdownLabel: "Active",
      percent: 100,
      tooltip: "Active subscription",
    }
  }
  const remainingMs = expiresMs - nowMs
  const startMs = state.current_period_start ? Date.parse(state.current_period_start) : NaN
  const endMs = state.current_period_end ? Date.parse(state.current_period_end) : expiresMs
  const fallbackDays =
    state.plan === "trial_7d" || state.plan === "seven_days"
      ? 7
      : state.plan === "pro_quarterly" || state.plan === "three_months"
        ? 90
        : state.billing_interval === "yearly"
          ? 365
          : 30
  const totalMs =
    Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs
      ? endMs - startMs
      : fallbackDays * 24 * 60 * 60 * 1000
  const percent =
    remainingMs <= 0 ? 0 : Math.max(4, Math.min(100, Math.round((remainingMs / totalMs) * 100)))

  let countdownLabel = "Expired"
  if (remainingMs > 0) {
    const totalMinutes = Math.floor(remainingMs / 60_000)
    const days = Math.floor(totalMinutes / (60 * 24))
    const hours = Math.floor((totalMinutes % (60 * 24)) / 60)
    const mins = totalMinutes % 60
    if (days >= 1) {
      countdownLabel = `${days}d ${hours}h left`
    } else if (hours >= 1) {
      countdownLabel = `${hours}h ${mins}m left`
    } else {
      countdownLabel = `${Math.max(1, mins)}m left`
    }
  }

  const expiryText = new Date(expiresMs).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  })
  return {
    isLifetime: false,
    planDisplay,
    countdownLabel,
    percent,
    tooltip: `Valid until ${expiryText}`,
  }
}
type PricingPlanCard = {
  id: "quarterly" | "yearly" | "lifetime"
  name: string
  originalPrice?: string
  price: string
  monthlyEquivalent: string
  featured?: boolean
  badgePrimary?: string
  badgeSecondary?: string
  decoyCallout?: string
  deviceQuota: string
  features: string[]
  ctaLabel: string
  checkoutUrl: string
}

const plans: PricingPlanCard[] = [
  {
    id: "quarterly",
    name: "3 Bulan",
    price: "Rp 99.000",
    monthlyEquivalent: "≈ Rp 33.000 / bln",
    deviceQuota: "1 Perangkat",
    features: [
      "Akses penuh seluruh fitur StockStudio Pro",
      "1 Perangkat Aktif",
      "Bonus Ekstensi Chrome",
      "Free Update Selama 3 Bulan",
      "Perlu perpanjang setiap 3 bulan",
    ],
    ctaLabel: "Ambil 3 Bulan",
    checkoutUrl: LYNK_URL_QUARTERLY,
  },
  {
    id: "yearly",
    name: "1 Tahun",
    originalPrice: "Rp 396.000",
    price: "Rp 229.000",
    monthlyEquivalent: "≈ Rp 19.000 / bln",
    badgePrimary: "Hemat 42%",
    deviceQuota: "1 Perangkat",
    features: [
      "Akses penuh seluruh fitur StockStudio Pro",
      "1 Perangkat Aktif",
      "Bonus Ekstensi Chrome",
      "Free Update Selama 1 Tahun",
      "Perlu perpanjang tahun depan",
    ],
    ctaLabel: "Ambil 1 Tahun",
    checkoutUrl: LYNK_URL_YEARLY,
  },
  {
    id: "lifetime",
    name: "Lifetime",
    originalPrice: "Rp 499.000",
    price: "Rp 257.000",
    monthlyEquivalent: "Bayar sekali seumur hidup",
    featured: true,
    badgePrimary: "★ Paling Hemat",
    badgeSecondary: "Bayar Sekali",
    decoyCallout: "Cuma +Rp 28rb dari paket 1 Tahun — milik selamanya tanpa tagihan ulang!",
    deviceQuota: "2 Perangkat",
    features: [
      "Akses penuh seluruh fitur StockStudio Pro",
      "2 Perangkat Aktif",
      "Bonus Ekstensi Chrome",
      "Free Update Selamanya",
      "Aktif Selamanya (Tanpa Kedaluwarsa)",
    ],
    ctaLabel: "Ambil Lifetime",
    checkoutUrl: LYNK_URL_LIFETIME,
  },
]

type ClaimLynkOrderResult = {
  state: LicenseState
  license_key: string
}

type LicenseCheckoutSessionState = {
  isOpen: boolean
  url: string
  planTitle: string
  detectedRefId: string
}

export default function App() {
  const [licensed, setLicensed] = useState(false)
  const [licenseChecking, setLicenseChecking] = useState(true)
  const [licenseError, setLicenseError] = useState("")
  const [gateTab, setGateTab] = useState<"activate" | "plans" | "claim">("activate")
  const [trialBusy, setTrialBusy] = useState(false)
  const [claimEmail, setClaimEmail] = useState("")
  const [claimRefId, setClaimRefId] = useState("")
  const [claimBusy, setClaimBusy] = useState(false)
  const [claimedLicenseKeyNotice, setClaimedLicenseKeyNotice] = useState("")
  const [checkoutSession, setCheckoutSession] = useState<LicenseCheckoutSessionState>({
    isOpen: false,
    url: "",
    planTitle: "",
    detectedRefId: "",
  })
  const [licenseRecoveryKind, setLicenseRecoveryKind] = useState<"connection" | "config" | null>(
    null
  )
  const [licenseState, setLicenseState] = useState<LicenseState | null>(null)
  const [deviceId, setDeviceId] = useState("")
  const [key, setKey] = useState("")
  const [accounts, setAccounts] = useState<Account[]>([])
  const [accountsLoaded, setAccountsLoaded] = useState(false)
  const [profile, setProfile] = useState<{
    name: string
    avatar: string | null
  }>(() => {
    try {
      return JSON.parse(
        localStorage.getItem("stockstudio-profile") ||
        '{"name":"StockStudio Pro","avatar":null}'
      )
    } catch {
      return { name: "StockStudio Pro", avatar: null }
    }
  })
  const [query, setQuery] = useState("")
  const [studioTools, setStudioTools] = useState<StudioToolDefinition[]>(() => {
    try {
      const cached = localStorage.getItem("stockstudio-remote-tools")
      if (cached) {
        const parsed = JSON.parse(cached)
        if (Array.isArray(parsed) && parsed.length > 0) {
          return normalizeRemoteStudioTools(parsed)
        }
      }
    } catch { }
    return [...STUDIO_TOOLS]
  })
  const [toolsSyncing, setToolsSyncing] = useState(false)
  const [appVersion, setAppVersion] = useState(APP_VERSION)
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem("stockstudio-sidebar-collapsed") === "1"
    } catch {
      return false
    }
  })
  const [availableUpdate, setAvailableUpdate] = useState<Update | null>(null)
  const [updateInstallState, setUpdateInstallState] = useState<"idle" | "downloading" | "installing" | "error">("idle")
  const [updateProgress, setUpdateProgress] = useState<number | null>(null)
  const [view, setView] = useState<string>("accounts")
  const [downloads, setDownloads] = useState<DownloadRecord[]>([])
  const [active, setActive] = useState<Account | null>(null)
  const [activeToolId, setActiveToolId] = useState<string | null>(null)
  const [activeToolUrl, setActiveToolUrl] = useState<string | null>(null)
  const [activeToolName, setActiveToolName] = useState<string | null>(null)
  const [motionBridgeActive, setMotionBridgeActive] = useState<boolean>(false)
  const [toolNotice, setToolNotice] = useState<{ text: string; isError?: boolean } | null>(null)
  const [toolAccountMap, setToolAccountMap] = useState<Record<string, string>>(() => {
    try {
      return JSON.parse(localStorage.getItem("stockstudio-tool-accounts") || "{}")
    } catch {
      return {}
    }
  })
  const [defaultFlowAccountId, setDefaultFlowAccountId] = useState<string>(() => {
    try {
      return localStorage.getItem("stockstudio-default-flow-account") || ""
    } catch {
      return ""
    }
  })
  const [pinnedToolAccounts, setPinnedToolAccounts] = useState<Record<string, string>>(() => {
    try {
      return JSON.parse(localStorage.getItem("stockstudio-pinned-tool-accounts") || "{}")
    } catch {
      return {}
    }
  })
  const [liveSessionIds, setLiveSessionIds] = useState<string[]>([])
  const [liveSessionsByAccount, setLiveSessionsByAccount] = useState<
    Record<string, { account_id: string; tool_id: string; current_url: string; is_visible: boolean }>
  >({})
  const [fullView, setFullView] = useState(false)
  const [navigatorOpen, setNavigatorOpen] = useState(false)
  const [dialog, setDialog] = useState<Account | null>(null)
  const [menu, setMenu] = useState<string | null>(null)
  const [selectedAccountProvider, setSelectedAccountProvider] =
    useState<AccountProviderId | null>(null)
  const [selectedMarketAgencyId, setSelectedMarketAgencyId] =
    useState<string | null>(null)
  const [marketCatalog, setMarketCatalog] =
    useState<MarketCatalogCache | null>(null)
  const [marketSyncing, setMarketSyncing] = useState(false)
  const [marketRefreshSeq, setMarketRefreshSeq] = useState(0)
  const [marketBrowserOpen, setMarketBrowserOpen] = useState(false)
  const [marketBrowserCloseSeq, setMarketBrowserCloseSeq] = useState(0)
  const [marketLang, setMarketLang] = useState<MarketLang>(() => loadMarketLang())
  const handleMarketLangChange = (next: MarketLang) => {
    setMarketLang(next)
    saveMarketLang(next)
  }
  const [metadataTab, setMetadataTab] = useState<MetadataSubView>("workspace")
  const [addAccountProvider, setAddAccountProvider] =
    useState<AccountProviderId>("google-flow")
  const [addAccountOpen, setAddAccountOpen] = useState(false)
  const [newAccountName, setNewAccountName] = useState("")
  const [addAccountError, setAddAccountError] = useState("")
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dragPoint, setDragPoint] = useState({ x: 0, y: 0 })
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 })
  const [dragTargetId, setDragTargetId] = useState<string | null>(null)
  const [dragPreviewIds, setDragPreviewIds] = useState<string[] | null>(null)
  const classifyLicenseRecovery = (message: string): "connection" | "config" | null => {
    const lower = message.toLowerCase()
    if (
      lower.includes("not configured") ||
      lower.includes("invalid license api url") ||
      lower.includes("unsupported license api url") ||
      lower.includes("requires https")
    ) {
      return "config"
    }
    if (
      lower.includes("revoked") ||
      lower.includes("suspended") ||
      lower.includes("license expired") ||
      lower.includes("device mismatch") ||
      lower.includes("invalid license") ||
      lower.includes("session expired") ||
      lower.includes("malformed license") ||
      lower.includes("system clock")
    ) {
      return null
    }
    return "connection"
  }
  const restoreLicenseSession = async () => {
    setLicenseChecking(true)
    setLicenseError("")
    try {
      const id = await invoke<string>("get_device_id")
      setDeviceId(id)
      const saved = await invoke<LicenseState | null>("get_license_state")
      if (!saved?.status) {
        setLicenseState(null)
        setLicenseRecoveryKind(null)
        return
      }
      setLicenseState(saved)
      const validated = await invoke<LicenseState>("validate_license")
      setLicenseState(validated)
      setLicenseRecoveryKind(null)
      setLicensed(true)
      await invoke("expand_main_window")
    } catch (error) {
      const message = typeof error === "string" ? error : "Server Unavailable"
      setLicenseError(message)
      const stillSaved = await invoke<LicenseState | null>("get_license_state").catch(() => null)
      if (stillSaved?.status) {
        setLicenseState(stillSaved)
        setLicenseRecoveryKind(classifyLicenseRecovery(message))
      } else {
        setLicenseState(null)
        setLicenseRecoveryKind(null)
      }
    } finally {
      setLicenseChecking(false)
    }
  }
  useEffect(() => {
    initToolJobListeners()
    initMetadataEventListeners()
    void restoreLicenseSession()
  }, [])
  useEffect(() => {
    let mounted = true
    let unlistenCheckout: (() => void) | null = null
    void listen<{
      state: "opened" | "navigated" | "closed"
      url: string
      planTitle?: string | null
      detectedRefId?: string | null
    }>("stockstudio-license-checkout-status", (event) => {
      if (!mounted || !event.payload) return
      const payload = event.payload
      const nextRef = payload.detectedRefId?.trim() || ""
      if (nextRef) {
        setClaimRefId((prev) => prev || nextRef)
      }
      setCheckoutSession((prev) => {
        const mergedRef = nextRef || prev.detectedRefId
        if (payload.state === "closed") {
          if (mergedRef) {
            setGateTab((currentTab) => (currentTab === "plans" ? "claim" : currentTab))
          }
          return {
            ...prev,
            isOpen: false,
            detectedRefId: mergedRef,
          }
        }
        return {
          isOpen: true,
          url: payload.url || prev.url,
          planTitle: payload.planTitle || prev.planTitle || "Lisensi",
          detectedRefId: mergedRef,
        }
      })
    }).then((fn) => {
      if (mounted) unlistenCheckout = fn
      else fn()
    })
    return () => {
      mounted = false
      if (unlistenCheckout) unlistenCheckout()
    }
  }, [])
  const dragSourceRef = useRef<HTMLElement | null>(null)
  const dragPointerIdRef = useRef<number | null>(null)
  const dragSourceIdRef = useRef<string | null>(null)
  const dragTargetIdRef = useRef<string | null>(null)
  const dragInsertAfterRef = useRef(false)
  const handleRename = (a: Account) => {
    const n = prompt("Rename account", a.name)
    if (n)
      setAccounts(accounts.map((x) => (x.id === a.id ? { ...x, name: n } : x)))
    setMenu(null)
  }
  const handleDelete = (a: Account) => {
    setDialog(a)
    setMenu(null)
  }
  const confirmDelete = async () => {
    if (!dialog) return
    const removing = dialog
    try {
      const profileCleaned = await invoke<boolean>("remove_google_flow_account", {
        accountId: removing.id,
      })
      setAccounts((current) => current.filter((account) => account.id !== removing.id))
      if (active?.id === removing.id) {
        setActive(null)
        setFullView(false)
        setNavigatorOpen(false)
        setView("accounts")
      }
      if (!profileCleaned) console.warn("Account removed; profile cleanup is pending")
      setDialog(null)
    } catch (error) {
      console.error("Unable to remove account", error)
    }
  }
  const handleToggleFavorite = (a: Account) => {
    setAccounts(
      accounts.map((x) => (x.id === a.id ? { ...x, favorite: !x.favorite } : x))
    )
    setMenu(null)
  }
  const handleAddAccount = (providerOverride?: AccountProviderId) => {
    const target = providerOverride ?? selectedAccountProvider ?? "google-flow"
    setAddAccountProvider(target)
    setNewAccountName("")
    setAddAccountError("")
    setAddAccountOpen(true)
  }
  const createAccount = () => {
    const name = newAccountName.trim()
    if (!name) {
      setAddAccountError("Please enter an account name.")
      return
    }
    if (name.length > 80) {
      setAddAccountError("Account name must be 80 characters or fewer.")
      return
    }
    const a: Account = {
      id: crypto.randomUUID(),
      name,
      email: null,
      avatarUrl: addAccountProvider === "google-flow" ? "/google-flow.png" : null,
      avatar: name.slice(0, 2).toUpperCase(),
      favorite: false,
      order: accounts.length,
      provider: addAccountProvider,
    }
    setAccounts([...accounts, a])
    setSelectedAccountProvider(addAccountProvider)
    setAddAccountOpen(false)
  }
  const openAccountSession = (acc: Account) => {
    const provId = normalizeAccountProvider(acc.provider)
    const meta = getAccountProviderMeta(provId)
    setActive(acc)
    if (provId === "google-flow") {
      setActiveToolId(null)
      setActiveToolUrl(null)
      setActiveToolName(null)
    } else {
      setActiveToolId(`provider-${provId}`)
      setActiveToolUrl(meta.url)
      setActiveToolName(meta.name)
    }
    setView("flow")
  }
  const updateProfileAvatar = (avatar: string | null) => {
    const next = { ...profile, avatar }
    setProfile(next)
    localStorage.setItem("stockstudio-profile", JSON.stringify(next))
  }
  useEffect(() => {
    if (!licensed) return
    let mounted = true
    let unlistenUpdates: (() => void) | null = null
    let unlistenOpen: (() => void) | null = null
    void invoke<DownloadRecord[]>("list_downloads")
      .then((items) => {
        if (mounted && Array.isArray(items)) setDownloads(items)
      })
      .catch(() => { })
    void listen<DownloadRecord[]>("stockstudio-downloads-updated", (event) => {
      if (mounted && Array.isArray(event.payload)) setDownloads(event.payload)
    }).then((fn) => {
      if (mounted) unlistenUpdates = fn
      else fn()
    })
    void listen("stockstudio-open-downloads", () => {
      if (!mounted) return
      void invoke("close_google_flow")
      setFullView(false)
      setNavigatorOpen(false)
      setView("downloads")
    }).then((fn) => {
      if (mounted) unlistenOpen = fn
      else fn()
    })
    return () => {
      mounted = false
      if (unlistenUpdates) unlistenUpdates()
      if (unlistenOpen) unlistenOpen()
    }
  }, [licensed])
  const activeDownloadsCount = useMemo(
    () =>
      downloads.filter((d) => d.status === "preparing" || d.status === "downloading").length,
    [downloads]
  )
  const accountNameById = useMemo(
    () => Object.fromEntries(accounts.map((a) => [a.id, a.name])),
    [accounts]
  )
  useEffect(() => {
    if (!licensed || accountsLoaded) return
    void loadAccounts().then((saved) => setAccounts(saved as Account[])).finally(() => setAccountsLoaded(true))
  }, [licensed, accountsLoaded])
  useEffect(() => {
    if (licensed && accountsLoaded) void saveAccounts(accounts)
  }, [accounts, licensed, accountsLoaded])
  useEffect(() => {
    const activeStillExists = active !== null && accounts.some((account) => account.id === active.id)
    const isFlowWorkspace =
      view === "flow" ||
      view.startsWith("tool:") ||
      view === "background" ||
      view === "mascot" ||
      view === "pattern"
    if (view === "flow" && !activeStillExists) {
      setActive(null)
      setFullView(false)
      setNavigatorOpen(false)
      setView("accounts")
    } else if (!isFlowWorkspace && (fullView || navigatorOpen)) {
      setFullView(false)
      setNavigatorOpen(false)
    }
  }, [active, accounts, view, fullView, navigatorOpen])
  const toolJobs = useToolJobs()
  const metadataStore = useMetadataStore()
  const isAioMetadataTool = (tool: StudioToolDefinition) =>
    tool.id === "aio-metadata" || tool.category.toLowerCase().includes("metadata")
  const aioMetadataTool = useMemo(
    () => studioTools.find((t) => isAioMetadataTool(t)) ?? null,
    [studioTools]
  )
  const assetCreatorTools = useMemo(
    () => studioTools.filter((t) => !isAioMetadataTool(t)),
    [studioTools]
  )
  const googleFlowAccounts = useMemo(
    () =>
      accounts.filter(
        (a) => normalizeAccountProvider(a.provider) === "google-flow"
      ),
    [accounts]
  )
  const aioCompatibleAccounts = useMemo(
    () =>
      accounts.filter((a) => {
        const p = normalizeAccountProvider(a.provider)
        return p === "google-flow" || p === "gemini"
      }),
    [accounts]
  )
  const motionWebAccounts = useMemo(
    () =>
      accounts
        .filter((a) => {
          const p = normalizeAccountProvider(a.provider)
          return p === "gemini" || p === "chatgpt" || p === "claude"
        })
        .map((a) => ({
          id: a.id,
          name: a.name,
          providerName: getAccountProviderMeta(normalizeAccountProvider(a.provider)).name,
        })),
    [accounts]
  )
  const activeProviderAccounts = useMemo(
    () =>
      selectedAccountProvider
        ? accounts.filter(
          (a) =>
            normalizeAccountProvider(a.provider) === selectedAccountProvider
        )
        : [],
    [accounts, selectedAccountProvider]
  )
  const visible = useMemo(
    () =>
      activeProviderAccounts.filter((a) =>
        `${a.name} ${a.email ?? ""}`.toLowerCase().includes(query.toLowerCase())
      ),
    [activeProviderAccounts, query]
  )
  const displayed = useMemo(() => {
    if (!dragPreviewIds || view !== "accounts" || !selectedAccountProvider)
      return visible
    const byId = new Map(
      activeProviderAccounts.map((account) => [account.id, account])
    )
    return dragPreviewIds.map((id) => byId.get(id)).filter(Boolean) as Account[]
  }, [activeProviderAccounts, dragPreviewIds, selectedAccountProvider, view, visible])
  const finishPointerDrag = (commit: boolean) => {
    const sourceId = dragSourceIdRef.current
    const targetId = dragTargetIdRef.current
    if (commit && sourceId && targetId && sourceId !== targetId) {
      setAccounts((current) => {
        const sourceIndex = current.findIndex((a) => a.id === sourceId)
        const targetIndex = current.findIndex((a) => a.id === targetId)
        if (sourceIndex < 0 || targetIndex < 0) return current
        const next = [...current]
        const [source] = next.splice(sourceIndex, 1)
        const insertionIndex = next.findIndex((a) => a.id === targetId)
        next.splice(insertionIndex + (dragInsertAfterRef.current ? 1 : 0), 0, source)
        return next.map((a, index) => ({ ...a, order: index }))
      })
    }
    if (dragSourceRef.current && dragPointerIdRef.current !== null) {
      try { dragSourceRef.current.releasePointerCapture(dragPointerIdRef.current) } catch { /* already released */ }
    }
    dragSourceRef.current = null
    dragPointerIdRef.current = null
    dragSourceIdRef.current = null
    dragTargetIdRef.current = null
    setDraggingId(null)
    setDragTargetId(null)
    setDragPreviewIds(null)
  }
  useEffect(() => {
    const accountAtPoint = (x: number, y: number) => {
      const candidates = Array.from(document.querySelectorAll<HTMLElement>("[data-account-id]"))
        .filter((element) => element.dataset.accountId !== dragSourceIdRef.current)
        .map((element) => ({ element, rect: element.getBoundingClientRect() }))
      const hit = candidates.find(({ rect }) =>
        x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
      )
      if (hit) return { id: hit.element.dataset.accountId || null, after: x > (hit.rect.left + hit.rect.right) / 2 }
      // Use the nearest card center when the pointer crosses a grid gap or a new row.
      const nearest = candidates
        .map(({ element, rect }) => ({
          element,
          rect,
          distance: Math.hypot((rect.left + rect.right) / 2 - x, (rect.top + rect.bottom) / 2 - y),
        }))
        .sort((a, b) => a.distance - b.distance)[0]
      if (!nearest) return null
      return { id: nearest.element.dataset.accountId || null, after: x > (nearest.rect.left + nearest.rect.right) / 2 }
    }
    const onMove = (event: PointerEvent) => {
      if (dragPointerIdRef.current !== event.pointerId) return
      event.preventDefault()
      setDragPoint({ x: event.clientX, y: event.clientY })
      const hit = accountAtPoint(event.clientX, event.clientY)
      const targetId = hit?.id || null
      dragInsertAfterRef.current = hit?.after || false
      dragTargetIdRef.current = targetId
      setDragTargetId(targetId)
      if (targetId) setDragPreviewIds((current) => {
        const ids = current || accounts.map((a) => a.id)
        const from = ids.indexOf(dragSourceIdRef.current || "")
        const to = ids.indexOf(targetId)
        if (from < 0 || to < 0 || from === to) return ids
        const next = [...ids]
        const [moved] = next.splice(from, 1)
        const targetIndex = next.indexOf(targetId)
        next.splice(targetIndex + (dragInsertAfterRef.current ? 1 : 0), 0, moved)
        return next
      })
    }
    const onUp = (event: PointerEvent) => {
      if (dragPointerIdRef.current === event.pointerId) finishPointerDrag(true)
    }
    const onCancel = (event: PointerEvent) => {
      if (dragPointerIdRef.current === event.pointerId) finishPointerDrag(false)
    }
    window.addEventListener("pointermove", onMove, { passive: false })
    window.addEventListener("pointerup", onUp)
    window.addEventListener("pointercancel", onCancel)
    return () => {
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
      window.removeEventListener("pointercancel", onCancel)
    }
  }, [accounts])
  const beginPointerDrag = (id: string, event: React.PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || view !== "accounts" || !selectedAccountProvider || query.trim()) return
    if ((event.target as HTMLElement).closest("button, a, input, textarea, select")) return
    const rect = event.currentTarget.getBoundingClientRect()
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragSourceRef.current = event.currentTarget
    dragPointerIdRef.current = event.pointerId
    dragSourceIdRef.current = id
    dragTargetIdRef.current = null
    dragInsertAfterRef.current = false
    setDraggingId(id)
    setDragTargetId(null)
    setDragPreviewIds(activeProviderAccounts.map((a) => a.id))
    setDragOffset({ x: event.clientX - rect.left, y: event.clientY - rect.top })
    setDragPoint({ x: event.clientX, y: event.clientY })
  }
  const activateLicense = async () => {
    if (!key.trim() || !deviceId) { setLicenseError("Masukkan License Key yang valid."); return }
    setLicenseChecking(true); setLicenseError("")
    try {
      const activated = await invoke<LicenseState>("activate_license", { licenseKey: key }); setLicenseState(activated); setKey(""); setLicensed(true)
      void invoke("close_license_checkout").catch(() => undefined)
      await invoke("expand_main_window"); return
    } catch (error) { setLicenseError(typeof error === "string" && error.trim() ? error : "Server Unavailable") } finally { setLicenseChecking(false) }
  }
  const claimFreeTrial = async () => {
    setTrialBusy(true)
    setLicenseError("")
    try {
      const activated = await invoke<LicenseState>("claim_free_trial", {
        customerEmail: null,
        customerName: null,
      })
      setLicenseState(activated)
      setLicensed(true)
      void invoke("close_license_checkout").catch(() => undefined)
      await invoke("expand_main_window")
    } catch (error) {
      const msg = typeof error === "string" && error.trim() ? error : "Gagal mengaktifkan Trial 7 Hari."
      setLicenseError(msg)
      if (msg.toLowerCase().includes("sudah pernah")) {
        setGateTab("plans")
      }
    } finally {
      setTrialBusy(false)
    }
  }
  const claimLynkOrder = async () => {
    if (!claimEmail.trim() || !claimRefId.trim()) {
      setLicenseError("Masukkan Email pembelian dan Ref ID transaksi Lynk.id.")
      return
    }
    setClaimBusy(true)
    setLicenseError("")
    try {
      const res = await invoke<ClaimLynkOrderResult>("claim_lynk_order", {
        email: claimEmail.trim(),
        refId: claimRefId.trim(),
      })
      setLicenseState(res.state)
      if (res.license_key) {
        setClaimedLicenseKeyNotice(res.license_key)
      }
      setClaimRefId("")
      setLicensed(true)
      void invoke("close_license_checkout").catch(() => undefined)
      await invoke("expand_main_window")
    } catch (error) {
      setLicenseError(typeof error === "string" && error.trim() ? error : "Gagal mengklaim pesanan Lynk.id.")
    } finally {
      setClaimBusy(false)
    }
  }
  const deactivateCurrentDevice = async () => {
    setLicenseError("")
    try {
      await invoke("deactivate_license", { reason: "user_deactivated_from_app" })
      setLicensed(false)
      setLicenseState(null)
      setView("accounts")
    } catch (error) {
      setLicenseError(typeof error === "string" && error.trim() ? error : "Unable to deactivate device")
    }
  }
  const assignToolAccount = (toolId: string, accountId: string) => {
    setToolAccountMap((prev) => {
      const next = { ...prev, [toolId]: accountId }
      try {
        localStorage.setItem("stockstudio-tool-accounts", JSON.stringify(next))
      } catch {
        // ignore storage quota errors
      }
      return next
    })
  }
  const effectiveDefaultFlowAccountId =
    (defaultFlowAccountId &&
      googleFlowAccounts.some((a) => a.id === defaultFlowAccountId) &&
      defaultFlowAccountId) ||
    googleFlowAccounts.find((a) => a.favorite)?.id ||
    googleFlowAccounts[0]?.id ||
    ""
  const selectDefaultFlowAccount = (accountId: string) => {
    setDefaultFlowAccountId(accountId)
    try {
      localStorage.setItem("stockstudio-default-flow-account", accountId)
    } catch { }
    // Update unpinned studio tools so sidebar/Market Insight launches follow the active default account
    setToolAccountMap((prev) => {
      const next = { ...prev }
      for (const t of studioTools) {
        if (!pinnedToolAccounts[t.id]) {
          next[t.id] = accountId
        }
      }
      try {
        localStorage.setItem("stockstudio-tool-accounts", JSON.stringify(next))
      } catch { }
      return next
    })
  }
  const pinToolAccountOverride = (toolId: string, accountId: string | null) => {
    setPinnedToolAccounts((prev) => {
      const next = { ...prev }
      if (!accountId) {
        delete next[toolId]
      } else {
        next[toolId] = accountId
      }
      try {
        localStorage.setItem("stockstudio-pinned-tool-accounts", JSON.stringify(next))
      } catch { }
      return next
    })
    const effective = accountId || effectiveDefaultFlowAccountId
    if (effective) {
      assignToolAccount(toolId, effective)
    }
  }
  const refreshLiveSessions = async () => {
    try {
      const sessions = await invoke<
        Array<{ account_id: string; tool_id: string; current_url: string; is_visible: boolean }>
      >("list_google_flow_sessions")
      setLiveSessionIds(sessions.map((s) => s.account_id))
      const byAcc: Record<
        string,
        { account_id: string; tool_id: string; current_url: string; is_visible: boolean }
      > = {}
      for (const s of sessions) {
        byAcc[s.account_id] = s
      }
      setLiveSessionsByAccount(byAcc)
    } catch {
      // ignore when not in Tauri runtime
    }
  }
  const openExternalCheckoutFallback = async (targetUrl?: string) => {
    const url = (targetUrl && targetUrl.trim()) || checkoutSession.url || LICENSE_PURCHASE_URL
    if (!url) return
    await invoke("open_external_url", { url })
    void invoke("close_license_checkout").catch(() => undefined)
  }

  const focusLicenseCheckoutPopup = () => {
    void invoke("focus_license_checkout").catch(() => undefined)
  }

  const openLicensePurchase = async (targetUrl?: string, planTitle?: string) => {
    const url = (targetUrl && targetUrl.trim()) || LICENSE_PURCHASE_URL
    if (!url) return
    try {
      const normalizedUrl = await invoke<string>("open_license_checkout", {
        url,
        planTitle: planTitle || null,
      })
      setCheckoutSession((prev) => ({
        ...prev,
        isOpen: true,
        url: normalizedUrl || url,
        planTitle: planTitle || prev.planTitle || "Lisensi",
      }))
    } catch {
      // Bulletproof fallback: if child WebView2 window creation ever fails on restricted OS setups,
      // gracefully open in default external browser so checkout is never blocked.
      await invoke("open_external_url", { url })
    }
  }
  const handleLaunchTool = async (tool: StudioToolDefinition, explicitAccountId?: string) => {
    setToolNotice(null)
    if (tool.launchMode === "external-browser") {
      try {
        await invoke("open_external_url", { url: tool.url })
        setToolNotice({ text: `${tool.name} opened in your default browser.` })
      } catch (error) {
        setToolNotice({
          text: typeof error === "string" ? error : `Unable to open ${tool.name}.`,
          isError: true,
        })
      }
      return
    }
    const pool = isAioMetadataTool(tool) ? aioCompatibleAccounts : googleFlowAccounts
    const validPinnedId =
      pinnedToolAccounts[tool.id] &&
      pool.some((a) => a.id === pinnedToolAccounts[tool.id])
        ? pinnedToolAccounts[tool.id]
        : null
    const validMappedId =
      toolAccountMap[tool.id] &&
      pool.some((a) => a.id === toolAccountMap[tool.id])
        ? toolAccountMap[tool.id]
        : null
    const preferredId =
      explicitAccountId ??
      validPinnedId ??
      validMappedId ??
      effectiveDefaultFlowAccountId
    const targetAccount =
      pool.find((a) => a.id === preferredId) ??
      (active && pool.some((a) => a.id === active.id) ? active : null) ??
      pool.find((a) => a.favorite) ??
      pool[0] ??
      null
    if (!targetAccount) {
      const neededProv: AccountProviderId = "google-flow"
      setToolNotice({
        text: `Add a Google Flow account first to open ${tool.name}.`,
        isError: true,
      })
      setSelectedAccountProvider(neededProv)
      setView("accounts")
      handleAddAccount(neededProv)
      return
    }
    assignToolAccount(tool.id, targetAccount.id)
    setActive(targetAccount)
    setActiveToolId(tool.id)
    setActiveToolUrl(tool.url)
    setActiveToolName(tool.name)
    setView(`tool:${tool.id}`)
  }
  const syncStudioTools = async (showNotice = false) => {
    setToolsSyncing(true)
    try {
      const remote = await invoke<RemoteStudioToolPayload[]>("fetch_studio_tools")
      const normalized = normalizeRemoteStudioTools(remote)
      setStudioTools(normalized)
      try {
        localStorage.setItem("stockstudio-remote-tools", JSON.stringify(remote))
      } catch { }
      if (showNotice) {
        setToolNotice({
          text: `Synced ${normalized.length} studio tool${normalized.length === 1 ? "" : "s"} from server.`,
        })
      }
    } catch {
      if (showNotice) {
        setToolNotice({
          text: "Could not refresh tools from server; using cached tool list.",
          isError: true,
        })
      }
    } finally {
      setToolsSyncing(false)
    }
  }
  useEffect(() => {
    if (licensed) {
      void syncStudioTools(false)
    }
  }, [licensed])
  useEffect(() => {
    void getVersion()
      .then((ver) => {
        if (ver) setAppVersion(ver)
      })
      .catch(() => { })
  }, [])
  useEffect(() => {
    if (!licensed) return
    let cancelled = false
    const checkSilently = async () => {
      try {
        const update = await check()
        if (!cancelled && update?.available) {
          setAvailableUpdate(update)
        }
      } catch {
        // Silent background check: ignore network/offline errors
      }
    }
    void checkSilently()
    const timer = window.setInterval(() => {
      void checkSilently()
    }, 60 * 60 * 1000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [licensed])
  const toggleSidebarCollapsed = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev
      try {
        localStorage.setItem("stockstudio-sidebar-collapsed", next ? "1" : "0")
      } catch { }
      return next
    })
  }
  const handleDirectUpdateInstall = async () => {
    if (!availableUpdate || updateInstallState === "downloading" || updateInstallState === "installing") {
      return
    }
    setUpdateInstallState("downloading")
    setUpdateProgress(0)
    try {
      await invoke("close_google_flow").catch(() => { })
      let downloaded = 0
      let total = 0
      await availableUpdate.downloadAndInstall((event) => {
        if (event.event === "Started") {
          total = event.data.contentLength ?? 0
          downloaded = 0
          setUpdateProgress(0)
        } else if (event.event === "Progress") {
          downloaded += event.data.chunkLength
          if (total > 0) {
            setUpdateProgress(Math.min(100, Math.round((downloaded / total) * 100)))
          }
        } else if (event.event === "Finished") {
          setUpdateProgress(100)
          setUpdateInstallState("installing")
        }
      })
      setUpdateInstallState("installing")
      await relaunch()
    } catch {
      setUpdateInstallState("error")
      setToolNotice({
        text: "Auto-update failed. Please check your internet connection and try again.",
        isError: true,
      })
    }
  }
  const openToolWorkspace = (tool: StudioToolDefinition, explicitAccountId?: string) => {
    const pool = isAioMetadataTool(tool) ? aioCompatibleAccounts : googleFlowAccounts
    const validMappedId =
      toolAccountMap[tool.id] &&
      pool.some((a) => a.id === toolAccountMap[tool.id])
        ? toolAccountMap[tool.id]
        : null
    const validPinnedId =
      pinnedToolAccounts[tool.id] &&
      pool.some((a) => a.id === pinnedToolAccounts[tool.id])
        ? pinnedToolAccounts[tool.id]
        : null
    const preferredId =
      explicitAccountId ??
      validMappedId ??
      validPinnedId ??
      effectiveDefaultFlowAccountId
    const targetAccount =
      pool.find((a) => a.id === preferredId) ??
      (active && pool.some((a) => a.id === active.id) ? active : null) ??
      pool.find((a) => a.favorite) ??
      pool[0] ??
      null
    if (targetAccount) {
      assignToolAccount(tool.id, targetAccount.id)
      setActive(targetAccount)
    }
    setActiveToolId(tool.id)
    setActiveToolUrl(tool.url)
    setActiveToolName(tool.name)
    setView(`tool:${tool.id}`)
  }
  const handleSidebarNavigate = (nextView: string, closeActiveWebview = false) => {
    void invoke("close_tutorial_video").catch(() => undefined)
    if (closeActiveWebview) {
      void invoke("close_google_flow")
    }
    if (marketBrowserOpen) {
      void invoke("close_market_browser").catch(() => undefined)
      setMarketBrowserOpen(false)
      setMarketBrowserCloseSeq((n) => n + 1)
    }
    setFullView(false)
    setNavigatorOpen(false)
    if (nextView === "accounts") {
      setSelectedAccountProvider(null)
      setQuery("")
    }
    if (nextView === "market-insight") {
      setSelectedMarketAgencyId(null)
    }
    if (nextView.startsWith("tool:")) {
      const toolId = nextView.slice(5)
      const matched = studioTools.find((t) => t.id === toolId)
      if (matched) {
        openToolWorkspace(matched)
        return
      }
    }
    setView(nextView)
  }
  if (licenseChecking && !licensed)
    return <div className="gate"><div className="gate-card"><Brand /><h1>Checking your license</h1><p>Connecting securely to StockStudio Pro License Server…</p></div></div>
  if (!licensed && licenseRecoveryKind && licenseState)
    return (
      <div className="gate">
        <div className="gate-card">
          <Brand />
          <h1>
            {licenseRecoveryKind === "config"
              ? "License configuration required"
              : "Unable to verify license"}
          </h1>
          <p>
            {licenseRecoveryKind === "config"
              ? "Your license is already activated on this device, but StockStudio Pro is missing its license verification configuration."
              : "Your license is activated on this device, but StockStudio Pro could not reach the license server to refresh your session."}
          </p>
          {licenseError && <p className="dialog-error">{licenseError}</p>}
          <button
            className="primary wide"
            disabled={licenseChecking}
            onClick={() => void restoreLicenseSession()}
          >
            {licenseChecking ? "Retrying…" : "Retry Validation"}
          </button>
          <div className="link">
            <button
              type="button"
              className="secondary wide"
              onClick={() => setLicenseRecoveryKind(null)}
            >
              Enter a different license key
            </button>
          </div>
          <small style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6 }}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
              <path d="M7 11V7a5 5 0 0 1 10 0v4" />
            </svg>
            <span>Your saved license credentials remain intact on this device.</span>
          </small>
        </div>
      </div>
    )
  if (!licensed)
    return (
      <div className="gate">
        <div className="gate-card gate-card--onboarding">
          <Brand />
          <h1>Aktifkan StockStudio Pro</h1>
          <p>Masukkan License Key, klaim Trial Gratis 7 Hari (1x), atau beli lisensi resmi via Lynk.id.</p>

          <div className="gate-tabs" role="tablist" aria-label="Metode Aktivasi">
            <button
              type="button"
              role="tab"
              aria-selected={gateTab === "activate"}
              className={`gate-tab ${gateTab === "activate" ? "is-active" : ""}`}
              onClick={() => {
                setLicenseError("")
                setGateTab("activate")
              }}
            >
              License Key
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={gateTab === "plans"}
              className={`gate-tab ${gateTab === "plans" ? "is-active" : ""}`}
              onClick={() => {
                setLicenseError("")
                setGateTab("plans")
              }}
            >
              Paket &amp; Harga
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={gateTab === "claim"}
              className={`gate-tab ${gateTab === "claim" ? "is-active" : ""}`}
              onClick={() => {
                setLicenseError("")
                setGateTab("claim")
              }}
            >
              Klaim Lynk.id
            </button>
          </div>

          {gateTab === "activate" && (
            <div className="gate-panel">
              <input
                autoFocus
                value={key}
                onChange={(e) => setKey(e.target.value)}
                placeholder="SSPRO-XXXX-XXXX-XXXX-XXXX"
                onKeyDown={(e) => e.key === "Enter" && void activateLicense()}
              />
              <button
                type="button"
                className="primary wide"
                disabled={licenseChecking || trialBusy}
                onClick={() => void activateLicense()}
              >
                {licenseChecking ? "Mengaktifkan…" : "Activate StockStudio Pro →"}
              </button>

              <div className="gate-divider">Baru pertama kali?</div>

              <button
                type="button"
                className="btn-trial"
                disabled={trialBusy || licenseChecking}
                onClick={() => void claimFreeTrial()}
              >
                <span className="btn-trial-badge">Gratis</span>
                <span>{trialBusy ? "Mengaktifkan Trial…" : "Coba Gratis 7 Hari — Full Fitur"}</span>
              </button>
              <p className="trial-note">
                Berlaku 1x per perangkat (Full Fitur 100% selama 7 hari, otomatis terkunci setelah masa trial berakhir).
              </p>
            </div>
          )}

          {gateTab === "plans" && (
            <div className="gate-plans-stack">
              {checkoutSession.isOpen && (
                <div className="checkout-live-bar is-compact">
                  <div className="checkout-live-info">
                    <span className="checkout-live-dot" aria-hidden="true" />
                    <span>
                      Checkout <strong>{checkoutSession.planTitle || "Lisensi"}</strong> sedang aktif
                    </span>
                  </div>
                  <div className="checkout-live-actions">
                    <button
                      type="button"
                      className="checkout-bar-btn"
                      onClick={focusLicenseCheckoutPopup}
                    >
                      Tampilkan
                    </button>
                    <button
                      type="button"
                      className="checkout-bar-btn is-subtle"
                      onClick={() => void openExternalCheckoutFallback(checkoutSession.url)}
                      title="Buka halaman checkout di browser default (Chrome/Edge)"
                    >
                      Browser Luar
                    </button>
                  </div>
                </div>
              )}
              {plans.map((plan) => (
                <div
                  key={plan.id}
                  className={`gate-plan-row ${plan.featured ? "is-featured" : ""}`}
                >
                  <div className="gate-plan-main">
                    <div className="gate-plan-head">
                      <span className="gate-plan-title">{plan.name}</span>
                      {plan.badgePrimary && (
                        <span className="plan-pill-best">{plan.badgePrimary}</span>
                      )}
                      {plan.badgeSecondary && (
                        <span className="plan-pill-once">{plan.badgeSecondary}</span>
                      )}
                    </div>
                    <div className="gate-plan-meta">
                      {plan.monthlyEquivalent} · {plan.deviceQuota}
                    </div>
                    {plan.decoyCallout && (
                      <div className="gate-plan-decoy">{plan.decoyCallout}</div>
                    )}
                  </div>
                  <div className="gate-plan-right">
                    <div className="gate-plan-price-line">
                      {plan.originalPrice && (
                        <span className="gate-plan-strike">{plan.originalPrice}</span>
                      )}
                      <span className="gate-plan-price">{plan.price}</span>
                    </div>
                    <button
                      type="button"
                      className={
                        plan.featured
                          ? "btn-brand-orange btn-compact"
                          : "btn-plan-outline"
                      }
                      onClick={() => void openLicensePurchase(plan.checkoutUrl, plan.name)}
                    >
                      {plan.ctaLabel}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {gateTab === "claim" && (
            <div className="gate-panel">
              <input
                type="email"
                value={claimEmail}
                onChange={(e) => setClaimEmail(e.target.value)}
                placeholder="Email pembelian di Lynk.id"
              />
              <input
                value={claimRefId}
                onChange={(e) => setClaimRefId(e.target.value)}
                placeholder="Ref ID Transaksi Lynk.id (contoh: 13f8d23b...)"
                onKeyDown={(e) => e.key === "Enter" && void claimLynkOrder()}
              />
              <button
                type="button"
                className="btn-brand-orange wide"
                disabled={claimBusy}
                onClick={() => void claimLynkOrder()}
              >
                {claimBusy ? "Memverifikasi Pesanan…" : "Klaim & Aktifkan Lisensi →"}
              </button>
              <p className="trial-note">
                Gunakan fitur ini jika email lisensi otomatis masuk ke folder Spam. Ref ID terdapat pada bukti bayar Lynk.id Anda.
              </p>
            </div>
          )}

          {licenseError && <p className="dialog-error">{licenseError}</p>}

          <small className="gate-footer-note" style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 6 }}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
              <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
              <path d="M7 11V7a5 5 0 0 1 10 0v4" />
            </svg>
            <span>Pembayaran via Lynk.id terhubung otomatis 24 jam ke server lisensi StockStudio Pro.</span>
          </small>
        </div>
      </div>
    )
  if (view.startsWith("tool:")) {
    const currentToolId = view.slice(5)
    const currentTool = studioTools.find((t) => t.id === currentToolId) ?? null
    if (currentTool) {
      const toolPool = isAioMetadataTool(currentTool)
        ? aioCompatibleAccounts
        : googleFlowAccounts
      const validMappedId =
        toolAccountMap[currentTool.id] &&
        toolPool.some((a) => a.id === toolAccountMap[currentTool.id])
          ? toolAccountMap[currentTool.id]
          : null
      const validPinnedId =
        pinnedToolAccounts[currentTool.id] &&
        toolPool.some((a) => a.id === pinnedToolAccounts[currentTool.id])
          ? pinnedToolAccounts[currentTool.id]
          : null
      const preferredAccountId =
        validMappedId ?? validPinnedId ?? effectiveDefaultFlowAccountId
      const selectedToolAccount =
        toolPool.find((a) => a.id === preferredAccountId) ??
        (active && toolPool.some((a) => a.id === active.id) ? active : null) ??
        toolPool.find((a) => a.favorite) ??
        toolPool[0] ??
        null
      const toolLiveSession = selectedToolAccount
        ? liveSessionsByAccount[selectedToolAccount.id] ?? null
        : null
      const displayTitle =
        currentTool.id === "background"
          ? "Background Studio"
          : currentTool.id === "mascot"
            ? "Mascot Studio"
            : currentTool.id === "pattern"
              ? "Pattern Studio"
              : currentTool.name
      return (
        <div className={`app ${fullView ? "full" : ""}`}>
          {!fullView && (
            <Sidebar
              view={view}
              setView={(nextView: string) => handleSidebarNavigate(nextView, true)}
              profile={profile}
              licenseState={licenseState}
              activeDownloadsCount={activeDownloadsCount}
              studioTools={studioTools}
              appVersion={appVersion}
              collapsed={sidebarCollapsed}
              onToggleCollapse={toggleSidebarCollapsed}
              availableUpdate={availableUpdate}
              updateInstallState={updateInstallState}
              updateProgress={updateProgress}
              onInstallUpdate={() => void handleDirectUpdateInstall()}
            />
          )}
          <main className="content flow-content">
            {selectedToolAccount ? (
              <FlowShell
                account={selectedToolAccount}
                accounts={toolPool}
                liveSessionIds={liveSessionIds}
                toolId={currentTool.id}
                targetUrl={currentTool.url}
                toolName={displayTitle}
                isBackgroundStudio={currentTool.id === "background"}
                studioBadgeLabel={displayTitle.toUpperCase()}
                hasExistingBgSession={
                  currentTool.id === "background" &&
                  Boolean(toolLiveSession) &&
                  toolLiveSession?.tool_id === currentTool.id
                }
                hasExistingToolSession={
                  Boolean(toolLiveSession) && toolLiveSession?.tool_id === currentTool.id
                }
                fullView={fullView}
                navigatorOpen={navigatorOpen}
                onToggleFullView={() => {
                  setNavigatorOpen(false)
                  setFullView((current) => !current)
                }}
                onToggleNavigator={() => setNavigatorOpen((current) => !current)}
                onSelectAccount={(account) => {
                  setNavigatorOpen(false)
                  assignToolAccount(currentTool.id, account.id)
                  if (pinnedToolAccounts[currentTool.id]) {
                    pinToolAccountOverride(currentTool.id, account.id)
                  }
                  setActive(account)
                }}
                onAddAccount={() => {
                  void invoke("close_google_flow")
                  setFullView(false)
                  setNavigatorOpen(false)
                  setSelectedAccountProvider("google-flow")
                  setView("accounts")
                  handleAddAccount("google-flow")
                }}
                activeDownloadsCount={activeDownloadsCount}
                onOpenDownloads={() => {
                  void invoke("close_google_flow")
                  setFullView(false)
                  setNavigatorOpen(false)
                  setView("downloads")
                }}
                onSessionUpdated={() => void refreshLiveSessions()}
                onBack={() => {
                  void invoke("close_google_flow")
                  setFullView(false)
                  setNavigatorOpen(false)
                  setView("asset-creator")
                  void refreshLiveSessions()
                }}
              />
            ) : (
              <div className="bg-empty-workspace">
                <div className="eyebrow">STOCKSTUDIO PRO / {displayTitle.toUpperCase()}</div>
                <h1>{displayTitle}</h1>
                <p>
                  Add at least one Google Flow account to launch {displayTitle} in an
                  isolated WebView2 session inside StockStudio Pro.
                </p>
                <div className="dialog-actions">
                  <button className="secondary" onClick={() => setView("asset-creator")}>
                    ‹ Back
                  </button>
                  <button
                    className="primary"
                    onClick={() => {
                      setSelectedAccountProvider("google-flow")
                      setView("accounts")
                      handleAddAccount("google-flow")
                    }}
                  >
                    ＋ Add Google Flow Account
                  </button>
                </div>
              </div>
            )}
          </main>
        </div>
      )
    }
  }
  if (view === "flow" && active) {
    const activeProvId = normalizeAccountProvider(active.provider)
    const peerAccounts = accounts.filter(
      (a) => normalizeAccountProvider(a.provider) === activeProvId
    )
    return (
      <div className={`app ${fullView ? "full" : ""}`}>
        {!fullView && (
          <Sidebar
            view="flow"
            setView={(nextView: string) => handleSidebarNavigate(nextView, true)}
            profile={profile}
            licenseState={licenseState}
            activeDownloadsCount={activeDownloadsCount}
            studioTools={studioTools}
            appVersion={appVersion}
            collapsed={sidebarCollapsed}
            onToggleCollapse={toggleSidebarCollapsed}
            availableUpdate={availableUpdate}
            updateInstallState={updateInstallState}
            updateProgress={updateProgress}
            onInstallUpdate={() => void handleDirectUpdateInstall()}
          />
        )}
        <main className="content flow-content">
          <FlowShell
            account={active}
            accounts={peerAccounts}
            liveSessionIds={liveSessionIds}
            toolId={activeToolId}
            targetUrl={activeToolUrl}
            toolName={activeToolName}
            fullView={fullView}
            navigatorOpen={navigatorOpen}
            onToggleFullView={() => {
              setNavigatorOpen(false)
              setFullView((current) => !current)
            }}
            onToggleNavigator={() => setNavigatorOpen((current) => !current)}
            onSelectAccount={(candidate) => {
              setNavigatorOpen(false)
              const candProv = normalizeAccountProvider(candidate.provider)
              const candMeta = getAccountProviderMeta(candProv)
              if (candProv === "google-flow") {
                if (activeToolId && !activeToolId.startsWith("provider-")) {
                  assignToolAccount(activeToolId, candidate.id)
                } else {
                  setActiveToolId(null)
                  setActiveToolUrl(null)
                  setActiveToolName(null)
                }
              } else {
                setActiveToolId(`provider-${candProv}`)
                setActiveToolUrl(candMeta.url)
                setActiveToolName(candMeta.name)
              }
              if (candidate.id !== active.id) setActive(candidate)
            }}
            onAddAccount={() => {
              void invoke("close_google_flow")
              setFullView(false)
              setNavigatorOpen(false)
              setSelectedAccountProvider(activeProvId)
              setView("accounts")
              handleAddAccount(activeProvId)
            }}
            activeDownloadsCount={activeDownloadsCount}
            onOpenDownloads={() => {
              void invoke("close_google_flow")
              setFullView(false)
              setNavigatorOpen(false)
              setView("downloads")
            }}
            onSessionUpdated={() => void refreshLiveSessions()}
            motionBridgeActive={motionBridgeActive}
            onReturnToMotionStudio={async () => {
              try {
                await invoke("close_google_flow")
              } catch {
                // ignore: still return to Motion Studio
              }
              window.focus()
              setFullView(false)
              setNavigatorOpen(false)
              setActiveToolId(null)
              setActiveToolUrl(null)
              setActiveToolName(null)
              setMotionBridgeActive(false)
              setView("motion-studio")
              void refreshLiveSessions()
            }}
            onBack={() => {
              void invoke("close_google_flow")
              setFullView(false)
              setNavigatorOpen(false)
              setActiveToolId(null)
              setActiveToolUrl(null)
              setActiveToolName(null)
              if (motionBridgeActive) {
                setMotionBridgeActive(false)
                setView("motion-studio")
              } else {
                setSelectedAccountProvider(activeProvId)
                setView("accounts")
              }
              void refreshLiveSessions()
            }}
          />
        </main>
      </div>
    )
  }
  return (
    <div className="app">
      <Sidebar
        view={view}
        setView={(nextView: string) => handleSidebarNavigate(nextView, false)}
        profile={profile}
        licenseState={licenseState}
        activeDownloadsCount={activeDownloadsCount}
        studioTools={studioTools}
        appVersion={appVersion}
        collapsed={sidebarCollapsed}
        onToggleCollapse={toggleSidebarCollapsed}
        availableUpdate={availableUpdate}
        updateInstallState={updateInstallState}
        updateProgress={updateProgress}
        onInstallUpdate={() => void handleDirectUpdateInstall()}
      />
      <main
        className={`content ${
          view === "market-insight" && marketBrowserOpen
            ? "flow-content"
            : view === "metadata" ||
                view === "motion-studio" ||
                view === "upscaler" ||
                view === "remove-bg" ||
                view === "auto-trace" ||
                view === "converter"
              ? "is-fill"
              : ""
        }`}
      >
        {!(view === "market-insight" && marketBrowserOpen) && (
        <header>
          <div>
            <div className="eyebrow">
              STOCKSTUDIO PRO /{" "}
              {view === "settings"
                ? "PROFILE"
                : view === "asset-creator"
                  ? "ASSET CREATOR"
                  : view === "motion-studio"
                    ? "MOTION STUDIO"
                    : view === "mastering" ||
                      view === "converter" ||
                      view === "auto-trace" ||
                      view === "upscaler" ||
                      view === "remove-bg"
                      ? "MASTERING"
                      : view === "accounts"
                        ? selectedAccountProvider
                          ? `ACCOUNTS / ${getAccountProviderMeta(selectedAccountProvider).name.toUpperCase()}`
                          : "ACCOUNTS"
                        : view === "market-insight"
                          ? selectedMarketAgencyId
                            ? `MARKET INSIGHT / ${(
                              marketCatalog?.agencies.find((a) => a.id === selectedMarketAgencyId)
                                ?.name || selectedMarketAgencyId
                            ).toUpperCase()}`
                            : "MARKET INSIGHT"
                          : view === "metadata"
                            ? `METADATA / ${metadataTab.toUpperCase()}`
                            : view.toUpperCase()}
            </div>
            <h1>
              {view === "settings"
                ? "Profile"
                : view === "downloads"
                  ? "Downloads"
                  : view === "market-insight"
                    ? marketCatalog?.agencies.find((a) => a.id === selectedMarketAgencyId)?.name ||
                    "Market Insight"
                    : view === "metadata"
                      ? "Metadata"
                      : view === "asset-creator"
                        ? "Asset Creator"
                        : view === "motion-studio"
                          ? "Motion Studio"
                          : view === "mastering"
                            ? "Mastering"
                            : view === "converter"
                              ? "Vector Optimizer"
                              : view === "auto-trace"
                                ? "Auto-Trace"
                                : view === "upscaler"
                                  ? "AI Image Upscaler"
                                  : view === "remove-bg"
                                    ? "Remove Background"
                                    : view === "license"
                                      ? "License"
                                      : selectedAccountProvider
                                        ? getAccountProviderMeta(selectedAccountProvider).name
                                        : "Accounts"}
            </h1>
            <p>
              {view === "settings"
                ? "Manage your local profile, check application updates, and explore the StockStudio Pro workflow."
                : view === "downloads"
                  ? "Track active and completed downloads and reveal saved files in Windows Explorer."
                  : view === "market-insight"
                    ? selectedMarketAgencyId
                      ? MI_TEXT[marketLang].headerSubtitleStage2
                      : MI_TEXT[marketLang].headerSubtitleStage1
                    : view === "metadata"
                      ? "AI-powered titles, descriptions, keywords, EXIF embedding, and 6-agency CSV exports."
                      : view === "asset-creator"
                        ? "Generate stock photos, backgrounds, isolated elements, 3D illustrations, and posters directly in Google Flow."
                        : view === "motion-studio"
                          ? "Code-to-Video motion graphics studio — frame-by-frame review, visual revision notes, and 4K export."
                          : view === "mastering"
                            ? "Upscale images, remove backgrounds, auto-trace images, and optimize vectors for microstock."
                            : view === "converter"
                              ? "Clean, optimize, and export SVG files to microstock-ready EPS."
                              : view === "auto-trace"
                                ? "Trace raster images (.png, .jpg, .webp) into smooth, microstock-ready EPS vectors."
                                : view === "upscaler"
                                  ? "Upscale images to microstock resolution (min 3000 px)."
                                  : view === "remove-bg"
                                    ? "Isolate subjects cleanly with transparent PNG output and halo-free edges."
                                    : view === "license"
                                      ? "Choose the StockStudio Pro license that fits your needs."
                                      : selectedAccountProvider
                                        ? `Open, reorder, and manage unlimited isolated ${getAccountProviderMeta(selectedAccountProvider).name} accounts.`
                                        : "Choose an AI platform to manage unlimited isolated multi-account sessions."}
            </p>
          </div>
          {view === "accounts" && !selectedAccountProvider && (
            <div className="header-actions">
              <button
                type="button"
                className="secondary header-downloads-btn"
                title="Download History"
                aria-label="Download History"
                onClick={() => setView("downloads")}
              >
                ↓{activeDownloadsCount > 0 ? ` ${activeDownloadsCount}` : ""}
              </button>
            </div>
          )}
          {(view === "license" || view === "settings") && (
            <div className="mastering-nav-bar" role="tablist" aria-label="License and profile sections">
              <button
                type="button"
                role="tab"
                aria-selected={view === "license"}
                className={`mastering-tab ${view === "license" ? "is-active" : ""}`}
                onClick={() => setView("license")}
              >
                <SidebarIcon name="license" />
                <span>License</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={view === "settings"}
                className={`mastering-tab ${view === "settings" ? "is-active" : ""}`}
                onClick={() => setView("settings")}
              >
                <SidebarIcon name="user" />
                <span>Profile</span>
              </button>
            </div>
          )}
          {view === "accounts" && selectedAccountProvider && (
            <div className="mastering-nav-bar" role="tablist" aria-label="Account providers">
              <button
                type="button"
                className="mastering-back-btn"
                onClick={() => {
                  setSelectedAccountProvider(null)
                  setQuery("")
                }}
                title="Back to all providers"
              >
                ‹ All
              </button>
              {ACCOUNT_PROVIDERS.map((prov) => {
                const count = accounts.filter(
                  (a) => normalizeAccountProvider(a.provider) === prov.id
                ).length
                const hasLive = accounts.some(
                  (a) =>
                    normalizeAccountProvider(a.provider) === prov.id &&
                    liveSessionIds.includes(a.id)
                )
                return (
                  <button
                    key={prov.id}
                    type="button"
                    role="tab"
                    aria-selected={selectedAccountProvider === prov.id}
                    className={`mastering-tab ${selectedAccountProvider === prov.id ? "is-active" : ""
                      }`}
                    onClick={() => {
                      setSelectedAccountProvider(prov.id)
                      setQuery("")
                    }}
                  >
                    <ProviderBrandLogo provider={prov.id} size={16} />
                    <span>{prov.shortName}</span>
                    <span className="mastering-tab-count">({count})</span>
                    {hasLive && <span className="mastering-tab-dot" />}
                  </button>
                )
              })}
            </div>
          )}
          {view === "market-insight" && !selectedMarketAgencyId && (
            <div className="header-actions" style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
              <MarketLangSwitch lang={marketLang} onChange={handleMarketLangChange} />
              <button
                type="button"
                className="secondary sync-tools-btn"
                disabled={marketSyncing}
                onClick={() => setMarketRefreshSeq((n) => n + 1)}
                title={MI_TEXT[marketLang].syncDataTitle}
              >
                <svg
                  className={`flow-icon-svg ${marketSyncing ? "is-spinning" : ""}`}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                  <path d="M3 3v5h5" />
                  <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
                  <path d="M16 16h5v5" />
                </svg>
                <span>
                  {marketSyncing
                    ? MI_TEXT[marketLang].syncing
                    : MI_TEXT[marketLang].syncData}
                </span>
              </button>
            </div>
          )}
          {view === "market-insight" &&
            selectedMarketAgencyId &&
            marketCatalog &&
            marketCatalog.agencies.length > 0 && (
              <div className="mastering-nav-bar" role="tablist" aria-label="Market Insight agencies">
                <button
                  type="button"
                  className="mastering-back-btn"
                  onClick={() => setSelectedMarketAgencyId(null)}
                  title={MI_TEXT[marketLang].backAllAgenciesTitle}
                >
                  {MI_TEXT[marketLang].backAllAgencies}
                </button>
                {marketCatalog.agencies.map((ag) => (
                  <button
                    key={ag.id}
                    type="button"
                    role="tab"
                    aria-selected={selectedMarketAgencyId === ag.id}
                    className={`mastering-tab ${selectedMarketAgencyId === ag.id ? "is-active" : ""
                      }`}
                    onClick={() => setSelectedMarketAgencyId(ag.id)}
                  >
                    {ag.logo_data_url ? (
                      <img src={ag.logo_data_url} alt="" className="mi-tab-logo" />
                    ) : (
                      <span className="mi-tab-monogram">
                        {ag.name.slice(0, 2).toUpperCase()}
                      </span>
                    )}
                    <span>{ag.name}</span>
                  </button>
                ))}
              </div>
            )}
          {view === "asset-creator" && (
            <div className="header-actions ac-header-actions">
              {googleFlowAccounts.length > 0 ? (
                <label className="ac-top-account-bar" title="Default Google Flow account for Asset Creator">
                  <ProviderBrandLogo provider="google-flow" size={16} />
                  <span
                    className={`ac-top-account-dot ${liveSessionIds.includes(effectiveDefaultFlowAccountId) ? "is-live" : ""
                      }`}
                    aria-hidden="true"
                  />
                  <select
                    className="ac-top-account-select"
                    aria-label="Default Google Flow account"
                    value={effectiveDefaultFlowAccountId}
                    onChange={(e) => selectDefaultFlowAccount(e.target.value)}
                  >
                    {googleFlowAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.name}
                        {liveSessionIds.includes(acc.id) ? " · Live" : ""}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <button
                  type="button"
                  className="secondary ac-add-account-btn"
                  onClick={() => {
                    setSelectedAccountProvider("google-flow")
                    setView("accounts")
                    handleAddAccount("google-flow")
                  }}
                >
                  + Add Flow Account
                </button>
              )}
              <button
                type="button"
                className="secondary sync-tools-btn"
                disabled={toolsSyncing}
                onClick={() => void syncStudioTools(true)}
                title="Refresh Asset Creator tools from server"
              >
                <svg
                  className={`flow-icon-svg ${toolsSyncing ? "is-spinning" : ""}`}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                  <path d="M3 3v5h5" />
                  <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
                  <path d="M16 16h5v5" />
                </svg>
                <span>{toolsSyncing ? "Syncing…" : "Sync Tools"}</span>
              </button>
            </div>
          )}
          {view === "metadata" && (
            <div className="mastering-nav-bar" role="tablist" aria-label="Metadata views">
              {(
                [
                  { id: "workspace", label: "Workspace" },
                  { id: "results", label: "Results" },
                  { id: "logs", label: "Logs" },
                  { id: "settings", label: "Settings" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={metadataTab === tab.id}
                  className={`mastering-tab ${metadataTab === tab.id ? "is-active" : ""}`}
                  onClick={() => setMetadataTab(tab.id)}
                >
                  <span>{tab.label}</span>
                  {tab.id === "workspace" && metadataStore.isRunning && (
                    <span className="mastering-tab-dot" />
                  )}
                  {tab.id === "results" && metadataStore.jobs.length > 0 && (
                    <span className="mastering-tab-count">({metadataStore.jobs.length})</span>
                  )}
                </button>
              ))}
            </div>
          )}
          {(view === "upscaler" ||
            view === "remove-bg" ||
            view === "auto-trace" ||
            view === "converter") && (
              <div className="mastering-nav-bar" role="tablist" aria-label="Mastering tools">
                <button
                  type="button"
                  className="mastering-back-btn"
                  onClick={() => setView("mastering")}
                  title="Back to Mastering overview"
                >
                  ‹ All
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={view === "upscaler"}
                  className={`mastering-tab ${view === "upscaler" ? "is-active" : ""}`}
                  onClick={() => setView("upscaler")}
                >
                  <span>Upscaler</span>
                  {toolJobs.upscaler.running && <span className="mastering-tab-dot" />}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={view === "remove-bg"}
                  className={`mastering-tab ${view === "remove-bg" ? "is-active" : ""}`}
                  onClick={() => setView("remove-bg")}
                >
                  <span>Remove BG</span>
                  {toolJobs.bgRemover.running && <span className="mastering-tab-dot" />}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={view === "auto-trace"}
                  className={`mastering-tab ${view === "auto-trace" ? "is-active" : ""}`}
                  onClick={() => setView("auto-trace")}
                >
                  <span>Auto-Trace</span>
                  {toolJobs.autoTrace.running && <span className="mastering-tab-dot" />}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={view === "converter"}
                  className={`mastering-tab ${view === "converter" ? "is-active" : ""}`}
                  onClick={() => setView("converter")}
                >
                  <span>Vector Optimizer</span>
                  {toolJobs.converter.running && <span className="mastering-tab-dot" />}
                </button>
              </div>
            )}
        </header>
        )}
        {toolNotice && (
          <div className={`notice-banner ${toolNotice.isError ? "is-error" : ""}`} role="status">
            <span>{toolNotice.text}</span>
            <button className="secondary" onClick={() => setToolNotice(null)}>
              Dismiss
            </button>
          </div>
        )}
        {view === "settings" ? (
          <Settings
            profile={profile}
            appVersion={appVersion}
            onAvatarChange={updateProfileAvatar}
            onNavigate={(targetView) => handleSidebarNavigate(targetView, true)}
          />
        ) : view === "downloads" ? (
          <DownloadsPanel
            downloads={downloads}
            accountNameById={accountNameById}
            onUpdated={setDownloads}
          />
        ) : view === "market-insight" ? (
          <MarketInsightPanel
            selectedAgencyId={selectedMarketAgencyId}
            onSelectAgency={(agId) => {
              if (marketBrowserOpen) {
                void invoke("close_market_browser").catch(() => undefined)
                setMarketBrowserOpen(false)
              }
              setSelectedMarketAgencyId(agId)
            }}
            onCatalogLoaded={(cat, loading) => {
              if (cat) setMarketCatalog(cat)
              setMarketSyncing(loading)
            }}
            refreshSignal={marketRefreshSeq}
            onBrowserOpenChange={setMarketBrowserOpen}
            closeBrowserSignal={marketBrowserCloseSeq}
            lang={marketLang}
            onChangeLang={handleMarketLangChange}
          />
        ) : view === "asset-creator" ? (
          <AssetCreatorGrid
            tools={assetCreatorTools}
            accounts={googleFlowAccounts}
            defaultAccountId={effectiveDefaultFlowAccountId}
            pinnedToolAccounts={pinnedToolAccounts}
            liveSessionIds={liveSessionIds}
            onPinToolAccount={pinToolAccountOverride}
            onLaunch={(tool, accountId) => void handleLaunchTool(tool, accountId)}
          />
        ) : view === "motion-studio" ? (
          <MotionStudioPanel
            lang={marketLang}
            onChangeLang={handleMarketLangChange}
            webAiAccounts={motionWebAccounts}
            onOpenWebAiAccount={(accountId) => {
              const target = accounts.find((a) => a.id === accountId)
              if (!target) return
              setMotionBridgeActive(true)
              openAccountSession(target)
            }}
            onAddWebAiAccount={() => {
              setSelectedAccountProvider("gemini")
              setView("accounts")
              handleAddAccount("gemini")
            }}
          />
        ) : view === "mastering" ? (
          <MasteringGrid
            jobs={toolJobs}
            onOpenTool={(target) => setView(target)}
          />
        ) : view === "converter" ? (
          <ConverterPanel />
        ) : view === "auto-trace" ? (
          <AutoTracePanel />
        ) : view === "upscaler" ? (
          <UpscalerPanel />
        ) : view === "remove-bg" ? (
          <BgRemoverPanel />
        ) : view === "metadata" ? (
          <MetadataPanel activeTab={metadataTab} onChangeTab={setMetadataTab} />
        ) : view === "license" ? (
          <LicensePage
            licenseState={licenseState}
            claimedKeyNotice={claimedLicenseKeyNotice}
            checkoutSession={checkoutSession}
            onDismissClaimedKey={() => setClaimedLicenseKeyNotice("")}
            onBuy={(checkoutUrl, planTitle) => void openLicensePurchase(checkoutUrl, planTitle)}
            onFocusCheckout={focusLicenseCheckoutPopup}
            onOpenExternalCheckout={(checkoutUrl) => void openExternalCheckoutFallback(checkoutUrl)}
            onActivatedNewLicense={(nextState, issuedKey) => {
              setLicenseState(nextState)
              if (issuedKey) setClaimedLicenseKeyNotice(issuedKey)
              void invoke("close_license_checkout").catch(() => undefined)
            }}
            onDeactivate={() => void deactivateCurrentDevice()}
          />
        ) : !selectedAccountProvider ? (
          <AccountProvidersGrid
            accounts={accounts}
            liveSessionIds={liveSessionIds}
            onSelectProvider={(prov) => {
              setSelectedAccountProvider(prov)
              setQuery("")
            }}
          />
        ) : (
          <>
            <div className="provider-subtoolbar">
              <div className="provider-subtoolbar-left">
                <ProviderBrandLogo provider={selectedAccountProvider} size={28} />
                <span className="provider-subtoolbar-title">
                  {activeProviderAccounts.length}{" "}
                  {activeProviderAccounts.length === 1 ? "Account" : "Accounts"}
                </span>
              </div>
              <div className="header-actions">
                <div className="search">
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                    style={{ flexShrink: 0, opacity: 0.65 }}
                  >
                    <circle cx="11" cy="11" r="8" />
                    <path d="m21 21-4.3-4.3" />
                  </svg>
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={`Search ${getAccountProviderMeta(selectedAccountProvider).name} accounts...`}
                  />
                </div>
                <button
                  type="button"
                  className="secondary header-downloads-btn"
                  title="Download History"
                  aria-label="Download History"
                  onClick={() => setView("downloads")}
                >
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M12 3v12" />
                    <path d="m7 10 5 5 5-5" />
                    <path d="M5 20h14" />
                  </svg>
                  {activeDownloadsCount > 0 ? <span>{activeDownloadsCount}</span> : null}
                </button>
                <button
                  className="primary"
                  onClick={() => handleAddAccount(selectedAccountProvider)}
                >
                  + Add {getAccountProviderMeta(selectedAccountProvider).name} Account
                </button>
              </div>
            </div>
            <div className="acc-items-grid">
              {displayed.map((a, idx) => (
                <Card
                  key={a.id}
                  a={a}
                  index={idx}
                  isLive={liveSessionIds.includes(a.id)}
                  menuOpen={menu === a.id}
                  onMenu={() => setMenu(menu === a.id ? null : a.id)}
                  onOpen={() => openAccountSession(a)}
                  onDelete={() => handleDelete(a)}
                  onRename={() => handleRename(a)}
                  dragEnabled={view === "accounts" && !query.trim()}
                  isDragging={draggingId === a.id}
                  isDropTarget={dragTargetId === a.id}
                  onPointerDown={(event) => beginPointerDrag(a.id, event)}
                />
              ))}
              {view === "accounts" && (
                <AddAccountCard
                  providerName={getAccountProviderMeta(selectedAccountProvider).name}
                  onAdd={() => handleAddAccount(selectedAccountProvider)}
                />
              )}
            </div>
            {draggingId && (
              <DragPreview
                account={accounts.find((a) => a.id === draggingId) || null}
                point={dragPoint}
                offset={dragOffset}
              />
            )}
          </>
        )}
        {dialog && (
          <div className="overlay">
            <div className="dialog">
              <h2>Delete {dialog.name}?</h2>
              <p>
                This removes the {getAccountProviderMeta(dialog.provider).name} account
                card and its local WebView profile from StockStudio Pro. Your cloud
                account itself is not affected.
              </p>
              <div className="dialog-actions">
                <button className="secondary" onClick={() => setDialog(null)}>
                  Cancel
                </button>
                <button
                  className="danger"
                  onClick={() => void confirmDelete()}
                >
                  Delete account
                </button>
              </div>
            </div>
          </div>
        )}
        {addAccountOpen && (
          <div className="overlay">
            <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="add-account-title">
              <h2 id="add-account-title">
                Add {getAccountProviderMeta(addAccountProvider).name} Account
              </h2>
              <p>
                Enter a display name for this isolated{" "}
                {getAccountProviderMeta(addAccountProvider).name} profile.
              </p>
              <input
                autoFocus
                value={newAccountName}
                onChange={(event) => {
                  setNewAccountName(event.target.value)
                  setAddAccountError("")
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") createAccount()
                }}
                placeholder="Enter account name"
                maxLength={80}
              />
              {addAccountError && <p className="dialog-error">{addAccountError}</p>}
              <div className="dialog-actions">
                <button className="secondary" onClick={() => setAddAccountOpen(false)}>
                  Cancel
                </button>
                <button className="primary" onClick={createAccount}>
                  Add Account
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  )
}
function Brand({
  appVersion,
  collapsed = false,
  availableUpdate = null,
  updateInstallState = "idle",
  updateProgress = null,
  onInstallUpdate,
}: {
  appVersion?: string
  collapsed?: boolean
  availableUpdate?: Update | null
  updateInstallState?: "idle" | "downloading" | "installing" | "error"
  updateProgress?: number | null
  onInstallUpdate?: () => void
}) {
  const isUpdating = updateInstallState === "downloading" || updateInstallState === "installing"
  const updateLabel =
    updateInstallState === "installing"
      ? "Installing…"
      : updateInstallState === "downloading"
        ? updateProgress !== null
          ? `Updating ${updateProgress}%`
          : "Downloading…"
        : availableUpdate?.version
          ? `↑ Update v${availableUpdate.version}`
          : "↑ Update"
  return (
    <div className={`brand ${collapsed ? "is-collapsed" : ""}`}>
      <img className="brand-image" src={brandLogoOrange} alt="StockStudio Pro logo" />
      <div className="brand-meta">
        <span className="brand-title">StockStudio Pro</span>
        {appVersion && (
          <div className="brand-badges">
            <span className="brand-version-pill">v{appVersion}</span>
            {availableUpdate && onInstallUpdate && (
              <button
                type="button"
                className="brand-update-pill"
                disabled={isUpdating}
                onClick={onInstallUpdate}
                title={`Install StockStudio Pro v${availableUpdate.version} now`}
              >
                {updateLabel}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
function Sidebar({
  view,
  setView,
  profile,
  licenseState,
  activeDownloadsCount = 0,
  studioTools = [],
  appVersion = APP_VERSION,
  collapsed = false,
  onToggleCollapse,
  availableUpdate = null,
  updateInstallState = "idle",
  updateProgress = null,
  onInstallUpdate,
}: {
  view: string
  setView: (v: any) => void
  profile: { name: string; avatar: string | null }
  licenseState: LicenseState | null
  activeDownloadsCount?: number
  studioTools?: StudioToolDefinition[]
  appVersion?: string
  collapsed?: boolean
  onToggleCollapse?: () => void
  availableUpdate?: Update | null
  updateInstallState?: "idle" | "downloading" | "installing" | "error"
  updateProgress?: number | null
  onInstallUpdate?: () => void
}) {
  const toolJobs = useToolJobs()
  const metadataStore = useMetadataStore()
  const [nowMs, setNowMs] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  const licenseMeter = useMemo(
    () => computeLicenseProgress(licenseState, nowMs),
    [licenseState, nowMs]
  )
  const getToolSidebarIcon = (tool: StudioToolDefinition): SidebarIconName => {
    if (tool.icon) return tool.icon
    if (tool.id === "background") return "background"
    if (tool.id === "mascot") return "mascot"
    if (tool.id === "pattern") return "pattern"
    if (tool.id === "aio-metadata") return "tag"
    if (tool.badge === "GEMINI") return "sparkles"
    return "wand"
  }
  const getToolSidebarLabel = (tool: StudioToolDefinition) => {
    if (tool.id === "background") return "Background Studio"
    if (tool.id === "mascot") return "Mascot Studio"
    if (tool.id === "pattern") return "Pattern Studio"
    return tool.name
  }
  const isUpdating = updateInstallState === "downloading" || updateInstallState === "installing"
  const isAssetCreatorActive = view === "asset-creator" || view.startsWith("tool:")
  const isMasteringActive =
    view === "mastering" ||
    view === "upscaler" ||
    view === "remove-bg" ||
    view === "auto-trace" ||
    view === "converter"
  const isMasteringRunning =
    toolJobs.upscaler.running ||
    toolJobs.bgRemover.running ||
    toolJobs.autoTrace.running ||
    toolJobs.converter.running
  return (
    <aside
      id="app-sidebar"
      className={collapsed ? "is-collapsed" : ""}
      data-collapsed={collapsed ? "true" : "false"}
    >
      <div className="side-header-row">
        <Brand
          appVersion={appVersion}
          collapsed={collapsed}
          availableUpdate={availableUpdate}
          updateInstallState={updateInstallState}
          updateProgress={updateProgress}
          onInstallUpdate={onInstallUpdate}
        />
        {onToggleCollapse && (
          <button
            type="button"
            className="side-collapse-btn"
            onClick={onToggleCollapse}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={!collapsed}
            aria-controls="app-sidebar"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {collapsed ? (
                <path d="m9 18 6-6-6-6" />
              ) : (
                <path d="m15 18-6-6 6-6" />
              )}
            </svg>
          </button>
        )}
      </div>

      <nav className="side-nav-list" aria-label="Main navigation">
        {collapsed && availableUpdate && onInstallUpdate && (
          <button
            type="button"
            className="side-nav-btn side-collapsed-update-btn"
            disabled={isUpdating}
            onClick={onInstallUpdate}
            title={`Update available: v${availableUpdate.version} — click to install`}
            aria-label={`Install update v${availableUpdate.version}`}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 19V5" />
              <path d="m5 12 7-7 7 7" />
            </svg>
          </button>
        )}
        <button
          type="button"
          className={`side-nav-btn ${view === "accounts" || view === "flow" ? "active" : ""}`}
          onClick={() => setView("accounts")}
          title="Accounts"
          aria-label="Accounts"
        >
          <SidebarIcon name="accounts" />
          <span className="side-nav-label">Accounts</span>
        </button>
        <button
          type="button"
          className={`side-nav-btn ${view === "market-insight" ? "active" : ""}`}
          onClick={() => setView("market-insight")}
          title="Market Insight"
          aria-label="Market Insight"
        >
          <SidebarIcon name="market-insight" />
          <span className="side-nav-label">Market Insight</span>
        </button>
        <button
          type="button"
          className={`side-nav-btn ${isAssetCreatorActive ? "active" : ""}`}
          onClick={() => setView("asset-creator")}
          title="Asset Creator"
          aria-label="Asset Creator"
        >
          <SidebarIcon name="sparkles" />
          <span className="side-nav-label">Asset Creator</span>
        </button>
        <button
          type="button"
          className={`side-nav-btn ${view === "motion-studio" ? "active" : ""}`}
          onClick={() => setView("motion-studio")}
          title="Motion Studio"
          aria-label="Motion Studio"
        >
          <SidebarIcon name="video" />
          <span className="side-nav-label">Motion Studio</span>
        </button>
        <button
          type="button"
          className={`side-nav-btn ${isMasteringActive ? "active" : ""}`}
          onClick={() => setView("mastering")}
          title="Mastering"
          aria-label="Mastering"
        >
          <SidebarIcon name="layers" />
          <span className="side-nav-label">Mastering</span>
          {isMasteringRunning && <span className="side-job-dot" aria-label="Running" />}
        </button>
        <button
          type="button"
          className={`side-nav-btn ${view === "metadata" ? "active" : ""}`}
          onClick={() => setView("metadata")}
          title="Metadata"
          aria-label="Metadata"
        >
          <SidebarIcon name="tag" />
          <span className="side-nav-label">Metadata</span>
          {metadataStore.isRunning && <span className="side-job-dot" aria-label="Running" />}
        </button>
      </nav>

      <div className="side-footer">
        <button
          type="button"
          className={`side-bottom side-bottom-btn ${view === "license" || view === "settings" ? "is-active" : ""
            }`}
          onClick={() => {
            if (view !== "license" && view !== "settings") {
              setView("license")
            }
          }}
          title={`${licenseMeter.planDisplay} · ${licenseMeter.countdownLabel} — Klik untuk License & Profile`}
          aria-label="Buka Status Lisensi dan Profile"
        >
          <div className="side-license-row">
            <div className="avatar">
              {profile.avatar ? (
                <img src={profile.avatar} alt="StockStudio Pro profile" />
              ) : (
                <img className="brand-avatar-fallback" src={brandLogoWhite} alt="StockStudio Pro" />
              )}
            </div>
            <div className="side-license-meta">
              <span className="side-license-plan" title={licenseMeter.planDisplay}>
                {licenseMeter.planDisplay}
              </span>
              <span className="side-license-countdown">
                {licenseMeter.countdownLabel}
              </span>
            </div>
            <span
              className={`side-license-status ${
                licenseState?.is_offline_grace ? "is-offline" : ""
              }`}
            >
              {licenseState?.is_offline_grace ? "Offline" : "Active"}
            </span>
          </div>
          <div className="side-license-bar-track" aria-label={`License remaining ${licenseMeter.percent}%`}>
            <div
              className="side-license-bar-fill"
              style={{ width: `${licenseMeter.percent}%` }}
            />
          </div>
        </button>
      </div>
    </aside>
  )
}
type SidebarIconName =
  | "accounts"
  | "market-insight"
  | "background"
  | "mascot"
  | "pattern"
  | "aio-metadata"
  | "tag"
  | "sparkles"
  | "wand"
  | "palette"
  | "layers"
  | "camera"
  | "video"
  | "type"
  | "grid"
  | "bot"
  | "rocket"
  | "folder"
  | "wrench"
  | "brush"
  | "pen"
  | "scissors"
  | "eraser"
  | "crop"
  | "maximize"
  | "box"
  | "shapes"
  | "sticker"
  | "frame"
  | "shirt"
  | "gift"
  | "leaf"
  | "flame"
  | "star"
  | "heart"
  | "crown"
  | "zap"
  | "cpu"
  | "brain"
  | "file-text"
  | "table"
  | "music"
  | "globe"
  | "downloads"
  | "tools"
  | "favorites"
  | "license"
  | "updates"
  | "info"
  | "settings"
  | "user"

function SidebarIcon({
  name,
  size = 16,
  x,
  y,
}: {
  name: SidebarIconName
  size?: number
  x?: number
  y?: number
}) {
  const common = {
    width: size,
    height: size,
    x,
    y,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  }
  const paths: Record<SidebarIconName, JSX.Element> = {
    accounts: <><rect x="4" y="4" width="6" height="6" rx="1" /><rect x="14" y="4" width="6" height="6" rx="1" /><rect x="4" y="14" width="6" height="6" rx="1" /><rect x="14" y="14" width="6" height="6" rx="1" /></>,
    "market-insight": <><path d="M3 3v18h18" /><path d="m19 9-5 5-4-4-3 3" /><path d="M15 9h4v4" /></>,
    background: <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="1.6" /><path d="m21 16-5-5-6 6-2-2-5 5" /></>,
    mascot: <><circle cx="12" cy="13" r="7" /><path d="M9 12h.01M15 12h.01" /><path d="M9.5 15.5a3.5 3.5 0 0 0 5 0" /><path d="M8 7 6.5 4.5M16 7l1.5-2.5" /></>,
    pattern: <><path d="M12 3 16.5 7.5 12 12 7.5 7.5 12 3Z" /><path d="M12 12 16.5 16.5 12 21 7.5 16.5 12 12Z" /><path d="M3 12 7.5 7.5 12 12 7.5 16.5 3 12Z" /><path d="M12 12 16.5 7.5 21 12 16.5 16.5 12 12Z" /></>,
    "aio-metadata": <><path d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82Z" /><circle cx="7" cy="7" r="1.5" fill="currentColor" stroke="none" /></>,
    tag: <><path d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82Z" /><circle cx="7" cy="7" r="1.5" fill="currentColor" stroke="none" /></>,
    sparkles: <><path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3L12 3Z" /><path d="M5 3v4M3 5h4" /></>,
    wand: <><path d="m15 4 5 5L8 21l-5-5L15 4Z" /><path d="m12 7 5 5" /><path d="M5 3v3M3.5 4.5h3" /></>,
    palette: <><circle cx="13.5" cy="6.5" r="1" fill="currentColor" stroke="none" /><circle cx="17.5" cy="10.5" r="1" fill="currentColor" stroke="none" /><circle cx="8.5" cy="7.5" r="1" fill="currentColor" stroke="none" /><circle cx="6.5" cy="12.5" r="1" fill="currentColor" stroke="none" /><path d="M12 2a10 10 0 1 0 0 20 2 2 0 0 0 2-2v-.5a1.5 1.5 0 0 1 1.5-1.5H17a5 5 0 0 0 5-5c0-5.5-4.5-10-10-10Z" /></>,
    layers: <><path d="m12 2 9 5-9 5-9-5 9-5Z" /><path d="m3 12 9 5 9-5" /><path d="m3 17 9 5 9-5" /></>,
    camera: <><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3Z" /><circle cx="12" cy="13" r="3.2" /></>,
    video: <><rect x="2" y="6" width="14" height="12" rx="2" /><path d="m16 10 6-3v10l-6-3v-4Z" /></>,
    type: <><path d="M4 7V4h16v3" /><path d="M9 20h6" /><path d="M12 4v16" /></>,
    grid: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /></>,
    bot: <><path d="M12 8V4H8" /><rect x="4" y="8" width="16" height="12" rx="2" /><path d="M2 14h2M20 14h2M9 13v2M15 13v2" /></>,
    rocket: <><path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09Z" /><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2Z" /><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5" /></>,
    folder: <><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" /></>,
    wrench: <><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76Z" /></>,
    brush: <><path d="m9.06 11.9 8.07-8.06a2.85 2.85 0 1 1 4.03 4.03l-8.06 8.08" /><path d="M7.07 14.94c-1.66 0-3 1.35-3 3.02 0 1.33-2.5 1.52-2 2.02 1.08 1.1 2.49 2.02 4 2.02 2.2 0 4-1.8 4-4.04a3.01 3.01 0 0 0-3-3.02Z" /></>,
    pen: <><path d="m12 19 7-7 3 3-7 7-3-3Z" /><path d="m18 13-1.5-7.5L2 2l3.5 14.5L13 18l5-5Z" /><path d="m2 2 7.586 7.586" /><circle cx="11" cy="11" r="2" /></>,
    scissors: <><circle cx="6" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M20 4 8.12 15.88M14.47 14.48 20 20M8.12 8.12 12 12" /></>,
    eraser: <><path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21" /><path d="M22 21H7M5 11l9 9" /></>,
    crop: <><path d="M6 2v14a2 2 0 0 0 2 2h14" /><path d="M18 22V8a2 2 0 0 0-2-2H2" /></>,
    maximize: <><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" /></>,
    box: <><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" /><path d="m3.3 7 8.7 5 8.7-5M12 22V12" /></>,
    shapes: <><path d="M8.3 10a.7.7 0 0 1-.626-1.079L11.4 3a.7.7 0 0 1 1.198-.043L16.3 8.9a.7.7 0 0 1-.572 1.1Z" /><rect x="3" y="14" width="7" height="7" rx="1" /><circle cx="17.5" cy="17.5" r="3.5" /></>,
    sticker: <><path d="M15.5 3H5a2 2 0 0 0-2 2v14c0 1.1.9 2 2 2h14a2 2 0 0 0 2-2V8.5L15.5 3Z" /><path d="M14 3v4a2 2 0 0 0 2 2h4M8 13h.01M16 13h.01M10 16s.8 1 2 1c1.3 0 2-1 2-1" /></>,
    frame: <><path d="M22 6H2M22 18H2M6 2v20M18 2v20" /></>,
    shirt: <><path d="M20.38 3.46 16 2a4 4 0 0 1-8 0L3.62 3.46a2 2 0 0 0-1.34 2.23l.58 3.47a1 1 0 0 0 .99.84H6v10c0 1.1.9 2 2 2h8a2 2 0 0 0 2-2V10h2.15a1 1 0 0 0 .99-.84l.58-3.47a2 2 0 0 0-1.34-2.23Z" /></>,
    gift: <><rect x="3" y="8" width="18" height="4" rx="1" /><path d="M12 8v13M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7M7.5 8a2.5 2.5 0 0 1 0-5A4.8 8 0 0 1 12 8a4.8 8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5" /></>,
    leaf: <><path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z" /><path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12" /></>,
    flame: <><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5Z" /></>,
    star: <path d="m12 4 2.5 5.1 5.6.8-4 4 1 5.6-5.1-2.7-5.1 2.7 1-5.6-4-4 5.6-.8L12 4Z" />,
    heart: <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />,
    crown: <><path d="m2 4 3 12h14l3-12-6 7-4-7-4 7-6-7Zm3 16h14" /></>,
    zap: <path d="M13 2 3 14h9l-1 8 10-12h-9l1-8Z" />,
    cpu: <><rect x="4" y="4" width="16" height="16" rx="2" /><rect x="9" y="9" width="6" height="6" /><path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3" /></>,
    brain: <><path d="M9.5 2A2.5 2.5 0 0 1 12 4.5v15a2.5 2.5 0 0 1-4.96.44 2.5 2.5 0 0 1-2.96-3.08 3 3 0 0 1-.34-5.58 2.5 2.5 0 0 1 1.32-4.24 2.5 2.5 0 0 1 4.44-1.54Z" /><path d="M14.5 2A2.5 2.5 0 0 0 12 4.5v15a2.5 2.5 0 0 0 4.96.44 2.5 2.5 0 0 0 2.96-3.08 3 3 0 0 0 .34-5.58 2.5 2.5 0 0 0-1.32-4.24 2.5 2.5 0 0 0-4.44-1.54Z" /></>,
    "file-text": <><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" /><path d="M14 2v4a2 2 0 0 0 2 2h4M10 9H8M16 13H8M16 17H8" /></>,
    table: <><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M3 9h18M3 15h18M9 3v18" /></>,
    music: <><path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" /></>,
    globe: <><circle cx="12" cy="12" r="9" /><path d="M3.6 9h16.8M3.6 15h16.8M11.5 3a17 17 0 0 0 0 18M12.5 3a17 17 0 0 1 0 18" /></>,
    downloads: <><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 20h14" /></>,
    tools: <><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76Z" /></>,
    favorites: <path d="m12 4 2.5 5.1 5.6.8-4 4 1 5.6-5.1-2.7-5.1 2.7 1-5.6-4-4 5.6-.8L12 4Z" />,
    license: <><path d="M7 4h10l2 3v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7l2-3Z" /><path d="M9 4v4h6V4M9 13h6M9 17h4" /></>,
    updates: <><path d="M20 11a8 8 0 0 0-14.7-4L4 9" /><path d="M4 4v5h5M4 13a8 8 0 0 0 14.7 4L20 15" /><path d="M20 20v-5h-5" /></>,
    info: <><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5M12 8h.01" /></>,
    settings: <><path d="M4 6h16M4 12h16M4 18h16" /><circle cx="9" cy="6" r="1.8" fill="currentColor" stroke="none" /><circle cx="15" cy="12" r="1.8" fill="currentColor" stroke="none" /><circle cx="10" cy="18" r="1.8" fill="currentColor" stroke="none" /></>,
    user: <><circle cx="12" cy="8" r="3.8" /><path d="M5 20a7 7 0 0 1 14 0" /></>,
  }
  return <svg className="sidebar-icon" {...common}>{paths[name] || paths.sparkles}</svg>
}
function resolveSidebarToolIcon(tool: StudioToolDefinition): SidebarIconName {
  if (tool.icon) return tool.icon
  if (tool.id === "background") return "background"
  if (tool.id === "mascot") return "mascot"
  if (tool.id === "pattern") return "pattern"
  if (tool.id === "aio-metadata") return "tag"
  if (tool.badge === "GEMINI") return "sparkles"
  return "wand"
}

function AssetCreatorSchematic({ tool }: { tool: StudioToolDefinition }) {
  const iconName = resolveSidebarToolIcon(tool)
  const lowerName = tool.name.toLowerCase()

  if (tool.id === "background" || iconName === "background") {
    return (
      <svg
        className="mastering-schematic is-ac-background"
        viewBox="0 0 240 160"
        fill="none"
        aria-hidden="true"
      >
        {/* Full-bleed horizon & layered matte landscape planes */}
        <circle className="ac-schematic-sun" cx="164" cy="52" r="12" fill="#FE9300" />
        <path
          d="M0 118 Q74 88 146 112 T240 98 V160 H0 Z"
          fill="#1D222B"
        />
        <path
          d="M0 134 Q96 108 176 128 T240 118 V160 H0 Z"
          fill="#272D39"
        />
        {/* Symmetrical composition viewfinder corners: x=[36..204] (36px L/R), y=[28..132] (28px T/B) */}
        <path
          d="M36 40 V28 H48 M192 28 H204 V40 M36 120 V132 H48 M192 132 H204 V120"
          stroke="rgba(236, 238, 242, 0.35)"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    )
  }

  if (tool.id === "mascot" || iconName === "mascot" || iconName === "bot") {
    return (
      <svg
        className="mastering-schematic is-ac-mascot"
        viewBox="0 0 240 160"
        fill="none"
        aria-hidden="true"
      >
        {/* Full-bleed character turnaround center crosshairs */}
        <line x1="0" y1="80" x2="240" y2="80" stroke="rgba(255,255,255,0.035)" strokeWidth="1" />
        <line x1="120" y1="0" x2="120" y2="160" stroke="rgba(255,255,255,0.035)" strokeWidth="1" />
        <g className="mastering-schematic-float">
          {/* Symmetric ear capsules: x=[74..166] (74px L/R exact) */}
          <rect x="74" y="68" width="10" height="24" rx="5" fill="#2A303C" stroke="#8C93A3" strokeWidth="1.3" />
          <rect x="156" y="68" width="10" height="24" rx="5" fill="#2A303C" stroke="#8C93A3" strokeWidth="1.3" />
          {/* Main character head centered at (120, 80): x=[82..158], y=[44..116] (44px T/B exact) */}
          <rect
            x="82"
            y="44"
            width="76"
            height="72"
            rx="24"
            fill="#242933"
            stroke="#ECEEF2"
            strokeWidth="1.8"
          />
          {/* Visor */}
          <rect
            x="94"
            y="61"
            width="52"
            height="26"
            rx="10"
            fill="#15181F"
            stroke="rgba(255,255,255,0.10)"
            strokeWidth="1"
          />
          {/* Expressive symmetric eyes at cx=108 & cx=132 (120 ± 12) */}
          <rect x="105" y="69" width="6" height="10" rx="3" fill="#FE9300" />
          <rect x="129" y="69" width="6" height="10" rx="3" fill="#FE9300" />
          {/* Smile */}
          <path
            d="M113.5 99 Q120 103.5 126.5 99"
            stroke="#ECEEF2"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </g>
      </svg>
    )
  }

  if (tool.id === "pattern" || iconName === "pattern" || iconName === "grid") {
    return (
      <svg
        className="mastering-schematic is-ac-pattern"
        viewBox="0 0 240 160"
        fill="none"
        aria-hidden="true"
      >
        {/* Full-bleed seamless repeat grid */}
        <path
          d="M40 0 V160 M80 0 V160 M120 0 V160 M160 0 V160 M200 0 V160 M0 40 H240 M0 80 H240 M0 120 H240"
          stroke="rgba(255,255,255,0.038)"
          strokeWidth="1"
        />
        {/* Symmetrically centered 2x2 repeat unit: x=[76..164] (76px L/R), y=[36..124] (36px T/B) */}
        <g className="ac-schematic-tiles">
          <rect x="76" y="36" width="38" height="38" rx="9" fill="#222731" stroke="rgba(236,238,242,0.55)" strokeWidth="1.35" />
          <circle cx="95" cy="55" r="7" stroke="#ECEEF2" strokeWidth="1.5" />

          <rect x="126" y="36" width="38" height="38" rx="9" fill="#1D212A" stroke="rgba(236,238,242,0.28)" strokeWidth="1.2" />
          <path d="M145 47 L153 55 L145 63 L137 55 Z" stroke="#9AA1B0" strokeWidth="1.4" strokeLinejoin="round" />

          <rect x="76" y="86" width="38" height="38" rx="9" fill="#1D212A" stroke="rgba(236,238,242,0.28)" strokeWidth="1.2" />
          <path d="M95 97 L103 105 L95 113 L87 105 Z" stroke="#9AA1B0" strokeWidth="1.4" strokeLinejoin="round" />

          <rect x="126" y="86" width="38" height="38" rx="9" fill="#222731" stroke="rgba(236,238,242,0.55)" strokeWidth="1.35" />
          <circle cx="145" cy="105" r="7" stroke="#ECEEF2" strokeWidth="1.5" />

          {/* Exact center seamless repeat node at (120, 80) */}
          <circle cx="120" cy="80" r="4.5" fill="#FE9300" />
        </g>
      </svg>
    )
  }

  if (iconName === "shirt" || lowerName.includes("jersey") || lowerName.includes("apparel")) {
    return (
      <svg
        className="mastering-schematic is-ac-apparel"
        viewBox="0 0 240 160"
        fill="none"
        aria-hidden="true"
      >
        <line x1="0" y1="80" x2="240" y2="80" stroke="rgba(255,255,255,0.035)" strokeWidth="1" />
        <line x1="120" y1="0" x2="120" y2="160" stroke="rgba(255,255,255,0.035)" strokeWidth="1" />
        {/* Symmetrical jersey flat-pattern centered at (120, 80): x=[74..166] (74px L/R), y=[38..122] (38px T/B) */}
        <g className="mastering-schematic-float">
          <path
            d="M98 38 L108 42 C112 48 128 48 132 42 L142 38 L166 54 L156 72 L144 65 V122 H96 V65 L84 72 L74 54 Z"
            fill="#242933"
            stroke="#ECEEF2"
            strokeWidth="1.75"
            strokeLinejoin="round"
          />
          <path
            d="M108 42 L120 55 L132 42"
            stroke="#FE9300"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <line x1="120" y1="55" x2="120" y2="122" stroke="rgba(255,255,255,0.14)" strokeWidth="1" strokeDasharray="3 3" />
        </g>
      </svg>
    )
  }

  return (
    <svg
      className="mastering-schematic is-ac-generic"
      viewBox="0 0 240 160"
      fill="none"
      aria-hidden="true"
    >
      <line x1="0" y1="80" x2="240" y2="80" stroke="rgba(255,255,255,0.035)" strokeWidth="1" />
      <line x1="120" y1="0" x2="120" y2="160" stroke="rgba(255,255,255,0.035)" strokeWidth="1" />
      <circle cx="120" cy="80" r="46" stroke="rgba(255,255,255,0.05)" strokeWidth="1" strokeDasharray="3 3" />
      {/* Centered 68x68 studio tile: x=[86..154] (86px L/R), y=[46..114] (46px T/B) */}
      <g className="mastering-schematic-float">
        <rect
          x="86"
          y="46"
          width="68"
          height="68"
          rx="18"
          fill="#232833"
          stroke="#ECEEF2"
          strokeWidth="1.7"
        />
        <circle cx="151" cy="49" r="4.5" fill="#FE9300" />
        <g style={{ color: "#ECEEF2" }}>
          <SidebarIcon name={iconName} size={28} x={106} y={66} />
        </g>
      </g>
    </svg>
  )
}

function AssetCreatorHelpModal({
  tool,
  onClose,
  onLaunch,
}: {
  tool: StudioToolDefinition
  onClose: () => void
  onLaunch: () => void
}) {
  const [isFullSize, setIsFullSize] = useState(false)
  const [playerError, setPlayerError] = useState<string | null>(null)
  const videoStageRef = useRef<HTMLDivElement | null>(null)
  const openedRef = useRef(false)

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (isFullSize) {
          setIsFullSize(false)
        } else {
          onClose()
        }
      }
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [isFullSize, onClose])

  useEffect(() => {
    const videoId = tool.youtubeVideoId
    if (!videoId) return
    let cancelled = false
    let rafId: number | null = null
    openedRef.current = false
    setPlayerError(null)

    const syncBounds = (isInitial: boolean) => {
      if (cancelled) return
      const el = videoStageRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) {
        rafId = window.requestAnimationFrame(() => syncBounds(isInitial))
        return
      }
      if (isInitial || !openedRef.current) {
        openedRef.current = true
        void invoke("open_tutorial_video", {
          videoId,
          x: rect.left,
          y: rect.top,
          width: rect.width,
          height: rect.height,
        }).catch((err) => {
          if (!cancelled) {
            setPlayerError(typeof err === "string" ? err : "Gagal memuat video tutorial.")
          }
        })
      } else {
        void invoke("resize_tutorial_video", {
          x: rect.left,
          y: rect.top,
          width: rect.width,
          height: rect.height,
        }).catch(() => undefined)
      }
    }

    syncBounds(true)

    const observer = new ResizeObserver(() => {
      if (openedRef.current) syncBounds(false)
    })
    if (videoStageRef.current) {
      observer.observe(videoStageRef.current)
    }
    const handleResize = () => {
      if (openedRef.current) syncBounds(false)
    }
    window.addEventListener("resize", handleResize)

    return () => {
      cancelled = true
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      observer.disconnect()
      window.removeEventListener("resize", handleResize)
      void invoke("close_tutorial_video").catch(() => undefined)
    }
  }, [tool.youtubeVideoId])

  useEffect(() => {
    if (!openedRef.current) return
    let count = 0
    let rafId: number | null = null
    const pump = () => {
      const el = videoStageRef.current
      if (el) {
        const rect = el.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) {
          void invoke("resize_tutorial_video", {
            x: rect.left,
            y: rect.top,
            width: rect.width,
            height: rect.height,
          }).catch(() => undefined)
        }
      }
      count += 1
      if (count < 16) {
        rafId = window.requestAnimationFrame(pump)
      }
    }
    rafId = window.requestAnimationFrame(pump)
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId)
    }
  }, [isFullSize])

  const guideText =
    tool.helpDescription?.trim() ||
    tool.description?.trim() ||
    `Panduan penggunaan ${tool.name} di StockStudio Pro.`

  return (
    <div
      className={`ac-help-backdrop ${isFullSize ? "is-fullsize" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={`Panduan ${tool.name}`}
      onClick={onClose}
    >
      <div
        className={`ac-help-dialog ${isFullSize ? "is-fullsize" : ""}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="ac-help-header">
          <div className="ac-help-title-group">
            <span className="ac-help-badge">{tool.badge || "FLOW"}</span>
            <h3>{tool.name}</h3>
          </div>
          <div className="ac-help-actions">
            <button
              type="button"
              className="ac-help-size-btn"
              onClick={() => setIsFullSize((prev) => !prev)}
            >
              {isFullSize ? (
                <svg
                  viewBox="0 0 24 24"
                  width="13"
                  height="13"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <polyline points="4 14 10 14 10 20" />
                  <polyline points="20 10 14 10 14 4" />
                  <line x1="14" y1="10" x2="21" y2="3" />
                  <line x1="3" y1="21" x2="10" y2="14" />
                </svg>
              ) : (
                <svg
                  viewBox="0 0 24 24"
                  width="13"
                  height="13"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <polyline points="15 3 21 3 21 9" />
                  <polyline points="9 21 3 21 3 15" />
                  <line x1="21" y1="3" x2="14" y2="10" />
                  <line x1="3" y1="21" x2="10" y2="14" />
                </svg>
              )}
              <span>{isFullSize ? "Exit Full Size" : "Full Size"}</span>
            </button>
            <button
              type="button"
              className="ac-help-close-btn"
              aria-label="Tutup panduan"
              onClick={onClose}
            >
              ✕
            </button>
          </div>
        </div>

        <div ref={videoStageRef} className="ac-help-video-stage">
          <span className="ac-help-video-placeholder">
            {playerError ? playerError : "Memuat video tutorial..."}
          </span>
        </div>

        <div className="ac-help-footer">
          <p className="ac-help-desc">{guideText}</p>
          <button
            type="button"
            className="showcase-pill-btn ac-help-launch-btn"
            onClick={onLaunch}
          >
            Open {tool.name}
          </button>
        </div>
      </div>
    </div>
  )
}

function AssetCreatorCard({
  tool,
  idx,
  isExternal,
  needsAccount,
  pinnedId,
  assignedId,
  assignedAccount,
  defaultAccount,
  accounts,
  liveSessionIds,
  isAssignedLive,
  isMenuOpen,
  onToggleMenu,
  onCloseMenu,
  onPinToolAccount,
  onLaunch,
  onOpenHelp,
}: {
  tool: StudioToolDefinition
  idx: number
  isExternal: boolean
  needsAccount: boolean
  pinnedId: string | null
  assignedId: string
  assignedAccount: Account | null
  defaultAccount: Account | null
  accounts: Account[]
  liveSessionIds: string[]
  isAssignedLive: boolean
  isMenuOpen: boolean
  onToggleMenu: () => void
  onCloseMenu: () => void
  onPinToolAccount: (toolId: string, accountId: string | null) => void
  onLaunch: (tool: StudioToolDefinition, accountId?: string) => void
  onOpenHelp: (tool: StudioToolDefinition) => void
}) {
  const slides = (tool.thumbnails ?? []).slice(0, 3)
  const [isHovered, setIsHovered] = useState(false)
  const [activeSlide, setActiveSlide] = useState(0)

  useEffect(() => {
    if (!isHovered || slides.length <= 1) {
      setActiveSlide(0)
      return
    }
    let intervalId: number | null = null
    const timeoutId = window.setTimeout(() => {
      setActiveSlide((prev) => (prev + 1) % slides.length)
      intervalId = window.setInterval(() => {
        setActiveSlide((prev) => (prev + 1) % slides.length)
      }, 1800)
    }, 700)

    return () => {
      window.clearTimeout(timeoutId)
      if (intervalId !== null) window.clearInterval(intervalId)
    }
  }, [isHovered, slides.length])

  const subtitleLabel = isExternal
    ? `${tool.badge || "WEB"} · External Browser`
    : pinnedId && assignedAccount
      ? `${tool.badge || "FLOW"} · Pinned: ${assignedAccount.name}`
      : tool.category || `${tool.badge || "FLOW"} Studio`

  const ctaLabel = needsAccount
    ? "Setup"
    : isExternal
      ? "Open ↗"
      : isAssignedLive
        ? "Resume"
        : "Open"

  return (
    <article
      role="button"
      tabIndex={0}
      className={`showcase-card ${isAssignedLive ? "is-running" : ""} ${isMenuOpen ? "is-menu-open" : ""
        }`}
      style={{ ["--bento-delay" as string]: `${idx * 40}ms` }}
      onClick={() => onLaunch(tool, isExternal ? undefined : assignedId)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault()
          onLaunch(tool, isExternal ? undefined : assignedId)
        }
      }}
    >
      {/* Tier 1: Top Title + Calm Subtitle + Live Dot & Optional Per-Card Account Pin */}
      <div className="showcase-card-header">
        <div className="showcase-card-title-row">
          <h2>{tool.name}</h2>
          <div className="showcase-card-head-right">
            {isAssignedLive && (
              <span
                className="showcase-live-dot"
                title={`Active session (${assignedAccount?.name || "Live"})`}
              />
            )}
            {!isExternal && accounts.length > 1 && (
              <div
                className="showcase-pin-wrap"
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => e.stopPropagation()}
              >
                <button
                  type="button"
                  className={`showcase-pin-btn ${pinnedId ? "is-pinned" : ""}`}
                  title={
                    pinnedId && assignedAccount
                      ? `Pinned to ${assignedAccount.name} (click to change)`
                      : `Using default account (${defaultAccount?.name || "Flow"}) — click to override for ${tool.name}`
                  }
                  aria-label={`Account override for ${tool.name}`}
                  aria-expanded={isMenuOpen}
                  onClick={onToggleMenu}
                >
                  <svg
                    viewBox="0 0 24 24"
                    width="13"
                    height="13"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" />
                    <circle cx="12" cy="7" r="4" />
                  </svg>
                </button>
                {isMenuOpen && (
                  <div className="showcase-pin-popover" role="menu">
                    <div className="showcase-pin-heading">Account for {tool.name}</div>
                    <button
                      type="button"
                      role="menuitem"
                      className={`showcase-pin-option ${!pinnedId ? "is-selected" : ""}`}
                      onClick={() => {
                        onPinToolAccount(tool.id, null)
                        onCloseMenu()
                      }}
                    >
                      <span>Default ({defaultAccount?.name || "Top Bar"})</span>
                      {!pinnedId && <span className="showcase-pin-check">✓</span>}
                    </button>
                    <div className="showcase-pin-divider" />
                    {accounts.map((acc) => {
                      const selected = pinnedId === acc.id
                      const accLive = liveSessionIds.includes(acc.id)
                      return (
                        <button
                          key={acc.id}
                          type="button"
                          role="menuitem"
                          className={`showcase-pin-option ${selected ? "is-selected" : ""}`}
                          onClick={() => {
                            onPinToolAccount(tool.id, acc.id)
                            onCloseMenu()
                          }}
                        >
                          <span className="showcase-pin-acc-label">
                            {acc.name}
                            {accLive && <em className="showcase-pin-live">Live</em>}
                          </span>
                          {selected && <span className="showcase-pin-check">✓</span>}
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
        <p className="showcase-card-subtitle">{subtitleLabel}</p>
      </div>

      {/* Tier 2: Full-Bleed 3:2 Stage — Hover Auto-Slide Thumbnails (max 3, NO arrows) or Fallback SVG */}
      <div
        className="showcase-card-stage"
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
      >
        {slides.length > 0 ? (
          <div className="ac-slide-viewport">
            {slides.map((src, slideIdx) => (
              <img
                key={`${tool.id}-slide-${slideIdx}`}
                src={src}
                alt={`${tool.name} preview ${slideIdx + 1}`}
                className={`ac-slide-img ${slideIdx === activeSlide ? "is-active" : ""}`}
                draggable={false}
              />
            ))}
            {slides.length >= 2 && (
              <div className="ac-slide-dots" aria-hidden="true">
                {slides.map((_, dotIdx) => (
                  <span
                    key={`${tool.id}-dot-${dotIdx}`}
                    className={`ac-slide-dot ${dotIdx === activeSlide ? "is-active" : ""}`}
                  />
                ))}
              </div>
            )}
          </div>
        ) : (
          <AssetCreatorSchematic tool={tool} />
        )}
      </div>

      {/* Tier 3: Split Bottom Row — 2-Line Description on Left + Compact Pill CTA with Hover Slide-Out Info */}
      <div className="showcase-card-footer">
        <p className="showcase-card-desc">
          {tool.description || `Open ${tool.name} workspace inside Google Flow.`}
        </p>
        <div className="showcase-cta-group">
          {tool.youtubeVideoId && (
            <span className="showcase-info-slot">
              <button
                type="button"
                className="showcase-info-pill"
                title={`Info & video panduan ${tool.name}`}
                aria-label={`Info & video panduan ${tool.name}`}
                onClick={(e) => {
                  e.stopPropagation()
                  onOpenHelp(tool)
                }}
                onKeyDown={(e) => e.stopPropagation()}
              >
                <svg
                  viewBox="0 0 24 24"
                  width="13.5"
                  height="13.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="12" r="9.5" />
                  <line x1="12" y1="11" x2="12" y2="16" />
                  <circle cx="12" cy="7.5" r="0.6" fill="currentColor" />
                </svg>
                <span>Info</span>
              </button>
            </span>
          )}
          <span className="showcase-pill-btn">{ctaLabel}</span>
        </div>
      </div>
    </article>
  )
}

function AssetCreatorGrid({
  tools,
  accounts,
  defaultAccountId,
  pinnedToolAccounts,
  liveSessionIds,
  onPinToolAccount,
  onLaunch,
}: {
  tools: StudioToolDefinition[]
  accounts: Account[]
  defaultAccountId: string
  pinnedToolAccounts: Record<string, string>
  liveSessionIds: string[]
  onPinToolAccount: (toolId: string, accountId: string | null) => void
  onLaunch: (tool: StudioToolDefinition, accountId?: string) => void
}) {
  const [openMenuToolId, setOpenMenuToolId] = useState<string | null>(null)
  const [helpTool, setHelpTool] = useState<StudioToolDefinition | null>(null)

  useEffect(() => {
    if (!openMenuToolId) return
    const close = () => setOpenMenuToolId(null)
    window.addEventListener("click", close)
    return () => window.removeEventListener("click", close)
  }, [openMenuToolId])

  const defaultAccount =
    accounts.find((a) => a.id === defaultAccountId) || accounts[0] || null

  const getAssignedId = (tool: StudioToolDefinition) => {
    const isExternal = tool.launchMode === "external-browser"
    if (isExternal) return undefined
    const pinnedId =
      pinnedToolAccounts[tool.id] &&
        accounts.some((a) => a.id === pinnedToolAccounts[tool.id])
        ? pinnedToolAccounts[tool.id]
        : null
    return pinnedId || defaultAccount?.id || ""
  }

  return (
    <>
      <div className="showcase-card-grid">
        {tools.map((tool, idx) => {
          const isExternal = tool.launchMode === "external-browser"
          const needsAccount = !isExternal && accounts.length === 0
          const pinnedId =
            pinnedToolAccounts[tool.id] &&
              accounts.some((a) => a.id === pinnedToolAccounts[tool.id])
              ? pinnedToolAccounts[tool.id]
              : null
          const assignedId = pinnedId || defaultAccount?.id || ""
          const assignedAccount = accounts.find((a) => a.id === assignedId) || null
          const isAssignedLive =
            !isExternal && Boolean(assignedId) && liveSessionIds.includes(assignedId)

          return (
            <AssetCreatorCard
              key={tool.id}
              tool={tool}
              idx={idx}
              isExternal={isExternal}
              needsAccount={needsAccount}
              pinnedId={pinnedId}
              assignedId={assignedId}
              assignedAccount={assignedAccount}
              defaultAccount={defaultAccount}
              accounts={accounts}
              liveSessionIds={liveSessionIds}
              isAssignedLive={isAssignedLive}
              isMenuOpen={openMenuToolId === tool.id}
              onToggleMenu={() =>
                setOpenMenuToolId((prev) => (prev === tool.id ? null : tool.id))
              }
              onCloseMenu={() => setOpenMenuToolId(null)}
              onPinToolAccount={onPinToolAccount}
              onLaunch={onLaunch}
              onOpenHelp={(target) => {
                setOpenMenuToolId(null)
                setHelpTool(target)
              }}
            />
          )
        })}
      </div>

      {helpTool && (
        <AssetCreatorHelpModal
          tool={helpTool}
          onClose={() => setHelpTool(null)}
          onLaunch={() => {
            const target = helpTool
            const targetAccountId = getAssignedId(target)
            setHelpTool(null)
            onLaunch(target, targetAccountId)
          }}
        />
      )}
    </>
  )
}

function MasteringSchematic({
  kind,
}: {
  kind: "upscaler" | "remove-bg" | "auto-trace" | "converter"
}) {
  if (kind === "upscaler") {
    return (
      <svg
        className="mastering-schematic is-upscaler"
        viewBox="0 0 240 160"
        fill="none"
        aria-hidden="true"
      >
        <defs>
          <clipPath id="ss-up-l">
            <rect x="0" y="0" width="120" height="160" />
          </clipPath>
          <clipPath id="ss-up-r">
            <rect x="120" y="0" width="120" height="160" />
          </clipPath>
        </defs>
        {/* Full-bleed Left Half: low-res pixelated mountain blocks */}
        <g clipPath="url(#ss-up-l)">
          <rect x="0" y="0" width="120" height="160" fill="#13161B" />
          <rect x="24" y="108" width="24" height="24" fill="#232831" />
          <rect x="48" y="84" width="24" height="24" fill="#2B303B" />
          <rect x="48" y="108" width="24" height="24" fill="#232831" />
          <rect x="72" y="60" width="24" height="24" fill="#353B48" />
          <rect x="72" y="84" width="24" height="24" fill="#2B303B" />
          <rect x="72" y="108" width="24" height="24" fill="#232831" />
          <rect x="96" y="84" width="24" height="24" fill="#2B303B" />
          <rect x="96" y="108" width="24" height="24" fill="#232831" />
          <rect x="0" y="132" width="120" height="28" fill="#1C2027" />
        </g>
        {/* Full-bleed Right Half: razor-sharp 4K vector-crisp peaks + sun */}
        <g clipPath="url(#ss-up-r)">
          <rect x="120" y="0" width="120" height="160" fill="#151920" />
          <circle cx="184" cy="48" r="12" fill="#FE9300" />
          <path
            d="M104 160 L152 68 L182 108 L204 82 L244 160 Z"
            fill="#2E3440"
          />
          <path
            d="M104 160 L152 68 L168 90 L146 160 Z"
            fill="#3F4655"
          />
        </g>
        {/* Full-height centered split slider at x=120, cy=80 */}
        <g className="mastering-schematic-mover">
          <line
            x1="120"
            y1="0"
            x2="120"
            y2="160"
            stroke="rgba(236, 238, 242, 0.85)"
            strokeWidth="1.5"
          />
          <circle
            cx="120"
            cy="80"
            r="12"
            fill="#1E222A"
            stroke="#ECEEF2"
            strokeWidth="1.5"
          />
          <path
            d="M116.5 77 L113.5 80 L116.5 83 M123.5 77 L126.5 80 L123.5 83"
            stroke="#FE9300"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
      </svg>
    )
  }

  if (kind === "remove-bg") {
    return (
      <svg
        className="mastering-schematic is-remove-bg"
        viewBox="0 0 240 160"
        fill="none"
        aria-hidden="true"
      >
        <defs>
          <pattern
            id="ss-calm-checker"
            width="20"
            height="20"
            patternUnits="userSpaceOnUse"
          >
            <rect width="10" height="10" fill="#191D24" />
            <rect x="10" width="10" height="10" fill="#13161B" />
            <rect y="10" width="10" height="10" fill="#13161B" />
            <rect x="10" y="10" width="10" height="10" fill="#191D24" />
          </pattern>
        </defs>
        {/* Full-bleed edge-to-edge alpha checkerboard (no wasted outer moat) */}
        <rect x="0" y="0" width="240" height="160" fill="url(#ss-calm-checker)" />
        {/* Symmetrically centered cutout guide: x=[68..172], y=[28..132] */}
        <rect
          x="68"
          y="28"
          width="104"
          height="104"
          rx="22"
          stroke="rgba(255, 255, 255, 0.20)"
          strokeWidth="1.25"
          strokeDasharray="4 4"
        />
        {/* Isolated clean object dead-center at (120, 80) */}
        <g className="mastering-schematic-float">
          <circle
            cx="120"
            cy="80"
            r="32"
            fill="#252A34"
            stroke="#ECEEF2"
            strokeWidth="1.75"
          />
          <path
            d="M107.5 80.5 L116 89 L133.5 71.5"
            stroke="#FE9300"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
      </svg>
    )
  }

  if (kind === "auto-trace") {
    return (
      <svg
        className="mastering-schematic is-auto-trace"
        viewBox="0 0 240 160"
        fill="none"
        aria-hidden="true"
      >
        {/* Full-bleed artboard with subtle center crosshairs (no nested inner box) */}
        <line x1="0" y1="80" x2="240" y2="80" stroke="rgba(255,255,255,0.035)" strokeWidth="1" />
        <line x1="120" y1="0" x2="120" y2="160" stroke="rgba(255,255,255,0.035)" strokeWidth="1" />
        {/* Left raster steps: x=[36..104], y=[56..112] */}
        <path
          d="M36 112 H53 V94 H70 V76 H87 V58 H104"
          stroke="#5E6575"
          strokeWidth="2.4"
          strokeLinecap="square"
        />
        {/* Right smooth Bézier curve & handles: x=[124..200], y=[48..112] -> exact 36px L/R & 44px T/B margin */}
        <g className="mastering-schematic-bezier">
          <line x1="124" y1="112" x2="124" y2="56" stroke="#6E7585" strokeWidth="1.25" />
          <line x1="200" y1="48" x2="156" y2="48" stroke="#6E7585" strokeWidth="1.25" />
          <circle cx="124" cy="56" r="3.4" fill="#13161B" stroke="#9CA2B0" strokeWidth="1.35" />
          <circle cx="156" cy="48" r="3.4" fill="#13161B" stroke="#9CA2B0" strokeWidth="1.35" />
          <path
            d="M124 112 C124 62 158 48 200 48"
            stroke="#ECEEF2"
            strokeWidth="2.6"
            strokeLinecap="round"
          />
          <rect x="120" y="108" width="8" height="8" rx="2" fill="#FE9300" />
          <rect x="152" y="61" width="8" height="8" rx="2" fill="#13161B" stroke="#ECEEF2" strokeWidth="1.6" />
          <rect x="196" y="44" width="8" height="8" rx="2" fill="#FE9300" />
        </g>
      </svg>
    )
  }

  return (
    <svg
      className="mastering-schematic is-optimizer"
      viewBox="0 0 240 160"
      fill="none"
      aria-hidden="true"
    >
      {/* Full-bleed artboard with subtle center crosshairs (no nested inner box) */}
      <line x1="0" y1="80" x2="240" y2="80" stroke="rgba(255,255,255,0.035)" strokeWidth="1" />
      <line x1="120" y1="0" x2="120" y2="160" stroke="rgba(255,255,255,0.035)" strokeWidth="1" />
      {/* Left: unmerged overlapping circles — exact bounds x=[36..104], y=[58..102] */}
      <circle
        cx="58"
        cy="80"
        r="22"
        stroke="#636A7A"
        strokeWidth="1.5"
        strokeDasharray="3.8 3.8"
      />
      <circle
        cx="82"
        cy="80"
        r="22"
        stroke="#636A7A"
        strokeWidth="1.5"
        strokeDasharray="3.8 3.8"
      />
      {/* Subtle center transition arrow at x=[115..125], cy=80 */}
      <path
        d="M115 80 H125 M121.5 76.5 L125 80 L121.5 83.5"
        stroke="#555B68"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* Right: exact boolean arc union of r=22 circles at cx=158 & cx=182 — exact bounds x=[136..204], y=[58..102] (36px margin on both L & R) */}
      <g className="mastering-schematic-weld">
        <path
          d="M 170 61.56 A 22 22 0 1 1 170 98.44 A 22 22 0 1 1 170 61.56 Z"
          fill="#242933"
          stroke="#ECEEF2"
          strokeWidth="2.1"
          strokeLinejoin="round"
        />
        <rect x="166.5" y="58.06" width="7" height="7" rx="1.6" fill="#FE9300" />
        <rect x="166.5" y="94.94" width="7" height="7" rx="1.6" fill="#FE9300" />
      </g>
    </svg>
  )
}

function MasteringGrid({
  jobs,
  onOpenTool,
}: {
  jobs: ToolJobsSnapshot
  onOpenTool: (target: "upscaler" | "remove-bg" | "auto-trace" | "converter") => void
}) {
  const computePercent = (current: number, total: number, explicit?: number) => {
    if (typeof explicit === "number" && explicit > 0) return Math.min(100, Math.round(explicit))
    if (total > 0) return Math.min(100, Math.round((current / total) * 100))
    return 0
  }

  const items: Array<{
    id: "upscaler" | "remove-bg" | "auto-trace" | "converter"
    name: string
    subtitle: string
    footerLine1: string
    footerLine2: string
    isBeta?: boolean
    isRunning: boolean
    progressPercent: number
    progressText: string
    completedCount: number
    queuedCount: number
  }> = [
      {
        id: "upscaler",
        name: "Upscaler",
        subtitle: "JPG / PNG → 4K UHD",
        footerLine1: "Clean batch upscale",
        footerLine2: "Min 3000 px microstock",
        isRunning: jobs.upscaler.running,
        progressPercent: computePercent(
          jobs.upscaler.progress.current,
          jobs.upscaler.progress.total,
          jobs.upscaler.progress.percent
        ),
        progressText:
          jobs.upscaler.progress.total > 0
            ? `${jobs.upscaler.progress.current}/${jobs.upscaler.progress.total} files`
            : jobs.upscaler.stage === "downloading"
              ? "Downloading model…"
              : "Upscaling…",
        completedCount: jobs.upscaler.summary?.succeeded ?? 0,
        queuedCount: jobs.upscaler.items.length,
      },
      {
        id: "remove-bg",
        name: "Remove BG",
        subtitle: "PNG / JPG → Alpha PNG",
        footerLine1: "Halo-free edge cutout",
        footerLine2: "Transparent PNG output",
        isBeta: true,
        isRunning: jobs.bgRemover.running,
        progressPercent: computePercent(
          jobs.bgRemover.progress.current,
          jobs.bgRemover.progress.total,
          jobs.bgRemover.progress.percent
        ),
        progressText:
          jobs.bgRemover.progress.total > 0
            ? `${jobs.bgRemover.progress.current}/${jobs.bgRemover.progress.total} files`
            : jobs.bgRemover.stage === "downloading"
              ? "Downloading model…"
              : "Processing…",
        completedCount: jobs.bgRemover.summary?.succeeded ?? 0,
        queuedCount: jobs.bgRemover.items.length,
      },
      {
        id: "auto-trace",
        name: "Auto-Trace",
        subtitle: "PNG / JPG → EPS-10",
        footerLine1: "Smooth Bézier curves",
        footerLine2: "Ripple-free vector EPS",
        isBeta: true,
        isRunning: jobs.autoTrace.running,
        progressPercent: computePercent(
          jobs.autoTrace.progress.current,
          jobs.autoTrace.progress.total
        ),
        progressText:
          jobs.autoTrace.progress.total > 0
            ? `${jobs.autoTrace.progress.current}/${jobs.autoTrace.progress.total} files`
            : "Tracing…",
        completedCount: jobs.autoTrace.summary?.succeeded ?? 0,
        queuedCount: jobs.autoTrace.items.length,
      },
      {
        id: "converter",
        name: "Vector Optimizer",
        subtitle: "SVG → Clean EPS-10",
        footerLine1: "Weld paths & clean nodes",
        footerLine2: "Agency-ready EPS-10",
        isBeta: true,
        isRunning: jobs.converter.running,
        progressPercent: computePercent(
          jobs.converter.progress.current,
          jobs.converter.progress.total
        ),
        progressText:
          jobs.converter.progress.total > 0
            ? `${jobs.converter.progress.current}/${jobs.converter.progress.total} files`
            : "Optimizing…",
        completedCount: jobs.converter.summary?.succeeded ?? 0,
        queuedCount: jobs.converter.items.length,
      },
    ]

  return (
    <div className="showcase-card-grid">
      {items.map((item, idx) => (
        <button
          type="button"
          key={item.id}
          className={`showcase-card ${item.isRunning ? "is-running" : ""}`}
          style={{ ["--bento-delay" as string]: `${idx * 40}ms` }}
          onClick={() => onOpenTool(item.id)}
        >
          {/* Tier 1: Clean Top Title + Subtitle (Peloton Showcase Reference) */}
          <div className="showcase-card-header">
            <div className="showcase-card-title-row">
              <h2>{item.name}</h2>
              {(item.isRunning || item.isBeta) && (
                <div className="showcase-card-head-right">
                  {item.isRunning && (
                    <span className="showcase-live-dot" title="Running in background" />
                  )}
                  {item.isBeta && (
                    <span className="showcase-beta-pill">Beta</span>
                  )}
                </div>
              )}
            </div>
            <p className="showcase-card-subtitle">{item.subtitle}</p>
          </div>

          {/* Tier 2: Calm Flat-Matte Framed Visual Stage (Zero Gradient Noise) */}
          <div className="showcase-card-stage">
            <MasteringSchematic kind={item.id} />
          </div>

          {/* Tier 3: Split Bottom Row — 2-Line Spec Copy on Left + Compact Pill CTA on Right */}
          <div className="showcase-card-footer">
            <div className="showcase-card-spec">
              {item.isRunning ? (
                <>
                  <span className="showcase-spec-active">
                    {item.progressText} · {item.progressPercent}%
                  </span>
                  <span className="showcase-progress-bar">
                    <span
                      className="showcase-progress-fill"
                      style={{ width: `${Math.max(8, item.progressPercent)}%` }}
                    />
                  </span>
                </>
              ) : item.completedCount > 0 ? (
                <>
                  <span className="showcase-spec-done">
                    ✓ {item.completedCount} {item.completedCount === 1 ? "file" : "files"} ready
                  </span>
                  <span>{item.footerLine2}</span>
                </>
              ) : (
                <>
                  <span>{item.queuedCount > 0 ? `${item.queuedCount} files queued` : item.footerLine1}</span>
                  <span>{item.footerLine2}</span>
                </>
              )}
            </div>

            <span className="showcase-pill-btn">
              {item.isRunning ? "Live" : "Open"}
            </span>
          </div>
        </button>
      ))}
    </div>
  )
}
function LicensePage({
  licenseState,
  claimedKeyNotice,
  checkoutSession,
  onDismissClaimedKey,
  onBuy,
  onFocusCheckout,
  onOpenExternalCheckout,
  onActivatedNewLicense,
  onDeactivate,
}: {
  licenseState: LicenseState | null
  claimedKeyNotice: string
  checkoutSession: LicenseCheckoutSessionState
  onDismissClaimedKey: () => void
  onBuy: (checkoutUrl?: string, planTitle?: string) => void
  onFocusCheckout: () => void
  onOpenExternalCheckout: (checkoutUrl?: string) => void
  onActivatedNewLicense: (nextState: LicenseState, issuedKey?: string) => void
  onDeactivate: () => void
}) {
  const [devicesInfo, setDevicesInfo] = useState<LicenseDevicesResponse | null>(null)
  const [devicesError, setDevicesError] = useState("")
  const [busyDeviceAction, setBusyDeviceAction] = useState(false)
  const [upgradeKey, setUpgradeKey] = useState("")
  const [upgradeBusy, setUpgradeBusy] = useState(false)
  const [upgradeClaimEmail, setUpgradeClaimEmail] = useState("")
  const [upgradeClaimRef, setUpgradeClaimRef] = useState("")
  const [upgradeMessage, setUpgradeMessage] = useState("")

  useEffect(() => {
    if (checkoutSession.detectedRefId) {
      setUpgradeClaimRef((prev) => prev || checkoutSession.detectedRefId)
    }
  }, [checkoutSession.detectedRefId])

  const refreshDevices = async () => {
    setDevicesError("")
    try {
      const result = await invoke<LicenseDevicesResponse>("list_license_devices")
      setDevicesInfo(result)
    } catch (error) {
      setDevicesError(typeof error === "string" ? error : "Unable to load devices")
    }
  }

  useEffect(() => {
    if (licenseState?.activation_id) {
      void refreshDevices()
    }
  }, [licenseState?.activation_id])

  const handleDeactivateThisDevice = async () => {
    setBusyDeviceAction(true)
    try {
      await onDeactivate()
    } finally {
      setBusyDeviceAction(false)
    }
  }

  const handleActivateUpgradeKey = async () => {
    if (!upgradeKey.trim()) {
      setDevicesError("Masukkan License Key baru terlebih dahulu.")
      return
    }
    setUpgradeBusy(true)
    setDevicesError("")
    setUpgradeMessage("")
    try {
      const next = await invoke<LicenseState>("activate_license", {
        licenseKey: upgradeKey.trim(),
      })
      onActivatedNewLicense(next)
      setUpgradeKey("")
      setUpgradeMessage(`Lisensi berhasil diperbarui ke paket ${licensePlanLabel(next.plan)}.`)
      void refreshDevices()
    } catch (err) {
      setDevicesError(typeof err === "string" ? err : "Gagal mengaktifkan License Key.")
    } finally {
      setUpgradeBusy(false)
    }
  }

  const handleClaimOrderInline = async () => {
    if (!upgradeClaimEmail.trim() || !upgradeClaimRef.trim()) {
      setDevicesError("Masukkan Email pembelian dan Ref ID transaksi Lynk.id.")
      return
    }
    setUpgradeBusy(true)
    setDevicesError("")
    setUpgradeMessage("")
    try {
      const res = await invoke<ClaimLynkOrderResult>("claim_lynk_order", {
        email: upgradeClaimEmail.trim(),
        refId: upgradeClaimRef.trim(),
      })
      onActivatedNewLicense(res.state, res.license_key)
      setUpgradeClaimRef("")
      setUpgradeMessage(`Pesanan Lynk.id berhasil diklaim (${licensePlanLabel(res.state.plan)}).`)
      void refreshDevices()
    } catch (err) {
      setDevicesError(typeof err === "string" ? err : "Gagal mengklaim pesanan Lynk.id.")
    } finally {
      setUpgradeBusy(false)
    }
  }

  return (
    <div className="feature-page">
      {claimedKeyNotice && (
        <div className="claimed-key-banner">
          <strong>Simpan License Key Resmi Anda (Hanya Ditampilkan Sekali):</strong>
          <code>{claimedKeyNotice}</code>
          <div className="dialog-actions">
            <button
              type="button"
              className="secondary"
              onClick={() => {
                void navigator.clipboard?.writeText(claimedKeyNotice)
              }}
            >
              Salin Key
            </button>
            <button type="button" className="primary" onClick={onDismissClaimedKey}>
              Sudah Saya Simpan
            </button>
          </div>
        </div>
      )}

      {checkoutSession.isOpen && (
        <div className="checkout-live-bar">
          <div className="checkout-live-info">
            <span className="checkout-live-dot" aria-hidden="true" />
            <div>
              <strong>
                Jendela Checkout Paket {checkoutSession.planTitle || "Lisensi"} sedang aktif
              </strong>
              <span>
                Selesaikan pembayaran di pop-up StockStudio Pro, atau buka di browser luar jika Anda ingin memakai metode autofill browser Anda.
              </span>
            </div>
          </div>
          <div className="checkout-live-actions">
            <button
              type="button"
              className="checkout-bar-btn"
              onClick={onFocusCheckout}
            >
              Tampilkan Pop-up
            </button>
            <button
              type="button"
              className="checkout-bar-btn is-subtle"
              onClick={() => onOpenExternalCheckout(checkoutSession.url)}
            >
              Buka di Browser Luar
            </button>
          </div>
        </div>
      )}

      <div className="plan-grid">
        {plans.map((plan, idx) => (
          <section
            className={`plan-card ${plan.featured ? "plan-card--featured" : ""}`}
            key={plan.id}
            style={{ ["--bento-delay" as string]: `${idx * 45}ms` }}
          >
            <div className="plan-card-head">
              <div className="plan-card-name">{plan.name}</div>
              {plan.badgePrimary && (
                <span className="plan-pill-best">{plan.badgePrimary}</span>
              )}
            </div>

            <div className="plan-card-price-wrap">
              <span className="plan-card-strike-slot">
                {plan.originalPrice ? <s>{plan.originalPrice}</s> : "\u00A0"}
              </span>
              <strong className="tabular-nums">{plan.price}</strong>
            </div>

            <div className="plan-card-subprice">
              {plan.monthlyEquivalent} · {plan.deviceQuota}
            </div>

            <div className="plan-card-divider" aria-hidden="true" />

            {plan.decoyCallout && (
              <div className="plan-card-decoy-box">{plan.decoyCallout}</div>
            )}

            <ul className="plan-card-features">
              {plan.features.map((feat) => (
                <li key={feat}>
                  <svg
                    className="plan-card-check"
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                  <span>{feat}</span>
                </li>
              ))}
            </ul>

            <button
              type="button"
              className="plan-cta-secondary"
              onClick={() => onBuy(plan.checkoutUrl, plan.name)}
            >
              {plan.ctaLabel}
            </button>
          </section>
        ))}
      </div>
      <section className="license-info">
        <div className="eyebrow">CURRENT LICENSE</div>
        <h2>Current License</h2>
        <div className="license-stats">
          <span>
            <b>Plan</b>
            {licenseState ? licensePlanLabel(licenseState.plan) : "—"}
          </span>
          <span>
            <b>Type</b>
            {licenseTypeLabel(licenseState)}
          </span>
          <span>
            <b>Status</b>
            {licenseState ? licenseStatusLabel(licenseState.status, licenseState.is_offline_grace) : "Unavailable"}
          </span>
          <span>
            <b>Valid Until</b>
            {licenseExpiryLabel(licenseState)}
          </span>
          <span>
            <b>Active Devices</b>
            {devicesInfo
              ? `${devicesInfo.devices_used} / ${devicesInfo.device_limit} Devices`
              : licenseDevicesLabel(licenseState)}
          </span>
        </div>

        {!licenseState?.lifetime && (
          <div className="license-upgrade-grid">
            <div className="license-upgrade-box">
              <h3>Upgrade dengan License Key</h3>
              <p>Sudah menerima License Key dari email setelah pembelian di Lynk.id? Masukkan di sini untuk langsung upgrade.</p>
              <div className="license-upgrade-row">
                <input
                  value={upgradeKey}
                  onChange={(e) => setUpgradeKey(e.target.value)}
                  placeholder="SSPRO-XXXX-XXXX-XXXX-XXXX"
                  onKeyDown={(e) => e.key === "Enter" && void handleActivateUpgradeKey()}
                />
                <button
                  type="button"
                  className="primary"
                  disabled={upgradeBusy}
                  onClick={() => void handleActivateUpgradeKey()}
                >
                  Aktifkan
                </button>
              </div>
            </div>

            <div className="license-upgrade-box">
              <h3>Klaim Pesanan Lynk.id (Tanpa Menunggu Email)</h3>
              <p>Masukkan Email pembelian dan Ref ID bukti transaksi Lynk.id untuk klaim &amp; aktifkan otomatis.</p>
              <div className="license-claim-inputs">
                <input
                  type="email"
                  value={upgradeClaimEmail}
                  onChange={(e) => setUpgradeClaimEmail(e.target.value)}
                  placeholder="Email pembelian di Lynk.id"
                />
                <div className="license-upgrade-row">
                  <input
                    value={upgradeClaimRef}
                    onChange={(e) => setUpgradeClaimRef(e.target.value)}
                    placeholder="Ref ID Transaksi Lynk.id"
                    onKeyDown={(e) => e.key === "Enter" && void handleClaimOrderInline()}
                  />
                  <button
                    type="button"
                    className="btn-brand-orange"
                    disabled={upgradeBusy}
                    onClick={() => void handleClaimOrderInline()}
                  >
                    Klaim
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {upgradeMessage && <p className="plan-card-subprice">{upgradeMessage}</p>}
        {devicesError && <p className="dialog-error">{devicesError}</p>}
        {licenseState?.activation_id && (
          <div className="dialog-actions">
            <button className="secondary" disabled={busyDeviceAction} onClick={() => void refreshDevices()}>
              Refresh Devices
            </button>
            <button className="danger" disabled={busyDeviceAction} onClick={() => void handleDeactivateThisDevice()}>
              {busyDeviceAction ? "Deactivating…" : "Deactivate This Device"}
            </button>
          </div>
        )}
      </section>
    </div>
  )
}
function AccountProvidersGrid({
  accounts,
  liveSessionIds,
  onSelectProvider,
}: {
  accounts: Account[]
  liveSessionIds: string[]
  onSelectProvider: (provider: AccountProviderId) => void
}) {
  const providerMetaPresentation: Record<
    AccountProviderId,
    {
      subtitle: string
      domain: string
      capabilities: Array<{ label: string; icon: "sparkles" | "code" | "shield" | "image" }>
    }
  > = {
    "google-flow": {
      subtitle: "Visual Asset Studio",
      domain: "flow.google",
      capabilities: [
        { label: "Asset Creator", icon: "image" },
        { label: "Studio Tools", icon: "sparkles" },
        { label: "Isolated", icon: "shield" },
      ],
    },
    gemini: {
      subtitle: "Google AI Workspace",
      domain: "gemini.google.com",
      capabilities: [
        { label: "Motion Code", icon: "code" },
        { label: "Canvas AI", icon: "sparkles" },
        { label: "Isolated", icon: "shield" },
      ],
    },
    chatgpt: {
      subtitle: "OpenAI Workspace",
      domain: "chatgpt.com",
      capabilities: [
        { label: "Motion Code", icon: "code" },
        { label: "Prompt AI", icon: "sparkles" },
        { label: "Isolated", icon: "shield" },
      ],
    },
    claude: {
      subtitle: "Anthropic Workspace",
      domain: "claude.ai",
      capabilities: [
        { label: "Motion Code", icon: "code" },
        { label: "Code & Copy", icon: "sparkles" },
        { label: "Isolated", icon: "shield" },
      ],
    },
  }

  const renderCapIcon = (kind: "sparkles" | "code" | "shield" | "image") => {
    const common = {
      width: 14,
      height: 14,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 1.85,
      strokeLinecap: "round" as const,
      strokeLinejoin: "round" as const,
      "aria-hidden": true,
    }
    if (kind === "image") {
      return (
        <svg {...common}>
          <rect x="3" y="4" width="18" height="16" rx="2.5" />
          <circle cx="8.5" cy="9.5" r="1.5" />
          <path d="m21 16-5.2-5.2L6 20" />
        </svg>
      )
    }
    if (kind === "code") {
      return (
        <svg {...common}>
          <polyline points="16 18 22 12 16 6" />
          <polyline points="8 6 2 12 8 18" />
        </svg>
      )
    }
    if (kind === "shield") {
      return (
        <svg {...common}>
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
        </svg>
      )
    }
    return (
      <svg {...common}>
        <path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z" />
      </svg>
    )
  }

  return (
    <div className="acc-providers-grid">
      {ACCOUNT_PROVIDERS.map((prov, idx) => {
        const provAccounts = accounts.filter(
          (a) => normalizeAccountProvider(a.provider) === prov.id
        )
        const count = provAccounts.length
        const liveCount = provAccounts.filter((a) =>
          liveSessionIds.includes(a.id)
        ).length
        const meta = providerMetaPresentation[prov.id]

        return (
          <button
            type="button"
            className={`mi-agency-card ${liveCount > 0 ? "is-live-card" : ""}`}
            key={prov.id}
            style={{ ["--bento-delay" as string]: `${idx * 45}ms` }}
            onClick={() => onSelectProvider(prov.id)}
          >
            {/* Row 1: Provider Name/Subtitle + Outlined Accounts Count Pill */}
            <div className="mi-agency-card-head">
              <div className="mi-agency-card-titles">
                <h2>{prov.name}</h2>
                <p>{meta.subtitle}</p>
              </div>
              <span
                className={`mi-agency-kw-pill ${
                  liveCount > 0
                    ? "is-live-pill"
                    : count === 0
                    ? "is-muted-pill"
                    : ""
                }`}
              >
                {liveCount > 0 ? (
                  <>
                    <span className="acc-pill-live-dot" aria-hidden="true" />
                    <span>{liveCount} LIVE</span>
                  </>
                ) : (
                  <>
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
                      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                      <circle cx="9" cy="7" r="4" />
                      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
                      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
                    </svg>
                    <span>
                      {count} {count === 1 ? "ACCOUNT" : "ACCOUNTS"}
                    </span>
                  </>
                )}
              </span>
            </div>

            <div className="mi-agency-card-divider" aria-hidden="true" />

            {/* Row 2: Concentric Brand Logo Ring | Vertical Rule | Capabilities + Session Capsule */}
            <div className="mi-agency-card-body">
              <div className="mi-agency-logo-ring">
                <div className="mi-agency-logo-core is-provider-logo">
                  <ProviderBrandLogo provider={prov.id} size={44} />
                </div>
              </div>

              <div className="mi-agency-vsep" aria-hidden="true" />

              <div className="mi-agency-info-col">
                <div className="mi-agency-cats-row">
                  {meta.capabilities.map((cap, cIdx) => (
                    <span className="mi-agency-cat-item" key={cap.label}>
                      {cIdx > 0 && (
                        <span className="mi-agency-cat-sep" aria-hidden="true" />
                      )}
                      <span className="mi-agency-cat-icon">
                        {renderCapIcon(cap.icon)}
                      </span>
                      <span>{cap.label}</span>
                    </span>
                  ))}
                </div>

                <div className="mi-agency-gems-pill">
                  <span
                    className={`mi-agency-gems-icon ${
                      liveCount > 0 ? "is-live-text" : count === 0 ? "is-muted-text" : ""
                    }`}
                    aria-hidden="true"
                  >
                    {liveCount > 0 ? (
                      <span className="acc-pill-live-dot" />
                    ) : (
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                        <path d="m9 12 2 2 4-4" />
                      </svg>
                    )}
                  </span>
                  <span>
                    {liveCount > 0 ? (
                      <>
                        <strong>{liveCount}</strong> active{" "}
                        {liveCount === 1 ? "session" : "sessions"} running
                      </>
                    ) : count > 0 ? (
                      <>
                        <strong>{count}</strong> isolated{" "}
                        {count === 1 ? "profile" : "profiles"} ready
                      </>
                    ) : (
                      "Ready to add isolated accounts"
                    )}
                  </span>
                </div>
              </div>
            </div>

            {/* Row 3: Official Domain + Clean Brand Orange "Open" Pill */}
            <div className="mi-agency-card-foot">
              <span className="mi-agency-updated">{meta.domain}</span>
              <span className="mi-agency-open-pill">Open</span>
            </div>
          </button>
        )
      })}
    </div>
  )
}

function AddAccountCard({
  providerName,
  onAdd,
}: {
  providerName: string
  onAdd: () => void
}) {
  return (
    <button type="button" className="acc-add-editorial-card" onClick={onAdd}>
      <span className="acc-add-icon-ring" aria-hidden="true">
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M12 5v14M5 12h14" />
        </svg>
      </span>
      <span className="acc-add-text">
        <b>Add {providerName} Account</b>
        <small>Create another isolated {providerName} cookie session</small>
      </span>
    </button>
  )
}

function Card({
  a,
  index = 0,
  isLive = false,
  menuOpen,
  onMenu,
  onOpen,
  onDelete,
  onRename,
  dragEnabled,
  isDragging,
  isDropTarget,
  onPointerDown,
}: {
  a: Account
  index?: number
  isLive?: boolean
  menuOpen: boolean
  onMenu: () => void
  onOpen: () => void
  onDelete: () => void
  onRename: () => void
  dragEnabled: boolean
  isDragging: boolean
  isDropTarget: boolean
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void
}) {
  const provId = normalizeAccountProvider(a.provider)
  const provMeta = getAccountProviderMeta(provId)
  return (
    <article
      data-account-id={a.id}
      onPointerDown={onPointerDown}
      style={{ ["--bento-delay" as string]: `${index * 35}ms` }}
      className={`mi-agency-card acc-profile-card ${
        isLive ? "is-live-card" : ""
      } ${menuOpen ? "is-menu-open" : ""} ${
        dragEnabled ? "is-draggable" : ""
      } ${isDragging ? "is-dragging" : ""} ${
        isDropTarget ? "is-drop-target" : ""
      }`}
    >
      {/* Row 1: Account Name + Provider/Email Subtitle + Status Pill & Overflow Menu */}
      <div className="mi-agency-card-head">
        <div className="mi-agency-card-titles">
          <h2>{a.name}</h2>
          <p>{a.email || `${provMeta.name} Isolated Profile`}</p>
        </div>

        <div className="acc-card-head-actions">
          <span
            className={`mi-agency-kw-pill ${
              isLive ? "is-live-pill" : "is-muted-pill"
            }`}
          >
            {isLive ? (
              <>
                <span className="acc-pill-live-dot" aria-hidden="true" />
                <span>LIVE</span>
              </>
            ) : (
              <span>READY</span>
            )}
          </span>

          <div className="menu-wrap">
            <button
              type="button"
              className="acc-more-btn"
              aria-label={`More options for ${a.name}`}
              onClick={onMenu}
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
              >
                <circle cx="5" cy="12" r="1.8" />
                <circle cx="12" cy="12" r="1.8" />
                <circle cx="19" cy="12" r="1.8" />
              </svg>
            </button>
            {menuOpen && (
              <div className="account-menu">
                <button type="button" onClick={onRename}>
                  Rename
                </button>
                <div className="menu-rule" />
                <button type="button" className="menu-danger" onClick={onDelete}>
                  Delete Account
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="mi-agency-card-divider" aria-hidden="true" />

      {/* Row 2: Concentric Avatar/Brand Ring | Vertical Rule | Profile Tags + Session Capsule */}
      <div className="mi-agency-card-body">
        <div className="mi-agency-logo-ring is-compact">
          <div className="mi-agency-logo-core is-provider-logo">
            <ProviderBrandLogo
              provider={provId}
              size={44}
              customAvatarUrl={a.avatarUrl}
            />
          </div>
        </div>

        <div className="mi-agency-vsep is-compact" aria-hidden="true" />

        <div className="mi-agency-info-col">
          <div className="mi-agency-cats-row">
            <span className="mi-agency-cat-item">
              <span className="mi-agency-cat-icon">
                <svg
                  width="13.5"
                  height="13.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="3" y="11" width="18" height="11" rx="2" />
                  <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                </svg>
              </span>
              <span>Isolated Cookie</span>
            </span>
            <span className="mi-agency-cat-item">
              <span className="mi-agency-cat-sep" aria-hidden="true" />
              <span>{provMeta.shortName}</span>
            </span>
          </div>

          <div className="mi-agency-gems-pill">
            <span
              className={`mi-agency-gems-icon ${isLive ? "is-live-text" : ""}`}
              aria-hidden="true"
            >
              {isLive ? (
                <span className="acc-pill-live-dot" />
              ) : (
                <svg
                  width="13.5"
                  height="13.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              )}
            </span>
            <span>
              {isLive ? (
                <strong>Active session running</strong>
              ) : (
                "Persistent sign-in ready"
              )}
            </span>
          </div>
        </div>
      </div>

      {/* Row 3: Clean SVG Quick Actions (Rename / Remove) + Compact Brand Orange Pill */}
      <div className="mi-agency-card-foot">
        <div className="acc-quick-actions">
          <button type="button" className="acc-quick-link" onClick={onRename}>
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
              <path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
            </svg>
            <span>Rename</span>
          </button>
          <button
            type="button"
            className="acc-quick-link is-danger"
            onClick={onDelete}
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
              <path d="M3 6h18" />
              <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
              <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
            </svg>
            <span>Remove</span>
          </button>
        </div>

        <button
          type="button"
          className="mi-agency-open-pill"
          onClick={onOpen}
        >
          {isLive ? "Resume" : "Open"}
        </button>
      </div>
    </article>
  )
}
function DragPreview({
  account,
  point,
  offset,
}: {
  account: Account | null
  point: { x: number; y: number }
  offset: { x: number; y: number }
}) {
  if (!account) return null
  const provId = normalizeAccountProvider(account.provider)
  const provMeta = getAccountProviderMeta(provId)
  return (
    <div className="custom-drag-layer" aria-hidden="true">
      <article
        className="mi-agency-card acc-profile-card acc-drag-preview"
        style={{
          transform: `translate3d(${point.x - offset.x}px, ${
            point.y - offset.y
          }px, 0) scale(1.02) rotate(1.2deg)`,
        }}
      >
        <div className="mi-agency-card-head">
          <div className="mi-agency-card-titles">
            <h2>{account.name}</h2>
            <p>{account.email || `${provMeta.name} Isolated Profile`}</p>
          </div>
          <span className="mi-agency-kw-pill is-muted-pill">MOVING</span>
        </div>
        <div className="mi-agency-card-divider" />
        <div className="mi-agency-card-body">
          <div className="mi-agency-logo-ring is-compact">
            <div className="mi-agency-logo-core is-provider-logo">
              <ProviderBrandLogo
                provider={provId}
                size={44}
                customAvatarUrl={account.avatarUrl}
              />
            </div>
          </div>
          <div className="mi-agency-vsep is-compact" />
          <div className="mi-agency-info-col">
            <div className="mi-agency-cats-row">
              <span className="mi-agency-cat-item">
                <span>Isolated Cookie</span>
              </span>
              <span className="mi-agency-cat-item">
                <span className="mi-agency-cat-sep" />
                <span>{provMeta.shortName}</span>
              </span>
            </div>
            <div className="mi-agency-gems-pill">
              <span>Reordering account position…</span>
            </div>
          </div>
        </div>
      </article>
    </div>
  )
}
function Settings({
  profile,
  appVersion,
  onAvatarChange,
  onNavigate,
}: {
  profile: { name: string; avatar: string | null }
  appVersion: string
  onAvatarChange: (avatar: string | null) => void
  onNavigate: (targetView: string) => void
}) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  type InlineUpdatePhase =
    | "idle"
    | "checking"
    | "upToDate"
    | "available"
    | "downloading"
    | "installing"
    | "relaunching"
    | "error"
  const [updatePhase, setUpdatePhase] = useState<InlineUpdatePhase>("idle")
  const [availableUpdate, setAvailableUpdate] = useState<Update | null>(null)
  const [latestVersion, setLatestVersion] = useState("")
  const [downloaded, setDownloaded] = useState(0)
  const [contentLength, setContentLength] = useState<number | null>(null)
  const checkingRef = useRef(false)

  const handlePickAvatar = (file?: File | null) => {
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === "string") {
        onAvatarChange(reader.result)
      }
    }
    reader.readAsDataURL(file)
  }

  const handleCheckUpdates = async () => {
    if (checkingRef.current) return
    checkingRef.current = true
    setUpdatePhase("checking")
    try {
      const update = await check()
      setAvailableUpdate(update)
      if (!update) {
        setLatestVersion(appVersion || APP_VERSION)
        setUpdatePhase("upToDate")
        return
      }
      setLatestVersion(update.version)
      setUpdatePhase("available")
    } catch {
      setAvailableUpdate(null)
      setUpdatePhase("error")
    } finally {
      checkingRef.current = false
    }
  }

  const handleInstallUpdate = async () => {
    if (!availableUpdate) return
    setDownloaded(0)
    setContentLength(null)
    setUpdatePhase("downloading")
    try {
      await availableUpdate.downloadAndInstall((event) => {
        if (event.event === "Started") {
          setContentLength(event.data.contentLength ?? null)
          setDownloaded(0)
        } else if (event.event === "Progress") {
          setDownloaded((val) => val + event.data.chunkLength)
        } else if (event.event === "Finished") {
          setUpdatePhase("installing")
        }
      })
      setUpdatePhase("relaunching")
      await relaunch()
    } catch {
      setUpdatePhase("error")
    }
  }

  const downloadPercent = contentLength
    ? Math.min(100, Math.round((downloaded / contentLength) * 100))
    : null
  const updateBusy =
    updatePhase === "checking" ||
    updatePhase === "downloading" ||
    updatePhase === "installing" ||
    updatePhase === "relaunching"

  const workflowGuides: Array<{
    step: string
    title: string
    tag: string
    description: string
    icon: SidebarIconName
    targetView: string
  }> = [
    {
      step: "01",
      title: "Multi-Account AI",
      tag: "4 AI Platforms",
      description:
        "Manage unlimited isolated Google Flow, Gemini, ChatGPT, and Claude sessions without mixing cookies.",
      icon: "accounts",
      targetView: "accounts",
    },
    {
      step: "02",
      title: "Market Insight",
      tag: "Agency Research",
      description:
        "Explore validated microstock keywords, timing verdicts, and Hidden Gems before producing new assets.",
      icon: "market-insight",
      targetView: "market-insight",
    },
    {
      step: "03",
      title: "Asset Creator",
      tag: "Visual Studio",
      description:
        "Generate stock photos, backgrounds, isolated elements, 3D illustrations, and posters via your Flow account.",
      icon: "sparkles",
      targetView: "asset-creator",
    },
    {
      step: "04",
      title: "Motion Studio",
      tag: "MP4 · MOV Alpha · GIF",
      description:
        "Turn prompts or reference images into seamless looping procedural animations ready for 4K export.",
      icon: "video",
      targetView: "motion-studio",
    },
    {
      step: "05",
      title: "Mastering Suite",
      tag: "4 Local Engines",
      description:
        "Upscale past 3000 px, remove backgrounds cleanly, auto-trace rasters, and optimize microstock EPS vectors.",
      icon: "layers",
      targetView: "mastering",
    },
    {
      step: "06",
      title: "AI Metadata",
      tag: "6 Agency CSVs",
      description:
        "Generate SEO titles and keywords automatically, embed IPTC/EXIF data, and export multi-agency CSV files.",
      icon: "tag",
      targetView: "metadata",
    },
  ]

  const activeVersionLabel = `v${appVersion || APP_VERSION}`

  return (
    <div className="ps-page">
      {/* Row 1: Two Balanced Flat-Matte Identity & Privacy Cards */}
      <div className="ps-top-grid">
        <article
          className="ps-card"
          style={{ ["--bento-delay" as string]: "0ms" }}
        >
          <div className="ps-card-head">
            <div className="ps-card-titles">
              <h2>StockStudio Pro Profile</h2>
              <p>Local desktop workspace &amp; application build</p>
            </div>
            {updatePhase === "available" && latestVersion ? (
              <span className="ps-status-pill is-orange">
                UPDATE v{latestVersion}
              </span>
            ) : updatePhase === "upToDate" ? (
              <span className="ps-local-pill">UP TO DATE</span>
            ) : (
              <span className="ps-status-pill">{activeVersionLabel}</span>
            )}
          </div>

          <div className="ps-divider" aria-hidden="true" />

          <div className="ps-profile-row">
            <div
              className="ps-avatar-ring"
              role="button"
              tabIndex={0}
              aria-label="Change profile photo"
              title="Change profile photo"
              onClick={() => fileInputRef.current?.click()}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault()
                  fileInputRef.current?.click()
                }
              }}
            >
              <div className="ps-avatar-core">
                {profile.avatar ? (
                  <img src={profile.avatar} alt="StockStudio Pro profile" />
                ) : (
                  <img
                    className="ps-avatar-fallback"
                    src={brandLogoWhite}
                    alt="StockStudio Pro"
                  />
                )}
              </div>
              <span className="ps-avatar-edit-badge" aria-hidden="true">
                <svg
                  width="11"
                  height="11"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M12 20h9" />
                  <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                </svg>
              </span>
              <input
                ref={fileInputRef}
                id="profile-avatar-input"
                type="file"
                accept="image/*"
                className="ps-avatar-file-input"
                onChange={(e) => {
                  handlePickAvatar(e.target.files?.[0])
                  e.currentTarget.value = ""
                }}
              />
            </div>

            <div className="ps-vsep" aria-hidden="true" />

            <div className="ps-profile-meta">
              <span className="ps-meta-label">Your StockStudio Pro profile</span>
              <p className="ps-meta-desc">
                Displayed on your sidebar &amp; local account manager.
              </p>
              <div className="ps-profile-actions">
                <button
                  type="button"
                  className="ps-action-pill"
                  onClick={() => fileInputRef.current?.click()}
                >
                  Change Photo
                </button>
                {profile.avatar && (
                  <button
                    type="button"
                    className="ps-reset-btn"
                    onClick={() => onAvatarChange(null)}
                  >
                    Reset
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="ps-info-panel ps-version-panel">
            <div className="ps-version-row">
              <div className="ps-info-icon" aria-hidden="true">
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polygon points="12 2 2 7 12 12 22 7 12 2" />
                  <polyline points="2 17 12 22 22 17" />
                  <polyline points="2 12 12 17 22 12" />
                </svg>
              </div>
              <div className="ps-info-copy">
                <div className="ps-info-title-row">
                  <strong>StockStudio Pro</strong>
                  <span className="ps-version-tag">{activeVersionLabel}</span>
                </div>
                <p>
                  {updatePhase === "available" && latestVersion
                    ? `Version ${latestVersion} is ready to download and install.`
                    : updatePhase === "upToDate"
                      ? "You are running the latest version of StockStudio Pro."
                      : updatePhase === "downloading"
                        ? downloadPercent !== null
                          ? `Downloading update… ${downloadPercent}%`
                          : `Downloading update… ${Math.round(downloaded / 1024)} KB`
                        : updatePhase === "installing"
                          ? "Installing update…"
                          : updatePhase === "relaunching"
                            ? "Relaunching StockStudio Pro…"
                            : updatePhase === "error"
                              ? "Could not reach update server. Check connection and retry."
                              : "All-in-one microstock creative, motion, mastering & metadata suite."}
                </p>
              </div>
              {updatePhase === "available" && availableUpdate ? (
                <button
                  type="button"
                  className="ps-action-pill is-brand"
                  disabled={updateBusy}
                  onClick={() => void handleInstallUpdate()}
                >
                  Update Now
                </button>
              ) : (
                <button
                  type="button"
                  className="ps-action-pill"
                  disabled={updateBusy}
                  onClick={() => void handleCheckUpdates()}
                >
                  {updatePhase === "checking"
                    ? "Checking…"
                    : updatePhase === "downloading" ||
                        updatePhase === "installing" ||
                        updatePhase === "relaunching"
                      ? "Updating…"
                      : updatePhase === "error"
                        ? "Retry Check"
                        : "Check Updates"}
                </button>
              )}
            </div>
          </div>
        </article>

        <article
          className="ps-card"
          style={{ ["--bento-delay" as string]: "45ms" }}
        >
          <div className="ps-card-head">
            <div className="ps-card-titles">
              <h2>Privacy &amp; Security</h2>
              <p>Your accounts &amp; assets stay under your control</p>
            </div>
            <span
              className="ps-local-pill"
              title="All profile, cookie, and asset processing stays on this device"
            >
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.1"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                <polyline points="9 12 11 14 15 10" />
              </svg>
              <span>LOCAL ONLY</span>
            </span>
          </div>

          <div className="ps-divider" aria-hidden="true" />

          <div className="ps-info-panel ps-privacy-panel">
            <div className="ps-info-item">
              <div className="ps-info-icon" aria-hidden="true">
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                  <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                </svg>
              </div>
              <div className="ps-info-copy">
                <strong>Direct Platform Sign-In</strong>
                <p>
                  Sign in directly inside Google Flow, Gemini, ChatGPT, or Claude. Passwords and credentials are never captured or stored.
                </p>
              </div>
            </div>

            <div className="ps-info-sep" aria-hidden="true" />

            <div className="ps-info-item">
              <div className="ps-info-icon" aria-hidden="true">
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="2" y="3" width="20" height="14" rx="2" />
                  <line x1="8" y1="21" x2="16" y2="21" />
                  <line x1="12" y1="17" x2="12" y2="21" />
                </svg>
              </div>
              <div className="ps-info-copy">
                <strong>Isolated Multi-Account Sessions</strong>
                <p>
                  Each account runs in its own sandboxed local profile on this device with zero cookie crossover.
                </p>
              </div>
            </div>

            <div className="ps-info-sep" aria-hidden="true" />

            <div className="ps-info-item">
              <div className="ps-info-icon" aria-hidden="true">
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                  <path d="m9 12 2 2 4-4" />
                </svg>
              </div>
              <div className="ps-info-copy">
                <strong>Local Desktop Processing</strong>
                <p>
                  Upscaling, background removal, vector tracing, motion rendering, and EXIF metadata run locally on your machine.
                </p>
              </div>
            </div>
          </div>
        </article>
      </div>

      {/* Section Title Above Row 2 */}
      <div className="ps-section-head">
        <div className="eyebrow">WORKFLOW GUIDE</div>
        <h2>Quick Workflow Guide</h2>
        <p>
          Six core modules designed to take your microstock assets from niche research to multi-agency export.
        </p>
      </div>

      {/* Row 2: 6 Flat-Matte Workflow Guide Cards (3x2 Grid) */}
      <div className="ps-guide-grid">
        {workflowGuides.map((guide, idx) => (
          <button
            key={guide.step}
            type="button"
            className="ps-guide-card"
            style={{ ["--bento-delay" as string]: `${90 + idx * 40}ms` }}
            onClick={() => onNavigate(guide.targetView)}
          >
            <div className="ps-guide-top">
              <div className="ps-guide-title-group">
                <span className="ps-guide-icon">
                  <SidebarIcon name={guide.icon} size={16} />
                </span>
                <h3>{guide.title}</h3>
              </div>
              <span className="ps-guide-step-pill">STEP {guide.step}</span>
            </div>

            <div className="ps-divider" aria-hidden="true" />

            <p className="ps-guide-desc">{guide.description}</p>

            <div className="ps-guide-footer">
              <span className="ps-guide-tag">{guide.tag}</span>
              <span className="ps-guide-open-pill">Open</span>
            </div>
          </button>
        ))}
      </div>
    </div>
  )
}
let flowShellOpenSequence = 0

function FlowShell({
  account,
  accounts,
  liveSessionIds,
  toolId,
  targetUrl,
  toolName,
  isBackgroundStudio,
  hasExistingBgSession,
  studioBadgeLabel,
  hasExistingToolSession,
  fullView,
  navigatorOpen,
  onToggleFullView,
  onToggleNavigator,
  onSelectAccount,
  onAddAccount,
  activeDownloadsCount = 0,
  onOpenDownloads,
  onSessionUpdated,
  motionBridgeActive = false,
  onReturnToMotionStudio,
  onBack,
}: {
  account: Account
  accounts: Account[]
  liveSessionIds: string[]
  toolId: string | null
  targetUrl: string | null
  toolName: string | null
  isBackgroundStudio?: boolean
  hasExistingBgSession?: boolean
  studioBadgeLabel?: string
  hasExistingToolSession?: boolean
  fullView: boolean
  navigatorOpen: boolean
  onToggleFullView: () => void
  onToggleNavigator: () => void
  onSelectAccount: (account: Account) => void
  onAddAccount: () => void
  activeDownloadsCount?: number
  onOpenDownloads: () => void
  onSessionUpdated: () => void
  motionBridgeActive?: boolean
  onReturnToMotionStudio?: () => void
  onBack: () => void
}) {
  const [status, setStatus] = useState("Loading Google Flow...")
  const [sessionState, setSessionState] = useState<"loading" | "ready" | "error">("loading")
  const [sessionError, setSessionError] = useState<string | null>(null)
  const [canGoBack, setCanGoBack] = useState(false)
  const [canGoForward, setCanGoForward] = useState(false)
  const [isNavigating, setIsNavigating] = useState(false)
  const [bridgeCopiedStep, setBridgeCopiedStep] = useState<"img" | "prompt" | null>(() => {
    if (!motionBridgeActive) return null
    return getMotionSession().bridgeImageDataUrl ? "img" : "prompt"
  })
  const bridgeSession = motionBridgeActive ? getMotionSession() : null
  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuWrapRef = useRef<HTMLDivElement>(null)
  const accountsRef = useRef(accounts)
  const onSelectAccountRef = useRef(onSelectAccount)
  const onAddAccountRef = useRef(onAddAccount)
  accountsRef.current = accounts
  onSelectAccountRef.current = onSelectAccount
  onAddAccountRef.current = onAddAccount
  useEffect(() => {
    let unlistenSwitch: (() => void) | null = null
    let unlistenAdd: (() => void) | null = null
    let mounted = true
    void listen<string>("stockstudio-account-switch", (event) => {
      if (!mounted) return
      const candidate = accountsRef.current.find((item) => item.id === event.payload)
      if (candidate) {
        onSelectAccountRef.current(candidate)
      }
    }).then((fn) => {
      if (mounted) unlistenSwitch = fn
      else fn()
    })
    void listen("stockstudio-account-add", () => {
      if (!mounted) return
      onAddAccountRef.current()
    }).then((fn) => {
      if (mounted) unlistenAdd = fn
      else fn()
    })
    return () => {
      mounted = false
      if (unlistenSwitch) unlistenSwitch()
      if (unlistenAdd) unlistenAdd()
      void invoke("hide_account_switcher_popover").catch(() => { })
    }
  }, [])
  useEffect(() => {
    if (!navigatorOpen) return
    const onPointerDown = (event: MouseEvent) => {
      if (!menuWrapRef.current?.contains(event.target as Node)) {
        onToggleNavigator()
      }
    }
    window.addEventListener("mousedown", onPointerDown)
    return () => window.removeEventListener("mousedown", onPointerDown)
  }, [navigatorOpen, onToggleNavigator])
  const handleOpenAccountSwitcher = async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    const rect = triggerRef.current?.getBoundingClientRect()
    if (!rect) return
    const activeProv = normalizeAccountProvider(account.provider)
    const activeProvLabel = getAccountProviderMeta(activeProv).name
    try {
      await invoke<boolean>("toggle_account_switcher_popover", {
        anchorRight: Math.max(0, Math.round(rect.right)),
        anchorBottom: Math.max(0, Math.round(rect.bottom + 6)),
        accounts: accounts.map((candidate) => {
          const candProv = normalizeAccountProvider(candidate.provider)
          return {
            id: candidate.id,
            name: candidate.name,
            avatar_url: candidate.avatarUrl || null,
            provider: candProv,
            provider_label: activeProvLabel,
            is_active: candidate.id === account.id,
            is_live: liveSessionIds.includes(candidate.id),
          }
        }),
      })
    } catch (error) {
      console.error("Failed to toggle account switcher popover", error)
    }
  }
  useEffect(() => {
    let unlisten: (() => void) | null = null
    let mounted = true
    void listen<{
      account_id: string
      can_go_back: boolean
      can_go_forward: boolean
      is_loading: boolean
      current_url: string
    }>("stockstudio-webview-nav-state", (event) => {
      if (!mounted || event.payload.account_id !== account.id) return
      setCanGoBack(event.payload.can_go_back)
      setCanGoForward(event.payload.can_go_forward)
      setIsNavigating(event.payload.is_loading)
      if (!event.payload.is_loading) {
        setSessionState("ready")
      }
    }).then((fn) => {
      if (mounted) unlisten = fn
      else fn()
    })
    return () => {
      mounted = false
      if (unlisten) unlisten()
    }
  }, [account.id])
  const handleWebviewNav = async (action: "back" | "forward" | "reload") => {
    setSessionError(null)
    setIsNavigating(true)
    try {
      const next = await invoke<{
        can_go_back: boolean
        can_go_forward: boolean
        is_loading: boolean
      }>("navigate_google_flow", {
        accountId: account.id,
        action,
      })
      setCanGoBack(next.can_go_back)
      setCanGoForward(next.can_go_forward)
      setIsNavigating(next.is_loading)
    } catch (error) {
      const message = typeof error === "string" ? error : `Unable to ${action} page.`
      setIsNavigating(false)
      setSessionError(message)
      setStatus(message)
    }
  }
  useEffect(() => {
    let cancelled = false
    let rafId: number | null = null
    const openToken = ++flowShellOpenSequence
    setSessionState("loading")
    setIsNavigating(true)
    setSessionError(null)
    setStatus(toolName ? `Loading ${toolName} (${account.name})…` : `Loading Google Flow (${account.name})…`)

    const launchWebview = () => {
      if (cancelled) return
      const rect = containerRef.current?.getBoundingClientRect()
      if (!rect || rect.width <= 0 || rect.height <= 0) {
        rafId = window.requestAnimationFrame(launchWebview)
        return
      }
      invoke<{
        reused: boolean
        can_go_back: boolean
        can_go_forward: boolean
        is_loading: boolean
      }>("open_google_flow", {
        accountId: account.id,
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
        targetUrl,
        toolId,
      })
        .then((info) => {
          if (cancelled) return
          setCanGoBack(Boolean(info?.can_go_back))
          setCanGoForward(Boolean(info?.can_go_forward))
          setIsNavigating(Boolean(info?.is_loading))
          setSessionState("ready")
          setStatus(
            toolName
              ? info?.reused
                ? `${toolName} resumed (${account.name})`
                : `${toolName} ready — sign in if prompted`
              : info?.reused
                ? `Session resumed (${account.name})`
                : "Google Flow ready — sign in if prompted"
          )
          onSessionUpdated()
          containerRef.current?.dispatchEvent(new Event("stockstudio-webview-ready"))
        })
        .catch((error) => {
          console.error("Google Flow WebView failed", error)
          if (!cancelled) {
            const message = typeof error === "string" ? error : "Unable to open Google Flow. Please try again."
            setIsNavigating(false)
            setSessionState("error")
            setSessionError(message)
            setStatus(message)
          }
        })
    }

    launchWebview()

    return () => {
      cancelled = true
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      // Defer close check by one microtask so React StrictMode double-mount or an
      // immediate account switch (which increments flowShellOpenSequence synchronously)
      // does not fire a racing close_google_flow that hides the newly opened WebView2.
      queueMicrotask(() => {
        if (flowShellOpenSequence === openToken) {
          void invoke("close_google_flow", { accountId: account.id })
        }
      })
    }
  }, [account.id, account.name, targetUrl, toolId, toolName])
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const syncBounds = () => {
      const rect = container.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      void invoke("resize_google_flow", { accountId: account.id, x: rect.left, y: rect.top, width: rect.width, height: rect.height })
    }
    const onReady = () => syncBounds()
    container.addEventListener("stockstudio-webview-ready", onReady)
    const observer = new ResizeObserver(syncBounds)
    observer.observe(container)
    syncBounds()
    return () => {
      observer.disconnect()
      container.removeEventListener("stockstudio-webview-ready", onReady)
    }
  }, [account.id, fullView])
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (navigatorOpen) {
          onToggleNavigator()
        } else if (fullView) {
          onToggleFullView()
        }
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [fullView, navigatorOpen, onToggleFullView, onToggleNavigator])
  return (
    <div className="flow-shell">
      <div className="flow-bar">
        <div className="flow-nav-toolbar" role="toolbar" aria-label="Workspace navigation">
          <button
            className="flow-nav-btn"
            type="button"
            title="Back"
            aria-label="Back"
            disabled={!canGoBack}
            onClick={() => void handleWebviewNav("back")}
          >
            <svg
              className="flow-icon-svg"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m15 18-6-6 6-6" />
            </svg>
          </button>
          <button
            className="flow-nav-btn"
            type="button"
            title="Forward"
            aria-label="Forward"
            disabled={!canGoForward}
            onClick={() => void handleWebviewNav("forward")}
          >
            <svg
              className="flow-icon-svg"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m9 18 6-6-6-6" />
            </svg>
          </button>
          <button
            className="flow-nav-btn"
            type="button"
            title="Reload"
            aria-label="Reload"
            onClick={() => void handleWebviewNav("reload")}
          >
            <svg
              className={`flow-icon-svg ${isNavigating ? "is-spinning" : ""}`}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
              <path d="M3 3v5h5" />
              <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
              <path d="M16 16h5v5" />
            </svg>
          </button>
        </div>
        <div className="flow-status-group">
          {isNavigating && (
            <>
              <span className="session-dot is-loading" aria-hidden="true" />
              <span>Loading…</span>
            </>
          )}
          {!isNavigating && sessionError && (
            <>
              <span className="session-dot is-error" aria-hidden="true" />
              <span className="badge badge-warning">SESSION ERROR</span>
            </>
          )}
        </div>
        <div className="flow-controls">
          {motionBridgeActive && onReturnToMotionStudio && (
            <>
              {bridgeSession?.bridgeImageDataUrl && (
                <button
                  type="button"
                  className="secondary btn-compact"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    borderColor:
                      bridgeCopiedStep === "img" ? "rgba(254, 147, 0, 0.65)" : undefined,
                  }}
                  onClick={async () => {
                    if (!bridgeSession.bridgeImageDataUrl) return
                    const ok = await copyPngDataUrlToClipboard(
                      bridgeSession.bridgeImageDataUrl
                    )
                    if (ok) setBridgeCopiedStep("img")
                  }}
                  title="Copy reference or revision image to clipboard, then press Ctrl+V in chat"
                >
                  <img
                    src={bridgeSession.bridgeImageDataUrl}
                    alt="Bridge preview"
                    style={{
                      width: 18,
                      height: 18,
                      borderRadius: 4,
                      objectFit: "cover",
                      border: "1px solid rgba(255,255,255,0.2)",
                    }}
                  />
                  <span>
                    {bridgeCopiedStep === "img"
                      ? `✓ ① ${bridgeSession.bridgeImageLabel || "Reference"} Copied (Ctrl+V)`
                      : `① Copy ${bridgeSession.bridgeImageLabel || "Reference"}`}
                  </span>
                </button>
              )}

              {bridgeSession?.bridgePromptText && (
                <button
                  type="button"
                  className="secondary btn-compact"
                  style={{
                    borderColor:
                      bridgeCopiedStep === "prompt"
                        ? "rgba(254, 147, 0, 0.65)"
                        : undefined,
                  }}
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(bridgeSession.bridgePromptText)
                      setBridgeCopiedStep("prompt")
                    } catch { }
                  }}
                  title="Copy motion scene prompt to clipboard, then press Ctrl+V in chat"
                >
                  {bridgeSession.bridgeImageDataUrl
                    ? bridgeCopiedStep === "prompt"
                      ? "✓ ② Prompt Copied (Ctrl+V)"
                      : "② Copy Prompt"
                    : bridgeCopiedStep === "prompt"
                      ? "✓ Prompt Copied (Ctrl+V)"
                      : "Copy Prompt"}
                </button>
              )}

              <button
                type="button"
                className="btn-brand-orange btn-compact"
                onClick={onReturnToMotionStudio}
                title="Apply the copied AI scene code directly in Motion Studio"
              >
                {bridgeSession?.bridgeImageDataUrl
                  ? "③ Apply Code to Studio →"
                  : "Apply Code to Studio →"}
              </button>
            </>
          )}
          <div className="mini-navigator" ref={menuWrapRef}>
            <button
              ref={triggerRef}
              type="button"
              className="navigator-trigger"
              onClick={(event) => void handleOpenAccountSwitcher(event)}
              aria-haspopup="menu"
              aria-expanded={navigatorOpen}
            >
              <span className="account-popover-avatar is-trigger">
                <ProviderBrandLogo
                  provider={normalizeAccountProvider(account.provider)}
                  size={22}
                  customAvatarUrl={account.avatarUrl}
                />
              </span>
              <span>{account.name}</span>
              <span className="badge badge-accent">
                {getAccountProviderMeta(account.provider).shortName.toUpperCase()}
              </span>
              <span aria-hidden="true">▾</span>
            </button>
            {navigatorOpen && (
              <div
                className="navigator-menu account-popover-surface"
                role="menu"
                aria-label={`Switch ${getAccountProviderMeta(account.provider).name} account`}
              >
                <div className="account-popover-list">
                  {accounts.map((candidate) => {
                    const isLive = liveSessionIds.includes(candidate.id)
                    const isSelected = candidate.id === account.id
                    return (
                      <button
                        key={candidate.id}
                        type="button"
                        role="menuitemradio"
                        aria-checked={isSelected}
                        className={`account-popover-row ${isSelected ? "is-active" : ""}`}
                        onClick={() => onSelectAccount(candidate)}
                      >
                        <span className={`account-popover-avatar ${isSelected ? "is-active" : ""}`}>
                          <ProviderBrandLogo
                            provider={normalizeAccountProvider(candidate.provider)}
                            size={24}
                            customAvatarUrl={candidate.avatarUrl}
                          />
                        </span>
                        <span className="account-popover-name">{candidate.name}</span>
                        <span className="account-popover-meta">
                          {isLive && (
                            <span className="account-popover-live">
                              <span className="account-popover-live-dot" aria-hidden="true" />
                              LIVE
                            </span>
                          )}
                          {isSelected && (
                            <svg
                              className="account-popover-check"
                              viewBox="0 0 16 16"
                              fill="none"
                              aria-hidden="true"
                            >
                              <path
                                d="M3.5 8.5L6.5 11.5L12.5 4.5"
                                stroke="currentColor"
                                strokeWidth="2"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              />
                            </svg>
                          )}
                        </span>
                      </button>
                    )
                  })}
                </div>
                <div className="account-popover-divider" role="separator" />
                <button
                  type="button"
                  role="menuitem"
                  className="account-popover-add"
                  onClick={onAddAccount}
                >
                  <span className="account-popover-add-icon" aria-hidden="true">
                    ＋
                  </span>
                  <span>Add {getAccountProviderMeta(account.provider).name} Account</span>
                </button>
              </div>
            )}
          </div>
          <button
            type="button"
            className="flow-nav-btn flow-downloads-btn"
            onClick={onOpenDownloads}
            title="Downloads"
            aria-label="Downloads"
          >
            <svg
              className="flow-icon-svg"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12 3v12" />
              <path d="m7 10 5 5 5-5" />
              <path d="M5 20h14" />
            </svg>
            {activeDownloadsCount > 0 && (
              <span className="flow-downloads-dot" aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            className={`flow-nav-btn flow-fullview-btn ${fullView ? "is-active" : ""}`}
            onClick={onToggleFullView}
            title={fullView ? "Exit Full View" : "Full View"}
            aria-label={fullView ? "Exit Full View" : "Full View"}
            aria-pressed={fullView}
          >
            {fullView ? (
              <svg
                className="flow-icon-svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <polyline points="4 14 10 14 10 20" />
                <polyline points="20 10 14 10 14 4" />
                <line x1="14" y1="10" x2="21" y2="3" />
                <line x1="3" y1="21" x2="10" y2="14" />
              </svg>
            ) : (
              <svg
                className="flow-icon-svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <polyline points="15 3 21 3 21 9" />
                <polyline points="9 21 3 21 3 15" />
                <line x1="21" y1="3" x2="14" y2="10" />
                <line x1="3" y1="21" x2="10" y2="14" />
              </svg>
            )}
          </button>
        </div>
      </div>
      <div ref={containerRef} className="webview-host" aria-label="Google Flow WebView" />
    </div>
  )
}
