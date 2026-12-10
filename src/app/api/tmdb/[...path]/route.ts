import { NextRequest, NextResponse } from "next/server";
import { mobileCache } from "@/lib/mobile/cache";
import { fetchBatchAvailability, fetchSingleAvailability } from "@/lib/mobile/availability";
import type { MobileCard } from "@/lib/mobile/types";

const TMDB_API_BASE = "https://api.themoviedb.org/3";
const TMDB_MIRROR_BASE = "https://db.wecollege.net/3";
const TMDB_PROXY_CACHE_TTL_MS = 5 * 60 * 60 * 1000;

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

function getTmdbCredentials() {
  const bearer = (
    process.env.TMDB_ACCESS_TOKEN ||
    process.env.TMDB_API ||
    process.env.NEXT_PUBLIC_TMDB_ACCESS_TOKEN ||
    ""
  ).trim();
  const apiKey = (process.env.TMDB_API_KEY || "").trim();
  return { bearer, apiKey };
}

async function fetchFromBase(
  baseUrl: string,
  path: string,
  searchParams: URLSearchParams,
  creds: { bearer: string; apiKey: string },
  acceptHeader: string,
) {
  const url = new URL(`${baseUrl.replace(/\/$/, "")}/${path.replace(/^\//, "")}`);
  searchParams.forEach((value, key) => {
    url.searchParams.set(key, value);
  });
  if (!creds.bearer && creds.apiKey && !url.searchParams.has("api_key")) {
    url.searchParams.set("api_key", creds.apiKey);
  }

  const headers: Record<string, string> = {
    Accept: acceptHeader || "application/json",
  };
  if (creds.bearer) {
    headers.Authorization = `Bearer ${creds.bearer}`;
  }

  return fetch(url.toString(), {
    method: "GET",
    headers,
    cache: "no-store",
  });
}

function isListEndpoint(subPath: string): boolean {
  return (
    subPath.startsWith("trending/") ||
    subPath.startsWith("discover/") ||
    subPath.startsWith("search/") ||
    subPath === "movie/popular" ||
    subPath === "movie/top_rated" ||
    subPath === "movie/now_playing" ||
    subPath === "tv/popular" ||
    subPath === "tv/top_rated" ||
    subPath === "tv/on_the_air" ||
    subPath === "tv/airing_today"
  );
}

function isDetailsEndpoint(segments: string[]): { mediaType: "movie" | "tv"; id: string } | null {
  if (segments.length === 2 && (segments[0] === "movie" || segments[0] === "tv") && /^\d+$/.test(segments[1])) {
    return { mediaType: segments[0], id: segments[1] };
  }
  return null;
}

function inferMediaTypeFromPath(subPath: string, item: any): "movie" | "tv" | null {
  if (item?.media_type === "person") return null;
  if (item?.media_type === "tv" || subPath.startsWith("tv/") || subPath.includes("/tv")) return "tv";
  if (item?.media_type === "movie" || subPath.startsWith("movie/") || subPath.includes("/movie")) return "movie";
  if (item?.first_air_date && !item?.release_date) return "tv";
  return "movie";
}

