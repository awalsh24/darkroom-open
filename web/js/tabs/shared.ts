// Small helpers for the tabs that look across films.
export const NAMES: Record<string, string> = { tiktok: "TikTok", instagram: "Instagram", youtube: "YouTube" };
export const fileUrl = (projectId: string, rel?: string | null) =>
  rel ? `/projects/${encodeURIComponent(projectId)}/assets/${rel}` : "";
export const day = (iso: string) => new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" });
export const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
export const compact = (n: number | null | undefined) =>
  n == null || isNaN(n)
    ? "—"
    : n >= 1e6
      ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + "M"
      : n >= 1e3
        ? (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + "k"
        : String(Math.round(n));
export const pct = (n: number | null | undefined) => (n == null || isNaN(n) ? "—" : `${Math.round(n)}%`);
