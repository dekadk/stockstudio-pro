// =============================================================================
// StockStudio Pro — Bilingual (ID / EN) Motion Style Guidance & Recommender
//
// Zero-latency offline matcher & purpose-based metadata for all 16 Motion
// Studio styles. Keeps technical AI prompts strictly in English while presenting
// contributor-friendly Indonesian / English UI guidance synced with Market
// Insight's language switch.
// =============================================================================

import type { MarketLang } from "../market/market-i18n"

export type MotionStylePurposeId =
  | "all"
  | "background-loop"
  | "3d-realism"
  | "text-business-ui"
  | "icon-alpha"
  | "retro-craft"

export type MotionStyleConcretePurposeId = Exclude<MotionStylePurposeId, "all">

export interface MotionStylePurposeTab {
  id: MotionStylePurposeId
  label: Record<MarketLang, string>
}

export const MOTION_STYLE_PURPOSE_TABS: readonly MotionStylePurposeTab[] = [
  { id: "all", label: { id: "Semua", en: "All" } },
  {
    id: "background-loop",
    label: { id: "Background & Loop", en: "Background & Loop" },
  },
  { id: "3d-realism", label: { id: "3D & Realistis", en: "3D & Realism" } },
  {
    id: "text-business-ui",
    label: { id: "Teks, Bisnis & UI", en: "Text, Business & UI" },
  },
  { id: "icon-alpha", label: { id: "Ikon & Alpha", en: "Icon & Alpha" } },
  {
    id: "retro-craft",
    label: { id: "Retro & Ilustrasi", en: "Retro & Craft" },
  },
] as const

export const MOTION_STYLE_OPTGROUP_PURPOSES: ReadonlyArray<{
  id: MotionStyleConcretePurposeId
  label: Record<MarketLang, string>
}> = MOTION_STYLE_PURPOSE_TABS.filter(
  (t): t is { id: MotionStyleConcretePurposeId; label: Record<MarketLang, string> } =>
    t.id !== "all"
)

export interface MotionStyleGuidance {
  primaryPurpose: "auto" | MotionStyleConcretePurposeId
  purposes: MotionStyleConcretePurposeId[]
  summary: Record<MarketLang, string>
  bestFor: Record<MarketLang, string>
  practicalBadge: Record<MarketLang, string>
}

