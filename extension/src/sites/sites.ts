/** The content-script site adapter for a host name (bundled into content.js). */
import { site as disney } from './disney/content.ts';
import { site as generic } from './generic/content.ts';
import { HOSTS } from './hosts.ts';
import { site as netflix } from './netflix/content.ts';
import { site as prime } from './prime/content.ts';
import type { Site } from './types.ts';
import { site as youtube } from './youtube/content.ts';

const SITES: Record<keyof typeof HOSTS, Site> = { prime, netflix, disney, youtube };

export function siteFor(host: string): Site {
  const id = (Object.keys(HOSTS) as (keyof typeof HOSTS)[]).find((k) => HOSTS[k].test(host));
  return id ? SITES[id] : generic;
}
