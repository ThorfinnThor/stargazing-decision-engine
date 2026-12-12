import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { Body, Observer, SearchRiseSet } from "astronomy-engine";

import { blogPostSources } from "../../data-config/editorial/blog-posts.js";
import type { BlogMetric, BlogPost, BlogPostBlock, BlogPostSummary, CalendarFile, Destination, ImageManifest, MeteorShowerEvent, MonthlySiteScore, ObservationSite, ShortTripFile } from "../../lib/data/types.js";
import type { Era5ClimateSnapshot } from "../../lib/climate/era5/types.js";
import type { BlackMarbleSnapshot } from "../../lib/darkness/black-marble/types.js";
import type { DemSnapshot } from "../../lib/elevation/dem/types.js";
import type { ShortTripScoringConfig } from "../../lib/trips/short-trips.js";
import { computeSkyComparison, parseCitySkyRows, type CitySkyFile } from "../../lib/astronomy/light-pollution.js";
import { buildCalendarNight, localDateTimeToUtc, localIso, type CalendarConfig } from "../../lib/astronomy/calendar.js";
import { computeSky } from "../../lib/astronomy/compute-sky.js";
import { j2000AltitudeDeg } from "../../lib/astronomy/milky-way.js";
import type { BrightStarCatalog, CatalogStar } from "../../lib/astronomy/types.js";
import { publicPath, readJson, root, writeJson } from "../pipeline/io.js";

interface SeedData { destinations: Destination[]; sites: ObservationSite[] }
interface SiteMonthlyFile { scores: MonthlySiteScore[] }
interface DatasetOutput { metrics: BlogMetric[]; block: BlogPostBlock; relatedDestinationSlugs?: string[] }

const seed = readJson<SeedData>(resolve(root, "generated/intermediate/seed.normalized.json"));
const images = readJson<ImageManifest>(publicPath("images/manifest.json"));
const destinationsBySlug = new Map(seed.destinations.map((destination) => [destination.slug, destination]));
const sitesById = new Map(seed.sites.map((site) => [site.id, site]));
const monthNames = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function round(value: number, digits = 1) {
  return Number(value.toFixed(digits));
}

function average(values: number[]) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function context(slug: string) {
  const destination = destinationsBySlug.get(slug);
  if (!destination) throw new Error(`Unknown blog destination: ${slug}`);
  const destinationMonthly = readJson<{ siteId: string; dataStatus: "real" | "seed" }>(publicPath(`monthly/destinations/${slug}.json`));
  const site = sitesById.get(destinationMonthly.siteId);
  if (!site) throw new Error(`Missing representative site for blog destination: ${slug}`);
  const monthly = readJson<SiteMonthlyFile>(publicPath(`monthly/sites/${site.slug}.json`)).scores;
  const climate = readJson<Era5ClimateSnapshot>(resolve(root, `data-snapshots/climate/${site.slug}.json`));
  return { destination, site, monthly, climate, dataStatus: destinationMonthly.dataStatus };
}

function table(heading: string, introduction: string, columns: string[], rows: string[][], note: string): BlogPostBlock {
  return { kind: "table", heading, introduction, columns, rows, note };
}

function monthlyAtlas(): DatasetOutput {
  const eligible = seed.destinations.filter((destination) => destination.active).map((destination) => context(destination.slug))
    .filter((item) => item.dataStatus === "real" && (item.site.publicAccess === "yes" || item.site.publicAccess === "limited"));
  const used = new Set<string>();
  const selections = monthNames.map((_, index) => {
    const month = index + 1;
    const winner = eligible
      .filter((item) => !used.has(item.destination.slug) && item.monthly.find((score) => score.month === month)?.confidenceLevel === "high")
      .sort((left, right) => {
        const leftScore = left.monthly.find((score) => score.month === month)?.stargazingTrip ?? -1;
        const rightScore = right.monthly.find((score) => score.month === month)?.stargazingTrip ?? -1;
        return rightScore - leftScore || left.destination.name.localeCompare(right.destination.name);
      })[0];
    if (!winner) throw new Error(`No eligible monthly-atlas destination for month ${month}`);
    used.add(winner.destination.slug);
    return [month, winner.destination.slug] as const;
  });
  const rows = selections.map(([month, slug]) => {
    const { destination, site, monthly, climate } = context(slug);
    const score = monthly.find((item) => item.month === month);
    const weather = climate.months.find((item) => item.month === month);
    if (!score || !weather) throw new Error(`${slug}: missing month ${month}`);
    return [
      monthNames[month - 1], destination.name, destination.countryName, String(score.stargazingTrip),
      String(score.skyQuality), String(score.tripComfort), `${round((weather.clearNightProbability ?? 0) * 100)}%`,
      site.publicAccess === "yes" ? "Public" : "Limited",
    ];
  });
  return {
    metrics: [
      { label: "Destinations assessed", value: String(seed.destinations.filter((item) => item.active).length), note: "Active catalog with real monthly score files" },
      { label: "Monthly selections", value: "12", note: "One non-repeating destination per month" },
      { label: "Climate baseline", value: "1991–2020", note: "Historical ERA5 normal, not a forecast" },
    ] satisfies BlogMetric[],
    block: table(
      "The 12-stop atlas",
      "The score columns use a 0–100 scale. Clear nights are the historical monthly probability at the representative site; access is the reviewed catalog status.",
      ["Month", "Destination", "Country", "Trip", "Sky", "Comfort", "Clear nights", "Access"],
      rows,
      "Selection rule: highest monthly Stargazing Trip score among eligible real-data destinations, with no destination used twice. This creates variety; it is not an absolute global ranking.",
    ),
    relatedDestinationSlugs: selections.map(([, slug]) => slug),
  };
}

function darknessVersusClear(): DatasetOutput {
  const slugs = ["namibrand", "great-barrier-island", "kangaroo-island", "rakiura", "death-valley", "richtersveld"];
  const values = slugs.map((slug) => {
    const { destination, site, monthly, climate } = context(slug);
    return {
      destination: destination.name,
      darkness: average(monthly.map((item) => item.darknessScore)),
      clear: average(climate.months.map((item) => item.clearNightProbability ?? 0)) * 100,
      sky: average(monthly.map((item) => item.skyQuality)),
      trip: average(monthly.map((item) => item.stargazingTrip)),
      access: site.publicAccess === "yes" ? "Public" : "Limited",
    };
  });
  const maxClear = Math.max(...values.filter((item) => item.darkness === 100).map((item) => item.clear));
  const minClear = Math.min(...values.filter((item) => item.darkness === 100).map((item) => item.clear));
  return {
    metrics: [
      { label: "Darkness leaders", value: String(values.filter((item) => item.darkness === 100).length), note: "Selected sites scoring 100 for darkness" },
      { label: "Clear-night spread", value: `${round(minClear)}–${round(maxClear)}%`, note: "Among those 100-darkness sites" },
      { label: "Independent signals", value: "2", note: "Artificial light and cloud climate" },
    ] satisfies BlogMetric[],
    block: table(
      "Six dark sites, six different weather profiles",
      "Annual values are simple means across the twelve monthly rows. They make the structural contrast visible; use monthly data for an actual trip.",
      ["Destination", "Darkness", "Clear nights", "Sky quality", "Trip score", "Access"],
      values.map((item) => [item.destination, String(round(item.darkness)), `${round(item.clear)}%`, String(round(item.sky)), String(round(item.trip)), item.access]),
      "Darkness comes from the calibrated artificial-light layer. Clear-night probability comes from ERA5 cloud history. A perfect score in one column does not imply a perfect result in the other.",
    ),
  };
}

function altitudeVersusDarkness(): DatasetOutput {
  const slugs = ["hanle", "mauna-kea", "cerro-paranal", "great-basin", "kalbarri", "richtersveld", "great-barrier-island", "rakiura"];
  const values = slugs.map((slug) => {
    const { destination, site, monthly } = context(slug);
    return {
      destination: destination.name,
      elevation: site.elevationM ?? 0,
      darkness: average(monthly.map((item) => item.darknessScore)),
      sky: average(monthly.map((item) => item.skyQuality)),
      trip: average(monthly.map((item) => item.stargazingTrip)),
      access: site.publicAccess === "yes" ? "Public" : "Limited",
    };
  });
  return {
    metrics: [
      { label: "Elevation range", value: `${Math.min(...values.map((item) => item.elevation)).toLocaleString("en-US")}–${Math.max(...values.map((item) => item.elevation)).toLocaleString("en-US")} m`, note: "Representative sites in this comparison" },
      { label: "Low-site darkness", value: "90–100", note: "Selected sites below 200 metres" },
      { label: "Variables shown", value: "5", note: "Height, darkness, sky, trip, and access" },
    ] satisfies BlogMetric[],
    block: table(
      "Height and darkness side by side",
      "The comparison deliberately mixes high and low sites. Annual Sky Quality and Trip scores are simple means of the twelve published monthly values.",
      ["Destination", "Elevation", "Darkness", "Sky quality", "Trip score", "Access"],
      values.map((item) => [item.destination, `${item.elevation.toLocaleString("en-US")} m`, String(round(item.darkness)), String(round(item.sky)), String(round(item.trip)), item.access]),
      "A low site can be extremely dark; a high site can carry a lower darkness score. Access labels do not replace current official visitor rules.",
    ),
  };
}