export const MOTION_STYLE_GUIDANCE: Record<string, MotionStyleGuidance> = {
  auto: {
    primaryPurpose: "auto",
    purposes: [
      "background-loop",
      "3d-realism",
      "text-business-ui",
      "icon-alpha",
      "retro-craft",
    ],
    summary: {
      id: "Sistem otomatis memilihkan gaya & pencahayaan terbaik sesuai tema yang Anda ketik.",
      en: "Automatically picks the best visual style, depth, and lighting rig for your theme.",
    },
    bestFor: {
      id: "Ketik tema di atas — sistem otomatis memilihkan style terbaik.",
      en: "Type a theme above — Auto picks the best matching style for you.",
    },
    practicalBadge: { id: "Otomatis", en: "Smart Auto" },
  },
  "golden-hour-realism": {
    primaryPurpose: "3d-realism",
    purposes: ["3d-realism", "background-loop"],
    summary: {
      id: "Matahari rendah, tekstur batu/kayu basah, pantulan genangan, daun tembus cahaya & kabut lembut.",
      en: "Low warm sun, wet stone/wood textures, mirror puddles, backlit leaves, and soft fog.",
    },
    bestFor: {
      id: "Suasana realistis, jalan basah/hujan, pasar malam, bokeh lampu, & alam senja.",
      en: "Realistic scenes, wet streets/rain, night markets, lamp bokeh, and golden-hour nature.",
    },
    practicalBadge: { id: "3D Realistis", en: "3D Realism" },
  },
  "cinema-3d-lookdev": {
    primaryPurpose: "3d-realism",
    purposes: ["3d-realism"],
    summary: {
      id: "Panggung 3D studio mewah dengan pencahayaan PBR, bayangan halus, & pantulan metal/emas.",
      en: "Luxury studio 3D stage with PBR materials, soft shadows, and crisp metal/gold reflections.",
    },
    bestFor: {
      id: "Showcase produk 3D, lampion emas Ramadan, koin, piala, podium, & objek mewah.",
      en: "3D product showcases, golden Ramadan lanterns, coins, trophies, and luxury pedestals.",
    },
    practicalBadge: { id: "3D Studio", en: "3D Studio" },
  },
  "liquid-glass-shader": {
    primaryPurpose: "3d-realism",
    purposes: ["3d-realism", "background-loop"],
    summary: {
      id: "Efek kaca cair, kristal, krom, & gelombang caustics halus berbasis shader WebGL2.",
      en: "Refractive liquid glass, crystal, chrome, and caustic waves rendered with WebGL2 shaders.",
    },
    bestFor: {
      id: "Visual AI/futuristik, background kaca cair abstrak, teknologi modern, & logo mewah.",
      en: "AI/futuristic visuals, liquid glass backdrops, modern tech, and glossy luxury loops.",
    },
    practicalBadge: { id: "Shader WebGL2", en: "WebGL2 Shader" },
  },
  "stylized-isometric-3d": {
    primaryPurpose: "3d-realism",
    purposes: ["3d-realism", "text-business-ui"],
    summary: {
      id: "Dunia 3D isometrik/voxel rapi seperti miniatur gedung, kota, atau blok teknologi.",
      en: "Clean isometric/voxel 3D dioramas for miniature cities, buildings, and tech blocks.",
    },
    bestFor: {
      id: "Smart city, logistik/pengiriman, server cloud, properti, & konsep SaaS isometrik.",
      en: "Smart cities, logistics/delivery, cloud servers, real estate, and isometric SaaS scenes.",
    },
    practicalBadge: { id: "Isometrik 3D", en: "Isometric 3D" },
  },
  "fluid-particles-bg": {
    primaryPurpose: "background-loop",
    purposes: ["background-loop"],
    summary: {
      id: "Aliran partikel, bokeh, gelombang lembut, & debu cahaya mulus untuk background 4K.",
      en: "Smooth flowing particles, glowing bokeh, soft waves, and light dust for 4K backdrops.",
    },
    bestFor: {
      id: "Background loop abstrak, acara/stage, bokeh emas, perayaan, & latar presentasi.",
      en: "Abstract loop backgrounds, event stages, golden bokeh, celebrations, and presentations.",
    },
    practicalBadge: { id: "Background Loop", en: "Loop Backdrop" },
  },
  "cinema-25d-parallax": {
    primaryPurpose: "background-loop",
    purposes: ["background-loop", "3d-realism"],
    summary: {
      id: "Gerakan kamera sinematik berlapis depan-belakang agar gambar pemandangan terasa hidup.",
      en: "Cinematic multiplane depth camera drift bringing layered landscapes and artwork to life.",
    },
    bestFor: {
      id: "Pemandangan gunung, langit/awan senja, ilustrasi berlapis, & animasi gambar 2.5D.",
      en: "Mountains, sunset skies, clouds, layered illustrations, and living 2.5D artwork.",
    },
    practicalBadge: { id: "Parallax 2.5D", en: "2.5D Parallax" },
  },
  "kinetic-reel": {
    primaryPurpose: "text-business-ui",
    purposes: ["text-business-ui"],
    summary: {
      id: "Tipografi tajam bergaya editorial/broadcast dengan ritme cepat & transisi bersih.",
      en: "Bold editorial/broadcast kinetic typography with snappy timing and crisp reveals.",
    },
    bestFor: {
      id: "Judul promo, lower-third, teks diskon/sale, quote motivasi, & bumper video.",
      en: "Promo titles, lower-thirds, sale announcements, quotes, and video bumpers.",
    },
    practicalBadge: { id: "Teks & Promo", en: "Type & Promo" },
  },
  "dataviz-manim-explainer": {
    primaryPurpose: "text-business-ui",
    purposes: ["text-business-ui"],
    summary: {
      id: "Grafik bersih, animasi kurva, angka KPI, & diagram geometris presisi bergaya explainer.",
      en: "Clean animated charts, KPI counters, curves, and crisp geometric explainer diagrams.",
    },
    bestFor: {
      id: "Grafik saham naik, statistik bisnis, laporan KPI, keuangan, & edukasi matematika.",
      en: "Rising stock charts, business stats, KPI reports, finance, and math explainers.",
    },
    practicalBadge: { id: "Grafik & Data", en: "Data & Charts" },
  },
  "bento-ui-motion": {
    primaryPurpose: "text-business-ui",
    purposes: ["text-business-ui"],
    summary: {
      id: "Susunan kartu UI modern bergaya dashboard SaaS dengan sorotan garis tepi halus.",
      en: "Modern bento-grid SaaS dashboard cards with clean layout reveals and subtle border beams.",
    },
    bestFor: {
      id: "Mockup aplikasi, dashboard analitik, demo fitur SaaS, & kartu UI teknologi.",
      en: "App mockups, analytics dashboards, SaaS feature demos, and modern UI cards.",
    },
    practicalBadge: { id: "UI & Dashboard", en: "UI & SaaS" },
  },
  "code-terminal-deck": {
    primaryPurpose: "text-business-ui",
    purposes: ["text-business-ui", "retro-craft"],
    summary: {
      id: "Tampilan editor kode & terminal developer dengan pengetikan halus & highlight sintaks.",
      en: "Clean developer code editor and terminal walkthrough with smooth typing and highlights.",
    },
    bestFor: {
      id: "Konten pemrograman, tutorial koding, keamanan siber, DevOps, & AI developer.",
      en: "Programming clips, coding tutorials, cybersecurity, DevOps, and AI dev concepts.",
    },
    practicalBadge: { id: "Kode & Tech", en: "Code & Tech" },
  },
  "ad-morph": {
    primaryPurpose: "text-business-ui",
    purposes: ["text-business-ui", "icon-alpha"],
    summary: {
      id: "Bentuk geometris tegas berubah mulus dengan bayangan solid datar untuk visual brand.",
      en: "Bold flat geometric shapes morphing seamlessly via clean portals with hard offset shadows.",
    },
    bestFor: {
      id: "Reveal brand/logo, transisi iklan datar, intro produk modern, & visual sosmed.",
      en: "Brand/logo reveals, flat ad transitions, modern product intros, and social promos.",
    },
    practicalBadge: { id: "Brand & Iklan", en: "Brand & Ads" },
  },
  "geometric-alpha-loop": {
    primaryPurpose: "icon-alpha",
    purposes: ["icon-alpha"],
    summary: {
      id: "Motif & ikon geometris mulus yang siap diekspor dengan latar transparan (MOV Alpha / GIF).",
      en: "Seamless looping geometric motifs and icons built for transparent MOV Alpha / GIF export.",
    },
    bestFor: {
      id: "Ikon transparan (Alpha), stiker animasi, badge/label, loader/spinner, & elemen overlay.",
      en: "Transparent alpha icons, animated stickers, badges, loaders/spinners, and overlays.",
    },
    practicalBadge: { id: "Support Alpha", en: "Alpha Ready" },
  },
  "handdrawn-risograph": {
    primaryPurpose: "retro-craft",
    purposes: ["retro-craft"],
    summary: {
      id: "Tekstur kertas potong, tinta cetak risograph, & garis ilustrasi hangat bergaya kolase.",
      en: "Paper-cut textures, risograph ink grain, and warm hand-drawn editorial collage craft.",
    },
    bestFor: {
      id: "Kolase kertas, kartu ucapan artistik, tema edukasi/anak, sketsa, & ilustrasi hangat.",
      en: "Paper collages, greeting cards, kids/education themes, sketches, and warm crafts.",
    },
    practicalBadge: { id: "Kertas & Kolase", en: "Paper & Craft" },
  },
  "pixel-art-spritestack": {
    primaryPurpose: "retro-craft",
    purposes: ["retro-craft", "icon-alpha"],
    summary: {
      id: "Estetika pixel art 8-bit/16-bit tajam dengan kedalaman sprite-stack bergaya game retro.",
      en: "Crisp 8-bit/16-bit pixel art visuals with layered 2.5D sprite-stack depth.",
    },
    bestFor: {
      id: "Tema game retro, arcade, ikon pixel art, karakter 8-bit/16-bit, & nostalgia gaming.",
      en: "Retro gaming, arcade scenes, pixel icons, 8-bit/16-bit sprites, and nostalgic loops.",
    },
    practicalBadge: { id: "Pixel Retro", en: "Pixel Retro" },
  },
  "retro-crt-dither": {
    primaryPurpose: "retro-craft",
    purposes: ["retro-craft", "background-loop"],
    summary: {
      id: "Layar tabung CRT, scanline VHS, efek dither/glitch, & osiloskop bernuansa sci-fi retro.",
      en: "CRT scanlines, VHS texture, Bayer dithering, glitch signals, and retro sci-fi scopes.",
    },
    bestFor: {
      id: "Efek glitch/VHS, radar sci-fi, cyberpunk, komputer jadul, & sinyal osiloskop.",
      en: "Glitch/VHS overlays, sci-fi radars, cyberpunk moods, vintage PCs, and oscilloscopes.",
    },
    practicalBadge: { id: "CRT & Glitch", en: "CRT & Glitch" },
  },
}

