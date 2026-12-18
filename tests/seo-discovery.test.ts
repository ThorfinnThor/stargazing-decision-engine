import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import { buildSeoMetadata } from "../lib/seo/metadata.js";
import { buildWebPageStructuredData } from "../lib/seo/structured-data.js";
import type { Destination } from "../lib/data/types.js";
import type { SeoRegistry } from "../lib/data/load.js";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const registry = JSON.parse(read("public/data/stargazing/seo/registry.json")) as SeoRegistry;

interface StagedFactualReviewRegister {
  records: Array<{
    destinationId: string;
    publicationDecision?: { mode?: string };
  }>;
}

test("SEO registry exposes accurate discovery fields and the publisher page", () => {
  assert.ok(registry.pages.some((page) => page.id === "about-en" && page.indexable));
  const aucklandPage = registry.pages.find((page) => page.id === "short-trip-auckland-en");
  const aucklandTrip = JSON.parse(read("public/data/stargazing/short-trips/auckland.json")) as { entries: unknown[] };
  assert.equal(aucklandPage?.indexable, false);
  assert.equal(aucklandPage?.reasons.includes("editorial-depth-pending"), aucklandTrip.entries.length > 0);
  assert.equal(aucklandPage?.reasons.includes("no-qualifying-destinations"), aucklandTrip.entries.length === 0);
  assert.equal(new Set(registry.pages.map((page) => page.canonical)).size, registry.pages.length);
  for (const page of registry.pages) {
    assert.equal(page.alternatePaths["x-default"], page.alternatePaths.en);
    assert.ok(!Number.isNaN(Date.parse(page.lastModified)));
  }
});

test("expanded destinations index only eligible bilingual destination pages", () => {
  const destinations = JSON.parse(read("data-config/sources/destinations.json")) as Destination[];
  const reviews = JSON.parse(read("data-config/sources/staged-factual-reviews.json")) as StagedFactualReviewRegister;
  const newDestinationIds = new Set(reviews.records.map((record) => record.destinationId));
  const transparentDestinationIds = new Set(reviews.records
    .filter((record) => record.publicationDecision?.mode === "transparent-unverified-access")
    .map((record) => record.destinationId));
  const newDestinationSlugs = new Set(destinations
    .filter((destination) => newDestinationIds.has(destination.id))
    .map((destination) => destination.slug));

  const newDestinationPages = registry.pages.filter((page) => page.pageType === "destination" && newDestinationSlugs.has(page.path.split("/").at(-2) ?? ""));
  const indexableNewDestinationPages = newDestinationPages.filter((page) => page.indexable);
  assert.equal(reviews.records.length, 50);
  assert.equal(transparentDestinationIds.size, 8);
  assert.equal(newDestinationPages.length, 100);
  const templatedHeldPages = newDestinationPages.filter((page) => page.reasons.includes("templated-guide-rewrite-pending"));
  assert.equal(indexableNewDestinationPages.length + templatedHeldPages.length, 84, "42 access-ready expanded destinations must expose both locale pages unless held for a guide rewrite");
  assert.deepEqual(new Set(indexableNewDestinationPages.map((page) => page.locale)), new Set(["en", "de"]));

  for (const record of reviews.records) {
    const destination = destinations.find((candidate) => candidate.id === record.destinationId)!;
    const pages = newDestinationPages.filter((page) => page.path.endsWith(`/${destination.slug}/`));
    assert.equal(pages.length, 2, `${record.destinationId}: expected one destination page per locale`);
    assert.deepEqual(new Set(pages.map((page) => page.locale)), new Set(["en", "de"]), `${record.destinationId}: expected English and German pages`);
    for (const page of pages) {
      const expectedIndexable = !transparentDestinationIds.has(record.destinationId)
        && !page.reasons.includes("repetitive-editorial-copy")
        && !page.reasons.includes("templated-guide-rewrite-pending");
      assert.equal(page.indexable, expectedIndexable, `${page.id}: unexpected destination indexability`);
    }
  }

  const newTourPages = registry.pages.filter((page) => page.pageType === "location-tour" && page.reasons.includes("supporting-page-held-from-index"));
  assert.equal(newTourPages.length, 84);
  assert.ok(newTourPages.every((page) => !page.indexable));
});

test("templated location tours and their hub stay out of search", () => {
  const tourPages = registry.pages.filter((page) => page.pageType === "location-tour" || page.pageType === "location-tours");
  assert.ok(tourPages.length > 0);
  assert.ok(tourPages.every((page) => !page.indexable));
  const heldTemplated = tourPages.filter((page) => page.reasons.includes("templated-tour-pages-held-from-index"));
  assert.equal(heldTemplated.length + 84, tourPages.length);
});

