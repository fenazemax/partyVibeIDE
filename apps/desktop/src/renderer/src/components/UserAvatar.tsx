import { useAdeStore } from '../store/adeStore';

interface UserAvatarProps {
  username: string;
  avatarColor: string;
  avatarUrl?: string | null;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  ring?: boolean;
  title?: string;
}

const SIZE_MAP = {
  xs: 'h-5 w-5 text-[10px]',
  sm: 'h-6 w-6 text-[11px]',
  md: 'h-8 w-8 text-[13px]',
  lg: 'h-14 w-14 text-[20px]',
};

export function UserAvatar({
  username,
  avatarColor,
  avatarUrl,
  size = 'sm',
  ring = false,
  title,
}: UserAvatarProps) {
  const serverUrl = useAdeStore((s) => s.party?.serverUrl ?? '');
  const fullUrl =
    avatarUrl && serverUrl
      ? avatarUrl.startsWith('http')
        ? avatarUrl
        : `${serverUrl.replace(/\/+$/, '')}${avatarUrl}`
      : null;

  return (
    <span
      title={title}
      style={{ backgroundColor: avatarColor }}
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold text-white select-none ${
        SIZE_MAP[size]
      } ${ring ? 'ring-2 ring-[var(--bg-canvas)]' : ''}`}
    >
      {fullUrl ? (
        <img src={fullUrl} alt={username} className="h-full w-full object-cover" />
      ) : (
        username.slice(0, 1).toUpperCase()
      )}
    </span>
  );
}