const DEFAULT_GUIDANCE: MotionStyleGuidance = MOTION_STYLE_GUIDANCE.auto

export const MOTION_STYLE_SHORT_LABELS: Record<string, string> = {
  auto: "Auto",
  "ad-morph": "Ad Morph",
  "kinetic-reel": "Kinetic Reel",
  "liquid-glass-shader": "Liquid Glass",
  "fluid-particles-bg": "Fluid Swirl",
  "cinema-3d-lookdev": "Cinema 3D",
  "cinema-25d-parallax": "2.5D Parallax",
  "stylized-isometric-3d": "Isometric 3D",
  "dataviz-manim-explainer": "DataViz",
  "bento-ui-motion": "Bento UI",
  "handdrawn-risograph": "Risograph",
  "code-terminal-deck": "Code Deck",
  "pixel-art-spritestack": "Pixel Art",
  "retro-crt-dither": "Retro CRT",
  "geometric-alpha-loop": "Alpha Loop",
  "golden-hour-realism": "Golden Hour",
}

export function getMotionStyleShortLabel(styleId: string): string {
  return MOTION_STYLE_SHORT_LABELS[styleId] ?? styleId
}

export function getMotionStyleGuidance(styleId: string): MotionStyleGuidance {
  return MOTION_STYLE_GUIDANCE[styleId] ?? DEFAULT_GUIDANCE
}

