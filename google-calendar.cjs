const { randomBytes, createHash } = require('node:crypto');
const http = require('node:http');

function defaultFetch() {
  try {
    const electron = require('electron');
    if (electron?.net?.fetch) return (url, init) => electron.net.fetch(url, init);
  } catch {}
  return globalThis.fetch;
}

const SCOPE = 'https://www.googleapis.com/auth/calendar.events.owned';
const EVENTS = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
const FIELDS = 'id,etag,summary,description,status,start,end,organizer(self),eventType,recurrence,recurringEventId,attendees(self),attendeesOmitted,locked,htmlLink';
const nonce = () => randomBytes(32).toString('base64url');

class CalendarError extends Error {
  constructor(message, status = 0) { super(message); this.status = status; }
}
function parseClient(json) {
  let installed;
  try { installed = JSON.parse(json.replace(/^\uFEFF/, '')).installed; } catch {}
  if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(installed?.client_id) ||
      typeof installed.client_secret !== 'string' || !installed.client_secret) {
    throw new CalendarError('Choose the downloaded Desktop app OAuth JSON.');
  }
  return { client_id: installed.client_id, client_secret: installed.client_secret };
}

// PKCE + single-use state on a random IPv4 loopback port / PKCE 与一次性校验码，仅监听本机随机端口
async function authorize(client, open, signal) {
  const verifier = nonce(), state = nonce();
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const server = http.createServer();
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const host = '127.0.0.1:' + server.address().port;
    const redirect_uri = 'http://' + host + '/';
    const query = new URLSearchParams({
      client_id: client.client_id, redirect_uri, response_type: 'code', scope: 'openid email ' + SCOPE,
      state, code_challenge: challenge, code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent select_account',
    });
    const code = await new Promise((resolve, reject) => {
      const cancel = () => reject(new CalendarError('Sign-in cancelled or timed out. Try again.'));
      if (signal.aborted) return cancel();
      signal.addEventListener('abort', cancel, { once: true });
      server.on('request', (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Referrer-Policy', 'no-referrer');
        let url;
        try { url = new URL(req.url, redirect_uri); } catch {}
        if (req.method !== 'GET' || req.headers.host !== host || url?.origin !== 'http://' + host ||
            url.pathname !== '/' || url.searchParams.get('state') !== state) {
          res.writeHead(400).end('Invalid callback'); return;
        }
        const code = url.searchParams.get('code');
        res.end('Return to MulaNotes to check Google Calendar. You can close this tab.');
        if (code && !url.searchParams.has('error')) resolve(code);
        else cancel();
      });
      Promise.resolve(open('https://accounts.google.com/o/oauth2/v2/auth?' + query)).catch(cancel);
    });
    return { ...client, code, code_verifier: verifier, redirect_uri, grant_type: 'authorization_code' };
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

async function request(fetch, url, init) {
  let response;
  try { response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(15000) }); }
  catch { throw new CalendarError('Cannot reach Google. Check your connection.'); }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const status = data?.error === 'invalid_grant' ? 401 : response.status;
    if (data?.error === 'invalid_client') throw new CalendarError('Check your Desktop app JSON and import it again.', status);
    const message = ({
      400: 'Google rejected the request. Check your setup and event dates.',
      401: 'Sign in again to resume sync.',
      403: 'Check Calendar API access, permissions and test users.',
      404: 'Event not found.', 410: 'Event removed.', 412: 'Event changed. Sync again.',
      429: 'Too many requests. Try again later.',
    })[status];
    throw new CalendarError(message || 'Google request failed (' + status + ').', status);
  }
  if (!data) throw new CalendarError('Incomplete response from Google.');
  return data;
}
const token = (fetch, params) => request(fetch, 'https://oauth2.googleapis.com/token', {
  method: 'POST', body: new URLSearchParams(params),
});

async function connect(client, open, signal, fetch = defaultFetch()) {
  const credentials = await token(fetch, await authorize(client, open, signal));
  if (!credentials.refresh_token || !credentials.access_token || !credentials.scope?.split(' ').includes(SCOPE))
    throw new CalendarError('Allow calendar access and sign in again.');
  const user = await request(fetch, 'https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: 'Bearer ' + credentials.access_token },
  });
  if (!user.sub || !user.email) throw new CalendarError('Could not verify your Google account.');
  return { client, sub: user.sub, email: user.email, refresh_token: credentials.refresh_token };
}

class GoogleCalendar {
  constructor(account, fetch = defaultFetch()) { this.account = account; this.fetch = fetch; }
  async access() {
    if (this.expires > Date.now()) return this.bearer;
    this.refreshing ??= token(this.fetch, {
      ...this.account.client, refresh_token: this.account.refresh_token, grant_type: 'refresh_token',
    }).then(result => {
      if (!result.access_token) throw new CalendarError('Sign in again.', 401);
      this.expires = Date.now() + (result.expires_in - 60) * 1000;
      return this.bearer = result.access_token;
    }).finally(() => { this.refreshing = null; });
    return this.refreshing;
  }
  async call(path, params, method = 'GET', body, match) {
    for (let attempt = 0; ; attempt++) {
      const headers = { Authorization: 'Bearer ' + await this.access() };
      if (match) headers['If-Match'] = match;
      if (body) headers['Content-Type'] = 'application/json';
      try {
        return await request(this.fetch, EVENTS + path + '?' + new URLSearchParams(params), {
          method, headers, body: JSON.stringify(body),
        });
      } catch (e) {
        if (e.status !== 401 || attempt) throw e;
        this.expires = 0;
      }
    }
  }
  get(id) { return this.call('/' + encodeURIComponent(id), { fields: FIELDS }); }
  create(id, body) { return this.call('', { fields: FIELDS }, 'POST', { id, ...body }); }
  patch(id, body, etag) {
    if (!etag) throw new CalendarError('Missing event version.');
    return this.call('/' + encodeURIComponent(id), { fields: FIELDS }, 'PATCH', body, etag);
  }
  updateDescription(id, description, etag) {
    return this.call('/' + encodeURIComponent(id), { fields: FIELDS }, 'PATCH', { description: String(description ?? '') }, etag || undefined);
  }
  async list(timeMin, timeMax, overview = false) {
    const items = [];
    let pageToken;
    do {
      const page = await this.call('', {
        timeMin, timeMax, singleEvents: 'true', orderBy: 'startTime', maxResults: '250',
        ...(!overview && { eventTypes: 'default' }),
        fields: 'nextPageToken,items(' + (overview ? 'id,etag,status,summary,description,start,end,organizer(self),locked,eventType' : FIELDS) + ')', ...(pageToken && { pageToken }),
      });
      items.push(...(page.items || []));
      pageToken = page.nextPageToken;
    } while (pageToken);
    return items;
  }
}
module.exports = { CalendarError, GoogleCalendar, parseClient, connect, SCOPE };
