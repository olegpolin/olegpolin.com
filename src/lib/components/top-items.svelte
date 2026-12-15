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
        {#each items as { name, by, url } (url ?? name)}
          <li class="border-b py-3">
            <a href={url} target="_blank" rel="noreferrer" class="group/item block">
              <span class="mr-3 font-medium underline-offset-4 group-hover/item:underline">{name}</span>
              {#if by}
                <span class="inline-block text-muted-foreground">{by}</span>
              {/if}
            </a>
          </li>
        {/each}
      </ol>
    </div>
  {/if}
{/snippet}

<!-- `current` is undefined until the query settles, then null when there is nothing to show. -->
{#if top?.current !== null && !top?.error}
  <div class="mx-auto mt-14 grid max-w-170 gap-x-8 gap-y-14 md:grid-cols-2">
    {#if top?.current}
      {@render list('Top artists this month', top.current.artists)}
      {@render list('Top songs this month', top.current.songs)}
    {:else}
      <Skeleton class="h-72" />
      <Skeleton class="h-72" />
    {/if}
  </div>
{/if}
