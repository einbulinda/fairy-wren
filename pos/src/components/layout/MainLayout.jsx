import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAuth } from "@/hooks/useAuth";
import { useTheme } from "@/hooks/useTheme";
import {
  User,
  LogOut,
  ShoppingCart,
  ClipboardCheck,
  Receipt,
  Sun,
  Moon,
  BarChart3,
  PackageSearch,
  Users,
  Truck,
  ArrowLeftRight,
  FileCheck,
  Smartphone,
  FolderOpen,
  ChevronDown,
  Package,
  FileBarChart,
  ListChecks,
  X,
  Repeat,
} from "lucide-react";
import toast from "react-hot-toast";
import fwLogo from "/fairy-logo-only.png";
import MpesaInboxModal from "@/components/mpesa/MpesaInbox";
import SwitchUserModal from "./SwitchUserModal";

import POSScreen from "@/pages/POSScreen";
import StockTakeEntry from "../../pages/StockTakeEntry";
import ZReportView from "@/pages/ZReportView";
import WeeklySalesView from "@/pages/WeeklySalesView";
import StockTakeReportsView from "@/pages/StockTakeReportsView";
import ReceiveStockScreen from "@/pages/ReceiveStockScreen";
import MyReceiptsView from "@/pages/MyReceiptsView";
import RecordExchangeScreen from "@/pages/RecordExchangeScreen";
import MpesaPaymentsView from "@/pages/MpesaPaymentsView";
import OpenBillsView from "@/pages/OpenBillsView";
import { canAllocateMpesa } from "@/utils/mpesa";
import { useBills } from "@/hooks/useBills";
import { useMyBillStats } from "@/hooks/useMyBillStats";
import { useMpesaTransactions } from "@/hooks/useMpesaTransactions";
import { formatCurrency, titleCase } from "@/utils/common";

const getStorageKey = (role) => `fw_lastSeen_${role}`;

/* ======================================================
   NAVIGATION MODEL
   One list of groups drives the desktop header menus and the
   phone menu sheet. Each item is a page
   (view + optional POS sub-view) or an action (the M-Pesa
   matching inbox, which opens as a dialog).
   ====================================================== */

/** Groups and the pages this user may open (empty groups dropped). */
function buildNav(user) {
  const perms = user.permissions || [];
  const has = (p) => perms.includes(p);
  const pos = has("pos_access");
  const mpesa = canAllocateMpesa(user);

  const groups = [
    {
      id: "sale",
      label: "Sale",
      icon: ShoppingCart,
      items: [pos && { id: "sale", label: "Sale", icon: ShoppingCart, view: "pos", subView: "sale" }],
    },
    {
      id: "bills",
      label: "Bills",
      icon: ListChecks,
      items: [
        pos && { id: "customer-bills", label: "Customer Bills", icon: Users, view: "pos", subView: "customer-bills" },
        pos && { id: "open-bills", label: "Open Bills", icon: FolderOpen, view: "open-bills" },
        pos && has("approve_payments") && {
          id: "confirm-payments",
          label: "Confirm Payments",
          icon: ClipboardCheck,
          view: "pos",
          subView: "confirm-payments",
          badge: "confirm",
        },
      ],
    },
    {
      id: "mpesa",
      label: "M-Pesa",
      icon: Smartphone,
      items: [
        mpesa && { id: "mpesa-payments", label: "M-Pesa Payments", icon: Smartphone, view: "mpesa-payments" },
        mpesa && { id: "mpesa-match", label: "Match Payments", icon: ListChecks, action: "inbox", badge: "unmatched" },
      ],
    },
    {
      id: "stock",
      label: "Stock",
      icon: Package,
      items: [
        has("stock_take") && { id: "stock-take", label: "Stock Take", icon: ClipboardCheck, view: "stock-take" },
        has("receive_goods") && { id: "receive-stock", label: "Receive Stock", icon: Truck, view: "receive-stock" },
        has("receive_goods") && { id: "my-receipts", label: "My Receipts", icon: FileCheck, view: "my-receipts" },
        has("stocktake_reports") && {
          id: "stocktake-reports",
          label: "Stock Reports",
          icon: PackageSearch,
          view: "stocktake-reports",
        },
        has("manage_exchanges") && {
          id: "exchanges",
          label: "Product Exchanges",
          icon: ArrowLeftRight,
          view: "exchanges",
        },
      ],
    },
    {
      id: "reports",
      label: "Reports",
      icon: FileBarChart,
      items: [
        has("z_report") && { id: "z-report", label: "Z Report", icon: Receipt, view: "z-report" },
        has("weekly_sales") && { id: "weekly-sales", label: "Weekly Sales", icon: BarChart3, view: "weekly-sales" },
      ],
    },
  ];

  return groups
    .map((g) => ({ ...g, items: g.items.filter(Boolean) }))
    .filter((g) => g.items.length > 0);
}

