// A club that also plays in the Stockport & District league: the link to its page there.
//
// Nine of our twelve clubs (Dec 2026) enter teams in both leagues, and Stockport has had a
// page per club since Aug 2026 that already ranks for those clubs' names. Two near-identical
// pages for one club means Google shows one and hides the other, so ours are written about
// the club in THIS league (its teams here, this season's fixtures and results), and each
// links to the other league's page so a visitor finds both whichever one Google picks.
// Stockport's club page links back the same way (league-site utils/siblingLeague.js).
//
// A list, not a lookup: the two leagues' databases are separate, and fetching Stockport's
// sitemap at render time would make our page depend on their site being up. Slugs are the
// same on both sites (utils/siteUrl.js clubSlug is a port of theirs), so an entry is just
// the slug. Each was checked to answer 200 on 16 Dec 2026; a club joining or leaving the
// other league means editing this list.

const SITE = 'https://www.stockport-badminton.co.uk';
const NAME = 'Stockport & District Badminton League';

const SLUGS = new Set([
  'aerospace', 'alderley-park', 'college-green', 'disley', 'ghap',
  'manor', 'mellor', 'shell', 'syddal-park',
]);

// { name, url } for the club's page in the other league, or null.
function siblingClubPage(slug) {
  return SLUGS.has(slug) ? { name: NAME, url: SITE + '/clubs/' + slug } : null;
}

module.exports = { siblingClubPage, SIBLING_SLUGS: SLUGS, SIBLING_SITE: SITE };
