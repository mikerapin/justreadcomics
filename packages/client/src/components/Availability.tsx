import type { AvailabilityView, Terms, VolumeView } from '@justreadcomics/common/dist/catalog';
import { Badge } from 'react-bootstrap';

import { ServiceLogo } from './ServiceLogo';

const GROUPS: { terms: Terms; label: string }[] = [
  { terms: 'free', label: 'Free' },
  { terms: 'subscription', label: 'With a subscription' },
  { terms: 'library', label: 'Borrow from a library' },
  { terms: 'purchase', label: 'Buy' }
];

const coverageText = (entry: AvailabilityView) => {
  if (entry.coverage === 'full') return 'All issues';
  if (entry.issuesAvailable && entry.issuesTotal) return `${entry.issuesAvailable} of ${entry.issuesTotal} issues`;
  if (entry.issuesAvailable) return `${entry.issuesAvailable} issues`;
  return 'Some or all issues';
};

/** Where a volume can be read, grouped by terms. Only entries a check has confirmed reach here. */
export const Availability = ({ volume }: { volume: VolumeView }) => {
  if (!volume.availability.length) {
    return (
      <section className="py-3">
        <h3 className="h5">Where to read</h3>
        <p className="text-body-secondary">We haven&apos;t confirmed this series on any service yet.</p>
        {volume.publisherPage && (
          <a href={volume.publisherPage.url} target="_blank" rel="noreferrer">
            Publisher&apos;s page
          </a>
        )}
      </section>
    );
  }
  return (
    <section className="py-3">
      <h3 className="h5">Where to read</h3>
      {GROUPS.map(({ terms, label }) => {
        const entries = volume.availability.filter((entry) => entry.terms.includes(terms));
        if (!entries.length) return null;
        return (
          <div key={terms} className="border-top py-2">
            <h4 className="h6">{label}</h4>
            <ul className="list-unstyled d-flex flex-wrap gap-3 mb-0">
              {entries.map((entry) => (
                <li key={entry.service.slug}>
                  <a href={entry.url} target="_blank" rel="noreferrer" className="d-flex align-items-center gap-2">
                    <ServiceLogo service={entry.service} />
                    <span>{entry.service.name}</span>
                  </a>
                  <Badge bg={entry.coverage === 'partial' ? 'warning' : 'secondary'} text="dark" className="ms-1">
                    {coverageText(entry)}
                  </Badge>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  );
};
