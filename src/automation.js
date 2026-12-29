const { EmbedBuilder } = require('discord.js');
const { relativeCountdown } = require('./utils/time');
const { buildScheduleEmbed } = require('./utils/embeds');
const { createRaceReport } = require('./utils/raceReport');
const store = require('./store');
const lapRecords = require('./lapRecords');
const { RecordRoles } = require('./recordRoles');
const { buildRecordMessage } = require('./utils/lapRecordEmbeds');

// Races that started longer ago than this are never posted, so an outage can't cause
// a flood of old reports. Long enough for a 24 hour race.
const MAX_REPORT_AGE_MS = 48 * 60 * 60 * 1000;
const CHECK_EVERY_MS = 60 * 1000;
const MAX_PAUSE_MS = 15 * 60 * 1000;

// Special events to watch for (can be extended)
const SPECIAL_EVENTS = [
  'daytona 24',
  'spa 24',
  'bathurst',
  'le mans',
  'nurburgring 24',
  'petit le mans',
  'sebring 12',
  'suzuka 10',
  'road america',
];

class Automation {
  constructor(client) {
    this.client = client;
    this.alertChannelId = process.env.ALERT_CHANNEL_ID || null;
    this.scheduleChannelId = process.env.SCHEDULE_CHANNEL_ID || null;
    this.reportChannelId = process.env.RACE_REPORT_CHANNEL_ID || this.alertChannelId;
    this.recordChannelId = process.env.LAP_RECORD_CHANNEL_ID || null;
    this.practiceChannelId = process.env.PRACTICE_LAP_CHANNEL_ID || null;
    this.recordRoles = new RecordRoles(client.rest, process.env.DISCORD_GUILD_ID);
    this.intervals = [];
  }

  /**
   * Start all automation tasks.
   */
  start() {
    if (!this.reportChannelId && !this.scheduleChannelId && !this.recordChannelId && !this.practiceChannelId) {
      console.log('[Automation] No channel IDs configured, skipping automation.');
      console.log('[Automation] Set ALERT_CHANNEL_ID, SCHEDULE_CHANNEL_ID, RACE_REPORT_CHANNEL_ID, LAP_RECORD_CHANNEL_ID or PRACTICE_LAP_CHANNEL_ID in .env to enable.');
      return;
    }

    console.log('[Automation] Starting background tasks...');

    // Check for race alerts every 5 minutes
    if (this.alertChannelId) {
      this.intervals.push(
        setInterval(() => this.checkRaceAlerts(), 5 * 60 * 1000)
      );
      console.log(`[Automation] Race alerts enabled → channel ${this.alertChannelId}`);
    }

    // Check for weekly schedule change every hour
    if (this.scheduleChannelId) {
      this.intervals.push(
        setInterval(() => this.checkWeeklySchedule(), 60 * 60 * 1000)
      );
      console.log(`[Automation] Weekly schedule posts enabled → channel ${this.scheduleChannelId}`);
    }

    // Check for special events daily
    if (this.alertChannelId) {
      this.intervals.push(
        setInterval(() => this.checkSpecialEvents(), 24 * 60 * 60 * 1000)
      );
      // Also run once on startup after a delay
      setTimeout(() => this.checkSpecialEvents(), 30 * 1000);
      console.log(`[Automation] Special event alerts enabled`);
    }

    // Auto race reports and lap records for linked members every minute
    if (this.reportChannelId || this.recordChannelId || this.practiceChannelId) {
      this.intervals.push(
        setInterval(() => this.checkRaceReports(), CHECK_EVERY_MS)
      );
      // Initial check after 60s to let things settle
      setTimeout(() => this.checkRaceReports(), 60 * 1000);
      if (this.reportChannelId) console.log(`[Automation] Auto race reports enabled → channel ${this.reportChannelId}`);
      if (this.recordChannelId) console.log(`[Automation] Team lap records enabled → channel ${this.recordChannelId}`);
      if (this.practiceChannelId) console.log(`[Automation] Practice and qualifying laps enabled → channel ${this.practiceChannelId}`);
    }
  }

  /**
   * Stop all automation tasks.
   */
  stop() {
    for (const interval of this.intervals) {
      clearInterval(interval);
    }
    this.intervals = [];
  }

