import { Link } from "react-router";
import { ArrowUpRight, UserX } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { useDepartedDebts } from "@/hooks/useStaffDebts";
import { fmt } from "@/utils/formatters";

/** Owners: bills still owed on staff who have left, linking to Pending Bills. Hidden when none. */
const DepartedStaffDebtCard = () => {
  const { user } = useAuth();
  const { data } = useDepartedDebts(user?.role === "owner");
  if (!data || data.bills === 0) return null;
  return (
    <Link
      to="/debts"
      className="flex items-start gap-3 p-3 bg-red-500/10 border border-red-500/30 rounded-xl hover:bg-red-500/15 transition-colors"
    >
      <UserX size={18} className="text-red-400 mt-0.5 shrink-0" />
      <div className="flex-1">
        <p className="text-sm text-red-300 font-medium">
          {fmt(data.owed)} owed on bills of staff who have left
        </p>
        <p className="text-xs text-surface-400 mt-1">
          {data.bills} bill{data.bills === 1 ? "" : "s"} across {data.staff}{" "}
          former staff. Collect them, or write off what can&apos;t be collected.
        </p>
      </div>
      <span className="flex items-center gap-1 text-xs text-red-300 shrink-0">
        Pending Bills <ArrowUpRight size={12} />
      </span>
    </Link>
  );
};

export default DepartedStaffDebtCard;
