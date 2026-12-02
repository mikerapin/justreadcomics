import React from 'react';
import { Helmet } from 'react-helmet-async';
import { Outlet, useLocation } from 'react-router-dom';

import Footer from '../components/Footer';
import Header from '../components/Header';

import { ComingSoon } from './ComingSoon';

export default function PageTemplate() {
  const location = useLocation();

  const hideSite = import.meta.env.PROD && !location.search.includes('cool_guy_override');

  return (
    <>
      <Helmet>
        <title>just read comics</title>
      </Helmet>
      {hideSite ? (
        <ComingSoon />
      ) : (
        <>
          <Header />
          <div id="content">
            <Outlet />
          </div>
          <Footer />
        </>
      )}
    </>
  );
}
