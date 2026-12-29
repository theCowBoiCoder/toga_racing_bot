const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');

// Keep everything in memory: tests must never touch data/
fs.writeFileSync = () => {};

const { EmbedBuilder, PermissionsBitField } = require('discord.js');
const store = require('../src/store');
const lapRecords = require('../src/lapRecords');
const records = require('../src/commands/records');
const unlinkMember = require('../src/commands/unlinkMember');
const Automation = require('../src/automation');
const { RecordRoles, roleName } = require('../src/recordRoles');

console.log = () => {};
console.error = () => {};

/** The text and button of a lap post, checked against Discord's rules by discord.js. */
function readPost(post) {
  assert.equal(post.flags, 32768);
  const parts = post.components[0].toJSON().components;
  return {
    text: parts.flatMap((item) => item.components ?? [item]).map((item) => item.content).join('\n'),
    customId: parts.at(-1).accessory.custom_id,
  };
}

const HOUR = 60 * 60 * 1000;
const row = (custId, time, more) => ({
  cust_id: custId, best_lap_time: time, best_qual_lap_time: -1, car_name: 'Porsche 963 GTP', car_class_id: 1,
  car_class_short_name: 'GTP', finish_position: 0, finish_position_in_class: 0, laps_complete: 9, average_lap: time,
  oldi_rating: -1, newi_rating: -1, old_sub_level: -1, new_sub_level: -1, incidents: 0, ...more,
});
const result = (id, rows, more) => ({
  subsession_id: id, official_session: true, series_name: 'IMSA', start_time: '2026-12-22T18:00:00Z', event_strength_of_field: 1000,
  track: { track_id: 7, track_name: 'Circuit Paul Ricard', config_name: 'Grand Prix' },
  session_results: [{ simsession_number: 0, simsession_name: 'RACE', simsession_type_name: 'Race', results: rows }], ...more,
});

/** Members 1 and 2 are linked an hour ago; `races` lists [id, hours from now, result] for each member. */
function setup(races, { recordChannel, practices = {} } = {}) {
  store.links = {};
  store.reportedRaces = {};
  lapRecords.data = { boards: {}, seeded: [] };
  lapRecords.practice.data = { boards: {}, seeded: [] };
  for (const custId of Object.keys(races).map(Number)) {
    store.links[`d${custId}`] = { cust_id: custId, display_name: `Driver ${custId}`, linked_at: new Date(Date.now() - HOUR).toISOString() };
  }
  const posts = { reports: [], records: [], practice: [] };
  const all = () => [...Object.values(races).flat(), ...Object.values(practices).flat()];
  const automation = new Automation({
    channels: { fetch: async (id) => recordChannel?.(id) ?? { send: async (message) => posts[id].push(message) } },
    iracingAPI: {
      getMemberRecentRacesLive: async (custId) => ({
        races: races[custId].map(([id, hours]) => ({ subsession_id: id, session_start_time: new Date(Date.now() + hours * HOUR).toISOString() })),
      }),
      getMemberHostedRacesLive: async () => [],
      getMemberPracticesLive: async (custId) => (practices[custId] ?? []).map(([id, , , ended = -0.01]) => ({
        subsession_id: id, start_time: new Date(Date.now() - HOUR).toISOString(), end_time: new Date(Date.now() + ended * HOUR).toISOString(),
      })),
      getSubsessionResultLive: async (id) => all().find((race) => race[0] === id)[2],
      getLapDataLive: async () => [],
    },
  });
  automation.reportChannelId = 'reports';
  automation.recordChannelId = 'records';
  return { automation, posts };
}

