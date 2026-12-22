const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const { EmbedBuilder, MessageFlags, PermissionFlagsBits, PermissionsBitField } = require('discord.js');

// Keep the store in memory: tests must never touch data/
const writes = [];
fs.writeFileSync = (file) => writes.push(file);

const store = require('../src/store');
const Automation = require('../src/automation');
const link = require('../src/commands/link');
const linked = require('../src/commands/linked');
const { buildRaceReportEmbed, createRaceReport } = require('../src/utils/raceReport');

console.log = () => {};
console.error = () => {};

const row = (overrides) => ({
  cust_id: 1, finish_position: 8, finish_position_in_class: 8, car_class_id: 5, car_name: 'Ford Mustang',
  laps_complete: 16, best_lap_time: 490489, average_lap: 513986, oldi_rating: 1956, newi_rating: 1997,
  old_license_level: 18, new_license_level: 18, old_sub_level: 251, new_sub_level: 240, incidents: 4,
  reason_out: 'Running', country_code: 'GB', ...overrides,
});

const result = (rows, id = 100) => ({
  subsession_id: id, series_name: 'Draft Master', start_time: '2026-12-21T15:30:00Z', event_strength_of_field: 2894,
  track: { track_name: 'Talladega Superspeedway', config_name: 'N/A' },
  weather: { skies: 3, temp_units: 1, temp_value: 19, wind_dir: 2, wind_units: 1, wind_value: 9 },
  session_splits: [{ subsession_id: 100 }, { subsession_id: 101 }, { subsession_id: 102 }],
  car_classes: [{ car_class_id: 5, name: 'DraftMaster' }],
  session_results: [
    { simsession_number: -1, simsession_name: 'QUALIFY', simsession_type_name: 'Lone Qualifying', results: [row({ finish_position: 7 })] },
    { simsession_number: 0, simsession_name: 'RACE', simsession_type_name: 'Race', results: rows },
  ],
});

const later = () => new Date(Date.now() + 60000).toISOString();

function setup(api = {}) {
  store.links = {};
  store.reportedRaces = {};
  const posts = [];
  const channel = { send: async (message) => posts.push(message) };
  const client = {
    channels: { fetch: async () => channel },
    iracingAPI: {
      getMemberRecentRacesLive: async () => ({ races: [] }),
      getMemberHostedRacesLive: async () => [],
      getSubsessionResultLive: async (id) => result([row({})], id),
      getLapDataLive: async () => [],
      ...api,
    },
  };
  const automation = new Automation(client);
  automation.reportChannelId = 'reports';
  return { automation, posts, channel };
}

test('the report shows result, class and rating changes', () => {
  const embed = buildRaceReportEmbed(result([row({ cust_id: 2, finish_position: 0 }), row({})]), 1, '42');
  const text = [embed.title, embed.description, ...embed.fields.map((field) => field.value)].join('\n');
  for (const expected of [
    '🏁 <@42> — P9 🇬🇧', 'Qualified **P8** • ▼ 1 place\n', 'Draft Master @ Talladega Superspeedway',
    'Overcast • 19 °C • Wind 9 km/h E', '**2** entries\n-# split 1/3', '13 min race', '**2894**', '**16**', '**0:49.0489**',
    '**1997**  `+41`\n-# from 1956', '**A 2.40**  `-0.11`\n-# from A 2.51', '**4x**', 'Ford Mustang\n-# DraftMaster • 2 in class',
  ]) assert.ok(text.includes(expected), `missing ${expected}\n${text}`);
  assert.equal(embed.color, 0x1a0b4c);
  assert.equal(buildRaceReportEmbed(result([row({})]), 99, '42'), null);
});

