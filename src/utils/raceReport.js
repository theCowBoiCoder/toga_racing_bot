const { escapeMarkdown } = require('discord.js');
const { lapStats } = require('./lapStats');

const skies = ['☀️ Clear', '🌤️ Partly cloudy', '⛅ Mostly cloudy', '🌥️ Overcast'];
const compass = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const TOGA_PURPLE = 0x1a0b4c;
const medals = ['🥇', '🥈', '🥉'];
const licences = ['R', 'D', 'C', 'B', 'A', 'Pro', 'Pro'];

/** iRacing lap times are in ten-thousandths of a second; -1 means no lap. */
function formatLap(time) {
  if (!(time > 0)) return '—';
  time = Math.round(time);
  const minutes = Math.floor(time / 600000);
  return `${minutes}:${((time % 600000) / 10000).toFixed(4).padStart(7, '0')}`;
}

const signed = (value, digits = 0) => `${value >= 0 ? '+' : ''}${value.toFixed(digits)}`;

function flag(code) {
  if (!code || !/^[A-Z]{2}$/.test(code) || code === 'ZZ') return '';
  return ' ' + String.fromCodePoint(...[...code].map((letter) => 0x1f1e6 + letter.charCodeAt(0) - 65));
}

function licence(level, subLevel) {
  return `${licences[Math.floor((level - 1) / 4)] ?? '?'} ${(subLevel / 100).toFixed(2)}`;
}

/** Team events list the team first, with each driver nested underneath. */
function findDriver(rows, custId) {
  for (const row of rows ?? []) {
    if (row.cust_id === custId) return row;
    const driver = row.driver_results?.find((item) => item.cust_id === custId);
    if (driver) return driver;
  }
  return null;
}

function weatherText(weather) {
  if (!weather) return '';
  const temp = `${Math.round(weather.temp_value)} °${weather.temp_units === 1 ? 'C' : 'F'}`;
  const wind = `Wind ${Math.round(weather.wind_value)} ${weather.wind_units === 1 ? 'km/h' : 'mph'} ${compass[weather.wind_dir] ?? ''}`;
  return [skies[weather.skies], temp, wind.trim()].filter(Boolean).map((part) => ` • ${part}`).join('');
}

const stat = (name, value) => ({ name, value, inline: true });
const section = (name, lines) => ({ name, value: lines.filter(Boolean).join('\n').slice(0, 1024) });
const isRace = (session) => session.simsession_number === 0 && session.simsession_type_name.includes('Race');

function ordinal(number) {
  const suffix = number % 100 > 10 && number % 100 < 14 ? 'th' : { 1: 'st', 2: 'nd', 3: 'rd' }[number % 10] ?? 'th';
  return `${number}${suffix}`;
}

const formatGap = (time) => (time < 600000 ? `${(time / 10000).toFixed(3)}s` : formatLap(time));

/** Gap to the class winner, or the winning margin. Null when iRacing gives no usable gap. */
function gapStat(row, classRows, multiClass) {
  const key = multiClass ? 'class_interval' : 'interval';
  const place = (item) => (multiClass ? item.finish_position_in_class : item.finish_position);
  const [winner, second] = [...classRows].sort((a, b) => place(a) - place(b));
  if (place(row) === 0) return second?.[key] > 0 ? stat('⏳ Won by', `**${formatGap(second[key])}**`) : null;
  if (row[key] > 0) return stat('⏳ Gap to winner', `**+${formatGap(row[key])}**`);
  const lapsDown = winner.laps_complete - row.laps_complete;
  return lapsDown > 0 ? stat('⏳ Gap to winner', `**+${lapsDown} lap${lapsDown === 1 ? '' : 's'}**`) : null;
}

/** Places gained or lost against qualifying, such as "▲ 3 places". */
function placesChanged(from, to) {
  if (from === to) return 'held position';
  const places = Math.abs(from - to);
  return `${from > to ? '▲' : '▼'} ${places} place${places === 1 ? '' : 's'}`;
}

/**
 * Builds the report for one driver, or null if they have no race result in this session.
 * The purple is too dark to stand out as a side bar, so the logo carries it as well.
 */
