const https = require('https');
const Cache = require('./cache');

const API_BASE = 'https://members-ng.iracing.com';
const REQUEST_TIMEOUT_MS = 30 * 1000;

class IracingAPI {
  constructor(auth) {
    this.auth = auth;
    this.cache = new Cache(30 * 60 * 1000); // 30 min TTL
  }

  /**
   * Make an authenticated GET request to the iRacing Data API.
   * The /data endpoints return a JSON with a `link` field pointing to the actual data.
   */
  async request(path) {
    const cached = this.cache.get(path);
    if (cached) return cached;

    // Step 1: Hit the /data endpoint to get the signed URL
    const meta = await this._getAuthed(path);

    // Some endpoints return data directly, others return a link
    let data;
    if (meta.link) {
      data = await this._get(meta.link, null);
    } else {
      data = meta;
    }

    this.cache.set(path, data);
    return data;
  }

  /**
   * GET a Data API path, renewing the session once if iRacing has ended it early.
   */
  async _getAuthed(path) {
    const url = `${API_BASE}${path}`;
    const token = await this.auth.getToken();
    try {
      return await this._get(url, token);
    } catch (error) {
      if (error.status !== 401) throw error;
      this.auth.invalidate(token);
      return this._get(url, await this.auth.getToken());
    }
  }