export function getPurposeLabel(
  purposeId: "auto" | MotionStyleConcretePurposeId,
  lang: MarketLang
): string {
  if (purposeId === "auto") return lang === "id" ? "Otomatis" : "Auto"
  const tab = MOTION_STYLE_PURPOSE_TABS.find((t) => t.id === purposeId)
  return tab ? tab.label[lang] : purposeId
}

export interface MotionStyleRecommendation {
  primaryId: string | null
  recommendedIds: string[]
}

interface MatcherRule {
  styleId: string
  pattern: RegExp
  weight: number
}

const MATCHER_RULES: readonly MatcherRule[] = [
  // Realistic 3D / Golden hour / Wet streets / Night market
  {
    styleId: "golden-hour-realism",
    pattern:
      /\b(realistis|realistic|photoreal|foto realistis|golden hour|genangan|puddle|wet street|jalan basah|hujan|rain|pasar malam|night market|bianglala|ferris|aspal|daun|backlit|lampu jalan|street lamp|depth of field|bokeh lampu)\b/gi,
    weight: 4,
  },
  {
    styleId: "golden-hour-realism",
    pattern: /\b(senja|sore|alam|nature|hutan|forest|taman|park|cafe|kafe|malam|night)\b/gi,
    weight: 2,
  },

  // DataViz / KPI / Finance / Math
  {
    styleId: "dataviz-manim-explainer",
    pattern:
      /\b(chart|grafik|data|kpi|saham|stock market|statistik|stats|diagram|math|matematika|angka|infograf|infographic|keuangan|finance|revenue|profit|pertumbuhan|growth|persentase|percent|kurva|curve|crypto|forex)\b/gi,
    weight: 4,
  },

  // Liquid Glass & Shader
  {
    styleId: "liquid-glass-shader",
    pattern:
      /\b(glass|kaca|kristal|crystal|liquid|cair|chrome|krom|shader|caustic|refract|prism|prisma|hologra|iridescent|bubble|gelembung|orb|silk|sutra|fluid metal)\b/gi,
    weight: 4,
  },

  // Cinema 3D Stage & Product Lookdev
  {
    styleId: "cinema-3d-lookdev",
    pattern:
      /\b(3d|produk|product|clay|panggung|pedestal|podium|luxury|mewah|emas|gold|golden|metallic|logam|ramadan|ramadhan|lampion|lantern|ketupat|idul fitri|lebaran|natal|christmas|koin|coin|piala|trophy|studio|kemasan|bottle|botol|parfum)\b/gi,
    weight: 3.5,
  },

  // Isometric & Voxel 3D
  {
    styleId: "stylized-isometric-3d",
    pattern:
      /\b(isometr|isometrik|voxel|blok|cube|kubus|cutaway|gedung|building|city|kota|smart city|logistik|logistics|gudang|warehouse|server|cloud|miniatur|diorama|pabrik|factory|rumah|house|properti|property)\b/gi,
    weight: 4,
  },

  // 2.5D Multiplane Parallax
  {
    styleId: "cinema-25d-parallax",
    pattern:
      /\b(parallax|landscape|pemandangan|gunung|mountain|sunset|sunrise|terbit|awan|clouds|langit|sky|depth|multiplane|laut|ocean|pantai|beach|danau|lake|lembah|valley|sawah|desert|gurun)\b/gi,
    weight: 3.5,
  },

  // Pixel Art
  {
    styleId: "pixel-art-spritestack",
    pattern:
      /\b(pixel|piksel|8-bit|16-bit|8bit|16bit|retro game|arcade|sprite|nes|game retro|pixelated)\b/gi,
    weight: 4.5,
  },

  // Retro CRT / Glitch / VHS / Cyberpunk
  {
    styleId: "retro-crt-dither",
    pattern:
      /\b(crt|vhs|glitch|radar|hacker|matrix|cyberpunk|scanline|osiloskop|oscilloscope|dither|tv jadul|retro sci-fi|sci-fi|neon retro|synthwave|vaporwave|analog)\b/gi,
    weight: 4,
  },

  // Code Deck & Terminal
  {
    styleId: "code-terminal-deck",
    pattern:
      /\b(code|kode|koding|coding|programming|pemrograman|ide|javascript|python|terminal|command line|devops|software|cybersecurity|developer|api|script)\b/gi,
    weight: 4.5,
  },

  // Hand-Drawn / Paper-Cut / Risograph
  {
    styleId: "handdrawn-risograph",
    pattern:
      /\b(kertas|paper|paper-cut|riso|risograph|sketch|sketsa|hand-drawn|hand drawn|kolase|collage|cat air|watercolor|tinta|ink|craft|origami|doodle|edukasi anak|kartu ucapan|greeting card|scrapbook)\b/gi,
    weight: 4,
  },

  // Bento UI / SaaS / Dashboard
  {
    styleId: "bento-ui-motion",
    pattern:
      /\b(ui|ux|bento|dashboard|saas|widget|app card|mockup|aplikasi|interface|notif|notifikasi|analytics|panel|kartu ui|website|landing)\b/gi,
    weight: 4,
  },

  // Fluid Particles & Background Loops
  {
    styleId: "fluid-particles-bg",
    pattern:
      /\b(partikel|particle|particles|bokeh|swirl|wave|gelombang|abstract|abstrak|background|latar|backdrop|confetti|konfeti|sparkle|kilau|bintang|star|galaksi|galaxy|nebula|aura|energi|energy|event|stage|wedding|pernikahan|imlek|tahun baru|new year|valentine|loop)\b/gi,
    weight: 3,
  },

  // Kinetic Typography / Titles / Lower-Third
  {
    styleId: "kinetic-reel",
    pattern:
      /\b(title|judul|text|teks|typography|tipografi|lower-third|lower third|promo|headline|quote|kutipan|diskon|sale|flash sale|discount|banner|subtitle|intro teks|kinetic|tulisan|ucapan|broadcast)\b/gi,
    weight: 4,
  },

  // Geometric Alpha Loop / Icons / Stickers
  {
    styleId: "geometric-alpha-loop",
    pattern:
      /\b(icon|ikon|sticker|stiker|badge|label|loader|spinner|loading|alpha|transparan|transparent|roket|rocket|checklist|centang|like|heart|love|bell|lonceng|emoji|motif|overlay|arrow|panah|button|tombol|pointer|cursor)\b/gi,
    weight: 4,
  },

  // Ad Morph / Brand Shape Reveal
  {
    styleId: "ad-morph",
    pattern:
      /\b(brand|merek|logo|reveal|morph|shape|iklan|ads|commercial|bumper|transisi|transition|ident|opener|flat|minimalis|minimal|geometric reveal)\b/gi,
    weight: 3,
  },
]

