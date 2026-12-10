// Checks the catalog data and the implant-to-part compatibility rules.
// Run with `npm test` (or `node --test`) — Node 18+, no dependencies.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Load the browser scripts into one shared global scope, exactly as
// index.html's <script src> tags do, in the same order.
const root = path.join(__dirname, '..');
const scripts = [...fs.readFileSync(path.join(root, 'index.html'), 'utf8').matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]);
const ctx = vm.createContext({});
for (const file of scripts) {
  const src = fs.readFileSync(path.join(root, file), 'utf8');
  vm.runInContext(src, ctx, { filename: file });
}
const $ = (name) => vm.runInContext(name, ctx);
const SYSTEMS = $('SYSTEMS');
const SYSTEM_IDS = $('SYSTEM_IDS');
const IMPLANTS_CATEGORY = $('WIZARD_IMPLANTS_CATEGORY_NAME');

function find(sid, category, ref) {
  for (const group of SYSTEMS[sid].catalog[category] || []) {
    const item = group.items.find(([, r]) => r === ref);
    if (item) return { group, name: item[0] };
  }
  throw new Error(`${sid}: REF ${ref} is not in "${category}"`);
}
function implant(sid, ref) {
  const category = IMPLANTS_CATEGORY[sid];
  const { group, name } = find(sid, category, ref);
  return $('implantProfileFor')(sid, category, group.label, name);
}
function fits(sid, category, ref, profile) {
  const { group, name } = find(sid, category, ref);
  return $('partFits')(sid, category, group, name, profile);
}
function has(sid, category, ref) {
  return (SYSTEMS[sid].catalog[category] || []).some((g) => g.items.some(([, r]) => r === ref));
}
function orderLine(sid, category, ref) {
  const { group, name } = find(sid, category, ref);
  return { name, group: group.label, category, qty: 1, system: sid, ref };
}

/* ---------- Catalog data ---------- */

test('each system lists exactly its catalog categories', () => {
  for (const sid of SYSTEM_IDS) {
    const sys = SYSTEMS[sid];
    assert.deepEqual([...sys.order].sort(), Object.keys(sys.catalog).sort(), sid);
    for (const cat of sys.surgical) assert.ok(sys.order.includes(cat), `${sid}: ${cat}`);
  }
});

test('every item has a name and a REF, and no group lists a REF twice', () => {
  for (const sid of SYSTEM_IDS) {
    for (const [cat, groups] of Object.entries(SYSTEMS[sid].catalog)) {
      for (const group of groups) {
        assert.ok(group.label && group.items.length, `${sid} > ${cat}: empty group`);
        const refs = group.items.map(([name, ref]) => {
          assert.ok(typeof name === 'string' && name.trim(), `${sid} > ${group.label}: blank name`);
          assert.ok(typeof ref === 'string' && ref.trim() === ref && ref, `${sid} > ${group.label}: bad REF "${ref}"`);
          return ref;
        });
        assert.equal(new Set(refs).size, refs.length, `${sid} > ${group.label}: duplicate REF`);
      }
    }
  }
});

test('a REF names the same part everywhere within a system', () => {
  for (const sid of SYSTEM_IDS) {
    const nameByRef = new Map();
    for (const groups of Object.values(SYSTEMS[sid].catalog)) {
      for (const group of groups) {
        for (const [name, ref] of group.items) {
          if (nameByRef.has(ref)) assert.equal(name, nameByRef.get(ref), `${sid}: REF ${ref}`);
          else nameByRef.set(ref, name);
        }
      }
    }
  }
});

test('every implant resolves to one platform, and zygoma implants to one surface', () => {
  for (const sid of SYSTEM_IDS) {
    for (const group of SYSTEMS[sid].catalog[IMPLANTS_CATEGORY[sid]]) {
      for (const [name, ref] of group.items) {
        const p = implant(sid, ref);
        if (sid !== 'gm') assert.equal(p.platforms.size, 1, `${sid}: ${group.label} ${name}`);
        if (sid === 'nzcc' || sid === 'nzeh') assert.equal(p.generations.size, 1, `${sid}: ${group.label}`);
        if (sid === 'gm') assert.equal(p.diameters.size, 1, `gm: ${group.label}`);
      }
    }
  }
});

test('wizard steps and multi-unit cap/coping links point at real catalog groups', () => {
  const applyFilters = $('applyOptionLabelFilters');
  for (const [sid, steps] of Object.entries($('WIZARD_CONFIG'))) {
    for (const step of steps) {
      for (const option of step.options) {
        const groups = SYSTEMS[sid].catalog[option.category];
        assert.ok(groups, `${sid} > ${step.label}: no category "${option.category}"`);
        assert.ok(applyFilters(groups, option).length, `${sid} > ${step.label} > ${option.label}: filters match nothing`);
      }
    }
  }
  const links = [
    ...Object.entries($('MULTI_UNIT_CAP_TRIGGER')).map(([sid, c]) => [sid, c.category, c.capGroupLabel, c.capNameFilter]),
    ...Object.entries($('MULTI_UNIT_TEMP_COPING_CONFIG')).map(([sid, c]) => [sid, c.category, c.groupLabel, c.nameFilter]),
  ];
  for (const [sid, category, groupLabel, nameFilter] of links) {
    const group = (SYSTEMS[sid].catalog[category] || []).find((g) => g.label === groupLabel);
    assert.ok(group, `${sid}: no group "${groupLabel}" in "${category}"`);
    assert.ok(group.items.some(([name]) => !nameFilter || name.includes(nameFilter)), `${sid}: "${nameFilter}" matches nothing`);
  }
});

test('every group cites its catalog page, or says what is unverified', () => {
  const names = Object.keys($('CATALOG_SOURCES'));
  const cite = new RegExp(`^(${names.map((n) => n.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|')}) (p\\.\\d+|pp\\.\\d+(–\\d+)?(, \\d+(–\\d+)?)*)$`);
  const unverified = new Set();
  const check = (where, group) => {
    assert.ok(group.source || group.unverified, `${where}: "${group.label}" has no source`);
    if (group.source) {
      for (const part of group.source.split('; ')) assert.match(part, cite, `${where}: "${group.label}"`);
    }
    if (group.unverified) unverified.add(group.label);
  };
  for (const sid of SYSTEM_IDS) {
    for (const [cat, groups] of Object.entries(SYSTEMS[sid].catalog)) {
      for (const group of groups) check(`${sid} > ${cat}`, group);
    }
  }
  // Every one of these is on FOLLOW-UP.md. Settle it there before removing it here.
  assert.deepEqual([...unverified].sort(), [
    'DirectFit™ Screw',
    'For Multi-unit Abutment restorations',
    'Guided Implant Mount — CC S (NobelParallel S / NobelReplace S)',
    'Guided Implant Mount — NobelActive S',
    'Guided Template Abutment w/Screw — CC S',
    'Healing Abutment — for TiUnite® 45°/60° multi-unit abutments',
    'NP (6mm)',
    'RC',
    'Replacement Coping Screw, Neotorque® — GM Abutment',
    'TiUltra® Twist & Pilot Drills',
  ]);
});

/* ---------- Implant-to-part pairing ---------- */

