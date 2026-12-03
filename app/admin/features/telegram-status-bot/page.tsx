"use client";

import AdminLayout from "@/components/admin/AdminLayout";
import TelegramBotAdmin from "@/components/admin/telegram/TelegramBotAdmin";

export default function TelegramStatusBotPage() {
  return (
    <AdminLayout title="Telegram Status Bot" subtitle="Post and update network status notices from Telegram">
      <TelegramBotAdmin />
    </AdminLayout>
  );
}
