import type { VolumeSummary } from '@justreadcomics/common/dist/catalog';
import { useEffect, useState } from 'react';
import { Col, Container, Row } from 'react-bootstrap';
import { Helmet } from 'react-helmet-async';

import { ResultCard } from '../components/ResultCard';
import { PlaceholderResultCard } from '../components/placeholders/PlaceholderResultCard';
import { getFeaturedVolumes } from '../data/volumes';

const Home = () => {
  const [featured, setFeatured] = useState<VolumeSummary[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    getFeaturedVolumes().then(
      (page) => setFeatured(page.data),
      (err: Error) => {
        console.error('Loading featured series failed', err);
        setFailed(true);
      }
    );
  }, []);

  return (
    <main>
      <Helmet>
        <title>just read comics</title>
      </Helmet>
      <Container className="py-5 text-center">
        <Row className="py-lg-5">
          <Col className="col-lg-6 col-md-8 mx-auto">
            <h1 className="fw-light">just read comics</h1>
            <p className="lead text-body-secondary">Find where to read the comics you want.</p>
          </Col>
        </Row>
      </Container>
      {failed && <p className="text-center text-body-secondary">Couldn&apos;t load featured series right now.</p>}
      {!failed && (
        <div className="album py-5 bg-body-tertiary">
          <Container>
            <Row className="row-cols-1 row-cols-sm-2 row-cols-md-3 g-3">
              {featured
                ? featured.map((volume) => <ResultCard key={volume.id} volume={volume} />)
                : [0, 1, 2].map((i) => <PlaceholderResultCard key={i} />)}
            </Row>
          </Container>
        </div>
      )}
    </main>
  );
};
export default Home;
