import type { Metadata } from "next";
import { DashboardHubClient } from "./dashboard-hub-client";

// Navigation hub. No data on open — «Exportar tudo» fetches its data on click
// (hub-export-action.ts), so this page is static and opens instantly.

export const metadata: Metadata = {
  title: "Dashboard",
};

export default function DashboardPage() {
  return <DashboardHubClient />;
}
