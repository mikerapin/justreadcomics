import type { VolumeSummary } from '@justreadcomics/common/dist/catalog';
import { getService, volumeLabel } from '@justreadcomics/common/dist/catalog';
import { Card, Col, Stack } from 'react-bootstrap';
import { Link } from 'react-router-dom';

import { SeriesImage } from './SeriesImage';
import { ServiceLogo } from './ServiceLogo';

export const volumePath = (volume: Pick<VolumeSummary, 'id' | 'slug'>) => `/series/${volume.id}/${volume.slug}`;

export const ResultCard = ({ volume }: { volume: VolumeSummary }) => (
  <Col>
    <Card className="shadow-sm h-100">
      <Link to={volumePath(volume)} className="d-flex align-items-center overflow-hidden" style={{ height: 420 }}>
        <SeriesImage coverUrl={volume.coverUrl} alt={volumeLabel(volume)} className="card-img-top" />
      </Link>
      <Card.Body>
        <Card.Title as="h2" className="h6">
          <Link to={volumePath(volume)}>{volumeLabel(volume)}</Link>
        </Card.Title>
        <Stack direction="horizontal" gap={1} className="flex-wrap">
          {volume.services.map((slug) => (
            <ServiceLogo key={slug} service={getService(slug)} size="xs" />
          ))}
        </Stack>
      </Card.Body>
    </Card>
  </Col>
);
