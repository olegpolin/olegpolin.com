/*
  Spotify Web API client for the widget on the About page. Server only.

  It needs SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET and SPOTIFY_REFRESH_TOKEN. The first two
  come from the app at developer.spotify.com/dashboard.
  Development Mode has a small, undocumented quota shared by every app on the account. Going
  over it returns 429 QUOTA_EXCEEDED for hours, so a 429 pauses polling for its Retry-After.
  Refresh tokens expire six months after authorizing, so repeat these steps twice a year,
  or whenever the log shows `invalid_grant`, or a 403 for a scope the token lacks:

  1. In the app's settings, add the redirect URI http://127.0.0.1:8888/callback and save.
  2. Open this URL, signed in as the account to show, and click Agree:
     https://accounts.spotify.com/authorize?client_id=<CLIENT_ID>&response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%3A8888%2Fcallback&scope=user-read-currently-playing%20user-read-recently-played%20user-top-read
     The browser lands on an unreachable 127.0.0.1 page; copy the `code` from its address bar.
  3. Within a minute, exchange it:
     curl -u "<CLIENT_ID>:<CLIENT_SECRET>" -d grant_type=authorization_code -d code=<CODE> -d redirect_uri=http://127.0.0.1:8888/callback https://accounts.spotify.com/api/token
     Keep `refresh_token` from the response; `access_token` expires hourly and is fetched here.
*/
import { error } from '@sveltejs/kit';
import {
  SPOTIFY_CLIENT_ID,
  SPOTIFY_CLIENT_SECRET,
  SPOTIFY_REFRESH_TOKEN
} from '$app/env/private';

export interface NowPlaying {
  isPlaying: boolean;
  title: string;
  artists: string;
  image: string | null;
  /** Null for local files, which Spotify has no page for. */
  url: string | null;
  /**
   * When the track was played, in ms since the epoch: Spotify's `played_at` from history, the poll
   * time for a track seen playing, the pause time for one seen paused. Null when unknown: a paused
   * track with no `timestamp`, or one that was playing when Spotify became unreachable.
   */
  playedAt: number | null;
  /** The track's length in ms. */
  durationMs: number;
  /**
   * How far into the track playback was at `playedAt`, in ms, so the widget can extrapolate the
   * position without polling. Null for a track from history, and when Spotify omits it.
   */
  progressMs: number | null;
}

export interface TopItem {
  name: string;
  /** A song's artists. */
  by?: string;
  image?: string;
  url?: string;
}

interface SpotifyImage {
  url: string;
  width: number | null;
}

interface SpotifyTrack {
  name: string;
  duration_ms: number;
  artists: { name: string }[];
  album: { images: SpotifyImage[] };
  external_urls: { spotify?: string };
}

const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const API_URL = 'https://api.spotify.com/v1/me';
const TIMEOUT_MS = 10_000;
/**
 * How long one result is shared. Just under the widget's 60 s refresh, so one viewer's every
 * tick re-polls while viewers whose ticks are staggered share one poll a minute.
 */
const CACHE_MS = 55_000;
/** How long the last played track is reused before asking Spotify again. */
const RECENT_MS = 5 * 60_000;
/** The least a quota 429 pauses polling, and the pause when Retry-After is missing. */
const QUOTA_PAUSE_MS = 60 * 60_000;
/** The most any Retry-After is trusted for, so a bogus value cannot stall an isolate for good. */
const MAX_PAUSE_MS = 24 * 60 * 60_000;
/** How long the top artists and songs are reused. They cover four weeks, so they change slowly. */
const TOP_MS = 24 * 60 * 60_000;
/** How long to wait after failing to fetch them, the same as for a quota 429. */
const TOP_RETRY_MS = QUOTA_PAUSE_MS;

let token: { value: string; expiresAt: number } | null = null;
let result: { value: NowPlaying | null; at: number } | null = null;
/**
 * The last played track, whether history should still confirm it, and when history was last
 * asked. History may only replace the track with one played after its `playedAt`. The clocks
 * differ by seconds at most, far less than the lag between a play and history listing it, so a
 * poll's own time compares fine with `played_at`.
 */
