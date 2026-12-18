import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import { homepageGuideSlugs } from "../lib/editorial/homepage-guides.js";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

test("homepage catalog ships an accessible static-compatible client filter", () => {
  const homepage = read("components/home-page.tsx");
  const filter = read("components/destination-catalog-filter.tsx");

  assert.match(homepage, /<DestinationCatalogFilter/);
  assert.match(filter, /^"use client";/);
  assert.match(filter, /type="search"/);
  assert.match(filter, /<select/);
  assert.match(filter, /aria-live="polite"/);
  assert.match(filter, /Clear filters/);
  assert.match(filter, /destination\.countryName/);
});

test("public-facing process and missing-camping copy is removed", () => {
  const publicCopy = [
    read("lib/i18n/config.ts"),
    read("components/home-page.tsx"),
    read("app/[locale]/short-trips/[origin]/page.tsx"),
  ].join("\n");

  for (const removed of [
    "Every destination score is built from reviewed climate, darkness, elevation, and access snapshots.",
    "with transparent assumptions",
    "Camping remains unknown until curated source metadata is available.",
    "Camping-Angabe bleibt unbekannt",
  ]) {
    assert.doesNotMatch(publicCopy, new RegExp(removed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
});

test("homepage features indexable destination guides instead of tour pages held from search", () => {
  const homepage = read("components/home-page.tsx");
  assert.doesNotMatch(homepage, /localizedLinks\.locationTours?\(/);

  const registry = JSON.parse(read("public/data/stargazing/seo/registry.json")) as { pages: { path: string; indexable: boolean }[] };
  const indexable = new Set(registry.pages.filter((page) => page.indexable).map((page) => page.path));
  for (const locale of ["en", "de"] as const) {
    const slugs = homepageGuideSlugs[locale];
    assert.equal(new Set(slugs).size, 6);
    for (const slug of slugs) assert.ok(indexable.has(`/${locale}/stargazing-destinations/${slug}/`), `${locale}/${slug} must be indexable`);
  }
});
