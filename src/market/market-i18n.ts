// =============================================================================
// StockStudio Pro — Market Insight ID / EN Localization Engine
//
// Translates ALL Market Insight UI labels, verdicts, forecasts, executive
// summaries, topic playbooks, and drawer guidance into natural Indonesian (ID)
// or English (EN) instantaneously (0 ms, offline-capable).
//
// STRICT RULE: Actual microstock keywords (`kw.keyword`, `related_keywords`,
// `top_keywords`, `pk.keyword`, `bm.keyword`, clipboard copies, and agency URLs)
// MUST NEVER be translated.
// =============================================================================

export type MarketLang = "id" | "en"

const MARKET_LANG_STORAGE_KEY = "stockstudio.marketInsight.lang"

export function loadMarketLang(): MarketLang {
  try {
    const saved = window.localStorage.getItem(MARKET_LANG_STORAGE_KEY)
    if (saved === "en" || saved === "id") return saved
  } catch {
    // ignore storage access errors
  }
  return "id"
}

export function saveMarketLang(lang: MarketLang): void {
  try {
    window.localStorage.setItem(MARKET_LANG_STORAGE_KEY, lang)
  } catch {
    // ignore storage access errors
  }
}

export interface MiStaticText {
  // App.tsx header & chrome
  headerSubtitleStage1: string
  headerSubtitleStage2: string
  syncData: string
  syncing: string
  syncDataTitle: string
  backAllAgencies: string
  backAllAgenciesTitle: string

  // Catalog states
  syncingTitle: string
  syncingDesc: string
  unavailableTitle: string
  retrySync: string
  noAgenciesTitle: string
  noAgenciesDesc: string
  checkUpdates: string

  // Stage 1 agency cards
  microstockAgency: string
  keywordsUnit: string
  validatedDataset: string
  hiddenGemsReady: string
  topicClustersReady: string
  validatedSignalsReady: string
  updatedPrefix: string
  categorySingular: string
  categoryPlural: string
  syncedSuffix: string
  openCta: string

  // Stage 2 toolbar & tabs
  categoryLabel: string
  savedBtn: (count: number) => string
  syncShort: string
  syncedToast: string
  tabOverview: string
  tabActionKeywords: string
  tabTopicPlaybook: string
  offlineCache: string
  waveUpdated: (wave: number, date: string) => string
  unableOpenDataset: string
  retry: string
  loadingCategoryDesc: string

  // Overview KPIs
  kpiBuildNowTitle: string
  kpiBuildNowSub: string
  kpiBuildNowTooltip: string
  kpiHiddenGemsTitle: string
  kpiHiddenGemsSub: string
  kpiHiddenGemsTooltip: string
  kpiSamplePoolTitle: string
  kpiSamplePoolTooltip: string
  kpiSamplePoolMultiSub: (count: string, waves: number) => string
  kpiSamplePoolBaseSub: (waves: number) => string
  kpiGuardrailsTitle: string
  kpiGuardrailsSub: (lagMonths: number) => string

  // Executive strategy card
  strategyTitle: (agency: string, category: string) => string
  aiStrategistBadge: (model: string) => string
  smartEngineBadge: string
  strategyFocusHeading: string
  strategyCautionHeading: (lagMonths: number) => string

  // 3-Month Forecast
  forecastTitle: string
  forecastSub: (lagMonths: number) => string
  forecastSeeAll: (count: string) => string
  forecastIndexLabel: string
  forecastIndexTooltip: string
  forecastMatchesHead: (total: string, gems: number) => string
  forecastEvergreenHead: string
  forecastEmpty: string
  forecastBrowseMonth: (count: string, monthShort: string) => string
  forecastExploreEvergreen: string
  forecastCopyThemeToast: (theme: string) => string
  forecastCopyThemeTitle: (theme: string) => string

  // Dual overview lists
  topReadyTitle: string
  seeAllBuildNow: string
  lowCompGemsTitle: string
  filterHiddenGems: string
  noExplicitGemsNote: string
  webBtn: string
  hiddenGemLabel: string

  // Quick presets & filters
  presetAll: string
  presetBuildNow: string
  presetForecast3m: string
  presetHiddenGems: string
  presetMultiWave: string
  presetSaved: (count: number) => string
  forecastFilterPrefix: string
  clearFilter: (label: string) => string
  searchPlaceholder: (category: string) => string
  allTopicThemes: string
  sortBestOpportunity: string
  sortHighestTraffic: string
  sortMostValidated: string
  sortAlpha: string
  hideIpRisks: string

  // Action Keywords table
  colKeywordIdea: string
  colWebsite: string
  colRecommendation: string
  colTheme: string
  colSignal: string
  colCopy: string
  loadingIdeas: string
  noKeywordMatch: string
  openLinkBtn: string
  openWebBtn: string
  searchesUnit: (value: string) => string
  verifiedSignal: string
  copyKeywordTitle: string
  copiedToast: (text: string) => string
  clipboardErrorToast: string
  savedToast: (kw: string) => string
  removedToast: (kw: string) => string
  paginationSummary: (from: string, to: string, total: string) => string
  prevPage: string
  nextPage: string
  pageLabel: (page: number, total: number) => string

  // Detail Drawer
  verifiedWavesPill: (waves: number) => string
  closeBriefTitle: string
  csvSourceLink: string
  agencySearchLink: (agency: string) => string
  copyUrl: string
  copiedUrlToast: string
  openCsvLink: string
  openWebsite: string
  searchAll: string
  copyKeywordBtn: string
  copyClusterBtn: (count: number) => string
  copiedClusterToast: (count: number) => string
  saveBtn: string
  savedLabel: string
  timingSafetyNote: string
  whyItWorks: string
  readyToMakeVariations: string
  targetDeliverable: string
  relatedKeywordsHead: string
  metricProviderSignal: string
  metricOpportunity: string
  metricValidation: string

  // Topic Playbook
  playbookTitle: string
  playbookSub: string
  topicIdeasMeta: (ideas: number, gems: number) => string
  copyTopTags: string
  browseIdeas: (count: number) => string
  allSavedAcrossAgencies: (count: number) => string
  copyAllSaved: string
  copiedAllSavedToast: (count: number) => string

