import { NextPage } from "next";
import dynamic from "next/dynamic";
import { headers } from "next/headers";
import { HydrationBoundary, QueryClient, dehydrate } from "@tanstack/react-query";
import { kebabCase } from "string-ts";
import Footer from "@/components/ui/layout/Footer";
import NetflixHeroBillboard from "@/components/sections/Home/NetflixHeroBillboard";
import HomePageList from "@/components/sections/Home/List";

const ContinueWatching = dynamic(() => import("@/components/sections/Home/ContinueWatching"));

async function prefetchHomeCatalog(contentType: "movie" | "tv"): Promise<QueryClient> {
  const queryClient = new QueryClient();
  const token = (process.env.SNAPFLIX_GATEWAY_TOKEN || "").trim();
  const gwBase = (process.env.NEXT_PUBLIC_GATEWAY_URL || "https://api.snapflix.indevs.in").replace(/\/$/, "");
  if (!token) return queryClient;

  try {
    const res = await fetch(`${gwBase}/api/v1/catalog/home?content=${contentType}`, {
      headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(2500),
      next: { revalidate: 300 },
    });
    if (!res.ok) return queryClient;

    const data = (await res.json()) as {
      rows?: Array<{ title?: string; results?: unknown[] }>;
    };
    const rows = Array.isArray(data?.rows) ? data.rows : [];
    for (const row of rows) {
      if (!row?.title || !Array.isArray(row.results)) continue;
      const key = kebabCase(row.title) + "-list";
      queryClient.setQueryData([key], {
        page: 1,
        results: row.results,
        total_pages: 1,
        total_results: row.results.length,
      });
    }

    const firstResults = rows[0]?.results;
    if (Array.isArray(firstResults) && firstResults.length > 0) {
      queryClient.setQueryData(["top10-ranking", contentType], {
        page: 1,
        results: firstResults,
        total_pages: 1,
        total_results: firstResults.length,
      });
      queryClient.setQueryData(["netflix-hero-billboard", contentType, ""], {
        results: firstResults,
        source: "trending",
      });
    }
  } catch {
    // Client React Query will fall back to fetching if SSR prefetch times out.
  }

  return queryClient;
}

interface HomePageProps {
  searchParams: Promise<{
    content?: "movie" | "tv";
  }>;
}

const HomePage: NextPage<HomePageProps> = async ({ searchParams }) => {
  const headerList = await headers();
  const host = headerList.get("x-forwarded-host") || headerList.get("host") || "";

  const isBackendHost =
    host.includes("api.snapflix.indevs.in") ||
    host.startsWith("api.") ||
    host.includes("onrender.com");

  if (isBackendHost) {
    return (
      <div className="min-h-screen bg-[#0d1117] text-[#c9d1d9] p-8 font-mono text-sm">
        <pre className="whitespace-pre-wrap leading-relaxed max-w-3xl">
{`# 403 Forbidden — Unauthorized Access

> "This isn't your ex's asshole where anyone can just slide in without permission." 🚪🚫

### 💀 Emotional Damage
Did you genuinely believe you discovered a secret backdoor, or are you just starved for attention?

### 🛡️ Reality Check
This is SnapFlix's private stream resolver backend. You possess neither the clearance, the authorization, nor the intellect to probe this gateway.

### 🍿 Prescribed Cure
Close DevTools, wipe the drool off your keyboard, and go back to watching movies like a normal human being.

---
👉 Official Website: https://snapflix.indevs.in
INCIDENT ID: #YOUR_EGO_HAS_BEEN_CRUSHED | PROTOCOL: ZERO_CHILL`}
        </pre>
      </div>
    );
  }

  const { content } = await searchParams;
  const contentType: "movie" | "tv" = content === "tv" ? "tv" : "movie";
  const queryClient = await prefetchHomeCatalog(contentType);

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <div className="flex flex-col">
        <NetflixHeroBillboard contentType={contentType} />

        <div className="relative z-10 flex flex-col gap-8 md:gap-11">
          <ContinueWatching />
          <HomePageList />
        </div>

        <Footer />
      </div>
    </HydrationBoundary>
  );
};

export default HomePage;
