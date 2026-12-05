import { Monitor, Moon, Sun } from 'lucide-react';
import { useTheme } from 'next-themes';
import { cn } from '@/lib/utils';

const themes = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'System', icon: Monitor },
] as const;

export default function ThemeSelector({ compact = false }: { compact?: boolean }) {
  const { theme = 'dark', setTheme } = useTheme();

  return (
    <div className="space-y-2">
      <div className={compact ? 'hidden lg:block' : undefined}>
        <p className="text-sm font-medium">Appearance</p>
        <p className="text-xs text-muted-foreground">Choose a theme or match your device.</p>
      </div>
      <div className="grid grid-cols-3 gap-1 rounded-xl bg-secondary/70 p-1" role="group" aria-label="Colour theme">
        {themes.map(({ value, label, icon: Icon }) => {
          const selected = theme === value;
          return (
            <button
              key={value}
              type="button"
              aria-label={`${label} theme`}
              aria-pressed={selected}
              title={`${label} theme`}
              onClick={() => setTheme(value)}
              className={cn(
                'flex min-w-0 items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-xs font-medium transition-colors',
                selected
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className={compact ? 'hidden lg:inline' : 'inline'}>{label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
