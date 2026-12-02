import { volumeLabel } from '@justreadcomics/common/dist/catalog';
import { Dropdown } from 'bootstrap';
import React, { ChangeEvent, useEffect, useRef, useState } from 'react';
import { Spinner } from 'react-bootstrap';
import { Form, Link } from 'react-router-dom';

import { useSearch } from '../hooks/search';

import { volumePath } from './ResultCard';
import { SeriesImage } from './SeriesImage';

export const Search = () => {
  const dropdownElementRef = useRef<HTMLDivElement>(null);
  const dropdown = useRef<Dropdown | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const { searchResults, setSearchTerm, loading, error } = useSearch();

  useEffect(() => {
    if (dropdownElementRef.current) {
      dropdown.current = new Dropdown(dropdownElementRef.current, { reference: 'parent' });
    }
  }, [dropdownElementRef]);

  const searchInMenu = (val: string) => {
    if (val.length < 2) {
      closeMenu();
      return;
    }
    setSearchTerm(val);
    dropdown.current?.show();
  };

  const typeToSearch = (e: ChangeEvent<HTMLInputElement>) => {
    if (!dropdownElementRef.current) {
      return;
    }
    const val = e.target.value;
    setSearchTerm(val);
    searchInMenu(val);
  };

  const checkCommand = (e: React.KeyboardEvent) => {
    if (e.code === 'Enter' || e.key === 'Enter' || e.code === 'Escape' || e.key === 'Escape') {
      dropdown.current?.hide();
    }
  };

  const closeMenu = () => {
    dropdown.current?.hide();
  };

  /* Todo: not sure if I like this, so commenting for now */
  // const arrowCheck = (e: React.KeyboardEvent) => {
  //   if (dropdownElementRef.current && e.key === 'ArrowDown') {
  //     console.log('down');
  //     dropdownElementRef.current.querySelector('a')?.focus({ preventScroll: true });
  //   }
  // };

  return (
    <Form className="col-12 col-lg-auto mb-3 mb-lg-0 me-lg-3" role="search" action="/search">
      <div className="btn-group dropdown">
        <input
          ref={searchRef}
          type="search"
          name="s"
          className="form-control dropdown-toggle"
          data-bs-toggle="dropdown"
          data-bs-auto-close="outside"
          placeholder="Search..."
          aria-label="Search"
          onChange={typeToSearch}
          onKeyUp={checkCommand}
          autoComplete="off"
        />
        <div className="dropdown-menu" ref={dropdownElementRef} data-bs-auto-close="outside">
          <h6 className=" dropdown-header">Series</h6>
          {loading && (
            <div className="dropdown-item d-flex g-2 align-items-center">
              <Spinner />
            </div>
          )}
          {error && <div className="dropdown-item-text text-danger">{error}</div>}
          {searchResults.map((volume) => {
            return (
              <Link key={volume.id} to={volumePath(volume)} className="dropdown-item" onClick={closeMenu}>
                <div className="d-flex g-2 align-items-center">
                  <div
                    className="d-flex align-items-center"
                    style={{ marginRight: 10, minWidth: 48, maxHeight: 48, overflow: 'hidden' }}
                  >
                    <SeriesImage coverUrl={volume.coverUrl} style={{ width: 48 }} alt="" />
                  </div>
                  <div className="text-truncate" style={{ maxWidth: 320 }}>
                    {volumeLabel(volume)}
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      </div>
    </Form>
  );
};