export function recommendMotionStyles(
  brief: string,
  options?: { hasRefAssets?: boolean; transparentBg?: boolean }
): MotionStyleRecommendation {
  const q = (brief || "").trim().toLowerCase()
  const scores = new Map<string, number>()

  if (q.length > 0) {
    for (const rule of MATCHER_RULES) {
      rule.pattern.lastIndex = 0
      const matches = q.match(rule.pattern)
      if (matches && matches.length > 0) {
        const add = rule.weight + Math.min(2, matches.length - 1) * 1.2
        scores.set(rule.styleId, (scores.get(rule.styleId) ?? 0) + add)
      }
    }
  }

  if (options?.hasRefAssets && q.length > 0) {
    if (/\b(foto|photo|ilustrasi|illustration|gambar|artwork|hidupkan|animate)\b/i.test(q)) {
      scores.set(
        "cinema-25d-parallax",
        (scores.get("cinema-25d-parallax") ?? 0) + 2.5
      )
    }
  }

  if (options?.transparentBg) {
    if (
      scores.size === 0 ||
      /\b(icon|ikon|badge|stiker|sticker|logo|loader|spinner|overlay|alpha|transparan|transparent)\b/i.test(
        q
      )
    ) {
      scores.set(
        "geometric-alpha-loop",
        (scores.get("geometric-alpha-loop") ?? 0) + 2.2
      )
    }
  }

  if (scores.size === 0) {
    return { primaryId: null, recommendedIds: [] }
  }

  const ranked = Array.from(scores.entries()).sort((a, b) => b[1] - a[1])
  const recommendedIds = ranked.slice(0, 2).map(([id]) => id)
  return {
    primaryId: recommendedIds[0] ?? null,
    recommendedIds,
  }
}