test('new and improved records are announced once, slower laps are not', async () => {
  const { automation, posts } = setup({
    1: [[10, 0, result(10, [row(1, 1124050)])], [11, 0.1, result(11, [row(1, 1123410)])], [12, 0.2, result(12, [row(1, 1130000)])]],
    2: [[13, 0.3, result(13, [row(2, 1123405)])]], // the same time once shown in milliseconds, so not a new record
  });
  await automation.checkRaceReports();
  await automation.checkRaceReports();

  assert.equal(posts.reports.length, 4);
  assert.equal(posts.reports[0].content, '<@d1>');
  assert.deepEqual(posts.reports[0].allowedMentions, { users: ['d1'] });
  assert.equal(posts.records.length, 2);
  const [first, improved] = posts.records.map(readPost);
  assert.match(first.text, /^### 🏆 \[New team lap record!\]\(https:\S+subsessionid=10\)$/m);
  assert.match(first.text, /Circuit Paul Ricard - Grand Prix\n.*GTP\n.*Porsche 963 GTP\n\*\*New:\*\* `01:52\.405` – \*\*Driver 1\*\* \(<@d1>\)/);
  assert.match(improved.text, /Improved/);
  assert.match(improved.text, /Old:\*\* `01:52\.405` – \*\*Driver 1\*\* \(<@d1>\)\n\*\*New:\*\* `01:52\.341` \(-0\.064s\) – \*\*Driver 1/);
  assert.ok(first.customId.startsWith('laprank:7-gtp'));
});

test('races from before linking set the starting records quietly, once', async () => {
  const { automation, posts } = setup({ 1: [[10, -5, result(10, [row(1, 1120000)])], [11, 0, result(11, [row(1, 1110000)])]] });
  await automation.checkRaceReports();
  assert.equal(posts.records.length, 1);
  assert.match(readPost(posts.records[0]).text, /Old:\*\* `01:52\.000`/);
  assert.deepEqual(lapRecords.data.seeded, [1]);
});

test('a problem with the records channel does not hold up race reports or lose the lap', async () => {
  const { automation, posts } = setup({ 1: [[10, 0, result(10, [row(1, 1124050)])]] }, {
    recordChannel: (id) => (id === 'records' ? { send: async () => { throw new Error('Missing Access'); } } : null),
  });
  await automation.checkRaceReports();
  assert.equal(posts.reports.length, 1);
  assert.equal(lapRecords.search().length, 1);
});

test('only laps from official races count, and classes and layouts are kept apart', () => {
  const qualifying = { simsession_number: -1, simsession_name: 'QUALIFY', simsession_type_name: 'Lone Qualifying', results: [row(1, -1, { best_qual_lap_time: 1100000 })] };
  const base = result(1, [row(1, 1124050)]);
  const practice = { simsession_number: -2, simsession_name: 'PRACTICE', simsession_type_name: 'Open Practice', results: [row(1, 1090000)] };
  const lap = lapRecords.findBestLap({ ...base, session_results: [practice, qualifying, ...base.session_results] }, 1);
  assert.equal(lap.time, 112405);
  assert.equal(lapRecords.findBestLap({ ...base, session_results: [practice, qualifying] }, 1), null);
  assert.equal(lapRecords.findBestLap({ ...base, official_session: false }, 1), null);
  assert.equal(lapRecords.findBestLap(result(1, [row(1, -1)]), 1), null);

  const team = result(1, [{ team_id: -5, best_lap_time: 1000000, driver_results: [row(1, 1124050), row(2, 1000000)] }]);
  assert.equal(lapRecords.findBestLap(team, 1).time, 112405);

  setup({ 1: [], 2: [] });
  const add = (more, track) => lapRecords.add(1, 'A', lapRecords.findBestLap(result(1, [row(1, 1124050, more)], track), 1));
  add({}); add({ car_class_short_name: 'GTP Class' }); // the same class
  add({ car_class_short_name: 'IMSA GT3', car_name: 'BMW M4 GT3 EVO' }); add({ car_class_short_name: 'Porsche 992GT3R', car_name: 'Porsche 911 GT3 R (992)' });
  add({ car_class_short_name: 'Hosted All Cars Class', car_name: 'Mazda MX-5' });
  add({}, { track: { track_id: 8, track_name: 'Circuit Paul Ricard', config_name: 'Club' } });
  assert.equal(lapRecords.search().length, 4);
  add({ car_class_short_name: 'Porsche 992', car_name: 'Porsche 911 GT3 Cup (992)' }); // not a GT3 car
  add({ car_class_short_name: 'Nissan GTP', car_name: 'Nissan GTP ZX-T' });
  assert.equal(lapRecords.search().length, 6);
  assert.equal(lapRecords.search('mazda').length, 1);
});

test('/records and the ranking button reply privately', async () => {
  setup({ 1: [], 2: [] });
  const replies = [];
  const interaction = (more) => ({ client: {}, reply: async (message) => replies.push(message), ...more });
  const run = (search) => records.execute(interaction({ options: { getString: (name) => (name === 'search' ? search : null) } }));

  await run(null);
  assert.match(replies.pop().content, /no team lap records yet/);

  const add = (custId, time, id) => lapRecords.add(custId, `Driver ${custId}`, lapRecords.findBestLap(
    result(1, [row(custId, time)], { track: { track_id: id, track_name: `Track ${id}`, config_name: 'N/A' } }), custId));
  add(1, 1124050, 7); add(2, 1123410, 7);
  await records.button(interaction({ customId: 'laprank:7-gtp' }));
  assert.match(replies.at(-1).embeds[0].description, /🥇 `01:52\.341` – \*\*Driver 2\*\*[^]*🥈 `01:52\.405` \+0\.064s – \*\*Driver 1/);
  await records.button(interaction({ customId: 'laprank:gone' }));
  assert.match(replies.at(-1).content, /No linked driver/);

  for (let id = 100; id < 250; id++) add(1, 1000000, id);
  await run(null);
  const { description } = new EmbedBuilder(replies.at(-1).embeds[0]).toJSON();
  assert.match(description, /…and \d+ more/);
  await run('track 7');
  assert.match(replies.at(-1).embeds[0].title, /Track 7/);
  assert.ok(replies.every((message) => message.flags === 64));
});

/** A fake Discord server that keeps its roles and who has them. */
function fakeServer() {
  const server = { roles: [{ id: 'admin', name: '👑 Spa GTP', permissions: '8' }], held: {}, writes: 0, fail: null };
  const memberRole = (route) => /members\/(.+)\/roles\/(.+)$/.exec(route).slice(1);
  const change = (action) => async (route, options) => {
    if (server.fail) throw server.fail;
    server.writes += 1;
    return action(route, options);
  };
  server.rest = {
    get: async () => server.roles,
    post: change((route, { body }) => { const role = { id: `r${server.roles.length}`, ...body }; server.roles.push(role); return role; }),
    put: change((route) => { const [user, role] = memberRole(route); (server.held[role] ??= new Set()).add(user); }),
    delete: change((route) => { const [user, role] = memberRole(route); server.held[role]?.delete(user); }),
  };
  server.holders = (name) => [...(server.held[server.roles.findLast((role) => role.name === name)?.id] ?? [])];
  return server;
}

const spa = { track: { track_id: 523, track_name: 'Circuit de Spa-Francorchamps', config_name: 'Grand Prix Pits' } };

test('a record role is created once and passed to whoever beats the record', async () => {
  const { automation, posts } = setup({
    1: [[10, -5, result(10, [row(1, 1240000)], spa)], [11, 0, result(11, [row(1, 1230000)], spa)]],
    2: [[12, 0.1, result(12, [row(2, 1220000)], spa)]],
  });
  const server = fakeServer();
  automation.recordRoles = new RecordRoles(server.rest, 'guild');
  await automation.checkRaceReports();

  assert.deepEqual(server.holders('👑 Spa GTP'), ['d2']);
  assert.equal(server.held.admin, undefined); // a role that grants something is never used
  assert.equal(server.roles.length, 2);
  assert.equal(server.roles[1].permissions, '0');
  assert.match(readPost(posts.records.at(-1)).text, /<@&r1> now belongs to <@d2>/);
  assert.match(readPost(posts.records.at(-1)).text, /Old:.*Driver 1\*\* \(<@d1>\)\n.*New:.*Driver 2\*\* \(<@d2>\)/);
  assert.deepEqual(posts.records.at(-1).allowedMentions, { users: ['d2', 'd1'] });
  assert.deepEqual(posts.records[0].allowedMentions, { users: ['d1'] });

  const { writes } = server;
  await automation.checkRaceReports();
  assert.equal(server.writes, writes); // nothing changed hands

  delete store.links.d2;
  await automation.checkRaceReports();
  assert.deepEqual(server.holders('👑 Spa GTP'), ['d1']);
});

test('role problems do not stop posts, and deleted roles are made again', async () => {
  const { automation, posts } = setup({ 1: [[10, 0, result(10, [row(1, 1240000)], spa)]] });
  const server = fakeServer();
  server.fail = Object.assign(new Error('Missing Permissions'), { code: 50013 });
  automation.recordRoles = new RecordRoles(server.rest, 'guild');
  await automation.checkRaceReports();
  assert.equal(posts.records.length, 1);
  assert.equal(posts.reports.length, 1);

  server.fail = null;
  await new RecordRoles(server.rest, 'guild').sync(); // after a restart
  assert.deepEqual(server.holders('👑 Spa GTP'), ['d1']);

  server.roles.pop();
  await new RecordRoles(server.rest, 'guild').sync();
  assert.deepEqual(server.holders('👑 Spa GTP'), ['d1']);
  assert.equal(server.roles.length, 2);
});

test('only major tracks and classes have roles', () => {
  const name = (trackName, layout, className = 'GT3') => roleName({ trackName, layout, className });
  assert.equal(name('Circuit de Spa-Francorchamps', 'Endurance'), '👑 Spa GT3 (Endurance)');
  assert.equal(name('Mount Panorama Circuit', null, 'GT4'), '👑 Bathurst GT4');
  assert.equal(name('Nürburgring Combined', 'Gesamtstrecke 24h'), '👑 Nürburgring GT3');
  assert.equal(name('Okayama International Circuit', 'Full Course'), null);
  assert.equal(name('[Legacy] Silverstone Circuit - 2008', 'Grand Prix'), null);
  assert.equal(name('Road America', 'Full Course', 'MX-5'), null);
});

test('oval and formula cars have roles at their own major tracks', () => {
  const role = (car, trackName, layout) => {
    const lap = lapRecords.findBestLap(result(1, [row(1, 500000, { car_name: car, car_class_short_name: 'Hosted All Cars' })],
      { track: { track_id: 1, track_name: trackName, config_name: layout } }), 1);
    return roleName(lap);
  };
  const cup = 'NASCAR Cup Series Next Gen Ford Mustang';
  const w13 = 'Mercedes-AMG W13 E Performance';
  assert.equal(role(cup, 'Talladega Superspeedway'), '👑 Talladega NASCAR Cup');
  assert.equal(role(cup, 'Daytona International Speedway', 'Oval'), '👑 Daytona NASCAR Cup (Oval)');
  assert.equal(role('NASCAR Truck Ford F150', 'Charlotte Motor Speedway ', 'Oval'), '👑 Charlotte NASCAR Trucks');
  assert.equal(role('NASCAR XFINITY Toyota Supra', 'Darlington Raceway'), '👑 Darlington NASCAR Xfinity');
  assert.equal(role(cup, 'Hungaroring'), null);
  assert.equal(role(w13, 'Autódromo José Carlos Pace', 'Grand Prix'), '👑 Interlagos F1 W13');
  assert.equal(role(w13, 'Circuit de Spa-Francorchamps', 'Grand Prix Pits'), '👑 Spa F1 W13');
  assert.equal(role(w13, 'Talladega Superspeedway'), null);
  assert.equal(role('Super Formula SF23 - Honda', 'Suzuka International Racing Course', 'Grand Prix'), '👑 Suzuka Super Formula');
  assert.equal(role('Dallara IR18', 'Indianapolis Motor Speedway', 'Open Wheel Oval'), '👑 Indianapolis IndyCar');
  assert.equal(role('Dallara IR18', 'Long Beach Street Circuit'), '👑 Long Beach IndyCar');
  assert.equal(role('BMW M4 GT3 EVO', 'Hungaroring'), null);
});

test('laps saved under older class names move to the class used now', () => {
  const lap = (time, car) => ({ driver: 'A', time, car });
  const mustang = 'NASCAR Cup Series Next Gen Ford Mustang';
  const boards = lapRecords.regroup({
    '116-nascar2022ng': { track: 'Talladega', className: 'NASCAR 2022 NG', drivers: { 1: lap(50000, mustang), 2: lap(49000, mustang) } },
    '116-mustangngc': { track: 'Talladega', className: 'Mustang NGC', drivers: { 1: lap(48000, mustang) } },
    '523-gt3': { track: 'Spa', className: 'GT3', roleId: 'r1', roleHolder: 'd1', drivers: { 1: lap(140000, 'BMW M4 GT3 EVO') } },
    '7-mx5': { track: 'Lime Rock', className: 'MX-5', drivers: { 1: lap(60000, 'Mazda MX-5') } },
  });
  assert.deepEqual(Object.keys(boards).sort(), ['116-nascarcup', '523-gt3', '7-mx5']);
  assert.equal(boards['116-nascarcup'].className, 'NASCAR Cup');
  assert.equal(boards['116-nascarcup'].drivers[1].time, 48000);
  assert.equal(boards['116-nascarcup'].drivers[2].time, 49000);
  assert.equal(boards['523-gt3'].roleHolder, 'd1');
  assert.deepEqual(lapRecords.regroup(boards), boards);
});

test('saved laps are quietly replaced by laps from official races', async () => {
  const { automation, posts } = setup({ 1: [
    [10, -5, result(10, [row(1, 1250000)], spa)],
    [11, -0.5, result(11, [row(1, 1240000)], spa)], // after linking, and already reported
  ] });
  store.reportedRaces = { 1: [11] };
  const old = (time, session) => ({ driver: 'Driver 1', time, session, car: 'Porsche 963 GTP', date: '2026-12-22T18:00:00Z' });
  const board = (track, laps) => ({ track, trackName: track, layout: null, className: 'GTP', drivers: laps });
  const kept = lapRecords.keepOfficialLaps({ seeded: [1], boards: {
    '523-gtp': { ...board('Circuit de Spa-Francorchamps', { 1: old(120000, 'Qualifying') }), layout: 'Grand Prix Pits' },
    '219-gtp': { ...board('Mount Panorama Circuit', { 1: old(118000, 'Practice') }), roleId: 'r1', roleHolder: 'd1' },
    '18-gtp': board('Road America', { 1: old(117000, 'Race') }), // from a hosted race
  } });
  lapRecords.data = { ...kept, boards: lapRecords.regroup(kept.boards) };
  const server = fakeServer();
  server.roles.push({ id: 'r1', name: '👑 Bathurst GTP', permissions: '0' });
  server.held.r1 = new Set(['d1']);
  automation.recordRoles = new RecordRoles(server.rest, 'guild');
  await automation.checkRaceReports();

  assert.equal(posts.records.length, 0);
  assert.equal(posts.reports.length, 0);
  assert.deepEqual(lapRecords.search().map((item) => [item.key, item.drivers[1].time]), [['523-gtp', 124000]]);
  assert.deepEqual(server.holders('👑 Bathurst GTP'), []); // nobody has an official lap there
  assert.deepEqual(server.holders('👑 Spa GTP'), ['d1']);
  assert.equal(lapRecords.keepOfficialLaps(lapRecords.data), lapRecords.data); // only happens once
});

test('a hosted race gets a race report but no lap record', async () => {
  const { automation, posts } = setup({ 1: [[10, 0, result(10, [row(1, 1124050)], { official_session: false })]] });
  await automation.checkRaceReports();
  assert.equal(posts.reports.length, 1);
  assert.equal(posts.records.length, 0);
  assert.equal(lapRecords.search().length, 0);
});

test('staff can remove a linked member, and the next fastest driver takes over', async () => {
  const { automation, posts } = setup({
    1: [[10, 0, result(10, [row(1, 1230000)], spa)]],
    2: [[11, 0.1, result(11, [row(2, 1220000)], spa)]],
  });
  const server = fakeServer();
  automation.recordRoles = new RecordRoles(server.rest, 'guild');
  await automation.checkRaceReports();
  assert.deepEqual(server.holders('👑 Spa GTP'), ['d2']);

  const run = async ({ member = null, number = null, permission = 'ManageGuild' }) => {
    let reply;
    await unlinkMember.execute({
      user: { id: 'staff' },
      memberPermissions: new PermissionsBitField(permission),
      options: { getUser: () => member && { id: member }, getInteger: () => number },
      reply: async (message) => { reply = message; },
    });
    assert.equal(reply.flags, 64);
    return reply.content;
  };
  assert.match(await run({ member: 'd2', permission: 'SendMessages' }), /Only staff/);
  assert.match(await run({}), /Choose either/);
  assert.match(await run({ member: 'd2', number: 2 }), /Choose either/);
  assert.match(await run({ member: 'nobody' }), /has not linked/);
  assert.match(await run({ number: 99 }), /Nobody has linked/);
  assert.equal(Object.keys(store.links).length, 2);

  assert.match(await run({ number: 2 }), /Removed \*\*Driver 2\*\*/);
  const posted = posts.records.length;
  await automation.checkRaceReports();
  assert.deepEqual(lapRecords.ranking('523-gtp').map((lap) => lap.custId), [1]);
  assert.deepEqual(server.holders('👑 Spa GTP'), ['d1']);
  assert.equal(posts.records.length, posted);

  assert.match(await run({ member: 'd1' }), /Removed \*\*Driver 1\*\*/);
  await automation.checkRaceReports();
  assert.deepEqual(server.holders('👑 Spa GTP'), []);
  assert.equal(lapRecords.search().length, 0);
});

const weather = (more) => ({ avg_skies: 1, avg_temp: 24.4, temp_units: 1, avg_wind_speed: 12.7, avg_wind_dir: 4, wind_units: 1, precip_mm: 0, precip_time_pct: 100, ...more });
const part = (type, rows, more) => ({ simsession_name: type, simsession_type_name: type, results: rows, weather_result: weather(more) });

test('practice and qualifying laps go to their own channel, without roles or race laps', async () => {
  const practices = { 1: [[50, 0, result(50, [], { official_session: false, session_results: [part('Open Practice', [row(1, 1110000)])] })]] };
  const races = { 1: [], 2: [] };
  const { automation, posts } = setup(races, { practices });
  const server = fakeServer();
  automation.recordRoles = new RecordRoles(server.rest, 'guild');
  automation.practiceChannelId = 'practice';
  await automation.checkRaceReports();
  assert.equal(posts.practice.length, 0); // laps from before the first check are saved quietly
  assert.equal(lapRecords.practice.ranking('7-gtp')[0].time, 111000);

  practices[2] = [
    [51, 0, result(51, [], { ...spa, session_results: [part('Open Practice', [row(2, 1300000)], { precip_mm: 2 })] })],
    [52, 0, result(52, [], { ...spa, session_results: [part('Open Practice', [row(2, 1200000)])] }), 1], // still running
  ];
  races[1].push([10, 0, result(10, [], { ...spa, session_results: [
    part('Open Practice', [row(1, 1260000)]), part('Lone Qualifying', [row(1, 1250000)]),
    { ...part('Race', [row(1, 1240000)]), simsession_number: 0 },
  ] })]);
  await automation.checkRaceReports();
  await automation.checkRaceReports();

  assert.equal(posts.records.length, 1);
  assert.match(readPost(posts.records[0]).text, /New:\*\* `02:04\.000`/);
  assert.match(readPost(posts.records[0]).text, /Weather:\*\* 🌤️ Partly cloudy • 24 °C • Wind 13 km\/h S\n/);

  assert.equal(posts.practice.length, 1); // Driver 1 is checked first, and Driver 2 is slower
  const [post] = posts.practice;
  assert.deepEqual(post.allowedMentions, { users: ['d1'] });
  assert.match(readPost(post).text, /^### ⏱️ \[New fastest team lap!\]\(https:\S+\)$/m);
  assert.match(readPost(post).text, /New:\*\* `02:05\.000` – \*\*Driver 1\*\* \(<@d1>\)\n-# Set in Qualifying/);
  assert.doesNotMatch(readPost(post).text, /belongs to/);
  assert.deepEqual(server.roles.filter((role) => role.permissions === '0').map((role) => role.name), ['👑 Spa GTP']);

  practices[2][1][3] = -0.01; // it has now ended
  await automation.checkRaceReports();
  assert.match(readPost(posts.practice[1]).text, /Fastest team lap beaten/);
  assert.match(readPost(posts.practice[1]).text, /Old:\*\* `02:05\.000`[^]*\(-5\.000s\) – \*\*Driver 2/);

  const replies = [];
  const reply = async (message) => replies.push(message);
  const customId = readPost(post).customId;
  assert.ok(records.handlesButton(customId));
  await records.button({ client: {}, customId, reply });
  assert.match(replies[0].embeds[0].description, /02:00\.000[^]*Practice • 🌤️ Partly cloudy • 24 °C\n🥈 `02:05\.000`[^]*Qualifying/);
  await records.execute({ client: {}, options: { getString: (name) => ({ laps: 'practice' }[name] ?? null) }, reply });
  assert.match(replies[1].embeds[0].title, /practice and qualifying laps \(2\)/);
});

test('rain is shown, and a failing practice session does not stop the rest', async () => {
  const practices = { 1: [] };
  const { automation, posts } = setup({ 1: [] }, { practices });
  automation.practiceChannelId = 'practice';
  await automation.checkRaceReports();
  practices[1].push([60, 0, undefined], [61, 0, result(61, [], { session_results: [part('Open Practice', [row(1, 1110000)], { precip_mm: 3, avg_skies: 3 })] })]);
  await automation.checkRaceReports();
  assert.equal(posts.practice.length, 1);
  assert.match(readPost(posts.practice[0]).text, /🌥️ Overcast • 24 °C • 🌧️ Rain • Wind/);
});

test('races are fetched once per check, and checks wait when iRacing asks for fewer requests', async () => {
  const { automation } = setup({ 1: [] });
  automation.practiceChannelId = 'practice';
  const api = automation.client.iracingAPI;
  let calls = 0;
  api.getMemberRecentRacesLive = async () => { calls += 1; return { races: [] }; };
  await automation.checkRaceReports();
  assert.equal(calls, 1);

  api.getMemberRecentRacesLive = async () => {
    calls += 1;
    throw Object.assign(new Error('Too many requests'), { status: 429, retryAt: Date.now() + 5 * 60 * 1000 });
  };
  await automation.checkRaceReports();
  await automation.checkRaceReports();
  assert.equal(calls, 2);
  const minutes = (automation.pausedUntil - Date.now()) / 60000;
  assert.ok(minutes > 4.9 && minutes <= 5);

  automation.pausedUntil = Date.now() - 1;
  await automation.checkRaceReports();
  assert.equal(calls, 3);
});
