"use client";

import Link from "next/link";
import AdminLayout from "@/components/admin/AdminLayout";
import StatusNoticesManager from "@/components/admin/network-status/StatusNoticesManager";
import { NETWORK_STATUS_PAGE_PATH } from "@/lib/network-status";

export default function NetworkStatusUpdatesPage() {
  return (
    <AdminLayout
      title="Network Status Updates"
      subtitle="Write the outage, maintenance and information updates shown on the public status page"
      actions={
        <Link className="btn btn-outline-secondary" href={NETWORK_STATUS_PAGE_PATH} target="_blank" rel="noopener">
          View status page
        </Link>
      }
    >
      <StatusNoticesManager />
    </AdminLayout>
  );
}
