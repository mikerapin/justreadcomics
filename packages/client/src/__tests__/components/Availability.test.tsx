import type { VolumeView } from '@justreadcomics/common/dist/catalog';
import { getService } from '@justreadcomics/common/dist/catalog';
import { render, screen, within } from '@testing-library/react';

import { Availability } from '../../components/Availability';

const volume = (availability: VolumeView['availability'], extra: Partial<VolumeView> = {}): VolumeView => ({
  id: '1',
  title: 'Saga',
  slug: 'saga-2012',
  services: [],
  availability,
  otherVolumes: [],
  ...extra
});

describe('Availability', () => {
  it('groups services by terms and shows partial coverage', () => {
    render(
      <Availability
        volume={volume([
          {
            service: getService('hoopla'),
            terms: ['library'],
            coverage: 'full',
            url: 'https://h.example',
            issuesAvailable: 9,
            issuesTotal: 9
          },
          {
            service: getService('dc-universe-infinite'),
            terms: ['subscription'],
            coverage: 'partial',
            url: 'https://d.example',
            issuesAvailable: 3,
            issuesTotal: 12
          },
          { service: getService('kindle'), terms: ['purchase'], coverage: 'unknown', url: 'https://k.example' }
        ])}
      />
    );
    const subscription = screen.getByRole('heading', { name: 'With a subscription' }).parentElement as HTMLElement;
    expect(within(subscription).getByRole('link', { name: /DC Universe Infinite/ })).toHaveAttribute(
      'href',
      'https://d.example'
    );
    expect(within(subscription).getByText('3 of 12 issues')).toBeInTheDocument();
    expect(screen.getByText('All issues')).toBeInTheDocument();
    expect(screen.getByText('Some or all issues')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Free' })).not.toBeInTheDocument();
  });

  it('says so when nothing is confirmed, and links the publisher page', () => {
    render(
      <Availability volume={volume([], { publisherPage: { url: 'https://www.marvel.com/comics/series/454/x' } })} />
    );
    expect(screen.getByText(/haven.t confirmed this series/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Publisher/ })).toHaveAttribute(
      'href',
      'https://www.marvel.com/comics/series/454/x'
    );
  });
});
