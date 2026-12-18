import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

test("the localized layout provides one global menu and public pages no longer render the old home-only nav", () => {
  assert.match(read("app/[locale]/layout.tsx"), /<SiteHeader locale=\{locale\}/);
  assert.doesNotMatch(read("components/home-page.tsx"), /className="nav"/);
  assert.doesNotMatch(read("app/[locale]/finder/page.tsx"), /className="finder-nav"/);
});

test("homepage destination filters expose practical travel choices without a build manifest footnote", () => {
  const home = read("components/home-page.tsx");
  const filter = read("components/destination-catalog-filter.tsx");
  assert.doesNotMatch(home, /catalog-footnote/);
  assert.match(filter, /Best month/);
  assert.match(filter, /Night access/);
  assert.match(filter, /Minimum score/);
});

test("destination pages render only individually curated activity offers and widgets", () => {
  const modules = read("components/affiliate-destination-modules.tsx");
  const offers = read("components/affiliate-activity-offers.tsx");
  const widget = read("components/getyourguide-activities-widget.tsx");
  const partners = JSON.parse(read("data-config/sources/affiliate-partners.json"));
  assert.doesNotMatch(modules, /<AffiliateDestinationSearches/);
  assert.match(offers, /GetYourGuideActivitiesWidget/);
  assert.match(widget, /data-gyg-tour-ids/);
  assert.doesNotMatch(widget, /data-gyg-widget="auto"|data-gyg-q/);
  for (const partner of partners.partners.filter((entry: { type: string }) => entry.type === "activity")) {
    assert.equal(partner.destinationSearchEnabled, false);
  }
  assert.equal(partners.partners.find((entry: { id: string }) => entry.id === "getyourguide-activities").widget.enabled, true);
});

test("long destination and tour content uses progressive disclosure without changing gear guides", () => {
  const destinationPage = read("app/[locale]/stargazing-destinations/[slug]/page.tsx");
  const destinationGuide = read("components/destination-editorial-guide.tsx");
  const locationTour = read("components/location-tour-content.tsx");
  const locationTourIndex = read("components/location-tour-index-filter.tsx");
  const gearGuide = read("app/[locale]/gear/[slug]/page.tsx");

  assert.match(destinationPage, /className="destination-section-nav"/);
  assert.match(destinationPage, /destination-access-summary/);
  // Each destination shows its own guide's night plan instead of teasing a templated tour page.
  assert.match(destinationPage, /href="#destination-night-plan"/);
  assert.doesNotMatch(destinationPage, /destination-location-tour/);
  assert.match(destinationGuide, /id="destination-night-plan"/);
  assert.match(destinationGuide, /destination-editorial-section/);
  assert.match(destinationGuide, /destination-content-disclosure/);
  assert.match(locationTour, /location-tour-block/);
  assert.match(locationTour, /<details className="location-tour-sources"/);
  assert.match(locationTourIndex, /hidden=\{index >= limit\}/);
  assert.match(locationTourIndex, /setLimit\(\(current\) => current \+ 12\)/);
  assert.doesNotMatch(gearGuide, /content-disclosure-state/);
});

test("curated activity links open in new tabs and public pages share the compact title scale", () => {
  const activityOffers = read("components/affiliate-activity-offers.tsx");
  const styles = read("app/globals.css");

  assert.match(activityOffers, /target="_blank"/);
  assert.match(activityOffers, /href=\{offer\.affiliateUrl\}/);
  assert.match(activityOffers, /noopener noreferrer/);
  assert.match(activityOffers, /Guided stargazing options/);
  assert.match(activityOffers, /Other activities around/);
  assert.match(activityOffers, /No suitable tour currently listed/);
  assert.match(activityOffers, /regional additions, not astronomy tours/);
  assert.match(activityOffers, /affiliate-stargazing-offers/);
  assert.match(activityOffers, /affiliate-regional-offers/);
  assert.match(activityOffers, /affiliate-offer-status/);
  assert.match(activityOffers, /View tour on/);
  assert.match(activityOffers, /View activity on/);
  assert.match(activityOffers, /opens in a new tab/);
  assert.match(activityOffers, /cardStargazingOffers/);
  assert.match(styles, /\.affiliate-stargazing-offers[\s\S]*?border-color: rgb\(233 196 106 \/ 48%\)/);
  assert.match(styles, /\.affiliate-offer-status[\s\S]*?border-left: 3px solid/);
  assert.match(styles, /--type-page-title: clamp\(2\.3rem, 4vw, 3\.75rem\)/);
  assert.match(styles, /--type-section-title: clamp\(1\.7rem, 2\.8vw, 2\.65rem\)/);
  assert.match(styles, /\.hero-copy h1 \{[\s\S]*?font-size: var\(--type-page-title\)/);
  assert.match(styles, /\.event-header h1 \{[\s\S]*?font-size: var\(--type-page-title\)/);
  assert.match(styles, /\.finder-header h1 \{[\s\S]*?font-size: var\(--type-page-title\)/);
});

test("Booking.com accommodation searches are destination-specific and open in a new tab", () => {
  const modules = read("components/affiliate-destination-modules.tsx");
  const staySearch = read("components/affiliate-stay-search.tsx");
  const partners = JSON.parse(read("data-config/sources/affiliate-partners.json"));
  const booking = partners.partners.find((entry: { id: string }) => entry.id === "booking-stay-search");

  assert.equal(booking.enabled, true);
  assert.match(booking.urlTemplate, /sid=stargazingindex-\{destinationSlug\}/);
  assert.match(booking.urlTemplate, /\{destinationUrl\}/);
  assert.match(booking.destinationUrlTemplate, /booking\.com\/searchresults\.html\?ss=\{query\}/);
  assert.match(modules, /<AffiliateStaySearch/);
  assert.match(staySearch, /href=\{search\.redirectPath\}/);
  assert.match(staySearch, /target="_blank"/);
  assert.match(staySearch, /affiliateRel\(\)/);
  assert.match(staySearch, /opens in a new tab/);
});

test("public content does not display editorial review bylines", () => {
  const destinationGuide = read("components/destination-editorial-guide.tsx");
  const locationTour = read("components/location-tour-content.tsx");
  const gearGuide = read("app/[locale]/gear/[slug]/page.tsx");
  const activityOffers = read("components/affiliate-activity-offers.tsx");
  for (const file of [destinationGuide, locationTour, gearGuide, activityOffers]) {
    assert.doesNotMatch(file, /Editorially reviewed by|Redaktionell geprüft von|Link reviewed|Link geprüft am/);
  }
});