test('Straumann BLC/BLX: RB and WB parts only fit their own base', () => {
  const rb = implant('blc', '035.9010S'); // Ø3.3 RB
  const wb = implant('blc', '035.9510S'); // Ø5.0 WB
  assert.ok(fits('blc', 'Closure Caps', '064.4100S', rb));
  assert.ok(!fits('blc', 'Closure Caps', '064.8102S', rb));
  assert.ok(fits('blc', 'Closure Caps', '064.8102S', wb));
  assert.ok(fits('blc', 'Healing Abutments — Crown', '064.4202S', rb)); // RB/WB fits both
  assert.ok(fits('blc', 'Healing Abutments — Crown', '064.4202S', wb));
  assert.ok(!fits('blc', 'Healing Abutments — Crown', '064.8511S', rb)); // WB-only ∅7
  // XL Ø5.5/Ø6.5 are WB only (Straumann AHA XC technical information; FDA recall Z-1671-2025).
  assert.ok(!fits('blc', 'Anatomic Healing Abutments XC', '064.4522S', rb));
  assert.ok(fits('blc', 'Anatomic Healing Abutments XC', '064.4522S', wb));
  assert.ok(!fits('blc', 'Anatomic Healing Abutments XC', '064.8482S', rb));
  assert.ok(fits('blc', 'Anatomic Healing Abutments XC', '064.4482S', rb)); // XL Ø4.5 stays RB/WB
  assert.ok(fits('blx', 'Closure Caps', '064.4100S', implant('blx', '061.3310'))); // BLX Ø3.5 RB
});

test('Straumann BLT: SC, NC and RC parts stay on their own connection', () => {
  const sc = implant('blt', '021.0010');
  const nc = implant('blt', '021.3310');
  const rc = implant('blt', '021.5310');
  assert.ok(!fits('blt', 'Replacement Screws', '025.2900', sc)); // NC basal screw
  assert.ok(fits('blt', 'Replacement Screws', '025.2900', nc));
  assert.ok(fits('blt', 'Replacement Screws', '025.2926', rc)); // NC/RC shared
  assert.ok(!fits('blt', 'Replacement Screws', '025.2926', sc));
  assert.ok(fits('blt', 'Replacement Screws', '025.0031', sc)); // SC basal screw
});

test('Straumann BLT: every platform gets impression parts and a final abutment of its own', () => {
  const types = $('builderPartTypes')('blt');
  const offered = (label, profile) => JSON.parse(JSON.stringify(types.find((p) => p.label === label).options
    .flatMap((o) => $('optionGroups')('blt', o, profile).flatMap((g) => g.items.map(([, ref]) => ref)))));
  const nc = implant('blt', '021.3310');
  for (const ref of ['021.5310', '021.7310']) { // Ø4.1 and Ø4.8 RC
    const rc = implant('blt', ref);
    assert.deepEqual(offered('Impression Coping', rc), ['025.4202', '025.4201', '025.4101']);
    assert.deepEqual(offered('Final Abutment', rc), ['022.0103']); // RC Variobase for Crown
  }
  const ncFinal = offered('Final Abutment', nc);
  for (const ref of ['022.2102', '025.2921', '022.0106', '022.2410']) assert.ok(ncFinal.includes(ref), ref); // anatomic, Variobase, gold
  assert.ok(!ncFinal.includes('022.0084')); // Variobase for Crown AS stays out, as for BLC
  assert.ok(!offered('Impression Coping', nc).includes('025.4202'));
});

test('Nobel conical connection: implants map to the right platform', () => {
  const platform = (sid, ref) => [...implant(sid, ref).platforms][0];
  assert.equal(platform('nact', '36769'), '3.0'); // NobelActive Ø3.0
  assert.equal(platform('nact', '34125'), 'NP'); // Ø3.5
  assert.equal(platform('nact', '34131'), 'RP'); // Ø4.3
  assert.equal(platform('nact', '34137'), 'RP'); // Ø5.0 is RP, not WP
  assert.equal(platform('nact', '37808'), 'WP'); // Ø5.5
  assert.equal(platform('npcc', '37965'), 'NP'); // NobelParallel CC Ø3.75
  assert.equal(platform('nrcc', '36705'), 'RP'); // NobelReplace CC RP Ø4.3
});

test('Nobel conical connection: parts are offered only for the implant platform', () => {
  const np = implant('nact', '34125');
  assert.ok(fits('nact', 'Cover Screws', '36649', np));
  assert.ok(!fits('nact', 'Cover Screws', '36650', np));
  assert.ok(!fits('nact', 'Healing Abutments — Crown', '36643', np)); // RP healing abutment
  // Nothing in the multi-unit line fits a 3.0 implant: the wizard must say so, not offer other platforms.
  const muStep = $('WIZARD_CONFIG').nact.find((s) => s.label === 'Multi-unit Abutment');
  assert.equal($('wizardCandidateGroups')('nact', muStep.options[0].category, implant('nact', '36769'), muStep.options[0]).length, 0);
});

test('NobelZygoma: TiUltra and TiUnite implants each get their own abutment line', () => {
  const tiUltra = implant('nzcc', '301541');
  const tiUnite = implant('nzcc', '38275');
  assert.ok(fits('nzcc', 'Multi-unit Abutments', '301575', tiUltra)); // Xeal 45°
  assert.ok(!fits('nzcc', 'Multi-unit Abutments', '37624', tiUltra)); // ext hex 45°
  assert.ok(fits('nzcc', 'Multi-unit Abutments', '37624', tiUnite));
  assert.ok(!fits('nzcc', 'Multi-unit Abutments', '301575', tiUnite));
});

test('NobelZygoma: standard multi-unit healing caps and temporary coping fit both surfaces', () => {
  for (const sid of ['nzcc', 'nzeh']) {
    const profiles = sid === 'nzcc' ? [implant(sid, '301541'), implant(sid, '38275')] : [implant(sid, '301554'), implant(sid, '38283')];
    for (const p of profiles) {
      for (const ref of ['300162', '300163', '300164', '300165', '300166', '300167', '29046']) assert.ok(fits(sid, 'Multi-unit Abutments', ref, p), `${sid} ${ref}`);
    }
    assert.ok(!has(sid, 'Multi-unit Abutments', '38915'), `${sid}: snap coping is Xeal CC/TCC only`);
    const cfg = $('MULTI_UNIT_TEMP_COPING_CONFIG')[sid];
    const group = SYSTEMS[sid].catalog[cfg.category].find((g) => g.label === cfg.groupLabel);
    assert.deepEqual(Array.from(group.items.filter(([name]) => name.includes(cfg.nameFilter)), ([, ref]) => ref), ['29046']);
    assert.ok($('MULTI_UNIT_CAP_TRIGGER')[sid], sid);
    assert.ok(has(sid, 'All-on-X Components', '300162'), sid);
  }
});

test('Neodent GM: implant analogs match the implant diameter', () => {
  // Numbering per the Neodent 2026 catalog (the 2018 edition swaps 101.089/101.103 — see FOLLOW-UP.md).
  const analogs = 'Impression Components & Analogs';
  assert.ok(fits('gm', analogs, '101.103', implant('gm', '140.943'))); // Ø3.5 -> Ø3.5/3.75 analog
  assert.ok(!fits('gm', analogs, '101.089', implant('gm', '140.943'))); // Ø4.0/4.3 analog
  assert.ok(fits('gm', analogs, '101.089', implant('gm', '140.948'))); // Ø4.3
  assert.ok(fits('gm', analogs, '101.090', implant('gm', '140.1009'))); // Ø6.0 -> Ø5.0/6.0
  assert.ok(!fits('gm', analogs, '101.090', implant('gm', '140.943')));
  assert.ok(!fits('gm', analogs, '101.090', implant('gm', '140.1059'))); // no listed analog for Ø7.0
});

test('the Multi-unit Abutment step offers only abutments', () => {
  const notAnAbutment = /\bcaps?\b|coping|analog|\bscrews?\b(?!-)|impression|healing|polish|guide|\bplan\b|\bpins?\b|\baids?\b|accessor/i;
  for (const [sid, steps] of Object.entries($('WIZARD_CONFIG'))) {
    const step = steps.find((s) => s.label === 'Multi-unit Abutment');
    if (!step) continue;
    const opt = step.options[0];
    const groups = $('applyOptionLabelFilters')(SYSTEMS[sid].catalog[opt.category], opt);
    assert.ok(groups.length, sid);
    for (const g of groups) assert.doesNotMatch(g.label, notAnAbutment, `${sid}: ${g.label}`);
  }
});

