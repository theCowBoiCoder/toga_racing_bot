const { Routes } = require('discord.js');
const lapRecords = require('./lapRecords');
const store = require('./store');

const ROLE_CLASSES = ['GT3', 'GT4', 'GTP', 'LMP2'];
// Track name, the name used in roles, and the usual layout, which roles leave out
const MAJOR_TRACKS = [
  [/^Circuit de Spa-/, 'Spa', 'Grand Prix Pits'],
  [/^Circuit des 24 Heures/, 'Le Mans', '24 Heures du Mans'],
  [/^Daytona International/, 'Daytona', 'Road Course'],
  [/^Nürburgring Combined/, 'Nürburgring', 'Gesamtstrecke 24h'],
  [/^Nürburgring Nordschleife/, 'Nordschleife', 'Industriefahrten'],
  [/^Nürburgring Grand-Prix/, 'Nürburgring GP', 'Grand Prix'],
  [/^Sebring International/, 'Sebring', 'International'],
  [/^Mount Panorama/, 'Bathurst', null],
  [/^Road Atlanta/, 'Road Atlanta', 'Full Course'],
  [/^Watkins Glen/, 'Watkins Glen', 'Boot'],
  [/^Autodromo Nazionale Monza/, 'Monza', 'Grand Prix'],
  [/^Suzuka International/, 'Suzuka', 'Grand Prix'],
  [/^Silverstone Circuit/, 'Silverstone', 'Grand Prix'],
  [/^Road America/, 'Road America', 'Full Course'],
];
const RETRY_MS = 15 * 60 * 1000;
const UNKNOWN_ROLE = 10011;
const REASON = 'TOGA lap record';

/** The role name for a board, or null if its track or class has no role. */
function roleName(board) {
  const track = MAJOR_TRACKS.find(([pattern]) => pattern.test(board.trackName));
  if (!track || !ROLE_CLASSES.includes(board.className)) return null;
  const [, label, usualLayout] = track;
  const layout = board.layout && board.layout !== usualLayout ? ` (${board.layout})` : '';
  return `👑 ${label} ${board.className}${layout}`.slice(0, 100);
}

/**
 * Gives a role to the holder of each major lap record. Roles are created when first
 * needed, and only roles made or adopted here are ever given or taken away.
 */
class RecordRoles {
  constructor(rest, guildId) {
    this.rest = rest;
    this.guildId = guildId;
    this.retryAt = new Map();
    this.checkedRoles = false;
  }

  /** The Discord member who should have the role: the record holder, if still linked. */
  holder(key) {
    const [best] = lapRecords.ranking(key);
    if (!best) return null;
    return Object.entries(store.getAllLinks()).find(([, link]) => link.cust_id === best.custId)?.[0] ?? null;
  }

  /** Bring every role up to date. Does nothing on Discord when no record has changed hands. */
  async sync() {
    for (const key of Object.keys(lapRecords.data.boards)) await this.syncBoard(key);
  }

  /** Hand one board's role over if needed. Returns the role and its new holder, or null. */
  async syncBoard(key) {
    const board = lapRecords.data.boards[key];
    const name = this.guildId && roleName(board);
    if (!name || Date.now() < (this.retryAt.get(key) ?? 0)) return null;

    try {
      await this.forgetDeletedRoles();
      const holder = this.holder(key);
      const previous = board.roleHolder ?? null;
      if (holder === previous) return null;

      if (!board.roleId) {
        board.roleId = await this.findOrCreate(name);
        lapRecords.save();
      }
      // Take it away first, so two members never both keep it if this stops halfway
      if (previous) {
        await this.ignoringMissingMember(this.rest.delete(this.route(previous, board.roleId), { reason: REASON }));
        board.roleHolder = null;
        lapRecords.save();
      }
      if (!holder) return null;
      await this.rest.put(this.route(holder, board.roleId), { reason: REASON });
      board.roleHolder = holder;
      lapRecords.save();
      console.log(`[Record roles] ${name} is now held by ${holder}`);
      return { roleId: board.roleId, holder };
    } catch (error) {
      if (error.code === UNKNOWN_ROLE) {
        board.roleId = null;
        board.roleHolder = null;
        lapRecords.save();
      }
      this.retryAt.set(key, Date.now() + RETRY_MS);
      console.error(`[Record roles] Could not update ${name}, trying again in 15 minutes:`, error.message);
      return null;
    }
  }

  route(userId, roleId) {
    return Routes.guildMemberRole(this.guildId, userId, roleId);
  }

  async ignoringMissingMember(request) {
    try {
      await request;
    } catch (error) {
      if (error.code !== 10007 && error.code !== 10013) throw error; // they have left the server
    }
  }

  /** Once per start, notice roles that were deleted in Discord so they are made again. */
  async forgetDeletedRoles() {
    if (this.checkedRoles) return;
    const existing = new Set((await this.rest.get(Routes.guildRoles(this.guildId))).map((role) => role.id));
    for (const board of Object.values(lapRecords.data.boards)) {
      if (board.roleId && !existing.has(board.roleId)) {
        board.roleId = null;
        board.roleHolder = null;
      }
    }
    this.checkedRoles = true;
  }

  async findOrCreate(name) {
    // Reuse our own role if the saved records were lost, but never one that grants anything
    const roles = await this.rest.get(Routes.guildRoles(this.guildId));
    const existing = roles.find((role) => role.name === name && role.permissions === '0' && !role.managed);
    if (existing) return existing.id;
    const role = await this.rest.post(Routes.guildRoles(this.guildId), {
      body: { name, permissions: '0', hoist: false, mentionable: false },
      reason: REASON,
    });
    return role.id;
  }
}

module.exports = { RecordRoles, roleName };