  // In-App Research Browser
  browserBack: string
  browserBackTitle: string
  browserPrevTitle: string
  browserNextTitle: string
  browserReloadTitle: string
  browserGo: string
  browserGoTitle: string
  browserCopyUrl: string
  browserCsvLink: string
  browserSearchAll: string
  browserCopyKeyword: string
  browserErrorFallback: string
  browserInvalidUrl: string
}

export const MI_TEXT: Record<MarketLang, MiStaticText> = {
  id: {
    headerSubtitleStage1:
      "Pilih agensi microstock untuk menjelajahi niche tervalidasi, Hidden Gems, dan prediksi permintaan pasar.",
    headerSubtitleStage2:
      "Ide kata kunci tervalidasi, analisis waktu upload musiman, dan prediksi permintaan 3 bulan ke depan.",
    syncData: "Sinkron Data",
    syncing: "Menyinkronkan…",
    syncDataTitle: "Muat ulang daftar agensi Market Insight terbaru dari server",
    backAllAgencies: "‹ Semua",
    backAllAgenciesTitle: "Kembali ke daftar semua agensi",

    syncingTitle: "Menyinkronkan Market Insight...",
    syncingDesc: "Memuat daftar agensi microstock dan pustaka kata kunci tervalidasi.",
    unavailableTitle: "Market Insight Tidak Tersedia",
    retrySync: "Coba Sinkron Ulang",
    noAgenciesTitle: "Belum Ada Agensi Terpublikasi",
    noAgenciesDesc:
      "Setelah dataset agensi microstock dipublikasikan dari License Manager, kartu agensi akan muncul di sini.",
    checkUpdates: "Periksa Pembaruan",

    microstockAgency: "Agensi Microstock",
    keywordsUnit: "KATA KUNCI",
    validatedDataset: "Dataset Tervalidasi",
    hiddenGemsReady: "Hidden Gems siap digarap",
    topicClustersReady: "Klaster topik siap digarap",
    validatedSignalsReady: "Sinyal pencarian tervalidasi siap",
    updatedPrefix: "Diperbarui",
    categorySingular: "kategori",
    categoryPlural: "kategori",
    syncedSuffix: "tersinkron",
    openCta: "Buka",

    categoryLabel: "Kategori",
    savedBtn: (count) => `★ Tersimpan (${count})`,
    syncShort: "↻ Sinkron",
    syncedToast: "Data Market Insight terbaru telah disinkronkan",
    tabOverview: "Ringkasan",
    tabActionKeywords: "Kata Kunci Aksi",
    tabTopicPlaybook: "Panduan Topik",
    offlineCache: "CACHE OFFLINE",
    waveUpdated: (wave, date) => `Akumulasi Gelombang #${wave} · Diperbarui ${date}`,
    unableOpenDataset: "Gagal Membuka Dataset",
    retry: "Coba Lagi",
    loadingCategoryDesc:
      "Menyiapkan ide kata kunci tervalidasi, klaster topik, dan prediksi permintaan pasar.",

    kpiBuildNowTitle: "Siap Dibuat Sekarang",
    kpiBuildNowSub: "Aman digarap saat ini · Klik untuk mulai →",
    kpiBuildNowTooltip: "Klik untuk melihat semua ide Buat Sekarang",
    kpiHiddenGemsTitle: "Hidden Gems",
    kpiHiddenGemsSub: "Niche kompetisi rendah · Lebih cepat naik →",
    kpiHiddenGemsTooltip: "Klik untuk memfilter Hidden Gems kompetisi rendah",
    kpiSamplePoolTitle: "Total Kata Kunci",
    kpiSamplePoolTooltip: "Tervalidasi dari akumulasi unggahan dataset",
    kpiSamplePoolMultiSub: (count, waves) =>
      `${count} terbukti di ${waves} gelombang data`,
    kpiSamplePoolBaseSub: (waves) =>
      `Baseline Gelombang #${waves} · Bertambah tiap upload`,
    kpiGuardrailsTitle: "Filter Keamanan Cerdas",
    kpiGuardrailsSub: (lag) =>
      `Evergreen · Cek otomatis jeda ${lag} bln & IP`,

    strategyTitle: (agency, category) =>
      `Yang Sebaiknya Dibuat di ${agency} (${category})`,
    aiStrategistBadge: (model) => `Strategi AI (${model})`,
    smartEngineBadge: "Mesin Analisis Musim & Permintaan",
    strategyFocusHeading: "✓ Strategi Eksekusi Terbaik Saat Ini",
    strategyCautionHeading: (lag) =>
      `Jeda Data ${lag} Bulan & Perlindungan Hak Cipta (IP)`,

    forecastTitle: "Prediksi Permintaan 3 Bulan ke Depan",
    forecastSub: (lag) =>
      `Memproyeksikan permintaan pembeli 1–3 bulan mendatang agar Anda upload sebelum puncak indeks agensi, sekaligus mengompensasi jeda ${lag} bulan pada CSV historis.`,
    forecastSeeAll: (count) => `Semua ${count} Ide Prediksi →`,
    forecastIndexLabel: "Indeks",
    forecastIndexTooltip:
      "Skor gabungan sinyal CSV & keunggulan waktu upload musiman",
    forecastMatchesHead: (total, gems) =>
      `Kecocokan CSV Teratas (${total} total${gems > 0 ? ` · ${gems} Gems` : ""})`,
    forecastEvergreenHead: "Momentum Evergreen CSV Teratas",
    forecastEmpty:
      "Gunakan tema kalender di atas untuk membuat aset musiman lebih awal.",
    forecastBrowseMonth: (count, monthShort) =>
      `Lihat ${count} Ide CSV ${monthShort} →`,
    forecastExploreEvergreen: "Jelajahi Evergreen Siap Buat →",
    forecastCopyThemeToast: (theme) => `Menyalin tema "${theme}"`,
    forecastCopyThemeTitle: (theme) => `Klik untuk menyalin tema "${theme}"`,

    topReadyTitle: "Ide Teratas Siap Dibuat",
    seeAllBuildNow: "Lihat Semua →",
    lowCompGemsTitle: "Hidden Gems Kompetisi Rendah",
    filterHiddenGems: "Filter Hidden Gems →",
    noExplicitGemsNote:
      "Belum ada label Hidden Gem pada batch ini — gunakan daftar \"Ide Teratas Siap Dibuat\" di sebelah kiri untuk memilih niche berpeluang tinggi.",
    webBtn: "Web",
    hiddenGemLabel: "Hidden Gem",

    presetAll: "Semua Ide",
    presetBuildNow: "Buat Sekarang",
    presetForecast3m: "Prediksi 3 Bulan",
    presetHiddenGems: "Hidden Gems",
    presetMultiWave: "Multi-Wave (2x+)",
    presetSaved: (count) => `Tersimpan (${count})`,
    forecastFilterPrefix: "Prediksi",
    clearFilter: (label) => `✕ Hapus ${label}`,
    searchPlaceholder: (category) => `Cari ide ${category}...`,
    allTopicThemes: "Semua Tema Topik",
    sortBestOpportunity: "Peluang Terbaik",
    sortHighestTraffic: "Trafik Pencarian Tertinggi",
    sortMostValidated: "Paling Tervalidasi",
    sortAlpha: "Alfabet (A–Z)",
    hideIpRisks: "Sembunyikan Risiko IP",

    colKeywordIdea: "Ide Kata Kunci",
    colWebsite: "Website",
    colRecommendation: "Rekomendasi",
    colTheme: "Tema",
    colSignal: "Sinyal",
    colCopy: "Salin",
    loadingIdeas: "Memuat ide...",
    noKeywordMatch:
      "Tidak ada kata kunci yang cocok dengan filter ini. Coba kembali ke \"Semua Ide\".",
    openLinkBtn: "Buka Link",
    openWebBtn: "Buka Web",
    searchesUnit: (v) => `${v} pencarian`,
    verifiedSignal: "Terverifikasi",
    copyKeywordTitle: "Salin kata kunci (1-klik)",
    copiedToast: (text) => `Menyalin "${text}"`,
    clipboardErrorToast: "Tidak dapat mengakses clipboard",
    savedToast: (kw) => `Menyimpan "${kw}"`,
    removedToast: (kw) => `Menghapus "${kw}"`,
    paginationSummary: (from, to, total) =>
      `Menampilkan ${from}–${to} dari ${total} ide`,
    prevPage: "‹ Sebelumnya",
    nextPage: "Berikutnya ›",
    pageLabel: (page, total) => `Halaman ${page} / ${total}`,

    verifiedWavesPill: (waves) => `✓ Terverifikasi ${waves}x Gelombang`,
    closeBriefTitle: "Tutup ringkasan",
    csvSourceLink: "Link Sumber CSV",
    agencySearchLink: (ag) => `Link Pencarian ${ag}`,
    copyUrl: "Salin URL",
    copiedUrlToast: "Menyalin URL website",
    openCsvLink: "Buka Link CSV",
    openWebsite: "Buka Website",
    searchAll: "Cari Semua",
    copyKeywordBtn: "⧉ Salin Keyword",
    copyClusterBtn: (count) => `⧉ Salin Klaster (${count})`,
    copiedClusterToast: (count) => `Menyalin ${count} kata kunci klaster`,
    saveBtn: "☆ Simpan",
    savedLabel: "★ Tersimpan",
    timingSafetyNote: "Catatan Waktu / Keamanan:",
    whyItWorks: "Mengapa Potensial",
    readyToMakeVariations: "Variasi Siap Dibuat",
    targetDeliverable: "Target Format Aset",
    relatedKeywordsHead: "Kata Kunci Terkait (Klik untuk Salin)",
    metricProviderSignal: "Sinyal Provider",
    metricOpportunity: "Skor Peluang",
    metricValidation: "Validasi",

    playbookTitle: "Panduan Topik & Arah Kreatif",
    playbookSub:
      "Pilih tema di bawah untuk menyalin tag teratas atau menjelajahi daftar ide",
    topicIdeasMeta: (ideas, gems) => `${ideas} ide · ${gems} Hidden Gems`,
    copyTopTags: "⧉ Salin Tag Teratas",
    browseIdeas: (count) => `Lihat ${count} Ide →`,
    allSavedAcrossAgencies: (count) =>
      `★ Semua Ide Tersimpan Lintas Agensi (${count})`,
    copyAllSaved: "⧉ Salin Semua Tersimpan",
    copiedAllSavedToast: (count) =>
      `Menyalin semua ${count} kata kunci tersimpan`,

    browserBack: "‹ Kembali",
    browserBackTitle: "Kembali ke daftar kata kunci Market Insight",
    browserPrevTitle: "Mundur",
    browserNextTitle: "Maju",
    browserReloadTitle: "Muat ulang halaman",
    browserGo: "Buka",
    browserGoTitle: "Buka URL yang diedit (Enter)",
    browserCopyUrl: "Salin URL",
    browserCsvLink: "Link CSV",
    browserSearchAll: "Cari Semua",
    browserCopyKeyword: "Salin Keyword",
    browserErrorFallback: "Gagal memuat halaman website.",
    browserInvalidUrl: "Format URL tidak valid.",
  },
  en: {
    headerSubtitleStage1:
      "Choose a microstock agency to explore validated niches, Hidden Gems, and forward market demand.",
    headerSubtitleStage2:
      "Validated keyword ideas, seasonal upload timing verdicts, and 3-month forward demand forecasts.",
    syncData: "Sync Data",
    syncing: "Syncing…",
    syncDataTitle: "Refresh published Market Insight agencies from server",
    backAllAgencies: "‹ All",
    backAllAgenciesTitle: "Back to all agencies",

    syncingTitle: "Syncing Market Insight...",
    syncingDesc: "Loading microstock agencies and validated keyword libraries.",
    unavailableTitle: "Market Insight Unavailable",
    retrySync: "Retry Sync",
    noAgenciesTitle: "No Published Agencies Yet",
    noAgenciesDesc:
      "Once microstock agency datasets are published from License Manager, their container cards will appear right here.",
    checkUpdates: "Check for Updates",

    microstockAgency: "Microstock Agency",
    keywordsUnit: "KEYWORDS",
    validatedDataset: "Validated Dataset",
    hiddenGemsReady: "Hidden Gems ready",
    topicClustersReady: "Topic clusters ready",
    validatedSignalsReady: "Validated search signals ready",
    updatedPrefix: "Updated",
    categorySingular: "category",
    categoryPlural: "categories",
    syncedSuffix: "synced",
    openCta: "Open",

    categoryLabel: "Category",
    savedBtn: (count) => `★ Saved (${count})`,
    syncShort: "↻ Sync",
    syncedToast: "Synced latest Market Insight data",
    tabOverview: "Overview",
    tabActionKeywords: "Action Keywords",
    tabTopicPlaybook: "Topic Playbook",
    offlineCache: "OFFLINE CACHE",
    waveUpdated: (wave, date) => `Accumulated Wave #${wave} · Updated ${date}`,
    unableOpenDataset: "Unable to Open Dataset",
    retry: "Retry",
    loadingCategoryDesc:
      "Preparing validated keyword ideas, topic clusters, and market demand insights.",

    kpiBuildNowTitle: "Ready to Build Now",
    kpiBuildNowSub: "Safe right now · Click to start creating →",
    kpiBuildNowTooltip: "Click to view all Build Now ideas",
    kpiHiddenGemsTitle: "Hidden Gems",
    kpiHiddenGemsSub: "Low competition niches · Fast to rank →",
    kpiHiddenGemsTooltip: "Click to filter low-competition Hidden Gems",
    kpiSamplePoolTitle: "Sample Pool",
    kpiSamplePoolTooltip: "Validated across accumulated dataset uploads",
    kpiSamplePoolMultiSub: (count, waves) =>
      `${count} proven across ${waves} waves`,
    kpiSamplePoolBaseSub: (waves) =>
      `Wave #${waves} baseline · Grows every upload`,
    kpiGuardrailsTitle: "Smart Guardrails",
    kpiGuardrailsSub: (lag) =>
      `Evergreen · ${lag}-mo lag & IP auto-checked`,

    strategyTitle: (agency, category) =>
      `What to Create on ${agency} (${category})`,
    aiStrategistBadge: (model) => `AI Strategist (${model})`,
    smartEngineBadge: "Smart Timing & Demand Engine",
    strategyFocusHeading: "✓ Best Execution Strategy Right Now",
    strategyCautionHeading: (lag) => `${lag}-Month Lag & IP Protection`,

    forecastTitle: "3-Month Forward Demand Forecast",
    forecastSub: (lag) =>
      `Projects buyer demand 1–3 months ahead so you upload before agency indexing peaks, compensating for the ${lag}-month historical CSV lag.`,
    forecastSeeAll: (count) => `All ${count} Forecast Ideas →`,
    forecastIndexLabel: "Index",
    forecastIndexTooltip:
      "Combined CSV signal & seasonal lead-time demand score",
    forecastMatchesHead: (total, gems) =>
      `Top CSV Matches (${total} total${gems > 0 ? ` · ${gems} Gems` : ""})`,
    forecastEvergreenHead: "Top Evergreen CSV Momentum",
    forecastEmpty:
      "Use calendar themes above to build fresh seasonal assets early.",
    forecastBrowseMonth: (count, monthShort) =>
      `Browse ${count} ${monthShort} CSV Ideas →`,
    forecastExploreEvergreen: "Explore Ready-to-Build Evergreen →",
    forecastCopyThemeToast: (theme) => `Copied theme "${theme}"`,
    forecastCopyThemeTitle: (theme) => `Click to copy "${theme}" theme`,

    topReadyTitle: "Top Ready-to-Build Ideas",
    seeAllBuildNow: "See All Build Now →",
    lowCompGemsTitle: "Low-Competition Hidden Gems",
    filterHiddenGems: "Filter Hidden Gems →",
    noExplicitGemsNote:
      "No explicit Hidden Gem tags in this batch—use the \"Top Ready-to-Build Ideas\" list on the left to pick high-upside niches!",
    webBtn: "Web",
    hiddenGemLabel: "Hidden Gem",

    presetAll: "All Ideas",
    presetBuildNow: "Build Now",
    presetForecast3m: "3-Month Forecast",
    presetHiddenGems: "Hidden Gems",
    presetMultiWave: "Multi-Wave (2x+)",
    presetSaved: (count) => `Saved (${count})`,
    forecastFilterPrefix: "Forecast",
    clearFilter: (label) => `✕ Clear ${label}`,
    searchPlaceholder: (category) => `Search ${category} ideas...`,
    allTopicThemes: "All Topic Themes",
    sortBestOpportunity: "Best Opportunity First",
    sortHighestTraffic: "Highest Search Traffic",
    sortMostValidated: "Most Validated",
    sortAlpha: "Alphabetical (A–Z)",
    hideIpRisks: "Hide IP Risks",

    colKeywordIdea: "Keyword Idea",
    colWebsite: "Website",
    colRecommendation: "Recommendation",
    colTheme: "Theme",
    colSignal: "Signal",
    colCopy: "Copy",
    loadingIdeas: "Loading ideas...",
    noKeywordMatch:
      "No keywords match this filter. Try switching back to \"All Ideas\".",
    openLinkBtn: "Open Link",
    openWebBtn: "Open Web",
    searchesUnit: (v) => `${v} searches`,
    verifiedSignal: "Verified",
    copyKeywordTitle: "1-Click Copy Keyword",
    copiedToast: (text) => `Copied "${text}"`,
    clipboardErrorToast: "Unable to access clipboard",
    savedToast: (kw) => `Saved "${kw}"`,
    removedToast: (kw) => `Removed "${kw}"`,
    paginationSummary: (from, to, total) =>
      `Showing ${from}–${to} of ${total} ideas`,
    prevPage: "‹ Prev",
    nextPage: "Next ›",
    pageLabel: (page, total) => `Page ${page} / ${total}`,

    verifiedWavesPill: (waves) => `✓ Verified ${waves}x Waves`,
    closeBriefTitle: "Close brief",
    csvSourceLink: "CSV Source Link",
    agencySearchLink: (ag) => `${ag} Search Link`,
    copyUrl: "Copy URL",
    copiedUrlToast: "Copied source URL",
    openCsvLink: "Open CSV Link",
    openWebsite: "Open Website",
    searchAll: "Search All",
    copyKeywordBtn: "⧉ Copy Keyword",
    copyClusterBtn: (count) => `⧉ Copy Cluster (${count})`,
    copiedClusterToast: (count) => `Copied ${count} cluster keywords`,
    saveBtn: "☆ Save",
    savedLabel: "★ Saved",
    timingSafetyNote: "Timing / Safety Note:",
    whyItWorks: "Why It Works",
    readyToMakeVariations: "Ready-to-Make Variations",
    targetDeliverable: "Target Deliverable",
    relatedKeywordsHead: "Related Keywords (Click to Copy)",
    metricProviderSignal: "Provider Signal",
    metricOpportunity: "Opportunity",
    metricValidation: "Validation",

    playbookTitle: "Topic Playbook & Creative Strategy",
    playbookSub:
      "Pick a theme below to copy top tags or browse validated ideas",
    topicIdeasMeta: (ideas, gems) => `${ideas} ideas · ${gems} Hidden Gems`,
    copyTopTags: "⧉ Copy Top Tags",
    browseIdeas: (count) => `Browse ${count} Ideas →`,
    allSavedAcrossAgencies: (count) =>
      `★ All Saved Ideas Across Agencies (${count})`,
    copyAllSaved: "⧉ Copy All Saved",
    copiedAllSavedToast: (count) =>
      `Copied all ${count} saved keywords`,

    browserBack: "‹ Back",
    browserBackTitle: "Return to Market Insight keyword list",
    browserPrevTitle: "Back",
    browserNextTitle: "Forward",
    browserReloadTitle: "Reload page",
    browserGo: "Go",
    browserGoTitle: "Open edited URL (Enter)",
    browserCopyUrl: "Copy URL",
    browserCsvLink: "CSV Link",
    browserSearchAll: "Search All",
    browserCopyKeyword: "Copy Keyword",
    browserErrorFallback: "Failed to load website.",
    browserInvalidUrl: "Invalid URL format.",
  },
}

