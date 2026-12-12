import type { MobileCard, MobileDetails, MobileSpokenLanguage } from "./types";

const MASTER_GATEWAY = (process.env.NEXT_PUBLIC_GATEWAY_URL || "https://api.snapflix.indevs.in").replace(/\/$/, "");

export interface GatewayAvailabilityItem {
  available: boolean | null;
  languages: string[];
  hasHindi: boolean;
  streamCount: number;
  cached: boolean;
}

const LANG_CODE_MAP: Record<string, string> = {
  hindi: "hi",
  english: "en",
  tamil: "ta",
  telugu: "te",
  malayalam: "ml",
  kannada: "kn",
  bengali: "bn",
  marathi: "mr",
  punjabi: "pa",
  japanese: "ja",
  korean: "ko",
  spanish: "es",
  french: "fr",
  german: "de",
  italian: "it",
  portuguese: "pt",
  russian: "ru",
  arabic: "ar",
  original: "und",
};

function gatewayHeaders(): Record<string, string> {
  const token = (process.env.SNAPFLIX_GATEWAY_TOKEN || "").trim();
  return {
    Accept: "application/json",
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

export function isCardReleased(card: MobileCard, todayIso = new Date().toISOString().slice(0, 10)): boolean {
  const rel = (card.releaseDate || "").trim();
  if (!rel) return true;
  return rel <= todayIso;
}

export function cardAvailabilityKey(card: MobileCard): string {
  const type = card.mediaType === "tv" ? "tv" : "movie";
  return `${type}:${card.id}`;
}

export async function fetchBatchAvailability(
  cards: MobileCard[],
  options: { checkUnknown?: boolean; maxLiveChecks?: number; timeoutMs?: number } = {},
): Promise<Record<string, GatewayAvailabilityItem> | null> {
  const token = (process.env.SNAPFLIX_GATEWAY_TOKEN || "").trim();
  if (!token || cards.length === 0) return null;

  try {
    const res = await fetch(`${MASTER_GATEWAY}/api/v1/availability`, {
      method: "POST",
      headers: gatewayHeaders(),
      body: JSON.stringify({
        items: cards.map((c) => ({
          tmdbId: String(c.id),
          type: c.mediaType === "tv" ? "tv" : "movie",
          title: c.title,
          year: c.releaseDate ? c.releaseDate.slice(0, 4) : undefined,
        })),
        checkUnknown: Boolean(options.checkUnknown),
        maxLiveChecks: options.maxLiveChecks,
        timeoutMs: options.timeoutMs,
      }),
      signal: AbortSignal.timeout(options.checkUnknown ? 4500 : 1800),
    });
    if (!res.ok) return null;
    const data: any = await res.json();
    if (!data?.success || !data?.results) return null;
    return data.results as Record<string, GatewayAvailabilityItem>;
  } catch {
    return null;
  }
}

export async function filterCardsByGatewayAvailability(
  cards: MobileCard[],
  options: { checkUnknown?: boolean; maxLiveChecks?: number; timeoutMs?: number; skipFilter?: boolean } = {},
): Promise<MobileCard[]> {
  if (options.skipFilter || cards.length === 0) return cards;

  const today = new Date().toISOString().slice(0, 10);
  const released = cards.filter((c) => isCardReleased(c, today));
  if (released.length === 0) return [];

  const availability = await fetchBatchAvailability(released, options);
  if (!availability) return released;

  const confirmed = released.filter((c) => availability[cardAvailabilityKey(c)]?.available === true);
  if (confirmed.length > 0) return confirmed;

  // Cold-start safety: if nothing in this batch is confirmed yet (e.g. cache warming),
  // keep items that aren't explicitly marked unavailable.
  const notConfirmedFalse = released.filter(
    (c) => availability[cardAvailabilityKey(c)]?.available !== false,
  );
  return notConfirmedFalse;
}

export async function fetchSingleAvailability(
  tmdbId: number | string,
  mediaType: "movie" | "tv",
  title?: string,
): Promise<GatewayAvailabilityItem | null> {
  const token = (process.env.SNAPFLIX_GATEWAY_TOKEN || "").trim();
  if (!token) return null;

  try {
    const qs = new URLSearchParams({
      tmdbId: String(tmdbId),
      type: mediaType,
      checkUnknown: "true",
    });
    if (title) qs.set("title", title);
    const res = await fetch(`${MASTER_GATEWAY}/api/v1/availability?${qs.toString()}`, {
      headers: gatewayHeaders(),
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) return null;
    const data: any = await res.json();
    return data?.success && data?.item ? (data.item as GatewayAvailabilityItem) : null;
  } catch {
    return null;
  }
}

export function applyGatewayLanguagesToDetails(
  details: MobileDetails,
  availability: GatewayAvailabilityItem | null,
): MobileDetails {
  if (!availability || !availability.available || availability.languages.length === 0) {
    return details;
  }

  const spokenLanguages: MobileSpokenLanguage[] = availability.languages.map((lang) => ({
    name: lang,
    englishName: lang,
    code: LANG_CODE_MAP[lang.toLowerCase()] || lang.toLowerCase().slice(0, 2),
  }));

  return {
    ...details,
    originalLanguage: spokenLanguages[0]?.code || details.originalLanguage,
    spokenLanguages,
  };
}