test('multi-unit temporary copings: Nobel MUA Plus never gets the Xeal-only snap coping', () => {
  const cfg = $('MULTI_UNIT_TEMP_COPING_CONFIG').nact;
  const group = SYSTEMS.nact.catalog[cfg.category].find((g) => g.label === cfg.groupLabel);
  const offered = Array.from(group.items.filter(([name]) => name.includes(cfg.nameFilter)), ([, ref]) => ref);
  assert.deepEqual(offered, ['29046']);
});

// Article numbers corrected against the uploaded manufacturer catalogs
// (Nobel Biocare 2024/2025, Straumann iEXCEL 2026, Neodent GM 2018).
test('catalog-verified article numbers', () => {
  const expected = [
    ['nact', 'Surgical Instruments', '87294', 'NobelActive® PureSet'],
    ['npcc', 'Surgical Instruments', '87295', 'NobelParallel® CC PureSet'],
    ['nrcc', 'Surgical Instruments', '87296', 'NobelReplace® CC PureSet'],
    ['nact', 'Surgical Instruments', '31278', 'Ø1.5mm, 7–15mm'],
    ['nact', 'Surgical Instruments', '37875', 'Ø4.2/5.0mm, 7–10mm'],
    ['nact', 'Surgical Instruments', '37876', 'Ø4.2/5.0mm, 7–15mm'],
    ['npcc', 'Surgical Instruments', '37991', 'Ø3.75mm, 7–18mm'],
    ['npcc', 'Surgical Instruments', '37996', 'Ø5.5mm, 7–10mm'],
    ['nact', 'Clinical & Laboratory Screws', '37894', 'Laboratory Screw, NP'],
    ['nact', 'Clinical & Laboratory Screws', '37895', 'Laboratory Screw, RP/WP (5/pkg)'],
    ['nact', 'Clinical & Laboratory Screws', '37367', 'Omnigrip Clinical Screw, NP'],
    ['nact', 'Locator R-Tx® Abutments', 'REF30015-01', 'Ø4.0mm (4/pkg)'],
    ['nact', 'Locator R-Tx® Abutments', 'REF08530-20', 'Ø4.0mm (20/pkg)'],
    ['blc', 'Novaloc® Abutments', '2010.703-NOV', 'Matrix Housing, Extended (4 pcs)'],
    ['gm', 'Impression Components & Analogs', '101.103', 'Ø3.5/3.75mm'], // Neodent 2026 p.23
    ['gm', 'Impression Components & Analogs', '101.089', 'Ø4.0/4.3mm'],
    ['gm', 'Impression Components & Analogs', '101.090', 'Ø5.0/6.0mm'],
    ['gm', 'Impression Components & Analogs', '108.161', 'Closed Tray, Long'],
    ['gm', 'Impression Components & Analogs', '108.162', 'Open Tray, Regular'],
    ['gm', 'Surgical Instruments', '105.168', 'GM Implant Driver — Contra-angle'], // Neodent 2026 p.46
    ['gm', 'Surgical Instruments', '105.129', 'GM Implant Driver — Torque Wrench, Short (22mm)'],
    ['gm', 'Surgical Instruments', '105.130', 'GM Implant Driver — Torque Wrench, Long (30mm)'],
    ['gm', 'Surgical Instruments', '103.561', 'Tapered Drill Ø3.5mm'], // 103.513 is the pilot drill (p.44)
    ['gm', 'GM Healing Abutments', '106.228', 'Profile 2.5mm'], // Ø7.0 customizable starts at 2.5
    ['gm', 'GM Healing Abutments', '106.232', 'Profile 6.5mm'],
    ['gm', 'GM Mini Conical Abutments (Multi-unit)', '118.410', 'One Step Hybrid Coping, Long'],
    ['nact', 'Esthetic Abutments & Universal Base', '301101', 'NP, H1.5mm'], // US numbers
    ['nact', 'Esthetic Abutments & Universal Base', '301106', 'WP, H3.0mm'],
    ['blc', 'Healing Abutments — Crown', '064.8511S', 'GH 1.5 / AH 2mm (3.5mm)'],
    ['blc', 'Healing Abutments — Crown', '064.8514S', 'GH 2.5 / AH 4mm (6.5mm)'],
    ['blc', 'Healing Abutments — Crown', '064.8217S', 'GH 2.5 / AH 2mm (4.5mm)'], // iEXCEL 2026 p.27, WB ∅6.0
    ['blc', 'Healing Abutments — Crown', '064.8218S', 'GH 2.5 / AH 4mm (6.5mm)'],
    ['blt', 'Replacement Screws', '025.4900', 'For Anatomic/Variobase Crown'], // RC basal screw, Straumann 2022/2023 p.222
  ];
  for (const [sid, category, ref, name] of expected) {
    assert.ok(find(sid, category, ref).name.startsWith(name), `${sid} ${ref}: "${find(sid, category, ref).name}"`);
  }
  // Instruments for platforms a system doesn't have are not listed under it.
  for (const ref of ['36773', '36774', '37861', '37862', '31278']) assert.ok(!has('npcc', 'Surgical Instruments', ref), `npcc ${ref}`);
  for (const ref of ['36773', '36774', '37859', '37860', '37861', '37862', '37869', '37870']) assert.ok(!has('nrcc', 'Surgical Instruments', ref), `nrcc ${ref}`);
  // Lab screw 37894 is NP only.
  assert.ok(!fits('nact', 'Clinical & Laboratory Screws', '37894', implant('nact', '34131')));
});

test('torque and driver: catalog-format strings, only on sourced groups', () => {
  const value = '(?:Max )?\\d+(?:–\\d+)? Ncm|Hand-tight';
  const torqueFormat = new RegExp(`^(?:${value})(?: \\([^():]+: (?:${value})\\))?$`);
  let n = 0;
  for (const sid of SYSTEM_IDS) {
    for (const [cat, groups] of Object.entries(SYSTEMS[sid].catalog)) {
      for (const g of groups) {
        const where = `${sid} > ${cat} > ${g.label}`;
        if (g.torque !== undefined) assert.match(g.torque, torqueFormat, where);
        if (g.driver !== undefined) {
          assert.equal(typeof g.driver, 'string', where);
          assert.ok(g.driver.trim() === g.driver && g.driver.length > 0 && g.driver.length <= 50, `${where}: driver "${g.driver}"`);
        }
        if (g.torque || g.driver) { assert.ok(g.source, `${where}: torque/driver needs a catalog source`); n++; }
      }
    }
  }
  assert.ok(n > 0);
  const tq = (sid, category, ref) => { const { group } = find(sid, category, ref); return [group.torque, group.driver]; };
  assert.deepEqual(tq('nact', 'Multi-unit Abutments Plus', '38879'), ['35 Ncm', 'Multi-unit screwdriver']); // Nobel p.76
  assert.deepEqual(tq('nact', 'Multi-unit Abutments Plus', '38889'), ['15 Ncm', 'Unigrip screwdriver']); // 17°
  assert.deepEqual(tq('nact', 'Esthetic Abutments & Universal Base', '36665'), ['35 Ncm (3.0: 15 Ncm)', 'Unigrip screwdriver']);
  assert.deepEqual(tq('nzeh', 'Multi-unit Abutments', '301567'), ['35 Ncm', 'Multi-unit screwdriver']); // zygoma p.122
  assert.deepEqual(tq('gm', 'GM Mini Conical Abutments (Multi-unit)', '115.243'), ['32 Ncm', 'Hexagonal Prosthetic Driver + torque wrench']); // Neodent p.19
  assert.deepEqual(tq('gm', 'GM Healing Abutments', '106.207'), ['Max 10 Ncm', 'Neo Manual Screwdriver']);
  assert.deepEqual(tq('blc', 'Replacement Screws', '065.0037'), [undefined, 'AS screwdriver']);
  // Neither Straumann catalog states a tightening torque.
  for (const sid of ['blc', 'blt']) {
    for (const groups of Object.values(SYSTEMS[sid].catalog)) for (const g of groups) assert.equal(g.torque, undefined, `${sid}: ${g.label}`);
  }
});

