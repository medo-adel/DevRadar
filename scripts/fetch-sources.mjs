// Pre-fetches GitHub / DEV.to / Hacker News / RSS-feed snapshots into data/*.json so site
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


/* ---------- RSS / Atom feeds (5th source, free, no key) ----------
   Curated official blogs + Mastodon tag feeds per category. Every URL was
   verified live 2026-12-24; dead ones found then: angulararchitects.io/rss.xml
   (404, /feed/ works), infoq.com/architecture-design/feed/ (404,
   feed.infoq.com/architecture-design works), hachyderm.io/tags/systemdesign.rss
   (200 but empty -> mastodon.social/tags/softwareengineering.rss instead).
   A single dead feed never kills the source: it is logged and skipped. */
const FEEDS = {
  dotnet: [
    ["Microsoft .NET Blog", "https://devblogs.microsoft.com/dotnet/feed/"],
    ["Andrew Lock", "https://andrewlock.net/rss.xml"],
    ["Khalid Abuhakmeh", "https://khalidabuhakmeh.com/feed.xml"],
    ["Mastodon #dotnet", "https://mastodon.social/tags/dotnet.rss"],
  ],
  angular: [
    ["Angular Blog", "https://blog.angular.dev/feed"],
    ["Angular Architects", "https://www.angulararchitects.io/feed/"],
    ["Mastodon #angular", "https://mastodon.social/tags/angular.rss"],
  ],
  python: [
    ["Python Insider", "https://blog.python.org/feeds/posts/default"],
    ["Real Python", "https://realpython.com/atom.xml"],
    ["FastAPI releases", "https://github.com/fastapi/fastapi/releases.atom"],
    ["Django weblog", "https://www.djangoproject.com/rss/weblog/"],
    ["Mastodon #python", "https://mastodon.social/tags/python.rss"],
  ],
  cv: [
    ["PyImageSearch", "https://pyimagesearch.com/feed/"],
    ["OpenCV", "https://opencv.org/feed/"],
    ["Hugging Face Blog", "https://huggingface.co/blog/feed.xml"],
    ["Mastodon #computervision", "https://mastodon.social/tags/computervision.rss"],
  ],
  se: [
    ["Martin Fowler", "https://martinfowler.com/feed.atom"],
    ["ByteByteGo", "https://blog.bytebytego.com/feed"],
    ["InfoQ Architecture", "https://feed.infoq.com/architecture-design"],
    ["Mastodon #softwareengineering", "https://mastodon.social/tags/softwareengineering.rss"],
  ],
};
const FEED_MAX_AGE_DAYS = 30;   // aligns with the site's widest date filter
const FEED_CAP_PER_CATEGORY = 60;

function decodeEntities(s) {
  return String(s || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}
function stripTags(s) {
  return decodeEntities(decodeEntities(s).replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ").trim();
}
function tagText(block, names) {
  for (const name of names) {
    const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i"));
    if (m && stripTags(m[1])) return stripTags(m[1]);
  }
  return "";
}
function parseFeed(xml, feedName, catId) {
  const blocks = xml.match(/<(?:item|entry)(?:\s[^>]*)?>[\s\S]*?<\/(?:item|entry)>/gi) || [];
  const out = [];
  for (const block of blocks.slice(0, 25)) {
    // Atom link is an attribute; RSS link is element text.
    let url = tagText(block, ["link"]);
    if (!url) {
      const links = [...block.matchAll(/<link[^>]*href="([^"]+)"[^>]*>/gi)].map((m) => m[0]);
      const alt = links.find((l) => /rel="alternate"/i.test(l)) || links.find((l) => !/rel="self"/i.test(l)) || links[0];
      url = alt ? decodeEntities(alt.match(/href="([^"]+)"/i)[1]) : "";
    }
    if (!/^https?:\/\//i.test(url)) continue;
    const dateRaw = tagText(block, ["pubDate", "published", "updated", "dc:date", "atom:updated"]);
    const ts = Date.parse(dateRaw);
    if (!Number.isFinite(ts)) continue;
    if (Date.now() - ts > FEED_MAX_AGE_DAYS * 86400000) continue;
    const text = tagText(block, ["description", "summary", "content:encoded", "content"]).slice(0, 700);
    let title = tagText(block, ["title"]);
    if (!title) title = text.slice(0, 140) || feedName;   // Mastodon items have no title
    const author = tagText(block, ["dc:creator", "creator"]) ||
      stripTags((block.match(/<author(?:\s[^>]*)?>[\s\S]*?<name(?:\s[^>]*)?>([\s\S]*?)<\/name>/i) || [])[1] || "") ||
      tagText(block, ["author"]) || feedName;
    const tags = [...block.matchAll(/<category(?:\s[^>]*)?>([\s\S]*?)<\/category>/gi)]
      .map((m) => stripTags(m[1])).filter(Boolean).slice(0, 8);
    out.push({
      id: `feed:${url}`, source: "feeds", category: catId,
      title: title.slice(0, 200), text,
      url, author, authorUrl: "",
      dateISO: new Date(ts).toISOString(), engagement: 0,
      engagementLabel: `📡 RSS · ${feedName}`,
      tags,
    });
  }
  return out;
}
async function fetchFeeds() {
  const categories = {};
  for (const [catId, feeds] of Object.entries(FEEDS)) {
    const byId = new Map();
    for (const [name, url] of feeds) {
      try {
        const res = await fetch(url, {
          headers: { Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml", "User-Agent": "DevRadar-snapshot" },
          signal: AbortSignal.timeout(30000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const items = parseFeed(await res.text(), name, catId);
        for (const it of items) if (!byId.has(it.id)) byId.set(it.id, it);
        console.log(`feeds/${catId}/${name}: ${items.length} items (<=${FEED_MAX_AGE_DAYS}d)`);
      } catch (e) {
        console.warn(`WARNING: feed ${name} (${url}) failed, skipped: ${e.message}`);
      }
    }
    categories[catId] = [...byId.values()]
      .sort((a, b) => Date.parse(b.dateISO) - Date.parse(a.dateISO))
      .slice(0, FEED_CAP_PER_CATEGORY);
    console.log(`feeds/${catId}: ${categories[catId].length} items kept`);
  }
  return categories;
}

const SOURCES = [
  ["github", "data/github.json", fetchGitHub],
  ["devto", "data/devto.json", fetchDevTo],
  ["hn", "data/hackernews.json", fetchHN],
  ["feeds", "data/feeds.json", fetchFeeds],
];

await mkdir("data", { recursive: true });
let updated = 0;
const only = process.argv[2];
for (const [name, path, fn] of SOURCES.filter(([n]) => !only || n === only)) {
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
console.log(`Done: ${updated} snapshot(s) updated.`);