async function postProcessTmdbJson(subPath: string, segments: string[], rawBody: string): Promise<string> {
  try {
    const data = JSON.parse(rawBody);

    // 1. Catalog / Search lists (skip movie/upcoming so unreleased movies stay in Upcoming)
    if (isListEndpoint(subPath) && subPath !== "movie/upcoming" && Array.isArray(data?.results)) {
      const today = new Date().toISOString().slice(0, 10);
      const isSearch = subPath.startsWith("search/");

      const releasedRows = data.results.filter((item: any) => {
        if (!item || !item.id) return false;
        if (item.media_type === "person") return true;
        const rel = String(item.release_date || item.first_air_date || "").trim();
        return !rel || rel <= today;
      });

      const cards: MobileCard[] = [];
      const cardIndexToRaw = new Map<string, any>();

      for (const item of releasedRows) {
        const mediaType = inferMediaTypeFromPath(subPath, item);
        if (!mediaType) continue;
        const key = `${mediaType}:${item.id}`;
        cardIndexToRaw.set(key, item);
        cards.push({
          id: Number(item.id),
          mediaType,
          title: String(item.title || item.name || ""),
          originalTitle: String(item.original_title || item.original_name || ""),
          overview: "",
          adult: Boolean(item.adult),
          posterPath: item.poster_path ?? null,
          backdropPath: item.backdrop_path ?? null,
          releaseDate: String(item.release_date || item.first_air_date || ""),
          voteAverage: 0,
          voteCount: 0,
          popularity: 0,
          genreIds: [],
          originalLanguage: String(item.original_language || ""),
        });
      }

      if (cards.length > 0) {
        const availability = await fetchBatchAvailability(cards, {
          checkUnknown: isSearch,
          maxLiveChecks: isSearch ? 6 : undefined,
          timeoutMs: isSearch ? 2500 : undefined,
        });

        if (availability) {
          const confirmed = releasedRows.filter((item: any) => {
            if (item.media_type === "person") return true;
            const mt = inferMediaTypeFromPath(subPath, item);
            if (!mt) return true;
            return availability[`${mt}:${item.id}`]?.available === true;
          });

          if (confirmed.length > 0) {
            data.results = confirmed;
          } else {
            data.results = releasedRows.filter((item: any) => {
              if (item.media_type === "person") return true;
              const mt = inferMediaTypeFromPath(subPath, item);
              if (!mt) return true;
              return availability[`${mt}:${item.id}`]?.available !== false;
            });
          }
          return JSON.stringify(data);
        }
      }

      data.results = releasedRows;
      return JSON.stringify(data);
    }

    // 2. Details endpoint: override TMDB languages with actual gateway languages
    const detailsInfo = isDetailsEndpoint(segments);
    if (detailsInfo) {
      const gw = await fetchSingleAvailability(
        detailsInfo.id,
        detailsInfo.mediaType,
        String(data?.title || data?.name || ""),
      );
      if (gw && gw.available && gw.languages.length > 0) {
        data.spoken_languages = gw.languages.map((lang) => ({
          english_name: lang,
          iso_639_1: LANG_CODE_MAP[lang.toLowerCase()] || lang.toLowerCase().slice(0, 2),
          name: lang,
        }));
        data.original_language = data.spoken_languages[0]?.iso_639_1 || data.original_language;
        return JSON.stringify(data);
      }
    }
  } catch {
    // Fall back to raw TMDB JSON if parsing/filtering fails
  }

  return rawBody;
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> | { path: string[] } },
) {
  try {
    const resolvedParams = await Promise.resolve(context.params);
    const pathSegments = resolvedParams?.path || [];
    const subPath = pathSegments.join("/");

    if (!subPath) {
      return NextResponse.json({ error: "Missing TMDB path" }, { status: 400 });
    }

    const searchParams = new URLSearchParams(request.nextUrl.searchParams);
    const cacheKey = `tmdb-proxy:${subPath}?${searchParams.toString()}`;

    const cachedPayload = await mobileCache.run(
      cacheKey,
      TMDB_PROXY_CACHE_TTL_MS,
      async () => {
        const pageNum = Number(searchParams.get("page") || "1");
        const token = (process.env.SNAPFLIX_GATEWAY_TOKEN || "").trim();
        const gwBase = (process.env.NEXT_PUBLIC_GATEWAY_URL || "https://api.snapflix.indevs.in").replace(/\/$/, "");
        if (token && pageNum === 1 && isListEndpoint(subPath)) {
          try {
            const snapRes = await fetch(`${gwBase}/api/v1/catalog/tmdb/${subPath}?page=1`, {
              headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
              signal: AbortSignal.timeout(2500),
            });
            if (snapRes.ok) {
              const snapBody = await snapRes.text();
              return {
                status: 200,
                contentType: "application/json",
                body: snapBody,
                ok: true,
              };
            }
          } catch {
            // Fall through to TMDB
          }
        }

        const creds = getTmdbCredentials();
        const acceptHeader = request.headers.get("accept") || "application/json";

        let response: Response | null = null;

        if (creds.bearer || creds.apiKey) {
          try {
            const primaryRes = await fetchFromBase(
              TMDB_API_BASE,
              subPath,
              searchParams,
              creds,
              acceptHeader,
            );
            if (primaryRes.ok) {
              response = primaryRes;
            } else if (primaryRes.status !== 401 && primaryRes.status !== 403 && primaryRes.status < 500) {
              response = primaryRes;
            }
          } catch {
            // Fall through to mirror
          }
        }

        if (!response) {
          response = await fetchFromBase(
            TMDB_MIRROR_BASE,
            subPath,
            searchParams,
            creds,
            acceptHeader,
          );
        }

        const rawBody = await response.text();
        const processedBody = response.ok
          ? await postProcessTmdbJson(subPath, pathSegments, rawBody)
          : rawBody;

        return {
          status: response.status,
          contentType: response.headers.get("content-type") || "application/json",
          body: processedBody,
          ok: response.ok,
        };
      },
    );

    return new NextResponse(cachedPayload.body, {
      status: cachedPayload.status,
      headers: {
        "Content-Type": cachedPayload.contentType,
        "Cache-Control": cachedPayload.ok
          ? "public, s-maxage=18000, stale-while-revalidate=3600"
          : "no-store",
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: "TMDB proxy request failed", details: String(err) },
      { status: 500 },
    );
  }
}