test('order output catalog pages: each line gets its group\'s page, or the unverified note', () => {
  const src = (sid, category, ref) => JSON.parse(JSON.stringify($('catalogSourceFor')(orderLine(sid, category, ref))));
  assert.deepEqual(src('blc', 'Implants', '035.9010S'), { source: 'Straumann iEXCEL 2026 p.5' });
  assert.deepEqual(src('nact', 'Clinical & Laboratory Screws', '29285'), { source: 'Nobel 2024/2025 pp.79, 128' });
  assert.deepEqual(src('nact', 'Clinical & Laboratory Screws', '38420'), { unverified: '38420 is not in Nobel 2024/2025' });
  assert.ok(src('nzcc', 'Surgical Instruments & Sets', '301606').unverified);
  assert.deepEqual(src('nzcc', 'Surgical Instruments & Sets', '301602'), { source: 'Nobel 2024/2025 p.46' });
  assert.ok(src('gm', 'Replacement Screws', '116.303').unverified);
  // A line added from the All-on-X tab finds its group's page too.
  const allOnX = SYSTEMS.blc.catalog['All-on-X Components'][0];
  const line = { system: 'blc', category: 'All-on-X Components', group: allOnX.label, name: allOnX.items[0][0], ref: allOnX.items[0][1] };
  assert.equal($('catalogSourceFor')(line).source, allOnX.source);
});

test('the order check flags parts that fit none of the implants, and nothing else', () => {
  const order = {};
  for (const line of [
    orderLine('blc', 'Implants', '035.9010S'), // RB implant
    orderLine('blc', 'Healing Abutments — Crown', '064.4202S'), // RB/WB — fine
    orderLine('blc', 'Closure Caps', '064.8102S'), // WB — mismatch
    orderLine('nact', 'Implants', '34131'), // RP implant
    orderLine('nact', 'Cover Screws', '36650'), // RP — fine
  ]) order[`${line.system}::${line.ref}`] = line;
  const warnings = $('detectPlatformMismatches')(order);
  // Array.from: the sandbox's arrays have their own prototype, which deepEqual rejects.
  assert.deepEqual(Array.from(warnings, (w) => `${w.system} ${w.item.ref}`), ['blc 064.8102S']);
});

function orderOf(...lines) {
  const order = {};
  for (const line of lines) order[`${line.system}::${line.ref}`] = line;
  return order;
}

test('the order check flags parts from a system none of the implants belong to', () => {
  const other = (order) => Array.from($('detectOtherSystemParts')(order), (w) => `${w.system} ${w.item.ref}`);
  // A Straumann closure cap with only NobelActive implants.
  assert.deepEqual(other(orderOf(orderLine('nact', 'Implants', '34131'), orderLine('blc', 'Closure Caps', '064.4100S'))), ['blc 064.4100S']);
  // BLC and BLX share prosthetics; the Nobel conical systems share theirs.
  assert.deepEqual(other(orderOf(orderLine('blx', 'Implants', SYSTEMS.blx.catalog.Implants[0].items[0][1]), orderLine('blc', 'Closure Caps', '064.4100S'))), []);
  assert.deepEqual(other(orderOf(orderLine('nact', 'Implants', '34131'), orderLine('nrcc', 'Cover Screws', '36650'))), []);
  // No implants in the order: parts for stock, nothing to compare against.
  assert.deepEqual(other(orderOf(orderLine('blc', 'Closure Caps', '064.4100S'), orderLine('nact', 'Cover Screws', '36650'))), []);
});

test('the order check flags parts still awaiting confirmation, and drivers are summed up', () => {
  const unconfirmed = (order) => Array.from($('detectUnconfirmedParts')(order), (w) => w.item.ref);
  assert.deepEqual(unconfirmed(orderOf(
    orderLine('nact', 'Locator R-Tx® Abutments', 'REF30506-06'), // caution
    orderLine('nact', 'Clinical & Laboratory Screws', '38420'), // not in the catalog
    orderLine('nact', 'Locator R-Tx® Abutments', 'REF30506-05'), // fine
  )), ['REF30506-06', '38420']);
  const drivers = plain($('orderDrivers')(orderOf(
    orderLine('nact', 'Multi-unit Abutments Plus', '38878'),
    orderLine('nact', 'Cover Screws', '36650'),
    orderLine('nact', 'Implants', '34131'),
  )));
  assert.deepEqual(drivers, [
    { driver: 'Multi-unit screwdriver', torques: ['35 Ncm'] },
    { driver: 'Unigrip screwdriver', torques: ['Hand-tight'] },
  ]);
});

test('overdenture reminder: an attachment abutment without its inserts or processing parts', () => {
  const missing = (order) => Array.from($('missingOverdentureParts')(order), (r) => r.missing);
  const abutment = orderLine('nact', 'Locator R-Tx® Abutments', 'REF30507-02');
  assert.deepEqual(missing(orderOf(abutment)), ['Retention Inserts', 'Overdenture Processing']);
  // Inserts listed under a sibling system of the same line count too.
  assert.deepEqual(missing(orderOf(abutment, orderLine('nrcc', 'Locator R-Tx® Abutments', 'REF30002-01'), orderLine('nact', 'Locator R-Tx® Abutments', 'REF30012-01'))), []);
  // No abutment, no reminder.
  assert.deepEqual(missing(orderOf(orderLine('nact', 'Locator R-Tx® Abutments', 'REF30002-01'))), []);
});

// ---------- Barcode scanning (scan.js) ----------

test('scanning: every REF stays distinct once punctuation is dropped', () => {
  for (const [key, parts] of $('scanRefIndex')()) {
    assert.equal(new Set(parts.map((p) => p.ref)).size, 1, `${key}: ${parts.map((p) => `${p.sid} ${p.ref}`).join(', ')}`);
  }
  assert.deepEqual(Array.from($('partsForRef')('0644100S'), (p) => p.ref), ['064.4100S', '064.4100S']); // BLC and BLX
  assert.deepEqual(Array.from($('partsForRef')('REF 30506-05'), (p) => p.sid), ['nrcc', 'nact', 'npcc']);
  assert.equal($('partsForRef')('12345678').length, 0);
});