/** Views this user may land on (for restoring the last one seen). */
const allowedViews = (nav) => new Set(nav.flatMap((g) => g.items.map((i) => i.view)).filter(Boolean));

function initialView(user, nav) {
  const saved = localStorage.getItem(getStorageKey(user.role));
  const allowed = allowedViews(nav);
  if (saved && allowed.has(saved)) return saved;
  return nav[0]?.items.find((i) => i.view)?.view ?? "pos";
}

/* ======================================================
   SMALL PIECES
   ====================================================== */

const CountBadge = ({ count, tone = "bg-orange-500", className = "" }) =>
  count > 0 ? (
    <span
      className={`${tone} text-white text-[10px] font-bold rounded-full min-w-4 h-4 px-1 flex items-center justify-center shrink-0 ${className}`}
    >
      {count > 99 ? "99+" : count}
    </span>
  ) : null;

const BADGE_TONE = { confirm: "bg-orange-500", unmatched: "bg-green-500" };

/** Close a popover on outside click or Escape. */
function useDismiss(open, onClose) {
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (ref.current && !ref.current.contains(e.target)) onClose();
    };
    const onKey = (e) => e.key === "Escape" && onClose();
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);
  return ref;
}

/** Desktop header menu: a plain button for a one-page group, else a dropdown. */
const HeaderMenu = ({ group, isActive, badgeFor, onSelect, open, setOpen }) => {
  const close = useCallback(() => setOpen(null), [setOpen]);
  const ref = useDismiss(open, close);
  const active = group.items.some(isActive);
  const total = group.items.reduce((s, i) => s + badgeFor(i), 0);
  const base = `relative flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium whitespace-nowrap transition-colors ${
    active ? "bg-yellow-500/15 text-yellow-400" : "text-gray-300 hover:text-white hover:bg-gray-700/60"
  }`;

  if (group.items.length === 1) {
    const item = group.items[0];
    return (
      <button onClick={() => onSelect(item)} className={base}>
        <item.icon size={16} />
        {item.label === group.label ? group.label : item.label}
        <CountBadge count={badgeFor(item)} tone={BADGE_TONE[item.badge]} />
      </button>
    );
  }

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen(open ? null : group.id)}
        className={base}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <group.icon size={16} />
        {group.label}
        <CountBadge count={total} tone={group.id === "mpesa" ? "bg-green-500" : "bg-orange-500"} />
        <ChevronDown size={14} className={`transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div
          role="menu"
          className="absolute left-0 top-full mt-1.5 min-w-56 bg-gray-800 border border-gray-700 rounded-xl shadow-2xl p-1.5 z-50"
        >
          {group.items.map((item) => (
            <button
              key={item.id}
              role="menuitem"
              onClick={() => {
                close();
                onSelect(item);
              }}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm text-left transition-colors ${
                isActive(item) ? "bg-yellow-500/15 text-yellow-400" : "text-gray-200 hover:bg-gray-700"
              }`}
            >
              <item.icon size={16} className="shrink-0" />
              <span className="flex-1">{item.label}</span>
              <CountBadge count={badgeFor(item)} tone={BADGE_TONE[item.badge]} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