  /**
   * Raw HTTPS GET returning parsed JSON.
   */
  _get(urlStr, token) {
    return new Promise((resolve, reject) => {
      const url = new URL(urlStr);
      const options = {
        hostname: url.hostname,
        path: url.pathname + url.search,
        method: 'GET',
        headers: {},
      };

      if (token) {
        options.headers['Authorization'] = `Bearer ${token}`;
      }

      const req = https.request(options, (res) => {
        // Follow redirects
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          return this._get(res.headers.location, null).then(resolve).catch(reject);
        }

        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => {
          try {
            if (res.statusCode !== 200) {
              const error = new Error(`iRacing API error (${res.statusCode}): ${body.substring(0, 200)}`);
              error.status = res.statusCode;
              // When the request limit clears, in seconds since 1970
              error.retryAt = Number(res.headers['x-ratelimit-reset']) * 1000 || null;
              reject(error);
              return;
            }
            resolve(JSON.parse(body));
          } catch (e) {
            reject(new Error(`iRacing API parse error: ${e.message}`));
          }
        });
      });

      // Without this, one stuck request would stop every later check
      req.setTimeout(REQUEST_TIMEOUT_MS, () => req.destroy(new Error('iRacing took too long to answer')));
      req.on('error', reject);
      req.end();
    });
  }

  // ─── Data Methods ───────────────────────────────────────────

  /**
   * Get all series for the current season.
   */
  async getSeries() {
    return this.request('/data/series/get');
  }

  /**
   * Get seasons list. Returns all active seasons with series info.
   */
  async getSeasons() {
    return this.request('/data/series/seasons');
  }

  /**
   * Get the race guide — upcoming sessions across all series.
   */
  async getRaceGuide() {
    return this.request('/data/season/race_guide');
  }

  /**
   * Get all tracks.
   */
  async getTracks() {
    return this.request('/data/track/get');
  }

  /**
   * Get car classes.
   */
  async getCarClasses() {
    return this.request('/data/carclass/get');
  }

  /**
   * Get constants/categories.
   */
  async getCategories() {
    return this.request('/data/constants/categories');
  }

  /**
   * Get season schedule for a specific season ID.
   */
  async getSeasonSchedule(seasonId) {
    return this.request(`/data/season/get?season_id=${seasonId}`);
  }

  // ─── Member / Driver Endpoints ──────────────────────────────

  /**
   * Search for members by name.
   */
  async searchDrivers(searchTerm) {
    return this.request(`/data/lookup/drivers?search_term=${encodeURIComponent(searchTerm)}&league_id=0`);
  }

  /**
   * Get member profile info by cust_id.
   */
  async getMemberProfile(custId) {
    return this.request(`/data/member/profile?cust_id=${custId}`);
  }

  /**
   * Get member info (iRating, SR, license, etc.).
   */
  async getMemberInfo(custIds) {
    const ids = Array.isArray(custIds) ? custIds.join(',') : custIds;
    return this.request(`/data/member/get?cust_ids=${ids}`);
  }

  /**
   * Get iRating / SR chart data for a member.
   * category_id: 1=Oval, 2=Road, 3=Dirt Oval, 4=Dirt Road, 5=Sports Car, 6=Formula Car
   * chart_type: 1=iRating, 2=TT Rating, 3=License/SR
   */
  async getMemberChartData(custId, categoryId = 2, chartType = 1) {
    return this.request(`/data/member/chart_data?cust_id=${custId}&category_id=${categoryId}&chart_type=${chartType}`);
  }

  /**
   * Get recent races for a member.
   */
  async getMemberRecentRaces(custId) {
    return this.request(`/data/stats/member_recent_races?cust_id=${custId}`);
  }

  /**
   * Get member career stats.
   */
  async getMemberCareerStats(custId) {
    return this.request(`/data/stats/member_career?cust_id=${custId}`);
  }

  /**
   * Get member yearly stats.
   */
  async getMemberYearlyStats(custId) {
    return this.request(`/data/stats/member_yearly?cust_id=${custId}`);
  }

  // ─── Season / Standings ─────────────────────────────────────

  /**
   * Get season standings.
   */
  async getSeasonStandings(seasonId, carClassId = null) {
    let path = `/data/season/standings?season_id=${seasonId}`;
    if (carClassId) path += `&car_class_id=${carClassId}`;
    return this.request(path);
  }

  /**
   * Get season results (subsession list).
   */
  async getSeasonResults(seasonId, raceWeekNum = null) {
    let path = `/data/season/results?season_id=${seasonId}`;
    if (raceWeekNum != null) path += `&race_week_num=${raceWeekNum}`;
    return this.request(path);
  }

  /**
   * Get subsession result details.
   */
  async getSubsessionResult(subsessionId) {
    return this.request(`/data/results/get?subsession_id=${subsessionId}`);
  }

  /**
   * Get lap data for a subsession.
   */
  async getLapData(subsessionId, custId = null) {
    let path = `/data/results/lap_data?subsession_id=${subsessionId}`;
    if (custId) path += `&cust_id=${custId}`;
    return this.request(path);
  }

  /**
   * Same as request(), but uncached. Used for polling.
   */
  async requestLive(path) {
    const meta = await this._getAuthed(path);
    if (meta.link) return this._get(meta.link, null);
    return meta;
  }

  /**
   * Get recent official races for a member (uncached for polling).
   */
  async getMemberRecentRacesLive(custId) {
    return this.requestLive(`/data/stats/member_recent_races?cust_id=${custId}`);
  }

  /**
   * Get hosted and league sessions a member joined since a time (uncached for polling).
   */
  async getMemberHostedRacesLive(custId, since) {
    const begin = `${new Date(since).toISOString().slice(0, 16)}Z`;
    const search = await this.requestLive(
      `/data/results/search_hosted?cust_id=${custId}&start_range_begin=${encodeURIComponent(begin)}`
    );
    return this._getChunks(search.data?.chunk_info);
  }

  /**
   * Get series practice and qualifying sessions a member joined since a time (uncached for polling).
   */
  async getMemberPracticesLive(custId, since) {
    const begin = `${new Date(since).toISOString().slice(0, 16)}Z`;
    const search = await this.requestLive(
      `/data/results/search_series?cust_id=${custId}&event_types=2,3&start_range_begin=${encodeURIComponent(begin)}`
    );
    return this._getChunks(search.data?.chunk_info);
  }

  /**
   * Get every race lap for one driver, or for all of a team's drivers (uncached).
   */
  async getLapDataLive(subsessionId, { custId, teamId }) {
    const who = teamId ? `team_id=${teamId}` : `cust_id=${custId}`;
    const data = await this.requestLive(`/data/results/lap_data?subsession_id=${subsessionId}&simsession_number=0&${who}`);
    return this._getChunks(data.chunk_info);
  }

  /**
   * Large results are split into files. There is no chunk info when there are no rows.
   */
  async _getChunks(chunks) {
    const rows = [];
    for (const file of chunks?.chunk_file_names || []) {
      rows.push(...(await this._get(chunks.base_download_url + file, null)));
    }
    return rows;
  }

  /**
   * Get subsession result details (uncached, the responses are large).
   */
  async getSubsessionResultLive(subsessionId) {
    return this.requestLive(`/data/results/get?subsession_id=${subsessionId}`);
  }

  // ─── Helper Methods ─────────────────────────────────────────

  /**
   * Build a lookup map of tracks by track_id.
   */
  async getTrackMap() {
    const cached = this.cache.get('_trackMap');
    if (cached) return cached;

    const tracks = await this.getTracks();
    const map = new Map();
    if (Array.isArray(tracks)) {
      for (const t of tracks) {
        map.set(t.track_id, t);
      }
    }
    this.cache.set('_trackMap', map);
    return map;
  }

  /**
   * Build a lookup map of series by series_id.
   */
  async getSeriesMap() {
    const cached = this.cache.get('_seriesMap');
    if (cached) return cached;

    const series = await this.getSeries();
    const map = new Map();
    if (Array.isArray(series)) {
      for (const s of series) {
        map.set(s.series_id, s);
      }
    }
    this.cache.set('_seriesMap', map);
    return map;
  }

  /**
   * Search series by name (fuzzy, case-insensitive).
   */
  async searchSeries(query) {
    const series = await this.getSeries();
    const q = query.toLowerCase();
    return series.filter(
      (s) =>
        s.series_name?.toLowerCase().includes(q) ||
        s.series_short_name?.toLowerCase().includes(q)
    );
  }

  /**
   * Get all active seasons with their schedules, grouped by category.
   * Normalizes field names (the API uses different names during Week 13).
   */
  async getFullSchedule() {
    const seasons = await this.getSeasons();
    if (!Array.isArray(seasons)) return [];

    // Normalize field names: the API returns season_name/race_week during
    // Week 13 instead of series_name/race_week_num
    return seasons.map((s) => ({
      ...s,
      series_name: s.series_name || s.season_name || undefined,
      series_short_name: s.series_short_name || s.season_short_name || undefined,
      race_week_num: s.race_week_num ?? s.race_week ?? undefined,
    }));
  }

  /**
   * Build a lookup map of seasons by season_id (includes schedule/track data).
   */
  async getSeasonMap() {
    const cached = this.cache.get('_seasonMap');
    if (cached) return cached;

    const seasons = await this.getFullSchedule();
    const map = new Map();
    for (const s of seasons) {
      map.set(s.season_id, s);
    }
    this.cache.set('_seasonMap', map);
    return map;
  }

  /**
   * Get race guide sessions enriched with series names and track names.
   * During Week 13 the race guide only has series_id — this resolves
   * names from the series list and tracks from season schedule data.
   */
  async getEnrichedRaceGuide() {
    const [raceGuide, seriesMap, seasonMap] = await Promise.all([
      this.getRaceGuide(),
      this.getSeriesMap(),
      this.getSeasonMap(),
    ]);

    let sessions = raceGuide?.sessions || (Array.isArray(raceGuide) ? raceGuide : []);

    return sessions.map((s) => {
      const info = seriesMap.get(s.series_id);
      const season = seasonMap.get(s.season_id);
      const sched = season?.schedules || season?.schedule || [];
      const weekEntry = sched.find((w) => w.race_week_num === s.race_week_num);
      const trackName = weekEntry?.track?.track_name;

      return {
        ...s,
        series_name: s.series_name || info?.series_name || 'Unknown Series',
        series_short_name: s.series_short_name || info?.series_short_name || '',
        track_name: s.track?.track_name || s.track_name || trackName || 'TBD',
      };
    });
  }

  /**
   * Find seasons matching a series name query.
   */
  async findSeasonsBySeriesName(query) {
    const seasons = await this.getFullSchedule();
    const q = query.toLowerCase();
    return seasons.filter(
      (s) =>
        s.series_name?.toLowerCase().includes(q) ||
        s.series_short_name?.toLowerCase().includes(q)
    );
  }
}

module.exports = IracingAPI;