// =============================================================================
// Dynamic Dataset Prose Localizers (Keywords remain 100% original English!)
// =============================================================================

const TOPIC_ID_NAMES_ID: Record<string, string> = {
  "seasonal-holidays": "Musiman, Budaya & Hari Raya",
  "greetings-invitations": "Ucapan, Kartu & Momen Spesial",
  "backgrounds-surfaces": "Background, Tekstur & Permukaan",
  "animals-mascots": "Hewan, Karakter & Maskot",
  "education-science-medical": "Edukasi, Sains & Medis",
  "icons-logos-ui": "Ikon, Simbol & Elemen UI",
  "nature-ecology-weather": "Alam, Ekologi & Cuaca",
  "maps-skylines-travel": "Peta, Skyline & Pariwisata",
  "lifestyle-commercial-concepts": "Gaya Hidup & Konsep Komersial",
}

export function localizeTopicName(
  topicId: string,
  fallbackName: string,
  lang: MarketLang
): string {
  if (lang === "id") {
    return TOPIC_ID_NAMES_ID[topicId] ?? fallbackName
  }
  return fallbackName
}

function stripLegacyToolMentionsEn(text: string): string {
  return text
    .replace(/\s+in Background Studio/gi, " with clean commercial composition")
    .replace(
      /Ideal for Background Studio and Pattern Studio—/gi,
      "Focus on harmonious palettes and clean edges—"
    )
    .replace(/Prime fit for Mascot Studio—/gi, "")
    .replace(
      /Combine botanical motifs in Pattern Studio with ESG\/nature backgrounds in Background Studio\./gi,
      "Combine clean botanical motifs with calm, copy-space nature compositions."
    )
    .replace(
      /\s*optimized in Mastering\s*→\s*Vector Optimizer/gi,
      " with crisp, balanced vector geometry"
    )
    .replace(
      /\s*and launch the suggested Asset Creator tool\s*\([^)]*\)\s*on/gi,
      " and prioritize"
    )
    .replace(
      /\s*\(Background,\s*Mascot,\s*or\s*Pattern\)/gi,
      ""
    )
    .replace(
      /\s*Clean edges with Remove BG or trace to crisp EPS in Mastering\./gi,
      "Keep silhouettes crisp with clean, uncluttered backgrounds."
    )
    .replace(
      /\s*Upscale raster outputs to 3000px\+ or optimize seamless edges in Mastering\./gi,
      "Deliver high-resolution outputs (3000px+) or clean seamless edges ready for commercial buyers."
    )
}

