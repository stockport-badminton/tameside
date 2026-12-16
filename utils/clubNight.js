// A club's `clubNightText` as it should be shown, or '' when there is nothing to show.
//
// Verbatim from Stockport's utils/clubNight.js. The column is free text from /admin/clubs,
// and a club with no club night of its own holds a placeholder ("None" for the No Club
// sentinel, "NA" at Stockport). Shown as-is that reads "Club night: None". Every reader goes
// through this, so the list of placeholders lives in one place.

const PLACEHOLDER = /^(none|na|n\/a|-)$/i;

function clubNightText(value) {
  const text = String(value == null ? '' : value).trim();
  return PLACEHOLDER.test(text) ? '' : text;
}

module.exports = { clubNightText };
