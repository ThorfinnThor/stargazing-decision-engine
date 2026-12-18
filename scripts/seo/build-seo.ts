import { readdirSync } from "node:fs";
import { resolve } from "node:path";

import { evaluateIndexability, type IndexabilityRequirements } from "../../lib/seo/indexability.js";
import type { BlogPost, BlogPostSummary, Destination, DestinationEditorialGuide, DestinationMonthlySummary, GearGuide, LocationTour, Manifest, MeteorShowerEvent, ObservationSite, OriginCity, ShortTripFile } from "../../lib/data/types.js";
import { generatedDir, generatedPath, publicPath, readJson, root, writeJson } from "../pipeline/io.js";
import { isTravelEligibleSite } from "../../lib/access/travel.js";
import { isGearGuideEditorialReady } from "../../lib/gear/gear.js";
import { validateProductionSiteOrigin } from "../../lib/seo/site-url.js";

interface PageDefinition extends IndexabilityRequirements {
  pageType: string;
  keywordIntent: string;
  cluster: string;
  canonicalPattern: string;
}

interface SeoConfig {
  version: 1;
  siteUrl: string;
  siteName: string;
  contentLastModified: string;
  locales: Array<"en" | "de">;
}

interface SeedData {
  destinations: Destination[];
  sites: ObservationSite[];
  origins: OriginCity[];
}

interface MeteorOutput { events: MeteorShowerEvent[] }

interface SeoPage {
  id: string;
  pageType: string;
  locale: "en" | "de";
  path: string;
  canonical: string;
  alternatePaths: Record<string, string>;
  title: string;
  h1: string;
  description: string;
  lastModified: string;
  indexable: boolean;
  reasons: string[];
  structuredDataType: "WebPage";
}

const configFile = readJson<SeoConfig>(resolve(root, "data-config/seo/project-seo-config.json"));
const config: SeoConfig = { ...configFile, siteUrl: validateProductionSiteOrigin(configFile.siteUrl) };
const definitions = readJson<PageDefinition[]>(resolve(root, "data-config/seo/page-definitions.json"));
const seed = readJson<SeedData>(generatedPath("seed.normalized.json"));
const activeDestinations = seed.destinations.filter((destination) => destination.active);
const manifest = readJson<Manifest>(publicPath("manifest.json"));
const meteorOutputs = readdirSync(generatedDir).filter((file) => /^meteor-showers-\d{4}\.json$/.test(file)).map((file) => readJson<MeteorOutput>(generatedPath(file)));
const events = meteorOutputs.flatMap((output) => output.events);
const shortTrips = readdirSync(generatedDir).filter((file) => /^short-trips-[a-z0-9-]+\.json$/.test(file)).map((file) => readJson<ShortTripFile>(generatedPath(file)));
const gearGuides = readJson<GearGuide[]>(resolve(root, "data-config/gear/guides.json"));
const editoriallyReadyGearGuides = gearGuides.filter(isGearGuideEditorialReady);
const destinationGuides = readJson<DestinationEditorialGuide[]>(resolve(root, "data-config/editorial/destination-guides.json"));
const destinationGuidesBySlug = new Map(destinationGuides.map((guide) => [guide.slug, guide]));
const locationTours = readJson<LocationTour[]>(resolve(root, "data-config/editorial/location-tours.json"));
const factualReviews = readJson<{ records: Array<{ destinationId: string; publicationDecision?: { mode?: string } }> }>(resolve(root, "data-config/sources/staged-factual-reviews.json"));
const activeDestinationIds = new Set(activeDestinations.map((destination) => destination.id));
// Destinations deliberately held from the index (e.g. closed to visitors), with the reason recorded in config.
const destinationIndexHolds = new Map(readJson<{ holds: Array<{ destinationId: string; reason: string }> }>(resolve(root, "data-config/seo/destination-index-holds.json")).holds.map((hold) => [hold.destinationId, hold.reason]));
const expandedDestinationIds = new Set(factualReviews.records.map((record) => record.destinationId));
const transparentAccessDestinationIds = new Set(factualReviews.records
  .filter((record) => record.publicationDecision?.mode === "transparent-unverified-access")
  .map((record) => record.destinationId));
const publishedLocationTours = locationTours.filter((tour) => activeDestinationIds.has(tour.destinationId) && !transparentAccessDestinationIds.has(tour.destinationId));
const blogPosts = readJson<BlogPostSummary[]>(publicPath("editorial/blog/index.json"));

