import { useEffect, useState } from "react";
import { ArrowClockwise, ArrowLeft, CheckCircle, ClockCounterClockwise, FilmStrip, Trash, WarningCircle } from "@phosphor-icons/react";
import { resolveAssetUrl } from "../lib/asset-url";

type RecordItem = {
  id: string;
  pageName: "Zawaago" | "InnoTech";
  pageId: string;
  contentType: "text" | "image" | "reel";
  caption: string;
  imageUrl?: string;
  videoUrl?: string;
  facebookPostId?: string;
  status: "published" | "failed" | "draft";
  createdAt: string;
  error?: string;
};

type ApiResponse = { ok: boolean; records: RecordItem[]; cursor?: string | null; total?: number; error?: string };

function formatIst(iso?: string) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return (
    d.toLocaleString("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true
    }) + " IST"
  );
}

function formatLocal(iso?: string) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit"
  });
}

export default function History() {
  const [brand, setBrand] = useState<"All" | "Zawaago" | "InnoTech">("All");
  const [records, setRecords] = useState<RecordItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [brokenVideos, setBrokenVideos] = useState<Record<string, boolean>>({});
  const [error, setError] = useState("");

  async function load(nextCursor?: string | null) {
    const append = Boolean(nextCursor);
    if (append) setLoadingMore(true);
    else setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams();
      if (brand !== "All") params.set("brand", brand);
      if (nextCursor) params.set("cursor", nextCursor);
      const query = params.toString() ? `?${params.toString()}` : "";
      const res = await fetch(`/api/history${query}`);
      const data: ApiResponse = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Unable to load history.");
      setRecords((current) => (append ? [...current, ...(data.records || [])] : (data.records || [])));
      setCursor(data.cursor ?? null);
      if (typeof data.total === "number") setTotal(data.total);
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to load history."); }
    finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }

  useEffect(() => { void load(); }, [brand]);

  async function remove(record: RecordItem) {
    setDeletingId(record.id);
    try {
      const res = await fetch(`/api/history/${encodeURIComponent(record.id)}?brand=${encodeURIComponent(record.pageName)}`, { method: "DELETE" });
      if (res.ok) {
        setRecords((current) => current.filter((item) => item.id !== record.id));
        setTotal((prev) => (typeof prev === "number" ? Math.max(0, prev - 1) : prev));
        setConfirmDeleteId(null);
      } else {
        setError("The history record could not be deleted.");
      }
    } catch {
      setError("The history record could not be deleted.");
    } finally {
      setDeletingId(null);
    }
  }

  return <main className="autoposter-shell min-h-screen text-[#171717]"><div className="mx-auto w-full max-w-[1380px] px-4 py-5 sm:px-6 lg:px-8 lg:py-8">
    <header className="studio-header flex-wrap"><div className="flex items-center gap-3"><div className="brand-mark">Z</div><div><h1 className="text-[20px] font-semibold">Publishing History</h1><p className="text-[12px] text-[#777]">Published posts and persisted Reel drafts, stored in Cloudflare R2{total !== null ? ` · ${total} total` : ""}.</p></div></div><div className="flex flex-wrap gap-2"><a className="icon-button text-[11px] no-underline" href="/"><ArrowLeft size={15} /><span>Main Studio</span></a><a className="icon-button text-[11px] no-underline" href="/content-engine"><span>Content Brain OS</span></a><a className="icon-button text-[11px] no-underline" href="/schedule"><span>Schedules</span></a><a className="icon-button text-[11px] no-underline" href="/reels"><span>Reel Studio</span></a><button className="icon-button text-[11px]" onClick={() => void load()} disabled={loading}><ArrowClockwise className={loading ? "animate-spin" : ""} size={16} /> <span className="hidden sm:inline">Refresh</span></button></div></header>
    <section className="panel mt-5"><div className="panel-heading"><div><span className="section-number">01</span><h3>Post & Reel history</h3></div><div className="flex gap-1 rounded-xl border border-black/10 bg-white p-1">{["All", "Zawaago", "InnoTech"].map((item) => <button key={item} onClick={() => setBrand(item as typeof brand)} className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${brand === item ? "bg-[#171717] text-white" : "text-black/55"}`}>{item}</button>)}</div></div>
      {error && <div className="status-banner error"><WarningCircle size={18} /><span>{error}</span></div>}
      {loading ? <div className="py-16 text-center text-sm text-black/45">Loading history…</div> : records.length === 0 ? <div className="py-16 text-center"><ClockCounterClockwise size={40} className="mx-auto mb-3 text-black/25" /><strong>No history yet</strong><p className="mt-1 text-sm text-black/45">Saved drafts and Facebook publishing results will appear here.</p></div> : <div className="space-y-3">{records.map((record) => {
        const videoSrc = resolveAssetUrl(record.videoUrl);
        const imageSrc = resolveAssetUrl(record.imageUrl);
        const timeLabel = record.status === "published" ? "Published" : record.status === "failed" ? "Failed" : "Saved";
        return <article key={record.id} className="rounded-2xl border border-black/10 bg-white p-4"><div className="flex flex-col gap-4 md:flex-row"><div className="min-w-0 flex-1"><div className="mb-2 flex flex-wrap items-center gap-2"><span className={`page-avatar ${record.pageName === "InnoTech" ? "alt" : ""}`}>{record.pageName === "Zawaago" ? "Z" : "I"}</span><strong>{record.pageName}</strong><span className="status-pill">{record.contentType === "image" ? "Image post" : record.contentType === "reel" ? "Reel" : "Text post"}</span><span className={`ml-auto inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-semibold ${record.status === "published" ? "border-[#cfe9dd] bg-[#edf8f3] text-[#16845b]" : record.status === "failed" ? "border-[#f1d0cb] bg-[#fff2f0] text-[#b42318]" : "border-black/10 bg-black/5 text-[#555]"}`}>{record.status === "published" ? <CheckCircle size={14} weight="fill" /> : record.status === "draft" ? <FilmStrip size={14} weight="fill" /> : <WarningCircle size={14} weight="fill" />}{record.status}</span></div><p className="whitespace-pre-wrap text-sm leading-6 text-black/80">{record.caption}</p><div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[#666]"><span>{timeLabel}: <strong className="text-[#171717]">{formatIst(record.createdAt)}</strong> <span className="text-[#999]">({formatLocal(record.createdAt)} local)</span></span>{record.facebookPostId && <span className="font-medium text-[#16845b]">Facebook ID: <span className="font-mono">{record.facebookPostId}</span></span>}{record.error && <span className="text-[#b42318]">Reason: {record.error}</span>}</div></div>{videoSrc && record.contentType === "reel" ? (brokenVideos[record.id] ? <div className="flex aspect-[9/16] w-full max-w-[180px] shrink-0 flex-col items-center justify-center rounded-xl border border-black/10 bg-black/5 p-3 text-center text-xs text-black/50"><FilmStrip size={24} className="mb-1" /><span>Video unavailable</span></div> : <video key={videoSrc} src={videoSrc} controls playsInline preload="metadata" onError={() => setBrokenVideos((prev) => ({ ...prev, [record.id]: true }))} className="aspect-[9/16] w-full max-w-[180px] shrink-0 rounded-xl bg-black object-contain" />) : imageSrc ? <img src={imageSrc} alt="Published creative" className="h-28 w-28 shrink-0 rounded-xl border border-black/8 object-cover" /> : null}<div className="flex shrink-0 items-start gap-1.5">{confirmDeleteId === record.id ? (<><button type="button" className="small-action danger font-semibold" disabled={deletingId === record.id} onClick={() => void remove(record)}>{deletingId === record.id ? "Deleting…" : "Confirm"}</button><button type="button" className="small-action" onClick={() => setConfirmDeleteId(null)}>Keep</button></>) : (<button type="button" className="icon-button small self-start" title="Delete record" onClick={() => setConfirmDeleteId(record.id)}><Trash size={17} /></button>)}</div></div></article>;
      })}</div>}
      {cursor && !loading && <div className="mt-5 flex justify-center"><button className="icon-button" onClick={() => void load(cursor)} disabled={loadingMore}>{loadingMore ? "Loading…" : "Load more history"}</button></div>}
    </section>
  </div></main>;
}
