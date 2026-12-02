import { useEffect, useState } from "react";
import { BillsService } from "@/services/bills.service";

let cache = null;

/** Active POS users a bill can belong to (loaded once per session). */
export const useBillOwners = () => {
  const [owners, setOwners] = useState(cache || []);

  useEffect(() => {
    if (cache) return undefined;
    let alive = true;
    BillsService.owners()
      .then((list) => {
        cache = list || [];
        if (alive) setOwners(cache);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  return owners;
};