function longestNightVersusBestMonth(): DatasetOutput {
  const slugs = ["wood-buffalo", "rakiura", "waterton-lakes", "galloway", "jasper", "central-idaho"];
  const values = slugs.map((slug) => {
    const { destination, monthly, climate } = context(slug);
    const longest = climate.months.reduce((best, item) => item.astronomicalHourCount / item.sampleYearCount > best.astronomicalHourCount / best.sampleYearCount ? item : best);
    const best = monthly.reduce((winner, item) => item.stargazingTrip > winner.stargazingTrip ? item : winner);
    const bestClimate = climate.months.find((item) => item.month === best.month);
    const longestScore = monthly.find((item) => item.month === longest.month);
    if (!bestClimate || !longestScore) throw new Error(`${slug}: incomplete seasonal comparison`);
    return {
      destination: destination.name,
      longestMonth: monthNames[longest.month - 1],
      longestHours: longest.astronomicalHourCount / longest.sampleYearCount,
      longestClear: (longest.clearNightProbability ?? 0) * 100,
      longestTrip: longestScore.stargazingTrip,
      bestMonth: monthNames[best.month - 1],
      bestHours: bestClimate.astronomicalHourCount / bestClimate.sampleYearCount,
      bestClear: (bestClimate.clearNightProbability ?? 0) * 100,
      bestTrip: best.stargazingTrip,
    };
  });
  const largestGain = Math.max(...values.map((item) => item.bestTrip - item.longestTrip));
  return {
    metrics: [
      { label: "Destinations compared", value: String(values.length), note: "Northern and southern high-latitude examples" },
      { label: "Largest score gain", value: `+${largestGain}`, note: "Best month versus longest-night month" },
      { label: "Result", value: "6 of 6", note: "Best trip month falls outside longest-night month" },
    ] satisfies BlogMetric[],
    block: table(
      "Longer darkness versus the stronger trip month",
      "Astronomical hours are average totals for the calendar month across the climate sample. Clear nights and scores refer to the same representative site.",
      ["Destination", "Longest-night month", "Hours", "Clear", "Trip", "Best trip month", "Hours", "Clear", "Trip"],
      values.map((item) => [item.destination, item.longestMonth, String(round(item.longestHours)), `${round(item.longestClear)}%`, String(item.longestTrip), item.bestMonth, String(round(item.bestHours)), `${round(item.bestClear)}%`, String(item.bestTrip)]),
      "More astronomical hours do not guarantee more usable observing. Monthly totals also reflect the number of days in the month; the comparison is for travel planning, not a nightly darkness-duration model.",
    ),
  };
}

function accessVersusScore(): DatasetOutput {
  const eligible = seed.destinations.filter((destination) => destination.active).map((destination) => context(destination.slug))
    .filter((item) => item.dataStatus === "real" && (item.site.publicAccess === "yes" || item.site.publicAccess === "limited"));
  const values = eligible.map(({ destination, site, monthly }) => {
    const best = monthly.reduce((winner, item) => item.stargazingTrip > winner.stargazingTrip ? item : winner);
    return {
      slug: destination.slug,
      destination: destination.name,
      access: site.publicAccess,
      trip: average(monthly.map((item) => item.stargazingTrip)),
      sky: average(monthly.map((item) => item.skyQuality)),
      bestMonth: monthNames[best.month - 1],
      bestTrip: best.stargazingTrip,
    };
  });
  const selected = (["yes", "limited"] as const).flatMap((access) => values
    .filter((item) => item.access === access)
    .sort((left, right) => right.trip - left.trip || left.destination.localeCompare(right.destination))
    .slice(0, 4));
  const publicLeader = selected.find((item) => item.access === "yes");
  const limitedLeader = selected.find((item) => item.access === "limited");
  if (!publicLeader || !limitedLeader) throw new Error("Insufficient access groups for blog comparison");
  return {
    metrics: [
      { label: "Destinations compared", value: String(selected.length), note: "Four public and four limited-access leaders" },
      { label: "Public benchmark", value: String(round(publicLeader.trip)), note: `${publicLeader.destination} annual Trip score` },
      { label: "Limited benchmark", value: String(round(limitedLeader.trip)), note: `${limitedLeader.destination} annual Trip score` },
    ] satisfies BlogMetric[],
    block: table(
      "Eight high-scoring destinations, two access realities",
      "Annual values are simple means of the twelve published monthly rows. The access label describes the reviewed representative site and must be checked against current official rules.",
      ["Destination", "Access", "Annual trip", "Sky quality", "Best month", "Best-month trip"],
      selected.map((item) => [item.destination, item.access === "yes" ? "Public" : "Limited", String(round(item.trip)), String(round(item.sky)), item.bestMonth, String(item.bestTrip)]),
      "Selection rule: the four highest annual Stargazing Trip means in each access group among active destinations with real score data. Limited may mean booking, guest-only use, permits, seasonal operation, a controlled visitor footprint, or route constraints.",
    ),
    relatedDestinationSlugs: selected.map((item) => item.slug),
  };
}

function dewRiskSpectrum(): DatasetOutput {
  const values = seed.destinations.filter((destination) => destination.active).map((destination) => context(destination.slug))
    .filter((item) => item.dataStatus === "real" && (item.site.publicAccess === "yes" || item.site.publicAccess === "limited"))
    .map(({ destination, site, monthly, climate }) => ({
      slug: destination.slug,
      destination: destination.name,
      access: site.publicAccess,
      clear: average(climate.months.map((item) => item.clearNightProbability ?? 0)) * 100,
      dew: average(climate.months.map((item) => item.dewRiskProbability ?? 0)) * 100,
      trip: average(monthly.map((item) => item.stargazingTrip)),
    }))
    .sort((left, right) => left.dew - right.dew || left.destination.localeCompare(right.destination));
  const dry = values.slice(0, 4);
  const damp = values.slice(-4).sort((left, right) => right.dew - left.dew || left.destination.localeCompare(right.destination));
  const selected = [...dry.map((item) => ({ ...item, group: "Drier end" })), ...damp.map((item) => ({ ...item, group: "Dew-prone end" }))];
  return {
    metrics: [
      { label: "Destinations compared", value: String(selected.length), note: "Four at each end of the catalog distribution" },
      { label: "Drier-end range", value: `${round(Math.min(...dry.map((item) => item.dew)))}–${round(Math.max(...dry.map((item) => item.dew)))}%`, note: "Annual mean nighttime dew-risk probability" },
      { label: "Dew-prone range", value: `${round(Math.min(...damp.map((item) => item.dew)))}–${round(Math.max(...damp.map((item) => item.dew)))}%`, note: "Annual mean nighttime dew-risk probability" },
    ] satisfies BlogMetric[],
    block: table(
      "The two ends of the historical dew-risk spectrum",
      "Clear-night and dew-risk percentages are separate annual means from the 1991–2020 ERA5 snapshot. They should not be multiplied or read as a joint probability.",
      ["Signal group", "Destination", "Clear nights", "Dew risk", "Trip score", "Access"],
      selected.map((item) => [item.group, item.destination, `${round(item.clear)}%`, `${round(item.dew)}%`, String(round(item.trip)), item.access === "yes" ? "Public" : "Limited"]),
      "The comparison uses the representative site for each destination. The reanalysis grid cannot resolve every local fog pocket, waterside surface, sheltered valley, or exposed ridge.",
    ),
    relatedDestinationSlugs: selected.map((item) => item.slug),
  };
}

function windRiskSpectrum(): DatasetOutput {
  const values = seed.destinations.filter((destination) => destination.active).map((destination) => context(destination.slug))
    .filter((item) => item.dataStatus === "real" && (item.site.publicAccess === "yes" || item.site.publicAccess === "limited"))
    .map(({ destination, site, monthly, climate }) => {
      const windValues = climate.months.map((item) => item.highWindHourProbability).filter((value): value is number => value !== null);
      const clearValues = climate.months.map((item) => item.clearNightProbability).filter((value): value is number => value !== null);
      return {
        slug: destination.slug,
        destination: destination.name,
        access: site.publicAccess,
        clear: average(clearValues) * 100,
        wind: average(windValues) * 100,
        trip: average(monthly.map((item) => item.stargazingTrip)),
      };
    })
    .sort((left, right) => left.wind - right.wind || left.destination.localeCompare(right.destination));
  const calm = values.slice(0, 4);
  const windy = values.slice(-4).sort((left, right) => right.wind - left.wind || left.destination.localeCompare(right.destination));
  const selected = [...calm.map((item) => ({ ...item, group: "Calmer end" })), ...windy.map((item) => ({ ...item, group: "Windier end" }))];
  return {
    metrics: [
      { label: "Destinations compared", value: String(selected.length), note: "Four at each end of the catalog distribution" },
      { label: "Calmer-end range", value: `${round(Math.min(...calm.map((item) => item.wind)))}–${round(Math.max(...calm.map((item) => item.wind)))}%`, note: "Annual mean share of astronomical-night hours at or above 30 km/h" },
      { label: "Windier-end range", value: `${round(Math.min(...windy.map((item) => item.wind)))}–${round(Math.max(...windy.map((item) => item.wind)))}%`, note: "Annual mean share of astronomical-night hours at or above 30 km/h" },
    ] satisfies BlogMetric[],
    block: table(
      "The two ends of the historical wind-risk spectrum",
      "Clear-night and high-wind percentages are separate means across months with astronomical-night observations in the 1991–2020 ERA5 snapshot. They are comparison signals, not a joint probability.",
      ["Signal group", "Destination", "Clear nights", "High-wind hours", "Trip score", "Access"],
      selected.map((item) => [item.group, item.destination, `${round(item.clear)}%`, `${round(item.wind)}%`, String(round(item.trip)), item.access === "yes" ? "Public" : "Limited"]),
      "The pipeline defines a high-wind hour as at least 30 km/h at the ERA5 10-metre wind level. The reanalysis grid cannot resolve every exposed ridge, sheltered hollow, gust, or obstruction at the representative site.",
    ),
    relatedDestinationSlugs: selected.map((item) => item.slug),
  };
}

