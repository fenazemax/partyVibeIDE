import { Cpu } from 'lucide-react';
import type { AgentType } from '@partyvibe/shared';

interface ProviderIconProps {
  provider: AgentType | string;
  className?: string;
}

/**
 * Monochrome brand icons (currentColor) for AI agent providers.
 * Falls back to a neutral Cpu icon for unknown/custom providers.
 */
export function ProviderIcon({ provider, className = 'h-4 w-4' }: ProviderIconProps) {
  switch (provider) {
    case 'claude':
      // Anthropic / Claude starburst mark
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
          <path d="M11.2 2h1.6l.6 6.7 5-4.5 1.1 1.1-4.5 5 6.7.6v1.6l-6.7.6 4.5 5-1.1 1.1-5-4.5-.6 6.7h-1.6l-.6-6.7-5 4.5-1.1-1.1 4.5-5-6.7-.6v-1.6l6.7-.6-4.5-5 1.1-1.1 5 4.5.6-6.7Z" />
        </svg>
      );

    case 'codex':
      // OpenAI / Codex hexagonal blossom knot
      return (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className={className}
        >
          <path d="M12 3.2a4.3 4.3 0 0 1 3.9 2.5l-3.9 2.25V3.2Z" />
          <path d="M19.6 7.6a4.3 4.3 0 0 1-.2 4.6l-3.9-2.25 4.1-2.35Z" />
          <path d="M19.6 16.4a4.3 4.3 0 0 1-3.9 2.4v-4.5l3.9 2.1Z" />
          <path d="M12 20.8a4.3 4.3 0 0 1-3.9-2.5l3.9-2.25v4.75Z" />
          <path d="M4.4 16.4a4.3 4.3 0 0 1 .2-4.6l3.9 2.25-4.1 2.35Z" />
          <path d="M4.4 7.6a4.3 4.3 0 0 1 3.9-2.4v4.5L4.4 7.6Z" />
          <circle cx="12" cy="12" r="2.2" />
        </svg>
      );

    case 'opencode':
      // OpenCode nested geometric square mark
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
          <rect
            x="3.5"
            y="3.5"
            width="17"
            height="17"
            rx="3"
            stroke="currentColor"
            strokeWidth="2"
          />
          <rect x="8.25" y="8.25" width="7.5" height="7.5" rx="1" fill="currentColor" />
        </svg>
      );

    case 'agy':
      // Antigravity rising delta / orbital arc
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
          <path
            d="M12 3.5 19.5 19h-3.4l-1.6-3.5H9.5L7.9 19H4.5L12 3.5Z"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinejoin="round"
          />
          <path
            d="M3.5 13.8c3.6-2.8 13.4-5.4 17-3.4"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      );

    case 'kimi':
      // Kimi stylized K with crescent spark
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
          <path
            d="M6.5 4.5v15M16.5 4.5 9 12l8 7.5"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="18.2" cy="6.2" r="1.7" fill="currentColor" />
        </svg>
      );

    case 'cursor':
      // Cursor 3D isometric pointer cube
      return (
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
          <path
            d="M12 2.5 20 7v10l-8 4.5L4 17V7l8-4.5Z"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
          <path
            d="M12 2.5v9.5l8-5M12 12l-8-5M12 12v9.5"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
        </svg>
      );

    case 'gemini':
      // Gemini 4-point sparkle star
      return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
          <path d="M12 2c.6 5.2 4.8 9.4 10 10-5.2.6-9.4 4.8-10 10-.6-5.2-4.8-9.4-10-10 5.2-.6 9.4-4.8 10-10Z" />
        </svg>
      );

    default:
      return <Cpu aria-hidden="true" className={className} />;
  }
}
