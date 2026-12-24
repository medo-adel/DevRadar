// Pre-fetches GitHub / DEV.to / Hacker News snapshots into data/*.json so site
// visitors never hit unauthenticated GitHub Search limits (10 req/min per IP,
// easily exhausted on shared mobile-carrier NAT addresses).
// Runs hourly in GitHub Actions (GITHUB_TOKEN is provided automatically there,
// raising GitHub search to 30 req/min) and can also run locally unauthenticated.
// Never hardcode a token here — GITHUB_TOKEN comes from the environment only.
import { writeFile, mkdir } from "node:fs/promises";

const CATEGORIES = [
  { id: "dotnet", gh: "topic:dotnet language:C#", devTags: ["dotnet", "aspnetcore"], hn: "dotnet", hnTitle: /(\.net|asp\.net|c#|csharp|blazor)/i },
  { id: "angular", gh: "topic:angular language:TypeScript", devTags: ["angular"], hn: "angular", hnTitle: /angular/i },
  { id: "python", gh: "topic:python language:Python", devTags: ["python"], hn: "python", hnTitle: /python/i },
  { id: "cv", gh: "topic:computer-vision", devTags: ["computervision", "opencv"], hn: "computer vision", hnTitle: /(computer vision|opencv|object detection|image recognition)/i },
  { id: "se", gh: "topic:software-engineering", devTags: ["softwareengineering", "programming"], hn: "software engineering", hnTitle: /(software engineering|software engineer|system design|architecture)/i },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isoDaysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

// Fetch JSON with retry/backoff on 403/429, respecting Retry-After and
// GitHub's x-ratelimit-reset when present.
async function fetchJSON(url, headers = {}, label = url) {
  const maxAttempts = 6;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let res;
    try {
      res = await fetch(url, { headers: { Accept: "application/json", "User-Agent": "DevRadar-snapshot", ...headers } });
    } catch (e) {
      if (attempt === maxAttempts) throw e;
      const wait = Math.min(30000, 2000 * 2 ** (attempt - 1));
      console.warn(`${label}: network error (${e.message}), retry ${attempt}/${maxAttempts} in ${wait / 1000}s`);
      await sleep(wait);
      continue;
    }
    if (res.ok) return res.json();
    if ((res.status === 403 || res.status === 429) && attempt < maxAttempts) {
      const retryAfter = Number(res.headers.get("retry-after"));
      const reset = Number(res.headers.get("x-ratelimit-reset"));
      let wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : NaN;
      if (!Number.isFinite(wait) && Number.isFinite(reset) && reset > 0) wait = reset * 1000 - Date.now() + 1000;
      if (!Number.isFinite(wait) || wait < 1000) wait = Math.min(65000, 5000 * 2 ** (attempt - 1));
      wait = Math.min(wait, 90000);
      console.warn(`${label}: HTTP ${res.status} (rate limit?), retry ${attempt}/${maxAttempts} in ${Math.round(wait / 1000)}s`);
      await sleep(wait);
      continue;
    }
    throw new Error(`${label}: HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  throw new Error(`${label}: exhausted retries`);
}

const ghHeaders = process.env.GITHUB_TOKEN
  ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, "X-GitHub-Api-Version": "2022-11-28" }
  : {};

// Item shapes below match exactly what app.js builds from the live APIs.
async function fetchGitHub() {
  const categories = {};
  for (const cat of CATEGORIES) {
    // Two pools: top-starred new repos (30d) + freshest (3d, stars>=1) so "today" is not structurally zero.
    const pools = [
      `${cat.gh} created:>${isoDaysAgo(30)}`,
      `${cat.gh} created:>${isoDaysAgo(3)} stars:>=1`,
    ];
    const byId = new Map();
    for (const q of pools) {
      const d = await fetchJSON(
        `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=20`,
        ghHeaders, `github/${cat.id}`);
      for (const r of d.items || []) {
        const item = {
          id: `gh:${r.id}`, source: "github", category: cat.id,
          title: r.full_name, text: r.description || "",
          url: r.html_url, author: r.owner?.login || "", authorUrl: r.owner?.html_url || "",
          dateISO: r.created_at, engagement: r.stargazers_count || 0,
          engagementLabel: `⭐ ${r.stargazers_count || 0} · 🍴 ${r.forks_count || 0}${r.language ? " · " + r.language : ""}`,
          tags: r.topics || [],
        };
        if (!byId.has(item.id)) byId.set(item.id, item);
      }
      await sleep(1200); // sequential + spaced: stay well under search rate limits
    }
    categories[cat.id] = [...byId.values()];
    console.log(`github/${cat.id}: ${categories[cat.id].length} repos`);
  }
  return categories;
}

async function fetchDevTo() {
  const categories = {};
  for (const cat of CATEGORIES) {
    const byId = new Map();
    for (const tag of cat.devTags) {
      for (const suffix of [`per_page=30`, `per_page=20&top=7`]) {
        const list = await fetchJSON(`https://dev.to/api/articles?tag=${tag}&${suffix}`, {}, `devto/${cat.id}/${tag}`);
        for (const a of list) {
          const item = {
            id: `dev:${a.id}`, source: "devto", category: cat.id,
            title: a.title, text: a.description || "",
            url: a.url, author: a.user?.name || "", authorUrl: a.user?.username ? `https://dev.to/${a.user.username}` : "",
            dateISO: a.published_at, engagement: a.positive_reactions_count || 0,
            engagementLabel: `❤️ ${a.positive_reactions_count || 0} · 💬 ${a.comments_count || 0} · ${a.reading_time_minutes || "?"} دقائق قراءة`,
            tags: a.tag_list || [],
          };
          if (!byId.has(item.id)) byId.set(item.id, item);
        }
        await sleep(400);
      }
    }
    categories[cat.id] = [...byId.values()];
    console.log(`devto/${cat.id}: ${categories[cat.id].length} articles`);
  }
  return categories;
}

async function fetchHN() {
  const categories = {};
  for (const cat of CATEGORIES) {
    const d = await fetchJSON(
      `https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(cat.hn)}&tags=story&hitsPerPage=50`,
      {}, `hn/${cat.id}`);
    const byId = new Map();
    for (const h of d.hits || []) {
      if (!cat.hnTitle.test(h.title || "")) continue; // hard title filter: "dotnet" must not match "botnet"
      const item = {
        id: `hn:${h.objectID}`, source: "hn", category: cat.id,
        title: h.title, text: "",
        url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
        author: h.author || "", authorUrl: `https://news.ycombinator.com/user?id=${h.author}`,
        dateISO: h.created_at, engagement: h.points || 0,
        engagementLabel: `▲ ${h.points || 0} نقطة · 💬 ${h.num_comments || 0}`,
        tags: [],
      };
      if (!byId.has(item.id)) byId.set(item.id, item);
    }
    categories[cat.id] = [...byId.values()];
    console.log(`hn/${cat.id}: ${categories[cat.id].length} stories`);
    await sleep(300);
  }
  return categories;
}

const SOURCES = [
  ["github", "data/github.json", fetchGitHub],
  ["devto", "data/devto.json", fetchDevTo],
  ["hn", "data/hackernews.json", fetchHN],
];

await mkdir("data", { recursive: true });
let updated = 0;
for (const [name, path, fn] of SOURCES) {
  try {
    const categories = await fn();
    const total = Object.values(categories).reduce((n, l) => n + l.length, 0);
    if (!total) throw new Error("zero items fetched, keeping previous snapshot");
    const out = { fetchedAt: new Date().toISOString(), source: `${name}-snapshot`, categories };
    await writeFile(path, JSON.stringify(out, null, 1) + "\n");
    console.log(`Wrote ${path}: ${total} items`);
    updated++;
  } catch (e) {
    // Keep the previous snapshot for this source; other sources still update.
    console.error(`WARNING: ${name} snapshot failed, previous file left untouched: ${e.message}`);
  }
}
if (!updated) {
  console.error("All sources failed; no snapshot updated.");
  process.exit(1);
}
console.log(`Done: ${updated}/${SOURCES.length} snapshots updated.`);