test('scanning: GS1 and HIBC label codes', () => {
  const printed = plain($('parseGs1')('(01)07630031740526(17)280331(10)LOT123(240)021.4308'));
  assert.deepEqual(printed, { gtin: '07630031740526', lot: 'LOT123', serial: '', ref: '021.4308', expiry: '2028-03-31' });
  // Raw form: symbology prefix, fixed fields run on, variable ones end at GS.
  const raw = plain($('parseGs1')(']d2010763003174052617280300' + '10AB12\x1d' + '21XYZ'));
  assert.deepEqual(raw, { gtin: '07630031740526', lot: 'AB12', serial: 'XYZ', ref: '', expiry: '2028-03' });
  assert.equal($('parseGs1')('36117'), null);
  assert.equal($('parseGs1')('(10)LOT'), null); // no GTIN
  assert.deepEqual(plain($('parseHibc')('+H123ABC1231C')), { lic: 'H123', pcn: 'ABC123' });
  assert.deepEqual(plain($('parseHibc')('+H123ABC1231/$$52001510X3G')), { lic: 'H123', pcn: 'ABC123' });
  assert.equal($('parseHibc')('+$$52001510X3G'), null); // secondary only
  // What gets tried as a REF.
  assert.deepEqual(plain($('readLabelCode')('(01)07630031740526(240)36117').tries), ['36117']);
  assert.deepEqual(plain($('readLabelCode')('(01)07630031740526(10)L1').tries), []); // GTIN only: looked up, not guessed
  assert.deepEqual(plain($('readLabelCode')('REF 36117').tries), ['REF 36117', 'REF', '36117'].filter((s) => $('normRef')(s).length >= 4));
});

// Open questions (see FOLLOW-UP.md): the catalogs contradict these, so the
// app asks for confirmation before adding them until the reps confirm.
test('parts awaiting manufacturer confirmation carry a caution', () => {
  const awaiting = [
    ['blc', 'Implants', '035.9410S'], // BLC Ø4.5 platform
    ['blc', 'Implants', '035.8410S'],
    ['nact', 'Locator R-Tx® Abutments', 'REF30506-06'], // NP 6mm
    ['nzcc', 'Surgical Instruments & Sets', '301602'], // zygoma TiUltra drills
    ['nzeh', 'Surgical Instruments & Sets', '301606'],
    ['gm', 'Impression Components & Analogs', '101.103'], // analog numbering differs 2018 vs 2026
    ['gm', 'Replacement Screws', '116.267'], // Neotorque GM Abutment coping screw misprinted
  ];
  for (const [sid, category, ref] of awaiting) {
    const { group } = find(sid, category, ref);
    assert.ok(group.caution && group.caution.length > 40, `${sid} ${ref}: no caution`);
  }
  assert.ok(!find('nact', 'Locator R-Tx® Abutments', 'REF30506-05').group.caution); // only the 6mm one
  assert.ok(!find('gm', 'Surgical Instruments', '105.133').group.caution); // confirmed by the 2026 catalog
});

// ---------- Case builder (case-builder.js) ----------
const plain = (x) => JSON.parse(JSON.stringify(x));

test('case builder: every implant appears exactly once in its system\'s grid', () => {
  for (const sid of SYSTEM_IDS) {
    const grid = $('implantGrid')(sid);
    const groups = SYSTEMS[sid].catalog[grid.category];
    assert.equal(grid.rows.length, groups.length, sid);
    const cols = $('gridColumns')(grid.rows);
    const seen = new Set();
    for (const row of grid.rows) {
      assert.ok(grid.variants.includes(row.variant), `${sid}: ${row.group.label}`);
      for (const [name, ref] of row.group.items) {
        const key = $('lengthKey')(name);
        assert.ok(cols.includes(key), `${sid}: no column for "${name}"`);
        assert.equal(row.group.items.filter(([n]) => $('lengthKey')(n) === key).length, 1, `${sid}: two lengths share a cell in ${row.group.label}`);
        seen.add(ref);
      }
    }
    assert.equal(seen.size, groups.reduce((n, g) => n + g.items.length, 0), sid);
  }
  // Rows read as diameters, with the surface as the switch above the grid.
  const blc = plain($('implantGrid')('blc'));
  assert.deepEqual(blc.variants, ['SLActive®, Roxolid®', 'SLA®, Roxolid®']);
  assert.equal(blc.rows[3].label, 'Ø 4.5mm WB');
  assert.deepEqual(plain($('implantGrid')('nact')).rows.map((r) => r.label), ['Ø3.0mm', 'Ø3.5mm', 'Ø4.3mm', 'Ø5.0mm', 'Ø5.5mm']);
});

test('case builder: the multi-unit healing cap is offered right after the abutment', () => {
  for (const sid of SYSTEM_IDS) {
    const labels = plain($('builderPartTypes')(sid)).map((p) => p.label);
    const cap = $('MULTI_UNIT_CAP_TRIGGER')[sid];
    const mu = labels.indexOf('Multi-unit Abutment');
    if (cap && mu >= 0) assert.equal(labels[mu + 1], `Multi-unit ${cap.capLabel}`, sid);
    else assert.ok(!labels.some((l) => l.startsWith('Multi-unit ') && l !== 'Multi-unit Abutment' && l !== 'Multi-unit Abutment Screw'), sid);
  }
  const capType = $('builderPartTypes')('blc').find((p) => p.label === 'Multi-unit Protective Cap');
  const groups = $('optionGroups')('blc', capType.options[0], implant('blc', '035.9310S'));
  assert.deepEqual(plain(groups.map((g) => g.group.label)), ['Protective Caps (4 pack, PEEK/TAN)']);
});

test('case builder: picks fill in single choices and remembered ones, and drop what no longer fits', () => {
  const healing = $('builderPartTypes')('blc').find((p) => p.label === 'Healing Abutment');
  const wb = implant('blc', '035.9410S');
  const rb = implant('blc', '035.9310S');
  // Three subtypes and several groups: nothing is chosen for you.
  assert.deepEqual(plain($('resolvePartPick')('blc', healing, wb, null, null)), { opt: null, group: null, ref: null });
  const remembered = { opt: 0, group: 'RB/WB, ∅4mm (for final abutments ∅3.8mm)', ref: '064.4204S' };
  assert.deepEqual(plain($('resolvePartPick')('blc', healing, wb, null, remembered)), remembered);
  // A WB-only healing abutment remembered for a WB implant is not carried over to an RB one.
  const wbOnly = { opt: 0, group: 'WB, ∅6.0mm (for final abutments ∅5.5mm)', ref: '064.8201S' };
  assert.deepEqual(plain($('resolvePartPick')('blc', healing, rb, wbOnly, null)), { opt: 0, group: null, ref: null });
  // One group and one item: picked straight away.
  const cover = $('builderPartTypes')('nact').find((p) => p.label === 'Cover Screw');
  const pick = plain($('resolvePartPick')('nact', cover, implant('nact', '34131'), null, null));
  assert.equal(pick.ref, '36650');
});

test('case builder: GH × AH table and pack sizes', () => {
  const group = SYSTEMS.blc.catalog['Healing Abutments — Crown'].find((g) => g.label === 'RB/WB, ∅4mm (for final abutments ∅3.8mm)');
  const table = plain($('ghahTable')(group.items));
  assert.deepEqual(table.ghs, ['1.5', '2.5', '3.5']);
  assert.deepEqual(table.ahs, ['2', '4', '6']);
  assert.equal(table.cells['2.5']['2'].item[1], '064.4204S');
  assert.equal(table.cells['2.5']['2'].total, '4.5');
  assert.equal($('ghahTable')([['0.5mm, Titanium', 'x'], ['0.5mm, H 2mm, TAN', 'y']]), null);
  assert.equal($('parsePackSize')('H 5.1mm, ∅5.0mm', 'Protective Caps (4 pack, PEEK/TAN)'), 4);
  assert.equal($('parsePackSize')('Healing Cap (2/pkg)', ''), 2);
  assert.equal($('parsePackSize')('10mm', 'Ø 4.0mm RB'), 1);
});

