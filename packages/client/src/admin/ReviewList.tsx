import type { Page, ReviewItemView } from '@justreadcomics/common/dist/catalog';
import { getService, isServiceSlug } from '@justreadcomics/common/dist/catalog';
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, ButtonGroup, Container, Form, Stack, Table } from 'react-bootstrap';
import { Link } from 'react-router-dom';

import { acceptReviewItem, listReviewItems, rejectReviewItem } from '../data/review';

const KIND_LABELS: Record<ReviewItemView['kind'], string> = {
  new_match: 'Possible match',
  identity: 'Identity',
  user_report: 'Reader report'
};

const describe = (item: ReviewItemView) => {
  if (item.kind === 'user_report') return String(item.proposed.message ?? '');
  const listing = item.proposed.listing as { url?: string; title?: string } | undefined;
  return (
    <>
      {String(item.proposed.foundTitle ?? listing?.title ?? '')}{' '}
      {listing?.url && (
        <a href={listing.url} target="_blank" rel="noreferrer">
          (open)
        </a>
      )}
    </>
  );
};

export const ReviewList = () => {
  const [status, setStatus] = useState<'pending' | 'accepted' | 'rejected'>('pending');
  const [items, setItems] = useState<Page<ReviewItemView>>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<string>();

  const load = useCallback(() => {
    listReviewItems(status).then(
      (page) => (setItems(page), setError(undefined)),
      (err: Error) => (setItems(undefined), setError(err.message))
    );
  }, [status]);
  useEffect(load, [load]);

  const act = async (id: string, action: () => Promise<unknown>) => {
    setError(undefined);
    setBusy(id);
    try {
      await action();
      load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(undefined);
    }
  };

  const reject = (item: ReviewItemView) => {
    const reason = window.prompt('Why is this wrong?');
    if (reason) act(item.id, () => rejectReviewItem(item.id, reason));
  };

  return (
    <Container>
      <Stack direction="horizontal" className="mb-3">
        <h1 className="h3 me-auto">Review queue</h1>
        <Form.Select
          style={{ width: 'auto' }}
          value={status}
          onChange={(e) => setStatus(e.target.value as typeof status)}
        >
          <option value="pending">Pending</option>
          <option value="accepted">Accepted</option>
          <option value="rejected">Rejected</option>
        </Form.Select>
      </Stack>
      {error && <Alert variant="danger">{error}</Alert>}
      {items && !items.data.length && <p>Nothing here.</p>}
      {items?.hasMore && <p>Showing the newest 50. Clear some to see older items.</p>}
      <Table responsive hover>
        <tbody>
          {items?.data.map((item) => (
            <tr key={item.id}>
              <td>{KIND_LABELS[item.kind]}</td>
              <td>{item.service && isServiceSlug(item.service) ? getService(item.service).name : ''}</td>
              <td>{item.volume ? <Link to={`/admin/series/${item.volume.id}`}>{item.volume.title}</Link> : '—'}</td>
              <td>{describe(item)}</td>
              <td>{item.rejectReason}</td>
              <td>
                {item.status === 'pending' && (
                  <ButtonGroup size="sm">
                    <Button disabled={busy === item.id} onClick={() => act(item.id, () => acceptReviewItem(item.id))}>
                      Accept
                    </Button>
                    <Button variant="outline-danger" disabled={busy === item.id} onClick={() => reject(item)}>
                      Reject
                    </Button>
                  </ButtonGroup>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Container>
  );
};