export interface MotionStyleUiText {
  autoOptionDefault: string
  optgroupRecommended: string
  recommendedBadge: string
  selectedBadge: string
  bestForPrefix: string
  modalTitle: string
  modalSubtitle: string
  searchPlaceholder: string
  emptySearch: string
  toastSelectedPrefix: string
}

export const MOTION_STYLE_UI_TEXT: Record<MarketLang, MotionStyleUiText> = {
  id: {
    autoOptionDefault: "Auto (Otomatis)",
    optgroupRecommended: "★ Rekomendasi untuk tema ini",
    recommendedBadge: "★ Rekomendasi",
    selectedBadge: "Dipilih",
    bestForPrefix: "Cocok untuk:",
    modalTitle: "Motion Style Library",
    modalSubtitle:
      "Arahkan kursor ke kartu untuk preview langsung · Klik untuk memilih",
    searchPlaceholder: "Cari style atau tema (mis. Ramadan, saham, ikon)…",
    emptySearch: "Tidak ada style yang cocok dengan filter atau pencarian ini.",
    toastSelectedPrefix: "Style dipilih:",
  },
  en: {
    autoOptionDefault: "Auto (Recommended)",
    optgroupRecommended: "★ Recommended for this theme",
    recommendedBadge: "★ Recommended",
    selectedBadge: "Selected",
    bestForPrefix: "Best for:",
    modalTitle: "Motion Style Library",
    modalSubtitle: "Hover any card for a live preview · Click to apply style",
    searchPlaceholder: "Search styles or themes (e.g. Ramadan, chart, icon)…",
    emptySearch: "No styles match this filter or search query.",
    toastSelectedPrefix: "Selected style:",
  },
}
