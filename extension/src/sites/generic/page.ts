// Any other site, page world: not built yet.
import type { Sniffer } from '../types.ts';

export const sniffer: Sniffer = {
  wants: () => false,
  read: () => undefined,
};