let recent: NowPlaying | null = null;
let recentUnconfirmed = false;
let recentCheckedAt = 0;
/** No Spotify calls before this time: one cache window after a poll starts, or a 429's pause. */
let nextPollAt = 0;
/** The poll in progress, shared by every request that arrives while it runs. */
let inflight: Promise<NowPlaying | null> | null = null;
let top: { artists: TopItem[]; songs: TopItem[] } | null = null;
let nextTopAt = 0;

function isConfigured() {
  return Boolean(SPOTIFY_CLIENT_ID && SPOTIFY_CLIENT_SECRET && SPOTIFY_REFRESH_TOKEN);
}

async function fetchToken() {
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${btoa(`${SPOTIFY_CLIENT_ID}:${SPOTIFY_CLIENT_SECRET}`)}`,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: SPOTIFY_REFRESH_TOKEN!
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  if (!response.ok) await fail(response, 'token refresh');

  const { access_token, expires_in } = (await response.json()) as {
    access_token: string;
    expires_in: number;
  };
  return { value: access_token, expiresAt: Date.now() + expires_in * 1000 };
}

async function api<T>(path: string): Promise<T | null> {
  if (!token || token.expiresAt < Date.now() + 60_000) token = await fetchToken();
  const response = await fetch(`${API_URL}${path}`, {
    headers: { Authorization: `Bearer ${token.value}` },
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  if (response.status === 204) return null;
  if (response.status === 401) token = null; // revoked early; the next poll gets a fresh one
  if (!response.ok) await fail(response, path);
  return (await response.json()) as T;
}

/** Throws for a failed response, after honouring a 429's Retry-After. */
async function fail(response: Response, what: string): Promise<never> {
  const body = await response.text().catch(() => ''); // a lost body must not lose the pause
  if (response.status === 429) pause(response.headers.get('retry-after'), body);
  throw new Error(`Spotify ${what} failed: ${response.status} ${body}`);
}

/** Stop polling for as long as a 429 says. Retrying during a quota block only prolongs it. */
function pause(retryAfter: string | null, body: string) {
  const seconds = Number(retryAfter); // 0 when missing, NaN when not a number
  let ms = seconds > 0 ? Math.min(seconds * 1000, MAX_PAUSE_MS) : QUOTA_PAUSE_MS;
  // Quota blocks last hours whatever the header says, unlike the 30 s rate-limit window.
  if (body.includes('QUOTA_EXCEEDED')) ms = Math.max(ms, QUOTA_PAUSE_MS);
  nextPollAt = Math.max(nextPollAt, Date.now() + ms); // never shorten a pause already in force
}

/** The URL of the image closest to `width` px wide. */
function pickImage(images: SpotifyImage[], width: number) {
  const distance = (image: SpotifyImage) => Math.abs((image.width ?? 0) - width);
  return [...images].sort((a, b) => distance(a) - distance(b))[0]?.url;
}

function normalise(
  track: SpotifyTrack,
  isPlaying: boolean,
  playedAt: number | null,
  progressMs: number | null = null
): NowPlaying {
  return {
    isPlaying,
    title: track.name,
    artists: track.artists.map((a) => a.name).join(', '),
    // Album art comes as 640/300/64 px; the widget shows it at 64 px, so 300 is plenty.
    image: pickImage(track.album.images, 300) ?? null,
    url: track.external_urls.spotify ?? null,
    playedAt,
    durationMs: track.duration_ms,
    progressMs
  };
}

/** The current track, else the last played one, else null. */
async function fetchNowPlaying(): Promise<NowPlaying | null> {
  const current = await api<{
    timestamp: number;
    progress_ms: number | null;
    is_playing: boolean;
    currently_playing_type: string;
    item: SpotifyTrack | null;
  }>('/player/currently-playing');
  // Ads and podcasts have no track item.
  if (current?.currently_playing_type === 'track' && current.item) {
    // `timestamp` is when playback last changed (play, pause, skip), so it is the pause time of
    // a paused track but could be an hour back for one still playing.
    const now = Date.now();
    const playedAt = current.is_playing ? now : current.timestamp || null;
    const value = normalise(current.item, current.is_playing, playedAt, current.progress_ms ?? null);
    // Remember it as the last played. Once playback stops, history is asked once more in case a
    // shorter track came and went between polls.
    recent = { ...value, isPlaying: false };
    recentUnconfirmed = true;
    return value;
  }

  // The last played track only changes when something plays, so ask for it rarely.
  if (recentUnconfirmed || Date.now() - recentCheckedAt > RECENT_MS) {
    // A failed lookup waits too, but only once there is a track to show in the meantime.
    if (recent) recentCheckedAt = Date.now();
    recentUnconfirmed = false;
    const played = await api<{ items: { track: SpotifyTrack | null; played_at: string }[] }>(
      '/player/recently-played?limit=1'
    );
    recentCheckedAt = Date.now(); // an empty history is an answer too
    const item = played?.items[0];
    if (item?.track) {
      // History lags and omits very short plays, so never move back behind the track held.
      const playedAt = Date.parse(item.played_at);
      if (playedAt > (recent?.playedAt ?? 0)) recent = normalise(item.track, false, playedAt);
    }
  }
  return recent;
}

/**
 * What to serve while Spotify is unavailable: the last known track, no longer claimed to be
 * playing, nor to have last played at any time, since it may be playing still. With no track to
 * show it fails as an expected error, which SvelteKit does not log as a crash; a client then keeps
 * the track it has, if any, else shows its empty state.
 */
function fallback(): NowPlaying {
  const value = result?.value;
  if (!value) error(503, 'Spotify is unavailable');
  return value.isPlaying ? { ...value, isPlaying: false, playedAt: null } : value;
}

/**
 * The track to show, cached for CACHE_MS per isolate. Polls run one at a time and at most once
 * per cache window, whatever their outcome. A failed poll, or a 429 pause, keeps the isolate's
 * last track, if any, but stops claiming it is still playing. State lives in isolate memory, so
 * a fresh isolate during a pause spends one probe and then has nothing to serve until the pause
 * ends; a shared store would be the next step if that matters.
 */
export async function readNowPlaying(): Promise<NowPlaying | null> {
  if (!isConfigured()) return null;
  const now = Date.now();
  if (result && now - result.at < CACHE_MS) return result.value;
  if (inflight) return inflight;
  if (now < nextPollAt) return fallback();

  nextPollAt = now + CACHE_MS;
  inflight = poll(now).finally(() => (inflight = null));
  return inflight;
}

async function poll(at: number): Promise<NowPlaying | null> {
  let value: NowPlaying | null;
  try {
    value = await fetchNowPlaying();
  } catch (cause) {
    // As a string: Workers Logs keeps only the stack frames of a logged Error, not its message.
    console.error(`[spotify] ${cause}`);
    value = fallback();
  }
  result = { value, at }; // dated from the start, so a client's next tick finds it stale
  return value;
}

/**
 * The top five artists and songs of roughly the last four weeks, or null when there are none to
 * show. Kept in isolate memory like the track; a failed fetch keeps the previous lists.
 */
export async function readTop() {
  if (!isConfigured() || Date.now() < nextTopAt) return top;
  nextTopAt = Date.now() + TOP_RETRY_MS; // set first, so requests arriving meanwhile don't fetch too
  try {
    const query = '?time_range=short_term&limit=5';
    const artists = await api<{
      items: { name: string; images: SpotifyImage[]; external_urls: { spotify?: string } }[];
    }>(`/top/artists${query}`);
    const songs = await api<{ items: SpotifyTrack[] }>(`/top/tracks${query}`);
    // Shown at 40 px, so ask for twice that.
    top = {
      artists: (artists?.items ?? []).map((artist) => ({
        name: artist.name,
        image: pickImage(artist.images, 80),
        url: artist.external_urls.spotify
      })),
      songs: (songs?.items ?? []).map((song) => ({
        name: song.name,
        by: song.artists.map((a) => a.name).join(', '),
        image: pickImage(song.album.images, 80),
        url: song.external_urls.spotify
      }))
    };
    nextTopAt = Date.now() + TOP_MS;
  } catch (cause) {
    console.error(`[spotify] ${cause}`);
  }
  return top;
}