export function localizeTopicDirection(
  topicId: string,
  fallbackDirection: string,
  lang: MarketLang
): string {
  if (lang === "en") {
    return stripLegacyToolMentionsEn(fallbackDirection)
  }
  switch (topicId) {
    case "seasonal-holidays":
      return "Fokus pada event Puncak Musim Dekat (6–10 minggu ke depan) dengan paket elemen terpisah, variasi warna, dan banner dengan ruang kosong teks."
    case "greetings-invitations":
      return "Buat template kartu ucapan & postingan media sosial dengan ruang tengah yang lega agar pembeli mudah menambahkan teks."
    case "backgrounds-surfaces":
      return "Produksi background bersih, tekstur harmonis, dan bingkai bertema dengan komposisi rapi serta resolusi tinggi."
    case "animals-mascots":
      return "Susun karakter dan pose hewan ekspresif di atas latar polos agar mudah dipakai untuk stiker, kaos POD, dan edukasi anak."
    case "education-science-medical":
      return "Utamakan kejelasan visual, proporsi rapi, dan akurasi bentuk untuk kebutuhan materi edukasi, presentasi, dan infografis."
    case "icons-logos-ui":
      return "Buat ikon dan simbol yang bersih, konsisten satu gaya, serta tetap jelas terbaca pada ukuran kecil."
    case "nature-ecology-weather":
      return "Fokus pada visual alam, ramah lingkungan, dan elemen botani modern dengan ruang kosong teks yang seimbang."
    case "maps-skylines-travel":
      return "Sajikan ikon wisata, landmark generik bebas merek, atau peta bergaya bersih yang serbaguna untuk promosi daerah."
    default:
      return "Buat visual komersial yang langsung jelas di thumbnail dan memiliki ruang kosong teks yang lega."
  }
}

