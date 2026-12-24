// A line-up list opened and left without a player sends scorecard_player_not_chosen
// (static/js/player-not-chosen.js). tblTrack is replaced to record what would go to
// PostHog. Reads only, nothing submitted.
const { test, expect } = require('@playwright/test');
const { clickContinue, expectVisible } = require('./helpers');

async function openToAwayStep(page) {
  await page.goto('/email-scorecard');
  await page.evaluate(() => {
    window.__tracked = [];
    window.tblTrack = (name, props, opts) => window.__tracked.push({ name, props, opts });
  });
  await page.getByRole('link', { name: 'Enter Result' }).click();
  const modal = page.locator('#signupModal');
  await expectVisible(modal);
  await modal.locator('#division').selectOption('8');
  await modal.locator('#homeTeam').selectOption('55');
  await modal.locator('#awayTeam').selectOption('56');
  await modal.locator('#awayMan1 option[value]:not([value=""])').first().waitFor({ state: 'attached' });
  await clickContinue(modal, '1');
  for (const [id, i] of [['homeMan1', 1], ['homeMan2', 2], ['homeMan3', 3], ['homeMan4', 4], ['homeLady1', 1], ['homeLady2', 2]]) {
    await modal.locator(`#${id}`).selectOption({ index: i });
  }
  await clickContinue(modal, '2');
  return modal;
}

const notChosen = (page) => page.evaluate(() =>
  window.__tracked.filter((e) => e.name === 'scorecard_player_not_chosen').map((e) => e.props));

test('a list opened and left empty is reported; one where a player is chosen is not', async ({ page }) => {
  const modal = await openToAwayStep(page);

  await modal.locator('#awayMan3').click();
  await modal.locator('#awayMan4').click(); // focus moves: Man 3 was left empty
  await modal.locator('#awayMan4').selectOption({ index: 1 });
  await modal.locator('#awayLady1').focus(); // Man 4 got a player: nothing

  await expect.poll(() => notChosen(page)).toHaveLength(1);
  const [e] = await notChosen(page);
  expect(e).toMatchObject({ slot: 'awayMan3', side: 'away', step: 3, team: '56', opens: 1, attempt: 1 });
  expect(e.players).toBeGreaterThan(0);
});

test('a list that already holds a player is not reported when re-opened', async ({ page }) => {
  const modal = await openToAwayStep(page);
  await modal.locator('#awayMan1').selectOption({ index: 1 });
  await modal.locator('#awayMan1').click();
  await modal.locator('#awayMan2').focus();
  expect(await notChosen(page)).toEqual([]);
});
