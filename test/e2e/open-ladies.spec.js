// "A lady played in an Open slot": the tick box under each side's men, and the card reader's
// suggestion (static/js/open-ladies.js). Hyde A (55) v Hyde B (56), reads only.
const { test, expect } = require('@playwright/test');
const { clickContinue, expectVisible } = require('./helpers');
const { readOnly } = require('./helpers/read-only');

const names = (page, id) => page.evaluate((i) =>
  [...document.querySelectorAll(`#${i} optgroup option`)].map((o) => o.textContent), id);

async function openWithTeams(page) {
  await page.goto('/email-scorecard');
  await page.getByRole('link', { name: 'Enter Result' }).click();
  const modal = page.locator('#signupModal');
  await expectVisible(modal);
  await modal.locator('#division').selectOption('8');
  await modal.locator('#homeTeam').selectOption('55');
  await modal.locator('#awayTeam').selectOption('56');
  for (const id of ['homeMan1', 'homeLady1', 'awayMan1', 'awayLady1']) {
    await modal.locator(`#${id} option:not([value=""]):not([value="0"])`).first().waitFor({ state: 'attached' });
  }
  return modal;
}

test('ticking the box adds the ladies to the four men, and she carries through the events', async ({ page, baseURL }) => {
  const guard = await readOnly(page, baseURL);
  const modal = await openWithTeams(page);
  await clickContinue(modal, '1');
  await expect(modal.locator('#homeMan1')).toBeFocused();
  expect(await names(page, 'homeMan4')).toEqual([]);

  for (const [i, id] of ['homeMan1', 'homeMan2', 'homeMan3'].entries()) await modal.locator(`#${id}`).selectOption({ index: i + 1 });
  const man1 = await modal.locator('#homeMan1').inputValue();
  await modal.getByLabel('A lady played in an Open slot').first().check();

  const ladies = await page.evaluate(() => [...document.querySelectorAll('#homeLady1 option')]
    .filter((o) => o.value && o.value !== '0').map((o) => o.textContent));
  for (const id of ['homeMan1', 'homeMan2', 'homeMan3', 'homeMan4']) expect(await names(page, id)).toEqual(ladies);
  expect(await names(page, 'awayMan4')).toEqual([]);
  await expect(modal.locator('#homeMan1')).toHaveValue(man1);

  await modal.locator('#homeMan4').selectOption({ label: ladies[2] });
  await modal.locator('#homeLady1').selectOption({ index: 1 });
  await modal.locator('#homeLady2').selectOption({ index: 2 });
  await clickContinue(modal, '2');
  for (const [i, id] of ['awayMan1', 'awayMan2', 'awayMan3', 'awayMan4'].entries()) await modal.locator(`#${id}`).selectOption({ index: i + 1 });
  await modal.locator('#awayLady1').selectOption({ index: 1 });
  await modal.locator('#awayLady2').selectOption({ index: 2 });
  await clickContinue(modal, '3');
  for (const id of ['SecondMenshomeMan4', 'FourthMenshomeMan4', 'FourthMixedhomeMan4']) {
    expect(await page.evaluate((i) => document.getElementById(i).selectedOptions[0].text, id)).toBe(ladies[2]);
  }
  await guard.assertNoWrites();
});

test('unticking it empties her slot rather than showing somebody else', async ({ page }) => {
  const modal = await openWithTeams(page);
  await clickContinue(modal, '1');
  await modal.locator('#homeMan1').selectOption({ index: 1 });
  const man1 = await modal.locator('#homeMan1').inputValue();
  const box = modal.getByLabel('A lady played in an Open slot').first();
  await box.check();
  await modal.locator('#homeMan4').selectOption({ label: (await names(page, 'homeMan4'))[0] });
  await box.uncheck();
  await expect(modal.locator('#homeMan4')).toHaveValue('');
  await expect(modal.locator('#homeMan1')).toHaveValue(man1);
});

test('the card reader suggests her: box ticked, slot left empty', async ({ page }) => {
  await page.route('**/sign-s3?**', (route) => route.fulfill({
    json: { signedUrl: 'https://badmintontemp.s3.eu-west-1.amazonaws.com/tameside-ocr-x.jpg?X-Amz-Signature=x' },
  }));
  await page.route('https://badmintontemp.s3.eu-west-1.amazonaws.com/**', (route) => route.fulfill({ status: 200 }));
  await page.goto('/email-scorecard');
  const roster = await page.evaluate(async () => {
    const get = (u) => fetch(u).then((r) => r.json());
    const [hm, hl, am, al] = await Promise.all([get('/eligiblePlayers/55/Male'), get('/eligiblePlayers/55/Female'),
      get('/eligiblePlayers/56/Male'), get('/eligiblePlayers/56/Female')]);
    return { hm, hl, am, al };
  });
  const ids = (rows, n) => rows.slice(0, n).map((r) => r.id);
  const lady = roster.hl[2];
  const name = `${lady.first_name.trim()} ${lady.family_name.trim()}`;
  await page.route('**/scorecard-ocr/analyse', (route) => route.fulfill({
    json: {
      ok: true, divisionId: 8, teams: { home: { id: 55, name: 'Hyde A' }, away: { id: 56, name: 'Hyde B' } },
      result: { home: 18, away: 0 }, games: {}, date: '2026-11-25', warnings: [],
      slots: { home: { men: [...ids(roster.hm, 3), null], ladies: ids(roster.hl, 2) }, away: { men: ids(roster.am, 4), ladies: ids(roster.al, 2) } },
      openLadies: { home: [{ id: lady.id, name }], away: [] },
    },
  }));
  await page.getByRole('link', { name: 'Enter Result' }).click();
  const modal = page.locator('#signupModal');
  await expectVisible(modal);
  await modal.locator('#ocr-file').setInputFiles({ name: 'card.jpg', mimeType: 'image/jpeg', buffer: Buffer.from([0xff, 0xd8, 0xff]) });
  await modal.locator('#ocr-go').click();
  await expect(modal.locator('#ocr-status')).toContainText('✓ Read Hyde A v Hyde B');
  await page.waitForLoadState('networkidle');
  await clickContinue(modal, '1');

  await expect(modal.locator('#homeOpenLadies')).toBeChecked();
  await expect(modal.locator('#homeOpenLadiesHint')).toContainText(`The card may show ${name} in an Open event.`);
  await expect(modal.locator('#homeMan4')).toHaveValue('');
  await expect(modal.locator('#homeMan3')).toHaveValue(String(roster.hm[2].id));
  expect(await names(page, 'homeMan4')).toContain(name);
  await expect(modal.locator('#awayOpenLadies')).not.toBeChecked();
  if (process.env.SHOT) for (const [k, w] of [['desktop', 1100], ['phone', 390]]) {
    await page.setViewportSize({ width: w, height: 900 });
    await page.locator('#homeOpenLadiesHint').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${process.env.SHOT}/${k}.png` });
  }
});
