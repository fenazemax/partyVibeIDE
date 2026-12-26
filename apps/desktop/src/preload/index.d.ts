import type { PartyVibeAPI } from './index';

declare global {
  interface Window {
    partyvibe: PartyVibeAPI;
  }
}

export {};
