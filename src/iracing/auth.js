const https = require('https');
const crypto = require('crypto');

const TOKEN_URL = 'https://oauth.iracing.com/oauth2/token';
const EXPIRY_MARGIN_MS = 60 * 1000; // renew early to avoid edge cases
const DEFAULT_REFRESH_SECONDS = 7 * 24 * 60 * 60;
const DEFAULT_RATE_LIMIT_SECONDS = 150; // 24 logins an hour
const REJECTED_WAIT_MS = 60 * 60 * 1000;

/**
 * Mask a secret with its identifier using SHA-256 + base64.
 * iRacing requires the identifier to be trimmed and lowercased first.
 * For passwords, id = username (email). For client_secret, id = client_id.
 */
function mask(secret, id) {
  return crypto.createHash('sha256').update(secret + id.trim().toLowerCase()).digest('base64');
}

class IracingAuth {
  constructor({ username, password, clientId, clientSecret }) {
    this.username = username;
    this.password = password;
    this.clientId = clientId;
    this.clientSecret = clientSecret;
    this.accessToken = null;
    this.tokenExpiry = null;
    this.refreshToken = null;
    this.refreshTokenExpiry = null;
    this.pending = null;
    this.blocked = null;
  }

  /**
   * Get a valid access token, renewing it if needed. Calls made while a renewal is in
   * progress share it: refresh tokens work only once and logins are limited.
   */
  async getToken() {
    if (this.accessToken && Date.now() < this.tokenExpiry) return this.accessToken;

    if (!this.pending) {
      this.pending = this._renew().finally(() => { this.pending = null; });
    }
    return this.pending;
  }

  /**
   * Discard an access token the API refused, unless it has already been replaced.
   */
  invalidate(token) {
    if (this.accessToken === token) this.accessToken = null;
  }

  async _renew() {
    if (this.blocked && Date.now() < this.blocked.until) {
      const error = new Error(`${this.blocked.reason} (not trying again until ${new Date(this.blocked.until).toISOString()})`);
      error.authFailed = true;
      throw error;
    }
    this.blocked = null;

    if (this.refreshToken && Date.now() < this.refreshTokenExpiry) {
      try {
        return await this._refreshAccessToken();
      } catch (error) {
        // Only a refused refresh token means logging in again; it will never work again
        if (!error.rejected) throw error;
        console.log('[iRacing Auth] Session ended, logging in again:', error.message);
        this.refreshToken = null;
      }
    }

    try {
      return await this.requestToken();
    } catch (error) {
      if (error.rejected) {
        // Every failed login counts towards a lockout, so don't keep repeating it
        this.blocked = { until: Date.now() + REJECTED_WAIT_MS, reason: error.message };
        console.error('[iRacing Auth] Login rejected. Check the IRACING_ settings in .env, then restart the bot. Next try in 1 hour.', error.message);
      }
      throw error;
    }
  }

  /**
   * Request a new access token via Password Limited grant.
   */
  async requestToken() {
    return this._tokenRequest({
      grant_type: 'password_limited',
      username: this.username,
      password: mask(this.password, this.username),
      client_id: this.clientId,
      client_secret: mask(this.clientSecret, this.clientId),
      scope: 'iracing.auth',
    });
  }

  /**
   * Refresh the access token using the refresh token.
   */
  async _refreshAccessToken() {
    return this._tokenRequest({
      grant_type: 'refresh_token',
      client_id: this.clientId,
      client_secret: mask(this.clientSecret, this.clientId),
      refresh_token: this.refreshToken,
    });
  }

  async _tokenRequest(params) {
    const { status, headers, body } = await this._post(new URLSearchParams(params).toString());

    let json = {};
    try {
      json = JSON.parse(body);
    } catch {
      // Handled below: a reply without a token is a failure whatever its status
    }

    if (status !== 200 || !json.access_token) {
      const detail = json.error_description || json.error || 'unexpected reply';
      const requestId = headers['x-request-id'] ? ` [request ${headers['x-request-id']}]` : '';
      const error = new Error(`iRacing auth failed (${status}): ${detail}${requestId}`);
      error.authFailed = true;

      if (status === 429 || headers['retry-after'] || /rate limit/i.test(detail)) {
        const seconds = Number(headers['retry-after'] || /retry after (\d+)/i.exec(detail)?.[1]) || DEFAULT_RATE_LIMIT_SECONDS;
        this.blocked = { until: Date.now() + (seconds + 1) * 1000, reason: error.message };
      } else {
        error.rejected = status >= 400 && status < 500;
      }
      throw error;
    }

    this.accessToken = json.access_token;
    this.tokenExpiry = Date.now() + json.expires_in * 1000 - EXPIRY_MARGIN_MS;
    // A refresh token works only once, so never keep the old one
    this.refreshToken = json.refresh_token || null;
    this.refreshTokenExpiry = Date.now() + (json.refresh_token_expires_in || DEFAULT_REFRESH_SECONDS) * 1000 - EXPIRY_MARGIN_MS;

    console.log('[iRacing Auth] Token acquired, expires in', json.expires_in, 'seconds');
    return this.accessToken;
  }

  _post(body) {
    return new Promise((resolve, reject) => {
      const req = https.request(
        TOKEN_URL,
        {
          method: 'POST',
          timeout: 30 * 1000,
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Content-Length': Buffer.byteLength(body),
          },
        },
        (res) => {
          let data = '';
          res.on('data', (chunk) => (data += chunk));
          res.on('error', reject);
          res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
        }
      );

      req.on('timeout', () => req.destroy(new Error('iRacing auth timed out')));
      req.on('error', reject);
      req.end(body);
    });
  }
}

module.exports = IracingAuth;
