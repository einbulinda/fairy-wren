import api from "@/api";
import normalizeError from "@/utils/errorFormatter";

const BASE_PATH = "/mpesa";

/** Human message from a normalized API error, including the server's detail line. */
export const mpesaErrorMessage = (err, fallback = "M-Pesa request failed") => {
  const message = err?.error?.message || err?.message || fallback;
  const detail = err?.error?.details?.[0];
  return detail ? `${message} (${detail})` : message;
};

export const MpesaService = {
  // GET /mpesa/transactions  (status: open|unallocated|partially_allocated|allocated|all, billId, q, from, to)
  async list(params = {}, config = {}) {
    try {
      const { data } = await api.get(`${BASE_PATH}/transactions`, { params, ...config });
      return data.data;
    } catch (error) {
      throw normalizeError(error, "Error fetching M-Pesa payments.");
    }
  },

  // GET /mpesa/recent → { hours, items, totals, truncated } (last 48 h, masked numbers)
  async recent() {
    try {
      const { data } = await api.get(`${BASE_PATH}/recent`);
      return data.data;
    } catch (error) {
      throw normalizeError(error, "Error fetching recent M-Pesa payments.");
    }
  },

  // GET /mpesa/transactions/:id
  async get(id) {
    try {
      const { data } = await api.get(`${BASE_PATH}/transactions/${id}`);
      return data.data;
    } catch (error) {
      throw normalizeError(error, "Error fetching M-Pesa payment.");
    }
  },

  // GET /mpesa/transactions/:id/suggestions
  async suggestions(id) {
    try {
      const { data } = await api.get(`${BASE_PATH}/transactions/${id}/suggestions`);
      return data.data;
    } catch (error) {
      throw normalizeError(error, "Error fetching bill suggestions.");
    }
  },

  /**
   * POST /mpesa/transactions/:id/allocate
   * @param {string} id
   * @param {{ lines: {type:"bill"|"tip", billId?:string, amount:number}[], depositLabel?: string }} payload
   */
  async allocate(id, payload) {
    try {
      const { data } = await api.post(`${BASE_PATH}/transactions/${id}/allocate`, payload);
      return data.data;
    } catch (error) {
      throw normalizeError(error, "Error matching M-Pesa payment.");
    }
  },

  // GET /mpesa/staff → [{ id, name, role }] (who a tip can be given to)
  async staff() {
    try {
      const { data } = await api.get(`${BASE_PATH}/staff`);
      return data.data;
    } catch (error) {
      throw normalizeError(error, "Error fetching staff.");
    }
  },

  /* ── M-Pesa Express (STK Push) ── */

  // GET /mpesa/stk/config → { enabled, mock, timeoutSeconds, resendCooldownSeconds, maxAmount }
  async stkConfig() {
    try {
      const { data } = await api.get(`${BASE_PATH}/stk/config`);
      return data.data;
    } catch (error) {
      throw normalizeError(error, "Error loading M-Pesa prompt settings.");
    }
  },

  // POST /mpesa/stk { billId, phone, amount } → prompt
  async stkSend(payload) {
    try {
      const { data } = await api.post(`${BASE_PATH}/stk`, payload);
      return data.data;
    } catch (error) {
      throw normalizeError(error, "Error sending M-Pesa prompt.");
    }
  },

  // GET /mpesa/stk/:id
  async stkGet(id) {
    try {
      const { data } = await api.get(`${BASE_PATH}/stk/${id}`);
      return data.data;
    } catch (error) {
      throw normalizeError(error, "Error checking M-Pesa prompt.");
    }
  },

  // GET /mpesa/stk?billId= | ?batchId= → latest prompts, newest first.
  // Pass a bill id, or { batchId } for a batch prompt.
  async stkList(target) {
    try {
      const params = typeof target === "string" ? { billId: target } : target;
      const { data } = await api.get(`${BASE_PATH}/stk`, { params });
      return data.data;
    } catch (error) {
      throw normalizeError(error, "Error loading M-Pesa prompts.");
    }
  },

  // GET /mpesa/stk/saved-phone?billId= | ?batchId= → { phone, masked, source, usedAt } | { phone: null }
  // The customer's last paid prompt number (or profile phone). Masked for users
  // who may not see numbers: send it with { useSavedPhone: true }.
  async stkSavedPhone(target) {
    try {
      const { data } = await api.get(`${BASE_PATH}/stk/saved-phone`, { params: target });
      return data.data;
    } catch (error) {
      throw normalizeError(error, "Error loading the customer's number.");
    }
  },

  // POST /mpesa/stk/batches { billIds } → { id, reference, customerName, payable, bills, prompts }
  // One prompt for several bills of a customer, under a temporary FB… reference.
  async stkCreateBatch(billIds) {
    try {
      const { data } = await api.post(`${BASE_PATH}/stk/batches`, { billIds });
      return data.data;
    } catch (error) {
      throw normalizeError(error, "Error preparing the prompt for these bills.");
    }
  },

  // GET /mpesa/stk/batches/:id
  async stkGetBatch(id) {
    try {
      const { data } = await api.get(`${BASE_PATH}/stk/batches/${id}`);
      return data.data;
    } catch (error) {
      throw normalizeError(error, "Error loading the batch.");
    }
  },

  // POST /mpesa/allocations/:id/reverse
  async reverse(allocationId, reason) {
    try {
      const { data } = await api.post(`${BASE_PATH}/allocations/${allocationId}/reverse`, { reason });
      return data.data;
    } catch (error) {
      throw normalizeError(error, "Error reversing M-Pesa allocation.");
    }
  },
};