  /**
   * Send race alerts 15 minutes before popular races start.
   */
  async checkRaceAlerts() {
    try {
      const api = this.client.iracingAPI;
      const raceGuide = await api.getRaceGuide();
      let sessions = raceGuide?.sessions || raceGuide || [];

      const now = Date.now();
      const fifteenMin = 15 * 60 * 1000;

      // Find sessions starting in the next 15-20 minutes
      const upcoming = sessions.filter((s) => {
        const startTime = s.start_time || s.session_start_time;
        if (!startTime) return false;
        const diff = new Date(startTime).getTime() - now;
        return diff > 0 && diff <= fifteenMin && diff > (fifteenMin - 5 * 60 * 1000);
      });

      if (upcoming.length === 0) return;

      const channel = await this.client.channels.fetch(this.alertChannelId).catch(() => null);
      if (!channel) return;

      for (const session of upcoming) {
        const registered = session.entry_count || session.registered || 0;
        // Only alert for races with decent participation
        if (registered < 15) continue;

        const embed = new EmbedBuilder()
          .setTitle('🏁 Race Starting Soon!')
          .setColor(0xff4444)
          .setTimestamp()
          .addFields(
            { name: 'Series', value: session.series_name || 'Unknown', inline: true },
            { name: 'Track', value: session.track?.track_name || 'TBD', inline: true },
            { name: 'Starts', value: relativeCountdown(session.start_time || session.session_start_time), inline: true },
            { name: 'Registered', value: `${registered} drivers`, inline: true }
          );

        await channel.send({ embeds: [embed] });
      }
    } catch (error) {
      console.error('[Automation] Race alert error:', error.message);
    }
  }

  /**
   * Post the new weekly schedule every Tuesday (when iRacing rotates).
   */
  async checkWeeklySchedule() {
    try {
      const now = new Date();
      // iRacing week changes Tuesday at ~00:00 UTC
      // Only post if it's Tuesday and between 00:00-01:00 UTC
      if (now.getUTCDay() !== 2 || now.getUTCHours() !== 0) return;

      // Check if we already posted this week
      const weekKey = `_schedule_posted_${now.toISOString().slice(0, 10)}`;
      const api = this.client.iracingAPI;
      if (api.cache.get(weekKey)) return;

      const channel = await this.client.channels.fetch(this.scheduleChannelId).catch(() => null);
      if (!channel) return;

      const seasons = await api.getFullSchedule();
      if (!Array.isArray(seasons) || seasons.length === 0) return;

      // Sort by series name
      seasons.sort((a, b) => (a.series_name || '').localeCompare(b.series_name || ''));

      const { embed } = buildScheduleEmbed(seasons, '📅 New Week Schedule!', 0, 15);
      embed.setDescription('The weekly track rotation has changed! Here\'s what\'s on this week:');

      await channel.send({ embeds: [embed] });

      // Mark as posted
      api.cache.set(weekKey, true);
    } catch (error) {
      console.error('[Automation] Weekly schedule error:', error.message);
    }
  }

  /**
   * Alert about upcoming special events.
   */
  async checkSpecialEvents() {
    try {
      const api = this.client.iracingAPI;
      const seasons = await api.getFullSchedule();

      const specials = seasons.filter((s) => {
        const name = (s.series_name || '').toLowerCase();
        return SPECIAL_EVENTS.some((ev) => name.includes(ev));
      });

      if (specials.length === 0) return;

      const channel = await this.client.channels.fetch(this.alertChannelId).catch(() => null);
      if (!channel) return;

      // Only alert once per event
      for (const event of specials) {
        const alertKey = `_special_alerted_${event.season_id}`;
        if (api.cache.get(alertKey)) continue;

        const embed = new EmbedBuilder()
          .setTitle('🌟 Special Event Alert!')
          .setColor(0xffd700)
          .setTimestamp()
          .addFields(
            { name: 'Event', value: event.series_name || 'Special Event', inline: false },
            {
              name: 'Track',
              value: event.schedule?.[0]?.track?.track_name || 'TBD',
              inline: true,
            }
          );

        await channel.send({ embeds: [embed] });
        api.cache.set(alertKey, true);
      }
    } catch (error) {
      console.error('[Automation] Special events error:', error.message);
    }
  }