test('explanatory drawings: each size naming gets the drawing that explains it', () => {
  const kind = (sid, category, label) => $('diagramKindFor')(sid, category, SYSTEMS[sid].catalog[category].find((g) => g.label === label));
  assert.equal(kind('blc', 'Implants', 'Ø 4.5mm WB — SLActive®, Roxolid®'), 'implant');
  assert.equal(kind('blc', 'Healing Abutments — Crown', 'RB/WB, ∅4mm (for final abutments ∅3.8mm)'), 'ghah');
  assert.equal(kind('blc', 'Anatomic Healing Abutments XC', 'RB/WB XL shape, Ø4.5mm'), 'gh-h');
  assert.equal(kind('blc', 'Screw-retained / Multi-unit Abutments', 'Straight, angulation 0° (sterile)'), 'gh');
  assert.equal(kind('blc', 'Screw-retained / Multi-unit Abutments', 'Angled 17° (sterile)'), 'gh-angled');
  assert.equal(kind('nact', 'Healing Abutments — Crown', 'NP, Ø3.6mm'), 'h');
  assert.equal(kind('nact', 'Multi-unit Abutments Plus', '30°'), 'collar-angled');
  // Nobel's H on impression copings and healing caps is not a collar height.
  assert.equal(kind('nrcc', 'Impression Copings', 'NP — Open Tray'), null);
  assert.equal(kind('nas', 'Multi-unit Abutments', 'Multi-unit Healing Cap (2/pkg) — compatible with all Multi-unit Abutments'), null);
  for (const k of ['ghah', 'gh-h', 'h', 'gh', 'gh-angled', 'collar', 'collar-angled', 'implant']) {
    assert.match($('diagramHtml')(k), /<svg[\s\S]*<\/svg>/, k);
    assert.ok($('DIAGRAM_BUTTON_LABELS')[k], k);
  }
  assert.deepEqual(plain($('diagramKindsToOffer')(['gh', 'gh-angled', null, 'ghah'])), ['gh-angled', 'ghah']);
});

test('explanatory drawings: concept drawings attach to the groups they explain', () => {
  const kinds = (sid, category, label) => plain($('diagramKindsFor')(sid, category, SYSTEMS[sid].catalog[category].find((g) => g.label === label)));
  assert.deepEqual(kinds('nrcc', 'Impression Copings', 'NP — Open Tray'), ['tray']);
  assert.deepEqual(kinds('blc', 'Impression Components', 'RB/WB — for Crown'), ['tray', 'engaging']);
  assert.deepEqual(kinds('nrcc', 'Cover Screws', 'Cover screw'), ['cover']);
  assert.deepEqual(kinds('nact', 'Healing Abutments — Crown', 'NP, Ø3.6mm'), ['h', 'cover']);
  assert.deepEqual(kinds('nas', 'Temporary Abutments', 'Temporary Abutment, Non-Engaging (bridge), Ø4.1mm'), ['collar', 'engaging']);
  assert.deepEqual(kinds('blc', 'Screw-retained / Multi-unit Abutments', 'Angled 17° (sterile)'), ['gh-angled', 'mu-stack']);
  assert.deepEqual(kinds('blc', 'Novaloc® Abutments', 'Retention Inserts (4 pcs)'), ['novaloc']);
  assert.deepEqual(kinds('nrcc', 'Locator R-Tx® Abutments', 'Retention Inserts (4/pkg)'), ['locator']);
  // Nobel's zygoma "Position Locator" is not a Locator attachment.
  assert.ok(!kinds('nzcc', 'Impression & Position Locators', 'Position Locator, Desktop (fits all multi-unit abutments except the Brånemark System wide-platform external hex)').includes('locator'));
  assert.deepEqual(kinds('blc', 'Implants', 'Ø 4.5mm WB — SLActive®, Roxolid®'), ['implant']);
  assert.deepEqual(kinds('blc', 'Healing Abutments — Crown', 'RB/WB, ∅5mm (for final abutments ∅4.5mm)'), ['ghah', 'pair-dia', 'cover']);
  assert.deepEqual(kinds('blc', 'Anatomic Healing Abutments XC', 'RB/WB S1 shape, Ø3.8mm'), ['gh-h', 'cover', 'xc-shapes']);
  assert.deepEqual(kinds('nrcc', 'Anatomic Healing Abutments (PEEK)', 'WP'), ['cover', 'anatomic']);
  assert.deepEqual(kinds('blt', 'Healing Abutments', 'NC — bottle-shaped'), ['h', 'cover', 'heal-shape']);
  assert.ok(kinds('blc', 'Variobase® for Crown AS', 'Burn-out Copings — 25°').includes('asc'));
  assert.ok(kinds('nas', 'Universal Base ASC', 'Universal Base ASC, Engaging (single-unit), Ø4.1mm').includes('asc'));
  assert.ok(!kinds('blc', 'Variobase® for Crown', 'RB/WB ∅3.8mm — incl. screw, AH 5.5mm').includes('asc'));
  for (const k of ['pair-dia', 'tray', 'cover', 'engaging', 'mu-stack', 'novaloc', 'locator', 'xc-shapes', 'anatomic', 'heal-shape', 'asc']) {
    assert.match($('diagramHtml')(k), /<svg[\s\S]*<\/svg>/, k);
    assert.ok($('DIAGRAM_BUTTON_LABELS')[k], k);
  }
});

test('case builder: Straumann XC shape for each tooth', () => {
  const f = $('xcShapeForTooth');
  const got = n => f(n);
  for (const n of [8, 9, 6, 11]) assert.equal(got(n), 'S', n);        // upper centrals, canines
  for (const n of [7, 10, 22, 23, 24, 25, 26, 27]) assert.equal(got(n), 'S1', n); // upper laterals, lower anteriors
  for (const n of [4, 5, 12, 13, 20, 21, 28, 29]) assert.equal(got(n), 'M', n);   // premolars
  for (const n of [1, 2, 3, 14, 15, 16, 17, 18, 19, 30, 31, 32]) assert.equal(got(n), 'XL', n); // molars
});

test('case builder: long chip lists are shortened', () => {
  const split = $('splitTypeLabels')(['VITA CAD-Temp®', 'For Crowns — RB/WB ∅3.8mm', 'For Crowns — RB/WB ∅4.5mm', 'For Crowns — RB/WB ∅6.0mm', 'For Bridge/Bar — RB/WB ∅4.5mm', 'Accessories']);
  assert.deepEqual(plain(split.heads), ['VITA CAD-Temp®', 'For Crowns', 'For Bridge/Bar', 'Accessories']);
  assert.equal(split.tail('For Crowns — RB/WB ∅4.5mm'), 'RB/WB ∅4.5mm');
  assert.equal($('splitTypeLabels')(['A', 'B', 'C', 'D', 'E']), null);
  assert.equal($('commonLead')(['RB/WB, ∅4mm (x)', 'RB/WB, ∅5mm (y)']), 'RB/WB, ');
  assert.equal($('commonLead')(['RB/WB, ∅4mm', 'WB, ∅6mm']), '');
  const rc = SYSTEMS.blt.catalog['Healing Abutments'].find((g) => g.label === 'RC — Ø4.5/5/6/6.5mm, conical');
  const t = $('axisTable')(rc.items);
  assert.deepEqual(plain(t.rows), ['Ø4.5mm', 'Ø5mm', 'Ø6mm', 'Ø6.5mm']);
  assert.deepEqual(plain(t.cols), ['H2mm', 'H4mm', 'H6mm']);
  assert.equal($('axisTable')([['Open Tray, short', 'a'], ['Closed Tray', 'b']]), null);
});

