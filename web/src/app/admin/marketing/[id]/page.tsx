"use client";

import React from "react";
import { useParams } from "next/navigation";
import { AdminMarketingDetailView } from "@/ui/components/admin/AdminMarketingDetailView";

export default function AdminMarketingDetailPage() {
  const params = useParams();
  const rawId = Array.isArray(params?.id) ? params.id[0] : params?.id;
  const bannerId = rawId ? decodeURIComponent(String(rawId)) : "";

  return <AdminMarketingDetailView bannerId={bannerId} />;
}
