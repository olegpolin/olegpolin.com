<!-- The top five artists and songs of the past month; nothing at all when Spotify has none. -->
<script lang="ts">
  import { browser } from '$app/env';
  import { Skeleton } from '#lib/components/ui/skeleton/index.ts';
  import { getTop } from '#lib/spotify.remote.ts';
  import type { TopItem } from '#lib/server/spotify.ts';

  // Browser only, so SSR never waits on Spotify.
  const top = browser ? getTop() : null;
</script>

{#snippet list(title: string, items: TopItem[])}
  {#if items.length}
    <div>
      <h2 class="text-2xl font-medium">{title}</h2>
      <ol class="mt-3 border-t">
        {#each items as { name, by, image, url } (url ?? name)}
          <li class="border-b py-2">
            <!-- As tall as a song's two lines, so both lists line up. -->
            <a href={url} target="_blank" rel="noreferrer" class="group/item flex h-12 items-center gap-4">
              {#if image}
                <img
                  src={image}
                  alt=""
                  width="40"
                  height="40"
                  loading="lazy"
                  class="size-10 shrink-0 rounded-md bg-secondary object-cover"
                />
              {:else}
                <span class="size-10 shrink-0 rounded-md bg-secondary"></span>
              {/if}
              <div class="min-w-0">
                <p class="truncate font-medium underline-offset-4 group-hover/item:underline">{name}</p>
                {#if by}
                  <p class="truncate text-muted-foreground">{by}</p>
                {/if}
              </div>
            </a>
          </li>
        {/each}
      </ol>
    </div>
  {/if}
{/snippet}

<!-- `current` is undefined until the query settles, then null when there is nothing to show. -->
{#if top?.current !== null && !top?.error}
  <div class="mx-auto mt-14 grid max-w-170 grid-cols-1 gap-x-8 gap-y-14 md:grid-cols-2">
    {#if top?.current}
      {@render list('Top artists this month', top.current.artists)}
      {@render list('Top songs this month', top.current.songs)}
    {:else}
      <Skeleton class="h-92.5" />
      <Skeleton class="h-92.5" />
    {/if}
  </div>
{/if}
