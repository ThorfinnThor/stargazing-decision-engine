import type { Locale } from "@/lib/i18n/config";

/** Destination guides featured on the homepage, per language. Held guides must never be listed here. */
export const homepageGuideSlugs: Record<Locale, readonly string[]> = {
  en: ["sedona", "antelope-island", "mesa-verde", "kissimmee-prairie", "big-cypress", "kielder"],
  de: ["eifel", "rhoen", "mon-and-nyord", "cevennes", "kielder", "kissimmee-prairie"],
};
