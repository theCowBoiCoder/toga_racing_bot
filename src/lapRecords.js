const fs = require('fs');
const path = require('path');
const store = require('./store');
const { describeWeather } = require('./utils/weather');

const DATA_DIR = path.join(__dirname, '..', 'data');
const MAX_READ_SESSIONS = 300; // for each member

/** Team events list the team first, with each driver nested underneath. */
function findDriver(rows, custId) {
  for (const row of rows ?? []) {
    if (row.cust_id === custId) return row;
    const driver = row.driver_results?.find((item) => item.cust_id === custId);
    if (driver) return driver;
  }
  return null;
}

const CAR_CLASSES = [
  [/^(?!.*Cup).*GT3/i, 'GT3'],
  [/GT4/i, 'GT4'],
  [/^(?!Nissan).*GTP/i, 'GTP'],
  [/Dallara P217/i, 'LMP2'],
  [/^NASCAR Cup Series Next Gen/i, 'NASCAR Cup'],
  [/^NASCAR Cup Series/i, 'NASCAR Cup Gen 6'],
  [/^NASCAR (XFINITY|O'Reilly)/i, 'NASCAR Xfinity'],
  [/^NASCAR Truck/i, 'NASCAR Trucks'],
  [/^ARCA /, 'ARCA'],
  [/^Mercedes-AMG W12/, 'F1 W12'],
  [/^Mercedes-AMG W13/, 'F1 W13'],
  [/^McLaren MP4-30/, 'F1 MP4-30'],
  [/^Williams-Toyota FW31/, 'F1 FW31'],
  [/^Dallara IR18/, 'IndyCar'],
  [/^Dallara IL-15/, 'Indy NXT'],
  [/^Dallara iR-01/, 'iR-01'],
  [/^Super Formula Lights/, 'Super Formula Lights'],
  [/^Super Formula SF/, 'Super Formula'],
  [/^Dallara F3/, 'F3'],
  [/^FIA F4/, 'F4'],
  [/^Ray FF1600/, 'FF1600'],
  [/^Formula Vee/, 'Formula Vee'],
];

/**
 * iRacing names the same class differently in each series (GT3 Class, IMSA GT3, NECGT324)
 * and uses the car's name in single-make series, so the main classes go by the car.
 */
function className(car, iracingClass) {
  const known = CAR_CLASSES.find(([pattern]) => pattern.test(car));
  if (known) return known[1];
  if (iracingClass === 'GTP') return 'GTP';
  // Hosted sessions can put every car in one class, which would mix up unlike cars
  return !iracingClass || /all cars/i.test(iracingClass) ? car : iracingClass;
}

/**
 * A driver's fastest valid lap in the matching parts of a session, or null if they set none.
 * iRacing gives times in ten-thousandths of a second; records use milliseconds, as shown.
 */
function fastestLap(result, custId, sessionType) {
  let best = null;
  for (const session of result.session_results) {
    if (!sessionType.test(session.simsession_type_name)) continue; // there can be several, such as heats
    const row = findDriver(session.results, custId);
    if (!(row?.best_lap_time > 0)) continue;
    const time = Math.round(row.best_lap_time / 10);
    if (best && best.time <= time) continue;
    best = {
      time,
      car: row.car_name,
      className: className(row.car_name || '', row.car_class_short_name || row.car_class_name || ''),
      session: /qualif/i.test(session.simsession_type_name) ? 'Qualifying' : /race/i.test(session.simsession_type_name) ? 'Race' : 'Practice',
      weather: describeWeather(session, result.weather),
    };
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

/** Best race lap. Hosted, league and unofficial races don't count. */
const findBestLap = (result, custId) => (result.official_session ? fastestLap(result, custId, /race/i) : null);

/** Best practice or qualifying lap, whether before a race or in an open practice session. */
const findPracticeLap = (result, custId) => fastestLap(result, custId, /practice|qualif/i);

const boardKey = (lap) => `${lap.trackId}-${lap.className.toLowerCase().replace(/\bclass\b/g, '').replace(/[^a-z0-9]+/g, '')}`.slice(0, 80);

/** Move laps saved under an older class name, such as "NASCAR 2022 NG", to the class used now. */
function regroup(boards) {
  const regrouped = {};
  for (const [oldKey, { drivers, roleId, roleHolder, ...details }] of Object.entries(boards)) {
    // Keep a board that has lost its laps, so that its role can still be taken from the old holder
    if (roleId && Object.keys(drivers).length === 0) regrouped[oldKey] ??= { ...details, drivers: {}, roleId, roleHolder };
    for (const [custId, lap] of Object.entries(drivers)) {
      const name = className(lap.car, details.className);
      const key = boardKey({ trackId: oldKey.split('-')[0], className: name });
      const board = (regrouped[key] ??= { ...details, className: name, drivers: {} });
      if (key === oldKey && roleId) Object.assign(board, { roleId, roleHolder });
      if (!board.drivers[custId] || lap.time < board.drivers[custId].time) board.drivers[custId] = lap;
    }
  }
  return regrouped;
}

/**
 * Records first included laps from qualifying, practice and hosted races, and saved laps don't
 * say which. Clear them once, and have every member's recent races read again.
 */
function keepOfficialLaps(data) {
  if (data.officialOnly) return data;
  const boards = Object.fromEntries(Object.entries(data.boards).map(([key, board]) => [key, { ...board, drivers: {} }]));
  return { boards, seeded: [], officialOnly: true };
}

/** Each linked member's best lap for every track and class. The fastest is the team record. */
class LapRecords {
  constructor(fileName) {
    this.file = path.join(DATA_DIR, fileName);
    this.data = keepOfficialLaps(this._load());
    this.data.boards = regroup(this.data.boards);
  }

  _load() {
    try {
      if (fs.existsSync(this.file)) return JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (error) {
      // Keep the damaged file, because the next save would replace it
      console.error('[Lap records] Could not read the saved records:', error.message);
      fs.copyFileSync(this.file, `${this.file}.damaged`);
    }
    return { boards: {}, seeded: [] };
  }

  save() {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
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
    const { time, car, session, weather, subsessionId, date } = lap;
    board.drivers[custId] = { driver, time, car, session, weather, subsessionId, date };
    this.data.boards[key] = board;
    this.save();

    if (previous && previous.time <= time) return null;
    return { key, board, previous, record: { custId, ...board.drivers[custId] } };
  }

  /**
   * Linked drivers on a board, fastest first. Whoever set a time first keeps it if it is equalled.
   * Laps by drivers who unlink are hidden rather than deleted, so they return if they link again.
   */
  ranking(key) {
    const linked = new Set(Object.values(store.getAllLinks()).map((link) => link.cust_id));
    return Object.entries(this.data.boards[key]?.drivers ?? {})
      .map(([custId, lap]) => ({ custId: Number(custId), ...lap }))
      .filter((lap) => linked.has(lap.custId))
      .sort((a, b) => a.time - b.time || Date.parse(a.date) - Date.parse(b.date));
  }

  /** Boards whose track or class contains the text, by track name. */
  search(text = '') {
    const wanted = text.trim().toLowerCase();
    return Object.entries(this.data.boards)
      .map(([key, board]) => ({ key, ...board }))
      .filter((board) => this.ranking(board.key).length > 0)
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

  /** Whether a member's laps from a session have already been counted. */
  isRead(custId, subsessionId) {
    return this.data.read?.[custId]?.includes(subsessionId) ?? false;
  }

  markRead(custId, subsessionId) {
    this.data.read ??= {};
    this.data.read[custId] = [...(this.data.read[custId] ?? []), subsessionId].slice(-MAX_READ_SESSIONS);
    this.save();
  }
}

// Official race laps, and separately practice and qualifying laps, which have no roles
module.exports = new LapRecords('lap-records.json');
module.exports.practice = new LapRecords('practice-laps.json');
module.exports.findPracticeLap = findPracticeLap;
module.exports.findBestLap = findBestLap;
module.exports.regroup = regroup;
module.exports.keepOfficialLaps = keepOfficialLaps;
