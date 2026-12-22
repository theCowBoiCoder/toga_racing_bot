const { escapeMarkdown } = require('discord.js');

const skies = ['☀️ Clear', '🌤️ Partly cloudy', '⛅ Mostly cloudy', '🌥️ Overcast'];
const compass = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const licences = ['R', 'D', 'C', 'B', 'A', 'Pro', 'Pro'];

/** iRacing lap times are in ten-thousandths of a second; -1 means no lap. */
function formatLap(time) {
  if (!(time > 0)) return '—';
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

const block = (lines) => '```\n' + lines.filter((line) => line !== null).join('\n') + '\n```';

/** Builds the report for one driver, or null if they have no race result in this session. */
function buildRaceReportEmbed(result, custId, discordId) {
  const race = result.session_results.find((session) => session.simsession_number === 0
    && session.simsession_type_name.includes('Race'));
  const row = findDriver(race?.results, custId);
  if (!race || !row) return null;

  const classIds = new Set(race.results.map((item) => item.car_class_id));
  const position = (item) => 1 + (classIds.size > 1 ? item.finish_position_in_class : item.finish_position);
  const qualifying = findDriver(
    result.session_results.find((session) => session.simsession_name === 'QUALIFY')?.results, custId);
  const carClass = result.car_classes?.find((item) => item.car_class_id === row.car_class_id);
  const classEntries = race.results.filter((item) => item.car_class_id === row.car_class_id).length;
  const splits = result.session_splits ?? [];
  const split = splits.findIndex((item) => item.subsession_id === result.subsession_id) + 1;
  const winner = race.results.find((item) => item.finish_position === 0);
  const minutes = winner && winner.average_lap > 0
    ? Math.floor((winner.average_lap * winner.laps_complete) / 600000)
    : 0;
  const rated = row.oldi_rating > 0 && row.newi_rating > 0;
  const sameLicence = Math.ceil(row.old_license_level / 4) === Math.ceil(row.new_license_level / 4);
  const safety = `${licence(row.old_license_level, row.old_sub_level)} → ${licence(row.new_license_level, row.new_sub_level)}`;

  const track = [result.track.track_name, result.track.config_name].filter((part) => part && part !== 'N/A').join(' - ');
  const title = escapeMarkdown(`${result.session_name || result.series_name} @ ${track}`).replace(/[[\]]/g, '');
  const url = `https://members-ng.iracing.com/web/racing/results-stats/results?subsessionid=${result.subsession_id}`;
  const started = Math.floor(Date.parse(result.start_time) / 1000);

  return {
    color: 0xff3d57,
    description: [
      `## 🏁 <@${discordId}> — P${position(row)}${classIds.size > 1 ? ' in class' : ''}`
        + `${qualifying ? ` (Quali P${position(qualifying)})` : ''}${flag(row.country_code)}`,
      `[*${title}*](${url})`,
      `<t:${started}:f>${weatherText(result.weather)}`,
    ].join('\n'),
    fields: [
      {
        name: 'Split Info',
        value: block([
          split ? `Split: ${split}/${splits.length}` : null,
          `Entries: ${race.results.length}`,
          minutes ? `Race length: ${minutes} minutes` : null,
        ]),
      },
      {
        name: 'Class Info',
        value: block([
          `SoF: ${carClass?.strength_of_field || result.event_strength_of_field}`,
          `Class Entries: ${carClass?.num_entries || classEntries}`,
          `Class: ${carClass?.name ?? row.car_class_name ?? 'Unknown'}`,
          `Car: ${row.car_name}`,
        ]),
      },
      {
        name: 'Performance',
        value: block([
          `Laps Completed: ${row.laps_complete}`,
          `Best Lap: ${formatLap(row.best_lap_time)}`,
          `Average Lap: ${formatLap(row.average_lap)}`,
          rated ? `iRating: ${row.oldi_rating} → ${row.newi_rating} (${signed(row.newi_rating - row.oldi_rating)})` : null,
          row.old_sub_level >= 0 && row.new_sub_level >= 0
            ? `Safety Rating: ${safety}${sameLicence ? ` (${signed((row.new_sub_level - row.old_sub_level) / 100, 2)})` : ''}`
            : null,
        ]),
      },
      {
        name: 'Race Incidents',
        value: block([
          `Incident points: ${row.incidents}`,
          row.reason_out && row.reason_out !== 'Running' ? `Out: ${row.reason_out}` : null,
        ]),
      },
    ],
  };
}

module.exports = { buildRaceReportEmbed, formatLap };
