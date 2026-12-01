// Read & prefill when the captain has ALREADY chosen the division.
//
// 1 Dec 2026, Hyde A v Hyde B: the card read perfectly (both teams, all 12 players), the
// captain had picked Division 1 before uploading, and the form came back with blank
// teams and blank players. prefill() set #division to the value it already had and fired
// `change`, which re-requested /teams; the teams were already in the list, so it set them
// at once; then that /teams answer rebuilt the team selects back to "Choose...". Picking
// the teams again by hand reloaded the player lists and wiped the players OCR had filled.
// Every other OCR spec uploads first, where prefill waits for /teams and there is no race.
const { test, expect } = require('@playwright/test');
const { expectVisible } = require('./helpers');

const DIVISION = '8'; // Division 1, which holds Hyde A (55) and Hyde B (56)

test('a division chosen before the upload does not wipe the prefilled teams and players', async ({ page }) => {
  await page.route('**/sign-s3?**', (route) => route.fulfill({
    json: { signedUrl: 'https://badmintontemp.s3.eu-west-1.amazonaws.com/tameside-ocr-x.jpg?X-Amz-Signature=x' },
  }));
  await page.route('https://badmintontemp.s3.eu-west-1.amazonaws.com/**', (route) => route.fulfill({ status: 200 }));

  await page.goto('/email-scorecard');
  await page.getByRole('link', { name: 'Enter Result' }).click();
  const modal = page.locator('#signupModal');
  await expectVisible(modal);

  // Real ids, so the mocked read names players the selects will actually offer.
  const roster = await page.evaluate(async () => {
    const get = (u) => fetch(u).then((r) => r.json());
    const [hm, hl, am, al] = await Promise.all([
      get('/eligiblePlayers/55/Male'), get('/eligiblePlayers/55/Female'),
      get('/eligiblePlayers/56/Male'), get('/eligiblePlayers/56/Female'),
    ]);
    const ids = (rows, n) => rows.slice(0, n).map((r) => r.id);
    return { home: { men: ids(hm, 4), ladies: ids(hl, 2) }, away: { men: ids(am, 4), ladies: ids(al, 2) } };
  });
  expect(roster.home.men.length).toBe(4);
  expect(roster.away.ladies.length).toBe(2);

  const games = {};
  for (let g = 1; g <= 18; g++) { games[`Game${g}homeScore`] = 21; games[`Game${g}awayScore`] = 12; }
  await page.route('**/scorecard-ocr/analyse', (route) => route.fulfill({
    json: {
      ok: true, divisionId: Number(DIVISION),
      teams: { home: { id: 55, name: 'Hyde A' }, away: { id: 56, name: 'Hyde B' } },
      result: { home: 18, away: 0 }, games, date: '2026-11-25', slots: roster, warnings: [],
    },
  }));

  // The captain picks the division first, and its teams load.
  await modal.locator('#division').selectOption(DIVISION);
  await modal.locator('#homeTeam option[value="55"]').waitFor({ state: 'attached' });

  await modal.locator('#ocr-file').setInputFiles({ name: 'card.jpg', mimeType: 'image/jpeg', buffer: Buffer.from([0xff, 0xd8, 0xff]) });
  await modal.locator('#ocr-go').click();
  await expect(modal.locator('#ocr-status')).toContainText('✓ Read Hyde A v Hyde B');

  // Let any straggling /teams or /eligiblePlayers answer land before judging.
  await page.waitForLoadState('networkidle');
  await expect(modal.locator('#homeTeam')).toHaveValue('55');
  await expect(modal.locator('#awayTeam')).toHaveValue('56');
  await expect(modal.locator('#homeMan1')).toHaveValue(String(roster.home.men[0]));
  await expect(modal.locator('#homeLady2')).toHaveValue(String(roster.home.ladies[1]));
  await expect(modal.locator('#awayMan4')).toHaveValue(String(roster.away.men[3]));
  await expect(modal.locator('#awayLady1')).toHaveValue(String(roster.away.ladies[0]));
});