function seasonalScoreStability(): DatasetOutput {
  const values = seed.destinations.filter((destination) => destination.active).map((destination) => context(destination.slug))
    .filter((item) => item.dataStatus === "real" && (item.site.publicAccess === "yes" || item.site.publicAccess === "limited"))
    .map(({ destination, site, monthly }) => {
      const best = monthly.reduce((winner, item) => item.stargazingTrip > winner.stargazingTrip ? item : winner);
      const weakest = monthly.reduce((winner, item) => item.stargazingTrip < winner.stargazingTrip ? item : winner);
      return {
        slug: destination.slug,
        destination: destination.name,
        access: site.publicAccess,
        spread: best.stargazingTrip - weakest.stargazingTrip,
        bestMonth: monthNames[best.month - 1],
        bestTrip: best.stargazingTrip,
        weakestMonth: monthNames[weakest.month - 1],
        weakestTrip: weakest.stargazingTrip,
      };
    })
    .sort((left, right) => left.spread - right.spread || left.destination.localeCompare(right.destination));
  const stable = values.slice(0, 4);
  const seasonal = values.slice(-4).sort((left, right) => right.spread - left.spread || left.destination.localeCompare(right.destination));
  const selected = [...stable.map((item) => ({ ...item, group: "More stable" })), ...seasonal.map((item) => ({ ...item, group: "More seasonal" }))];
  return {
    metrics: [
      { label: "Destinations compared", value: String(selected.length), note: "Four at each end of the monthly score-spread distribution" },
      { label: "Stable-end spread", value: `${Math.min(...stable.map((item) => item.spread))}–${Math.max(...stable.map((item) => item.spread))}`, note: "Points between strongest and weakest month" },
      { label: "Seasonal-end spread", value: `${Math.min(...seasonal.map((item) => item.spread))}–${Math.max(...seasonal.map((item) => item.spread))}`, note: "Points between strongest and weakest month" },
    ] satisfies BlogMetric[],
    block: table(
      "Stable profiles and narrow seasonal windows",
      "The spread is the difference between the highest and lowest published monthly Stargazing Trip score for the same representative site. A smaller spread means greater score stability, not necessarily a higher score.",
      ["Pattern", "Destination", "Score spread", "Strongest month", "Trip", "Weakest month", "Trip", "Access"],
      selected.map((item) => [item.group, item.destination, String(item.spread), item.bestMonth, String(item.bestTrip), item.weakestMonth, String(item.weakestTrip), item.access === "yes" ? "Public" : "Limited"]),
      "A monthly score of zero can reflect the absence of astronomical darkness at the representative site's latitude. The comparison describes the shape of the published annual profile; it is not a forecast for a specific night.",
    ),
    relatedDestinationSlugs: selected.map((item) => item.slug),
  };
}

function goodVersusClearNight(): DatasetOutput {
  const values = seed.destinations.filter((destination) => destination.active).map((destination) => context(destination.slug))
    .filter((item) => item.dataStatus === "real" && (item.site.publicAccess === "yes" || item.site.publicAccess === "limited"))
    .map(({ destination, site, monthly, climate }) => {
      const validMonths = climate.months.filter((item) => item.clearNightProbability !== null && item.goodNightProbability !== null);
      const clear = average(validMonths.map((item) => item.clearNightProbability as number)) * 100;
      const good = average(validMonths.map((item) => item.goodNightProbability as number)) * 100;
      return {
        slug: destination.slug,
        destination: destination.name,
        access: site.publicAccess,
        clear,
        good,
        gain: good - clear,
        trip: average(monthly.map((item) => item.stargazingTrip)),
      };
    })
    .sort((left, right) => right.gain - left.gain || left.destination.localeCompare(right.destination))
    .slice(0, 8);
  return {
    metrics: [
      { label: "Destinations compared", value: String(values.length), note: "Largest catalog gaps between the two cloud thresholds" },
      { label: "Largest added window", value: `+${round(Math.max(...values.map((item) => item.gain)))} points`, note: "Good-night minus clear-night probability" },
      { label: "Required sequence", value: "3 hours", note: "Consecutive dry astronomical-night hours" },
    ] satisfies BlogMetric[],
    block: table(
      "Where a wider cloud tolerance changes the historical odds",
      "Both columns are simple means across months with astronomical-night observations in the 1991–2020 ERA5 snapshot. A clear night needs a three-hour dry sequence at no more than 20% cloud cover; a good night uses the same rule at no more than 40%.",
      ["Destination", "Clear-night", "Good-night", "Added window", "Trip score", "Access"],
      values.map((item) => [item.destination, `${round(item.clear)}%`, `${round(item.good)}%`, `+${round(item.gain)} points`, String(round(item.trip)), item.access === "yes" ? "Public" : "Limited"]),
      "Selection rule: the eight largest good-night minus clear-night gaps among active real-data destinations with public or limited representative-site access. The two percentages are historical monthly aggregates, not forecasts for a specific night.",
    ),
    relatedDestinationSlugs: values.map((item) => item.slug),
  };
}

function bestMonthTemperatureRange(): DatasetOutput {
  const values = seed.destinations.filter((destination) => destination.active).map((destination) => context(destination.slug))
    .filter((item) => item.dataStatus === "real" && (item.site.publicAccess === "yes" || item.site.publicAccess === "limited"))
    .map(({ destination, site, monthly, climate }) => {
      const best = monthly.reduce((winner, item) => item.stargazingTrip > winner.stargazingTrip ? item : winner);
      const weather = climate.months.find((item) => item.month === best.month);
      return {
        slug: destination.slug,
        destination: destination.name,
        access: site.publicAccess,
        bestMonth: monthNames[best.month - 1],
        bestTrip: best.stargazingTrip,
        meanTemp: weather?.nightTempMeanC ?? null,
        p10Temp: weather?.nightTempP10C ?? null,
      };
    })
    .filter((item): item is typeof item & { meanTemp: number; p10Temp: number } => item.bestTrip >= 75 && item.meanTemp !== null && item.p10Temp !== null)
    .sort((left, right) => left.meanTemp - right.meanTemp || left.destination.localeCompare(right.destination));
  const colder = values.slice(0, 4);
  const warmer = values.slice(-4).sort((left, right) => right.meanTemp - left.meanTemp || left.destination.localeCompare(right.destination));
  const selected = [...colder.map((item) => ({ ...item, group: "Colder window" })), ...warmer.map((item) => ({ ...item, group: "Warmer window" }))];
  return {
    metrics: [
      { label: "High-score windows", value: String(values.length), note: "Best months with a Trip score of at least 75" },
      { label: "Coldest selected mean", value: `${round(Math.min(...colder.map((item) => item.meanTemp)))}°C`, note: "Historical astronomical-night mean in the best month" },
      { label: "Warmest selected mean", value: `${round(Math.max(...warmer.map((item) => item.meanTemp)))}°C`, note: "Historical astronomical-night mean in the best month" },
    ] satisfies BlogMetric[],
    block: table(
      "The cold and warm ends of high-scoring best months",
      "For each eligible destination, we found its highest published monthly Stargazing Trip score. Among best months scoring at least 75, the table shows the four lowest and four highest ERA5 astronomical-night mean temperatures.",
      ["Temperature group", "Destination", "Best month", "Trip", "Night mean", "Night P10", "Access"],
      selected.map((item) => [item.group, item.destination, item.bestMonth, String(item.bestTrip), `${round(item.meanTemp)}°C`, `${round(item.p10Temp)}°C`, item.access === "yes" ? "Public" : "Limited"]),
      "P10 is the temperature below which 10% of historical astronomical-night hours fall in that month. ERA5 represents a broad grid cell at two metres above the model surface; it is not a campsite, valley, or summit forecast.",
    ),
    relatedDestinationSlugs: selected.map((item) => item.slug),
  };
}

function meteorShowers2027(): DatasetOutput {
  const eventRoot = publicPath("events/meteor-showers/2027");
  const events = readdirSync(eventRoot)
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map((file) => readJson<MeteorShowerEvent>(resolve(eventRoot, file)))
    .filter((event) => event.indexable && event.topDestinations.length > 0 && event.viewingScore !== null)
    .sort((left, right) => (right.viewingScore ?? -1) - (left.viewingScore ?? -1) || left.name.en.localeCompare(right.name.en));
  const rows = events.map((event) => {
    const top = event.topDestinations[0];
    const [, month, day] = event.peakDate.split("-").map(Number);
    return {
      name: event.name.en,
      peakDate: `${monthNames[month - 1]} ${day}`,
      zhr: event.referenceZhr,
      moon: top.moonConditions.moonIlluminationFraction,
      moonless: top.moonConditions.moonlessHours,
      destination: top.destinationName,
      destinationSlug: top.destinationSlug,
      viewingScore: top.viewingScore,
    };
  });
  const illumination = rows.map((item) => item.moon).filter((value): value is number => value !== null);
  return {
    metrics: [
      { label: "Showers compared", value: String(rows.length), note: "Indexable events in the committed 2027 calendar" },
      { label: "Peak Moon range", value: `${round(Math.min(...illumination) * 100)}–${round(Math.max(...illumination) * 100)}%`, note: "At each event's highest-ranked destination" },
      { label: "Reference ZHR range", value: `${Math.min(...rows.map((item) => item.zhr ?? Infinity))}–${Math.max(...rows.map((item) => item.zhr ?? -Infinity))}`, note: "IMO reference values, not predicted observed counts" },
    ] satisfies BlogMetric[],
    block: table(
      "Eleven 2027 meteor-shower peaks under very different Moon conditions",
      "Rows are ordered by the published viewing score at each shower's highest-ranked destination. The score combines historical monthly sky quality with event-night Moon and radiant geometry; it does not forecast clouds or meteor counts.",
      ["Meteor shower", "Peak date", "Reference ZHR", "Moon illuminated", "Moonless hours", "Top destination", "Viewing score"],
      rows.map((item) => [item.name, item.peakDate, item.zhr === null ? "Not stated" : String(item.zhr), item.moon === null ? "Unknown" : `${round(item.moon * 100)}%`, `${round(item.moonless)} h`, item.destination, String(round(item.viewingScore))]),
      "The IMO source gives peak dates for these records but no exact UTC peak hour, so the pipeline evaluates the named local observing night. Reference ZHR is a standard ideal-rate descriptor, not a promise for one observer or location.",
    ),
    relatedDestinationSlugs: [...new Set(rows.map((item) => item.destinationSlug))],
  };
}

