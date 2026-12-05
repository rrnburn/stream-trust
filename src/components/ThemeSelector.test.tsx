import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ThemeProvider } from 'next-themes';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ThemeSelector from './ThemeSelector';

function mockSystemTheme(dark: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query === '(prefers-color-scheme: dark)' ? dark : false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

function renderSelector() {
  return render(
    <ThemeProvider attribute="class" defaultTheme="dark" enableSystem storageKey="streaminstuff-theme">
      <ThemeSelector />
    </ThemeProvider>,
  );
}

describe('theme selector', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = '';
    mockSystemTheme(false);
  });

  it('applies and remembers the selected light theme', async () => {
    renderSelector();
    fireEvent.click(screen.getByRole('button', { name: 'Light theme' }));

    await waitFor(() => expect(localStorage.getItem('streaminstuff-theme')).toBe('light'));
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(screen.getByRole('button', { name: 'Light theme' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Dark theme' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('uses the device preference in system mode', async () => {
    mockSystemTheme(true);
    renderSelector();
    fireEvent.click(screen.getByRole('button', { name: 'System theme' }));

    await waitFor(() => expect(localStorage.getItem('streaminstuff-theme')).toBe('system'));
    await waitFor(() => expect(document.documentElement.classList.contains('dark')).toBe(true));
    expect(screen.getByRole('button', { name: 'System theme' })).toHaveAttribute('aria-pressed', 'true');
  });
});
