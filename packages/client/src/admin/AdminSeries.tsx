import type { Page, VolumeSummary } from '@justreadcomics/common/dist/catalog';
import { getService, volumeLabel } from '@justreadcomics/common/dist/catalog';
import React, { useEffect, useState } from 'react';
import { Alert, Button, Container, Form as BootstrapForm, InputGroup, Stack, Table } from 'react-bootstrap';
import { Form, Link, useSearchParams } from 'react-router-dom';

import { Pagination } from '../components/Pagination';
import { volumePath } from '../components/ResultCard';
import { ServiceLogo } from '../components/ServiceLogo';
import { searchVolumes } from '../data/volumes';

export const AdminSeries = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const [list, setList] = useState<Page<VolumeSummary>>();
  const [error, setError] = useState<string>();
  const search = searchParams.get('s') ?? '';
  const page = Math.max(0, Number(searchParams.get('page')) || 0);

  useEffect(() => {
    let current = true;
    searchVolumes(search, page).then(
      (r) => current && (setList(r), setError(undefined)),
      (err: Error) => current && (setList(undefined), setError(err.message))
    );
    return () => {
      current = false;
    };
  }, [search, page]);

  const go = (s: string, p = 0) => setSearchParams({ ...(s ? { s } : {}), ...(p ? { page: String(p) } : {}) });

  return (
    <Container>
      <Stack direction="horizontal" className="mb-3">
        <h1 className="h3 me-auto">Series</h1>
        <Link to="/admin/series/new" className="btn btn-primary">
          Add a series
        </Link>
      </Stack>
      <Form
        role="search"
        onSubmit={(e: React.FormEvent<HTMLFormElement>) => {
          e.preventDefault();
          go((e.currentTarget.elements.namedItem('search') as HTMLInputElement).value.trim());
        }}
      >
        <InputGroup className="mb-3">
          <BootstrapForm.Control
            name="search"
            type="search"
            defaultValue={search}
            aria-label="Search series"
            autoComplete="off"
          />
          <Button type="submit" variant="secondary">
            Search
          </Button>
        </InputGroup>
      </Form>
      {error && <Alert variant="danger">{error}</Alert>}
      <Table striped responsive hover>
        <thead>
          <tr>
            <th>Series</th>
            <th>Confirmed on</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {list?.data.map((volume) => (
            <tr key={volume.id}>
              <td>
                <Link to={`/admin/series/${volume.id}`}>{volumeLabel(volume)}</Link>
              </td>
              <td>
                {volume.services.map((slug) => (
                  <ServiceLogo key={slug} service={getService(slug)} size="xs" />
                ))}
              </td>
              <td>
                <Link to={volumePath(volume)} className="btn btn-sm btn-outline-secondary">
                  Public page
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
      <Pagination
        hasPrev={page > 0}
        hasNext={list?.hasMore}
        nextAction={() => go(search, page + 1)}
        prevAction={() => go(search, page - 1)}
      />
    </Container>
  );
};
