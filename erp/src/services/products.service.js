import api from "@/api";

export const fetchProducts = async (params = {}) => {
  const { data } = await api.get("/products", { params });
  return data.data ?? data;
};

export const fetchProduct = async (id) => {
  const { data } = await api.get(`/products/${id}`);
  return data.data ?? data;
};

export const createProduct = async (payload) => {
  const { data } = await api.post("/products", payload);
  return data.data;
};

export const updateProduct = async ({ id, ...payload }) => {
  const { data } = await api.put(`/products/${id}`, payload);
  return data.data;
};

export const updateProductStatus = async ({ id, status }) => {
  const { data } = await api.patch(`/products/${id}/status`, { status });
  return data.data;
};

export const fetchProductPurchaseHistory = async (id, params = {}) => {
  const { data } = await api.get(`/products/${id}/purchases`, { params });
  return data.data ?? data;
};

export const fetchProductSalesHistory = async (id, params = {}) => {
  const { data } = await api.get(`/products/${id}/sales`, { params });
  return data.data ?? data;
};

export const fetchProductInsights = async (id, params = {}) => {
  const { data } = await api.get(`/products/${id}/insights`, { params });
  return data.data ?? data;
};

export const fetchProductStatement = async (id, params = {}) => {
  const { data } = await api.get(`/products/${id}/statement`, { params });
  return data.data ?? data;
};

export const uploadProductImage = async (productId, file) => {
  const fd = new FormData();
  fd.append("image", file);
  // multipart header required: with the client's default JSON header axios
  // would serialise the FormData to JSON and drop the file.
  const { data } = await api.post(`/products/${productId}/image`, fd, {
    headers: { "Content-Type": "multipart/form-data" },
  });
  return data.data ?? data;
};

export const removeProductImage = async (productId) => {
  const { data } = await api.delete(`/products/${productId}/image`);
  return data.data ?? data;
};