const MONTH_NAMES_ID: Record<string, string> = {
  January: "Januari",
  February: "Februari",
  March: "Maret",
  April: "April",
  May: "Mei",
  June: "Juni",
  July: "Juli",
  August: "Agustus",
  September: "September",
  October: "Oktober",
  November: "November",
  December: "Desember",
}

export function localizeMonthLabel(label: string, lang: MarketLang): string {
  if (lang === "en") return label
  const parts = label.trim().split(/\s+/)
  if (parts.length === 0) return label
  const localizedMonth = MONTH_NAMES_ID[parts[0]] ?? parts[0]
  return [localizedMonth, ...parts.slice(1)].join(" ")
}

const CALENDAR_EVENT_ID: Record<string, string> = {
  "New Year & Goals": "Tahun Baru & Resolusi",
  "Lunar New Year Prep": "Persiapan Tahun Baru Imlek",
  "Winter Sale": "Diskon Musim Dingin",
  "Pongal & Republic Day": "Pongal & Hari Republik India",
  "Valentine's Day": "Hari Valentine",
  "Chinese New Year / Imlek": "Tahun Baru Imlek",
  "Carnival Season": "Musim Karnaval",
  "Ramadan Early Prep": "Persiapan Awal Ramadan",
  "Ramadan & Eid / Lebaran": "Ramadan & Idul Fitri / Lebaran",
  "Women's Day": "Hari Perempuan Internasional",
  "St. Patrick's Day": "Hari St. Patrick",
  "Holi & Spring Equinox": "Holi & Awal Musim Semi",
  "Easter & Good Friday": "Paskah & Jumat Agung",
  "Earth Day & Eco": "Hari Bumi & Ramah Lingkungan",
  "Cherry Blossom / Spring": "Bunga Sakura / Musim Semi",
  "Songkran & Tax Season": "Songkran & Musim Pajak",
  "Mother's Day": "Hari Ibu",
  "Graduation & Wedding": "Wisuda & Pernikahan",
  "Eid al-Adha & Vesak": "Idul Adha & Waisak",
  "Labor Day & Cinco de Mayo": "Hari Buruh & Cinco de Mayo",
  "Father's Day": "Hari Ayah",
  "World Environment Day": "Hari Lingkungan Hidup",
  "Summer Travel & Solstice": "Liburan Musim Panas",
  "International Yoga Day": "Hari Yoga Internasional",
  "4th of July (US)": "Hari Kemerdekaan AS (4 Juli)",
  "Tropical Summer & Camp": "Musim Panas Tropis & Kemah",
  "World Emoji Day": "Hari Emoji Sedunia",
  "Back-to-School Prep": "Persiapan Kembali ke Sekolah",
  "Back to School & Campus": "Kembali ke Sekolah & Kampus",
  "Indonesia 17 Agustus": "HUT RI 17 Agustus",
  "India Independence Day": "Hari Kemerdekaan India",
  "Onam & Cultural Festivals": "Onam & Festival Budaya",
  "Autumn & Fall Harvest": "Musim Gugur & Panen",
  "Mid-Autumn / Mooncake": "Festival Pertengahan Musim Gugur",
  "Ganesh Chaturthi": "Ganesh Chaturthi",
  "Oktoberfest & Q4 Prep": "Oktoberfest & Persiapan Q4",
  Halloween: "Halloween",
  "Pink Ribbon & Mental Health": "Pita Merah Muda & Kesehatan Mental",
  "Durga Puja & Diwali Prep": "Durga Puja & Persiapan Diwali",
  "Cyber Security Month": "Bulan Keamanan Siber",
  "Black Friday & 11.11 Sale": "Promo Black Friday & 11.11",
  Thanksgiving: "Thanksgiving",
  "Diwali / Deepavali": "Diwali / Deepavali",
  "Christmas Peak Indexing": "Puncak Indeks Natal",
  "Christmas & Holiday": "Natal & Liburan Akhir Tahun",
  "Winter & Snowflake": "Musim Dingin & Salju",
  "Year-End Business Report": "Laporan Bisnis Akhir Tahun",
  "New Year's Eve Countdown": "Hitung Mundur Malam Tahun Baru",
}