test("thin automated planning pages stay out of search until editorial depth is added", () => {
  const heldPageTypes = new Set(["meteor-shower", "short-trip"]);
  const heldPages = registry.pages.filter((page) => heldPageTypes.has(page.pageType));
  assert.ok(heldPages.length > 0);
  assert.ok(heldPages.every((page) => !page.indexable));

  const pagesWithResults = heldPages.filter((page) => !page.reasons.includes("no-results"));
  assert.ok(pagesWithResults.every((page) => page.reasons.includes("editorial-depth-pending")));
});

test("sitemap and robots sources preserve canonical, language, freshness, and AI-search discovery", () => {
  const sitemap = read("app/sitemap.ts");
  assert.match(sitemap, /filter\(\(page\) => page\.indexable\)/);
  assert.match(sitemap, /lastModified: page\.lastModified/);
  assert.match(sitemap, /page\.alternatePaths/);
  const robots = read("app/robots.ts");
  assert.match(robots, /OAI-SearchBot/);
  assert.match(robots, /ChatGPT-User/);
  assert.match(robots, /Claude-SearchBot/);
  assert.match(robots, /Claude-User/);
  assert.match(robots, /sitemap\.xml/);
});

test("indexable meteor guides are discoverable and link to their recommended destinations", () => {
  const home = read("components/home-page.tsx");
  assert.match(home, /listMeteorShowerEvents/);
  assert.match(home, /loadSeoPage\(localizedLinks\.meteorShower/);
  assert.match(home, /localizedLinks\.meteorShower\(locale, event\.year, event\.slug\)/);

  const meteorPage = read("app/[locale]/meteor-showers/[year]/[slug]/page.tsx");
  assert.match(meteorPage, /localizedLinks\.destination\(locale, row\.destinationSlug\)/);
});

test("llms.txt is curated and states material product limitations", () => {
  const content = read("public/llms.txt");
  assert.match(content, /^# Stargazing Index\n\n> /);
  assert.match(content, /historical climate normals and darkness data, not live weather/i);
  assert.match(content, /do not include local clouds/i);
  assert.match(content, /manufacturer specifications/i);
  assert.match(content, /Choose the right source/);
  assert.match(content, /editorially managed by Schayan Yousefian/);
  assert.match(content, /\/data\/stargazing\/manifest\.json/);
});

test("editorial metadata exposes article semantics, review time, and author identity", () => {
  const metadata = buildSeoMetadata({
    seo: null,
    locale: "en",
    title: "Example field guide",
    description: "A source-backed guide.",
    image: "/images/destinations/la-palma.webp",
    article: {
      modifiedTime: "2026-08-28",
      section: "Stargazing destinations",
      authors: ["https://stargazingindex.com/en/about/#about-editorial-title"],
    },
  });
  const openGraph = metadata.openGraph as Record<string, unknown>;
  assert.deepEqual(metadata.title, { absolute: "Example field guide" });
  assert.equal(openGraph.type, "article");
  assert.equal(openGraph.modifiedTime, "2026-08-28");
  assert.deepEqual(openGraph.authors, ["https://stargazingindex.com/en/about/#about-editorial-title"]);
});

test("structured data connects pages to the site, publisher, and breadcrumbs", () => {
  const home = buildWebPageStructuredData({ name: "Stargazing for dark skies", description: "Description", url: "https://stargazingindex.com/en/", inLanguage: "en", dateModified: "2026-08-28T00:00:00.000Z" });
  const homeTypes = home["@graph"].map((item) => item["@type"]);
  assert.deepEqual(homeTypes, ["WebPage", "WebSite", "Organization"]);

  const destination = buildWebPageStructuredData({ name: "Westhavelland", description: "Description", url: "https://stargazingindex.com/de/stargazing-destinations/westhavelland/", inLanguage: "de" });
  const breadcrumb = destination["@graph"].find((item) => item["@type"] === "BreadcrumbList");
  assert.ok(breadcrumb);
  const trail = breadcrumb?.itemListElement as Array<{ item: string }>;
  assert.equal(trail.length, 3);
  assert.equal(trail[1]?.item, "https://stargazingindex.com/de/stargazing-destinations/");
});

test("the destinations hub is an indexable, sitemap-listed page linked from the header", () => {
  const registry = JSON.parse(readFileSync(resolve(process.cwd(), "public/data/stargazing/seo/registry.json"), "utf8")) as { pages: Array<{ path: string; pageType: string; indexable: boolean }> };
  for (const locale of ["en", "de"]) {
    const hub = registry.pages.find((page) => page.path === `/${locale}/stargazing-destinations/`);
    assert.equal(hub?.pageType, "destinations");
    assert.equal(hub?.indexable, true);
  }
  const siteHeader = readFileSync(resolve(process.cwd(), "components/site-header.tsx"), "utf8");
  assert.match(siteHeader, /localizedLinks\.destinations\(locale\)/);
  // The tour hub is held from the index, so the site-wide menu must not send every page there.
  assert.doesNotMatch(siteHeader, /locationTours/);
});