function milkyWayWindows2027(): DatasetOutput {
  const eligible = seed.destinations.filter((destination) => destination.active).map((destination) => context(destination.slug))
    .filter((item) => item.dataStatus === "real" && (item.site.publicAccess === "yes" || item.site.publicAccess === "limited"));
  const values = eligible.map(({ destination, site }) => {
    const nights = Array.from({ length: 12 }, (_, index) => readJson<CalendarFile>(publicPath(`calendar/${destination.slug}/2027-${String(index + 1).padStart(2, "0")}.json`)).nights).flat();
    const best = nights
      .filter((night) => night.milkyWayOpportunityScore !== null)
      .sort((left, right) => (right.milkyWayOpportunityScore ?? -1) - (left.milkyWayOpportunityScore ?? -1)
        || right.milkyWayStrongHours - left.milkyWayStrongHours
        || right.milkyWayUsefulHours - left.milkyWayUsefulHours
        || left.dateLocal.localeCompare(right.dateLocal))[0];
    if (!best) throw new Error(`${destination.slug}: no 2027 Milky Way calendar night`);
    return {
      slug: destination.slug,
      destination: destination.name,
      access: site.publicAccess,
      date: best.dateLocal,
      score: best.milkyWayOpportunityScore ?? 0,
      strongHours: best.milkyWayStrongHours,
      usefulHours: best.milkyWayUsefulHours,
      altitude: best.galacticCenterAltitudeMaxDeg ?? 0,
      moonlessHours: best.moonlessHours,
    };
  }).sort((left, right) => right.score - left.score
    || right.strongHours - left.strongHours
    || right.usefulHours - left.usefulHours
    || left.destination.localeCompare(right.destination))
    .slice(0, 8);
  const juneCount = values.filter((item) => item.date.slice(5, 7) === "06").length;
  return {
    metrics: [
      { label: "Destinations assessed", value: String(eligible.length), note: "Active real-data destinations with public or limited access" },
      { label: "Longest strong window", value: `${round(Math.max(...values.map((item) => item.strongHours)))} h`, note: "Milky Way core above the strong-altitude threshold during darkness" },
      { label: "June dates", value: `${juneCount} of ${values.length}`, note: "Selected best nights falling in June 2027" },
    ] satisfies BlogMetric[],
    block: table(
      "The eight longest high-scoring Milky Way windows in the 2027 calendar",
      "For each eligible destination, the pipeline selected its strongest 2027 night by Milky Way opportunity score, strong core hours, useful core hours, then date. The table shows the top eight destination-level results.",
      ["Destination", "Local date", "Opportunity", "Strong core", "Useful core", "Core max altitude", "Moonless", "Access"],
      values.map((item) => [item.destination, item.date, String(round(item.score)), `${round(item.strongHours)} h`, `${round(item.usefulHours)} h`, `${round(item.altitude)}°`, `${round(item.moonlessHours)} h`, item.access === "yes" ? "Public" : "Limited"]),
      "The astronomy calendar models Sun, Moon, and Galactic Centre geometry for the representative site. It does not include clouds, haze, smoke, terrain, vegetation, artificial light measured onsite, or current access conditions.",
    ),
    relatedDestinationSlugs: values.map((item) => item.slug),
  };
}

function driestVersusBestMonth(): DatasetOutput {
  const values = seed.destinations.filter((destination) => destination.active).map((destination) => context(destination.slug))
    .filter((item) => item.dataStatus === "real" && (item.site.publicAccess === "yes" || item.site.publicAccess === "limited"))
    .map(({ destination, site, monthly, climate }) => {
      const best = monthly.reduce((winner, item) => item.stargazingTrip > winner.stargazingTrip ? item : winner);
      const wetMonths = climate.months.filter((item): item is typeof item & { wetNightHourProbability: number } => item.wetNightHourProbability !== null);
      const driest = wetMonths.reduce((winner, item) => item.wetNightHourProbability < winner.wetNightHourProbability ? item : winner);
      const driestScore = monthly.find((item) => item.month === driest.month);
      const bestClimate = climate.months.find((item) => item.month === best.month);
      if (!driestScore || bestClimate?.wetNightHourProbability === null || bestClimate?.wetNightHourProbability === undefined) throw new Error(`${destination.slug}: incomplete rain comparison`);
      return {
        slug: destination.slug,
        destination: destination.name,
        access: site.publicAccess,
        driestMonth: driest.month,
        driestWet: driest.wetNightHourProbability * 100,
        driestTrip: driestScore.stargazingTrip,
        bestMonth: best.month,
        bestWet: bestClimate.wetNightHourProbability * 100,
        bestTrip: best.stargazingTrip,
        gain: best.stargazingTrip - driestScore.stargazingTrip,
      };
    });
  const differentMonthCount = values.filter((item) => item.bestMonth !== item.driestMonth).length;
  const selected = values
    .filter((item) => item.bestMonth !== item.driestMonth)
    .sort((left, right) => right.gain - left.gain || left.destination.localeCompare(right.destination))
    .slice(0, 8);
  return {
    metrics: [
      { label: "Destinations assessed", value: String(values.length), note: "Active real-data destinations with public or limited access" },
      { label: "Different best month", value: `${differentMonthCount} of ${values.length}`, note: "Driest month and highest Trip-score month do not match" },
      { label: "Largest score gain", value: `+${Math.max(...selected.map((item) => item.gain))}`, note: "Best trip month versus driest month in the selected cases" },
    ] satisfies BlogMetric[],
    block: table(
      "Where the driest month loses to the stronger overall window",
      "Wet hours are the share of astronomical-night hours meeting the precipitation threshold. The table retains the eight different-month cases with the largest Trip-score advantage.",
      ["Destination", "Driest month", "Wet hours", "Trip", "Best trip month", "Wet hours", "Trip", "Gain", "Access"],
      selected.map((item) => [item.destination, monthNames[item.driestMonth - 1], `${round(item.driestWet)}%`, String(item.driestTrip), monthNames[item.bestMonth - 1], `${round(item.bestWet)}%`, String(item.bestTrip), `+${item.gain}`, item.access === "yes" ? "Public" : "Limited"]),
      "Selection is based on the representative site's 1991–2020 ERA5 snapshot and published monthly scores. Wet-hour share is not a whole-night rain probability, and a small percentage difference should not be read as a forecast for booked dates.",
    ),
    relatedDestinationSlugs: selected.map((item) => item.slug),
  };
}

function multiNightClearExpectation(): DatasetOutput {
  const values = seed.destinations.filter((destination) => destination.active).map((destination) => context(destination.slug))
    .filter((item) => item.dataStatus === "real" && (item.site.publicAccess === "yes" || item.site.publicAccess === "limited"))
    .map(({ destination, site, monthly, climate }) => {
      const best = monthly.reduce((winner, item) => item.stargazingTrip > winner.stargazingTrip ? item : winner);
      const weather = climate.months.find((item) => item.month === best.month);
      return {
        slug: destination.slug,
        destination: destination.name,
        access: site.publicAccess,
        bestMonth: best.month,
        bestTrip: best.stargazingTrip,
        clear: weather?.clearNightProbability ?? null,
      };
    })
    .filter((item): item is typeof item & { clear: number } => item.bestTrip >= 75 && item.clear !== null)
    .sort((left, right) => left.clear - right.clear || left.destination.localeCompare(right.destination));
  const lower = values.slice(0, 4);
  const higher = values.slice(-4).sort((left, right) => right.clear - left.clear || left.destination.localeCompare(right.destination));
  const selected = [...lower.map((item) => ({ ...item, group: "Lower-clear window" })), ...higher.map((item) => ({ ...item, group: "Higher-clear window" }))];
  return {
    metrics: [
      { label: "High-score windows", value: String(values.length), note: "Best months with a Trip score of at least 75" },
      { label: "One-night range", value: `${round(Math.min(...selected.map((item) => item.clear)) * 100)}–${round(Math.max(...selected.map((item) => item.clear)) * 100)}%`, note: "Historical clear-night probability in the selected windows" },
      { label: "Five-night expectation", value: `${round(Math.min(...selected.map((item) => item.clear)) * 5)}–${round(Math.max(...selected.map((item) => item.clear)) * 5)}`, note: "Expected clear nights, not a guarantee" },
    ] satisfies BlogMetric[],
    block: table(
      "Expected clear nights across three trip lengths",
      "Every row is the destination's highest-scoring month and has a Trip score of at least 75. Expected counts multiply the historical monthly clear-night probability by trip length.",
      ["Reliability group", "Destination", "Best month", "Trip", "Clear-night probability", "1 night", "3 nights", "5 nights", "Access"],
      selected.map((item) => [item.group, item.destination, monthNames[item.bestMonth - 1], String(item.bestTrip), `${round(item.clear * 100)}%`, round(item.clear, 2).toFixed(2), round(item.clear * 3, 2).toFixed(2), round(item.clear * 5, 2).toFixed(2), item.access === "yes" ? "Public" : "Limited"]),
      "Expected counts are long-run averages and can be fractional. They do not state the probability of at least one clear night, because consecutive nights share weather systems and should not be assumed independent.",
    ),
    relatedDestinationSlugs: selected.map((item) => item.slug),
  };
}

