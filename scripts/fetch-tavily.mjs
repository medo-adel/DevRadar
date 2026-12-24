// Tavily LinkedIn coverage layer (Option B, approved 2026-12-24): free search
// index results for linkedin.com/posts, merged INTO data/linkedin.json under
// the Apify posts (Apify wins on duplicates — fuller text + real engagement).
// Tavily free Researcher plan: 1,000 credits/month, no card; basic search =
// 1 credit. This script runs 2 queries/category = 10 credits/run, so daily
// runs use ~300/month. Auth order: TAVILY_API_KEY env (GitHub Actions secret)
// -> Muse Secure Vault helper custom.tavily if present (Mohamed's key, added
// 2026-12-24; this is what Muse's daily fetch uses) -> keyless mode
// (X-Tavily-Access-Mode: keyless, verified working 2026-12-24). Never
// hardcode a key.
//
// Honest limits: snippets (not full text), no likes/comments (labelled
// engagementAvailable:false, shown as «من فهرس البحث»), index can lag hours.
// Exact post date is decoded from the LinkedIn activity id (Snowflake).
import { readFile, writeFile, mkdir, access } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { homedir } from "node:os";
const execFileAsync = promisify(execFile);
const VAULT_HELPER = `${homedir()}/workspace/custom-connectors/custom.tavily/bin/tavily_api.py`;
let vaultHelperAvailable = null;
async function useVaultHelper() {
  if (vaultHelperAvailable === null) {
    try { await access(VAULT_HELPER); vaultHelperAvailable = true; }
    catch { vaultHelperAvailable = false; }
  }
  return vaultHelperAvailable;
}

const QUERIES = {
  dotnet: ['"ASP.NET Core" OR "#dotnet" OR Blazor OR "Entity Framework"', '"C#" OR ".NET developer" OR "ASP.NET Core project"'],
  angular: ['"Angular" OR "#angular" OR "Angular signals"', '"Angular developer" OR "Angular project" OR "TypeScript Angular"'],
  python: ['"Python" OR "#python" OR FastAPI OR Django', '"Python developer" OR "Python project" OR "Python tutorial"'],
  cv: ['"computer vision" OR "#computervision" OR OpenCV OR YOLO', '"object detection" OR "face recognition" OR "computer vision project"'],
  se: ['"software engineering" OR "#softwareengineering" OR "system design"', '"software architecture" OR "clean architecture" OR "graduation project" software'],
};
// Category relevance filter — kills ".NET" noise (net profit, FDI inflows...).
const RELEVANCE = {
  dotnet: /(\.net\b|asp\.net|dotnet|csharp|\bc#|blazor|ef\s?core|entity framework|maui|nuget)/i,
  angular: /(angular|ngrx|rxjs|@angular)/i,
  python: /(python|django|fastapi|flask|pydantic|pytest|pandas|numpy)/i,
  cv: /(computer vision|opencv|yolo|object detection|image recognition|face recognition|segmentation|الرؤية الحاسوبية)/i,
  se: /(software engineer|software engineering|system design|clean architecture|software architecture|microservices|distributed systems|مشروع تخرج|مهندس برمجيات)/i,
};
const CAP_PER_CATEGORY = 100;
const MAX_AGE_DAYS = 7;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Exact UTC timestamp embedded in LinkedIn 64-bit Snowflake activity IDs.
export function extractLinkedInTimestamp(url) {
  const m = String(url || "").match(/activity-(\d{18,20})/);
  if (!m) return null;
  try {
    const ms = Number(BigInt(m[1]) >> 22n);
    if (ms < 1400000000000 || ms > Date.now() + 86400000) return null;
    return new Date(ms).toISOString();
  } catch { return null; }
}
// Strip tracking params & regional subdomains for reliable dedupe vs Apify.
export function canonicalizeLinkedInUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    u.hostname = u.hostname.replace(/^[a-z]{2}\.linkedin\.com$/i, "www.linkedin.com");
    u.search = "";
    u.hash = "";
    return u.toString().replace(/\/+$/, "");
  } catch { return String(rawUrl || ""); }
}
function authorFromPostUrl(url) {
  const m = String(url || "").match(/linkedin\.com\/posts\/([a-z0-9-]+)_/i);
  if (!m) return { authorName: "", authorUrl: "" };
  const slug = m[1];
  return {
    authorName: slug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
    authorUrl: `https://www.linkedin.com/in/${slug}`,
  };
}