export function localizeCalendarEvent(ev: string, lang: MarketLang): string {
  if (lang === "en") return ev
  return CALENDAR_EVENT_ID[ev] ?? ev
}

export function localizeForecastBadge(
  monthOffset: number,
  fallbackBadge: string,
  lang: MarketLang
): string {
  if (lang === "en") return fallbackBadge
  if (monthOffset === 1) return "+1 Bln · Eksekusi Cepat"
  if (monthOffset === 2) return "+2 Bln · Waktu Upload Ideal"
  return "+3 Bln · Curi Start Awal"
}

export function localizeForecastAdvice(
  monthOffset: number,
  fallbackAdvice: string,
  lang: MarketLang
): string {
  if (lang === "en") return fallbackAdvice
  if (monthOffset === 1) {
    return "Permintaan pembeli sudah mulai aktif — prioritaskan Hidden Gems berkompetisi rendah agar aset cepat terindeks."
  }
  if (monthOffset === 2) {
    return "Momen ideal 6–9 minggu sebelum puncak pencarian pembeli agar aset Anda sempat terindeks dan naik ke halaman atas."
  }
  return "Produksi lebih awal untuk mengunci peringkat halaman pertama sebelum jumlah kontributor musiman membludak."
}

export function localizeForecastSignal(
  signalLabel: string,
  lang: MarketLang
): string {
  if (lang === "en") return signalLabel
  const s = signalLabel.trim()
  if (s === "Evergreen Gem") return "Hidden Gem Evergreen"
  if (s === "Evergreen Momentum") return "Momentum Evergreen"
  if (s === "Seasonal Match") return "Cocok Musiman"
  const gemWave = s.match(/^Hidden Gem · (\d+)x$/)
  if (gemWave) return `Hidden Gem · ${gemWave[1]}x`
  const verMatch = s.match(/^Verified (\d+)x$/)
  if (verMatch) return `Terverifikasi ${verMatch[1]}x`
  const egWave = s.match(/^Evergreen (\d+)x$/)
  if (egWave) return `Evergreen ${egWave[1]}x`
  const searchMatch = s.match(/^(\d[\d,.]*)\s+searches$/i)
  if (searchMatch) return `${searchMatch[1]} pencarian`
  return s
}

