// The data each email send site passes to its template.
//
// Shared between test/email-templates.test.js (which renders every one and asserts on the
// result) and tools/preview-emails.js (which renders the same thing for a human to look
// at), so the preview cannot drift from what the tests actually check. If a caller changes
// what it supplies, this is the one place to update.

const fixture = {
  homeTeamName: 'Hyde A', awayTeamName: 'Mellor B',
  divisionName: 'Division 1', playedOn: 'Tue 2 Sep 2026',
};

module.exports = {
  'scorecard-received': {
    ...fixture, homeScore: 6, awayScore: 3, scoreLabel: 'games',
    enteredBy: 'captain@example.com',
    confirmUrl: 'https://tameside-badminton.co.uk/populated-scorecard-beta/2164',
    photoUrl: 'https://tameside-badminton.co.uk/scorecard-photo/2164',
  },
  'scorecard-photo-added': {
    ...fixture, homeScore: 6, awayScore: 3, scoreLabel: 'games',
    confirmUrl: 'https://tameside-badminton.co.uk/populated-scorecard-beta/2164',
    photoUrl: 'https://tameside-badminton.co.uk/scorecard-photo/2164',
  },
  'fixture-reminder': {
    ...fixture, enterUrl: 'https://tameside-badminton.co.uk/email-scorecard',
  },
  'website-updated': {
    ...fixture, homeScore: 6, awayScore: 3,
    resultUrl: 'https://tameside-badminton.co.uk/fixtures',
    // The on-demand card, not a PNG on a container's disk — see the note at the
    // imageUrl call site in fixtureController.
    imageUrl: 'https://tameside-badminton.co.uk/resultImage/Hyde%20A/Mellor%20B/13/5/Division%201.jpg',
    matchStats: [
      { name: 'Andrew Capewell', teamName: 'Hyde A', gamesWon: 3, avgPtsFor: 20.6667, avgPtsAgainst: 14.25 },
      { name: 'Alice Cooper', teamName: 'Hyde A', gamesWon: 2, avgPtsFor: 18.5, avgPtsAgainst: 16 },
      { name: 'Neil Cooper', teamName: 'Mellor B', gamesWon: 1, avgPtsFor: 15.75, avgPtsAgainst: 19.5 },
    ],
  },
  'signup-received': {
    userEmail: 'newcaptain@outlook.com',
    approveUrl: 'https://tameside-badminton.co.uk/approve-user/auth0%7Cabc123',
  },
  'access-approved': {
    enterUrl: 'https://tameside-badminton.co.uk/email-scorecard',
    whyReceiving: 'You are receiving this because you asked for results-entry access on the league website.',
  },
  'contact-us': {
    senderEmail: 'someone@example.com', senderName: 'someone@example.com',
    messageHtml: 'Hello,<br />Is there space for a new team next season? We are based in Hyde '
      + 'and could field a mixed side.<br /><br />Thanks',
    whyReceiving: 'You are receiving this because you are listed as a contact for your club or the league.',
  },
  'league-notice': {
    subject: 'Handbooks are ready to collect', preview: 'Handbooks are ready to collect',
    messageHtml: 'The 2026/27 handbooks have arrived.<br /><br />Captains can collect them '
      + 'at the AGM on 18 September, or ask your club secretary to bring them along.',
    whyReceiving: 'You are receiving this because you are a registered player or club contact in the league.',
  },
  // The digest deliberately carries a club in each list rather than one empty list and
  // one full one: both blocks render, and the "overdue" colouring on a negative daysAway
  // is exercised. An empty list is covered by the guard test in the same file.
  'registration-digest': {
    dueSoon: [
      { name: 'Hyde', firstFixtureLabel: 'Wed 2 Sep 2026', dueLabel: 'was 3 days ago',
        daysAway: -3, chaseCount: 1 },
      { name: 'Medlock', firstFixtureLabel: 'Tue 8 Sep 2026', dueLabel: 'in 3 days',
        daysAway: 3, chaseCount: 0 },
    ],
    chased: [
      { name: 'Shell', firstFixtureLabel: 'Wed 23 Sep 2026', dueLabel: 'in 18 days',
        daysAway: 18, chaseCount: 2, chasedLabel: 'Mon 31 Aug 2026' },
    ],
    withinDays: 3, received: 4, total: 12, seasonLabel: '2026/2027',
    worklistUrl: 'https://tameside-badminton.co.uk/admin/registration-reminders',
    whyReceiving: 'You are receiving this because you are the league&rsquo;s results secretary '
      + 'and clubs still owe their registration forms.',
  },
  'missing-scorecards': {
    fixtures: [
      { date: 'Wed 30 Sep 2026', homeTeam: 'Manchester Edgeley A', awayTeam: 'GHAP B' },
      { date: 'Wed 30 Sep 2026', homeTeam: 'Hyde C', awayTeam: 'Medlock A' },
    ],
    socialPosts: [
      { match: 'Hyde A v Shell A', target: 'instagram',
        problem: 'the run did not finish, so it may be live' },
    ],
    rollover: 'The next season starts on 2027-06-30. Archive 2026/27 before then: '
      + 'node tools/season-archive.js 20262027.',
    handicaps: [{ date: 'Sun 3 Jan 2027', match: 'Syddal Park A v Hyde A' }],
    handicapsUrl: 'https://tameside-badminton.co.uk/lewis-shield/handicaps',
    handicapDaysAhead: 3,
    daysAgo: 6,
    whyReceiving: 'You are receiving this because you are the league&rsquo;s results secretary '
      + 'and a scorecard or a result post needs attention.',
  },
  'login-inactive': {
    firstName: 'Dave', email: 'dave@example.com',
    lastActive: '3 Oct 2025', deadline: '5 Dec 2026',
    keepUrl: 'https://tameside-badminton.co.uk/login/keep/abc123',
    whyReceiving: 'You are receiving this because you have a login to the Tameside '
      + 'Badminton League website.',
  },
  'login-cull-digest': {
    warned: [{ name: 'Dave Lee', email: 'dave@example.com' }],
    due: 2,
    reviewUrl: 'https://tameside-badminton.co.uk/admin/link-auth-accounts#cull',
    whyReceiving: 'You are receiving this because you are the league&rsquo;s results '
      + 'secretary and the monthly login cull ran.',
  },
  'registration-chase': {
    clubName: 'Hyde', teams: 3, firstFixtureLabel: 'Wed 2 Sep 2026',
    dueSentence: 'That has already been played, so this is overdue — please send the form '
      + 'back as soon as you can.',
    whyReceiving: 'You are receiving this because you are listed as a club or match secretary '
      + 'for Hyde in the league&rsquo;s records.',
  },
  // The shape utils/missedThreeEmail.buildMissedThreeNotice returns as `data`;
  // test/missed-three.test.js asserts the builder produces exactly these keys.
  'missed-three': {
    playerName: 'Leon Example', firstName: 'Leon', teamName: 'College Green A',
    nextTeamName: 'College Green B', pronoun: 'he', possessive: 'his', rule: '18',
    senderName: 'Neil',
    whyReceiving: 'You are receiving this because you are listed as a club or match secretary '
      + 'for College Green in the league&rsquo;s records.',
  },
  // The shape controllers/lewisReminderController buildReminder returns as `data`;
  // test/lewis-reminder.test.js asserts the builder produces exactly these keys.
  'lewis-reminder': {
    tonight: false, match: 'Syddal Park A v Hyde A', round: 'Preliminary round',
    dayLabel: 'Sunday 3 January', homeTeamName: 'Syddal Park A', awayTeamName: 'Hyde A',
    handicapUrl: 'https://tameside-badminton.co.uk/lewis-shield/handicap',
    drawUrl: 'https://tameside-badminton.co.uk/lewis-shield',
    contactUrl: 'https://tameside-badminton.co.uk/contact-us',
    secretary: 'Jonny Butler', setBy: 'the Lewis secretary, Jonny Butler',
    nextLine: 'If you win, you go into Round 1. It will be one of these:',
    next: [{ date: 'Tuesday 12 January 2027', teams: 'GHAP A v Hyde A' }, { date: 'Tuesday 19 January 2027', teams: 'GHAP A v Syddal Park A' }],
    images: {
      handicap: 'https://tameside-badminton.co.uk/static/images/emails/lewis-handicap-example.png?v=abc',
      possibleDates: 'https://tameside-badminton.co.uk/static/images/emails/lewis-possible-dates.png?v=abc',
    },
    whyReceiving: 'You are receiving this because you are listed as the captain or a club secretary '
      + 'of Syddal Park A or Hyde A, who play each other in the Lewis Shield.',
  },
};
