"use client";

import Link from "next/link";
import AdminLayout from "@/components/admin/AdminLayout";
import UpdateHistory from "@/components/admin/network-status/UpdateHistory";

export default function NetworkStatusHistoryPage() {
  return (
    <AdminLayout
      title="Update History"
      subtitle="Every network status update ever posted, newest first. Removed notices stay listed here. Edited messages show their latest wording."
      actions={
        <Link className="btn btn-outline-secondary" href="/admin/content/network-status">
          Post or manage updates
        </Link>
      }
    >
      <UpdateHistory />
    </AdminLayout>
  );
}
