import { fireEvent, render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import EPGGuide from './EPGGuide';

const { guide } = vi.hoisted(() => ({ guide: vi.fn() }));
vi.mock('@/context/AppContext', () => ({
  useMedia: () => [
    { id: '1', title: 'Sports One', category: 'channel', group: 'Sports', tvgId: 'sports.one' },
    { id: '2', title: 'Sports Two', category: 'channel', group: 'Sports' },
    { id: '3', title: 'News One', category: 'channel', group: 'News' },
    { id: '4', title: 'Local', category: 'channel' },
    { id: '5', title: 'Film', category: 'movie', group: 'Movies' },
  ],
  useAppContext: () => ({ epgPrograms: [{ channel_id: 'SPORTS.ONE' }], parsingEpg: false }),
}));
vi.mock('@/components/AppLayout', () => ({ default: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@/components/VideoPlayer', () => ({ default: () => null }));
vi.mock('@/components/TVGuide', () => ({ default: (props: { channels: { id: string }[] }) => { guide(props); return null; } }));

function Location() {
  return <output data-testid="location">{useLocation().search}</output>;
}
function open(url = '/epg') {
  render(<MemoryRouter initialEntries={[url]}><EPGGuide /><Location /></MemoryRouter>);
}
function ids() {
  return guide.mock.lastCall?.[0].channels.map((channel: { id: string }) => channel.id);
}
afterEach(() => { cleanup(); guide.mockClear(); });

describe('guide channel filters', () => {
  it('filters by provider group and restores all channels without removing other URL parameters', () => {
    open('/epg?source=one');
    fireEvent.click(screen.getByRole('button', { name: 'Sports (2)' }));
    expect(ids()).toEqual(['1', '2']);
    expect(screen.getByTestId('location').textContent).toBe('?source=one&group=Sports');
    fireEvent.click(screen.getByRole('button', { name: 'All (4)' }));
    expect(ids()).toEqual(['1', '2', '3', '4']);
    expect(screen.getByTestId('location').textContent).toBe('?source=one');
  });
  it('combines the selected group with search and EPG-only matching', () => {
    open('/epg?group=Sports');
    fireEvent.change(screen.getByPlaceholderText('Filter channels...'), { target: { value: 'SPORTS' } });
    fireEvent.click(screen.getByRole('button', { name: 'EPG only' }));
    expect(ids()).toEqual(['1']);
    fireEvent.click(screen.getByRole('button', { name: 'EPG only' }));
    expect(ids()).toEqual(['1', '2']);
  });
  it('includes ungrouped channels and safely handles obsolete saved groups', () => {
    open('/epg?group=Removed');
    expect(ids()).toEqual(['1', '2', '3', '4']);
    fireEvent.click(screen.getByRole('button', { name: 'Uncategorized (1)' }));
    expect(ids()).toEqual(['4']);
  });
});