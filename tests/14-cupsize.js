// Cup size: the user sets the drink size in ml and the app picks the dose.
// For every brewer and brew style, the chosen dose must give about that much in
// the cup (within one 0.1 g step) and stay inside the brewer's dose limits.
// Also checks the QR maker that shows the xBloom link builds a valid symbol.
const H = require("./harness"); H.load();
const R = H.Reporter("14 CUP SIZE + QR");
const st = H.state, keep = JSON.parse(JSON.stringify(st));
H.BREWERS.forEach(b => H.GOALS.forEach(g => ["hot", "iced"].forEach(sv => [150, 250, 350].forEach(ml => {
  Object.keys(st).forEach(k => delete st[k]); Object.assign(st, keep, { brewer: b.id, goal: g.id, serve: sv });
  const d = H.doseForCup(ml); st.dose = d; const r = H.buildRecipe(st); R.count();
  const lim = H.doseLimit ? H.doseLimit() : 99;
  if (d > lim + 1e-9) R.flag("cup-limit", b.id + "/" + g.id + "/" + sv + " " + ml + "ml: dose " + d + "g above the limit " + lim + "g");
  else if (d < lim && Math.abs(r.incupEst - ml) > 4) R.flag("cup-miss", b.id + "/" + g.id + "/" + sv + " " + ml + "ml: dose " + d + "g gives " + r.incupEst + "ml");
}))));
Object.keys(st).forEach(k => delete st[k]); Object.assign(st, keep);
["https://share-h5.xbloom.com/?id=hmFKjxldtOFbZ2Kve%2BlxKw%3D%3D", "A"].forEach(t => {
  const m = H.qrMake(t); R.count();
  if (!m || (m.length - 17) % 4 !== 0) { R.flag("qr", "no valid symbol for " + t); return; }
  const n = m.length, finder = (x, y) => m[y][x] && m[y + 6][x + 6] && !m[y + 1][x + 1] && m[y + 3][x + 3];
  if (!finder(0, 0) || !finder(n - 7, 0) || !finder(0, n - 7)) R.flag("qr", "finder patterns missing for " + t);
});
R.count(); if (H.qrMake("x".repeat(200)) !== null) R.flag("qr", "too-long text should return null, not a broken code");
process.exit(R.done());
