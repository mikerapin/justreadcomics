import React from 'react';
import { redirect } from 'react-router-dom';

import { AdminHome } from '../admin/AdminHome';
import { AdminLogin } from '../admin/AdminLogin';
import { AdminSeries } from '../admin/AdminSeries';
import { AdminSeriesEdit } from '../admin/AdminSeriesEdit';
import { AdminService } from '../admin/AdminService';
import { AdminServiceEdit } from '../admin/AdminServiceEdit';
import { AdminTemplate } from '../admin/AdminTemplate';
import { QueueList } from '../admin/QueueList';
import { QueueView } from '../admin/QueueView';
import { UserSubmissionView } from '../admin/UserSubmissionView';
import { UserSubmissionsList } from '../admin/UserSubmissionsList';
import { checkAuth } from '../data/auth';
import ErrorPage from '../pages/ErrorPage';
import Home from '../pages/Home';
import PageTemplate from '../pages/PageTemplate';
import { SearchPage } from '../pages/SearchPage';
import { SeriesDetail } from '../pages/SeriesDetail';
import { SeriesEditPage } from '../pages/SeriesEditPage';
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
        path: '/series/:id',
        element: <SeriesDetail />
      },
      {
        path: '/search',
        element: <SearchPage />
      },
      {
        path: '/edit/series/:id',
        element: <SeriesEditPage />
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
        element: <AdminSeriesEdit />
      },
      {
        path: '/admin/series/:id',
        element: <AdminSeriesEdit />
      },
      {
        path: '/admin/services',
        element: <AdminService />
      },
      {
        path: '/admin/service/new',
        element: <AdminServiceEdit />
      },
      {
        path: '/admin/service/:id',
        element: <AdminServiceEdit />
      },
      {
        path: '/admin/queue',
        element: <QueueList />
      },
      {
        path: '/admin/queue/:id',
        element: <QueueView />
      },
      {
        path: '/admin/user-submissions',
        element: <UserSubmissionsList />
      },
      {
        path: '/admin/user-submissions/:id',
        element: <UserSubmissionView />
      }
    ]
  }
];
