import { useEffect, useState } from "react";
import { PaymentService } from "@/services/payment.service";

export const usePayments = (params = {}) => {
  // Result kept with the filters it was loaded for; loading = none yet for these.
  const paramsKey = JSON.stringify(params);
  const [result, setResult] = useState({ key: null, payments: [], error: null });

  useEffect(() => {
    let active = true;
    PaymentService.list(JSON.parse(paramsKey))
      .then((data) => {
        if (active) setResult({ key: paramsKey, payments: data, error: null });
      })
      .catch((err) => {
        if (active) setResult((r) => ({ key: paramsKey, payments: r.payments, error: err }));
      });
    return () => {
      active = false;
    };
  }, [paramsKey]);

  const loading = result.key !== paramsKey;
  return { payments: result.payments, loading, error: result.error };

  /**
   * Load bills
   */
  // const loadBills = useCallback(async () => {
  //   setIsLoading(true);
  //   setError(null);

  //   try {
  //     const data = await fetchBills();
  //     setBills(data);
  //   } catch (err) {
  //     console.error("Failed to load bills", err);
  //     setError(err);
  //   } finally {
  //     setIsLoading(false);
  //   }
  // }, []);

  // /**
  //  * Confirm bill (payments → paid)
  //  */
  // const processPayment = async (billId, payload) => {
  //   setIsLoading(true);
  //   setError(null);

  //   try {
  //     await confirmBillApi(billId, payload);

  //     // Optimistic update
  //     setBills((prev) =>
  //       prev.map((bill) =>
  //         bill.id === billId
  //           ? {
  //               ...bill,
  //               status: "completed",
  //               payments: bill.payments?.map((p) => ({
  //                 ...p,
  //                 is_paid: true,
  //               })),
  //             }
  //           : bill,
  //       ),
  //     );
  //   } catch (err) {
  //     console.error("Confirm bill failed", err);
  //     setError(err);
  //     throw err;
  //   } finally {
  //     setIsLoading(false);
  //   }
  // };

  // /**
  //  * Initial load
  //  */
  // useEffect(() => {
  //   loadBills();
  // }, [loadBills]);

  // return {
  //   bills,
  //   isLoading,
  //   error,
  //   reloadBills: loadBills,
  //   processPayment,
  // };
};
