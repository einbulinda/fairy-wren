import { useState, useMemo } from "react";
import { useSearchParams } from "react-router";
import {
  Plus,
  Search,
  Edit2,
  UserCheck,
  UserX,
  X,
  Users,
  Shield,
  Target,
  Mail,
  AlertTriangle,
  Wallet,
} from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { useSettings } from "@/hooks/useSettings";
import { useRestoreCreditLimit } from "@/hooks/useCollectionApprovals";
import { useUsers, useCreateUser, useUpdateUser, useToggleUserStatus } from "@/hooks/useUsers";
import { useSystemRoles } from "@/hooks/useSystemRoles";
import { StaffTargetsTab, SystemRolesTab } from "./SettingsPage";
import { MobileCard, MobileField, MobileCardList } from "@/components/shared/MobileCard";
import PaginatedTable from "@/components/shared/PaginatedTable";
import { fmt, fmtDate } from "@/utils/formatters";
import { inputCls } from "@/utils/constants";

const ROLE_STYLES = {
  owner: "bg-purple-500/20 text-purple-400",
  manager: "bg-blue-500/20 text-blue-400",
  bartender: "bg-yellow-500/20 text-yellow-400",
  waitress: "bg-green-500/20 text-green-400",
};

const EMPTY_FORM = { name: "", role: "", pin: "", confirmPin: "", email: "", creditLimit: "" };

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** Credit limit cell: Owners are exempt; a revoked limit is flagged. */
const LimitCell = ({ user }) => {
  if (user.role === "owner") return <span className="text-xs text-surface-500">Exempt</span>;
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="text-surface-200">{fmt(user.credit_limit)}</span>
      {user.credit_limit_revoked_at && (
        <span
          className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-red-500/20 text-red-300"
          title={user.credit_limit_revoked_reason || "Limit revoked"}
        >
          Revoked
        </span>
      )}
    </span>
  );
};

/** Owners: lift a revoked limit (a reason is kept in the audit trail). */
const RestoreLimit = ({ user, onDone }) => {
  const [note, setNote] = useState("");
  const restore = useRestoreCreditLimit();
  return (
    <div className="mt-2 rounded-lg border border-red-500/30 bg-red-500/5 p-3 space-y-2">
      <p className="text-xs text-surface-300">
        Restoring lets {user.name} use the POS again. Lapsed bills without a confirmed payroll recovery will revoke it
        again at the next check (Approvals → Recoveries).
      </p>
      <input
        value={note}
        onChange={(e) => setNote(e.target.value)}
        maxLength={500}
        placeholder="Reason (required), e.g. debt agreed through payroll"
        className="w-full bg-surface-900 border border-surface-700 rounded-lg px-3 py-2 text-sm text-white placeholder-surface-500"
      />
      <button
        type="button"
        onClick={() => restore.mutate({ id: user.id, note: note.trim() }, { onSuccess: onDone })}
        disabled={restore.isPending || note.trim().length < 3}
        className="px-3 py-2 rounded-lg bg-green-600 hover:bg-green-700 text-white text-sm font-semibold disabled:opacity-40"
      >
        {restore.isPending ? "Restoring…" : "Restore limit"}
      </button>
    </div>
  );
};

const EmailCell = ({ user }) =>
  user.email ? (
    <span className="text-surface-300 text-xs break-all">{user.email}</span>
  ) : (
    <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-500/15 text-amber-300">No email</span>
  );

const RoleBadge = ({ role }) => (
  <span
    className={`px-2 py-0.5 rounded-full text-xs font-medium capitalize ${ROLE_STYLES[role] ?? "bg-surface-700 text-surface-400"}`}
  >
    {role}
  </span>
);

const USER_TABS = [
  { key: "users",         label: "Users",        short: "Users", icon: Users  },
  { key: "staff-targets", label: "Staff Targets", short: "Staff", icon: Target },
  { key: "system-roles",  label: "System Roles",  short: "Roles", icon: Shield },
];