function buildRaceReportEmbed(result, custId, discordId, { logoUrl, laps = [] } = {}) {
  const race = result.session_results.find(isRace);
  const row = findDriver(race?.results, custId);
  if (!race || !row) return null;

  const classIds = new Set(race.results.map((item) => item.car_class_id));
  const position = (item) => 1 + (classIds.size > 1 ? item.finish_position_in_class : item.finish_position);
  const qualifying = findDriver(
    result.session_results.find((session) => session.simsession_name === 'QUALIFY')?.results, custId);
  const carClass = result.car_classes?.find((item) => item.car_class_id === row.car_class_id);
  const classRows = race.results.filter((item) => item.car_class_id === row.car_class_id);
  const splits = result.session_splits ?? [];
  const split = splits.findIndex((item) => item.subsession_id === result.subsession_id) + 1;
  const winner = race.results.find((item) => item.finish_position === 0);
  const minutes = winner && winner.average_lap > 0
    ? Math.floor((winner.average_lap * winner.laps_complete) / 600000)
    : 0;
  const rated = row.oldi_rating > 0 && row.newi_rating > 0;
  const sameLicence = Math.ceil(row.old_license_level / 4) === Math.ceil(row.new_license_level / 4);
  const track = [result.track.track_name, result.track.config_name].filter((part) => part && part !== 'N/A').join(' - ');
  const started = Math.floor(Date.parse(result.start_time) / 1000);
  const finish = position(row);
  const quali = qualifying ? position(qualifying) : null;
  const inClass = classIds.size > 1 ? ' in class' : '';
  const fasterLaps = classRows.filter((item) => item.best_lap_time > 0 && item.best_lap_time < row.best_lap_time).length;
  const { pace, consistency, incidents } = lapStats(laps);

  return {
    color: TOGA_PURPLE,
    author: { name: 'TOGA Racing • Race Report', icon_url: logoUrl },
    thumbnail: logoUrl ? { url: logoUrl } : undefined,
    title: escapeMarkdown(`${result.session_name || result.series_name} @ ${track}`).slice(0, 256),
    url: `https://members-ng.iracing.com/web/racing/results-stats/results?subsessionid=${result.subsession_id}`,
    description: [
      `## ${medals[finish - 1] ?? '🏁'} <@${discordId}> — P${finish}${inClass}${flag(row.country_code)}`,
      quali ? `Qualified **P${quali}** • ${placesChanged(quali, finish)}` : null,
      `-# <t:${started}:f>${weatherText(result.weather)}`,
    ].filter(Boolean).join('\n'),
    fields: [
      rated
        ? stat('📈 iRating', `**${row.newi_rating}**  \`${signed(row.newi_rating - row.oldi_rating)}\`\n-# from ${row.oldi_rating}`)
        : null,
      row.old_sub_level >= 0 && row.new_sub_level >= 0
        ? stat('🛡️ Safety', `**${licence(row.new_license_level, row.new_sub_level)}**${sameLicence
          ? `  \`${signed((row.new_sub_level - row.old_sub_level) / 100, 2)}\``
          : ''}\n-# from ${licence(row.old_license_level, row.old_sub_level)}`)
        : null,
      stat('⚠️ Incidents', `**${row.incidents}x**${row.reason_out && row.reason_out !== 'Running' ? `\n-# ${row.reason_out}` : ''}`),
      stat('⏱️ Best lap', `**${formatLap(row.best_lap_time)}**${row.best_lap_time > 0
        ? `\n-# ${row.best_lap_num > 0 ? `L${row.best_lap_num} • ` : ''}${fasterLaps ? ordinal(fasterLaps + 1) : '🟣'} fastest in class`
        : ''}`),
      stat('🔁 Average lap', `**${formatLap(row.average_lap)}**`),
      pace ? stat('🎯 Pace', `**${formatLap(pace)}**\n-# without lap 1 and pit laps`) : null,
      stat('🏎️ Laps', `**${row.laps_complete}**${row.laps_lead > 0 ? ` • led ${row.laps_lead}` : ''}${minutes ? `\n-# ${minutes} min race` : ''}`),
      stat('👥 Field', `**${race.results.length}** entries${split ? `\n-# split ${split}/${splits.length}` : ''}`),
      stat('💪 SoF', `**${carClass?.strength_of_field || result.event_strength_of_field}**`),
      stat('🚗 Car', `${row.car_name}\n-# ${carClass?.name ?? row.car_class_name ?? 'Unknown class'} • ${carClass?.num_entries || classRows.length} in class`),
      gapStat(row, classRows, classIds.size > 1),
      row.champ_points > 0 ? stat('🏆 Points', `**${row.champ_points}**`) : null,
      consistency ? section('📊 Consistency', [
        `**${consistency.percent.toFixed(2)}%** • ${consistency.grade}`,
        `Variation **±${formatLap(consistency.variation)}** over ${consistency.laps} racing laps`,
        consistency.bestThree
          ? `Best 3-lap average **${formatLap(consistency.bestThree.average)}** from L${consistency.bestThree.from}`
          : null,
      ]) : null,
      incidents.length || row.incidents === 0
        ? section('🚧 Incident log', row.incidents === 0
          ? ['✨ Clean race, no incident points']
          : incidents.map((incident) => `${incident.label}: ${incident.laps.join(', ')}`))
        : null,
    ].filter(Boolean),
  };
}

/**
 * Builds the report including lap-by-lap statistics. Those are extras, so if iRacing
 * can't supply them the report goes out without them.
 */
async function createRaceReport(api, result, custId, discordId, logoUrl) {
  const rows = result.session_results.find(isRace)?.results;
  if (!findDriver(rows, custId)) return null;

  const team = rows.find((row) => row.driver_results?.some((driver) => driver.cust_id === custId));
  let laps = [];
  try {
    laps = await api.getLapDataLive(result.subsession_id, team ? { teamId: team.team_id } : { custId });
    laps = laps.filter((lap) => lap.cust_id === custId); // a team's laps include every driver
  } catch (error) {
    if (error.authFailed || error.status === 429) throw error;
    console.error(`[Race report] No lap data for subsession ${result.subsession_id}:`, error.message);
  }
  return buildRaceReportEmbed(result, custId, discordId, { logoUrl, laps });
}

module.exports = { buildRaceReportEmbed, createRaceReport, formatLap };