function skyQualityVersusComfort(): DatasetOutput {
  const values = seed.destinations.filter((destination) => destination.active).map((destination) => context(destination.slug))
    .filter((item) => item.dataStatus === "real" && (item.site.publicAccess === "yes" || item.site.publicAccess === "limited"))
    .map(({ destination, site, monthly }) => {
      const best = monthly.reduce((winner, item) => item.stargazingTrip > winner.stargazingTrip ? item : winner);
      return {
        slug: destination.slug,
        destination: destination.name,
        access: site.publicAccess,
        month: best.month,
        sky: best.skyQuality,
        comfort: best.tripComfort,
        gap: best.skyQuality - best.tripComfort,
        trip: best.stargazingTrip,
      };
    });
  const skyLed = values.slice().sort((left, right) => right.gap - left.gap || left.destination.localeCompare(right.destination)).slice(0, 4);
  const comfortLed = values.slice().sort((left, right) => left.gap - right.gap || left.destination.localeCompare(right.destination)).slice(0, 4);
  const selected = [...skyLed.map((item) => ({ ...item, group: "Sky-led" })), ...comfortLed.map((item) => ({ ...item, group: "Comfort-led" }))];
  return {
    metrics: [
      { label: "Destinations assessed", value: String(values.length), note: "Active real-data destinations with public or limited access" },
      { label: "Component-gap range", value: `${Math.min(...selected.map((item) => item.gap))} to +${Math.max(...selected.map((item) => item.gap))}`, note: "Sky Quality minus Trip Comfort in the selected windows" },
      { label: "Final weighting", value: "80 / 20", note: "Sky Quality versus Trip Comfort in the published Trip score" },
    ] satisfies BlogMetric[],
    block: table(
      "Where sky quality and trip comfort pull apart",
      "Each row uses the destination's highest Stargazing Trip month. A positive gap means Sky Quality leads Trip Comfort; a negative gap means practical comfort leads the sky component.",
      ["Pattern", "Destination", "Best month", "Sky quality", "Trip comfort", "Gap", "Trip", "Access"],
      selected.map((item) => [item.group, item.destination, monthNames[item.month - 1], String(item.sky), String(item.comfort), item.gap > 0 ? `+${item.gap}` : String(item.gap), String(item.trip), item.access === "yes" ? "Public" : "Limited"]),
      "Sky Quality combines clear-sky climate, darkness, dew, and elevation. Trip Comfort combines temperature, wind, rain, and reviewed access. Both are 0–100 model scores, not guarantees or current-condition readings.",
    ),
    relatedDestinationSlugs: selected.map((item) => item.slug),
  };
}

function shortTripCityReach(): DatasetOutput {
  const files = readdirSync(publicPath("short-trips"))
    .filter((file) => file.endsWith(".json"))
    .sort()
    .map((file) => readJson<ShortTripFile>(publicPath(`short-trips/${file}`)));
  const values = files.map((file) => {
    const entry = file.entries[0];
    if (!entry) throw new Error(`${file.originSlug}: no qualifying short-trip entry`);
    return {
      origin: file.originName,
      slug: entry.destinationSlug,
      destination: entry.destinationName,
      distance: entry.distanceKm,
      bestMonth: entry.bestMonths[0].month,
      trip: entry.stargazingTripScore,
      shortTrip: entry.shortTripScore,
      confidence: entry.confidenceLevel,
    };
  }).sort((left, right) => left.distance - right.distance || left.origin.localeCompare(right.origin));
  return {
    metrics: [
      { label: "Origin cities", value: String(values.length), note: "Every committed active-origin short-trip file" },
      { label: "Leading-distance range", value: `${Math.round(Math.min(...values.map((item) => item.distance)))}–${Math.round(Math.max(...values.map((item) => item.distance)))} km`, note: "Great-circle distance, not road distance" },
      { label: "Trip score 90+", value: String(values.filter((item) => item.trip >= 90).length), note: "Leading origin results with a best-month Trip score of at least 90" },
    ] satisfies BlogMetric[],
    block: table(
      "The leading reviewed short-trip result from all 23 origins",
      "Rows are ordered by great-circle distance. The selected destination is rank one in its origin file after combining 75% best-month Stargazing Trip score and 25% distance utility.",
      ["Origin city", "Leading destination", "Great-circle distance", "Best month", "Trip", "Short-trip score", "Confidence"],
      values.map((item) => [item.origin, item.destination, `${round(item.distance)} km`, monthNames[item.bestMonth - 1], String(item.trip), String(round(item.shortTrip, 2)), item.confidence[0].toUpperCase() + item.confidence.slice(1)]),
      "Great-circle distance is coordinate-to-coordinate separation. It does not estimate roads, ferries, borders, traffic, elevation, travel time, cost, or current access. Rank one is the modelled compromise inside each configured radius, not necessarily the closest destination or the highest raw Trip score.",
    ),
    relatedDestinationSlugs: [...new Set(values.map((item) => item.slug))],
  };
}

function nightTemperaturePercentiles(): DatasetOutput {
  const slugs = ["namibrand", "death-valley", "hanle", "rakiura", "jasper", "wood-buffalo", "cherry-springs", "central-idaho"];
  const values = slugs.map((slug) => {
    const { destination, monthly, climate, dataStatus } = context(slug);
    if (!destination.active || dataStatus !== "real") throw new Error(`${slug}: requires active real data`);
    const best = monthly.reduce((winner, item) => item.stargazingTrip > winner.stargazingTrip ? item : winner);
    const weather = climate.months.find((item) => item.month === best.month);
    if (!weather || weather.nightTempMeanC === null || weather.nightTempP10C === null || weather.nightTempP90C === null) throw new Error(`${slug}: missing temperature distribution`);
    return { name: destination.name, month: best.month, mean: weather.nightTempMeanC, p10: weather.nightTempP10C, p90: weather.nightTempP90C };
  });
  return {
    metrics: [
      { label: "Sites compared", value: String(values.length), note: "Selected examples in their highest Trip-score month" },
      { label: "Distribution shown", value: "P10–P90", note: "Middle 80% of historical astronomical-night hourly temperatures" },
      { label: "Below-zero P10", value: String(values.filter((item) => item.p10 < 0).length), note: "Selected windows with a colder-tail percentile below freezing" },
    ],
    block: table("The mean and the colder tail in the same month", "All temperatures are in °C. The gap is the mean minus P10; the spread is P90 minus P10, calculated before rounding.",
      ["Destination", "Selected month", "Mean °C", "P10 °C", "P90 °C", "Mean–P10 °C", "P90–P10 °C"],
      values.map((item) => [item.name, monthNames[item.month - 1], String(round(item.mean)), String(round(item.p10)), String(round(item.p90)), String(round(item.mean - item.p10)), String(round(item.p90 - item.p10))]),
      "Percentiles describe all sampled astronomical-night hours for the month across 1991–2020. They are not nightly lows, a cooling trajectory, or a forecast for your dates."),
  };
}

function summerAstronomicalDarkness(): DatasetOutput {
  const slugs = ["galloway", "kielder", "jasper", "wood-buffalo", "cherry-springs", "death-valley", "namibrand", "rakiura"];
  const values = slugs.map((slug) => {
    const { destination, site, climate, dataStatus } = context(slug);
    if (!destination.active || dataStatus !== "real") throw new Error(`${slug}: requires active real data`);
    const years = climate.climateNormal.endYear - climate.climateNormal.startYear + 1;
    const hours = [6, 9, 12].map((month) => {
      const weather = climate.months.find((item) => item.month === month);
      if (!weather || weather.dataCompleteness < 1) throw new Error(`${slug}: incomplete darkness sample`);
      return weather.astronomicalHourCount / years;
    });
    return { name: destination.name, lat: site.lat, hours };
  });
  return {
    metrics: [
      { label: "Sites compared", value: String(values.length), note: "Selected northern and southern examples" },
      { label: "June zero-hour rows", value: String(values.filter((item) => item.hours[0] === 0).length), note: "No sampled hours below −18° solar altitude" },
      { label: "Climate baseline", value: "1991–2020", note: "Average monthly sampled-hour totals over thirty years" },
    ],
    block: table("How the astronomical-night sample changes with season", "Values are average total sampled astronomical-night hours per calendar month, rounded to one decimal. Latitude belongs to the representative observing site.",
      ["Destination", "Latitude", "June hours/month", "September hours/month", "December hours/month"],
      values.map((item) => [item.name, `${round(Math.abs(item.lat), 2)}° ${item.lat < 0 ? "S" : "N"}`, ...item.hours.map((hours) => String(round(hours)))]),
      "Zero indicates no qualifying hourly samples. These are not continuous twilight durations or usable observing hours; Moon, clouds, target visibility, and access are separate constraints."),
  };
}

