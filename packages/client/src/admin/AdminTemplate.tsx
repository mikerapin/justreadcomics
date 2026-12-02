import React, { Suspense } from 'react';
import { Container } from 'react-bootstrap';
import { Helmet } from 'react-helmet-async';
import { Await, Navigate, Outlet, useLoaderData, useSearchParams } from 'react-router-dom';

import Footer from '../components/Footer';
import { AuthProvider } from '../providers/AuthProvider';

import { AdminHeader } from './AdminHeader';

export const AdminTemplate = () => {
  const [params] = useSearchParams();
  const authPromise = useLoaderData() as string | null;
  return (
    <>
      <Helmet>
        <title>just read comics | admin</title>
      </Helmet>
      <Suspense
        fallback={
          <div className="spinner-border" role="status">
            <span className="visually-hidden">Loading...</span>
          </div>
        }
      >
        <Await resolve={authPromise}>
          {(user) => {
            if (!user) {
              return <Navigate to={'/a/login'} />;
            }
            return (
              <AuthProvider userToken={user}>
                <AdminHeader />
                <div id="content">
                  <Outlet />
                </div>
                <Footer />
                <Container>{params.get('token') && <code>Token: {user.toString()}</code>}</Container>
              </AuthProvider>
            );
          }}
        </Await>
      </Suspense>
    </>
  );
};
