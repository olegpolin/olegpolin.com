<!--
  The live Spotify widget on the About page: the track playing right now, else the last one
  played and how long ago, else an empty state. Every state is a 68 px row so nothing shifts
  between them; only a playing track adds a progress line to its text, making that row taller.
  The top artists and songs of the past month follow below it.
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import { browser } from '$app/env';
  import { Skeleton } from '#lib/components/ui/skeleton/index.ts';
  import TopItems from '#lib/components/top-items.svelte';
  import { getNowPlaying } from '#lib/spotify.remote.ts';
  import { clock, timeAgo } from '#lib/time.ts';
  import type { NowPlaying } from '#lib/server/spotify.ts';

  // Longer than the server's 55 s cache, so each tick gets fresh data. Kept slow because every
  // tick can cost a Spotify call and Development Mode's quota is small.
  const REFRESH_MS = 60_000;

  // Browser only, so SSR never starts or waits on a Spotify poll.
  const nowPlaying = browser ? getNowPlaying() : null;
  // The clock behind "last played 3 minutes ago". Advanced on every tick and on coming back to
  // the tab, so the label keeps up even while refreshes are skipped or fail.
  let now = $state(Date.now());

  // A refresh keeps `current` until a new value arrives, and a failed one only sets `error`, so
  // the card never blanks. While refreshes fail, stop claiming the track is still playing, or
  // saying when it last played: it may be playing still.
  const shown = $derived(
    nowPlaying?.current?.isPlaying && nowPlaying.error
      ? { ...nowPlaying.current, isPlaying: false, playedAt: null }
      : nowPlaying?.current
  );

  function label(track: NowPlaying) {
    if (track.isPlaying) return 'now playing';
    return track.playedAt === null ? 'last played' : `last played ${timeAgo(track.playedAt, now)}`;
  }

  // Where a playing track is now, in ms, extrapolated from the poll that measured it; null for
  // anything not playing. Clamped: the clocks differ, and a track can end before the next poll.
  function elapsed(track: NowPlaying) {
    if (!track.isPlaying || track.progressMs === null || track.playedAt === null) return null;
    if (!track.durationMs) return null;
    return Math.min(Math.max(0, track.progressMs + now - track.playedAt), track.durationMs);
  }

  // Tick every second while a track plays, so the progress line moves between refreshes. Keyed
  // on a boolean, not on `shown`: every refresh is a new object, and must not restart the timer.
  const playing = $derived(shown?.isPlaying === true);
  $effect(() => {
    if (!playing) return;
    const timer = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(timer);
  });

  function refresh() {
    now = Date.now();
    if (nowPlaying && !document.hidden) nowPlaying.refresh().catch(() => {});
  }

  // `onMount` rather than `$effect`: this must run once and never re-run on query state.
  onMount(() => {
    // Coming back to the page reuses the cached query, so catch up instead of showing an old track.
    if (nowPlaying?.ready || nowPlaying?.error) refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    return () => clearInterval(timer);
  });
</script>

<svelte:document onvisibilitychange={refresh} />

{#snippet eyebrow(text: string, live = false)}
  <!-- The text gets its own span: an ellipsis never renders on a flex container's bare text. -->
  <p class="mono flex items-center gap-2 text-label text-muted-foreground">
    {#if live}
      <span class="bars shrink-0" aria-hidden="true"><span></span><span></span><span></span></span>
    {/if}
    <span class="truncate">{text}</span>
  </p>
{/snippet}

{#snippet glyph()}
  <span class="flex size-16 shrink-0 items-center justify-center rounded-md bg-secondary">
    <svg class="size-6 text-muted-foreground" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path
        d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z"
      />
    </svg>
  </span>
{/snippet}

{#snippet card(track: NowPlaying)}
  {const played = $derived(elapsed(track))}
  {#if track.image}
    <img
      src={track.image}
      alt=""
      width="64"
      height="64"
      class="size-16 shrink-0 rounded-md bg-secondary"
    />
  {:else}
    {@render glyph()}
  {/if}
  <!-- Fills the row so the progress bar spans it; the text lines truncate inside. -->
  <div class="min-w-0 flex-1">
    {@render eyebrow(label(track), track.isPlaying)}
    <p class="truncate font-medium underline-offset-4 group-hover/track:underline">{track.title}</p>
    <p class="truncate text-muted-foreground">{track.artists}</p>
    {#if played !== null}
      <!-- Hidden from assistive tech: it changes every second, which would rename the link around it. -->
      <div class="mono flex items-center gap-2 text-label text-muted-foreground" aria-hidden="true">
        <span>{clock(played)}</span>
        <span class="h-0.5 flex-1 bg-secondary">
          <span
            class="block h-full origin-left bg-muted-foreground transition-transform duration-1000 ease-linear motion-reduce:transition-none"
            style:transform="scaleX({played / track.durationMs})"
          ></span>
        </span>
        <span>{clock(track.durationMs)}</span>
      </div>
    {/if}
  </div>
{/snippet}

{#snippet empty(text: string)}
  <div class="flex items-center gap-5">
    {@render glyph()}
    <div>
      {@render eyebrow('spotify')}
      <p class="text-muted-foreground">{text}</p>
    </div>
  </div>
{/snippet}

<section class="px-4 py-16" aria-label="Spotify">
  <div class="mx-auto min-h-17 max-w-170">
    {#if shown?.url}
      <a href={shown.url} target="_blank" rel="noreferrer" class="group/track flex items-center gap-5">
        {@render card(shown)}
      </a>
    {:else if shown}
      <div class="flex items-center gap-5">{@render card(shown)}</div>
    {:else if nowPlaying?.ready || nowPlaying?.error}
      <!-- A failed query with no track to keep reads like an idle one: visitors have no use for
           the cause, and the server log has it. -->
      {@render empty('Nothing playing right now.')}
    {:else}
      <div class="flex items-center gap-5" aria-hidden="true">
        <Skeleton class="size-16 shrink-0" />
        <div class="flex flex-col gap-2">
          <Skeleton class="h-3 w-20" />
          <Skeleton class="h-4 w-48" />
          <Skeleton class="h-4 w-32" />
        </div>
      </div>
    {/if}
  </div>
  <TopItems />
</section>

<style>
  /* Three bouncing bars, 12 px tall, next to "now playing". */
  .bars {
    display: inline-flex;
    align-items: flex-end;
    gap: 2px;
    height: 12px;
  }
  .bars span {
    width: 2px;
    height: 100%;
    transform-origin: bottom;
    background: currentColor;
    animation: bounce 1.1s ease-in-out infinite;
  }
  .bars span:nth-child(2) {
    animation-delay: -0.35s;
  }
  .bars span:nth-child(3) {
    animation-delay: -0.7s;
  }
  @keyframes bounce {
    0%,
    100% {
      transform: scaleY(0.3);
    }
    50% {
      transform: scaleY(1);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .bars span {
      animation: none;
      transform: scaleY(0.6);
    }
  }
</style>
