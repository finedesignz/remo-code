/**
 * TENANT-04 (AUTH-01): the operator adds, disables and enables accounts, over /api/admin/users.
 * Shown to admins only; the hub enforces the role. There is no delete and no role change.
 */
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { hubFetch, HubFetchError } from "../../lib/api";
import { Button, Card, Field, Modal } from "../../components/ui";

export interface Account {
  id: string;
  email: string;
  role: string;
  created_at: string;
  disabled_at: string | null;
}

const MESSAGES: Record<string, string> = {
  re_auth_required: "Sign out and sign in again, then retry. Changing accounts needs a recent sign-in.",
  invalid_email: "Enter a valid email address.",
  account_exists: "An account with that email already exists.",
  cannot_disable_self: "You cannot disable your own account.",
  not_found: "That account no longer exists.",
};

export function accountError(e: unknown): string {
  const code = e instanceof HubFetchError ? e.body?.error : null;
  return (typeof code === "string" && MESSAGES[code]) || "That did not work. Try again.";
}

export function AccountsCard({ token, ownId }: { token: string; ownId: string }) {
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<Account | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await hubFetch<{ users: Account[] }>(token, "/api/admin/users");
      setAccounts(res.users);
    } catch (e) {
      setError(accountError(e));
    }
  }, [token]);

  useEffect(() => { void load(); }, [load]);

  /** One change at a time; the list is re-read so it shows what the hub stored. */
  const change = async (key: string, path: string, json: object, done: string) => {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      await hubFetch(token, path, { method: "POST", json });
      setNotice(done);
      return true;
    } catch (e) {
      setError(accountError(e));
      return false;
    } finally {
      // Also after a failure: the hub may have stored part of the change.
      await load();
      setBusy(null);
    }
  };

  const add = async (ev: FormEvent) => {
    ev.preventDefault();
    const address = email.trim();
    if (!address || busy) return;
    if (await change("add", "/api/admin/users", { email: address }, `Added ${address}. They can now sign in.`)) setEmail("");
  };

  const setDisabled = (a: Account, disabled: boolean) =>
    change(a.id, `/api/admin/users/${a.id}/${disabled ? "disable" : "enable"}`, {},
      `${disabled ? "Disabled" : "Enabled"} ${a.email}.`);

  return (
    <Card className="space-y-4">
      <div>
        <h3 className="text-sm font-semibold text-[var(--text-primary)]">Accounts</h3>
        <p className="text-xs text-[var(--text-muted)] mt-1">Who can sign in to this hub. Only admins see this.</p>
      </div>

      <form onSubmit={add} className="flex flex-col sm:flex-row sm:items-end gap-2">
        <Field label="Add an account" className="sm:flex-1">
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@example.com"
            autoComplete="off"
            className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 bg-[var(--bg-tertiary)] rounded-lg text-base sm:text-sm text-[var(--text-primary)] placeholder-[var(--text-muted)] focus:outline-none focus:ring-2 focus:ring-blue-500/50"
          />
        </Field>
        <Button type="submit" size="sm" loading={busy === "add"} disabled={busy !== null}>Add</Button>
      </form>

      {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
      {notice && <p role="status" className="text-xs text-emerald-400">{notice}</p>}

      {accounts && (
        <ul className="divide-y divide-[var(--border-color)]/40">
          {accounts.map((a) => (
            <li key={a.id} className="flex items-center gap-3 py-2">
              <div className="min-w-0 flex-1">
                <p className={`text-sm truncate ${a.disabled_at ? "text-[var(--text-muted)]" : "text-[var(--text-primary)]"}`} title={a.email}>
                  {a.email}
                </p>
                <p className="text-xs text-[var(--text-muted)]">
                  {a.id === ownId ? "You" : a.role === "admin" ? "Admin" : "User"}
                  {" · added "}{new Date(a.created_at).toLocaleDateString()}
                  {a.disabled_at && <span className="font-medium text-[var(--text-secondary)]">{" · Disabled"}</span>}
                </p>
              </div>
              {a.id !== ownId && (
                <Button
                  variant={a.disabled_at ? "secondary" : "ghost"}
                  size="sm"
                  loading={busy === a.id}
                  disabled={busy !== null}
                  aria-label={`${a.disabled_at ? "Enable" : "Disable"} ${a.email}`}
                  onClick={() => (a.disabled_at ? void setDisabled(a, false) : setConfirming(a))}
                >
                  {a.disabled_at ? "Enable" : "Disable"}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      <Modal
        open={confirming !== null}
        onClose={() => setConfirming(null)}
        title="Disable account"
        size="sm"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setConfirming(null)}>Cancel</Button>
            <Button
              variant="danger"
              size="sm"
              onClick={() => {
                const a = confirming!;
                setConfirming(null);
                void setDisabled(a, true);
              }}
            >
              Disable
            </Button>
          </>
        }
      >
        <p className="text-sm text-[var(--text-secondary)] break-words">
          {confirming?.email} is signed out everywhere and its machines disconnect. Its API keys are revoked for good:
          enabling the account again does not bring them back.
        </p>
      </Modal>
    </Card>
  );
}
