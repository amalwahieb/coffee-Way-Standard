// Bag scanner: the user copies the bag's text with iPhone Live Text and pastes it.
// readBag() must pull origin, process, roast, roast date and tasting notes out of
// real-looking labels in English and Arabic, and must not confuse a tasting note
// ("honey") or a best-before date with the process or the roast date.
const H = require("./harness"); H.load();
const R = H.Reporter("13 BAG SCANNER");
const NL = String.fromCharCode(10);
const today = new Date(2026, 10, 28, 12); // 28 Nov 2026

const cases = [
  { name: "english label",
    text: ["ONYX COFFEE LAB", "ETHIOPIA GUJI HAMBELA", "Process: Natural", "Roast: Light", "Tasting notes: Blueberry, jasmine, cacao", "Roasted on 11/10/2026", "250g"].join(NL),
    want: { kind: "single", origin: "ethiopia", process: "natural", roast: "light", roastDate: "2026-10-11", notes: "Blueberry, jasmine, cacao" } },
  { name: "arabic label with arabic digits",
    text: ["محمصة ساوث", "كولومبيا هويلا", "المعالجة: مغسولة", "درجة التحميص: متوسطة", "النكهات: شوكولاتة، كراميل", "تاريخ التحميص: ١٥/١١/٢٠٢٦"].join(NL),
    want: { kind: "single", origin: "colombia", process: "washed", roast: "medium", roastDate: "2026-11-15", notes: "شوكولاتة، كراميل" } },
  { name: "honey only as a tasting note",
    text: ["Kenya Nyeri AA", "Washed", "Notes: blackcurrant, honey, grapefruit", "Roast date 2026-11-20", "light roast"].join(NL),
    want: { origin: "kenya", process: "washed", roast: "light", roastDate: "2026-11-20" } },
  { name: "honey process",
    text: ["Costa Rica Tarrazu", "Honey process", "Medium roast"].join(NL),
    want: { origin: "costa-rica", process: "honey", roast: "medium" } },
  { name: "espresso blend",
    text: ["House Espresso Blend", "Brazil & Colombia", "Medium-dark roast"].join(NL),
    want: { kind: "blend", blendStyle: "espresso", roast: "med-dark" } },
  { name: "month name date, best-before ignored",
    text: ["Rwanda", "Roasted: 3 Nov 2026", "Best before 03/05/2027"].join(NL),
    want: { origin: "rwanda", roastDate: "2026-11-03" } },
  { name: "medium light roast level",
    text: ["Yemen Haraz", "Roast level: medium light", "Natural"].join(NL),
    want: { origin: "yemen", roast: "med-light", process: "natural" } },
];
cases.forEach(c => {
  const r = H.readBag(c.text, today);
  Object.keys(c.want).forEach(k => {
    R.count();
    if (r[k] !== c.want[k]) R.flag("scan-" + k, c.name + ": " + k + " = " + JSON.stringify(r[k]) + ", expected " + JSON.stringify(c.want[k]));
  });
});
// text with no coffee in it finds nothing
R.count();
const none = H.readBag("Hello world" + NL + "Thank you for your order", today);
if (none.found !== 0) R.flag("scan-noise", "found " + none.found + " fields in unrelated text");
// every id it returns exists in the app's lists
const ids = { origin: H.ORIGINS.map(o => o.id), process: H.PROCESSES.map(p => p.id), roast: H.ROASTS.map(r => r.id) };
cases.forEach(c => { const r = H.readBag(c.text, today); Object.keys(ids).forEach(k => { R.count(); if (r[k] && ids[k].indexOf(r[k]) < 0) R.flag("scan-id", c.name + ": unknown " + k + " id " + r[k]); }); });
// labels that list flavours without a "Notes" heading (Black Knight Adham, Dec 2026)
[
  { name: "unlabelled flavour list", text: ["Black Knight", "Blend", "- Honey", "- Caramel", "- Nuts", "ADHAM", "Acidity 3.75/10"].join(NL),
    want: { kind: "blend", notes: "honey, caramel, nuts" } },
  { name: "noisy photo text", text: ["Black Knight Blend - Honey cre! ADHAM 32*: /3.75| Acidity", "Blend ES = Honey examet AADHAM", "-Nuts"].join(NL),
    want: { kind: "blend", notes: "honey, nuts" } },
  { name: "honey process is not a note", text: ["Costa Rica Tarrazu", "Honey process", "Medium roast"].join(NL),
    want: { process: "honey", notes: undefined } },
].forEach(c => {
  const r = H.readBag(c.text, today);
  Object.keys(c.want).forEach(k => {
    R.count();
    if (r[k] !== c.want[k]) R.flag("scan-" + k, c.name + ": " + k + " = " + JSON.stringify(r[k]) + ", expected " + JSON.stringify(c.want[k]));
  });
});
process.exit(R.done());
