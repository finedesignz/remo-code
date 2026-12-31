/**
 * Activity (`#/activity`): read-only feeds.
 *   Receipts  - everything automation did for the account (`GET /api/receipts`).
 *   Spend     - tokens and estimated cost per day (`GET /api/usage/history`), `?tab=spend`.
 *   Task runs - every scheduled-task run with its output (`GET /api/tasks/activity`), `?tab=runs`.
 *
 * `#/tasks?tab=activity` redirects here for old links (see App.tsx).
 */
import { useState } from "react";
import type { AuthUser } from "../lib/auth";
import { AppShell } from "../components/ui/AppShell";
import { Brand } from "../components/ui/Brand";
import { ErrorBoundary } from "../components/ui/ErrorBoundary";
import { HeaderRight } from "../components/ui/HeaderRight";
import { Tabs } from "../components/ui/Tabs";
import { ReceiptsFeed } from "../components/ReceiptsFeed";
import { SpendHistory } from "../components/SpendHistory";
import { useWebSocketContext } from "../hooks/useWebSocket";
import { activeTopRoute, buildTopNav, readTabParam, writeTabParam } from "../lib/ui/nav";
import { ActivityTab } from "./tasks/ActivityTab";

interface Props {
  token: string;
  user: AuthUser;
  signOut: () => void;
  onNavigate: (hash: string) => void;
}

export function ActivityPage({ token, user, signOut, onNavigate }: Props) {
  const { subscribe } = useWebSocketContext();
  const [tab, setTab] = useState(() => {
    const t = readTabParam();
    return t === "runs" || t === "spend" ? t : "receipts";
  });

  return (
    <AppShell
      brand={<Brand />}
      nav={buildTopNav(activeTopRoute())}
      headerRight={<HeaderRight token={token} user={user} signOut={signOut} onNavigate={onNavigate} subscribe={subscribe} />}
    >
      <div className="px-4 md:px-6 py-6 space-y-4">
        <h1 className="text-lg font-semibold text-[var(--text-primary)]">Activity</h1>
        <Tabs
          activeKey={tab}
          onChange={(key) => {
            setTab(key);
            writeTabParam(key);
          }}
          tabs={[
            {
              key: "receipts",
              label: "Receipts",
              content: (
                <ErrorBoundary tabKey="receipts">
                  <ReceiptsFeed token={token} />
                </ErrorBoundary>
              ),
            },
            {
              key: "spend",
              label: "Spend",
              content: (
                <ErrorBoundary tabKey="spend">
                  <SpendHistory token={token} />
                </ErrorBoundary>
              ),
            },
            {
              key: "runs",
              label: "Task runs",
              content: (
                <ErrorBoundary tabKey="activity">
                  <ActivityTab token={token} />
                </ErrorBoundary>
              ),
            },
          ]}
        />
      </div>
    </AppShell>
  );
}

export default ActivityPage;
