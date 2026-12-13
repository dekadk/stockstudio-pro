import { invoke } from "@tauri-apps/api/core"

export type AccountProviderId = "google-flow" | "gemini" | "chatgpt" | "claude"

export interface AccountProviderDefinition {
  id: AccountProviderId
  name: string
  shortName: string
  url: string
  description: string
}

export const ACCOUNT_PROVIDERS: readonly AccountProviderDefinition[] = [
  {
    id: "google-flow",
    name: "Google Flow",
    shortName: "Google Flow",
    url: "https://flow.google",
    description:
      "Isolated Google Flow profiles for visual asset creation and studio tools.",
  },
  {
    id: "gemini",
    name: "Gemini",
    shortName: "Gemini",
    url: "https://gemini.google.com/app",
    description:
      "Multi-account Google Gemini workspaces for prompts, research, and Canvas.",
  },
  {
    id: "chatgpt",
    name: "ChatGPT",
    shortName: "ChatGPT",
    url: "https://chatgpt.com",
    description:
      "Switch seamlessly across unlimited isolated OpenAI ChatGPT accounts.",
  },
  {
    id: "claude",
    name: "Claude",
    shortName: "Claude",
    url: "https://claude.ai",
    description:
      "Run multiple isolated Anthropic Claude sessions with persistent sign-in.",
  },
] as const

export function isValidAccountProvider(value: unknown): value is AccountProviderId {
  return (
    value === "google-flow" ||
    value === "gemini" ||
    value === "chatgpt" ||
    value === "claude"
  )
}

export function normalizeAccountProvider(value: unknown): AccountProviderId {
  return isValidAccountProvider(value) ? value : "google-flow"
}

export function getAccountProviderMeta(
  provider: unknown
): AccountProviderDefinition {
  const id = normalizeAccountProvider(provider)
  return ACCOUNT_PROVIDERS.find((p) => p.id === id) ?? ACCOUNT_PROVIDERS[0]
}

export type StoredAccount = {
  id: string
  name: string
  email: string | null
  avatarUrl: string | null
  avatar: string
  favorite: boolean
  order: number
  provider?: AccountProviderId
}

const STORAGE_KEY = "stockstudio-accounts"

function isAccount(value: unknown): value is StoredAccount {
  if (!value || typeof value !== "object") return false
  const a = value as Partial<StoredAccount>
  return (
    typeof a.id === "string" &&
    typeof a.name === "string" &&
    (a.email === null || typeof a.email === "string") &&
    (a.avatarUrl === null || typeof a.avatarUrl === "string") &&
    typeof a.avatar === "string" &&
    typeof a.favorite === "boolean" &&
    typeof a.order === "number" &&
    (a.provider === undefined || isValidAccountProvider(a.provider))
  )
}

function withNormalizedProvider(account: StoredAccount): StoredAccount {
  return {
    ...account,
    provider: normalizeAccountProvider(account.provider),
  }
}

export async function loadAccounts(): Promise<StoredAccount[]> {
  try {
    const native = await invoke<unknown>("load_accounts")
    if (native !== null && native !== undefined) {
      if (!Array.isArray(native) || !native.every(isAccount)) {
        throw new Error("Invalid stored account data")
      }
      localStorage.removeItem(STORAGE_KEY)
      return [...native]
        .map(withNormalizedProvider)
        .sort((a, b) => a.order - b.order)
    }

    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw !== null) {
      const parsed: unknown = JSON.parse(raw)
      if (!Array.isArray(parsed) || !parsed.every(isAccount)) {
        throw new Error("Invalid stored account data")
      }
      const normalized = parsed.map(withNormalizedProvider)
      await invoke("save_accounts", { accounts: normalized })
      localStorage.removeItem(STORAGE_KEY)
      return [...normalized].sort((a, b) => a.order - b.order)
    }
    return []
  } catch (error) {
    console.error("StockStudio Pro account data could not be loaded", error)
    return []
  }
}

export async function saveAccounts(accounts: StoredAccount[]) {
  try {
    const normalized = accounts.map(withNormalizedProvider)
    if (!normalized.every(isAccount)) throw new Error("Invalid account data")
    await invoke("save_accounts", { accounts: normalized })
    localStorage.removeItem(STORAGE_KEY)
  } catch (error) {
    console.error("StockStudio Pro account data could not be saved", error)
  }
}
