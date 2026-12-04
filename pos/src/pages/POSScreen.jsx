import { useState, useMemo, useEffect, useCallback } from "react";
import { useAuth } from "../hooks/useAuth";
import { useBills } from "../hooks/useBills";
import { useProducts } from "../hooks/useProducts";
import { useCategories } from "../hooks/useCategories";
import { PaymentService } from "@/services/payment.service";
import {
  ShoppingCart,
  Search,
  X,
  Plus,
  Grid as GridIcon,
  AlertTriangle,
  RefreshCw,
  Receipt,
  ChevronUp,
  Flame,
} from "lucide-react";
import LoadingSpinner from "../components/shared/LoadingSpinner";
import {
  calculateBillTotals,
  calculateBillPaymentInfo,
} from "../utils/calculations";
import toast from "react-hot-toast";
import ReceiptModal from "../components/shared/ReceiptModal";
import { BillsService } from "../services/bills.service";
import OpenBillsModal from "../components/bills/OpenBillsModal";
import ProductGrid from "../components/products/ProductGrid";
import QuantityPad from "../components/pos/QuantityPad";
import TransferBillModal from "../components/bills/TransferBillModal";
import { useBillOwners } from "../hooks/useBillOwners";
import { ProductsService } from "../services/products.service";
import PaymentModal from "../components/pos/PaymentModal";
import CurrentBill from "../components/bills/CurrentBill";
import ConfirmPaymentsView from "../components/pos/ConfirmPaymentsView";
import ConfirmModal from "../components/shared/ConfirmModal";
import ExchangeModal from "../components/bills/ExchangeModal";
import CustomerBillsView from "../components/bills/CustomerBillsView";
import { submitBillPayments } from "@/utils/mpesa";
import { mpesaErrorMessage } from "@/services/mpesa.service";
import { formatCurrency, titleCase } from "@/utils/common";

