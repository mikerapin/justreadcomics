import type { Page, VolumeSummary } from '@justreadcomics/common/dist/catalog';
import React, { useEffect, useState } from 'react';
import { Alert, Container, Form as BootstrapForm, Row, Stack } from 'react-bootstrap';
import { Helmet } from 'react-helmet-async';
import { Form, useSearchParams } from 'react-router-dom';

import { Pagination } from '../components/Pagination';
import { ResultCard } from '../components/ResultCard';
import { searchVolumes } from '../data/volumes';

export const SearchPage = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const [results, setResults] = useState<Page<VolumeSummary>>();
  const [error, setError] = useState<string>();
  const search = searchParams.get('s') ?? '';
  const page = Math.max(0, Number(searchParams.get('page')) || 0);

  useEffect(() => {
    if (!search) return;
    let current = true;
    searchVolumes(search, page).then(
      (r) => current && (setResults(r), setError(undefined)),
      (err: Error) => current && (setResults(undefined), setError(err.message))
    );
    return () => {
      current = false;
    };
  }, [search, page]);

  const go = (next: { s?: string; page?: number }) =>
    setSearchParams({ s: next.s ?? search, ...(next.page ? { page: String(next.page) } : {}) });

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const input = e.currentTarget.querySelector('#page-search') as HTMLInputElement;
    if (input.value.trim().length >= 2) go({ s: input.value.trim() });
  };

  return (
    <Container>
      <Helmet>
        <title>{search ? `${search} | ` : ''}just read comics</title>
      </Helmet>
      <Form role="search" action="/search" onSubmit={onSubmit}>
        <Stack direction="horizontal" gap={3} className="align-items-center mt-5">
          <h1 className="h2 mb-0">Search</h1>
          <BootstrapForm.Control
            size="lg"
            type="search"
            placeholder="Series title"
            defaultValue={search}
            id="page-search"
            autoComplete="off"
          />
        </Stack>
      </Form>
      {error && (
        <Alert variant="danger" className="mt-3">
          {error}
        </Alert>
      )}
      {results && !results.data.length && <p className="mt-3">No series match &ldquo;{search}&rdquo;.</p>}
      <Row xs={1} sm={2} md={3} className="mt-3 g-3">
        {results?.data.map((volume) => <ResultCard key={volume.id} volume={volume} />)}
      </Row>
      <Pagination
        hasNext={results?.hasMore}
        hasPrev={page > 0}
        nextAction={() => go({ page: page + 1 })}
        prevAction={() => go({ page: page - 1 })}
      />
    </Container>
  );
};
