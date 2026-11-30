import { useState, useEffect } from "react";
import { exchangesService } from "../services/exchanges.service";

export const useAllExchanges = (params = {}) => {
  const [data, setData] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const key = JSON.stringify(params);

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    exchangesService
      .getAllExchanges(params)
      .then((res) => { if (!cancelled) setData(res?.data || []); })
      .catch(() => { if (!cancelled) setData([]); })
      .finally(() => { if (!cancelled) setIsLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return { data, isLoading };
};

export const useExchangeDetail = (id) => {
  // Result is kept with the id it belongs to; "loading" = no result for this id yet.
  const [result, setResult] = useState({ id: null, data: null, isError: false });

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    exchangesService
      .getExchangeDetail(id)
      .then((res) => {
        if (!cancelled) setResult({ id, data: res?.data || null, isError: false });
      })
      .catch(() => {
        if (!cancelled) setResult({ id, data: null, isError: true });
      });
    return () => { cancelled = true; };
  }, [id]);

  const current = result.id === id;
  return { data: current ? result.data : null, isLoading: !current, isError: current && result.isError };
};
