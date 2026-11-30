import { useState, useEffect } from "react";
import { inventoryService } from "../../services/inventory.service";

export const useInventoryReports = () => {
  const [loading, setLoading] = useState(false);

  const stockTakeReports = async (params) => {
    setLoading(true);
    const data = await inventoryService.stockTakeReports(params);
    setLoading(false);
    return data;
  };

  return {
    stockTakeReports,
    loading,
  };
};

export const useStockTakeReports = (params = {}) => {
  const [data, setData] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const key = JSON.stringify(params);

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    inventoryService
      .stockTakeReports(params)
      .then((res) => { if (!cancelled) setData(res?.data || []); })
      .catch(() => { if (!cancelled) setData([]); })
      .finally(() => { if (!cancelled) setIsLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return { data, isLoading };
};

export const useMyReceipts = (params = {}) => {
  const [data, setData] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const key = JSON.stringify(params);

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    inventoryService
      .getMyReceipts(params)
      .then((res) => { if (!cancelled) setData(res?.data || []); })
      .catch(() => { if (!cancelled) setData([]); })
      .finally(() => { if (!cancelled) setIsLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return { data, isLoading };
};

export const useReceiptDetail = (id) => {
  // Result is kept with the id it belongs to; "loading" = no result for this id yet.
  const [result, setResult] = useState({ id: null, data: null, isError: false });

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    inventoryService
      .getReceiptDetail(id)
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

export const useStockTakeDetail = (id) => {
  // Result is kept with the id it belongs to; "loading" = no result for this id yet.
  const [result, setResult] = useState({ id: null, data: null, isError: false });

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    inventoryService
      .getStockTakeDetail(id)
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