  /**
   * Poll linked members, post a report for every race they have finished and update lap records.
   */
  async checkRaceReports() {
    // A slow check must not overlap the next one, or races could be posted twice
    if (this.checkingReports || Date.now() < (this.pausedUntil ?? 0)) return;
    this.checkingReports = true;

    try {
      const entries = Object.entries(store.getAllLinks());
      if (entries.length === 0) return;

      const channel = this.reportChannelId ? await this.client.channels.fetch(this.reportChannelId) : null;
      const results = new Map(); // shared, as several members may be in the same race

      for (const [discordUserId, link] of entries) {
        try {
          await this.reportNewRaces(channel, discordUserId, link, results);
        } catch (err) {
          console.error(`[Automation] Race report error for ${link.display_name}:`, err.message);
          // Repeated failed logins or requests get the bot locked out, so wait for the next check
          if (this.mustStop(err)) return;
        }
      }

      // Last, so that it never holds up race reports
      if (!this.practiceChannelId) return;
      for (const [discordUserId, link] of entries) {
        try {
          await this.updatePracticeLaps(discordUserId, link, results);
        } catch (err) {
          console.error(`[Automation] Practice lap error for ${link.display_name}:`, err.message);
          if (this.mustStop(err)) return;
        }
      }
    } catch (error) {
      console.error('[Automation] Race reports poll error:', error.message);
    } finally {
      // Covers starting records, members who unlink, and any earlier failures
      if (this.recordChannelId) await this.recordRoles.sync();
      this.checkingReports = false;
    }
  }

  /**
   * Whether an error means the rest of this check must wait. When iRacing says there have been
   * too many requests, later checks wait until it allows more.
   */
  mustStop(err) {
    if (err.status === 429) {
      const wait = Math.min(Math.max((err.retryAt ?? 0) - Date.now(), CHECK_EVERY_MS), MAX_PAUSE_MS);
      this.pausedUntil = Date.now() + wait;
      console.error(`[Automation] iRacing's request limit was reached, checking again in ${Math.ceil(wait / 60000)} min`);
      return true;
    }
    return Boolean(err.authFailed);
  }

  /** A member's recent official races, fetched once per check. */
  async getRecentRaces(custId, results) {
    const key = `recent-${custId}`;
    if (!results.has(key)) results.set(key, await this.client.iracingAPI.getMemberRecentRacesLive(custId));
    return results.get(key);
  }

