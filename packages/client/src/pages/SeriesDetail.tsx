import type { VolumeView } from '@justreadcomics/common/dist/catalog';
import { volumeLabel } from '@justreadcomics/common/dist/catalog';
import { useEffect, useState } from 'react';
import { Alert, Badge, Button, Col, Container, Form, Row, Stack } from 'react-bootstrap';
import { Helmet } from 'react-helmet-async';
import { Link, useNavigate, useParams } from 'react-router-dom';

import { Availability } from '../components/Availability';
import { volumePath } from '../components/ResultCard';
import { SeriesImage } from '../components/SeriesImage';
import { ApiError } from '../data/api';
import { getVolume, reportProblem } from '../data/volumes';
import { useAdmin } from '../hooks/admin';

import { LoadingSeries } from './LoadingSeries';

const ReportProblem = ({ id }: { id: string }) => {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [status, setStatus] = useState<string>();
  if (!open) {
    return (
      <Button variant="link" className="px-0" onClick={() => setOpen(true)}>
        Report a problem with this page
      </Button>
    );
  }
  return (
    <Form
      className="mt-2"
      onSubmit={(e) => {
        e.preventDefault();
        reportProblem(id, message).then(
          (res) => (setStatus(res.msg), setMessage('')),
          (err: Error) => setStatus(err.message)
        );
      }}
    >
      <Form.Group controlId="report">
        <Form.Label>What&apos;s wrong or missing?</Form.Label>
        <Form.Control
          as="textarea"
          rows={3}
          maxLength={1000}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
      </Form.Group>
      <Button type="submit" size="sm" className="mt-2" disabled={!message.trim()}>
        Send
      </Button>
      {status && <p className="mt-2">{status}</p>}
    </Form>
  );
};

export const SeriesDetail = () => {
  const { id = '', slug } = useParams();
  const navigate = useNavigate();
  const isAdmin = useAdmin();
  const [volume, setVolume] = useState<VolumeView>();
  const [error, setError] = useState<{ status?: number; message: string }>();

  useEffect(() => {
    let current = true;
    setVolume(undefined);
    setError(undefined);
    getVolume(id).then(
      (v) => current && setVolume(v),
      (err: Error) =>
        current && setError({ status: err instanceof ApiError ? err.status : undefined, message: err.message })
    );
    return () => {
      current = false;
    };
  }, [id]);

  // Old links (/series/:id) and renamed series land on the current slug, without a refetch.
  useEffect(() => {
    // Only once the loaded volume is the one in the URL: right after a link to another series,
    // `volume` is still the previous one.
    if (volume && volume.id === id && slug !== volume.slug) navigate(volumePath(volume), { replace: true });
  }, [volume, id, slug, navigate]);

  if (error) {
    return (
      <Container>
        <Alert variant={error.status === 404 ? 'secondary' : 'danger'}>
          {error.status === 404 ? "We couldn't find that series." : `Couldn't load this series: ${error.message}`}
        </Alert>
      </Container>
    );
  }
  if (!volume) return <LoadingSeries />;

  const label = volumeLabel(volume);
  return (
    <Container>
      <Helmet>
        <title>Where to read {label} | just read comics</title>
      </Helmet>
      <Row>
        <Col xs={12} md={4}>
          <SeriesImage coverUrl={volume.coverUrl} alt={`${label} cover`} />
        </Col>
        <Col xs={12} md={8}>
          <Stack direction="horizontal" className="align-items-start">
            <h1 className="title me-auto">{label}</h1>
            {isAdmin && (
              <Button type="button" onClick={() => navigate(`/admin/series/${volume.id}`)}>
                Edit
              </Button>
            )}
          </Stack>
          {volume.publisher && <p className="text-body-secondary">{volume.publisher}</p>}
          {volume.description && <p>{volume.description}</p>}
          <Availability volume={volume} />
          {volume.credits?.length ? (
            <section className="py-2">
              <h3 className="h5">Creators</h3>
              <Stack direction="horizontal" gap={2} className="flex-wrap">
                {volume.credits.map((credit, index) => (
                  <Badge key={`${credit.name}-${index}`} pill bg="secondary">
                    {credit.name}
                    {credit.role ? ` (${credit.role})` : ''}
                  </Badge>
                ))}
              </Stack>
            </section>
          ) : null}
          {volume.otherVolumes.length > 0 && (
            <section className="py-2">
              <h3 className="h5">Other volumes of {volume.title}</h3>
              <ul>
                {volume.otherVolumes.map((other) => (
                  <li key={other.id}>
                    <Link to={volumePath(other)}>{volumeLabel(other)}</Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <ReportProblem id={volume.id} />
        </Col>
      </Row>
    </Container>
  );
};
