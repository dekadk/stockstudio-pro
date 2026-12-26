import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Brain,
  Building2,
  CheckCircle2,
  CloudUpload,
  Cpu,
  Database,
  Edit3,
  FileSpreadsheet,
  FolderPlus,
  Image as ImageIcon,
  KeyRound,
  Layers,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  TrendingUp,
  Upload,
  X,
} from "lucide-react";
import { normalizeError, type AdminBackendClient } from "../api/client";
import { ErrorPanel, LoadingPanel } from "../components/StateViews";
import { EnvironmentBadge } from "../components/StatusBadge";
import type {
  CsvInputSource,
  Environment,
  GeminiKeyPoolStatus,
  MarketAgencyItem,
  MarketBatchAuditItem,
  MarketBatchPreview,
  MarketCategoryItem,
  OllamaStatus,
} from "../types/api";

interface MarketInsightPageProps {
  client: AdminBackendClient;
  environment: Environment;
  canEdit: boolean;
  canDelete: boolean;
}

const MAX_LOGO_BYTES = 256 * 1024;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const MarketInsightPage: React.FC<MarketInsightPageProps> = ({
  client,
  environment,
  canEdit,
  canDelete,
}) => {
  const [agencies, setAgencies] = useState<MarketAgencyItem[]>([]);
  const [categories, setCategories] = useState<MarketCategoryItem[]>([]);
  const [recentBatches, setRecentBatches] = useState<MarketBatchAuditItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [selectedAgencyId, setSelectedAgencyId] = useState<string>("");
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>("");

  // Agency Modal State
  const [agencyModalMode, setAgencyModalMode] = useState<"create" | "edit" | null>(
    null
  );
  const [editingAgencyId, setEditingAgencyId] = useState<string | null>(null);
  const [agencyName, setAgencyName] = useState("");
  const [agencySlug, setAgencySlug] = useState("");
  const [agencyLogo, setAgencyLogo] = useState<string | null>(null);
  const [agencySortOrder, setAgencySortOrder] = useState("10");
  const [agencyEnabled, setAgencyEnabled] = useState(true);
  const [agencyFormError, setAgencyFormError] = useState<string | null>(null);
  const [agencySubmitting, setAgencySubmitting] = useState(false);

  // Category Modal State
  const [categoryModalMode, setCategoryModalMode] = useState<
    "create" | "edit" | null
  >(null);
  const [editingCategoryId, setEditingCategoryId] = useState<string | null>(null);
  const [categoryName, setCategoryName] = useState("");
  const [categorySlug, setCategorySlug] = useState("");
  const [categorySortOrder, setCategorySortOrder] = useState("10");
  const [categoryEnabled, setCategoryEnabled] = useState(true);
  const [categoryFormError, setCategoryFormError] = useState<string | null>(null);
  const [categorySubmitting, setCategorySubmitting] = useState(false);

  // CSV Batch, Cumulative Merge, 3-Month Lag & AI Pipeline State
  const [selectedFilePaths, setSelectedFilePaths] = useState<string[]>([]);
  const [inlineCsvSources, setInlineCsvSources] = useState<CsvInputSource[]>([]);
  const [mergeMode, setMergeMode] = useState<"append" | "replace">("append");
  const [dataLagMonths, setDataLagMonths] = useState<number>(3);
  const [aiProvider, setAiProvider] = useState<"gemini" | "ollama" | "none">(
    "gemini"
  );
  const [geminiModel, setGeminiModel] = useState<string>("gemini-2.5-flash");
  const [geminiStatus, setGeminiStatus] = useState<GeminiKeyPoolStatus | null>(
    null
  );
  const [geminiEditorOpen, setGeminiEditorOpen] = useState<boolean>(false);
  const [geminiKeysInput, setGeminiKeysInput] = useState<string>("");
  const [savingGeminiKeys, setSavingGeminiKeys] = useState<boolean>(false);

  const [ollamaStatus, setOllamaStatus] = useState<OllamaStatus | null>(null);
  const [checkingOllama, setCheckingOllama] = useState(false);
  const [selectedOllamaModel, setSelectedOllamaModel] = useState<string>("");
  const [maxAiKeywords, setMaxAiKeywords] = useState<number>(80);
  const [processingBatch, setProcessingBatch] = useState(false);
  const [publishingPrepared, setPublishingPrepared] = useState(false);
  const [preview, setPreview] = useState<MarketBatchPreview | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const csvFileInputRef = useRef<HTMLInputElement | null>(null);
  const logoFileInputRef = useRef<HTMLInputElement | null>(null);

  const loadCatalog = useCallback(async () => {
    if (!client.fetchMarketCatalog) {
      setError("Market Insight commands are not available in this build.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await client.fetchMarketCatalog();
      setAgencies(res.agencies ?? []);
      setCategories(res.categories ?? []);
      setRecentBatches(res.recent_batches ?? []);

      setSelectedAgencyId((prev) => {
        if (prev && res.agencies.some((a) => a.id === prev)) return prev;
        return res.agencies[0]?.id ?? "";
      });
    } catch (err) {
      setError(normalizeError(err));
    } finally {
      setLoading(false);
    }
  }, [client]);

  const loadGeminiStatus = useCallback(async () => {
    if (!client.getMarketGeminiKeysStatus) return;
    try {
      const st = await client.getMarketGeminiKeysStatus();
      setGeminiStatus(st);
      if (!st.configured) {
        setGeminiEditorOpen(true);
      }
    } catch {}
  }, [client]);

  const refreshOllama = useCallback(async () => {
    if (!client.checkMarketOllamaStatus) return;
    setCheckingOllama(true);
    try {
      const status = await client.checkMarketOllamaStatus();
      setOllamaStatus(status);
      if (status.online) {
        setSelectedOllamaModel((prev) =>
          prev && status.models.includes(prev)
            ? prev
            : status.recommended_model ?? status.models[0] ?? ""
        );
      }
    } catch {
      setOllamaStatus({
        online: false,
        base_url: "http://127.0.0.1:11434",
        models: [],
        recommended_model: null,
        error: "Unable to query local Ollama status.",
      });
    } finally {
      setCheckingOllama(false);
    }
  }, [client]);

  useEffect(() => {
    void loadCatalog();
    void loadGeminiStatus();
    void refreshOllama();
  }, [loadCatalog, loadGeminiStatus, refreshOllama]);

  const agencyCategories = useMemo(
    () => categories.filter((c) => c.agency_id === selectedAgencyId),
    [categories, selectedAgencyId]
  );

  useEffect(() => {
    setSelectedCategoryId((prev) => {
      if (prev && agencyCategories.some((c) => c.id === prev)) return prev;
      return agencyCategories[0]?.id ?? "";
    });
  }, [agencyCategories]);

  const selectedAgency = useMemo(
    () => agencies.find((a) => a.id === selectedAgencyId) ?? null,
    [agencies, selectedAgencyId]
  );
  const selectedCategory = useMemo(
    () => categories.find((c) => c.id === selectedCategoryId) ?? null,
    [categories, selectedCategoryId]
  );

  useEffect(() => {
    setPreview(null);
    setMergeMode("append");
  }, [selectedAgencyId, selectedCategoryId]);

  const handleSaveGeminiVault = async () => {
    if (!client.saveMarketGeminiKeys) return;
    setSavingGeminiKeys(true);
    setError(null);
    try {
      const st = await client.saveMarketGeminiKeys(geminiKeysInput);
      setGeminiStatus(st);
      setGeminiKeysInput("");
      setGeminiEditorOpen(!st.configured);
      setNotice(
        st.configured
          ? `Saved ${st.key_count} Gemini API key(s) securely in Windows Keyring.`
          : "Cleared stored Gemini API keys from Windows Keyring."
      );
    } catch (err) {
      setError(normalizeError(err));
    } finally {
      setSavingGeminiKeys(false);
    }
  };

  const handleLogoFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setAgencyFormError(null);

    const allowedTypes = ["image/svg+xml", "image/png", "image/webp"];
    if (!allowedTypes.includes(file.type)) {
      setAgencyFormError("Only SVG, PNG, and WebP logo files are supported.");
      return;
    }
    if (file.size > MAX_LOGO_BYTES) {
      setAgencyFormError("Logo file exceeds 256 KB maximum size.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setAgencyLogo(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const openCreateAgency = () => {
    setAgencyName("");
    setAgencySlug("");
    setAgencyLogo(null);
    setAgencySortOrder(String((agencies.length + 1) * 10));
    setAgencyEnabled(true);
    setAgencyFormError(null);
    setEditingAgencyId(null);
    setAgencyModalMode("create");
  };

  const openEditAgency = (agency: MarketAgencyItem) => {
    setAgencyName(agency.name);
    setAgencySlug(agency.slug);
    setAgencyLogo(agency.logo_data_url);
    setAgencySortOrder(String(agency.sort_order));
    setAgencyEnabled(agency.enabled);
    setAgencyFormError(null);
    setEditingAgencyId(agency.id);
    setAgencyModalMode("edit");
  };

  const handleSubmitAgency = async (e: React.FormEvent) => {
    e.preventDefault();
    setAgencyFormError(null);
    const trimmedName = agencyName.trim();
    if (!trimmedName) {
      setAgencyFormError("Agency name is required (e.g., Adobe Stock, Vecteezy).");
      return;
    }
    const sortOrder = Number.parseInt(agencySortOrder, 10) || 10;

    setAgencySubmitting(true);
    try {
      if (agencyModalMode === "create") {
        if (!client.createMarketAgency) throw new Error("Command unavailable.");
        const res = await client.createMarketAgency({
          expected_environment: environment,
          payload: {
            name: trimmedName,
            slug: agencySlug.trim() || undefined,
            logo_data_url: agencyLogo,
            enabled: agencyEnabled,
            sort_order: sortOrder,
          },
        });
        await loadCatalog();
        if (res.agency) setSelectedAgencyId(res.agency.id);
        setNotice(`Created agency "${trimmedName}".`);
      } else if (agencyModalMode === "edit" && editingAgencyId) {
        if (!client.updateMarketAgency) throw new Error("Command unavailable.");
        await client.updateMarketAgency({
          expected_environment: environment,
          agency_id: editingAgencyId,
          payload: {
            name: trimmedName,
            logo_data_url: agencyLogo ?? "",
            enabled: agencyEnabled,
            sort_order: sortOrder,
          },
        });
        await loadCatalog();
        setNotice(`Updated agency "${trimmedName}".`);
      }
      setAgencyModalMode(null);
    } catch (err) {
      setAgencyFormError(normalizeError(err));
    } finally {
      setAgencySubmitting(false);
    }
  };

  const handleToggleAgency = async (agency: MarketAgencyItem) => {
    if (!canEdit || !client.updateMarketAgency) return;
    setBusyId(agency.id);
    setError(null);
    try {
      await client.updateMarketAgency({
        expected_environment: environment,
        agency_id: agency.id,
        payload: { enabled: !agency.enabled },
      });
      await loadCatalog();
      setNotice(
        `Agency "${agency.name}" is now ${!agency.enabled ? "ON" : "OFF"}.`
      );
    } catch (err) {
      setError(normalizeError(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteAgency = async (agency: MarketAgencyItem) => {
    if (!canDelete || !client.deleteMarketAgency) return;
    if (
      !window.confirm(
        `Delete agency "${agency.name}" and ALL of its categories & datasets from ${environment.toUpperCase()}?`
      )
    ) {
      return;
    }
    setBusyId(agency.id);
    setError(null);
    try {
      await client.deleteMarketAgency({
        expected_environment: environment,
        agency_id: agency.id,
      });
      await loadCatalog();
      setNotice(`Deleted agency "${agency.name}".`);
    } catch (err) {
      setError(normalizeError(err));
    } finally {
      setBusyId(null);
    }
  };

  const openCreateCategory = () => {
    if (!selectedAgency) return;
    setCategoryName("");
    setCategorySlug("");
    setCategorySortOrder(String((agencyCategories.length + 1) * 10));
    setCategoryEnabled(true);
    setCategoryFormError(null);
    setEditingCategoryId(null);
    setCategoryModalMode("create");
  };

  const openEditCategory = (cat: MarketCategoryItem) => {
    setCategoryName(cat.name);
    setCategorySlug(cat.slug);
    setCategorySortOrder(String(cat.sort_order));
    setCategoryEnabled(cat.enabled);
    setCategoryFormError(null);
    setEditingCategoryId(cat.id);
    setCategoryModalMode("edit");
  };

  const handleSubmitCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedAgency) return;
    setCategoryFormError(null);
    const trimmedName = categoryName.trim();
    if (!trimmedName) {
      setCategoryFormError("Category name is required (e.g., Vector, Photo, Prompt).");
      return;
    }
    const sortOrder = Number.parseInt(categorySortOrder, 10) || 10;

    setCategorySubmitting(true);
    try {
      if (categoryModalMode === "create") {
        if (!client.createMarketCategory) throw new Error("Command unavailable.");
        const res = await client.createMarketCategory({
          expected_environment: environment,
          payload: {
            agency_id: selectedAgency.id,
            name: trimmedName,
            slug: categorySlug.trim() || undefined,
            enabled: categoryEnabled,
            sort_order: sortOrder,
          },
        });
        await loadCatalog();
        if (res.category) setSelectedCategoryId(res.category.id);
        setNotice(`Added category "${trimmedName}" under ${selectedAgency.name}.`);
      } else if (categoryModalMode === "edit" && editingCategoryId) {
        if (!client.updateMarketCategory) throw new Error("Command unavailable.");
        await client.updateMarketCategory({
          expected_environment: environment,
          category_id: editingCategoryId,
          payload: {
            name: trimmedName,
            enabled: categoryEnabled,
            sort_order: sortOrder,
          },
        });
        await loadCatalog();
        setNotice(`Updated category "${trimmedName}".`);
      }
      setCategoryModalMode(null);
    } catch (err) {
      setCategoryFormError(normalizeError(err));
    } finally {
      setCategorySubmitting(false);
    }
  };

  const handleToggleCategory = async (cat: MarketCategoryItem) => {
    if (!canEdit || !client.updateMarketCategory) return;
    setBusyId(cat.id);
    setError(null);
    try {
      await client.updateMarketCategory({
        expected_environment: environment,
        category_id: cat.id,
        payload: { enabled: !cat.enabled },
      });
      await loadCatalog();
      setNotice(`Category "${cat.name}" is now ${!cat.enabled ? "ON" : "OFF"}.`);
    } catch (err) {
      setError(normalizeError(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteCategory = async (cat: MarketCategoryItem) => {
    if (!canDelete || !client.deleteMarketCategory) return;
    if (
      !window.confirm(
        `Delete category "${cat.name}" and its published dataset from ${environment.toUpperCase()}?`
      )
    ) {
      return;
    }
    setBusyId(cat.id);
    setError(null);
    try {
      await client.deleteMarketCategory({
        expected_environment: environment,
        category_id: cat.id,
      });
      await loadCatalog();
      setNotice(`Deleted category "${cat.name}".`);
    } catch (err) {
      setError(normalizeError(err));
    } finally {
      setBusyId(null);
    }
  };

  const handlePickNativeCsvFiles = () => {
    csvFileInputRef.current?.click();
  };

  const handleBrowserCsvSelected = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (files.length === 0) return;
    const loaded: CsvInputSource[] = [];
    for (const f of files) {
      const text = await f.text();
      loaded.push({ file_name: f.name, content: text });
    }
    setInlineCsvSources((prev) => [...prev, ...loaded]);
    setPreview(null);
  };

  const totalSelectedFiles = selectedFilePaths.length + inlineCsvSources.length;

  const handleRunBatch = async (publishImmediately: boolean) => {
    if (!selectedAgency || !selectedCategory || !client.processMarketCsvBatch) {
      return;
    }
    if (totalSelectedFiles === 0) {
      setError("Please select at least one CSV file before running the pipeline.");
      return;
    }
    if (
      mergeMode === "replace" &&
      selectedCategory.active_batch_id &&
      !window.confirm(
        `Replace Mode selected: this will discard accumulated history in "${selectedCategory.name}" and start fresh from the selected CSV(s). Continue?`
      )
    ) {
      return;
    }

    setProcessingBatch(true);
    setError(null);
    setNotice(null);
    try {
      const effectiveProvider =
        aiProvider === "gemini" &&
        !geminiStatus?.configured &&
        !geminiKeysInput.trim()
          ? "none"
          : aiProvider === "ollama" && !ollamaStatus?.online
          ? "none"
          : aiProvider;

      const res = await client.processMarketCsvBatch({
        expected_environment: environment,
        agency_id: selectedAgency.id,
        agency_name: selectedAgency.name,
        category_id: selectedCategory.id,
        category_name: selectedCategory.name,
        file_paths: selectedFilePaths,
        inline_sources: inlineCsvSources,
        merge_mode: mergeMode,
        data_lag_months: dataLagMonths,
        ai_provider: effectiveProvider,
        gemini_model: geminiModel,
        inline_gemini_keys: geminiKeysInput.trim() || undefined,
        use_ollama: effectiveProvider === "ollama",
        ollama_model: selectedOllamaModel || undefined,
        max_ai_keywords: maxAiKeywords,
        publish_immediately: publishImmediately,
      });
      if (geminiKeysInput.trim()) {
        setGeminiKeysInput("");
        void loadGeminiStatus();
      }
      setPreview(res);
      if (res.published) {
        setSelectedFilePaths([]);
        setInlineCsvSources([]);
        await loadCatalog();
        setNotice(
          `Published Wave #${res.overview.cumulative_batches ?? 1} (${res.audit.final_keyword_count.toLocaleString()} accumulated safe keywords) to ${selectedAgency.name} → ${selectedCategory.name}.`
        );
      } else {
        setNotice(
          `Batch processed locally: ${res.audit.final_keyword_count.toLocaleString()} total safe keywords ready (Wave #${res.overview.cumulative_batches ?? 1}). Review below, then click Publish Snapshot.`
        );
      }
    } catch (err) {
      setError(normalizeError(err));
    } finally {
      setProcessingBatch(false);
    }
  };

  const handlePublishPrepared = async () => {
    if (!preview || preview.published || !client.publishPreparedMarketBatch) return;
    setPublishingPrepared(true);
    setError(null);
    try {
      const pubRes = await client.publishPreparedMarketBatch({
        expected_environment: environment,
        batch_id: preview.batch_id,
        category_id: preview.category_id,
      });
      setPreview({ ...preview, published: true, publish_result: pubRes });
      setSelectedFilePaths([]);
      setInlineCsvSources([]);
      await loadCatalog();
      setNotice(
        `Snapshot ${preview.batch_id} published to ${environment.toUpperCase()} (${preview.audit.final_keyword_count.toLocaleString()} keywords).`
      );
    } catch (err) {
      setError(normalizeError(err));
    } finally {
      setPublishingPrepared(false);
    }
  };

  if (loading && agencies.length === 0) {
    return <LoadingPanel label="Loading Market Insight catalog & audit history..." />;
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="font-heading text-2xl font-bold tracking-tight text-white">
              Market Insight Control Center
            </h1>
            <EnvironmentBadge environment={environment} />
          </div>
          <p className="mt-1 max-w-3xl text-sm text-slate-400">
            Accumulate multi-wave microstock CSVs, account for 3-month historical lag,
            map keywords to Asset Creator tools, and enrich with Multi-Key Gemini AI.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadCatalog()}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-lg border border-surface-700 bg-surface-900 px-3 py-2 text-xs font-semibold text-slate-200 transition hover:bg-surface-800 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh Catalog
          </button>
          {canEdit && (
            <button
              type="button"
              onClick={openCreateAgency}
              className="inline-flex items-center gap-2 rounded-lg bg-brand-orange px-3.5 py-2 text-xs font-bold text-surface-950 transition hover:brightness-110"
            >
              <Plus className="h-4 w-4" />
              New Agency
            </button>
          )}
        </div>
      </div>

      {environment === "production" && (
        <div className="flex items-center gap-3 rounded-xl border border-rose-500/40 bg-rose-950/30 px-4 py-3 text-xs text-rose-200">
          <ShieldAlert className="h-4 w-4 shrink-0 text-rose-400" />
          <span>
            <strong>Production Mode:</strong> Published snapshots sync immediately to
            all active StockStudio Pro users. Gemini API keys stay encrypted in your
            local Admin PC Keyring and are never uploaded.
          </span>
        </div>
      )}

      {notice && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-950/30 px-4 py-3 text-xs text-emerald-200">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
            <span>{notice}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-emerald-300 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {error && (
        <ErrorPanel
          title="Market Insight Operation Notice"
          message={error}
          onRetry={loadCatalog}
        />
      )}

      {/* Main 2-Column Layout */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left Column: Agencies & Categories */}
        <div className="space-y-5 lg:col-span-5">
          {/* Agencies Card */}
          <div className="rounded-xl border border-surface-700 bg-surface-900 p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Building2 className="h-4 w-4 text-brand-orange" />
                <h2 className="font-heading text-sm font-bold uppercase tracking-wider text-white">
                  1. Microstock Agencies ({agencies.length})
                </h2>
              </div>
              {canEdit && (
                <button
                  type="button"
                  onClick={openCreateAgency}
                  className="inline-flex items-center gap-1 rounded-md border border-surface-700 bg-surface-800 px-2.5 py-1 text-xs font-semibold text-slate-200 hover:border-brand-orange/50 hover:text-white"
                >
                  <Plus className="h-3.5 w-3.5 text-brand-orange" />
                  Add
                </button>
              )}
            </div>

            {agencies.length === 0 ? (
              <div className="mt-4 rounded-lg border border-dashed border-surface-700 bg-surface-950/60 p-6 text-center">
                <p className="text-xs font-medium text-slate-300">
                  No agencies created yet.
                </p>
                <p className="mt-1 text-[11px] text-slate-500">
                  Create agencies such as Adobe Stock, Vecteezy, or Magnific first.
                </p>
              </div>
            ) : (
              <div className="mt-3 space-y-2">
                {agencies.map((ag) => {
                  const isSelected = ag.id === selectedAgencyId;
                  const catCount = categories.filter(
                    (c) => c.agency_id === ag.id
                  ).length;
                  return (
                    <div
                      key={ag.id}
                      onClick={() => setSelectedAgencyId(ag.id)}
                      className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg border p-2.5 transition ${
                        isSelected
                          ? "border-brand-orange/50 bg-brand-orange/10"
                          : "border-surface-800 bg-surface-950/60 hover:border-surface-700"
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-surface-700 bg-surface-900">
                          {ag.logo_data_url ? (
                            <img
                              src={ag.logo_data_url}
                              alt={ag.name}
                              className="h-6 w-6 object-contain"
                            />
                          ) : (
                            <span className="font-heading text-xs font-bold text-brand-orange">
                              {ag.name.slice(0, 2).toUpperCase()}
                            </span>
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-sm font-semibold text-white">
                              {ag.name}
                            </span>
                            {!ag.enabled && (
                              <span className="rounded bg-surface-800 px-1.5 py-0.5 text-[10px] font-bold uppercase text-slate-400">
                                OFF
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-400">
                            {catCount} {catCount === 1 ? "category" : "categories"} ·{" "}
                            <span className="font-mono">{ag.slug}</span>
                          </p>
                        </div>
                      </div>

                      <div
                        className="flex shrink-0 items-center gap-1"
                        onClick={(ev) => ev.stopPropagation()}
                      >
                        <button
                          type="button"
                          disabled={!canEdit || busyId === ag.id}
                          onClick={() => void handleToggleAgency(ag)}
                          className={`rounded px-2 py-1 text-[10px] font-bold uppercase ${
                            ag.enabled
                              ? "bg-emerald-500/15 text-emerald-300"
                              : "bg-surface-800 text-slate-400"
                          }`}
                        >
                          {ag.enabled ? "ON" : "OFF"}
                        </button>
                        {canEdit && (
                          <button
                            type="button"
                            onClick={() => openEditAgency(ag)}
                            className="rounded p-1.5 text-slate-400 hover:bg-surface-800 hover:text-white"
                            title="Edit agency & logo"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {canDelete && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteAgency(ag)}
                            className="rounded p-1.5 text-rose-400 hover:bg-rose-950/50 hover:text-rose-200"
                            title="Delete agency"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Categories Card */}
          <div className="rounded-xl border border-surface-700 bg-surface-900 p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Layers className="h-4 w-4 text-brand-orange" />
                <h2 className="font-heading text-sm font-bold uppercase tracking-wider text-white">
                  2. Categories{" "}
                  {selectedAgency ? `— ${selectedAgency.name}` : ""}
                </h2>
              </div>
              {canEdit && selectedAgency && (
                <button
                  type="button"
                  onClick={openCreateCategory}
                  className="inline-flex items-center gap-1 rounded-md border border-surface-700 bg-surface-800 px-2.5 py-1 text-xs font-semibold text-slate-200 hover:border-brand-orange/50 hover:text-white"
                >
                  <FolderPlus className="h-3.5 w-3.5 text-brand-orange" />
                  Add Category
                </button>
              )}
            </div>

            {!selectedAgency ? (
              <p className="mt-3 text-xs text-slate-500">
                Select or create an agency above to manage its categories.
              </p>
            ) : agencyCategories.length === 0 ? (
              <div className="mt-4 rounded-lg border border-dashed border-surface-700 bg-surface-950/60 p-5 text-center">
                <p className="text-xs font-medium text-slate-300">
                  No categories under {selectedAgency.name} yet.
                </p>
                <p className="mt-1 text-[11px] text-slate-500">
                  Add categories like Vector, Photo, Illustration, or Prompt.
                </p>
              </div>
            ) : (
              <div className="mt-3 space-y-2">
                {agencyCategories.map((cat) => {
                  const isSelected = cat.id === selectedCategoryId;
                  return (
                    <div
                      key={cat.id}
                      onClick={() => setSelectedCategoryId(cat.id)}
                      className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg border p-2.5 transition ${
                        isSelected
                          ? "border-brand-orange/50 bg-brand-orange/10"
                          : "border-surface-800 bg-surface-950/60 hover:border-surface-700"
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-semibold text-white">
                            {cat.name}
                          </span>
                          {cat.active_batch_id ? (
                            <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">
                              LIVE · {cat.keyword_count.toLocaleString()} kw
                            </span>
                          ) : (
                            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                              Empty (Hidden)
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-[11px] text-slate-400">
                          {cat.hidden_gem_count} Hidden Gems · {cat.topic_count} Topics
                          {cat.published_at
                            ? ` · Updated ${cat.published_at.slice(0, 10)}`
                            : ""}
                        </p>
                      </div>

                      <div
                        className="flex shrink-0 items-center gap-1"
                        onClick={(ev) => ev.stopPropagation()}
                      >
                        <button
                          type="button"
                          disabled={!canEdit || busyId === cat.id}
                          onClick={() => void handleToggleCategory(cat)}
                          className={`rounded px-2 py-1 text-[10px] font-bold uppercase ${
                            cat.enabled
                              ? "bg-emerald-500/15 text-emerald-300"
                              : "bg-surface-800 text-slate-400"
                          }`}
                        >
                          {cat.enabled ? "ON" : "OFF"}
                        </button>
                        {canEdit && (
                          <button
                            type="button"
                            onClick={() => openEditCategory(cat)}
                            className="rounded p-1.5 text-slate-400 hover:bg-surface-800 hover:text-white"
                            title="Edit category"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {canDelete && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteCategory(cat)}
                            className="rounded p-1.5 text-rose-400 hover:bg-rose-950/50 hover:text-rose-200"
                            title="Delete category"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Cumulative CSV Pipeline + Gemini AI + Preview */}
        <div className="space-y-5 lg:col-span-7">
          <div className="rounded-xl border border-surface-700 bg-surface-900 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="h-4 w-4 text-brand-orange" />
                <h2 className="font-heading text-sm font-bold uppercase tracking-wider text-white">
                  3. Cumulative CSV Ingestion &amp; AI Strategist
                </h2>
              </div>
              {selectedAgency && selectedCategory && (
                <span className="rounded-md border border-brand-orange/35 bg-brand-orange/15 px-2.5 py-1 text-xs font-semibold text-brand-orange">
                  Target: {selectedAgency.name} → {selectedCategory.name}
                </span>
              )}
            </div>

            {!selectedAgency || !selectedCategory ? (
              <div className="mt-4 rounded-lg border border-dashed border-surface-700 bg-surface-950/60 p-8 text-center">
                <TrendingUp className="mx-auto h-7 w-7 text-slate-500" />
                <p className="mt-2 text-sm font-medium text-slate-300">
                  Select an Agency and Category on the left to upload CSV batches.
                </p>
              </div>
            ) : (
              <div className="mt-4 space-y-4">
                <input
                  ref={csvFileInputRef}
                  type="file"
                  accept=".csv,.tsv,.txt"
                  multiple
                  className="hidden"
                  onChange={(e) => void handleBrowserCsvSelected(e)}
                />

                {/* CSV Picker */}
                <div className="rounded-xl border border-dashed border-surface-600 bg-surface-950/70 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="text-xs font-semibold text-white">
                        Select Provider CSVs for {selectedCategory.name}
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-400">
                        Upload High Traffic + Hidden Gem CSVs together. Existing
                        keywords accumulate automatically so repeat winners gain
                        higher validation confidence.
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={processingBatch}
                        onClick={handlePickNativeCsvFiles}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-surface-800 px-3 py-2 text-xs font-semibold text-white hover:bg-surface-700 disabled:opacity-50"
                      >
                        <Upload className="h-3.5 w-3.5 text-brand-orange" />
                        Select CSV Files
                      </button>
                      {totalSelectedFiles > 0 && (
                        <button
                          type="button"
                          disabled={processingBatch}
                          onClick={() => {
                            setSelectedFilePaths([]);
                            setInlineCsvSources([]);
                            setPreview(null);
                          }}
                          className="rounded-lg border border-surface-700 px-2.5 py-2 text-xs text-slate-400 hover:text-white"
                        >
                          Clear ({totalSelectedFiles})
                        </button>
                      )}
                    </div>
                  </div>

                  {totalSelectedFiles > 0 && (
                    <div className="mt-3 flex flex-wrap gap-1.5 border-t border-surface-800 pt-3">
                      {inlineCsvSources.map((src, idx) => (
                        <span
                          key={`${src.file_name}-${idx}`}
                          className="inline-flex items-center gap-1.5 rounded-md border border-surface-700 bg-surface-900 px-2 py-1 font-mono text-[11px] text-slate-200"
                        >
                          {src.file_name}
                          <button
                            type="button"
                            onClick={() =>
                              setInlineCsvSources((prev) =>
                                prev.filter((_, i) => i !== idx)
                              )
                            }
                            className="text-slate-500 hover:text-rose-400"
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Cumulative Mode & 3-Month Data Lag Row */}
                <div className="grid gap-3 rounded-xl border border-surface-700 bg-surface-950/70 p-4 sm:grid-cols-2">
                  <div>
                    <label className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-300">
                      <Database className="h-3.5 w-3.5 text-brand-orange" />
                      Dataset Storage Strategy
                    </label>
                    <select
                      value={mergeMode}
                      onChange={(e) =>
                        setMergeMode(e.target.value as "append" | "replace")
                      }
                      className="mt-1.5 w-full rounded-lg border border-surface-700 bg-surface-900 px-2.5 py-2 text-xs text-white"
                    >
                      <option value="append">
                        Append &amp; Accumulate History (Recommended)
                      </option>
                      <option value="replace">
                        Replace / Reset Category Dataset
                      </option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-300">
                      Source CSV Data Lag
                    </label>
                    <select
                      value={dataLagMonths}
                      onChange={(e) => setDataLagMonths(Number(e.target.value))}
                      className="mt-1.5 w-full rounded-lg border border-surface-700 bg-surface-900 px-2.5 py-2 text-xs text-white"
                    >
                      <option value={3}>3 Months Trailing Data (Default)</option>
                      <option value={2}>2 Months Trailing Data</option>
                      <option value={1}>1 Month Trailing Data</option>
                      <option value={6}>6 Months Trailing Data</option>
                      <option value={0}>Real-Time / Current Month</option>
                    </select>
                  </div>
                </div>

                {/* AI Strategist Provider Card (Gemini Multi-Key + Ollama + Rule Engine) */}
                <div className="rounded-xl border border-surface-700 bg-surface-950/70 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Brain className="h-4 w-4 text-brand-orange" />
                      <span className="text-xs font-bold uppercase tracking-wider text-white">
                        AI Strategist &amp; Asset Creator Mapper
                      </span>
                    </div>

                    <div className="flex rounded-lg border border-surface-700 bg-surface-900 p-0.5 text-[11px] font-semibold">
                      <button
                        type="button"
                        onClick={() => setAiProvider("gemini")}
                        className={`rounded-md px-2.5 py-1 transition ${
                          aiProvider === "gemini"
                            ? "bg-brand-orange text-surface-950 font-bold"
                            : "text-slate-300 hover:text-white"
                        }`}
                      >
                        Gemini API
                      </button>
                      <button
                        type="button"
                        onClick={() => setAiProvider("ollama")}
                        className={`rounded-md px-2.5 py-1 transition ${
                          aiProvider === "ollama"
                            ? "bg-brand-orange text-surface-950 font-bold"
                            : "text-slate-300 hover:text-white"
                        }`}
                      >
                        Local Ollama
                      </button>
                      <button
                        type="button"
                        onClick={() => setAiProvider("none")}
                        className={`rounded-md px-2.5 py-1 transition ${
                          aiProvider === "none"
                            ? "bg-brand-orange text-surface-950 font-bold"
                            : "text-slate-300 hover:text-white"
                        }`}
                      >
                        Rule Engine Only
                      </button>
                    </div>
                  </div>

                  {aiProvider === "gemini" && (
                    <div className="space-y-3 border-t border-surface-800 pt-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 text-xs">
                          <KeyRound className="h-3.5 w-3.5 text-emerald-400" />
                          {geminiStatus?.configured ? (
                            <span className="text-emerald-300 font-semibold">
                              {geminiStatus.key_count} Gemini API Key(s) stored in
                              Keyring ({geminiStatus.masked_keys.slice(0, 2).join(", ")}
                              {geminiStatus.key_count > 2 ? "…" : ""})
                            </span>
                          ) : (
                            <span className="text-amber-300">
                              No Gemini API keys saved yet — paste 1 or more free AI
                              Studio keys below
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => setGeminiEditorOpen((v) => !v)}
                          className="text-[11px] font-semibold text-brand-orange hover:underline"
                        >
                          {geminiEditorOpen ? "Hide Key Vault" : "Manage API Keys"}
                        </button>
                      </div>

                      {geminiEditorOpen && (
                        <div className="rounded-lg border border-surface-700 bg-surface-900 p-3 space-y-2">
                          <label className="block text-[11px] text-slate-300">
                            Paste Google AI Studio API Keys (1 key per line — random
                            start + automatic rotation across keys):
                          </label>
                          <textarea
                            rows={3}
                            value={geminiKeysInput}
                            onChange={(e) => setGeminiKeysInput(e.target.value)}
                            placeholder={"AIzaSy...\nAIzaSy..."}
                            className="w-full rounded-lg border border-surface-700 bg-surface-950 px-3 py-2 font-mono text-xs text-white"
                          />
                          <div className="flex justify-end gap-2">
                            {geminiStatus?.configured && (
                              <button
                                type="button"
                                disabled={savingGeminiKeys}
                                onClick={async () => {
                                  if (!client.saveMarketGeminiKeys) return;
                                  const st = await client.saveMarketGeminiKeys("");
                                  setGeminiStatus(st);
                                  setNotice("Cleared Gemini API keys from Keyring.");
                                }}
                                className="rounded-md border border-rose-500/40 px-2.5 py-1 text-[11px] text-rose-300 hover:bg-rose-950/40"
                              >
                                Clear Stored Keys
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={savingGeminiKeys || !geminiKeysInput.trim()}
                              onClick={() => void handleSaveGeminiVault()}
                              className="rounded-md bg-emerald-400 px-3 py-1 text-[11px] font-bold text-surface-950 disabled:opacity-50"
                            >
                              {savingGeminiKeys ? "Saving..." : "Save Keys to Vault"}
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="grid gap-3 sm:grid-cols-2">
                        <div>
                          <label className="block text-[10px] uppercase tracking-wider text-slate-400">
                            Gemini Model
                          </label>
                          <select
                            value={geminiModel}
                            onChange={(e) => setGeminiModel(e.target.value)}
                            className="mt-1 w-full rounded-lg border border-surface-700 bg-surface-900 px-2.5 py-1.5 text-xs text-white"
                          >
                            <option value="gemini-2.5-flash">
                              gemini-2.5-flash (Best Quality — Recommended)
                            </option>
                            <option value="gemini-2.5-flash-lite">
                              gemini-2.5-flash-lite (Fastest / Highest Free Quota)
                            </option>
                            <option value="gemini-2.0-flash">gemini-2.0-flash</option>
                          </select>
                        </div>

                        <div>
                          <label className="block text-[10px] uppercase tracking-wider text-slate-400">
                            Deep AI Enriched Keywords (~35 kw / API call)
                          </label>
                          <select
                            value={maxAiKeywords}
                            onChange={(e) => setMaxAiKeywords(Number(e.target.value))}
                            className="mt-1 w-full rounded-lg border border-surface-700 bg-surface-900 px-2.5 py-1.5 text-xs text-white"
                          >
                            <option value={40}>Top 40 Priority (~2 API calls)</option>
                            <option value={80}>Top 80 Priority (~3 API calls)</option>
                            <option value={140}>
                              Top 140 Priority (~5 API calls)
                            </option>
                            <option value={200}>
                              Top 200 Priority (~7 API calls)
                            </option>
                          </select>
                        </div>
                      </div>
                    </div>
                  )}

                  {aiProvider === "ollama" && (
                    <div className="space-y-2 border-t border-surface-800 pt-3">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-300">
                          Status:{" "}
                          {ollamaStatus?.online ? (
                            <strong className="text-emerald-300">
                              ONLINE ({ollamaStatus.models.length} models)
                            </strong>
                          ) : (
                            <strong className="text-amber-300">OFFLINE</strong>
                          )}
                        </span>
                        <button
                          type="button"
                          disabled={checkingOllama}
                          onClick={() => void refreshOllama()}
                          className="text-[11px] text-slate-400 hover:text-white"
                        >
                          Check Ollama
                        </button>
                      </div>
                      {ollamaStatus?.online && (
                        <select
                          value={selectedOllamaModel}
                          onChange={(e) => setSelectedOllamaModel(e.target.value)}
                          className="w-full rounded-lg border border-surface-700 bg-surface-900 px-2.5 py-1.5 text-xs text-white"
                        >
                          {ollamaStatus.models.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  )}

                  {aiProvider === "none" && (
                    <p className="border-t border-surface-800 pt-2 text-[11px] text-slate-400">
                      Uses deterministic Microstock Scoring, 3-Month Calendar Lag
                      filtering, and automatic Asset Creator tool matching with zero
                      external API calls.
                    </p>
                  )}
                </div>

                {/* Action Buttons */}
                <div className="flex flex-wrap items-center justify-end gap-2.5">
                  <button
                    type="button"
                    disabled={processingBatch || totalSelectedFiles === 0 || !canEdit}
                    onClick={() => void handleRunBatch(false)}
                    className="inline-flex items-center gap-2 rounded-lg border border-surface-600 bg-surface-800 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-surface-700 disabled:opacity-50"
                  >
                    <Cpu
                      className={`h-3.5 w-3.5 text-brand-orange ${
                        processingBatch ? "animate-spin" : ""
                      }`}
                    />
                    {processingBatch ? "Processing..." : "Process & Preview"}
                  </button>

                  <button
                    type="button"
                    disabled={processingBatch || totalSelectedFiles === 0 || !canEdit}
                    onClick={() => void handleRunBatch(true)}
                    className="inline-flex items-center gap-2 rounded-lg bg-brand-orange px-4 py-2 text-xs font-bold text-surface-950 transition hover:brightness-110 disabled:opacity-50"
                  >
                    <CloudUpload className="h-4 w-4" />
                    {processingBatch
                      ? "Accumulating & Publishing..."
                      : mergeMode === "append"
                      ? "Accumulate & Publish to Cloud"
                      : "Replace & Publish to Cloud"}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Prepared Batch Preview Card */}
          {preview && (
            <div className="space-y-4 rounded-xl border border-brand-orange/40 bg-surface-900 p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-brand-orange" />
                    <h3 className="font-heading text-base font-bold text-white">
                      Wave #{preview.overview.cumulative_batches ?? 1} Preview &amp;
                      Safety Audit
                    </h3>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-400">
                    {preview.agency_name} → {preview.category_name} ·{" "}
                    {formatBytes(preview.compressed_bytes)}
                    {preview.ai_model_used ? ` · AI: ${preview.ai_model_used}` : ""}
                  </p>
                </div>

                {!preview.published ? (
                  <button
                    type="button"
                    disabled={publishingPrepared}
                    onClick={() => void handlePublishPrepared()}
                    className="inline-flex items-center gap-2 rounded-lg bg-emerald-400 px-4 py-2 text-xs font-bold text-surface-950 transition hover:brightness-110 disabled:opacity-50"
                  >
                    <CloudUpload className="h-4 w-4" />
                    {publishingPrepared
                      ? "Uploading..."
                      : "Publish Prepared Snapshot Now"}
                  </button>
                ) : (
                  <span className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/20 px-3 py-1.5 text-xs font-bold text-emerald-300">
                    <CheckCircle2 className="h-4 w-4" />
                    Published Live
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/20 p-2.5">
                  <p className="text-[10px] uppercase text-emerald-300">
                    Total Pool
                  </p>
                  <p className="mt-1 font-mono text-base font-bold text-emerald-200">
                    {preview.audit.final_keyword_count.toLocaleString()}
                  </p>
                </div>
                <div className="rounded-lg border border-brand-orange/30 bg-brand-orange/10 p-2.5">
                  <p className="text-[10px] uppercase text-brand-orange">Build Now</p>
                  <p className="mt-1 font-mono text-base font-bold text-brand-orange">
                    {(preview.overview.build_now_count ?? 0).toLocaleString()}
                  </p>
                </div>
                <div className="rounded-lg border border-sky-500/30 bg-sky-950/20 p-2.5">
                  <p className="text-[10px] uppercase text-sky-300">
                    Multi-Wave 2x+
                  </p>
                  <p className="mt-1 font-mono text-base font-bold text-sky-200">
                    {(
                      preview.audit.multi_batch_verified_count ?? 0
                    ).toLocaleString()}
                  </p>
                </div>
                <div className="rounded-lg border border-surface-700 bg-surface-950 p-2.5">
                  <p className="text-[10px] uppercase text-slate-400">
                    Retained History
                  </p>
                  <p className="mt-1 font-mono text-base font-bold text-slate-200">
                    {(preview.audit.retained_historical_count ?? 0).toLocaleString()}
                  </p>
                </div>
                <div className="rounded-lg border border-rose-500/30 bg-rose-950/20 p-2.5">
                  <p className="flex items-center gap-1 text-[10px] uppercase text-rose-300">
                    <ShieldCheck className="h-3 w-3" /> 21+ Blocked
                  </p>
                  <p className="mt-1 font-mono text-base font-bold text-rose-200">
                    {preview.audit.blocked_adult_count.toLocaleString()}
                  </p>
                </div>
              </div>

              <div className="rounded-lg border border-surface-700 bg-surface-950 p-3 text-xs text-slate-300 space-y-1.5">
                <p>
                  <strong className="text-white">Summary:</strong>{" "}
                  {preview.overview.market_summary}
                </p>
                <p>
                  <strong className="text-emerald-300">Creator Action:</strong>{" "}
                  {preview.overview.recommended_focus}
                </p>
                <p>
                  <strong className="text-amber-300">3-Month Lag &amp; IP Watch:</strong>{" "}
                  {preview.overview.caution_area}
                </p>
              </div>

              {preview.forecast_3m && preview.forecast_3m.length > 0 && (
                <div className="space-y-2.5 rounded-lg border border-surface-700 bg-surface-950 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-white">
                      <TrendingUp className="h-3.5 w-3.5 text-brand-orange" />
                      <span>3-Month Forward Demand Forecast (CSV + Event Calendar)</span>
                    </div>
                    <span className="font-mono text-[10px] text-slate-400">
                      {(preview.overview.upcoming_peak_count ?? 0).toLocaleString()} upcoming peak CSV ideas
                    </span>
                  </div>
                  <div className="grid gap-2.5 sm:grid-cols-3">
                    {preview.forecast_3m.map((fm) => (
                      <div
                        key={fm.month_offset}
                        className={`rounded-lg border p-2.5 ${
                          fm.month_offset === 2
                            ? "border-brand-orange/40 bg-brand-orange/5"
                            : "border-surface-800 bg-surface-900/70"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-xs font-bold text-white">
                            {fm.month_label}
                          </span>
                          <span className="rounded bg-surface-800 px-1.5 py-0.5 font-mono text-[10px] font-bold text-brand-orange">
                            Score {fm.demand_score}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[10px] font-semibold text-emerald-300">
                          {fm.upload_window_badge}
                        </p>
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {fm.calendar_events.slice(0, 3).map((ev) => (
                            <span
                              key={ev}
                              className="rounded bg-surface-800 px-1.5 py-0.5 text-[10px] text-slate-300"
                            >
                              {ev}
                            </span>
                          ))}
                        </div>
                        <p className="mt-1.5 text-[10px] text-slate-400">
                          {fm.matched_csv_count > 0
                            ? `${fm.matched_csv_count} CSV seasonal matches (${fm.hidden_gem_count} Gems)`
                            : "Evergreen CSV momentum picks"}
                        </p>
                        {fm.top_csv_picks.length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {fm.top_csv_picks.slice(0, 3).map((pk) => (
                              <span
                                key={pk.keyword_id}
                                className="rounded border border-surface-700 bg-surface-950 px-1.5 py-0.5 text-[10px] text-white"
                              >
                                {pk.keyword}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="max-h-64 overflow-y-auto rounded-lg border border-surface-700 bg-surface-950">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-surface-800 text-[10px] uppercase tracking-wider text-slate-400">
                    <tr>
                      <th className="px-3 py-2">Keyword</th>
                      <th className="px-3 py-2">Decision</th>
                      <th className="px-3 py-2">Asset Creator Tool</th>
                      <th className="px-3 py-2">Waves</th>
                      <th className="px-3 py-2">Opp.</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-surface-800">
                    {preview.sample_keywords.slice(0, 15).map((kw) => (
                      <tr key={kw.id} className="hover:bg-surface-900/70">
                        <td className="px-3 py-2 font-medium text-white">
                          <div className="flex items-center gap-1.5">
                            <span>{kw.keyword}</span>
                            {kw.trademark_risk && (
                              <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2">
                          <span className="rounded bg-brand-orange/15 px-1.5 py-0.5 text-[10px] font-bold text-brand-orange">
                            {kw.action_label ?? "Ready"}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-slate-200">
                          {kw.recommended_tool_name ?? "Mastering / Custom"}
                        </td>
                        <td className="px-3 py-2 font-mono text-slate-300">
                          {kw.batch_appearances ?? 1}x
                        </td>
                        <td className="px-3 py-2 font-mono font-bold text-emerald-300">
                          {kw.opportunity_score}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Recent Published Batches */}
          {recentBatches.length > 0 && (
            <div className="rounded-xl border border-surface-700 bg-surface-900 p-4">
              <h3 className="font-heading text-xs font-bold uppercase tracking-wider text-slate-300">
                Recent Published Waves
              </h3>
              <div className="mt-3 max-h-56 overflow-y-auto rounded-lg border border-surface-800 bg-surface-950">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-surface-800 text-[10px] uppercase text-slate-400">
                    <tr>
                      <th className="px-3 py-2">Category</th>
                      <th className="px-3 py-2">Total Pool</th>
                      <th className="px-3 py-2">AI Engine</th>
                      <th className="px-3 py-2">Size</th>
                      <th className="px-3 py-2">Published</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-surface-800">
                    {recentBatches.slice(0, 12).map((b) => (
                      <tr key={b.id}>
                        <td className="px-3 py-2 font-mono text-[11px] text-slate-200">
                          {b.category_id}
                        </td>
                        <td className="px-3 py-2 font-mono font-semibold text-emerald-300">
                          {b.final_keyword_count.toLocaleString()}
                        </td>
                        <td className="px-3 py-2 font-mono text-[11px] text-slate-300">
                          {b.ai_model_used ?? "domain-engine"}
                        </td>
                        <td className="px-3 py-2 font-mono text-slate-400">
                          {formatBytes(b.compressed_bytes)}
                        </td>
                        <td className="px-3 py-2 font-mono text-[11px] text-slate-400">
                          {b.published_at.replace("T", " ").slice(0, 16)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Create / Edit Agency Modal */}
      {agencyModalMode && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-surface-700 bg-surface-900 p-6 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 className="font-heading text-lg font-bold text-white">
                {agencyModalMode === "create"
                  ? "Add Microstock Agency"
                  : "Edit Microstock Agency"}
              </h2>
              <button
                type="button"
                onClick={() => setAgencyModalMode(null)}
                className="text-slate-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSubmitAgency(e)} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300">
                  Agency Name *
                </label>
                <input
                  type="text"
                  value={agencyName}
                  onChange={(e) => setAgencyName(e.target.value)}
                  placeholder="e.g., Adobe Stock, Vecteezy, Magnific"
                  className="mt-1 w-full rounded-lg border border-surface-700 bg-surface-950 px-3 py-2 text-sm text-white"
                  autoFocus
                />
              </div>

              {agencyModalMode === "create" && (
                <div>
                  <label className="block text-xs font-semibold text-slate-300">
                    Slug ID (Optional — auto-generated from name)
                  </label>
                  <input
                    type="text"
                    value={agencySlug}
                    onChange={(e) => setAgencySlug(e.target.value)}
                    placeholder="e.g., adobe-stock"
                    className="mt-1 w-full rounded-lg border border-surface-700 bg-surface-950 px-3 py-2 font-mono text-xs text-white"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-300">
                  Agency Logo (SVG / PNG / WebP, max 256 KB)
                </label>
                <input
                  ref={logoFileInputRef}
                  type="file"
                  accept=".svg,.png,.webp,image/svg+xml,image/png,image/webp"
                  className="hidden"
                  onChange={handleLogoFileSelected}
                />
                <div className="mt-1.5 flex items-center gap-3">
                  <div className="flex h-12 w-12 items-center justify-center overflow-hidden rounded-xl border border-surface-700 bg-surface-950">
                    {agencyLogo ? (
                      <img
                        src={agencyLogo}
                        alt="Logo preview"
                        className="h-8 w-8 object-contain"
                      />
                    ) : (
                      <ImageIcon className="h-5 w-5 text-slate-500" />
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => logoFileInputRef.current?.click()}
                    className="rounded-lg border border-surface-700 bg-surface-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:text-white"
                  >
                    Upload Logo
                  </button>
                  {agencyLogo && (
                    <button
                      type="button"
                      onClick={() => setAgencyLogo(null)}
                      className="text-xs text-rose-400 hover:text-rose-200"
                    >
                      Remove
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300">
                    Sort Order
                  </label>
                  <input
                    type="number"
                    value={agencySortOrder}
                    onChange={(e) => setAgencySortOrder(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-surface-700 bg-surface-950 px-3 py-2 font-mono text-xs text-white"
                  />
                </div>
                <label className="mt-5 flex items-center gap-2 text-xs font-semibold text-slate-200">
                  <input
                    type="checkbox"
                    checked={agencyEnabled}
                    onChange={(e) => setAgencyEnabled(e.target.checked)}
                  />
                  Enabled for Users
                </label>
              </div>

              {agencyFormError && (
                <p className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">
                  {agencyFormError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setAgencyModalMode(null)}
                  className="rounded-lg border border-surface-700 px-3.5 py-2 text-xs font-semibold text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={agencySubmitting}
                  className="rounded-lg bg-brand-orange px-4 py-2 text-xs font-bold text-surface-950 disabled:opacity-50"
                >
                  {agencySubmitting ? "Saving..." : "Save Agency"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Create / Edit Category Modal */}
      {categoryModalMode && selectedAgency && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-surface-700 bg-surface-900 p-6 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 className="font-heading text-lg font-bold text-white">
                {categoryModalMode === "create"
                  ? `Add Category to ${selectedAgency.name}`
                  : "Edit Category"}
              </h2>
              <button
                type="button"
                onClick={() => setCategoryModalMode(null)}
                className="text-slate-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form
              onSubmit={(e) => void handleSubmitCategory(e)}
              className="mt-4 space-y-4"
            >
              <div>
                <label className="block text-xs font-semibold text-slate-300">
                  Category Name *
                </label>
                <input
                  type="text"
                  value={categoryName}
                  onChange={(e) => setCategoryName(e.target.value)}
                  placeholder="e.g., Vector, Photo, Illustration, Prompt"
                  className="mt-1 w-full rounded-lg border border-surface-700 bg-surface-950 px-3 py-2 text-sm text-white"
                  autoFocus
                />
              </div>

              {categoryModalMode === "create" && (
                <div>
                  <label className="block text-xs font-semibold text-slate-300">
                    Slug (Optional)
                  </label>
                  <input
                    type="text"
                    value={categorySlug}
                    onChange={(e) => setCategorySlug(e.target.value)}
                    placeholder="e.g., vector"
                    className="mt-1 w-full rounded-lg border border-surface-700 bg-surface-950 px-3 py-2 font-mono text-xs text-white"
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300">
                    Sort Order
                  </label>
                  <input
                    type="number"
                    value={categorySortOrder}
                    onChange={(e) => setCategorySortOrder(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-surface-700 bg-surface-950 px-3 py-2 font-mono text-xs text-white"
                  />
                </div>
                <label className="mt-5 flex items-center gap-2 text-xs font-semibold text-slate-200">
                  <input
                    type="checkbox"
                    checked={categoryEnabled}
                    onChange={(e) => setCategoryEnabled(e.target.checked)}
                  />
                  Enabled for Users
                </label>
              </div>

              {categoryFormError && (
                <p className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">
                  {categoryFormError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCategoryModalMode(null)}
                  className="rounded-lg border border-surface-700 px-3.5 py-2 text-xs font-semibold text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={categorySubmitting}
                  className="rounded-lg bg-brand-orange px-4 py-2 text-xs font-bold text-surface-950 disabled:opacity-50"
                >
                  {categorySubmitting ? "Saving..." : "Save Category"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