// subView: "sale" | "customer-bills" | "confirm-payments"
const POSScreen = ({ subView = "sale", onSwitchToSale }) => {
  const { user } = useAuth();
  const {
    products,
    loading: productsLoading,
    refetch: refetchProducts,
  } = useProducts({ active: true });
  const { categories, loading: categoriesLoading } = useCategories({
    active: true,
  });
  const {
    bills,
    setBills,
    createBill,
    voidBill,
    addRound: addRoundService,
    exchangeItem: exchangeItemService,
    reload: reloadBills,
    loading: billsLoading,
    error: billsError,
  } = useBills();

  const openBills = useMemo(
    () => bills.filter((b) => b.status === "open"),
    [bills],
  );
  // Open bills older than a week: flagged on the Open Bills tile.
  const [weekAgo] = useState(() => Date.now() - 7 * 24 * 60 * 60 * 1000);
  const oldOpenCount = useMemo(
    () => openBills.filter((b) => new Date(b.created_at).getTime() < weekAgo).length,
    [openBills, weekAgo],
  );
  const confirmPaidBills = useMemo(
    () => bills.filter((b) => b.status === "awaiting_confirmation"),
    [bills],
  );

  const canAccessConfirm = user?.permissions?.includes("approve_payments");

  // POS state
  const [activeBill, setActiveBill] = useState(null);
  const [currentRoundItems, setCurrentRoundItems] = useState([]);
  const [searchTerm, setSearchTerm] = useState("");
  const [debouncedSearchTerm, setDebouncedSearchTerm] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("all");
  // "Top Sellers" category: [{ productId, quantity }] best first, and the window it covers
  const [topSellers, setTopSellers] = useState({ days: 7, items: [] });
  const [qtyPad, setQtyPad] = useState(null); // { product, mode: "add"|"set", inRound, initial }

  // Bill peek/expand sheet state
  const [billSheetExpanded, setBillSheetExpanded] = useState(false);

  // Operation states
  const [addingRound, setAddingRound] = useState(false);
  const [paymentLoading, setPaymentLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  // Modals
  const [showOpenBillsModal, setShowOpenBillsModal] = useState(false);
  const [showNewBillModal, setShowNewBillModal] = useState(false);
  const [newBillCustomerName, setNewBillCustomerName] = useState("");
  // Waiter holding the table (the bill's owner); defaults to me
  const [newBillOwnerId, setNewBillOwnerId] = useState(null);
  const [transferMode, setTransferMode] = useState(null); // null | "request" | "pending"
  const billOwners = useBillOwners();
  const [isCreatingBill, setIsCreatingBill] = useState(false);
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [showReceiptModal, setShowReceiptModal] = useState(false);
  const [showVoidConfirm, setShowVoidConfirm] = useState(false);
  const [showCloseConfirm, setShowCloseConfirm] = useState(false);
  const [showExchangeModal, setShowExchangeModal] = useState(false);
  const [exchangeLoading, setExchangeLoading] = useState(false);

  useEffect(() => {
    if (billsError?.message) toast.error(billsError.message);
  }, [billsError]);

  // Collapse sheet whenever a different bill becomes active
  useEffect(() => {
    setBillSheetExpanded(false);
  }, [activeBill?.id]);

  // Top sellers: loaded once, and again on Refresh. A failure just hides the category.
  const loadTopSellers = useCallback(async () => {
    try {
      const data = await ProductsService.topSellers();
      if (data?.items) setTopSellers(data);
    } catch {
      /* keep what we have */
    }
  }, []);

  useEffect(() => {
    loadTopSellers();
  }, [loadTopSellers]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.all([reloadBills(), refetchProducts(), loadTopSellers()]);
      toast.success("Refreshed");
    } catch {
      toast.error("Failed to refresh");
    } finally {
      setRefreshing(false);
    }
  }, [reloadBills, refetchProducts, loadTopSellers]);

  const getCurrentRoundQuantity = useCallback(
    (productId) => currentRoundItems.find((i) => i.id === productId)?.quantity || 0,
    [currentRoundItems],
  );

  const stockWarnings = useMemo(() => {
    if (!activeBill) return {};
    return currentRoundItems.reduce((warnings, item) => {
      const product = products.find((p) => p.id === item.id);
      if (!product || typeof product.current_stock !== "number") return warnings;
      const qty = getCurrentRoundQuantity(item.id);
      if (qty > product.current_stock) {
        warnings[item.id] = {
          message: `⚠️ Exceeds available stock (${product.current_stock})`,
          severity: "error",
        };
      } else if (product.reorder_level > 0 && product.current_stock <= product.reorder_level) {
        warnings[item.id] = {
          message: `⚠️ Low stock (${product.current_stock} left, ROL: ${product.reorder_level})`,
          severity: "warning",
        };
      }
      return warnings;
    }, {});
  }, [currentRoundItems, activeBill, products, getCurrentRoundQuantity]);

  const topRank = useMemo(
    () => new Map(topSellers.items.map((t, i) => [t.productId, i])),
    [topSellers],
  );

  const filteredProducts = useMemo(() => {
    let filtered = products.filter((p) => !p.track_inventory || p.current_stock > 0);
    if (selectedCategory === "top")
      filtered = filtered
        .filter((p) => topRank.has(p.id))
        .sort((a, b) => topRank.get(a.id) - topRank.get(b.id));
    else if (selectedCategory !== "all")
      filtered = filtered.filter((p) => p.category_id === selectedCategory);
    if (debouncedSearchTerm)
      filtered = filtered.filter((p) =>
        p.name.toLowerCase().includes(debouncedSearchTerm.toLowerCase()),
      );
    return filtered;
  }, [products, selectedCategory, debouncedSearchTerm, topRank]);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearchTerm(searchTerm), 300);
    return () => clearTimeout(timer);
  }, [searchTerm]);

  const handleStartNewBill = () => {
    setNewBillCustomerName("");
    setNewBillOwnerId(user?.id ?? null);
    setShowNewBillModal(true);
  };

  const handleCreateNewBill = useCallback(async () => {
    if (!newBillCustomerName.trim()) {
      toast.error("Please enter customer name");
      return;
    }
    setIsCreatingBill(true);
    try {
      const ownerId = newBillOwnerId || user?.id;
      const newBill = await createBill({ customer_name: newBillCustomerName.trim(), owner_id: ownerId });
      setActiveBill(newBill);
      setCurrentRoundItems([]);
      setShowNewBillModal(false);
      const forOther = ownerId && ownerId !== user?.id;
      toast.success(
        `Bill created for ${titleCase(newBill.customer_name)}${
          forOther ? ` (owner: ${titleCase(newBill.owner_user?.name)})` : ""
        }`,
      );
      await reloadBills();
    } catch (error) {
      toast.error("Failed to create bill");
      console.error(error);
    } finally {
      setIsCreatingBill(false);
    }
  }, [newBillCustomerName, newBillOwnerId, user?.id, createBill, reloadBills]);

  const liveBill = useMemo(() => {
    if (!activeBill) return null;
    const fresh = bills.find((b) => b.id === activeBill.id);
    if (!fresh) return activeBill;
    return {
      ...activeBill,
      owner_id: fresh.owner_id,
      owner_user: fresh.owner_user,
      pending_transfer: fresh.pending_transfer,
      transfer_count: fresh.transfer_count,
      created_by_user: activeBill.created_by_user ?? fresh.created_by_user,
    };
  }, [activeBill, bills]);

  const handleSelectOpenBill = (bill) => {
    setActiveBill(bill);
    setCurrentRoundItems([]);
    setShowOpenBillsModal(false);
    toast.success(`Switched to ${titleCase(bill.customer_name)}'s bill`);
  };

  const handleJumpToBill = useCallback((bill) => {
    setActiveBill(bill);
    setCurrentRoundItems([]);
    onSwitchToSale?.();
    toast.success(`Opened ${titleCase(bill.customer_name)}'s bill`);
  }, [onSwitchToSale]);

  const handleAddProduct = useCallback(
    (product, qty = 1) => {
      if (!activeBill) {
        toast.error("Please start or select an open bill first");
        return;
      }
      if (typeof product.current_stock === "number" && product.current_stock >= 0) {
        const inRound = getCurrentRoundQuantity(product.id);
        if (inRound + qty > product.current_stock) {
          toast.error(
            `Only ${product.current_stock} unit${product.current_stock === 1 ? "" : "s"} of "${product.name}" available.`,
            { duration: 4000 },
          );
          return;
        }
      }
      const existing = currentRoundItems.find((item) => item.id === product.id);
      if (existing) {
        setCurrentRoundItems(
          currentRoundItems.map((item) =>
            item.id === product.id ? { ...item, quantity: item.quantity + qty } : item,
          ),
        );
      } else {
        setCurrentRoundItems([
          ...currentRoundItems,
          { id: product.id, productName: product.name, price: product.price, quantity: qty },
        ]);
      }
    },
    [activeBill, currentRoundItems, getCurrentRoundQuantity],
  );

  const handleUpdateQuantity = useCallback(
    (itemId, delta) => {
      if (delta > 0) {
        const product = products.find((p) => p.id === itemId);
        if (product && typeof product.current_stock === "number" && product.current_stock >= 0) {
          if (getCurrentRoundQuantity(itemId) + delta > product.current_stock) {
            toast.error(
              `Insufficient stock for "${product.name}".\nAvailable: ${product.current_stock}`,
              { duration: 4000 },
            );
            return;
          }
        }
      }
      setCurrentRoundItems((items) =>
        items
          .map((item) =>
            item.id === itemId
              ? { ...item, quantity: Math.max(0, item.quantity + delta) }
              : item,
          )
          .filter((item) => item.quantity > 0),
      );
    },
    [products, getCurrentRoundQuantity],
  );

  // Quick quantity pad: from a product tile (add N) or a round line (set to N).
  const openQtyForProduct = useCallback(
    (product) => {
      if (!activeBill) {
        toast.error("Please start or select an open bill first");
        return;
      }
      setQtyPad({ product, mode: "add", inRound: getCurrentRoundQuantity(product.id) });
    },
    [activeBill, getCurrentRoundQuantity],
  );

  const openQtyForItem = useCallback(
    (item) => {
      const product = products.find((p) => p.id === item.id) || { name: item.productName, price: item.price };
      setQtyPad({ product: { ...product, id: item.id }, mode: "set", inRound: item.quantity, initial: item.quantity });
    },
    [products],
  );

  const confirmQtyPad = useCallback(
    (qty) => {
      if (!qtyPad) return;
      if (qtyPad.mode === "add") handleAddProduct(qtyPad.product, qty);
      else handleUpdateQuantity(qtyPad.product.id, qty - getCurrentRoundQuantity(qtyPad.product.id));
      setQtyPad(null);
    },
    [qtyPad, handleAddProduct, handleUpdateQuantity, getCurrentRoundQuantity],
  );

  const handleRemoveItem = useCallback(
    (itemId) => setCurrentRoundItems((items) => items.filter((item) => item.id !== itemId)),
    [],
  );

  const handleAddRound = useCallback(async () => {
    if (currentRoundItems.length === 0) { toast.error("Add items to the round first"); return; }
    if (!activeBill) { toast.error("No active bill selected"); return; }

    const invalidItem = currentRoundItems.find((item) => {
      const product = products.find((p) => p.id === item.id);
      return product && typeof product.current_stock === "number" && item.quantity > product.current_stock;
    });
    if (invalidItem) {
      const product = products.find((p) => p.id === invalidItem.id);
      toast.error(
        `Cannot add round: "${product.name}" exceeds available stock (${product.current_stock}).`,
        { duration: 5000, icon: <AlertTriangle className="text-yellow-400" /> },
      );
      return;
    }

    setAddingRound(true);
    const optimisticRound = {
      id: `tmp-${crypto.randomUUID()}`,
      created_at: new Date().toISOString(),
      items: currentRoundItems.map((item) => ({
        product_id: item.id, name: item.productName, price: item.price, quantity: item.quantity,
      })),
      optimistic: true,
    };
    const optimisticBill = { ...activeBill, rounds: [...(activeBill.rounds || []), optimisticRound] };
    setActiveBill(optimisticBill);
    setBills((prev) => prev.map((b) => (b.id === activeBill.id ? optimisticBill : b)));
    setCurrentRoundItems([]);

    try {
      const updatedBill = await addRoundService(activeBill.id, { items: currentRoundItems });
      setActiveBill(updatedBill);
      setBills((prev) => prev.map((b) => (b.id === updatedBill.id ? updatedBill : b)));
      toast.success("Round added to bill!", { icon: "✅" });
      setBillSheetExpanded(false);
      await reloadBills();
    } catch (error) {
      const errorMsg = error.response?.data?.message || error.message || "Failed to add round.";
      toast.error(errorMsg, { duration: 5000 });
      setActiveBill(activeBill);
      setBills((prev) => prev.map((b) => (b.id === activeBill.id ? activeBill : b)));
      setCurrentRoundItems(currentRoundItems);
    } finally {
      setAddingRound(false);
    }
  }, [activeBill, currentRoundItems, products, addRoundService, setBills, reloadBills]);

  const handleCloseView = () => {
    if (currentRoundItems.length > 0) { setShowCloseConfirm(true); return; }
    setActiveBill(null);
    setCurrentRoundItems([]);
  };

  const confirmCloseView = () => {
    setShowCloseConfirm(false);
    setActiveBill(null);
    setCurrentRoundItems([]);
  };

  const handleVoidBill = useCallback(() => {
    if (activeBill) setShowVoidConfirm(true);
  }, [activeBill]);

  const confirmVoidBill = useCallback(async () => {
    setShowVoidConfirm(false);
    if (!activeBill) return;
    try {
      await voidBill(activeBill.id);
      toast.success(`Bill for ${titleCase(activeBill.customer_name)} has been voided`);
      await reloadBills();
      setActiveBill(null);
      setCurrentRoundItems([]);
    } catch (error) {
      toast.error("Failed to void bill");
      console.error(error);
    }
  }, [activeBill, reloadBills, voidBill]);

  const handleExchangeItem = useCallback(async (payload) => {
    if (!activeBill) return;
    setExchangeLoading(true);
    try {
      await exchangeItemService(activeBill.id, payload);
      const freshBill = bills.find((b) => b.id === activeBill.id);
      if (freshBill) setActiveBill(freshBill);
      setShowExchangeModal(false);
      toast.success("Item exchanged successfully");
    } catch (error) {
      toast.error(error?.error?.message || error?.message || "Failed to exchange item");
    } finally {
      setExchangeLoading(false);
    }
  }, [activeBill, bills, exchangeItemService]);

  const handleOpenPaymentModal = useCallback(() => {
    if (currentRoundItems.length > 0) { toast.error("Please add current round before payment"); return; }
    if (!activeBill || !activeBill.rounds?.length) { toast.error("Cannot process payment for empty bill"); return; }
    setShowPaymentModal(true);
  }, [activeBill, currentRoundItems.length]);

  // M-Pesa prompt paid: the API already applied it to the bill. Refresh the
  // bill; close the payment modal when nothing is left to pay.
  const handleStkPaid = useCallback(async (prompt) => {
    reloadBills();
    try {
      const fresh = await BillsService.getById(prompt.billId);
      if (!fresh) return;
      const { balanceDue } = calculateBillPaymentInfo(fresh);
      const paid = Number(prompt.paidAmount ?? prompt.amount).toLocaleString();
      if (balanceDue <= 0.01) {
        toast.success(`M-Pesa ${formatCurrency(paid)} received. Bill fully paid.`);
        setShowPaymentModal(false);
        setActiveBill(null);
        setCurrentRoundItems([]);
      } else {
        toast.success(`M-Pesa ${formatCurrency(paid)} received. Remaining ${formatCurrency(balanceDue)}`);
        setActiveBill(fresh);
      }
    } catch {
      toast.error("M-Pesa payment received. Reopen the bill to see the new balance.");
    }
  }, [reloadBills]);

  const handleProcessPayment = async (bill, paymentLines) => {
    setPaymentLoading(true);
    try {
      if (!bill?.id || !bill?.rounds?.length) throw new Error("Invalid bill for payment");
      // M-Pesa lines matched to a KCB notification are confirmed at once;
      // cash / manual lines go through the usual /payments flow.
      const { balanceDue, onlyIpn } = await submitBillPayments(bill, paymentLines);
      if (balanceDue > 0) {
        toast.success(`Partial payment recorded. Remaining: ${formatCurrency(balanceDue)}`);
      } else {
        toast.success(
          canAccessConfirm || onlyIpn ? "Payment processed successfully." : "Payment processed. Awaiting Confirmation.",
        );
      }
      reloadBills();
      setShowPaymentModal(false);
      setActiveBill(null);
      setCurrentRoundItems([]);
    } catch (error) {
      const msg = mpesaErrorMessage(error, "Failed to process payment");
      if (error?.mpesaApplied) {
        toast.error(`M-Pesa payment was applied, but the other payment failed: ${msg}`, { duration: 8000 });
        reloadBills();
        setShowPaymentModal(false);
      } else {
        toast.error(msg);
      }
      console.error(error);
    } finally {
      setPaymentLoading(false);
    }
  };

  const handleConfirmPayment = async (bill) => {
    setPaymentLoading(true);
    try {
      const { data } = await PaymentService.process({ billId: bill.id, payments: [] });
      if (data?.balance_due > 0) {
        toast.success(`Payments confirmed. Remaining: ${formatCurrency(data.balance_due)}`);
      } else {
        toast.success("Payments confirmed and bill completed.");
      }
      reloadBills();
    } catch (error) {
      toast.error(error.response?.data?.message || error.message || "Failed to confirm payment");
      console.error(error);
    } finally {
      setPaymentLoading(false);
    }
  };

  if (productsLoading || categoriesLoading || billsLoading) return <LoadingSpinner />;

  return (
    <div className="h-full flex flex-col">

      {/* ── Action bar (sale view, phones/tablets only; on desktop these are tiles in the left panel) ── */}
      {/* order-last → sticks to the bottom */}
      {subView === "sale" && (
        <div className="lg:hidden shrink-0 order-last bg-gray-900/95 backdrop-blur-md border-t border-purple-500/20">

          {/* ── Mobile: native-style icon tab bar ── */}
          <div className="lg:hidden flex divide-x divide-gray-700/40">
            {/* New Bill */}
            <button
              onClick={handleStartNewBill}
              disabled={isCreatingBill}
              className="flex-1 flex flex-col items-center justify-center gap-1 py-3 active:bg-gray-800/70 transition-colors disabled:opacity-50"
            >
              {isCreatingBill
                ? <div className="w-6 h-6 border-2 border-green-400 border-t-transparent rounded-full animate-spin" />
                : <Plus size={24} className="text-green-400" strokeWidth={2.5} />
              }
              <span className="text-[10px] font-semibold text-green-400 tracking-wide">New Bill</span>
            </button>

            {/* Bills */}
            <button
              onClick={() => setShowOpenBillsModal(true)}
              className="flex-1 flex flex-col items-center justify-center gap-1 py-3 active:bg-gray-800/70 transition-colors"
            >
              <div className="relative">
                <Receipt size={22} className="text-blue-400" />
                {openBills.length > 0 && (
                  <span className="absolute -top-1.5 -right-2 bg-blue-500 text-white text-[9px] font-bold rounded-full min-w-[15px] h-[15px] flex items-center justify-center px-0.5 leading-none">
                    {openBills.length > 99 ? "99+" : openBills.length}
                  </span>
                )}
              </div>
              <span className="text-[10px] font-semibold text-blue-400 tracking-wide">Bills</span>
            </button>

            {/* Refresh */}
            <button
              onClick={handleRefresh}
              disabled={refreshing}
              className="flex-1 flex flex-col items-center justify-center gap-1 py-3 active:bg-gray-800/70 transition-colors disabled:opacity-50"
            >
              <RefreshCw size={22} className={`text-gray-400 ${refreshing ? "animate-spin" : ""}`} />
              <span className="text-[10px] font-semibold text-gray-500 tracking-wide">Refresh</span>
            </button>
          </div>

        </div>
      )}

      {/* ── Main content ── */}
      <div className="flex-1 min-h-0 overflow-hidden">

        {/* Sale view */}
        {subView === "sale" && (
          <div className="h-full flex flex-col lg:flex-row overflow-hidden">
            {/* LEFT: category sidebar (desktop) */}
            <aside className="hidden lg:flex flex-col w-64 xl:w-72 border-r border-purple-500/20 bg-gray-900/20 shrink-0 overflow-hidden">
              {/* Bill tiles */}
              <div className="shrink-0 p-3 grid grid-cols-2 gap-2 border-b border-purple-500/20">
                <button
                  onClick={handleStartNewBill}
                  disabled={isCreatingBill}
                  className="h-24 rounded-xl bg-linear-to-br from-green-600 to-emerald-700 hover:from-green-500 hover:to-emerald-600 active:scale-[0.98] shadow-lg shadow-green-500/20 flex flex-col items-center justify-center gap-1.5 font-bold text-white transition-all disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {isCreatingBill ? (
                    <div className="w-8 h-8 border-[3px] border-white/40 border-t-white rounded-full animate-spin" />
                  ) : (
                    <Plus size={32} strokeWidth={2.5} />
                  )}
                  <span className="text-sm">{isCreatingBill ? "Creating…" : "New Bill"}</span>
                </button>
                <button
                  onClick={() => setShowOpenBillsModal(true)}
                  className="relative h-24 rounded-xl bg-linear-to-br from-blue-600 to-indigo-700 hover:from-blue-500 hover:to-indigo-600 active:scale-[0.98] shadow-lg shadow-blue-500/20 flex flex-col items-center justify-center gap-1.5 font-bold text-white transition-all"
                >
                  <Receipt size={oldOpenCount > 0 ? 22 : 28} />
                  <span className="text-sm leading-tight">Open Bills</span>
                  {oldOpenCount > 0 && (
                    <span
                      className="rounded-md bg-black/25 px-1.5 text-[10px] font-semibold text-white leading-4"
                      title="Open for more than 7 days"
                    >
                      ⚠ {oldOpenCount} over 7 days
                    </span>
                  )}
                  <span className="absolute top-2 right-2 min-w-6 h-6 px-1.5 rounded-full bg-white text-blue-700 text-xs font-extrabold flex items-center justify-center">
                    {openBills.length > 99 ? "99+" : openBills.length}
                  </span>
                </button>
              </div>
              <div className="shrink-0 px-4 py-2.5 border-b border-purple-500/20 flex items-center justify-between">
                <h3 className="text-xs font-semibold text-purple-400 uppercase tracking-wider">
                  Categories
                </h3>
                <button
                  onClick={handleRefresh}
                  disabled={refreshing}
                  title="Refresh products and bills"
                  aria-label="Refresh products and bills"
                  className="p-1.5 rounded-lg text-gray-400 hover:text-white hover:bg-gray-800 transition-colors disabled:opacity-50"
                >
                  <RefreshCw size={15} className={refreshing ? "animate-spin" : ""} />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto p-3 scrollbar-thin scrollbar-thumb-purple-500/20 scrollbar-track-transparent">
                <div className="grid grid-cols-2 gap-2">
                  {topSellers.items.length > 0 && (
                    <button
                      onClick={() => setSelectedCategory("top")}
                      title={`Most sold in the last ${topSellers.days} days`}
                      className={`col-span-2 text-center px-3 py-3 rounded-lg transition-all duration-200 flex items-center justify-center gap-2 font-semibold text-sm ${
                        selectedCategory === "top"
                          ? "bg-linear-to-r from-orange-500 to-amber-500 text-white shadow-lg shadow-orange-500/30"
                          : "bg-orange-500/10 border border-orange-500/40 text-orange-300 hover:text-white hover:bg-orange-500/20"
                      }`}
                    >
                      <Flame size={16} />
                      <span>Top Sellers</span>
                    </button>
                  )}
                  <button
                    onClick={() => setSelectedCategory("all")}
                    className={`col-span-2 text-center px-3 py-3 rounded-lg transition-all duration-200 flex items-center justify-center gap-2 font-medium text-sm ${
                      selectedCategory === "all"
                        ? "bg-linear-to-r from-purple-600 to-pink-600 text-white shadow-lg shadow-purple-500/30"
                        : "bg-gray-800/40 border border-purple-500/20 text-gray-300 hover:text-white hover:bg-gray-800/60"
                    }`}
                  >
                    <GridIcon size={16} />
                    <span>All Products</span>
                  </button>
                  {categories.map((cat) => (
                    <button
                      key={cat.id}
                      onClick={() => setSelectedCategory(cat.id)}
                      className={`text-center px-2 py-3 rounded-lg transition-all duration-200 font-medium text-sm ${
                        selectedCategory === cat.id
                          ? "bg-linear-to-r from-purple-600 to-pink-600 text-white shadow-lg shadow-purple-500/30"
                          : "bg-gray-800/40 border border-purple-500/20 text-gray-300 hover:text-white hover:bg-gray-800/60"
                      }`}
                    >
                      <span className="block truncate">{cat.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            </aside>

            {/* CENTER + MOBILE */}
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden relative">
              {/* Category strip (mobile/tablet) */}
              <div className="lg:hidden shrink-0 border-b border-purple-500/20 bg-gray-900/20 relative">
                {/* Right-edge fade to hint at scrollable content */}
                <div className="pointer-events-none absolute right-0 inset-y-0 w-8 bg-linear-to-l from-gray-900/90 to-transparent z-10" />
                <div
                  className="overflow-x-auto px-3 py-3"
                  style={{ scrollSnapType: "x mandatory", WebkitOverflowScrolling: "touch" }}
                >
                  <div className="flex gap-2 min-w-max">
                    {topSellers.items.length > 0 && (
                      <button
                        onClick={() => setSelectedCategory("top")}
                        style={{ scrollSnapAlign: "start" }}
                        className={`px-4 py-2 rounded-lg whitespace-nowrap transition-all duration-200 text-sm font-semibold flex items-center gap-2 active:scale-95 ${
                          selectedCategory === "top"
                            ? "bg-linear-to-r from-orange-500 to-amber-500 text-white shadow-lg shadow-orange-500/30"
                            : "bg-orange-500/15 text-orange-300"
                        }`}
                      >
                        <Flame size={14} />
                        Top Sellers
                      </button>
                    )}
                    <button
                      onClick={() => setSelectedCategory("all")}
                      style={{ scrollSnapAlign: "start" }}
                      className={`px-4 py-2 rounded-lg whitespace-nowrap transition-all duration-200 text-sm font-medium flex items-center gap-2 active:scale-95 ${
                        selectedCategory === "all"
                          ? "bg-linear-to-r from-purple-600 to-pink-600 text-white shadow-lg shadow-purple-500/30"
                          : "bg-gray-800/60 text-gray-300"
                      }`}
                    >
                      <GridIcon size={14} />
                      All Products
                    </button>
                    {categories.map((cat) => (
                      <button
                        key={cat.id}
                        onClick={() => setSelectedCategory(cat.id)}
                        style={{ scrollSnapAlign: "start" }}
                        className={`px-4 py-2 rounded-lg whitespace-nowrap transition-all duration-200 text-sm font-medium active:scale-95 ${
                          selectedCategory === cat.id
                            ? "bg-linear-to-r from-purple-600 to-pink-600 text-white shadow-lg shadow-purple-500/30"
                            : "bg-gray-800/60 text-gray-300"
                        }`}
                      >
                        {cat.name}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Products: search + grid */}
              <div className="flex-1 min-h-0 flex flex-col overflow-hidden lg:border-r lg:border-purple-500/20">
                <div className="shrink-0 p-4 border-b border-purple-500/20 bg-gray-900/20">
                  <div className="relative">
                    <input
                      type="text"
                      placeholder="Quick search products..."
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") setSearchTerm("");
                        if (e.key === "Enter" && filteredProducts.length > 0)
                          handleAddProduct(filteredProducts[0]);
                      }}
                      className="w-full pl-11 pr-11 py-3 rounded-xl bg-gray-900/60 backdrop-blur-md border-2 border-purple-500/30 text-white placeholder-gray-500 focus:outline-none focus:border-purple-500 focus:ring-2 focus:ring-purple-500/20 transition-all duration-200 text-base"
                      aria-label="Search products"
                    />
                    <Search
                      className="absolute left-4 top-1/2 -translate-y-1/2 text-purple-400"
                      size={20}
                      aria-hidden="true"
                    />
                    {searchTerm && (
                      <button
                        onClick={() => setSearchTerm("")}
                        className="absolute right-4 top-1/2 -translate-y-1/2 text-gray-400 hover:text-white transition-colors"
                        aria-label="Clear search"
                      >
                        <X size={20} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
                <div className="flex-1 overflow-y-auto p-4 scrollbar-thin scrollbar-thumb-purple-500/20 scrollbar-track-transparent">
                  <ProductGrid
                    products={filteredProducts}
                    onProductClick={handleAddProduct}
                    onProductQuantity={openQtyForProduct}
                    disabled={!activeBill}
                  />
                </div>
              </div>

              {/* Mobile bill sheet — peek (64px) or expanded (82%) */}
              {activeBill && (
                <>
                  {billSheetExpanded && (
                    <div
                      className="lg:hidden absolute inset-0 bg-black/50 z-10"
                      onClick={() => setBillSheetExpanded(false)}
                    />
                  )}
                  <div
                    className="lg:hidden absolute inset-x-0 bottom-0 z-20 bg-gray-900 border-t-2 border-purple-500/30 flex flex-col overflow-hidden"
                    style={{
                      height: billSheetExpanded ? "82%" : "64px",
                      transition: "height 0.3s cubic-bezier(0.32, 0.72, 0, 1)",
                    }}
                  >
                    {/* Peek row — always visible */}
                    <div className="shrink-0 h-16 flex items-center relative">
                      {/* Drag pill */}
                      <div className="absolute top-1.5 left-1/2 -translate-x-1/2 w-8 h-1 rounded-full bg-gray-700 pointer-events-none" />

                      {/* Close bill */}
                      <button
                        onClick={handleCloseView}
                        className="w-12 h-full flex items-center justify-center text-gray-500 active:text-white transition-colors shrink-0"
                        aria-label="Close bill"
                      >
                        <X size={18} />
                      </button>

                      {/* Expand/collapse trigger */}
                      <button
                        onClick={() => setBillSheetExpanded((v) => !v)}
                        className="flex-1 h-full flex items-center gap-2.5 pr-3 min-w-0"
                      >
                        <span className="flex-1 min-w-0 text-sm font-semibold text-white text-left truncate">
                          {titleCase(activeBill.customer_name)}
                        </span>
                        {currentRoundItems.length > 0 && (
                          <span className="shrink-0 bg-purple-500 text-white text-[10px] font-bold rounded-full h-5 min-w-5 px-1.5 flex items-center justify-center">
                            {currentRoundItems.length}
                          </span>
                        )}
                        <span className="shrink-0 text-sm font-bold text-pink-400 font-mono">
                          {formatCurrency((
                            (calculateBillTotals(activeBill)?.subtotal ?? 0) +
                            currentRoundItems.reduce((s, i) => s + i.price * i.quantity, 0)
                          ))}
                        </span>
                        <ChevronUp
                          size={16}
                          className={`shrink-0 text-gray-400 transition-transform duration-300 ${
                            billSheetExpanded ? "" : "rotate-180"
                          }`}
                        />
                      </button>
                    </div>

                    {/* Full bill — visible when expanded */}
                    <div className="flex-1 min-h-0 overflow-hidden">
                      <CurrentBill
                        bill={liveBill}
                        onClose={handleCloseView}
                        currentRoundItems={currentRoundItems}
                        onRemoveItem={handleRemoveItem}
                        onUpdateQuantity={handleUpdateQuantity}
                  onEditQuantity={openQtyForItem}
                  onTransfer={setTransferMode}
                        onAddRound={handleAddRound}
                        onOpenPayment={handleOpenPaymentModal}
                        onVoidBill={handleVoidBill}
                        onShowReceipt={() => setShowReceiptModal(true)}
                        onExchangeItem={() => setShowExchangeModal(true)}
                        isAddingRound={addingRound}
                        stockWarnings={stockWarnings}
                      />
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* RIGHT: bill panel (desktop) */}
            <div className="hidden lg:flex lg:flex-col w-96 xl:w-[420px] bg-gray-900/20 shrink-0 overflow-hidden">
              <div className="flex-1 overflow-y-auto">
                <CurrentBill
                  bill={liveBill}
                  onClose={handleCloseView}
                  currentRoundItems={currentRoundItems}
                  onRemoveItem={handleRemoveItem}
                  onUpdateQuantity={handleUpdateQuantity}
                  onEditQuantity={openQtyForItem}
                  onTransfer={setTransferMode}
                  onAddRound={handleAddRound}
                  onOpenPayment={handleOpenPaymentModal}
                  onVoidBill={handleVoidBill}
                  onShowReceipt={() => setShowReceiptModal(true)}
                  onExchangeItem={() => setShowExchangeModal(true)}
                  isAddingRound={addingRound}
                  stockWarnings={stockWarnings}
                />
              </div>
            </div>
          </div>
        )}

        {/* Confirm Payments view */}
        {subView === "confirm-payments" && (
          <div className="p-4 overflow-y-auto h-full">
            <ConfirmPaymentsView
              awaitingConfirmation={confirmPaidBills}
              canAccessConfirm={canAccessConfirm}
              onProcessPayment={handleConfirmPayment}
            />
          </div>
        )}

        {/* Customer Bills view */}
        {subView === "customer-bills" && (
          <CustomerBillsView bills={bills} onJumpToBill={handleJumpToBill} />
        )}
      </div>

      {/* ── Modals ── */}
      {transferMode && liveBill && (
        <TransferBillModal
          key={`${liveBill.id}-${transferMode}`}
          bill={liveBill}
          mode={transferMode === "pending" && liveBill.pending_transfer ? "pending" : "request"}
          onClose={() => setTransferMode(null)}
          onDone={reloadBills}
        />
      )}
      {qtyPad && (
        <QuantityPad
          key={`${qtyPad.product.id}-${qtyPad.mode}`}
          product={qtyPad.product}
          mode={qtyPad.mode}
          inRound={qtyPad.inRound}
          initial={qtyPad.initial}
          onConfirm={confirmQtyPad}
          onClose={() => setQtyPad(null)}
        />
      )}

      {showOpenBillsModal && (
        <OpenBillsModal
          bills={openBills}
          onSelectBill={handleSelectOpenBill}
          onClose={() => setShowOpenBillsModal(false)}
          mineUserId={user?.id}
        />
      )}

      {showPaymentModal && activeBill && (() => {
        const paymentInfo = calculateBillPaymentInfo(activeBill);
        return (
          <PaymentModal
            isOpen={showPaymentModal}
            onClose={() => setShowPaymentModal(false)}
            onSubmitPayments={(lines) => handleProcessPayment(activeBill, lines)}
            billId={activeBill.id}
            customerName={titleCase(activeBill.customer_name)}
            invoiceNumber={activeBill.invoice_number}
            billTotal={paymentInfo.total}
            balanceDue={paymentInfo.balanceDue}
            amountPaid={paymentInfo.amountPaid}
            canAccessConfirm={canAccessConfirm}
            loading={paymentLoading}
            onStkPaid={handleStkPaid}
          />
        );
      })()}

      {showReceiptModal && activeBill && (
        <ReceiptModal bill={liveBill} onClose={() => setShowReceiptModal(false)} />
      )}

      {showExchangeModal && activeBill && (
        <ExchangeModal
          bill={activeBill}
          products={products}
          onExchange={handleExchangeItem}
          onClose={() => setShowExchangeModal(false)}
          loading={exchangeLoading}
        />
      )}

      {showVoidConfirm && activeBill && (
        <ConfirmModal
          title="Void Bill"
          message={`Are you sure you want to void the bill for ${titleCase(activeBill.customer_name)}? This action cannot be undone.`}
          confirmLabel="Void Bill"
          cancelLabel="Cancel"
          variant="danger"
          onConfirm={confirmVoidBill}
          onCancel={() => setShowVoidConfirm(false)}
        />
      )}

      {showCloseConfirm && (
        <ConfirmModal
          title="Discard Round Items?"
          message="You have unsaved items in the current round. Close the bill view without adding them?"
          confirmLabel="Discard & Close"
          cancelLabel="Keep Editing"
          variant="warning"
          onConfirm={confirmCloseView}
          onCancel={() => setShowCloseConfirm(false)}
        />
      )}

      {showNewBillModal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center">
          <div className="bg-gray-900 rounded-2xl border border-purple-500/30 p-6 max-w-sm w-full mx-4 shadow-2xl">
            <h2 className="text-2xl font-bold text-white mb-2">Create New Bill</h2>
            <p className="text-sm text-gray-400 mb-6">Enter customer name or table number</p>
            <div className="space-y-4">
              <input
                type="text"
                placeholder="Customer name or table number"
                value={newBillCustomerName}
                onChange={(e) => setNewBillCustomerName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && newBillCustomerName.trim()) handleCreateNewBill();
                  if (e.key === "Escape") setShowNewBillModal(false);
                }}
                autoFocus
                disabled={isCreatingBill}
                className="w-full px-4 py-3 bg-gray-800/60 border border-purple-500/30 rounded-lg text-white placeholder-gray-500 focus:outline-none focus:border-purple-500 focus:ring-2 focus:ring-purple-500/20 transition-all disabled:opacity-50"
                aria-label="Customer name"
              />
              <label className="block">
                <span className="text-xs text-gray-400">Bill for (waiter holding the table)</span>
                <select
                  value={newBillOwnerId || user?.id || ""}
                  onChange={(e) => setNewBillOwnerId(e.target.value)}
                  disabled={isCreatingBill}
                  className="mt-1 w-full px-3 py-2.5 bg-gray-800/60 border border-purple-500/30 rounded-lg text-white focus:outline-none focus:border-purple-500 disabled:opacity-50"
                  aria-label="Bill owner"
                >
                  {!billOwners.some((o) => o.id === user?.id) && user && (
                    <option value={user.id}>{titleCase(user.name)} (me)</option>
                  )}
                  {billOwners
                    .filter((o) => o.role !== "owner" || o.id === user?.id)
                    .map((o) => (
                    <option key={o.id} value={o.id}>
                      {titleCase(o.name)}
                      {o.id === user?.id ? " (me)" : ""}
                    </option>
                  ))}
                </select>
              </label>
              <div className="flex gap-3">
                <button
                  onClick={() => setShowNewBillModal(false)}
                  disabled={isCreatingBill}
                  className="flex-1 px-4 py-3 bg-gray-800/60 hover:bg-gray-800 border border-gray-700/50 text-gray-300 rounded-lg font-medium transition-all disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  onClick={handleCreateNewBill}
                  disabled={!newBillCustomerName.trim() || isCreatingBill}
                  className={`flex-1 px-4 py-3 rounded-lg font-semibold transition-all flex items-center justify-center gap-2 ${
                    !newBillCustomerName.trim() || isCreatingBill
                      ? "bg-gray-700/50 text-gray-500 cursor-not-allowed"
                      : "bg-linear-to-r from-green-600 to-emerald-600 hover:from-green-700 hover:to-emerald-700 text-white shadow-lg shadow-green-500/30"
                  }`}
                >
                  {isCreatingBill ? (
                    <><div className="w-4 h-4 border-2 border-gray-400 border-t-white rounded-full animate-spin" />Creating...</>
                  ) : (
                    <><Plus size={18} />Create Bill</>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default POSScreen;
