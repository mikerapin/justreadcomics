import type { VolumeSummary } from '@justreadcomics/common/dist/catalog';
import { useEffect, useState } from 'react';

import { searchVolumes } from '../data/volumes';

// Search-as-you-type: waits 400 ms after the last keystroke and ignores answers to older queries.
export const useSearch = () => {
  const [searchTerm, setSearchTerm] = useState('');
  const [searchResults, setSearchResults] = useState<VolumeSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (searchTerm.trim().length < 2) {
      setSearchResults([]);
      setLoading(false);
      setError(undefined);
      return;
    }
    let current = true;
    setLoading(true);
    const timer = setTimeout(() => {
      searchVolumes(searchTerm)
        .then(
          (page) => current && (setSearchResults(page.data.slice(0, 8)), setError(undefined)),
          (err: Error) => current && setError(err.message)
        )
        .finally(() => current && setLoading(false));
    }, 400);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [searchTerm]);

  return { loading, error, searchTerm, setSearchTerm, searchResults };
};