export function localizeVerdictLabel(
  actionVerdict: string | undefined,
  trademarkRisk: boolean,
  fallbackLabel: string | undefined,
  lang: MarketLang
): string {
  if (trademarkRisk || actionVerdict === "skip_ip_risk") {
    return lang === "id" ? "Hindari — Risiko IP" : "Skip — IP Risk"
  }
  switch (actionVerdict) {
    case "upcoming_peak":
      return lang === "id" ? "Puncak Musim Dekat" : "Upcoming Peak"
    case "build_now":
      return lang === "id" ? "Buat Sekarang" : "Build Now"
    case "off_season_hold":
      return lang === "id"
        ? "Tunda — Musim Lewat"
        : fallbackLabel || "Hold (Off-Season)"
    default:
      return lang === "id" ? "Evergreen Aman" : "Evergreen Safe"
  }
}

export function localizeOverviewCopy(
  params: {
    agencyName: string
    categoryName: string
    totalKeywords: number
    cumulativeBatches: number
    buildNowCount: number
    multiBatchVerifiedCount: number
    upcomingPeakCount: number
    trademarkRiskCount: number
    dataLagMonths: number
    topTopics: Array<{ id: string; name: string }>
    primeForecast?: { month_label: string; calendar_events: string[] } | null
    rawSummary: string
    rawFocus: string
    rawCaution: string
  },
  lang: MarketLang
): {
  marketSummary: string
  recommendedFocus: string
  cautionArea: string
} {
  if (lang === "en") {
    return {
      marketSummary: params.rawSummary,
      recommendedFocus: stripLegacyToolMentionsEn(params.rawFocus),
      cautionArea: params.rawCaution,
    }
  }

  const leadTopics = params.topTopics
    .slice(0, 3)
    .map((t) => localizeTopicName(t.id, t.name, "id"))
    .join(", ")

  const primeEventsText = params.primeForecast
    ? `${localizeMonthLabel(params.primeForecast.month_label, "id")} (${params.primeForecast.calendar_events
        .slice(0, 2)
        .map((e) => localizeCalendarEvent(e, "id"))
        .join(", ")})`
    : "kampanye musiman mendatang"

  const marketSummary = `${params.agencyName} (${params.categoryName}) saat ini memiliki ${params.totalKeywords.toLocaleString()} kata kunci tervalidasi dari ${params.cumulativeBatches} gelombang upload, didominasi topik ${leadTopics || "komersial utama"}. Sebanyak ${params.buildNowCount.toLocaleString()} kata kunci siap langsung dibuat (${params.multiBatchVerifiedCount.toLocaleString()} terverifikasi di beberapa gelombang, ${params.upcomingPeakCount.toLocaleString()} mendekati puncak dalam 3 bulan ke depan).`

  const topClusterLabel = params.topTopics[0]
    ? localizeTopicName(params.topTopics[0].id, params.topTopics[0].name, "id")
    : "klaster teratas"

  const recommendedFocus = `Gunakan filter "Buat Sekarang" atau "Prediksi 3 Bulan" (${primeEventsText}) dan prioritaskan Hidden Gems berkompetisi rendah di tema ${topClusterLabel}.`

  const cautionArea = `Dengan mempertimbangkan jeda data CSV historis selama ${params.dataLagMonths} bulan, kata kunci musiman yang puncaknya baru lewat otomatis ditandai "Tunda", dan ${params.trademarkRiskCount.toLocaleString()} istilah berpotensi melanggar merek/IP ditandai "Hindari".`

  return { marketSummary, recommendedFocus, cautionArea }
}

function localizeAssetType(
  rawType: string,
  categoryName: string,
  lang: MarketLang
): string {
  if (lang === "en") return rawType
  const lower = `${rawType} ${categoryName}`.toLowerCase()
  if (lower.includes("photo")) return "Foto Stok Komersial Resolusi Tinggi (3000px+)"
  if (lower.includes("video") || lower.includes("footage"))
    return "Klip Video / Motion Loop Komersial"
  if (lower.includes("seamless") || lower.includes("pattern"))
    return "Pola Seamless Tileable (EPS / PNG)"
  if (lower.includes("icon")) return "Paket Ikon Vektor Bersih (EPS 10 + SVG)"
  if (lower.includes("background") || lower.includes("frame"))
    return "Background / Bingkai Berlapis (EPS + JPG)"
  if (lower.includes("mascot") || lower.includes("clipart"))
    return "Paket Maskot / Clipart Terisolasi (EPS + PNG)"
  if (lower.includes("infographic") || lower.includes("diagram"))
    return "Infografis / Diagram Vektor Berlabel (EPS)"
  if (lower.includes("vector")) return "Vektor Komersial Terisolasi (EPS 10)"
  return "Aset Ilustrasi / Desain Komersial"
}

function localizeRiskNote(
  rawNote: string | null,
  trademarkRisk: boolean,
  actionVerdict: string | undefined,
  lang: MarketLang
): string | null {
  if (lang === "en") return rawNote
  if (trademarkRisk || actionVerdict === "skip_ip_risk") {
    return "Berpotensi mengandung merek dagang, karakter berlisensi, atau logo terdaftar. Hindari mengunggah bentuk resmi dan ubah ke konsep generik bebas merek."
  }
  if (actionVerdict === "off_season_hold") {
    return "Puncak musim untuk kata kunci ini baru saja lewat pada data historis beberapa bulan terakhir. Simpan untuk siklus berikutnya dan prioritaskan tema Evergreen atau Puncak Musim Dekat."
  }
  if (!rawNote) return null
  const lower = rawNote.toLowerCase()
  if (lower.includes("single-word broad")) {
    return "Kata kunci 1 kata terlalu umum dan persaingannya tinggi: tambahkan gaya visual, tema, atau konteks penggunaan agar aset lebih cepat naik."
  }
  if (
    lower.includes("outdated") ||
    lower.includes("2022") ||
    lower.includes("2023") ||
    lower.includes("2024") ||
    lower.includes("2025")
  ) {
    return "Mengandung tahun lama — perbarui desain dan metadata ke tahun berjalan/mendatang sebelum mengunggah."
  }
  if (lower.includes("past") || lower.includes("passed") || lower.includes("lag")) {
    return "Puncak pencarian musiman sudah lewat karena jeda data historis. Fokus pada persiapan event 1–3 bulan mendatang."
  }
  return rawNote
}

