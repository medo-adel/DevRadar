// Fetches fresh LinkedIn posts via the Apify actor and writes data/linkedin.json.
// Runs in GitHub Actions with secret APIFY_TOKEN. Never hardcode a token here.
//
// Coverage design (2026-12-24): 10 keywords/category x 20 posts, period "week"
// sorted by recency, so today's posts (newest) always land first while keeping
// last-7-days depth. Snapshot capped at 100/category, newest first.
// Cost on Apify FREE tier: $0.00049/post. Measured 2026-12-24 run: 737 raw posts
// returned, usage $0.160 -> $0.510, i.e. ~$0.35/run at 15/keyword. DAILY runs at
// this size burn the $5 free credit in ~14 days. Sustainable free options:
// maxPostsPerKeyword 6 daily (~$0.15/day, ~$4.4/month) or 15 every other day.
// Decide before enabling the daily schedule; watch /v2/users/me/limits.
import { writeFile, mkdir } from "node:fs/promises";

const token = process.env.APIFY_TOKEN;
if (!token) {
  console.error("APIFY_TOKEN secret is missing. Add it in repo Settings > Secrets and variables > Actions. Existing data/linkedin.json left untouched.");
  process.exit(1);
}

export const CATEGORIES = {
  dotnet: [".NET", "ASP.NET Core", "C#", "#dotnet", "#aspnetcore", "#csharp", "Blazor", ".NET developer", "ASP.NET Core project", "Entity Framework Core"],
  angular: ["Angular", "#angular", "Angular developer", "Angular project", "#angulardeveloper", "Angular signals", "TypeScript Angular", "Angular tutorial", "مطور Angular", "مشروع Angular"],
  python: ["Python", "#python", "Python developer", "Python project", "#pythondeveloper", "Django", "FastAPI", "Python tutorial", "مطور Python", "مشروع Python"],
  cv: ["computer vision", "#computervision", "OpenCV", "computer vision project", "YOLO", "object detection", "face recognition", "#opencv", "الرؤية الحاسوبية", "مشروع تخرج ذكاء اصطناعي"],
  se: ["software engineering", "#softwareengineering", "software developer", "graduation project software", "مشروع تخرج", "software architecture", "clean architecture", "system design", "#softwaredeveloper", "مهندس برمجيات"],
};
const ACTOR = "monkey.d.scraping~linkedin-post-search-scraper";
const MAX_PER_KEYWORD = 15;
const SNAPSHOT_CAP = 100;

async function fetchCategory(keywords) {
  const res = await fetch(
    `https://api.apify.com/v2/acts/${ACTOR}/run-sync-get-dataset-items?timeout=300`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        keywords, maxPostsPerKeyword: MAX_PER_KEYWORD, country: "any", sortBy: "recent",
        period: "week", exactMatch: false, includeComments: false,
      }),
    });
  if (!res.ok) throw new Error(`Apify HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const posts = await res.json();
  const byUrl = new Map();
  for (const p of posts) if (p.postUrl && !byUrl.has(p.postUrl)) byUrl.set(p.postUrl, p);
  return [...byUrl.values()]
    .sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt))
    .slice(0, SNAPSHOT_CAP)
    .map((p) => ({
      postUrl: p.postUrl,
      // Keep enough text for GitHub/demo link detection in app.js.
      text: (p.text || "").slice(0, 900),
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
