/** The page-world sniffer for a host name (bundled into hook.js). */
import { sniffer as disney } from './disney/page.ts';
import { sniffer as generic } from './generic/page.ts';
import { HOSTS } from './hosts.ts';
import { sniffer as netflix } from './netflix/page.ts';
import { sniffer as prime } from './prime/page.ts';
import type { Sniffer } from './types.ts';
import { sniffer as youtube } from './youtube/page.ts';

const SNIFFERS: Record<keyof typeof HOSTS, Sniffer> = { prime, netflix, disney, youtube };

export function snifferFor(host: string): Sniffer {
  const id = (Object.keys(HOSTS) as (keyof typeof HOSTS)[]).find((k) => HOSTS[k].test(host));
  return id ? SNIFFERS[id] : generic;
}