const destinationGuideLocales = ["en", "de"] as const;
const minimumEditorialSentenceWords = 12;
const maximumRepeatedEditorialSentenceRatio = 0.25;
const editorialSentenceSegmenters = Object.fromEntries(destinationGuideLocales.map((locale) => [locale, new Intl.Segmenter(locale, { granularity: "sentence" })])) as Record<(typeof destinationGuideLocales)[number], Intl.Segmenter>;
const normalizeEditorialSentence = (value: string) => value.toLocaleLowerCase("en").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const destinationGuideText = (guide: DestinationEditorialGuide, locale: (typeof destinationGuideLocales)[number]) => [
  guide.standfirst[locale],
  guide.editorialAngle[locale],
  ...guide.sections.flatMap((section) => section.paragraphs[locale]),
  guide.tour.summary[locale],
  guide.tour.suitability[locale],
  ...guide.tour.steps.map((step) => step.body[locale]),
  ...guide.fieldNotes.map((note) => note.body[locale]),
  ...guide.faq.map((item) => item.answer[locale]),
].join(" ");
const destinationGuideSentences = new Map<string, string[]>();
const destinationIdsByEditorialSentence = new Map<string, Set<string>>();
for (const guide of destinationGuides) for (const locale of destinationGuideLocales) {
  const sentences = [...editorialSentenceSegmenters[locale].segment(destinationGuideText(guide, locale))]
    .map(({ segment }) => normalizeEditorialSentence(segment))
    .filter((sentence) => sentence.split(" ").length >= minimumEditorialSentenceWords);
  destinationGuideSentences.set(`${guide.destinationId}:${locale}`, sentences);
  for (const sentence of new Set(sentences)) {
    const key = `${locale}:${sentence}`;
    destinationIdsByEditorialSentence.set(key, new Set([...(destinationIdsByEditorialSentence.get(key) ?? []), guide.destinationId]));
  }
}
const repetitiveEditorialDestinationIds = new Set(destinationGuides.flatMap((guide) => destinationGuideLocales.some((locale) => {
  const sentences = destinationGuideSentences.get(`${guide.destinationId}:${locale}`) ?? [];
  const repeatedSentences = sentences.filter((sentence) => (destinationIdsByEditorialSentence.get(`${locale}:${sentence}`)?.size ?? 0) > 1);
  return sentences.length > 0 && repeatedSentences.length / sentences.length >= maximumRepeatedEditorialSentenceRatio;
}) ? [guide.destinationId] : []));

