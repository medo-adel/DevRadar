// Fetches fresh LinkedIn posts via the Apify actor and writes data/linkedin.json.
// Runs in GitHub Actions with secret APIFY_TOKEN. Never hardcode a token here.
import { writeFile, mkdir } from "node:fs/promises";

const token = process.env.APIFY_TOKEN;
if (!token) {
  console.error("APIFY_TOKEN secret is missing. Add it in repo Settings > Secrets and variables > Actions. Existing data/linkedin.json left untouched.");
  process.exit(1);
}

const CATEGORIES = {
  dotnet: ["ASP.NET Core project", ".NET project", "#dotnet"],
  angular: ["Angular project", "#angular", "Angular developer"],
  python: ["Python project", "#python", "Python developer"],
  cv: ["computer vision project", "#computervision", "OpenCV project"],
  se: ["software engineering project", "graduation project software", "#softwareengineering"],
};
const ACTOR = "monkey.d.scraping~linkedin-post-search-scraper";

async function fetchCategory(keywords) {
  const res = await fetch(
    `https://api.apify.com/v2/acts/${ACTOR}/run-sync-get-dataset-items?timeout=240`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        keywords, maxPostsPerKeyword: 20, country: "any", sortBy: "recent",
        period: "week", exactMatch: false, includeComments: false,
      }),
    });
  if (!res.ok) throw new Error(`Apify HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const posts = await res.json();
  const byUrl = new Map();
  for (const p of posts) if (p.postUrl && !byUrl.has(p.postUrl)) byUrl.set(p.postUrl, p);
  return [...byUrl.values()]
    .sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt))
    .slice(0, 25)
    .map((p) => ({
      postUrl: p.postUrl,
      text: (p.text || "").slice(0, 600),
      authorName: p.authorName || "",
      authorUrl: p.authorUrl || "",
      postedAt: p.postedAt,
      reactionsCount: p.reactionsCount || 0,
      commentsCount: p.commentsCount || 0,
      hashtags: p.hashtags || [],
      searchKeyword: p.searchKeyword || "",
      hasVideo: !!p.hasVideo,
    }));
}

// All 5 categories in parallel.
const entries = await Promise.all(
  Object.entries(CATEGORIES).map(async ([cat, kws]) => {
    const posts = await fetchCategory(kws);
    console.log(cat, posts.length, "posts, newest", posts[0]?.postedAt || "-");
    return [cat, posts];
  }));

const out = {
  fetchedAt: new Date().toISOString(),
  source: "apify-github-actions",
  categories: Object.fromEntries(entries),
};
await mkdir("data", { recursive: true });
await writeFile("data/linkedin.json", JSON.stringify(out, null, 1) + "\n");
console.log("Wrote data/linkedin.json");
