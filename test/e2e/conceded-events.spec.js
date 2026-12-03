// A side with No Player in an event conceded it: the wizard fills both games 21-0 to the
// other side (static/js/conceded-events.js), but never over a valid score or anything the
// captain typed, and undoes itself if the player is put back. Reads only, nothing submitted.
const { test, expect } = require('@playwright/test');
const { openWizardToStep4, clickContinue } = require('./helpers');

const SHORT_A_LADY = { slots: { homeLady2: 'No Player Home Team' } };

const score = (modal, g) => Promise.all([
  modal.locator(`#Game${g}homeScore`).inputValue(),
  modal.locator(`#Game${g}awayScore`).inputValue(),
]);

// From step `from` to `to`, in order (each step's selects are built on the way through).
async function walkTo(modal, to, from = 4) {
  for (let s = from; s < to; s++) {
    for (const g of [(s - 4) * 2 + 1, (s - 4) * 2 + 2]) {
      if (!(await modal.locator(`#Game${g}homeScore`).inputValue())) {
        await modal.locator(`#Game${g}homeScore`).fill('21');
        await modal.locator(`#Game${g}awayScore`).fill('15');
      }
    }
    await clickContinue(modal, String(s));
  }
}

test('No Player for one side fills every event it is in with 21-0 to the other side', async ({ page }) => {
  const modal = await openWizardToStep4(page, SHORT_A_LADY);

  // Open A: nobody missing, nothing filled, no note.
  expect(await score(modal, 1)).toEqual(['', '']);
  await expect(modal.locator('.modal-body.step-4 .conceded-note')).toHaveCount(0);

  await walkTo(modal, 5); // Ladies: home Lady 2 is missing
  expect(await score(modal, 3)).toEqual(['0', '21']);
  expect(await score(modal, 4)).toEqual(['0', '21']);
  await expect(modal.locator('.modal-body.step-5 .conceded-note')).toContainText('No Player for the home side');

  await walkTo(modal, 8, 5); // Mixed B is played by home Lady 2 too
  expect(await score(modal, 9)).toEqual(['0', '21']);
  expect(await score(modal, 10)).toEqual(['0', '21']);
});

test("replaces the OCR's invalid 2-1 but keeps a valid score, and says so", async ({ page }) => {
  const modal = await openWizardToStep4(page, SHORT_A_LADY);
  // What the OCR prefill does: .value, no typing.
  await page.evaluate(() => {
    const set = (id, v) => { document.getElementById(id).value = v; };
    set('Game3homeScore', '2'); set('Game3awayScore', '1');
    set('Game4homeScore', '21'); set('Game4awayScore', '15');
  });
  await walkTo(modal, 5);
  expect(await score(modal, 3)).toEqual(['0', '21']);
  expect(await score(modal, 4)).toEqual(['21', '15']);
  await expect(modal.locator('.modal-body.step-5 .conceded-note')).toContainText('check it against the card');
});

test("never touches the captain's typing, and putting the player back undoes the fill", async ({ page }) => {
  const modal = await openWizardToStep4(page, SHORT_A_LADY);
  await walkTo(modal, 5);
  const lady2 = modal.locator('#FirstLadieshomeLady2');
  expect(await score(modal, 3)).toEqual(['0', '21']);

  // Put a real lady in: the fill is undone and the note goes.
  await lady2.selectOption({ index: 0 });
  expect(await score(modal, 3)).toEqual(['', '']);
  expect(await score(modal, 4)).toEqual(['', '']);
  await expect(modal.locator('.modal-body.step-5 .conceded-note')).toHaveCount(0);

  // The captain types half a game, then picks No Player again: their game is left alone.
  await modal.locator('#Game3homeScore').fill('5');
  await lady2.selectOption({ label: 'No Player Home Team' });
  expect(await score(modal, 3)).toEqual(['5', '']);
  expect(await score(modal, 4)).toEqual(['0', '21']);
});
