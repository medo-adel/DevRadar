"use strict";
/* DevRadar — static tech radar. On load it reads pre-fetched snapshots
   (data/github.json, data/devto.json, data/hackernews.json, refreshed hourly
   by GitHub Actions; data/linkedin.json refreshed daily via Apify) so visitors
   never hit unauthenticated GitHub Search limits (10 req/min per IP, painful
   on shared mobile-carrier NAT). The refresh button still tries the live
   free APIs, with spaced sequential GitHub queries and graceful fallback to
   the snapshot on 403/429. No token is ever embedded in this code. */

const CATEGORIES = [
  { id: "dotnet", label: ".NET", gh: "topic:dotnet language:C#", ghAlt: "topic:aspnetcore", devTags: ["dotnet", "aspnetcore"], hn: "dotnet", hnTitle: /(\.net|asp\.net|c#|csharp|blazor)/i },
  { id: "angular", label: "Angular", gh: "topic:angular language:TypeScript", ghAlt: "angular language:TypeScript", devTags: ["angular"], hn: "angular", hnTitle: /angular/i },
  { id: "python", label: "Python", gh: "topic:python language:Python", ghAlt: "python language:Python", devTags: ["python"], hn: "python", hnTitle: /python/i },
  { id: "cv", label: "Computer Vision", gh: "topic:computer-vision", ghAlt: "topic:opencv", devTags: ["computervision", "opencv"], hn: "computer vision", hnTitle: /(computer vision|opencv|object detection|image recognition)/i },
  { id: "se", label: "Software Engineering", gh: "topic:software-engineering", ghAlt: "topic:system-design", devTags: ["softwareengineering", "programming"], hn: "software engineering", hnTitle: /(software engineering|software engineer|system design|architecture)/i },
];
const SOURCES = [
  { id: "linkedin", label: "LinkedIn" },
  { id: "github", label: "GitHub" },
  { id: "devto", label: "DEV.to" },
  { id: "hn", label: "Hacker News" },
];
const TYPES = [
  { id: "project", label: "مشروع" },
  { id: "github", label: "رابط GitHub" },
  { id: "demo", label: "Demo حي" },
  { id: "tutorial", label: "شرح/Tutorial" },
  { id: "article", label: "مقال" },
  { id: "video", label: "فيديو" },
  { id: "job", label: "إعلان وظيفة" },
  { id: "arabic", label: "عربي" },
  { id: "english", label: "English" },
];
const CACHE_KEY = "devradar.cache.v1";
const MARKS_KEY = "devradar.marks.v1";
const SEEN_KEY = "devradar.seen.v1";
const CACHE_TTL_MS = 30 * 60 * 1000;

let items = [];               // all normalized items
let sourceState = {};         // source -> {fetchedAt, error, note}
let marks = loadJSON(MARKS_KEY, {});   // id -> {saved,read,hidden,tags:[]}
let seen = new Set(loadJSON(SEEN_KEY, []));
let lastHidden = null;
const filters = {
  sources: new Set(), categories: new Set(), types: new Set(),
  date: "all", search: "", minEngagement: 0, sort: "score",
  onlyNew: false, onlySaved: false, onlyUnread: false, showJobs: false,
};

function loadJSON(k, dflt) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : dflt; } catch { return dflt; } }
function saveJSON(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* quota */ } }
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* ---------- Cairo dates ---------- */
function cairoDayKey(d) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
function ageDays(iso) {
  const today = cairoDayKey(new Date());
  const day = cairoDayKey(new Date(iso));
  return Math.round((Date.parse(today) - Date.parse(day)) / 86400000);
}
function ageLabel(iso) {
  const d = ageDays(iso);
  if (d <= 0) return "النهاردة";
  if (d === 1) return "امبارح";
  if (d === 2) return "من يومين";
  return `من ${d} يوم`;
}
function cairoDateTime(iso) {
  return new Intl.DateTimeFormat("ar-EG", { timeZone: "Africa/Cairo", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(iso));
}

/* ---------- classification ---------- */
const JOB_RE = /(hiring|we are hiring|job opening|vacancy|apply now|send your cv|مطلوب|وظيفة شاغرة|فرصة عمل|قدّم الآن|ابعت الـ?cv)/i;
const PROJECT_RE = /(graduation project|my project|built|developed|launched|open[- ]source|مشروع تخرج|مشروعي|طورت|بنيت|أطلقت)/i;
const TUTORIAL_RE = /(tutorial|how to|guide|step by step|شرح|دليل|خطوة بخطوة|تعلم)/i;
function classify(it) {
  const hay = `${it.title} ${it.text} ${(it.tags || []).join(" ")}`;
  const types = [];
  const evidence = {};
  const add = (t, why) => { types.push(t); evidence[t] = why; };
  if (it.source === "github") { add("project", "ريبو GitHub"); add("github", "رابط الريبو نفسه"); }
  if (/github\.com\//i.test(hay) && it.source !== "github") add("github", "رابط github.com في النص");
  if (PROJECT_RE.test(hay) && !types.includes("project")) add("project", "كلمات مشروع/بناء في النص");
  if (/(live demo|demo:|try it|vercel\.app|netlify\.app|github\.io|رابط التجربة|جربه)/i.test(hay)) add("demo", "رابط/ذكر Demo");
  if (TUTORIAL_RE.test(hay)) add("tutorial", "عنوان/نص شرح");
  if (it.source === "devto" || it.source === "hn") add("article", it.source === "devto" ? "مقال DEV.to" : "نقاش/مقال Hacker News");
  if (it.hasVideo || /(youtube\.com|youtu\.be|فيديو)/i.test(hay)) add("video", "فيديو مذكور/مرفق");
  if (JOB_RE.test(hay)) add("job", "كلمات توظيف في النص");
  const arabicChars = (hay.match(/[\u0600-\u06FF]/g) || []).length;
  add(arabicChars > 20 ? "arabic" : "english", arabicChars > 20 ? "نص عربي" : "نص إنجليزي");
  it.types = types; it.evidence = evidence;
  it.isJob = types.includes("job");
  return it;
}
function scoreItem(it, maxEngBySource) {
  const ageH = Math.max(0, (Date.now() - Date.parse(it.dateISO)) / 3600000);
  const recency = 60 * Math.exp(-ageH / 96);                    // decays over ~4 days
  const maxE = Math.max(1, maxEngBySource[it.source] || 1);
  const engagement = 40 * (Math.log1p(it.engagement) / Math.log1p(maxE));
  it.score = Math.round(recency + engagement);
  it.scoreWhy = `حداثة ${Math.round(recency)}/60 + تفاعل ${Math.round(engagement)}/40 (${it.engagementLabel})`;
  return it;
}
function finalize(list) {
  const maxE = {};
  for (const it of list) maxE[it.source] = Math.max(maxE[it.source] || 0, it.engagement);
  const byId = new Map();
  for (const it of list) { classify(it); scoreItem(it, maxE); if (!byId.has(it.id)) byId.set(it.id, it); }
  return [...byId.values()];
}

/* ---------- fetchers ---------- */
async function fetchJSON(url) {
  const r = await fetch(url, { headers: { Accept: "application/json" } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
const isoDaysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const GITHUB_RATE_LIMIT_MSG = "وصلنا لحد GitHub المؤقت، عارضين آخر بيانات محفوظة";

async function fetchGitHub() {
  const out = [];
  let firstQuery = true;
  for (const cat of CATEGORIES) {
    // Two pools: top-starred new repos (30d) + freshest (3d, stars>=1) so "today" is not structurally zero.
    const pools = [
      `${cat.gh} created:>${isoDaysAgo(30)}`,
      `${cat.gh} created:>${isoDaysAgo(3)} stars:>=1`,
    ];
    for (const q of pools) {
      // Sequential + spaced: unauthenticated GitHub search allows only
      // 10 req/min per IP, and one refresh needs 10 searches.
      if (!firstQuery) await sleep(1200);
      firstQuery = false;
      let d;
      try {
        d = await fetchJSON(`https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=20`);
      } catch (e) {
        // Stop gracefully on rate limit; caller keeps snapshot data.
        if (/HTTP (403|429)/.test(e.message)) throw new Error(GITHUB_RATE_LIMIT_MSG);
        throw e;
      }
      for (const r of d.items || []) {
        out.push({
          id: `gh:${r.id}`, source: "github", category: cat.id,
          title: r.full_name, text: r.description || "",
          url: r.html_url, author: r.owner?.login || "", authorUrl: r.owner?.html_url || "",
          dateISO: r.created_at, engagement: r.stargazers_count || 0,
          engagementLabel: `⭐ ${r.stargazers_count || 0} · 🍴 ${r.forks_count || 0}${r.language ? " · " + r.language : ""}`,
          tags: r.topics || [],
        });
      }
    }
  }
  return out;
}
async function fetchDevTo() {
  const out = [];
  const jobs = [];
  for (const cat of CATEGORIES) {
    for (const tag of cat.devTags) {
      jobs.push(fetchJSON(`https://dev.to/api/articles?tag=${tag}&per_page=30`).then((list) => ({ cat, list })));
      jobs.push(fetchJSON(`https://dev.to/api/articles?tag=${tag}&per_page=20&top=7`).then((list) => ({ cat, list })));
    }
  }
  const results = await Promise.allSettled(jobs);
  let ok = 0;
  for (const res of results) {
    if (res.status !== "fulfilled") continue;
    ok++;
    const { cat, list } = res.value;
    for (const a of list) {
      out.push({
        id: `dev:${a.id}`, source: "devto", category: cat.id,
        title: a.title, text: a.description || "",
        url: a.url, author: a.user?.name || "", authorUrl: a.user?.username ? `https://dev.to/${a.user.username}` : "",
        dateISO: a.published_at, engagement: a.positive_reactions_count || 0,
        engagementLabel: `❤️ ${a.positive_reactions_count || 0} · 💬 ${a.comments_count || 0} · ${a.reading_time_minutes || "?"} دقائق قراءة`,
        tags: a.tag_list || [],
      });
    }
  }
  if (!ok) throw new Error("كل طلبات DEV.to فشلت");
  return out;
}
async function fetchHN() {
  const out = [];
  const results = await Promise.allSettled(CATEGORIES.map((cat) =>
    fetchJSON(`https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(cat.hn)}&tags=story&hitsPerPage=50`)
      .then((d) => ({ cat, hits: d.hits || [] }))));
  let ok = 0;
  for (const res of results) {
    if (res.status !== "fulfilled") continue;
    ok++;
    const { cat, hits } = res.value;
    for (const h of hits) {
      if (!cat.hnTitle.test(h.title || "")) continue;   // hard title filter: "dotnet" must not match "botnet"
      out.push({
        id: `hn:${h.objectID}`, source: "hn", category: cat.id,
        title: h.title, text: "",
        url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
        author: h.author || "", authorUrl: `https://news.ycombinator.com/user?id=${h.author}`,
        dateISO: h.created_at, engagement: h.points || 0,
        engagementLabel: `▲ ${h.points || 0} نقطة · 💬 ${h.num_comments || 0}`,
        tags: [],
      });
    }
  }
  if (!ok) throw new Error("كل طلبات Hacker News فشلت");
  return out;
}
async function fetchLinkedIn() {
  const d = await fetchJSON("data/linkedin.json");
  const out = [];
  for (const [catId, posts] of Object.entries(d.categories || {})) {
    for (const p of posts) {
      const firstLine = (p.text || "").split("\n").map((s) => s.trim()).filter(Boolean)[0] || "بوست LinkedIn";
      out.push({
        id: `li:${p.postUrl}`, source: "linkedin", category: catId,
        title: firstLine.slice(0, 140), text: p.text || "",
        url: p.postUrl, author: p.authorName || "", authorUrl: p.authorUrl || "",
        dateISO: p.postedAt, engagement: (p.reactionsCount || 0) + (p.commentsCount || 0),
        engagementLabel: `👍 ${p.reactionsCount || 0} · 💬 ${p.commentsCount || 0}`,
        tags: p.hashtags || [], hasVideo: !!p.hasVideo,
      });
    }
  }
  return { items: out, fetchedAt: d.fetchedAt || null };
}

/* ---------- load / refresh ---------- */
const SNAPSHOT_FILES = {
  github: "data/github.json",
  devto: "data/devto.json",
  hn: "data/hackernews.json",
};
const LIVE_SOURCES = ["github", "devto", "hn"];

async function fetchSnapshot(src) {
  const d = await fetchJSON(SNAPSHOT_FILES[src]);
  const list = Object.values(d.categories || {}).flat();
  if (!list.length) throw new Error("لقطة فاضية");
  return { items: list, fetchedAt: d.fetchedAt || null };
}
function friendlyError(src, e) {
  const msg = String(e?.message || e || "فشل الجلب");
  if (src === "github" && /HTTP (403|429)/.test(msg)) return GITHUB_RATE_LIMIT_MSG;
  if (msg === GITHUB_RATE_LIMIT_MSG) return msg;
  return `تعذر التحديث المباشر (${msg})، عارضين آخر بيانات محفوظة`;
}

async function loadAll(force) {
  const btn = $("#refreshBtn");
  btn.disabled = true; btn.textContent = "⏳ بيحدّث…";
  const cache = loadJSON(CACHE_KEY, null);
  const cacheFresh = cache && Date.now() - cache.at < CACHE_TTL_MS;
  const cacheItems = (src) => (cache?.items || []).filter((i) => i.source === src);

  // Snapshots first: instant load, no rate limits. They are also the fallback
  // whenever a live refresh fails (e.g. GitHub 403 on shared mobile IPs).
  const snapSettled = await Promise.allSettled(LIVE_SOURCES.map((src) =>
    fetchSnapshot(src).then((v) => [src, v])));
  const snapshots = {};
  for (const res of snapSettled) if (res.status === "fulfilled") snapshots[res.value[0]] = res.value[1];

  let live = [];
  if (!force) {
    for (const src of LIVE_SOURCES) {
      if (cacheFresh && cacheItems(src).length) {
        live.push(...cacheItems(src));
        sourceState[src] = (cache.sourceState || {})[src] || { fetchedAt: new Date(cache.at).toISOString(), error: null };
      } else if (snapshots[src]) {
        live.push(...snapshots[src].items);
        sourceState[src] = { fetchedAt: snapshots[src].fetchedAt, error: null, snapshot: true };
      } else if (cacheItems(src).length) {
        live.push(...cacheItems(src));
        sourceState[src] = { fetchedAt: new Date(cache.at).toISOString(), error: friendlyError(src, new Error("اللقطة مش متاحة")) };
      } else {
        sourceState[src] = { fetchedAt: null, error: friendlyError(src, new Error("مفيش بيانات محفوظة")), snapshot: true };
      }
    }
    $("#statusLine").textContent = cacheFresh
      ? `بيانات محفوظة من ${cairoDateTime(new Date(cache.at).toISOString())} — دوس «حدّث المصادر» للجديد.`
      : "اتحملت آخر لقطات محفوظة (بتتحدث كل ساعة) — دوس «حدّث المصادر» لو عايز لايف دلوقتي.";
  } else {
    $("#statusLine").textContent = "بيجيب أحدث البيانات لايف من GitHub وDEV.to وHacker News…";
    const settled = await Promise.allSettled([
      fetchGitHub().then((v) => ["github", v]),
      fetchDevTo().then((v) => ["devto", v]),
      fetchHN().then((v) => ["hn", v]),
    ]);
    const now = new Date().toISOString();
    const failed = [];
    LIVE_SOURCES.forEach((src, i) => {
      const res = settled[i];
      if (res.status === "fulfilled") {
        live.push(...res.value[1]);
        sourceState[src] = { fetchedAt: now, error: null };
      } else {
        failed.push(src);
        const fallback = snapshots[src]?.items?.length ? snapshots[src].items : cacheItems(src);
        live.push(...fallback);
        sourceState[src] = {
          fetchedAt: snapshots[src]?.fetchedAt || (cache ? new Date(cache.at).toISOString() : now),
          error: friendlyError(src, res.reason),
          snapshot: !!snapshots[src],
        };
      }
    });
    saveJSON(CACHE_KEY, { at: Date.now(), items: live, sourceState });
    $("#statusLine").textContent = failed.length
      ? `اتحدثت المصادر، بس ${failed.map((s) => SOURCES.find((x) => x.id === s)?.label || s).join("، ")} ما اتحدثش لايف — معروض آخر بيانات محفوظة له.`
      : "اتحدثت كل المصادر بنجاح ✅";
  }
  try {
    const li = await fetchLinkedIn();
    sourceState.linkedin = { fetchedAt: li.fetchedAt, error: null, snapshot: true };
    items = finalize([...live, ...li.items]);
  } catch (e) {
    sourceState.linkedin = { fetchedAt: null, error: "ملف data/linkedin.json مش متاح: " + e.message, snapshot: true };
    items = finalize(live);
  }
  // mark new vs seen (first ever load: nothing is "new")
  const firstLoad = seen.size === 0;
  for (const it of items) it.isNew = !firstLoad && !seen.has(it.id);
  for (const it of items) seen.add(it.id);
  saveJSON(SEEN_KEY, [...seen].slice(-5000));
  btn.disabled = false; btn.textContent = "↻ حدّث المصادر";
  render();
}

/* ---------- filtering with dynamic counts ---------- */
function passes(it, ignoreDim) {
  const m = marks[it.id] || {};
  if (m.hidden && ignoreDim !== "hidden") return false;
  if (!filters.showJobs && it.isJob && ignoreDim !== "jobs") return false;
  if (ignoreDim !== "sources" && filters.sources.size && !filters.sources.has(it.source)) return false;
  if (ignoreDim !== "categories" && filters.categories.size && !filters.categories.has(it.category)) return false;
  if (ignoreDim !== "types" && filters.types.size && ![...filters.types].some((t) => it.types.includes(t))) return false;
  if (ignoreDim !== "date" && filters.date !== "all") {
    const d = ageDays(it.dateISO);
    if (filters.date === "today" && d !== 0) return false;
    if (filters.date === "7d" && d > 7) return false;
    if (filters.date === "30d" && d > 30) return false;
  }
  if (ignoreDim !== "search" && filters.search) {
    const q = filters.search.toLowerCase();
    const hay = `${it.title} ${it.text} ${it.author} ${(it.tags || []).join(" ")}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  if (it.engagement < filters.minEngagement) return false;
  if (filters.onlyNew && !it.isNew) return false;
  if (filters.onlySaved && !m.saved) return false;
  if (filters.onlyUnread && m.read) return false;
  return true;
}
const countWhere = (dim, pred) => items.filter((it) => passes(it, dim) && pred(it)).length;
function filtered() {
  const list = items.filter((it) => passes(it, null));
  const by = {
    score: (a, b) => b.score - a.score || Date.parse(b.dateISO) - Date.parse(a.dateISO),
    newest: (a, b) => Date.parse(b.dateISO) - Date.parse(a.dateISO),
    engagement: (a, b) => b.engagement - a.engagement || Date.parse(b.dateISO) - Date.parse(a.dateISO),
  }[filters.sort];
  return list.sort(by);
}

/* ---------- rendering ---------- */
function chipRow(el, defs, activeSet, dim, predOf) {
  el.innerHTML = "";
  for (const def of defs) {
    const n = countWhere(dim, predOf(def));
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chip" + (activeSet.has(def.id) ? " on" : "") + (n === 0 && !activeSet.has(def.id) ? " zero" : "");
    b.innerHTML = `${esc(def.label)}<span class="n">${n}</span>`;
    b.onclick = () => { activeSet.has(def.id) ? activeSet.delete(def.id) : activeSet.add(def.id); render(); };
    el.appendChild(b);
  }
}
function renderChips() {
  chipRow($("#sourceChips"), SOURCES, filters.sources, "sources", (d) => (it) => it.source === d.id);
  chipRow($("#categoryChips"), CATEGORIES, filters.categories, "categories", (d) => (it) => it.category === d.id);
  chipRow($("#typeChips"), TYPES, filters.types, "types", (d) => (it) => it.types.includes(d.id));
  const dateDefs = [
    { id: "all", label: "كل التواريخ" }, { id: "today", label: "النهاردة" },
    { id: "7d", label: "آخر 7 أيام" }, { id: "30d", label: "آخر 30 يوم" },
  ];
  const el = $("#dateChips"); el.innerHTML = "";
  for (const def of dateDefs) {
    const n = countWhere("date", (it) => def.id === "all" || (def.id === "today" ? ageDays(it.dateISO) === 0 : ageDays(it.dateISO) <= (def.id === "7d" ? 7 : 30)));
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chip" + (filters.date === def.id ? " on" : "") + (n === 0 && filters.date !== def.id ? " zero" : "");
    b.innerHTML = `${def.label}<span class="n">${n}</span>`;
    b.onclick = () => { filters.date = def.id; render(); };
    el.appendChild(b);
  }
}
function renderInsights() {
  const vis = items.filter((it) => !marks[it.id]?.hidden && (filters.showJobs || !it.isJob));
  const today = vis.filter((it) => ageDays(it.dateISO) === 0).length;
  const week = vis.filter((it) => ageDays(it.dateISO) <= 7).length;
  const jobs = items.filter((it) => it.isJob).length;
  $("#insights").innerHTML = [
    [vis.length, "بوست/مشروع/مقال معروض"], [today, "النهاردة (القاهرة)"],
    [week, "آخر 7 أيام"], [jobs, "إعلان وظيفة مفلتر"],
  ].map(([n, l]) => `<div class="stat"><b>${n}</b><span>${l}</span></div>`).join("");
  $("#freshness").innerHTML = SOURCES.map((s) => {
    const list = items.filter((it) => it.source === s.id);
    const st = sourceState[s.id] || {};
    const newest = list.length ? list.reduce((a, b) => (Date.parse(a.dateISO) > Date.parse(b.dateISO) ? a : b)) : null;
    const todayN = list.filter((it) => ageDays(it.dateISO) === 0 && !it.isJob).length;
    const when = st.snapshot
      ? (st.fetchedAt ? `لقطة محفوظة بتاريخ ${cairoDateTime(st.fetchedAt)}` : "مفيش لقطة")
      : (st.fetchedAt ? `آخر تحديث ${cairoDateTime(st.fetchedAt)}` : "لسه ما اتحدثش");
    const err = st.error ? ` <span class="err">⚠ ${esc(st.error)}</span>` : "";
    return `<div><b>${s.label}:</b> ${list.length} عنصر · النهاردة ${todayN} · أحدث حاجة ${newest ? ageLabel(newest.dateISO) + " (" + cairoDateTime(newest.dateISO) + ")" : "—"} · ${when}${err}</div>`;
  }).join("");
}
function renderActiveFilters(list) {
  const parts = [];
  const add = (label, clear) => parts.push({ label, clear });
  for (const s of filters.sources) add(SOURCES.find((x) => x.id === s)?.label || s, () => filters.sources.delete(s));
  for (const c of filters.categories) add(CATEGORIES.find((x) => x.id === c)?.label || c, () => filters.categories.delete(c));
  for (const t of filters.types) add(TYPES.find((x) => x.id === t)?.label || t, () => filters.types.delete(t));
  if (filters.date !== "all") add({ today: "النهاردة", "7d": "آخر 7 أيام", "30d": "آخر 30 يوم" }[filters.date], () => { filters.date = "all"; });
  if (filters.search) add(`بحث: ${filters.search}`, () => { filters.search = ""; $("#searchInput").value = ""; });
  if (filters.minEngagement > 0) add(`تفاعل ≥ ${filters.minEngagement}`, () => { filters.minEngagement = 0; $("#minEngagement").value = 0; });
  if (filters.onlyNew) add("الجديد بس", () => { filters.onlyNew = false; $("#onlyNew").checked = false; });
  if (filters.onlySaved) add("المحفوظة بس", () => { filters.onlySaved = false; $("#onlySaved").checked = false; });
  if (filters.onlyUnread) add("غير المقروءة بس", () => { filters.onlyUnread = false; $("#onlyUnread").checked = false; });
  const el = $("#activeFilters"); el.innerHTML = "";
  for (const p of parts) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "af"; b.textContent = `${p.label} ✕`;
    b.title = "شيل الفلتر ده";
    b.onclick = () => { p.clear(); render(); };
    el.appendChild(b);
  }
  $("#resultCount").textContent = `معروض ${list.length} من ${items.length}`;
}
const TYPE_LABEL = Object.fromEntries(TYPES.map((t) => [t.id, t.label]));
function cardHTML(it) {
  const m = marks[it.id] || {};
  const cat = CATEGORIES.find((c) => c.id === it.category)?.label || it.category;
  const src = SOURCES.find((s) => s.id === it.source)?.label || it.source;
  const typeBadges = it.types.filter((t) => !["arabic", "english"].includes(t))
    .map((t) => `<span class="badge type" title="${esc(it.evidence[t] || "")}">${TYPE_LABEL[t]}</span>`).join("");
  const lang = it.types.includes("arabic") ? "عربي" : "English";
  return `<article class="card${m.read ? " read" : ""}" data-id="${esc(it.id)}">
    <div class="meta">
      <span class="badge src-${it.source}">${src}</span>
      <span class="badge">${esc(cat)}</span>
      ${it.isNew ? '<span class="badge new">جديد</span>' : ""}
      ${it.isJob ? '<span class="badge job">وظيفة</span>' : ""}
      <span title="${esc(cairoDateTime(it.dateISO))} بتوقيت القاهرة">${ageLabel(it.dateISO)} · ${cairoDateTime(it.dateISO)}</span>
      <span>${lang}</span>
    </div>
    <h3><a href="${esc(it.url)}" target="_blank" rel="noopener">${esc(it.title)}</a></h3>
    ${it.author ? `<div class="meta">بواسطة ${it.authorUrl ? `<a href="${esc(it.authorUrl)}" target="_blank" rel="noopener">${esc(it.author)}</a>` : esc(it.author)}</div>` : ""}
    ${it.text ? `<div class="text">${esc(it.text.slice(0, 700))}</div>` : ""}
    ${(it.tags || []).length ? `<div class="tags">${it.tags.slice(0, 8).map((t) => "#" + esc(t)).join(" ")}</div>` : ""}
    <div class="meta">${typeBadges}<span>${esc(it.engagementLabel)}</span></div>
    ${(m.tags || []).length ? `<div class="tags">🏷 ${m.tags.map(esc).join("، ")}</div>` : ""}
    <div class="foot">
      <button class="icon-btn${m.saved ? " on" : ""}" data-act="save" type="button">${m.saved ? "🔖 محفوظ" : "🔖 احفظ"}</button>
      <button class="icon-btn${m.read ? " on" : ""}" data-act="read" type="button">${m.read ? "✓ مقروء" : "علّم مقروء"}</button>
      <button class="icon-btn" data-act="hide" type="button">🙈 إخفاء</button>
      <button class="icon-btn" data-act="tag" type="button">🏷 تاج</button>
      <button class="icon-btn" data-act="copy" type="button">🔗 نسخ الرابط</button>
      <span class="score" title="${esc(it.scoreWhy)}">نقاط ${it.score}</span>
    </div>
  </article>`;
}
function renderCards(list) {
  $("#cards").innerHTML = list.map(cardHTML).join("");
  const empty = $("#emptyState");
  if (list.length) { empty.hidden = true; return; }
  empty.hidden = false;
  const widen = [];
  if (filters.date === "today") widen.push(["وسّع لآخر 7 أيام", () => { filters.date = "7d"; }]);
  if (filters.date === "7d") widen.push(["وسّع لآخر 30 يوم", () => { filters.date = "30d"; }]);
  if (filters.sources.size) widen.push(["شيل فلتر المصدر", () => filters.sources.clear()]);
  if (filters.categories.size) widen.push(["شيل فلتر التصنيف", () => filters.categories.clear()]);
  if (filters.types.size) widen.push(["شيل فلتر النوع", () => filters.types.clear()]);
  if (filters.search) widen.push(["شيل البحث", () => { filters.search = ""; $("#searchInput").value = ""; }]);
  widen.push(["مسح كل الفلاتر", clearFilters]);
  empty.innerHTML = `<p><b>مفيش نتائج بالفلاتر دي.</b> العدّادات اللي على الشرائح فوق بتوضح كل اختيار هيجيب كام قبل ما تدوس.</p>` +
    widen.map(([l], i) => `<button class="btn" type="button" data-widen="${i}">${l}</button>`).join("");
  empty.querySelectorAll("[data-widen]").forEach((b) => { b.onclick = () => { widen[+b.dataset.widen][1](); render(); }; });
}
function render() {
  renderChips();
  renderInsights();
  const list = filtered();
  renderActiveFilters(list);
  renderCards(list);
}
function clearFilters() {
  filters.sources.clear(); filters.categories.clear(); filters.types.clear();
  filters.date = "all"; filters.search = ""; filters.minEngagement = 0;
  filters.onlyNew = filters.onlySaved = filters.onlyUnread = false;
  $("#searchInput").value = ""; $("#minEngagement").value = 0;
  $("#onlyNew").checked = $("#onlySaved").checked = $("#onlyUnread").checked = false;
}
function toast(msg, undo) {
  const t = $("#toast");
  t.innerHTML = esc(msg) + (undo ? ' <button class="btn small" type="button" id="undoBtn">تراجع</button>' : "");
  t.hidden = false;
  if (undo) $("#undoBtn").onclick = () => { undo(); t.hidden = true; render(); };
  setTimeout(() => { t.hidden = true; }, 6000);
}

/* ---------- actions / export / wiring ---------- */
$("#cards").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-act]");
  if (!btn) return;
  const id = btn.closest(".card")?.dataset.id;
  const it = items.find((x) => x.id === id);
  if (!it) return;
  marks[id] = marks[id] || {};
  const act = btn.dataset.act;
  if (act === "save") marks[id].saved = !marks[id].saved;
  if (act === "read") marks[id].read = !marks[id].read;
  if (act === "hide") {
    marks[id].hidden = true; lastHidden = id;
    saveJSON(MARKS_KEY, marks); render();
    toast("اتخفى العنصر", () => { marks[lastHidden].hidden = false; saveJSON(MARKS_KEY, marks); });
    return;
  }
  if (act === "tag") {
    const tag = prompt("اسم التاج:");
    if (tag?.trim()) { marks[id].tags = [...new Set([...(marks[id].tags || []), tag.trim()])]; }
  }
  if (act === "copy") {
    try { await navigator.clipboard.writeText(it.url); toast("اتنسخ الرابط ✅"); }
    catch { toast("النسخ فشل — الرابط: " + it.url); }
    return;
  }
  saveJSON(MARKS_KEY, marks);
  render();
});
function download(name, content, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
$("#exportMdBtn").onclick = () => {
  const list = filtered();
  const md = `# DevRadar — ${cairoDayKey(new Date())}\n\n` + list.map((it) =>
    `- [${it.title}](${it.url}) — ${it.source} · ${it.category} · ${ageLabel(it.dateISO)} · ${it.engagementLabel}`).join("\n") + "\n";
  download("devradar.md", md, "text/markdown");
};
$("#exportJsonBtn").onclick = () => download("devradar.json", JSON.stringify(filtered(), null, 2), "application/json");
$("#refreshBtn").onclick = () => loadAll(true);
$("#clearFiltersBtn").onclick = () => { clearFilters(); render(); };
$("#searchInput").addEventListener("input", (e) => { filters.search = e.target.value.trim(); render(); });
$("#minEngagement").addEventListener("input", (e) => { filters.minEngagement = Math.max(0, +e.target.value || 0); render(); });
$("#sortSelect").addEventListener("change", (e) => { filters.sort = e.target.value; render(); });
$("#onlyNew").addEventListener("change", (e) => { filters.onlyNew = e.target.checked; render(); });
$("#onlySaved").addEventListener("change", (e) => { filters.onlySaved = e.target.checked; render(); });
$("#onlyUnread").addEventListener("change", (e) => { filters.onlyUnread = e.target.checked; render(); });
$("#showJobs").addEventListener("change", (e) => { filters.showJobs = e.target.checked; render(); });

loadAll(false);
