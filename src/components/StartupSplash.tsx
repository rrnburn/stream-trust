import { Play } from 'lucide-react';

export default function StartupSplash() {
  return (
    <div className="startup-splash fixed inset-0 z-[100] flex min-h-[100dvh] flex-col items-center justify-center bg-background text-foreground" role="status" aria-live="polite" aria-label="Starting StreamVault">
      <div className="startup-brand flex max-w-full flex-col items-center gap-6 px-6">
        <div className="flex h-16 w-16 items-center justify-center rounded-lg bg-primary text-primary-foreground">
          <Play className="h-8 w-8 fill-current" aria-hidden="true" />
        </div>
        <h1 className="font-display text-3xl font-bold sm:text-4xl">StreamVault</h1>
        <div className="relative mt-3 h-0.5 w-32 overflow-hidden bg-muted" aria-hidden="true">
          <div className="startup-progress absolute inset-y-0 left-0 w-1/2 bg-primary" />
        </div>
        <span className="text-xs font-medium text-muted-foreground">Loading your library…</span>
      </div>
    </div>
  );
}