function normalizedTimestamp(value: string) {
  const timestamp = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00.000Z` : value);
  if (Number.isNaN(timestamp.valueOf())) throw new Error(`Invalid SEO last-modified timestamp: ${value}`);
  return timestamp.toISOString();
}

function latestTimestamp(...values: string[]) {
  return normalizedTimestamp(values.reduce((latest, value) => Date.parse(value) > Date.parse(latest) ? value : latest));
}

const editorialLastModified = normalizedTimestamp(config.contentLastModified);
const dataLastModified = normalizedTimestamp(manifest.generatedAt);
const gearLastModified = latestTimestamp(config.contentLastModified, ...gearGuides.map((guide) => guide.lastReviewedAt));

function definition(pageType: string) {
  const found = definitions.find((item) => item.pageType === pageType);
  if (!found) throw new Error(`Missing SEO page definition: ${pageType}`);
  return found;
}

function canonical(path: string) {
  return `${config.siteUrl.replace(/\/$/, "")}${path}`;
}

function makePage(options: {
  id: string;
  pageType: string;
  locale: "en" | "de";
  path: string;
  alternatePaths: Record<string, string>;
  title: string;
  h1: string;
  description: string;
  lastModified?: string;
  resultCount: number;
  confidence: "high" | "moderate" | "low";
  uniqueInsightCount: number;
  internalLinkCount: number;
  sourceFreshness?: boolean;
  travelEligible?: boolean;
  forceNoindexReason?: string;
}) {
  const requirements = definition(options.pageType);
  const gate = evaluateIndexability({
    resultCount: options.resultCount,
    dataCompleteness: 1,
    confidence: options.confidence,
    uniqueInsightCount: options.uniqueInsightCount,
    hasUniqueTitle: options.title.trim().length > 0,
    hasUniqueH1: options.h1.trim().length > 0,
    hasCanonical: true,
    internalLinkCount: options.internalLinkCount,
    createsCannibalization: false,
    containsUnsupportedClaims: options.travelEligible === false,
    isFutureRelevant: true,
    sourceFreshness: options.sourceFreshness ?? true,
  }, requirements);
  return {
    id: options.id,
    pageType: options.pageType,
    locale: options.locale,
    path: options.path,
    canonical: canonical(options.path),
    alternatePaths: { ...options.alternatePaths, "x-default": options.alternatePaths.en },
    title: options.title,
    h1: options.h1,
    description: options.description,
    lastModified: normalizedTimestamp(options.lastModified ?? config.contentLastModified),
    indexable: options.forceNoindexReason ? false : gate.indexable,
    reasons: options.forceNoindexReason ? [...new Set([...gate.reasons, options.forceNoindexReason])] : gate.reasons,
    structuredDataType: "WebPage" as const,
  } satisfies SeoPage;
}

const pages: SeoPage[] = [];
for (const locale of config.locales) {
  const homePath = `/${locale}/`;
  pages.push(makePage({
    id: `home-${locale}`, pageType: "home", locale, path: homePath, alternatePaths: Object.fromEntries(config.locales.map((item) => [item, `/${item}/`])),
    title: locale === "de" ? "Stargazing für dunkle Himmel" : "Stargazing for dark skies",
    h1: locale === "de" ? "Wissen, wann sich die Reise lohnt." : "Know when the night is worth the journey.",
    description: locale === "de"
      ? "Vergleiche geprüfte Sternbeobachtungsziele nach Monat, Dunkelheit, Klima, Zugang und Höhe, bevor du eine Dark-Sky-Reise planst."
      : "Compare reviewed stargazing destinations by month, darkness, climate, access, and elevation before planning a dark-sky trip.",
    lastModified: latestTimestamp(dataLastModified, gearLastModified),
    resultCount: activeDestinations.length, confidence: "low", uniqueInsightCount: 3, internalLinkCount: activeDestinations.length + shortTrips.length,
  }));
  pages.push(makePage({
    id: `finder-${locale}`, pageType: "finder", locale, path: `/${locale}/finder/`, alternatePaths: Object.fromEntries(config.locales.map((item) => [item, `/${item}/finder/`])),
    title: locale === "de" ? "Stargazing-Finder · Ziele vergleichen" : "Stargazing finder · compare destinations",
    h1: locale === "de" ? "Finde die Nacht, die zu dir passt." : "Find the night that fits your trip.",
    description: locale === "de" ? "Clientseitiger Finder für geprüfte Sternbeobachtungsziele nach Monat, Region, Temperatur, Priorität und Zugang." : "Client-side finder for reviewed stargazing destinations by month, region, temperature, priority, and access.",
    lastModified: dataLastModified,
    resultCount: activeDestinations.length, confidence: "moderate", uniqueInsightCount: 3, internalLinkCount: activeDestinations.length + 1,
    forceNoindexReason: "interactive-query-surface",
  }));
  pages.push(makePage({
    id: `location-tours-${locale}`, pageType: "location-tours", locale, path: `/${locale}/stargazing-tours/`, alternatePaths: Object.fromEntries(config.locales.map((item) => [item, `/${item}/stargazing-tours/`])),
    title: locale === "de" ? "Standort-Touren für Sternbeobachtung" : "Stargazing location tours", h1: locale === "de" ? "Bestätigte Orte, unterschiedliche Nächte." : "Confirmed places, different nights.",
    description: locale === "de" ? "Quellenbasierte Nachtpläne für konkrete Beobachtungsorte mit Zugang, Anfahrt und klaren Grenzen." : "Source-backed night plans for specific observing locations, with access, approach and practical boundaries.",
    lastModified: latestTimestamp(...publishedLocationTours.map((tour) => tour.lastReviewedAt)), resultCount: publishedLocationTours.length, confidence: "high", uniqueInsightCount: publishedLocationTours.length, internalLinkCount: publishedLocationTours.length + 1,
    // Tour detail pages share one template; the hub only lists them, so it is held with them.
    forceNoindexReason: "templated-tour-pages-held-from-index",
  }));
  for (const tour of publishedLocationTours) {
    const path = `/${locale}/stargazing-tours/${tour.slug}/`;
    pages.push(makePage({
      id: `location-tour-${tour.slug}-${locale}`, pageType: "location-tour", locale, path, alternatePaths: Object.fromEntries(config.locales.map((item) => [item, `/${item}/stargazing-tours/${tour.slug}/`])),
      title: tour.title[locale], h1: tour.title[locale], description: tour.seoDescription[locale], lastModified: tour.lastReviewedAt, resultCount: tour.blocks.length, confidence: "high", uniqueInsightCount: tour.blocks.length + tour.facts.length, internalLinkCount: 3,
      travelEligible: seed.sites.some((site) => site.destinationId === tour.destinationId && isTravelEligibleSite(site)),
      forceNoindexReason: expandedDestinationIds.has(tour.destinationId) ? "supporting-page-held-from-index" : "templated-tour-pages-held-from-index",
    }));
  }
  pages.push(makePage({
    id: `gear-${locale}`, pageType: "gear", locale, path: `/${locale}/gear/`, alternatePaths: Object.fromEntries(config.locales.map((item) => [item, `/${item}/gear/`])),
    title: locale === "de" ? "Ausrüstung für Sternbeobachtung" : "Stargazing gear guides", h1: locale === "de" ? "Ausrüstung für klare Nächte." : "Gear for clear nights.", description: locale === "de" ? "Unabhängige, quellenbasierte Vergleiche von Teleskopen, Ferngläsern und praktischem Zubehör für Sternbeobachtung und Astrofotografie." : "Independent, source-backed comparisons of telescopes, binoculars, and practical equipment for stargazing and astrophotography.", lastModified: gearLastModified, resultCount: editoriallyReadyGearGuides.length, confidence: "high", uniqueInsightCount: editoriallyReadyGearGuides.length, internalLinkCount: editoriallyReadyGearGuides.length + seed.destinations.length,
  }));
  pages.push(makePage({
    id: `methodology-${locale}`, pageType: "methodology", locale, path: `/${locale}/methodology/`, alternatePaths: Object.fromEntries(config.locales.map((item) => [item, `/${item}/methodology/`])),
    title: locale === "de" ? "So bewerten wir Astronomie-Ausrüstung" : "How we evaluate astronomy gear", h1: locale === "de" ? "So bewerten wir Ausrüstung." : "How we evaluate gear.", description: locale === "de" ? "Transparente Methodik für technische Vergleiche, Nachweise, Aktualität und redaktionelle Unabhängigkeit." : "Transparent methodology for technical comparisons, evidence, freshness, and editorial independence.", lastModified: editorialLastModified, resultCount: 6, confidence: "high", uniqueInsightCount: 5, internalLinkCount: gearGuides.length + 1,
  }));
  pages.push(makePage({
    id: `light-pollution-comparison-${locale}`, pageType: "light-pollution-comparison", locale, path: `/${locale}/light-pollution-comparison/`, alternatePaths: Object.fromEntries(config.locales.map((item) => [item, `/${item}/light-pollution-comparison/`])),
    title: locale === "de" ? "Lichtverschmutzung: Dein Himmel vs. der dunkelste Himmel" : "Light pollution: your sky vs. the darkest sky", h1: locale === "de" ? "Dein Himmel vs. der dunkelste Himmel" : "Your sky vs. the darkest sky",
    description: locale === "de" ? "Wie viele Sterne nimmt dir die Lichtverschmutzung? Vergleiche deinen Nachthimmel mit dem dunkelsten Himmel der Erde, Stern für Stern, für heute Nacht." : "How many stars does light pollution take from you? Compare your night sky with the darkest sky on Earth, star by star, for tonight.",
    lastModified: "2026-11-17T00:00:00.000Z", resultCount: 6, confidence: "high", uniqueInsightCount: 6, internalLinkCount: 4,
  }));
  pages.push(makePage({
    id: `about-${locale}`, pageType: "about", locale, path: `/${locale}/about/`, alternatePaths: Object.fromEntries(config.locales.map((item) => [item, `/${item}/about/`])),
    title: locale === "de" ? "Über Stargazing Index" : "About Stargazing Index", h1: locale === "de" ? "Entscheidungen für bessere Nächte." : "Decisions for better nights.", description: locale === "de" ? "So verbindet Stargazing Index Klimadaten, Astronomie, Standortrecherche und redaktionelle Prüfung zu nachvollziehbaren Reiseentscheidungen." : "How Stargazing Index combines climate data, astronomy, location research, and editorial review into practical travel decisions.", lastModified: editorialLastModified, resultCount: 3, confidence: "high", uniqueInsightCount: 3, internalLinkCount: 3,
  }));
  const guidedDestinations = activeDestinations.filter((destination) => destinationGuidesBySlug.has(destination.slug));
  pages.push(makePage({
    id: `destinations-${locale}`, pageType: "destinations", locale, path: `/${locale}/stargazing-destinations/`, alternatePaths: Object.fromEntries(config.locales.map((item) => [item, `/${item}/stargazing-destinations/`])),
    title: locale === "de" ? "Reiseziele für Sternbeobachtung nach Kontinent und Land" : "Stargazing destinations by continent and country",
    h1: locale === "de" ? "Reiseziele für dunkle Himmel" : "Destinations for dark skies",
    description: locale === "de" ? "Alle geprüften Dark-Sky-Reiseziele nach Kontinent und Land, jeweils mit quellenbasiertem Himmelsführer, Zugangshinweisen und Monatsvergleich." : "Every reviewed dark-sky destination by continent and country, each with a source-backed sky guide, access notes and a month-by-month comparison.",
    lastModified: latestTimestamp(dataLastModified, ...destinationGuides.map((guide) => guide.lastReviewedAt)), resultCount: guidedDestinations.length, confidence: "high", uniqueInsightCount: guidedDestinations.length, internalLinkCount: guidedDestinations.length + 1,
  }));
  for (const destination of activeDestinations) {
    const path = `/${locale}/stargazing-destinations/${destination.slug}/`;
    const published = readJson<DestinationMonthlySummary>(publicPath(`monthly/destinations/${destination.slug}.json`));
    const destinationScores = published.months;
    const confidence = destinationScores.some((score) => score.confidenceLevel === "low") ? "low" : destinationScores.some((score) => score.confidenceLevel === "moderate") ? "moderate" : "high";
    const editorialGuide = destinationGuidesBySlug.get(destination.slug);
    pages.push(makePage({
      id: `destination-${destination.slug}-${locale}`, pageType: "destination", locale, path, alternatePaths: Object.fromEntries(config.locales.map((item) => [item, `/${item}/stargazing-destinations/${destination.slug}/`])),
      title: editorialGuide?.seoTitle[locale] ?? (locale === "de" ? `${destination.name} · Sternbeobachtung` : `${destination.name} · Stargazing destination`), h1: destination.name,
      description: editorialGuide?.seoDescription[locale] ?? (locale === "de" ? `Himmelsführer für ${destination.name}.` : `Dark-sky guide for ${destination.name}.`), lastModified: editorialGuide ? latestTimestamp(dataLastModified, editorialGuide.lastReviewedAt) : dataLastModified, resultCount: destinationScores.length, confidence: editorialGuide ? "high" : confidence, uniqueInsightCount: editorialGuide ? editorialGuide.sections.length + editorialGuide.fieldNotes.length + 1 : destinationScores.length >= 3 ? 3 : destinationScores.length, internalLinkCount: editorialGuide ? 4 : 1,
      travelEligible: seed.sites.some((site) => site.destinationId === destination.id && isTravelEligibleSite(site)),
      forceNoindexReason: destinationIndexHolds.get(destination.id) ?? (!editorialGuide ? "editorial-guide-pending" : repetitiveEditorialDestinationIds.has(destination.id) ? "repetitive-editorial-copy" : undefined),
    }));
  }
  for (const event of events) {
    const path = `/${locale}/meteor-showers/${event.year}/${event.slug}/`;
    pages.push(makePage({
      id: `meteor-${event.year}-${event.slug}-${locale}`, pageType: "meteor-shower", locale, path, alternatePaths: Object.fromEntries(config.locales.map((item) => [item, `/${item}/meteor-showers/${event.year}/${event.slug}/`])),
      title: `${event.name[locale]} ${event.year}`, h1: `${event.name[locale]} ${event.year}`,
      description: locale === "de"
        ? `Plane die Beobachtung der ${event.name[locale]} ${event.year} mit Maximum, Mondbedingungen und geprüften Zielen für eine praktische Sternennacht.`
        : `Plan the ${event.name[locale]} ${event.year} with peak timing, Moon conditions, and reviewed destinations for a practical observing night.`,
      resultCount: event.topSites.length, confidence: event.confidenceLevel, uniqueInsightCount: event.topSites.length >= 2 ? 3 : event.topSites.length, internalLinkCount: event.topDestinations.length + 2,
      lastModified: event.verifiedAt,
      forceNoindexReason: "editorial-depth-pending",
    }));
  }
  for (const trip of shortTrips) {
    const path = `/${locale}/short-trips/${trip.originSlug}/`;
    const hasResults = trip.entries.length > 0;
    pages.push(makePage({
      id: `short-trip-${trip.originSlug}-${locale}`, pageType: "short-trip", locale, path, alternatePaths: Object.fromEntries(config.locales.map((item) => [item, `/${item}/short-trips/${trip.originSlug}/`])),
      title: locale === "de" ? `Kurze Sternreisen ab ${trip.originName}` : `Short stargazing trips from ${trip.originName}`, h1: locale === "de" ? `Ab ${trip.originName}` : `From ${trip.originName}`,
      description: hasResults
        ? locale === "de"
          ? `Vergleiche geprüfte Dark-Sky-Ziele bis ${trip.maxShortTripKm} km ab ${trip.originName}, eingeordnet nach historischen Sternbeobachtungsbedingungen und Entfernung.`
          : `Compare reviewed dark-sky destinations within ${trip.maxShortTripKm} km of ${trip.originName}, ranked by historical stargazing conditions and distance.`
        : locale === "de" ? `Derzeit erfüllt kein geprüftes Ziel die Kriterien für eine kurze Sternreise ab ${trip.originName}.` : `No reviewed destination currently meets the criteria for a short stargazing trip from ${trip.originName}.`,
      resultCount: trip.entries.length, confidence: trip.entries[0]?.confidenceLevel ?? "low", uniqueInsightCount: trip.entries.length >= 2 ? 3 : trip.entries.length, internalLinkCount: trip.entries.length + activeDestinations.length,
      lastModified: dataLastModified,
      forceNoindexReason: hasResults ? "editorial-depth-pending" : "no-qualifying-destinations",
    }));
  }
  for (const guide of gearGuides) {
    const editoriallyReady = isGearGuideEditorialReady(guide);
    const path = `/${locale}/gear/${guide.slug}/`;
    pages.push(makePage({
      id: `gear-guide-${guide.slug}-${locale}`, pageType: "gear-guide", locale, path, alternatePaths: Object.fromEntries(config.locales.map((item) => [item, `/${item}/gear/${guide.slug}/`])),
      title: guide.title[locale], h1: guide.title[locale], description: guide.summary[locale], lastModified: guide.lastReviewedAt, resultCount: guide.items.length, confidence: editoriallyReady ? "high" : "low", uniqueInsightCount: editoriallyReady ? guide.buyingCriteria.length + guide.tradeoffs[locale].length : 1, internalLinkCount: editoriallyReady ? editoriallyReadyGearGuides.length + seed.destinations.length : 1,
      forceNoindexReason: editoriallyReady ? undefined : "editorial-comparison-pending",
    }));
  }
}

const blogPath = "/en/blog/";
pages.push(makePage({
  id: "blog-en", pageType: "blog", locale: "en", path: blogPath, alternatePaths: { en: blogPath },
  title: "Stargazing data stories and field notes", h1: "Better questions for darker nights.",
  description: "Original analyses of stargazing seasons, darkness, climate, elevation, access, and trip trade-offs using the Stargazing Index dataset.",
  lastModified: latestTimestamp(...blogPosts.map((post) => post.lastReviewedAt)), resultCount: blogPosts.length, confidence: "high", uniqueInsightCount: blogPosts.length, internalLinkCount: blogPosts.length + 1,
}));
for (const summary of blogPosts) {
  const post = readJson<BlogPost>(publicPath(`editorial/blog/${summary.slug}.json`));
  const path = `/en/blog/${post.slug}/`;
  pages.push(makePage({
    id: `blog-post-${post.slug}-en`, pageType: "blog-post", locale: "en", path, alternatePaths: { en: path },
    title: post.title, h1: post.title, description: post.seoDescription, lastModified: post.lastReviewedAt,
    resultCount: post.blocks.length, confidence: "high", uniqueInsightCount: post.metrics.length + post.blocks.filter((block) => block.kind === "prose").length,
    internalLinkCount: post.relatedDestinationSlugs.length + 2,
  }));
}

writeJson(publicPath("seo/registry.json"), { version: 1, siteUrl: config.siteUrl, pages });
console.log(`Built SEO registry for ${pages.length} localized static pages (${pages.filter((page) => page.indexable).length} indexable).`);
