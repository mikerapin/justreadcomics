import { Container, Stack } from 'react-bootstrap';
import { Link } from 'react-router-dom';

export const AdminHome = () => (
  <Container>
    <h1 className="h3">Admin</h1>
    <Stack gap={2} className="col-md-4">
      <Link to="/admin/review" className="btn btn-primary">
        Review queue
      </Link>
      <Link to="/admin/series" className="btn btn-outline-primary">
        Series
      </Link>
    </Stack>
  </Container>
);
