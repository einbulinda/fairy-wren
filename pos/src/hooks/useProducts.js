import { useEffect, useState, useCallback } from "react";
import { ProductsService } from "@/services/products.service";
import { useAppStore } from "@/store/app.store";

/**
 * Hook to fetch and cache products
 * Uses Zustand store for caching unfiltered product catalog
 * @param {Object} params - Filter parameters
 * @returns {Object} { products, loading, refetch }
 */
export const useProducts = (params = {}) => {
  const hasFilters = Object.keys(params).length > 0;
  // Stable key for the filters (callers pass a new object each render).
  const paramsKey = JSON.stringify(params);

  const cachedProducts = useAppStore((s) => s.productCatalog);
  const catalogLoaded = useAppStore((s) => s.productCatalogLoaded);
  const setProductCatalog = useAppStore((s) => s.setProductCatalog);

  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);

  const fetchProducts = useCallback(() => {
    setLoading(true);
    ProductsService.list(JSON.parse(paramsKey))
      .then(({ data }) => {
        setProducts(data);
        if (!hasFilters) {
          setProductCatalog(data);
        }
      })
      .finally(() => setLoading(false));
  }, [paramsKey, hasFilters, setProductCatalog]);

  useEffect(() => {
    // Case 1: No filters + cache exists - use cached data
    if (!hasFilters && catalogLoaded) {
      setProducts(cachedProducts);
      setLoading(false);
      return;
    }

    // Case 2: Fetch from server
    fetchProducts();
    // Re-run only when the filters change (cache reads are deliberate snapshots).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paramsKey]);

  return { products, loading, refetch: fetchProducts };
};
