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
        <div className="d-flex flex-wrap gap-2">
          <Link className="btn btn-outline-secondary" href="/admin/content/network-status/history">
            Update history
          </Link>
          <Link className="btn btn-outline-secondary" href={NETWORK_STATUS_PAGE_PATH} target="_blank" rel="noopener">
            View status page
          </Link>
        </div>
      }
    >
      <StatusNoticesManager />
    </AdminLayout>
  );
}
