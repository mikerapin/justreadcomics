import React from 'react';
import { redirect } from 'react-router-dom';

import { AdminHome } from '../admin/AdminHome';
import { AdminLogin } from '../admin/AdminLogin';
import { AdminSeries } from '../admin/AdminSeries';
import { AdminTemplate } from '../admin/AdminTemplate';
import { ReviewList } from '../admin/ReviewList';
import { VolumeEdit } from '../admin/VolumeEdit';
import { checkAuth } from '../data/auth';
import ErrorPage from '../pages/ErrorPage';
import Home from '../pages/Home';
import PageTemplate from '../pages/PageTemplate';
import { SearchPage } from '../pages/SearchPage';
import { SeriesDetail } from '../pages/SeriesDetail';
import { USER_TOKEN_LOCAL_STORAGE_ID } from '../static/const';

export const siteRouter = [
  {
    path: '/',
    element: <PageTemplate />,
    errorElement: <ErrorPage />,
    children: [
      {
        path: '/',
        element: <Home />
      },
      {
        // /series/:id (2023 links) redirects to /series/:id/:slug once the series loads.
        path: '/series/:id/:slug?',
        element: <SeriesDetail />
      },
      {
        path: '/search',
        element: <SearchPage />
      }
    ]
  },
  {
    path: '/a/login',
    element: <AdminLogin />,
    errorElement: <ErrorPage />
  },
  {
    path: '/admin',
    element: <AdminTemplate />,
    errorElement: <ErrorPage />,
    loader: async () => {
      const state = await checkAuth();
      if (state === 'unreachable') throw new Error("Can't reach the API right now. Try again in a minute.");
      if (state === 'expired') return redirect('/a/login?expired=1');
      return state === 'signed-in' ? window.localStorage.getItem(USER_TOKEN_LOCAL_STORAGE_ID) : null;
    },
    children: [
      {
        path: '/admin',
        element: <AdminHome />
      },
      {
        path: '/admin/series',
        element: <AdminSeries />
      },
      {
        path: '/admin/series/new',
        element: <VolumeEdit />
      },
      {
        path: '/admin/series/:id',
        element: <VolumeEdit />
      },
      {
        path: '/admin/review',
        element: <ReviewList />
      }
    ]
  }
];