export function localizeKeywordBrief(
  kw: {
    keyword: string
    topic_id: string
    topic_name: string
    provider_classification: string | null
    traffic_value: number | null
    batch_appearances?: number
    action_verdict?: string
    trademark_risk: boolean
    why_it_matters: string
    creative_angles: string[]
    buyer_use_case: string
    recommended_asset_type: string
    risk_note: string | null
  },
  agencyName: string,
  categoryName: string,
  lang: MarketLang
): {
  riskNote: string | null
  whyItMatters: string
  creativeAngles: string[]
  recommendedAssetType: string
  buyerUseCase: string
} {
  if (lang === "en") {
    return {
      riskNote: kw.risk_note,
      whyItMatters: kw.why_it_matters,
      creativeAngles: kw.creative_angles.map((a) => stripLegacyToolMentionsEn(a)),
      recommendedAssetType: kw.recommended_asset_type,
      buyerUseCase: kw.buyer_use_case,
    }
  }

  const waves = kw.batch_appearances ?? 1
  const verifiedPrefix =
    waves >= 2 ? `Terverifikasi di ${waves} gelombang data! ` : ""
  const isGem = kw.provider_classification === "Hidden Gem"
  const topicLabel = localizeTopicName(kw.topic_id, kw.topic_name, "id")

  let whyItMatters: string
  if (kw.trademark_risk || kw.action_verdict === "skip_ip_risk") {
    whyItMatters = `Volume pencarian tinggi di ${agencyName}, namun '${kw.keyword}' merujuk pada merek, karakter, atau logo berlisensi. Hindari demi keamanan akun kontributor.`
  } else if (kw.action_verdict === "upcoming_peak") {
    whyItMatters = `${verifiedPrefix}'${kw.keyword}' memasuki puncak pencarian pembeli dalam 6–12 minggu ke depan di ${agencyName} (${categoryName}) — waktu paling ideal untuk upload sekarang.`
  } else if (kw.action_verdict === "off_season_hold") {
    whyItMatters = `${verifiedPrefix}'${kw.keyword}' memiliki trafik historis bagus di ${agencyName}, tetapi musimnya baru saja lewat pada data jeda 3 bulan. Simpan untuk siklus tahun depan.`
  } else if (isGem && kw.traffic_value !== null) {
    whyItMatters = `${verifiedPrefix}Hidden Gem berkeyakinan tinggi di ${agencyName}: menggabungkan ${kw.traffic_value.toLocaleString()} pencarian aktif dengan persaingan rendah — aman langsung digarap.`
  } else if (isGem) {
    whyItMatters = `${verifiedPrefix}Hidden Gem berkompetisi rendah di ${agencyName} (${categoryName}) dengan permintaan Evergreen yang stabil — upload baru berpeluang cepat naik.`
  } else if (kw.traffic_value !== null) {
    whyItMatters = `${verifiedPrefix}Permintaan pembeli Evergreen terbukti kuat (${kw.traffic_value.toLocaleString()} pencarian) di ${agencyName} — bedakan karya dengan komposisi bersih dan nilai paket.`
  } else {
    whyItMatters = `${verifiedPrefix}Permintaan pencarian komersial konsisten di ${agencyName} (${categoryName}) pada tema ${topicLabel}.`
  }

  const creativeAngles = kw.trademark_risk
    ? [
        "Hindari logo atau karakter resmi agar akun kontributor tetap aman.",
        "Buat konsep generik tanpa merek yang menjawab kebutuhan visual serupa.",
      ]
    : kw.topic_id === "animals-mascots"
      ? [
          `Buat paket 4–6 pose ekspresif '${kw.keyword}' di atas latar polos yang bersih.`,
          `Sediakan versi garis minimal / emblem sederhana dari '${kw.keyword}' untuk logo & merchandise.`,
          "Pastikan siluet dan tepi objek bersih agar mudah dipakai pembeli.",
        ]
      : kw.topic_id === "backgrounds-surfaces" ||
          kw.topic_id === "greetings-invitations"
        ? [
            `Rancang '${kw.keyword}' dengan ruang kosong di tengah agar mudah diberi teks oleh pembeli.`,
            "Sediakan variasi warna pastel hangat maupun palet korporat modern.",
            "Pastikan output beresolusi tinggi (3000px+) atau memiliki tepi seamless yang rapi.",
          ]
        : [
            `Pastikan siluet dan subjek '${kw.keyword}' langsung jelas terlihat pada ukuran thumbnail.`,
            "Gabungkan beberapa variasi gaya seragam atau sisakan ruang kosong teks yang lega.",
            "Jaga konsistensi palet warna, pencahayaan, dan kebersihan detail komersial.",
          ]

  const buyerUseCase = (() => {
    switch (kw.topic_id) {
      case "seasonal-holidays":
        return "Kampanye promosi hari raya, merchandise POD, undangan acara, dan konten media sosial."
      case "greetings-invitations":
        return "Kartu ucapan, alat tulis acara, konten sosial, dan template siap cetak."
      case "backgrounds-surfaces":
        return "Slide presentasi, banner iklan, desain kemasan, thumbnail, dan latar cetak."
      case "animals-mascots":
        return "Kaos & merchandise POD, paket stiker, lembar belajar anak, dan maskot UMKM."
      case "education-science-medical":
        return "Slide EdTech, lembar kerja sekolah, artikel kesehatan, dan infografis edukasi."
      case "icons-logos-ui":
        return "UI kit website/aplikasi, template branding, rambu visual, dan presentasi korporat."
      case "maps-skylines-travel":
        return "Promosi pariwisata, branding bisnis lokal, dan suvenir bertema daerah."
      default:
        return "Iklan pemasaran komersial, header blog, postingan media sosial, dan desain cetak."
    }
  })()

  return {
    riskNote: localizeRiskNote(
      kw.risk_note,
      kw.trademark_risk,
      kw.action_verdict,
      lang
    ),
    whyItMatters,
    creativeAngles,
    recommendedAssetType: localizeAssetType(
      kw.recommended_asset_type,
      categoryName,
      lang
    ),
    buyerUseCase,
  }
}
