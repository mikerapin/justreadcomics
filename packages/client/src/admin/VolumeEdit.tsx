import type { VolumeView } from '@justreadcomics/common/dist/catalog';
import React, { FormEvent, useEffect, useState } from 'react';
import { Alert, Button, Col, Container, Form, Row, Stack } from 'react-bootstrap';
import { Link, useNavigate, useParams } from 'react-router-dom';

import { Availability } from '../components/Availability';
import { SeriesImage } from '../components/SeriesImage';
import { createVolume, getVolume, requestCheck, updateVolume, uploadCover, VolumeFields } from '../data/volumes';

const EMPTY: VolumeFields = { title: '', startYear: '', endYear: '', publisher: '', description: '' };

export const VolumeEdit = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const [volume, setVolume] = useState<VolumeView>();
  const [fields, setFields] = useState<VolumeFields>(EMPTY);
  const [cover, setCover] = useState<File>();
  const [message, setMessage] = useState<{ variant: 'success' | 'danger'; text: string }>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setVolume(undefined);
    setFields(EMPTY);
    setMessage(undefined);
    if (!id) return;
    getVolume(id).then(
      (v) => {
        setVolume(v);
        setFields({
          title: v.title,
          startYear: v.startYear ?? '',
          endYear: v.endYear ?? '',
          publisher: v.publisher ?? '',
          description: v.description ?? ''
        });
      },
      (err: Error) => setMessage({ variant: 'danger', text: err.message })
    );
  }, [id]);

  const run = async (action: () => Promise<string | void>) => {
    setBusy(true);
    setMessage(undefined);
    try {
      const text = await action();
      if (text) setMessage({ variant: 'success', text });
    } catch (err) {
      setMessage({ variant: 'danger', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    run(async () => {
      let saved = id ? await updateVolume(id, fields) : await createVolume(fields);
      setVolume(saved);
      // Switch to the edit URL before uploading: if the upload fails, Save retries as an edit
      // instead of creating a second copy.
      if (!id) navigate(`/admin/series/${saved.id}`, { replace: true });
      if (cover) {
        try {
          saved = await uploadCover(saved.id, cover);
        } catch (err) {
          throw new Error(`Details saved, but the cover upload failed: ${(err as Error).message}`);
        }
        setVolume(saved);
        setCover(undefined);
      }
      return 'Saved';
    });
  };

  const set = (key: keyof VolumeFields) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setFields({ ...fields, [key]: e.target.value });

  // Never show the form for an existing series that didn't load: saving it would blank its fields.
  if (id && !volume)
    return <Container>{message ? <Alert variant="danger">{message.text}</Alert> : 'Loading…'}</Container>;

  return (
    <Container>
      <Stack direction="horizontal" className="mb-3">
        <h1 className="h3 me-auto">{id ? `Edit ${volume?.title ?? ''}` : 'New series'}</h1>
        {volume && (
          <Link to={`/series/${volume.id}/${volume.slug}`} className="btn btn-outline-secondary">
            Public page
          </Link>
        )}
      </Stack>
      {message && <Alert variant={message.variant}>{message.text}</Alert>}
      <Row>
        <Col md={8}>
          <Form onSubmit={save}>
            <Form.Group className="mb-3" controlId="title">
              <Form.Label>Title</Form.Label>
              <Form.Control value={fields.title} onChange={set('title')} required />
            </Form.Group>
            <Row>
              <Form.Group as={Col} className="mb-3" controlId="startYear">
                <Form.Label>Start year</Form.Label>
                <Form.Control type="number" value={fields.startYear} onChange={set('startYear')} />
              </Form.Group>
              <Form.Group as={Col} className="mb-3" controlId="endYear">
                <Form.Label>End year</Form.Label>
                <Form.Control type="number" value={fields.endYear} onChange={set('endYear')} />
              </Form.Group>
              <Form.Group as={Col} className="mb-3" controlId="publisher">
                <Form.Label>Publisher</Form.Label>
                <Form.Control value={fields.publisher} onChange={set('publisher')} />
              </Form.Group>
            </Row>
            <Form.Group className="mb-3" controlId="description">
              <Form.Label>Description</Form.Label>
              <Form.Control as="textarea" rows={5} value={fields.description} onChange={set('description')} />
            </Form.Group>
            <Form.Group className="mb-3" controlId="cover">
              <Form.Label>Cover image (JPEG, PNG, or WebP, up to 5 MB)</Form.Label>
              <Form.Control
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={(e) => setCover((e.target as HTMLInputElement).files?.[0])}
              />
            </Form.Group>
            <Stack direction="horizontal" gap={2}>
              <Button type="submit" disabled={busy}>
                Save
              </Button>
              {volume && (
                <Button
                  variant="outline-primary"
                  disabled={busy}
                  onClick={() => run(async () => (await requestCheck(volume.id)).msg)}
                >
                  Check availability now
                </Button>
              )}
            </Stack>
          </Form>
        </Col>
        <Col md={4}>
          {volume && <SeriesImage coverUrl={volume.coverUrl} alt={volume.title} />}
          {volume && <Availability volume={volume} />}
        </Col>
      </Row>
    </Container>
  );
};