test('the report handles wins, new licences, retirements and missing ratings', () => {
  const build = (overrides, logo) => buildRaceReportEmbed(result([row(overrides)]), 1, '42', logo);
  const values = (embed) => embed.fields.map((field) => field.value).join('\n');

  const win = build({ finish_position: 0, new_license_level: 20, old_license_level: 16, old_sub_level: 399, new_sub_level: 402 }, { logoUrl: 'https://cdn/x.png' });
  assert.match(win.description, /🥇 .*P1/);
  assert.match(win.description, /▲ 7 places/);
  assert.match(values(win), /\*\*A 4\.02\*\*\n-# from B 3\.99/);
  assert.equal(win.thumbnail.url, 'https://cdn/x.png');

  const unrated = build({ oldi_rating: -1, newi_rating: -1, old_sub_level: -1, new_sub_level: -1, reason_out: 'Disconnected', best_lap_time: -1 });
  assert.match(values(unrated), /4x\*\*\n-# Disconnected/);
  assert.ok(!unrated.fields.some((field) => /iRating|Safety/.test(field.name)));
  new EmbedBuilder(unrated).toJSON();
});

const lap = (number, seconds, ...events) => ({ cust_id: 1, lap_number: number, lap_time: seconds * 10000, lap_events: events });
const text = (embed) => embed.fields.map((field) => `${field.name}: ${field.value}`).join('\n');

test('pace, consistency and the incident log come from lap data', () => {
  const laps = [
    lap(0, -0.0001), lap(1, 60), lap(2, 50), lap(3, 49), lap(4, 49), lap(5, 50, 'car contact', 'lost control'),
    lap(6, 70, 'pitted'), lap(7, 65), lap(8, 52, 'car contact'),
  ];
  const report = text(buildRaceReportEmbed(result([row({})]), 1, '42', { laps }));
  assert.match(report, /Pace: \*\*0:50\.0000/); // laps 2-5 and 8
  assert.match(report, /\*\*2\.45%\*\* • Fair/);
  assert.match(report, /±0:01\.2247\*\* over 5 racing laps/);
  assert.match(report, /Best 3-lap average \*\*0:49\.3333\*\* from L2/);
  assert.match(report, /Car contact: L5, L8\n.*Lost control: L5/);
});

test('gap, best lap rank, laps led and points are shown when they apply', () => {
  const winner = row({ cust_id: 2, finish_position: 0, interval: 0, best_lap_time: 480000 });
  const second = row({ finish_position: 1, interval: 12340, best_lap_num: 5, laps_lead: 3, champ_points: 88 });
  const report = text(buildRaceReportEmbed(result([winner, second]), 1, '42'));
  for (const part of ['Gap to winner: **+1.234s**', 'L5 • 2nd fastest in class', 'led 3', 'Points: **88**']) assert.ok(report.includes(part), part);
  assert.match(text(buildRaceReportEmbed(result([winner, second]), 2, '42')), /Won by: \*\*1\.234s/);
  assert.match(text(buildRaceReportEmbed(result([winner, row({ interval: -1, laps_complete: 14 })]), 1, '42')), /\+2 laps/);
  assert.match(text(buildRaceReportEmbed(result([row({ incidents: 0 })]), 1, '42')), /Clean race/);
});

test('lap data is asked for by team in team events, and is optional', async () => {
  const asked = [];
  const api = { getLapDataLive: async (id, who) => { asked.push(who); return [lap(2, 50), { ...lap(3, 90), cust_id: 7 }]; } };
  assert.match(text(await createRaceReport(api, result([row({})]), 1, '42')), /Pace: \*\*0:50\.0000/);
  await createRaceReport(api, result([row({ cust_id: undefined, team_id: -5, driver_results: [row({})] })]), 1, '42');
  assert.deepEqual(asked, [{ custId: 1 }, { teamId: -5 }]);

  const failing = (error) => createRaceReport({ getLapDataLive: async () => { throw error; } }, result([row({})]), 1, '42');
  assert.ok(await failing(new Error('no lap data')));
  await assert.rejects(failing(Object.assign(new Error('slow down'), { status: 429 })));
});

test('team events and multi-class races use the driver row and class position', () => {
  const embed = buildRaceReportEmbed(result([
    row({ cust_id: undefined, car_class_id: 9, finish_position: 0 }),
    row({ cust_id: undefined, driver_results: [row({ finish_position: 30, finish_position_in_class: 2 })] }),
  ]), 1, '42');
  assert.match(embed.description, /P3 in class/);
});

test('every finished race is posted once, official and hosted, skipping old ones', async () => {
  const start = later();
  const { automation, posts } = setup({
    getMemberRecentRacesLive: async () => ({ races: [
      { subsession_id: 102, session_start_time: start }, { subsession_id: 101, session_start_time: start },
      { subsession_id: 50, session_start_time: '2020-01-01T00:00:00Z' },
    ] }),
    getMemberHostedRacesLive: async () => [{ subsession_id: 103, start_time: start }],
  });
  store.link('42', 1, 'Driver');
  await automation.checkRaceReports();
  await automation.checkRaceReports();
  assert.equal(posts.length, 3);
});

test('a race is retried when posting to Discord fails', async () => {
  const start = later();
  const { automation, posts, channel } = setup({
    getMemberRecentRacesLive: async () => ({ races: [{ subsession_id: 101, session_start_time: start }] }),
  });
  store.link('42', 1, 'Driver');
  const send = channel.send;
  channel.send = async () => { throw new Error('Discord is down'); };
  await automation.checkRaceReports();
  channel.send = send;
  await automation.checkRaceReports();
  assert.equal(posts.length, 1);
});

test('a failed iRacing login stops the check instead of retrying for every member', async () => {
  let calls = 0;
  const { automation } = setup({
    getMemberRecentRacesLive: async () => { calls++; throw Object.assign(new Error('no'), { authFailed: true }); },
  });
  store.link('42', 1, 'Driver');
  store.link('43', 2, 'Other');
  await automation.checkRaceReports();
  assert.equal(calls, 1);
});

test('reports start when only the report channel is configured', () => {
  const { automation } = setup();
  automation.alertChannelId = automation.scheduleChannelId = null;
  automation.reportChannelId = 'reports';
  const realTimeout = global.setTimeout;
  global.setTimeout = () => {};
  automation.start();
  global.setTimeout = realTimeout;
  assert.equal(automation.intervals.length, 1);
  automation.stop();
});

test('/link uses the exact customer number and refuses unknown or taken ones', async () => {
  setup();
  const run = async (userId, custId) => {
    let reply;
    await link.execute({
      user: { id: userId },
      options: { getInteger: () => custId },
      client: { iracingAPI: { getMemberInfo: async () => ({ members: custId === 404 ? [] : [{ cust_id: custId, display_name: 'Driver' }] }) } },
      deferReply: async (options) => assert.equal(options.ephemeral, true),
      editReply: async (message) => { reply = message; },
    });
    return reply;
  };
  assert.match((await run('a', 404)).content, /No iRacing driver/);
  assert.equal(store.getLink('a'), null);
  await run('a', 7);
  assert.equal(store.getLink('a').cust_id, 7);
  assert.match((await run('b', 7)).content, /already linked/);
  assert.equal(store.getLink('b'), null);
});

test('/linked lists every linked member privately, and only for staff', async () => {
  setup();
  const run = async (permission) => {
    const replies = [];
    const send = async (message) => replies.push(message);
    await linked.execute({ memberPermissions: new PermissionsBitField(permission), reply: send, followUp: send });
    assert.ok(replies.every((message) => message.flags === MessageFlags.Ephemeral));
    return replies;
  };
  assert.match((await run(PermissionFlagsBits.ManageGuild))[0].content, /Nobody/);

  for (let i = 1; i <= 30; i++) store.link(String(i), 1000 + i, `Driver_${i}`);
  const denied = await run(PermissionFlagsBits.SendMessages);
  assert.equal(denied.length, 1);
  assert.match(denied[0].content, /Only staff/);
  assert.equal(denied[0].embeds, undefined);

  const pages = await run(PermissionFlagsBits.ManageGuild);
  assert.equal(pages.length, 2);
  assert.match(pages[0].embeds[0].data.title, /\(30\)/);
  const listed = pages.map((page) => page.embeds[0].data.description).join('\n').split('\n');
  assert.equal(listed.length, 30);
  assert.ok(listed.some((line) => line.startsWith('<@7> • **Driver\\_7** • `1007` • <t:')));
});
