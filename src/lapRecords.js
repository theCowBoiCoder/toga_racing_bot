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

/** Hosted sessions can put every car in one class, which would mix up unlike cars. */
function className(row) {
  const name = row.car_class_short_name || row.car_class_name || '';
  return !name || /all cars/i.test(name) ? row.car_name : name;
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

  return {
    ...best,
    trackId: result.track.track_id,
    track: [result.track.track_name, result.track.config_name].filter((part) => part && part !== 'N/A').join(' - '),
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

  _save() {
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
    const board = this.data.boards[key] ?? { track: lap.track, className: lap.className, drivers: {} };
    const own = board.drivers[custId];
    if (own && own.time <= lap.time) return null;

    const previous = this.ranking(key)[0] ?? null;
    const { time, car, session, subsessionId, date } = lap;
    board.drivers[custId] = { driver, time, car, session, subsessionId, date };
    this.data.boards[key] = board;
    this._save();

    if (previous && previous.time <= time) return null;
    return { key, board, previous, record: board.drivers[custId] };
  }

  /** Drivers on a board, fastest first. */
  ranking(key) {
    return Object.values(this.data.boards[key]?.drivers ?? {}).sort((a, b) => a.time - b.time);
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
    this._save();
  }
}

module.exports = new LapRecords();
module.exports.findBestLap = findBestLap;