test('case builder: overdenture parts exist and the abutment fits the implant platform', () => {
  const OD = $('OVERDENTURE_PARTS');
  for (const sid of Object.keys(OD)) {
    // Every part type is offered for at least one of the system's implants
    // (Nobel's 3.0 platform has no overdenture abutment).
    const profiles = SYSTEMS[sid].catalog[IMPLANTS_CATEGORY[sid]].map((g) => implant(sid, g.items[0][1]));
    for (const pt of OD[sid]) {
      for (const opt of pt.options) {
        assert.ok(profiles.some((pr) => $('optionGroups')(sid, opt, pr).length > 0), `${sid}: "${pt.label}" offers nothing`);
      }
    }
    // Overdenture abutments get their own card, not a Final Abutment option.
    const final = $('builderPartTypes')(sid).find((p) => p.label === 'Final Abutment');
    assert.ok(!final || final.options.every((o) => !$('OVERDENTURE_CATEGORIES').has(o.category)));
    assert.ok($('builderPartTypes')(sid).some((p) => p.label === 'Overdenture Abutment'));
  }
  // A Nobel NP implant is offered only NP Locator abutments.
  const np = implant('nact', SYSTEMS.nact.catalog.Implants.find((g) => /3\.5mm/.test(g.label)).items[0][1]);
  const labels = $('optionGroups')('nact', OD.nact[0].options[0], np).map((g) => g.group.label);
  assert.ok(labels.length && labels.every((l) => l.startsWith('NP')), labels.join(', '));
});

test('case builder All-on-X: an RB/WB part covers the implants with fewer choices first', () => {
  const fitsTo = { rbwb: ['rb', 'wb'], wbOnly: ['wb'] };
  const fits = (part, implantKey) => fitsTo[part].includes(implantKey);
  const implants = [{ key: 'wb', n: 2 }, { key: 'rb', n: 2 }];
  // Two RB/WB pieces go on the RB implants, which nothing else fits.
  assert.deepEqual(plain($('uncoveredImplants')(implants, [{ key: 'rbwb', pieces: 2 }], fits, ['rbwb', 'wbOnly'])), [{ key: 'wb', n: 2 }]);
  // WB-only pieces are placed first, leaving the RB/WB ones for the RB implants.
  assert.deepEqual(plain($('uncoveredImplants')(implants, [{ key: 'rbwb', pieces: 2 }, { key: 'wbOnly', pieces: 2 }], fits, ['rbwb', 'wbOnly'])), []);
  assert.deepEqual(plain($('uncoveredImplants')(implants, [], fits, ['rbwb', 'wbOnly'])), plain(implants));
});

/* A browser-like page for the builder (remembered picks, a page to draw
   on), taken down again after `fn`. `tap` taps an All-on-X size. */
function withBuilderPage(fn) {
  const store = {};
  const view = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
  Object.assign(ctx, {
    localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } },
    document: { getElementById: (id) => (id === 'builderView' ? view : null), querySelectorAll: () => [], querySelector: () => null },
    window: { scrollBy() {}, scrollTo() {} },
  });
  // index.html's own helper, which the part cards use.
  if (!('torqueText' in ctx)) ctx.torqueText = (g) => g.torque || '';
  const run = (code) => vm.runInContext(code, ctx);
  const tap = (label, group, ref) => {
    run(`cb.pickers[${JSON.stringify(label)}] = { opt: 0, group: ${JSON.stringify(group)}, ref: null }`);
    const btn = { dataset: { a: 'item', l: label, r: ref, m: 'x' }, closest: () => null };
    ctx.__tap = { target: { closest: (s) => (s === '[data-a]' ? btn : null) } };
    run('cbOnClick(__tap)');
  };
  try {
    fn({ store, run, tap });
  } finally {
    run('cb = null');
    for (const k of ['localStorage', 'document', 'window', '__tap']) delete ctx[k];
  }
}

test('case builder All-on-X: with NP and RP implants, a part is counted only for the implants it fits', () => {
  withBuilderPage(({ store, run, tap }) => {
    // NobelActive: 2 × Ø3.5 (NP) and 2 × Ø4.3 (RP); the last case used RP parts.
    store.caseBuilderMemory = JSON.stringify({ 'nact|aox|Multi-unit Abutments': '38882', 'nact|aox|Cover Screws': '36650' });
    run(`cb = newCase('allonx'); cbSetSystem('nact');
         cb.needed = ['Primary Implants', 'Multi-unit Abutments', 'Cover Screws'];
         cb.implantCounts['Primary Implants'] = { '34126': 2, '34132': 2 };`);
    const html = run('cbAllOnXCards()');
    assert.deepEqual(plain(run('cb.counts')), { 'Multi-unit Abutments': { 38882: 2 }, 'Cover Screws': { 36650: 2 } });
    assert.match(html, /Nothing here fits 2 of the implants \(2 × NobelActive® — Ø3\.5mm\)/);
    assert.deepEqual(plain(run('cbCollect()').missing), ['multi-unit abutments for NobelActive® — Ø3.5mm', 'cover screws for NobelActive® — Ø3.5mm']);
    // Tapping an NP size adds one for each NP implant, not one per implant.
    tap('Multi-unit Abutments', 'Straight', '38881');
    tap('Cover Screws', 'Cover screw', '36649');
    assert.deepEqual(plain(run('cb.counts')), { 'Multi-unit Abutments': { 38882: 2, 38881: 2 }, 'Cover Screws': { 36650: 2, 36649: 2 } });
    assert.deepEqual(plain(run('cbCollect()').missing), []);
    assert.deepEqual(plain(run('orderWarnings(Object.fromEntries(cbCollect().lines.map((l) => ["nact::" + l.ref, { name: l.name, group: l.group.label, category: l.category, qty: l.packages, system: "nact", ref: l.ref }])))')), []);

    // A part that fits every implant is still one per implant.
    run(`cb = newCase('allonx'); cbSetSystem('blx');
         cb.needed = ['Primary Implants', 'Multi-unit Abutments'];
         cb.implantCounts['Primary Implants'] = { '061.4310': 2, '061.7310': 2 };`);
    run('cbAllOnXCards()');
    tap('Multi-unit Abutments', 'Straight, angulation 0° (sterile)', '062.4723S');
    assert.deepEqual(plain(run('cb.counts')), { 'Multi-unit Abutments': { '062.4723S': 4 } });

    // NobelActive Ø3.0 has no multi-unit abutment: a warning, not a pick to make.
    store.caseBuilderMemory = '{}';
    run(`cb = newCase('allonx'); cbSetSystem('nact');
         cb.needed = ['Primary Implants', 'Multi-unit Abutments'];
         cb.implantCounts['Primary Implants'] = { '36770': 1, '34126': 3 };`);
    run('cbAllOnXCards()');
    tap('Multi-unit Abutments', 'Straight', '38881');
    assert.deepEqual(plain(run('cb.counts')), { 'Multi-unit Abutments': { 38881: 3 } });
    assert.match(run('cbAllOnXCards()'), /This catalog has none that do/);
    assert.deepEqual(plain(run('cbCollect()').missing), []);
  });
});

test('case builder: options with nothing that fits are left out, and the only one left is picked', () => {
  const type = (sid, label) => $('builderPartTypes')(sid).find((p) => p.label === label);
  const fitting = (sid, label, profile) => plain($('fittingOptions')(sid, type(sid, label), profile));
  // NobelActive Ø3.0 has crown healing abutments only, and no Universal Base.
  const n30 = implant('nact', '36769');
  assert.deepEqual(fitting('nact', 'Healing Abutment', n30), [0]);
  assert.equal($('resolvePartPick')('nact', type('nact', 'Healing Abutment'), n30, null, null).opt, 0);
  assert.deepEqual(fitting('nact', 'Final Abutment', n30), [0, 1]);
  // A Universal Base picked for another implant is dropped, not kept.
  assert.equal($('resolvePartPick')('nact', type('nact', 'Final Abutment'), n30, { opt: 2, group: null, ref: null }, null).opt, null);
  // NobelActive Ø5.5 (WP) has no 15° esthetic abutment.
  assert.deepEqual(fitting('nact', 'Final Abutment', implant('nact', '37808')), [0, 2]);
  // BLT RC: Variobase is the only final abutment, so it is picked outright.
  assert.deepEqual(plain($('resolvePartPick')('blt', type('blt', 'Final Abutment'), implant('blt', '021.5310'), null, null)),
    { opt: 1, group: 'RC Variobase® for Crown (incl. screw)', ref: '022.0103' });
});

