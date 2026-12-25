import React, { useCallback, useEffect, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Bot,
  Box,
  Brain,
  Brush,
  Camera,
  CheckCircle2,
  Cpu,
  Crop,
  Crown,
  Diamond,
  Edit3,
  Eraser,
  ExternalLink,
  FileText,
  Flame,
  Folder,
  Frame,
  Gift,
  Globe,
  Heart,
  HelpCircle,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  Leaf,
  Maximize2,
  Music,
  Palette,
  PenTool,
  Plus,
  RefreshCw,
  Rocket,
  Scissors,
  Search,
  Shapes,
  ShieldAlert,
  Shirt,
  Smile,
  Sparkles,
  Star,
  Sticker,
  Table,
  Tag,
  Trash2,
  Type,
  Upload,
  Video,
  Wand2,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import { normalizeError, type AdminBackendClient } from "../api/client";
import { ErrorPanel, LoadingPanel } from "../components/StateViews";
import { EnvironmentBadge } from "../components/StatusBadge";
import type { Environment, StudioToolItem } from "../types/api";

interface StudioToolsPageProps {
  client: AdminBackendClient;
  environment: Environment;
  canEdit: boolean;
  canDelete: boolean;
}

const MAX_SLIDE_THUMBNAILS = 3;
const MAX_THUMBNAIL_RAW_BYTES = 2 * 1024 * 1024;
const MAX_THUMBNAIL_DATA_URL_LEN = 220_000;
const THUMB_TARGET_WIDTH = 900;
const THUMB_TARGET_HEIGHT = 600;
const ALLOWED_YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "youtu.be",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
]);
const YOUTUBE_ID_REGEX = /^[A-Za-z0-9_-]{11}$/;

interface ToolFormState {
  id: string;
  name: string;
  category: string;
  description: string;
  url: string;
  badge: string;
  icon: string;
  enabled: boolean;
  sort_order: string;
  thumbnails: string[];
  youtube_url: string;
  help_description: string;
}

function extractYoutubeVideoId(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return null;
  }
  if (parsed.username || parsed.password) {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (!ALLOWED_YOUTUBE_HOSTS.has(host)) {
    return null;
  }
  const segments = parsed.pathname.split("/").filter(Boolean);
  let candidate: string | null = null;
  if (host === "youtu.be") {
    candidate = segments[0] ?? null;
  } else if (parsed.pathname === "/watch" || parsed.pathname === "/watch/") {
    candidate = parsed.searchParams.get("v");
  } else if (
    segments.length >= 2 &&
    ["embed", "shorts", "live", "v"].includes(segments[0].toLowerCase())
  ) {
    candidate = segments[1] ?? null;
  }
  return candidate && YOUTUBE_ID_REGEX.test(candidate) ? candidate : null;
}

