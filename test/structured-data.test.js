// utils/structuredData.js: the SportsEvent and breadcrumbs the event pages emit.
const { describe, it } = require('node:test');
const assert = require('node:assert');
const SD = require('../utils/structuredData');

const F = {
  id: 6171, date: new Date('2026-09-01T23:00:00Z'), homeTeam: 'Hyde A', awayTeam: "St Mary's A",
  divisionName: 'Division 1', startTime: '20:00:00', endTime: '22:00:00', status: 'outstanding',
  venueName: 'Hyde Leisure Centre', venueAddress: 'Hyde Leisure Centre, Walker Lane, Hyde, SK14 5PL. Park round the back.',
  venueLink: 'https://maps.example.test', Lat: 53.45, Lng: -2.08,
};

describe('sportsEvent', () => {
  const ev = SD.sportsEvent(F);

  it('uses real schema.org properties for the teams and the address', () => {
    assert.deepStrictEqual(ev.homeTeam, { '@type': 'SportsTeam', name: 'Hyde A' });
    assert.deepStrictEqual(ev.awayTeam, { '@type': 'SportsTeam', name: "St Mary's A" });
    assert.deepStrictEqual(ev.location.address, { '@type': 'PostalAddress', streetAddress: 'Hyde Leisure Centre, Walker Lane',
      addressLocality: 'Hyde', postalCode: 'SK14 5PL', addressCountry: 'GB' });
    assert.deepStrictEqual(ev.location.geo, { '@type': 'GeoCoordinates', latitude: 53.45, longitude: -2.08 });
    assert.ok(!('competitor' in ev) && !('Lat' in ev.location));
  });

  it('dates it on the UK day with London\'s offset, not the server\'s', () => {
    assert.strictEqual(ev.startDate, '2026-09-02T20:00:00+01:00');
    assert.strictEqual(ev.endDate, '2026-09-02T22:00:00+01:00');
    assert.strictEqual(SD.sportsEvent({ ...F, date: new Date('2027-01-05T00:00:00Z') }).startDate, '2027-01-05T20:00:00Z');
  });

  it('follows the fixture\'s status', () => {
    assert.strictEqual(SD.sportsEvent({ ...F, status: 'rearranging' }).eventStatus, 'https://schema.org/EventPostponed');
    assert.strictEqual(SD.sportsEvent({ ...F, status: 'void' }).eventStatus, 'https://schema.org/EventCancelled');
  });

  it('drops coordinates outside the league', () => {
    assert.strictEqual(SD.geoOf(54.45, -2.08), null);
    assert.strictEqual(SD.geoOf(0, 0), null);
  });

  it('serialises safely: an apostrophe stays one, and </script> cannot close the block', () => {
    const out = SD.jsonLd(SD.sportsEvent({ ...F, awayTeam: "St Mary's </script>" }));
    assert.match(out, /St Mary's \\u003c\/script>/);
    assert.doesNotMatch(out, /&#39;|<\/script>/);
    JSON.parse(out);
  });
});

describe('breadcrumbs', () => {
  it('numbers the trail and makes every link absolute', () => {
    const b = SD.breadcrumbs([{ name: 'Home', path: '/' }, { name: 'Hyde A vs Mellor A', path: '/event/1/x' }]);
    assert.deepStrictEqual(b.itemListElement.map(i => [i.position, i.name]), [[1, 'Home'], [2, 'Hyde A vs Mellor A']]);
    assert.match(b.itemListElement[1].item, /^https:\/\/.+\/event\/1\/x$/);
  });
});

describe('sportsClub', () => {
  const EDGELEY = {
    id: 41, name: 'Manchester Edgeley', clubNight: 'Sun', clubNightText: 'Thursday 8pm',
    venueName: 'Avondale Life Leisure', venueAddress: 'Avondale Life Leisure, Heathbank Rd, Cheadle Heath, Stockport SK3 0UP',
    gMapUrl: 'https://maps.example.test', Lat: 53.4009, Lng: -2.1852, clubWebsite: 'https://edgeley.example',
  };

  it('names the club\'s own page here as its url, never the club\'s website', () => {
    const c = SD.sportsClub(EDGELEY);
    assert.strictEqual(c['@type'], 'SportsClub');
    assert.strictEqual(c.name, 'Manchester Edgeley Badminton Club');
    assert.strictEqual(c.url, 'https://tameside-badminton.co.uk/clubs/manchester-edgeley');
    assert.deepStrictEqual(c.sameAs, ['https://edgeley.example']);
    assert.strictEqual(c.address.addressLocality, 'Stockport');
    assert.ok(!('addressRegion' in c.address), 'no hardcoded county');
  });

  // Edgeley's clubNight column says Sun and its text Thursday: the page shows the text, so
  // the markup must agree with it.
  it('takes the club night\'s day from the text the page shows', () => {
    const [h] = SD.sportsClub(EDGELEY).openingHoursSpecification;
    assert.deepStrictEqual(h, { '@type': 'OpeningHoursSpecification', dayOfWeek: 'https://schema.org/Thursday', opens: '20:00' });
    assert.deepStrictEqual(SD.openingHours('Tue', 'Tues 8pm - 10pm Summer Club available'),
      { '@type': 'OpeningHoursSpecification', dayOfWeek: 'https://schema.org/Tuesday', opens: '20:00', closes: '22:00' });
    assert.strictEqual(SD.openingHours('Tue', 'contact us'), null, 'no time, no hours');
  });

  it('adds the club\'s Stockport page to sameAs when it plays in both leagues', () => {
    const c = SD.sportsClub({ name: 'G.H.A.P', clubWebsite: 'http://www.ghap-badminton.com/' });
    assert.deepStrictEqual(c.sameAs, ['http://www.ghap-badminton.com/', 'https://www.stockport-badminton.co.uk/clubs/ghap']);
  });

  it('survives a club with no venue, no address and a placeholder club night', () => {
    const c = SD.sportsClub({ name: 'Hyde', clubNightText: 'None', address: null });
    assert.ok(!('address' in c) && !('location' in c) && !('openingHoursSpecification' in c) && !('description' in c));
    assert.ok(!('sameAs' in c));
  });
});