  /**
   * Post reports for one member's unreported races, oldest first.
   */
  async reportNewRaces(channel, discordUserId, link, results) {
    const api = this.client.iracingAPI;
    const custId = link.cust_id;
    const since = Math.max(Date.parse(link.linked_at), Date.now() - MAX_REPORT_AGE_MS);

    const recent = await this.getRecentRaces(custId, results);
    const races = (recent?.races || []).map((r) => ({ id: r.subsession_id, start: r.session_start_time }));
    try {
      const hosted = await api.getMemberHostedRacesLive(custId, since);
      races.push(...hosted.map((r) => ({ id: r.subsession_id, start: r.start_time })));
    } catch (err) {
      if (err.authFailed || err.status === 429) throw err;
      console.error(`[Automation] Hosted race search failed for ${link.display_name}:`, err.message);
    }

    races.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));

    if (!lapRecords.isSeeded(custId)) {
      await this.seedLapRecords(link, races.filter((race) => (
        Date.parse(race.start) < since || store.isRaceReported(custId, race.id)
      )));
    }

    for (const race of races) {
      if (Date.parse(race.start) < since || store.isRaceReported(custId, race.id)) continue;

      if (!results.has(race.id)) results.set(race.id, await api.getSubsessionResultLive(race.id));

      // No embed means they joined the session but have no race result
      const embed = channel && await createRaceReport(api, results.get(race.id), custId, discordUserId, this.logoUrl());

      // They may have used /unlink or /link while we waited on iRacing
      if (store.getLink(discordUserId)?.cust_id !== custId) return;

      await this.updateLapRecord(link, results.get(race.id));

      if (embed) {
        // Tags only notify people from the message text, not from inside the embed
        await channel.send({ content: `<@${discordUserId}>`, embeds: [embed], allowedMentions: { users: [discordUserId] } });
        console.log(`[Automation] Posted race report for ${link.display_name} (subsession ${race.id})`);
      }
      store.markRaceReported(custId, race.id);
    }
  }

  logoUrl() {
    return this.client.user?.displayAvatarURL({ extension: 'png', size: 256 });
  }

  /**
   * Start a member's lap records from their recent races, without announcing old laps.
   */
  async seedLapRecords(link, races) {
    for (const race of races) {
      try {
        const lap = lapRecords.findBestLap(await this.client.iracingAPI.getSubsessionResultLive(race.id), link.cust_id);
        if (lap) lapRecords.add(link.cust_id, link.display_name, lap);
      } catch (err) {
        if (err.authFailed || err.status === 429) throw err;
        console.error(`[Automation] Could not read old race ${race.id} for lap records:`, err.message);
      }
    }
    lapRecords.markSeeded(link.cust_id);
  }

  /**
   * Save a member's best lap from a session and announce it if it is a team record.
   */
  async updateLapRecord(link, result) {
    const lap = lapRecords.findBestLap(result, link.cust_id);
    const change = lap && lapRecords.add(link.cust_id, link.display_name, lap);
    if (!change || !this.recordChannelId) return; // checkRaceReports hands over any role

    const role = await this.recordRoles.syncBoard(change.key);
    await this.postLap(this.recordChannelId, change, { role });
  }

  async postLap(channelId, change, options) {
    const driverId = store.getDiscordId(change.record.custId);
    const beatenId = change.previous && store.getDiscordId(change.previous.custId);
    try {
      // Problems with this channel must not hold up anything else
      const channel = await this.client.channels.fetch(channelId);
      await channel.send(buildRecordMessage(change, this.logoUrl(), { ...options, driverId, beatenId }));
      console.log(`[Automation] Posted ${options.practice ? 'practice lap' : 'lap record'} for ${change.record.driver} at ${change.board.track}`);
    } catch (err) {
      console.error(`[Automation] ${options.practice ? 'Practice lap' : 'Lap record'} saved but not posted:`, err.message);
    }
  }

  /**
   * Save a member's practice and qualifying laps, from open sessions and from before races, and
   * announce any that are the team's fastest. Laps from their first check are saved quietly.
   */
  async updatePracticeLaps(discordUserId, link, results) {
    const api = this.client.iracingAPI;
    const board = lapRecords.practice;
    const custId = link.cust_id;
    const quiet = !board.isSeeded(custId);

    const recent = await this.getRecentRaces(custId, results);
    let practices = [];
    try {
      practices = await api.getMemberPracticesLive(custId, Date.now() - MAX_REPORT_AGE_MS);
    } catch (err) {
      if (err.authFailed || err.status === 429) throw err;
      console.error(`[Automation] Practice search failed for ${link.display_name}:`, err.message);
    }
    const sessions = [
      ...(recent?.races || []).map((r) => ({ id: r.subsession_id, start: r.session_start_time })),
      ...practices
        .filter((r) => !(Date.parse(r.end_time) > Date.now())) // more laps could still be set
        .map((r) => ({ id: r.subsession_id, start: r.start_time })),
    ].sort((a, b) => Date.parse(a.start) - Date.parse(b.start));

    for (const { id } of sessions) {
      if (board.isRead(custId, id)) continue;
      let lap;
      try {
        if (!results.has(id)) results.set(id, await api.getSubsessionResultLive(id));
        lap = lapRecords.findPracticeLap(results.get(id), custId);
      } catch (err) {
        if (err.authFailed || err.status === 429) throw err;
        console.error(`[Automation] Could not read session ${id} for practice laps:`, err.message);
        continue; // tried again at the next check
      }
      if (store.getLink(discordUserId)?.cust_id !== custId) return;

      const change = lap && board.add(custId, link.display_name, lap);
      board.markRead(custId, id);
      if (change && !quiet) await this.postLap(this.practiceChannelId, change, { practice: true });
    }
    if (quiet) board.markSeeded(custId);
  }
}

module.exports = Automation;