function withinDestinationSites(): DatasetOutput {
  const slugs = ["death-valley", "jasper", "galloway", "cherry-springs", "central-idaho", "great-barrier-island"];
  const rows = slugs.flatMap((slug) => {
    const { destination, site: representative, monthly, dataStatus } = context(slug);
    if (!destination.active || dataStatus !== "real") throw new Error(`${slug}: requires active real data`);
    const month = monthly.reduce((best, score) => score.stargazingTrip > best.stargazingTrip ? score : best).month;
    const sites = seed.sites.filter((site) => site.active && site.destinationId === destination.id)
      .sort((left, right) => Number(right.id === representative.id) - Number(left.id === representative.id) || left.slug.localeCompare(right.slug));
    if (sites.length < 2) throw new Error(`${slug}: requires at least two active observing sites`);
    return sites.map((site) => {
      const file = readJson<SiteMonthlyFile & { dataStatus: string }>(publicPath(`monthly/sites/${site.slug}.json`));
      const score = file.scores.find((item) => item.month === month);
      if (file.dataStatus !== "real" || !score) throw new Error(`${site.slug}: missing real monthly comparison`);
      const access = site.publicAccess === "yes" ? "Public" : site.publicAccess === "limited" ? "Limited" : site.publicAccess;
      return [destination.name, site.name, site.id === representative.id ? "Representative" : "Other reviewed site", monthNames[month - 1], String(score.darknessScore), String(score.stargazingTrip), access];
    });
  });
  return {
    metrics: [
      { label: "Destinations compared", value: String(slugs.length), note: "Explicitly selected destinations with multiple active sites" },
      { label: "Site records", value: String(rows.length), note: "Real monthly score files for the displayed locations" },
      { label: "Timing rule", value: "Same month", note: "Representative site's best Trip month used for every site in its destination" },
    ],
    block: table("Paired observing places in a shared month", "Darkness and Trip are published 0–100 scores. Each destination uses one common month, so differences are between site records rather than travel seasons.",
      ["Destination", "Observing site", "Role", "Month", "Darkness", "Trip", "Access"], rows,
      "Equal values can result from shared climate grids and score rounding. Access labels are reviewed catalog summaries and require current official confirmation; score gaps are not measured differences in the view on a specific night."),
  };
}

function clearHoursVersusNights(): DatasetOutput {
  const thresholds = readJson<{ thresholds: { clearCloudCoverMax: number; clearSequenceHoursMin: number; wetPrecipitationMmPerHourMin: number } }>(resolve(root, "data-config/sources/era5.json")).thresholds;
  if (thresholds.clearCloudCoverMax !== 0.2 || thresholds.clearSequenceHoursMin !== 3 || thresholds.wetPrecipitationMmPerHourMin !== 0.1) throw new Error("Review clear-night article wording after threshold changes");
  const slugs = ["namibrand", "death-valley", "galloway", "jasper", "cherry-springs", "central-idaho", "rakiura", "great-barrier-island"];
  const values = slugs.map((slug) => {
    const { destination, monthly, climate, dataStatus } = context(slug);
    if (!destination.active || dataStatus !== "real") throw new Error(`${slug}: requires active real data`);
    const best = monthly.reduce((winner, score) => score.stargazingTrip > winner.stargazingTrip ? score : winner);
    const weather = climate.months.find((item) => item.month === best.month);
    if (!weather || weather.clearHourProbability === null || weather.clearNightProbability === null || weather.nightCount === 0 || weather.astronomicalHourCount === 0) throw new Error(`${slug}: missing cloud-statistic denominators`);
    return { name: destination.name, month: best.month, hours: weather.clearHourProbability * 100, nights: weather.clearNightProbability * 100 };
  });
  return {
    metrics: [
      { label: "Representative sites", value: String(values.length), note: "Selected examples in their highest Trip-score month" },
      { label: "Clear-night sequence", value: `${thresholds.clearSequenceHoursMin} hours`, note: "Consecutive clear, non-wet astronomical-night hourly samples" },
      { label: "Clear cloud threshold", value: `≤${thresholds.clearCloudCoverMax * 100}%`, note: "Total cloud cover in the hourly climate input" },
    ],
    block: table("Clear-hour share and clear-night frequency side by side", "The gap is clear-night frequency minus clear-hour share in percentage points, calculated before rounding. Each statistic retains its own denominator and criteria.",
      ["Destination", "Selected month", "Clear hours", "Qualifying nights", "Gap (pp)"],
      values.map((item) => [item.name, monthNames[item.month - 1], `${round(item.hours)}%`, `${round(item.nights)}%`, `${item.nights > item.hours ? "+" : ""}${round(item.nights - item.hours)}`]),
      "Hours are cloud-only samples; qualifying nights require a three-hour clear and non-wet sequence. Neither column measures continuous all-night observing, and their difference is not interruption risk."),
  };
}

function moonPhaseVersusMoonlessHours(): DatasetOutput {
  const config = readJson<{ sampleMinutes: number; astronomicalTwilightDeg: number; moonlessMoonAltitudeDeg: number }>(resolve(root, "data-config/astronomy/calendar-config.json"));
  if (config.sampleMinutes !== 10 || config.astronomicalTwilightDeg !== -18 || config.moonlessMoonAltitudeDeg !== 0) throw new Error("Review Moon article after calendar threshold changes");
  const slugs = ["namibrand", "death-valley", "galloway", "jasper", "cherry-springs", "central-idaho", "rakiura", "great-barrier-island"];
  const values = slugs.map((slug) => {
    const destination = destinationsBySlug.get(slug);
    if (!destination?.active) throw new Error(`${slug}: inactive Moon article destination`);
    const calendar = readJson<CalendarFile>(publicPath(`calendar/${slug}/2027-09.json`));
    const site = calendar.siteId ? sitesById.get(calendar.siteId) : undefined;
    if (!site?.active || site.destinationId !== destination.id || calendar.year !== 2027 || calendar.month !== 9) throw new Error(`${slug}: invalid calendar site or period`);
    const night = calendar.nights
      .filter((item): item is typeof item & { moonIlluminationFraction: number } => item.moonIlluminationFraction !== null && item.moonIlluminationFraction >= 0.3 && item.moonlessHours >= 3)
      .sort((left, right) => right.moonIlluminationFraction - left.moonIlluminationFraction || right.moonlessHours - left.moonlessHours || left.dateLocal.localeCompare(right.dateLocal))[0];
    if (!night) throw new Error(`${slug}: no qualifying illuminated-Moon example`);
    return { name: destination.name, site: site.name, night };
  });
  return {
    metrics: [
      { label: "Calendar examples", value: String(values.length), note: "One selected September 2027 night per destination" },
      { label: "Stored illumination", value: `${round(Math.min(...values.map((item) => item.night.moonIlluminationFraction)) * 100)}–${round(Math.max(...values.map((item) => item.night.moonIlluminationFraction)) * 100)}%`, note: "Evaluated near local midnight, not during every moonless hour" },
      { label: "Moonless time required", value: "≥3 hours", note: "Moon at or below the model horizon during astronomical darkness" },
    ],
    block: table("A substantial lunar phase with a usable moonless total", "For each destination we choose the most illuminated qualifying September night, rather than the darkest night of the month. The date is the local evening starting the night; durations are hours.",
      ["Destination", "Calendar site", "Night begins", "Moon illuminated", "Astronomical darkness", "Moonless hours"],
      values.map(({ name, site, night }) => [name, site, night.dateLocal, `${round(night.moonIlluminationFraction * 100)}%`, String(night.totalDarknessHours), String(night.moonlessHours)]),
      "The calendar site's coordinates determine the totals. Ten-minute Moon sampling and total durations do not specify a continuous observing window, current weather, or target visibility."),
  };
}

function localVersusRegionalRadiance(): DatasetOutput {
  const slugs = ["namibrand", "death-valley", "galloway", "jasper", "cherry-springs", "central-idaho", "rakiura", "great-barrier-island"];
  const values = slugs.map((slug) => {
    const { destination, site, dataStatus } = context(slug);
    if (!destination.active || dataStatus !== "real") throw new Error(`${slug}: requires active real data`);
    const snapshot = readJson<BlackMarbleSnapshot>(resolve(root, `data-snapshots/black-marble/${site.slug}.json`));
    const radiances = [snapshot.radiance0to2, snapshot.radiance2to10, snapshot.radiance10to30, snapshot.radiance30to75];
    if (snapshot.siteId !== site.id || snapshot.source !== "VNP46A4" || snapshot.radiance0to2 !== 0 || snapshot.darknessScore === null || radiances.some((value) => value === null || !Number.isFinite(value)) || snapshot.blackMarbleYears.join(",") !== "2023,2024,2025") throw new Error(`${slug}: review regional-light article against updated snapshot`);
    return { name: destination.name, radiances: radiances as number[], darkness: snapshot.darknessScore };
  });
  return {
    metrics: [
      { label: "Representative sites", value: String(values.length), note: "Selected active destinations with committed Black Marble snapshots" },
      { label: "Local ring median", value: "0 at all 8", note: "0–2 km median; does not mean every local pixel is unlit" },
      { label: "Darkness range", value: `${Math.min(...values.map((item) => item.darkness)).toFixed(2)}–${Math.max(...values.map((item) => item.darkness)).toFixed(2)}`, note: "Calibrated 0–100 model score across these examples" },
    ],
    block: table("The surrounding rings behind a shared local zero", "Radiance is in nW/cm²/sr, displayed to six decimals. The inner ring uses pixel medians and outer rings use pixel means within each year; each stored ring then takes the median across 2023–2025.",
      ["Destination", "0–2 km", "2–10 km", "10–30 km", "30–75 km", "Darkness score"],
      values.map((item) => [item.name, ...item.radiances.map((value) => value.toFixed(6)), item.darkness.toFixed(2)]),
      "These radial summaries describe the satellite-light input, not directional skyglow, an SQM reading, or a Bortle class. Six-decimal display preserves stored small signals without implying current field precision."),
  };
}