const UsersTab = () => {
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState(null);
  const [showInactive, setShowInactive] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [editTarget, setEditTarget] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [pinError, setPinError] = useState("");
  const [formError, setFormError] = useState("");
  const { user: me } = useAuth();
  const isOwner = me?.role === "owner";
  const { data: settings } = useSettings();
  const defaultLimit = settings?.default_credit_limit ?? "5000";

  const { data: users = [], isLoading } = useUsers();
  const { data: systemRoles = [] } = useSystemRoles();

  const ROLES = useMemo(
    () =>
      systemRoles
        .filter((r) => r.active)
        .map((r) => ({ value: r.code, label: r.label })),
    [systemRoles],
  );
  const createMutation = useCreateUser();
  const updateMutation = useUpdateUser();
  const toggleMutation = useToggleUserStatus();

  const filtered = useMemo(() => {
    let list = users;
    if (!showInactive) list = list.filter((u) => u.active);
    if (roleFilter) list = list.filter((u) => u.role === roleFilter);
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter((u) => u.name.toLowerCase().includes(q));
    }
    return list;
  }, [users, showInactive, roleFilter, search]);

  const openCreate = () => {
    setEditTarget(null);
    setForm({ ...EMPTY_FORM, role: ROLES[0]?.value || "", creditLimit: String(defaultLimit) });
    setPinError("");
    setFormError("");
    setPanelOpen(true);
  };

  const openEdit = (user) => {
    setEditTarget(user);
    setForm({
      name: user.name,
      role: user.role,
      pin: "",
      confirmPin: "",
      email: user.email || "",
      creditLimit: String(Number(user.credit_limit ?? defaultLimit)),
    });
    setPinError("");
    setFormError("");
    setPanelOpen(true);
  };

  const closePanel = () => {
    setPanelOpen(false);
    setEditTarget(null);
  };

  const handleField = (field, value) => {
    setForm((f) => ({ ...f, [field]: value }));
    if (field === "pin" || field === "confirmPin") setPinError("");
    else setFormError("");
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    setPinError("");

    const isCreate = !editTarget;

    if (isCreate && !form.pin) {
      setPinError("PIN is required");
      return;
    }
    if (form.pin) {
      if (form.pin.length < 4) {
        setPinError("PIN must be at least 4 digits");
        return;
      }
      if (form.pin !== form.confirmPin) {
        setPinError("PINs do not match");
        return;
      }
    }

    // Email: required for every user (Owners receive collection notifications).
    const email = form.email.trim().toLowerCase();
    if (!EMAIL_RE.test(email)) {
      setFormError("Enter a valid email address");
      return;
    }

    const payload = { name: form.name.trim(), role: form.role, email };
    if (form.pin) payload.pin = form.pin;

    // Credit limit: only Owners set it; Owner accounts are exempt.
    if (isOwner && form.role !== "owner") {
      const limit = Number(form.creditLimit);
      if (form.creditLimit === "" || !Number.isFinite(limit) || limit < 0) {
        setFormError("Enter a credit limit of KSh 0 or more");
        return;
      }
      const unchanged = editTarget && Number(editTarget.credit_limit) === limit;
      if (!unchanged) payload.credit_limit = limit;
    }

    if (isCreate) {
      createMutation.mutate(payload, { onSuccess: closePanel });
    } else {
      updateMutation.mutate(
        { id: editTarget.id, ...payload },
        { onSuccess: closePanel },
      );
    }
  };

  const isPending = createMutation.isPending || updateMutation.isPending;

  const columns = [
    {
      key: "name",
      label: "Name",
      sortable: true,
      render: (_val, user) => (
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-full bg-primary-500/20 flex items-center justify-center text-primary-400 text-xs font-bold shrink-0">
            {user.name.charAt(0).toUpperCase()}
          </div>
          <span className="font-medium text-white">{user.name}</span>
        </div>
      ),
    },
    {
      key: "role",
      label: "Role",
      sortable: true,
      render: (_val, user) => <RoleBadge role={user.role} />,
    },
    {
      key: "email",
      label: "Email",
      sortable: true,
      render: (_val, user) => <EmailCell user={user} />,
    },
    {
      key: "credit_limit",
      label: "Credit limit",
      align: "right",
      sortable: true,
      sortFn: (a, b) => Number(a.credit_limit) - Number(b.credit_limit),
      render: (_val, user) => <LimitCell user={user} />,
    },
    {
      key: "active",
      label: "Status",
      align: "center",
      sortable: true,
      sortFn: (a, b) => Number(a.active) - Number(b.active),
      render: (_val, user) =>
        user.active ? (
          <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-green-500/20 text-green-400">
            Active
          </span>
        ) : (
          <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-surface-700 text-surface-400">
            Inactive
          </span>
        ),
    },
    {
      key: "created_at",
      label: "Member Since",
      sortable: true,
      cellClassName: "text-surface-400 text-xs",
      render: (_val, user) => fmtDate(user.created_at),
    },
    {
      key: "_actions",
      label: "Actions",
      align: "right",
      render: (_val, user) => (
        <div className="flex items-center justify-end gap-2">
          <button
            onClick={(e) => { e.stopPropagation(); openEdit(user); }}
            className="p-1.5 rounded-lg text-surface-400 hover:text-white hover:bg-surface-700 transition-colors"
            title="Edit user"
          >
            <Edit2 size={14} />
          </button>
          {user.role !== "owner" && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                toggleMutation.mutate({ id: user.id, active: !user.active });
              }}
              disabled={toggleMutation.isPending}
              className={`p-1.5 rounded-lg transition-colors disabled:opacity-40 ${
                user.active
                  ? "text-surface-400 hover:text-red-400 hover:bg-red-500/10"
                  : "text-surface-400 hover:text-green-400 hover:bg-green-500/10"
              }`}
              title={user.active ? "Deactivate user" : "Activate user"}
            >
              {user.active ? <UserX size={14} /> : <UserCheck size={14} />}
            </button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-col gap-3">
        {/* Search + Add User (desktop) */}
        <div className="flex items-center gap-3">
          <div className="relative flex-1">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-surface-400" />
            <input
              type="text"
              placeholder="Search users…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className={`${inputCls} pl-8 w-full`}
            />
          </div>
          <button
            onClick={openCreate}
            className="hidden md:flex shrink-0 items-center gap-2 px-4 py-2 bg-primary-600 hover:bg-primary-700 text-white rounded-lg text-sm font-medium transition-colors"
          >
            <Plus size={15} /> Add User
          </button>
        </div>

        {/* Role filter pills + show inactive - wrap into rows on mobile */}
        <div className="flex flex-wrap gap-1.5">
          <button
            onClick={() => setRoleFilter(null)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
              roleFilter === null
                ? "bg-primary-600 text-white"
                : "bg-surface-800 border border-surface-700 text-surface-400 hover:text-white"
            }`}
          >
            All
          </button>
          {ROLES.map(({ value, label }) => (
            <button
              key={value}
              onClick={() => setRoleFilter(roleFilter === value ? null : value)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                roleFilter === value
                  ? "bg-primary-600 text-white"
                  : "bg-surface-800 border border-surface-700 text-surface-400 hover:text-white"
              }`}
            >
              {label}
            </button>
          ))}
          <button
            onClick={() => setShowInactive((v) => !v)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
              showInactive
                ? "bg-surface-600 border-surface-500 text-white"
                : "bg-surface-800 border-surface-700 text-surface-400 hover:text-white"
            }`}
          >
            {showInactive ? "Hiding inactive" : "Show inactive"}
          </button>
        </div>
      </div>

      {/* Mobile FAB */}
      <button
        onClick={openCreate}
        className="md:hidden fixed bottom-20 right-6 z-30 w-14 h-14 rounded-full bg-primary-600 hover:bg-primary-700 active:scale-95 text-white flex items-center justify-center shadow-lg shadow-primary-900/40 transition-all"
        aria-label="Add user"
      >
        <Plus size={22} />
      </button>

      {/* Table */}
      <div className="bg-surface-800 rounded-xl border border-surface-700 overflow-hidden">
        {/* Desktop table */}
        <div className="hidden md:block">
          {isLoading ? (
            <div className="px-4 py-8 text-center text-surface-400">Loading…</div>
          ) : (
            <PaginatedTable
              columns={columns}
              data={filtered}
              rowKey="id"
              defaultSort={{ key: "name", dir: "asc" }}
              defaultPageSize={10}
              emptyMessage="No users found."
            />
          )}
        </div>

        {/* Mobile cards */}
        <div className="md:hidden">
          {isLoading ? (
            <div className="px-4 py-8 text-center text-surface-400">Loading…</div>
          ) : filtered.length === 0 ? (
            <div className="px-4 py-8 text-center text-surface-400">No users found.</div>
          ) : (
            <div className="p-3 space-y-3">
              {filtered.map((user) => (
                <MobileCard key={user.id} className={!user.active ? "opacity-50" : ""}>
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <div className="w-7 h-7 rounded-full bg-primary-500/20 flex items-center justify-center text-primary-400 text-xs font-bold shrink-0">
                        {user.name.charAt(0).toUpperCase()}
                      </div>
                      <span className="font-medium text-white text-sm">{user.name}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => openEdit(user)}
                        className="p-1.5 rounded-lg text-surface-400 hover:text-white hover:bg-surface-700 transition-colors"
                      >
                        <Edit2 size={14} />
                      </button>
                      {user.role !== "owner" && (
                        <button
                          onClick={() =>
                            toggleMutation.mutate({ id: user.id, active: !user.active })
                          }
                          disabled={toggleMutation.isPending}
                          className={`p-1.5 rounded-lg transition-colors disabled:opacity-40 ${
                            user.active
                              ? "text-surface-400 hover:text-red-400 hover:bg-red-500/10"
                              : "text-surface-400 hover:text-green-400 hover:bg-green-500/10"
                          }`}
                        >
                          {user.active ? <UserX size={14} /> : <UserCheck size={14} />}
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center justify-between">
                    <RoleBadge role={user.role} />
                    {user.active ? (
                      <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-green-500/20 text-green-400">Active</span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-surface-700 text-surface-400">Inactive</span>
                    )}
                  </div>
                  <MobileField label="Email"><EmailCell user={user} /></MobileField>
                  <MobileField label="Credit limit"><LimitCell user={user} /></MobileField>
                  <MobileField label="Member Since">{fmtDate(user.created_at)}</MobileField>
                </MobileCard>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Users without an email address (Owners need one for notifications) */}
      {!isLoading &&
        (() => {
          const missing = users.filter((u) => u.active && !u.email);
          if (missing.length === 0) return null;
          const owners = missing.filter((u) => u.role === "owner");
          return (
            <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
              <AlertTriangle size={16} className="mt-0.5 shrink-0" />
              <div>
                <p>
                  {missing.length} active user{missing.length === 1 ? " has" : "s have"} no email address:{" "}
                  {missing.map((u) => u.name).join(", ")}. Open each one and add it.
                </p>
                {owners.length > 0 && (
                  <p className="text-xs mt-1 text-amber-300">
                    Owners without an email won&apos;t receive approval and collection notifications.
                  </p>
                )}
              </div>
            </div>
          );
        })()}

      {/* Stats footer */}
      {!isLoading && (
        <p className="text-xs text-surface-500 text-right">
          {filtered.length} user{filtered.length !== 1 ? "s" : ""} shown
          {!showInactive && users.filter((u) => !u.active).length > 0 && (
            <> · {users.filter((u) => !u.active).length} inactive hidden</>
          )}
        </p>
      )}

      {/* Slide-in panel */}
      {panelOpen && (
        <div className="fixed inset-0 z-40 flex">
          <div
            className="flex-1 bg-black/50"
            onClick={closePanel}
          />
          <div className="w-full max-w-md bg-surface-800 border-l border-surface-700 flex flex-col shadow-2xl">
            {/* Panel header */}
            <div className="flex items-center justify-between px-5 py-4 border-b border-surface-700">
              <div className="flex items-center gap-2">
                <div className="p-1.5 rounded-lg bg-primary-500/10">
                  {editTarget ? (
                    <Edit2 size={16} className="text-primary-400" />
                  ) : (
                    <Users size={16} className="text-primary-400" />
                  )}
                </div>
                <h3 className="font-semibold text-white text-sm">
                  {editTarget ? "Edit User" : "Add User"}
                </h3>
              </div>
              <button
                onClick={closePanel}
                className="p-1.5 rounded-lg text-surface-400 hover:text-white hover:bg-surface-700 transition-colors"
              >
                <X size={16} />
              </button>
            </div>

            {/* Panel body */}
            <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-5 space-y-4">
              {/* Name */}
              <div>
                <label className="block text-xs text-surface-400 mb-1">
                  Full Name <span className="text-red-400">*</span>
                </label>
                <input
                  type="text"
                  value={form.name}
                  onChange={(e) => handleField("name", e.target.value)}
                  className={inputCls}
                  placeholder="e.g. Jane Mwangi"
                  required
                />
              </div>

              {/* Email */}
              <div>
                <label className="block text-xs text-surface-400 mb-1">
                  <Mail size={12} className="inline -mt-0.5 mr-1" />
                  Email <span className="text-red-400">*</span>
                </label>
                <input
                  type="email"
                  value={form.email}
                  onChange={(e) => handleField("email", e.target.value)}
                  className={inputCls}
                  placeholder="e.g. jane@example.com"
                  autoComplete="off"
                  required
                />
                <p className="text-[11px] text-surface-500 mt-1">
                  Used to contact this user. Owners receive approval and collection notifications here.
                </p>
              </div>

              {/* Role */}
              <div>
                <label className="block text-xs text-surface-400 mb-1">
                  Role <span className="text-red-400">*</span>
                </label>
                <select
                  value={form.role}
                  onChange={(e) => handleField("role", e.target.value)}
                  className={inputCls}
                  required
                >
                  <option value="">Select role…</option>
                  {ROLES.map(({ value, label }) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Credit limit */}
              <div>
                <label className="block text-xs text-surface-400 mb-1">
                  <Wallet size={12} className="inline -mt-0.5 mr-1" />
                  Credit limit (KSh) {form.role !== "owner" && <span className="text-red-400">*</span>}
                </label>
                {form.role === "owner" ? (
                  <p className="text-xs text-surface-500 py-2">Owners are exempt from credit limits.</p>
                ) : isOwner ? (
                  <>
                    <input
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="1"
                      value={form.creditLimit}
                      onChange={(e) => handleField("creditLimit", e.target.value)}
                      className={inputCls}
                      required
                    />
                    <p className="text-[11px] text-surface-500 mt-1">
                      The most this user may owe across the bills they hold before an Owner must approve their
                      collection plan.
                    </p>
                  </>
                ) : (
                  <p className="text-sm text-surface-300 py-2">
                    {fmt(editTarget ? editTarget.credit_limit : defaultLimit)}{" "}
                    <span className="text-xs text-surface-500">(only an Owner can change it)</span>
                  </p>
                )}
                {editTarget?.credit_limit_revoked_at && form.role !== "owner" && (
                  <>
                    <p className="text-xs text-red-300 mt-1">
                      Limit revoked{editTarget.credit_limit_revoked_reason ? `: ${editTarget.credit_limit_revoked_reason}` : ""}.
                    </p>
                    {isOwner && <RestoreLimit user={editTarget} onDone={closePanel} />}
                  </>
                )}
              </div>

              {formError && <p className="text-xs text-red-400">{formError}</p>}

              {/* PIN section */}
              <div className="pt-1">
                <div className="flex items-center gap-2 mb-3">
                  <Shield size={13} className="text-surface-400" />
                  <span className="text-xs text-surface-400 font-medium uppercase tracking-wide">
                    {editTarget ? "Change PIN (optional)" : "PIN"}
                  </span>
                </div>

                {editTarget && (
                  <p className="text-xs text-surface-500 mb-3">
                    Leave blank to keep the existing PIN.
                  </p>
                )}

                <div className="space-y-3">
                  <div>
                    <label className="block text-xs text-surface-400 mb-1">
                      {editTarget ? "New PIN" : "PIN"}{" "}
                      {!editTarget && <span className="text-red-400">*</span>}
                    </label>
                    <input
                      type="password"
                      inputMode="numeric"
                      value={form.pin}
                      onChange={(e) => handleField("pin", e.target.value.replace(/\D/g, ""))}
                      className={inputCls}
                      placeholder="4–6 digits"
                      maxLength={6}
                      autoComplete="new-password"
                    />
                  </div>

                  {form.pin && (
                    <div>
                      <label className="block text-xs text-surface-400 mb-1">
                        Confirm PIN <span className="text-red-400">*</span>
                      </label>
                      <input
                        type="password"
                        inputMode="numeric"
                        value={form.confirmPin}
                        onChange={(e) =>
                          handleField("confirmPin", e.target.value.replace(/\D/g, ""))
                        }
                        className={inputCls}
                        placeholder="Re-enter PIN"
                        maxLength={6}
                        autoComplete="new-password"
                      />
                    </div>
                  )}

                  {pinError && (
                    <p className="text-xs text-red-400">{pinError}</p>
                  )}
                </div>
              </div>

              {/* Submit */}
              <div className="pt-2 flex gap-3">
                <button
                  type="button"
                  onClick={closePanel}
                  className="flex-1 px-4 py-2 rounded-lg border border-surface-600 text-surface-300 hover:text-white hover:border-surface-500 text-sm transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isPending}
                  className="flex-1 px-4 py-2 rounded-lg bg-primary-600 hover:bg-primary-700 text-white text-sm font-medium transition-colors disabled:opacity-50"
                >
                  {isPending
                    ? "Saving…"
                    : editTarget
                      ? "Save Changes"
                      : "Create User"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

const UsersPage = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = searchParams.get("tab") || "users";

  return (
    <div className="space-y-4">
      {/* Tab bar — desktop only; mobile uses contextual bottom nav */}
      <div className="hidden md:flex gap-1 border-b border-surface-700">
        {USER_TABS.map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            onClick={() => setSearchParams({ tab: key })}
            className={`flex items-center gap-2 px-4 py-2.5 text-sm font-medium whitespace-nowrap border-b-2 transition-colors ${
              activeTab === key
                ? "border-primary-500 text-primary-400"
                : "border-transparent text-surface-400 hover:text-white"
            }`}
          >
            <Icon size={15} />
            {label}
          </button>
        ))}
      </div>

      {activeTab === "users"         && <UsersTab />}
      {activeTab === "staff-targets" && <StaffTargetsTab />}
      {activeTab === "system-roles"  && <SystemRolesTab />}
    </div>
  );
};

export default UsersPage;
