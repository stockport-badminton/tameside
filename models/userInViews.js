const authz = require('../utils/authz');
const LewisHandicap = require('./lewisHandicap');

// Whether this login is the Lewis secretary (the `lewis_secretary` site setting's player),
// so the nav can offer them the handicaps page. Only a linked login that isn't a superadmin
// is asked about (a superadmin has it on /admin), so anonymous and most logged-in pages
// read nothing; the setting itself is cached for a minute.
async function isLewisSecretary(req) {
  const player = req.user && req.user.player;
  if (!player || player.id == null || authz.isSuperAdmin(req)) return false;
  return Number(player.id) === await LewisHandicap.navSecretaryId();
}

module.exports = function() {
    return function (req, res, next) {
      res.locals.user = req.user;
      // The club whose stats this login may see (utils/authz.js memberClub), so the nav
      // offers the stats pages on exactly the rule the pages enforce.
      res.locals.memberClub = authz.memberClub(req);
      res.locals.isLewisSecretary = false;
      if (!req.user) return next();
      isLewisSecretary(req)
        .then(yes => { res.locals.isLewisSecretary = yes; })
        .catch(() => {})
        .then(() => next());
    };
  };