/** My bills figures (used to sit in the header), behind one button. */
const StatsButton = ({ stats, period, setPeriod }) => {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss(open, close);
  if (!stats) return null;
  const tiles = [
    ["My Bills", stats.totalBills, "text-white"],
    ["Closed", formatCurrency(stats.closedValue), "text-green-400"],
    ["Open", formatCurrency(stats.openValue), "text-yellow-400"],
    ["Voided", stats.voidedCount, "text-red-400"],
  ];
  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        className={`p-2 rounded-lg transition-colors ${open ? "bg-gray-600" : "bg-gray-700 hover:bg-gray-600"}`}
        title="My bills"
        aria-label="My bills"
        aria-expanded={open}
      >
        <BarChart3 size={18} className="text-yellow-400" />
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-1.5 w-64 bg-gray-800 border border-gray-700 rounded-xl shadow-2xl p-3 z-50 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-semibold text-white">My bills</p>
            <select
              value={period}
              onChange={(e) => setPeriod(e.target.value)}
              className="bg-gray-900 text-xs text-white border border-gray-600 rounded-lg px-2 py-1 focus:outline-none focus:border-yellow-400/50"
            >
              <option value="today">Today</option>
              <option value="week">This Week</option>
              <option value="month">This Month</option>
            </select>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {tiles.map(([label, value, tone]) => (
              <div key={label} className="bg-gray-900/60 rounded-lg px-2.5 py-2">
                <p className="text-[10px] uppercase text-gray-400 leading-none">{label}</p>
                <p className={`text-sm font-bold mt-1 ${tone}`}>{value}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

/** Phone: sheet listing every page, grouped (opened from the header). */
const NavSheet = ({ title, groups, isActive, badgeFor, onSelect, onClose, user, onSwitchUser }) => (
  <div className="lg:hidden absolute inset-0 z-40 flex flex-col justify-end">
    <div className="absolute inset-0 bg-black/60" onClick={onClose} />
    <div className="relative bg-gray-900 border-t border-gray-700 rounded-t-2xl max-h-[75%] overflow-y-auto p-3 pb-4">
      <div className="flex items-center justify-between px-1 pb-2">
        <p className="text-sm font-semibold text-white">{title}</p>
        <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-gray-800 text-gray-400" aria-label="Close">
          <X size={18} />
        </button>
      </div>
      {groups.map((g) => (
        <div key={g.id} className="mb-2">
          {groups.length > 1 && (
            <p className="px-2 pt-2 pb-1 text-[11px] uppercase tracking-wide text-gray-500">{g.label}</p>
          )}
          {g.items.map((item) => (
            <button
              key={item.id}
              onClick={() => onSelect(item)}
              className={`w-full flex items-center gap-3 px-3 py-3 rounded-lg text-sm font-medium transition-colors ${
                isActive(item) ? "bg-yellow-500/15 text-yellow-400" : "text-gray-200 hover:bg-gray-800"
              }`}
            >
              <item.icon size={18} className="shrink-0" />
              <span className="flex-1 text-left">{item.label}</span>
              <CountBadge count={badgeFor(item)} tone={BADGE_TONE[item.badge]} className="h-5 min-w-5 text-[11px]" />
            </button>
          ))}
        </div>
      ))}
      {user && (
        <button
          onClick={onSwitchUser}
          className="mt-2 w-full flex items-center gap-2 px-3 py-3 bg-gray-800/60 hover:bg-gray-800 rounded-lg text-left"
        >
          <User size={15} className="text-yellow-400 shrink-0" />
          <span className="text-sm font-semibold truncate">{titleCase(user.name)}</span>
          <span className="text-[10px] text-gray-400 uppercase">{user.role}</span>
          <span className="ml-auto flex items-center gap-1 text-xs font-semibold text-yellow-400">
            <Repeat size={14} /> Switch user
          </span>
        </button>
      )}
    </div>
  </div>
);

/* ======================================================
   LAYOUT
   ====================================================== */

const MainLayout = () => {
  const { user, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();

  const nav = useMemo(() => buildNav(user), [user]);
  const [currentView, setCurrentView] = useState(() => initialView(user, nav));
  const [posSubView, setPosSubView] = useState("sale");
  const [openMenu, setOpenMenu] = useState(null); // desktop dropdown id
  const [sheetOpen, setSheetOpen] = useState(false); // phone: all pages
  const [inboxOpen, setInboxOpen] = useState(false);
  const [switchOpen, setSwitchOpen] = useState(false);

  const { bills: openBills } = useBills({ active: true });
  const { stats, period, setPeriod } = useMyBillStats();
  const mpesaAllowed = canAllocateMpesa(user);
  const { items: unmatched } = useMpesaTransactions({ enabled: mpesaAllowed });

  useEffect(() => {
    if (currentView) localStorage.setItem(getStorageKey(user.role), currentView);
  }, [currentView, user.role]);

  const counts = useMemo(
    () => ({
      confirm: (user.permissions || []).includes("approve_payments")
        ? openBills.filter((b) => b.status === "awaiting_confirmation").length
        : 0,
      unmatched: mpesaAllowed ? unmatched.length : 0,
    }),
    [user.permissions, openBills, mpesaAllowed, unmatched],
  );
  const badgeFor = useCallback((item) => (item.badge ? counts[item.badge] || 0 : 0), [counts]);

  const isActive = useCallback(
    (item) =>
      item.action
        ? item.action === "inbox" && inboxOpen
        : item.subView
          ? currentView === item.view && posSubView === item.subView
          : currentView === item.view,
    [currentView, posSubView, inboxOpen],
  );

  const select = useCallback((item) => {
    setSheetOpen(false);
    setOpenMenu(null);
    if (item.action === "inbox") {
      setInboxOpen(true);
      return;
    }
    setCurrentView(item.view);
    if (item.subView) setPosSubView(item.subView);
  }, []);

  const handleLogout = () => {
    logout();
    toast.success("Logged out successfully");
  };

  const activeItem = nav.flatMap((g) => g.items).find((i) => !i.action && isActive(i));

  const allBadges = nav.reduce((s, g) => s + g.items.reduce((t, i) => t + badgeFor(i), 0), 0);

  const renderView = () => {
    switch (currentView) {
      case "pos":
        return <POSScreen subView={posSubView} onSwitchToSale={() => setPosSubView("sale")} />;
      case "stock-take":
        return <StockTakeEntry />;
      case "z-report":
        return <ZReportView />;
      case "weekly-sales":
        return <WeeklySalesView />;
      case "stocktake-reports":
        return <StockTakeReportsView />;
      case "receive-stock":
        return <ReceiveStockScreen />;
      case "my-receipts":
        return <MyReceiptsView />;
      case "exchanges":
        return <RecordExchangeScreen />;
      case "mpesa-payments":
        return <MpesaPaymentsView />;
      case "open-bills":
        return <OpenBillsView />;
      default:
        return null;
    }
  };

  return (
    <div className="h-screen flex flex-col bg-linear-to-br from-gray-900 via-gray-800 to-gray-900 text-white overflow-hidden">
      {/* ── Header: brand + menus + controls, one bar ── */}
      <header className="shrink-0 bg-gray-800/95 backdrop-blur-sm border-b-2 border-yellow-400 z-50">
        <div className="px-3 lg:px-4 py-2 flex items-center gap-3">
          {/* Brand */}
          <div className="flex items-center gap-2 shrink-0">
            <img src={fwLogo} alt="Fairy Wren" className="h-8 w-auto" />
            <div className="hidden xl:block">
              <p className="text-sm font-bold text-yellow-400 tracking-wide leading-none">FAIRY WREN</p>
              <p className="text-[9px] text-gray-400 uppercase tracking-widest">Point of Sale</p>
            </div>
          </div>

          {/* Desktop menus */}
          <nav className="hidden lg:flex items-center gap-1 min-w-0">
            {nav.map((g) => (
              <HeaderMenu
                key={g.id}
                group={g}
                isActive={isActive}
                badgeFor={badgeFor}
                onSelect={select}
                open={openMenu === g.id}
                setOpen={setOpenMenu}
              />
            ))}
          </nav>

          {/* Phone: the page you're on is the menu button (no extra bar to take space) */}
          <div className="lg:hidden flex-1 min-w-0">
            <button
              onClick={() => setSheetOpen((o) => !o)}
              className={`flex items-center gap-1.5 max-w-full px-2.5 py-1.5 rounded-lg text-sm font-semibold transition-colors ${
                sheetOpen ? "bg-gray-700 text-yellow-400" : "bg-gray-700/50 text-white"
              }`}
              aria-haspopup="menu"
              aria-expanded={sheetOpen}
            >
              {activeItem && <activeItem.icon size={16} className="shrink-0 text-yellow-400" />}
              <span className="truncate">{activeItem?.label ?? "Menu"}</span>
              <ChevronDown size={14} className={`shrink-0 transition-transform ${sheetOpen ? "rotate-180" : ""}`} />
              <CountBadge count={allBadges} />
            </button>
          </div>

          <div className="hidden lg:block flex-1" />

          {/* Controls */}
          <div className="flex items-center gap-2 shrink-0">
            <StatsButton stats={stats} period={period} setPeriod={setPeriod} />
            <button
              onClick={toggleTheme}
              className="p-2 bg-gray-700 hover:bg-gray-600 rounded-lg transition-colors"
              title={theme === "dark" ? "Light mode" : "Dark mode"}
            >
              {theme === "dark" ? <Sun size={18} className="text-yellow-400" /> : <Moon size={18} className="text-purple-400" />}
            </button>
            <button
              onClick={() => setSwitchOpen(true)}
              className="hidden lg:flex items-center gap-1.5 px-2.5 py-2 rounded-lg text-xs text-gray-300 hover:text-white hover:bg-gray-700/60 transition-colors"
              title={`${titleCase(user.name)} (${user.role}): switch user`}
            >
              <User size={14} className="text-yellow-400" />
              <span className="max-w-28 truncate">{titleCase(user.name)}</span>
              <Repeat size={13} className="text-gray-500" />
            </button>
            <button
              onClick={handleLogout}
              className="flex items-center gap-2 p-2 lg:px-3 bg-red-600 hover:bg-red-700 rounded-lg font-medium text-sm transition-colors"
              title="Logout"
            >
              <LogOut size={18} />
              <span className="hidden lg:inline">Logout</span>
            </button>
          </div>
        </div>
      </header>

      {/* ── Work area ── */}
      <div className="flex-1 flex min-h-0 overflow-hidden relative">
        <main className="flex-1 min-w-0 overflow-hidden">
          {currentView === "pos" ? (
            renderView()
          ) : (
            <div className="h-full overflow-auto p-4 lg:p-6">
              <div className="max-w-screen-2xl mx-auto">{renderView()}</div>
            </div>
          )}
        </main>

        {sheetOpen && (
          <NavSheet
            title="Menu"
            groups={nav}
            isActive={isActive}
            badgeFor={badgeFor}
            onSelect={select}
            onClose={() => setSheetOpen(false)}
            user={user}
            onSwitchUser={() => {
              setSheetOpen(false);
              setSwitchOpen(true);
            }}
          />
        )}
      </div>

      {switchOpen && <SwitchUserModal onClose={() => setSwitchOpen(false)} />}

      {/* Matching inbox: portal, because the header's backdrop-blur would trap a fixed dialog */}
      {inboxOpen && createPortal(<MpesaInboxModal onClose={() => setInboxOpen(false)} />, document.body)}
    </div>
  );
};

export default MainLayout;