async function processToolThumbnailFile(file: File): Promise<string> {
  const lowerName = file.name.toLowerCase();
  const mime = file.type.toLowerCase();
  const validMime =
    mime === "image/webp" ||
    mime === "image/jpeg" ||
    mime === "image/jpg" ||
    (!mime &&
      (lowerName.endsWith(".webp") ||
        lowerName.endsWith(".jpg") ||
        lowerName.endsWith(".jpeg")));
  if (!validMime) {
    throw new Error(
      `File "${file.name}" harus berformat .webp atau .jpg/.jpeg.`
    );
  }
  if (file.size > MAX_THUMBNAIL_RAW_BYTES) {
    const mb = (file.size / (1024 * 1024)).toFixed(2);
    throw new Error(
      `File "${file.name}" (${mb} MB) melebihi batas maksimal 2 MB.`
    );
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () =>
        reject(new Error(`Gagal membaca gambar "${file.name}".`));
      el.src = objectUrl;
    });

    if (!img.naturalWidth || !img.naturalHeight) {
      throw new Error(`Dimensi gambar "${file.name}" tidak valid.`);
    }

    const canvas = document.createElement("canvas");
    canvas.width = THUMB_TARGET_WIDTH;
    canvas.height = THUMB_TARGET_HEIGHT;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas 2D context tidak tersedia.");
    }

    const scale = Math.max(
      THUMB_TARGET_WIDTH / img.naturalWidth,
      THUMB_TARGET_HEIGHT / img.naturalHeight
    );
    const drawW = img.naturalWidth * scale;
    const drawH = img.naturalHeight * scale;
    const dx = (THUMB_TARGET_WIDTH - drawW) / 2;
    const dy = (THUMB_TARGET_HEIGHT - drawH) / 2;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.fillStyle = "#13161B";
    ctx.fillRect(0, 0, THUMB_TARGET_WIDTH, THUMB_TARGET_HEIGHT);
    ctx.drawImage(img, dx, dy, drawW, drawH);

    let dataUrl = canvas.toDataURL("image/webp", 0.82);
    if (!dataUrl.startsWith("data:image/webp;base64,")) {
      dataUrl = canvas.toDataURL("image/jpeg", 0.84);
    }
    if (dataUrl.length > MAX_THUMBNAIL_DATA_URL_LEN) {
      dataUrl = canvas.toDataURL("image/webp", 0.68);
      if (!dataUrl.startsWith("data:image/webp;base64,")) {
        dataUrl = canvas.toDataURL("image/jpeg", 0.68);
      }
    }
    if (dataUrl.length > 240_000) {
      throw new Error(
        `Hasil kompresi "${file.name}" masih terlalu besar. Gunakan gambar dengan detail/resolusi lebih ringan.`
      );
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

const TOOL_ICON_OPTIONS: Array<{
  id: string;
  label: string;
  render: (className?: string) => React.ReactNode;
}> = [
  { id: "sparkles", label: "Sparkles", render: (c) => <Sparkles className={c} /> },
  { id: "wand", label: "Wand", render: (c) => <Wand2 className={c} /> },
  { id: "background", label: "Image", render: (c) => <ImageIcon className={c} /> },
  { id: "mascot", label: "Mascot", render: (c) => <Smile className={c} /> },
  { id: "pattern", label: "Pattern", render: (c) => <Diamond className={c} /> },
  { id: "tag", label: "Metadata", render: (c) => <Tag className={c} /> },
  { id: "palette", label: "Palette", render: (c) => <Palette className={c} /> },
  { id: "layers", label: "Vector", render: (c) => <Layers className={c} /> },
  { id: "brush", label: "Brush", render: (c) => <Brush className={c} /> },
  { id: "pen", label: "Pen Tool", render: (c) => <PenTool className={c} /> },
  { id: "scissors", label: "Cutout", render: (c) => <Scissors className={c} /> },
  { id: "eraser", label: "Eraser", render: (c) => <Eraser className={c} /> },
  { id: "crop", label: "Crop", render: (c) => <Crop className={c} /> },
  { id: "maximize", label: "Upscale", render: (c) => <Maximize2 className={c} /> },
  { id: "camera", label: "Photo", render: (c) => <Camera className={c} /> },
  { id: "video", label: "Video", render: (c) => <Video className={c} /> },
  { id: "box", label: "3D Box", render: (c) => <Box className={c} /> },
  { id: "shapes", label: "Shapes", render: (c) => <Shapes className={c} /> },
  { id: "sticker", label: "Sticker", render: (c) => <Sticker className={c} /> },
  { id: "frame", label: "Frame", render: (c) => <Frame className={c} /> },
  { id: "type", label: "Text", render: (c) => <Type className={c} /> },
  { id: "grid", label: "Grid", render: (c) => <LayoutGrid className={c} /> },
  { id: "shirt", label: "Merch", render: (c) => <Shirt className={c} /> },
  { id: "gift", label: "Seasonal", render: (c) => <Gift className={c} /> },
  { id: "leaf", label: "Nature", render: (c) => <Leaf className={c} /> },
  { id: "flame", label: "Trending", render: (c) => <Flame className={c} /> },
  { id: "star", label: "Featured", render: (c) => <Star className={c} /> },
  { id: "heart", label: "Lifestyle", render: (c) => <Heart className={c} /> },
  { id: "crown", label: "Premium", render: (c) => <Crown className={c} /> },
  { id: "zap", label: "Instant", render: (c) => <Zap className={c} /> },
  { id: "bot", label: "AI Bot", render: (c) => <Bot className={c} /> },
  { id: "brain", label: "Ideas", render: (c) => <Brain className={c} /> },
  { id: "cpu", label: "Engine", render: (c) => <Cpu className={c} /> },
  { id: "rocket", label: "Boost", render: (c) => <Rocket className={c} /> },
  { id: "file-text", label: "Script", render: (c) => <FileText className={c} /> },
  { id: "table", label: "CSV", render: (c) => <Table className={c} /> },
  { id: "music", label: "Audio", render: (c) => <Music className={c} /> },
  { id: "globe", label: "Web", render: (c) => <Globe className={c} /> },
  { id: "folder", label: "Assets", render: (c) => <Folder className={c} /> },
  { id: "wrench", label: "Utility", render: (c) => <Wrench className={c} /> },
];

function renderToolIcon(iconId?: string, className = "h-4 w-4") {
  const found = TOOL_ICON_OPTIONS.find((opt) => opt.id === iconId);
  return found ? found.render(className) : <Sparkles className={className} />;
}

const EMPTY_FORM: ToolFormState = {
  id: "",
  name: "",
  category: "Google Flow Tool",
  description: "",
  url: "",
  badge: "FLOW",
  icon: "sparkles",
  enabled: true,
  sort_order: "50",
  thumbnails: [],
  youtube_url: "",
  help_description: "",
};

function inferBadgeFromUrl(url: string): string {
  const lower = url.toLowerCase();
  if (
    lower.includes("gemini.google") ||
    lower.includes("aistudio.google.com") ||
    lower.includes("bard.google.com")
  ) {
    return "GEMINI";
  }
  return "FLOW";
}

export const StudioToolsPage: React.FC<StudioToolsPageProps> = ({
  client,
  environment,
  canEdit,
  canDelete,
}) => {
  const [tools, setTools] = useState<StudioToolItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [modalMode, setModalMode] = useState<"create" | "edit" | null>(null);
  const [editingToolId, setEditingToolId] = useState<string | null>(null);
  const [form, setForm] = useState<ToolFormState>(EMPTY_FORM);
  const [iconQuery, setIconQuery] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [processingThumbs, setProcessingThumbs] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const loadTools = useCallback(async () => {
    if (!client.fetchStudioTools) {
      setError("Studio Tools API is not available in this client.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const resp = await client.fetchStudioTools();
      setTools(resp.tools ?? []);
    } catch (err) {
      setError(normalizeError(err));
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    void loadTools();
  }, [loadTools, environment]);

  const openCreateModal = () => {
    const nextOrder =
      tools.reduce((max, item) => Math.max(max, item.sort_order), 0) + 10;
    setForm({
      ...EMPTY_FORM,
      sort_order: String(nextOrder),
    });
    setEditingToolId(null);
    setFormError(null);
    setModalMode("create");
  };

  const openEditModal = (tool: StudioToolItem) => {
    setForm({
      id: tool.id,
      name: tool.name,
      category: tool.category,
      description: tool.description,
      url: tool.url,
      badge: tool.badge,
      icon: tool.icon || "sparkles",
      enabled: tool.enabled,
      sort_order: String(tool.sort_order),
      thumbnails: Array.isArray(tool.thumbnails)
        ? tool.thumbnails.slice(0, MAX_SLIDE_THUMBNAILS)
        : [],
      youtube_url: tool.youtube_url ?? "",
      help_description: tool.help_description ?? "",
    });
    setEditingToolId(tool.id);
    setFormError(null);
    setModalMode("edit");
  };

  const handleThumbnailUpload = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    e.target.value = "";

    const remainingSlots = MAX_SLIDE_THUMBNAILS - form.thumbnails.length;
    if (remainingSlots <= 0) {
      setFormError(`Maksimal ${MAX_SLIDE_THUMBNAILS} slide thumbnail per kartu.`);
      return;
    }

    setFormError(null);
    setProcessingThumbs(true);
    try {
      const slice = files.slice(0, remainingSlots);
      const processed: string[] = [];
      for (const file of slice) {
        processed.push(await processToolThumbnailFile(file));
      }
      setForm((prev) => ({
        ...prev,
        thumbnails: [...prev.thumbnails, ...processed].slice(
          0,
          MAX_SLIDE_THUMBNAILS
        ),
      }));
      if (files.length > remainingSlots) {
        setFormError(
          `Hanya ${remainingSlots} gambar pertama yang ditambahkan (maksimal ${MAX_SLIDE_THUMBNAILS} slide).`
        );
      }
    } catch (err) {
      setFormError(normalizeError(err));
    } finally {
      setProcessingThumbs(false);
    }
  };

  const moveThumbnail = (index: number, delta: -1 | 1) => {
    setForm((prev) => {
      const nextIndex = index + delta;
      if (nextIndex < 0 || nextIndex >= prev.thumbnails.length) return prev;
      const next = [...prev.thumbnails];
      const temp = next[index];
      next[index] = next[nextIndex];
      next[nextIndex] = temp;
      return { ...prev, thumbnails: next };
    });
  };

  const removeThumbnail = (index: number) => {
    setForm((prev) => ({
      ...prev,
      thumbnails: prev.thumbnails.filter((_, idx) => idx !== index),
    }));
  };

  const handleToggleEnabled = async (tool: StudioToolItem) => {
    if (!canEdit || !client.updateStudioTool) return;
    setBusyId(tool.id);
    setError(null);
    setNotice(null);
    try {
      const nextEnabled = !tool.enabled;
      const resp = await client.updateStudioTool({
        expected_environment: environment,
        tool_id: tool.id,
        payload: { enabled: nextEnabled },
      });
      if (resp.tool) {
        setTools((prev) =>
          prev.map((item) => (item.id === tool.id ? resp.tool! : item))
        );
      } else {
        await loadTools();
      }
      setNotice(
        `${tool.name} is now ${nextEnabled ? "ON (visible to users)" : "OFF (hidden from users)"}.`
      );
    } catch (err) {
      setError(normalizeError(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (tool: StudioToolItem) => {
    if (!canDelete || !client.deleteStudioTool) return;
    const confirmed = window.confirm(
      `Delete "${tool.name}" (${tool.id}) from ${environment.toUpperCase()}? This removes it from all users on next sync.`
    );
    if (!confirmed) return;
    setBusyId(tool.id);
    setError(null);
    setNotice(null);
    try {
      await client.deleteStudioTool({
        expected_environment: environment,
        tool_id: tool.id,
      });
      setTools((prev) => prev.filter((item) => item.id !== tool.id));
      setNotice(`Deleted tool "${tool.name}".`);
    } catch (err) {
      setError(normalizeError(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const trimmedName = form.name.trim();
    const trimmedUrl = form.url.trim();
    if (!trimmedName) {
      setFormError("Tool name is required.");
      return;
    }
    if (!trimmedUrl.startsWith("https://")) {
      setFormError("URL must start with https:// (Google Flow or Gemini link).");
      return;
    }

    const trimmedYoutube = form.youtube_url.trim();
    if (trimmedYoutube && !extractYoutubeVideoId(trimmedYoutube)) {
      setFormError(
        "Link YouTube tidak valid. Gunakan URL youtube.com/watch?v=..., youtu.be/..., atau youtube.com/shorts/..."
      );
      return;
    }

    const parsedOrder = Number.parseInt(form.sort_order, 10);
    const sortOrder = Number.isFinite(parsedOrder) ? parsedOrder : 50;

    setSubmitting(true);
    try {
      const assertMediaPersisted = (saved?: StudioToolItem | null) => {
        if (
          saved &&
          ((form.thumbnails.length > 0 &&
            (saved.thumbnails?.length ?? 0) !== form.thumbnails.length) ||
            (Boolean(trimmedYoutube) && !saved.youtube_url) ||
            (Boolean(form.help_description.trim()) &&
              (saved.help_description ?? "") !== form.help_description.trim()))
        ) {
          throw new Error(
            `Server ${environment.toUpperCase()} tidak menyimpan kolom media baru (thumbnails/YouTube/deskripsi pop-up). Pastikan Worker ${environment.toUpperCase()} sudah ter-deploy versi terbaru.`
          );
        }
      };

      if (modalMode === "create") {
        if (!client.createStudioTool) {
          throw new Error("Create tool command unavailable.");
        }
        const resp = await client.createStudioTool({
          expected_environment: environment,
          payload: {
            id: form.id.trim() || undefined,
            name: trimmedName,
            category: form.category.trim() || "Google Flow Tool",
            description: form.description.trim(),
            url: trimmedUrl,
            badge: (form.badge.trim() || inferBadgeFromUrl(trimmedUrl)).toUpperCase(),
            icon: form.icon || "sparkles",
            enabled: form.enabled,
            sort_order: sortOrder,
            thumbnails: form.thumbnails,
            youtube_url: trimmedYoutube,
            help_description: form.help_description.trim(),
          },
        });
        assertMediaPersisted(resp.tool);
        setNotice(`Added "${trimmedName}" to ${environment.toUpperCase()}.`);
      } else if (modalMode === "edit" && editingToolId) {
        if (!client.updateStudioTool) {
          throw new Error("Update tool command unavailable.");
        }
        const resp = await client.updateStudioTool({
          expected_environment: environment,
          tool_id: editingToolId,
          payload: {
            name: trimmedName,
            category: form.category.trim() || "Google Flow Tool",
            description: form.description.trim(),
            url: trimmedUrl,
            badge: (form.badge.trim() || inferBadgeFromUrl(trimmedUrl)).toUpperCase(),
            icon: form.icon || "sparkles",
            enabled: form.enabled,
            sort_order: sortOrder,
            thumbnails: form.thumbnails,
            youtube_url: trimmedYoutube,
            help_description: form.help_description.trim(),
          },
        });
        assertMediaPersisted(resp.tool);
        setNotice(`Updated "${trimmedName}" in ${environment.toUpperCase()}.`);
      }
      setModalMode(null);
      await loadTools();
    } catch (err) {
      setFormError(normalizeError(err));
    } finally {
      setSubmitting(false);
    }
  };

  if (loading && tools.length === 0) {
    return <LoadingPanel label="Loading Studio Tool links..." />;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <Wrench className="h-5 w-5 text-brand-orange" />
            <h1 className="font-heading text-2xl font-bold tracking-tight text-white">
              Studio Tool Links
            </h1>
            <EnvironmentBadge environment={environment} />
          </div>
          <p className="mt-1 text-sm text-slate-400">
            Edit Google Flow &amp; Gemini Canvas tool URLs, add new tools, or toggle
            features ON/OFF without rebuilding the desktop installer.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadTools()}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-lg border border-surface-700 bg-surface-900 px-3 py-2 text-xs font-semibold text-slate-200 transition hover:bg-surface-800 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
          {canEdit && (
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-2 rounded-lg bg-brand-orange px-3.5 py-2 text-xs font-bold text-surface-950 transition hover:brightness-110"
            >
              <Plus className="h-4 w-4" />
              Add New Tool
            </button>
          )}
        </div>
      </div>

      {environment === "production" && (
        <div className="flex items-center gap-3 rounded-xl border border-rose-500/40 bg-rose-950/30 px-4 py-3 text-xs text-rose-200">
          <ShieldAlert className="h-4 w-4 shrink-0 text-rose-400" />
          <span>
            <strong>Production Mode:</strong> Saving a URL edit, toggling ON/OFF, or
            adding a tool publishes immediately to all active StockStudio Pro desktop
            users on their next app launch or Sync Tools click.
          </span>
        </div>
      )}

      {notice && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-950/30 px-4 py-3 text-xs text-emerald-200">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-400" />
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
          title="Unable to sync Studio Tools"
          message={error}
          onRetry={loadTools}
        />
      )}

      <div className="grid gap-3">
        {tools.map((tool) => {
          const isBusy = busyId === tool.id;
          return (
            <div
              key={tool.id}
              className={`rounded-xl border p-4 transition ${
                tool.enabled
                  ? "border-surface-700 bg-surface-900"
                  : "border-surface-800 bg-surface-900/50 opacity-75"
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-4">
                {tool.thumbnails?.[0] && (
                  <div className="hidden aspect-[3/2] w-24 shrink-0 overflow-hidden rounded-lg border border-surface-700 bg-surface-950 sm:block">
                    <img
                      src={tool.thumbnails[0]}
                      alt={`${tool.name} thumbnail`}
                      className="h-full w-full object-cover"
                    />
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-surface-700 bg-surface-950 text-brand-orange">
                      {renderToolIcon(tool.icon, "h-3.5 w-3.5")}
                    </span>
                    <h2 className="font-heading text-base font-bold text-white">
                      {tool.name}
                    </h2>
                    <span className="rounded bg-surface-800 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                      {tool.id}
                    </span>
                    <span className="rounded bg-brand-orange/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-brand-orange">
                      {tool.badge}
                    </span>
                    <span className="rounded bg-surface-800 px-2 py-0.5 text-[10px] font-medium text-slate-400">
                      Order #{tool.sort_order}
                    </span>
                    <span className="rounded bg-surface-800 px-2 py-0.5 text-[10px] font-medium text-slate-300">
                      {tool.thumbnails?.length ?? 0}/3 Slides
                    </span>
                    {tool.youtube_url && (
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                        <HelpCircle className="h-3 w-3" />
                        YouTube (Info)
                      </span>
                    )}
                  </div>

                  {tool.description && (
                    <p className="mt-1.5 text-xs text-slate-400">{tool.description}</p>
                  )}

                  <div className="mt-2 flex items-center gap-1.5 font-mono text-xs text-sky-300/90 break-all">
                    <ExternalLink className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                    <span>{tool.url}</span>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    disabled={!canEdit || isBusy}
                    onClick={() => void handleToggleEnabled(tool)}
                    className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-bold transition disabled:opacity-50 ${
                      tool.enabled
                        ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
                        : "border-slate-600 bg-surface-800 text-slate-400 hover:text-slate-200"
                    }`}
                    title={
                      tool.enabled
                        ? "Click to turn OFF (hide from users)"
                        : "Click to turn ON (show to users)"
                    }
                  >
                    <span
                      className={`h-2 w-2 rounded-full ${
                        tool.enabled ? "bg-emerald-400" : "bg-slate-500"
                      }`}
                    />
                    {isBusy ? "Saving..." : tool.enabled ? "ON" : "OFF"}
                  </button>

                  {canEdit && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => openEditModal(tool)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-surface-700 bg-surface-950 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:bg-surface-800 disabled:opacity-50"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      Edit
                    </button>
                  )}

                  {canDelete && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleDelete(tool)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-950/30 px-2.5 py-1.5 text-xs font-semibold text-rose-300 transition hover:bg-rose-950/60 disabled:opacity-50"
                      title="Delete tool"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}

        {!loading && tools.length === 0 && (
          <div className="rounded-xl border border-dashed border-surface-700 bg-surface-900/40 p-8 text-center text-sm text-slate-400">
            No studio tools found in {environment.toUpperCase()}. Click{" "}
            <strong>Add New Tool</strong> to create one.
          </div>
        )}
      </div>

      {modalMode && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-surface-700 bg-surface-900 p-6 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 className="font-heading text-lg font-bold text-white">
                {modalMode === "create" ? "Add New Studio Tool" : "Edit Studio Tool"}
              </h2>
              <button
                type="button"
                onClick={() => setModalMode(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-surface-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitForm} className="mt-4 space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300">
                    Tool Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="e.g. Prompt Builder"
                    className="mt-1 w-full rounded-lg border border-surface-700 bg-surface-950 px-3 py-2 text-sm text-white focus:border-brand-orange focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300">
                    Tool ID {modalMode === "create" ? "(optional slug)" : "(locked)"}
                  </label>
                  <input
                    type="text"
                    disabled={modalMode === "edit"}
                    value={form.id}
                    onChange={(e) => setForm({ ...form, id: e.target.value })}
                    placeholder="auto from name"
                    className="mt-1 w-full rounded-lg border border-surface-700 bg-surface-950 px-3 py-2 font-mono text-sm text-white disabled:opacity-50 focus:border-brand-orange focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300">
                  Tool URL (Google Flow / Gemini Canvas HTTPS) *
                </label>
                <input
                  type="url"
                  required
                  value={form.url}
                  onChange={(e) => {
                    const nextUrl = e.target.value;
                    setForm({
                      ...form,
                      url: nextUrl,
                      badge:
                        modalMode === "create"
                          ? inferBadgeFromUrl(nextUrl)
                          : form.badge,
                    });
                  }}
                  placeholder="https://flow.google.com/shared/tool/... or https://share.gemini.google/..."
                  className="mt-1 w-full rounded-lg border border-surface-700 bg-surface-950 px-3 py-2 font-mono text-xs text-white focus:border-brand-orange focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300">
                  Description
                </label>
                <textarea
                  rows={2}
                  value={form.description}
                  onChange={(e) =>
                    setForm({ ...form, description: e.target.value })
                  }
                  placeholder="Short description shown on the Dashboard tool card."
                  className="mt-1 w-full rounded-lg border border-surface-700 bg-surface-950 px-3 py-2 text-sm text-white focus:border-brand-orange focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300">
                    Category
                  </label>
                  <input
                    type="text"
                    value={form.category}
                    onChange={(e) =>
                      setForm({ ...form, category: e.target.value })
                    }
                    className="mt-1 w-full rounded-lg border border-surface-700 bg-surface-950 px-3 py-2 text-xs text-white focus:border-brand-orange focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300">
                    Badge
                  </label>
                  <input
                    type="text"
                    maxLength={16}
                    value={form.badge}
                    onChange={(e) =>
                      setForm({ ...form, badge: e.target.value.toUpperCase() })
                    }
                    className="mt-1 w-full rounded-lg border border-surface-700 bg-surface-950 px-3 py-2 text-xs uppercase text-white focus:border-brand-orange focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300">
                    Sort Order
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={10000}
                    value={form.sort_order}
                    onChange={(e) =>
                      setForm({ ...form, sort_order: e.target.value })
                    }
                    className="mt-1 w-full rounded-lg border border-surface-700 bg-surface-950 px-3 py-2 text-xs text-white focus:border-brand-orange focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2">
                  <label className="block text-xs font-semibold text-slate-300">
                    Sidebar Icon ({TOOL_ICON_OPTIONS.length} icons)
                  </label>
                  <div className="relative w-44">
                    <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-slate-500" />
                    <input
                      type="text"
                      value={iconQuery}
                      onChange={(e) => setIconQuery(e.target.value)}
                      placeholder="Filter icon..."
                      className="w-full rounded-md border border-surface-700 bg-surface-950 py-1 pl-6 pr-2 text-[11px] text-white focus:border-brand-orange focus:outline-none"
                    />
                  </div>
                </div>
                <div className="mt-1.5 grid max-h-40 grid-cols-5 gap-1.5 overflow-y-auto rounded-lg border border-surface-800 bg-surface-950/60 p-1.5 sm:grid-cols-8">
                  {TOOL_ICON_OPTIONS.filter((opt) => {
                    const q = iconQuery.trim().toLowerCase();
                    return (
                      !q ||
                      opt.label.toLowerCase().includes(q) ||
                      opt.id.toLowerCase().includes(q)
                    );
                  }).map((opt) => {
                    const selected = form.icon === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setForm({ ...form, icon: opt.id })}
                        title={opt.label}
                        className={`flex flex-col items-center justify-center gap-1 rounded-lg border px-1.5 py-2 text-[10px] font-medium transition ${
                          selected
                            ? "border-brand-orange bg-brand-orange/15 text-brand-orange"
                            : "border-surface-700 bg-surface-950 text-slate-400 hover:border-surface-500 hover:text-slate-200"
                        }`}
                      >
                        {opt.render("h-4 w-4")}
                        <span className="max-w-full truncate">{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Slide Thumbnails Section (Max 3 · 3:2) */}
              <div className="rounded-xl border border-surface-800 bg-surface-950/60 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-semibold text-slate-200">
                      Slide Thumbnails (Max 3 · WebP / JPG)
                    </h3>
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      Format .webp atau .jpg · Maks. 2 MB/file · Otomatis di-crop
                      proporsional 3:2 (900×600 px). Jika kosong, kartu memakai
                      ilustrasi default.
                    </p>
                  </div>
                  <label
                    className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                      form.thumbnails.length >= MAX_SLIDE_THUMBNAILS ||
                      processingThumbs
                        ? "pointer-events-none border-surface-700 bg-surface-900 text-slate-500 opacity-60"
                        : "border-brand-orange/50 bg-brand-orange/15 text-brand-orange hover:bg-brand-orange/25"
                    }`}
                  >
                    <Upload className="h-3.5 w-3.5" />
                    {processingThumbs
                      ? "Processing..."
                      : `Upload Slide (${form.thumbnails.length}/${MAX_SLIDE_THUMBNAILS})`}
                    <input
                      type="file"
                      accept="image/webp,image/jpeg,.webp,.jpg,.jpeg"
                      multiple
                      disabled={
                        form.thumbnails.length >= MAX_SLIDE_THUMBNAILS ||
                        processingThumbs
                      }
                      onChange={(e) => void handleThumbnailUpload(e)}
                      className="hidden"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-3 gap-2.5">
                  {[0, 1, 2].map((slotIdx) => {
                    const thumb = form.thumbnails[slotIdx];
                    if (!thumb) {
                      return (
                        <div
                          key={slotIdx}
                          className="flex aspect-[3/2] flex-col items-center justify-center rounded-lg border border-dashed border-surface-700 bg-surface-900/50 text-[11px] text-slate-500"
                        >
                          <ImageIcon className="mb-1 h-4 w-4 opacity-50" />
                          <span>Slide {slotIdx + 1}</span>
                        </div>
                      );
                    }
                    return (
                      <div
                        key={`${slotIdx}-${thumb.slice(0, 24)}`}
                        className="group relative aspect-[3/2] overflow-hidden rounded-lg border border-surface-700 bg-surface-950"
                      >
                        <img
                          src={thumb}
                          alt={`Slide ${slotIdx + 1}`}
                          className="h-full w-full object-cover"
                        />
                        <span className="absolute left-1.5 top-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-bold text-white">
                          #{slotIdx + 1}
                        </span>
                        <div className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-black/70 px-1.5 py-1 opacity-100 transition sm:opacity-0 sm:group-hover:opacity-100">
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={slotIdx === 0}
                              onClick={() => moveThumbnail(slotIdx, -1)}
                              className="rounded p-1 text-slate-200 hover:bg-white/15 disabled:opacity-30"
                              title="Move left"
                            >
                              <ArrowLeft className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              disabled={slotIdx === form.thumbnails.length - 1}
                              onClick={() => moveThumbnail(slotIdx, 1)}
                              className="rounded p-1 text-slate-200 hover:bg-white/15 disabled:opacity-30"
                              title="Move right"
                            >
                              <ArrowRight className="h-3 w-3" />
                            </button>
                          </div>
                          <button
                            type="button"
                            onClick={() => removeThumbnail(slotIdx)}
                            className="rounded p-1 text-rose-300 hover:bg-rose-500/25"
                            title="Remove slide"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Tutorial Pop-up ('Info' Button) Section */}
              <div className="rounded-xl border border-surface-800 bg-surface-950/60 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                    <HelpCircle className="h-3.5 w-3.5 text-brand-orange" />
                    Tutorial Pop-up (&quot;Info&quot; Button — YouTube &amp; Short Description)
                  </h3>
                  {(() => {
                    const ytId = extractYoutubeVideoId(form.youtube_url);
                    if (!form.youtube_url.trim()) {
                      return (
                        <span className="rounded bg-surface-800 px-2 py-0.5 text-[10px] font-medium text-slate-400">
                          Kosong — tombol &apos;Info&apos; disembunyikan di kartu
                        </span>
                      );
                    }
                    if (ytId) {
                      return (
                        <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                          ✓ Video ID: {ytId} — tombol &apos;Info&apos; aktif
                        </span>
                      );
                    }
                    return (
                      <span className="rounded bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-300">
                        Link YouTube belum valid
                      </span>
                    );
                  })()}
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-300">
                    YouTube Video URL (optional)
                  </label>
                  <input
                    type="url"
                    value={form.youtube_url}
                    onChange={(e) =>
                      setForm({ ...form, youtube_url: e.target.value })
                    }
                    placeholder="https://www.youtube.com/watch?v=... atau https://youtu.be/..."
                    className="mt-1 w-full rounded-lg border border-surface-700 bg-surface-950 px-3 py-2 font-mono text-xs text-white focus:border-brand-orange focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-300">
                    Pop-up Short Description (optional)
                  </label>
                  <textarea
                    rows={2}
                    maxLength={600}
                    value={form.help_description}
                    onChange={(e) =>
                      setForm({ ...form, help_description: e.target.value })
                    }
                    placeholder="Penjelasan singkat di dalam pop-up 'Info'. Jika kosong, otomatis memakai Description kartu."
                    className="mt-1 w-full rounded-lg border border-surface-700 bg-surface-950 px-3 py-2 text-xs text-white focus:border-brand-orange focus:outline-none"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2.5 text-xs font-medium text-slate-200">
                <input
                  type="checkbox"
                  checked={form.enabled}
                  onChange={(e) =>
                    setForm({ ...form, enabled: e.target.checked })
                  }
                  className="h-4 w-4 rounded border-surface-600 bg-surface-950 text-brand-orange"
                />
                Enabled (ON — immediately visible to active desktop users)
              </label>

              {formError && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">
                  {formError}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModalMode(null)}
                  className="rounded-lg border border-surface-700 bg-surface-950 px-4 py-2 text-xs font-semibold text-slate-300 hover:bg-surface-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-lg bg-brand-orange px-4 py-2 text-xs font-bold text-surface-950 hover:brightness-110 disabled:opacity-50"
                >
                  {submitting
                    ? "Saving..."
                    : modalMode === "create"
                    ? "Add Tool"
                    : "Save Changes"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
