const fs = require('fs');
const path = require('path');

const RECORDS_FILE = path.join(__dirname, '..', 'data', 'lap-records.json');

const sessionNames = { PRACTICE: 'Practice', QUALIFY: 'Qualifying', WARMUP: 'Warmup', RACE: 'Race' };

/** Team events list the team first, with each driver nested underneath. */
function findDriver(rows, custId) {
  for (const row of rows ?? []) {
    if (row.cust_id === custId) return row;
    const driver = row.driver_results?.find((item) => item.cust_id === custId);
    if (driver) return driver;
  }
  return null;
}

/**
 * iRacing names the same class differently in each series (GT3 Class, IMSA GT3, NECGT324)
 * and uses the car's name in single-make series, so the main classes go by the car.
 */
function className(row) {
  const car = row.car_name || '';
  const name = row.car_class_short_name || row.car_class_name || '';
  if (/GT3/i.test(car) && !/Cup/i.test(car)) return 'GT3';
  if (/GT4/i.test(car)) return 'GT4';
  if (/Dallara P217/i.test(car)) return 'LMP2';
  if ((/GTP/i.test(car) || name === 'GTP') && !/Nissan/i.test(car)) return 'GTP';
  // Hosted sessions can put every car in one class, which would mix up unlike cars
  return !name || /all cars/i.test(name) ? car : name;
}

/**
 * A driver's fastest valid lap in any part of a session, or null if they set none.
 * iRacing gives times in ten-thousandths of a second; records use milliseconds, as shown.
 */
function findBestLap(result, custId) {
  let best = null;
  for (const session of result.session_results) {
    const row = findDriver(session.results, custId);
    if (!row) continue;
    const sessionName = sessionNames[session.simsession_name] ?? session.simsession_type_name;
    for (const [time, label] of [[row.best_lap_time, sessionName], [row.best_qual_lap_time, 'Qualifying']]) {
      if (time > 0 && (!best || Math.round(time / 10) < best.time)) {
        best = { time: Math.round(time / 10), session: label, car: row.car_name, className: className(row) };
      }
    }
  }
  if (!best) return null;

  const layout = result.track.config_name && result.track.config_name !== 'N/A' ? result.track.config_name : null;
  return {
    ...best,
    trackId: result.track.track_id,
    trackName: result.track.track_name,
    layout,
    track: [result.track.track_name, layout].filter(Boolean).join(' - '),
    subsessionId: result.subsession_id,
    date: result.start_time,
  };
}

const boardKey = (lap) => `${lap.trackId}-${lap.className.toLowerCase().replace(/\bclass\b/g, '').replace(/[^a-z0-9]+/g, '')}`.slice(0, 80);

/** Each linked member's best lap for every track and class. The fastest is the team record. */
class LapRecords {
  constructor() {
    this.data = this._load();
  }

  _load() {
    try {
      if (fs.existsSync(RECORDS_FILE)) return JSON.parse(fs.readFileSync(RECORDS_FILE, 'utf8'));
    } catch (error) {
      // Keep the damaged file, because the next save would replace it
      console.error('[Lap records] Could not read the saved records:', error.message);
      fs.copyFileSync(RECORDS_FILE, `${RECORDS_FILE}.damaged`);
    }
    return { boards: {}, seeded: [] };
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(RECORDS_FILE), { recursive: true });
      fs.writeFileSync(RECORDS_FILE, JSON.stringify(this.data, null, 2));
    } catch (error) {
      console.error('[Lap records] Could not save:', error.message);
    }
  }

  /**
   * Save a lap if it is the driver's best. Returns the new and old record when it is
   * also the fastest in the team, otherwise null.
   */
  add(custId, driver, lap) {
    const key = boardKey(lap);
    const board = this.data.boards[key] ?? {
      track: lap.track, trackName: lap.trackName, layout: lap.layout, className: lap.className, drivers: {},
    };
    const own = board.drivers[custId];
    if (own && own.time <= lap.time) return null;

    const previous = this.ranking(key)[0] ?? null;
    const { time, car, session, subsessionId, date } = lap;
    board.drivers[custId] = { driver, time, car, session, subsessionId, date };
    this.data.boards[key] = board;
    this.save();

    if (previous && previous.time <= time) return null;
    return { key, board, previous, record: board.drivers[custId] };
  }

  /** Drivers on a board, fastest first. Whoever set a time first keeps it if it is equalled. */
  ranking(key) {
    return Object.entries(this.data.boards[key]?.drivers ?? {})
      .map(([custId, lap]) => ({ custId: Number(custId), ...lap }))
      .sort((a, b) => a.time - b.time || Date.parse(a.date) - Date.parse(b.date));
  }

  /** Boards whose track or class contains the text, by track name. */
  search(text = '') {
    const wanted = text.trim().toLowerCase();
    return Object.entries(this.data.boards)
      .map(([key, board]) => ({ key, ...board }))
      .filter((board) => `${board.track} ${board.className}`.toLowerCase().includes(wanted))
      .sort((a, b) => a.track.localeCompare(b.track) || a.className.localeCompare(b.className));
  }

  isSeeded(custId) {
    return this.data.seeded.includes(custId);
  }

  markSeeded(custId) {
    this.data.seeded.push(custId);
    this.save();
  }
}

module.exports = new LapRecords();
module.exports.findBestLap = findBestLap;