function scoreVersusConfidence(): DatasetOutput {
  const config = readJson<{ era5OrographyReviewElevationM: number; era5OrographyConfidenceCap: number; levels: { highMinimum: number } }>(resolve(root, "data-config/scoring/confidence.json"));
  if (config.era5OrographyReviewElevationM !== 1500 || config.era5OrographyConfidenceCap !== 84 || config.levels.highMinimum !== 85) throw new Error("Review confidence article after scoring-policy changes");
  const slugs = ["hanle", "mauna-kea", "cerro-paranal", "great-basin", "pic-du-midi", "namibrand", "death-valley", "galloway"];
  const values = slugs.map((slug) => {
    const { destination, site, monthly, climate, dataStatus } = context(slug);
    if (!destination.active || dataStatus !== "real") throw new Error(`${slug}: requires active real data`);
    const dem = readJson<DemSnapshot>(resolve(root, `data-snapshots/dem/${site.slug}.json`));
    if (dem.siteId !== site.id || dem.elevationM === null || !Number.isFinite(dem.elevationM)) throw new Error(`${slug}: missing site elevation`);
    const best = monthly.reduce((winner, score) => score.stargazingTrip > winner.stargazingTrip ? score : winner);
    return { name: destination.name, elevation: dem.elevationM, distance: climate.gridDistanceKm, best };
  });
  return {
    metrics: [
      { label: "Sites compared", value: String(values.length), note: "Selected representative sites, each in its highest Trip-score month" },
      { label: "Elevation review rule", value: `≥${config.era5OrographyReviewElevationM.toLocaleString("en-US")} m`, note: "Coarse-grid mountain temperature and wind caveat" },
      { label: "Confidence cap", value: String(config.era5OrographyConfidenceCap), note: "High confidence begins at 85 in the current configuration" },
    ],
    block: table("High Trip scores beside their evidence confidence", "Elevation is from the committed DEM; grid distance is horizontal site-to-ERA5-grid separation, not a measure of local terrain accuracy. Trip and confidence use separate 0–100 scales.",
      ["Destination", "Selected month", "Trip", "Confidence", "Evidence label", "Elevation (m)", "Grid distance (km)"],
      values.map(({ name, elevation, distance, best }) => [name, monthNames[best.month - 1], String(best.stargazingTrip), String(best.confidenceScore), best.confidenceLevel, String(round(elevation)), String(round(distance, 2))]),
      "Confidence is a model-specific evidence assessment, not success probability. High-elevation sites are capped at moderate even when inputs are complete. Rows do not establish public nighttime access."),
  };
}

function decemberShortTripReranking(): DatasetOutput {
  const config = readJson<ShortTripScoringConfig>(resolve(root, "data-config/trips/short-trip-scoring.json"));
  if (config.weights.stargazingTrip !== 0.75 || config.weights.distance !== 0.25) throw new Error("Review December article after short-trip weight changes");
  const origins = ["london", "edinburgh", "dublin", "brussels", "denver", "phoenix", "cape-town", "sydney"];
  const values = origins.map((origin) => {
    const file = readJson<ShortTripFile>(publicPath(`short-trips/${origin}.json`));
    const original = file.entries[0];
    if (!original) throw new Error(`${origin}: missing original short-trip leader`);
    const ranked = file.entries.flatMap((entry) => {
      const month = entry.monthlyStargazingTripScores.find((item) => item.month === 12);
      if (!month) throw new Error(`${origin}/${entry.destinationSlug}: missing December score`);
      if (month.confidenceLevel === "low" || month.score === 0) return [];
      if (!destinationsBySlug.get(entry.destinationSlug)?.active) throw new Error(`${origin}: inactive short-trip candidate`);
      return [{ entry, trip: month.score, score: round(config.weights.stargazingTrip * month.score + config.weights.distance * entry.distanceUtility, 2) }];
    }).sort((left, right) => right.score - left.score || right.trip - left.trip || left.entry.distanceKm - right.entry.distanceKm || left.entry.destinationId.localeCompare(right.entry.destinationId));
    if (!ranked[0]) throw new Error(`${origin}: no eligible December candidate`);
    return { name: file.originName, original, winner: ranked[0] };
  });
  return {
    metrics: [
      { label: "Origin cities", value: String(values.length), note: "Explicitly selected northern and southern origins" },
      { label: "Different December leader", value: String(values.filter(({ original, winner }) => original.destinationSlug !== winner.entry.destinationSlug).length), note: "Includes ties resolved by the declared distance rule" },
      { label: "Ranking weights", value: "75 / 25", note: "December Trip score versus existing distance utility" },
    ],
    block: table("Re-ranking the same candidates for a December visit", "The original leader uses each candidate's strongest eligible month. The December ranking replaces that input with December's score; the candidate sites and distance bands stay fixed.",
      ["Origin city", "December leader", "Original best-month leader", "December Trip", "December short-trip score", "Great-circle km"],
      values.map(({ name, original, winner }) => [name, winner.entry.destinationName, original.destinationName, String(winner.trip), String(winner.score), String(winner.entry.distanceKm)]),
      "These are model leaders within existing origin radii, not route recommendations. Equal or near-equal scores deserve little weight relative to access, real journey time, crossings, weather, and the Moon."),
    relatedDestinationSlugs: [...new Set(values.flatMap(({ original, winner }) => [winner.entry.destinationSlug, original.destinationSlug]))],
  };
}

function cityStarCountComparison(): DatasetOutput {
  const rows = ["bright-stars", "faint-stars"].flatMap((file) => readJson<{ stars: BrightStarCatalog["stars"] }>(publicPath(`astronomy/${file}.json`)).stars);
  const stars: CatalogStar[] = [...new Map(rows.map(([id, xEqj, yEqj, zEqj, magnitude, colorIndex]) => [id, { id, xEqj, yEqj, zEqj, magnitude, colorIndex }])).values()];
  const cities = parseCitySkyRows(readJson<CitySkyFile>(publicPath("astronomy/city-sky.json")).cities);
  const ids = ["london", "berlin", "madrid", "vienna", "denver", "phoenix", "cape-town", "sydney"];
  const values = ids.map((id) => {
    const city = cities.find((item) => item.id === id);
    if (!city) throw new Error(`${id}: missing committed city estimate`);
    const instantIso = localDateTimeToUtc("2027-01-09", 0, city.timeZone).toISOString();
    const comparison = computeSkyComparison({ city, limitingMagnitude: city.limitingMagnitude, instantIso, stars });
    if (comparison.yours.snapshot.skyCondition !== "night" || comparison.darkest.visibleStars === 0) throw new Error(`${id}: star comparison requires astronomical night and a nonempty reference`);
    const destination = readJson<ShortTripFile>(publicPath(`short-trips/${id}.json`)).entries[0];
    if (!destination || !destinationsBySlug.get(destination.destinationSlug)?.active) throw new Error(`${id}: missing active linked destination`);
    return { city, destination, comparison };
  });
  return {
    metrics: [
      { label: "City examples", value: String(values.length), note: "00:00 local civil time on 9 January 2027 at each city" },
      { label: "Catalogue entries", value: stars.length.toLocaleString("en-US"), note: "Unique HIP entries from both published star files" },
      { label: "Dark-reference limit", value: "6.5 mag", note: "Same coordinates and time; only the assumed magnitude limit changes" },
    ],
    block: table("The city model and the same sky under the dark reference", "Counts use the above-horizon catalogue, not field observations. The linked destination comes from the existing city shortlist; the dark-reference calculation remains at the city coordinates.",
      ["City", "Linked destination", "Estimated city limit", "City-model stars", "Dark-reference stars", "Share retained"],
      values.map(({ city, destination, comparison }) => [city.name.en, destination.destinationName, String(city.limitingMagnitude), String(comparison.yours.visibleStars), String(comparison.darkest.visibleStars), `${round(comparison.visibleShare * 100)}%`]),
      "Both catalogues are included once per HIP identifier. These counts omit Moonlight penalties, clouds, extinction, obstructions, and observer differences. The reference is capped by the 6.5 magnitude catalogue ceiling."),
    relatedDestinationSlugs: [...new Set(values.map(({ destination }) => destination.destinationSlug))],
  };
}

function january2027WeekendWindows(): DatasetOutput {
  const slugs = ["namibrand", "death-valley", "galloway", "jasper", "cherry-springs", "central-idaho", "rakiura", "great-barrier-island"];
  const values = slugs.map((slug) => {
    const destination = destinationsBySlug.get(slug);
    if (!destination?.active) throw new Error(`${slug}: inactive weekend-calendar destination`);
    const calendar = readJson<CalendarFile>(publicPath(`calendar/${slug}/2027-01.json`));
    const site = calendar.siteId ? sitesById.get(calendar.siteId) : undefined;
    if (!site?.active || site.destinationId !== destination.id || calendar.year !== 2027 || calendar.month !== 1) throw new Error(`${slug}: invalid calendar site or period`);
    const night = calendar.nights.filter((item) => [5, 6].includes(new Date(`${item.dateLocal}T12:00:00Z`).getUTCDay()))
      .sort((left, right) => right.moonlessHours - left.moonlessHours || right.totalDarknessHours - left.totalDarknessHours || left.dateLocal.localeCompare(right.dateLocal))[0];
    if (!night || !night.astronomicalDusk || !night.astronomicalDawn || night.moonlessHours <= 0) throw new Error(`${slug}: missing usable weekend twilight window`);
    return { name: destination.name, site: site.name, night };
  });
  return {
    metrics: [
      { label: "Destinations compared", value: String(values.length), note: "One January Friday or Saturday evening selected per destination" },
      { label: "8–9 January selections", value: String(values.filter(({ night }) => ["2027-01-08", "2027-01-09"].includes(night.dateLocal)).length), note: "Local evening dates, not a shared UTC instant" },
      { label: "Moonless-hour range", value: `${Math.min(...values.map(({ night }) => night.moonlessHours))}–${Math.max(...values.map(({ night }) => night.moonlessHours))} h`, note: "Total Moon-free astronomical darkness; continuity is not established" },
    ],
    block: table("The selected January weekend nights", "Local event timestamps retain their dates and UTC offsets. The evening label can precede the date of astronomical dusk; both duration columns are in hours.",
      ["Destination", "Calendar site", "Evening date", "Astronomical dusk", "Astronomical dawn", "Dark hours", "Moonless hours"],
      values.map(({ name, site, night }) => [name, site, night.dateLocal, night.astronomicalDusk!, night.astronomicalDawn!, String(night.totalDarknessHours), String(night.moonlessHours)]),
      "Selection maximises moonless total among local Friday and Saturday evenings, then total darkness, then earlier date. Twilight boundaries are not the Moon-free session boundaries. No weather or access is inferred."),
  };
}