test('case builder: a part nothing fits is skipped, and so are the parts that go on it', () => {
  const types = $('builderPartTypes')('nact');
  const n30 = implant('nact', '36769');
  const np = implant('nact', '34125');
  for (const label of ['Multi-unit Abutment', 'Multi-unit Healing Cap', 'Multi-unit Abutment Screw', 'Overdenture Abutment', 'Retention Inserts', 'Overdenture Processing']) {
    const pt = types.find((p) => p.label === label);
    assert.equal($('partTypeFits')('nact', pt, n30, types), false, label);
    assert.equal($('partTypeFits')('nact', pt, np, types), true, label);
  }
  withBuilderPage(({ run }) => {
    // #8 is a NobelActive Ø3.0, #9 a Ø3.5 (NP).
    run(`cb = newCase('case'); cb.teeth = { 8: 'implant', 9: 'implant' }; cbSetSystem('nact');
         cb.needed = ['Cover Screw', 'Multi-unit Abutment', 'Multi-unit Healing Cap', 'Multi-unit Abutment Screw'];
         cb.lead.implant = { group: 'NobelActive® — Ø3.0mm', ref: '36769' };
         cb.own[9] = { implant: { group: 'NobelActive® — Ø3.5mm', ref: '34125' }, picks: {} };
         cb.activeTooth = 8; cbRefreshAll();`);
    // Only #9 has multi-unit parts to pick; #8's cover screw is its only one.
    assert.deepEqual(plain(run('cbCollect()').missing), ['multi-unit abutment for #9', 'multi-unit healing cap for #9', 'multi-unit abutment screw for #9']);
    const html = run('cbPartCards()');
    assert.match(html, /None in this catalog fits this implant \(NobelActive® — Ø3\.0mm\)/);
    assert.equal((html.match(/Goes on a multi-unit abutment, and none fits this implant/g) || []).length, 2);
    // A parts-only case with nothing that fits can't be added empty.
    run(`cb = newCase('case'); cbSetSystem('nact'); cb.fixedImplant = { group: 'NobelActive® — Ø3.0mm', name: '10mm', ref: '36769', qty: 1 };
         cb.lead.implant = { group: 'NobelActive® — Ø3.0mm', ref: '36769' }; cb.needed = ['Multi-unit Abutment']; cbRefreshAll();`);
    assert.deepEqual(plain(run('cbCollect()').missing), ['parts']);
  });
});

test('case builder: the multi-unit screw is matched to the abutment picked', () => {
  assert.deepEqual(plain($('labelAngles')('Straight')), [0]);
  assert.deepEqual(plain($('labelAngles')('Multi-unit Abutment Screw — for TiUnite® 0°/17° abutments')), [0, 17]);
  const screws = (sid, implantRef, muRef) => {
    const profile = $('cloneProfile')(implant(sid, implantRef));
    if (muRef) profile.picked = { 'Multi-unit Abutment': find(sid, $('WIZARD_CONFIG')[sid].find((s) => s.label === 'Multi-unit Abutment').options[0].category, muRef) };
    const option = $('builderPartTypes')(sid).find((p) => p.label === 'Multi-unit Abutment Screw').options[0];
    return plain($('optionGroups')(sid, option, profile).flatMap((g) => g.items.map(([, ref]) => ref)));
  };
  // Nobel conical: the angled-abutment screw only with a 17° or 30° abutment; never the laboratory screws.
  assert.deepEqual(screws('nact', '34125'), ['36892', '29285']);
  assert.deepEqual(screws('nact', '34125', '38881'), ['29285']); // straight
  assert.deepEqual(screws('nact', '34125', '38888'), ['36892', '29285']); // 17°
  assert.deepEqual(screws('nact', '34131', '38895'), ['37893', '29285']); // RP 30°
  // Zygoma Xeal: the 0° screw of the abutment's size, or the 17° screw.
  assert.deepEqual(screws('nzeh', '301554', '301568'), ['301755']); // 0° M
  assert.deepEqual(screws('nzeh', '301554', '301570'), ['301757']); // 0° XL
  assert.deepEqual(screws('nzeh', '301554', '301571'), ['301995']); // 17° S
  // Zygoma TiUnite: the plain abutment screw for 0°, the angled one for 17°.
  assert.deepEqual(screws('nzeh', '38283', '32330'), ['33397']);
  assert.deepEqual(screws('nzeh', '38283', '32328'), ['38621']);
  assert.deepEqual(screws('nzcc', '301541', '301575'), ['301759']); // Xeal 45°
});

test('case builder All-on-X: caps and copings are counted for the implants a multi-unit abutment fits', () => {
  withBuilderPage(({ run }) => {
    // NobelActive: one Ø3.0 (no multi-unit abutment) and three Ø3.5 (NP).
    run(`cb = newCase('allonx'); cbSetSystem('nact');
         cb.needed = ['Primary Implants', 'Multi-unit Abutments', 'Temporary Copings', 'Healing Caps'];
         cb.implantCounts['Primary Implants'] = { '36770': 1, '34126': 3 };`);
    const html = run('cbAllOnXCards()');
    assert.deepEqual(plain(run('cb.counts["Temporary Copings"]')), { 29046: 3 });
    assert.match(html, /One for each of the 3 implants a multi-unit abutment fits/);
    // Only Ø3.0 implants: nothing to count, and nothing holds up the order.
    run(`cb = newCase('allonx'); cbSetSystem('nact');
         cb.needed = ['Primary Implants', 'Multi-unit Abutments', 'Temporary Copings', 'Healing Caps'];
         cb.implantCounts['Primary Implants'] = { '36770': 4 };`);
    assert.equal((run('cbAllOnXCards()').match(/so there is nothing to count/g) || []).length, 2);
    assert.deepEqual(plain(run('cbCollect()').missing), []);
  });
});

test('saved orders and cases still load after a catalog group is renamed', () => {
  // NobelReplace CC PMC RP Ø4.3 was saved as "… PMC (cover screw included) — RP".
  const line = { name: '10mm', group: 'NobelReplace® CC PMC (cover screw included) — RP', category: 'Implants', qty: 1, system: 'nrcc', ref: '37291' };
  assert.equal($('relinkOrderLine')(line).group, 'NobelReplace® CC PMC — RP (Ø4.3mm)');
  assert.deepEqual(plain($('orderWarnings')({ 'nrcc::37291': line })), []);
  const restored = $('cbRestore')({ kind: 'case', sys: 'nrcc', teeth: { 19: 'implant' }, needed: [], confirmed: [],
    lead: { implant: { group: 'NobelReplace® CC PMC (0.75mm machined collar, cover screw included) — NP', ref: '37285' }, picks: {} }, own: {} });
  assert.equal(restored.lead.implant.group, 'NobelReplace® CC PMC — NP (Ø3.5mm)');
  // The PMC implants are one switch in the implant grid, with a row per size.
  const grid = plain($('implantGrid')('nrcc'));
  assert.deepEqual(grid.variants, ['NobelReplace® Conical Connection', 'NobelReplace® CC PMC']);
  assert.deepEqual(grid.rows.filter((r) => r.variant === 'NobelReplace® CC PMC').map((r) => r.label), ['NP (Ø3.5mm)', 'RP (Ø4.3mm)', 'RP (Ø5.0mm)']);
});
