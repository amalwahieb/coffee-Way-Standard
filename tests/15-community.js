// Recipes checked against what other brewers publish (Dec 2026 review).
//
// xBloom: 1,899 public Studio recipes in xBloom's own community catalogue put hot
// pour-over at grind 52-63 (median 57), iced around 50, temperatures mostly 92-95C
// and a bloom of 40-60ml for 15g. The Original sits around grind 19-27 (median 24).
// CWS used to send grind 36 and 89C, far off what anyone actually brews.
// Hoffmann's own V60 recipe is 1:16.7 (15g/250g, 30g/500g); CWS gave 1:15.33 at 15g.
// AeroPress: Hoffmann brews 11g/200g with a 2-minute steep; CWS gave 1:13 and pressed at 1:25.
const H = require("./harness"); H.load();
const R = H.Reporter("15 COMMUNITY RECIPE CHECKS");
const st = H.state;

function xb(o) { Object.assign(st, { machine: "xbloom", machineOn: true, origin: "ethiopia", process: "washed", dose: 15, goal: "everyday", strength: "balanced", serve: "hot", roast: "medium", xbModel: "studio" }, o); H.machinePanel(); return H.xbLast(); }

H.ROASTS.forEach(ro => ["hot", "iced"].forEach(serve => ["studio", "original"].forEach(model => {
  const x = xb({ roast: ro.id, serve, xbModel: model });
  const lo = model === "studio" ? (serve === "hot" ? 50 : 44) : (serve === "hot" ? 18 : 14);
  const hi = model === "studio" ? (serve === "hot" ? 63 : 56) : (serve === "hot" ? 30 : 26);
  R.count();
  if (!(x.grind >= lo && x.grind <= hi)) R.flag("xb-grind", model + " " + serve + " " + ro.id + ": grind " + x.grind + " outside " + lo + "-" + hi);
  R.count();
  if (x.model !== (model === "original" ? 2 : 1)) R.flag("xb-model", model + " sent as model " + x.model);
  R.count();
  if (x.pours.some(p => p.temp > 95)) R.flag("xb-temp", "over 95C");
  if (serve === "hot") {
    R.count();
    if (Math.abs(x.pours[0].volume - 45) > 1) R.flag("xb-bloom", model + " " + ro.id + ": bloom " + x.pours[0].volume + "ml for 15g, expected 45");
    R.count();
    const sum = Math.round(x.pours.reduce((a, p) => a + p.volume, 0) * 10) / 10;
    if (Math.abs(sum - Math.round(x.dose * x.ratio * 10) / 10) > 0.05) R.flag("xb-sum", "pours " + sum + " vs dose x ratio");
  }
})));
// medium washed at 15g lands in the community's 92-95C band
R.count();
const t = xb({}).pours[0].temp;
if (t < 92 || t > 95) R.flag("xb-temp", "medium washed hot is " + t + "C, community sits at 92-95");

// Hoffmann Classic is 1:16.67 at Balanced, at any dose
[15, 20, 30].forEach(d => {
  R.count();
  const r = H.buildRecipe(H.base({ goal: "classic", dose: d, brewer: "v60" }));
  if (Math.abs(r.totalWater / d - 16.67) > 0.1) R.flag("hoffmann", d + "g gives " + r.ratioStr);
});
// AeroPress Balanced near 1:15 with a 2-minute steep, and fits an AeroPress XL (about 595ml)
[11, 15, 20].forEach(d => {
  R.count();
  const r = H.buildRecipe(H.base({ brewer: "aeropress", dose: d }));
  const ratio = r.totalWater / d;
  if (ratio < 14.5 || ratio > 15.8) R.flag("aeropress", d + "g gives " + r.ratioStr);
  const press = r.pours.find(p => p.label === "Press");
  R.count();
  if (!press || press.t < 110) R.flag("aeropress", "press at " + (press && press.t) + "s, expected about 2:00");
});
R.count();
const big = H.buildRecipe(H.base({ brewer: "aeropress", dose: 36 }));
if (big.totalWater > 595) R.flag("aeropress", "36g needs " + big.totalWater + "ml, over an AeroPress XL");
process.exit(R.done());