function sunsetToAstronomicalDusk(): DatasetOutput {
  const config = readJson<CalendarConfig>(resolve(root, "data-config/astronomy/calendar-config.json"));
  const slugs = ["namibrand", "death-valley", "galloway", "jasper", "cherry-springs", "central-idaho", "rakiura", "great-barrier-island"];
  const values = slugs.map((slug) => {
    const { destination, site, dataStatus } = context(slug);
    if (!destination.active || !site.active || dataStatus !== "real") throw new Error(`${slug}: requires an active real-data observing site`);
    const dates = ["2027-01-08", "2027-07-03"].map((dateLocal) => {
      const night = buildCalendarNight({ site, dateLocal, timezone: destination.timezone, config });
      const sunset = SearchRiseSet(Body.Sun, new Observer(site.lat, site.lon, site.elevationM ?? 0), -1, localDateTimeToUtc(dateLocal, 12, destination.timezone), 1)?.date;
      if (!sunset) throw new Error(`${slug}/${dateLocal}: missing sunset`);
      if (night.astronomicalDusk === null) {
        if (night.totalDarknessHours !== 0) throw new Error(`${slug}/${dateLocal}: missing dusk requires explicit review`);
        return { dusk: "No astronomical night", minutes: null };
      }
      const minutes = (Date.parse(night.astronomicalDusk) - sunset.getTime()) / 60_000;
      if (minutes < 0 || !Number.isFinite(minutes)) throw new Error(`${slug}/${dateLocal}: invalid dusk delay`);
      return { dusk: night.astronomicalDusk, minutes: Math.round(minutes) };
    });
    return { name: destination.name, site: site.name, dates };
  });
  const waits = values.flatMap(({ dates }) => dates.flatMap(({ minutes }) => minutes === null ? [] : [minutes]));
  return {
    metrics: [
      { label: "Sites compared", value: String(values.length), note: "Each representative point is held fixed across both dates" },
      { label: "Calculated wait range", value: `${Math.min(...waits)}–${Math.max(...waits)} min`, note: "Sunset to astronomical dusk, where dusk occurs" },
      { label: "July nights without darkness", value: String(values.filter(({ dates }) => dates[1].minutes === null).length), note: "3 July 2027 at the selected sites, not every summer date" },
    ],
    block: table("Two dates, different waits after sunset", "January means the evening starting 8 January 2027; July means 3 July 2027. Waits are rounded elapsed minutes. Dusk timestamps retain the local date and UTC offset.",
      ["Destination", "Fixed observing site", "January wait (min)", "July wait (min)", "January dusk", "July dusk"],
      values.map(({ name, site, dates }) => [name, site, dates[0].minutes === null ? "No astronomical night" : String(dates[0].minutes), dates[1].minutes === null ? "No astronomical night" : String(dates[1].minutes), dates[0].dusk, dates[1].dusk]),
      "The same point is calculated on both dates with the existing astronomy engine. An absent astronomical night is not missing weather data. Model horizons and atmospheric assumptions do not establish onsite visibility."),
  };
}

function quadrantids2027PeakGeometry(): DatasetOutput {
  const event = readJson<MeteorShowerEvent>(publicPath("events/meteor-showers/2027/quadrantids.json"));
  const config = readJson<{ astronomicalTwilightDeg: number; minimumRadiantAltitudeDeg: number }>(resolve(root, "data-config/astronomy/meteor-scoring.json"));
  if (event.peakUtc !== "2027-01-04T03:25:00Z" || event.radiantFrame !== "J2000" || config.astronomicalTwilightDeg !== -18 || config.minimumRadiantAltitudeDeg !== 20) throw new Error("Review Quadrantid article after event or geometry-threshold changes");
  const instant = new Date(event.peakUtc);
  const slugs = ["gobi", "natural-bridges", "death-valley", "galloway", "jasper", "hanle", "cherry-springs", "namibrand"];
  const values = slugs.map((slug) => {
    const { destination, site, dataStatus } = context(slug);
    if (!destination.active || !site.active || dataStatus !== "real") throw new Error(`${slug}: requires an active real-data observing site`);
    const sky = computeSky({ id: site.id, destinationId: destination.id, destinationSlug: slug, destinationName: destination.name, siteId: site.id, siteName: site.name, label: destination.name, lat: site.lat, lon: site.lon, elevationM: site.elevationM, timeZone: destination.timezone }, instant.toISOString(), []);
    const radiant = j2000AltitudeDeg(instant, new Observer(site.lat, site.lon, site.elevationM ?? 0), event.radiantRaDeg / 15, event.radiantDecDeg);
    return { name: destination.name, site: site.name, local: localIso(instant, destination.timezone), sun: sky.sun.altitudeDeg, moon: sky.moon.altitudeDeg, radiant, qualifies: sky.sun.altitudeDeg < config.astronomicalTwilightDeg && radiant >= config.minimumRadiantAltitudeDeg };
  });
  return {
    metrics: [
      { label: "Nominal peak", value: "4 Jan · 03:25 UT", note: "IMO source reference for the 2027 Quadrantids" },
      { label: "Selected sites", value: String(values.length), note: "Same global instant, different local observing geometry" },
      { label: "Dark + radiant ≥20°", value: String(values.filter(({ qualifies }) => qualifies).length), note: "Geometric screen only; does not test Moonlight or weather" },
    ],
    block: table("The local sky at the nominal Quadrantid maximum", "Altitudes are degrees above the model horizon; negative values are below it. The final screen uses unrounded values, while displayed altitudes are rounded to one decimal.",
      ["Destination", "Representative site", "Local peak time", "Sun altitude", "Radiant altitude", "Moon altitude", "Dark + radiant ≥20°"],
      values.map(({ name, site, local, sun, radiant, moon, qualifies }) => [name, site, local, String(round(sun)), String(round(radiant)), String(round(moon)), qualifies ? "Yes" : "No"]),
      "The IMO gives about 2.5 hours of timing uncertainty. This is a snapshot at a nominal instant, not an observed maximum, all-night score, visibility guarantee, or meteor-rate prediction."),
  };
}

const builders = {
  "monthly-atlas": monthlyAtlas,
  "darkness-versus-clear": darknessVersusClear,
  "altitude-versus-darkness": altitudeVersusDarkness,
  "longest-night-versus-best-month": longestNightVersusBestMonth,
  "access-versus-score": accessVersusScore,
  "dew-risk-spectrum": dewRiskSpectrum,
  "wind-risk-spectrum": windRiskSpectrum,
  "seasonal-score-stability": seasonalScoreStability,
  "good-versus-clear-night": goodVersusClearNight,
  "best-month-temperature-range": bestMonthTemperatureRange,
  "meteor-showers-2027": meteorShowers2027,
  "milky-way-windows-2027": milkyWayWindows2027,
  "driest-versus-best-month": driestVersusBestMonth,
  "multi-night-clear-expectation": multiNightClearExpectation,
  "sky-quality-versus-comfort": skyQualityVersusComfort,
  "short-trip-city-reach": shortTripCityReach,
  "night-temperature-percentiles": nightTemperaturePercentiles,
  "summer-astronomical-darkness": summerAstronomicalDarkness,
  "within-destination-sites": withinDestinationSites,
  "clear-hours-versus-nights": clearHoursVersusNights,
  "moon-phase-versus-moonless-hours": moonPhaseVersusMoonlessHours,
  "local-versus-regional-radiance": localVersusRegionalRadiance,
  "score-versus-confidence": scoreVersusConfidence,
  "december-short-trip-reranking": decemberShortTripReranking,
  "city-star-count-comparison": cityStarCountComparison,
  "january-2027-weekend-windows": january2027WeekendWindows,
  "sunset-to-astronomical-dusk": sunsetToAstronomicalDusk,
  "quadrantids-2027-peak-geometry": quadrantids2027PeakGeometry,
};

const posts = blogPostSources.map((source): BlogPost => {
  const hero = images.destinations.find((image) => image.slug === source.heroDestinationSlug);
  if (!hero || hero.status !== "approved" || !hero.localPath) throw new Error(`${source.slug}: hero image is not approved`);
  for (const slug of source.relatedDestinationSlugs) if (!destinationsBySlug.get(slug)?.active) throw new Error(`${source.slug}: related destination ${slug} is not active`);
  const generated = builders[source.datasetId]();
  return {
    version: 1,
    ...source,
    relatedDestinationSlugs: generated.relatedDestinationSlugs ?? source.relatedDestinationSlugs,
    metrics: generated.metrics,
    blocks: [source.blocks[0], generated.block, ...source.blocks.slice(1)],
  };
});

for (const post of posts) writeJson(publicPath(`editorial/blog/${post.slug}.json`), post);
const index: BlogPostSummary[] = posts
  .slice()
  .sort((left, right) => Date.parse(right.publishedAt) - Date.parse(left.publishedAt) || right.slug.localeCompare(left.slug))
  .map(({ slug, title, seoDescription, standfirst, publishedAt, lastReviewedAt, readingMinutes, heroDestinationSlug, relatedDestinationSlugs }) => ({ slug, title, seoDescription, standfirst, publishedAt, lastReviewedAt, readingMinutes, heroDestinationSlug, relatedDestinationSlugs }));
writeJson(publicPath("editorial/blog/index.json"), index);
console.log(`Built ${posts.length} English blog posts from committed destination data.`);