async function tavilySearch(query) {
  const body = {
    query, include_domains: ["linkedin.com"], time_range: "week",
    max_results: 20, search_depth: "basic",
  };
  const key = process.env.TAVILY_API_KEY;
  if (!key && await useVaultHelper()) {
    // Authenticated via Secure Vault surrogate; key never appears here.
    const { stdout } = await execFileAsync("python3", [VAULT_HELPER, JSON.stringify(body)], { timeout: 90000 });
    return JSON.parse(stdout).results || [];
  }
  const headers = { "Content-Type": "application/json" };
  if (key) headers.Authorization = `Bearer ${key}`;
  else headers["X-Tavily-Access-Mode"] = "keyless";
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch("https://api.tavily.com/search", {
      method: "POST", headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    });
    if (res.ok) return (await res.json()).results || [];
    if ((res.status === 429 || res.status >= 500) && attempt < 3) {
      console.warn(`tavily: HTTP ${res.status}, retry ${attempt}/3`);
      await sleep(3000 * attempt);
      continue;
    }
    throw new Error(`Tavily HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  return [];
}

async function fetchCategory(catId) {
  const found = [];
  for (const q of QUERIES[catId]) {
    const results = await tavilySearch(q);
    for (const r of results) {
      const url = canonicalizeLinkedInUrl(r.url || "");
      if (!/linkedin\.com\/posts\//i.test(url)) continue;      // drop /jobs/ etc.
      const hay = `${r.title || ""} ${r.content || ""} ${url}`;
      if (!RELEVANCE[catId].test(hay)) continue;               // relevance/noise filter
      const postedAt = extractLinkedInTimestamp(url);
      if (!postedAt) continue;
      if (Date.now() - Date.parse(postedAt) > MAX_AGE_DAYS * 86400000) continue;
      const { authorName, authorUrl } = authorFromPostUrl(url);
      found.push({
        postUrl: url,
        text: (r.content || "").slice(0, 900),
        authorName, authorUrl, postedAt,
        reactionsCount: 0, commentsCount: 0,
        hashtags: [], searchKeyword: "tavily", hasVideo: false,
        engagementAvailable: false, sourceProvider: "tavily",
      });
    }
    await sleep(300);
  }
  const byUrl = new Map();
  for (const p of found) if (!byUrl.has(p.postUrl)) byUrl.set(p.postUrl, p);
  return [...byUrl.values()].sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt));
}

// Load existing snapshot (Apify posts). Missing file = start empty, Tavily-only.
let existing = { fetchedAt: null, source: "tavily-only", categories: {} };
try {
  existing = JSON.parse(await readFile("data/linkedin.json", "utf8"));
} catch { console.warn("data/linkedin.json not readable, starting from empty snapshot"); }

const seenCanonical = new Set();
for (const posts of Object.values(existing.categories || {}))
  for (const p of posts) seenCanonical.add(canonicalizeLinkedInUrl(p.postUrl));

const cairoDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" });
const todayKey = cairoDay.format(new Date());
let totalNew = 0;
for (const catId of Object.keys(QUERIES)) {
  const tavily = await fetchCategory(catId);
  const fresh = tavily.filter((p) => !seenCanonical.has(p.postUrl));
  for (const p of fresh) seenCanonical.add(p.postUrl);   // no cross-category dupes
  const merged = [...(existing.categories[catId] || []), ...fresh]
    .filter((p) => Date.now() - Date.parse(p.postedAt) <= MAX_AGE_DAYS * 86400000)
    .sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt))
    .slice(0, CAP_PER_CATEGORY);
  existing.categories[catId] = merged;
  totalNew += fresh.length;
  const today = merged.filter((p) => cairoDay.format(new Date(p.postedAt)) === todayKey).length;
  console.log(`tavily/${catId}: found ${tavily.length} relevant <=${MAX_AGE_DAYS}d, new vs Apify ${fresh.length}, merged total ${merged.length}, today(Cairo) ${today}`);
}
existing.tavilyMergedAt = new Date().toISOString();
if (!existing.fetchedAt) existing.fetchedAt = existing.tavilyMergedAt;
await mkdir("data", { recursive: true });
await writeFile("data/linkedin.json", JSON.stringify(existing, null, 1) + "\n");
console.log(`Wrote data/linkedin.json (+${totalNew} Tavily posts merged under Apify)`);
