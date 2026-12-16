import { query } from '$app/server';
import { readNowPlaying, readTop } from '#lib/server/spotify.ts';

/** The current (or last played) Spotify track. */
export const getNowPlaying = query(readNowPlaying);

/** The top artists and songs of the past month. */
export const getTop = query(readTop);
